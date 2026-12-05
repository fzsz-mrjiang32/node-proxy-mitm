<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Plus, Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { gql } from '../api';
import { t } from '../i18n';
import type { GatewayPortRow } from '../types';

const GATEWAY_TABS = [
  { to: '/gateway', key: 'nav.gatewaySites' },
  { to: '/gateway/ports', key: 'nav.gatewayPorts' },
  { to: '/gateway/dns', key: 'nav.gatewayDns' },
];

const FIELDS = `id port tls enabled note listening sites console error source`;
const rows = ref<GatewayPortRow[]>([]);
const loading = ref(false);

const dialogOpen = ref(false);
const saving = ref(false);
const form = reactive({ id: '', port: 8080, tls: false, enabled: true, note: '' });

async function load(): Promise<void> {
  loading.value = true;
  try {
    const data = await gql<{ gatewayPorts: GatewayPortRow[] }>(`query { gatewayPorts { ${FIELDS} } }`);
    rows.value = data.gatewayPorts;
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  form.id = '';
  form.port = 8080;
  form.tls = false;
  form.enabled = true;
  form.note = '';
  dialogOpen.value = true;
}

function openEdit(row: GatewayPortRow): void {
  if (row.source !== 'declared') return;
  form.id = row.id;
  form.port = row.port;
  form.tls = row.tls;
  form.enabled = row.enabled;
  form.note = row.note ?? '';
  dialogOpen.value = true;
}

async function save(): Promise<void> {
  const port = Number(form.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    ElMessage.warning(t('ports.invalid'));
    return;
  }
  saving.value = true;
  try {
    const data = await gql<{ saveGatewayPort: GatewayPortRow[] }>(
      `mutation($input: GatewayPortInput!) { saveGatewayPort(input: $input) { ${FIELDS} } }`,
      {
        input: {
          id: form.id || null,
          port,
          tls: form.tls,
          enabled: form.enabled,
          note: form.note || null,
        },
      },
    );
    rows.value = data.saveGatewayPort;
    dialogOpen.value = false;
    ElMessage.success(t('common.saved'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    saving.value = false;
  }
}

async function remove(row: GatewayPortRow): Promise<void> {
  try {
    await ElMessageBox.confirm(t('ports.confirmDelete', { port: row.port }), t('common.confirm'), { type: 'warning' });
  } catch {
    return;
  }
  try {
    const data = await gql<{ deleteGatewayPort: GatewayPortRow[] }>(
      `mutation($id: ID!) { deleteGatewayPort(id: $id) { ${FIELDS} } }`,
      { id: row.id },
    );
    rows.value = data.deleteGatewayPort;
    ElMessage.success(t('common.deleted'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

function sourceLabel(source: string): string {
  if (source === 'declared') return t('ports.sourceDeclared');
  if (source === 'console') return t('ports.sourceConsole');
  return t('ports.sourceSite');
}

onMounted(load);
</script>

<template>
  <div>
    <PageHeader :title="t('ports.title')" :subtitle="t('ports.subtitle')">
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">{{ t('common.refresh') }}</el-button>
        <el-button type="primary" :icon="Plus" @click="openCreate">{{ t('ports.add') }}</el-button>
      </template>
    </PageHeader>

    <SectionTabs :items="GATEWAY_TABS" />

    <div class="hint-card">
      {{ t('ports.hint') }}
    </div>

    <div v-loading="loading" class="port-grid">
      <article v-for="row in rows" :key="row.id" class="port-card" :class="{ off: !row.listening, declared: row.source === 'declared' }">
        <div class="pc-head">
          <span class="pc-num mono">{{ row.port }}</span>
          <span class="tag" :class="row.tls ? 'tag-ok' : ''">{{ row.tls ? 'HTTPS' : 'HTTP' }}</span>
          <span class="tag" :class="row.listening ? 'tag-ok' : 'tag-bad'">
            {{ row.listening ? t('ports.listening') : t('ports.unavailable') }}
          </span>
          <span class="grow"></span>
          <span class="tag tag-info">{{ sourceLabel(row.source) }}</span>
        </div>

        <div class="pc-meta">
          <span v-if="row.sites > 0">{{ t('ports.siteCount', { n: row.sites }) }}</span>
          <span v-if="row.console">{{ t('ports.consolePort') }}</span>
          <span v-if="!row.enabled" class="muted">{{ t('ports.disabled') }}</span>
          <span v-if="row.note" class="muted ellipsis">{{ row.note }}</span>
        </div>

        <div v-if="row.error" class="pc-error mono">{{ row.error }}</div>

        <div v-if="row.source === 'declared'" class="pc-actions">
          <button class="btn btn--sm" @click="openEdit(row)">{{ t('common.edit') }}</button>
          <button class="btn btn--sm btn--danger" @click="remove(row)">{{ t('common.delete') }}</button>
        </div>
      </article>
    </div>

    <div v-if="!loading && rows.length === 0" class="card card--tight empty">{{ t('ports.empty') }}</div>

    <el-dialog v-model="dialogOpen" :title="form.id ? t('ports.edit') : t('ports.add')" width="min(440px, 94vw)">
      <div class="form">
        <div class="field">
          <div class="label">{{ t('ports.port') }}</div>
          <el-input v-model.number="form.port" type="number" min="1" max="65535" />
          <div class="hint">{{ t('ports.portHint') }}</div>
        </div>
        <div class="row">
          <div class="field">
            <div class="label">{{ t('ports.protocol') }}</div>
            <el-radio-group v-model="form.tls">
              <el-radio :value="false">HTTP</el-radio>
              <el-radio :value="true">HTTPS</el-radio>
            </el-radio-group>
          </div>
          <div class="field">
            <div class="label">{{ t('ports.enabled') }}</div>
            <el-switch v-model="form.enabled" />
          </div>
        </div>
        <div class="field">
          <div class="label">{{ t('ports.note') }}</div>
          <el-input v-model="form.note" :placeholder="t('ports.notePlaceholder')" />
        </div>
      </div>
      <template #footer>
        <button class="btn" @click="dialogOpen = false">{{ t('common.cancel') }}</button>
        <button class="btn btn--primary" :disabled="saving" @click="save">
          {{ saving ? t('common.loading') : t('common.save') }}
        </button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.hint-card {
  margin-bottom: 14px;
  padding: 12px 14px;
  border: 1px dashed var(--line);
  border-radius: 12px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.6;
  background: var(--surface);
}
.port-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
  min-height: 60px;
}
.port-card {
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: var(--shadow-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.port-card.off {
  border-color: rgba(224, 72, 63, 0.35);
}
.pc-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pc-num {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.pc-meta {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ink-2);
}
.pc-error {
  color: var(--bad);
  font-size: 12px;
  word-break: break-all;
}
.pc-actions {
  display: flex;
  gap: 8px;
  margin-top: 2px;
}
.tag {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--field);
  color: var(--muted);
  border: 1px solid var(--line);
}
.tag-ok {
  color: var(--ok);
  border-color: rgba(15, 157, 107, 0.3);
  background: rgba(15, 157, 107, 0.08);
}
.tag-bad {
  color: var(--bad);
  border-color: rgba(224, 72, 63, 0.3);
  background: rgba(224, 72, 63, 0.08);
}
.tag-info {
  color: var(--accent);
  border-color: var(--accent-24);
  background: var(--accent-8);
}
</style>
