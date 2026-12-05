<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowDown, ArrowUp, Plus } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
// Monaco 按需加载（打开规则弹窗时才拉取编辑器 chunk）
const CodeEditor = defineAsyncComponent(() => import('../components/CodeEditor.vue'));
import ConditionEditor from '../components/rewrite/ConditionEditor.vue';
import RewriteToolsPanel from '../components/rewrite/RewriteToolsPanel.vue';
import { formatBytes, gql, uploadRuleAsset } from '../api';
import { t } from '../i18n';
import { useIsCoarsePointer, useIsMobile } from '../composables/useMedia';
import type { BatchResult, ExportResult, Rule, RuleGroup, UserGroup } from '../types';

const allRules = ref<Rule[]>([]);
/** F7.3：?groupId= 自动开启过滤；allRules 保留全量，过滤只影响展示与批量选择 */
const groupFilter = ref('');
const rules = computed<Rule[]>(() =>
  groupFilter.value ? allRules.value.filter((r) => r.ruleGroupId === groupFilter.value) : allRules.value,
);
const groupFilterName = computed(
  () => ruleGroups.value.find((g) => g.id === groupFilter.value)?.name ?? groupFilter.value,
);
const defaultsApplied = ref(false);
const priorityOverride = ref<number | null>(null);
const route = useRoute();
const router = useRouter();

const loading = ref(false);
const saving = ref(false);
const dialogOpen = ref(false);
const editingId = ref<string | null>(null);

/** 移动端排序模式：进入后卡片左侧出现 ↑↓（全站唯一的优先级控件） */
const sortMode = ref(false);

const isMobile = useIsMobile();
const coarse = useIsCoarsePointer();
const touchUI = computed(() => isMobile.value || coarse.value);

const RULE_FIELDS = `id name enabled priority matchMethod matchPath action mockStatus mockBody
  rewritePatch rewriteJsonPatch rewriteReqBody delayMs note scopeSiteIds
  rewriteMode rewriteResHeaders rewriteReqHeaders rewriteSteps rewriteVariables ruleGroupId userGroupScope
  dropMode redirectTo redirectStatus overrideStatus condition responseFile responseFileType smartContentType`;

/** 站点列表：作用域下拉用 */
const sites = ref<Array<{ id: string; name: string; listenPort: number }>>([]);
const ruleGroups = ref<RuleGroup[]>([]);
const userGroups = ref<UserGroup[]>([]);
/** 批量模式：按下「多选」后每张卡片左侧出现复选框 */
const batchMode = ref(false);
const selectedIds = ref<string[]>([]);

const form = reactive({
  name: '',
  enabled: true,
  matchMethod: '*',
  matchPath: '',
  action: 'mock',
  mockStatus: 200,
  mockBody: '{"status":200,"msg":"success","data":null}',
  rewritePatch: '',
  rewriteJsonPatch: '',
  rewriteReqBody: '',
  delayMs: 0,
  note: '',
  scopeSiteIds: [] as string[],
  rewriteMode: 'LEGACY',
  rewriteReqHeaders: '{}',
  rewriteResHeaders: '{}',
  rewriteVariables: '{}',
  rewriteSteps: '[]',
  ruleGroupId: '' as string,
  userGroupScope: '',
  // ---- 阶段 B 新增动作字段 ----
  dropMode: 'silent',
  redirectTo: '',
  redirectStatus: 302,
  /** 空串表示不覆盖；提交时转 null */
  overrideStatus: '' as number | '',
  condition: '',
  responseFile: '',
  responseFileType: '',
  smartContentType: true,
});

const isMock = computed(() => form.action === 'mock');
/** mock 响应体语言自适应：JSON 高亮+校验，HTML 走标签高亮，其余纯文本 */
const mockBodyLang = computed(() => {
  const text = (form.mockBody || '').trimStart();
  if (/^[{[]/.test(text)) return 'json';
  if (/^</.test(text)) return 'html';
  return 'plaintext';
});
const isRewrite = computed(() => form.action === 'rewrite');
const isDrop = computed(() => form.action === 'drop');
const isRedirect = computed(() => form.action === 'redirect');
const isBlock = computed(() => form.action === 'block');
/** 响应文件只对 mock / rewrite 有意义 */
const showFile = computed(() => isMock.value || isRewrite.value);

/** 弹窗标签页：rewrite 页仅 rewrite 动作存在 */
const dialogTab = ref<'basic' | 'condition' | 'rewrite'>('basic');

watch(
  () => form.action,
  (next) => {
    if (next !== 'rewrite' && dialogTab.value === 'rewrite') dialogTab.value = 'basic';
  },
);

/** 上传状态（文件大小 / 原始文件名只用于展示，不落库） */
const uploading = ref(false);
const fileSize = ref<number | null>(null);
const fileName = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

function parseScope(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * F7.4：新建规则时按所选组的 defaultParams 预填 A 组 8 项。
 * 只覆盖有明确值的字段；priority 单独记到 priorityOverride，保存时带上。
 */
function applyGroupDefaults(groupId: string): void {
  defaultsApplied.value = false;
  priorityOverride.value = null;
  if (!groupId || editingId.value) return;
  const group = ruleGroups.value.find((g) => g.id === groupId);
  if (!group) return;
  let raw: unknown;
  try {
    raw = JSON.parse(group.defaultParams || '{}') as unknown;
  } catch {
    return;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const d = raw as Record<string, unknown>;
  if (typeof d.enabled === 'boolean') form.enabled = d.enabled;
  if (typeof d.matchMethod === 'string') form.matchMethod = d.matchMethod;
  if (typeof d.action === 'string') form.action = d.action;
  if (typeof d.mockStatus === 'number') form.mockStatus = d.mockStatus;
  if (typeof d.delayMs === 'number') form.delayMs = d.delayMs;
  if (Array.isArray(d.scopeSiteIds)) {
    form.scopeSiteIds = d.scopeSiteIds.filter((v): v is string => typeof v === 'string');
  }
  if (typeof d.userGroupScope === 'string') form.userGroupScope = d.userGroupScope;
  if (typeof d.priority === 'number') priorityOverride.value = d.priority;
  defaultsApplied.value = true;
}

watch(() => form.ruleGroupId, applyGroupDefaults);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const data = await gql<{
      rules: Rule[];
      sites: Array<{ id: string; name: string; listenPort: number }>;
      ruleGroups: RuleGroup[];
      userGroups: UserGroup[];
    }>(
      `query { rules { ${RULE_FIELDS} } sites { id name listenPort } ruleGroups { id name description color defaultParams createdAt } userGroups { id name } }`,
    );
    allRules.value = [...data.rules].sort((a, b) => a.priority - b.priority);
    sites.value = data.sites;
    ruleGroups.value = data.ruleGroups ?? [];
    userGroups.value = data.userGroups ?? [];
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  editingId.value = null;
  Object.assign(form, {
    name: '',
    enabled: true,
    matchMethod: '*',
    matchPath: '',
    action: 'mock',
    mockStatus: 200,
    mockBody: '{"status":200,"msg":"success","data":null}',
    rewritePatch: '',
    rewriteJsonPatch: '',
    rewriteReqBody: '',
    delayMs: 0,
    note: '',
    scopeSiteIds: [],
    rewriteMode: 'LEGACY',
    rewriteReqHeaders: '{}',
    rewriteResHeaders: '{}',
    rewriteVariables: '{}',
    rewriteSteps: '[]',
    ruleGroupId: '',
    userGroupScope: '',
    dropMode: 'silent',
    redirectTo: '',
    redirectStatus: 302,
    overrideStatus: '',
    condition: '',
    responseFile: '',
    responseFileType: '',
    smartContentType: true,
  });
  // 从规则组页跳来时，新建规则默认归入该组并带入默认参数
  if (groupFilter.value) form.ruleGroupId = groupFilter.value;
  defaultsApplied.value = false;
  priorityOverride.value = null;
  if (form.ruleGroupId) applyGroupDefaults(form.ruleGroupId);
  fileSize.value = null;
  fileName.value = '';
  dialogTab.value = 'basic';
  dialogOpen.value = true;
}

function openEdit(rule: Rule): void {
  if (sortMode.value) return;
  editingId.value = rule.id;
  Object.assign(form, {
    name: rule.name,
    enabled: rule.enabled,
    matchMethod: rule.matchMethod ?? '*',
    matchPath: rule.matchPath,
    action: rule.action,
    mockStatus: rule.mockStatus ?? 200,
    mockBody: rule.mockBody ?? '',
    rewritePatch: rule.rewritePatch ?? '',
    rewriteJsonPatch: rule.rewriteJsonPatch ?? '',
    rewriteReqBody: rule.rewriteReqBody ?? '',
    delayMs: rule.delayMs ?? 0,
    note: rule.note ?? '',
    scopeSiteIds: parseScope(rule.scopeSiteIds),
    rewriteMode: rule.rewriteMode || 'LEGACY',
    rewriteReqHeaders: rule.rewriteReqHeaders || '{}',
    rewriteResHeaders: rule.rewriteResHeaders || '{}',
    rewriteVariables: rule.rewriteVariables || '{}',
    rewriteSteps: rule.rewriteSteps || '[]',
    ruleGroupId: rule.ruleGroupId ?? '',
    userGroupScope: rule.userGroupScope || '',
    dropMode: rule.dropMode === 'reset' ? 'reset' : 'silent',
    redirectTo: rule.redirectTo ?? '',
    redirectStatus: rule.redirectStatus || 302,
    overrideStatus: rule.overrideStatus ?? '',
    condition: rule.condition ?? '',
    responseFile: rule.responseFile ?? '',
    responseFileType: rule.responseFileType ?? '',
    smartContentType: rule.smartContentType !== false,
  });
  defaultsApplied.value = false;
  priorityOverride.value = null;
  fileSize.value = null;
  fileName.value = '';
  dialogTab.value = 'basic';
  dialogOpen.value = true;
}

/** 条件编辑器给的是 JSON 文本，保存前先确认能被后端接受 */
function conditionIsValid(): boolean {
  const text = form.condition.trim();
  if (!text) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** 覆盖码：空 → null；非法数字 → null（避免给 GraphQL Int 传 NaN） */
function overrideStatusValue(): number | null {
  if (form.overrideStatus === '') return null;
  const num = Number(form.overrideStatus);
  return Number.isFinite(num) ? num : null;
}

async function save(): Promise<void> {
  if (!form.name.trim() || !form.matchPath.trim()) {
    ElMessage.warning(t('rules.invalid'));
    return;
  }
  if (!conditionIsValid()) {
    ElMessage.warning(t('condition.jsonInvalid'));
    dialogTab.value = 'condition';
    return;
  }
  if (isRedirect.value && !form.redirectTo.trim()) {
    ElMessage.warning(t('rules.redirectRequired'));
    return;
  }
  saving.value = true;
  const input = {
    name: form.name.trim(),
    enabled: form.enabled,
    matchMethod: form.matchMethod || '*',
    matchPath: form.matchPath.replace(/^\/+/, '').trim(),
    action: form.action,
    mockStatus: isMock.value ? Number(form.mockStatus) || 200 : null,
    mockBody: isMock.value ? form.mockBody || null : null,
    rewritePatch: isRewrite.value ? form.rewritePatch || null : null,
    rewriteJsonPatch: isRewrite.value ? form.rewriteJsonPatch || null : null,
    rewriteReqBody: isRewrite.value ? form.rewriteReqBody || null : null,
    delayMs: Number(form.delayMs) || 0,
    note: form.note || null,
    scopeSiteIds: JSON.stringify(form.scopeSiteIds),
    rewriteMode: form.rewriteMode,
    rewriteReqHeaders: form.rewriteReqHeaders || '{}',
    rewriteResHeaders: form.rewriteResHeaders || '{}',
    rewriteVariables: form.rewriteVariables || '{}',
    rewriteSteps: form.rewriteSteps || '[]',
    ruleGroupId: form.ruleGroupId || null,
    userGroupScope: form.userGroupScope || '',
    dropMode: form.dropMode === 'reset' ? 'reset' : 'silent',
    redirectTo: isRedirect.value ? form.redirectTo.trim() : null,
    redirectStatus: Number(form.redirectStatus) || 302,
    overrideStatus: overrideStatusValue(),
    condition: form.condition,
    responseFile: showFile.value ? form.responseFile || null : null,
    responseFileType: showFile.value && !form.smartContentType ? form.responseFileType.trim() || null : null,
    smartContentType: form.smartContentType,
  };

  try {
    if (editingId.value) {
      await gql(`mutation($input: UpdateRuleInput!) { updateRule(input: $input) { id } }`, {
        input: { id: editingId.value, ...input },
      });
    } else {
      const priority = priorityOverride.value ?? ((rules.value.at(-1)?.priority ?? 0) + 10);
      await gql(`mutation($input: CreateRuleInput!) { createRule(input: $input) { id } }`, {
        input: { ...input, priority },
      });
      ElMessage.success(t('rules.created'));
    }
    if (editingId.value) ElMessage.success(t('rules.saved'));
    dialogOpen.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    saving.value = false;
  }
}

/* ---------------------------- 响应文件上传 ---------------------------- */
function pickFile(): void {
  fileInput.value?.click();
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const comma = raw.indexOf(',');
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error(t('common.failed')));
    reader.readAsDataURL(file);
  });
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    const base64 = await readAsBase64(file);
    const result = await uploadRuleAsset(file.name, base64);
    form.responseFile = result.name;
    form.responseFileType = result.contentType;
    fileSize.value = result.size;
    fileName.value = file.name;
    ElMessage.success(t('rules.responseFileUploaded'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    uploading.value = false;
  }
}

function clearFile(): void {
  form.responseFile = '';
  form.responseFileType = '';
  fileSize.value = null;
  fileName.value = '';
}

function onStepsUpdate(value: string): void {
  form.rewriteSteps = value;
}

async function removeRule(): Promise<void> {
  if (!editingId.value) return;
  try {
    await ElMessageBox.confirm(t('common.confirm'), t('rules.editTitle'), { type: 'warning' });
  } catch {
    return;
  }
  try {
    await gql(`mutation($id: ID!) { deleteRule(id: $id) }`, { id: editingId.value });
    ElMessage.success(t('rules.deleted'));
    dialogOpen.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

async function toggle(rule: Rule): Promise<void> {
  try {
    await gql(`mutation($id: ID!, $enabled: Boolean!) { toggleRule(id: $id, enabled: $enabled) { id enabled } }`, {
      id: rule.id,
      enabled: rule.enabled,
    });
    ElMessage.success(t('common.saved'));
  } catch (e) {
    rule.enabled = !rule.enabled;
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

/* ---------------------------- 排序（唯一一套控件） ---------------------------- */
async function persistOrder(next: Rule[]): Promise<void> {
  const priorityById = new Map<string, number>();
  next.forEach((r, i) => priorityById.set(r.id, (i + 1) * 10));
  // 过滤视图下只更新可见规则，未过滤的规则保持原优先级
  allRules.value = allRules.value.map((r) =>
    priorityById.has(r.id) ? { ...r, priority: priorityById.get(r.id) ?? r.priority } : r,
  );
  try {
    await gql(`mutation($items: [PriorityInput!]!) { reorderRules(items: $items) }`, {
      items: next.map((r) => ({ id: r.id, priority: r.priority })),
    });
    ElMessage.success(t('common.saved'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
    await load();
  }
}

const dragIndex = ref<number | null>(null);
const overIndex = ref<number | null>(null);

function onDragStart(i: number): void {
  if (touchUI.value) return;
  dragIndex.value = i;
}

function onDragOver(i: number): void {
  if (dragIndex.value === null) return;
  overIndex.value = i;
}

async function onDrop(i: number): Promise<void> {
  const from = dragIndex.value;
  dragIndex.value = null;
  overIndex.value = null;
  if (from === null || from === i) return;
  const next = [...rules.value];
  const [moved] = next.splice(from, 1);
  next.splice(i, 0, moved);
  await persistOrder(next);
}

async function moveRule(i: number, dir: -1 | 1): Promise<void> {
  const j = i + dir;
  if (j < 0 || j >= rules.value.length) return;
  const next = [...rules.value];
  [next[i], next[j]] = [next[j], next[i]];
  await persistOrder(next);
}

/* ---------------------------- 批量操作 ---------------------------- */
function toggleBatchMode(): void {
  batchMode.value = !batchMode.value;
  if (!batchMode.value) selectedIds.value = [];
}

function toggleSelect(id: string): void {
  const i = selectedIds.value.indexOf(id);
  if (i >= 0) selectedIds.value.splice(i, 1);
  else selectedIds.value.push(id);
}

function onCardClick(rule: Rule): void {
  if (batchMode.value) {
    toggleSelect(rule.id);
    return;
  }
  if (sortMode.value) return;
  openEdit(rule);
}

function selectAll(): void {
  selectedIds.value = selectedIds.value.length === rules.value.length ? [] : rules.value.map((r) => r.id);
}

function onGroupChange(g: string | null): void {
  if (g) void batch('moveRulesToGroup', { groupId: g });
}

/**
 * 批量操作。
 *
 * 每个 mutation 的参数签名不同（GraphQL 会校验「未知参数」），
 * 因此必须按 action 生成各自的 document，不能把所有变量都塞进去——
 * 之前统一塞 enabled/start/step/groupId，导致批量删除直接报
 * 「Unknown argument ...」而整批失败。
 */
async function batch(action: string, extra: Record<string, unknown> = {}): Promise<void> {
  if (selectedIds.value.length === 0) {
    ElMessage.warning(t('batch.selectFirst'));
    return;
  }
  const ids = [...selectedIds.value];
  let query = '';
  let vars: Record<string, unknown> = { ids };
  if (action === 'batchToggleRules') {
    query = `mutation($ids: [ID!]!, $enabled: Boolean!) { result: batchToggleRules(ids: $ids, enabled: $enabled) { count } }`;
    vars = { ids, enabled: extra.enabled === true };
  } else if (action === 'batchSetPriority') {
    query = `mutation($ids: [ID!]!, $start: Int!, $step: Int!) { result: batchSetPriority(ids: $ids, start: $start, step: $step) { count } }`;
    vars = { ids, start: Number(extra.start ?? 100), step: Number(extra.step ?? 10) };
  } else if (action === 'moveRulesToGroup') {
    query = `mutation($ids: [ID!]!, $groupId: ID) { result: moveRulesToGroup(ids: $ids, groupId: $groupId) { count } }`;
    vars = { ids, groupId: extra.groupId ?? null };
  } else if (action === 'batchDeleteRules') {
    query = `mutation($ids: [ID!]!) { result: batchDeleteRules(ids: $ids) { count } }`;
  } else {
    ElMessage.error(t('common.failed'));
    return;
  }
  try {
    const data = await gql<{ result: BatchResult }>(query, vars);
    ElMessage.success(t('batch.done', { n: data.result.count }));
    selectedIds.value = [];
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

async function batchDelete(): Promise<void> {
  if (selectedIds.value.length === 0) {
    ElMessage.warning(t('batch.selectFirst'));
    return;
  }
  try {
    await ElMessageBox.confirm(t('batch.confirmDelete'), t('common.confirm'), { type: 'warning' });
  } catch {
    return;
  }
  await batch('batchDeleteRules');
}

async function exportSelected(): Promise<void> {
  if (selectedIds.value.length === 0) {
    ElMessage.warning(t('batch.selectFirst'));
    return;
  }
  try {
    const data = await gql<{ result: ExportResult }>(
      `mutation($ids: [ID!]!) { result: exportRules(ids: $ids) { json } }`,
      { ids: selectedIds.value },
    );
    const blob = new Blob([data.result.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rules-export.json';
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

async function setUserGroupScope(): Promise<void> {
  if (selectedIds.value.length === 0) {
    ElMessage.warning(t('batch.selectFirst'));
    return;
  }
  let value = '';
  try {
    const res = await ElMessageBox.prompt(t('batch.scopePrompt'), t('batch.scopeTitle'), {
      inputPlaceholder: 'include:g1,g2',
      inputValue: 'include:',
    });
    value = res.value ?? '';
  } catch {
    return;
  }
  try {
    const data = await gql<{ result: BatchResult }>(
      `mutation($ids: [ID!]!, $scope: String!) { result: setRulesUserGroupScope(ids: $ids, scope: $scope) { count } }`,
      { ids: selectedIds.value, scope: value },
    );
    ElMessage.success(t('batch.done', { n: data.result.count }));
    selectedIds.value = [];
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

function actionClass(action: string): string {
  if (action === 'mock') return 'pill--accent';
  if (action === 'rewrite') return 'pill--warn';
  if (action === 'block' || action === 'drop') return 'pill--bad';
  if (action === 'redirect') return 'pill--warn';
  return '';
}

function actionLabel(action: string): string {
  if (action === 'mock') return t('rules.interceptAndReturn');
  if (action === 'rewrite') return t('rules.rewrite');
  if (action === 'drop') return t('rules.actionDrop');
  if (action === 'redirect') return t('rules.actionRedirect');
  if (action === 'block') return t('rules.actionBlock');
  return t('rules.passthrough');
}

/** F7.3：URL 带 groupId 时自动开启过滤；地址变化（含返回清除）即时同步 */
function syncGroupFilter(): void {
  const q = route.query.groupId;
  groupFilter.value = typeof q === 'string' && q.trim() ? q.trim() : '';
}

watch(() => route.query.groupId, syncGroupFilter);

onMounted(() => {
  syncGroupFilter();
  void load();
});
</script>

<template>
  <div>
    <PageHeader
      :title="t('rules.title')"
      :subtitle="touchUI ? t('rules.priorityHintMobile') : t('rules.priorityHintDesktop')"
    >
      <template #actions>
        <button v-if="touchUI && !batchMode" class="btn" @click="sortMode = !sortMode">
          {{ sortMode ? t('rules.exitSort') : t('rules.sortMode') }}
        </button>
        <button class="btn" :class="{ 'btn--primary': batchMode }" @click="toggleBatchMode">
          {{ batchMode ? t('batch.exit') : t('batch.enter') }}
        </button>
        <button class="btn btn--primary" @click="openCreate">
          <el-icon :size="14"><Plus /></el-icon>
          {{ t('rules.new') }}
        </button>
      </template>
    </PageHeader>

    <div v-if="groupFilter" class="group-filter-banner">
      <span>{{ t('ruleFilter.active', { name: groupFilterName }) }}</span>
      <span class="grow"></span>
      <button class="btn btn--sm" @click="groupFilter = ''; void router.push({ path: '/rules' })">
        {{ t('ruleFilter.clear') }}
      </button>
    </div>

    <div v-if="rules.length === 0 && !loading" class="card card--tight empty">{{ t('rules.empty') }}</div>

    <div class="rule-list">
      <article
        v-for="(rule, i) in rules"
        :key="rule.id"
        class="rule-card"
        :class="{
          dragging: dragIndex === i,
          'drag-over': overIndex === i,
          sorting: sortMode,
          selecting: batchMode,
          picked: selectedIds.includes(rule.id),
        }"
        :draggable="!touchUI && !sortMode && !batchMode"
        @dragstart="onDragStart(i)"
        @dragover.prevent="onDragOver(i)"
        @drop.prevent="onDrop(i)"
        @dragend="dragIndex = null; overIndex = null"
        @click="onCardClick(rule)"
      >
        <label v-if="batchMode" class="rule-check" @click.stop>
          <input
            type="checkbox"
            :checked="selectedIds.includes(rule.id)"
            @change="toggleSelect(rule.id)"
          />
        </label>
        <div v-if="sortMode && !batchMode" class="sort-btns" @click.stop>
          <button class="sort-btn" :disabled="i === 0" :title="t('rules.moveUp')" @click="moveRule(i, -1)">
            <el-icon :size="13"><ArrowUp /></el-icon>
          </button>
          <button
            class="sort-btn"
            :disabled="i === rules.length - 1"
            :title="t('rules.moveDown')"
            @click="moveRule(i, 1)"
          >
            <el-icon :size="13"><ArrowDown /></el-icon>
          </button>
        </div>
        <div v-else-if="!touchUI && !batchMode" class="drag-handle" :title="t('rules.dragHint')" aria-hidden="true">⠿</div>

        <div class="rule-main">
          <div class="rule-name-row">
            <span class="rule-name ellipsis">{{ rule.name }}</span>
            <span class="pill" :class="actionClass(rule.action)">{{ actionLabel(rule.action) }}</span>
            <span class="pill">{{ rule.enabled ? t('rules.enabled') : t('rules.disabled') }}</span>
            <span v-if="rule.condition" class="pill pill--mono" :title="rule.condition">{{ t('condition.title') }}</span>
          </div>
          <div class="rule-meta">
            <span class="mono rule-path">{{ rule.matchMethod || '*' }} /{{ rule.matchPath }}</span>
            <span v-if="rule.note" class="muted rule-note ellipsis">{{ rule.note }}</span>
          </div>
        </div>

        <div v-if="!batchMode" class="rule-side" @click.stop>
          <el-switch v-model="rule.enabled" @change="toggle(rule)" />
          <button class="btn btn--sm" @click="openEdit(rule)">{{ t('common.edit') }}</button>
          <button v-if="touchUI && !sortMode" class="btn btn--sm" @click="sortMode = true">
            {{ t('rules.sortMode') }}
          </button>
        </div>
      </article>
    </div>

    <!-- 批量操作条：固定在底部，给列表留出 padding，不遮挡任何卡片。
         移动端分两行（第一行 全选/已选/删除，第二行 其余动作自动换行），
         避免横向滚动的小按钮条——点按面积小、下拉框根本没法用。 -->
    <div v-if="batchMode" class="batch-dock">
      <div class="batch-dock-inner">
        <div class="batch-dock-head">
          <button class="btn btn--sm" @click="selectAll">
            {{ selectedIds.length === rules.length && rules.length > 0 ? t('batch.clear') : t('batch.selectAll') }}
          </button>
          <span class="batch-count">{{ t('batch.selected', { n: selectedIds.length }) }}</span>
          <span class="grow"></span>
          <button class="btn btn--sm btn--danger" :disabled="!selectedIds.length" @click="batchDelete">
            {{ t('common.delete') }}
          </button>
        </div>
        <div class="batch-dock-actions">
          <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('batchToggleRules', { enabled: true })">
            {{ t('batch.enable') }}
          </button>
          <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('batchToggleRules', { enabled: false })">
            {{ t('batch.disable') }}
          </button>
          <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('batchSetPriority', { start: 100, step: 10 })">
            {{ t('batch.priority') }}
          </button>
          <el-select
            :placeholder="t('batch.moveToGroup')"
            clearable
            class="batch-select"
            :disabled="!selectedIds.length"
            @change="onGroupChange"
          >
            <el-option v-for="g in ruleGroups" :key="g.id" :label="g.name" :value="g.id" />
          </el-select>
          <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('moveRulesToGroup', { groupId: null })">
            {{ t('batch.moveOut') }}
          </button>
          <button class="btn btn--sm" :disabled="!selectedIds.length" @click="exportSelected">{{ t('batch.export') }}</button>
          <button class="btn btn--sm" :disabled="!selectedIds.length" @click="setUserGroupScope">
            {{ t('batch.userScope') }}
          </button>
        </div>
      </div>
    </div>

    <el-dialog
      v-model="dialogOpen"
      :title="editingId ? t('rules.editTitle') : t('rules.createTitle')"
      :width="isMobile ? '100%' : '720px'"
      :fullscreen="isMobile"
      align-center
    >
      <el-tabs v-model="dialogTab" class="rule-tabs">
        <!-- ============ 基础设置 ============ -->
        <el-tab-pane :label="t('rules.tabBasic')" name="basic">
          <p class="cat-hint">{{ t('ruleCategories.hint') }}</p>

          <!-- F8.1 分类 1：匹配条件 -->
          <details class="cat-group" open>
            <summary>{{ t('ruleCategories.match') }}</summary>
            <div class="form">
              <div class="field">
                <div class="label">{{ t('rules.name') }}</div>
              <el-input v-model="form.name" />
            </div>

            <div class="grid-2">
              <div class="field">
                <div class="label">{{ t('rules.method') }}</div>
                <el-select v-model="form.matchMethod">
                  <el-option label="*" value="*" />
                  <el-option v-for="m in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']" :key="m" :label="m" :value="m" />
                </el-select>
              </div>
              <div class="field">
                <div class="label">{{ t('rules.path') }}</div>
                <el-input v-model="form.matchPath" :placeholder="t('rules.pathPlaceholder')" />
              </div>
            </div>

            </div>
          </details>

          <!-- F8.1 分类 2：作用范围（含规则组与默认参数提示） -->
          <details class="cat-group" open>
            <summary>{{ t('ruleCategories.scope') }}</summary>
            <div class="form">
              <div class="field">
                <div class="label">{{ t('rules.scope') }}</div>
              <el-select v-model="form.scopeSiteIds" multiple clearable :placeholder="t('rules.scopeGlobal')">
                <el-option v-for="s in sites" :key="s.id" :label="`${s.name} (:${s.listenPort})`" :value="s.id" />
              </el-select>
              <div class="hint">{{ t('rules.scopeHint') }}</div>
            </div>

            <div class="field">
              <div class="label">{{ t('rules.ruleGroup') }}</div>
              <el-select v-model="form.ruleGroupId" clearable :placeholder="t('rules.noGroup')">
                <el-option v-for="g in ruleGroups" :key="g.id" :label="g.name" :value="g.id" />
              </el-select>
              <div v-if="defaultsApplied" class="hint hint--ok">{{ t('ruleFilter.defaultsApplied') }}</div>
            </div>

            <div class="field">
              <div class="label">{{ t('rules.userGroupScope') }}</div>
              <el-select v-model="form.userGroupScope" clearable :placeholder="t('rules.userScopeNone')">
                <el-option v-for="g in userGroups" :key="g.id" :label="`${t('rules.include')} ${g.name}`" :value="`include:${g.id}`" />
                <el-option v-for="g in userGroups" :key="`x-${g.id}`" :label="`${t('rules.exclude')} ${g.name}`" :value="`exclude:${g.id}`" />
              </el-select>
            </div>

            </div>
          </details>

          <!-- F8.1 分类 3：动作 -->
          <details class="cat-group" open>
            <summary>{{ t('ruleCategories.action') }}</summary>
            <div class="form">
              <div class="grid-2">
                <div class="field">
                  <div class="label">{{ t('rules.action') }}</div>
                <el-select v-model="form.action">
                  <el-option :label="t('rules.interceptAndReturn')" value="mock" />
                  <el-option :label="t('rules.rewrite')" value="rewrite" />
                  <el-option :label="t('rules.passthrough')" value="passthrough" />
                  <el-option :label="t('rules.actionDrop')" value="drop" />
                  <el-option :label="t('rules.actionRedirect')" value="redirect" />
                  <el-option :label="t('rules.actionBlock')" value="block" />
                </el-select>
              </div>
              <div class="field">
                <div class="label">{{ t('rules.delay') }}</div>
                <el-input v-model.number="form.delayMs" type="number" />
              </div>
            </div>

            <!-- drop：断开方式 -->
            <div v-if="isDrop" class="field">
              <div class="label">{{ t('rules.dropMode') }}</div>
              <el-radio-group v-model="form.dropMode">
                <el-radio value="silent">{{ t('rules.dropModeSilent') }}</el-radio>
                <el-radio value="reset">{{ t('rules.dropModeReset') }}</el-radio>
              </el-radio-group>
              <div class="hint">
                {{ form.dropMode === 'reset' ? t('rules.dropModeResetHint') : t('rules.dropModeSilentHint') }}
              </div>
            </div>

            <!-- redirect：目标 + 状态码 -->
            <template v-else-if="isRedirect">
              <div class="field">
                <div class="label">{{ t('rules.redirectTo') }}</div>
                <el-input v-model="form.redirectTo" :placeholder="t('rules.redirectToPlaceholder')" />
                <div class="hint">{{ t('rules.redirectToHint') }}</div>
              </div>
              <div class="field">
                <div class="label">{{ t('rules.redirectStatus') }}</div>
                <el-select v-model="form.redirectStatus">
                  <el-option :label="t('rules.redirect301')" :value="301" />
                  <el-option :label="t('rules.redirect302')" :value="302" />
                  <el-option :label="t('rules.redirect307')" :value="307" />
                  <el-option :label="t('rules.redirect308')" :value="308" />
                </el-select>
              </div>
            </template>

            <!-- block：固定 403，无额外字段 -->
            <p v-else-if="isBlock" class="hint block-hint">{{ t('rules.blockHint') }}</p>

            <!-- 任意动作通用：覆盖响应码 -->
            <div class="field">
              <div class="label">{{ t('rules.overrideStatus') }}</div>
              <el-input
                v-model.number="form.overrideStatus"
                type="number"
                :placeholder="t('rules.overrideStatusPlaceholder')"
              />
              <div class="hint">{{ t('rules.overrideStatusHint') }}</div>
            </div>

            <template v-if="isMock">
              <div class="field">
                <div class="label">{{ t('rules.interceptAndReturnStatus') }}</div>
                <el-input v-model.number="form.mockStatus" type="number" />
              </div>
              <div class="field">
                <div class="label">{{ t('rules.interceptAndReturnBody') }}</div>
                <CodeEditor v-model="form.mockBody" :language="mockBodyLang" :min-height="150" :max-height="300" />
                <div class="hint">{{ t('rules.interceptAndReturnHint') }}</div>
              </div>
            </template>

            </div>
          </details>

          <!-- F8.1 分类 4：响应改写（含响应文件） -->
          <details class="cat-group" open>
            <summary>{{ t('ruleCategories.rewrite') }}</summary>
            <div class="form">
              <div class="field">
                <div class="label">{{ t('rules.rewriteMode') }}</div>
                <el-select v-model="form.rewriteMode">
                  <el-option label="LEGACY" value="LEGACY" />
                  <el-option label="HEADERS" value="HEADERS" />
                  <el-option label="STEPS" value="STEPS" />
                </el-select>
              </div>

              <!-- 响应文件：仅 mock / rewrite -->
              <div v-if="showFile" class="field">
              <div class="label">{{ t('rules.responseFile') }}</div>
              <div class="upload-row">
                <button class="btn btn--sm" type="button" :disabled="uploading" @click="pickFile">
                  {{ uploading ? t('common.loading') : form.responseFile ? t('rules.responseFileReplace') : t('rules.responseFileUpload') }}
                </button>
                <span v-if="form.responseFile" class="file-chip mono" :title="form.responseFile">
                  {{ fileName || form.responseFile }}
                  <span class="muted">· {{ form.responseFileType || '—' }}</span>
                  <span class="muted">· {{ t('rules.responseFileSize', { size: fileSize === null ? '—' : formatBytes(fileSize) }) }}</span>
                </span>
                <span v-else class="muted">{{ t('rules.responseFileNone') }}</span>
                <button v-if="form.responseFile" class="btn btn--sm btn--danger" type="button" @click="clearFile">
                  {{ t('rules.responseFileClear') }}
                </button>
              </div>
              <div class="hint">{{ t('rules.responseFileHint') }}</div>
              <div class="switch-row">
                <span class="row-label">{{ t('rules.smartContentType') }}</span>
                <el-switch v-model="form.smartContentType" />
                <span class="hint">{{ t('rules.smartContentTypeHint') }}</span>
              </div>
              <div v-if="!form.smartContentType" class="field field--nested">
                <div class="label">{{ t('rules.responseFileType') }}</div>
                <el-input v-model="form.responseFileType" :placeholder="t('rules.responseFileTypePlaceholder')" />
              </div>
              <!-- F1.11：显式接受 html/htm，后端 AssetService 已支持并智能推断 text/html -->
              <input
                ref="fileInput"
                type="file"
                class="hidden-file"
                accept=".html,.htm,.json,.xml,.css,.js,.mjs,.txt,.csv,.svg,.png,.jpg,.jpeg,.gif,.webp,.ico,.pdf,.woff2,.woff,.ttf,.wasm"
                @change="onFileChange"
              />
            </div>

            </div>
          </details>

          <!-- F8.1 分类 5：高级（备注 / 启停） -->
          <details class="cat-group">
            <summary>{{ t('ruleCategories.advanced') }}</summary>
            <div class="form">
              <div class="grid-2">
                <div class="field">
                  <div class="label">{{ t('rules.note') }}</div>
                <el-input v-model="form.note" />
              </div>
              <div class="field">
                <div class="label">{{ t('rules.enabled') }}</div>
                <el-switch v-model="form.enabled" />
              </div>
              </div>
            </div>
          </details>
        </el-tab-pane>

        <!-- ============ 触发条件 ============ -->
        <el-tab-pane :label="t('rules.tabCondition')" name="condition">
          <ConditionEditor v-model="form.condition" />
        </el-tab-pane>

        <!-- ============ 响应改写（仅 rewrite） ============ -->
        <el-tab-pane v-if="isRewrite" :label="t('rules.tabRewrite')" name="rewrite">
          <div class="form">
            <RewriteToolsPanel
              :rule-id="editingId ?? ''"
              :steps="form.rewriteSteps"
              @update:steps="onStepsUpdate"
              @appended="form.rewriteMode = 'STEPS'"
            />

            <div class="field">
              <div class="label">{{ t('rules.rewritePatch') }}</div>
              <CodeEditor v-model="form.rewritePatch" language="json" :min-height="120" :max-height="240" />
              <div class="hint">{{ t('rules.rewritePatchHint') }}</div>
            </div>
            <div class="field">
              <div class="label">{{ t('rules.rewriteJsonPatch') }}</div>
              <CodeEditor v-model="form.rewriteJsonPatch" language="json" :min-height="110" :max-height="220" />
            </div>
            <div class="field">
              <div class="label">{{ t('rules.rewriteReqBody') }}</div>
              <el-input v-model="form.rewriteReqBody" type="textarea" :rows="2" />
            </div>
            <div class="grid-2">
              <div class="field">
                <div class="label">{{ t('rules.reqHeaders') }}</div>
                <CodeEditor v-model="form.rewriteReqHeaders" language="json" :min-height="100" :max-height="200" />
              </div>
              <div class="field">
                <div class="label">{{ t('rules.resHeaders') }}</div>
                <CodeEditor v-model="form.rewriteResHeaders" language="json" :min-height="100" :max-height="200" />
              </div>
            </div>
            <div class="grid-2">
              <div class="field">
                <div class="label">{{ t('rules.variables') }}</div>
                <CodeEditor v-model="form.rewriteVariables" language="json" :min-height="90" :max-height="180" />
              </div>
              <div class="field">
                <div class="label">{{ t('rules.steps') }}</div>
                <CodeEditor v-model="form.rewriteSteps" language="json" :min-height="90" :max-height="180" />
              </div>
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>

      <template #footer>
        <div class="row">
          <button v-if="editingId" class="btn btn--sm btn--danger" @click="removeRule">{{ t('common.delete') }}</button>
          <span class="grow"></span>
          <button class="btn" @click="dialogOpen = false">{{ t('common.cancel') }}</button>
          <button class="btn btn--primary" :disabled="saving" @click="save">
            {{ saving ? t('common.loading') : t('common.save') }}
          </button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.rule-check {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  cursor: pointer;
}
.rule-check input {
  width: 17px;
  height: 17px;
  accent-color: var(--accent);
  cursor: pointer;
}
.rule-card.selecting {
  cursor: pointer;
}
.rule-card.picked {
  border-color: var(--accent-40);
  background: var(--accent-8);
}
.batch-dock {
  position: fixed;
  left: 232px;
  right: 0;
  bottom: 0;
  z-index: 25;
  padding: 10px 28px calc(10px + env(safe-area-inset-bottom));
  background: var(--surface);
  border-top: 1px solid var(--line);
  box-shadow: var(--shadow-card);
}
.batch-dock-inner {
  max-width: 1180px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.batch-count {
  font-size: 12px;
  color: var(--muted);
}
.batch-dock-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.batch-dock-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  width: 100%;
  margin-top: 8px;
}
/* 批量条固定后，列表底部要留出等高的空白，否则最后一屏卡片被压住 */
.rule-list {
  padding-bottom: 0;
}
.rule-list:has(+ .batch-dock) {
  padding-bottom: 118px;
}
@media (max-width: 899px) {
  .batch-dock {
    left: 0;
    bottom: 0;
    padding: 10px 12px calc(78px + env(safe-area-inset-bottom));
    border-radius: 16px 16px 0 0;
  }
  /* 手机：动作行换行排布，按钮保证 34px+ 触达高度 */
  .batch-dock-actions .btn--sm {
    min-height: 34px;
  }
  .batch-dock-actions .batch-select {
    flex: 1 1 140px;
    min-width: 0;
  }
  .rule-list:has(+ .batch-dock) {
    padding-bottom: 190px;
  }
}
.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
  background: var(--surface);
  border-radius: 12px;
}
.batch-select {
  width: 150px;
}
.rule-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rule-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--line-soft);
  border-radius: 16px;
  box-shadow: var(--shadow-card);
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;
}
.rule-card:hover {
  border-color: var(--hover-line);
}
.rule-card.sorting {
  cursor: default;
}
.rule-card.dragging {
  opacity: 0.45;
}
.rule-card.drag-over {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-16);
}
.drag-handle {
  color: var(--muted);
  font-size: 15px;
  line-height: 1;
  cursor: grab;
  user-select: none;
  padding: 0 2px;
}
.sort-btns {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sort-btn {
  width: 24px;
  height: 22px;
  display: grid;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
  color: var(--ink-2);
  cursor: pointer;
}
.sort-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.rule-main {
  flex: 1;
  min-width: 0;
}
.rule-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.rule-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
  max-width: 45vw;
}
.rule-meta {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--muted);
  min-width: 0;
}
.rule-path {
  flex: none;
  max-width: 100%;
  font-size: 11.5px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rule-note {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
}
.rule-side {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.cat-hint {
  margin: 0 0 12px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--muted);
}
.cat-group {
  margin-bottom: 10px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--field);
}
.cat-group > summary {
  padding: 11px 0;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  cursor: pointer;
  list-style: none;
}
.cat-group > summary::-webkit-details-marker {
  display: none;
}
.cat-group > summary::before {
  content: '▸';
  margin-right: 7px;
  color: var(--accent);
}
.cat-group[open] > summary::before {
  content: '▾';
}
.cat-group > .form {
  padding-bottom: 12px;
}
.group-filter-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 9px 12px;
  border: 1px solid var(--accent-24);
  border-radius: 12px;
  background: var(--accent-8);
  font-size: 12px;
  color: var(--ink-2);
}
.grow {
  flex: 1;
}
.hint--ok {
  color: var(--ok);
}
.form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.field > .label {
  display: block;
  margin-bottom: 6px;
}
.field--nested {
  margin-top: 10px;
}
.grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.rule-tabs :deep(.el-tabs__header) {
  margin-bottom: 16px;
}
.hint {
  margin: 6px 0 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--muted);
}
.block-hint {
  padding: 8px 10px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  margin: 0;
}
.upload-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--field);
  font-size: 11.5px;
  color: var(--ink-2);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.switch-row .row-label {
  font-size: 12px;
  color: var(--ink-2);
}
.switch-row .hint {
  margin: 0;
}
.hidden-file {
  display: none;
}

@media (max-width: 899px) {
  .rule-card {
    flex-wrap: wrap;
    align-items: flex-start;
    padding: 12px 14px;
  }
  .rule-name {
    max-width: 62vw;
  }
  .rule-meta {
    flex-direction: column;
    gap: 3px;
  }
  .rule-path {
    flex: 1;
    min-width: 0;
    max-width: 100%;
  }
  .rule-note {
    display: block;
    width: 100%;
  }
  .rule-side {
    width: 100%;
    justify-content: flex-end;
    margin-top: 4px;
  }
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
</style>
