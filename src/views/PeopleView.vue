<script setup lang="ts">
import { computed, ref } from 'vue';
import { Archive, Pencil, RotateCcw, UserPlus } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { isDateInWeek } from '@/utils/week';
import type { Person, Project, WorkItem } from '@/types/pmbook';

type PersonScopeFilter = 'all' | 'internal' | 'external';

const store = usePmBookStore();

const archiveTab = ref<'active' | 'archived'>('active');
const scopeFilter = ref<PersonScopeFilter>('all');
const searchQuery = ref('');
const showCreateCard = ref(false);

const newName = ref('');
const newTitle = ref('');
const newDept = ref('');
const newExternal = ref(false);
const newCapacityHours = ref(40);
const newTagsText = ref('');

const editingPerson = ref<Person | null>(null);
const editName = ref('');
const editTitle = ref('');
const editDept = ref('');
const editExternal = ref(false);
const editCapacityHours = ref<string | number>('40');
const editTagsText = ref('');

const selectedPersonId = computed(() =>
  store.inspector?.type === 'person' ? store.inspector.id : null
);

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
}

function getPersonStats(personId: string): {
  projects: Project[];
  items: WorkItem[];
  ownedCount: number;
  participantCount: number;
  assignmentCount: number;
  waitingItems: WorkItem[];
  hours: number;
  totalHours: number;
} {
  const today = store.currentDate;
  const projects = store.projects.filter((p) => p.members.some((m) => m.personId === personId));
  const activeItems = store.workItems.filter(isActiveItem);
  let ownedCount = 0;
  let participantCount = 0;
  let assignmentCount = 0;
  const items: WorkItem[] = [];
  const waitingItems: WorkItem[] = [];

  for (const w of activeItems) {
    const isOwner = w.ownerId === personId;
    const isParticipant = Boolean(w.participantIds?.includes(personId));
    const myAsgs = (w.assignments ?? []).filter((a) => a.personId === personId);
    const hasOpenAsg = myAsgs.some((a) => a.status !== '已完成');
    const isActionOwner = w.actions.some((a) => a.ownerId === personId && !a.done);

    if (isOwner) ownedCount += 1;
    else if (isParticipant) participantCount += 1;
    assignmentCount += myAsgs.filter((a) => a.status !== '已完成').length;

    // Deduplicate: same item counts once in total active items for this person
    if (isOwner || isParticipant || myAsgs.length > 0 || isActionOwner) {
      items.push(w);
      const hasBlockedAsg = myAsgs.some((a) => a.status === '已阻塞');
      if (w.status === '待反馈' || w.status === '已阻塞' || (hasOpenAsg && hasBlockedAsg)) {
        waitingItems.push(w);
      }
    }
  }

  const personLogs = store.worklogs.filter((wl) => wl.personId === personId);
  const hours = personLogs
    .filter((wl) => isDateInWeek(wl.date, today))
    .reduce((sum, wl) => sum + (wl.hours ?? 0), 0);
  const totalHours = personLogs.reduce((sum, wl) => sum + (wl.hours ?? 0), 0);
  return { projects, items, ownedCount, participantCount, assignmentCount, waitingItems, hours, totalHours };
}

function getMemberRole(project: Project, personId: string): string {
  return project.members.find((m) => m.personId === personId)?.role ?? '';
}

const basePeople = computed(() =>
  archiveTab.value === 'active' ? store.activePeople : store.archivedPeople
);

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
}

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
    tags,
  });

  resetForm();
  showCreateCard.value = false;
}

function handleArchivePerson(person: Person): void {
  if (person.id === 'U-ME') return;
  store.openConfirmDialog({
    title: `停用/归档成员「${person.name}」`,
    message:
      '停用归档后，该成员不再出现在常规活跃成员名单中；但其全部历史工时、已关联事项与项目协作记录仍保持完整可读，并可在工作记录与周月报中继续按成员筛选，随时可恢复启用。',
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

function openEditModal(person: Person): void {
  editingPerson.value = person;
  editName.value = person.name;
  editTitle.value = person.title;
  editDept.value = person.dept;
  editExternal.value = Boolean(person.external);
  editCapacityHours.value = String(person.capacityHours ?? 40);
  editTagsText.value = (person.tags ?? []).join(', ');
}

function closeEditModal(): void {
  editingPerson.value = null;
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
    tags,
  });
  closeEditModal();
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">全局共享人员资源池</h1>
          <span class="pill accent tabular">
            活跃 {{ store.activePeople.length }} 人 · 已停用 {{ store.archivedPeople.length }} 人（跨 {{ store.projects.length }} 个项目共用）
          </span>
        </div>
        <p class="view-subtitle">
          人员池全局共用、不等同于登录账号；一个人同时支撑多个项目时，点开即看他在各项目的分工、在手事项与工时投入，支持非破坏式停用归档与恢复。
        </p>
      </div>
      <div class="view-toolbar">
        <div class="seg-group" role="tablist" aria-label="成员启用状态切换">
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: archiveTab === 'active' }"
            @click="archiveTab = 'active'"
          >
            活跃成员 ({{ store.activePeople.length }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: archiveTab === 'archived' }"
            @click="archiveTab = 'archived'"
          >
            已停用/归档 ({{ store.archivedPeople.length }})
          </button>
        </div>
        <div class="seg-group">
          <button
            type="button"
            class="seg-btn"
            :class="{ active: scopeFilter === 'all' }"
            @click="scopeFilter = 'all'"
          >
            全部
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ active: scopeFilter === 'internal' }"
            @click="scopeFilter = 'internal'"
          >
            内部团队
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ active: scopeFilter === 'external' }"
            @click="scopeFilter = 'external'"
          >
            甲方/外部
          </button>
        </div>
        <input
          v-model="searchQuery"
          type="text"
          class="mini-input"
          style="width: 170px"
          placeholder="搜索姓名 / 岗位 / 部门..."
        />
        <button type="button" class="btn-primary" @click="showCreateCard = !showCreateCard">
          <UserPlus v-if="!showCreateCard" :size="13" />
          <span>{{ showCreateCard ? '收起表单' : '添加成员' }}</span>
        </button>
      </div>
    </div>

    <!-- Inline Create Person Card -->
    <form v-if="showCreateCard" class="panel-card" @submit.prevent="submitNewPerson">
      <div class="panel-head">
        <div class="panel-title">
          <span>录入新成员至共享人员池</span>
          <span class="pill slate">Person ≠ Login User</span>
        </div>
        <div style="display: flex; align-items: center; gap: 8px">
          <span style="font-size: 11.5px; color: var(--text-secondary)">甲方 / 外部联系人</span>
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

      <div class="panel-body padded">
        <div class="form-grid-2" style="margin-bottom: 10px">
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

        <div class="field-group" style="margin-bottom: 12px">
          <label class="field-label" for="personTagsInput">擅长标签（空格或逗号分隔）</label>
          <input
            id="personTagsInput"
            v-model="newTagsText"
            type="text"
            class="field-input"
            placeholder="例如：信创适配, 需求分析, 验收签字"
          />
        </div>

        <div style="display: flex; justify-content: flex-end; align-items: center; gap: 8px">
          <button
            type="button"
            class="btn-ghost"
            @click="
              resetForm();
              showCreateCard = false;
            "
          >
            取消
          </button>
          <button type="submit" class="btn-primary">确认添加到人员池</button>
        </div>
      </div>
    </form>

    <!-- Shared People Dense Table -->
    <div class="panel-card">
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>姓名与岗位</th>
              <th>所属部门 / 属性</th>
              <th>参与项目数及角色摘要</th>
              <th>活跃事项（负责 / 参与 / 分工）</th>
              <th>卡点/待反馈</th>
              <th>本周工时（按 {{ store.hoursPerDay }}h/人天）</th>
              <th style="min-width: 108px; text-align: right; white-space: nowrap">操作</th>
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
                  <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                    <span style="font-weight: 650">{{ person.name }}</span>
                    <span v-if="person.archived" class="pill slate">
                      (已停用){{ person.archivedAt ? ` · ${person.archivedAt}` : '' }}
                    </span>
                  </div>
                  <div style="font-size: 11px; color: var(--text-muted)">{{ person.title }}</div>
                </td>
                <td>
                  <span>{{ person.dept }}</span>
                  <span
                    v-if="person.external"
                    class="pill violet pill-square"
                    style="margin-left: 4px"
                  >
                    甲方/外部
                  </span>
                </td>
                <td>
                  <div style="display: flex; align-items: center; gap: 4px; flex-wrap: wrap">
                    <strong class="tabular">{{ getPersonStats(person.id).projects.length }} 个</strong>
                    <span
                      v-for="p in getPersonStats(person.id).projects.slice(0, 3)"
                      :key="p.id"
                      class="pill slate pill-square"
                    >
                      {{ p.name.slice(0, 6) }} ({{ getMemberRole(p, person.id) }})
                    </span>
                  </div>
                </td>
                <td class="tabular">
                  <div style="font-weight: 600">{{ getPersonStats(person.id).items.length }} 项</div>
                  <div
                    v-if="getPersonStats(person.id).items.length > 0 || getPersonStats(person.id).assignmentCount > 0"
                    style="font-size: 10.5px; color: var(--text-muted)"
                  >
                    负责 {{ getPersonStats(person.id).ownedCount }} · 参与 {{ getPersonStats(person.id).participantCount }} · 分工 {{ getPersonStats(person.id).assignmentCount }}
                  </div>
                </td>
                <td class="tabular">
                  <span v-if="getPersonStats(person.id).waitingItems.length" class="pill warn">
                    {{ getPersonStats(person.id).waitingItems.length }}
                  </span>
                  <template v-else>0</template>
                </td>
                <td class="mono tabular">
                  <div>
                    {{ getPersonStats(person.id).hours.toFixed(1) }}h
                    <span style="color: var(--text-muted); font-size: 10.5px">
                      ({{ store.hoursToManDays(getPersonStats(person.id).hours).toFixed(1) }}天)
                    </span>
                  </div>
                  <div
                    v-if="getPersonStats(person.id).totalHours > getPersonStats(person.id).hours"
                    style="color: var(--text-muted); font-size: 10.5px"
                  >
                    累计 {{ getPersonStats(person.id).totalHours.toFixed(1) }}h ({{ store.hoursToManDays(getPersonStats(person.id).totalHours).toFixed(1) }}天)
                  </div>
                </td>
                <td style="white-space: nowrap; text-align: right" @click.stop>
                  <div style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px">
                    <span v-if="person.id === 'U-ME'" class="pill accent">本人</span>
                    <button
                      type="button"
                      class="btn-secondary"
                      style="height: 24px; font-size: 11px; padding: 0 8px"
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
                      class="btn-secondary"
                      style="height: 24px; font-size: 11px; padding: 0 8px; color: var(--warn)"
                      title="停用/归档该成员（历史工时与事项记录完整保留）"
                      @click="handleArchivePerson(person)"
                    >
                      <Archive :size="12" />
                      <span>停用/归档</span>
                    </button>
                    <button
                      v-else-if="person.id !== 'U-ME' && person.archived"
                      type="button"
                      class="btn-secondary"
                      style="height: 24px; font-size: 11px; padding: 0 8px; color: var(--ok)"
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
              <td colspan="7" style="text-align: center; padding: 28px; color: var(--text-muted)">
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
      @click.self="closeEditModal"
    >
      <form class="action-modal-card" @submit.prevent="submitEditPerson">
        <div
          style="
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 12px;
            padding-bottom: 10px;
            border-bottom: 1px solid var(--border-hairline);
          "
        >
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
            <strong style="font-size: 14px">编辑成员档案</strong>
            <span class="pill slate mono">{{ editingPerson.id }}</span>
            <span v-if="editingPerson.id === 'U-ME'" class="pill accent">本人</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭"
            aria-label="关闭编辑弹窗"
            @click="closeEditModal"
          >
            ✕
          </button>
        </div>

        <div class="form-grid-2" style="margin-bottom: 10px">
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

        <div
          style="
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 8px 10px;
            margin-bottom: 10px;
            border-radius: var(--radius-sm);
            background: var(--bg-surface-2);
            border: 1px solid var(--border-hairline);
          "
        >
          <div>
            <div style="font-size: 12px; font-weight: 600">甲方 / 外部协作者</div>
            <div style="font-size: 11px; color: var(--text-muted)">
              开启后标记为外部干系人，不纳入内部标准产能工时核算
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

        <div class="field-group" style="margin-bottom: 14px">
          <label class="field-label" for="editPersonTagsInput">擅长标签（空格或逗号分隔）</label>
          <input
            id="editPersonTagsInput"
            v-model="editTagsText"
            type="text"
            class="field-input"
            placeholder="例如：信创适配, 需求分析, 验收签字"
          />
        </div>

        <div style="display: flex; justify-content: flex-end; align-items: center; gap: 8px">
          <button type="button" class="btn-ghost" @click="closeEditModal">取消</button>
          <button type="submit" class="btn-primary">保存修改</button>
        </div>
      </form>
    </div>
  </div>
</template>
