<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type * as Monaco from 'monaco-editor';
import monaco, { BASE_OPTIONS, applyMonacoTheme } from '../monaco-setup';
import { useThemeStore } from '../stores/theme';

/**
 * 可编辑代码编辑器（Monaco），配合 v-model 使用。
 * 用于：规则 Mock 响应体、重放请求头 / 请求体。
 */
const props = withDefaults(
  defineProps<{
    modelValue: string;
    language?: string;
    minHeight?: number;
    maxHeight?: number;
    placeholder?: string;
  }>(),
  { language: 'json', minHeight: 140, maxHeight: 420, placeholder: '' },
);

const emit = defineEmits<{ 'update:modelValue': [string] }>();

const host = ref<HTMLDivElement | null>(null);
const theme = useThemeStore();

let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
let syncing = false;

const height = computed(() => {
  const lines = Math.max(1, (props.modelValue || '').split('\n').length);
  return Math.min(props.maxHeight, Math.max(props.minHeight, lines * 19 + 24));
});

onMounted(() => {
  if (!host.value) return;
  editor = monaco.editor.create(host.value, {
    ...BASE_OPTIONS,
    value: props.modelValue ?? '',
    language: props.language,
    theme: theme.mode === 'dark' ? 'cloudctl-dark' : 'cloudctl-light',
    placeholder: props.placeholder,
  });
  editor.onDidChangeModelContent(() => {
    if (!editor || syncing) return;
    emit('update:modelValue', editor.getValue());
  });
});

watch(
  () => props.modelValue,
  (next) => {
    if (!editor) return;
    const text = next ?? '';
    if (editor.getValue() === text) return;
    syncing = true;
    editor.setValue(text);
    syncing = false;
  },
);

watch(
  () => props.language,
  (lang) => {
    const model = editor?.getModel();
    if (model && lang) monaco.editor.setModelLanguage(model, lang);
  },
);

/** 主题切换时同步（setTheme 是全局的，所有实例一起变） */
watch(
  () => theme.mode,
  (m) => applyMonacoTheme(m === 'dark'),
);

onBeforeUnmount(() => {
  editor?.dispose();
  editor = null;
});
</script>

<template>
  <div ref="host" class="code-editor" :style="{ height: `${height}px` }"></div>
</template>

<style scoped>
.code-editor {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--field);
}
</style>
