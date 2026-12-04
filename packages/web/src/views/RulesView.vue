<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowDown, ArrowUp, Plus } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
// Monaco 按需加载（打开规则弹窗时才拉取编辑器 chunk）
const CodeEditor = defineAsyncComponent(() => import('../components/CodeEditor.vue'));
import { gql } from '../api';
import { t } from '../i18n';
import { useIsCoarsePointer, useIsMobile } from '../composables/useMedia';
import type { BatchResult, ExportResult, Rule, RuleGroup, UserGroup } from '../types';

const rules = ref<Rule[]>([]);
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
  rewriteMode rewriteResHeaders rewriteReqHeaders rewriteSteps rewriteVariables ruleGroupId userGroupScope`;

/** 站点列表：作用域下拉用 */
const sites = ref<Array<{ id: string; name: string; listenPort: number }>>([]);
const ruleGroups = ref<RuleGroup[]>([]);
const userGroups = ref<UserGroup[]>([]);
const selected = ref<Rule[]>([]);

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
});

const isMock = computed(() => form.action === 'mock');
const isRewrite = computed(() => form.action === 'rewrite');

function parseScope(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const data = await gql<{
      rules: Rule[];
      sites: Array<{ id: string; name: string; listenPort: number }>;
      ruleGroups: RuleGroup[];
      userGroups: UserGroup[];
    }>(
      `query { rules { ${RULE_FIELDS} } sites { id name listenPort } ruleGroups { id name } userGroups { id name } }`,
    );
    rules.value = [...data.rules].sort((a, b) => a.priority - b.priority);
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
  });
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
  });
  dialogOpen.value = true;
}

async function save(): Promise<void> {
  if (!form.name.trim() || !form.matchPath.trim()) {
    ElMessage.warning(t('rules.invalid'));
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
  };

  try {
    if (editingId.value) {
      await gql(`mutation($input: UpdateRuleInput!) { updateRule(input: $input) { id } }`, {
        input: { id: editingId.value, ...input },
      });
    } else {
      const priority = (rules.value.at(-1)?.priority ?? 0) + 10;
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
  next.forEach((r, i) => {
    r.priority = (i + 1) * 10;
  });
  rules.value = [...next];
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
const selectedIds = computed(() => selected.value.map((r) => r.id));

function onGroupChange(g: string | null): void {
  if (g) void batch('moveRulesToGroup', { groupId: g });
}

function onSelectionChange(rows: Rule[]): void {
  selected.value = rows;
}

async function batch(action: string, extra: Record<string, unknown> = {}): Promise<void> {
  if (selectedIds.value.length === 0) {
    ElMessage.warning(t('batch.selectFirst'));
    return;
  }
  try {
    const data = await gql<{ result: BatchResult }>(
      `mutation($ids: [ID!]!, $enabled: Boolean, $start: Int, $step: Int, $groupId: ID) {
        result: ${action}(ids: $ids, enabled: $enabled, start: $start, step: $step, groupId: $groupId) { count }
      }`,
      { ids: selectedIds.value, enabled: true, start: 100, step: 10, groupId: null, ...extra },
    );
    ElMessage.success(t('batch.done', { n: data.result.count }));
    selected.value = [];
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
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

function actionClass(action: string): string {
  if (action === 'mock') return 'pill--accent';
  if (action === 'rewrite') return 'pill--warn';
  return '';
}

function actionLabel(action: string): string {
  if (action === 'mock') return t('rules.mock');
  if (action === 'rewrite') return t('rules.rewrite');
  return t('rules.passthrough');
}

onMounted(load);
</script>

<template>
  <div>
    <PageHeader
      :title="t('rules.title')"
      :subtitle="touchUI ? t('rules.priorityHintMobile') : t('rules.priorityHintDesktop')"
    >
      <template #actions>
        <button v-if="touchUI" class="btn" @click="sortMode = !sortMode">
          {{ sortMode ? t('rules.exitSort') : t('rules.sortMode') }}
        </button>
        <button class="btn btn--primary" @click="openCreate">
          <el-icon :size="14"><Plus /></el-icon>
          {{ t('rules.new') }}
        </button>
      </template>
    </PageHeader>

    <!-- 批量管理：多选表格 + 工具条 -->
    <div class="card batch-card">
      <div class="batch-bar">
        <span class="label">{{ t('batch.title') }} ({{ selectedIds.length }})</span>
        <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('batchToggleRules', { enabled: true })">
          {{ t('batch.enable') }}
        </button>
        <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('batchToggleRules', { enabled: false })">
          {{ t('batch.disable') }}
        </button>
        <button class="btn btn--sm btn--danger" :disabled="!selectedIds.length" @click="batchDelete">
          {{ t('common.delete') }}
        </button>
        <button class="btn btn--sm" :disabled="!selectedIds.length" @click="batch('batchSetPriority', { start: 100, step: 10 })">
          {{ t('batch.priority') }}
        </button>
        <el-select
          :placeholder="t('batch.moveToGroup')"
          clearable
          class="batch-select"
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
      <el-table :data="rules" size="small" @selection-change="onSelectionChange">
        <el-table-column type="selection" width="44" />
        <el-table-column :label="t('rules.name')" min-width="140" prop="name" />
        <el-table-column :label="t('rules.method')" min-width="90" prop="matchMethod" />
        <el-table-column :label="t('rules.path')" min-width="180" prop="matchPath" />
        <el-table-column :label="t('rules.rewriteMode')" min-width="110" prop="rewriteMode" />
      </el-table>
    </div>

    <div v-if="rules.length === 0 && !loading" class="card card--tight empty">{{ t('rules.empty') }}</div>

    <div class="rule-list">
      <article
        v-for="(rule, i) in rules"
        :key="rule.id"
        class="rule-card"
        :class="{ dragging: dragIndex === i, 'drag-over': overIndex === i, sorting: sortMode }"
        :draggable="!touchUI && !sortMode"
        @dragstart="onDragStart(i)"
        @dragover.prevent="onDragOver(i)"
        @drop.prevent="onDrop(i)"
        @dragend="dragIndex = null; overIndex = null"
        @click="openEdit(rule)"
      >
        <div v-if="sortMode" class="sort-btns" @click.stop>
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
        <div v-else-if="!touchUI" class="drag-handle" :title="t('rules.dragHint')" aria-hidden="true">⠿</div>

        <div class="rule-main">
          <div class="rule-name-row">
            <span class="rule-name ellipsis">{{ rule.name }}</span>
            <span class="pill" :class="actionClass(rule.action)">{{ actionLabel(rule.action) }}</span>
            <span class="pill">{{ rule.enabled ? t('rules.enabled') : t('rules.disabled') }}</span>
          </div>
          <div class="rule-meta">
            <span class="mono rule-path">{{ rule.matchMethod || '*' }} /{{ rule.matchPath }}</span>
            <span v-if="rule.note" class="muted rule-note ellipsis">{{ rule.note }}</span>
          </div>
        </div>

        <div class="rule-side" @click.stop>
          <el-switch v-model="rule.enabled" @change="toggle(rule)" />
          <button class="btn btn--sm" @click="openEdit(rule)">{{ t('common.edit') }}</button>
          <button v-if="touchUI && !sortMode" class="btn btn--sm" @click="sortMode = true">
            {{ t('rules.sortMode') }}
          </button>
        </div>
      </article>
    </div>

    <el-dialog
      v-model="dialogOpen"
      :title="editingId ? t('rules.editTitle') : t('rules.createTitle')"
      :width="isMobile ? '100%' : '680px'"
      :fullscreen="isMobile"
      align-center
    >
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

        <div class="field">
          <div class="label">{{ t('rules.scope') }}</div>
          <el-select v-model="form.scopeSiteIds" multiple clearable :placeholder="t('rules.scopeGlobal')">
            <el-option v-for="s in sites" :key="s.id" :label="`${s.name} (:${s.listenPort})`" :value="s.id" />
          </el-select>
          <div class="hint">{{ t('rules.scopeHint') }}</div>
        </div>

        <div class="grid-2">
          <div class="field">
            <div class="label">{{ t('rules.rewriteMode') }}</div>
            <el-select v-model="form.rewriteMode">
              <el-option label="LEGACY" value="LEGACY" />
              <el-option label="HEADERS" value="HEADERS" />
              <el-option label="STEPS" value="STEPS" />
            </el-select>
          </div>
          <div class="field">
            <div class="label">{{ t('rules.ruleGroup') }}</div>
            <el-select v-model="form.ruleGroupId" clearable :placeholder="t('rules.noGroup')">
              <el-option v-for="g in ruleGroups" :key="g.id" :label="g.name" :value="g.id" />
            </el-select>
          </div>
        </div>

        <div class="field">
          <div class="label">{{ t('rules.userGroupScope') }}</div>
          <el-select v-model="form.userGroupScope" clearable :placeholder="t('rules.userScopeNone')">
            <el-option v-for="g in userGroups" :key="g.id" :label="`${t('rules.include')} ${g.name}`" :value="`include:${g.id}`" />
            <el-option v-for="g in userGroups" :key="`x-${g.id}`" :label="`${t('rules.exclude')} ${g.name}`" :value="`exclude:${g.id}`" />
          </el-select>
        </div>

        <div class="grid-2">
          <div class="field">
            <div class="label">{{ t('rules.action') }}</div>
            <el-select v-model="form.action">
              <el-option :label="t('rules.mock')" value="mock" />
              <el-option :label="t('rules.rewrite')" value="rewrite" />
              <el-option :label="t('rules.passthrough')" value="passthrough" />
            </el-select>
          </div>
          <div class="field">
            <div class="label">{{ t('rules.delay') }}</div>
            <el-input v-model.number="form.delayMs" type="number" />
          </div>
        </div>

        <template v-if="isMock">
          <div class="field">
            <div class="label">{{ t('rules.mockStatus') }}</div>
            <el-input v-model.number="form.mockStatus" type="number" />
          </div>
          <div class="field">
            <div class="label">{{ t('rules.mockBody') }}</div>
            <CodeEditor v-model="form.mockBody" language="json" :min-height="150" :max-height="300" />
          </div>
        </template>

        <template v-if="isRewrite">
          <div class="field">
            <div class="label">{{ t('rules.rewritePatch') }}</div>
            <CodeEditor v-model="form.rewritePatch" language="json" :min-height="120" :max-height="240" />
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
        </template>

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
.batch-card {
  padding: 10px 14px;
  margin-bottom: 12px;
}
.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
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
  border: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 16px;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 16px 32px -30px rgba(16, 24, 40, 0.4);
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;
}
.rule-card:hover {
  border-color: #dfe4ef;
}
.rule-card.sorting {
  cursor: default;
}
.rule-card.dragging {
  opacity: 0.45;
}
.rule-card.drag-over {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(47, 92, 246, 0.12);
}
.drag-handle {
  color: #c3cad5;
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

.form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.field > .label {
  display: block;
  margin-bottom: 6px;
}
.grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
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
