<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Refresh, Search } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import { banIp, banIps, deleteDeviceIdentity, gqlBatch, lookupDeviceUsers, bindDeviceIdentityUsers, tagIps, unbanIp, unbanIps, whitelistIps } from '../api';
import { t } from '../i18n';
import { useMediaQuery } from '../composables/useMedia';
import { formatRelative, formatTime } from '../utils/time';
import { truncateIdentity } from '../utils/identity-display';
import type { DeviceLookupResult, IpIdentityRange, IpIdentityRow } from '../types';

/** 表格在 <768px 时退化为卡片列表（比 900px 的侧栏断点更窄，平板仍用表格） */
const isNarrow = useMediaQuery('(max-width: 767px)');

const RANGES: Array<{ value: IpIdentityRange; labelKey: string }> = [
  { value: '1h', labelKey: 'ipIdentity.range1h' },
  { value: '24h', labelKey: 'ipIdentity.range24h' },
  { value: '7d', labelKey: 'ipIdentity.range7d' },
  { value: '30d', labelKey: 'ipIdentity.range30d' },
];

const range = ref<IpIdentityRange>('24h');
const keyword = ref('');
const onlyBound = ref(false);
/** F10.21 地域筛选（服务端过滤）：国家多选（逗号分隔 ISO 码）+ 地区名 */
const countriesText = ref('');
const regionText = ref('');
/** F10.27 反查：配置开关（未配置置灰入口） */
const deviceLookupEnabled = ref(false);
/** F10.3：服务端排序（lastSeen | count | ip | tag；desc）。空串=默认顺序 */
const sortField = ref('');
const rows = ref<IpIdentityRow[]>([]);
/** 本机地址：封禁等于把自己锁死，按钮直接禁用（服务端仍会二次拦截） */
const localIps = ref<string[]>([]);
const loading = ref(false);
const busyIp = ref<string | null>(null);

/** F9.2：多选 IP（四项批量操作共用） */
const selectedIps = ref<string[]>([]);
const batchBanOpen = ref(false);
const batchBanReason = ref('');
const batchBanMethod = ref<'drop' | 'status403'>('drop');

/** 占比条分母：当前列表最大值（同一时间窗口内横向可比） */
const maxCount = computed(() => rows.value.reduce((m, r) => Math.max(m, r.count), 0) || 1);

async function load(): Promise<void> {
  loading.value = true;
  try {
    // 合并为一次请求：身份列表 + 本机地址（用于禁用封禁按钮）+ 反查开关
    const [list, locals, cfg] = await gqlBatch<
      [IpIdentityRow[], string[], { deviceLookupEnabled: boolean }]
    >([
      {
        query: `query IpIdentities($range: String, $keyword: String, $onlyBound: Boolean, $take: Int, $filter: IpIdentityFilterInput, $sort: IpIdentitySortInput) {
          ipIdentities(range: $range, keyword: $keyword, onlyBound: $onlyBound, take: $take, filter: $filter, sort: $sort) {
            ip count lastSeen geo userName accountKey banned banExpiresAt tag whitelisted
            users { userName accountKey lastSeen }
          }
        }`,
        variables: {
          range: range.value,
          keyword: keyword.value.trim() || null,
          onlyBound: onlyBound.value,
          take: 200,
          filter: {
            countries: countriesText.value
              .split(',')
              .map((s) => s.trim().toUpperCase())
              .filter(Boolean),
            region: regionText.value.trim() || null,
          },
          sort: sortField.value ? { field: sortField.value, order: 'desc' } : null,
        },
      },
      { query: `query { localMachineIps }` },
      { query: `query { config { deviceLookupEnabled } }` },
    ]);
    rows.value = list;
    localIps.value = locals;
    deviceLookupEnabled.value = cfg.deviceLookupEnabled === true;
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    loading.value = false;
  }
}

function setRange(next: IpIdentityRange): void {
  if (range.value === next) return;
  range.value = next;
  void load();
}

function isLocal(ip: string): boolean {
  return localIps.value.includes(ip);
}

function isBound(row: IpIdentityRow): boolean {
  return Boolean(row.userName) || Boolean(row.accountKey);
}

/**
 * F12.2：UID（accountKey）为主键——渲染过滤（存量加密串不展示）+ 超长截断。
 * 存量条目 accountKey 可能是 userName（旧口径，不回写），此时回退展示该值。
 */
function uidOf(row: IpIdentityRow): string {
  return truncateIdentity(row.accountKey) || truncateIdentity(row.userName) || '';
}

/** F12.2：userName 副行（同样过渲染过滤） */
function nameOf(row: IpIdentityRow): string {
  return truncateIdentity(row.userName) || '';
}

/** F12.2：绑定用户单项的主键文本（UID 优先，渲染过滤同上） */
function userPrimary(u: { userName?: string | null; accountKey?: string | null }): string {
  return truncateIdentity(u.accountKey) || truncateIdentity(u.userName) || '';
}

/**
 * F10.9：同 IP 多用户绑定中除最近一个（row.userName）之外的其余用户。
 * 后端 users 按 lastSeen 新→旧排序；userName 字段即列表头，去重后返回剩余项。
 */
function extraUsers(row: IpIdentityRow): Array<{ userName: string | null; accountKey: string | null; lastSeen: string }> {
  const users = row.users ?? [];
  if (users.length <= 1) return [];
  return users
    .filter((u) => u.userName !== row.userName || u.accountKey !== row.accountKey)
    .slice(0, 4);
}

/** 已绑定行加绿色左边线 + 轻微高亮；已封禁行再叠一层红色调 */
function rowClass({ row }: { row: IpIdentityRow }): string {
  const classes: string[] = [];
  if (isBound(row)) classes.push('ip-bound');
  if (row.banned) classes.push('ip-banned');
  return classes.join(' ');
}

function ratio(row: IpIdentityRow): number {
  return Math.max(2, Math.round((row.count / maxCount.value) * 100));
}

/** 封禁：弹窗输入原因 + 选择处置方式（缺省走全局默认），随后刷新列表 */
const banDialogIp = ref('');
const banDialogOpen = ref(false);
const banReason = ref('');
const banMethod = ref<'drop' | 'status403'>('drop');

function openBan(row: IpIdentityRow): void {
  if (isLocal(row.ip)) {
    ElMessage.warning(t('ipIdentity.localBanBlocked'));
    return;
  }
  banDialogIp.value = row.ip;
  banReason.value = '';
  banMethod.value = 'drop';
  banDialogOpen.value = true;
}

async function confirmBan(): Promise<void> {
  const ip = banDialogIp.value;
  if (!ip) return;
  busyIp.value = ip;
  try {
    await banIp(ip, banReason.value, banMethod.value);
    banDialogOpen.value = false;
    ElMessage.success(t('ipIdentity.banDone'));
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    busyIp.value = null;
  }
}

async function unban(row: IpIdentityRow): Promise<void> {
  try {
    await ElMessageBox.confirm(t('ipIdentity.unbanConfirm', { ip: row.ip }), t('ipIdentity.unban'), {
      type: 'warning',
      confirmButtonText: t('ipIdentity.unban'),
      cancelButtonText: t('common.cancel'),
    });
  } catch {
    return;
  }
  busyIp.value = row.ip;
  try {
    await unbanIp(row.ip);
    ElMessage.success(t('ipIdentity.unbanDone'));
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    busyIp.value = null;
  }
}

/* ---------------------------- F9.2：四项批量操作 ---------------------------- */
function toggleIp(ip: string): void {
  const i = selectedIps.value.indexOf(ip);
  if (i >= 0) selectedIps.value.splice(i, 1);
  else selectedIps.value.push(ip);
}

function selectAllIps(): void {
  selectedIps.value =
    selectedIps.value.length === rows.value.length ? [] : rows.value.map((r) => r.ip);
}

function needSelection(): boolean {
  if (selectedIps.value.length > 0) return false;
  ElMessage.warning(t('ipBatch.selectFirst'));
  return true;
}

async function runBatch(action: () => Promise<{ count: number }>): Promise<void> {
  busyIp.value = '@batch';
  try {
    const result = await action();
    ElMessage.success(t('ipBatch.done', { n: result.count }));
    selectedIps.value = [];
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    busyIp.value = null;
  }
}

function openBatchBan(): void {
  if (needSelection()) return;
  batchBanReason.value = '';
  batchBanMethod.value = 'drop';
  batchBanOpen.value = true;
}

async function confirmBatchBan(): Promise<void> {
  batchBanOpen.value = false;
  await runBatch(() => banIps(selectedIps.value, batchBanMethod.value));
}

async function batchUnban(): Promise<void> {
  if (needSelection()) return;
  try {
    await ElMessageBox.confirm(
      t('ipBatch.unbanConfirm', { n: selectedIps.value.length }),
      t('ipBatch.unban'),
      { type: 'warning' },
    );
  } catch {
    return;
  }
  await runBatch(() => unbanIps(selectedIps.value));
}

async function batchTag(): Promise<void> {
  if (needSelection()) return;
  let tag = '';
  try {
    const res = await ElMessageBox.prompt(t('ipBatch.tagPrompt'), t('ipBatch.tagTitle'), {
      inputPlaceholder: t('ipBatch.tagPrompt'),
    });
    tag = res.value ?? '';
  } catch {
    return;
  }
  await runBatch(() => tagIps(selectedIps.value, tag));
}

async function batchWhitelist(enabled: boolean): Promise<void> {
  if (needSelection()) return;
  try {
    await ElMessageBox.confirm(
      enabled
        ? t('ipBatch.whitelistConfirm', { n: selectedIps.value.length })
        : t('ipBatch.unwhitelistConfirm', { n: selectedIps.value.length }),
      enabled ? t('ipBatch.whitelist') : t('ipBatch.unwhitelist'),
      { type: 'warning' },
    );
  } catch {
    return;
  }
  await runBatch(() => whitelistIps(selectedIps.value, enabled));
}

/* ---------------------------- F10.27 deviceId 反查绑定用户 ---------------------------- */
/**
 * 铁律：只调 query 类接口查询 + 绑定，任何情况下不发起登录动作（G.20）。
 * 未配置（deviceLookupEnabled=false）时入口置灰。
 * 流程：输入 deviceId → lookup 预览用户列表 → 一键写入 DeviceIdentity → 提示刷新 chips。
 */
const lookupDeviceId = ref('');
const lookupResult = ref<DeviceLookupResult | null>(null);
const lookupBusy = ref(false);
const lookupWriting = ref(false);

function deviceLookupHint(): string {
  return deviceLookupEnabled.value ? t('deviceLookup.hint') : t('deviceLookup.notConfigured');
}

async function runLookup(): Promise<void> {
  const id = lookupDeviceId.value.trim();
  if (!id) {
    ElMessage.warning(t('deviceLookup.inputRequired'));
    return;
  }
  lookupBusy.value = true;
  try {
    const result = await lookupDeviceUsers(id);
    lookupResult.value = result;
    if (!result.ok) ElMessage.warning(result.message || t('deviceLookup.failed'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    lookupBusy.value = false;
  }
}

/** 反查用户 chips 的稳定 key（对象不能直接作 :key） */
function userKey(u: { userName?: string | null; accountKey?: string | null }, i: number): string {
  return `${u.accountKey ?? ''}-${u.userName ?? ''}-${i}`;
}

async function writeLookupUsers(): Promise<void> {
  const result = lookupResult.value;
  if (!result?.ok || result.users.length === 0) return;
  lookupWriting.value = true;
  try {
    const bound = await bindDeviceIdentityUsers(lookupDeviceId.value.trim(), result.users);
    if (bound) {
      ElMessage.success(t('deviceLookup.writeDone', { n: result.users.length }));
      lookupResult.value = null;
      lookupDeviceId.value = '';
      await load();
    } else {
      ElMessage.warning(t('deviceLookup.failed'));
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    lookupWriting.value = false;
  }
}

/* ---------------------------- F12.4：删除设备身份记录 ---------------------------- */
const deletingIdentity = ref(false);

/** 删除 deviceId 对应的 DeviceIdentity 行（二次确认），成功后刷新列表 */
async function deleteIdentityRecord(): Promise<void> {
  const id = lookupDeviceId.value.trim();
  if (!id) {
    ElMessage.warning(t('deviceLookup.inputRequired'));
    return;
  }
  try {
    await ElMessageBox.confirm(t('deviceLookup.deleteConfirm', { id }), t('deviceLookup.delete'), {
      type: 'warning',
      confirmButtonText: t('deviceLookup.delete'),
      cancelButtonText: t('common.cancel'),
    });
  } catch {
    return;
  }
  deletingIdentity.value = true;
  try {
    const ok = await deleteDeviceIdentity(id);
    if (ok) {
      ElMessage.success(t('deviceLookup.deleteDone'));
      lookupResult.value = null;
      lookupDeviceId.value = '';
      await load();
    } else {
      ElMessage.warning(t('deviceLookup.deleteMissing'));
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    deletingIdentity.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <PageHeader :title="t('ipIdentity.title')" :subtitle="t('ipIdentity.subtitle')">
      <template #actions>
        <span class="pill">{{ t('ipIdentity.total', { n: rows.length }) }}</span>
        <button class="btn" :disabled="loading" @click="load">
          <el-icon :size="14" :class="{ spin: loading }"><Refresh /></el-icon>
          {{ t('common.refresh') }}
        </button>
      </template>
    </PageHeader>

    <!-- 筛选栏：时间范围 chips + 搜索 + 仅看已绑定 + 地域筛选（F10.21 服务端过滤） -->
    <div class="filters">
      <div class="chips">
        <button
          v-for="r in RANGES"
          :key="r.value"
          type="button"
          class="chip"
          :class="{ on: range === r.value }"
          @click="setRange(r.value)"
        >
          {{ t(r.labelKey) }}
        </button>
      </div>
      <div class="filter-right">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :placeholder="t('ipIdentity.keyword')"
          @keyup.enter="load"
          @clear="load"
        />
        <el-input
          v-model="countriesText"
          class="geo-input mono"
          clearable
          :placeholder="t('ipIdentity.countriesPh')"
          @keyup.enter="load"
          @clear="load"
        />
        <el-input
          v-model="regionText"
          class="geo-input"
          clearable
          :placeholder="t('ipIdentity.regionPh')"
          @keyup.enter="load"
          @clear="load"
        />
        <label class="bound-switch">
          <el-switch v-model="onlyBound" size="small" @change="load" />
          <span>{{ t('ipIdentity.onlyBound') }}</span>
        </label>
        <!-- F10.3：服务端排序 -->
        <el-select v-model="sortField" clearable class="sort-select" :placeholder="t('ipIdentity.sortBy')" @change="load">
          <el-option :label="t('ipIdentity.lastSeen')" value="lastSeen" />
          <el-option :label="t('ipIdentity.count')" value="count" />
          <el-option label="IP" value="ip" />
          <el-option :label="t('ipBatch.tag')" value="tag" />
        </el-select>
      </div>
    </div>

    <!-- F10.27 deviceId 反查（仅查询接口；未配置置灰） -->
    <div class="card lookup-card">
      <div class="lookup-row">
        <span class="lookup-title">{{ t('deviceLookup.title') }}</span>
        <el-tooltip :content="deviceLookupHint()" placement="top" :disabled="deviceLookupEnabled">
          <span class="lookup-input">
            <el-input
              v-model="lookupDeviceId"
              class="mono"
              :disabled="!deviceLookupEnabled"
              :placeholder="t('deviceLookup.placeholder')"
              @keyup.enter="runLookup"
            />
          </span>
        </el-tooltip>
        <el-button
          type="primary"
          :loading="lookupBusy"
          :disabled="!deviceLookupEnabled"
          @click="runLookup"
        >
          <el-icon v-if="!lookupBusy" :size="13" class="btn-ico"><Search /></el-icon>
          {{ t('deviceLookup.query') }}
        </el-button>
        <!-- F12.4：删除该 deviceId 的设备身份记录（二次确认） -->
        <el-button
          type="danger"
          plain
          :loading="deletingIdentity"
          :disabled="!deviceLookupEnabled || !lookupDeviceId.trim()"
          @click="deleteIdentityRecord"
        >
          {{ t('deviceLookup.delete') }}
        </el-button>
      </div>
      <div v-if="lookupResult" class="lookup-result">
        <template v-if="lookupResult.ok && lookupResult.users.length > 0">
          <!-- F12.2：UID 为主（mono 置顶），userName/name 为副行 -->
          <span v-for="(u, i) in lookupResult.users" :key="userKey(u, i)" class="chip-chip">
            <span class="chip-uid mono">{{ u.accountKey || u.userName }}</span>
            <span v-if="u.userName && u.accountKey" class="chip-name">{{ u.userName }}</span>
          </span>
          <span class="grow"></span>
          <el-button type="success" :loading="lookupWriting" @click="writeLookupUsers">
            {{ t('deviceLookup.writeIn', { n: lookupResult.users.length }) }}
          </el-button>
        </template>
        <span v-else-if="lookupResult.ok" class="muted small">{{ t('deviceLookup.noUsers') }}</span>
        <span v-else class="small lookup-err">{{ lookupResult.message || t('deviceLookup.failed') }}</span>
      </div>
      <p class="hint lookup-hint">{{ deviceLookupHint() }}</p>
    </div>

    <p class="hint">{{ t('ipIdentity.hint') }}</p>

    <!-- F9.2：四项批量操作 -->
    <div class="batch-bar">
      <span class="batch-title">{{ t('ipBatch.title') }}</span>
      <span class="pill">{{ t('ipBatch.selected', { n: selectedIps.length }) }}</span>
      <button class="btn btn--sm" @click="selectAllIps">
        {{ selectedIps.length === rows.length && rows.length > 0 ? t('batch.clear') : t('batch.selectAll') }}
      </button>
      <button class="btn btn--sm btn--danger" :disabled="!selectedIps.length" @click="openBatchBan">
        {{ t('ipBatch.ban') }}
      </button>
      <button class="btn btn--sm" :disabled="!selectedIps.length" @click="batchUnban">{{ t('ipBatch.unban') }}</button>
      <button class="btn btn--sm" :disabled="!selectedIps.length" @click="batchTag">{{ t('ipBatch.tag') }}</button>
      <button class="btn btn--sm" :disabled="!selectedIps.length" @click="batchWhitelist(true)">
        {{ t('ipBatch.whitelist') }}
      </button>
      <button class="btn btn--sm" :disabled="!selectedIps.length" @click="batchWhitelist(false)">
        {{ t('ipBatch.unwhitelist') }}
      </button>
      <span class="hint batch-hint">{{ t('ipBatch.skippedLocal') }}</span>
    </div>

    <!-- 移动端：卡片列表 -->
    <div v-if="isNarrow" class="cards" v-loading="loading">
      <div v-for="row in rows" :key="row.ip" class="card-row" :class="rowClass({ row })">
        <div class="cr-head">
          <label class="ip-check" @click.stop>
            <input type="checkbox" :checked="selectedIps.includes(row.ip)" @change="toggleIp(row.ip)" />
          </label>
          <span class="mono ip">{{ row.ip }}</span>
          <el-tag v-if="row.banned" type="danger" size="small" effect="dark">{{ t('ipIdentity.banned') }}</el-tag>
          <el-tag v-else-if="isBound(row)" type="success" size="small">{{ t('ipIdentity.boundTag') }}</el-tag>
          <el-tag v-if="row.whitelisted" type="warning" size="small">{{ t('ipBatch.whitelisted') }}</el-tag>
        </div>
        <div class="cr-meta">
          <span class="mono">{{ t('ipIdentity.count') }} · {{ row.count }}</span>
          <span class="muted">{{ formatRelative(row.lastSeen) }}</span>
          <span v-if="row.tag" class="tag-chip mono">{{ row.tag }}</span>
        </div>
        <div class="cr-identity">
          <!-- F12.2：UID 为主键（mono 置顶），userName 为副行 -->
          <template v-if="uidOf(row)">
            <el-tag type="success" size="small" class="mono">{{ uidOf(row) }}</el-tag>
            <span v-if="nameOf(row)" class="sub-name">{{ nameOf(row) }}</span>
          </template>
          <!-- F10.9：同 IP 多用户绑定的其余用户 -->
          <el-tag
            v-for="u in extraUsers(row)"
            :key="`${u.accountKey ?? ''}-${u.userName ?? ''}`"
            type="info"
            size="small"
            effect="plain"
            class="mono"
          >{{ userPrimary(u) }}</el-tag>
          <span v-if="!uidOf(row) && !extraUsers(row).length" class="muted">{{ t('ipIdentity.unknown') }}</span>
        </div>
        <div class="cr-foot">
          <span class="muted small">{{ row.geo || t('common.none') }}</span>
          <el-button
            v-if="row.banned"
            size="small"
            :loading="busyIp === row.ip"
            @click="unban(row)"
          >
            {{ t('ipIdentity.unban') }}
          </el-button>
          <el-button
            v-else
            size="small"
            type="danger"
            plain
            :loading="busyIp === row.ip"
            :disabled="isLocal(row.ip)"
            :title="isLocal(row.ip) ? t('ipIdentity.localBanBlocked') : ''"
            @click="openBan(row)"
          >
            {{ isLocal(row.ip) ? t('ipIdentity.local') : t('ipIdentity.ban') }}
          </el-button>
        </div>
      </div>
      <div v-if="rows.length === 0 && !loading" class="empty">{{ t('ipIdentity.empty') }}</div>
    </div>

    <!-- 桌面端：表格 -->
    <div v-else class="table-card">
      <el-table :data="rows" v-loading="loading" size="small" :row-class-name="rowClass" style="width: 100%">
        <el-table-column width="44">
          <template #default="{ row }">
            <input type="checkbox" :checked="selectedIps.includes(row.ip)" @change="toggleIp(row.ip)" />
          </template>
        </el-table-column>
        <el-table-column :label="t('ipIdentity.ip')" min-width="170">
          <template #default="{ row }">
            <span class="mono ip">{{ row.ip }}</span>
          </template>
        </el-table-column>

        <el-table-column :label="t('ipIdentity.count')" min-width="180">
          <template #default="{ row }">
            <div class="count-cell">
              <span class="count mono">{{ row.count }}</span>
              <span class="bar"><i :style="{ width: ratio(row) + '%' }"></i></span>
            </div>
          </template>
        </el-table-column>

        <el-table-column :label="t('ipIdentity.lastSeen')" width="130">
          <template #default="{ row }">
            <span :title="formatTime(row.lastSeen)">{{ formatRelative(row.lastSeen) }}</span>
          </template>
        </el-table-column>

        <el-table-column :label="t('ipIdentity.geo')" min-width="130">
          <template #default="{ row }">
            <span :class="{ muted: !row.geo }">{{ row.geo || t('common.none') }}</span>
          </template>
        </el-table-column>

        <el-table-column :label="t('ipIdentity.identity')" min-width="190">
          <template #default="{ row }">
            <!-- F12.2：UID 为主键（mono 置顶），userName 为副行；渲染过滤防存量长串 -->
            <div v-if="uidOf(row)" class="identity-cell">
              <el-tooltip :content="row.accountKey || uidOf(row)" placement="top" :disabled="(row.accountKey ?? '').length <= 48">
                <el-tag type="success" size="small" class="mono uid-tag">{{ uidOf(row) }}</el-tag>
              </el-tooltip>
              <span v-if="nameOf(row)" class="sub-name">{{ nameOf(row) }}</span>
            </div>
            <!-- F10.9：同 IP 多用户绑定（userName 字段是最近绑定的那个，其余在此展示） -->
            <template v-if="extraUsers(row).length">
              <el-tooltip
                v-for="u in extraUsers(row)"
                :key="`d-${u.accountKey ?? ''}-${u.userName ?? ''}`"
                :content="u.userName ? `${u.userName} · ${formatTime(u.lastSeen)}` : formatTime(u.lastSeen)"
                placement="top"
              >
                <el-tag type="info" size="small" effect="plain" class="table-tag mono">{{ userPrimary(u) }}</el-tag>
              </el-tooltip>
            </template>
            <span v-if="!uidOf(row) && !extraUsers(row).length" class="unknown-tag">{{ t('ipIdentity.unknown') }}</span>
            <el-tag v-if="row.whitelisted" type="warning" size="small" class="table-tag">
              {{ t('ipBatch.whitelisted') }}
            </el-tag>
            <span v-if="row.tag" class="tag-chip mono">{{ row.tag }}</span>
          </template>
        </el-table-column>

        <el-table-column :label="t('common.actions')" width="130" fixed="right">
          <template #default="{ row }">
            <el-tag v-if="row.banned" type="danger" size="small" class="ban-tag">{{ t('ipIdentity.banned') }}</el-tag>
            <el-button
              v-if="row.banned"
              link
              type="primary"
              :loading="busyIp === row.ip"
              @click="unban(row)"
            >
              {{ t('ipIdentity.unban') }}
            </el-button>
            <el-button
              v-else
              link
              type="danger"
              :loading="busyIp === row.ip"
              :disabled="isLocal(row.ip)"
              :title="isLocal(row.ip) ? t('ipIdentity.localBanBlocked') : ''"
              @click="openBan(row)"
            >
              {{ isLocal(row.ip) ? t('ipIdentity.local') : t('ipIdentity.ban') }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="rows.length === 0 && !loading" class="empty">{{ t('ipIdentity.empty') }}</div>
    </div>

    <!-- 批量封禁弹窗：原因 + drop/403 -->
    <el-dialog v-model="batchBanOpen" :title="t('ipBatch.banTitle')" width="min(380px, 92vw)">
      <p class="ban-dialog-ip mono">{{ t('ipBatch.selected', { n: selectedIps.length }) }}</p>
      <el-input v-model="batchBanReason" :placeholder="t('ipIdentity.banReasonPlaceholder')" clearable />
      <div class="label-space">{{ t('ipBatch.method') }}</div>
      <el-radio-group v-model="batchBanMethod" class="ban-method">
        <el-radio value="drop">{{ t('traffic.banMethodDrop') }}</el-radio>
        <el-radio value="status403">{{ t('traffic.banMethod403') }}</el-radio>
      </el-radio-group>
      <template #footer>
        <el-button @click="batchBanOpen = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" :loading="busyIp === '@batch'" @click="confirmBatchBan">
          {{ t('ipBatch.ban') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 封禁弹窗：原因 + 处置方式 -->
    <el-dialog v-model="banDialogOpen" :title="t('ipIdentity.ban')" width="min(380px, 92vw)">
      <p class="ban-dialog-ip mono">{{ banDialogIp }}</p>
      <el-input v-model="banReason" :placeholder="t('ipIdentity.banReasonPlaceholder')" clearable />
      <el-radio-group v-model="banMethod" class="ban-method">
        <el-radio value="drop">{{ t('traffic.banMethodDrop') }}</el-radio>
        <el-radio value="status403">{{ t('traffic.banMethod403') }}</el-radio>
      </el-radio-group>
      <template #footer>
        <el-button @click="banDialogOpen = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" :loading="!!busyIp" @click="confirmBan">{{ t('ipIdentity.ban') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}
.batch-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
}
.batch-hint {
  flex-basis: 100%;
  margin: 0;
}
.ip-check {
  display: grid;
  place-items: center;
  flex: none;
}
.ip-check input,
.batch-bar input[type='checkbox'] {
  accent-color: var(--accent);
  width: 16px;
  height: 16px;
  cursor: pointer;
}
.tag-chip {
  display: inline-block;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--field);
  border: 1px solid var(--line);
  color: var(--ink-2);
  font-size: 10.5px;
}
.table-tag {
  margin: 0 0 0 6px;
}
.label-space {
  margin: 10px 0 6px;
  font-size: 12px;
  color: var(--ink-2);
}
.ban-dialog-ip {
  margin: 0 0 10px;
  font-size: 13px;
}
.ban-method {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.sort-select {
  width: 130px;
}
.geo-input {
  width: 160px;
}
/* F10.27 反查卡片 */
.lookup-card {
  padding: 12px 14px;
  margin-bottom: 12px;
}
.lookup-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.lookup-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  white-space: nowrap;
}
.lookup-input {
  flex: 1;
  min-width: 200px;
}
.lookup-result {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}
.chip-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--field);
  font-size: 11.5px;
  color: var(--ink-2);
}
/* F12.2：UID 为主（mono），userName 为副行 */
.chip-uid {
  font-weight: 600;
  color: var(--ink);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip-name {
  color: var(--muted);
  font-size: 10.5px;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* F12.2：身份单元格 UID 主行 + userName 副行 */
.identity-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}
.uid-tag {
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sub-name {
  font-size: 10.5px;
  color: var(--muted);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lookup-result .grow {
  flex: 1;
}
.lookup-err {
  color: var(--bad);
}
.lookup-hint {
  margin: 8px 0 0;
}
.filters {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.chips {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: var(--surface);
}
.chip {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 11px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.chip:hover {
  color: var(--ink-2);
}
.chip.on {
  background: var(--accent-8);
  color: var(--accent);
}
.filter-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.search {
  width: 220px;
}
.bound-switch {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--ink-2);
  white-space: nowrap;
}
.hint {
  font-size: 11.5px;
  color: var(--muted);
  margin: 0 0 12px;
  line-height: 1.5;
}
.table-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px;
  overflow: hidden;
  box-shadow: var(--shadow-soft);
}
.mono {
  font-family: var(--mono);
}
.ip {
  font-size: 12.5px;
  font-weight: 600;
}
.count-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}
.count {
  min-width: 38px;
  font-size: 12px;
  font-weight: 600;
}
.bar {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--field);
  overflow: hidden;
}
.bar > i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent-24), var(--accent));
}
.unknown-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--field);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 600;
}
.ban-tag {
  margin-right: 6px;
}
.empty {
  padding: 24px;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
.spin {
  animation: ip-spin 0.9s linear infinite;
}
@keyframes ip-spin {
  to {
    transform: rotate(360deg);
  }
}

/* 已绑定：左侧 3px 绿色描边 + 轻微底色，清晰但不刺眼 */
:deep(.el-table .ip-bound > td:first-child) {
  box-shadow: inset 3px 0 0 var(--ok);
}
:deep(.el-table .ip-bound > td) {
  background: color-mix(in srgb, var(--ok) 5%, var(--surface));
}
:deep(.el-table .ip-bound:hover > td) {
  background: color-mix(in srgb, var(--ok) 9%, var(--surface)) !important;
}
/* 已封禁：叠加一层红色调，优先级高于绑定高亮 */
:deep(.el-table .ip-banned > td) {
  background: color-mix(in srgb, var(--bad) 5%, var(--surface));
}
:deep(.el-table .ip-banned:hover > td) {
  background: color-mix(in srgb, var(--bad) 9%, var(--surface)) !important;
}

/* 移动端卡片 */
.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-row {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 12px 13px;
  box-shadow: var(--shadow-soft);
}
.card-row.ip-bound {
  border-left: 3px solid var(--ok);
  background: color-mix(in srgb, var(--ok) 5%, var(--surface));
}
.card-row.ip-banned {
  border-left: 3px solid var(--bad);
  background: color-mix(in srgb, var(--bad) 6%, var(--surface));
}
.cr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cr-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--ink-2);
}
.cr-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.cr-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
}

@media (max-width: 767px) {
  .filter-right {
    width: 100%;
  }
  .search {
    flex: 1;
    width: auto;
    min-width: 0;
  }
  .chips {
    width: 100%;
    justify-content: space-between;
  }
  .chip {
    flex: 1;
    text-align: center;
  }
}
</style>
