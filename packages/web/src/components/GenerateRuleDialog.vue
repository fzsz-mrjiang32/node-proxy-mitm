<script setup lang="ts">
import { computed, defineAsyncComponent, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
const CodeEditor = defineAsyncComponent(() => import('./CodeEditor.vue'));
import { gql } from '../api';
import { t } from '../i18n';
import { useIsMobile } from '../composables/useMedia';
import type { TrafficRow } from '../types';

/**
 * 一键生成规则：
 * - 表单保持与流量一致时，走 `createRuleFromTraffic`（后端按记录推导，最省事）
 * - 用户改过名称 / 方法 / 路径时，走 `createRule`（把改动真正落库）
 */
const props = defineProps<{ modelValue: boolean; row: TrafficRow | null }>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; created: [] }>();

const router = useRouter();
const isMobile = useIsMobile();

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const DEFAULT_BODY = '{"status":200,"msg":"success","data":null}';

const form = reactive({
  action: 'mock' as 'mock' | 'rewrite',
  name: '',
  method: 'GET',
  path: '',
  mockStatus: 200,
  mockBody: DEFAULT_BODY,
});

/** mock 响应体语言自适应：JSON 高亮+校验，HTML 走标签高亮，其余纯文本 */
const mockBodyLang = computed(() => {
  const text = (form.mockBody || '').trimStart();
  if (/^[{[]/.test(text)) return 'json';
  if (/^</.test(text)) return 'html';
  return 'plaintext';
});

const saving = ref(false);
const initial = reactive({ name: '', method: '', path: '' });

function defaultName(action: 'mock' | 'rewrite', path: string): string {
  return `${action === 'mock' ? t('rules.interceptAndReturn') : 'Rewrite'} /${path}`;
}

function prettyJson(text: string | null): string {
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function prefill(row: TrafficRow): void {
  form.action = 'mock';
  form.method = row.method;
  form.path = row.path;
  form.mockStatus = row.status || 200;
  form.mockBody = prettyJson(row.respBody) || DEFAULT_BODY;
  form.name = defaultName('mock', row.path);
  initial.name = form.name;
  initial.method = form.method;
  initial.path = form.path;
}

watch(
  () => visible.value,
  (open) => {
    if (open && props.row) prefill(props.row);
  },
  { immediate: true },
);

watch(
  () => form.action,
  (action, prev) => {
    if (!props.row) return;
    // 名称没被手改过时，跟着动作一起变
    if (form.name === defaultName(prev, props.row.path)) form.name = defaultName(action, props.row.path);
  },
);

const isPristine = computed(
  () =>
    !!props.row &&
    form.name === initial.name &&
    form.method === initial.method &&
    form.path === initial.path,
);

async function submit(): Promise<void> {
  if (!props.row) return;
  if (!form.name.trim() || !form.path.trim()) {
    ElMessage.warning(t('rules.invalid'));
    return;
  }
  saving.value = true;
  try {
    if (isPristine.value) {
      await gql(
        `mutation($id: ID!, $action: String!) { createRuleFromTraffic(id: $id, action: $action) { id } }`,
        { id: props.row.id, action: form.action },
      );
    } else {
      await gql(
        `mutation($input: CreateRuleInput!) { createRule(input: $input) { id } }`,
        {
          input: {
            name: form.name.trim(),
            enabled: false,
            priority: 100,
            matchMethod: form.method || '*',
            matchPath: form.path.replace(/^\/+/, ''),
            action: form.action,
            mockStatus: form.action === 'mock' ? Number(form.mockStatus) || 200 : null,
            mockBody: form.action === 'mock' ? form.mockBody || null : null,
            note: `由流量 ${props.row.id}（${props.row.method} /${props.row.path}）一键生成`,
          },
        },
      );
    }
    ElMessage.success(t('generate.created'));
    emit('created');
    visible.value = false;
    await router.push('/rules');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="t('generate.title')"
    :width="isMobile ? '100%' : '640px'"
    :fullscreen="isMobile"
    align-center
    append-to-body
  >
    <div class="gen">
      <p class="hint">{{ t('generate.hint') }}</p>

      <div class="field">
        <div class="label">{{ t('generate.action') }}</div>
        <div class="seg seg--block">
          <button :class="{ on: form.action === 'mock' }" @click="form.action = 'mock'">
            {{ t('rules.interceptAndReturnAction') }}
          </button>
          <button :class="{ on: form.action === 'rewrite' }" @click="form.action = 'rewrite'">
            {{ t('generate.actionRewrite') }}
          </button>
        </div>
      </div>

      <div class="field">
        <div class="label">{{ t('generate.name') }}</div>
        <el-input v-model="form.name" />
      </div>

      <div class="grid-2">
        <div class="field">
          <div class="label">{{ t('generate.method') }}</div>
          <el-select v-model="form.method">
            <el-option label="*" value="*" />
            <el-option v-for="m in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']" :key="m" :label="m" :value="m" />
          </el-select>
        </div>
        <div class="field">
          <div class="label">{{ t('generate.path') }}</div>
          <el-input v-model="form.path" />
        </div>
      </div>

      <template v-if="form.action === 'mock'">
        <div class="field">
          <div class="label">{{ t('rules.interceptAndReturnStatus') }}</div>
          <el-input v-model.number="form.mockStatus" type="number" />
        </div>
        <div class="field">
          <div class="label">{{ t('rules.interceptAndReturnBody') }}</div>
          <CodeEditor v-model="form.mockBody" :language="mockBodyLang" :min-height="160" :max-height="320" />
          <div class="hint">{{ t('rules.interceptAndReturnHint') }}</div>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="row footer">
        <span class="grow"></span>
        <button class="btn" @click="visible = false">{{ t('common.cancel') }}</button>
        <button class="btn btn--primary" :disabled="saving" @click="submit">
          {{ saving ? t('common.loading') : t('generate.submit') }}
        </button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.gen {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.hint {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}
.field > .label {
  display: block;
  margin-bottom: 6px;
}
.grid-2 {
  display: grid;
  grid-template-columns: 140px minmax(0, 1fr);
  gap: 10px;
}
.seg--block {
  display: flex;
  width: 100%;
}
.seg--block > button {
  flex: 1;
}
.footer {
  width: 100%;
}
@media (max-width: 899px) {
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
</style>
