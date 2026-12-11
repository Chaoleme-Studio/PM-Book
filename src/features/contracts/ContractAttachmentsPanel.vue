<script setup lang="ts">
import { ExternalLink, FileText, Paperclip, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { AttachmentCategory, BatchAttachment, Contract } from '@/types/pmbook';
import { ATTACHMENT_CATEGORIES, attachmentCategoryTone } from './attachmentPresentation';

const props = defineProps<{ contract: Contract; category: AttachmentCategory; draft: string }>();
const emit = defineEmits<{
  (event: 'update:category', value: AttachmentCategory): void;
  (event: 'update:draft', value: string): void;
  (event: 'select-files'): void;
  (event: 'open-file', path: string): void;
}>();
const store = usePmBookStore();

function submitManualAttachment(): void {
  const name = props.draft.trim();
  if (!name) return;
  store.addContractAttachment(props.contract.id, { name, category: props.category });
  emit('update:draft', '');
}

function confirmRemoveAttachment(attachment: BatchAttachment): void {
  const contractId = props.contract.id;
  store.openConfirmDialog({
    title: '确认移除合同附件关联',
    message: `确定要移除合同附件「${attachment.name}」的关联记录吗？（不会删除本地磁盘原文件）`,
    confirmText: '确认移除',
    danger: true,
    onConfirm: () => store.removeContractAttachment(contractId, attachment.id),
  });
}
</script>

<template>
        <!-- Contract Main Attachments Panel -->
        <div class="panel-card two-col-panel">
          <div class="panel-head">
            <div class="panel-title">
              <FileText :size="14" />
              <span>合同主体扫描件与附件</span>
            </div>
            <span class="pill slate tabular">{{ props.contract.attachments?.length ?? 0 }} 份</span>
          </div>
          <div class="panel-body padded panel-stack panel-stack--tight">
            <div
              v-if="(props.contract.attachments?.length ?? 0) === 0"
              class="muted-hint"
            >
              暂未关联主体附件，可一键挂接本地合同扫描件（如 合同扫描件.docx / 盖章 PDF）并随时用系统应用打开。
            </div>
            <div v-else class="source-chip-list">
              <div
                v-for="att in props.contract.attachments ?? []"
                :key="att.id"
                class="source-row att-row"
              >
                <span class="pill" :class="attachmentCategoryTone(att.category)">
                  {{ att.category }}
                </span>
                <button
                  v-if="att.path"
                  type="button"
                  class="text-btn mono att-file-btn"
                  :title="`点击打开本地文件：${att.path}`"
                  @click="emit('open-file', att.path)"
                >
                  {{ att.name }}
                </button>
                <span
                  v-else
                  class="mono att-file-text"
                >
                  {{ att.name }}
                </span>
                <span
                  v-if="att.addedAt"
                  class="tabular att-date-text"
                >
                  {{ att.addedAt }}
                </span>
                <div class="row-icon-actions">
                  <button
                    v-if="att.path"
                    type="button"
                    class="row-icon-btn att-row-icon"
                    title="用系统默认应用打开"
                    aria-label="用系统默认应用打开"
                    @click="emit('open-file', att.path)"
                  >
                    <ExternalLink :size="12" />
                  </button>
                  <button
                    type="button"
                    class="row-icon-btn danger att-row-icon"
                    title="移除该附件关联"
                    aria-label="移除该附件关联"
                    @click="confirmRemoveAttachment(att)"
                  >
                    <X :size="12" />
                  </button>
                </div>
              </div>
            </div>

            <form
              class="panel-inline-form"
              @submit.prevent="submitManualAttachment"
            >
              <select
                :value="props.category"
                @change="emit('update:category', ($event.target as HTMLSelectElement).value as AttachmentCategory)"
                class="mini-select att-cat-select"
                aria-label="合同附件类型"
              >
                <option v-for="cat in ATTACHMENT_CATEGORIES" :key="cat" :value="cat">
                  {{ cat }}
                </option>
              </select>
              <button
                type="button"
                class="btn-secondary panel-form-btn"
                @click="emit('select-files')"
              >
                <Paperclip :size="12" />
                <span>选择本地文件</span>
              </button>
              <input
                :value="props.draft"
                @input="emit('update:draft', ($event.target as HTMLInputElement).value)"
                type="text"
                class="mini-input mono att-name-input"
                placeholder="或输入文件名（如：合同扫描件.docx）"
                aria-label="手动录入合同附件名称"
              />
              <button
                type="submit"
                class="btn-secondary panel-form-btn"
                :disabled="!props.draft.trim()"
              >
                关联
              </button>
            </form>
          </div>
        </div>
</template>

<style scoped>
.panel-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.panel-stack--tight {
  gap: 9px;
}

.muted-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.att-row-icon {
  width: 22px;
  height: 22px;
}

.panel-inline-form {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.panel-form-btn {
  height: 28px;
  font-size: 11.5px;
  padding: 0 10px;
}

.two-col-panel {
  margin-bottom: 0;
}

.att-row {
  padding: 5px 8px;
  gap: 7px;
}

.att-file-btn {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
}

.att-file-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--text-primary);
}

.att-date-text {
  font-size: 10.5px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.att-cat-select {
  height: 28px;
  font-size: 12px;
  flex-shrink: 0;
}

.att-name-input {
  flex: 1 1 160px;
  min-width: 140px;
  height: 28px;
  font-size: 12px;
}
</style>
