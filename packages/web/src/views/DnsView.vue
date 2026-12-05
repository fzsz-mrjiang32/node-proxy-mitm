<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Cloudy, Plus, Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { deleteDnsRecord, fetchDnsRecords, fetchDnsZones, gql, upsertDnsRecord } from '../api';
import { t } from '../i18n';
import { useMediaQuery } from '../composables/useMedia';
import type { DnsAccount, DnsRecord, DnsZone } from '../types';

const router = useRouter();
const isNarrow = useMediaQuery('(max-width: 767px)');

const accounts = ref<DnsAccount[]>([]);
const zones = ref<DnsZone[]>([]);
const records = ref<DnsRecord[]>([]);
const accountId = ref('');
const zoneId = ref('');
const loading = ref(false);
const loadingZones = ref(false);
const saving = ref(false);
const busyId = ref<string | null>(null);

/** 只有这三类记录支持橙色云代理 */
const PROXYABLE = new Set(['A', 'AAAA', 'CNAME']);
const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA'];
const TTL_OPTIONS: Array<{ value: number; labelKey: string }> = [
  { value: 1, labelKey: 'dns.ttlAuto' },
  { value: 60, labelKey: 'dns.ttl60' },
  { value: 300, labelKey: 'dns.ttl300' },
  { value: 3600, labelKey: 'dns.ttl3600' },
  { value: 86400, labelKey: 'dns.ttl86400' },
];

const GATEWAY_TABS = [
  { to: '/gateway', key: 'nav.gatewaySites' },
  { to: '/gateway/ports', key: 'nav.gatewayPorts' },
  { to: '/gateway/dns', key: 'nav.gatewayDns' },
];

const currentAccount = computed(() => accounts.value.find((a) => a.id === accountId.value) ?? null);

/* ---------------- 加载 ---------------- */

async function loadAccounts(): Promise<void> {
  try {
    const data = await gql<{ dnsAccounts: DnsAccount[] }>(
      `query { dnsAccounts { id name provider apiTokenMasked zoneId autoDns publicIp note createdAt } }`,
    );
    accounts.value = data.dnsAccounts;
    if (!accountId.value && accounts.value.length > 0) accountId.value = accounts.value[0].id;
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

async function loadZones(): Promise<void> {
  zones.value = [];
  zoneId.value = '';
  if (!accountId.value) return;
  loadingZones.value = true;
  try {
    zones.value = await fetchDnsZones(accountId.value);
    // 优先用账号里已保存的 zoneId，否则取第一个
    const preferred = currentAccount.value?.zoneId ?? '';
    const hit = zones.value.find((z) => z.id === preferred) ?? zones.value[0];
    zoneId.value = hit?.id ?? '';
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('dns.loadFailed'));
  } finally {
    loadingZones.value = false;
  }
}

async function loadRecords(): Promise<void> {
  if (!accountId.value || !zoneId.value) {
    records.value = [];
    return;
  }
  loading.value = true;
  try {
    records.value = await fetchDnsRecords(accountId.value, zoneId.value);
  } catch (e) {
    records.value = [];
    ElMessage.error(e instanceof Error ? e.message : t('dns.loadFailed'));
  } finally {
    loading.value = false;
  }
}

async function refreshAll(): Promise<void> {
  await loadAccounts();
  await loadZones();
  await loadRecords();
}

watch(accountId, async () => {
  const prevZone = zoneId.value;
  await loadZones();
  // zoneId 变了会触发下面的 watcher；没变（同 id 的 zone）就手动刷一次，避免记录不更新
  if (zoneId.value === prevZone) await loadRecords();
});
watch(zoneId, loadRecords);

/* ---------------- 类型 / TTL 展示 ---------------- */

function typeClass(type: string): string {
  const up = String(type ?? '').toUpperCase();
  if (up === 'A' || up === 'AAAA' || up === 'CNAME') return 'type--blue';
  if (up === 'MX') return 'type--purple';
  if (up === 'TXT') return 'type--gray';
  if (up === 'NS') return 'type--green';
  return 'type--default';
}

function ttlLabel(ttl: number): string {
  if (ttl === 1) return t('dns.ttlAuto');
  if (ttl % 86400 === 0) return `${ttl / 86400}d`;
  if (ttl % 3600 === 0) return `${ttl / 3600}h`;
  if (ttl % 60 === 0) return `${ttl / 60}m`;
  return `${ttl}s`;
}

function canProxy(type: string): boolean {
  return PROXYABLE.has(String(type ?? '').toUpperCase());
}

/* ---------------- 新增 / 编辑 ---------------- */

const dialog = ref(false);
const editingId = ref<string | null>(null);
const form = reactive({ type: 'A', name: '', content: '', ttl: 1, proxied: false });

function openCreate(): void {
  if (!zoneId.value) {
    ElMessage.warning(t('dns.noZone'));
    return;
  }
  editingId.value = null;
  Object.assign(form, { type: 'A', name: '', content: '', ttl: 1, proxied: false });
  dialog.value = true;
}

function openEdit(row: DnsRecord): void {
  editingId.value = row.id;
  Object.assign(form, {
    type: row.type,
    name: row.name,
    content: row.content,
    ttl: TTL_OPTIONS.some((o) => o.value === row.ttl) ? row.ttl : 300,
    proxied: row.proxied,
  });
  dialog.value = true;
}

// 类型切到不支持代理时强制关闭代理开关，避免提交被 CF 拒绝
watch(
  () => form.type,
  (type) => {
    if (!canProxy(type)) form.proxied = false;
  },
);

async function submit(): Promise<void> {
  if (!accountId.value || !zoneId.value) return;
  if (!form.name.trim()) {
    ElMessage.warning(t('dns.name'));
    return;
  }
  saving.value = true;
  try {
    await upsertDnsRecord(accountId.value, zoneId.value, {
      id: editingId.value,
      type: form.type,
      name: form.name.trim(),
      content: form.content.trim(),
      ttl: form.ttl,
      proxied: canProxy(form.type) ? form.proxied : false,
    });
    dialog.value = false;
    ElMessage.success(t('dns.saved'));
    await loadRecords();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    saving.value = false;
  }
}

/** 一键切换代理开关：直接 PUT 同一条记录 */
async function toggleProxy(row: DnsRecord): Promise<void> {
  if (!accountId.value || !zoneId.value || !canProxy(row.type)) return;
  busyId.value = row.id;
  try {
    const updated = await upsertDnsRecord(accountId.value, zoneId.value, {
      id: row.id,
      type: row.type,
      name: row.name,
      content: row.content,
      ttl: row.ttl,
      proxied: !row.proxied,
    });
    row.proxied = updated.proxied;
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
    await loadRecords();
  } finally {
    busyId.value = null;
  }
}

async function remove(row: DnsRecord): Promise<void> {
  try {
    await ElMessageBox.confirm(t('dns.deleteConfirm', { name: row.name }), t('common.confirm'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
    });
  } catch {
    return;
  }
  busyId.value = row.id;
  try {
    await deleteDnsRecord(accountId.value, zoneId.value, row.id);
    ElMessage.success(t('dns.deleteDone'));
    await loadRecords();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    busyId.value = null;
  }
}

onMounted(async () => {
  await loadAccounts();
  await loadZones();
  await loadRecords();
});
</script>

<template>
  <div>
    <PageHeader :title="t('dns.title')" :subtitle="t('dns.subtitle')">
      <template #actions>
        <span class="pill">{{ t('dns.total', { n: records.length }) }}</span>
        <button class="btn" :disabled="loading" @click="refreshAll">
          <el-icon :size="14" :class="{ spin: loading }"><Refresh /></el-icon>
          {{ t('common.refresh') }}
        </button>
      </template>
    </PageHeader>

    <SectionTabs :items="GATEWAY_TABS" />

    <!-- 账号 / Zone 联动 -->
    <div class="selector">
      <el-select v-model="accountId" class="sel" :placeholder="t('dns.account')" :disabled="accounts.length === 0">
        <el-option v-for="a in accounts" :key="a.id" :label="`${a.name} · ${a.apiTokenMasked}`" :value="a.id" />
      </el-select>
      <el-select
        v-model="zoneId"
        class="sel"
        :placeholder="loadingZones ? t('dns.loadingZones') : t('dns.zone')"
        :disabled="zones.length === 0"
        :loading="loadingZones"
      >
        <el-option v-for="z in zones" :key="z.id" :label="z.name" :value="z.id" />
      </el-select>
      <el-button type="primary" :icon="Plus" :disabled="!zoneId" @click="openCreate">{{ t('dns.newRecord') }}</el-button>
    </div>

    <div v-if="accounts.length === 0" class="empty-card">
      <p>{{ t('dns.noAccount') }}</p>
      <el-button @click="router.push('/gateway')">{{ t('dns.goGateway') }}</el-button>
    </div>

    <!-- 移动端卡片 -->
    <div v-else-if="isNarrow" class="cards" v-loading="loading">
      <div v-for="row in records" :key="row.id" class="rec-card">
        <div class="rc-head">
          <span class="type-tag" :class="typeClass(row.type)">{{ row.type }}</span>
          <span class="mono rc-name">{{ row.name }}</span>
          <el-icon
            v-if="canProxy(row.type)"
            class="cloud"
            :class="{ on: row.proxied }"
            :size="16"
            @click="toggleProxy(row)"
          >
            <Cloudy />
          </el-icon>
        </div>
        <div class="mono rc-content">{{ row.content }}</div>
        <div class="rc-foot">
          <span class="muted small">{{ t('dns.ttl') }} · {{ ttlLabel(row.ttl) }}</span>
          <span class="rc-actions">
            <el-button size="small" @click="openEdit(row)">{{ t('common.edit') }}</el-button>
            <el-button size="small" type="danger" plain :loading="busyId === row.id" @click="remove(row)">
              {{ t('common.delete') }}
            </el-button>
          </span>
        </div>
      </div>
      <div v-if="records.length === 0 && !loading" class="empty">{{ t('dns.noRecords') }}</div>
    </div>

    <!-- 桌面表格：行高 48px，hover 高亮，接近 Cloudflare -->
    <div v-else class="table-card">
      <el-table
        :data="records"
        v-loading="loading"
        :row-style="{ height: '48px' }"
        style="width: 100%"
      >
        <el-table-column :label="t('dns.type')" width="104">
          <template #default="{ row }">
            <span class="type-tag" :class="typeClass(row.type)">{{ row.type }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('dns.name')" min-width="200">
          <template #default="{ row }">
            <span class="mono">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('dns.content')" min-width="240">
          <template #default="{ row }">
            <span class="mono content-cell">{{ row.content }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('dns.ttl')" width="96">
          <template #default="{ row }">
            <span class="muted">{{ ttlLabel(row.ttl) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('dns.proxied')" width="110">
          <template #default="{ row }">
            <el-tooltip
              :content="canProxy(row.type) ? (row.proxied ? t('dns.proxiedOn') : t('dns.proxiedOff')) : t('dns.proxiedUnsupported')"
              placement="top"
            >
              <el-icon
                class="cloud"
                :class="{ on: row.proxied, off: !canProxy(row.type) }"
                :size="17"
                @click="toggleProxy(row)"
              >
                <Cloudy />
              </el-icon>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column :label="t('common.actions')" width="140" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row)">{{ t('common.edit') }}</el-button>
            <el-button link type="danger" :loading="busyId === row.id" @click="remove(row)">
              {{ t('common.delete') }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="records.length === 0 && !loading" class="empty">{{ t('dns.noRecords') }}</div>
    </div>

    <!-- 新增 / 编辑 -->
    <el-dialog
      v-model="dialog"
      :title="editingId ? t('dns.editRecord') : t('dns.newRecord')"
      :width="isNarrow ? '94%' : '520px'"
      append-to-body
      :close-on-click-modal="false"
    >
      <el-form label-position="top">
        <div class="grid-2">
          <el-form-item :label="t('dns.type')">
            <el-select v-model="form.type" style="width: 100%">
              <el-option v-for="ty in TYPES" :key="ty" :label="ty" :value="ty" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('dns.ttl')">
            <el-select v-model="form.ttl" style="width: 100%">
              <el-option v-for="o in TTL_OPTIONS" :key="o.value" :label="t(o.labelKey)" :value="o.value" />
            </el-select>
            <div class="hint">{{ t('dns.ttlHint') }}</div>
          </el-form-item>
        </div>

        <el-form-item :label="t('dns.name')">
          <el-input v-model="form.name" class="mono" :placeholder="t('dns.namePlaceholder')" />
        </el-form-item>

        <el-form-item :label="t('dns.content')">
          <el-input
            v-if="form.type === 'TXT'"
            v-model="form.content"
            type="textarea"
            :rows="3"
            class="mono"
            :placeholder="t('dns.contentPlaceholder')"
          />
          <el-input v-else v-model="form.content" class="mono" :placeholder="t('dns.contentPlaceholder')" />
        </el-form-item>

        <el-form-item :label="t('dns.proxied')">
          <div class="proxy-row">
            <el-switch v-model="form.proxied" :disabled="!canProxy(form.type)" />
            <el-icon class="cloud" :class="{ on: form.proxied && canProxy(form.type) }" :size="18"><Cloudy /></el-icon>
            <span class="hint inline">{{ canProxy(form.type) ? t('dns.proxiedHint') : t('dns.proxiedUnsupported') }}</span>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="saving" @click="submit">{{ t('common.save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.selector {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 14px;
}
.sel {
  width: 220px;
}
.table-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  box-shadow: var(--shadow-soft);
}
.mono {
  font-family: var(--mono);
  font-size: 12.5px;
}
.content-cell {
  word-break: break-all;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
.hint {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 4px;
  line-height: 1.45;
}
.hint.inline {
  margin-top: 0;
}
.empty {
  padding: 24px;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
}
.empty-card {
  background: var(--surface);
  border: 1px dashed var(--line);
  border-radius: 14px;
  padding: 22px;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
}
.empty-card p {
  margin: 0 0 12px;
}

/* 类型 tag：圆角小方块，配色对齐 Cloudflare */
.type-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 46px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.type--blue {
  background: rgba(47, 92, 246, 0.1);
  color: #2f5cf6;
}
.type--purple {
  background: rgba(124, 58, 237, 0.1);
  color: #7c3aed;
}
.type--gray {
  background: rgba(123, 134, 152, 0.14);
  color: #6b7789;
}
.type--green {
  background: rgba(15, 157, 107, 0.12);
  color: #0f9d6b;
}
.type--default {
  background: var(--field);
  color: var(--ink-2);
}

/* 橙色小云：仅 A/AAAA/CNAME 可点 */
.cloud {
  color: #b9c0cc;
  cursor: pointer;
  transition: color 0.15s ease, transform 0.15s ease;
}
.cloud:hover {
  transform: scale(1.08);
}
.cloud.on {
  color: #f6821f;
}
.cloud.off {
  cursor: not-allowed;
  opacity: 0.55;
}
.proxy-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.spin {
  animation: dns-spin 0.9s linear infinite;
}
@keyframes dns-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Cloudflare 风格：hover 整行高亮 */
:deep(.el-table__row:hover > td.el-table__cell) {
  background: var(--field) !important;
}

/* 移动端卡片 */
.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rec-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 13px;
  padding: 11px 12px;
  box-shadow: var(--shadow-soft);
}
.rc-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rc-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.rc-content {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--ink-2);
  word-break: break-all;
}
.rc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
}
.rc-actions {
  display: flex;
  gap: 6px;
}

@media (max-width: 767px) {
  .selector {
    width: 100%;
  }
  .sel {
    flex: 1;
    width: auto;
    min-width: 140px;
  }
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
</style>
