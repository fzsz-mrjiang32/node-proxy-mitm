#!/usr/bin/env bash
# =============================================================================
# cloudctl 一键部署/升级（预构建通道：设备端零编译，低内存设备友好）
#
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/fzsz-mrjiang32/node-proxy-mitm/main/scripts/deploy.sh | bash
#
#   curl 直连拉不动时走镜像（脚本本身走镜像，脚本内下载也自动走镜像）：
#   curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/fzsz-mrjiang32/node-proxy-mitm/main/scripts/deploy.sh | bash
#
#   想固定版本（推荐，避免 main 变动带来意外）：
#   curl -fsSL https://github.com/fzsz-mrjiang32/node-proxy-mitm/releases/download/v0.9.9/deploy.sh \
#     | OTA_BASE='https://github.com/fzsz-mrjiang32/node-proxy-mitm/releases/download/v0.9.9' bash
#
# 环境变量（可选）：
#   OTA_BASE           更新源根地址（默认指向 v0.9.9 的 Release 目录）
#   CLOUDCTL_DIR       部署目录（默认自动探测，找不到就装到 /opt/cloudctl-lab）
#   OTA_DOWNLOAD_HOST  强制下载主机，如 https://gh-proxy.com（跳过交互提问）
#   OTA_MIRROR         自动镜像列表（逗号分隔）；off 关闭自动切换
#   OTA_INTERACTIVE    1=强制交互选源；0=从不提问（管道/定时任务里默认 0）
#
# 下载源交互（v0.9.9）：
#   `bash deploy.sh` 在本机终端直接跑时，会列出「直连 / 各镜像 / 自定义」让你选；
#   `curl … | bash` 时 stdin 被脚本自身占用，改从 /dev/tty 提问；没有终端就静默走自动切换。
#
# 与旧版 deploy-script 的差异：
#   1. 公钥改成「密钥环」：新旧两把任一把验过即通过，密钥轮换期不会全体失联
#   2. 验签失败区分「密钥不匹配」与「内容被篡改」，不再一律报“可能被篡改”
#   3. systemd 单元精确匹配（旧版 grep -qE '^cloudctl' 会误匹配 cloudctl-ota.timer）
#   4. HTTP_PORT 解析跳过注释行（旧版会把 `# HTTP_PORT=9090` 当真实端口）
#   5. 日志不可写时退回安装目录（旧版写 /var/log 失败会让重启静默挂掉）
#   6. 下载源可交互选择 + 直连失败自动换镜像（v0.9.9）
# =============================================================================
set -euo pipefail

OTA_BASE="${OTA_BASE:-https://github.com/fzsz-mrjiang32/node-proxy-mitm/releases/download/v0.9.9}"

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

# ---- 0. 下载源：交互选择 + 自动镜像 ----
# 信任链不受影响：manifest 走公钥环验签，project.b64 走已验签 manifest 里的 sha256。
# 镜像最多能让下载失败，无法让内容变假。
is_safe_url() { printf '%s' "$1" | grep -qE '^https?://[A-Za-z0-9._~:/-]+$'; }

OTA_MIRROR="${OTA_MIRROR:-https://gh-proxy.com/,https://ghfast.top/}"
case "$OTA_MIRROR" in
  off|none|0|'') AUTO_MIRRORS=() ;;
  *) IFS=',' read -r -a AUTO_MIRRORS <<< "$OTA_MIRROR" ;;
esac

DL_PREFIX=""
if [ -n "${OTA_DOWNLOAD_HOST:-}" ]; then
  if is_safe_url "${OTA_DOWNLOAD_HOST%/}"; then
    DL_PREFIX="${OTA_DOWNLOAD_HOST%/}"
    log "按 OTA_DOWNLOAD_HOST 指定下载主机：$DL_PREFIX"
  else
    log "警告：OTA_DOWNLOAD_HOST 不是合法的 http(s) 地址，忽略"
  fi
fi

host_label() { if [ -z "$1" ]; then printf '直连'; else printf '%s' "$(printf '%s' "$1" | sed -E 's#^https?://##; s#/+$##')"; fi; }
wrap_url() { if [ -z "$1" ]; then printf '%s' "$2"; else printf '%s/%s' "$1" "$2"; fi; }

# 交互输入：优先 stdin，其次 /dev/tty
# `curl … | bash` 时 stdin 是脚本自身，直接 read 会吞掉脚本文本，必须走 /dev/tty；
# 用动态 fd 打开（`exec 3</dev/tty` 在部分环境会 Bad file descriptor）
TTY_FD=""
open_tty() { exec {TTY_FD}<>/dev/tty 2>/dev/null; }

can_ask() {
  case "${OTA_INTERACTIVE:-}" in
    1) return 0 ;;
    0) return 1 ;;
  esac
  [ -t 0 ] && [ -t 1 ] && return 0
  open_tty && { exec {TTY_FD}>&-; return 0; }
  return 1
}

ask() {
  local prompt="$1" var="$2" ans=""
  if [ -t 0 ]; then
    printf '%s' "$prompt"; IFS= read -r ans || ans=""
  elif open_tty; then
    printf '%s' "$prompt" >&"$TTY_FD"; IFS= read -r ans <&"$TTY_FD" || ans=""; exec {TTY_FD}>&-
  else
    printf '%s' "$prompt" >&2
  fi
  eval "$var=\$ans"
}

say() { printf '%s\n' "$*"; }

choose_download_host() {
  [ -n "$DL_PREFIX" ] && return 0
  can_ask || return 0

  local candidates=() labels=() i choice custom orig_host m
  orig_host="$(printf '%s' "$OTA_BASE" | sed -E 's#^https?://##; s#/.*##')"
  candidates+=("")
  labels+=("直连 GitHub（$orig_host）")
  for m in "${AUTO_MIRRORS[@]}"; do
    m="${m%/}"
    is_safe_url "$m" || continue
    candidates+=("$m")
    labels+=("镜像 $(host_label "$m")")
  done
  candidates+=("__custom__")
  labels+=("手动输入镜像地址（例如 https://gh-proxy.com）")
  local total=$(( ${#labels[@]} + 1 ))

  say ""
  say "[deploy] 请选择下载源（GitHub 直连超时或较慢时，可换镜像）："
  for i in "${!labels[@]}"; do
    say "$(printf '  %2d) %s' "$((i + 1))" "${labels[$i]}")"
  done
  say "$(printf '  %2d) 跳过选择，自动尝试（直连失败依次换镜像）' "$total")"

  local tries
  for tries in 1 2 3; do
    ask "$(printf '请输入编号 [默认 %d]: ' "$total")" choice
    choice="${choice:-$total}"
    if ! printf '%s' "$choice" | grep -qE '^[0-9]+$'; then
      log "请输入数字编号"
      continue
    fi
    if [ "$choice" -lt 1 ] || [ "$choice" -gt "$total" ]; then
      log "编号超出范围（1-$total）"
      continue
    fi
    [ "$choice" = "$total" ] && { log "使用自动切换（直连 → 镜像）"; return 0; }
    local picked="${candidates[$((choice - 1))]}"
    if [ "$picked" = "__custom__" ]; then
      ask "请输入镜像前缀（形如 https://gh-proxy.com，留空取消）: " custom
      custom="${custom%/}"
      if [ -z "$custom" ]; then
        log "已取消自定义，改为自动切换"
        return 0
      fi
      if ! is_safe_url "$custom"; then
        log "地址不合法（只允许 http/https、字母数字与 . _ ~ : / -），请重新输入"
        continue
      fi
      picked="$custom"
    fi
    DL_PREFIX="$picked"
    log "已选择下载源：$(host_label "$DL_PREFIX")"
    return 0
  done
  log "多次输入无效，改用自动切换"
  return 0
}

# 逐个候选源下载，成功返回 0
download_file() {
  local rel="$1" dst="$2" maxsec="$3" desc="${4:-$1}"
  local prefixes=() m
  if [ -n "$DL_PREFIX" ]; then
    prefixes+=("$DL_PREFIX")
    for m in "${AUTO_MIRRORS[@]}"; do
      m="${m%/}"
      is_safe_url "$m" || continue
      [ "$m" = "$DL_PREFIX" ] && continue
      prefixes+=("$m")
    done
  else
    prefixes+=("")
    for m in "${AUTO_MIRRORS[@]}"; do
      m="${m%/}"
      is_safe_url "$m" || continue
      prefixes+=("$m")
    done
  fi

  local prefix url attempt=0
  for prefix in "${prefixes[@]}"; do
    attempt=$((attempt + 1))
    url="$(wrap_url "$prefix" "$OTA_BASE/$rel")"
    [ "$attempt" -gt 1 ] && log "  换源重试：$(host_label "$prefix")"
    if curl -fL --retry 1 --retry-delay 1 --connect-timeout 10 --max-time "$maxsec" \
        --speed-time 20 --speed-limit 1024 -o "$dst" "$url" 2>/dev/null && [ -s "$dst" ]; then
      [ "$attempt" -gt 1 ] && log "  ✓ 已通过 $(host_label "$prefix") 下载 $desc"
      return 0
    fi
    log "  ✗ $(host_label "$prefix") 下载 $desc 失败"
  done
  return 1
}

choose_download_host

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
# v0.10.0 G3：独立的 upload 目录（若存在）同样备份，确保升级零丢失
for up in "$DIR/packages/server/upload" "$DIR/packages/server/data/upload" "$DIR/upload"; do
  if [ -d "$up" ]; then
    cp -a "$up" "$BK/upload.$(basename "$up").$TS"
    log "已备份 upload 目录：$up"
  fi
done
log "已备份 .env 与数据库到 $BK/"

# ---- 3. 下载 manifest 并验签（ed25519 密钥环）+ 取 sha256 ----
WORK="$(mktemp -d /tmp/cloudctl-deploy.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

download_file manifest.json "$WORK/manifest.json" 60 manifest.json \
  || die "下载 manifest.json 失败（所有源都不可用；可用 OTA_DOWNLOAD_HOST=https://gh-proxy.com 指定镜像，或改 OTA_MIRROR）"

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

download_file update-script "$WORK/update.sh" 60 update-script \
  || die "下载 update-script 失败"
if ! echo "$USHA  $WORK/update.sh" | sha256sum -c - >/dev/null 2>&1; then
  # 镜像返回错误页时这里会命中：换源再下一次
  log "⚠️ update-script 与已验签 manifest 不一致，换源重试 …"
  rm -f "$WORK/update.sh"; DL_PREFIX=""
  download_file update-script "$WORK/update.sh" 60 update-script || die "换源后仍无法下载 update-script"
  echo "$USHA  $WORK/update.sh" | sha256sum -c - >/dev/null 2>&1 \
    || die "update-script sha256 不匹配（与已验签的 manifest 不一致，镜像内容可疑）"
fi
log "update-script 校验通过"

# ---- 4. 执行更新（update.sh 负责：下载 project.b64 → 校验 → 备份 → 解包 → 预构建直用/兜底编译 → 迁移） ----
log "执行更新（零编译优先）…"
# 把选定的下载源与镜像列表透传给 update.sh：project.b64 体积最大，
# 沿用同一个源可以避免「manifest 走镜像、大包又回直连」的二次超时
OTA_SOURCE_URL="$OTA_BASE" \
OTA_PROJECT_SHA256="$PSHA" \
OTA_EXPECTED_VERSION="$VERSION" \
OTA_DOWNLOAD_HOST="$DL_PREFIX" \
OTA_MIRROR="$OTA_MIRROR" \
OTA_INTERACTIVE=0 \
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
