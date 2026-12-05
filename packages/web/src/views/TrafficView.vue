<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import PageHeader from '../components/PageHeader.vue';
import TrafficDrawer from '../components/TrafficDrawer.vue';
import { banIp, gql, unbanIp } from '../api';
import { t } from '../i18n';
import { useIsMobile } from '../composables/useMedia';
import { formatBytes, formatMs, formatTime } from '../utils/time';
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
  method: '',
  kind: '',
  status: '',
});
const filtersOpen = ref(false);

/** 用户筛选：远程搜索 DISTINCT userName */
const userOptions = ref<string[]>([]);
const loadingUsers = ref(false);
async function searchUsers(query: string): Promise<void> {
  loadingUsers.value = true;
  try {
    const data = await gql<{ trafficUserOptions: string[] }>(
      `query UserOptions($search: String) { trafficUserOptions(search: $search) }`,
      { search: query || undefined },
    );
    userOptions.value = data.trafficUserOptions;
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

/* ------------------------------ IP 封禁 ------------------------------ */
/** 已封禁 IP 集合（进入页面时拉一次；封/解封后本地同步维护） */
const bannedSet = ref<Set<string>>(new Set());
/** 本机地址：封禁等于把自己锁死，按钮直接禁用（服务端仍会二次拦截） */
const localIps = ref<string[]>([]);
const busyIp = ref('');

async function loadBanState(): Promise<void> {
  try {
    const data = await gql<{ bannedIps: Array<{ ip: string }>; localMachineIps: string[] }>(
      `query { bannedIps { ip } localMachineIps }`,
    );
    bannedSet.value = new Set(data.bannedIps.map((r) => r.ip));
    localIps.value = data.localMachineIps ?? [];
  } catch {
    /* 封禁状态拉取失败不阻塞列表：按钮按未封禁展示，点了服务端会兜底 */
  }
}

function isLocalIp(ip: string): boolean {
  return localIps.value.includes(ip);
}

/** 流量页一键封禁 / 解封：确认后调 mutation，成功即更新本地集合 */
async function toggleBan(ip: string): Promise<void> {
  if (!ip) return;
  if (isLocalIp(ip)) {
    ElMessage.warning(t('traffic.banLocal'));
    return;
  }
  const banned = bannedSet.value.has(ip);
  busyIp.value = ip;
  try {
    if (banned) {
      await ElMessageBox.confirm(t('traffic.unbanConfirm', { ip }), t('traffic.banIpTitle'), { type: 'warning' });
      busyIp.value = ip;
      await unbanIp(ip);
      bannedSet.value.delete(ip);
      ElMessage.success(t('traffic.unbanDone'));
    } else {
      await ElMessageBox.confirm(t('traffic.banConfirm', { ip }), t('traffic.banIpTitle'), { type: 'warning' });
      busyIp.value = ip;
      await banIp(ip, t('traffic.banReason'));
      bannedSet.value.add(ip);
      ElMessage.success(t('traffic.banDone', { ip }));
    }
  } catch (e) {
    if (e !== 'cancel' && e !== 'close' && e instanceof Error) {
      ElMessage.error(e.message);
    }
  } finally {
    busyIp.value = '';
  }
}

const drawerOpen = ref(false);
const current = ref<TrafficRow | null>(null);

const isMobile = useIsMobile();

const newCount = computed(() => Math.max(0, serverTotal.value - knownTotal.value));

const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const kinds: Array<{ value: string; key: string }> = [
  { value: 'api', key: 'traffic.kind.api' },
  { value: 'auth', key: 'traffic.kind.auth' },
  { value: 'log', key: 'traffic.kind.log' },
];

const LIST_QUERY = `query Traffic($filter: TrafficFilterInput) {
  traffic(filter: $filter) {
    total
    hasMore
    items {
      id ts method path query status
      durationMs matchedRuleId upstreamUrl contentType bodyIsBinary
      timingRuleMs timingUpstreamMs timingBodyMs reqSize respSize errorType errorMessage
      clientIp clientIpGeo upstreamIp upstreamPort httpVersion tlsVersion
      timingDnsMs timingTcpMs timingTlsMs timingTtfbMs timingDownloadMs
      reqContentType userName accountKey deviceKey tokenHash kind siteName siteId
    }
  }
}`;

const PROBE_QUERY = `query TrafficProbe($filter: TrafficFilterInput) { traffic(filter: $filter) { total } }`;

function buildFilter(limit: number, offset: number): TrafficFilter {
  const filter: TrafficFilter = { limit, offset };
  if (filters.path.trim()) filter.path = filters.path.trim();
  if (filters.userNames.length > 0) filter.userNames = [...filters.userNames];
  else if (filters.userName.trim()) filter.userName = filters.userName.trim();
  if (filters.method) filter.method = filters.method;
  if (filters.kind) filter.kind = filters.kind;
  if (filters.status.trim() && !Number.isNaN(Number(filters.status))) filter.status = Number(filters.status);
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
    const data = await gql<{ traffic: { items: TrafficRow[]; total: number; hasMore: boolean } }>(LIST_QUERY, {
      filter: buildFilter(PAGE_SIZE, offset),
    });
    rows.value = reset ? data.traffic.items : [...rows.value, ...data.traffic.items];
    knownTotal.value = data.traffic.total;
    serverTotal.value = data.traffic.total;
    hasMore.value = data.traffic.hasMore;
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
    const data = await gql<{ traffic: { total: number } }>(PROBE_QUERY, { filter: buildFilter(1, 0) });
    serverTotal.value = data.traffic.total;
  } catch {
    /* 探测失败静默：不打扰用户，下个周期再试 */
  }
}

function resetFilters(): void {
  filters.path = '';
  filters.userName = '';
  filters.userNames = [];
  filters.method = '';
  filters.kind = '';
  filters.status = '';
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
          <el-icon :size="14" :class="{ spin: loading }"><Refresh /></el-icon>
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

    <!-- 筛选 -->
    <div class="filters only-desktop">
      <el-input v-model="filters.path" :placeholder="t('traffic.filterPath')" clearable class="f-path" @keyup.enter="load(true)" />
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
      <el-input v-model="filters.status" :placeholder="t('traffic.filterStatus')" clearable class="f-status" @keyup.enter="load(true)" />
      <button class="btn" @click="load(true)">{{ t('common.search') }}</button>
      <button class="btn" @click="resetFilters">{{ t('common.reset') }}</button>
    </div>

    <!-- 移动端筛选（折叠） -->
    <div class="only-mobile">
      <button class="btn filter-toggle" @click="filtersOpen = !filtersOpen">
        {{ t('traffic.filters') }}
        <span class="chev" :class="{ open: filtersOpen }">▾</span>
      </button>
      <div v-show="filtersOpen" class="filters filters--mobile">
        <el-input v-model="filters.path" :placeholder="t('traffic.filterPath')" clearable @keyup.enter="load(true)" />
        <el-input v-model="filters.userName" :placeholder="t('traffic.filterUser')" clearable @keyup.enter="load(true)" />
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
            <span :class="{ muted: !row.userName }">{{ row.userName || t('common.none') }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.site')" min-width="118" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="site-cell" :class="{ muted: !row.siteName }">
              {{ row.siteName || t('traffic.defaultSite') }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.clientIp')" min-width="140">
          <template #default="{ row }">
            <span class="mono">{{ row.clientIp || t('common.none') }}</span>
            <span v-if="row.clientIpGeo" class="geo muted">{{ row.clientIpGeo }}</span>
            <el-button
              v-if="row.clientIp && !isLocalIp(row.clientIp)"
              link
              size="small"
              :type="bannedSet.has(row.clientIp) ? 'warning' : 'danger'"
              :loading="busyIp === row.clientIp"
              class="ip-ban-btn"
              @click.stop="toggleBan(row.clientIp)"
            >
              {{ bannedSet.has(row.clientIp) ? t('traffic.unbanIp') : t('traffic.banIp') }}
            </el-button>
            <span v-else-if="row.clientIp" class="geo muted">{{ t('traffic.banLocal') }}</span>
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
        <el-table-column :label="t('traffic.duration')" min-width="82">
          <template #default="{ row }">
            <span class="mono" :class="durationClass(row.durationMs)">{{ formatMs(row.durationMs) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('traffic.size')" min-width="70">
          <template #default="{ row }"><span class="mono muted">{{ formatBytes(row.respSize) }}</span></template>
        </el-table-column>
        <el-table-column :label="t('traffic.filterKind')" min-width="68">
          <template #default="{ row }"><span class="pill">{{ kindLabel(row.kind) }}</span></template>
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
        </div>
        <div class="t-line2">
          <span class="mono ellipsis t-who">
            {{ row.userName || t('common.none') }} · {{ row.siteName || t('traffic.defaultSite') }} ·
            {{ row.clientIp || t('common.none') }}
          </span>
          <button
            v-if="row.clientIp && !isLocalIp(row.clientIp)"
            class="ip-ban-chip"
            :class="{ banned: bannedSet.has(row.clientIp) }"
            @click.stop="toggleBan(row.clientIp)"
          >
            {{ bannedSet.has(row.clientIp) ? t('traffic.unbanIp') : t('traffic.banIp') }}
          </button>
          <span class="t-metrics">
            <span class="mono" :class="durationClass(row.durationMs)">{{ formatMs(row.durationMs) }}</span>
            <span class="mono muted">{{ formatBytes(row.respSize) }}</span>
            <span class="mono muted t-clock">{{ clock(row.ts) }}</span>
          </span>
        </div>
      </div>
    </div>

    <div ref="sentinel" class="load-more">
      <span v-if="loadingMore" class="mono muted">{{ t('common.loading') }}</span>
      <span v-else-if="hasMore" class="mono muted">{{ t('traffic.scrollMore') }}</span>
      <span v-else-if="rows.length > 0" class="mono muted">{{ t('traffic.noMore') }}</span>
    </div>

    <TrafficDrawer v-model="drawerOpen" :row="current" @select="open" />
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
.f-user {
  width: 140px;
}
.f-method {
  width: 116px;
}
.f-kind {
  width: 116px;
}
.f-status {
  width: 116px;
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

.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.t-card {
  background: var(--surface);
  border: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 16px;
  padding: 12px 14px;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04);
  cursor: pointer;
}
.t-card:active {
  background: #fbfcfe;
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
  border-color: #cfd9ff;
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

.ip-ban-btn {
  margin-left: 6px;
  font-size: 11px;
}
.ip-ban-chip {
  flex: none;
  appearance: none;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--danger, #dc2626);
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}
.ip-ban-chip.banned {
  color: var(--warn, #d97706);
  border-color: currentColor;
}
</style>
