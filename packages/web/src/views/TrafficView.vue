<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import LucideIcon from '../components/LucideIcon.vue';
import PageHeader from '../components/PageHeader.vue';
import TrafficDrawer from '../components/TrafficDrawer.vue';
import { banIp, fetchTrafficPage, fetchTrafficUserOptions, gql, unbanIp } from '../api';
import { t } from '../i18n';
import { useIsMobile } from '../composables/useMedia';
import { formatMs, formatTime } from '../utils/time';
import { truncateIdentity } from '../utils/identity-display';
import { sizeText } from '../utils/traffic-display';
import { parseRuleTrace } from '../utils/rule-trace';
import type { TrafficFilter, TrafficRow } from '../types';

/** 每次拉取 100 条；「加载更多」按 offset 累加（不做无限滚动，避免和下拉刷新打架） */
const PAGE_SIZE = 60;

const rows = ref<TrafficRow[]>([]);
/** 上一次列表对应的服务端总数（判断「有没有新流量」的基准） */
const knownTotal = ref(0);
/** 轻量探测到的服务端总数 */
const serverTotal = ref(0);
const hasMore = ref(false);
const loading = ref(false);
const loadingMore = ref(false);
const errorMsg = ref('');
const lastUpdated = ref<Date | null>(null);

const filters = reactive({
  path: '',
  userName: '',
  userNames: [] as string[],
  /** F9.1：会话页多选跳转时带入的 deviceKey 列表 */
  deviceKeys: [] as string[],
  /** F10.9：业务设备号筛选（deviceIds 数组 OR 旧 deviceKey 轴） */
  deviceId: '',
  /** F10.19：命中规则筛选（带引号 contains） */
  hitRuleId: '',
  method: '',
  kind: '',
  status: '',
  /** F9.4：模糊搜索文本 + 勾选字段（status 在前端折算成 status/statusPattern） */
  fuzzyText: '',
  /** 封禁访问：'' = 隐藏（默认） / only = 只看 / all = 全部 */
  banned: '',
});

/** F9.4：默认勾选路径 / 响应码 / 用户 / 设备，其余按需勾选 */
const FUZZY_FIELD_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: 'path', labelKey: 'traffic.fuzzyField.path' },
  { value: 'status', labelKey: 'traffic.fuzzyField.status' },
  { value: 'userName', labelKey: 'traffic.fuzzyField.userName' },
  { value: 'deviceKey', labelKey: 'traffic.fuzzyField.deviceKey' },
  { value: 'reqBody', labelKey: 'traffic.fuzzyField.reqBody' },
  { value: 'respBody', labelKey: 'traffic.fuzzyField.respBody' },
  { value: 'sourceIp', labelKey: 'traffic.fuzzyField.sourceIp' },
  { value: 'ipLocation', labelKey: 'traffic.fuzzyField.ipLocation' },
];
const fuzzyFields = ref<string[]>(['path', 'status', 'userName', 'deviceKey']);
/** P1：列表是否展示爬虫分数列；开启时才向后端请求 @ResolveField */
const showCrawlerScore = ref(false);
const filtersOpen = ref(false);
const route = useRoute();
/** F9.1：会话页批量跳转带入的筛选条件，展示成可清除的横幅 */
const hasBatchFilter = computed(() => filters.userNames.length > 0 || filters.deviceKeys.length > 0);

/** 用户筛选：远程搜索 DISTINCT userName */
const userOptions = ref<string[]>([]);
const loadingUsers = ref(false);
async function searchUsers(query: string): Promise<void> {
  loadingUsers.value = true;
  try {
    userOptions.value = await fetchTrafficUserOptions(query);
  } catch {
    userOptions.value = [];
  } finally {
    loadingUsers.value = false;
  }
}

/** 时间范围：默认最近 24 小时；服务端保留 30 天 */
const RANGES = [
  { key: '1h', hours: 1 },
  { key: '24h', hours: 24 },
  { key: '7d', hours: 24 * 7 },
  { key: '30d', hours: 24 * 30 },
  { key: 'all', hours: 0 },
] as const;
/** 只存选择，from 在每次查询时按当前时间计算，避免自动刷新时窗口被冻住 */
const rangeKey = ref<string>('24h');

function applyRange(key: string): void {
  rangeKey.value = key;
  void load(true);
}

/* IP 封禁按钮只在详情抽屉与 IP 身份页；列表行只展示「已封禁」标签：
   按钮放列表行容易误触，但封禁状态必须可见，且抽屉操作后要回传同步 */
const bannedSet = ref<Set<string>>(new Set());

async function loadBanState(): Promise<void> {
  try {
    const data = await gql<{ bannedIps: Array<{ ip: string }> }>(`query { bannedIps { ip } }`);
    bannedSet.value = new Set(data.bannedIps.map((r) => r.ip));
  } catch {
    /* 状态拉取失败不影响列表，仅标签暂缺 */
  }
}

/** 抽屉封禁/解封成功后回传：本地集合立即同步，列表标签随之刷新 */
function onBannedChange(ip: string, banned: boolean): void {
  if (banned) bannedSet.value.add(ip);
  else bannedSet.value.delete(ip);
  bannedSet.value = new Set(bannedSet.value);
}

/* ---------------------- F10.18 列表行内快捷封禁 ---------------------- */
/**
 * 来源 IP 处直接封禁/解封（与 IP 身份页同交互：封禁带原因+处置方式弹窗，
 * 解封二次确认）；成功后行内「已封禁」标签即时更新。
 * 触控目标 ≥36px（.quick-ban-btn）。
 */
const quickBanOpen = ref(false);
const quickBanIp = ref('');
const quickBanReason = ref('');
const quickBanMethod = ref<'drop' | 'status403'>('drop');
const quickBusy = ref(false);

function onQuickBanClick(ip: string): void {
  if (!ip) return;
  if (bannedSet.value.has(ip)) {
    void quickUnban(ip);
    return;
  }
  quickBanIp.value = ip;
  quickBanReason.value = '';
  quickBanMethod.value = 'drop';
  quickBanOpen.value = true;
}

async function quickUnban(ip: string): Promise<void> {
  try {
    await ElMessageBox.confirm(t('traffic.unbanConfirm', { ip }), t('traffic.banIpTitle'), { type: 'warning' });
  } catch {
    return;
  }
  quickBusy.value = true;
  try {
    await unbanIp(ip);
    onBannedChange(ip, false);
    ElMessage.success(t('traffic.unbanDone'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    quickBusy.value = false;
  }
}

async function confirmQuickBan(): Promise<void> {
  const ip = quickBanIp.value;
  if (!ip) return;
  quickBusy.value = true;
  try {
    await banIp(ip, quickBanReason.value.trim() || t('traffic.banReason'), quickBanMethod.value);
    onBannedChange(ip, true);
    quickBanOpen.value = false;
    ElMessage.success(t('traffic.banDone', { ip }));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    quickBusy.value = false;
  }
}

function isIpBanned(ip: string | null): boolean {
  return Boolean(ip) && bannedSet.value.has(ip as string);
}

const drawerOpen = ref(false);
const current = ref<TrafficRow | null>(null);

/* ---------------------- F10.9 / F10.19 / F10.20 ---------------------- */
/** 命中规则筛选下拉（最小投影，避免整包拉规则） */
const ruleOptions = ref<Array<{ id: string; name: string }>>([]);
async function loadRuleOptions(): Promise<void> {
  try {
    const data = await gql<{ rules: Array<{ id: string; name: string }> }>(
      `query { rules { id name } }`,
    );
    ruleOptions.value = [...data.rules].sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    ruleOptions.value = [];
  }
}

/** F10.20：服务端推导的身份匹配口径提示（deviceId / deviceId+ip / userName） */
const matchMode = ref<string | null>(null);
const matchModeVisible = computed(() => {
  if (!matchMode.value) return false;
  return Boolean(filters.deviceId.trim() || filters.userName.trim() || filters.userNames.length > 0);
});

/** 行内设备号 chip：解析 deviceIds JSON（老记录无此字段） */
function deviceChips(row: TrafficRow): string[] {
  if (!row.deviceIds) return [];
  try {
    const arr = JSON.parse(row.deviceIds) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string').slice(0, 2) : [];
  } catch {
    return [];
  }
}

function applyDeviceChip(id: string): void {
  filters.deviceId = id;
  void load(true);
}

/** F12.1/F12.2：用户列渲染过滤（存量加密串长串不展示）+ 超长截断 */
function displayUserName(row: TrafficRow): string {
  return truncateIdentity(row.userName);
}

const isMobile = useIsMobile();

const newCount = computed(() => Math.max(0, serverTotal.value - knownTotal.value));

const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const kinds: Array<{ value: string; key: string }> = [
  { value: 'api', key: 'traffic.kind.api' },
  { value: 'auth', key: 'traffic.kind.auth' },
  { value: 'log', key: 'traffic.kind.log' },
];

/**
 * F9.4：状态码输入支持 5xx / 2xx / 500-599。
 * 与后端 parseStatusPattern 同口径；非法输入一律忽略，不打断列表查询。
 */
function applyStatusInput(filter: TrafficFilter, raw: string): void {
  const text = raw.trim();
  if (!text) return;
  if (/^\d{3}$/.test(text)) {
    filter.status = Number(text);
    return;
  }
  if (/^\dxx$/i.test(text) || /^\d{3}-\d{3}$/.test(text)) {
    filter.statusPattern = text.toUpperCase().replace('XX', 'xx');
  }
}

const statusInputInvalid = computed(() => {
  const text = filters.status.trim();
  if (!text) return false;
  return !/^\d{3}$/.test(text) && !/^\dxx$/i.test(text) && !/^\d{3}-\d{3}$/.test(text);
});

/** 勾选 status 时：模糊文本本身若是状态码，复用状态条件（后端模糊字段白名单不含 status）。 */
function applyFuzzy(filter: TrafficFilter): void {
  const text = filters.fuzzyText.trim();
  if (!text) return;
  const backendFields = fuzzyFields.value.filter((field) => field !== 'status');
  if (backendFields.length > 0) {
    filter.fuzzyFields = backendFields;
    filter.fuzzyText = text;
  }
  if (fuzzyFields.value.includes('status')) applyStatusInput(filter, text);
}

function buildFilter(limit: number, offset: number): TrafficFilter {
  const filter: TrafficFilter = { limit, offset };
  if (filters.path.trim()) filter.path = filters.path.trim();
  if (filters.userNames.length > 0) filter.userNames = [...filters.userNames];
  else if (filters.userName.trim()) filter.userName = filters.userName.trim();
  if (filters.deviceKeys.length > 0) filter.deviceKeys = [...filters.deviceKeys];
  if (filters.deviceId.trim()) filter.deviceId = filters.deviceId.trim();
  if (filters.hitRuleId.trim()) filter.hitRuleId = filters.hitRuleId.trim();
  if (filters.method) filter.method = filters.method;
  if (filters.kind) filter.kind = filters.kind;
  applyStatusInput(filter, filters.status);
  applyFuzzy(filter);
  // 封禁访问：默认隐藏，可在筛选里只看 / 全部
  filter.banned = filters.banned === 'only' || filters.banned === 'all' ? filters.banned : 'hide';
  const hours = RANGES.find((r) => r.key === rangeKey.value)?.hours ?? 0;
  if (hours > 0) filter.from = new Date(Date.now() - hours * 3600_000).toISOString();
  return filter;
}

/** 拉列表：reset = true 时从头拉，否则追加下一页 */
async function load(reset = true): Promise<void> {
  if (reset) loading.value = true;
  else loadingMore.value = true;
  try {
    const offset = reset ? 0 : rows.value.length;
    const data = await fetchTrafficPage(buildFilter(PAGE_SIZE, offset), showCrawlerScore.value);
    rows.value = reset ? data.items : [...rows.value, ...data.items];
    knownTotal.value = data.total;
    serverTotal.value = data.total;
    hasMore.value = data.hasMore;
    matchMode.value = data.matchMode ?? null;
    errorMsg.value = '';
    lastUpdated.value = new Date();
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

/** 轻量探测：只查总数，避免整页轮询把列表刷掉 */
async function probe(): Promise<void> {
  if (loading.value || loadingMore.value) return;
  if (document.visibilityState === 'hidden') return;
  try {
    const data = await fetchTrafficPage(buildFilter(1, 0), false);
    serverTotal.value = data.total;
  } catch {
    /* 探测失败静默：不打扰用户，下个周期再试 */
  }
}

function resetFilters(): void {
  filters.path = '';
  filters.userName = '';
  filters.userNames = [];
  filters.deviceKeys = [];
  filters.deviceId = '';
  filters.hitRuleId = '';
  filters.method = '';
  filters.kind = '';
  filters.status = '';
  filters.fuzzyText = '';
  fuzzyFields.value = ['path', 'status', 'userName', 'deviceKey'];
  filters.banned = '';
  void load(true);
}

/** 爬虫分数列是展示偏好，切换立即重查（列表默认不请求 @ResolveField）。 */
function toggleCrawlerScore(): void {
  void load(true);
}

function open(row: TrafficRow): void {
  current.value = row;
  drawerOpen.value = true;
}

/* ------------------------------- 下拉刷新 ------------------------------- */
const pullDist = ref(0);
let tracking = false;
let startY = 0;

function onTouchStart(e: TouchEvent): void {
  if (window.scrollY > 0 || loading.value) {
    tracking = false;
    return;
  }
  tracking = true;
  startY = e.touches[0].clientY;
  pullDist.value = 0;
}

function onTouchMove(e: TouchEvent): void {
  if (!tracking) return;
  const dy = e.touches[0].clientY - startY;
  if (dy <= 0) {
    pullDist.value = 0;
    return;
  }
  // 阻尼：手指移动 1px，指示器只下移 0.45px
  pullDist.value = Math.min(dy * 0.45, 90);
  if (pullDist.value > 6 && e.cancelable) e.preventDefault();
}

async function onTouchEnd(): Promise<void> {
  if (!tracking) return;
  tracking = false;
  const trigger = pullDist.value >= 64;
  pullDist.value = 0;
  if (trigger) await load(true);
}

/* ------------------------------- 展示辅助 ------------------------------- */
function statusClass(s: number): string {
  if (s === 999) return 'pill--warn';
  if (s >= 500) return 'pill--bad';
  if (s >= 400) return 'pill--warn';
  return 'pill--ok';
}

function durationClass(ms: number): string {
  if (ms > 1000) return 'dur--bad';
  if (ms > 300) return 'dur--warn';
  return 'dur--ok';
}

function kindLabel(kind: string | null): string {
  if (kind === 'auth') return t('traffic.kind.auth');
  if (kind === 'log') return t('traffic.kind.log');
  if (kind === 'api') return t('traffic.kind.api');
  return '—';
}

/**
 * 列表里的规则摘要。
 * 显示「执行数/匹配数」+ 实际执行那条的名字，
 * 而不是笼统的「已匹配」——通配 WAF 规则会恒命中地址但多数请求上并不执行。
 */
const ruleSummaryCache = new Map<string, { applied: number; total: number; label: string }>();

function ruleSummary(row: TrafficRow): { applied: number; total: number; label: string } {
  const key = row.id;
  const cached = ruleSummaryCache.get(key);
  if (cached) return cached;

  const entries = parseRuleTrace(row.matchedRules);
  let result: { applied: number; total: number; label: string };
  if (entries.length === 0) {
    // 老记录或没有轨迹：只如实显示名字，不编造执行状态
    result = { applied: 0, total: 0, label: row.matchedRuleName || '' };
  } else {
    const applied = entries.filter((e) => e.status === 'applied');
    result = {
      applied: applied.length,
      total: entries.length,
      label: applied.length > 0 ? applied.map((e) => e.name).join(' + ') : t('trace.matchedOnly'),
    };
  }
  // 缓存上限：列表最多几百行，超过就整体清空，避免长会话内存增长
  if (ruleSummaryCache.size > 2000) ruleSummaryCache.clear();
  ruleSummaryCache.set(key, result);
  return result;
}

function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const totalLabel = computed(() => t('traffic.count', { n: knownTotal.value }));

/* ------------------------------- 滑动加载 ------------------------------- */
const sentinel = ref<HTMLElement | null>(null);
let io: IntersectionObserver | null = null;

function observeSentinel(): void {
  io?.disconnect();
  if (!sentinel.value) return;
  io = new IntersectionObserver(
    (entries) => {
      if (!entries[0]?.isIntersecting) return;
      if (hasMore.value && !loadingMore.value && !loading.value) void load(false);
    },
    { rootMargin: '240px 0px' },
  );
  io.observe(sentinel.value);
}

watch(sentinel, () => observeSentinel());

let timer: number | undefined;
onMounted(async () => {
  // 概览页 Top 路径点击跳转：?path=xxx 预置路径过滤
  const qp = route.query.path;
  if (typeof qp === 'string' && qp.trim()) {
    filters.path = qp.trim();
    filtersOpen.value = true;
  }
  // F3.1：从用户页「查看流量」跳转时用 ?userName= 预置筛选
  const qu = route.query.userName;
  if (typeof qu === 'string' && qu.trim()) {
    filters.userName = qu.trim();
    filtersOpen.value = true;
  }
  // F9.1：会话页多选跳转，支持多用户与多设备（逗号分隔），筛选条件在横幅中可见可清除
  const qus = route.query.userNames;
  if (typeof qus === 'string' && qus.trim()) {
    filters.userNames = qus.split(',').map((s) => s.trim()).filter(Boolean);
    filtersOpen.value = true;
  }
  const qd = route.query.deviceKeys;
  if (typeof qd === 'string' && qd.trim()) {
    filters.deviceKeys = qd.split(',').map((s) => s.trim()).filter(Boolean);
    filtersOpen.value = true;
  }
  // F10.9：deviceId 直达筛选
  const qdi = route.query.deviceId;
  if (typeof qdi === 'string' && qdi.trim()) {
    filters.deviceId = qdi.trim();
    filtersOpen.value = true;
  }
  void loadRuleOptions();
  void loadBanState();
  await load(true);
  observeSentinel();
  timer = window.setInterval(() => void probe(), 10000);
});
onUnmounted(() => {
  window.clearInterval(timer);
  io?.disconnect();
});
</script>

<template>
  <div @touchstart="onTouchStart" @touchmove="onTouchMove" @touchend="onTouchEnd">
    <PageHeader :title="t('traffic.title')">
      <template #actions>
        <span v-if="lastUpdated" class="mono muted only-desktop">{{ clock(lastUpdated.toISOString()) }}</span>
        <span class="pill">{{ totalLabel }}</span>
        <button class="btn" :disabled="loading" @click="load(true)">
          <LucideIcon name="refresh-cw" :size="14" :class="{ spin: loading }" />
          {{ loading ? t('traffic.refreshing') : t('traffic.refresh') }}
        </button>
      </template>
    </PageHeader>

    <!-- 新流量横幅：只在探测到更多记录时出现，刷新后消失 -->
    <div v-if="newCount > 0" class="new-banner">
      <span>{{ t('traffic.newRequests', { n: newCount }) }}</span>
      <span class="grow"></span>
      <button class="btn btn--sm banner-btn" :disabled="loading" @click="load(true)">
        {{ t('traffic.refreshNow') }}
      </button>
    </div>

    <!-- 时间范围：服务端保留 30 天 -->
    <div class="range-bar">
      <span class="range-label label">{{ t('traffic.range') }}</span>
      <button
        v-for="r in RANGES"
        :key="r.key"
        class="range-chip"
        :class="{ on: rangeKey === r.key }"
        type="button"
        @click="applyRange(r.key)"
      >
        {{ r.key === 'all' ? t('traffic.rangeAll') : r.key }}
      </button>
      <span class="grow"></span>
      <span v-if="rangeKey === '30d'" class="mono muted range-note">{{ t('traffic.range30dNote') }}</span>
    </div>

    <!-- 会话页批量跳转带入的筛选条件：可见、可一键清除 -->
    <div v-if="hasBatchFilter" class="batch-filter-banner">
      <span class="label">{{ t('traffic.batchFilter') }}</span>
      <span v-for="name in filters.userNames" :key="`u-${name}`" class="pill pill--accent">{{ name }}</span>
      <span v-for="key in filters.deviceKeys" :key="`d-${key}`" class="pill mono">{{ key }}</span>
      <span class="grow"></span>
      <button class="btn btn--sm" @click="resetFilters(); load(true)">{{ t('ruleFilter.clear') }}</button>
    </div>

    <!-- F10.20：身份匹配口径提示条（仅 deviceId/user 筛选激活时出现） -->
    <div v-if="matchModeVisible" class="match-mode-bar">
      <span class="label">{{ t('traffic.matchMode') }}</span>
      <span class="pill pill--accent mono">{{ matchMode }}</span>
      <span class="muted">{{ t('traffic.matchModeHint') }}</span>
    </div>

    <!-- 筛选 -->
    <div class="filters only-desktop">
      <el-input v-model="filters.path" :placeholder="t('traffic.filterPath')" clearable class="f-path" @keyup.enter="load(true)" />
      <el-input v-model="filters.deviceId" :placeholder="t('traffic.filterDeviceId')" clearable class="f-devid" @keyup.enter="load(true)" />
      <el-select
        v-model="filters.userNames"
        multiple
        filterable
        remote
        clearable
        reserve-keyword
        :remote-method="searchUsers"
        :loading="loadingUsers"
        :placeholder="t('traffic.filterUser')"
        class="f-user"
        @change="load(true)"
      >
        <el-option v-for="name in userOptions" :key="name" :label="name" :value="name" />
      </el-select>
      <el-select v-model="filters.method" :placeholder="t('traffic.method')" clearable class="f-method">
        <el-option v-for="m in methods" :key="m" :label="m" :value="m" />
      </el-select>
      <el-select v-model="filters.kind" :placeholder="t('traffic.filterKind')" clearable class="f-kind">
        <el-option :label="t('traffic.all')" value="" />
        <el-option v-for="k in kinds" :key="k.value" :label="t(k.key)" :value="k.value" />
      </el-select>
      <el-select v-model="filters.banned" class="f-banned" :placeholder="t('traffic.bannedFilterHide')" @change="load(true)">
        <el-option :label="t('traffic.bannedFilterHide')" value="" />
        <el-option :label="t('traffic.bannedFilterOnly')" value="only" />
        <el-option :label="t('traffic.bannedFilterAll')" value="all" />
      </el-select>
      <el-select v-model="filters.hitRuleId" :placeholder="t('traffic.filterByRule')" clearable filterable class="f-hitrule" @change="load(true)">
        <el-option v-for="r in ruleOptions" :key="r.id" :label="r.name" :value="r.id" />
      </el-select>
      <el-input v-model="filters.status" :placeholder="t('traffic.filterStatus')" clearable class="f-status" @keyup.enter="load(true)" />
      <el-input v-model="filters.fuzzyText" :placeholder="t('traffic.fuzzySearch')" clearable class="f-fuzzy" @keyup.enter="load(true)" />
      <div class="f-fields-wrap">
        <span class="label">{{ t('traffic.fuzzyFields') }}</span>
        <el-checkbox-group v-model="fuzzyFields" class="f-fields">
          <el-checkbox v-for="opt in FUZZY_FIELD_OPTIONS" :key="opt.value" :value="opt.value">
            {{ t(opt.labelKey) }}
          </el-checkbox>
        </el-checkbox-group>
        <span v-if="statusInputInvalid" class="mono muted f-hint">{{ t('traffic.fuzzyHint') }}</span>
      </div>
      <el-checkbox v-model="showCrawlerScore" class="f-crawler" @change="toggleCrawlerScore">
        {{ t('traffic.showCrawlerScore') }}
      </el-checkbox>
      <button class="btn" @click="load(true)">{{ t('common.search') }}</button>
      <button class="btn" @click="resetFilters">{{ t('common.reset') }}</button>
    </div>

    <!-- 移动端筛选（折叠） -->
    <div class="only-mobile">
      <button class="btn filter-toggle" @click="filtersOpen = !filtersOpen">
        {{ t('traffic.filters') }}
        <span class="chev" :class="{ open: filtersOpen }"><LucideIcon name="chevron-down" :size="12" /></span>
      </button>
      <div v-show="filtersOpen" class="filters filters--mobile">
        <el-input v-model="filters.path" :placeholder="t('traffic.filterPath')" clearable @keyup.enter="load(true)" />
        <el-input v-model="filters.userName" :placeholder="t('traffic.filterUser')" clearable @keyup.enter="load(true)" />
        <el-input v-model="filters.deviceId" :placeholder="t('traffic.filterDeviceId')" clearable @keyup.enter="load(true)" />
        <el-select v-model="filters.hitRuleId" :placeholder="t('traffic.filterByRule')" clearable filterable @change="load(true)">
          <el-option v-for="r in ruleOptions" :key="r.id" :label="r.name" :value="r.id" />
        </el-select>
        <div class="filters-row">
          <el-select v-model="filters.method" :placeholder="t('traffic.method')" clearable>
            <el-option v-for="m in methods" :key="m" :label="m" :value="m" />
          </el-select>
          <el-select v-model="filters.kind" :placeholder="t('traffic.filterKind')" clearable>
            <el-option :label="t('traffic.all')" value="" />
            <el-option v-for="k in kinds" :key="k.value" :label="t(k.key)" :value="k.value" />
          </el-select>
        </div>
        <div class="filters-row">
          <el-input v-model="filters.status" :placeholder="t('traffic.filterStatus')" clearable @keyup.enter="load(true)" />
          <el-select v-model="filters.banned" :placeholder="t('traffic.bannedFilterHide')" @change="load(true)">
            <el-option :label="t('traffic.bannedFilterHide')" value="" />
            <el-option :label="t('traffic.bannedFilterOnly')" value="only" />
            <el-option :label="t('traffic.bannedFilterAll')" value="all" />
          </el-select>
        </div>
        <el-input v-model="filters.fuzzyText" :placeholder="t('traffic.fuzzySearch')" clearable @keyup.enter="load(true)" />
        <div class="f-fields-wrap">
          <span class="label">{{ t('traffic.fuzzyFields') }}</span>
          <el-checkbox-group v-model="fuzzyFields" class="f-fields">
            <el-checkbox v-for="opt in FUZZY_FIELD_OPTIONS" :key="opt.value" :value="opt.value">
              {{ t(opt.labelKey) }}
            </el-checkbox>
          </el-checkbox-group>
          <span v-if="statusInputInvalid" class="mono muted f-hint">{{ t('traffic.fuzzyHint') }}</span>
        </div>
        <el-checkbox v-model="showCrawlerScore" class="f-crawler" @change="toggleCrawlerScore">
          {{ t('traffic.showCrawlerScore') }}
        </el-checkbox>
        <div class="filters-row">
          <button class="btn" @click="load(true)">{{ t('common.search') }}</button>
          <button class="btn" @click="resetFilters">{{ t('common.reset') }}</button>
        </div>
      </div>
    </div>

    <!-- 下拉刷新指示器（仅移动端） -->
    <div
      v-if="isMobile && (pullDist > 0 || loading)"
      class="pull"
      :style="{ height: `${Math.max(pullDist, loading ? 34 : 0)}px` }"
    >
      <span class="pull-text">
        {{ loading ? t('traffic.refreshing') : pullDist >= 64 ? t('traffic.release') : t('traffic.pull') }}
      </span>
    </div>

    <div v-if="errorMsg" class="card card--tight err">{{ errorMsg }}</div>

    <!-- 桌面：普通表格 -->
    <div v-if="!isMobile" class="card table-card">
      <el-table :data="rows" class="traffic-table" :show-header="true" @row-click="open">
        <!-- 全部列用 min-width：总和小于容器时按比例铺满，大于容器时出横向滚动条，不会被裁切 -->
        <el-table-column :label="t('traffic.time')" min-width="84">
          <template #default="{ row }">
            <span class="mono" :title="formatTime(row.ts)">{{ clock(row.ts) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.method')" min-width="72">
          <template #default="{ row }"><span class="pill pill--mono">{{ row.method }}</span></template>
        </el-table-column>
        <el-table-column :label="t('traffic.user')" min-width="88">
          <template #default="{ row }">
            <!-- F12.1：渲染过滤——存量加密串长串不展示 -->
            <span :class="{ muted: !displayUserName(row) }">{{ displayUserName(row) || t('common.none') }}</span>
            <button
              v-for="id in deviceChips(row)"
              :key="id"
              class="devid-chip mono"
              :title="t('traffic.filterDeviceId')"
              type="button"
              @click.stop="applyDeviceChip(id)"
            >{{ id }}</button>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.site')" min-width="118" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="site-cell" :class="{ muted: !row.siteName }">
              {{ row.siteName || t('traffic.defaultSite') }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.clientIp')" min-width="170">
          <template #default="{ row }">
            <span class="mono">{{ row.clientIp || t('common.none') }}</span>
            <span v-if="row.clientIp && bannedSet.has(row.clientIp)" class="banned-tag">{{ t('traffic.bannedTag') }}</span>
            <!-- F10.18：行内快捷封禁/解封（触达 ≥36px） -->
            <el-button
              v-if="row.clientIp"
              link
              size="small"
              class="quick-ban-btn"
              :type="isIpBanned(row.clientIp) ? 'warning' : 'danger'"
              :disabled="quickBusy"
              @click.stop="onQuickBanClick(row.clientIp)"
            >
              {{ isIpBanned(row.clientIp) ? t('traffic.unbanIp') : t('traffic.banIp') }}
            </el-button>
            <span v-if="row.clientIpGeo" class="geo muted">{{ row.clientIpGeo }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.path')" min-width="180">
          <template #default="{ row }">
            <span class="mono path-cell" :title="row.path">{{ row.path }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.status')" min-width="68">
          <template #default="{ row }">
            <span class="pill" :class="statusClass(row.status)">{{ row.status }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="showCrawlerScore" :label="t('crawler.scoreLabel')" min-width="92">
          <template #default="{ row }">
            <span v-if="typeof row.crawlerScore !== 'number'" class="muted">{{ t('common.none') }}</span>
            <span v-else class="crawler-cell" :class="`crawler-cell--${row.crawlerLabel || 'low'}`">
              {{ row.crawlerScore }} · {{ t(`crawler.label.${row.crawlerLabel || 'low'}`) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.duration')" min-width="82">
          <template #default="{ row }">
            <span class="mono" :class="durationClass(row.durationMs)">{{ formatMs(row.durationMs) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.size')" min-width="70">
          <template #default="{ row }"><span class="mono muted">{{ sizeText(row.respSize) }}</span></template>
        </el-table-column>
        <el-table-column :label="t('traffic.filterKind')" min-width="68">
          <template #default="{ row }"><span class="pill">{{ kindLabel(row.kind) }}</span></template>
        </el-table-column>
        <!-- 规则列：显示「匹配几条 / 执行几条」而不是笼统的「已匹配」。
             通配 WAF 规则恒命中地址，但多数请求上它并没有执行。 -->
        <el-table-column :label="t('traffic.rule')" min-width="156">
          <template #default="{ row }">
            <span v-if="!row.matchedRules && !row.matchedRuleId" class="muted">—</span>
            <span v-else-if="!row.matchedRules" class="pill pill--warn">{{ t('trace.legacyShort') }}</span>
            <span v-else class="rule-cell" :class="{ 'rule-cell--none': ruleSummary(row).applied === 0 }">
              <span class="rule-count mono">{{ ruleSummary(row).applied }}/{{ ruleSummary(row).total }}</span>
              <span class="rule-text">{{ ruleSummary(row).label }}</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="t('common.actions')" min-width="84" align="right">
          <template #default="{ row }">
            <el-button link type="primary" @click.stop="open(row)">{{ t('common.detail') }}</el-button>
          </template>
        </el-table-column>
        <template #empty>
          <div class="empty">{{ t('traffic.empty') }}</div>
        </template>
      </el-table>
    </div>

    <!-- 移动：卡片列表 -->
    <div v-else class="cards">
      <div v-if="rows.length === 0 && !loading" class="card card--tight empty">{{ t('traffic.empty') }}</div>
      <div v-for="row in rows" :key="row.id" class="t-card" @click="open(row)">
        <div class="t-line1">
          <span class="pill pill--mono">{{ row.method }}</span>
          <span class="mono t-path ellipsis">{{ row.path }}</span>
          <span class="pill" :class="statusClass(row.status)">{{ row.status }}</span>
          <span v-if="showCrawlerScore && typeof row.crawlerScore === 'number'" class="crawler-cell" :class="`crawler-cell--${row.crawlerLabel || 'low'}`">
            {{ row.crawlerScore }} · {{ t(`crawler.label.${row.crawlerLabel || 'low'}`) }}
          </span>
        </div>
        <div class="t-line2">
          <span class="mono ellipsis t-who">
            {{ row.userName || t('common.none') }} · {{ row.siteName || t('traffic.defaultSite') }} ·
            {{ row.clientIp || t('common.none') }}
          </span>
          <span v-if="row.clientIp && bannedSet.has(row.clientIp)" class="banned-tag">{{ t('traffic.bannedTag') }}</span>
          <!-- F10.18：移动端行内快捷封禁，触达面积 ≥36px -->
          <button
            v-if="row.clientIp"
            class="quick-ban-btn"
            type="button"
            :class="{ banned: isIpBanned(row.clientIp) }"
            :aria-label="isIpBanned(row.clientIp) ? t('traffic.unbanIp') : t('traffic.banIp')"
            :title="isIpBanned(row.clientIp) ? t('traffic.unbanIp') : t('traffic.banIp')"
            @click.stop="onQuickBanClick(row.clientIp)"
          >
            {{ isIpBanned(row.clientIp) ? t('traffic.unbanIp') : t('traffic.banIp') }}
          </button>
          <span class="t-metrics">
            <span class="mono" :class="durationClass(row.durationMs)">{{ formatMs(row.durationMs) }}</span>
            <span class="mono muted">{{ sizeText(row.respSize) }}</span>
            <span class="mono muted t-clock">{{ clock(row.ts) }}</span>
          </span>
        </div>
        <div v-if="row.clientIpGeo" class="t-geo muted mono">{{ row.clientIpGeo }}</div>
        <!-- 移动端设备号 chip：点击即按该设备号筛选 -->
        <div v-if="deviceChips(row).length" class="t-devices">
          <button
            v-for="id in deviceChips(row)"
            :key="id"
            class="devid-chip mono"
            type="button"
            @click.stop="applyDeviceChip(id)"
          >{{ id }}</button>
        </div>
        <!-- 移动端也给出规则摘要：只在详情里才看得到「执行了几条」不够 -->
        <div v-if="row.matchedRules" class="t-rule">
          <span class="rule-count mono">{{ ruleSummary(row).applied }}/{{ ruleSummary(row).total }}</span>
          <span class="rule-text ellipsis">{{ ruleSummary(row).label }}</span>
        </div>
      </div>
    </div>

    <div ref="sentinel" class="load-more">
      <span v-if="loadingMore" class="mono muted">{{ t('common.loading') }}</span>
      <span v-else-if="hasMore" class="mono muted">{{ t('traffic.scrollMore') }}</span>
      <span v-else-if="rows.length > 0" class="mono muted">{{ t('traffic.noMore') }}</span>
    </div>

    <TrafficDrawer v-model="drawerOpen" :row="current" :banned="current?.clientIp ? bannedSet.has(current.clientIp) : false" @select="open" @banned-change="onBannedChange" />

    <!-- F10.18：快捷封禁弹窗（原因 + 处置方式，交互对齐 IP 身份页） -->
    <el-dialog v-model="quickBanOpen" :title="t('traffic.banIpTitle')" width="min(360px, 92vw)" append-to-body>
      <p class="mono quick-ban-ip">{{ quickBanIp }}</p>
      <el-input v-model="quickBanReason" :placeholder="t('ipIdentity.banReasonPlaceholder')" clearable />
      <el-radio-group v-model="quickBanMethod" class="quick-ban-method">
        <el-radio value="drop">{{ t('traffic.banMethodDrop') }}</el-radio>
        <el-radio value="status403">{{ t('traffic.banMethod403') }}</el-radio>
      </el-radio-group>
      <template #footer>
        <el-button @click="quickBanOpen = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" :loading="quickBusy" @click="confirmQuickBan">{{ t('traffic.banIp') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.range-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.range-label {
  margin-right: 2px;
}
.range-chip {
  appearance: none;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.range-chip:hover {
  color: var(--ink);
}
.range-chip.on {
  background: var(--accent-8);
  border-color: var(--accent-24);
  color: var(--accent);
}
.range-note {
  font-size: 11px;
}
.filters {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.site-cell {
  display: inline-block;
  max-width: 118px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}
.f-path {
  width: 220px;
}
.f-devid {
  width: 150px;
}
.f-hitrule {
  width: 160px;
}
.devid-chip {
  appearance: none;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--field);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10px;
  padding: 1px 7px;
  margin-left: 5px;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  vertical-align: middle;
}
.devid-chip:hover {
  color: var(--accent);
  border-color: var(--accent-24);
}
.match-mode-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--accent-24);
  border-radius: 12px;
  background: var(--accent-8);
  font-size: 11.5px;
  color: var(--ink-2);
}
.match-mode-bar .label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent);
}
.t-devices {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.t-devices .devid-chip {
  margin-left: 0;
}
.f-user {
  width: 140px;
}
.f-method {
  width: 116px;
}
.f-kind {
  width: 116px;
}
.f-banned {
  width: 150px;
}
.f-status {
  width: 116px;
}
.f-fuzzy {
  width: 180px;
}
.f-fields-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 100%;
}
.f-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
}
.f-hint {
  font-size: 10px;
}
.f-crawler {
  white-space: nowrap;
}
.crawler-cell {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--ok);
  white-space: nowrap;
}
.crawler-cell--medium {
  color: var(--warn);
}
.crawler-cell--high {
  color: var(--bad);
}
.filters--mobile {
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}
.filters-row {
  display: flex;
  gap: 8px;
}
.filters-row > * {
  flex: 1;
  min-width: 0;
}
.filter-toggle {
  width: 100%;
  justify-content: center;
}
.chev {
  font-size: 11px;
  transition: transform 0.18s ease;
}
.chev.open {
  transform: rotate(180deg);
}

.table-card {
  padding: 6px 18px 10px;
  /* 极端窄屏：宁可让卡片横向滚动，也不要把末列裁掉 */
  overflow-x: auto;
  overflow-y: hidden;
}
.traffic-table :deep(.el-table__row) {
  cursor: pointer;
}
.path-cell {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink);
}
/* 规则列：「执行数/匹配数 + 名字」。
   0/N 用灰色，表示地址命中但没有一条真的执行——正是通配 WAF 规则的常见形态。 */
.rule-cell {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.rule-count {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 650;
  color: var(--ok);
  font-variant-numeric: tabular-nums;
}
.rule-cell--none .rule-count {
  color: var(--muted);
}
.rule-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--ink-2);
}
.rule-cell--none .rule-text {
  color: var(--muted);
}

.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.t-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 12px 14px;
  box-shadow: var(--shadow-soft);
  cursor: pointer;
}
.t-card:active {
  /* 深色下按下时不能闪白：走交互态令牌 */
  background: var(--hover-bg);
}
.t-line1 {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.t-path {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--ink);
}
.t-line2 {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 7px;
  font-size: 11.5px;
  color: var(--ink-2);
  min-width: 0;
  overflow: hidden;
}
/* 第一段（用户·站点·IP）可收缩省略 */
.t-who {
  flex: 1 1 auto;
  min-width: 0;
}
/* 时长 / 大小 / 时间三块用独立间距，避免出现「67.6KB08:52:40」粘连 */
.t-metrics {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  white-space: nowrap;
}
.t-clock {
  padding-left: 2px;
  border-left: 1px solid var(--line);
  padding-left: 10px;
}

.pull {
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  transition: height 0.18s ease;
}
.pull-text {
  font-size: 11.5px;
  color: var(--muted);
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.err {
  margin-bottom: 12px;
  color: var(--bad);
  font-size: 12.5px;
}
.new-banner .banner-btn {
  background: var(--surface);
  border-color: var(--accent-24);
  color: var(--accent);
}
.load-more {
  display: flex;
  justify-content: center;
  padding: 18px 0 6px;
}
.dur--bad {
  color: var(--bad);
}
.dur--warn {
  color: var(--warn);
}
.dur--ok {
  color: var(--ink-2);
}
.geo {
  display: block;
  font-size: 10.5px;
  margin-top: 2px;
}
/* 「已封禁」标签：列表行可见，状态由 bannedSet 驱动（抽屉操作后同步） */
.banned-tag {
  flex: none;
  display: inline-block;
  margin-left: 5px;
  font-size: 10px;
  line-height: 1;
  padding: 2.5px 6px;
  border-radius: 999px;
  color: var(--warn);
  border: 1px solid currentColor;
  white-space: nowrap;
}
/* F10.18：行内快捷封禁按钮，移动端触达 ≥36px */
.quick-ban-btn.el-button {
  min-height: 28px;
  margin-left: 6px;
}
button.quick-ban-btn {
  appearance: none;
  border: 1px solid currentColor;
  border-radius: 999px;
  background: transparent;
  color: var(--bad);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 12px;
  min-height: 36px;
  cursor: pointer;
  flex: none;
  white-space: nowrap;
}
button.quick-ban-btn.banned {
  color: var(--warn);
}
.quick-ban-ip {
  margin: 0 0 10px;
  font-size: 12px;
  word-break: break-all;
}
.quick-ban-method {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  margin-top: 12px;
}
/* 移动卡片第三行：IP 归属地 */
.t-geo {
  font-size: 10.5px;
  margin-top: 3px;
}
.t-rule {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px dashed var(--line-soft);
  min-width: 0;
}
.batch-filter-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 9px 12px;
  border: 1px solid var(--accent-24);
  border-radius: 12px;
  background: var(--accent-8);
}
.batch-filter-banner .label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent);
}
</style>
