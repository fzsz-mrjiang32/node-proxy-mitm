<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type * as Monaco from 'monaco-editor';
import monaco, { BASE_OPTIONS, applyMonacoTheme } from '../monaco-setup';
import { useThemeStore } from '../stores/theme';

/**
 * 只读代码查看器（Monaco）。
 * 高度按内容行数自适应：最小 120px，最大 520px（超出内部滚动）。
 */
const props = withDefaults(
  defineProps<{
    value: string;
    language?: string;
    minHeight?: number;
    maxHeight?: number;
  }>(),
  { language: 'plaintext', minHeight: 120, maxHeight: 520 },
);

const host = ref<HTMLDivElement | null>(null);
const theme = useThemeStore();

let editor: Monaco.editor.IStandaloneCodeEditor | null = null;

const height = computed(() => {
  const lines = Math.max(1, (props.value || '').split('\n').length);
  return Math.min(props.maxHeight, Math.max(props.minHeight, lines * 19 + 24));
});

onMounted(() => {
  if (!host.value) return;
  editor = monaco.editor.create(host.value, {
    ...BASE_OPTIONS,
    value: props.value ?? '',
    language: props.language,
    theme: theme.mode === 'dark' ? 'cloudctl-dark' : 'cloudctl-light',
    readOnly: true,
    domReadOnly: true,
    renderValidationDecorations: 'off',
  });
});

watch(
  () => props.value,
  (next) => {
    if (!editor) return;
    const text = next ?? '';
    if (editor.getValue() !== text) editor.setValue(text);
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
  <div ref="host" class="code-viewer" :style="{ height: `${height}px` }"></div>
</template>

<style scoped>
.code-viewer {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--field);
}
</style>
