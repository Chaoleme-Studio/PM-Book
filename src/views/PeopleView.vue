<script setup lang="ts">
import { computed, ref } from 'vue';
import { todayStr, usePmBookStore } from '@/stores/pmbook';
import { isDateInWeek } from '@/utils/week';
import type { Project, WorkItem } from '@/types/pmbook';

type PersonScopeFilter = 'all' | 'internal' | 'external';

const store = usePmBookStore();

const scopeFilter = ref<PersonScopeFilter>('all');
const searchQuery = ref('');
const showCreateCard = ref(false);
const confirmDeleteId = ref<string | null>(null);

const newName = ref('');
const newTitle = ref('');
const newDept = ref('');
const newExternal = ref(false);
const newCapacityHours = ref(40);
const newTagsText = ref('');

const selectedPersonId = computed(() =>
  store.inspector?.type === 'person' ? store.inspector.id : null
);

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
}

function getPersonStats(personId: string): {
  projects: Project[];
  items: WorkItem[];
  waitingItems: WorkItem[];
  hours: number;
  totalHours: number;
} {
  const today = todayStr();
  const projects = store.projects.filter((p) => p.members.some((m) => m.personId === personId));
  const items = store.workItems.filter(
    (w) => isActiveItem(w) && (w.ownerId === personId || w.actions.some((a) => a.ownerId === personId))
  );
  const waitingItems = items.filter((w) => w.status === '待反馈' || w.status === '已阻塞');
  const personLogs = store.worklogs.filter((wl) => wl.personId === personId);
  const hours = personLogs
    .filter((wl) => isDateInWeek(wl.date, today))
    .reduce((sum, wl) => sum + (wl.hours ?? 0), 0);
  const totalHours = personLogs.reduce((sum, wl) => sum + (wl.hours ?? 0), 0);
  return { projects, items, waitingItems, hours, totalHours };
}

function getMemberRole(project: Project, personId: string): string {
  return project.members.find((m) => m.personId === personId)?.role ?? '';
}

const filteredPeople = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return store.people.filter((p) => {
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

function handleRemovePerson(personId: string): void {
  if (personId === 'U-ME') return;
  if (confirmDeleteId.value !== personId) {
    confirmDeleteId.value = personId;
    return;
  }
  confirmDeleteId.value = null;
  store.deletePerson(personId);
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">全局共享人员资源池</h1>
          <span class="pill accent">
            {{ store.people.length }} 人（跨 {{ store.projects.length }} 个项目共用）
          </span>
        </div>
        <p class="view-subtitle">
          人员池全局共用、不等同于登录账号；一个人同时支撑多个项目时，点开即看他在各项目的分工、在手事项与工时投入。
        </p>
      </div>
      <div class="view-toolbar">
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
          {{ showCreateCard ? '收起表单' : '+ 添加成员' }}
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
              <th>活跃事项</th>
              <th>卡点/待反馈</th>
              <th>本周工时</th>
              <th style="width: 82px">操作</th>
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
                  <div style="font-weight: 650">{{ person.name }}</div>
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
                <td class="tabular">{{ getPersonStats(person.id).items.length }} 项</td>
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
                      ({{ (getPersonStats(person.id).hours / 8).toFixed(1) }}天)
                    </span>
                  </div>
                  <div
                    v-if="getPersonStats(person.id).totalHours > getPersonStats(person.id).hours"
                    style="color: var(--text-muted); font-size: 10.5px"
                  >
                    累计 {{ getPersonStats(person.id).totalHours.toFixed(1) }}h
                  </div>
                </td>
                <td style="white-space: nowrap" @click.stop>
                  <span v-if="person.id === 'U-ME'" class="pill accent">本人</span>
                  <button
                    v-else
                    type="button"
                    class="btn-ghost"
                    style="height: 24px; font-size: 11px; padding: 0 7px"
                    :style="
                      confirmDeleteId === person.id
                        ? 'color: var(--danger); background: var(--danger-soft); font-weight: 600'
                        : 'color: var(--text-muted)'
                    "
                    @click="handleRemovePerson(person.id)"
                    @blur="confirmDeleteId === person.id && (confirmDeleteId = null)"
                  >
                    {{ confirmDeleteId === person.id ? '确认移除?' : '移除' }}
                  </button>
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
  </div>
</template>
