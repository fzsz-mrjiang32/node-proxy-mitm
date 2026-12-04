<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { appendRewriteStep } from '../../api';
import { t } from '../../i18n';
import PathPickerDialog from './PathPickerDialog.vue';
import StepPreviewList from './StepPreviewList.vue';

/**
 * "响应改写"标签页里的可视化工具：
 * 上方「从 JSON 样例生成规则」→ 弹窗选路径生成 step；
 * 下方步骤列表（增删/排序/预览）。
 *
 * 规则尚未保存（ruleId 为空）时只做本地拼接，保存规则时随 rewriteSteps 一起落库。
 */
const props = defineProps<{ ruleId: string; steps: string }>();
const emit = defineEmits<{ 'update:steps': [string]; appended: [] }>();

/** 与后端 rewriteSteps 上限保持一致 */
const MAX_STEPS = 20;

const pickerOpen = ref(false);

function mergeStep(current: string, step: string): string {
  let list: unknown[] = [];
  try {
    const parsed = JSON.parse((current || '[]').trim()) as unknown;
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  let next: unknown;
  try {
    next = JSON.parse(step) as unknown;
  } catch {
    return current;
  }
  list.push(next);
  return JSON.stringify(list.slice(0, MAX_STEPS));
}

async function onConfirm(step: string): Promise<void> {
  const merged = mergeStep(props.steps, step);
  emit('update:steps', merged);
  pickerOpen.value = false;

  if (!props.ruleId) {
    ElMessage.success(t('rewriteTools.appendedLocal'));
    return;
  }
  try {
    await appendRewriteStep(props.ruleId, step, 'append');
    emit('appended');
    ElMessage.success(t('rewriteTools.appended'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

function onStepsChange(value: string): void {
  emit('update:steps', value);
}
</script>

<template>
  <div class="rw-tools">
    <div class="rw-head">
      <button class="btn btn--sm btn--primary" type="button" @click="pickerOpen = true">
        {{ t('rewriteTools.generate') }}
      </button>
      <span v-if="!ruleId" class="hint">{{ t('rewriteTools.needSavedRule') }}</span>
      <span v-else class="hint">{{ t('rewriteTools.previewSavedOnly') }}</span>
    </div>

    <StepPreviewList :rule-id="ruleId" :steps="steps" @update:steps="onStepsChange" />

    <PathPickerDialog v-model="pickerOpen" :rule-id="ruleId" @confirm="onConfirm" />
  </div>
</template>

<style scoped>
.rw-tools {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rw-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--muted);
}
</style>
