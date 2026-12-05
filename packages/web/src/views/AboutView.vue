<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { gql } from '../api';
import { t } from '../i18n';
import PageHeader from '../components/PageHeader.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { CONSOLE_BASE } from '../base';
import type { VersionInfo } from '../types';
import { formatTime } from '../utils/time';

const info = ref<VersionInfo | null>(null);
const loading = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const data = await gql<{ versionInfo: VersionInfo }>(
      `query VersionInfo { versionInfo { current latest updateAvailable changelog checkedAt } }`,
    );
    info.value = data.versionInfo;
  } finally {
    loading.value = false;
  }
}

const SETTINGS_TABS = [
  { to: '/settings', key: 'nav.settings' },
  { to: '/settings/plugins', key: 'nav.plugins' },
  { to: '/settings/logs', key: 'nav.logs' },
  { to: '/settings/about', key: 'nav.about' },
];

onMounted(load);
</script>

<template>
  <div>
    <PageHeader :title="t('about.title')" :subtitle="t('about.subtitle')" />

    <SectionTabs :items="SETTINGS_TABS" />

    <div class="about-grid">
      <section class="card">
        <h2>{{ t('about.versionTitle') }}</h2>
        <div class="kv"><span class="label">{{ t('settingsExtra.aboutVersion') }}</span><span class="mono">{{ info?.current ?? '—' }}</span></div>
        <div class="kv"><span class="label">{{ t('about.latest') }}</span><span class="mono">{{ info?.latest ?? '—' }}</span></div>
        <div class="kv">
          <span class="label">{{ t('about.status') }}</span>
          <span class="pill" :class="info?.updateAvailable ? 'pill--warn' : 'pill--ok'">
            {{ info?.updateAvailable ? t('about.updateAvailable') : t('about.upToDate') }}
          </span>
        </div>
        <div v-if="info?.changelog" class="changelog">
          <div class="label">{{ t('about.changelog') }}</div>
          <pre>{{ info.changelog }}</pre>
        </div>
        <div v-if="info?.checkedAt" class="hint">{{ t('about.checkedAt') }}: {{ formatTime(info.checkedAt) }}</div>
      </section>

      <section class="card">
        <h2>{{ t('about.stackTitle') }}</h2>
        <ul class="stack">
          <li>NestJS 10 + GraphQL (Apollo)</li>
          <li>Prisma 5 + SQLite</li>
          <li>Vue 3 + Element Plus + Monaco</li>
          <li>Node 原生 http/https 上游客户端（分阶段打点）</li>
        </ul>
      </section>

      <section class="card wide">
        <h2>{{ t('about.introTitle') }}</h2>
        <p>{{ t('about.intro1') }}</p>
        <p>{{ t('about.intro2') }}</p>
        <div class="kv"><span class="label">{{ t('settingsExtra.aboutConsole') }}</span><span class="mono">{{ CONSOLE_BASE }}/</span></div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.about-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.card {
  padding: 18px;
}
.card.wide {
  grid-column: 1 / -1;
}
h2 {
  margin: 0 0 12px;
  font-size: 15px;
}
.kv {
  display: flex;
  gap: 12px;
  padding: 5px 0;
  font-size: 12.5px;
}
.kv .label {
  min-width: 90px;
  color: var(--muted);
}
.changelog {
  margin-top: 12px;
}
.changelog pre {
  white-space: pre-wrap;
  font-size: 11.5px;
  margin: 6px 0;
}
.stack {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  line-height: 1.8;
}
.hint {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--muted);
}
@media (max-width: 899px) {
  .about-grid {
    grid-template-columns: 1fr;
  }
}
</style>
