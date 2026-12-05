<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type * as Monaco from 'monaco-editor';
import { useIsMobile } from '../composables/useMedia';

/**
 * 只读代码查看器。
 * 桌面走 Monaco；手机走 <pre>（可横向滑动、可长按选择复制），
 * 既不加载 1MB+ 的编辑器，也不会出现触屏光标错位。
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

const isMobile = useIsMobile();
const host = ref<HTMLDivElement | null>(null);

let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
let offTheme: (() => void) | null = null;

const height = computed(() => {
  const lines = Math.max(1, (props.value || '').split('\n').length);
  return Math.min(props.maxHeight, Math.max(props.minHeight, lines * 19 + 24));
});

const mobileHeight = computed(() => {
  const lines = Math.max(1, (props.value || '').split('\n').length);
  return Math.min(Math.max(props.minHeight, lines * 18 + 20), Math.min(props.maxHeight, 360));
});

async function init(): Promise<void> {
  if (editor || isMobile.value || !host.value) return;
  const [{ default: monaco, BASE_OPTIONS, applyMonacoTheme }, { useThemeStore }] = await Promise.all([
    import('../monaco-setup'),
    import('../stores/theme'),
  ]);
  const store = useThemeStore();
  applyMonacoTheme(store.mode === 'dark');
  editor = monaco.editor.create(host.value, {
    ...BASE_OPTIONS,
    value: props.value ?? '',
    language: props.language,
    theme: store.mode === 'dark' ? 'cloudctl-dark' : 'cloudctl-light',
    readOnly: true,
    domReadOnly: true,
    renderValidationDecorations: 'off',
  });
  offTheme = store.$subscribe(() => void applyMonacoTheme(store.mode === 'dark'));
}

onMounted(() => void init());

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
  async (lang) => {
    if (!editor) return;
    const monaco = (await import('../monaco-setup')).default;
    const model = editor.getModel();
    if (model && lang) monaco.editor.setModelLanguage(model, lang);
  },
);

onBeforeUnmount(() => {
  offTheme?.();
  editor?.dispose();
  editor = null;
});
</script>

<template>
  <pre
    v-if="isMobile"
    class="code-pre mono"
    :style="{ maxHeight: `${mobileHeight}px` }"
  >{{ value || ' ' }}</pre>
  <div v-else ref="host" class="code-viewer" :style="{ height: `${height}px` }"></div>
</template>

<style scoped>
.code-viewer {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--field);
}
.code-pre {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--field);
  color: var(--ink);
  font-size: 12px;
  line-height: 1.5;
  overflow: auto;
  white-space: pre;
  -webkit-overflow-scrolling: touch;
}
</style>
