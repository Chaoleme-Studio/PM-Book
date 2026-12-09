<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import { usePmBookStore } from '@/stores/pmbook';
import { isValidCalendarDate } from '@/utils/meetingSchedule';

const props = defineProps<{ initialDate?: string; defaultProjectId?: string }>();
const emit = defineEmits<{ close: []; created: [itemId: string] }>();
const store = usePmBookStore();

const initialDate = isValidCalendarDate(props.initialDate ?? '') ? props.initialDate! : store.currentDate;
const initialProject = props.defaultProjectId ?? '';
const title = ref('');
const projectId = ref(initialProject);
const ownerId = ref('U-ME');
const frequency = ref<'weekly' | 'monthly'>('weekly');
const startDate = ref(initialDate);
const until = ref('');
const showOnCalendar = ref(false);
const error = ref('');
const externalPeople = computed(() => store.activePeople.filter((person) => person.external));
const dirty = computed(() => Boolean(
  title.value.trim() || projectId.value !== initialProject || ownerId.value !== 'U-ME' ||
  frequency.value !== 'weekly' || startDate.value !== initialDate || until.value || showOnCalendar.value
));

function close(): void {
  if (!dirty.value) {
    emit('close');
    return;
  }
  store.openConfirmDialog({
    title: '放弃新建周期任务？',
    message: '当前填写的内容尚未保存，关闭后将丢失。',
    confirmText: '放弃并关闭',
    danger: false,
    onConfirm: () => emit('close'),
  });
}

function submit(): void {
  if (!title.value.trim()) {
    error.value = '请填写任务名称。';
    return;
  }
  if (!isValidCalendarDate(startDate.value)) {
    error.value = '请选择有效的首次日期。';
    return;
  }
  if (until.value && (!isValidCalendarDate(until.value) || until.value < startDate.value)) {
    error.value = '结束日期不能早于首次日期。';
    return;
  }
  error.value = '';
  const item = store.createRecurringTask({
    title: title.value.trim(),
    projectId: projectId.value,
    ownerId: ownerId.value || undefined,
    frequency: frequency.value,
    startDate: startDate.value,
    until: until.value || undefined,
    showOnCalendar: showOnCalendar.value,
  });
  if (item) emit('created', item.id);
}

const formElement = ref<HTMLFormElement | null>(null);
onMounted(async () => {
  await nextTick();
  formElement.value?.querySelector<HTMLElement>('textarea, input')?.focus();
});
</script>

<template>
  <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="recurring-task-title" @keydown.esc.prevent.stop="close">
    <form ref="formElement" class="action-modal-card recurring-task-modal" @submit.prevent="submit">
      <div class="modal-heading">
        <div>
          <h3 id="recurring-task-title">新建周期任务</h3>
          <p>每周或每月重复的工作，创建后显示在需求与任务的周期事项折叠组中。</p>
        </div>
        <button type="button" class="icon-btn" aria-label="关闭新建周期任务" @click="close">✕</button>
      </div>
      <div class="field-group">
        <label class="field-label" for="recurring-title">任务名称 <span class="required-mark">*</span></label>
        <MentionEditor id="recurring-title" v-model="title" compact rows="1" class="field-input" placeholder="例如：每周定量分析报告（支持 @人员）" />
      </div>
      <div class="form-grid-2">
        <div class="field-group">
          <label class="field-label" for="recurring-project">所属项目（可选）</label>
          <select id="recurring-project" v-model="projectId" class="field-input">
            <option value="">未关联项目</option>
            <option v-for="project in store.activeProjects" :key="project.id" :value="project.id">{{ project.name }}</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="recurring-owner">负责人</label>
          <select id="recurring-owner" v-model="ownerId" class="field-input">
            <optgroup label="内部人员">
              <option v-for="person in store.internalActivePeople" :key="person.id" :value="person.id">{{ person.name }}</option>
            </optgroup>
            <optgroup v-if="externalPeople.length" label="外部人员">
              <option v-for="person in externalPeople" :key="person.id" :value="person.id">{{ person.name }}</option>
            </optgroup>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="recurring-frequency">重复频率</label>
          <select id="recurring-frequency" v-model="frequency" class="field-input">
            <option value="weekly">每周</option>
            <option value="monthly">每月</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="recurring-start">首次日期 <span class="required-mark">*</span></label>
          <input id="recurring-start" v-model="startDate" type="date" class="field-input" required />
        </div>
        <div class="field-group">
          <label class="field-label" for="recurring-until">结束日期（可选）</label>
          <input id="recurring-until" v-model="until" type="date" class="field-input" />
        </div>
      </div>
      <p class="schedule-hint">{{ frequency === 'weekly' ? '以后按首次日期所在的星期重复。' : '以后按首次日期所在的日期重复；当月没有对应日期时安排在月底。' }} 留空结束日期表示持续重复。</p>
      <div class="switch-row">
        <div><div class="field-label">在日历日期格中显示</div><div class="schedule-hint">开启后仅在每次发生的当天显示；本周固定事项始终可见。</div></div>
        <button type="button" role="switch" class="pm-switch" :aria-checked="showOnCalendar" aria-label="在日历日期格中显示" @click="showOnCalendar = !showOnCalendar"><span class="pm-switch-thumb" /></button>
      </div>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <div class="modal-actions">
        <button type="button" class="btn-secondary" @click="close">取消</button>
        <button type="submit" class="btn-primary">创建周期任务</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.recurring-task-modal {
  width: min(580px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 82vh;
  overflow-y: auto;
}

.modal-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.modal-heading h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.modal-heading p,
.schedule-hint {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.required-mark {
  color: var(--danger);
}

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.form-error {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
</style>
