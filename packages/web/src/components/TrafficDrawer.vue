<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { banIp, unbanIp } from '../api';
import { ArrowDown } from '@element-plus/icons-vue';
// Monaco 体积较大，按需加载：只有真正打开详情抽屉时才拉取编辑器 chunk
const CodeViewer = defineAsyncComponent(() => import('./CodeViewer.vue'));
import ReplayPanel from './ReplayPanel.vue';
import GenerateRuleDialog from './GenerateRuleDialog.vue';
import { copyText, gql } from '../api';
import { withBase } from '../base';
import { t } from '../i18n';
import { useIsMobile } from '../composables/useMedia';
import { formatBytes, formatMs, formatTime } from '../utils/time';
import { scaleValue } from '../utils/scale';
import type { TrafficRow } from '../types';

const props = defineProps<{ modelValue: boolean; row: TrafficRow | null; banned?: boolean }>();

/** 抽屉内封禁状态：初始值来自父级 bannedSet（权威状态），点过封/解封后本地切换 */
const drawerBanned = ref(false);
watch(
  () => [props.row?.id, props.banned] as const,
  () => {
    drawerBanned.value = props.banned === true;
  },
  { immediate: true },
);

const emit = defineEmits<{ 'update:modelValue': [boolean]; select: [TrafficRow]; 'banned-change': [string, boolean] }>();

async function toggleBan(ip: string): Promise<void> {
  if (!ip) return;
  if (!drawerBanned.value) {
    // 封禁前选择处置方式：默认全局配置由后端决定，这里显式给两个选项
    banIpDialog.value = ip;
    return;
  }
  try {
    await ElMessageBox.confirm(t('traffic.unbanConfirm', { ip }), t('traffic.banIpTitle'), { type: 'warning' });
    await unbanIp(ip);
    drawerBanned.value = false;
    emit('banned-change', ip, false);
    ElMessage.success(t('traffic.unbanDone'));
  } catch (e) {
    if (e !== 'cancel' && e !== 'close' && e instanceof Error) ElMessage.error(e.message);
  }
}

/** 封禁方式选择弹窗 */
const banIpDialog = ref('');
const banMethod = ref<'drop' | 'status403'>('drop');
const banDialogOpen = computed({
  get: () => banIpDialog.value !== '',
  set: (v: boolean) => {
    if (!v) banIpDialog.value = '';
  },
});

async function confirmBan(): Promise<void> {
  const ip = banIpDialog.value;
  if (!ip) return;
  try {
    await banIp(ip, t('traffic.banReason'), banMethod.value);
    drawerBanned.value = true;
    emit('banned-change', ip, true);
    banIpDialog.value = '';
    ElMessage.success(t('traffic.banDone', { ip }));
  } catch (e) {
    if (e instanceof Error) ElMessage.error(e.message);
  }
}

const isMobile = useIsMobile();

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const replayOpen = ref(false);
const ruleOpen = ref(false);

/** 时间线缩放：线性 = 真实毫秒比例；对数 = log1p，保证 1ms 的段也看得见 */
const scale = ref<'linear' | 'log'>('linear');

const reqOpen = ref(true);
const respOpen = ref(true);
const reqHdrOpen = ref(false);
const respHdrOpen = ref(false);

/* ---------------- 单点回溯：同路径历史 ---------------- */
const historyRows = ref<TrafficRow[]>([]);
const historyAnchor = ref(0);
const historyLoading = ref(false);
/** 默认折叠：历史请求是额外一次查询，展开时才发 */
const historyOpen = ref(false);
const historyLoaded = ref(false);

const HISTORY_QUERY = `query Near($id: ID!, $radius: Int) {
  trafficNear(id: $id, radius: $radius) {
    anchorIndex
    items {
      id ts method path query status
      durationMs matchedRuleId matchedRuleName upstreamUrl contentType bodyIsBinary
      timingRuleMs timingUpstreamMs timingBodyMs reqSize respSize errorType errorMessage
      clientIp clientIpGeo upstreamIp upstreamPort httpVersion tlsVersion
      timingDnsMs timingTcpMs timingTlsMs timingTtfbMs timingDownloadMs
      reqContentType userName accountKey deviceKey tokenHash kind siteName siteId
    }
  }
}`;

async function loadHistory(id: string): Promise<void> {
  historyLoading.value = true;
  try {
    const r = await gql<{ trafficNear: { items: TrafficRow[]; anchorIndex: number | null } }>(HISTORY_QUERY, {
      id,
      radius: 12,
    });
    historyRows.value = r.trafficNear.items;
    historyAnchor.value = r.trafficNear.anchorIndex ?? 0;
    historyLoaded.value = true;
  } catch {
    historyRows.value = [];
  } finally {
    historyLoading.value = false;
  }
}

async function toggleHistory(): Promise<void> {
  historyOpen.value = !historyOpen.value;
  if (historyOpen.value && !historyLoaded.value && props.row?.id) await loadHistory(props.row.id);
}

function pickHistory(row: TrafficRow): void {
  if (row.id === props.row?.id) return;
  emit('select', row);
  const body = document.querySelector('.traffic-drawer .drawer-body');
  body?.scrollTo({ top: 0, behavior: 'smooth' });
}

const DETAIL_QUERY = `query Detail($id: ID!) {
  trafficDetail(id: $id) {
    id ts method path query reqHeaders reqBody status respHeaders respBody
    durationMs matchedRuleId matchedRuleName upstreamUrl contentType bodyIsBinary
    timingRuleMs timingUpstreamMs timingBodyMs reqSize respSize errorType errorMessage
    clientIp clientIpGeo upstreamIp upstreamPort httpVersion tlsVersion
    timingDnsMs timingTcpMs timingTlsMs timingTtfbMs timingDownloadMs
    reqContentType userName accountKey deviceKey tokenHash kind siteName siteId
  }
}`;

/** 详情按需拉取：列表接口不再传请求/响应体，点开抽屉后补一次 */
async function loadDetail(id: string): Promise<void> {
  try {
    const d = await gql<{ trafficDetail: TrafficRow }>(DETAIL_QUERY, { id });
    if (props.row?.id !== id) return;
    Object.assign(props.row, d.trafficDetail);
  } catch {
    /* 详情失败时保留列表已有字段 */
  }
}

watch(
  () => props.row?.id,
  (id) => {
    historyRows.value = [];
    historyAnchor.value = 0;
    historyLoaded.value = false;
    historyOpen.value = false;
    if (id) {
      void loadDetail(id);
    }
  },
  { immediate: true },
);

interface HeaderPair {
  key: string;
  value: string;
}

function parseHeaders(raw: string | null | undefined): HeaderPair[] {
  if (!raw) return [];
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    return Object.entries(obj).map(([key, value]) => ({
      key,
      value: Array.isArray(value) ? value.join(', ') : String(value),
    }));
  } catch {
    return [];
  }
}

const reqHeaders = computed(() => parseHeaders(props.row?.reqHeaders));
const respHeaders = computed(() => parseHeaders(props.row?.respHeaders));

function looksJson(text: string | null | undefined): boolean {
  if (!text) return false;
  const s = text.trim();
  if (!s.startsWith('{') && !s.startsWith('[')) return false;
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

function pretty(text: string | null | undefined): string {
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function languageOf(contentType: string | null, body: string | null): string {
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('json') || looksJson(body)) return 'json';
  if (ct.includes('html')) return 'html';
  if (ct.includes('xml')) return 'xml';
  if (ct.includes('javascript') || ct.includes('ecmascript')) return 'javascript';
  return 'plaintext';
}

const reqBodyText = computed(() => pretty(props.row?.reqBody));
const respBodyText = computed(() => pretty(props.row?.respBody));
const reqLanguage = computed(() => languageOf(props.row?.reqContentType ?? null, props.row?.reqBody ?? null));
const respLanguage = computed(() => languageOf(props.row?.contentType ?? null, props.row?.respBody ?? null));

function shortCt(ct: string | null): string {
  if (!ct) return '';
  return ct.split(';')[0].trim();
}

function headerValue(pairs: HeaderPair[], name: string): string {
  return pairs.find((p) => p.key.toLowerCase() === name)?.value ?? '';
}

const respEncoding = computed(() => headerValue(respHeaders.value, 'content-encoding') || '—');

const isAuthKind = computed(() => props.row?.kind === 'auth');

/** 命中规则展示：优先规则名（可读），规则已删时回落显示 id */
const ruleLabel = computed(() => {
  if (!props.row?.matchedRuleId) return '';
  return props.row.matchedRuleName || props.row.matchedRuleId.slice(0, 12);
});

const statusClass = computed(() => {
  const s = props.row?.status ?? 0;
  if (s >= 500) return 'pill--bad';
  if (s >= 400) return 'pill--warn';
  return 'pill--ok';
});

const upstreamHost = computed(() => {
  const url = props.row?.upstreamUrl;
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
});

const identity = computed(() => {
  const r = props.row;
  if (!r) return t('detail.noIdentity');
  const parts: string[] = [];
  if (r.userName) parts.push(r.userName);
  // accountKey 与 deviceKey 相同时说明是历史占位行（当年拿设备号顶替账号），
  // 这种只在下面以「设备」展示，不能再贴上 uid 标签
  if (r.accountKey && r.accountKey !== r.deviceKey) parts.push(`uid ${r.accountKey}`);
  if (r.deviceKey) parts.push(`${t('detail.device')} ${r.deviceKey}`);
  if (r.tokenHash) parts.push(`token ${r.tokenHash.slice(0, 8)}`);
  return parts.length ? parts.join(' · ') : t('detail.noIdentity');
});

/* ---------------------------------- 时间线 --------------------------------- */
interface Seg {
  key: string;
  label: string;
  startMs: number;
  endMs: number;
  ms: number;
  color: string;
}

const segments = computed<Seg[]>(() => {
  const r = props.row;
  if (!r) return [];
  const dns = r.timingDnsMs ?? 0;
  const tcp = r.timingTcpMs ?? 0;
  const tls = r.timingTlsMs ?? 0;
  const ttfb = r.timingTtfbMs ?? 0;
  const dl = r.timingDownloadMs ?? 0;

  const out: Seg[] = [];
  let cursor = 0;
  const push = (key: string, label: string, ms: number, color: string): void => {
    const startMs = cursor;
    cursor += Math.max(0, ms);
    out.push({ key, label, startMs, endMs: cursor, ms: Math.max(0, ms), color });
  };

  if (dns > 0) push('dns', t('detail.dns'), dns, '#8b5cf6');
  if (tcp > 0) push('tcp', t('detail.tcp'), tcp, '#0ea5e9');
  if (tls > 0) push('tls', t('detail.tls'), tls, '#ec4899');
  if (ttfb > 0 || out.length === 0) push('ttfb', t('detail.ttfb'), ttfb, '#f59e0b');
  // 走过上游或有下载耗时都渲染下载段（小响应四舍五入后为 0，也保留）
  if (dl > 0 || r.upstreamUrl) push('dl', t('detail.downloadPhase'), dl, '#22c55e');
  return out;
});

/** clientIpGeo 可能是纯文本，也可能是 JSON 文本（后端统一存字符串） */
function geoText(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      return [obj.country, obj.region, obj.city].filter((v) => typeof v === 'string' && v).join(' ');
    }
    return typeof parsed === 'string' ? parsed : '';
  } catch {
    return raw;
  }
}

const totalMs = computed(() => {
  const r = props.row;
  if (!r) return 1;
  const last = segments.value.at(-1);
  return Math.max(1, r.durationMs, last?.endMs ?? 0);
});

function barStyle(seg: Seg): Record<string, string> {
  const total = totalMs.value;
  const mode = scale.value;
  const left = scaleValue(seg.startMs, 0, total, mode) * 100;
  const right = scaleValue(seg.endMs, 0, total, mode) * 100;
  return { left: `${left}%`, width: `${Math.max(right - left, 1.2)}%`, background: seg.color };
}

function segTitle(seg: Seg): string {
  return `${seg.label} · ${seg.startMs}ms → ${seg.endMs}ms`;
}

/* ---------------------------------- 操作 ---------------------------------- */
const curl = computed(() => {
  const r = props.row;
  if (!r) return '';
  const url = `${location.origin}/${r.path}${r.query ? `?${r.query}` : ''}`;
  const lines = [`curl -X ${r.method} '${url}'`];
  for (const h of reqHeaders.value) {
    if (['host', 'content-length', 'connection', 'accept-encoding'].includes(h.key.toLowerCase())) continue;
    lines.push(`  -H '${h.key}: ${h.value}'`);
  }
  if (r.reqBody) lines.push(`  --data '${String(r.reqBody).replace(/'/g, "'\\''")}'`);
  return lines.join(' \\\n');
});

async function copyCurl(): Promise<void> {
  await copyText(curl.value);
  ElMessage.success(t('common.copied'));
}

function downloadRaw(): void {
  if (!props.row) return;
  window.open(withBase(`/raw/${props.row.id}`), '_blank');
}

// 切换记录时重置折叠状态，避免上一条的展开状态残留
watch(
  () => props.row?.id,
  () => {
    reqOpen.value = true;
    respOpen.value = true;
    reqHdrOpen.value = false;
    respHdrOpen.value = false;
    scale.value = 'linear';
  },
);
</script>

<template>
  <el-drawer
    v-model="visible"
    :direction="isMobile ? 'btt' : 'rtl'"
    :size="isMobile ? '100%' : '820px'"
    :with-header="true"
    class="traffic-drawer"
  >
    <template #header>
      <div v-if="row" class="dhead">
        <span class="pill pill--mono">{{ row.method }}</span>
        <span v-if="isAuthKind" class="mono dpath">{{ t('traffic.authRequest') }}</span>
        <span v-else class="mono dpath ellipsis">/{{ row.path }}</span>
        <span class="pill" :class="statusClass">{{ row.status }}</span>
        <span class="mono muted">{{ formatTime(row.ts) }}</span>
      </div>
      <div v-else class="dhead">
        <span class="mono muted">{{ t('detail.title') }}</span>
      </div>
    </template>

    <div v-if="row" class="drawer-body">
      <!-- 1. 连接面板 -->
      <section class="conn">
        <div class="conn-cell">
          <span class="label">{{ t('detail.client') }}</span>
          <span class="mono">{{ row.clientIp || '—' }}</span>
          <span v-if="geoText(row.clientIpGeo)" class="geo mono muted">{{ geoText(row.clientIpGeo) }}</span>
          <el-button
            v-if="row.clientIp"
            link
            size="small"
            :type="drawerBanned ? 'warning' : 'danger'"
            class="ip-ban-btn"
            @click="toggleBan(row.clientIp)"
          >
            {{ drawerBanned ? t('traffic.unbanIp') : t('traffic.banIp') }}
          </el-button>
        </div>
        <div class="conn-cell">
          <span class="label">{{ t('detail.upstream') }}</span>
          <span class="mono">
            {{ row.upstreamIp || '—' }}{{ row.upstreamPort ? `:${row.upstreamPort}` : '' }}
            <span v-if="upstreamHost" class="muted"> · {{ upstreamHost }}</span>
            <span v-if="!row.upstreamUrl" class="muted"> · {{ t('detail.noUpstream') }}</span>
          </span>
        </div>
        <div class="conn-cell">
          <span class="label">{{ t('detail.protocol') }}</span>
          <span class="mono">
            HTTP/{{ row.httpVersion || '—' }}<template v-if="row.tlsVersion"> · {{ row.tlsVersion }}</template>
          </span>
        </div>
        <div class="conn-cell">
          <span class="label">{{ t('detail.identity') }}</span>
          <span class="mono">{{ identity }}</span>
        </div>
        <div class="conn-cell conn-cell--wide">
          <span class="label">{{ t('detail.requestLine') }}</span>
          <span class="mono">
            <template v-if="isAuthKind">{{ t('traffic.authRequest') }}</template>
            <template v-else>{{ row.method }} /{{ row.path }}{{ row.query ? `?${row.query}` : '' }}</template>
            <span class="muted"> · {{ formatMs(row.durationMs) }} · {{ formatBytes(row.respSize) }}</span>
          </span>
        </div>
        <div class="conn-cell conn-cell--wide">
          <span class="label">{{ t('detail.rule') }}</span>
          <span class="mono">
            <span v-if="row.matchedRuleId" class="pill pill--warn rule-pill">{{ ruleLabel }}</span>
            <span v-else class="muted">{{ t('detail.passthrough') }}</span>
          </span>
        </div>
      </section>

      <!-- 错误 -->
      <div v-if="row.errorType" class="error-bar">
        <div class="row">
          <span class="pill pill--bad">{{ t('detail.errorTitle') }}</span>
          <span class="mono">{{ row.errorType }}</span>
        </div>
        <div class="mono err-msg">{{ row.errorMessage }}</div>
      </div>

      <!-- 2. 瀑布时间线 -->
      <section class="card--tight block">
        <div class="block-head">
          <span class="label">{{ t('detail.timeline') }}</span>
          <span class="mono muted">{{ formatMs(row.durationMs) }}</span>
          <span class="grow"></span>
          <div class="seg">
            <button :class="{ on: scale === 'linear' }" @click="scale = 'linear'">{{ t('detail.linear') }}</button>
            <button :class="{ on: scale === 'log' }" @click="scale = 'log'">{{ t('detail.log') }}</button>
          </div>
        </div>

        <div class="wf">
          <div v-for="seg in segments" :key="seg.key" class="wf-row" :title="segTitle(seg)">
            <span class="wf-label">{{ seg.label }}</span>
            <div class="wf-track">
              <div class="wf-bar" :style="barStyle(seg)"></div>
            </div>
            <span class="wf-ms mono">{{ seg.ms }}</span>
          </div>
          <div class="wf-row wf-total">
            <span class="wf-label">{{ t('detail.total') }}</span>
            <div class="wf-track wf-track--total"></div>
            <span class="wf-ms mono">{{ row.durationMs }}</span>
          </div>
        </div>
      </section>

      <!-- 3. 操作 -->
      <div class="actions">
        <button class="btn btn--sm" @click="replayOpen = true">{{ t('detail.replay') }}</button>
        <button class="btn btn--sm" @click="ruleOpen = true">{{ t('detail.generateRule') }}</button>
        <button class="btn btn--sm" @click="copyCurl">{{ t('detail.copyCurl') }}</button>
        <button class="btn btn--sm" @click="downloadRaw">{{ t('detail.download') }}</button>
      </div>

      <!-- 3.5 单点回溯：这个接口的历史请求 -->
      <section class="hist">
        <button class="hist-head hist-toggle" type="button" @click="toggleHistory">
          <span class="label">{{ t('traffic.history') }}</span>
          <span class="grow"></span>
          <span class="mono muted">{{ historyOpen ? t('traffic.historyHint') : t('traffic.historyExpand') }}</span>
          <el-icon class="chev" :class="{ open: historyOpen }" :size="13"><ArrowDown /></el-icon>
        </button>
        <div v-if="!historyOpen" class="mono muted hist-empty">{{ t('traffic.historyExpand') }}</div>
        <div v-else-if="historyLoading" class="mono muted hist-empty">{{ t('common.loading') }}</div>
        <div v-else-if="historyRows.length <= 1" class="mono muted hist-empty">{{ t('traffic.historyEmpty') }}</div>
        <div v-else class="hist-list">
          <button
            v-for="(h, i) in historyRows"
            :key="h.id"
            class="hist-row"
            :class="{ anchor: i === historyAnchor }"
            type="button"
            @click="pickHistory(h)"
          >
            <span class="hist-dot" aria-hidden="true"></span>
            <span class="mono hist-time">{{ formatTime(h.ts) }}</span>
            <span class="pill pill--mono hist-status" :class="h.status >= 400 ? 'pill--bad' : 'pill--ok'">{{ h.status }}</span>
            <span class="mono muted hist-ms">{{ formatMs(h.durationMs) }}</span>
            <span class="mono muted hist-size">{{ formatBytes(h.respSize) }}</span>
          </button>
        </div>
      </section>

      <!-- 4. 请求 -->
      <section class="block-block">
        <button class="blk-head" @click="reqOpen = !reqOpen">
          <span class="blk-title">{{ t('detail.request') }}</span>
          <span class="pill pill--mono">{{ formatBytes(row.reqSize) }}</span>
          <span v-if="row.reqContentType" class="pill pill--mono">{{ shortCt(row.reqContentType) }}</span>
          <span class="grow"></span>
          <el-icon class="chev" :class="{ open: reqOpen }" :size="14"><ArrowDown /></el-icon>
        </button>

        <div v-show="reqOpen" class="blk-body">
          <button class="hdr-toggle" @click="reqHdrOpen = !reqHdrOpen">
            <span class="label">{{ t('detail.headers') }} ({{ reqHeaders.length }})</span>
            <el-icon class="chev" :class="{ open: reqHdrOpen }" :size="12"><ArrowDown /></el-icon>
          </button>
          <div v-if="reqHdrOpen" class="hdr-table">
            <div v-for="h in reqHeaders" :key="h.key" class="hdr-row">
              <span class="hdr-k mono">{{ h.key }}</span>
              <span class="hdr-v mono">{{ h.value }}</span>
            </div>
            <div v-if="reqHeaders.length === 0" class="empty">{{ t('common.empty') }}</div>
          </div>

          <div class="body-head">
            <span class="label">{{ t('detail.body') }}</span>
          </div>
          <div v-if="!row.reqBody" class="empty">{{ t('detail.empty') }}</div>
          <div v-else-if="row.bodyIsBinary && !row.reqBody" class="empty">{{ t('detail.binary') }}</div>
          <CodeViewer v-else :value="reqBodyText" :language="reqLanguage" :max-height="360" />
        </div>
      </section>

      <!-- 5. 响应 -->
      <section class="block-block">
        <button class="blk-head" @click="respOpen = !respOpen">
          <span class="blk-title">{{ t('detail.response') }}</span>
          <span class="pill pill--mono">{{ formatBytes(row.respSize) }}</span>
          <span v-if="row.contentType" class="pill pill--mono">{{ shortCt(row.contentType) }}</span>
          <span class="pill pill--mono">{{ respEncoding }}</span>
          <span class="grow"></span>
          <el-icon class="chev" :class="{ open: respOpen }" :size="14"><ArrowDown /></el-icon>
        </button>

        <div v-show="respOpen" class="blk-body">
          <button class="hdr-toggle" @click="respHdrOpen = !respHdrOpen">
            <span class="label">{{ t('detail.respHeaders') }} ({{ respHeaders.length }})</span>
            <el-icon class="chev" :class="{ open: respHdrOpen }" :size="12"><ArrowDown /></el-icon>
          </button>
          <div v-if="respHdrOpen" class="hdr-table">
            <div v-for="h in respHeaders" :key="h.key" class="hdr-row">
              <span class="hdr-k mono">{{ h.key }}</span>
              <span class="hdr-v mono">{{ h.value }}</span>
            </div>
            <div v-if="respHeaders.length === 0" class="empty">{{ t('common.empty') }}</div>
          </div>

          <div class="body-head">
            <span class="label">{{ t('detail.respBody') }}</span>
            <span class="mono muted">{{ shortCt(row.contentType) }}</span>
          </div>
          <div v-if="row.bodyIsBinary" class="empty">{{ t('detail.binary') }}</div>
          <div v-else-if="!row.respBody" class="empty">{{ t('detail.empty') }}</div>
          <CodeViewer v-else :value="respBodyText" :language="respLanguage" :max-height="440" />
        </div>
      </section>
    </div>

    <ReplayPanel v-model="replayOpen" :row="row" />
    <GenerateRuleDialog v-model="ruleOpen" :row="row" />

    <!-- 封禁方式选择：丢弃连接（999）或返回 403 -->
    <el-dialog v-model="banDialogOpen" :title="t('traffic.banIpTitle')" width="min(360px, 92vw)" append-to-body>
      <p class="ban-dialog-ip mono">{{ banIpDialog }}</p>
      <el-radio-group v-model="banMethod" class="ban-method">
        <el-radio value="drop">{{ t('traffic.banMethodDrop') }}</el-radio>
        <el-radio value="status403">{{ t('traffic.banMethod403') }}</el-radio>
      </el-radio-group>
      <template #footer>
        <el-button @click="banDialogOpen = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" @click="confirmBan">{{ t('traffic.banIp') }}</el-button>
      </template>
    </el-dialog>
  </el-drawer>
</template>

<style scoped>
.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.dhead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.dpath {
  font-size: 13px;
  color: var(--ink);
  max-width: 46vw;
}
.rule-pill {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.warm-bad {
  color: var(--bad);
}
.warm-warn {
  color: var(--warn);
}

/* 连接面板 */
.conn {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--line-soft);
  border: 1px solid var(--line-soft);
  border-radius: 16px;
  overflow: hidden;
}
.conn-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 12px 14px;
  background: var(--surface);
  min-width: 0;
}
.conn-cell .mono {
  word-break: break-all;
  color: var(--ink-2);
}
.conn-cell--wide {
  grid-column: 1 / -1;
}

.error-bar {
  padding: 10px 14px;
  border-radius: 12px;
  background: #fef3f2;
  border: 1px solid #f7d8d5;
}
.err-msg {
  margin-top: 6px;
  font-size: 11.5px;
  color: #a13a33;
  word-break: break-all;
}

/* 时间线 */
.block {
  background: var(--surface);
  border: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 16px;
}
.block-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}
.wf {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.wf-row {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 56px;
  align-items: center;
  gap: 10px;
}
.wf-label {
  font-size: 11.5px;
  color: var(--muted);
  text-align: right;
}
.wf-track {
  position: relative;
  height: 16px;
  border-radius: 5px;
  background: #f1f3f7;
  overflow: hidden;
}
.wf-track--total {
  height: 1px;
  background: var(--line);
}
.wf-bar {
  position: absolute;
  top: 0;
  height: 100%;
  border-radius: 5px;
  transition: left 0.2s ease, width 0.2s ease;
}
.wf-ms {
  font-size: 11px;
  color: var(--ink-2);
  text-align: right;
}
.wf-total .wf-label,
.wf-total .wf-ms {
  color: var(--ink);
  font-weight: 600;
}

/* 操作条 */
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

/* 请求 / 响应折叠块 */
.block-block {
  border: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 16px;
  background: var(--surface);
  overflow: hidden;
}
.blk-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 12px 14px;
  background: var(--surface);
  border: 0;
  border-bottom: 1px solid var(--line-soft);
  font-family: inherit;
  cursor: pointer;
  text-align: left;
}
.blk-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
}
.chev {
  color: var(--muted);
  transition: transform 0.18s ease;
}
.chev.open {
  transform: rotate(180deg);
}
.blk-body {
  padding: 12px 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.hdr-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  background: var(--field);
  cursor: pointer;
  font-family: inherit;
}
.hdr-table {
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  overflow: hidden;
}
.hdr-row {
  display: grid;
  grid-template-columns: minmax(110px, 32%) minmax(0, 1fr);
  gap: 10px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line-soft);
}
.hdr-row:last-child {
  border-bottom: 0;
}
.hdr-k {
  font-size: 11.5px;
  color: var(--muted);
  word-break: break-all;
}
.hdr-v {
  font-size: 11.5px;
  color: var(--ink-2);
  word-break: break-all;
}
.body-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

@media (max-width: 899px) {
  .conn {
    grid-template-columns: 1fr;
  }
  .dpath {
    max-width: 60vw;
  }
  .wf-row {
    grid-template-columns: 62px minmax(0, 1fr) 48px;
  }
}

/* 单点回溯列表 */
.hist {
  margin: 4px 0 14px;
}
.hist-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}
.hist-head .mono {
  font-size: 10.5px;
}
.hist-toggle {
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  padding: 4px 0;
}
.hist-toggle:hover .label {
  color: var(--accent);
}
.hist-empty {
  font-size: 11.5px;
  padding: 6px 2px;
}
.hist-list {
  max-height: 208px;
  overflow-y: auto;
  border: 1px solid var(--line-soft);
  border-radius: 12px;
  background: var(--field);
}
.hist-row {
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) 44px 60px 64px;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-bottom: 1px solid var(--line-soft);
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease;
}
.hist-row:last-child {
  border-bottom: 0;
}
.hist-row:hover {
  background: var(--accent-8);
}
.hist-row.anchor {
  background: var(--accent-16);
}
.hist-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--line);
  justify-self: center;
}
.hist-row.anchor .hist-dot {
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-16);
}
.hist-time {
  font-size: 11px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hist-status {
  justify-self: start;
}
.hist-ms,
.hist-size {
  font-size: 10.5px;
  text-align: right;
  white-space: nowrap;
}
@media (max-width: 720px) {
  .hist-row {
    grid-template-columns: 10px minmax(0, 1fr) 40px 54px;
  }
  .hist-size {
    display: none;
  }
}
.geo {
  display: block;
  font-size: 10.5px;
  margin-top: 2px;
}
</style>
