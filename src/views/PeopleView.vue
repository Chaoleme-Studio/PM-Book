<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Archive, Pencil, RotateCcw, UserPlus } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { isDateInWeek } from '@/utils/week';
import { isPlannedWorklog } from '@/utils/itemActivity';
import { isActiveWorkItem } from '@/utils/workItemDisplay';
import { clearFormDraft, guardDirtyFormClose, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import type { Person, WorkItem } from '@/types/pmbook';

type PersonScopeFilter = 'internal' | 'external' | 'all';

interface NewPersonDraft {
  name: string;
  title: string;
  dept: string;
  external: boolean;
  capacityHours: number;
  tagsText: string;
  phone?: string;
  email?: string;
  company?: string;
  notes?: string;
}

interface EditPersonDraft {
  name: string;
  title: string;
  dept: string;
  external: boolean;
  capacityHours: string;
  tagsText: string;
  phone?: string;
  email?: string;
  company?: string;
  notes?: string;
}

interface PersonSummaryStats {
  items: WorkItem[];
  reqCount: number;
  taskCount: number;
  pendingMentions: number;
  hours: number;
}

const NEW_PERSON_DRAFT_KEY = 'new-person';
const editPersonDraftKey = (personId: string): string => `edit-person:${personId}`;

const store = usePmBookStore();

const archiveTab = ref<'active' | 'archived'>('active');
const scopeFilter = ref<PersonScopeFilter>('internal');
const searchQuery = ref('');
const showCreateCard = ref(false);

const newName = ref('');
const newTitle = ref('');
const newDept = ref('');
const newExternal = ref(false);
const newCapacityHours = ref(40);
const newTagsText = ref('');
const newPhone = ref('');
const newEmail = ref('');
const newCompany = ref('');
const newNotes = ref('');

const editingPerson = ref<Person | null>(null);
const editName = ref('');
const editTitle = ref('');
const editDept = ref('');
const editExternal = ref(false);
const editCapacityHours = ref<string>('40');
const editTagsText = ref('');
const editPhone = ref('');
const editEmail = ref('');
const editCompany = ref('');
const editNotes = ref('');

const selectedPersonId = computed(() =>
  store.inspector?.type === 'person' ? store.inspector.id : null
);

function isActiveItem(w: WorkItem): boolean {
  return isActiveWorkItem(w, store.currentDate);
}

const personStatsMap = computed<Map<string, PersonSummaryStats>>(() => {
  const today = store.currentDate;
  const activeItems = store.workItems.filter(isActiveItem);
  const pendingByPerson = new Map<string, number>();
  for (const todo of store.mentionTodos) {
    if (todo.status === 'pending') {
      pendingByPerson.set(todo.personId, (pendingByPerson.get(todo.personId) ?? 0) + 1);
    }
  }

  const weekHoursByPerson = new Map<string, number>();
  for (const wl of store.worklogs) {
    if (isPlannedWorklog(wl)) continue;
    if (isDateInWeek(wl.date, today)) {
      weekHoursByPerson.set(wl.personId, (weekHoursByPerson.get(wl.personId) ?? 0) + (wl.hours ?? 0));
    }
  }

  const map = new Map<string, PersonSummaryStats>();
  for (const p of store.people) {
    const items: WorkItem[] = [];
    let reqCount = 0;
    let taskCount = 0;

    for (const w of activeItems) {
      const involved =
        w.ownerId === p.id ||
        Boolean(w.participantIds?.includes(p.id)) ||
        Boolean(w.assignments?.some((a) => a.personId === p.id && a.status !== '已完成')) ||
        w.actions.some((a) => a.ownerId === p.id && !a.done);

      if (involved) {
        items.push(w);
        if (w.type === '需求') reqCount += 1;
        else taskCount += 1;
      }
    }

    map.set(p.id, {
      items,
      reqCount,
      taskCount,
      pendingMentions: pendingByPerson.get(p.id) ?? 0,
      hours: weekHoursByPerson.get(p.id) ?? 0,
    });
  }
  return map;
});

function getStats(personId: string): PersonSummaryStats {
  return (
    personStatsMap.value.get(personId) ?? {
      items: [],
      reqCount: 0,
      taskCount: 0,
      pendingMentions: 0,
      hours: 0,
    }
  );
}

const basePeople = computed(() =>
  (archiveTab.value === 'active' ? store.activePeople : store.archivedPeople).filter((person) => !person.temporary)
);

const internalCount = computed(() => basePeople.value.filter((p) => !p.external).length);
const externalCount = computed(() => basePeople.value.filter((p) => p.external).length);

const filteredPeople = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return basePeople.value.filter((p) => {
    if (scopeFilter.value === 'internal' && p.external) return false;
    if (scopeFilter.value === 'external' && !p.external) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.title.toLowerCase().includes(q) ||
      p.dept.toLowerCase().includes(q) ||
      (p.phone ?? '').toLowerCase().includes(q) ||
      (p.email ?? '').toLowerCase().includes(q) ||
      (p.company ?? '').toLowerCase().includes(q) ||
      p.tags.some((t) => t.toLowerCase().includes(q))
    );
  });
});

function resetForm(): void {
  newName.value = '';
  newTitle.value = '';
  newDept.value = '';
  newExternal.value = false;
  newCapacityHours.value = 40;
  newTagsText.value = '';
  newPhone.value = '';
  newEmail.value = '';
  newCompany.value = '';
  newNotes.value = '';
}

const isCreateDirty = computed<boolean>(() =>
  Boolean(
    newName.value.trim() ||
      newTitle.value.trim() ||
      newDept.value.trim() ||
      newExternal.value ||
      newCapacityHours.value !== 40 ||
      newTagsText.value.trim() || newPhone.value.trim() || newEmail.value.trim() ||
      newCompany.value.trim() || newNotes.value.trim()
  )
);

function openCreateCard(): void {
  const draft = loadFormDraft<NewPersonDraft>(NEW_PERSON_DRAFT_KEY);
  if (draft) {
    newName.value = draft.name ?? '';
    newTitle.value = draft.title ?? '';
    newDept.value = draft.dept ?? '';
    newExternal.value = Boolean(draft.external);
    newCapacityHours.value = typeof draft.capacityHours === 'number' ? draft.capacityHours : 40;
    newTagsText.value = draft.tagsText ?? '';
    newPhone.value = draft.phone ?? '';
    newEmail.value = draft.email ?? '';
    newCompany.value = draft.company ?? '';
    newNotes.value = draft.notes ?? '';
  } else {
    resetForm();
  }
  showCreateCard.value = true;
}

function requestCloseCreateCard(): void {
  guardDirtyFormClose({
    isDirty: isCreateDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      showCreateCard.value = false;
    },
  });
}

function toggleCreateCard(): void {
  if (showCreateCard.value) {
    requestCloseCreateCard();
  } else {
    openCreateCard();
  }
}

watch(
  [showCreateCard, newName, newTitle, newDept, newExternal, newCapacityHours, newTagsText, newPhone, newEmail, newCompany, newNotes],
  ([open]) => {
    if (!open) return;
    if (isCreateDirty.value) {
      saveFormDraft<NewPersonDraft>(NEW_PERSON_DRAFT_KEY, {
        name: newName.value,
        title: newTitle.value,
        dept: newDept.value,
        external: newExternal.value,
        capacityHours: newCapacityHours.value,
        tagsText: newTagsText.value,
        phone: newPhone.value, email: newEmail.value, company: newCompany.value, notes: newNotes.value,
      });
    } else {
      clearFormDraft(NEW_PERSON_DRAFT_KEY);
    }
  }
);

function submitNewPerson(): void {
  const name = newName.value.trim();
  if (!name) return;
  const tags = newTagsText.value
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  store.createPerson({
    name,
    title: newTitle.value,
    dept: newDept.value,
    external: newExternal.value,
    capacityHours: newExternal.value ? 0 : newCapacityHours.value,
    phone: newPhone.value, email: newEmail.value, company: newCompany.value, notes: newNotes.value,
    tags,
  });

  clearFormDraft(NEW_PERSON_DRAFT_KEY);
  resetForm();
  showCreateCard.value = false;
}

function handleArchivePerson(person: Person): void {
  if (person.id === 'U-ME') return;
  store.openConfirmDialog({
    title: `停用/归档成员「${person.name}」`,
    message:
      '停用归档后，该成员不再出现在常规活跃成员名单与默认日历中；但其全部历史工时、已关联事项与项目协作记录仍保持完整可读，随时可恢复启用。',
    confirmText: '确认停用/归档',
    danger: false,
    onConfirm: () => {
      store.archivePerson(person.id);
    },
  });
}

function handleRestorePerson(personId: string): void {
  store.restorePerson(personId);
}

const isEditDirty = computed<boolean>(() => {
  const target = editingPerson.value;
  if (!target) return false;
  return (
    editName.value !== target.name ||
    editTitle.value !== target.title ||
    editDept.value !== target.dept ||
    editExternal.value !== Boolean(target.external) ||
    String(editCapacityHours.value ?? '') !== String(target.capacityHours ?? 40) ||
    editTagsText.value !== (target.tags ?? []).join(', ') ||
    editPhone.value !== (target.phone ?? '') || editEmail.value !== (target.email ?? '') ||
    editCompany.value !== (target.company ?? '') || editNotes.value !== (target.notes ?? '')
  );
});

function openEditModal(person: Person): void {
  editingPerson.value = person;
  const draft = loadFormDraft<EditPersonDraft>(editPersonDraftKey(person.id));
  if (draft) {
    editName.value = draft.name ?? person.name;
    editTitle.value = draft.title ?? person.title;
    editDept.value = draft.dept ?? person.dept;
    editExternal.value = Boolean(draft.external);
    editCapacityHours.value = String(draft.capacityHours ?? person.capacityHours ?? 40);
    editTagsText.value = draft.tagsText ?? (person.tags ?? []).join(', ');
    editPhone.value = draft.phone ?? person.phone ?? '';
    editEmail.value = draft.email ?? person.email ?? '';
    editCompany.value = draft.company ?? person.company ?? '';
    editNotes.value = draft.notes ?? person.notes ?? '';
  } else {
    editName.value = person.name;
    editTitle.value = person.title;
    editDept.value = person.dept;
    editExternal.value = Boolean(person.external);
    editCapacityHours.value = String(person.capacityHours ?? 40);
    editTagsText.value = (person.tags ?? []).join(', ');
    editPhone.value = person.phone ?? '';
    editEmail.value = person.email ?? '';
    editCompany.value = person.company ?? '';
    editNotes.value = person.notes ?? '';
  }
}

watch(
  [editingPerson, editName, editTitle, editDept, editExternal, editCapacityHours, editTagsText, editPhone, editEmail, editCompany, editNotes],
  ([target]) => {
    if (!target) return;
    const key = editPersonDraftKey(target.id);
    if (isEditDirty.value) {
      saveFormDraft<EditPersonDraft>(key, {
        name: editName.value,
        title: editTitle.value,
        dept: editDept.value,
        external: editExternal.value,
        capacityHours: String(editCapacityHours.value ?? ''),
        tagsText: editTagsText.value,
        phone: editPhone.value, email: editEmail.value, company: editCompany.value, notes: editNotes.value,
      });
    } else {
      clearFormDraft(key);
    }
  }
);

function requestCloseEditModal(): void {
  guardDirtyFormClose({
    isDirty: isEditDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      editingPerson.value = null;
    },
  });
}

function submitEditPerson(): void {
  const target = editingPerson.value;
  if (!target) return;
  const name = editName.value.trim();
  if (!name) {
    store.pushToast('成员姓名不能为空', 'warn');
    return;
  }
  const rawCap = String(editCapacityHours.value ?? '').trim();
  const parsedCap = rawCap === '' ? 0 : Number(rawCap);
  if (!editExternal.value && (!Number.isFinite(parsedCap) || parsedCap < 0)) {
    store.pushToast('周标准工时容量请填写不小于 0 的数字', 'warn');
    return;
  }
  const tags = editTagsText.value
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  store.updatePerson(target.id, {
    name,
    title: editTitle.value.trim(),
    dept: editDept.value.trim(),
    external: editExternal.value,
    capacityHours: editExternal.value ? 0 : parsedCap,
    phone: editPhone.value, email: editEmail.value, company: editCompany.value, notes: editNotes.value,
    tags,
  });
  clearFormDraft(editPersonDraftKey(target.id));
  editingPerson.value = null;
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">全局共享人员资源池</h1>
          <span class="pill accent tabular">
            内部 {{ store.internalActivePeople.length }} 人 · 活跃总计 {{ store.activePeople.filter((p) => !p.temporary).length }} 人 · 已停用 {{ store.archivedPeople.filter((p) => !p.temporary).length }} 人
          </span>
        </div>
        <p class="view-subtitle">
          外部/客户人员默认隐藏，但在人员提及、会议与协作中仍可引用；点击成员可查看联系信息与工作明细。
        </p>
      </div>
      <div class="view-toolbar">
        <button type="button" class="btn-primary" @click="toggleCreateCard">
          <UserPlus v-if="!showCreateCard" :size="13" />
          <span>{{ showCreateCard ? '收起表单' : '添加成员' }}</span>
        </button>
      </div>
    </div>

    <div class="view-filter-bar">
      <div class="filter-group filter-group-grow">
        <div class="seg-group" role="tablist" aria-label="成员范围筛选">
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: scopeFilter === 'internal' }"
            @click="scopeFilter = 'internal'"
          >
            内部成员 ({{ internalCount }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: scopeFilter === 'external' }"
            @click="scopeFilter = 'external'"
          >
            外部/客户 ({{ externalCount }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: scopeFilter === 'all' }"
            @click="scopeFilter = 'all'"
          >
            全部 ({{ basePeople.length }})
          </button>
        </div>
        <div class="seg-group" role="tablist" aria-label="成员启用状态切换">
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: archiveTab === 'active' }"
            @click="archiveTab = 'active'"
          >
            活跃 ({{ store.activePeople.filter((p) => !p.temporary).length }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: archiveTab === 'archived' }"
            @click="archiveTab = 'archived'"
          >
            已停用 ({{ store.archivedPeople.filter((p) => !p.temporary).length }})
          </button>
        </div>
        <input
          v-model="searchQuery"
          type="text"
          class="mini-input filter-search-input"
          placeholder="搜索姓名 / 岗位 / 部门..."
        />
      </div>
    </div>

    <!-- Inline Create Person Card -->
    <form v-if="showCreateCard" class="panel-card" @submit.prevent="submitNewPerson">
      <div class="panel-head">
        <div class="panel-title">
          <span>录入新成员至共享人员池</span>
          <span class="pill slate">支持内部成员与外部客户联系人</span>
        </div>
        <div class="switch-row-inline">
          <span class="switch-label-sm">外部 / 客户人员</span>
          <button
            type="button"
            role="switch"
            class="pm-switch"
            :aria-checked="newExternal ? 'true' : 'false'"
            aria-label="是否为外部联系人"
            @click="newExternal = !newExternal"
          >
            <span class="pm-switch-thumb" />
          </button>
        </div>
      </div>

      <div class="panel-body padded create-card-body">
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="personNameInput">姓名 *</label>
            <input
              id="personNameInput"
              v-model="newName"
              type="text"
              class="field-input"
              placeholder="例如：张工 / 刘处长（甲方）"
              required
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="personTitleInput">岗位 / 角色</label>
            <input
              id="personTitleInput"
              v-model="newTitle"
              type="text"
              class="field-input"
              placeholder="例如：后端架构师 / 业务负责人"
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="personDeptInput">所属部门 / 单位</label>
            <input
              id="personDeptInput"
              v-model="newDept"
              type="text"
              class="field-input"
              placeholder="例如：平台研发部 / 甲方运营处"
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="personCapSelect">周标准工时容量</label>
            <select
              id="personCapSelect"
              v-model.number="newCapacityHours"
              class="field-select"
              :disabled="newExternal"
            >
              <option :value="40">40 小时 / 周（全职 5 人天）</option>
              <option :value="32">32 小时 / 周（4 人天）</option>
              <option :value="24">24 小时 / 周（兼职 3 人天）</option>
              <option :value="16">16 小时 / 周（2 人天）</option>
              <option :value="0">0 小时（仅对接/审批，不计工时）</option>
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group"><label class="field-label" for="personPhone">电话（可选）</label><input id="personPhone" v-model="newPhone" type="tel" class="field-input" /></div>
          <div class="field-group"><label class="field-label" for="personEmail">邮箱（可选）</label><input id="personEmail" v-model="newEmail" type="text" class="field-input" /></div>
          <div class="field-group"><label class="field-label" for="personCompany">单位（可选）</label><input id="personCompany" v-model="newCompany" type="text" class="field-input" /></div>
          <div class="field-group"><label class="field-label" for="personNotes">备注（可选）</label><input id="personNotes" v-model="newNotes" type="text" class="field-input" /></div>
        </div>
        <div class="field-group">
          <label class="field-label" for="personTagsInput">擅长标签（空格或逗号分隔）</label>
          <input
            id="personTagsInput"
            v-model="newTagsText"
            type="text"
            class="field-input"
            placeholder="例如：信创适配, 需求分析, 验收签字"
          />
        </div>

        <div class="form-footer-actions">
          <button type="button" class="btn-ghost" @click="requestCloseCreateCard">取消</button>
          <button type="submit" class="btn-primary">确认添加到人员池</button>
        </div>
      </div>
    </form>

    <!-- Simplified People Dense Table -->
    <div class="panel-card">
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>姓名</th>
              <th>岗位 / 部门</th>
              <th>当前活跃需求 / 任务</th>
              <th>待处理 @待办</th>
              <th>本周已登记工时（{{ store.hoursPerDay }}h/人天）</th>
              <th class="th-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredPeople.length">
              <tr
                v-for="person in filteredPeople"
                :key="person.id"
                :class="{ selected: selectedPersonId === person.id }"
                @click="store.openInspector('person', person.id)"
              >
                <td>
                  <div class="person-name-cell">
                    <span class="person-name-text">{{ person.name }}</span>
                    <span v-if="person.id === 'U-ME'" class="pill accent">本人</span>
                    <span v-if="person.external" class="pill violet pill-square">外部/客户</span>
                    <span v-if="person.archived" class="pill slate">
                      已停用{{ person.archivedAt ? ` · ${person.archivedAt}` : '' }}
                    </span>
                  </div>
                </td>
                <td>
                  <span class="person-title-text">{{ person.title || '—' }}</span>
                  <span v-if="person.dept" class="text-muted"> · {{ person.dept }}</span>
                </td>
                <td class="tabular">
                  <template v-if="getStats(person.id).items.length > 0">
                    <span class="items-total-text">{{ getStats(person.id).items.length }} 项</span>
                    <span class="items-breakdown-text">
                      需求 {{ getStats(person.id).reqCount }} · 任务 {{ getStats(person.id).taskCount }}
                    </span>
                  </template>
                  <span v-else class="text-muted">0 项</span>
                </td>
                <td class="tabular">
                  <span v-if="getStats(person.id).pendingMentions > 0" class="pill warn">
                    {{ getStats(person.id).pendingMentions }} 条待处理
                  </span>
                  <span v-else class="text-muted">0</span>
                </td>
                <td class="mono tabular">
                  <span>{{ getStats(person.id).hours.toFixed(1) }}h</span>
                  <span class="hours-days-sub">
                    ({{ store.hoursToManDays(getStats(person.id).hours).toFixed(1) }}天)
                  </span>
                </td>
                <td class="td-actions" @click.stop>
                  <div class="person-row-actions">
                    <button
                      type="button"
                      class="btn-secondary btn-row-compact"
                      :title="`编辑成员「${person.name}」`"
                      :aria-label="`编辑成员 ${person.name}`"
                      @click="openEditModal(person)"
                    >
                      <Pencil :size="12" />
                      <span>编辑</span>
                    </button>
                    <button
                      v-if="person.id !== 'U-ME' && !person.archived"
                      type="button"
                      class="btn-secondary btn-row-compact btn-warn-text"
                      title="停用/归档该成员（历史工时与事项记录完整保留）"
                      @click="handleArchivePerson(person)"
                    >
                      <Archive :size="12" />
                      <span>停用/归档</span>
                    </button>
                    <button
                      v-else-if="person.id !== 'U-ME' && person.archived"
                      type="button"
                      class="btn-secondary btn-row-compact btn-ok-text"
                      title="恢复该成员为活跃状态"
                      @click="handleRestorePerson(person.id)"
                    >
                      <RotateCcw :size="12" />
                      <span>恢复启用</span>
                    </button>
                  </div>
                </td>
              </tr>
            </template>
            <tr v-else>
              <td colspan="6" class="empty-table-cell">
                当前筛选条件下暂无人员记录
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Edit Member Modal -->
    <div
      v-if="editingPerson"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑成员信息"
      @keydown.esc.prevent.stop="requestCloseEditModal"
    >
      <form class="action-modal-card edit-person-modal" @submit.prevent="submitEditPerson">
        <div class="edit-modal-head">
          <div class="edit-modal-title-group">
            <strong class="edit-modal-title">编辑成员档案</strong>
            <span class="pill slate mono">{{ editingPerson.id }}</span>
            <span v-if="editingPerson.id === 'U-ME'" class="pill accent">本人</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭"
            aria-label="关闭编辑弹窗"
            @click="requestCloseEditModal"
          >
            ✕
          </button>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="editPersonNameInput">姓名 *</label>
            <input
              id="editPersonNameInput"
              v-model="editName"
              type="text"
              class="field-input"
              placeholder="输入姓名"
              required
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="editPersonTitleInput">岗位 / 角色</label>
            <input
              id="editPersonTitleInput"
              v-model="editTitle"
              type="text"
              class="field-input"
              placeholder="例如：项目经理 / 后端架构师"
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="editPersonDeptInput">所属部门 / 单位</label>
            <input
              id="editPersonDeptInput"
              v-model="editDept"
              type="text"
              class="field-input"
              placeholder="例如：平台研发部 / 甲方运营处"
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="editPersonCapInput">周标准工时容量 (小时)</label>
            <input
              id="editPersonCapInput"
              v-model="editCapacityHours"
              type="number"
              min="0"
              max="168"
              step="1"
              class="field-input tabular"
              placeholder="例如：40"
              :disabled="editExternal"
            />
          </div>
        </div>

        <div class="external-switch-card">
          <div>
            <div class="external-switch-title">外部 / 客户协作者</div>
            <div class="external-switch-desc">
              开启后在人员池默认隐藏，但在人员提及、会议与事项协作中仍可正常引用
            </div>
          </div>
          <button
            type="button"
            role="switch"
            class="pm-switch"
            :aria-checked="editExternal ? 'true' : 'false'"
            aria-label="是否为外部协作者"
            @click="editExternal = !editExternal"
          >
            <span class="pm-switch-thumb" />
          </button>
        </div>

        <div class="form-grid-2">
          <div class="field-group"><label class="field-label" for="editPersonPhone">电话（可选）</label><input id="editPersonPhone" v-model="editPhone" type="tel" class="field-input" /></div>
          <div class="field-group"><label class="field-label" for="editPersonEmail">邮箱（可选）</label><input id="editPersonEmail" v-model="editEmail" type="text" class="field-input" /></div>
          <div class="field-group"><label class="field-label" for="editPersonCompany">单位（可选）</label><input id="editPersonCompany" v-model="editCompany" type="text" class="field-input" /></div>
          <div class="field-group"><label class="field-label" for="editPersonNotes">备注（可选）</label><input id="editPersonNotes" v-model="editNotes" type="text" class="field-input" /></div>
        </div>
        <div class="field-group">
          <label class="field-label" for="editPersonTagsInput">擅长标签（空格或逗号分隔）</label>
          <input
            id="editPersonTagsInput"
            v-model="editTagsText"
            type="text"
            class="field-input"
            placeholder="例如：信创适配, 需求分析, 验收签字"
          />
        </div>

        <div class="form-footer-actions">
          <button type="button" class="btn-ghost" @click="requestCloseEditModal">取消</button>
          <button type="submit" class="btn-primary">保存修改</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.filter-group-grow {
  flex: 1 1 100%;
}

.filter-search-input {
  flex: 1 1 200px;
  max-width: 280px;
}

.switch-row-inline {
  display: flex;
  align-items: center;
  gap: 8px;
}

.switch-label-sm {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.create-card-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.form-footer-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.th-actions {
  min-width: 112px;
  text-align: right;
  white-space: nowrap;
}

.td-actions {
  white-space: nowrap;
  text-align: right;
}

.person-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.person-name-text {
  font-weight: 650;
}

.person-title-text {
  color: var(--text-primary);
}

.text-muted {
  color: var(--text-muted);
}

.items-total-text {
  font-weight: 600;
}

.items-breakdown-text {
  color: var(--text-muted);
  margin-left: 6px;
  font-size: 11.5px;
}

.hours-days-sub {
  color: var(--text-muted);
  margin-left: 4px;
}

.person-row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.btn-row-compact {
  height: 24px;
  font-size: 11px;
  padding: 0 8px;
}

.btn-warn-text {
  color: var(--warn);
}

.btn-ok-text {
  color: var(--ok);
}

.empty-table-cell {
  text-align: center;
  padding: 28px;
  color: var(--text-muted);
}

.edit-person-modal {
  width: min(560px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.edit-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-hairline);
}

.edit-modal-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.edit-modal-title {
  font-size: 14px;
}

.external-switch-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.external-switch-title {
  font-size: 12px;
  font-weight: 600;
}

.external-switch-desc {
  font-size: 11px;
  color: var(--text-muted);
}
</style>
