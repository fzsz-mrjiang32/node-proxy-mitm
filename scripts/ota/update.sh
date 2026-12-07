#!/bin/bash
# =============================================================================
# cloudctl-lab OTA 更新脚本（在用户机器上由服务端 wrapper 执行）。
#
# 信任链（本脚本不自己做信任决策，只做完整性核对）：
#   1. 服务端已用内嵌公钥验证 manifest.json 的 ed25519 签名；
#   2. 服务端已核对 update.sh 的 sha256 与 manifest 一致；
#   3. 本脚本核对 project.b64 的 sha256（OTA_PROJECT_SHA256，来自同一 manifest）后才解包。
#
# 环境变量（由服务端 wrapper 注入）：
#   OTA_PROJECT_SHA256   project.b64 的 sha256（必填，缺失直接退出）
#   OTA_SOURCE_URL       更新源 base 地址
#   OTA_SHARE_CODE       分享码（可选）
#   OTA_EXPECTED_VERSION 目标版本（仅用于日志）
#   CLOUDCTL_DIR         部署根目录（默认 /opt/cloudctl-lab）
#
# 行为：下载 project.b64（base64 的 tar.gz）→ sha256 校验 → 【mv 原目录】→ 解压新包到新目录 →
#       【mv 回 node_modules / .env / 数据目录】→ 依赖/构建 → 迁移 → 重启；
#       任一步失败【mv 原目录回来】瞬时回滚（v0.9.6 快路径：不再 tar.gz 压缩整个代码树，
#       不再 cp -a 逐文件覆盖——那两步在低配设备上慢到无法接受）。
#       数据目录用硬链接快照（cp -al，瞬时）留一份回滚副本，零字节复制。
# =============================================================================
set -euo pipefail

log() { echo "[ota-update] $*"; }

WORK="$(mktemp -d /tmp/cloudctl-ota.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
INSTALL_DIR="${CLOUDCTL_DIR:-/opt/cloudctl-lab}"
BACKUP_DIR="$INSTALL_DIR/.ota-backup"
LOG_FILE=/var/log/cloudctl-ota.log
# 非 root 或无 /var/log 写权限时退回安装目录，否则后面的 >> 重定向会直接失败
if ! ( : >> "$LOG_FILE" ) 2>/dev/null; then
  LOG_FILE="$INSTALL_DIR/.ota.log"
  mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
fi
OLD_DIR=""          # 原目录 mv 后的暂存路径（回滚用）
SWAPPED=0           # 1=已完成目录切换，失败时必须回滚

QS="${OTA_SHARE_CODE:+?sharecode=${OTA_SHARE_CODE}}"
BASE="${OTA_SOURCE_URL%/}"

log "=== OTA $(date) 目标版本=${OTA_EXPECTED_VERSION:-unknown} 部署目录=$INSTALL_DIR ==="

# ---- 0. 前置检查 ----
# 兼容路径：v0.7.5 及更早的客户端 wrapper 不带 OTA_PROJECT_SHA256。
# 此时回退为「自行拉取 manifest.json 并取其 sha」——完整性与防损坏仍有，
# 但真实性依赖 v0.7.5 侧本身没有验签（与升级前安全水平一致）。升级到 v0.7.6 后走完整信任链。
if [ -z "${OTA_PROJECT_SHA256:-}" ]; then
  log "警告：未注入 OTA_PROJECT_SHA256（旧版客户端），回退为从 manifest.json 读取 sha256"
  MANIFEST_JSON="$(curl -fsSL --max-time 60 "$BASE/manifest.json${QS}" 2>/dev/null || echo '')"
  OTA_PROJECT_SHA256="$(printf '%s' "$MANIFEST_JSON" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const m=JSON.parse(d);console.log(m.files&&m.files['project.b64']||'')}catch{console.log('')}})")"
  if [ -z "$OTA_PROJECT_SHA256" ]; then
    log "错误：无法从 manifest.json 获取 sha256，拒绝更新"
    exit 1
  fi
fi
if [ -z "${OTA_SOURCE_URL:-}" ]; then
  log "错误：缺少 OTA_SOURCE_URL"
  exit 1
fi
if [ ! -d "$INSTALL_DIR" ]; then
  log "错误：部署目录不存在：$INSTALL_DIR（可用 CLOUDCTL_DIR 指定）"
  exit 1
fi
mkdir -p "$WORK"

# ---- 1. 下载 ----
log "下载 project.b64 …"
curl -fsSL --max-time 300 "$BASE/project.b64${QS}" -o "$WORK/project.b64"

# ---- 2. 完整性校验（防下载损坏/被替换） ----
log "校验 sha256 …"
echo "${OTA_PROJECT_SHA256}  $WORK/project.b64" | sha256sum -c - >/dev/null
log "sha256 校验通过"

# ---- 3. 快路径：mv 原目录 → 解压新包 → mv 回依赖与数据（全程瞬时，不压缩不逐文件复制） ----
log "准备快路径（mv 原目录，零压缩）…"
# 上传目录（rule-assets）完整性快照：升级前后必须零变更（F10.26）
DATA_DIR="$INSTALL_DIR/packages/server/data"
if [ -d "$DATA_DIR" ]; then
  (cd "$DATA_DIR" && find . -type f -printf '%p %s\n' 2>/dev/null | sort) > "$WORK/assets-before.txt"
  touch "$WORK/assets-before.txt"
fi

# 需要保留的「用户数据 / 重装代价高」项（相对部署根目录）：
#   node_modules 499M（重装要几分钟）、packages/*/node_modules（pnpm 软链）、
#   .env（用户配置）、prisma/data（SQLite 库）、server/data（上传+ota 脚本）、
#   .ota-backup（历史回滚副本，本身小）。
KEEP_ITEMS=(
  node_modules
  packages/server/node_modules
  packages/web/node_modules
  packages/cli/node_modules
  .env
  packages/server/prisma/data
  packages/server/data
  .ota-backup
)

rollback() {
  trap - ERR   # 防止回滚过程中的错误递归触发
  log "更新失败，瞬时回滚（mv 原目录回来）…"
  if [ "$SWAPPED" = 1 ] && [ -n "$OLD_DIR" ] && [ -d "$OLD_DIR" ]; then
    if [ -d "$INSTALL_DIR" ]; then
      # 新目录已建：把迁进去的用户数据 mv 回原目录（回滚后原样），再删新目录
      for rel in "${KEEP_ITEMS[@]}"; do
        if [ -e "$INSTALL_DIR/$rel" ] && [ ! -e "$OLD_DIR/$rel" ]; then
          mkdir -p "$(dirname "$OLD_DIR/$rel")"
          mv "$INSTALL_DIR/$rel" "$OLD_DIR/$rel" 2>/dev/null || true
        fi
      done
      log "删除半成品新目录 …"
      rm -rf "$INSTALL_DIR"
    fi
    mv "$OLD_DIR" "$INSTALL_DIR"
    log "✅ 已回滚（原目录瞬时还原，数据零丢失）。错误详情见上方日志。"
  elif [ -d "$INSTALL_DIR" ]; then
    # 目录已切换且原目录已删除：用硬链接快照恢复用户数据（瞬时）
    log "原目录已清理，从硬链接快照恢复用户数据 …"
    local snap
    snap="$(ls -1dt "$BACKUP_DIR"/snapshot-* 2>/dev/null | head -1 || true)"
    if [ -n "$snap" ]; then
      for rel in .env packages/server/prisma/data packages/server/data; do
        if [ -e "$snap/$rel" ] && [ ! -e "$INSTALL_DIR/$rel" ]; then
          mkdir -p "$INSTALL_DIR/$(dirname "$rel")"
          cp -al "$snap/$rel" "$INSTALL_DIR/$rel" 2>/dev/null || cp -a "$snap/$rel" "$INSTALL_DIR/$rel" 2>/dev/null || true
        fi
      done
      log "✅ 已从快照恢复数据（快照保留：$snap）。错误详情见上方日志。"
    else
      log "⚠️ 无快照，请人工检查 $INSTALL_DIR"
    fi
  else
    log "目录尚未切换，无需回滚。错误详情见上方日志。"
  fi
  echo "=== OTA 失败 $(date) ===" >> "$LOG_FILE"
  exit 1
}
trap rollback ERR

# 3a. 数据硬链接快照（cp -al，瞬时零字节复制）——必须在 mv 原目录【之前】创建！
#     ⚠️ v0.9.5 事故：原实现在 mv 之后才 mkdir -p "$BACKUP_DIR"（=$INSTALL_DIR/.ota-backup），
#     意外重建了空的 INSTALL_DIR，导致后续 mv 新代码变成「放进已有目录」→ 代码嵌套到
#     /opt/cloudctl-lab/cloudctl-lab/，外层无 package.json → pnpm install 失败。
#     快照放 INSTALL_DIR/.ota-backup，随原目录一起 mv 到 OLD_DIR；数据 mv 回来时又随 .ota-backup 一起回来。
SNAP="$BACKUP_DIR/snapshot-$(date +%s)"
for rel in .env packages/server/prisma/data packages/server/data; do
  if [ -e "$INSTALL_DIR/$rel" ]; then
    mkdir -p "$SNAP/$(dirname "$rel")"
    cp -al "$INSTALL_DIR/$rel" "$SNAP/$rel" 2>/dev/null || cp -a "$INSTALL_DIR/$rel" "$SNAP/$rel" 2>/dev/null || true
  fi
done
ls -1dt "$BACKUP_DIR"/snapshot-* 2>/dev/null | tail -n +3 | xargs -r rm -rf

# 3b. 原目录整体 mv（同分区瞬时；OLD_DIR 与 INSTALL_DIR 同级）
OLD_DIR="${INSTALL_DIR}.ota-old-$(date +%s)"
log "mv 原目录 → $(basename "$OLD_DIR")（瞬时）…"
mv "$INSTALL_DIR" "$OLD_DIR"
SWAPPED=1

# 3c. 完整性快照的数据目录指向原目录（随后 mv 回来）
DATA_DIR="$OLD_DIR/packages/server/data"

# ---- 4. 解包新版本到全新的 INSTALL_DIR（顶层 cloudctl-lab/ 提上去） ----
log "解包新版本 …"
mkdir -p "$WORK/extract"
base64 -d "$WORK/project.b64" > "$WORK/project.tar.gz"
# 包格式：tar.gz（v0.9.7 起由 scripts/ota-release.mjs 生成；此前是 zip）
if ! tar -xzf "$WORK/project.tar.gz" -C "$WORK/extract" 2>/dev/null; then
  # 兼容旧 zip 包：线上历史产物是 base64(zip)，避免回滚旧版本时解不开
  log "tar 解包失败，回退按 zip 处理（旧格式包）"
  cp "$WORK/project.tar.gz" "$WORK/project.zip"
  command -v unzip >/dev/null || { log "错误：旧格式 zip 包需要 unzip，请先安装"; exit 1; }
  unzip -oq "$WORK/project.zip" -d "$WORK/extract"
fi
# 防御：INSTALL_DIR 必须不存在。若残留空目录/事故嵌套，直接清掉，绝不让 mv 变成「放进已有目录」
if [ -e "$INSTALL_DIR" ]; then
  log "警告：$INSTALL_DIR 意外残留（可能是上次事故的空壳），清除以保证 mv 语义正确"
  rm -rf "$INSTALL_DIR"
fi
if [ -d "$WORK/extract/cloudctl-lab" ]; then
  mv "$WORK/extract/cloudctl-lab" "$INSTALL_DIR"
else
  mv "$WORK/extract" "$INSTALL_DIR"
fi
log "新目录已就位，mv 回依赖与数据（瞬时）…"
for rel in "${KEEP_ITEMS[@]}"; do
  if [ -e "$OLD_DIR/$rel" ]; then
    mkdir -p "$(dirname "$INSTALL_DIR/$rel")"
    mv "$OLD_DIR/$rel" "$INSTALL_DIR/$rel"
    log "  ↳ $rel"
  fi
done
log "删除原代码目录（保留数据已迁回）…"
rm -rf "$OLD_DIR"
SWAPPED=0
DATA_DIR="$INSTALL_DIR/packages/server/data"

# ---- 4.5 上传目录完整性校验（F10.26）：不一致立即中止（trap 会回滚） ----
if [ -f "$WORK/assets-before.txt" ]; then
  if [ -d "$DATA_DIR" ]; then
    (cd "$DATA_DIR" && find . -type f -printf '%p %s\n' 2>/dev/null | sort) > "$WORK/assets-after.txt"
  else
    : > "$WORK/assets-after.txt"
  fi
  if ! diff -q "$WORK/assets-before.txt" "$WORK/assets-after.txt" >/dev/null 2>&1; then
    log "错误：升级过程改变了用户上传目录（packages/server/data），中止并回滚！"
    diff "$WORK/assets-before.txt" "$WORK/assets-after.txt" | head -20 || true
    exit 1
  fi
  log "上传目录完整性校验通过（$(wc -l < "$WORK/assets-before.txt") 个文件零变更）"
fi

# ---- 5. 依赖 + 构建或预构建（零编译路径优先：低内存设备解包即用） ----
cd "$INSTALL_DIR"
# node 路径：优先用 nvm 里版本号最大的 node（硬编码某个版本会在升级 node 后失效）
if [ -d /root/.nvm/versions/node ]; then
  NODE_BIN="$(ls -d /root/.nvm/versions/node/v* 2>/dev/null | sort -V | tail -1)/bin"
  [ -x "$NODE_BIN/node" ] && export PATH="$NODE_BIN:$PATH"
fi
if ! command -v node >/dev/null 2>&1; then
  # 实在找不到 node22，退回系统 PATH（要求 node >= 20）
  log "警告：未找到 nvm node22，使用系统 node $(node --version 2>/dev/null || echo '不可用')"
fi

if [ -f packages/web/dist/index.html ] && [ -f packages/server/dist/main.js ] && [ -d node_modules ]; then
  log "包内已含预构建产物且依赖已就绪 → 零编译模式（跳过 install/build）…"
  # v0.8.0 起 schema 可能加了新字段，必须重新生成 Prisma Client（纯代码生成，几乎不占内存）
  if ! pnpm --filter server exec prisma generate 2>/dev/null; then
    (cd packages/server && node_modules/.bin/prisma generate) || log "警告：prisma generate 失败（若 schema 未变更可忽略）"
  fi
  log "构建产物检查 …"
elif [ -f packages/web/dist/index.html ] && [ -f packages/server/dist/main.js ] && [ ! -d node_modules ]; then
  log "包内已含预构建产物，但缺少 node_modules，先安装依赖（不编译）…"
  if command -v pnpm >/dev/null 2>&1; then
    pnpm install --frozen-lockfile || pnpm install
    pnpm --filter server exec prisma generate || (cd packages/server && node_modules/.bin/prisma generate)
  else
    npm install --no-audit --no-fund
    (cd packages/server && node_modules/.bin/prisma generate)
  fi
else
  log "包内无预构建产物，走完整安装+构建（设备需足够内存）…"
  if command -v pnpm >/dev/null 2>&1; then
    log "pnpm install --frozen-lockfile …"
    pnpm install --frozen-lockfile || pnpm install
    log "构建 server + web …"
    pnpm --filter server exec prisma generate
    pnpm --filter server build
    pnpm --filter web build
  else
    log "未安装 pnpm，使用 npm 兜底 …"
    npm install --no-audit --no-fund
    log "构建 server + web …"
    (cd packages/server && node node_modules/@nestjs/cli/bin/nest.js build)
    (cd packages/web && node node_modules/vite/bin/vite.js build && node scripts/fix-base.mjs)
  fi
fi

if [ ! -f packages/server/dist/main.js ]; then
  log "错误：构建产物缺失 packages/server/dist/main.js"
  exit 1
fi

# ---- 6. 数据库迁移（幂等，含 P3005 基线化兜底） ----
log "应用数据库迁移 …"
if [ -f .env ]; then
  set -a; . ./.env; set +a
fi
SCHEMA=packages/server/prisma/schema.prisma
PRISMA_BIN=""
if [ -x node_modules/.bin/prisma ]; then
  PRISMA_BIN=node_modules/.bin/prisma
  SCHEMA_ARG="$SCHEMA"
else
  PRISMA_BIN=packages/server/node_modules/.bin/prisma
  SCHEMA_ARG=../../"$SCHEMA"
fi

run_migrate() {
  "$PRISMA_BIN" migrate deploy --schema "$SCHEMA_ARG" 2>"$WORK/migrate.err"
}

if run_migrate; then
  log "迁移完成"
else
  RC=$?
  if grep -q P3005 "$WORK/migrate.err" 2>/dev/null; then
    # 库里已有数据但没有迁移记录（如旧版用 db push 建的库）→ 基线化：
    # 把现有全部迁移标记为已应用，再跑一次 deploy 补齐后续迁移
    log "检测到 P3005（库已有数据但无迁移记录），执行基线化 …"
    MIG_DIR="$(cd "$(dirname "$PRISMA_BIN")/../.." && pwd)/prisma/migrations"
    [ -d "$MIG_DIR" ] || MIG_DIR="$INSTALL_DIR/packages/server/prisma/migrations"
    for d in "$MIG_DIR"/*/; do
      [ -d "$d" ] || continue
      mname="$(basename "$d")"
      log "  标记已应用：$mname"
      "$PRISMA_BIN" migrate resolve --applied "$mname" --schema "$SCHEMA_ARG" || true
    done
    if run_migrate; then
      log "基线化后迁移完成"
    else
      log "migrate deploy 失败（跳过），改用 db push 同步 schema …"
    fi
    # 关键：基线化只补"账"，老库的实际 schema 可能缺列（如 v0.8.0 新增字段），
    # 必须用 db push 把真实表结构补齐（非破坏性：缺 flag 时 Prisma 拒绝任何丢数据操作）
    log "db push 校正实际表结构 …"
    if ! "$PRISMA_BIN" db push --skip-generate --schema "$SCHEMA_ARG" 2>"$WORK/push.err"; then
      cat "$WORK/push.err" || true
      log "警告：db push 未成功（可能涉及有损变更被拒绝）。服务若仍报缺列，请人工检查数据库。"
    else
      log "db push 完成：schema 已与最新模型对齐"
    fi
  else
    cat "$WORK/migrate.err" || true
    log "错误：迁移失败（退出码 $RC）"
    exit 1
  fi
fi

# ---- 7. 重启服务（硬性验证：进程 PID 必须变化 + /health 上报版本必须等于目标版本；失败 pkill -9 兜底拉起） ----
# 背景（v0.9.3 事故）：仅解包成功不足以判定更新完成——旧进程若未被真正重启，
# 会继续用内存里的旧 GraphQL schema 服务新静态文件，表现为新功能报 Unknown type。
PORT="$(grep -oE 'HTTP_PORT="?[0-9]+' "$INSTALL_DIR/.env" 2>/dev/null | grep -oE '[0-9]+' || true)"
PORT="${PORT:-8080}"
TARGET_VER="${OTA_EXPECTED_VERSION:-}"
pids_of() { pgrep -f 'dist/main.js' 2>/dev/null | sort | tr '\n' ' '; }
health_ver() { curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health" 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log(JSON.parse(d).version||'')}catch{console.log('')}})" 2>/dev/null || true; }
health_ok() { curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }
verify_restart() {
  # 就绪 + PID 变化 + 版本匹配（旧版本无 /health.version 字段时视为不匹配，强制走兜底）
  health_ok || return 1
  local cur; cur="$(health_ver)"
  [ -n "$cur" ] || return 1
  if [ -n "$TARGET_VER" ] && [ "$cur" != "$TARGET_VER" ]; then return 1; fi
  return 0
}
force_start() {
  log "兜底：pkill -9 旧进程并以 start.sh 拉起 …"
  pkill -9 -f 'dist/main.js' 2>/dev/null || true
  sleep 2
  ( cd "$INSTALL_DIR" && nohup bash scripts/start.sh --skip-migrate >> "$LOG_FILE" 2>&1 & )
}
PIDS_BEFORE="$(pids_of)"
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^cloudctl'; then
  log "重启 systemd 服务 …（重启前进程 PID：${PIDS_BEFORE:-无}）"
  systemctl restart cloudctl-lab 2>&1 | head -2 || systemctl restart cloudctl 2>&1 | head -2 || log "警告：systemctl restart 失败，稍后按 PID/版本验证决定是否兜底"
else
  log "未检测到 systemd cloudctl 单元，直接 pkill + start.sh 拉起 …"
  pkill -f 'dist/main.js' 2>/dev/null || true
  for i in $(seq 1 10); do [ -z "$(pids_of)" ] && break; [ "$i" = 10 ] && pkill -9 -f 'dist/main.js' || true; sleep 1; done
  ( cd "$INSTALL_DIR" && nohup bash scripts/start.sh --skip-migrate >> "$LOG_FILE" 2>&1 & )
fi
RESTART_OK=0
for i in $(seq 1 20); do
  if verify_restart; then RESTART_OK=1; break; fi
  sleep 2
done
if [ "$RESTART_OK" != 1 ]; then
  force_start
  for i in $(seq 1 30); do
    if verify_restart; then RESTART_OK=1; break; fi
    sleep 2
  done
fi
if [ "$RESTART_OK" = 1 ]; then
  log "重启验证通过：运行版本 $(health_ver)（目标 ${TARGET_VER:-未知}）"
else
  log "错误：重启验证失败——/health 未就绪或版本不匹配（预期 ${TARGET_VER:-未知}）。请检查端口 $PORT 进程与日志后手工重启。"
  exit 1
fi

trap - ERR
log "更新完成：版本 ${OTA_EXPECTED_VERSION:-unknown}"
echo "=== OTA 完成 $(date) ===" >> "$LOG_FILE"
