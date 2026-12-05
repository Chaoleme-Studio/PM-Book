import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { createEmptyWorkspace, createSeedWorkspace, PM_STATUSES, PM_TODAY } from '@/data/seed';
import {
  filterItemsInCurrentWeek,
  getWeekRange,
  isDateInWeek,
  parseLocalDate,
  todayLocalStr,
} from '@/utils/week';
import type {
  AiMessage,
  AppNotification,
  AssignmentStatus,
  Contract,
  ContractDirection,
  InspectorState,
  LocalFileRef,
  Meeting,
  MeetingCandidate,
  NotificationLevel,
  PaymentInstallment,
  Person,
  PersistedWorkspaceData,
  Project,
  ProjectRole,
  ReportSnapshot,
  RouteKey,
  SignalCapture,
  StatusMeta,
  ToastItem,
  WorkItem,
  WorkItemStatus,
  WorkItemType,
  Worklog,
  WorkspaceTab,
} from '@/types/pmbook';
import type { BackupInfo } from '../../electron/db';
import type { BatchRelocateResult, RelocationCandidate } from '../../electron/filesystem';

const LOCAL_STORAGE_KEY = 'pmbook_prod_v2_workspace';
const SAMPLE_STORAGE_KEY = 'pmbook_sample_v2_workspace';

export function todayStr(): string {
  return todayLocalStr();
}

export function daysBetween(dateStr: string, refStr: string = todayStr()): number | null {
  if (!dateStr) return null;
  const refDt = parseLocalDate(refStr);
  if (!refDt) return null;
  const exactDt = parseLocalDate(dateStr);
  if (exactDt) {
    return Math.max(0, Math.round((refDt.getTime() - exactDt.getTime()) / 86400000));
  }
  if (/^\d{4}-\d{2}/.test(dateStr)) {
    const approx = parseLocalDate(`${dateStr.slice(0, 7)}-15`);
    if (approx) {
      return Math.max(0, Math.round((refDt.getTime() - approx.getTime()) / 86400000));
    }
  }
  return null;
}

export function routeLabel(route: RouteKey): string {
  const map: Record<RouteKey, string> = {
    cockpit: '指挥中心',
    projects: '项目组合',
    inbox: '收件箱',
    items: '事项',
    meetings: '会议',
    people: '人员池',
    files: '资料',
    contracts: '合同',
    worklogs: '工时',
    settings: '设置',
  };
  return map[route] ?? route;
}

export const usePmBookStore = defineStore('pmbook', () => {
  const initial = createEmptyWorkspace();

  const projects = ref<Project[]>(initial.projects);
  const people = ref<Person[]>(initial.people);
  const workItems = ref<WorkItem[]>(initial.workItems);
  const signals = ref<SignalCapture[]>(initial.signals);
  const meetings = ref<Meeting[]>(initial.meetings);
  const files = ref<LocalFileRef[]>(initial.files);
  const contracts = ref<Contract[]>(initial.contracts);
  const worklogs = ref<Worklog[]>(initial.worklogs);
  const reportSnapshots = ref<ReportSnapshot[]>(initial.reportSnapshots);
  const notifications = ref<AppNotification[]>([]);

  const hoursPerDay = ref<number>(8);
  const idSequences = ref<Record<string, number>>({});
  const isSampleMode = ref<boolean>(false);
  const saveError = ref<string>('');
  const backups = ref<BackupInfo[]>([]);
  const pendingRelocation = ref<{ projectId: string; unresolved: RelocationCandidate[] } | null>(null);

  const theme = ref<'light' | 'dark'>(initial.theme);
  const railCollapsed = ref(false);
  const tabs = ref<WorkspaceTab[]>(initial.tabs);
  const activeTabId = ref<string>(initial.activeTabId);

  const inspector = ref<InspectorState | null>(null);
  const inspectorWidth = ref(460);
  const aiOpen = ref(false);
  const cliOpen = ref(false);
  const notifOpen = ref(false);
  const quickCaptureOpen = ref(false);
  const cmdPaletteOpen = ref(false);
  const newProjectModalOpen = ref(false);
  const terminatingItemId = ref<string | null>(null);

  const selectedMeetingId = ref<string>('');
  const selectedContractId = ref<string>('');
  const storagePath = ref<string>('浏览器本地存储 (localStorage)');

  const toasts = ref<ToastItem[]>([]);
  const aiHistory = ref<AiMessage[]>([
    {
      role: 'assistant',
      text: '我是 PM Book 本地项目记忆助手。所有检索均基于你的本地 SQLite 项目数据，仅提供整理与溯源建议，不会擅自修改状态、终止事项或编造工时。',
      cites: [],
    },
  ]);
  const cliLines = ref<string[]>([
    'PM Book Local Core CLI (scripts/pmbook-cli.mjs · SQLite 同源核心)',
    '输入 help 查看可用命令，或点击顶部快捷命令执行。',
  ]);

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let listenersBound = false;

  // Non-reusable monotonic internal ID allocator (persisted in SQLite meta)
  function allocateId(prefix: string, existingIds: string[], padWidth = 3): string {
    const re = new RegExp(`^${prefix}-(\\d+)$`);
    let maxNum = idSequences.value[prefix] ?? 0;
    for (const id of existingIds) {
      const m = re.exec(id);
      if (m) {
        const n = Number(m[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    const next = maxNum + 1;
    idSequences.value[prefix] = next;
    return `${prefix}-${String(next).padStart(padWidth, '0')}`;
  }

  function serializeWorkspace(): PersistedWorkspaceData {
    return JSON.parse(
      JSON.stringify({
        projects: projects.value,
        people: people.value,
        workItems: workItems.value,
        signals: signals.value,
        meetings: meetings.value,
        files: files.value,
        contracts: contracts.value,
        worklogs: worklogs.value,
        reportSnapshots: reportSnapshots.value,
        notifications: notifications.value.slice(0, 150),
        hoursPerDay: hoursPerDay.value,
        idSequences: idSequences.value,
        theme: theme.value,
        tabs: tabs.value,
        activeTabId: activeTabId.value,
      })
    ) as PersistedWorkspaceData;
  }

  function applyWorkspaceData(data: Partial<PersistedWorkspaceData>): void {
    if (Array.isArray(data.projects)) projects.value = data.projects;
    if (Array.isArray(data.people)) people.value = data.people;
    if (Array.isArray(data.workItems)) workItems.value = data.workItems;
    if (Array.isArray(data.signals)) signals.value = data.signals;
    if (Array.isArray(data.meetings)) meetings.value = data.meetings;
    if (Array.isArray(data.files)) files.value = data.files;
    if (Array.isArray(data.contracts)) contracts.value = data.contracts;
    if (Array.isArray(data.worklogs)) worklogs.value = data.worklogs;
    if (Array.isArray(data.reportSnapshots)) reportSnapshots.value = data.reportSnapshots;
    if (Array.isArray(data.notifications)) notifications.value = data.notifications;
    if (typeof data.hoursPerDay === 'number' && data.hoursPerDay > 0) hoursPerDay.value = data.hoursPerDay;
    if (data.idSequences && typeof data.idSequences === 'object') idSequences.value = { ...data.idSequences };
    if (data.theme === 'light' || data.theme === 'dark') theme.value = data.theme;
    if (Array.isArray(data.tabs) && data.tabs.length > 0) tabs.value = data.tabs;
    if (typeof data.activeTabId === 'string') activeTabId.value = data.activeTabId;
    if (!selectedMeetingId.value && meetings.value[0]) selectedMeetingId.value = meetings.value[0].id;
    if (!selectedContractId.value && contracts.value[0]) selectedContractId.value = contracts.value[0].id;
    document.documentElement.setAttribute('data-theme', theme.value);
  }

  function persist(): void {
    document.documentElement.setAttribute('data-theme', theme.value);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const payload = serializeWorkspace();
      if (window.desktop?.saveWorkspace) {
        void window.desktop
          .saveWorkspace(payload, { sampleMode: isSampleMode.value })
          .then(() => {
            saveError.value = '';
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : '未知存储错误';
            saveError.value = `数据库写入失败：${msg}`;
            pushToast(`保存失败：${msg}（原数据未丢弃，请检查磁盘权限）`, 'error');
          });
      } else {
        try {
          const key = isSampleMode.value ? SAMPLE_STORAGE_KEY : LOCAL_STORAGE_KEY;
          localStorage.setItem(key, JSON.stringify(payload));
          saveError.value = '';
        } catch (err) {
          const msg = err instanceof Error ? err.message : '存储空间不足';
          saveError.value = `本地存储失败：${msg}`;
          pushToast(`保存失败：${msg}`, 'error');
        }
      }
    }, 120);
  }

  async function hydrate(sampleMode = false): Promise<void> {
    isSampleMode.value = sampleMode;
    if (window.desktop?.loadWorkspace) {
      try {
        const res = await window.desktop.loadWorkspace({ sampleMode });
        if (res.storagePath) storagePath.value = res.storagePath;
        if (Array.isArray(res.backups)) backups.value = res.backups;

        if (!listenersBound) {
          listenersBound = true;
          window.desktop.onExternalWorkspaceChange?.((info) => {
            if (info.sampleMode === isSampleMode.value) {
              void hydrate(isSampleMode.value);
              pushToast('检测到外部 CLI 写入 SQLite，已自动刷新数据', 'info');
            }
          });
          window.desktop.onProjectDirChanged?.((info) => {
            if (activeTab.value.projectId === info.projectId) {
              void syncProjectFilesFromDisk(info.projectId);
            }
          });
        }

        if (res.migration?.migrated) {
          pushToast(
            `已安全将旧 JSON 迁入 SQLite（原文件已备份，导入 ${res.migration.counts?.projects ?? 0} 个项目、${res.migration.counts?.workItems ?? 0} 条事项）`,
            'success'
          );
        }

        if (res.data) {
          applyWorkspaceData(res.data as Partial<PersistedWorkspaceData>);
          saveError.value = '';
          return;
        }
        // Empty DB: initialize with sample seed ONLY when in sampleMode, otherwise clean empty production DB
        const fresh = sampleMode ? createSeedWorkspace() : createEmptyWorkspace();
        applyWorkspaceData(fresh);
        persist();
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '读取数据库失败';
        saveError.value = `读取 SQLite 数据库失败：${msg}（已阻止用空数据覆盖原库）`;
        pushToast(saveError.value, 'error');
        return;
      }
    }

    // Browser fallback
    try {
      const key = sampleMode ? SAMPLE_STORAGE_KEY : LOCAL_STORAGE_KEY;
      const raw = localStorage.getItem(key);
      if (raw) {
        applyWorkspaceData(JSON.parse(raw) as Partial<PersistedWorkspaceData>);
        return;
      }
    } catch {}
    const fresh = sampleMode ? createSeedWorkspace() : createEmptyWorkspace();
    applyWorkspaceData(fresh);
    persist();
  }

  // Isolated Sample Workspace — NEVER overwrites real pmbook.db!
  async function enterSampleWorkspace(): Promise<void> {
    inspector.value = null;
    await hydrate(true);
    pushToast('已切换到隔离示例工作区（真实数据完好保留，随时可一键切回）', 'info');
  }

  async function exitSampleWorkspace(): Promise<void> {
    inspector.value = null;
    await hydrate(false);
    pushToast('已切回你的真实生产工作区', 'success');
  }

  const loadSampleWorkspace = enterSampleWorkspace;

  async function clearToEmptyWorkspace(): Promise<void> {
    const empty = createEmptyWorkspace();
    applyWorkspaceData(empty);
    inspector.value = null;
    selectedMeetingId.value = '';
    selectedContractId.value = '';
    if (window.desktop?.resetWorkspace) {
      await window.desktop.resetWorkspace({ sampleMode: isSampleMode.value });
    } else {
      localStorage.removeItem(isSampleMode.value ? SAMPLE_STORAGE_KEY : LOCAL_STORAGE_KEY);
    }
    persist();
    pushToast(isSampleMode.value ? '已重置示例工作区' : '已自动备份旧库并清空为纯净生产工作区', 'warn');
  }

  const resetDemoData = clearToEmptyWorkspace;

  async function exportBackup(): Promise<void> {
    if (!window.desktop?.exportDatabaseBackup) {
      pushToast('仅桌面端支持导出 SQLite 数据库备份', 'warn');
      return;
    }
    const res = await window.desktop.exportDatabaseBackup();
    if (res) {
      backups.value = res.backups;
      pushToast(`已导出 SQLite 备份至 ${res.filePath}`, 'success');
    }
  }

  async function migrateDatabaseDirectory(): Promise<void> {
    if (!window.desktop?.migrateDbDir) {
      pushToast('仅桌面端支持迁移 SQLite 数据库位置', 'warn');
      return;
    }
    const res = await window.desktop.migrateDbDir();
    if (res?.migrated) {
      storagePath.value = res.dbPath;
      pushToast(`数据库已迁移至：${res.dbPath}`, 'success');
    }
  }

  function setHoursPerDay(val: number): void {
    if (!Number.isFinite(val) || val <= 0 || val > 24) return;
    hoursPerDay.value = Number(val);
    persist();
    pushToast(`已更新每日标准工时为 ${hoursPerDay.value} 小时/人天`, 'info');
  }

  // --------------------------------------------------------------------------
  // Computed Lookups & Accurate Aggregation (NO incremental rounding errors!)
  // --------------------------------------------------------------------------
  const activeTab = computed<WorkspaceTab>(() => tabs.value.find((t) => t.id === activeTabId.value) ?? tabs.value[0]);
  const scopedProject = computed<Project | null>(() => (activeTab.value.projectId ? getProject(activeTab.value.projectId) : null));
  const activeProjects = computed<Project[]>(() => projects.value.filter((p) => !p.archived));
  const archivedProjects = computed<Project[]>(() => projects.value.filter((p) => p.archived));
  const pinnedProjects = computed<Project[]>(() => projects.value.filter((p) => p.pinned && !p.archived));
  const unreadNotificationCount = computed<number>(() => notifications.value.filter((n) => !n.read).length);

  function isMeetingCandidateUnresolved(cand: MeetingCandidate): boolean {
    if (!cand.confirmed) return true;
    if (!cand.targetItemId) return false;
    const linked = workItems.value.find((w) => w.id === cand.targetItemId);
    if (!linked) return false;
    return linked.status !== '已完成' && linked.status !== '已终止';
  }

  const meetingLeftoverCount = computed<number>(() =>
    meetings.value.reduce((sum, m) => sum + m.candidates.filter(isMeetingCandidateUnresolved).length, 0)
  );

  const brokenFileCount = computed<number>(() => files.value.filter((f) => f.status === 'missing').length);

  function getProject(id: string | null | undefined): Project | null {
    if (!id) return null;
    return projects.value.find((p) => p.id === id) ?? null;
  }

  function getPerson(id: string): Person {
    return (
      people.value.find((p) => p.id === id) ?? {
        id,
        name: '未指定',
        short: '?',
        title: '',
        dept: '',
        capacityHours: 0,
        tags: [],
      }
    );
  }

  function getStatusMeta(key: WorkItemStatus): StatusMeta {
    return PM_STATUSES.find((s) => s.key === key) ?? { key, tone: 'slate', desc: '' };
  }

  function getScopedItems(projectId: string | null): WorkItem[] {
    if (!projectId) return workItems.value;
    return workItems.value.filter((w) => w.projectId === projectId || w.relatedProjectIds.includes(projectId));
  }

  function getAttentionItems(projectId: string | null): WorkItem[] {
    const today = todayStr();
    return getScopedItems(projectId).filter((w) => {
      if (w.status === '已完成' || w.status === '已终止') return false;
      const stale = daysBetween(w.lastMovedAt, today) ?? 0;
      const dueFollow = Boolean(w.nextFollowUpAt && w.nextFollowUpAt <= today);
      return w.status === '已阻塞' || w.status === '待反馈' || stale >= 14 || dueFollow;
    });
  }

  function getCurrentWeekWorklogs(projectId: string | null = null, refDate: string = todayStr()): Worklog[] {
    const inWeek = filterItemsInCurrentWeek(worklogs.value, refDate);
    if (!projectId) return inWeek;
    return inWeek.filter((wl) => wl.projectId === projectId);
  }

  function getProjectLoggedHours(projectId: string): number {
    return worklogs.value
      .filter((wl) => wl.projectId === projectId && typeof wl.hours === 'number' && Number.isFinite(wl.hours))
      .reduce((sum, wl) => sum + (wl.hours ?? 0), 0);
  }

  // Always compute man-days from summed raw hours / hoursPerDay — eliminates incremental rounding drift!
  function hoursToManDays(hours: number): number {
    const divisor = hoursPerDay.value > 0 ? hoursPerDay.value : 8;
    return Number((hours / divisor).toFixed(2));
  }

  function getProjectUsedDays(projectId: string): number {
    const logged = getProjectLoggedHours(projectId);
    if (logged > 0) return hoursToManDays(logged);
    return getProject(projectId)?.usedDays ?? 0;
  }

  // --------------------------------------------------------------------------
  // Notification History + Toasts
  // --------------------------------------------------------------------------
  function pushToast(message: string, level: NotificationLevel = 'info'): void {
    const now = new Date();
    const ts = `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    notifications.value.unshift({
      id,
      message,
      level,
      timestamp: ts,
      read: notifOpen.value,
    });
    if (notifications.value.length > 150) {
      notifications.value = notifications.value.slice(0, 150);
    }

    toasts.value.push({ id, message, level });
    setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id);
    }, level === 'error' ? 5000 : 3000);
  }

  function markAllNotificationsRead(): void {
    notifications.value.forEach((n) => {
      n.read = true;
    });
    persist();
  }

  function clearNotifications(): void {
    notifications.value = [];
    persist();
  }

  function refreshTabLabel(tab: WorkspaceTab): void {
    const p = getProject(tab.projectId);
    tab.label = p ? `${p.name} · ${routeLabel(tab.route)}` : routeLabel(tab.route);
    tab.color = p ? p.color : '#3B5BDB';
  }

  function navigate(route: RouteKey, projectIdOverride?: string | null): void {
    const tab = activeTab.value;
    tab.route = route;
    if (projectIdOverride !== undefined) tab.projectId = projectIdOverride;
    refreshTabLabel(tab);
    if (tab.projectId) {
      const p = getProject(tab.projectId);
      if (p?.rootPath && window.desktop?.watchProjectDir) {
        void window.desktop.watchProjectDir(p.id, p.rootPath);
      }
    }
    persist();
  }

  function openInNewTab(route: RouteKey, projectId: string | null = null): void {
    const existing = tabs.value.find((t) => t.route === route && t.projectId === projectId);
    if (existing) {
      activeTabId.value = existing.id;
      persist();
      return;
    }
    const tab: WorkspaceTab = {
      id: `T-${Date.now().toString(36)}`,
      route,
      projectId,
      label: '',
      color: '#3B5BDB',
    };
    refreshTabLabel(tab);
    tabs.value.push(tab);
    activeTabId.value = tab.id;
    if (projectId) {
      const p = getProject(projectId);
      if (p?.rootPath && window.desktop?.watchProjectDir) {
        void window.desktop.watchProjectDir(p.id, p.rootPath);
      }
    }
    persist();
  }

  function closeTab(tabId: string): void {
    if (tabs.value.length <= 1) return;
    const idx = tabs.value.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    tabs.value.splice(idx, 1);
    if (activeTabId.value === tabId) activeTabId.value = tabs.value[Math.max(0, idx - 1)].id;
    persist();
  }

  function openInspector(type: InspectorState['type'], id: string, tab: InspectorState['tab'] = 'overview'): void {
    inspector.value = { type, id, tab };
  }

  function closeInspector(): void {
    inspector.value = null;
  }

  function toggleTheme(): void {
    theme.value = theme.value === 'light' ? 'dark' : 'light';
    persist();
  }

  // --------------------------------------------------------------------------
  // Projects CRUD + Archiving + Shared Members Management
  // --------------------------------------------------------------------------
  async function createProject(input: {
    name: string;
    code?: string;
    client?: string;
    myRole?: ProjectRole;
    phase?: string;
    budgetDays?: number;
    rootPath?: string;
    color?: string;
    initFolders?: boolean;
  }): Promise<Project> {
    const palette = ['#3B5BDB', '#7C3AED', '#0D9488', '#D97706', '#2563EB', '#DC2626', '#059669'];
    const id = allocateId('P', projects.value.map((p) => p.id));
    const today = todayStr();
    const project: Project = {
      id,
      code: input.code?.trim() || `PRJ-${id.slice(2)}`,
      name: input.name.trim(),
      client: input.client?.trim() || '内部项目',
      myRole: input.myRole || '项目经理',
      phase: input.phase?.trim() || '启动筹备',
      progress: 0,
      health: '正常',
      pinned: activeProjects.value.filter((p) => p.pinned).length < 4,
      color: input.color || palette[projects.value.length % palette.length],
      rootPath: input.rootPath?.trim() || '',
      budgetDays: Number(input.budgetDays) || 100,
      usedDays: 0,
      nextMilestone: '待设定阶段里程碑',
      members: [{ personId: 'U-ME', role: input.myRole || '项目经理', since: today }],
      archived: false,
    };
    projects.value.unshift(project);

    if (project.rootPath && window.desktop) {
      try {
        if (input.initFolders) {
          await window.desktop.initProjectFolders(project.rootPath);
        }
        const scanned = await window.desktop.scanDirectory(project.rootPath);
        mergeScannedDiskFiles(project.id, scanned);
        void window.desktop.watchProjectDir?.(project.id, project.rootPath);
      } catch {}
    }

    persist();
    openInNewTab('files', project.id);
    pushToast(`已创建项目「${project.name}」${project.rootPath ? '并完成本地目录扫描' : ''}`, 'success');
    return project;
  }

  function archiveProject(projectId: string): void {
    const proj = getProject(projectId);
    if (!proj) return;
    proj.archived = true;
    proj.archivedAt = todayStr();
    proj.pinned = false;
    persist();
    pushToast(`已归档项目「${proj.name}」（历史事项与工时完整保留，可随时恢复）`, 'info');
  }

  function restoreProject(projectId: string): void {
    const proj = getProject(projectId);
    if (!proj) return;
    proj.archived = false;
    proj.archivedAt = undefined;
    persist();
    pushToast(`已恢复项目「${proj.name}」到活跃列表`, 'success');
  }

  function deleteProject(projectId: string): void {
    // Prefer archiving by default; hard delete remains available for cleanup if explicitly requested
    archiveProject(projectId);
  }

  function addProjectMember(projectId: string, personId: string, role: string): void {
    const proj = getProject(projectId);
    if (!proj) return;
    const existing = proj.members.find((m) => m.personId === personId);
    if (existing) {
      existing.role = role.trim() || existing.role;
    } else {
      proj.members.push({ personId, role: role.trim() || '项目成员', since: todayStr() });
    }
    persist();
    pushToast(`已更新「${proj.name}」项目成员：${getPerson(personId).name}`, 'success');
  }

  function removeProjectMember(projectId: string, personId: string): void {
    const proj = getProject(projectId);
    if (!proj || personId === 'U-ME') return;
    proj.members = proj.members.filter((m) => m.personId !== personId);
    persist();
    pushToast(`已将 ${getPerson(personId).name} 移出「${proj.name}」`, 'info');
  }

  function createPerson(input: { name: string; title?: string; dept?: string; capacityHours?: number; external?: boolean; tags?: string[] }): Person {
    const trimmed = input.name.trim();
    const person: Person = {
      id: allocateId('U', people.value.map((p) => p.id), 2),
      name: trimmed,
      short: trimmed.slice(0, 1),
      title: input.title?.trim() || '项目成员',
      dept: input.dept?.trim() || '项目组',
      capacityHours: input.external ? 0 : Number(input.capacityHours) || 40,
      external: Boolean(input.external),
      tags: input.tags && input.tags.length > 0 ? input.tags : ['协作成员'],
    };
    people.value.push(person);
    persist();
    pushToast(`已添加成员「${person.name}」到共享人员池`, 'success');
    return person;
  }

  function deletePerson(personId: string): void {
    if (personId === 'U-ME') return;
    people.value = people.value.filter((p) => p.id !== personId);
    if (inspector.value?.type === 'person' && inspector.value.id === personId) {
      inspector.value = null;
    }
    persist();
    pushToast('已从人员池移除该成员', 'info');
  }

  // --------------------------------------------------------------------------
  // WorkItem Multi-Person Participation & Assignments + Cross-Project Check
  // --------------------------------------------------------------------------
  function toggleWorkItemParticipant(itemId: string, personId: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    if (!Array.isArray(item.participantIds)) item.participantIds = [];
    const idx = item.participantIds.indexOf(personId);
    if (idx >= 0) item.participantIds.splice(idx, 1);
    else item.participantIds.push(personId);
    item.lastMovedAt = todayStr();
    persist();
  }

  function addWorkItemAssignment(itemId: string, personId: string, task: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item || !task.trim()) return;
    if (!Array.isArray(item.assignments)) item.assignments = [];
    if (!Array.isArray(item.participantIds)) item.participantIds = [];
    if (personId && personId !== item.ownerId && !item.participantIds.includes(personId)) {
      item.participantIds.push(personId);
    }
    item.assignments.push({
      id: `ASG-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      personId: personId || item.ownerId,
      task: task.trim(),
      status: '未开始',
      updatedAt: todayStr(),
    });
    item.lastMovedAt = todayStr();
    persist();
    pushToast(`已为 ${getPerson(personId).name} 添加分工`, 'success');
  }

  function updateWorkItemAssignmentStatus(itemId: string, assignmentId: string, status: AssignmentStatus): void {
    const item = workItems.value.find((w) => w.id === itemId);
    const asg = item?.assignments?.find((a) => a.id === assignmentId);
    if (!item || !asg) return;
    asg.status = status;
    asg.updatedAt = todayStr();
    item.lastMovedAt = todayStr();
    persist();
  }

  function removeWorkItemAssignment(itemId: string, assignmentId: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item || !Array.isArray(item.assignments)) return;
    item.assignments = item.assignments.filter((a) => a.id !== assignmentId);
    persist();
  }

  function updateWorkItemDevStage(itemId: string, devStage: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    item.devStage = devStage.trim() || undefined;
    persist();
  }

  function toggleWorkItemRelatedProject(itemId: string, relatedProjectId: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item || relatedProjectId === item.projectId) return;
    const targetProj = getProject(relatedProjectId);
    if (!targetProj) return;
    // Enforce rule: check current user participates in target project
    const iParticipate = targetProj.members.some((m) => m.personId === 'U-ME');
    if (!iParticipate) {
      pushToast(`你尚未加入「${targetProj.name}」，请先在项目中添加本人参与关系`, 'warn');
      return;
    }
    const idx = item.relatedProjectIds.indexOf(relatedProjectId);
    if (idx >= 0) item.relatedProjectIds.splice(idx, 1);
    else item.relatedProjectIds.push(relatedProjectId);
    persist();
  }

  // --------------------------------------------------------------------------
  // Meetings
  // --------------------------------------------------------------------------
  function createMeeting(input: {
    projectId: string;
    title: string;
    location?: string;
    audioFile?: string;
    notes?: string;
    attendees?: string[];
  }): Meeting {
    const id = allocateId('MTG', meetings.value.map((m) => m.id));
    const now = new Date();
    const dateLabel = `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const notesLines = (input.notes || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    const mtg: Meeting = {
      id,
      projectId: input.projectId || activeProjects.value[0]?.id || '',
      relatedProjectIds: [],
      title: input.title.trim(),
      date: dateLabel,
      location: input.location?.trim() || '线下/线上会议',
      attendees: input.attendees && input.attendees.length ? input.attendees : ['U-ME'],
      audioFile: input.audioFile?.trim() || '',
      transcriptSnippet: '',
      notesHtml: notesLines.length ? notesLines : ['待补充会议讨论要点...'],
      candidates: [],
    };
    meetings.value.unshift(mtg);
    selectedMeetingId.value = id;
    persist();
    pushToast(`已创建会议纪要「${mtg.title}」`, 'success');
    return mtg;
  }

  function addMeetingCandidate(meetingId: string, ownerId: string, text: string, targetItemId = ''): void {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    if (!mtg || !text.trim()) return;
    mtg.candidates.push({
      id: `MC-${Date.now().toString(36)}`,
      ownerId: ownerId || 'U-ME',
      text: text.trim(),
      targetItemId,
      mode: targetItemId ? 'append' : 'new',
      confirmed: false,
    });
    persist();
    pushToast('已添加待确认会议行动项', 'info');
  }

  // --------------------------------------------------------------------------
  // Contracts (Bi-directional Receivable/Payable + Arbitrary Batches + No Fake Data)
  // --------------------------------------------------------------------------
  function createContract(input: {
    projectId: string;
    direction?: ContractDirection;
    name: string;
    code?: string;
    vendor?: string;
    totalAmount: number;
  }): Contract {
    const id = allocateId('CT', contracts.value.map((c) => c.id));
    const total = Math.max(0, Number(input.totalAmount) || 0);
    const ct: Contract = {
      id,
      projectId: input.projectId || '',
      direction: input.direction || 'receivable',
      code: input.code?.trim() || `HT-${new Date().getFullYear()}-${id.slice(3)}`,
      version: 'V1.0',
      name: input.name.trim(),
      vendor: input.vendor?.trim() || '合作方单位',
      totalAmount: total,
      paidAmount: 0,
      signDate: todayStr(),
      clauses: [],
      // No fake 30/40/30 installments or fake vouchers! Start clean and let user add real batches.
      installments: [],
    };
    contracts.value.unshift(ct);
    selectedContractId.value = id;
    persist();
    pushToast(`已登记${ct.direction === 'payable' ? '付款' : '收款'}合同「${ct.name}」`, 'success');
    return ct;
  }

  function addContractInstallment(
    contractId: string,
    input: { name: string; amount: number | null; conditionText?: string; materialText?: string }
  ): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct || !input.name.trim()) return;
    const ins: PaymentInstallment = {
      id: `INS-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: input.name.trim(),
      amount: input.amount !== null && Number.isFinite(input.amount) ? input.amount : null,
      status: '未填写',
      conditions: input.conditionText?.trim() ? [{ text: input.conditionText.trim(), met: false }] : [],
      applyMaterials: input.materialText?.trim() ? [{ name: input.materialText.trim(), ready: false }] : [],
      extraMaterials: [],
      invoiceFiles: [],
      payments: [],
      receipts: [],
    };
    ct.installments.push(ins);
    persist();
    pushToast(`已新增批次「${ins.name}」`, 'success');
  }

  function deleteContractInstallment(contractId: string, installmentId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct) return;
    ct.installments = ct.installments.filter((i) => i.id !== installmentId);
    recalcContractPaidAmount(ct);
    persist();
    pushToast('已移除该付款批次', 'info');
  }

  function addInstallmentMaterial(
    contractId: string,
    installmentId: string,
    name: string,
    kind: 'apply' | 'extra' | 'condition' = 'apply'
  ): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !name.trim()) return;
    if (kind === 'condition') {
      ins.conditions.push({ text: name.trim(), met: false });
    } else if (kind === 'extra') {
      if (!Array.isArray(ins.extraMaterials)) ins.extraMaterials = [];
      ins.extraMaterials.push({ name: name.trim(), ready: false });
    } else {
      ins.applyMaterials.push({ name: name.trim(), ready: false });
    }
    if (ins.status === '未填写') ins.status = '准备申请中';
    persist();
  }

  function toggleInstallmentExtraMaterial(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    const item = ins?.extraMaterials?.[idx];
    if (!item) return;
    item.ready = !item.ready;
    persist();
  }

  function attachInvoiceFileToInstallment(contractId: string, installmentId: string, fileLabel: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !fileLabel.trim()) return;
    if (!Array.isArray(ins.invoiceFiles)) ins.invoiceFiles = [];
    if (!ins.invoiceFiles.includes(fileLabel.trim())) {
      ins.invoiceFiles.push(fileLabel.trim());
    }
    persist();
    pushToast(`已关联发票文件：${fileLabel.trim()}`, 'success');
  }

  function removeInvoiceFileFromInstallment(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !Array.isArray(ins.invoiceFiles)) return;
    ins.invoiceFiles.splice(idx, 1);
    persist();
  }

  function recalcContractPaidAmount(ct: Contract): void {
    let paid = 0;
    for (const ins of ct.installments) {
      paid += ins.payments.reduce((s, p) => s + p.amount, 0);
    }
    ct.paidAmount = paid;
  }

  function recordInstallmentPayment(
    contractId: string,
    installmentId: string,
    input: { date: string; amount: number; channel: string; note: string }
  ): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ct || !ins || !Number.isFinite(input.amount) || input.amount <= 0) return;
    ins.payments.push({
      date: input.date || todayStr(),
      amount: Number(input.amount),
      channel: input.channel.trim() || '银行转账',
      note: input.note.trim(),
    });
    const stagePaid = ins.payments.reduce((s, p) => s + p.amount, 0);
    if (ins.amount !== null && stagePaid >= ins.amount) {
      ins.status = '已结清';
    } else {
      ins.status = '部分收付';
    }
    recalcContractPaidAmount(ct);
    persist();
    pushToast(`已登记实付/实收流水 ¥${input.amount.toLocaleString()}`, 'success');
  }

  // --------------------------------------------------------------------------
  // Local Filesystem Relocation, Real Move/Rename, Unlink vs Trash
  // --------------------------------------------------------------------------
  async function relocateProjectRoot(projectId: string, newRootPath: string): Promise<BatchRelocateResult | null> {
    const proj = getProject(projectId);
    if (!proj || !window.desktop?.batchRelocate) return null;
    const tracked = files.value
      .filter((f) => f.projectId === projectId)
      .map((f) => ({
        id: f.id,
        name: f.name,
        folder: f.folder,
        relativePath: f.relativePath,
        sizeBytes: f.sizeBytes,
        sha256Prefix: f.sha256Prefix,
        absolutePath: f.absolutePath,
      }));

    const result = await window.desktop.batchRelocate(newRootPath, tracked);
    proj.rootPath = result.newRootPath;

    const matchedIds = new Set<string>();
    for (const m of result.matchedExact) {
      const f = files.value.find((x) => x.id === m.fileId);
      if (f) {
        f.folder = m.folder;
        f.relativePath = m.relativePath;
        f.absolutePath = m.absolutePath;
        f.name = m.name;
        f.size = m.size;
        f.sizeBytes = m.sizeBytes;
        f.mtimeMs = m.mtimeMs;
        f.updatedAt = m.updatedAt;
        f.sha256Prefix = m.sha256Prefix;
        f.status = 'ok';
        f.detectedCandidate = undefined;
        matchedIds.add(f.id);
      }
    }

    for (const u of result.unresolved) {
      const f = files.value.find((x) => x.id === u.fileId);
      if (f && !matchedIds.has(f.id)) {
        f.status = 'missing';
        f.detectedCandidate = u.candidates[0]?.absolutePath;
      }
    }

    pendingRelocation.value = result.unresolved.length > 0 ? { projectId, unresolved: result.unresolved } : null;
    void window.desktop.watchProjectDir?.(proj.id, proj.rootPath);
    persist();
    pushToast(
      `根目录已更新：自动匹配 ${result.matchedExact.length} 份文件，${result.unresolved.length} 份需人工确认`,
      result.unresolved.length > 0 ? 'warn' : 'success'
    );
    return result;
  }

  function applyRelocationCandidate(
    fileId: string,
    cand: { relativePath: string; absolutePath: string; folder: string; name: string }
  ): void {
    const f = files.value.find((x) => x.id === fileId);
    if (!f) return;
    f.relativePath = cand.relativePath;
    f.absolutePath = cand.absolutePath;
    f.folder = cand.folder;
    f.name = cand.name;
    f.status = 'ok';
    f.detectedCandidate = undefined;
    if (pendingRelocation.value) {
      pendingRelocation.value.unresolved = pendingRelocation.value.unresolved.filter((u) => u.fileId !== fileId);
      if (pendingRelocation.value.unresolved.length === 0) pendingRelocation.value = null;
    }
    persist();
    pushToast(`已确认重新关联：${cand.name}（FileID ${f.id} 与事项引用不变）`, 'success');
  }

  function batchRelocateSubfolder(projectId: string, oldPrefix: string, newPrefix: string): number {
    const proj = getProject(projectId);
    if (!proj) return 0;
    const cleanOld = oldPrefix.replace(/^\/+|\/+$/g, '');
    const cleanNew = newPrefix.replace(/^\/+|\/+$/g, '');
    if (!cleanOld || !cleanNew) return 0;
    let count = 0;
    const sep = proj.rootPath.includes('\\') ? '\\' : '/';
    for (const f of files.value) {
      if (f.projectId !== projectId) continue;
      const rel = f.relativePath || `${f.folder}/${f.name}`;
      if (rel === cleanOld || rel.startsWith(`${cleanOld}/`)) {
        const nextRel = cleanNew + rel.slice(cleanOld.length);
        f.relativePath = nextRel;
        f.folder = nextRel.includes('/') ? nextRel.split('/')[0] : '99-未归档';
        if (proj.rootPath) {
          f.absolutePath = `${proj.rootPath.replace(/[/\\]+$/, '')}${sep}${nextRel.split('/').join(sep)}`;
        }
        count += 1;
      }
    }
    if (count > 0) {
      persist();
      void syncProjectFilesFromDisk(projectId);
      pushToast(`已批量重映射子目录 ${cleanOld} → ${cleanNew}（共 ${count} 份文件）`, 'success');
    }
    return count;
  }

  async function moveOrRenameFile(fileId: string, newFolder: string, newName: string): Promise<boolean> {
    const f = files.value.find((x) => x.id === fileId);
    if (!f || !newName.trim()) return false;
    const proj = getProject(f.projectId);
    const cleanName = newName.trim();
    if (f.absolutePath && proj?.rootPath && window.desktop?.moveDiskFile) {
      const sep = proj.rootPath.includes('\\') ? '\\' : '/';
      const base = proj.rootPath.replace(/[/\\]+$/, '');
      const destAbs = newFolder && newFolder !== '99-未归档'
        ? `${base}${sep}${newFolder}${sep}${cleanName}`
        : `${base}${sep}${cleanName}`;
      try {
        const res = await window.desktop.moveDiskFile(f.absolutePath, destAbs, proj.rootPath);
        f.absolutePath = res.absolutePath;
        f.relativePath = res.relativePath;
        f.folder = res.folder;
        f.name = res.name;
        f.status = 'ok';
        persist();
        pushToast(`已在磁盘移动/重命名并同步更新关联：${res.name}`, 'success');
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '移动文件失败', 'error');
        return false;
      }
    }
    f.folder = newFolder || f.folder;
    f.name = cleanName;
    f.relativePath = `${f.folder}/${cleanName}`;
    persist();
    pushToast(`已更新文件记录名称：${cleanName}`, 'info');
    return true;
  }

  function unlinkFileRef(fileId: string): void {
    const f = files.value.find((x) => x.id === fileId);
    if (!f) return;
    files.value = files.value.filter((x) => x.id !== fileId);
    for (const w of workItems.value) {
      w.fileIds = w.fileIds.filter((id) => id !== fileId);
    }
    if (inspector.value?.type === 'file' && inspector.value.id === fileId) {
      inspector.value = null;
    }
    persist();
    pushToast(`已移除关联「${f.name}」（硬盘原始文件未删除）`, 'info');
  }

  async function trashFileAndUnlink(fileId: string): Promise<void> {
    const f = files.value.find((x) => x.id === fileId);
    if (!f) return;
    if (f.absolutePath && window.desktop?.trashDiskFile) {
      try {
        await window.desktop.trashDiskFile(f.absolutePath);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '移至系统回收站失败', 'error');
        return;
      }
    }
    unlinkFileRef(fileId);
    pushToast(`已将「${f.name}」移至系统回收站并清除关联`, 'warn');
  }

  async function syncProjectFilesFromDisk(projectId: string): Promise<{ added: number; missing: number }> {
    const proj = getProject(projectId);
    if (!proj || !proj.rootPath || !window.desktop) return { added: 0, missing: 0 };
    const scanned = await window.desktop.scanDirectory(proj.rootPath);
    const added = mergeScannedDiskFiles(projectId, scanned);

    const existingWithPaths = files.value.filter((f) => f.projectId === projectId && f.absolutePath);
    let missing = 0;
    if (existingWithPaths.length > 0 && window.desktop.checkPathsExist) {
      const checks = await window.desktop.checkPathsExist(existingWithPaths.map((f) => f.absolutePath as string));
      for (const f of existingWithPaths) {
        const exists = checks[f.absolutePath as string];
        if (exists === false) {
          f.status = 'missing';
          missing += 1;
        } else if (exists === true) {
          f.status = 'ok';
        }
      }
      persist();
    }
    return { added, missing };
  }

  function togglePinProject(projectId: string): void {
    const proj = getProject(projectId);
    if (!proj) return;
    proj.pinned = !proj.pinned;
    persist();
    pushToast(proj.pinned ? `已固定「${proj.name}」到左侧聚焦` : `已取消聚焦「${proj.name}」`, 'info');
  }

  function updateProjectRootPath(projectId: string, rootPath: string): void {
    const proj = getProject(projectId);
    if (!proj) return;
    proj.rootPath = rootPath;
    persist();
    pushToast(`已绑定本地目录：${rootPath}`, 'success');
  }

  function quickCreateWorkItem(title: string, type: WorkItemType, projectId: string | null, ownerId = 'U-ME'): WorkItem {
    const today = todayStr();
    const newId = allocateId('WI', workItems.value.map((w) => w.id));
    const targetProjId = projectId || activeProjects.value[0]?.id || '';
    const item: WorkItem = {
      id: newId,
      projectId: targetProjId,
      relatedProjectIds: [],
      type,
      title: title.trim(),
      status: '未开始',
      priority: '中',
      ownerId,
      participantIds: [],
      assignments: [],
      raisedAt: today,
      raisedPrecision: 'day',
      plannedAt: '',
      lastMovedAt: today,
      nextFollowUpAt: '',
      contractRef: null,
      summary: '通过快速录入建立，可随时补充参与人、分工、来源与合同依据。',
      sources: [{ type: '手工记录', refId: '', label: `台账快建 · ${today}`, quote: title.trim() }],
      actions: [],
      activities: [{ date: today, actor: getPerson('U-ME').name, kind: 'created', text: '一句话快速新建事项。' }],
      fileIds: [],
    };
    workItems.value.unshift(item);
    persist();
    openInspector('item', newId);
    pushToast(`已创建事项 ${newId}`, 'success');
    return item;
  }

  function updateWorkItemStatus(itemId: string, nextStatus: WorkItemStatus): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    if (nextStatus === '已终止') {
      terminatingItemId.value = itemId;
      return;
    }
    const today = todayStr();
    const prev = item.status;
    item.status = nextStatus;
    item.lastMovedAt = today;
    item.activities.unshift({
      date: today,
      actor: getPerson('U-ME').name,
      kind: 'status',
      text: `状态由「${prev}」变更为「${nextStatus}」。`,
    });
    persist();
    pushToast(`${item.id} 状态已更新为「${nextStatus}」`, 'info');
  }

  function confirmTerminateWorkItem(itemId: string, reason: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    const today = todayStr();
    item.status = '已终止';
    item.terminationReason = reason.trim();
    item.nextFollowUpAt = '';
    item.lastMovedAt = today;
    item.activities.unshift({
      date: today,
      actor: getPerson('U-ME').name,
      kind: 'terminated',
      text: `标记「已终止」：${reason.trim()}`,
    });
    terminatingItemId.value = null;
    persist();
    openInspector('item', item.id);
    pushToast(`${item.id} 已终止并保留全部历史`, 'warn');
  }

  function appendWorkItemProgress(itemId: string, text: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item || !text.trim()) return;
    const today = todayStr();
    item.activities.unshift({
      date: today,
      actor: getPerson('U-ME').name,
      kind: 'progress',
      text: text.trim(),
    });
    item.lastMovedAt = today;
    persist();
    pushToast('已追加推进记录', 'success');
  }

  function toggleWorkItemAction(itemId: string, actionId: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    const act = item?.actions.find((a) => a.id === actionId);
    if (!item || !act) return;
    act.done = !act.done;
    item.lastMovedAt = todayStr();
    persist();
  }

  function addSignal(raw: string, projectId: string, mentions: string[]): void {
    const now = new Date();
    const stamp = `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    signals.value.unshift({
      id: allocateId('SIG', signals.value.map((s) => s.id)),
      createdAt: stamp,
      projectId,
      raw,
      mentions,
      sourceHint: '全局速记 (⌃Space)',
      aiSuggestion: projectId ? '已识别归属项目，可在收件箱一键转为正式事项或选择已有事项并入。' : '建议稍后归类到具体项目。',
    });
    persist();
    pushToast('已存入信息收件箱（待梳理）', 'info');
  }

  function promoteSignalToWorkItem(signalId: string): void {
    const idx = signals.value.findIndex((s) => s.id === signalId);
    if (idx < 0) return;
    const sig = signals.value[idx];
    const cleanTitle = sig.raw.replace(/#\S+/g, '').trim().slice(0, 48);
    const item = quickCreateWorkItem(cleanTitle, '专项', sig.projectId || activeProjects.value[0]?.id || '', sig.mentions[0] || 'U-ME');
    item.status = '待确认';
    item.summary = sig.raw;
    item.sources = [{ type: '手工记录', refId: sig.id, label: `信息收件箱 · ${sig.createdAt}`, quote: sig.raw }];
    signals.value.splice(idx, 1);
    persist();
  }

  function appendSignalToExistingItem(signalId: string, targetItemId: string): boolean {
    const idx = signals.value.findIndex((s) => s.id === signalId);
    if (idx < 0) return false;
    const target = workItems.value.find((w) => w.id === targetItemId);
    if (!target) {
      pushToast('请选择要并入的目标事项', 'warn');
      return false;
    }
    const sig = signals.value[idx];
    const today = todayStr();
    target.activities.unshift({ date: today, actor: '收件箱归并', kind: 'progress', text: sig.raw });
    target.sources.push({ type: '手工记录', refId: sig.id, label: `收件箱归并 · ${sig.createdAt}`, quote: sig.raw });
    target.lastMovedAt = today;
    signals.value.splice(idx, 1);
    persist();
    openInspector('item', target.id, 'timeline');
    pushToast(`已归并至 ${target.id} · ${target.title.slice(0, 14)}`, 'success');
    return true;
  }

  function dropSignal(signalId: string): void {
    signals.value = signals.value.filter((s) => s.id !== signalId);
    persist();
    pushToast('已归档该条原始信息', 'info');
  }

  function confirmMeetingCandidate(meetingId: string, candidateId: string): void {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    const cand = mtg?.candidates.find((c) => c.id === candidateId);
    if (!mtg || !cand || cand.confirmed) return;
    const today = todayStr();
    if (cand.mode === 'append' && cand.targetItemId) {
      const target = workItems.value.find((w) => w.id === cand.targetItemId);
      if (target) {
        target.activities.unshift({
          date: today,
          actor: '会议行动确认',
          kind: 'meeting',
          text: `来自《${mtg.title}》：@${getPerson(cand.ownerId).name} ${cand.text}`,
        });
        target.sources.push({ type: '会议原文', refId: mtg.id, label: mtg.title, quote: cand.text });
        target.lastMovedAt = today;
      }
      cand.confirmed = true;
      persist();
      openInspector('item', cand.targetItemId, 'timeline');
      pushToast(`已将会议行动追加至 ${cand.targetItemId}`, 'success');
    } else {
      const item = quickCreateWorkItem(cand.text, '任务', mtg.projectId, cand.ownerId);
      item.summary = `由会议《${mtg.title}》确认生成的行动事项。`;
      item.sources = [{ type: '会议原文', refId: mtg.id, label: mtg.title, quote: cand.text }];
      cand.targetItemId = item.id;
      cand.confirmed = true;
      persist();
    }
  }

  function addLocalFileReference(
    projectId: string,
    folder: string,
    name: string,
    ext: string,
    absolutePath?: string,
    size = '1.0 KB',
    meta?: { relativePath?: string; sizeBytes?: number; mtimeMs?: number; sha256Prefix?: string }
  ): LocalFileRef {
    const id = allocateId('F', files.value.map((f) => f.id));
    const refItem: LocalFileRef = {
      id,
      projectId,
      folder,
      relativePath: meta?.relativePath || (folder && folder !== '99-未归档' ? `${folder}/${name}` : name),
      name,
      size,
      sizeBytes: meta?.sizeBytes,
      mtimeMs: meta?.mtimeMs,
      sha256Prefix: meta?.sha256Prefix,
      updatedAt: todayStr(),
      ext,
      status: 'ok',
      acceptanceCode: '',
      linkedItems: [],
      absolutePath,
      preview: absolutePath
        ? `本地真实路径：${absolutePath}`
        : `目录：${folder} / ${name}（未复制物理文件，仅保存路径引用）`,
    };
    files.value.unshift(refItem);
    persist();
    openInspector('file', id);
    pushToast(`已建立本地文件引用：${name}`, 'success');
    return refItem;
  }

  function relinkFile(fileId: string): void {
    const file = files.value.find((f) => f.id === fileId);
    if (!file) return;
    const newName = (file.detectedCandidate || '').split(/[/\\]/).pop() || file.name;
    file.name = newName;
    if (file.detectedCandidate) {
      file.absolutePath = file.detectedCandidate;
      if (file.detectedCandidate.includes('03-合同与付款')) file.folder = '03-合同与付款';
    }
    file.status = 'ok';
    persist();
    pushToast(`已修复路径映射：${newName}`, 'success');
  }

  function archiveUnsortedFile(fileId: string, targetFolder = '06-事项资料'): void {
    const file = files.value.find((f) => f.id === fileId);
    if (!file) return;
    file.folder = targetFolder;
    persist();
    pushToast(`已归档「${file.name}」至 ${targetFolder}`, 'info');
  }

  function mergeScannedDiskFiles(
    projectId: string,
    scanned: Array<{
      folder: string;
      relativePath?: string;
      name: string;
      size: string;
      sizeBytes?: number;
      mtimeMs?: number;
      sha256Prefix?: string;
      updatedAt: string;
      ext: string;
      absolutePath: string;
    }>
  ): number {
    let added = 0;
    for (const sf of scanned) {
      const existing = files.value.find(
        (f) =>
          f.projectId === projectId &&
          ((f.absolutePath && f.absolutePath === sf.absolutePath) ||
            (f.relativePath && sf.relativePath && f.relativePath === sf.relativePath) ||
            (f.folder === sf.folder && f.name === sf.name))
      );
      if (existing) {
        existing.absolutePath = sf.absolutePath;
        existing.relativePath = sf.relativePath || existing.relativePath;
        existing.size = sf.size;
        existing.sizeBytes = sf.sizeBytes ?? existing.sizeBytes;
        existing.mtimeMs = sf.mtimeMs ?? existing.mtimeMs;
        existing.sha256Prefix = sf.sha256Prefix ?? existing.sha256Prefix;
        existing.updatedAt = sf.updatedAt;
        existing.status = 'ok';
      } else {
        files.value.unshift({
          id: allocateId('F', files.value.map((f) => f.id)),
          projectId,
          folder: sf.folder,
          relativePath: sf.relativePath || `${sf.folder}/${sf.name}`,
          name: sf.name,
          size: sf.size,
          sizeBytes: sf.sizeBytes,
          mtimeMs: sf.mtimeMs,
          sha256Prefix: sf.sha256Prefix,
          updatedAt: sf.updatedAt,
          ext: sf.ext,
          status: 'ok',
          acceptanceCode: '',
          linkedItems: [],
          absolutePath: sf.absolutePath,
          preview: `本地真实磁盘路径：${sf.absolutePath}`,
        });
        added += 1;
      }
    }
    if (added > 0 || scanned.length > 0) persist();
    return added;
  }

  function toggleInstallmentCondition(contractId: string, installmentId: string, condIdx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !ins.conditions[condIdx]) return;
    ins.conditions[condIdx].met = !ins.conditions[condIdx].met;
    persist();
  }

  function toggleInstallmentMaterial(contractId: string, installmentId: string, matIdx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    const mat = ins?.applyMaterials[matIdx];
    if (!mat) return;
    mat.ready = !mat.ready;
    persist();
    pushToast(mat.ready ? `已标记材料就绪并保存：${mat.name}` : `已取消就绪标记并保存：${mat.name}`, 'info');
  }

  function toggleInstallmentReceipt(contractId: string, installmentId: string, recIdx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    const rec = ins?.receipts[recIdx];
    if (!rec) return;
    rec.verified = !rec.verified;
    persist();
    pushToast(rec.verified ? `已标记回单核验并保存：${rec.name}` : `已取消核验标记：${rec.name}`, 'info');
  }

  // --------------------------------------------------------------------------
  // Worklogs: Arbitrary Date + Any Person + Nullable Hours + Edit & Delete
  // --------------------------------------------------------------------------
  function syncProjectUsedDays(projectId: string): void {
    if (!projectId) return;
    const proj = getProject(projectId);
    if (!proj) return;
    const sumH = getProjectLoggedHours(projectId);
    proj.usedDays = hoursToManDays(sumH);
  }

  function addWorklog(
    projectId: string,
    itemId: string,
    hours: number | null,
    note: string,
    date: string = todayStr(),
    personId = 'U-ME'
  ): Worklog {
    const cleanDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayStr();
    const cleanHours = hours === null || hours === undefined || !Number.isFinite(hours) || hours <= 0 ? null : Number(hours);
    const wl: Worklog = {
      id: allocateId('WL', worklogs.value.map((w) => w.id)),
      date: cleanDate,
      personId: personId || 'U-ME',
      recorderId: 'U-ME',
      projectId,
      itemId,
      hours: cleanHours,
      note: note.trim(),
    };
    worklogs.value.unshift(wl);
    syncProjectUsedDays(projectId);

    if (itemId) {
      const item = workItems.value.find((w) => w.id === itemId);
      if (item) {
        if (!item.lastMovedAt || cleanDate >= item.lastMovedAt) {
          item.lastMovedAt = cleanDate;
        }
        const hrsTag = cleanHours !== null ? `[工时 ${cleanHours}h] ` : '[工作记录] ';
        item.activities.unshift({
          date: cleanDate,
          actor: getPerson(wl.personId).name,
          kind: 'progress',
          text: `${hrsTag}${wl.note}`,
        });
      }
    }
    persist();
    pushToast(
      cleanHours !== null
        ? `已登记 ${cleanDate} · ${cleanHours}h 工时`
        : `已保存 ${cleanDate} 工作记录（工时可后续补填）`,
      'success'
    );
    return wl;
  }

  function updateWorklog(
    worklogId: string,
    patch: { date?: string; personId?: string; projectId?: string; itemId?: string; hours?: number | null; note?: string }
  ): void {
    const wl = worklogs.value.find((x) => x.id === worklogId);
    if (!wl) return;
    const oldProjId = wl.projectId;
    if (patch.date && /^\d{4}-\d{2}-\d{2}$/.test(patch.date)) wl.date = patch.date;
    if (patch.personId !== undefined) wl.personId = patch.personId || 'U-ME';
    if (patch.projectId !== undefined) wl.projectId = patch.projectId;
    if (patch.itemId !== undefined) wl.itemId = patch.itemId;
    if (patch.hours !== undefined) {
      wl.hours = patch.hours === null || !Number.isFinite(patch.hours) || patch.hours <= 0 ? null : Number(patch.hours);
    }
    if (patch.note !== undefined && patch.note.trim()) wl.note = patch.note.trim();

    syncProjectUsedDays(oldProjId);
    if (wl.projectId !== oldProjId) syncProjectUsedDays(wl.projectId);
    persist();
    pushToast('已更新工作记录', 'success');
  }

  function deleteWorklog(worklogId: string): void {
    const wl = worklogs.value.find((x) => x.id === worklogId);
    if (!wl) return;
    worklogs.value = worklogs.value.filter((x) => x.id !== worklogId);
    syncProjectUsedDays(wl.projectId);
    persist();
    pushToast('已删除该条工作记录', 'info');
  }

  function freezeWeeklySnapshot(projectId: string | null = null, refDate: string = todayStr()): void {
    const week = getWeekRange(refDate);
    const weekLogs = getCurrentWeekWorklogs(projectId, refDate);
    const sumH = Number(weekLogs.reduce((s, l) => s + (l.hours ?? 0), 0).toFixed(1));
    const days = hoursToManDays(sumH);
    const projName = projectId ? getProject(projectId)?.name : null;
    const scopePrefix = projName ? `[${projName}] ` : '';

    const entries = weekLogs.map((l) => ({
      date: l.date,
      personId: l.personId,
      projectId: l.projectId,
      itemId: l.itemId,
      hours: l.hours,
      note: l.note,
    }));

    const mdLines = [
      `# ${scopePrefix}周报快照 ${week.label}`,
      `- 统计周期：${week.start} ~ ${week.end}`,
      `- 已登记工时：${sumH.toFixed(1)}h（${days.toFixed(2)} 人天，按 ${hoursPerDay.value}h/人天折算）`,
      `- 记录条数：${weekLogs.length} 条`,
      '',
      '## 工作明细与来源',
      ...(entries.length
        ? entries.map((e) => {
            const pName = e.projectId ? getProject(e.projectId)?.name ?? e.projectId : '日常跨项目协调';
            const personName = getPerson(e.personId).name;
            const hrs = e.hours !== null ? `${e.hours.toFixed(1)}h` : '待补工时';
            const ref = e.itemId ? ` [${e.itemId}]` : '';
            return `- [${e.date}] ${personName} · ${pName}${ref}（${hrs}）：${e.note}`;
          })
        : ['- 本周暂无已登记记录']),
    ];

    reportSnapshots.value.unshift({
      id: `SNAP-${Date.now().toString(36)}`,
      period: `${scopePrefix}${week.label}`,
      createdAt: `${todayStr()} ${new Date().toTimeString().slice(0, 5)}`,
      totalHours: sumH,
      totalDays: days,
      hoursPerDay: hoursPerDay.value,
      summary: weekLogs.length
        ? `按本周（${week.start} 至 ${week.end}）统计 ${weekLogs.length} 条记录，已登记 ${sumH.toFixed(1)}h（${days.toFixed(2)} 人天）。`
        : `本周（${week.start} 至 ${week.end}）暂无已填报工作记录。`,
      markdown: mdLines.join('\n'),
      entries,
    });
    persist();
    pushToast(`已冻结 ${week.label} 完整周报快照（${sumH.toFixed(1)}h）`, 'success');
  }

  // --------------------------------------------------------------------------
  // AI Memory & Same-Core CLI Runner
  // --------------------------------------------------------------------------
  function askAi(question: string): void {
    const q = question.trim();
    if (!q) return;
    aiHistory.value.push({ role: 'user', text: q });
    const today = todayStr();
    const stale = workItems.value.filter(
      (w) => (daysBetween(w.lastMovedAt, today) ?? 0) >= 14 && w.status !== '已完成' && w.status !== '已终止'
    );
    const terminatedOrPaused = workItems.value.filter((w) => w.status === '已搁置' || w.status === '已终止');

    if (workItems.value.length === 0 && projects.value.length === 0) {
      aiHistory.value.push({
        role: 'assistant',
        text: '当前工作区为纯净生产状态，还没有录入项目或事项。点击「+ 新建项目」绑定本地目录后，我即可基于你的真实资料提供溯源分析。',
        cites: [],
      });
      return;
    }

    if (q.includes('领导') || q.includes('搁置') || q.includes('终止')) {
      aiHistory.value.push({
        role: 'assistant',
        text: terminatedOrPaused.length
          ? `共检索到 ${terminatedOrPaused.length} 项已搁置或已终止事项：\n` +
            terminatedOrPaused.map((w) => `• ${w.id} ${w.title}（${w.status}）${w.terminationReason ? ` — ${w.terminationReason}` : ''}`).join('\n')
          : '当前台账中暂无「已搁置」或「已终止」的事项。',
        cites: terminatedOrPaused.slice(0, 5).map((w) => ({ type: 'item', id: w.id, label: `${w.id} ${w.status}` })),
      });
    } else if (q.includes('14天') || q.includes('停滞')) {
      aiHistory.value.push({
        role: 'assistant',
        text: stale.length
          ? `共检测到 ${stale.length} 项超过 14 天未推进的活跃事项：\n` +
            stale.map((w) => `• ${w.id} ${w.title}（${w.status}，已 ${daysBetween(w.lastMovedAt, today)} 天未动）`).join('\n')
          : '当前所有活跃事项近期均有推进，无超过 14 天停滞项。',
        cites: stale.slice(0, 5).map((w) => ({ type: 'item', id: w.id, label: w.id })),
      });
    } else {
      const week = getWeekRange(today);
      const weekLogs = getCurrentWeekWorklogs(null, today);
      const weekH = weekLogs.reduce((s, l) => s + (l.hours ?? 0), 0);
      aiHistory.value.push({
        role: 'assistant',
        text: `当前纳管 ${activeProjects.value.length} 个活跃项目（另有 ${archivedProjects.value.length} 个已归档）、${workItems.value.length} 条滚动事项、${files.value.length} 份本地映射资料；本周（${week.label}）已登记工时 ${weekH.toFixed(1)}h（${hoursToManDays(weekH).toFixed(2)} 人天），路径失联文件 ${brokenFileCount.value} 份。`,
        cites: workItems.value.slice(0, 3).map((w) => ({ type: 'item', id: w.id, label: `${w.id} ${w.title.slice(0, 12)}` })),
      });
    }
  }

  function runCliCommand(rawCmd: string): void {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    cliLines.value.push(`$ ${cmd}`);
    const today = todayStr();
    const week = getWeekRange(today);

    if (cmd === 'help') {
      cliLines.value.push(
        '可用同源命令（终端可运行 pnpm run pmbook -- <命令> 直接操作 SQLite）：\n' +
          '  pmbook items stale --days 14              查询长期未推进事项\n' +
          '  pmbook resources inventory                盘点本地资料与失联引用\n' +
          '  pmbook people load [--all]                汇总人员池本周(或全部)已登记工时\n' +
          '  pmbook reports preview                    生成本周带来源引用的周报草稿\n' +
          '  clear                                     清屏'
      );
    } else if (cmd === 'clear') {
      cliLines.value = [];
    } else if (cmd.includes('items stale')) {
      const daysMatch = /--days\s+(\d+)/.exec(cmd);
      const minDays = daysMatch ? Number(daysMatch[1]) : 14;
      const list = workItems.value.filter(
        (w) => (daysBetween(w.lastMovedAt, today) ?? 0) >= minDays && w.status !== '已完成' && w.status !== '已终止'
      );
      cliLines.value.push(
        JSON.stringify(
          list.map((w) => ({ id: w.id, status: w.status, staleDays: daysBetween(w.lastMovedAt, today), title: w.title })),
          null,
          2
        )
      );
    } else if (cmd.includes('resources inventory')) {
      cliLines.value.push(
        JSON.stringify(
          {
            activeProjects: activeProjects.value.length,
            totalFiles: files.value.length,
            unsorted99: files.value.filter((f) => f.folder === '99-未归档').length,
            brokenLinks: files.value.filter((f) => f.status === 'missing').map((f) => ({ id: f.id, name: f.name })),
          },
          null,
          2
        )
      );
    } else if (cmd.includes('people load')) {
      const targetLogs = cmd.includes('--all') ? worklogs.value : getCurrentWeekWorklogs(null, today);
      const map: Record<string, number> = {};
      targetLogs.forEach((l) => {
        if (typeof l.hours === 'number') map[l.personId] = (map[l.personId] || 0) + l.hours;
      });
      const scopeLabel = cmd.includes('--all') ? '全部历史' : `本周 ${week.label}`;
      cliLines.value.push(
        Object.keys(map).length
          ? `[${scopeLabel} · 已登记工时]\n` +
              Object.entries(map)
                .map(([uid, h]) => `${getPerson(uid).name.padEnd(14, ' ')}  ${h.toFixed(1)}h  (${hoursToManDays(h).toFixed(2)} 人天)`)
                .join('\n')
          : `[${scopeLabel}] 暂无已登记工时。`
      );
    } else if (cmd.includes('reports preview')) {
      const weekLogs = getCurrentWeekWorklogs(null, today);
      const sum = weekLogs.reduce((s, l) => s + (l.hours ?? 0), 0);
      cliLines.value.push(
        `# 周报草稿 (${week.label})\n- 统计区间：${week.start} ~ ${week.end}\n- 本周记录：${weekLogs.length} 条 · 已登记 ${sum.toFixed(1)}h (${hoursToManDays(sum).toFixed(2)} 人天)`
      );
    } else {
      cliLines.value.push(`未知命令：${cmd}（输入 help 查看可用命令）`);
    }
  }

  return {
    projects,
    people,
    workItems,
    signals,
    meetings,
    files,
    contracts,
    worklogs,
    reportSnapshots,
    notifications,
    hoursPerDay,
    idSequences,
    isSampleMode,
    saveError,
    backups,
    pendingRelocation,
    theme,
    railCollapsed,
    tabs,
    activeTabId,
    inspector,
    inspectorWidth,
    aiOpen,
    cliOpen,
    notifOpen,
    quickCaptureOpen,
    cmdPaletteOpen,
    newProjectModalOpen,
    terminatingItemId,
    selectedMeetingId,
    selectedContractId,
    storagePath,
    toasts,
    aiHistory,
    cliLines,
    activeTab,
    scopedProject,
    activeProjects,
    archivedProjects,
    pinnedProjects,
    unreadNotificationCount,
    meetingLeftoverCount,
    brokenFileCount,
    hydrate,
    enterSampleWorkspace,
    exitSampleWorkspace,
    clearToEmptyWorkspace,
    loadSampleWorkspace,
    resetDemoData,
    exportBackup,
    migrateDatabaseDirectory,
    setHoursPerDay,
    getProject,
    getPerson,
    getStatusMeta,
    getScopedItems,
    getAttentionItems,
    getCurrentWeekWorklogs,
    getProjectLoggedHours,
    getProjectUsedDays,
    hoursToManDays,
    isMeetingCandidateUnresolved,
    pushToast,
    markAllNotificationsRead,
    clearNotifications,
    navigate,
    openInNewTab,
    closeTab,
    openInspector,
    closeInspector,
    toggleTheme,
    createProject,
    archiveProject,
    restoreProject,
    deleteProject,
    addProjectMember,
    removeProjectMember,
    createPerson,
    deletePerson,
    toggleWorkItemParticipant,
    addWorkItemAssignment,
    updateWorkItemAssignmentStatus,
    removeWorkItemAssignment,
    updateWorkItemDevStage,
    toggleWorkItemRelatedProject,
    createMeeting,
    addMeetingCandidate,
    createContract,
    addContractInstallment,
    deleteContractInstallment,
    addInstallmentMaterial,
    toggleInstallmentExtraMaterial,
    attachInvoiceFileToInstallment,
    removeInvoiceFileFromInstallment,
    recordInstallmentPayment,
    relocateProjectRoot,
    applyRelocationCandidate,
    batchRelocateSubfolder,
    moveOrRenameFile,
    unlinkFileRef,
    trashFileAndUnlink,
    syncProjectFilesFromDisk,
    togglePinProject,
    updateProjectRootPath,
    quickCreateWorkItem,
    updateWorkItemStatus,
    confirmTerminateWorkItem,
    appendWorkItemProgress,
    toggleWorkItemAction,
    addSignal,
    promoteSignalToWorkItem,
    appendSignalToExistingItem,
    dropSignal,
    confirmMeetingCandidate,
    addLocalFileReference,
    relinkFile,
    archiveUnsortedFile,
    mergeScannedDiskFiles,
    toggleInstallmentCondition,
    toggleInstallmentMaterial,
    toggleInstallmentReceipt,
    addWorklog,
    updateWorklog,
    deleteWorklog,
    freezeWeeklySnapshot,
    askAi,
    runCliCommand,
    isDateInWeek,
    getWeekRange,
    PM_TODAY,
  };
});
