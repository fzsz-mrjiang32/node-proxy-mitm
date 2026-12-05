<script setup lang="ts">
import { computed, defineAsyncComponent, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowDown } from '@element-plus/icons-vue';
import {
  banIp,
  createTrafficInterceptRule,
  fetchTrafficDetail,
  fetchTrafficNear,
  unbanIp,
} from '../api';
import { withBase } from '../base';
import { t } from '../i18n';
import { useIsMobile } from '../composables/useMedia';
import { formatTime } from '../utils/time';
import { scaleValue } from '../utils/scale';
import {
  geoText,
  languageOf,
  parseHeaderPairs,
  prettyText,
  shortCt,
  sizeText,
  statusText,
} from '../utils/traffic-display';
import type { HeaderPair, TrafficRow } from '../types';

import ReplayPanel from './ReplayPanel.vue';
import GenerateRuleDialog from './GenerateRuleDialog.vue';
import RuleTrace from './RuleTrace.vue';
import CodeEditor from './CodeEditor.vue';
import OverviewPanel from './traffic/OverviewPanel.vue';
import CrawlerScoreBar from './traffic/CrawlerScoreBar.vue';
import HeaderBlock from './traffic/HeaderBlock.vue';
import MediaPreview from './traffic/MediaPreview.vue';
import HostHtmlDialog from './traffic/HostHtmlDialog.vue';

// Monaco 只读查看器只在对比弹窗里用到，详情主路径不加载
const CodeViewer = defineAsyncComponent(() => import('./CodeViewer.vue'));

const props = defineProps<{ modelValue: boolean; row: TrafficRow | null; banned?: boolean }>();
const emit = defineEmits<{
  'update:modelValue': [boolean];
  select: [TrafficRow];
  'banned-change': [string, boolean];
}>();

const isMobile = useIsMobile();
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
});

/* ------------------------------ 抽屉基础状态 ------------------------------ */
const drawerBanned = ref(false);
watch(
  () => [props.row?.id, props.banned] as const,
  () => {
    drawerBanned.value = props.banned === true;
  },
  { immediate: true },
);

const replayOpen = ref(false);
const ruleOpen = ref(false);
const hostHtmlOpen = ref(false);
const activeTab = ref<'overview' | 'client' | 'origin'>('overview');

type HopKey = 'client' | 'origin';
type BlockKey = 'reqHeaders' | 'reqBody' | 'respHeaders' | 'respBody';

const hasUpstream = computed(() => Boolean(props.row?.upstreamUrl));
const hopTabs = computed<HopKey[]>(() => (hasUpstream.value ? ['client', 'origin'] : ['client']));

const BLOCK_DEFS: ReadonlyArray<{ key: BlockKey; titleKey: string }> = [
  { key: 'reqHeaders', titleKey: 'detail.headers' },
  { key: 'reqBody', titleKey: 'detail.body' },
  { key: 'respHeaders', titleKey: 'detail.respHeaders' },
  { key: 'respBody', titleKey: 'detail.respBody' },
];

function emptyFlags(): Record<BlockKey, boolean> {
  return { reqHeaders: false, reqBody: false, respHeaders: false, respBody: false };
}

function emptyText(): Record<BlockKey, string> {
  return { reqHeaders: '', reqBody: '', respHeaders: '', respBody: '' };
}

/** 折叠状态与草稿按「链路 × 块」保存，切 Tab 不会丢；切记录才清空。 */
const blockOpen = reactive<Record<HopKey, Record<BlockKey, boolean>>>({
  client: emptyFlags(),
  origin: emptyFlags(),
});
const drafts = reactive<Record<HopKey, Record<BlockKey, string>>>({
  client: emptyText(),
  origin: emptyText(),
});
const unlockedKeys = reactive<Record<HopKey, string[]>>({ client: [], origin: [] });

function resetLocalState(): void {
  for (const hop of ['client', 'origin'] as const) {
    blockOpen[hop] = emptyFlags();
    drafts[hop] = emptyText();
    unlockedKeys[hop] = [];
  }
  activeTab.value = 'overview';
  compareOpen.value = false;
  compareOther.value = null;
}

function headerDraft(raw: string | null | undefined): string {
  return prettyText(raw);
}

function fillDrafts(): void {
  const row = props.row;
  if (!row) return;
  for (const hop of ['client', 'origin'] as const) {
    drafts[hop].reqHeaders = headerDraft(row.reqHeaders);
    drafts[hop].respHeaders = headerDraft(row.respHeaders);
    drafts[hop].reqBody = prettyText(row.reqBody);
    drafts[hop].respBody = prettyText(row.respBody);
  }
}

function setDraft(hop: HopKey, key: BlockKey, value: string): void {
  drafts[hop][key] = value;
}

function toggleBlock(hop: HopKey, key: BlockKey): void {
  blockOpen[hop][key] = !blockOpen[hop][key];
}

function onUnlocked(hop: HopKey, keys: string[]): void {
  unlockedKeys[hop] = keys;
}

/* ------------------------------ 详情 / 爬虫重判 ------------------------------ */
async function loadDetail(id: string): Promise<void> {
  try {
    const detail = await fetchTrafficDetail(id);
    if (props.row?.id !== id) return;
    Object.assign(props.row, detail);
    fillDrafts();
  } catch {
    /* 详情失败时保留列表已有字段 */
  }
}

function refreshDetail(): void {
  if (props.row?.id) void loadDetail(props.row.id);
}

/* ------------------------------ 单点回溯 / 请求对比 ------------------------------ */
const historyRows = ref<TrafficRow[]>([]);
const historyAnchor = ref(0);
const historyLoading = ref(false);
const historyOpen = ref(false);
const historyLoaded = ref(false);

async function loadHistory(id: string): Promise<void> {
  historyLoading.value = true;
  try {
    const result = await fetchTrafficNear(id, 12);
    historyRows.value = result.items;
    historyAnchor.value = result.anchorIndex ?? 0;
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

const compareOpen = ref(false);
const compareOther = ref<TrafficRow | null>(null);

// 必须在上面所有 ref 声明之后注册 immediate watch，否则回调里的 resetLocalState 会撞上 TDZ。
watch(
  () => props.row?.id,
  (id) => {
    resetLocalState();
    historyRows.value = [];
    historyAnchor.value = 0;
    historyLoaded.value = false;
    historyOpen.value = false;
    if (id) void loadDetail(id);
  },
  { immediate: true },
);

async function openCompare(): Promise<void> {
  if (!props.row?.id) return;
  if (!historyLoaded.value) await loadHistory(props.row.id);
  compareOpen.value = true;
  const candidate = historyRows.value.find((r) => r.id !== props.row?.id);
  if (candidate) await selectCompare(candidate.id);
}

async function selectCompare(id: string): Promise<void> {
  if (id === props.row?.id) return;
  try {
    compareOther.value = await fetchTrafficDetail(id);
  } catch {
    compareOther.value = null;
  }
}

const compareSides = computed<Array<{ label: string; row: TrafficRow | null }>>(() => [
  { label: t('traffic.compareSame'), row: props.row },
  { label: t('traffic.comparePick'), row: compareOther.value },
]);

/* ------------------------------ 操作区 ------------------------------ */
async function permanentBlock(): Promise<void> {
  const row = props.row;
  if (!row) return;
  try {
    await ElMessageBox.confirm(
      t('traffic.blockRouteConfirm', { path: row.path }),
      t('traffic.blockRoute'),
      { type: 'warning' },
    );
    await createTrafficInterceptRule(row);
    ElMessage.success(t('traffic.blockDone'));
  } catch (e) {
    if (e !== 'cancel' && e !== 'close' && e instanceof Error) ElMessage.error(e.message);
  }
}

function openReplayDraft(): void {
  replayOpen.value = true;
}

const replayDraft = computed(() => ({
  headers: drafts.client.reqHeaders,
  body: drafts.client.reqBody,
}));

function downloadRaw(): void {
  if (!props.row) return;
  window.open(withBase(`/raw/${props.row.id}`), '_blank');
}

/* ------------------------------ IP 封禁（保留原交互） ------------------------------ */
const banIpDialog = ref('');
const banMethod = ref<'drop' | 'status403'>('drop');
const banDialogOpen = computed({
  get: () => banIpDialog.value !== '',
  set: (value: boolean) => {
    if (!value) banIpDialog.value = '';
  },
});

async function toggleBan(ip: string): Promise<void> {
  if (!ip) return;
  if (!drawerBanned.value) {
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

/* ------------------------------ 头 / 体展示 ------------------------------ */
const reqHeaders = computed(() => parseHeaderPairs(props.row?.reqHeaders));
const respHeaders = computed(() => parseHeaderPairs(props.row?.respHeaders));

function pairsFor(hop: HopKey, key: BlockKey): HeaderPair[] {
  return key === 'reqHeaders' ? reqHeaders.value : respHeaders.value;
}

function blockSize(key: BlockKey): string {
  return sizeText(key === 'reqHeaders' || key === 'reqBody' ? props.row?.reqSize : props.row?.respSize);
}

function blockContentType(key: BlockKey): string {
  return shortCt(key === 'reqHeaders' || key === 'reqBody' ? props.row?.reqContentType : props.row?.contentType);
}

function blockLanguage(key: BlockKey): string {
  if (key === 'reqHeaders' || key === 'respHeaders') return 'json';
  return key === 'reqBody'
    ? languageOf(props.row?.reqContentType, props.row?.reqBody)
    : languageOf(props.row?.contentType, props.row?.respBody);
}

const identity = computed(() => {
  const row = props.row;
  if (!row) return t('detail.noIdentity');
  const parts: string[] = [];
  if (row.userName) parts.push(row.userName);
  if (row.accountKey && row.accountKey !== row.deviceKey) parts.push(`uid ${row.accountKey}`);
  if (row.deviceKey) parts.push(`${t('detail.device')} ${row.deviceKey}`);
  if (row.tokenHash) parts.push(`token ${row.tokenHash.slice(0, 8)}`);
  return parts.length ? parts.join(' · ') : t('detail.noIdentity');
});

const statusClass = computed(() => {
  const status = props.row?.status ?? 0;
  if (status === 999) return 'pill--warn';
  if (status >= 500) return 'pill--bad';
  if (status >= 400) return 'pill--warn';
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

/* ------------------------------ 时间线（复用原 UI） ------------------------------ */
interface Segment {
  key: string;
  label: string;
  startMs: number;
  endMs: number;
  ms: number;
  color: string;
}

const scale = ref<'linear' | 'log'>('linear');

const segments = computed<Segment[]>(() => {
  const row = props.row;
  if (!row) return [];
  const out: Segment[] = [];
  let cursor = 0;
  const push = (key: string, label: string, ms: number, color: string): void => {
    const startMs = cursor;
    cursor += Math.max(0, ms);
    out.push({ key, label, startMs, endMs: cursor, ms: Math.max(0, ms), color });
  };
  if ((row.timingDnsMs ?? 0) > 0) push('dns', t('detail.dns'), row.timingDnsMs ?? 0, 'var(--accent)');
  if ((row.timingTcpMs ?? 0) > 0) push('tcp', t('detail.tcp'), row.timingTcpMs ?? 0, 'var(--ok)');
  if ((row.timingTlsMs ?? 0) > 0) push('tls', t('detail.tls'), row.timingTlsMs ?? 0, 'var(--warn)');
  const ttfb = row.timingTtfbMs ?? 0;
  if (ttfb > 0 || out.length === 0) push('ttfb', t('detail.ttfb'), ttfb, 'var(--bad)');
  const download = row.timingDownloadMs ?? 0;
  if (download > 0 || row.upstreamUrl) push('download', t('detail.downloadPhase'), download, 'var(--ink-2)');
  return out;
});

const totalMs = computed(() => Math.max(1, props.row?.durationMs ?? 1, segments.value.at(-1)?.endMs ?? 0));

function barStyle(segment: Segment): Record<string, string> {
  const left = scaleValue(segment.startMs, 0, totalMs.value, scale.value) * 100;
  const right = scaleValue(segment.endMs, 0, totalMs.value, scale.value) * 100;
  return { left: `${left}%`, width: `${Math.max(right - left, 1.2)}%`, background: segment.color };
}

function segmentTitle(segment: Segment): string {
  return `${segment.label} · ${segment.startMs}ms → ${segment.endMs}ms`;
}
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
        <span v-if="row.kind === 'auth'" class="mono dpath">{{ t('traffic.authRequest') }}</span>
        <span v-else class="mono dpath ellipsis">/{{ row.path }}</span>
        <span class="pill" :class="statusClass">{{ statusText(row.status) }}</span>
        <span class="mono muted">{{ formatTime(row.ts) }}</span>
      </div>
      <div v-else class="dhead">
        <span class="mono muted">{{ t('detail.title') }}</span>
      </div>
    </template>

    <div v-if="row" class="drawer-body">
      <CrawlerScoreBar :row="row" @changed="refreshDetail" />

      <!-- 三面板 Tab：移动端吸顶，无源站时只渲染两栏 -->
      <div class="panel-tabs">
        <button
          class="panel-tab"
          :class="{ on: activeTab === 'overview' }"
          type="button"
          @click="activeTab = 'overview'"
        >
          {{ t('detail.tabOverview') }}
        </button>
        <button class="panel-tab" :class="{ on: activeTab === 'client' }" type="button" @click="activeTab = 'client'">
          {{ t('detail.tabClient') }}
        </button>
        <button
          v-if="hasUpstream"
          class="panel-tab"
          :class="{ on: activeTab === 'origin' }"
          type="button"
          @click="activeTab = 'origin'"
        >
          {{ t('detail.tabOrigin') }}
        </button>
      </div>

      <!-- ------------------------------ 总览 ------------------------------ -->
      <div v-if="activeTab === 'overview'" class="tab-pane">
        <OverviewPanel
          :row="row"
          :has-upstream="hasUpstream"
          :headers="reqHeaders"
          :unlocked-keys="unlockedKeys.client"
          :body-override="drafts.client.reqBody || null"
          @replay="replayOpen = true"
          @replay-draft="openReplayDraft"
          @generate="ruleOpen = true"
          @block="permanentBlock"
          @compare="openCompare"
          @host-html="hostHtmlOpen = true"
          @jump="activeTab = $event"
        />
      </div>

      <!-- ------------------------ 客户端→代理 / 代理→源站 ------------------------ -->
      <div
        v-for="hop in hopTabs"
        v-show="activeTab === hop"
        :key="hop"
        class="tab-pane"
      >
        <section class="conn">
          <div class="conn-cell">
            <span class="label">{{ t('detail.client') }}</span>
            <span class="mono">{{ row.clientIp || t('common.none') }}</span>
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
              {{ row.upstreamIp || t('common.none') }}{{ row.upstreamPort ? `:${row.upstreamPort}` : '' }}
              <span v-if="upstreamHost" class="muted"> · {{ upstreamHost }}</span>
              <span v-if="!row.upstreamUrl" class="muted"> · {{ t('detail.noUpstream') }}</span>
            </span>
          </div>
          <div class="conn-cell">
            <span class="label">{{ t('detail.protocol') }}</span>
            <span class="mono">HTTP/{{ row.httpVersion || t('common.none') }}<template v-if="row.tlsVersion"> · {{ row.tlsVersion }}</template></span>
          </div>
          <div class="conn-cell">
            <span class="label">{{ t('detail.identity') }}</span>
            <span class="mono">{{ identity }}</span>
          </div>
          <div class="conn-cell conn-cell--wide">
            <span class="label">{{ t('detail.requestLine') }}</span>
            <span class="mono">
              <template v-if="row.kind === 'auth'">{{ t('traffic.authRequest') }}</template>
              <template v-else>{{ row.method }} /{{ row.path }}{{ row.query ? `?${row.query}` : '' }}</template>
              <span class="muted"> · {{ sizeText(row.respSize) }}</span>
            </span>
          </div>
          <div v-if="hop === 'client'" class="conn-cell conn-cell--wide">
            <span class="label">{{ t('detail.rule') }}</span>
            <RuleTrace
              :raw="row.matchedRules"
              :fallback-name="row.matchedRuleName"
              :fallback-id="row.matchedRuleId"
            />
          </div>
        </section>

        <div v-if="row.errorType" class="error-bar">
          <div class="row">
            <span class="pill pill--bad">{{ t('detail.errorTitle') }}</span>
            <span class="mono">{{ row.errorType }}</span>
          </div>
          <div class="mono err-msg">{{ row.errorMessage }}</div>
        </div>

        <section class="card--tight block">
          <div class="block-head">
            <span class="label">{{ t('detail.timeline') }}</span>
            <span class="mono muted">{{ segments.length ? t('detail.total') : t('common.none') }}</span>
            <span class="grow"></span>
            <div class="seg">
              <button :class="{ on: scale === 'linear' }" @click="scale = 'linear'">{{ t('detail.linear') }}</button>
              <button :class="{ on: scale === 'log' }" @click="scale = 'log'">{{ t('detail.log') }}</button>
            </div>
          </div>
          <div class="wf">
            <div v-for="segment in segments" :key="segment.key" class="wf-row" :title="segmentTitle(segment)">
              <span class="wf-label">{{ segment.label }}</span>
              <div class="wf-track"><div class="wf-bar" :style="barStyle(segment)"></div></div>
              <span class="wf-ms mono">{{ segment.ms }}</span>
            </div>
            <div class="wf-row wf-total">
              <span class="wf-label">{{ t('detail.total') }}</span>
              <div class="wf-track wf-track--total"></div>
              <span class="wf-ms mono">{{ row.durationMs }}</span>
            </div>
          </div>
        </section>

        <div v-if="hop === 'origin'" class="mono muted upstream-note">{{ t('detail.upstreamNote') }}</div>

        <!-- 四部分默认折叠：头用 HeaderBlock（掩码/raw-JSON），体用可编辑 CodeEditor -->
        <section v-for="block in BLOCK_DEFS" :key="block.key" class="block-block">
          <button class="blk-head" type="button" @click="toggleBlock(hop, block.key)">
            <span class="blk-title">{{ t(block.titleKey) }}</span>
            <span class="pill pill--mono">{{ blockSize(block.key) }}</span>
            <span v-if="blockContentType(block.key)" class="pill pill--mono">{{ blockContentType(block.key) }}</span>
            <span class="grow"></span>
            <el-icon class="chev" :class="{ open: blockOpen[hop][block.key] }" :size="14"><ArrowDown /></el-icon>
          </button>

          <div v-if="blockOpen[hop][block.key]" class="blk-body">
            <HeaderBlock
              v-if="block.key === 'reqHeaders' || block.key === 'respHeaders'"
              :pairs="pairsFor(hop, block.key)"
              :title="t(block.titleKey)"
              :model-value="drafts[hop][block.key]"
              :reset-key="`${row.id}-${hop}-${block.key}`"
              :editable="true"
              @update:model-value="setDraft(hop, block.key, $event)"
              @update:unlocked="onUnlocked(hop, $event)"
            />
            <template v-else>
              <div class="body-head">
                <span class="label">{{ t(block.titleKey) }}</span>
                <span class="mono muted">{{ blockContentType(block.key) || t('common.none') }}</span>
              </div>
              <MediaPreview
                v-if="block.key === 'respBody' && hop === 'client'"
                :traffic-id="row.id"
                :content-type="row.contentType"
                :size="row.respSize"
              />
              <CodeEditor
                :model-value="drafts[hop][block.key]"
                :language="blockLanguage(block.key)"
                :min-height="90"
                :max-height="360"
                @update:model-value="setDraft(hop, block.key, $event)"
              />
              <div class="mono muted edit-hint">{{ t('detail.editHint') }}</div>
              <div class="body-actions">
                <button class="btn btn--sm" type="button" @click="openReplayDraft">{{ t('detail.useDraftReplay') }}</button>
                <button class="btn btn--sm" type="button" @click="downloadRaw">{{ t('detail.download') }}</button>
              </div>
            </template>
          </div>
        </section>

        <!-- 单点回溯：仅客户端面板，复用原 UI -->
        <section v-if="hop === 'client'" class="hist">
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
              v-for="(item, index) in historyRows"
              :key="item.id"
              class="hist-row"
              :class="{ anchor: index === historyAnchor }"
              type="button"
              @click="pickHistory(item)"
            >
              <span class="hist-dot" aria-hidden="true"></span>
              <span class="mono hist-time">{{ formatTime(item.ts) }}</span>
              <span class="pill pill--mono hist-status" :class="item.status >= 400 ? 'pill--bad' : 'pill--ok'">{{ statusText(item.status) }}</span>
              <span class="mono muted hist-ms">{{ item.durationMs }}ms</span>
              <span class="mono muted hist-size">{{ sizeText(item.respSize) }}</span>
            </button>
          </div>
        </section>
      </div>
    </div>

    <ReplayPanel v-model="replayOpen" :row="row" :draft="replayDraft" />
    <GenerateRuleDialog v-model="ruleOpen" :row="row" />
    <HostHtmlDialog v-model="hostHtmlOpen" />

    <!-- 请求对比：当前请求 vs 同路径历史（复用 trafficNear） -->
    <el-dialog v-model="compareOpen" :title="t('traffic.compareTitle')" width="min(760px, 96vw)" append-to-body>
      <div v-if="historyLoading" class="mono muted">{{ t('common.loading') }}</div>
      <div v-else-if="historyRows.length <= 1" class="mono muted">{{ t('traffic.compareEmpty') }}</div>
      <div v-else class="compare-layout">
        <div class="compare-picker">
          <button
            v-for="item in historyRows.filter((r) => r.id !== row?.id)"
            :key="item.id"
            class="compare-pick"
            :class="{ on: compareOther?.id === item.id }"
            type="button"
            @click="selectCompare(item.id)"
          >
            <span class="mono">{{ formatTime(item.ts) }}</span>
            <span class="pill pill--mono">{{ item.status }}</span>
          </button>
        </div>
        <div class="compare-grid">
          <div v-for="side in compareSides" :key="side.label" class="compare-col">
            <div class="compare-title">{{ side.label }}</div>
            <template v-if="side.row">
              <div class="compare-line mono">{{ side.row.method }} /{{ side.row.path }}</div>
              <div class="compare-line mono">{{ t('detail.status') }}: {{ statusText(side.row.status) }}</div>
              <div class="compare-line mono">{{ t('detail.duration') }}: {{ side.row.durationMs }}ms</div>
              <div class="compare-line mono">{{ t('detail.size') }}: {{ sizeText(side.row.respSize) }}</div>
              <div class="compare-label">{{ t('detail.respBody') }}</div>
              <CodeViewer :value="prettyText(side.row.respBody)" :language="blockLanguage('respBody')" :max-height="220" />
            </template>
            <div v-else class="mono muted">{{ t('traffic.compareEmpty') }}</div>
          </div>
        </div>
      </div>
    </el-dialog>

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
  gap: 12px;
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
.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Tab 吸顶：长内容滚动时仍能切换面板 */
.panel-tabs {
  position: sticky;
  top: 0;
  z-index: 3;
  display: flex;
  gap: 6px;
  padding: 6px 0;
  background: var(--bg);
  border-bottom: 1px solid var(--line-soft);
}
.panel-tab {
  appearance: none;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 5px 12px;
  cursor: pointer;
  white-space: nowrap;
}
.panel-tab:hover {
  color: var(--ink);
  background: var(--hover-bg);
}
.panel-tab.on {
  color: var(--accent);
  border-color: var(--accent-24);
  background: var(--accent-8);
}
.tab-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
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
  background: var(--field);
  border: 1px solid var(--bad);
}
.err-msg {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--bad);
  word-break: break-all;
}

/* 时间线 */
.block {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 12px 14px;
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
  background: var(--field);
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
.seg {
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: 999px;
  overflow: hidden;
}
.seg button {
  appearance: none;
  border: 0;
  background: var(--surface);
  color: var(--muted);
  font-family: inherit;
  font-size: 10.5px;
  padding: 3px 9px;
  cursor: pointer;
}
.seg button.on {
  background: var(--accent-16);
  color: var(--accent);
}
.upstream-note {
  font-size: 10.5px;
  padding: 0 4px;
}

/* 四块折叠 */
.block-block {
  border: 1px solid var(--line);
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
.body-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.edit-hint {
  font-size: 10px;
}
.body-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

/* 单点回溯 */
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
.geo {
  display: block;
  font-size: 10.5px;
  margin-top: 2px;
}

/* 请求对比 */
.compare-layout {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.compare-picker {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  max-height: 96px;
  overflow-y: auto;
}
.compare-pick {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  appearance: none;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink-2);
  font-family: inherit;
  font-size: 10.5px;
  padding: 3px 8px;
  cursor: pointer;
}
.compare-pick.on {
  border-color: var(--accent-24);
  background: var(--accent-8);
}
.compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.compare-col {
  min-width: 0;
  border: 1px solid var(--line-soft);
  border-radius: 12px;
  background: var(--surface);
  padding: 10px;
}
.compare-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--accent);
  margin-bottom: 6px;
}
.compare-line {
  font-size: 10.5px;
  color: var(--ink-2);
  word-break: break-all;
}
.compare-label {
  font-size: 11px;
  color: var(--muted);
  margin: 8px 0 4px;
}
.ban-dialog-ip {
  font-size: 12px;
  word-break: break-all;
  margin: 0 0 10px;
}
.ban-method {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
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
  .compare-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 720px) {
  .hist-row {
    grid-template-columns: 10px minmax(0, 1fr) 40px 54px;
  }
  .hist-size {
    display: none;
  }
}
</style>
