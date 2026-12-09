<script setup lang="ts">
import { computed, ref } from 'vue';
import { Clock, FolderPlus, Zap } from 'lucide-vue-next';
import { daysBetween, usePmBookStore } from '@/stores/pmbook';
import { isPlannedWorklog } from '@/utils/itemActivity';
import { isActiveWorkItem, workItemStatusLabel } from '@/utils/workItemDisplay';
import { getWeekRange, isDateInWeek } from '@/utils/week';
import type { Meeting, MeetingCandidate, Project, ProjectHealth, ProjectRole, SemanticTone, WorkItem } from '@/types/pmbook';

interface RichSegment {
  type: 'text' | 'mention' | 'itemRef';
  text: string;
  id?: string;
}

interface UnresolvedMeetingAction {
  meeting: Meeting;
  candidate: MeetingCandidate;
}

const store = usePmBookStore();

const viewMode = ref<'matrix' | 'cards'>('matrix');
const onlyAlert = ref(false);

const today = computed(() => store.currentDate);
const weekNumber = computed(() => getWeekRange(today.value).isoWeek);
const isEmptyWorkspace = computed(() => store.projects.length === 0 && store.workItems.length === 0);

const roleOrder: ProjectRole[] = ['项目经理', '项目负责人', '主管', '项目参与者', '技术顾问'];

function pillTone(tone: SemanticTone): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function healthTone(health: ProjectHealth): string {
  if (health === '风险') return 'danger';
  if (health === '关注') return 'warn';
  return 'ok';
}

function isActiveItem(item: WorkItem): boolean {
  return isActiveWorkItem(item, today.value);
}

function itemMatchesProject(item: WorkItem, projectId: string | null): boolean {
  if (!projectId) return true;
  return item.projectId === projectId || item.relatedProjectIds.includes(projectId);
}

function getStaleDays(item: WorkItem): number | null {
  return store.getItemStaleDays(item, today.value);
}

function getAgeDays(item: WorkItem): number | null {
  if (item.raisedPrecision === 'unknown') return null;
  return daysBetween(item.raisedAt, today.value);
}

function getAgeLabel(item: WorkItem): string {
  if (item.raisedPrecision === 'unknown') return '提出时间不明';
  const days = getAgeDays(item);
  if (days === null) return '—';
  return item.raisedPrecision === 'month' ? `存续 约 ${days}天` : `存续 ${days}天`;
}

function isAttentionItem(item: WorkItem): boolean {
  if (!isActiveItem(item)) return false;
  if (item.recurrence) return Boolean(item.riskFlag);
  const stale = getStaleDays(item);
  const followDue = Boolean(item.nextFollowUpAt && item.nextFollowUpAt <= today.value);
  const reviewDue = Boolean(item.reviewAt && item.reviewAt <= today.value);
  const dueSoonOrOverdue = Boolean(item.dueDate && item.dueDate.slice(0, 10) <= today.value);
  return (
    item.status === '已阻塞' ||
    item.status === '待反馈' ||
    Boolean(item.riskFlag) ||
    dueSoonOrOverdue ||
    followDue ||
    reviewDue ||
    (stale ?? 0) >= 14
  );
}

function getUnresolvedMeetingActions(projectId: string | null): UnresolvedMeetingAction[] {
  const out: UnresolvedMeetingAction[] = [];
  for (const m of store.meetings) {
    if (projectId && m.projectId !== projectId && !m.relatedProjectIds.includes(projectId)) continue;
    for (const cand of m.candidates) {
      if (store.isMeetingCandidateUnresolved(cand)) {
        out.push({ meeting: m, candidate: cand });
      }
    }
  }
  return out;
}

function getProjectActiveItems(projectId: string): WorkItem[] {
  return store.workItems.filter((w) => itemMatchesProject(w, projectId) && isActiveItem(w));
}

function getProjectAttentionCount(projectId: string): number {
  return getProjectActiveItems(projectId).filter(isAttentionItem).length;
}

function getProjectMeetingLeftoversCount(projectId: string): number {
  return getUnresolvedMeetingActions(projectId).length;
}

function getProjectNextMilestone(project: Project): string {
  const projectMilestones = store.milestones.filter((milestone) => milestone.projectId === project.id);
  const next = projectMilestones
    .filter((milestone) => milestone.status !== '已完成')
    .sort((a, b) => (a.targetDate || '9999').localeCompare(b.targetDate || '9999'))[0];
  if (next) return `${next.title}${next.targetDate ? ` · ${next.targetDate}` : ''}`;
  if (projectMilestones.length > 0) return '暂无未完成里程碑';
  return project.nextMilestone && project.nextMilestone !== '待设定阶段里程碑'
    ? `项目档案：${project.nextMilestone}`
    : '待设定阶段里程碑';
}

function getPersonStats(personId: string): {
  projects: Project[];
  items: WorkItem[];
  waitingItems: WorkItem[];
  hours: number;
} {
  const projects = store.activeProjects.filter((p) => p.members.some((m) => m.personId === personId));
  const items = store.workItems.filter(
    (w) =>
      isActiveItem(w) &&
      (w.ownerId === personId ||
        Boolean(w.participantIds?.includes(personId)) ||
        Boolean(w.assignments?.some((a) => a.personId === personId)) ||
        w.actions.some((a) => a.ownerId === personId && !a.done))
  );
  const waitingItems = items.filter(
    (w) =>
      !w.recurrence && (
      w.status === '待反馈' ||
      w.status === '已阻塞' ||
      Boolean(w.assignments?.some((a) => a.personId === personId && a.status === '已阻塞')))
  );
  const hours = store.worklogs
    .filter((wl) => !isPlannedWorklog(wl) && wl.personId === personId && isDateInWeek(wl.date, today.value))
    .reduce((acc, wl) => acc + (wl.hours ?? 0), 0);
  return { projects, items, waitingItems, hours };
}

function parseRichText(text: string): RichSegment[] {
  const segments: RichSegment[] = [];
  const regex = /(@[^\s，。；、:：)）]+|#(WI-\d+))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('@')) {
      const nameQuery = token.slice(1);
      const person = store.people.find((p) => p.name.startsWith(nameQuery) || p.short === nameQuery);
      segments.push({ type: 'mention', text: token, id: person?.id });
    } else if (match[2]) {
      segments.push({ type: 'itemRef', text: token, id: match[2] });
    } else {
      segments.push({ type: 'text', text: token });
    }
    lastIndex = match.index + token.length;
    match = regex.exec(text);
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return segments;
}

const scopedProj = computed<Project | null>(() => store.scopedProject);
const allProjs = computed<Project[]>(() => (scopedProj.value ? [scopedProj.value] : store.activeProjects));

const visibleProjs = computed<Project[]>(() =>
  onlyAlert.value ? allProjs.value.filter((p) => p.health !== '正常') : allProjs.value
);

const roleGroups = computed(() => {
  const orderedRoles: string[] = [...roleOrder];
  for (const p of visibleProjs.value) {
    const r = (p.myRole || '').trim();
    if (r && !orderedRoles.includes(r)) {
      orderedRoles.push(r);
    }
  }
  const groups = orderedRoles
    .map((role) => ({
      role,
      projects: visibleProjs.value.filter((p) => (p.myRole || '').trim() === role),
    }))
    .filter((g) => g.projects.length > 0);
  const uncategorized = visibleProjs.value.filter((p) => !(p.myRole || '').trim());
  if (uncategorized.length > 0) {
    groups.push({ role: '未指定角色', projects: uncategorized });
  }
  return groups;
});

const leadCount = computed(
  () => store.activeProjects.filter((p) => p.myRole === '项目经理' || p.myRole === '项目负责人').length
);

const archivedProjectIds = computed(() => new Set(store.archivedProjects.map((p) => p.id)));

function isOnlyInArchivedProjects(item: WorkItem): boolean {
  if (!item.projectId || !archivedProjectIds.value.has(item.projectId)) return false;
  return !item.relatedProjectIds.some((rid) => !archivedProjectIds.value.has(rid));
}

const activeItems = computed(() => {
  const pid = store.activeTab.projectId;
  return store.workItems.filter(
    (w) =>
      itemMatchesProject(w, pid) &&
      (Boolean(pid) || !isOnlyInArchivedProjects(w)) &&
      isActiveItem(w)
  );
});

const maxAgeDays = computed<number | null>(() => {
  const known = activeItems.value
    .filter((w) => !w.recurrence)
    .map((w) => getAgeDays(w))
    .filter((d): d is number => d !== null);
  if (known.length === 0) return null;
  return known.reduce((max, d) => Math.max(max, d), 0);
});

const attentionList = computed(() => {
  const pid = store.activeTab.projectId;
  return store.workItems
    .filter(
      (w) =>
        itemMatchesProject(w, pid) &&
        (Boolean(pid) || !isOnlyInArchivedProjects(w)) &&
        isAttentionItem(w)
    )
    .sort((a, b) => (getStaleDays(b) ?? -1) - (getStaleDays(a) ?? -1));
});

const meetingLeftovers = computed(() => getUnresolvedMeetingActions(store.activeTab.projectId));

const myWeekHours = computed(() =>
  store.worklogs
    .filter(
      (wl) =>
        !isPlannedWorklog(wl) &&
        wl.personId === 'U-ME' &&
        isDateInWeek(wl.date, today.value) &&
        (!store.activeTab.projectId || wl.projectId === store.activeTab.projectId)
    )
    .reduce((sum, x) => sum + (x.hours ?? 0), 0)
);

const teamWeekHours = computed(() =>
  store.worklogs
    .filter(
      (wl) =>
        !isPlannedWorklog(wl) &&
        isDateInWeek(wl.date, today.value) &&
        (!store.activeTab.projectId || wl.projectId === store.activeTab.projectId)
    )
    .reduce((sum, x) => sum + (x.hours ?? 0), 0)
);

const internalPeople = computed(() => store.internalActivePeople.slice(0, 6));

const pendingMentionTodosCount = computed(() => {
  const pid = store.activeTab.projectId;
  return store.mentionTodos.filter(
    (t) =>
      t.status === 'pending' &&
      (!pid || t.projectId === pid) &&
      (!t.projectId || !archivedProjectIds.value.has(t.projectId) || Boolean(pid))
  ).length;
});

const myPendingMentionTodosCount = computed(() => {
  const pid = store.activeTab.projectId;
  return store.mentionTodos.filter(
    (t) =>
      t.status === 'pending' &&
      t.personId === 'U-ME' &&
      (!pid || t.projectId === pid) &&
      (!t.projectId || !archivedProjectIds.value.has(t.projectId) || Boolean(pid))
  ).length;
});

function openMeeting(meetingId: string): void {
  store.selectedMeetingId = meetingId;
  store.navigate('meetings');
}

function quickBumpItem(itemId: string): void {
  store.appendWorkItemProgress(itemId, '快速跟进打卡：已核对最新进展并刷新推进时间。');
}

function getMeetingElapsedDays(dateStr: string): number {
  return daysBetween(dateStr, today.value) ?? 0;
}
</script>

<template>
  <div>
    <!-- Production-First Clean State -->
    <template v-if="isEmptyWorkspace">
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">欢迎使用 PM Book · 多项目全局指挥中心</h1>
            <span class="pill accent">{{ today }} · 第{{ weekNumber }}周</span>
          </div>
          <p class="view-subtitle">
            本地优先的项目经理工作台：直连硬盘目录不复制文件，用滚动台账与会议纪要沉淀真实项目记忆。
          </p>
        </div>
        <div class="view-toolbar">
          <button type="button" class="btn-secondary" @click="store.quickCaptureOpen = true">
            <Zap :size="13" />
            <span>随手记一条 (⌃Space)</span>
          </button>
          <button type="button" class="btn-primary" @click="store.newProjectModalOpen = true">
            <FolderPlus :size="13" />
            <span>新建项目并绑定本地文件夹</span>
          </button>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>快速开始你的纯净生产工作区</span>
            <span class="pill ok">Local-First</span>
          </div>
          <span style="font-size: 11.5px; color: var(--text-muted)">
            所有数据均保存在本机，硬盘项目文件仅做路径映射
          </span>
        </div>
        <div class="panel-body padded">
          <p style="margin: 0 0 14px; font-size: 13px; color: var(--text-secondary); line-height: 1.6">
            当前工作区尚未录入项目或事项。建议从绑定第一个真实项目目录开始，或先建立共享人员池；如果想快速浏览多项目组合、跨月台账与验收资料映射的效果，也可以一键载入示例工作区体验（随时可在设置中清空）。
          </p>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
            <button type="button" class="btn-primary" @click="store.newProjectModalOpen = true">
              <FolderPlus :size="13" />
              <span>新建项目并绑定本地文件夹</span>
            </button>
            <button type="button" class="btn-secondary" @click="store.navigate('people')">
              维护共享人员池
            </button>
            <button type="button" class="btn-secondary" @click="store.loadSampleWorkspace()">
              载入多项目示例数据体验
            </button>
          </div>
        </div>
      </div>

      <section class="signal-strip">
        <div class="signal-card" @click="store.newProjectModalOpen = true">
          <div class="signal-top">
            <span>01 · 本地目录直连</span>
            <span class="pill accent">不复制文件</span>
          </div>
          <div class="signal-val" style="font-size: 15px; font-weight: 650">
            绑定项目根目录
          </div>
          <div class="signal-sub">
            <span>一键初始化标准目录并映射 17 项验收资料</span>
          </div>
        </div>

        <div class="signal-card" @click="store.navigate('inbox')">
          <div class="signal-top">
            <span>02 · 先记事实后整理</span>
            <span class="pill violet">⌃Space</span>
          </div>
          <div class="signal-val" style="font-size: 15px; font-weight: 650">
            随手记入收件箱
          </div>
          <div class="signal-sub">
            <span>领导临时想法与群聊截图先入箱，梳理时再建台账</span>
          </div>
        </div>

        <div class="signal-card" @click="store.navigate('people')">
          <div class="signal-top">
            <span>03 · 共享人员资源池</span>
            <span class="pill slate">跨项目共用</span>
          </div>
          <div class="signal-val" style="font-size: 15px; font-weight: 650">
            {{ store.people.length }} 位已维护成员
          </div>
          <div class="signal-sub">
            <span>统一记录内部团队与外部甲方、领导对接人</span>
          </div>
        </div>

        <div class="signal-card" @click="store.loadSampleWorkspace()">
          <div class="signal-top">
            <span>04 · 体验完整能力</span>
            <span class="pill ok">可随时清空</span>
          </div>
          <div class="signal-val" style="font-size: 15px; font-weight: 650">
            载入示例工作区
          </div>
          <div class="signal-sub">
            <span>体验多项目矩阵、合同分期付款、会议追踪与工作报告</span>
          </div>
        </div>
      </section>
    </template>

    <!-- Full 1:1 Command Cockpit -->
    <template v-else>
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">
              {{ scopedProj ? `${scopedProj.name} · 聚焦工作台` : '多项目全局指挥中心' }}
            </h1>
            <span class="pill accent">{{ today }} · 第{{ weekNumber }}周</span>
          </div>
          <p class="view-subtitle">
            站在管理者与执行者双视角掌控全局：哪些项目要介入、谁卡在哪里、哪场会议留了坑、本周人天怎么投。
          </p>
        </div>
        <div class="view-toolbar">
          <button type="button" class="btn-secondary" @click="store.quickCaptureOpen = true">
            <Zap :size="13" />
            <span>随手记一条 (⌃Space)</span>
          </button>
          <button type="button" class="btn-primary" @click="store.navigate('worklogs')">
            <Clock :size="13" />
            <span>记今日工时 (本周 {{ myWeekHours.toFixed(1) }}h)</span>
          </button>
        </div>
      </div>

      <section class="signal-strip">
        <div class="signal-card" @click="store.navigate('projects')">
          <div class="signal-top">
            <span>在管项目全景</span>
            <span class="pill accent">多角色</span>
          </div>
          <div class="signal-val">
            {{ store.activeProjects.length }}
            <span style="font-size: 12px; font-weight: 500; color: var(--text-muted)">个项目</span>
          </div>
          <div class="signal-sub">
            <span>主责/负责 {{ leadCount }}</span> ·
            <span>参与/顾问 {{ Math.max(0, store.activeProjects.length - leadCount) }}</span>
            <template v-if="store.archivedProjects.length > 0">
              · <span>已归档 {{ store.archivedProjects.length }}</span>
            </template>
          </div>
        </div>

        <div class="signal-card" @click="store.navigate('items')">
          <div class="signal-top">
            <span>长期事项与关注雷达</span>
            <span class="pill warn">{{ attentionList.length }} 项待介入</span>
          </div>
          <div class="signal-val">
            {{ activeItems.length }}
            <span style="font-size: 12px; font-weight: 500; color: var(--text-muted)">活跃事项</span>
          </div>
          <div class="signal-sub">
            <span v-if="maxAgeDays !== null">跨月留存最久 {{ maxAgeDays }} 天</span>
            <span v-else>提出时间待补</span> ·
            <span>收件箱 {{ store.signals.length }} 待梳</span> ·
            <span
              class="pill accent"
              style="font-size: 10px; padding: 0 5px; cursor: pointer"
              title="点击前往台账查看 @待办 提醒"
              @click.stop="store.navigate('items')"
            >
              历史 @待办 {{ pendingMentionTodosCount }}
            </span>
          </div>
        </div>

        <div class="signal-card" @click="store.navigate('meetings')">
          <div class="signal-top">
            <span>会议遗留未闭环</span>
            <span class="pill danger">待跟踪</span>
          </div>
          <div class="signal-val">
            {{ meetingLeftovers.length }}
            <span style="font-size: 12px; font-weight: 500; color: var(--text-muted)">条行动</span>
          </div>
          <div class="signal-sub">
            <span>来自 {{ store.meetings.length }} 场已录纪要会议</span>
          </div>
        </div>

        <div class="signal-card" @click="store.navigate('worklogs')">
          <div class="signal-top">
            <span>本周已记录投入</span>
            <span class="pill ok">{{ store.hoursPerDay }}h = 1人天</span>
          </div>
          <div class="signal-val">
            {{ store.hoursToManDays(teamWeekHours).toFixed(1) }}
            <span style="font-size: 12px; font-weight: 500; color: var(--text-muted)">人天</span>
          </div>
          <div class="signal-sub">
            <span>本人 {{ myWeekHours.toFixed(1) }}h ({{ store.hoursToManDays(myWeekHours).toFixed(2) }}人天)</span>
          </div>
        </div>
      </section>

      <div class="cockpit-grid" :class="{ 'inspector-open': Boolean(store.inspector) }">
        <div>
          <!-- Focus Projects Matrix / Cards -->
          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>项目全景矩阵</span>
                <span class="pill slate">{{ visibleProjs.length }}</span>
              </div>
              <div style="display: flex; align-items: center; gap: 8px">
                <button
                  type="button"
                  class="seg-btn"
                  :class="{ active: onlyAlert }"
                  style="border: 1px solid var(--border-hairline)"
                  @click="onlyAlert = !onlyAlert"
                >
                  仅看风险/关注
                </button>
                <div class="seg-group">
                  <button
                    type="button"
                    class="seg-btn"
                    :class="{ active: viewMode === 'matrix' }"
                    @click="viewMode = 'matrix'"
                  >
                    矩阵表
                  </button>
                  <button
                    type="button"
                    class="seg-btn"
                    :class="{ active: viewMode === 'cards' }"
                    @click="viewMode = 'cards'"
                  >
                    卡片
                  </button>
                </div>
              </div>
            </div>

            <!-- Card Grid Mode -->
            <template v-if="viewMode === 'cards'">
              <div class="panel-body padded">
                <div v-if="visibleProjs.length" class="project-card-grid">
                  <div
                    v-for="p in visibleProjs.slice(0, 12)"
                    :key="p.id"
                    class="proj-card"
                    @click="store.navigate('items', p.id)"
                  >
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px">
                      <span style="font-weight: 650; font-size: 13px; display: flex; align-items: center; gap: 6px">
                        <span class="tab-proj-dot" :style="{ background: p.color }" />
                        {{ p.name }}
                      </span>
                      <span class="pill" :class="healthTone(p.health)">{{ p.health }}</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted)">
                      <span class="pill slate pill-square">{{ p.myRole }}</span>
                      <span>{{ p.phase }}</span>
                    </div>
                    <div class="progress-mini">
                      <div class="progress-track" style="flex: 1">
                        <div
                          class="progress-fill"
                          :class="healthTone(p.health)"
                          :style="{ width: `${p.progress}%` }"
                        />
                      </div>
                      <span class="tabular" style="font-size: 11px; font-weight: 600">{{ p.progress }}%</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; font-size: 11px; color: var(--text-muted)">
                      <span>
                        活跃 {{ getProjectActiveItems(p.id).length }} 项 · 预警
                        <strong
                          :style="{ color: getProjectAttentionCount(p.id) ? 'var(--warn)' : 'inherit' }"
                        >
                          {{ getProjectAttentionCount(p.id) }}
                        </strong>
                      </span>
                      <span class="tabular">
                        {{ store.getProjectUsedDays(p.id).toFixed(2) }} / {{ p.budgetDays && p.budgetDays > 0 ? `${p.budgetDays}人天` : '—（未设预算）' }}
                      </span>
                    </div>
                  </div>
                </div>
                <div v-else style="padding: 20px; text-align: center; color: var(--text-muted)">
                  当前筛选条件下暂无项目
                </div>
                <div v-if="visibleProjs.length > 12" style="margin-top: 10px; text-align: center">
                  <button type="button" class="btn-secondary" @click="store.navigate('projects')">
                    查看全部 {{ visibleProjs.length }} 个项目矩阵 →
                  </button>
                </div>
              </div>
            </template>

            <!-- High-density Role-Grouped Matrix Table -->
            <template v-else>
              <div class="dense-table-wrap">
                <table class="dense-table">
                  <thead>
                    <tr>
                      <th>项目与当前阶段</th>
                      <th>健康度</th>
                      <th>进度</th>
                      <th>活跃事项</th>
                      <th>需介入</th>
                      <th>会遗留</th>
                      <th>下一里程碑</th>
                    </tr>
                  </thead>
                  <tbody>
                    <template v-if="roleGroups.length">
                      <template v-for="group in roleGroups" :key="group.role">
                        <tr class="group-row">
                          <td colspan="7">我的角色：{{ group.role }}（{{ group.projects.length }} 个项目）</td>
                        </tr>
                        <tr
                          v-for="p in group.projects.slice(0, 6)"
                          :key="p.id"
                          @click="store.navigate('items', p.id)"
                        >
                          <td>
                            <div style="display: flex; align-items: center; gap: 7px">
                              <span class="tab-proj-dot" :style="{ background: p.color }" />
                              <div>
                                <div style="font-weight: 600">{{ p.name }}</div>
                                <div style="font-size: 11px; color: var(--text-muted)">
                                  {{ p.client }} · {{ p.phase }}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span class="pill" :class="healthTone(p.health)">{{ p.health }}</span>
                          </td>
                          <td>
                            <div class="progress-mini">
                              <div class="progress-track">
                                <div
                                  class="progress-fill"
                                  :class="healthTone(p.health)"
                                  :style="{ width: `${p.progress}%` }"
                                />
                              </div>
                              <span class="tabular" style="font-size: 11.5px">{{ p.progress }}%</span>
                            </div>
                          </td>
                          <td class="tabular">{{ getProjectActiveItems(p.id).length }}</td>
                          <td class="tabular">
                            <span v-if="getProjectAttentionCount(p.id)" class="pill warn">
                              {{ getProjectAttentionCount(p.id) }}
                            </span>
                            <template v-else>0</template>
                          </td>
                          <td class="tabular">
                            <span v-if="getProjectMeetingLeftoversCount(p.id)" class="pill accent">
                              {{ getProjectMeetingLeftoversCount(p.id) }}
                            </span>
                            <template v-else>0</template>
                          </td>
                          <td
                            style="max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--text-secondary)"
                            :title="getProjectNextMilestone(p)"
                          >
                            {{ getProjectNextMilestone(p) }}
                          </td>
                        </tr>
                      </template>
                    </template>
                    <tr v-else>
                      <td colspan="7" style="text-align: center; padding: 22px; color: var(--text-muted)">
                        当前筛选条件下暂无项目
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div
                style="padding: 8px 12px; background: var(--bg-surface-2); border-top: 1px solid var(--border-hairline); display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; color: var(--text-muted)"
              >
                <span>高密度视角默认按角色折叠展示重点项目，避免50个项目铺满屏幕。</span>
                <button type="button" class="text-btn" @click="store.navigate('projects')">
                  打开完整 {{ store.activeProjects.length }} 项目矩阵 →
                </button>
              </div>
            </template>
          </div>

          <!-- Cross-Project Meeting Leftovers -->
          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>跨项目会议遗留行动项</span>
                <span class="pill warn">{{ meetingLeftovers.length }}</span>
              </div>
              <button type="button" class="text-btn" @click="store.navigate('meetings')">
                进入会议中心 →
              </button>
            </div>
            <div class="panel-body">
              <template v-if="meetingLeftovers.length">
                <div
                  v-for="entry in meetingLeftovers"
                  :key="`${entry.meeting.id}-${entry.candidate.id}`"
                  class="radar-item"
                  @click="openMeeting(entry.meeting.id)"
                >
                  <div style="min-width: 0; flex: 1">
                    <div style="font-size: 12.5px; font-weight: 500">
                      <span
                        class="mention-tag"
                        style="margin-right: 4px"
                        @click.stop="store.openInspector('person', entry.candidate.ownerId)"
                      >
                        @{{ store.getPerson(entry.candidate.ownerId).name.split(' ')[0] }}
                      </span>
                      <template v-for="(seg, idx) in parseRichText(entry.candidate.text)" :key="idx">
                        <span
                          v-if="seg.type === 'mention'"
                          class="mention-tag"
                          @click.stop="seg.id && store.openInspector('person', seg.id)"
                        >{{ seg.text }}</span>
                        <span
                          v-else-if="seg.type === 'itemRef'"
                          class="item-ref-tag"
                          @click.stop="seg.id && store.openInspector('item', seg.id)"
                        >{{ seg.text }}</span>
                        <template v-else>{{ seg.text }}</template>
                      </template>
                    </div>
                    <div class="radar-meta">
                      <span v-if="store.getProject(entry.meeting.projectId)" class="pill slate pill-square">
                        {{ store.getProject(entry.meeting.projectId)?.name }}
                      </span>
                      <span>出自：{{ entry.meeting.title }} ({{ entry.meeting.date }})</span>
                      <span
                        :style="{
                          color:
                            getMeetingElapsedDays(entry.meeting.date) >= 7
                              ? 'var(--warn)'
                              : 'var(--text-muted)',
                        }"
                      >
                        已过 {{ getMeetingElapsedDays(entry.meeting.date) }} 天
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 24px; font-size: 11px; flex-shrink: 0"
                    @click.stop="store.confirmMeetingCandidate(entry.meeting.id, entry.candidate.id)"
                  >
                    ✓ 已落实
                  </button>
                </div>
              </template>
              <div v-else style="padding: 18px; text-align: center; color: var(--text-muted)">
                当前范围内会议行动项均已闭环
              </div>
            </div>
          </div>
        </div>

        <div>
          <!-- Attention Radar -->
          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>注意力雷达 · 长期事项与停滞提醒</span>
                <span class="pill warn">{{ attentionList.length }}</span>
                <span
                  v-if="pendingMentionTodosCount > 0"
                  class="pill accent"
                  style="cursor: pointer"
                  title="点击前往事项台账查看待处理 @待办"
                  @click="store.navigate('items')"
                >
                  历史 @待办 {{ pendingMentionTodosCount }}<template v-if="myPendingMentionTodosCount > 0"> (本人 {{ myPendingMentionTodosCount }})</template>
                </span>
              </div>
              <button type="button" class="text-btn" @click="store.navigate('items')">
                全部台账 →
              </button>
            </div>
            <div class="panel-body">
              <template v-if="attentionList.length">
                <div
                  v-for="w in attentionList.slice(0, 7)"
                  :key="w.id"
                  class="radar-item"
                  @click="store.openInspector('item', w.id)"
                >
                  <div style="min-width: 0; flex: 1">
                    <div style="display: flex; align-items: center; gap: 6px">
                      <span class="mono" style="font-size: 11px; color: var(--text-muted)">{{ w.id }}</span>
                      <span
                        style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                      >
                        {{ w.title }}
                      </span>
                    </div>
                    <div class="radar-meta">
                      <span class="pill" :class="w.recurrence ? 'slate' : pillTone(store.getStatusMeta(w.status).tone)">
                        {{ workItemStatusLabel(w) }}
                      </span>
                      <span v-if="w.riskFlag" class="pill danger" style="font-size: 10px; padding: 1px 5px">
                        风险
                      </span>
                      <span
                        v-if="w.dueDate"
                        class="pill"
                        :class="w.dueDate.slice(0, 10) < today ? 'danger' : w.dueDate.slice(0, 10) === today ? 'warn' : 'slate'"
                        style="font-size: 10px; padding: 1px 5px"
                      >
                        {{ w.dueDate.slice(0, 10) < today ? `已超期 ${w.dueDate.slice(0, 10)}` : w.dueDate.slice(0, 10) === today ? '今日截止' : `截止 ${w.dueDate.slice(0, 10)}` }}
                      </span>
                      <span>{{ store.getProject(w.projectId)?.name || '未归属项目' }}</span>
                      <span>@ {{ store.getPerson(w.ownerId).name.split(' ')[0] || '待定' }}</span>
                      <span>{{ getAgeLabel(w) }}</span>
                      <span
                        v-if="getStaleDays(w) !== null"
                        :style="{
                          color: (getStaleDays(w) ?? 0) >= 14 ? 'var(--danger)' : 'var(--warn)',
                          fontWeight: 600,
                        }"
                      >
                        {{ getStaleDays(w) }}天未推进
                      </span>
                      <span v-else>未记录推进时间</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn-ghost"
                    style="height: 24px; font-size: 11px; flex-shrink: 0"
                    title="快速追加今日跟进"
                    @click.stop="quickBumpItem(w.id)"
                  >
                    推进
                  </button>
                </div>
              </template>
              <div v-else style="padding: 18px; text-align: center; color: var(--text-muted)">
                当前范围内暂无阻塞或长期停滞事项
              </div>
            </div>
          </div>

          <!-- Shared Person Pool Pulse -->
          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>共享人员池 · 跨项目投入脉冲</span>
                <span class="pill slate">本周</span>
              </div>
              <button type="button" class="text-btn" @click="store.navigate('people')">
                活跃内部 {{ store.internalActivePeople.length }} / 共 {{ store.people.length }} 人 →
              </button>
            </div>
            <div class="panel-body">
              <template v-if="internalPeople.length">
                <div
                  v-for="person in internalPeople"
                  :key="person.id"
                  class="radar-item"
                  @click="store.openInspector('person', person.id)"
                >
                  <div style="flex: 1; min-width: 0">
                    <div style="display: flex; align-items: center; justify-content: space-between">
                      <span style="font-weight: 600">
                        {{ person.name }}
                        <span style="font-weight: 400; font-size: 11px; color: var(--text-muted)">
                          · {{ person.title }}
                        </span>
                      </span>
                      <span class="mono tabular" style="font-size: 11.5px; font-weight: 600">
                        {{ getPersonStats(person.id).hours.toFixed(1) }}h
                      </span>
                    </div>
                    <div class="radar-meta">
                      <span>跨 <strong>{{ getPersonStats(person.id).projects.length }}</strong> 个项目</span>
                      <span>负责/参与 <strong>{{ getPersonStats(person.id).items.length }}</strong> 项</span>
                      <span
                        v-if="getPersonStats(person.id).waitingItems.length"
                        style="color: var(--warn)"
                      >
                        卡点/待反馈 {{ getPersonStats(person.id).waitingItems.length }}
                      </span>
                    </div>
                  </div>
                </div>
              </template>
              <div v-else style="padding: 18px; text-align: center; color: var(--text-muted)">
                暂无内部人员记录
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
