#!/usr/bin/env bash
# =============================================================================
# OTA 更新脚本（由更新源以 /update-script 提供，签名清单里登记它的 sha256）
#
# 契约（与 packages/server/src/ota/ota.controller.ts 的 buildOtaWrapperScript 对齐）：
#   环境变量
#     OTA_PROJECT_SHA256   project.b64 的 sha256（来自已验签的 manifest）
#     OTA_EXPECTED_VERSION 目标版本号（来自已验签的 manifest）
#     OTA_SOURCE_URL       更新源根地址（https）
#     OTA_SHARE_CODE       可选 sharecode
#     CLOUDCTL_HOME        安装目录，默认 /opt/cloudctl
#     CLOUDCTL_SERVICE     systemd 服务名，默认 cloudctl
#
# 流程：下载 → 校验哈希 → 备份 → 解包到暂存目录 → 覆盖（保留 .env 与 data）→
#       装依赖 → 迁移 → 重启 → 健康检查 → 失败回滚
#
# 铁律：
#   1. 任何一步失败都回滚到备份，绝不留半成品；
#   2. 用户数据（.env、packages/server/prisma/data）永远不覆盖；
#   3. 哈希不符立刻退出，不执行任何解包动作。
# =============================================================================
set -euo pipefail

APP_DIR="${CLOUDCTL_HOME:-/opt/cloudctl}"
SERVICE="${CLOUDCTL_SERVICE:-cloudctl}"
SOURCE_URL="${OTA_SOURCE_URL:?OTA_SOURCE_URL 未设置}"
SHARE_CODE="${OTA_SHARE_CODE:-}"
PROJECT_SHA256="${OTA_PROJECT_SHA256:?OTA_PROJECT_SHA256 未设置}"
EXPECTED_VERSION="${OTA_EXPECTED_VERSION:?OTA_EXPECTED_VERSION 未设置}"
HEALTH_PORT="${HTTP_PORT:-8080}"
HEALTH_URL="http://127.0.0.1:${HEALTH_PORT}/health"

log() { echo "[$(date '+%F %T')] $*"; }

STAMP="$(date +%s)"
WORK_DIR="${APP_DIR}/.ota/${STAMP}"
BACKUP="${APP_DIR}/.ota/backup-${STAMP}.tar.gz"
STAGE="${WORK_DIR}/stage"

cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

mkdir -p "$WORK_DIR"

log "OTA 开始：目标版本 ${EXPECTED_VERSION}，安装目录 ${APP_DIR}"

# ---------- 1) 下载 project.b64 ----------
QS=""
[ -n "$SHARE_CODE" ] && QS="?sharecode=${SHARE_CODE}"
B64_FILE="${WORK_DIR}/project.b64"
log "下载 ${SOURCE_URL}/project.b64${QS}"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL --max-time 600 -o "$B64_FILE" "${SOURCE_URL}/project.b64${QS}"
else
  wget -q -O "$B64_FILE" "${SOURCE_URL}/project.b64${QS}"
fi

# ---------- 2) 校验哈希（先校验再解包） ----------
ACTUAL_SHA="$(sha256sum "$B64_FILE" | awk '{print $1}')"
if [ "$ACTUAL_SHA" != "$PROJECT_SHA256" ]; then
  log "FATAL: project.b64 sha256 不符（期望 ${PROJECT_SHA256}，实际 ${ACTUAL_SHA}）"
  exit 1
fi
log "哈希校验通过"

# ---------- 3) 备份当前版本 ----------
mkdir -p "${APP_DIR}/.ota"
if [ -d "$APP_DIR/packages" ]; then
  log "备份当前版本 → ${BACKUP}"
  tar -czf "$BACKUP" -C "$APP_DIR" \
    --exclude='.ota' --exclude='node_modules' --exclude='packages/server/prisma/data' \
    --exclude='.env' .
fi

rollback() {
  log "回滚：${BACKUP} → ${APP_DIR}"
  if [ -f "$BACKUP" ]; then
    tar -xzf "$BACKUP" -C "$APP_DIR" || true
    systemctl restart "$SERVICE" 2>/dev/null || true
    log "已回滚，服务已尝试重启"
  else
    log "没有备份可回滚（首次安装？）"
  fi
}
trap 'rollback' ERR

# ---------- 4) 解包到暂存目录 ----------
mkdir -p "$STAGE"
log "解包"
base64 -d "$B64_FILE" > "${WORK_DIR}/project.tar.gz"
tar -xzf "${WORK_DIR}/project.tar.gz" -C "$STAGE"

if [ ! -f "${STAGE}/packages/server/dist/main.js" ]; then
  log "FATAL: 包内缺少 packages/server/dist/main.js（发布产物未构建？）"
  exit 1
fi

# ---------- 5) 覆盖（保留用户数据） ----------
log "覆盖文件（保留 .env 与 prisma/data）"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete \
    --exclude='.env' \
    --exclude='.ota' \
    --exclude='packages/server/prisma/data' \
    "${STAGE}/" "${APP_DIR}/"
else
  # 无 rsync 时退化为 tar 管道，同样排除用户数据
  tar -czf "${WORK_DIR}/apply.tar.gz" -C "$STAGE" .
  tar -xzf "${WORK_DIR}/apply.tar.gz" -C "$APP_DIR" --skip-old-files
fi

# ---------- 6) 依赖 + 迁移 ----------
cd "$APP_DIR"
if [ -f pnpm-lock.yaml ] && command -v pnpm >/dev/null 2>&1; then
  log "安装依赖（frozen lockfile）"
  pnpm install --frozen-lockfile --prod=false
fi

PRISMA_BIN="node_modules/.bin/prisma"
[ -x "$PRISMA_BIN" ] || PRISMA_BIN="packages/server/node_modules/.bin/prisma"
if [ -x "$PRISMA_BIN" ]; then
  log "应用数据库迁移"
  "$PRISMA_BIN" migrate deploy --schema packages/server/prisma/schema.prisma
else
  log "WARN: 找不到 prisma CLI，跳过迁移（依赖若已预置可忽略）"
fi

# ---------- 7) 重启 + 健康检查 ----------
log "重启服务 ${SERVICE}"
if systemctl list-unit-files 2>/dev/null | grep -q "^${SERVICE}.service"; then
  systemctl restart "$SERVICE"
else
  log "WARN: 未找到 systemd 单元 ${SERVICE}，尝试直接重启进程"
  pkill -f 'packages/server/dist/main.js' 2>/dev/null || true
  sleep 1
  nohup bash scripts/start.sh --skip-migrate >>"${APP_DIR}/.ota/app.log" 2>&1 &
fi

log "健康检查 ${HEALTH_URL}"
ok=0
for _ in $(seq 1 30); do
  sleep 2
  if command -v curl >/dev/null 2>&1; then
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$HEALTH_URL" || true)"
  else
    code="$(wget -q -O /dev/null --server-response "$HEALTH_URL" 2>&1 | awk '/HTTP\//{print $2}' | tail -1 || true)"
  fi
  if [ "$code" = "200" ]; then ok=1; break; fi
done

if [ "$ok" -ne 1 ]; then
  log "FATAL: 健康检查失败（最后一次 HTTP ${code:-none}），触发回滚"
  rollback
  exit 1
fi

trap - ERR
log "OTA 完成：${EXPECTED_VERSION} 已上线"
