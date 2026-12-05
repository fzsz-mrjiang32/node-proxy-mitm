<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowDown } from '@element-plus/icons-vue';
import {
  addCrawlerPathMark,
  fetchCrawlerPathMarks,
  markTrafficCrawler,
  removeCrawlerPathMark,
} from '../../api';
import { t } from '../../i18n';
import type { CrawlerDimensionHit, CrawlerHits, CrawlerLabel, CrawlerPathMark, TrafficRow } from '../../types';

/** 顶部常驻的爬虫特征度条：0–100 分数 + 高/中/低 + 三维依据 + 手动标记入口。 */
const props = defineProps<{ row: TrafficRow }>();
const emit = defineEmits<{ changed: [] }>();

const emptyHit: CrawlerDimensionHit = { hit: false, evidence: '' };

function parseHit(value: unknown): CrawlerDimensionHit {
  if (!value || typeof value !== 'object') return { ...emptyHit };
  const obj = value as Partial<CrawlerDimensionHit>;
  return {
    hit: obj.hit === true,
    evidence: typeof obj.evidence === 'string' ? obj.evidence : '',
  };
}

const hits = computed<CrawlerHits>(() => {
  const raw = props.row.crawlerHits;
  if (!raw) return { path: { ...emptyHit }, header: { ...emptyHit }, cors: { ...emptyHit } };
  try {
    const value = JSON.parse(raw) as Partial<CrawlerHits>;
    return { path: parseHit(value.path), header: parseHit(value.header), cors: parseHit(value.cors) };
  } catch {
    return { path: { ...emptyHit }, header: { ...emptyHit }, cors: { ...emptyHit } };
  }
});

const score = computed(() => {
  const n = props.row.crawlerScore;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
});

const label = computed<CrawlerLabel>(() => {
  const raw = props.row.crawlerLabel;
  return raw === 'high' || raw === 'medium' || raw === 'low' ? raw : 'low';
});

const labelClass = computed(() => `crawler-bar--${label.value}`);

interface DimensionView {
  key: 'path' | 'header' | 'cors';
  labelKey: string;
  hit: boolean;
  evidence: string;
}

const dimensions = computed<DimensionView[]>(() => [
  {
    key: 'path',
    labelKey: 'crawler.dimension.path',
    hit: hits.value.path.hit,
    evidence: hits.value.path.evidence || t('common.none'),
  },
  {
    key: 'header',
    labelKey: 'crawler.dimension.header',
    hit: hits.value.header.hit,
    evidence: hits.value.header.evidence || t('common.none'),
  },
  {
    key: 'cors',
    labelKey: 'crawler.dimension.cors',
    hit: hits.value.cors.hit,
    evidence: hits.value.cors.evidence || t('common.none'),
  },
]);

const evidenceOpen = ref(false);
const marksOpen = ref(false);
const marks = ref<CrawlerPathMark[]>([]);
const marksLoading = ref(false);

async function loadMarks(): Promise<void> {
  marksLoading.value = true;
  try {
    marks.value = await fetchCrawlerPathMarks();
  } catch {
    marks.value = [];
  } finally {
    marksLoading.value = false;
  }
}

function toggleEvidence(): void {
  evidenceOpen.value = !evidenceOpen.value;
  if (evidenceOpen.value && marks.value.length === 0 && !marksLoading.value) void loadMarks();
}

/** 手动标记路径：预填当前请求路径，matchType 默认前缀（更常用且无 ReDoS 风险）。 */
const markDialogOpen = ref(false);
const markPath = ref('');
const markType = ref<'exact' | 'prefix'>('prefix');
const markSaving = ref(false);

function openMarkDialog(): void {
  markPath.value = props.row.path ? `/${props.row.path.replace(/^\/+/, '')}` : '';
  markType.value = 'prefix';
  markDialogOpen.value = true;
}

async function submitMark(): Promise<void> {
  const path = markPath.value.trim();
  if (!path || path.length > 200) {
    ElMessage.warning(t('crawler.invalidPath'));
    return;
  }
  markSaving.value = true;
  try {
    await addCrawlerPathMark(path, markType.value);
    markDialogOpen.value = false;
    ElMessage.success(t('crawler.markDone'));
    await loadMarks();
    emit('changed');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    markSaving.value = false;
  }
}

async function markTraffic(): Promise<void> {
  try {
    await markTrafficCrawler(props.row.id);
    ElMessage.success(t('crawler.markDone'));
    emit('changed');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

async function removeMark(id: string): Promise<void> {
  try {
    await removeCrawlerPathMark(id);
    marks.value = marks.value.filter((m) => m.id !== id);
    emit('changed');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

watch(
  () => props.row?.id,
  () => {
    evidenceOpen.value = false;
    markDialogOpen.value = false;
  },
);
</script>

<template>
  <section class="crawler-bar" :class="labelClass">
    <div class="crawler-top">
      <span class="crawler-title">{{ t('crawler.title') }}</span>
      <span class="crawler-score mono">{{ score }}</span>
      <div class="crawler-track" role="presentation">
        <div class="crawler-fill" :style="{ width: `${score}%` }"></div>
      </div>
      <span class="crawler-badge">{{ t(`crawler.label.${label}`) }}</span>
      <span v-if="row.crawlerManualFlag" class="crawler-badge crawler-badge--manual">{{ t('crawler.manual') }}</span>
      <span class="grow"></span>
      <button class="crawler-link" type="button" @click="openMarkDialog">{{ t('crawler.markPath') }}</button>
      <button class="crawler-link" type="button" @click="toggleEvidence">
        {{ evidenceOpen ? t('crawler.collapse') : t('crawler.expand') }}
        <el-icon class="chev" :class="{ open: evidenceOpen }" :size="12"><ArrowDown /></el-icon>
      </button>
    </div>

    <div v-if="evidenceOpen" class="crawler-detail">
      <div v-for="dim in dimensions" :key="dim.key" class="dim-row">
        <span class="dim-name">{{ t(dim.labelKey) }}</span>
        <span class="dim-hit" :class="dim.hit ? 'dim-hit--yes' : 'dim-hit--no'">
          {{ dim.hit ? t('crawler.hit') : t('crawler.miss') }}
        </span>
        <span class="dim-evidence mono">{{ dim.evidence }}</span>
      </div>

      <div class="marks-head">
        <span class="label">{{ t('crawler.marks') }}</span>
        <span class="grow"></span>
        <button class="crawler-link" type="button" @click="markTraffic">{{ t('crawler.markCurrent') }}</button>
      </div>
      <div v-if="marksLoading" class="mono muted">{{ t('common.loading') }}</div>
      <div v-else-if="marks.length === 0" class="mono muted">{{ t('crawler.emptyMarks') }}</div>
      <div v-else class="mark-list">
        <div v-for="mark in marks" :key="mark.id" class="mark-row">
          <span class="mono mark-path">/{{ mark.path }}</span>
          <span class="pill pill--mono">{{ mark.matchType === 'exact' ? t('crawler.matchExact') : t('crawler.matchPrefix') }}</span>
          <span class="grow"></span>
          <button class="crawler-link" type="button" @click="removeMark(mark.id)">{{ t('crawler.removeMark') }}</button>
        </div>
      </div>
    </div>

    <el-dialog v-model="markDialogOpen" :title="t('crawler.markPathTitle')" width="min(380px, 92vw)" append-to-body>
      <p class="mark-hint">{{ t('crawler.markPathHint') }}</p>
      <label class="mark-label">{{ t('traffic.path') }}</label>
      <el-input v-model="markPath" :placeholder="t('crawler.pathPlaceholder')" maxlength="200" />
      <label class="mark-label">{{ t('crawler.matchType') }}</label>
      <el-radio-group v-model="markType">
        <el-radio value="prefix">{{ t('crawler.matchPrefix') }}</el-radio>
        <el-radio value="exact">{{ t('crawler.matchExact') }}</el-radio>
      </el-radio-group>
      <template #footer>
        <el-button @click="markDialogOpen = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="markSaving" @click="submitMark">{{ t('common.confirm') }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.crawler-bar {
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  padding: 10px 12px;
}
.crawler-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.crawler-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
}
.crawler-score {
  font-size: 15px;
  font-weight: 700;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.crawler-track {
  flex: 1 1 84px;
  min-width: 60px;
  height: 6px;
  border-radius: 999px;
  background: var(--line-soft);
  overflow: hidden;
}
.crawler-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--ok);
  transition: width 0.2s ease;
}
.crawler-bar--medium .crawler-fill {
  background: var(--warn);
}
.crawler-bar--high .crawler-fill {
  background: var(--bad);
}
.crawler-badge {
  flex: none;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid currentColor;
  color: var(--ok);
}
.crawler-bar--medium .crawler-badge {
  color: var(--warn);
}
.crawler-bar--high .crawler-badge {
  color: var(--bad);
}
.crawler-badge--manual {
  color: var(--accent);
}
.crawler-link {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.crawler-link:hover {
  color: var(--ink);
}
.chev {
  transition: transform 0.18s ease;
}
.chev.open {
  transform: rotate(180deg);
}
.crawler-detail {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.dim-row {
  display: grid;
  grid-template-columns: minmax(82px, 26%) 44px minmax(0, 1fr);
  align-items: baseline;
  gap: 8px;
}
.dim-name {
  font-size: 11.5px;
  color: var(--ink-2);
}
.dim-hit {
  font-size: 10.5px;
  font-weight: 700;
}
.dim-hit--yes {
  color: var(--bad);
}
.dim-hit--no {
  color: var(--muted);
}
.dim-evidence {
  font-size: 10.5px;
  color: var(--ink-2);
  word-break: break-all;
}
.marks-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.mark-list {
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  background: var(--field);
}
.mark-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-bottom: 1px solid var(--line-soft);
}
.mark-row:last-child {
  border-bottom: 0;
}
.mark-path {
  font-size: 11px;
  color: var(--ink-2);
  min-width: 0;
  word-break: break-all;
}
.mark-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--muted);
}
.mark-label {
  display: block;
  margin: 10px 0 5px;
  font-size: 12px;
  color: var(--ink-2);
}
@media (max-width: 420px) {
  .dim-row {
    grid-template-columns: minmax(72px, 30%) 38px minmax(0, 1fr);
    gap: 5px;
  }
}
</style>
