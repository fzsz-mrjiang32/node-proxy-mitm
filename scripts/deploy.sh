#!/usr/bin/env bash
# =============================================================================
# cloudctl 一键部署/升级（预构建通道：设备端零编译，低内存设备友好）
#
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/fzsz-mrjiang32/node-proxy-mitm/main/scripts/deploy.sh | bash
#
#   想固定版本（推荐，避免 main 变动带来意外）：
#   curl -fsSL https://github.com/fzsz-mrjiang32/node-proxy-mitm/releases/download/v0.9.7/deploy.sh \
#     | OTA_BASE='https://github.com/fzsz-mrjiang32/node-proxy-mitm/releases/download/v0.9.7' bash
#
# 环境变量（可选）：
#   OTA_BASE      更新源根地址（默认指向 v0.9.7 的 Release 目录）
#   CLOUDCTL_DIR  部署目录（默认自动探测，找不到就装到 /opt/cloudctl-lab）
#
# 与旧版 deploy-script 的差异：
#   1. 公钥改成「密钥环」：新旧两把任一把验过即通过，密钥轮换期不会全体失联
#   2. 验签失败区分「密钥不匹配」与「内容被篡改」，不再一律报“可能被篡改”
#   3. systemd 单元精确匹配（旧版 grep -qE '^cloudctl' 会误匹配 cloudctl-ota.timer）
#   4. HTTP_PORT 解析跳过注释行（旧版会把 `# HTTP_PORT=9090` 当真实端口）
#   5. 日志不可写时退回安装目录（旧版写 /var/log 失败会让重启静默挂掉）
# =============================================================================
set -euo pipefail

OTA_BASE="${OTA_BASE:-https://github.com/fzsz-mrjiang32/node-proxy-mitm/releases/download/v0.9.7}"

# OTA 签名公钥环（ed25519 SPKI base64；与 packages/server 内嵌一致）
#   第 1 把：v0.7.x 起的历史密钥
#   第 2 把：v0.9.7 起启用的发布密钥
PUBKEYS=(
  'MCowBQYDK2VwAyEAro2arlRLmDl9coQlLlbEAe7n4O7PbS75ByxFnuCSUlg='
  'MCowBQYDK2VwAyEAwW76yMhY/syZcNepd5lsaAlXNy+b39SjmheT33tH3QM='
)

log() { echo "[deploy $(date '+%m-%d %H:%M:%S')] $*"; }
die() { log "错误：$*"; exit 1; }

command -v curl >/dev/null || die "缺 curl，请先安装"
command -v node >/dev/null || die "缺 node（请先安装 Node.js ≥20）"

# ---- 1. 定位部署目录 ----
DIR="${CLOUDCTL_DIR:-}"
if [ -z "$DIR" ]; then
  for c in /opt/cloudctl-lab /opt/cloudctl /root/node-proxy-mitm /root/cloudctl "$HOME/node-proxy-mitm" /srv/cloudctl; do
    if [ -d "$c" ] && { [ -f "$c/package.json" ] || [ -f "$c/.env" ]; }; then DIR="$c"; break; fi
  done
fi
DIR="${DIR:-/opt/cloudctl-lab}"
mkdir -p "$DIR"
log "部署目录：$DIR"
log "更新源：$OTA_BASE"

# ---- 2. 备份 .env 与数据库（含用户上传目录 rule-assets） ----
BK=/tmp/cloudctl-backup
mkdir -p "$BK"
TS="$(date +%s)"
[ -f "$DIR/.env" ] && cp "$DIR/.env" "$BK/.env.$TS"
[ -d "$DIR/packages/server/prisma/data" ] && cp -a "$DIR/packages/server/prisma/data" "$BK/data.$TS"
if [ -d "$DIR/packages/server/data" ]; then
  cp -a "$DIR/packages/server/data" "$BK/rule-assets.$TS"
  log "已备份上传目录 rule-assets（$(find "$DIR/packages/server/data" -type f 2>/dev/null | wc -l) 个文件）"
fi
log "已备份 .env 与数据库到 $BK/"

# ---- 3. 下载 manifest 并验签（ed25519 密钥环）+ 取 sha256 ----
WORK="$(mktemp -d /tmp/cloudctl-deploy.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

curl -fsSL --max-time 60 "$OTA_BASE/manifest.json" -o "$WORK/manifest.json" \
  || die "下载 manifest.json 失败（网络不通或被墙？可换 OTA_BASE）"

# 每把公钥一个 PEM 文件
i=0
for k in "${PUBKEYS[@]}"; do
  printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$k" > "$WORK/pub.$i.pem"
  i=$((i + 1))
done

VERINFO="$(node -e '
const { verify } = require("crypto");
const fs = require("fs");
const [mf, ...pems] = process.argv.slice(1);
const m = JSON.parse(fs.readFileSync(mf, "utf8"));
const uSha = m.files["update.sh"] || "";
const pSha = m.files["project.b64"] || "";
if (!uSha || !pSha) { console.error("manifest 缺 files 字段"); process.exit(2); }
const msg = [m.version, m.generatedAt, uSha, pSha].join("\n");
let ok = false;
for (const p of pems) {
  try {
    if (verify(null, Buffer.from(msg, "utf8"), fs.readFileSync(p, "utf8"), Buffer.from(m.signature, "base64"))) { ok = true; break; }
  } catch (e) { /* 单把钥匙格式异常不影响其它 */ }
}
if (!ok) process.exit(3);
console.log(m.version + " " + uSha + " " + pSha);
' "$WORK/manifest.json" "$WORK"/pub.*.pem)" || {
  rc=$?
  if [ "$rc" = 3 ]; then
    die "manifest 验签失败：签名与内置公钥环都不匹配。
  可能原因：(a) 该发布包由其它私钥签名；(b) 包被篡改。
  若你确认版本正确，检查实例的 OTA_SIGN_PUBKEY 是否包含发布方公钥。"
  fi
  die "manifest 解析失败（返回码 $rc）"
}
read -r VERSION USHA PSHA <<<"$VERINFO"
log "验签通过：目标版本 $VERSION"

curl -fsSL --max-time 60 "$OTA_BASE/update-script" -o "$WORK/update.sh" \
  || die "下载 update-script 失败"
echo "$USHA  $WORK/update.sh" | sha256sum -c - >/dev/null 2>&1 \
  || die "update-script sha256 不匹配（与已验签的 manifest 不一致）"
log "update-script 校验通过"

# ---- 4. 执行更新（update.sh 负责：下载 project.b64 → 校验 → 备份 → 解包 → 预构建直用/兜底编译 → 迁移） ----
log "执行更新（零编译优先）…"
OTA_SOURCE_URL="$OTA_BASE" \
OTA_PROJECT_SHA256="$PSHA" \
OTA_EXPECTED_VERSION="$VERSION" \
CLOUDCTL_DIR="$DIR" bash "$WORK/update.sh"

# ---- 5. 重启（systemd 精确匹配；否则 pkill 后 nohup 拉起） ----
SVC=""
if command -v systemctl >/dev/null 2>&1; then
  # 精确找单元名：cloudctl.service / cloudctl-xxx.service，但排除 timer/path/socket
  SVC="$(systemctl list-unit-files --type=service --no-legend 2>/dev/null \
    | awk '{print $1}' | grep -E '^cloudctl[^.]*\.service$' | head -1 || true)"
fi

LOG_FILE=/var/log/cloudctl-deploy.log
if ! ( : >> "$LOG_FILE" ) 2>/dev/null; then
  LOG_FILE="$DIR/.ota-deploy.log"
  mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
fi

if [ -n "$SVC" ]; then
  log "通过 systemd 重启 $SVC …"
  systemctl restart "$SVC"
else
  log "停旧进程并 nohup 启动（日志 $LOG_FILE）…"
  pkill -f "dist/main.js" 2>/dev/null || true
  for i in $(seq 1 10); do
    pgrep -f "dist/main.js" >/dev/null 2>&1 || break
    [ "$i" = 10 ] && pkill -9 -f "dist/main.js" 2>/dev/null || true
    sleep 1
  done
  ( cd "$DIR" && nohup bash scripts/start.sh --skip-migrate >> "$LOG_FILE" 2>&1 & )
  disown 2>/dev/null || true
  sleep 3
  pgrep -f "dist/main.js" >/dev/null 2>&1 || die "新进程未启动，查看日志：tail -30 $LOG_FILE"
fi

# ---- 6. 健康检查 + 版本验证 ----
# 端口解析：跳过注释行与空行，取最后一次出现
PORT="$(grep -vE '^\s*#' "$DIR/.env" 2>/dev/null \
  | grep -oE '^HTTP_PORT=["'"'"']?[0-9]+' | grep -oE '[0-9]+' | tail -1 || true)"
PORT="${PORT:-8080}"

health_ver() {
  curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health" 2>/dev/null \
    | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log(JSON.parse(d).version||'')}catch{console.log('')}})" 2>/dev/null || true
}

log "等待服务就绪（端口 $PORT）…"
OK=0
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then OK=1; break; fi
  sleep 2
done
[ "$OK" = 1 ] || die "健康检查超时。查看日志：journalctl -u ${SVC:-cloudctl} -n 50 或 tail -50 $LOG_FILE"

# 版本验证：旧进程若未被真正重启（v0.9.3 事故），会继续用旧 schema 服务——必须拦下
RUN_VER="$(health_ver)"
if [ -n "$RUN_VER" ] && [ "$RUN_VER" != "$VERSION" ]; then
  log "⚠️ 运行版本 $RUN_VER ≠ 目标 $VERSION——旧进程未被重启，强制 pkill -9 后拉起 …"
  pkill -9 -f "dist/main.js" 2>/dev/null || true
  sleep 2
  ( cd "$DIR" && nohup bash scripts/start.sh --skip-migrate >> "$LOG_FILE" 2>&1 & )
  OK=0
  for i in $(seq 1 30); do
    RUN_VER="$(health_ver)"
    if [ "$RUN_VER" = "$VERSION" ]; then OK=1; break; fi
    sleep 2
  done
  [ "$OK" = 1 ] || die "重启后运行版本仍不匹配（当前 ${RUN_VER:-未知}）。请手工检查进程与日志。"
fi

log "✅ 部署完成：http://127.0.0.1:$PORT （运行版本 ${RUN_VER:-$VERSION}，零编译）"
exit 0
