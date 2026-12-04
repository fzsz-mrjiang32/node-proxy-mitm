<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import LineChart from '../components/LineChart.vue';
import { gql } from '../api';
import { t } from '../i18n';
import type { Stats } from '../types';

const stats = ref<Stats | null>(null);
const loading = ref(false);
const errorMsg = ref('');
let timer: number | undefined;

const hitRate = computed(() => {
  if (!stats.value || stats.value.total === 0) return 0;
  return Math.round((stats.value.matched / stats.value.total) * 1000) / 10;
});

const errorRatePct = computed(() => (stats.value ? Math.round(stats.value.errorRate * 1000) / 10 : 0));

const avgLatency = computed(() => (stats.value ? Math.round(stats.value.avgDurationMs) : 0));

const topPaths = computed(() => stats.value?.topPaths ?? []);

const topMax = computed(() => Math.max(1, ...topPaths.value.map((p) => p.count)));

async function load(showSpinner = false): Promise<void> {
  if (showSpinner) loading.value = true;
  try {
    const data = await gql<{ stats: Stats }>(
      `query Dashboard {
        stats(range: 24) {
          total matched avgDurationMs errorRate errorRateReady rangeHours
          series { hour total matched }
          topPaths { path count }
        }
      }`,
    );
    stats.value = data.stats;
    errorMsg.value = '';
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : String(e);
    if (showSpinner) ElMessage.error(errorMsg.value);
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  await load(true);
  timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void load(false);
  }, 15000);
});

onUnmounted(() => window.clearInterval(timer));
</script>

<template>
  <div>
    <PageHeader :title="t('dashboard.title')" :subtitle="t('dashboard.last24h')">
      <template #actions>
        <span v-if="loading" class="mono muted">{{ t('common.loading') }}</span>
        <button class="btn" :disabled="loading" @click="load(true)">
          <el-icon :size="14"><Refresh /></el-icon>
          {{ t('common.refresh') }}
        </button>
      </template>
    </PageHeader>

    <div v-if="errorMsg" class="card card--tight err">{{ errorMsg }}</div>

    <div class="stat-grid">
      <div class="stat-card">
        <div class="label">{{ t('dashboard.requests') }}</div>
        <div class="stat-value">{{ stats?.total ?? '—' }}</div>
        <div class="stat-foot mono">{{ t('dashboard.matched') }} {{ stats?.matched ?? 0 }}</div>
      </div>
      <div class="stat-card">
        <div class="label">{{ t('dashboard.errors') }}</div>
        <div class="stat-value">
          <template v-if="stats && !stats.errorRateReady">{{ t('dashboard.insufficientSamples') }}</template>
          <template v-else>{{ errorRatePct }}<small>%</small></template>
        </div>
        <div class="stat-foot">
          <span v-if="stats && !stats.errorRateReady" class="pill">{{ t('dashboard.sampleHint') }}</span>
          <span v-else class="pill" :class="errorRatePct > 5 ? 'pill--bad' : 'pill--ok'">
            {{ errorRatePct > 5 ? '> 5%' : '≤ 5%' }}
          </span>
        </div>
      </div>
      <div class="stat-card">
        <div class="label">{{ t('dashboard.avgLatency') }}</div>
        <div class="stat-value">{{ avgLatency }}<small>ms</small></div>
        <div class="stat-foot">{{ t('dashboard.last24h') }}</div>
      </div>
      <div class="stat-card">
        <div class="label">{{ t('dashboard.matchRate') }}</div>
        <div class="stat-value">{{ hitRate }}<small>%</small></div>
        <div class="stat-foot mono">{{ stats?.matched ?? 0 }} / {{ stats?.total ?? 0 }}</div>
      </div>
    </div>

    <div class="card card--pad chart-card">
      <div class="card-head">
        <div>
          <h2 class="card-title">{{ t('dashboard.volume') }}</h2>
          <div class="legend">
            <span class="legend-item"><i class="dot dot--accent"></i>{{ t('dashboard.requests') }}</span>
            <span class="legend-item"><i class="dot dot--ok"></i>{{ t('dashboard.matched') }}</span>
          </div>
        </div>
      </div>
      <LineChart v-if="stats" :series="stats.series" :height="250" />
    </div>

    <div class="card card--pad top-card">
      <div class="card-head">
        <h2 class="card-title">{{ t('dashboard.topPaths') }}</h2>
      </div>

      <div v-if="topPaths.length === 0" class="empty">{{ t('common.empty') }}</div>
      <div v-else>
        <div v-for="(p, i) in topPaths" :key="p.path" class="bar-row">
          <div class="grow">
            <div class="row">
              <span class="rank mono">{{ String(i + 1).padStart(2, '0') }}</span>
              <span class="path mono ellipsis">/{{ p.path }}</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" :style="{ width: `${Math.max(2, (p.count / topMax) * 100)}%` }"></div>
            </div>
          </div>
          <div class="count mono">
            {{ p.count }}
            <span class="muted">{{ Math.round((p.count / Math.max(1, stats?.total ?? 1)) * 1000) / 10 }}%</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.err {
  margin-bottom: 16px;
  color: var(--bad);
  font-size: 12.5px;
}
.chart-card {
  margin-top: 16px;
  margin-bottom: 16px;
}
.legend {
  display: flex;
  gap: 14px;
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--muted);
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
}
.dot--accent {
  background: var(--accent);
}
.dot--ok {
  background: var(--ok);
}
.top-card {
  margin-bottom: 8px;
}
.rank {
  font-size: 11px;
  color: var(--muted);
  width: 18px;
}
.path {
  font-size: 12.5px;
  color: var(--ink);
}
.count {
  font-size: 12.5px;
  text-align: right;
}
.count .muted {
  display: block;
  font-size: 11px;
  margin-top: 2px;
}
</style>
