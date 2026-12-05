<script setup lang="ts">
/**
 * 会话凭据弹窗（Q3）。
 *
 * 只展示「会话识别信息」：设备 ID、用户 ID（accountKey）、userName、userGroupId 等。
 * 明文 token 从未落库，这里如实展示「不可查看」——不提供任何伪装成凭据的假数据。
 */
import { computed } from 'vue';
import { ElMessage } from 'element-plus';
import { copyText } from '../api';
import { t } from '../i18n';
import { formatTime } from '../utils/time';
import type { SessionRow } from '../types';

const props = defineProps<{
  modelValue: boolean;
  session: SessionRow | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
}>();

interface CredentialField {
  key: string;
  label: string;
  value: string;
  mono: boolean;
}

const fields = computed<CredentialField[]>(() => {
  const s = props.session;
  if (!s) return [];
  return [
    { key: 'sessionId', label: t('credentials.sessionId'), value: s.id, mono: true },
    { key: 'userId', label: t('credentials.userId'), value: s.accountKey || t('common.none'), mono: true },
    { key: 'userName', label: t('credentials.userName'), value: s.userName || t('common.none'), mono: false },
    { key: 'deviceKey', label: t('credentials.deviceKey'), value: s.deviceKey || t('common.none'), mono: true },
    { key: 'userGroupId', label: t('credentials.userGroupId'), value: s.userGroupId || t('common.none'), mono: true },
    { key: 'source', label: t('credentials.source'), value: s.source || t('common.none'), mono: false },
    { key: 'lastSeenAt', label: t('credentials.lastSeenAt'), value: formatTime(s.lastSeenAt), mono: false },
    { key: 'token', label: t('credentials.token'), value: t('credentials.tokenUnavailable'), mono: false },
  ];
});

function close(): void {
  emit('update:modelValue', false);
}

async function copyField(field: CredentialField): Promise<void> {
  await copyText(field.value);
  ElMessage.success(t('common.copied'));
}

async function copyAll(): Promise<void> {
  const text = fields.value.map((f) => `${f.label}: ${f.value}`).join('\n');
  await copyText(text);
  ElMessage.success(t('common.copied'));
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="t('credentials.title')"
    width="min(460px, 94vw)"
    align-center
    @update:model-value="close"
  >
    <p class="desc">{{ t('credentials.desc') }}</p>

    <div v-if="session" class="cred-list">
      <div v-for="field in fields" :key="field.key" class="cred-row">
        <span class="cred-label">{{ field.label }}</span>
        <span class="cred-value" :class="{ mono: field.mono, muted: field.value === t('common.none') }">
          {{ field.value }}
        </span>
        <button class="copy-btn" type="button" :title="t('credentials.copy')" @click="copyField(field)">
          {{ t('common.copy') }}
        </button>
      </div>
    </div>

    <template #footer>
      <div class="foot">
        <button class="btn btn--sm" type="button" @click="copyAll">{{ t('credentials.copyAll') }}</button>
        <span class="grow"></span>
        <button class="btn btn--sm btn--primary" type="button" @click="close">{{ t('common.close') }}</button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.desc {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--muted);
}
.cred-list {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
}
.cred-row {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--line-soft);
}
.cred-row:last-child {
  border-bottom: 0;
}
.cred-label {
  font-size: 11.5px;
  color: var(--muted);
}
.cred-value {
  min-width: 0;
  font-size: 12px;
  color: var(--ink);
  word-break: break-all;
}
.cred-value.mono {
  font-family: var(--mono);
}
.cred-value.muted {
  color: var(--muted);
}
.copy-btn {
  appearance: none;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
  color: var(--ink-2);
  font-family: inherit;
  font-size: 11px;
  padding: 3px 7px;
  cursor: pointer;
}
.copy-btn:hover {
  background: var(--hover-bg);
  border-color: var(--hover-line);
  color: var(--accent);
}
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
}
.grow {
  flex: 1;
}
@media (max-width: 480px) {
  .cred-row {
    grid-template-columns: 88px minmax(0, 1fr);
  }
  .copy-btn {
    grid-column: 2;
    justify-self: end;
  }
}
</style>
