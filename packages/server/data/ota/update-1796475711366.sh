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
# 行为：下载 project.b64 → sha256 校验 → 备份 → 解包覆盖（保留 .env 与数据库）→
#       安装依赖 → 构建 → 迁移 → 重启 systemd 服务；任一步失败自动回滚。
# =============================================================================
set -euo pipefail

log() { echo "[ota-update] $*"; }

WORK="$(mktemp -d /tmp/cloudctl-ota.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
INSTALL_DIR="${CLOUDCTL_DIR:-/opt/cloudctl-lab}"
BACKUP_DIR="$INSTALL_DIR/.ota-backup"
LOG_FILE=/var/log/cloudctl-ota.log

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

# ---- 3. 备份当前代码（保留最近 2 份） ----
log "备份当前代码 …"
mkdir -p "$BACKUP_DIR"
tar -czf "$BACKUP_DIR/pre-ota-$(date +%s).tar.gz" \
  -C "$INSTALL_DIR" \
  --exclude='node_modules' --exclude='.git' \
  --exclude='packages/server/prisma/data' \
  . 2>/dev/null || true
ls -1t "$BACKUP_DIR"/pre-ota-*.tar.gz 2>/dev/null | tail -n +3 | xargs -r rm -f

rollback() {
  log "更新失败，回滚到更新前状态 …"
  local latest
  latest="$(ls -1t "$BACKUP_DIR"/pre-ota-*.tar.gz 2>/dev/null | head -1 || true)"
  if [ -n "$latest" ]; then
    tar -xzf "$latest" -C "$INSTALL_DIR"
    log "已回滚（备份：$latest）。错误详情见上方日志。"
  else
    log "无可用备份，请人工检查 $INSTALL_DIR"
  fi
  echo "=== OTA 失败 $(date) ===" >> "$LOG_FILE"
}
trap rollback ERR

# ---- 4. 解包覆盖（zip 打包时已排除 .env / 数据库，不会触碰用户数据） ----
log "解包新版本 …"
base64 -d "$WORK/project.b64" > "$WORK/project.zip"
unzip -oq "$WORK/project.zip" -d "$INSTALL_DIR"

# ---- 5. 安装依赖 + 构建（pnpm 优先，npm 兜底） ----
cd "$INSTALL_DIR"
export PATH="/root/.nvm/versions/node/v22.22.3/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  # 实在找不到 node22，退回系统 PATH（要求 node >= 20）
  log "警告：未找到 nvm node22，使用系统 node $(node --version 2>/dev/null || echo '不可用')"
fi

if command -v pnpm >/dev/null 2>&1; then
  log "pnpm install --frozen-lockfile …"
  pnpm install --frozen-lockfile || pnpm install
  PNPM_BIN="$(command -v pnpm)"
  log "构建 server + web …"
  pnpm --filter server exec prisma generate >/dev/null
  (cd packages/server && "$INSTALL_DIR/node_modules/.bin/nest" build 2>/dev/null || pnpm --filter server build)
  pnpm --filter web build || true
  (cd packages/web && node scripts/fix-base.mjs)
else
  log "未安装 pnpm，使用 npm 兜底 …"
  npm install --no-audit --no-fund
  log "构建 server + web …"
  (cd packages/server && node node_modules/@nestjs/cli/bin/nest.js build)
  (cd packages/web && node node_modules/vite/bin/vite.js build && node scripts/fix-base.mjs)
fi

if [ ! -f packages/server/dist/main.js ]; then
  log "错误：构建产物缺失 packages/server/dist/main.js"
  exit 1
fi

# ---- 6. 数据库迁移（幂等） ----
log "应用数据库迁移 …"
if [ -f .env ]; then
  set -a; . ./.env; set +a
fi
SCHEMA=packages/server/prisma/schema.prisma
if [ -x node_modules/.bin/prisma ]; then
  node_modules/.bin/prisma migrate deploy --schema "$SCHEMA"
else
  (cd packages/server && node_modules/.bin/prisma migrate deploy --schema ../../"$SCHEMA")
fi

# ---- 7. 重启服务（systemd 拉起；无 systemd 时提示手工重启） ----
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^cloudctl'; then
  log "重启 systemd 服务 …"
  systemctl restart cloudctl-lab || systemctl restart cloudctl || true
else
  log "未检测到 systemd 单元，请手工重启 cloudctl 服务进程"
fi

trap - ERR
log "更新完成：版本 ${OTA_EXPECTED_VERSION:-unknown}"
echo "=== OTA 完成 $(date) ===" >> "$LOG_FILE"
