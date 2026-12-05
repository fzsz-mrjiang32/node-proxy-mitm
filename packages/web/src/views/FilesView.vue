<script setup lang="ts">
/** 文件管理（F4.1）：列表 / 上传 / 下载 / 内联预览 / 删除（引用检查提示）。 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Refresh } from '@element-plus/icons-vue';
import PageHeader from '../components/PageHeader.vue';
import { deleteManagedFile, downloadManagedFile, listManagedFiles, uploadManagedFile } from '../api';
import { formatBytes, formatTime } from '../utils/time';
import { t } from '../i18n';
import type { ManagedFile } from '../types';

const ACCEPT =
  '.html,.htm,.json,.xml,.css,.js,.mjs,.txt,.csv,.svg,.png,.jpg,.jpeg,.gif,.webp,.ico,.pdf,.woff2,.woff,.ttf,.wasm';

const rows = ref<ManagedFile[]>([]);
const keyword = ref('');
const loading = ref(false);
const uploading = ref(false);
const busyName = ref('');
const fileInput = ref<HTMLInputElement | null>(null);

const previewOpen = ref(false);
const previewFile = ref<ManagedFile | null>(null);
const previewKind = ref<'image' | 'pdf' | 'text' | 'none'>('none');
const previewUrl = ref('');
const previewText = ref('');

const visibleRows = computed(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return rows.value;
  return rows.value.filter(
    (row) =>
      row.originalName.toLowerCase().includes(q) ||
      row.assetName.toLowerCase().includes(q) ||
      row.contentType.toLowerCase().includes(q),
  );
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    rows.value = await listManagedFiles();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    loading.value = false;
  }
}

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
    await uploadManagedFile(file.name, base64);
    ElMessage.success(t('files.uploadDone'));
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    uploading.value = false;
  }
}

async function download(row: ManagedFile): Promise<void> {
  busyName.value = row.assetName;
  try {
    const blob = await downloadManagedFile(row.assetName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = row.originalName;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    busyName.value = '';
  }
}

function previewKindOf(row: ManagedFile): 'image' | 'pdf' | 'text' | 'none' {
  const type = row.contentType.toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.includes('pdf')) return 'pdf';
  if (
    type.startsWith('text/') ||
    type.includes('json') ||
    type.includes('javascript') ||
    type.includes('xml')
  ) {
    return 'text';
  }
  return 'none';
}

async function preview(row: ManagedFile): Promise<void> {
  const kind = previewKindOf(row);
  if (kind === 'none') {
    ElMessage.warning(t('files.previewFailed'));
    return;
  }
  busyName.value = row.assetName;
  try {
    const blob = await downloadManagedFile(row.assetName, true);
    previewFile.value = row;
    previewKind.value = kind;
    previewUrl.value = URL.createObjectURL(blob);
    previewText.value = kind === 'text' ? await blob.text() : '';
    previewOpen.value = true;
  } catch {
    ElMessage.error(t('files.previewFailed'));
  } finally {
    busyName.value = '';
  }
}

function closePreview(): void {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = '';
  previewText.value = '';
  previewOpen.value = false;
}

async function remove(row: ManagedFile): Promise<void> {
  if (row.referencedBy.length > 0) {
    ElMessage.error(
      t('files.deleteReferenced', { n: row.referencedBy.length, refs: row.referencedBy.join(', ') }),
    );
    return;
  }
  try {
    await ElMessageBox.confirm(t('files.deleteConfirm', { name: row.originalName }), t('files.deleteTitle'), {
      type: 'warning',
    });
  } catch {
    return;
  }
  busyName.value = row.assetName;
  try {
    await deleteManagedFile(row.assetName);
    ElMessage.success(t('files.deleteDone'));
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    busyName.value = '';
  }
}

onMounted(load);
</script>

<template>
  <div>
    <PageHeader :title="t('files.title')" :subtitle="t('files.subtitle')">
      <template #actions>
        <button class="btn" :disabled="loading" @click="load">
          <el-icon :size="14" :class="{ spin: loading }"><Refresh /></el-icon>
          {{ t('common.refresh') }}
        </button>
        <button class="btn btn--primary" :disabled="uploading" @click="pickFile">
          {{ uploading ? t('common.loading') : t('files.upload') }}
        </button>
      </template>
    </PageHeader>

    <input ref="fileInput" class="hidden-file" type="file" :accept="ACCEPT" @change="onFileChange" />

    <div class="filter-bar">
      <el-input v-model="keyword" clearable :placeholder="t('files.filterPlaceholder')" class="search" />
      <span class="pill">{{ t('common.total', { n: visibleRows.length }) }}</span>
    </div>
    <p class="hint">{{ t('files.note') }}</p>

    <div v-if="visibleRows.length === 0 && !loading" class="card card--tight empty">{{ t('files.empty') }}</div>

    <div class="cards">
      <article v-for="row in visibleRows" :key="row.id" class="file-card">
        <div class="file-head">
          <span class="file-name ellipsis" :title="row.originalName">{{ row.originalName }}</span>
          <span class="pill pill--mono mono">{{ row.contentType || t('common.unknown') }}</span>
        </div>
        <div class="file-meta mono">
          <span>{{ t('files.size') }}: {{ formatBytes(row.size) }}</span>
          <span>{{ t('files.uploadedAt') }}: {{ formatTime(row.uploadedAt) }}</span>
        </div>
        <div class="file-ref">
          <span class="ref-label">{{ t('files.referencedBy') }}</span>
          <span v-if="row.referencedBy.length === 0" class="muted">{{ t('files.noRefs') }}</span>
          <span v-else class="ref-value mono" :title="row.referencedBy.join(', ')">
            {{ t('files.references', { n: row.referencedBy.length }) }} · {{ row.referencedBy.join(', ') }}
          </span>
        </div>
        <div class="file-actions">
          <button class="btn btn--sm" :disabled="busyName === row.assetName" @click="preview(row)">
            {{ t('files.preview') }}
          </button>
          <button class="btn btn--sm" :disabled="busyName === row.assetName" @click="download(row)">
            {{ t('files.download') }}
          </button>
          <button class="btn btn--sm btn--danger" :disabled="busyName === row.assetName" @click="remove(row)">
            {{ t('files.delete') }}
          </button>
        </div>
      </article>
    </div>

    <el-dialog v-model="previewOpen" :title="previewFile?.originalName ?? ''" width="min(720px, 94vw)" align-center>
      <div v-if="previewKind === 'image'" class="preview-box">
        <img :src="previewUrl" :alt="previewFile?.originalName ?? ''" />
      </div>
      <div v-else-if="previewKind === 'pdf'" class="preview-box preview-box--pdf">
        <embed :src="previewUrl" type="application/pdf" />
      </div>
      <pre v-else class="preview-text">{{ previewText }}</pre>
      <template #footer>
        <button class="btn btn--sm btn--primary" type="button" @click="closePreview">{{ t('common.close') }}</button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.search {
  max-width: 320px;
  flex: 1;
}
.hint {
  margin: 0 0 12px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--muted);
}
.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.file-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 12px 14px;
  box-shadow: var(--shadow-soft);
}
.file-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.file-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  min-width: 0;
}
.file-meta {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 6px;
  font-size: 11px;
  color: var(--muted);
}
.file-ref {
  margin-top: 8px;
  font-size: 11.5px;
  word-break: break-all;
}
.ref-label {
  color: var(--muted);
  margin-right: 6px;
}
.ref-value {
  color: var(--warn);
}
.file-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--line-soft);
  flex-wrap: wrap;
}
.hidden-file {
  display: none;
}
.empty {
  padding: 24px;
  text-align: center;
  font-size: 12.5px;
  color: var(--muted);
}
.preview-box {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 10px;
  min-height: 220px;
  display: grid;
  place-items: center;
  overflow: hidden;
}
.preview-box img {
  max-width: 100%;
  max-height: 55vh;
  object-fit: contain;
}
.preview-box--pdf embed {
  width: 100%;
  height: 55vh;
  border: 0;
}
.preview-text {
  max-height: 55vh;
  overflow: auto;
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  background: var(--field);
  border: 1px solid var(--line);
  color: var(--ink-2);
  font-family: var(--mono);
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-all;
}
.spin {
  animation: file-spin 0.9s linear infinite;
}
@keyframes file-spin {
  to {
    transform: rotate(360deg);
  }
}
.muted {
  color: var(--muted);
}
</style>
