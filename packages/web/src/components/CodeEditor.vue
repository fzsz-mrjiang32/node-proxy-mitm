<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type * as Monaco from 'monaco-editor';
import { useIsMobile } from '../composables/useMedia';

/**
 * 可编辑代码编辑器。
 *
 * - 桌面：Monaco（按需动态加载，不进入首屏 chunk）
 * - 手机：降级为等宽 textarea。Monaco 在触屏上光标定位、软键盘、横向滚动都很糟，
 *   与其硬塞不如给一个能正常打字的输入框；JSON 仍然可以编辑/粘贴。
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

const isMobile = useIsMobile();
const host = ref<HTMLDivElement | null>(null);
const ready = ref(false);

let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
let syncing = false;
let offTheme: (() => void) | null = null;

const height = computed(() => {
  const lines = Math.max(1, (props.modelValue || '').split('\n').length);
  return Math.min(props.maxHeight, Math.max(props.minHeight, lines * 19 + 24));
});

/** 手机端 textarea 高度：按行数自适应，但最多 45vh，避免把弹窗撑爆 */
const mobileHeight = computed(() => {
  const lines = Math.max(1, (props.modelValue || '').split('\n').length);
  return Math.min(Math.max(props.minHeight, lines * 20 + 20), Math.min(props.maxHeight, 360));
});

async function initMonaco(): Promise<void> {
  if (editor || isMobile.value || !host.value) return;
  const [{ default: monaco, BASE_OPTIONS, applyMonacoTheme }, { useThemeStore }] = await Promise.all([
    import('../monaco-setup'),
    import('../stores/theme'),
  ]);
  const store = useThemeStore();
  applyMonacoTheme(store.mode === 'dark');
  editor = monaco.editor.create(host.value, {
    ...BASE_OPTIONS,
    value: props.modelValue ?? '',
    language: props.language,
    theme: store.mode === 'dark' ? 'cloudctl-dark' : 'cloudctl-light',
    placeholder: props.placeholder,
  });
  editor.onDidChangeModelContent(() => {
    if (!editor || syncing) return;
    emit('update:modelValue', editor.getValue());
  });
  offTheme = store.$subscribe(() => {
      void applyMonacoTheme(store.mode === 'dark');
  });
  ready.value = true;
}

onMounted(() => void initMonaco());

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

function onInput(e: Event): void {
  emit('update:modelValue', (e.target as HTMLTextAreaElement).value);
}
</script>

<template>
  <textarea
    v-if="isMobile"
    class="code-mobile mono"
    :value="modelValue"
    :placeholder="placeholder"
    :style="{ height: `${mobileHeight}px` }"
    spellcheck="false"
    autocapitalize="off"
    autocorrect="off"
    @input="onInput"
  ></textarea>
  <div v-else ref="host" class="code-editor" :style="{ height: `${height}px` }">
    <span v-if="!ready" class="mono loading">{{ placeholder || '…' }}</span>
  </div>
</template>

<style scoped>
.code-editor {
  position: relative;
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--field);
}
.loading {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--muted);
  font-size: 12px;
}
.code-mobile {
  display: block;
  width: 100%;
  resize: vertical;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--field);
  color: var(--ink);
  /* iOS 对 <16px 的输入框会自动放大页面，这里保持 16px */
  font-size: 16px;
  line-height: 1.55;
  outline: none;
  -webkit-text-size-adjust: 100%;
}
.code-mobile:focus {
  border-color: var(--accent-40);
}
</style>
