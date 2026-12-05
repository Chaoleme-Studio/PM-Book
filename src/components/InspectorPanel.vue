<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, todayStr, usePmBookStore } from '@/stores/pmbook';
import { isDateInWeek } from '@/utils/week';
import type {
  ActivityEntry,
  AssignmentStatus,
  InspectorState,
  LocalFileRef,
  Person,
  Project,
  WorkItem,
  WorkItemAssignment,
  WorkItemStatus,
  Worklog,
} from '@/types/pmbook';

type DesktopFileBridge = NonNullable<Window['desktop']> & {
  openLocalPath?: (targetPath: string) => Promise<string | void> | void;
  revealLocalPath?: (targetPath: string) => Promise<void> | void;
};

const store = usePmBookStore();
const progressDraft = ref('');
const progressHours = ref<number>(0);
const isResizing = ref(false);

const ASSIGNMENT_STATUSES: AssignmentStatus[] = ['未开始', '进行中', '待反馈', '已阻塞', '已完成'];
const participantToAdd = ref('');
const relatedProjectToAdd = ref('');
const asgPersonId = ref('U-ME');
const asgTaskDraft = ref('');
const devStageDraft = ref('');

const desktopBridge = computed(() => window.desktop as DesktopFileBridge | undefined);

const activeItem = computed<WorkItem | null>(() => {
  if (store.inspector?.type !== 'item') return null;
  return store.workItems.find((w) => w.id === store.inspector?.id) ?? null;
});

const activePerson = computed<Person | null>(() => {
  if (store.inspector?.type !== 'person') return null;
  return store.getPerson(store.inspector.id);
});

const activeFile = computed<LocalFileRef | null>(() => {
  if (store.inspector?.type !== 'file') return null;
  return store.files.find((f) => f.id === store.inspector?.id) ?? null;
});

const itemProject = computed<Project | null>(() =>
  activeItem.value ? store.getProject(activeItem.value.projectId) : null
);

const itemRelatedProjects = computed<Project[]>(() => {
  if (!activeItem.value) return [];
  return activeItem.value.relatedProjectIds
    .map((pid) => store.getProject(pid))
    .filter((p): p is Project => p !== null);
});

const itemOwner = computed<Person | null>(() =>
  activeItem.value ? store.getPerson(activeItem.value.ownerId) : null
);

const itemIsActive = computed<boolean>(() => {
  if (!activeItem.value) return false;
  return activeItem.value.status !== '已完成' && activeItem.value.status !== '已终止';
});

const itemAgeDays = computed<number>(() =>
  activeItem.value ? (daysBetween(activeItem.value.raisedAt) ?? 0) : 0
);

const itemStaleDays = computed<number>(() =>
  activeItem.value ? (daysBetween(activeItem.value.lastMovedAt) ?? 0) : 0
);

const itemDoneActionCount = computed<number>(() =>
  activeItem.value ? activeItem.value.actions.filter((a) => a.done).length : 0
);

const itemLinkedFiles = computed<LocalFileRef[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  return store.files.filter(
    (f) => item.fileIds.includes(f.id) || f.linkedItems.includes(item.id)
  );
});

const itemWorklogs = computed<Worklog[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  return store.worklogs.filter((l) => l.itemId === item.id);
});

const itemTotalHours = computed<number>(() =>
  itemWorklogs.value.reduce((sum, l) => sum + (l.hours ?? 0), 0)
);

const itemParticipants = computed<Person[]>(() => {
  const ids = activeItem.value?.participantIds ?? [];
  return ids.map((pid) => store.getPerson(pid));
});

const availableParticipants = computed<Person[]>(() => {
  const existing = new Set(activeItem.value?.participantIds ?? []);
  return store.people.filter((p) => !existing.has(p.id));
});

const itemAssignments = computed<WorkItemAssignment[]>(() => activeItem.value?.assignments ?? []);

const availableRelatedProjects = computed<Project[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const excluded = new Set([item.projectId, ...item.relatedProjectIds]);
  return store.projects.filter((p) => !excluded.has(p.id));
});

watch(
  () => [activeItem.value?.id, activeItem.value?.devStage],
  () => {
    devStageDraft.value = activeItem.value?.devStage ?? '';
    asgPersonId.value = activeItem.value?.ownerId || 'U-ME';
    participantToAdd.value = '';
    relatedProjectToAdd.value = '';
  },
  { immediate: true }
);

const personMemberships = computed(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.projects
    .map((proj) => {
      const member = proj.members.find((m) => m.personId === person.id);
      return member ? { project: proj, role: member.role, since: member.since } : null;
    })
    .filter((entry): entry is { project: Project; role: string; since: string } => entry !== null);
});

const personOwnedItems = computed<WorkItem[]>(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.workItems.filter((w) => w.ownerId === person.id);
});

const personWorklogs = computed<Worklog[]>(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.worklogs.filter((l) => l.personId === person.id);
});

const personTotalHours = computed<number>(() =>
  personWorklogs.value.reduce((sum, l) => sum + (l.hours ?? 0), 0)
);

const personWeekHours = computed<number>(() => {
  const today = todayStr();
  return personWorklogs.value
    .filter((l) => isDateInWeek(l.date, today))
    .reduce((sum, l) => sum + (l.hours ?? 0), 0);
});

function isCurrentWeekWorklog(dateStr: string): boolean {
  return isDateInWeek(dateStr, todayStr());
}

const fileLinkedWorkItems = computed<WorkItem[]>(() => {
  const file = activeFile.value;
  if (!file) return [];
  return store.workItems.filter(
    (w) => file.linkedItems.includes(w.id) || w.fileIds.includes(file.id)
  );
});

function pillTone(tone: string): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function assignmentStatusTone(status: AssignmentStatus): string {
  switch (status) {
    case '进行中':
      return 'accent';
    case '待反馈':
      return 'warn';
    case '已阻塞':
      return 'danger';
    case '已完成':
      return 'ok';
    default:
      return 'slate';
  }
}

function handleAddParticipant(): void {
  const item = activeItem.value;
  const pid = participantToAdd.value;
  if (!item || !pid) return;
  store.toggleWorkItemParticipant(item.id, pid);
  participantToAdd.value = '';
}

function submitAssignment(): void {
  const item = activeItem.value;
  const task = asgTaskDraft.value.trim();
  if (!item || !task) return;
  store.addWorkItemAssignment(item.id, asgPersonId.value || item.ownerId, task);
  asgTaskDraft.value = '';
}

function handleAssignmentStatusChange(assignmentId: string, event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const nextStatus = (event.target as HTMLSelectElement).value as AssignmentStatus;
  store.updateWorkItemAssignmentStatus(item.id, assignmentId, nextStatus);
}

function commitDevStage(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = devStageDraft.value.trim();
  if (next === (item.devStage ?? '')) return;
  store.updateWorkItemDevStage(item.id, next);
}

function handleAddRelatedProject(): void {
  const item = activeItem.value;
  const pid = relatedProjectToAdd.value;
  if (!item || !pid) return;
  store.toggleWorkItemRelatedProject(item.id, pid);
  relatedProjectToAdd.value = '';
}

function timelineKindClass(kind: ActivityEntry['kind']): string {
  if (kind === 'terminated') return 'terminate';
  if (kind === 'status') return 'pause';
  return '';
}

function activityKindLabel(kind: ActivityEntry['kind']): { text: string; tone: string } {
  const map: Record<ActivityEntry['kind'], { text: string; tone: string }> = {
    created: { text: '创建', tone: 'slate' },
    progress: { text: '推进', tone: 'accent' },
    meeting: { text: '会议', tone: 'violet' },
    status: { text: '状态', tone: 'warn' },
    terminated: { text: '终止', tone: 'danger' },
  };
  return map[kind] ?? { text: kind, tone: 'slate' };
}

function setInspectorTab(tab: InspectorState['tab']): void {
  if (store.inspector) {
    store.inspector.tab = tab;
  }
}

function submitProgress(): void {
  const item = activeItem.value;
  if (!item) return;
  const text = progressDraft.value.trim();
  const hrs = Number(progressHours.value) || 0;
  if (!text && hrs <= 0) return;

  const note = text || '推进事项并同步登记工时';
  if (hrs > 0) {
    store.addWorklog(item.projectId, item.id, hrs, note);
  } else {
    store.appendWorkItemProgress(item.id, note);
  }
  progressDraft.value = '';
  progressHours.value = 0;
}

function handleStatusChange(event: Event): void {
  if (!activeItem.value) return;
  const select = event.target as HTMLSelectElement;
  const nextStatus = select.value as WorkItemStatus;
  if (nextStatus === activeItem.value.status) return;
  store.updateWorkItemStatus(activeItem.value.id, nextStatus);
  if (nextStatus === '已终止') {
    select.value = activeItem.value.status;
  }
}

function jumpToContract(contractId: string, projectId: string): void {
  store.selectedContractId = contractId;
  store.navigate('contracts', projectId);
}

async function openLocalPath(path: string): Promise<void> {
  if (desktopBridge.value?.openLocalPath) {
    const err = await desktopBridge.value.openLocalPath(path);
    if (typeof err === 'string' && err) {
      store.pushToast(`打开本地文件失败：${err}`);
    }
  } else {
    store.pushToast(`浏览器预览模式：需在 Electron 桌面端打开 ${path}`);
  }
}

async function revealLocalPath(path: string): Promise<void> {
  if (desktopBridge.value?.revealLocalPath) {
    await desktopBridge.value.revealLocalPath(path);
  } else {
    store.pushToast(`浏览器预览模式：需在 Electron 桌面端定位 ${path}`);
  }
}

// Drag resize handle
let startX = 0;
let startWidth = 480;

function onMouseMove(event: MouseEvent): void {
  const delta = startX - event.clientX;
  store.inspectorWidth = Math.min(760, Math.max(360, startWidth + delta));
}

function stopResize(): void {
  isResizing.value = false;
  window.removeEventListener('mousemove', onMouseMove);
  window.removeEventListener('mouseup', stopResize);
}

function startResize(event: MouseEvent): void {
  isResizing.value = true;
  startX = event.clientX;
  startWidth = store.inspectorWidth;
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', stopResize);
}

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove);
  window.removeEventListener('mouseup', stopResize);
});
</script>

<template>
  <!-- Resizable Split Handle -->
  <div
    v-if="store.inspector"
    class="split-resizer"
    :class="{ dragging: isResizing }"
    title="拖拽调整详情面板宽度"
    @mousedown.prevent="startResize"
  />

  <!-- Right Contextual Inspector Drawer (Work Item / Person / File QuickLook) -->
  <aside
    v-if="store.inspector"
    class="inspector-pane"
    :style="{ width: `${store.inspectorWidth}px` }"
    aria-label="详情检查器"
  >
    <!-- ==================================================================
         1. WORK ITEM INSPECTOR
         ================================================================== -->
    <template v-if="activeItem">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <span class="mono" style="font-size: 11.5px; color: var(--text-muted)">
              {{ activeItem.id }}
            </span>
            <select
              class="inline-status-select pill"
              :class="pillTone(store.getStatusMeta(activeItem.status).tone)"
              :value="activeItem.status"
              aria-label="变更事项状态"
              @change="handleStatusChange"
            >
              <option v-for="st in PM_STATUSES" :key="st.key" :value="st.key">
                {{ st.key }}
              </option>
            </select>
            <span class="pill slate pill-square">{{ activeItem.type }}</span>
            <span v-if="activeItem.priority === '高'" class="pill danger pill-square">高优</span>
          </div>

          <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0">
            <button
              v-if="itemOwner"
              type="button"
              class="text-btn"
              style="font-size: 11px; color: var(--text-muted)"
              @click="store.openInspector('person', itemOwner.id)"
            >
              主责：{{ itemOwner.name.split(' ')[0] }}
            </button>
            <button
              type="button"
              class="icon-btn"
              title="关闭详情面板"
              aria-label="关闭详情面板"
              @click="store.closeInspector()"
            >
              ✕
            </button>
          </div>
        </div>

        <h2 class="inspector-title">{{ activeItem.title }}</h2>
        <div style="font-size: 12px; color: var(--text-secondary)">{{ activeItem.summary }}</div>
      </div>

      <!-- 4 Inspector Tabs -->
      <div class="inspector-tabs">
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'overview' }"
          @click="setInspectorTab('overview')"
        >
          全貌与来源({{ activeItem.sources.length }})
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'timeline' }"
          @click="setInspectorTab('timeline')"
        >
          推进({{ activeItem.activities.length }})
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'files' }"
          @click="setInspectorTab('files')"
        >
          文件({{ itemLinkedFiles.length }})
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'time' }"
          @click="setInspectorTab('time')"
        >
          工时({{ itemTotalHours.toFixed(0) }}h)
        </button>
      </div>

      <div class="inspector-body">
        <!-- TAB 1: Overview & Structured Sources & Actions -->
        <template v-if="store.inspector.tab === 'overview'">
          <div
            v-if="activeItem.status === '已终止'"
            style="
              padding: 10px 12px;
              border-radius: var(--radius-md);
              background: var(--danger-soft);
              border: 1px solid rgba(220, 38, 38, 0.25);
              font-size: 12px;
            "
          >
            <div style="font-weight: 650; color: var(--danger); margin-bottom: 3px">
              ⛔ 已终止归档（永久留存全部历史与来源）
            </div>
            <div>原因：{{ activeItem.terminationReason || '明确不再开展' }}</div>
          </div>

          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-label">提出时间 / 已存续</span>
              <span class="kv-val tabular">
                {{ activeItem.raisedAt || '未记录' }} · <strong>{{ itemAgeDays }} 天</strong>
              </span>
            </div>
            <div class="kv-item">
              <span class="kv-label">最近推进 / 未动天数</span>
              <span class="kv-val tabular">
                {{ activeItem.lastMovedAt }} ·
                <strong
                  :style="{
                    color: itemStaleDays >= 14 && itemIsActive ? 'var(--danger)' : 'inherit',
                  }"
                >
                  {{ itemStaleDays }} 天
                </strong>
              </span>
            </div>
            <div class="kv-item">
              <span class="kv-label">计划完成时间 (可空)</span>
              <span class="kv-val tabular">{{ activeItem.plannedAt || '暂未设定' }}</span>
            </div>
            <div class="kv-item">
              <span class="kv-label">下次跟进提醒日期</span>
              <span class="kv-val tabular">{{ activeItem.nextFollowUpAt || '未设定' }}</span>
            </div>
          </div>

          <!-- Project Scope & Related Projects -->
          <div class="section-block">
            <div class="section-block-title">
              <span>跨项目关联</span>
              <button
                v-if="itemOwner"
                type="button"
                class="text-btn"
                @click="store.openInspector('person', itemOwner.id)"
              >
                主责人：{{ itemOwner.name }} →
              </button>
            </div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
              <span
                v-if="itemProject"
                class="pill accent pill-square"
                style="cursor: pointer"
                @click="store.openInNewTab('items', itemProject.id)"
              >
                主项目：{{ itemProject.name }}
              </span>
              <span v-else class="pill slate pill-square">未指定主项目</span>
              <span
                v-for="rp in itemRelatedProjects"
                :key="rp.id"
                class="pill violet pill-square"
                style="gap: 4px"
              >
                <span style="cursor: pointer" @click="store.openInNewTab('items', rp.id)">
                  关联：{{ rp.name }}
                </span>
                <button
                  type="button"
                  title="移除跨项目关联"
                  aria-label="移除跨项目关联"
                  style="border: none; background: transparent; padding: 0 2px; font-size: 12px; line-height: 1; color: inherit; opacity: 0.8"
                  @click.stop="store.toggleWorkItemRelatedProject(activeItem.id, rp.id)"
                >
                  ×
                </button>
              </span>
              <select
                v-if="availableRelatedProjects.length > 0"
                v-model="relatedProjectToAdd"
                class="mini-select"
                style="height: 24px; font-size: 11px; max-width: 170px"
                aria-label="添加关联项目"
                @change="handleAddRelatedProject"
              >
                <option value="">+ 关联其他项目...</option>
                <option v-for="proj in availableRelatedProjects" :key="proj.id" :value="proj.id">
                  {{ proj.name }}
                </option>
              </select>
            </div>
          </div>

          <!-- Participants Section -->
          <div class="section-block">
            <div class="section-block-title">
              <span>参与人员 ({{ itemParticipants.length }})</span>
              <select
                v-if="availableParticipants.length > 0"
                v-model="participantToAdd"
                class="mini-select"
                style="height: 24px; font-size: 11px; max-width: 150px"
                aria-label="添加参与人员"
                @change="handleAddParticipant"
              >
                <option value="">+ 添加参与人...</option>
                <option v-for="p in availableParticipants" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.title ? ` (${p.title})` : '' }}
                </option>
              </select>
            </div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
              <template v-if="itemParticipants.length > 0">
                <span
                  v-for="person in itemParticipants"
                  :key="person.id"
                  class="pill accent pill-square"
                  style="gap: 4px"
                >
                  <span style="cursor: pointer" @click="store.openInspector('person', person.id)">
                    @{{ person.name }}
                  </span>
                  <button
                    type="button"
                    title="移除参与人员"
                    aria-label="移除参与人员"
                    style="border: none; background: transparent; padding: 0 2px; font-size: 12px; line-height: 1; color: inherit; opacity: 0.8"
                    @click.stop="store.toggleWorkItemParticipant(activeItem.id, person.id)"
                  >
                    ×
                  </button>
                </span>
              </template>
              <span v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂未添加协作成员（可按需从右上角选择）
              </span>
            </div>
          </div>

          <!-- Multi-Person Assignments Section -->
          <div class="section-block">
            <div class="section-block-title">
              <span>多人分工（按需添加，不自动通知对方）</span>
              <span class="tabular" style="font-weight: 500; color: var(--text-muted)">
                {{ itemAssignments.length }} 项
              </span>
            </div>
            <div class="source-chip-list" style="margin-bottom: 8px">
              <template v-if="itemAssignments.length > 0">
                <div
                  v-for="asg in itemAssignments"
                  :key="asg.id"
                  class="source-row"
                  style="gap: 6px"
                >
                  <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                    <span
                      class="mention-tag"
                      style="flex-shrink: 0"
                      @click="store.openInspector('person', asg.personId)"
                    >
                      @{{ store.getPerson(asg.personId).name.split(' ')[0] }}
                    </span>
                    <span style="word-break: break-word; color: var(--text-primary)">
                      {{ asg.task }}
                    </span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0">
                    <select
                      class="inline-status-select pill"
                      :class="assignmentStatusTone(asg.status)"
                      :value="asg.status"
                      aria-label="变更分工状态"
                      @change="handleAssignmentStatusChange(asg.id, $event)"
                    >
                      <option v-for="st in ASSIGNMENT_STATUSES" :key="st" :value="st">
                        {{ st }}
                      </option>
                    </select>
                    <button
                      type="button"
                      class="icon-btn"
                      style="width: 20px; height: 20px; font-size: 13px"
                      title="移除该分工"
                      aria-label="移除该分工"
                      @click="store.removeWorkItemAssignment(activeItem.id, asg.id)"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </template>
              <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂无多人分工，可在下方快速拆分各角色任务。
              </div>
            </div>
            <form
              style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap"
              @submit.prevent="submitAssignment"
            >
              <select
                v-model="asgPersonId"
                class="mini-select"
                style="width: 105px; height: 26px; font-size: 11.5px"
                aria-label="分工执行人"
              >
                <option v-for="p in store.people" :key="p.id" :value="p.id">
                  {{ p.name }}
                </option>
              </select>
              <input
                v-model="asgTaskDraft"
                type="text"
                class="mini-input"
                style="flex: 1; min-width: 130px; height: 26px; font-size: 11.5px"
                placeholder="输入具体分工内容..."
              />
              <button
                type="submit"
                class="btn-secondary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!asgTaskDraft.trim()"
              >
                添加分工
              </button>
            </form>
          </div>

          <!-- Optional Dev Stage / Tag -->
          <div class="section-block">
            <div class="section-block-title" style="margin-bottom: 6px">
              <span>研发阶段/标签（可选）</span>
              <span v-if="activeItem.devStage" class="pill slate pill-square">
                {{ activeItem.devStage }}
              </span>
            </div>
            <input
              v-model="devStageDraft"
              type="text"
              class="mini-input"
              style="width: 100%; height: 26px; font-size: 11.5px"
              placeholder="例如：需求评审 / 联调中 / 待提测 / V2.1（回车或失焦自动保存）"
              @blur="commitDevStage"
              @keydown.enter.prevent="commitDevStage"
            />
          </div>

          <!-- Optional Contract Reference -->
          <div class="section-block">
            <div class="section-block-title">
              <span>合同条款依据 (按需关联，非强制)</span>
              <button
                v-if="activeItem.contractRef"
                type="button"
                class="text-btn"
                @click="jumpToContract(activeItem.contractRef.contractId, activeItem.projectId)"
              >
                查看合同条款 →
              </button>
            </div>
            <div
              :style="{
                fontSize: '12px',
                color: activeItem.contractRef ? 'var(--text-primary)' : 'var(--text-muted)',
              }"
            >
              <template v-if="activeItem.contractRef">
                📄 {{ activeItem.contractRef.version }} · {{ activeItem.contractRef.clause }}
              </template>
              <template v-else>
                无合同挂靠（属客户优化 / 专项调研 / 内部需求）
              </template>
            </div>
          </div>

          <!-- Structured Sources -->
          <div class="section-block">
            <div class="section-block-title">
              <span>结构化来源追溯 ({{ activeItem.sources.length }} 条)</span>
            </div>
            <div class="source-chip-list">
              <template v-if="activeItem.sources.length > 0">
                <div
                  v-for="(src, idx) in activeItem.sources"
                  :key="idx"
                  class="source-row"
                  style="flex-direction: column; align-items: flex-start; gap: 3px"
                >
                  <div style="display: flex; width: 100%; justify-content: space-between; align-items: center; gap: 8px">
                    <span class="pill violet pill-square">{{ src.type }}</span>
                    <span style="font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                      {{ src.label }}
                    </span>
                  </div>
                  <div style="color: var(--text-secondary)">“{{ src.quote }}”</div>
                </div>
              </template>
              <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂无外部来源记录
              </div>
            </div>
          </div>

          <!-- Sub-Actions Checklist -->
          <div class="section-block">
            <div class="section-block-title">
              <span>具体执行行动项 ({{ itemDoneActionCount }}/{{ activeItem.actions.length }})</span>
            </div>
            <div style="display: flex; flex-direction: column; gap: 6px">
              <template v-if="activeItem.actions.length > 0">
                <label
                  v-for="act in activeItem.actions"
                  :key="act.id"
                  style="display: flex; align-items: flex-start; gap: 7px; font-size: 12px; cursor: pointer"
                >
                  <input
                    type="checkbox"
                    :checked="act.done"
                    @change="store.toggleWorkItemAction(activeItem.id, act.id)"
                  />
                  <span
                    :style="{
                      flex: 1,
                      textDecoration: act.done ? 'line-through' : 'none',
                      color: act.done ? 'var(--text-muted)' : 'var(--text-primary)',
                    }"
                  >
                    {{ act.title }}
                  </span>
                  <span style="font-size: 11px; color: var(--text-muted); flex-shrink: 0">
                    @{{ store.getPerson(act.ownerId).name.split(' ')[0] }}
                  </span>
                </label>
              </template>
              <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂无拆分执行任务
              </div>
            </div>
          </div>

          <!-- Quick Progress Composer -->
          <div class="progress-composer">
            <textarea
              v-model="progressDraft"
              placeholder="记录最新推进情况、会议结论或卡点说明（支持 @姓名）..."
              @keydown.meta.enter.prevent="submitProgress"
              @keydown.ctrl.enter.prevent="submitProgress"
            />
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px">
              <div style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted)">
                <span>同步记工时:</span>
                <input
                  v-model.number="progressHours"
                  type="number"
                  class="mini-input tabular"
                  style="width: 58px; height: 24px"
                  min="0"
                  max="16"
                  step="0.5"
                />
                <span>h</span>
              </div>
              <button
                type="button"
                class="btn-primary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!progressDraft.trim() && progressHours <= 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
          </div>
        </template>

        <!-- TAB 2: Immutable Timeline -->
        <template v-else-if="store.inspector.tab === 'timeline'">
          <div class="progress-composer">
            <textarea
              v-model="progressDraft"
              placeholder="记录最新推进情况、会议结论或卡点说明（⌘Enter 快速提交）..."
              @keydown.meta.enter.prevent="submitProgress"
              @keydown.ctrl.enter.prevent="submitProgress"
            />
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px">
              <div style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted)">
                <span>同步记工时:</span>
                <input
                  v-model.number="progressHours"
                  type="number"
                  class="mini-input tabular"
                  style="width: 58px; height: 24px"
                  min="0"
                  max="16"
                  step="0.5"
                />
                <span>h</span>
              </div>
              <button
                type="button"
                class="btn-primary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!progressDraft.trim() && progressHours <= 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
          </div>

          <div class="section-block">
            <div class="section-block-title">
              <span>不可覆盖的全过程历史时间轴 ({{ activeItem.activities.length }})</span>
            </div>
            <div class="timeline-list">
              <div
                v-for="(act, idx) in activeItem.activities"
                :key="idx"
                class="timeline-entry"
                :class="timelineKindClass(act.kind)"
              >
                <div class="timeline-head">
                  <span class="mono">{{ act.date }}</span>
                  <strong>{{ act.actor }}</strong>
                  <span class="pill pill-square" :class="activityKindLabel(act.kind).tone">
                    {{ activityKindLabel(act.kind).text }}
                  </span>
                </div>
                <div style="margin-top: 2px">{{ act.text }}</div>
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 3: Linked Local Files -->
        <template v-else-if="store.inspector.tab === 'files'">
          <div class="section-block">
            <div class="section-block-title">
              <span>已关联本地资料 ({{ itemLinkedFiles.length }} 份 · 原件不复制)</span>
              <button
                type="button"
                class="text-btn"
                @click="store.navigate('files', activeItem.projectId)"
              >
                去资料库管理 →
              </button>
            </div>
            <div class="source-chip-list">
              <template v-if="itemLinkedFiles.length > 0">
                <div
                  v-for="f in itemLinkedFiles"
                  :key="f.id"
                  class="source-row"
                  style="cursor: pointer"
                  @click="store.openInspector('file', f.id)"
                >
                  <div style="min-width: 0">
                    <div style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                      {{ f.name }}
                    </div>
                    <div
                      class="mono"
                      style="font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                    >
                      {{ f.absolutePath || `${f.folder}/${f.name}` }}
                    </div>
                  </div>
                  <span class="pill" :class="f.status === 'missing' ? 'danger' : 'ok'">
                    {{ f.status === 'missing' ? '路径失效' : f.size }}
                  </span>
                </div>
              </template>
              <div v-else style="font-size: 12px; color: var(--text-muted)">
                尚未绑定本地文件或事项目录
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 4: Worklogs / Hours -->
        <template v-else-if="store.inspector.tab === 'time'">
          <div class="section-block">
            <div class="section-block-title">
              <span>
                本事项已登记工时 (总计 {{ itemTotalHours.toFixed(1) }}h / {{ store.hoursToManDays(itemTotalHours).toFixed(2) }}人天 · 按 {{ store.hoursPerDay }}h/人天)
              </span>
            </div>
            <div class="source-chip-list">
              <template v-if="itemWorklogs.length > 0">
                <div v-for="wl in itemWorklogs" :key="wl.id" class="source-row">
                  <div style="min-width: 0">
                    <strong>{{ wl.date }}</strong> · {{ store.getPerson(wl.personId).name.split(' ')[0] }}：{{ wl.note }}
                  </div>
                  <span
                    class="mono pill"
                    :class="wl.hours !== null ? 'ok' : 'warn'"
                    style="flex-shrink: 0"
                  >
                    {{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时' }}
                  </span>
                </div>
              </template>
              <div v-else style="font-size: 12px; color: var(--text-muted)">
                暂无工时明细（可在全貌或推进页追加进展时顺带登记工时）
              </div>
            </div>
          </div>
        </template>
      </div>
    </template>

    <!-- ==================================================================
         2. PERSON INSPECTOR
         ================================================================== -->
    <template v-else-if="activePerson">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div style="display: flex; align-items: center; gap: 6px">
            <span class="pill accent pill-square">人员档案 · 全局共用</span>
            <span v-if="activePerson.external" class="pill warn pill-square">外部干系人</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭详情面板"
            aria-label="关闭详情面板"
            @click="store.closeInspector()"
          >
            ✕
          </button>
        </div>
        <h2 class="inspector-title">{{ activePerson.name }}</h2>
        <div style="font-size: 12px; color: var(--text-muted)">
          {{ activePerson.title }} · {{ activePerson.dept }} · 周产能 {{ activePerson.capacityHours }}h
        </div>
      </div>

      <div class="inspector-body">
        <div class="kv-grid">
          <div class="kv-item">
            <span class="kv-label">参与项目数</span>
            <span class="kv-val tabular">{{ personMemberships.length }} 个项目</span>
          </div>
          <div class="kv-item">
            <span class="kv-label">名下负责事项</span>
            <span class="kv-val tabular">{{ personOwnedItems.length }} 项</span>
          </div>
          <div class="kv-item">
            <span class="kv-label">本周已登记工时</span>
            <span class="kv-val tabular">
              {{ personWeekHours.toFixed(1) }}h ({{ store.hoursToManDays(personWeekHours).toFixed(2) }}人天)
              <span
                v-if="personTotalHours > personWeekHours"
                style="font-size: 11px; font-weight: 400; color: var(--text-muted); margin-left: 4px"
              >
                · 累计 {{ personTotalHours.toFixed(1) }}h
              </span>
            </span>
          </div>
          <div class="kv-item">
            <span class="kv-label">专长标签</span>
            <span class="kv-val">{{ activePerson.tags.join(' / ') || '无' }}</span>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>跨项目参与关系与职责 ({{ personMemberships.length }})</span>
          </div>
          <div class="source-chip-list">
            <template v-if="personMemberships.length > 0">
              <div
                v-for="m in personMemberships"
                :key="m.project.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInNewTab('items', m.project.id)"
              >
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  <strong>{{ m.project.name }}</strong>
                  <span style="color: var(--text-muted); margin-left: 6px; font-size: 11px">
                    自 {{ m.since }}
                  </span>
                </span>
                <span class="pill slate pill-square">{{ m.role }}</span>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂未关联到任何项目</div>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>当前名下负责事项 ({{ personOwnedItems.length }})</span>
          </div>
          <div class="source-chip-list">
            <template v-if="personOwnedItems.length > 0">
              <div
                v-for="w in personOwnedItems"
                :key="w.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInspector('item', w.id)"
              >
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ w.id }} · {{ w.title }}
                </span>
                <span class="pill" :class="pillTone(store.getStatusMeta(w.status).tone)">
                  {{ w.status }}
                </span>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂无名下负责事项</div>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>近期工时记录 ({{ personWorklogs.length }})</span>
            <span class="tabular" style="color: var(--accent)">
              本周 {{ personWeekHours.toFixed(1) }}h
              <span
                v-if="personTotalHours > personWeekHours"
                style="color: var(--text-muted); font-weight: 400"
              >
                / 累计 {{ personTotalHours.toFixed(1) }}h
              </span>
            </span>
          </div>
          <div class="source-chip-list">
            <template v-if="personWorklogs.length > 0">
              <div v-for="log in personWorklogs" :key="log.id" class="source-row">
                <div style="min-width: 0; display: flex; align-items: center; gap: 6px; flex: 1">
                  <span
                    class="pill pill-square"
                    :class="isCurrentWeekWorklog(log.date) ? 'accent' : 'slate'"
                    style="flex-shrink: 0"
                  >
                    {{ isCurrentWeekWorklog(log.date) ? '本周' : '历史' }}
                  </span>
                  <div style="min-width: 0">
                    <strong>{{ log.date }}</strong> · {{ log.projectId ? (store.getProject(log.projectId)?.name || log.projectId) : '日常跨项目协调' }}：{{ log.note }}
                  </div>
                </div>
                <span
                  class="mono pill"
                  :class="log.hours === null ? 'warn' : isCurrentWeekWorklog(log.date) ? 'ok' : 'slate'"
                  style="flex-shrink: 0"
                >
                  {{ log.hours !== null ? `${log.hours.toFixed(1)}h` : '待补工时' }}
                </span>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂无工时记录</div>
          </div>
        </div>
      </div>
    </template>

    <!-- ==================================================================
         3. FILE QUICKLOOK INSPECTOR
         ================================================================== -->
    <template v-else-if="activeFile">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <span class="mono" style="font-size: 11.5px; color: var(--text-muted)">
              {{ activeFile.id }}
            </span>
            <span class="pill" :class="activeFile.status === 'ok' ? 'ok' : 'danger'">
              {{ activeFile.status === 'ok' ? '本地映射正常' : '路径失联' }}
            </span>
            <span v-if="activeFile.acceptanceCode" class="pill violet pill-square">
              验收 #{{ activeFile.acceptanceCode }}
            </span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭详情面板"
            aria-label="关闭详情面板"
            @click="store.closeInspector()"
          >
            ✕
          </button>
        </div>

        <h2 class="inspector-title" style="word-break: break-all">{{ activeFile.name }}</h2>
        <div style="font-size: 12px; color: var(--text-muted)" class="tabular">
          {{ activeFile.folder }} · {{ activeFile.ext.toUpperCase() }} · {{ activeFile.size }} · {{ activeFile.updatedAt }}
        </div>
      </div>

      <div class="inspector-body">
        <!-- QuickLook Preview -->
        <div class="section-block">
          <div class="section-block-title">
            <span>QuickLook 摘要预览</span>
            <span class="mono" style="font-size: 10.5px; color: var(--text-muted)">
              {{ activeFile.folder }}
            </span>
          </div>
          <div style="font-size: 12.5px; line-height: 1.55; color: var(--text-primary)">
            {{ activeFile.preview }}
          </div>
        </div>

        <!-- Missing Link Repair Alert -->
        <div
          v-if="activeFile.status === 'missing'"
          style="
            padding: 10px 12px;
            border-radius: var(--radius-md);
            background: var(--danger-soft);
            border: 1px solid rgba(220, 38, 38, 0.25);
            display: flex;
            flex-direction: column;
            gap: 8px;
          "
        >
          <div style="font-size: 12px; color: var(--danger)">
            <div style="font-weight: 650">⚠ 检测到原本地路径已移动或重命名</div>
            <div
              v-if="activeFile.detectedCandidate"
              class="mono"
              style="margin-top: 4px; font-size: 11px; word-break: break-all"
            >
              候选新路径：{{ activeFile.detectedCandidate }}
            </div>
          </div>
          <div>
            <button
              type="button"
              class="btn-primary"
              style="height: 26px; font-size: 11.5px"
              @click="store.relinkFile(activeFile.id)"
            >
              一键修复路径映射（保留全部事项引用）
            </button>
          </div>
        </div>

        <!-- Physical Disk Path + Electron Open/Reveal -->
        <div class="section-block">
          <div class="section-block-title">
            <span>物理磁盘路径（原件不复制入库）</span>
          </div>
          <div
            class="mono"
            style="
              padding: 7px 9px;
              border-radius: var(--radius-sm);
              background: var(--bg-code);
              font-size: 11px;
              word-break: break-all;
            "
          >
            {{
              activeFile.absolutePath ||
              activeFile.expectedPath ||
              `${store.getProject(activeFile.projectId)?.rootPath ?? ''}/${activeFile.folder}/${activeFile.name}`
            }}
          </div>
          <div
            v-if="activeFile.absolutePath"
            style="display: flex; flex-wrap: wrap; gap: 7px; margin-top: 9px"
          >
            <button
              type="button"
              class="btn-primary"
              style="height: 27px; font-size: 11.5px"
              @click="openLocalPath(activeFile.absolutePath)"
            >
              用系统默认程序打开
            </button>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px"
              @click="revealLocalPath(activeFile.absolutePath)"
            >
              在访达 / 资源管理器中显示
            </button>
          </div>
        </div>

        <!-- Linked Work Items -->
        <div class="section-block">
          <div class="section-block-title">
            <span>关联业务事项 ({{ fileLinkedWorkItems.length }})</span>
          </div>
          <div class="source-chip-list">
            <template v-if="fileLinkedWorkItems.length > 0">
              <div
                v-for="w in fileLinkedWorkItems"
                :key="w.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInspector('item', w.id)"
              >
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ w.id }} · {{ w.title }}
                </span>
                <span class="pill" :class="pillTone(store.getStatusMeta(w.status).tone)">
                  {{ w.status }}
                </span>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂未关联到具体事项</div>
          </div>
        </div>
      </div>
    </template>
  </aside>
</template>
