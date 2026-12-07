import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import {
  createDefaultWorkspaceConfig,
  createEmptyWorkspace,
  createSeedWorkspace,
  DEFAULT_PROJECT_ROLES,
  DEFAULT_WORK_CATEGORIES,
  PM_LIFECYCLE_FOLDERS,
  PM_STATUSES,
  PM_TODAY,
} from '@/data/seed';
import {
  filterItemsInCurrentWeek,
  getWeekRange,
  isDateInWeek,
  parseLocalDate,
  todayLocalStr,
} from '@/utils/week';
import {
  getEffectiveLastMovedAt,
  getEffectiveStaleDays,
  isPlannedWorklog,
  isStrictYmd,
} from '@/utils/itemActivity';
import type {
  AiMessage,
  AppNotification,
  AssignmentStatus,
  AttachmentCategory,
  BatchAttachment,
  ConfirmDialogState,
  Contract,
  ContractDirection,
  ContractRef,
  ContractTeam,
  FreeNote,
  HolidayRule,
  InspectorState,
  LocalFileRef,
  Meeting,
  MeetingCandidate,
  MeetingMediaFile,
  Milestone,
  MilestoneStatus,
  NotificationLevel,
  PaymentInstallment,
  Person,
  PersistedWorkspaceData,
  PriorityLevel,
  Project,
  ProjectRole,
  ReportSnapshot,
  RiskItem,
  RiskKind,
  RouteKey,
  SavedItemView,
  SignalCapture,
  SourceRef,
  StatusMeta,
  ToastItem,
  WorkItem,
  WorkItemStatus,
  WorkItemType,
  Worklog,
  WorklogEntryType,
  WorkspaceConfig,
  WorkspaceTab,
} from '@/types/pmbook';
import { rebaseInFlightAfterMerge } from '@/utils/rebaseInFlight';
import type { BackupInfo } from '../../electron/db';
import type { BatchRelocateResult, RelocationCandidate, ScannedDiskFile } from '../../electron/filesystem';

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

/** An unknown last movement is not evidence that the item has stalled. */
export function getWorkItemStaleDays(
  item: Pick<
    WorkItem,
    'lastMovedAt' | 'nonWorklogMovedAt' | 'statusUpdatedAt' | 'completedAt' | 'activities' | 'assignments'
  >,
  refStr: string = todayStr(),
  worklogById?: ReadonlyMap<string, Pick<Worklog, 'entryType' | 'date'>>
): number | null {
  return getEffectiveStaleDays(item, refStr, worklogById);
}

export function routeLabel(route: RouteKey): string {
  const map: Record<RouteKey, string> = {
    cockpit: '指挥中心',
    projects: '项目矩阵',
    inbox: '收件箱',
    notes: '自由笔记',
    items: '事项台账',
    milestones: '里程碑',
    risks: '风险与问题',
    meetings: '会议纪要',
    people: '人员池',
    calendar: '个人日历',
    'hours-dashboard': '工时看板',
    'project-analytics': '多维分析',
    reports: '周月报中心',
    files: '本地资料',
    contracts: '合同付款',
    worklogs: '工作与工时',
    settings: '系统配置',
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
  const notes = ref<FreeNote[]>([]);
  const milestones = ref<Milestone[]>([]);
  const risks = ref<RiskItem[]>([]);
  const workspaceConfig = ref<WorkspaceConfig>(createDefaultWorkspaceConfig());
  const confirmDialog = ref<ConfirmDialogState | null>(null);

  const hoursPerDay = ref<number>(8);
  const idSequences = ref<Record<string, number>>({});
  const isSampleMode = ref<boolean>(false);
  const saveError = ref<string>('');
  const backups = ref<BackupInfo[]>([]);
  const pendingRelocation = ref<{ projectId: string; unresolved: RelocationCandidate[] } | null>(null);
  const projectScanWarnings = ref<
    Record<string, { scanError?: string; truncated?: boolean; reasons: string[]; scannedAt: string }>
  >({});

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
  const currentDate = ref<string>(todayStr());

  function refreshCurrentDate(): void {
    const next = todayStr();
    if (currentDate.value !== next) {
      currentDate.value = next;
    }
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', refreshCurrentDate);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refreshCurrentDate();
      });
    }
    const timer = window.setInterval(refreshCurrentDate, 60_000);
    if (typeof timer === 'object' && timer && 'unref' in timer && typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
  }

  const worklogById = computed<Map<string, Worklog>>(() => {
    const map = new Map<string, Worklog>();
    for (const wl of worklogs.value) map.set(wl.id, wl);
    return map;
  });

  function getItemEffectiveLastMovedAt(item: WorkItem, asOfDate: string = currentDate.value): string {
    return getEffectiveLastMovedAt(item, asOfDate, worklogById.value);
  }

  function getItemStaleDays(item: WorkItem, asOfDate: string = currentDate.value): number | null {
    return getEffectiveStaleDays(item, asOfDate, worklogById.value);
  }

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
  let saveInFlight: Promise<boolean> | null = null;
  let pendingResave = false;
  let localMutationSeq = 0;
  let lastSyncedMutationSeq = 0;
  let listenersBound = false;
  let lastSyncedRevision: number | undefined;
  let lastSyncedSnapshot: PersistedWorkspaceData | null = null;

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
        notes: notes.value,
        milestones: milestones.value,
        risks: risks.value,
        workspaceConfig: workspaceConfig.value,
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
    if (Array.isArray(data.workItems)) {
      workItems.value = data.workItems.map((w) => ({
        ...w,
        relatedProjectIds: Array.isArray(w.relatedProjectIds) ? w.relatedProjectIds : [],
        sources: Array.isArray(w.sources) ? w.sources : [],
        actions: Array.isArray(w.actions) ? w.actions : [],
        activities: Array.isArray(w.activities) ? w.activities : [],
        fileIds: Array.isArray(w.fileIds) ? w.fileIds : [],
      }));
    }
    if (Array.isArray(data.signals)) signals.value = data.signals;
    if (Array.isArray(data.meetings)) meetings.value = data.meetings;
    if (Array.isArray(data.files)) files.value = data.files;
    if (Array.isArray(data.contracts)) contracts.value = data.contracts;
    if (Array.isArray(data.worklogs)) worklogs.value = data.worklogs;
    if (Array.isArray(data.reportSnapshots)) reportSnapshots.value = data.reportSnapshots;
    if (Array.isArray(data.notifications)) notifications.value = data.notifications;
    if (Array.isArray(data.notes)) notes.value = data.notes;
    else if (!data.notes) notes.value = [];
    if (Array.isArray(data.milestones)) milestones.value = data.milestones;
    else if (!data.milestones) milestones.value = [];
    if (Array.isArray(data.risks)) risks.value = data.risks;
    else if (!data.risks) risks.value = [];
    if (data.workspaceConfig && typeof data.workspaceConfig === 'object') {
      const defaults = createDefaultWorkspaceConfig();
      const savedHolidays =
        data.workspaceConfig.holidays && typeof data.workspaceConfig.holidays === 'object'
          ? data.workspaceConfig.holidays
          : {};
      const deletedSet = new Set<string>(
        Array.isArray(data.workspaceConfig.deletedHolidayDates) ? data.workspaceConfig.deletedHolidayDates : []
      );

      const mergedHolidays: Record<string, HolidayRule> = { ...savedHolidays };
      for (const [d, rule] of Object.entries(defaults.holidays)) {
        if (!Object.prototype.hasOwnProperty.call(mergedHolidays, d) && !deletedSet.has(d)) {
          mergedHolidays[d] = rule;
        }
      }

      workspaceConfig.value = {
        folderTemplates:
          Array.isArray(data.workspaceConfig.folderTemplates) && data.workspaceConfig.folderTemplates.length > 0
            ? data.workspaceConfig.folderTemplates
            : defaults.folderTemplates,
        rolePresets:
          Array.isArray(data.workspaceConfig.rolePresets) && data.workspaceConfig.rolePresets.length > 0
            ? data.workspaceConfig.rolePresets
            : defaults.rolePresets,
        workCategories:
          Array.isArray(data.workspaceConfig.workCategories) && data.workspaceConfig.workCategories.length > 0
            ? data.workspaceConfig.workCategories
            : defaults.workCategories,
        savedItemViews: Array.isArray(data.workspaceConfig.savedItemViews)
          ? data.workspaceConfig.savedItemViews
          : [],
        weeklyTargetHours:
          typeof data.workspaceConfig.weeklyTargetHours === 'number' && data.workspaceConfig.weeklyTargetHours > 0
            ? data.workspaceConfig.weeklyTargetHours
            : defaults.weeklyTargetHours,
        defaultAutoInitFolders:
          typeof data.workspaceConfig.defaultAutoInitFolders === 'boolean'
            ? data.workspaceConfig.defaultAutoInitFolders
            : defaults.defaultAutoInitFolders,
        holidays: mergedHolidays,
        deletedHolidayDates: [...deletedSet],
      };
    } else {
      workspaceConfig.value = createDefaultWorkspaceConfig();
    }
    if (typeof data.hoursPerDay === 'number' && data.hoursPerDay > 0) hoursPerDay.value = data.hoursPerDay;
    if (data.idSequences && typeof data.idSequences === 'object') idSequences.value = { ...data.idSequences };
    if (data.theme === 'light' || data.theme === 'dark') theme.value = data.theme;
    if (Array.isArray(data.tabs) && data.tabs.length > 0) tabs.value = data.tabs;
    if (typeof data.activeTabId === 'string') activeTabId.value = data.activeTabId;
    if (!selectedMeetingId.value && meetings.value[0]) selectedMeetingId.value = meetings.value[0].id;
    if (!selectedContractId.value && contracts.value[0]) selectedContractId.value = contracts.value[0].id;
    document.documentElement.setAttribute('data-theme', theme.value);
  }

  function notifyMergeOutcome(
    conflictList: Array<{ collection: string; id: string; field: string; cliValue?: unknown; desktopValue?: unknown }>
  ): void {
    if (conflictList.length > 0) {
      const sample = conflictList
        .slice(0, 2)
        .map((c) => {
          const cliVal =
            c.cliValue !== undefined
              ? `（CLI原值：${String(typeof c.cliValue === 'string' ? c.cliValue : JSON.stringify(c.cliValue)).slice(0, 36)}）`
              : '';
          return `${c.id}.${c.field}${cliVal}`;
        })
        .join('、');
      // Full conflict record is durably persisted in SQLite `notifications` by `saveWorkspaceSafe`;
      // show transient toast here without duplicating persisted notification entry.
      const toastId = `toast-conflict-${Date.now()}`;
      toasts.value.push({
        id: toastId,
        level: 'warn',
        message: `检测到 ${conflictList.length} 处同字段并发冲突：${sample}${conflictList.length > 2 ? ' 等' : ''}。已保留桌面端修改，完整 CLI 原值已写入通知历史`,
      });
      setTimeout(() => {
        toasts.value = toasts.value.filter((t) => t.id !== toastId);
      }, 6000);
    } else {
      pushToast('检测到外部 CLI 并发写入，已完成无冲突自动合并', 'info');
    }
  }

  function applyUiSelectionRemaps(remaps: Record<string, Record<string, string>> | undefined): void {
    if (!remaps) return;
    if (inspector.value) {
      const col =
        inspector.value.type === 'item'
          ? 'workItems'
          : inspector.value.type === 'person'
            ? 'people'
            : 'files';
      const mapped = remaps[col]?.[inspector.value.id];
      if (mapped) {
        inspector.value = { ...inspector.value, id: mapped };
      }
    }
    if (terminatingItemId.value && remaps.workItems?.[terminatingItemId.value]) {
      terminatingItemId.value = remaps.workItems[terminatingItemId.value];
    }
    if (selectedMeetingId.value && remaps.meetings?.[selectedMeetingId.value]) {
      selectedMeetingId.value = remaps.meetings[selectedMeetingId.value];
    }
    if (selectedContractId.value && remaps.contracts?.[selectedContractId.value]) {
      selectedContractId.value = remaps.contracts[selectedContractId.value];
    }
    if (remaps.projects) {
      for (const tab of tabs.value) {
        if (tab.projectId && remaps.projects[tab.projectId]) {
          tab.projectId = remaps.projects[tab.projectId];
        }
      }
    }
  }

  async function executeSingleSave(): Promise<boolean> {
    const sentSeq = localMutationSeq;
    const sampleMode = isSampleMode.value;
    const sentPayload = serializeWorkspace();
    const sentBaseRevision = lastSyncedRevision;
    const sentBaseSnapshot = lastSyncedSnapshot;

    if (window.desktop?.saveWorkspace) {
      try {
        const res = await window.desktop.saveWorkspace(sentPayload, {
          sampleMode,
          baseRevision: sentBaseRevision,
          baseSnapshot: sentBaseSnapshot ?? undefined,
        });

        // Ignore stale save response if user switched between sample & prod workspace mid-flight
        if (sampleMode !== isSampleMode.value) {
          return true;
        }

        saveError.value = '';
        const dirtyDuringSave = localMutationSeq !== sentSeq;

        if (res?.merged && res.data && typeof res.data === 'object') {
          const mergedData = res.data as Partial<PersistedWorkspaceData>;
          const conflictList = Array.isArray(res.conflicts) ? res.conflicts : [];

          if (!dirtyDuringSave) {
            applyWorkspaceData(mergedData);
            applyUiSelectionRemaps(res.idRemaps);
            if (typeof res.revision === 'number') {
              lastSyncedRevision = res.revision;
            }
            lastSyncedSnapshot = serializeWorkspace();
            lastSyncedMutationSeq = sentSeq;
            notifyMergeOutcome(conflictList);
          } else {
            // Local mutations happened while saveWorkspace was in-flight (e.g. Item B created while Item A was merging with CLI).
            // NEVER overwrite live state with stale merged `res.data`!
            // Rebase `sentPayload` (and live IDs + open UI selections if Save 1 remapped colliding IDs), then immediately queue a follow-up 3-way merge save.
            const liveNow = serializeWorkspace();
            const { rebasedSent, rebasedLive, liveChanged, uiIdRemaps } = rebaseInFlightAfterMerge(
              sentPayload,
              liveNow,
              res.idRemaps,
              mergedData
            );
            if (liveChanged) {
              applyWorkspaceData(rebasedLive);
              applyUiSelectionRemaps(uiIdRemaps);
            }
            lastSyncedSnapshot = rebasedSent;
            // Ensure next save sees baseRevision !== res.revision so SQLite executes 3-way merge against `res.data`
            if (typeof res.revision === 'number') {
              lastSyncedRevision =
                sentBaseRevision !== undefined && sentBaseRevision !== res.revision
                  ? sentBaseRevision
                  : res.revision - 1;
            }
            if (conflictList.length > 0) {
              notifyMergeOutcome(conflictList);
            }
            pendingResave = true;
          }
        } else {
          if (typeof res?.revision === 'number') {
            lastSyncedRevision = res.revision;
          }
          lastSyncedSnapshot = sentPayload;
          if (!dirtyDuringSave) {
            lastSyncedMutationSeq = sentSeq;
          } else {
            pendingResave = true;
          }
        }
        return true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '未知存储错误';
        saveError.value = `数据库写入失败：${msg}`;
        pushToast(`保存失败：${msg}（原数据未丢弃，请检查磁盘权限）`, 'error');
        return false;
      }
    }

    try {
      const key = sampleMode ? SAMPLE_STORAGE_KEY : LOCAL_STORAGE_KEY;
      localStorage.setItem(key, JSON.stringify(sentPayload));
      lastSyncedSnapshot = sentPayload;
      if (localMutationSeq === sentSeq) {
        lastSyncedMutationSeq = sentSeq;
      } else {
        pendingResave = true;
      }
      saveError.value = '';
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '存储空间不足';
      saveError.value = `本地存储失败：${msg}`;
      pushToast(`保存失败：${msg}`, 'error');
      return false;
    }
  }

  function runSaveDrain(): Promise<boolean> {
    if (saveInFlight) {
      pendingResave = true;
      return saveInFlight;
    }
    const loop = (async () => {
      let allOk = true;
      do {
        pendingResave = false;
        const ok = await executeSingleSave();
        if (!ok) {
          allOk = false;
          pendingResave = false;
          break;
        }
      } while (pendingResave || localMutationSeq !== lastSyncedMutationSeq);
      return allOk;
    })();

    saveInFlight = loop;
    void loop.finally(() => {
      if (saveInFlight === loop) saveInFlight = null;
    });
    return loop;
  }

  function persist(): void {
    localMutationSeq += 1;
    document.documentElement.setAttribute('data-theme', theme.value);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void runSaveDrain();
    }, 120);
  }

  // The dev launcher and callers wait for ALL queued & in-flight saves (including post-merge follow-up saves) to settle.
  async function flushPendingPersistence(): Promise<boolean> {
    while (true) {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        pendingResave = true;
      }
      if (saveInFlight) {
        const ok = await saveInFlight;
        if (!ok) return false;
        continue;
      }
      if (pendingResave || localMutationSeq !== lastSyncedMutationSeq) {
        const ok = await runSaveDrain();
        if (!ok) return false;
        continue;
      }
      break;
    }
    return !saveError.value;
  }

  async function hydrate(sampleMode = false, options?: { autoRefresh?: boolean }): Promise<void> {
    const startSeq = localMutationSeq;
    isSampleMode.value = sampleMode;
    if (window.desktop?.loadWorkspace) {
      try {
        const res = await window.desktop.loadWorkspace({ sampleMode });
        if (options?.autoRefresh && (localMutationSeq !== startSeq || saveTimer !== null || saveInFlight !== null)) {
          // Local edits started while external auto-refresh was in-flight; merge via save drain instead of overwriting!
          void runSaveDrain();
          return;
        }
        if (res.storagePath) storagePath.value = res.storagePath;
        if (Array.isArray(res.backups)) backups.value = res.backups;

        if (!listenersBound) {
          listenersBound = true;
          window.desktop.onExternalWorkspaceChange?.((info) => {
            if (info.sampleMode !== isSampleMode.value) return;
            const currentSerialized = JSON.stringify(serializeWorkspace());
            const lastSerialized = lastSyncedSnapshot ? JSON.stringify(lastSyncedSnapshot) : '';
            const hasLocalUnsaved =
              saveTimer !== null ||
              saveInFlight !== null ||
              pendingResave ||
              localMutationSeq !== lastSyncedMutationSeq ||
              (Boolean(lastSyncedSnapshot) && currentSerialized !== lastSerialized);
            if (hasLocalUnsaved) {
              // Flush via serialized 3-way merge instead of clobbering unsaved or in-flight edits!
              if (saveTimer) {
                clearTimeout(saveTimer);
                saveTimer = null;
              }
              pendingResave = true;
              void runSaveDrain();
            } else {
              void hydrate(isSampleMode.value, { autoRefresh: true }).then(() => {
                pushToast('检测到外部 CLI 写入 SQLite，已自动刷新数据', 'info');
              });
            }
          });
          window.desktop.onProjectDirChanged?.((info) => {
            void syncProjectFilesFromDisk(info.projectId);
          });
        }

        if (res.data) {
          const loaded = res.data as Partial<PersistedWorkspaceData>;
          applyWorkspaceData(loaded);
          lastSyncedRevision = typeof loaded.revision === 'number' ? loaded.revision : undefined;
          lastSyncedSnapshot = serializeWorkspace();
          lastSyncedMutationSeq = localMutationSeq;
          saveError.value = '';
          // Watch all active projects with bound root paths for live external file changes
          if (window.desktop?.watchProjectDir) {
            for (const p of projects.value) {
              if (!p.archived && p.rootPath) {
                void window.desktop.watchProjectDir(p.id, p.rootPath);
              }
            }
          }
          return;
        }
        // Empty DB: initialize with sample seed ONLY when in sampleMode, otherwise clean empty production DB
        const fresh = sampleMode ? createSeedWorkspace() : createEmptyWorkspace();
        applyWorkspaceData(fresh);
        lastSyncedRevision = undefined;
        lastSyncedSnapshot = null;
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
    } catch {
      // Ignore corrupt browser preview localStorage and fall back to fresh workspace
    }
    const fresh = sampleMode ? createSeedWorkspace() : createEmptyWorkspace();
    applyWorkspaceData(fresh);
    persist();
  }

  // Isolated Sample Workspace — NEVER overwrites real pmbook.db!
  async function enterSampleWorkspace(): Promise<void> {
    await flushPendingPersistence();
    inspector.value = null;
    await hydrate(true);
    pushToast('已切换到隔离示例工作区（真实数据完好保留，随时可一键切回）', 'info');
  }

  async function exitSampleWorkspace(): Promise<void> {
    await flushPendingPersistence();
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
    try {
      const res = await window.desktop.migrateDbDir();
      if (res?.migrated) {
        storagePath.value = res.dbPath;
        pushToast(`数据库已安全迁移至：${res.dbPath}`, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '迁移数据库失败';
      pushToast(msg, 'error');
    }
  }

  function setHoursPerDay(val: number): void {
    if (!Number.isFinite(val) || val <= 0 || val > 24) return;
    hoursPerDay.value = Number(val);
    for (const p of projects.value) {
      if (worklogs.value.some((wl) => wl.projectId === p.id)) {
        syncProjectUsedDays(p.id);
      }
    }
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
  const activePeople = computed<Person[]>(() => people.value.filter((p) => !p.archived));
  const archivedPeople = computed<Person[]>(() => people.value.filter((p) => p.archived));
  const pinnedProjects = computed<Project[]>(() => projects.value.filter((p) => p.pinned && !p.archived));
  const allProjectRoles = computed<string[]>(() => {
    const set = new Set<string>(
      workspaceConfig.value.rolePresets.length > 0 ? workspaceConfig.value.rolePresets : DEFAULT_PROJECT_ROLES
    );
    for (const p of projects.value) {
      if (p.myRole && p.myRole.trim()) set.add(p.myRole.trim());
    }
    return [...set];
  });
  const openRiskCount = computed<number>(() =>
    risks.value.filter((r) => r.status !== '已关闭' && r.status !== '已缓解').length
  );
  const activeMilestoneCount = computed<number>(() =>
    milestones.value.filter((m) => m.status !== '已完成').length
  );
  const unreadNotificationCount = computed<number>(() => notifications.value.filter((n) => !n.read).length);

  function isMeetingCandidateUnresolved(cand: MeetingCandidate): boolean {
    if (!cand.confirmed) return true;
    if (!cand.targetItemId) return true;
    const linked = workItems.value.find((w) => w.id === cand.targetItemId);
    if (!linked) return true;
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
    const today = currentDate.value;
    const archivedIds = new Set(archivedProjects.value.map((p) => p.id));
    return getScopedItems(projectId).filter((w) => {
      if (w.status === '已完成' || w.status === '已终止') return false;
      if (
        !projectId &&
        w.projectId &&
        archivedIds.has(w.projectId) &&
        !w.relatedProjectIds.some((rid) => !archivedIds.has(rid))
      ) {
        return false;
      }
      const stale = getItemStaleDays(w, today) ?? 0;
      const dueFollow = Boolean(w.nextFollowUpAt && w.nextFollowUpAt <= today);
      const dueReview = Boolean(w.reviewAt && w.reviewAt <= today);
      return w.status === '已阻塞' || w.status === '待反馈' || stale >= 14 || dueFollow || dueReview;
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

  function selectTab(tabId: string): void {
    if (!tabs.value.some((t) => t.id === tabId)) return;
    if (activeTabId.value === tabId) return;
    activeTabId.value = tabId;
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
    budgetDays?: number | null;
    rootPath?: string;
    color?: string;
    initFolders?: boolean;
    skipInitialScan?: boolean;
  }): Promise<Project> {
    const palette = ['#3B5BDB', '#7C3AED', '#0D9488', '#D97706', '#2563EB', '#DC2626', '#059669'];
    const id = allocateId('P', projects.value.map((p) => p.id));
    const today = todayStr();
    const rawBudget = input.budgetDays;
    const parsedBudget =
      rawBudget === null || rawBudget === undefined || rawBudget === ('' as unknown as number)
        ? null
        : Number.isFinite(Number(rawBudget)) && Number(rawBudget) > 0
          ? Number(rawBudget)
          : null;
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
      budgetDays: parsedBudget,
      usedDays: 0,
      nextMilestone: '待设定阶段里程碑',
      members: [{ personId: 'U-ME', role: input.myRole || '项目经理', since: today }],
      archived: false,
    };
    projects.value.unshift(project);

    let scannedOk = false;
    let initFailedMsg = '';
    let truncationNote = '';
    if (project.rootPath && window.desktop && !input.skipInitialScan) {
      if (input.initFolders) {
        try {
          await window.desktop.initProjectFolders(project.rootPath, [...workspaceConfig.value.folderTemplates]);
        } catch (err) {
          initFailedMsg = err instanceof Error ? err.message : '本地目录初始化失败';
        }
      }
      if (!initFailedMsg) {
        try {
          if (window.desktop.scanDirectoryWithStats) {
            const scanRes = await window.desktop.scanDirectoryWithStats(project.rootPath);
            mergeScannedDiskFiles(project.id, scanRes.files);
            if (scanRes.truncated) {
              truncationNote = scanRes.reasons.join('；');
              projectScanWarnings.value[project.id] = {
                truncated: true,
                reasons: scanRes.reasons,
                scannedAt: todayStr(),
              };
            } else {
              delete projectScanWarnings.value[project.id];
            }
          } else {
            const scanned = await window.desktop.scanDirectory(project.rootPath);
            mergeScannedDiskFiles(project.id, scanned);
          }
          void window.desktop.watchProjectDir?.(project.id, project.rootPath);
          scannedOk = true;
        } catch (err) {
          initFailedMsg = err instanceof Error ? err.message : '本地目录扫描失败';
          projectScanWarnings.value[project.id] = {
            scanError: initFailedMsg,
            reasons: [initFailedMsg],
            scannedAt: todayStr(),
          };
        }
      }
    }

    persist();
    openInNewTab('files', project.id);
    if (initFailedMsg) {
      pushToast(`项目「${project.name}」已创建，但本地目录处理失败：${initFailedMsg}`, 'warn');
    } else if (truncationNote) {
      pushToast(`已创建项目「${project.name}」，但目录扫描不完整：${truncationNote}`, 'warn');
    } else {
      pushToast(`已创建项目「${project.name}」${scannedOk ? '并完成本地目录扫描' : ''}`, 'success');
    }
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

  function updateProject(
    projectId: string,
    patch: Partial<
      Pick<Project, 'name' | 'code' | 'client' | 'myRole' | 'phase' | 'health' | 'progress' | 'budgetDays' | 'color'>
    >
  ): void {
    const proj = getProject(projectId);
    if (!proj) return;
    if (patch.name !== undefined && patch.name.trim()) proj.name = patch.name.trim();
    if (patch.code !== undefined && patch.code.trim()) proj.code = patch.code.trim();
    if (patch.client !== undefined) proj.client = patch.client.trim() || '内部项目';
    if (patch.myRole !== undefined && patch.myRole.trim()) {
      proj.myRole = patch.myRole.trim();
      const me = proj.members.find((m) => m.personId === 'U-ME');
      if (me) me.role = proj.myRole;
    }
    if (patch.phase !== undefined && patch.phase.trim()) proj.phase = patch.phase.trim();
    if (patch.health !== undefined) proj.health = patch.health;
    if (patch.progress !== undefined) {
      const pNum = Number(patch.progress);
      if (Number.isFinite(pNum)) proj.progress = Math.max(0, Math.min(100, Math.round(pNum)));
    }
    if (patch.budgetDays !== undefined) {
      const raw = patch.budgetDays;
      proj.budgetDays =
        raw === null || !Number.isFinite(Number(raw)) || Number(raw) <= 0 ? null : Number(raw);
    }
    if (patch.color !== undefined && patch.color.trim()) proj.color = patch.color.trim();

    // Sync open workspace tabs so project name/color updates reflect immediately everywhere
    for (const tab of tabs.value) {
      if (tab.projectId === projectId) refreshTabLabel(tab);
    }
    persist();
    pushToast(`已更新项目「${proj.name}」基础信息`, 'success');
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

  function updatePerson(
    personId: string,
    patch: {
      name?: string;
      title?: string;
      dept?: string;
      capacityHours?: number;
      external?: boolean;
      tags?: string[];
    }
  ): void {
    const p = people.value.find((x) => x.id === personId);
    if (!p) return;
    if (patch.name !== undefined && patch.name.trim()) {
      p.name = patch.name.trim();
      p.short = p.name.slice(0, 1);
    }
    if (patch.title !== undefined) p.title = patch.title.trim() || '项目成员';
    if (patch.dept !== undefined) p.dept = patch.dept.trim() || '项目组';
    if (patch.external !== undefined) p.external = Boolean(patch.external);
    if (patch.capacityHours !== undefined) {
      p.capacityHours = p.external ? 0 : Math.max(0, Number(patch.capacityHours) || 0);
    } else if (p.external) {
      p.capacityHours = 0;
    }
    if (patch.tags !== undefined) p.tags = patch.tags;
    persist();
    pushToast(`已更新成员「${p.name}」档案`, 'success');
  }

  function hasPersonHistory(personId: string): boolean {
    return (
      worklogs.value.some((w) => w.personId === personId || w.recorderId === personId) ||
      workItems.value.some(
        (w) =>
          w.ownerId === personId ||
          Boolean(w.participantIds?.includes(personId)) ||
          Boolean(w.assignments?.some((a) => a.personId === personId)) ||
          w.actions.some((a) => a.ownerId === personId)
      ) ||
      projects.value.some((p) => p.members.some((m) => m.personId === personId)) ||
      meetings.value.some((m) => m.attendees.includes(personId) || m.candidates.some((c) => c.ownerId === personId)) ||
      milestones.value.some((m) => m.ownerId === personId) ||
      risks.value.some((r) => r.ownerId === personId) ||
      contracts.value.some((ct) =>
        Boolean(ct.teams?.some((t) => t.leadId === personId || t.memberIds.includes(personId)))
      ) ||
      signals.value.some((s) => s.mentions.includes(personId))
    );
  }

  function archivePerson(personId: string): void {
    if (personId === 'U-ME') return;
    const p = people.value.find((x) => x.id === personId);
    if (!p) return;
    p.archived = true;
    p.archivedAt = todayStr();
    persist();
    pushToast(`已停用/归档成员「${p.name}」（全部历史工时与事项姓名完整保留，可随时恢复）`, 'info');
  }

  function restorePerson(personId: string): void {
    const p = people.value.find((x) => x.id === personId);
    if (!p) return;
    p.archived = false;
    p.archivedAt = undefined;
    persist();
    pushToast(`已恢复成员「${p.name}」为活跃状态`, 'success');
  }

  function deletePerson(personId: string): void {
    if (personId === 'U-ME') return;
    if (hasPersonHistory(personId)) {
      archivePerson(personId);
      return;
    }
    people.value = people.value.filter((p) => p.id !== personId);
    if (inspector.value?.type === 'person' && inspector.value.id === personId) {
      inspector.value = null;
    }
    persist();
    pushToast('该成员无任何历史关联记录，已从人员池移除', 'info');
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
    markNonWorklogMove(item, todayStr());
    persist();
  }

  function addWorkItemAssignment(itemId: string, personId: string, task: string, dueDate = ''): void {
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
      ...(dueDate.trim() ? { dueDate: dueDate.trim() } : {}),
      updatedAt: todayStr(),
    });
    markNonWorklogMove(item, todayStr());
    persist();
    pushToast(`已为 ${getPerson(personId).name} 添加分工`, 'success');
  }

  function updateWorkItemAssignmentStatus(itemId: string, assignmentId: string, status: AssignmentStatus): void {
    const item = workItems.value.find((w) => w.id === itemId);
    const asg = item?.assignments?.find((a) => a.id === assignmentId);
    if (!item || !asg) return;
    asg.status = status;
    asg.updatedAt = todayStr();
    markNonWorklogMove(item, todayStr());
    persist();
  }

  function updateWorkItemAssignmentDueDate(itemId: string, assignmentId: string, dueDate: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    const asg = item?.assignments?.find((a) => a.id === assignmentId);
    if (!item || !asg) return;
    asg.dueDate = dueDate.trim() || undefined;
    asg.updatedAt = todayStr();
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
    date?: string;
    location?: string;
    notes?: string;
    attendees?: string[];
  }): Meeting {
    const id = allocateId('MTG', meetings.value.map((m) => m.id));
    const now = new Date();
    const nowLabel = `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const dateLabel = input.date?.trim() || nowLabel;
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
      createdAt: nowLabel,
      location: input.location?.trim() || '线下/线上会议',
      attendees: input.attendees && input.attendees.length ? input.attendees : ['U-ME'],
      mediaFiles: [],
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

  function updateMeeting(
    meetingId: string,
    patch: Partial<Pick<Meeting, 'title' | 'date' | 'location' | 'projectId' | 'transcriptSnippet' | 'notesHtml' | 'attendees'>>,
    options?: { silent?: boolean }
  ): void {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    if (!mtg) return;
    if (patch.title !== undefined && patch.title.trim()) mtg.title = patch.title.trim();
    if (patch.date !== undefined && patch.date.trim()) mtg.date = patch.date.trim();
    if (patch.location !== undefined) mtg.location = patch.location.trim();
    if (patch.projectId !== undefined) mtg.projectId = patch.projectId;
    if (patch.transcriptSnippet !== undefined) mtg.transcriptSnippet = patch.transcriptSnippet;
    if (patch.notesHtml !== undefined) mtg.notesHtml = patch.notesHtml;
    if (patch.attendees !== undefined && patch.attendees.length > 0) mtg.attendees = patch.attendees;
    persist();
    if (!options?.silent) {
      pushToast(`已更新会议「${mtg.title}」信息`, 'success');
    }
  }

  function deleteMeeting(meetingId: string): void {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    if (!mtg) return;
    meetings.value = meetings.value.filter((m) => m.id !== meetingId);
    if (selectedMeetingId.value === meetingId) {
      selectedMeetingId.value = meetings.value[0]?.id ?? '';
    }
    persist();
    pushToast(`已删除会议「${mtg.title}」（已转化的事项与历史完整保留）`, 'info');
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

  function updateContract(
    contractId: string,
    patch: {
      projectId?: string;
      direction?: ContractDirection;
      code?: string;
      version?: string;
      name?: string;
      vendor?: string;
      totalAmount?: number;
      signDate?: string;
    }
  ): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct) return;
    if (patch.name !== undefined && patch.name.trim()) ct.name = patch.name.trim();
    if (patch.code !== undefined && patch.code.trim()) ct.code = patch.code.trim();
    if (patch.vendor !== undefined) ct.vendor = patch.vendor.trim() || '合作方单位';
    if (patch.direction !== undefined) ct.direction = patch.direction;
    if (patch.projectId !== undefined) ct.projectId = patch.projectId;
    if (patch.signDate !== undefined && patch.signDate.trim()) ct.signDate = patch.signDate.trim();
    if (patch.totalAmount !== undefined && Number.isFinite(patch.totalAmount) && patch.totalAmount >= 0) {
      ct.totalAmount = Number(patch.totalAmount);
    }
    if (patch.version !== undefined && patch.version.trim()) {
      const nextVer = patch.version.trim();
      ct.version = nextVer;
      for (const w of workItems.value) {
        if (w.contractRef && w.contractRef.contractId === contractId) {
          w.contractRef = { ...w.contractRef, version: nextVer };
        }
      }
    }
    persist();
    pushToast(`已更新合同「${ct.name}」信息`, 'success');
  }

  function deleteContract(contractId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct) return;
    contracts.value = contracts.value.filter((c) => c.id !== contractId);
    for (const w of workItems.value) {
      if (w.contractRef?.contractId === contractId) {
        w.contractRef = null;
      }
    }
    if (selectedContractId.value === contractId) {
      selectedContractId.value = contracts.value[0]?.id ?? '';
    }
    persist();
    pushToast(`已删除合同「${ct.name}」并同步清理事项条款关联`, 'info');
  }

  function addContractInstallment(
    contractId: string,
    input: { name: string; amount: number | null; conditionText?: string; materialText?: string; teamName?: string }
  ): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct || !input.name.trim()) return;
    const ins: PaymentInstallment = {
      id: `INS-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: input.name.trim(),
      ...(input.teamName?.trim() ? { teamName: input.teamName.trim() } : {}),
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

  function removeInstallmentReceipt(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !Array.isArray(ins.receipts) || !ins.receipts[idx]) return;
    ins.receipts.splice(idx, 1);
    persist();
    pushToast('已移除该条回单凭证', 'info');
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
    if (result.truncated) {
      projectScanWarnings.value[projectId] = {
        truncated: true,
        reasons: result.truncationReasons,
        scannedAt: todayStr(),
      };
    } else {
      delete projectScanWarnings.value[projectId];
    }
    void window.desktop.watchProjectDir?.(proj.id, proj.rootPath);
    persist();
    pushToast(
      `根目录已更新：自动匹配 ${result.matchedExact.length} 份文件，${result.unresolved.length} 份需人工确认${result.truncated ? `；扫描不完整：${result.truncationReasons.join('；')}` : ''}`,
      result.unresolved.length > 0 || result.truncated ? 'warn' : 'success'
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
      const destAbs = newFolder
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

  function toggleWorkItemFileLink(itemId: string, fileId: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    const f = files.value.find((x) => x.id === fileId);
    if (!item || !f) return;
    if (!Array.isArray(item.fileIds)) item.fileIds = [];
    if (!Array.isArray(f.linkedItems)) f.linkedItems = [];
    const isLinked = item.fileIds.includes(fileId) || f.linkedItems.includes(itemId);
    if (isLinked) {
      item.fileIds = item.fileIds.filter((id) => id !== fileId);
      f.linkedItems = f.linkedItems.filter((id) => id !== itemId);
      persist();
      pushToast(`已解除 ${itemId} 与文件「${f.name}」的关联`, 'info');
    } else {
      if (!item.fileIds.includes(fileId)) item.fileIds.push(fileId);
      if (!f.linkedItems.includes(itemId)) f.linkedItems.push(itemId);
      persist();
      pushToast(`已将文件「${f.name}」关联至 ${itemId}`, 'success');
    }
  }

  function unlinkFileRef(fileId: string): void {
    const f = files.value.find((x) => x.id === fileId);
    if (!f) return;
    files.value = files.value.filter((x) => x.id !== fileId);
    for (const w of workItems.value) {
      w.fileIds = w.fileIds.filter((id) => id !== fileId);
    }
    for (const ms of milestones.value) {
      if (Array.isArray(ms.fileIds) && ms.fileIds.includes(fileId)) {
        ms.fileIds = ms.fileIds.filter((id) => id !== fileId);
      }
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

  async function syncProjectFilesFromDisk(projectId: string): Promise<{
    ok: boolean;
    added: number;
    missing: number;
    scanError?: string;
    truncated?: boolean;
    truncationReasons?: string[];
  }> {
    const proj = getProject(projectId);
    if (!proj || !proj.rootPath || !window.desktop) return { ok: true, added: 0, missing: 0 };
    let added = 0;
    let scanError: string | undefined;
    let truncated = false;
    let truncationReasons: string[] = [];

    try {
      let scannedFiles: ScannedDiskFile[];
      if (window.desktop.scanDirectoryWithStats) {
        const scanRes = await window.desktop.scanDirectoryWithStats(proj.rootPath);
        scannedFiles = scanRes.files;
        truncated = scanRes.truncated;
        truncationReasons = scanRes.reasons;
      } else {
        scannedFiles = await window.desktop.scanDirectory(proj.rootPath);
      }
      added = mergeScannedDiskFiles(projectId, scannedFiles);
      if (truncated) {
        projectScanWarnings.value[projectId] = {
          truncated: true,
          reasons: truncationReasons,
          scannedAt: todayStr(),
        };
      } else {
        delete projectScanWarnings.value[projectId];
      }
    } catch (err) {
      scanError = err instanceof Error ? err.message : '扫描本地目录失败，请确认目录存在且可读';
      projectScanWarnings.value[projectId] = {
        scanError,
        reasons: [scanError],
        scannedAt: todayStr(),
      };
    }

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
    return {
      ok: !scanError,
      added,
      missing,
      ...(scanError ? { scanError } : {}),
      ...(truncated ? { truncated, truncationReasons } : {}),
    };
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
    const targetProjId = projectId !== null ? projectId : (activeProjects.value[0]?.id || '');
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
    markNonWorklogMove(item, today);
    item.statusUpdatedAt = today;
    if (nextStatus === '已完成') {
      if (prev !== '已完成') {
        item.completedAt = today;
      }
    } else if (prev === '已完成') {
      item.completedAt = undefined;
    }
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
    item.completedAt = undefined;
    item.statusUpdatedAt = today;
    item.terminationReason = reason.trim();
    item.nextFollowUpAt = '';
    markNonWorklogMove(item, today);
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
    markNonWorklogMove(item, today);
    persist();
    pushToast('已追加推进记录', 'success');
  }

  function toggleWorkItemAction(itemId: string, actionId: string): void {
    const item = workItems.value.find((w) => w.id === itemId);
    const act = item?.actions.find((a) => a.id === actionId);
    if (!item || !act) return;
    act.done = !act.done;
    markNonWorklogMove(item, todayStr());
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
    const cleanTitle = (sig.raw.replace(/#\S+/g, '').trim() || sig.raw.trim()).slice(0, 48);
    const item = quickCreateWorkItem(cleanTitle, '专项', sig.projectId || '', sig.mentions[0] || 'U-ME');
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
    markNonWorklogMove(target, today);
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
    if (cand.mode === 'append') {
      const target = workItems.value.find((w) => w.id === cand.targetItemId);
      if (!target) {
        pushToast('目标事项不存在或尚未选择，会议行动未写入台账', 'warn');
        return;
      }
      target.activities.unshift({
        date: today,
        actor: '会议行动确认',
        kind: 'meeting',
        text: `来自《${mtg.title}》：@${getPerson(cand.ownerId).name} ${cand.text}`,
      });
      target.sources.push({ type: '会议原文', refId: mtg.id, label: mtg.title, quote: cand.text });
      markNonWorklogMove(target, today);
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

  async function relinkFile(fileId: string): Promise<boolean> {
    const file = files.value.find((f) => f.id === fileId);
    if (!file) return false;

    // Step 1: Verify detectedCandidate actually exists on disk before trusting it
    if (file.detectedCandidate) {
      if (window.desktop?.checkPathsExist) {
        const checks = await window.desktop.checkPathsExist([file.detectedCandidate]);
        if (checks[file.detectedCandidate]) {
          const newName = file.detectedCandidate.split(/[/\\]/).pop() || file.name;
          file.name = newName;
          file.absolutePath = file.detectedCandidate;
          file.detectedCandidate = undefined;
          file.status = 'ok';
          file.preview = `本地真实磁盘路径：${file.absolutePath}`;
          persist();
          pushToast(`已核验并修复真实路径映射：${newName}`, 'success');
          return true;
        }
      }
    }

    // Step 2: No verified candidate — prompt user to pick the real relocated file on disk
    if (window.desktop?.selectFiles) {
      try {
        const picked = await window.desktop.selectFiles();
        if (picked.length === 0) {
          pushToast('未选择新路径，文件仍保持「失联」状态', 'warn');
          return false;
        }
        const target = picked[0];
        const proj = getProject(file.projectId);
        let rel = file.relativePath || target.name;
        let folder = file.folder;
        if (proj?.rootPath) {
          const normRoot = proj.rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
          const normAbs = target.absolutePath.replace(/\\/g, '/');
          if (normAbs.startsWith(`${normRoot}/`)) {
            rel = normAbs.slice(normRoot.length + 1);
            const parts = rel.split('/');
            folder = parts.length > 1 ? parts[0] : '99-未归档';
          }
        }
        file.name = target.name;
        file.ext = target.ext;
        file.size = target.size;
        file.sizeBytes = target.sizeBytes;
        file.mtimeMs = target.mtimeMs;
        file.updatedAt = target.updatedAt;
        file.sha256Prefix = target.sha256Prefix;
        file.absolutePath = target.absolutePath;
        file.relativePath = rel;
        file.folder = folder;
        file.detectedCandidate = undefined;
        file.status = 'ok';
        file.preview = `本地真实磁盘路径：${target.absolutePath}`;
        persist();
        pushToast(`已重新绑定本地真实文件：${target.name}`, 'success');
        return true;
      } catch {
        pushToast('选取本地文件失败，文件仍保持「失联」状态', 'error');
        return false;
      }
    }

    pushToast('未找到可用的本地候选路径，请在桌面端手动重新定位该文件（不会虚假标记为正常）', 'warn');
    return false;
  }

  async function archiveUnsortedFile(fileId: string, targetFolder = '06-事项资料'): Promise<boolean> {
    const file = files.value.find((f) => f.id === fileId);
    if (!file) return false;
    const proj = getProject(file.projectId);
    if (!proj?.rootPath) {
      pushToast('项目尚未绑定本地根目录，无法执行物理文件归档移动', 'warn');
      return false;
    }
    if (!file.absolutePath) {
      pushToast('该文件缺少本地真实路径，无法执行磁盘归档，请先重新定位文件', 'warn');
      return false;
    }
    if (!window.desktop?.moveDiskFile) {
      pushToast('物理文件归档移动仅在 Electron 桌面端可用', 'warn');
      return false;
    }
    return moveOrRenameFile(fileId, targetFolder, file.name);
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
      const existing = files.value.find((f) => {
        if (f.projectId !== projectId) return false;
        if (f.absolutePath && sf.absolutePath && f.absolutePath === sf.absolutePath) return true;
        if (f.relativePath && sf.relativePath) return f.relativePath === sf.relativePath;
        if (!f.relativePath && !sf.relativePath) return f.folder === sf.folder && f.name === sf.name;
        return false;
      });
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
    personId = 'U-ME',
    syncToItem = true,
    extra?: { workCategory?: string; entryType?: WorklogEntryType }
  ): Worklog {
    const cleanDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayStr();
    const cleanHours = hours === null || hours === undefined || !Number.isFinite(hours) || hours <= 0 ? null : Number(hours);
    const cleanCat = extra?.workCategory?.trim() || undefined;
    const cleanType = extra?.entryType || undefined;
    const linkedItemForProj = itemId ? workItems.value.find((w) => w.id === itemId) : undefined;
    const effectiveProjectId = projectId || linkedItemForProj?.projectId || '';
    const wl: Worklog = {
      id: allocateId('WL', worklogs.value.map((w) => w.id)),
      date: cleanDate,
      personId: personId || 'U-ME',
      recorderId: 'U-ME',
      projectId: effectiveProjectId,
      itemId,
      hours: cleanHours,
      ...(cleanCat ? { workCategory: cleanCat } : {}),
      ...(cleanType ? { entryType: cleanType } : {}),
      ...(syncToItem ? {} : { syncToItemProgress: false }),
      note: note.trim(),
      createdBy: 'U-ME',
      source: 'manual',
    };
    worklogs.value.unshift(wl);
    syncProjectUsedDays(effectiveProjectId);

    if (itemId && syncToItem) {
      const item = workItems.value.find((w) => w.id === itemId);
      if (item) {
        const today = todayStr();
        const isActualEffective = !isPlannedWorklog(wl) && cleanDate <= today;
        if (isActualEffective) {
          preserveNonWorklogMove(item);
          if (!item.lastMovedAt || cleanDate >= item.lastMovedAt) {
            item.lastMovedAt = cleanDate;
          }
        }
        const hrsTag = cleanHours !== null ? `[工时 ${cleanHours}h] ` : '[工作记录] ';
        item.activities.unshift({
          date: cleanDate,
          actor: getPerson(wl.personId).name,
          kind: 'progress',
          text: `${hrsTag}${wl.note}`,
          worklogId: wl.id,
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

  function markNonWorklogMove(item: WorkItem, date: string): void {
    if (!isStrictYmd(date)) return;
    if (!item.nonWorklogMovedAt || date > item.nonWorklogMovedAt) {
      item.nonWorklogMovedAt = date;
    }
    if (!item.lastMovedAt || date > item.lastMovedAt) {
      item.lastMovedAt = date;
    }
  }

  function preserveNonWorklogMove(item: WorkItem): void {
    if (!isStrictYmd(item.lastMovedAt)) return;
    const explainedByWorklog = (item.activities ?? []).some(
      (a) => Boolean(a.worklogId) && isStrictYmd(a.date) && a.date.trim() >= item.lastMovedAt
    );
    if (!explainedByWorklog && (!item.nonWorklogMovedAt || item.lastMovedAt > item.nonWorklogMovedAt)) {
      item.nonWorklogMovedAt = item.lastMovedAt;
    }
  }

  /**
   * Recomputes `item.lastMovedAt` from verifiable actual move facts up to today
   * (activities excluding planned/future worklogs, assignments, status/completion dates,
   * and nonWorklogMovedAt).
   */
  function recomputeWorkItemLastMovedAt(item: WorkItem, removedOrOldDate?: string): void {
    const today = todayStr();
    if (removedOrOldDate && item.lastMovedAt && item.lastMovedAt > removedOrOldDate && item.lastMovedAt <= today) {
      return;
    }
    const candidates: string[] = [];
    for (const act of item.activities ?? []) {
      if (act.worklogId && isPlannedWorklog(worklogById.value.get(act.worklogId))) continue;
      if (isStrictYmd(act.date) && act.date.trim() <= today) candidates.push(act.date.trim());
    }
    for (const asg of item.assignments ?? []) {
      if (isStrictYmd(asg.updatedAt) && asg.updatedAt.trim() <= today) candidates.push(asg.updatedAt.trim());
    }
    if (isStrictYmd(item.statusUpdatedAt) && item.statusUpdatedAt.trim() <= today) candidates.push(item.statusUpdatedAt.trim());
    if (isStrictYmd(item.completedAt) && item.completedAt.trim() <= today) candidates.push(item.completedAt.trim());
    if (isStrictYmd(item.nonWorklogMovedAt) && item.nonWorklogMovedAt.trim() <= today) candidates.push(item.nonWorklogMovedAt.trim());
    if (candidates.length > 0) {
      candidates.sort();
      item.lastMovedAt = candidates[candidates.length - 1];
    } else {
      item.lastMovedAt = '';
    }
  }

  function updateWorklog(
    worklogId: string,
    patch: {
      date?: string;
      personId?: string;
      projectId?: string;
      itemId?: string;
      hours?: number | null;
      workCategory?: string;
      entryType?: WorklogEntryType | '';
      note?: string;
    }
  ): void {
    const wl = worklogs.value.find((x) => x.id === worklogId);
    if (!wl) return;
    const oldProjId = wl.projectId;
    const oldItemId = wl.itemId;
    const oldDate = wl.date;
    const oldEntryType = wl.entryType;
    if (patch.date && /^\d{4}-\d{2}-\d{2}$/.test(patch.date)) wl.date = patch.date;
    if (patch.personId !== undefined) wl.personId = patch.personId || 'U-ME';
    if (patch.projectId !== undefined) wl.projectId = patch.projectId;
    if (patch.itemId !== undefined) wl.itemId = patch.itemId;
    if (!wl.projectId && wl.itemId) {
      wl.projectId = workItems.value.find((w) => w.id === wl.itemId)?.projectId || '';
    }
    if (patch.hours !== undefined) {
      wl.hours = patch.hours === null || !Number.isFinite(patch.hours) || patch.hours <= 0 ? null : Number(patch.hours);
    }
    if (patch.workCategory !== undefined) {
      wl.workCategory = patch.workCategory.trim() || undefined;
    }
    if (patch.entryType !== undefined) {
      wl.entryType = patch.entryType || undefined;
    }
    if (patch.note !== undefined && patch.note.trim()) wl.note = patch.note.trim();

    // Synchronize linked WorkItem ActivityEntry if present
    const hrsTag = wl.hours !== null ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
    const syncedText = `${hrsTag}${wl.note}`;
    const syncedActor = getPerson(wl.personId).name;
    let hadLinkedActivityOnOld = false;
    if (oldItemId && oldItemId !== wl.itemId) {
      const oldItem = workItems.value.find((w) => w.id === oldItemId);
      if (oldItem) {
        hadLinkedActivityOnOld = oldItem.activities.some((a) => a.worklogId === worklogId);
        if (hadLinkedActivityOnOld) {
          oldItem.activities = oldItem.activities.filter((a) => a.worklogId !== worklogId);
          recomputeWorkItemLastMovedAt(oldItem, oldDate);
        } else {
          // Legacy worklog originally logged without synced progress: remember unsynced flag across unlink -> re-link
          wl.syncToItemProgress = false;
        }
      }
    }

    const today = todayStr();
    const wasActualEffective = !isPlannedWorklog({ entryType: oldEntryType }) && oldDate <= today;
    const isActualEffective = !isPlannedWorklog(wl) && wl.date <= today;
    if (wl.itemId) {
      const item = workItems.value.find((w) => w.id === wl.itemId);
      if (item) {
        const linkedAct = item.activities.find((a) => a.worklogId === worklogId);
        if (linkedAct) {
          if (isActualEffective && (!wasActualEffective || wl.date > oldDate)) {
            preserveNonWorklogMove(item);
          }
          linkedAct.date = wl.date;
          linkedAct.actor = syncedActor;
          linkedAct.text = syncedText;
          if (!isActualEffective || wl.date < oldDate) {
            recomputeWorkItemLastMovedAt(item, oldDate);
          } else if (!item.lastMovedAt || wl.date >= item.lastMovedAt) {
            item.lastMovedAt = wl.date;
          }
        } else if (oldItemId !== wl.itemId && wl.syncToItemProgress !== false && (hadLinkedActivityOnOld || !oldItemId)) {
          if (isActualEffective) {
            preserveNonWorklogMove(item);
          }
          item.activities.unshift({
            date: wl.date,
            actor: syncedActor,
            kind: 'progress',
            text: syncedText,
            worklogId: wl.id,
          });
          if (isActualEffective && (!item.lastMovedAt || wl.date >= item.lastMovedAt)) {
            item.lastMovedAt = wl.date;
          }
        }
      }
    }

    syncProjectUsedDays(oldProjId);
    if (wl.projectId !== oldProjId) syncProjectUsedDays(wl.projectId);
    persist();
    pushToast('已更新工作记录并同步关联事项推进', 'success');
  }

  function deleteWorklog(worklogId: string): void {
    const wl = worklogs.value.find((x) => x.id === worklogId);
    if (!wl) return;
    const oldDate = wl.date;
    worklogs.value = worklogs.value.filter((x) => x.id !== worklogId);
    // Remove auto-synced activity entry from any WorkItem referencing this worklog & safely recompute lastMovedAt
    for (const item of workItems.value) {
      if (item.activities.some((a) => a.worklogId === worklogId)) {
        item.activities = item.activities.filter((a) => a.worklogId !== worklogId);
        recomputeWorkItemLastMovedAt(item, oldDate);
      }
    }
    syncProjectUsedDays(wl.projectId);
    persist();
    pushToast('已删除该条工作记录并同步清理关联推进记录', 'info');
  }

  function freezeWeeklySnapshot(
    projectId: string | null = null,
    refDate: string = todayStr(),
    override?: {
      markdown?: string;
      summary?: string;
      periodLabel?: string;
      personId?: string | null;
      itemIds?: string[];
      milestoneIds?: string[];
      riskIds?: string[];
    }
  ): void {
    const week = getWeekRange(refDate);
    const weekLogs = getCurrentWeekWorklogs(projectId, refDate).filter(
      (l) => !override?.personId || l.personId === override.personId
    );
    const sumH = Number(weekLogs.reduce((s, l) => s + (l.hours ?? 0), 0).toFixed(1));
    const days = hoursToManDays(sumH);
    const projName = projectId ? getProject(projectId)?.name : null;
    const scopePrefix = projName ? `[${projName}] ` : '';

    const entries = weekLogs.map((l) => ({
      date: l.date,
      personId: l.personId,
      personName: getPerson(l.personId).name,
      projectId: l.projectId,
      projectName: l.projectId ? getProject(l.projectId)?.name ?? l.projectId : '日常跨项目协调',
      itemId: l.itemId,
      hours: l.hours,
      ...(l.workCategory ? { workCategory: l.workCategory } : {}),
      ...(l.entryType ? { entryType: l.entryType } : {}),
      note: l.note,
    }));

    const referenceIds = {
      projectIds: [...new Set([projectId, ...entries.map((e) => e.projectId)].filter((v): v is string => Boolean(v)))],
      personIds: [...new Set([override?.personId, ...entries.map((e) => e.personId)].filter((v): v is string => Boolean(v)))],
      itemIds: [...new Set([...entries.map((e) => e.itemId), ...(override?.itemIds ?? [])].filter(Boolean))],
      ...(override?.milestoneIds?.length ? { milestoneIds: [...new Set(override.milestoneIds)] } : {}),
      ...(override?.riskIds?.length ? { riskIds: [...new Set(override.riskIds)] } : {}),
    };

    const defaultMd = [
      `# ${scopePrefix}周报快照 ${week.label}`,
      `- 统计周期：${week.start} ~ ${week.end}`,
      `- 已登记工时：${sumH.toFixed(1)}h（${days.toFixed(2)} 人天，按 ${hoursPerDay.value}h/人天折算）`,
      `- 记录条数：${weekLogs.length} 条`,
      '',
      '## 工作明细与来源',
      ...(entries.length
        ? entries.map((e) => {
            const hrs = e.hours !== null ? `${e.hours.toFixed(1)}h` : '待补工时';
            const ref = e.itemId ? ` [${e.itemId}]` : '';
            return `- [${e.date}] ${e.personName} · ${e.projectName}${ref}（${hrs}）：${e.note}`;
          })
        : ['- 该周期暂无已登记记录']),
    ].join('\n');

    reportSnapshots.value.unshift({
      id: `SNAP-W-${week.start}-${Date.now().toString(36).slice(-4)}`,
      kind: 'weekly',
      period: override?.periodLabel || `${scopePrefix}${week.label}`,
      createdAt: `${todayStr()} ${new Date().toTimeString().slice(0, 5)}`,
      totalHours: sumH,
      totalDays: days,
      hoursPerDay: hoursPerDay.value,
      summary:
        override?.summary ||
        (weekLogs.length
          ? `按周期（${week.start} 至 ${week.end}）统计 ${weekLogs.length} 条记录，已登记 ${sumH.toFixed(1)}h（${days.toFixed(2)} 人天）。`
          : `周期（${week.start} 至 ${week.end}）暂无已填报工作记录。`),
      markdown: override?.markdown || defaultMd,
      entries,
      referenceIds,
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
    const today = currentDate.value;
    const stale = workItems.value.filter(
      (w) => (getItemStaleDays(w, today) ?? 0) >= 14 && w.status !== '已完成' && w.status !== '已终止'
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
            stale.map((w) => `• ${w.id} ${w.title}（${w.status}，已 ${getItemStaleDays(w, today)} 天未动）`).join('\n')
          : '未检测到超过 14 天停滞的活跃事项；未记录推进时间的事项需单独核对。',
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
      const list = workItems.value.filter((w) => {
        const staleDays = getItemStaleDays(w, today);
        return staleDays !== null && staleDays >= minDays && w.status !== '已完成' && w.status !== '已终止';
      });
      cliLines.value.push(
        JSON.stringify(
          list.map((w) => ({ id: w.id, status: w.status, staleDays: getItemStaleDays(w, today), title: w.title })),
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

  // --------------------------------------------------------------------------
  // Free Notes (Obsidian-style Rich Scratchpad) + Meeting Media + Contract Full CRUD
  // --------------------------------------------------------------------------
  function createNote(input?: { title?: string; projectId?: string; contentHtml?: string; tags?: string[] }): FreeNote {
    const now = new Date();
    const stamp = `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const note: FreeNote = {
      id: allocateId('NOTE', notes.value.map((n) => n.id)),
      title: input?.title?.trim() || `未命名笔记 ${todayStr()}`,
      projectId: input?.projectId ?? activeTab.value.projectId ?? '',
      tags: input?.tags ?? [],
      contentHtml: input?.contentHtml ?? '',
      pinned: false,
      createdAt: stamp,
      updatedAt: stamp,
    };
    notes.value.unshift(note);
    persist();
    return note;
  }

  function updateNote(noteId: string, patch: Partial<Pick<FreeNote, 'title' | 'projectId' | 'tags' | 'contentHtml' | 'pinned'>>): void {
    const note = notes.value.find((n) => n.id === noteId);
    if (!note) return;
    if (patch.title !== undefined) note.title = patch.title;
    if (patch.projectId !== undefined) note.projectId = patch.projectId;
    if (patch.tags !== undefined) note.tags = patch.tags;
    if (patch.contentHtml !== undefined) note.contentHtml = patch.contentHtml;
    if (patch.pinned !== undefined) note.pinned = patch.pinned;
    const now = new Date();
    note.updatedAt = `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    persist();
  }

  function deleteNote(noteId: string): void {
    notes.value = notes.value.filter((n) => n.id !== noteId);
    persist();
    pushToast('已删除该条自由笔记', 'info');
  }

  function togglePinNote(noteId: string): void {
    const note = notes.value.find((n) => n.id === noteId);
    if (!note) return;
    note.pinned = !note.pinned;
    persist();
  }

  function convertNoteTextToWorkItem(noteId: string, rawText: string, projectId?: string): WorkItem | null {
    const clean = rawText.trim();
    if (!clean) return null;
    const note = notes.value.find((n) => n.id === noteId);
    const title = clean.split('\n')[0].slice(0, 60);
    const resolvedProjId =
      projectId !== undefined
        ? projectId
        : note && note.projectId !== undefined
          ? note.projectId
          : (activeTab.value.projectId ?? '');
    const item = quickCreateWorkItem(title, '专项', resolvedProjId);
    item.summary = clean;
    item.sources = [
      {
        type: '手工记录',
        refId: noteId,
        label: `自由笔记 · ${note?.title || noteId}`,
        quote: clean.slice(0, 180),
      },
    ];
    persist();
    return item;
  }

  function addMeetingMediaFile(meetingId: string, file: Omit<MeetingMediaFile, 'id'>): void {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    if (!mtg) return;
    if (!Array.isArray(mtg.mediaFiles)) mtg.mediaFiles = [];
    mtg.mediaFiles.push({ ...file, id: `MED-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}` });
    persist();
    pushToast(`已关联会议媒体文件：${file.name}`, 'success');
  }

  function removeMeetingMediaFile(meetingId: string, mediaId: string): void {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    if (!mtg || !Array.isArray(mtg.mediaFiles)) return;
    mtg.mediaFiles = mtg.mediaFiles.filter((m) => m.id !== mediaId);
    persist();
    pushToast('已移除媒体文件关联（不删原文件）', 'info');
  }

  function addContractClause(contractId: string, input: { no: string; title: string }): boolean {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct) return false;
    const no = input.no.trim();
    const title = input.title.trim();
    if (!no || !title) return false;
    if (!Array.isArray(ct.clauses)) ct.clauses = [];
    if (ct.clauses.some((c) => c.no.trim() === no)) {
      pushToast(`合同内已存在条款编号「${no}」，请使用唯一编号`, 'warn');
      return false;
    }
    ct.clauses.push({ no, title, linkedItemIds: [] });
    persist();
    pushToast(`已新增合同条款 ${no}`, 'success');
    return true;
  }

  function updateContractClause(contractId: string, clauseIdx: number, patch: { no?: string; title?: string }): boolean {
    const ct = contracts.value.find((c) => c.id === contractId);
    const cl = ct?.clauses?.[clauseIdx];
    if (!ct || !cl) return false;
    const nextNo = patch.no !== undefined && patch.no.trim() ? patch.no.trim() : cl.no;
    const nextTitle = patch.title !== undefined && patch.title.trim() ? patch.title.trim() : cl.title;
    if (ct.clauses.some((c, i) => i !== clauseIdx && c.no.trim() === nextNo)) {
      pushToast(`合同内已存在条款编号「${nextNo}」，请使用唯一编号`, 'warn');
      return false;
    }
    const prevNo = cl.no.trim();
    cl.no = nextNo;
    cl.title = nextTitle;
    const linkedSet = new Set(cl.linkedItemIds ?? []);
    for (const w of workItems.value) {
      if (
        w.contractRef &&
        w.contractRef.contractId === contractId &&
        (linkedSet.has(w.id) || w.contractRef.clause.trim() === prevNo)
      ) {
        w.contractRef = { ...w.contractRef, clause: cl.no };
      }
    }
    persist();
    pushToast(`已更新合同条款 ${cl.no}`, 'info');
    return true;
  }

  function removeContractClause(contractId: string, clauseIdx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const cl = ct?.clauses?.[clauseIdx];
    if (!ct || !cl) return;
    const removedNo = cl.no.trim();
    const linkedSet = new Set(cl.linkedItemIds ?? []);
    ct.clauses.splice(clauseIdx, 1);
    for (const w of workItems.value) {
      if (
        w.contractRef &&
        w.contractRef.contractId === contractId &&
        (linkedSet.has(w.id) || w.contractRef.clause.trim() === removedNo)
      ) {
        w.contractRef = null;
      }
    }
    persist();
    pushToast(`已删除合同条款 ${removedNo}`, 'info');
  }

  function toggleContractClauseItem(contractId: string, clauseIdx: number, itemId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const cl = ct?.clauses?.[clauseIdx];
    const item = workItems.value.find((w) => w.id === itemId);
    if (!ct || !cl || !item) return;
    if (!Array.isArray(cl.linkedItemIds)) cl.linkedItemIds = [];
    const idx = cl.linkedItemIds.indexOf(itemId);
    if (idx >= 0) {
      cl.linkedItemIds.splice(idx, 1);
      if (item.contractRef && item.contractRef.contractId === contractId && item.contractRef.clause.trim() === cl.no.trim()) {
        item.contractRef = null;
      }
      persist();
      pushToast(`已取消 ${itemId} 与条款 ${cl.no} 的关联`, 'info');
    } else {
      // Remove item from any previously linked clause first so bidirectional ref stays consistent
      for (const otherCt of contracts.value) {
        for (const otherCl of otherCt.clauses ?? []) {
          if (Array.isArray(otherCl.linkedItemIds) && otherCl.linkedItemIds.includes(itemId)) {
            otherCl.linkedItemIds = otherCl.linkedItemIds.filter((id) => id !== itemId);
          }
        }
      }
      cl.linkedItemIds.push(itemId);
      item.contractRef = { contractId: ct.id, version: ct.version || 'v1.0', clause: cl.no };
      persist();
      pushToast(`已将 ${itemId} 关联至条款 ${cl.no}`, 'success');
    }
  }

  function setWorkItemContractRef(itemId: string, ref: ContractRef | null): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    // Remove from any previous clause linkage
    for (const ct of contracts.value) {
      for (const cl of ct.clauses ?? []) {
        if (Array.isArray(cl.linkedItemIds) && cl.linkedItemIds.includes(itemId)) {
          cl.linkedItemIds = cl.linkedItemIds.filter((id) => id !== itemId);
        }
      }
    }
    if (ref) {
      const targetCt = contracts.value.find((c) => c.id === ref.contractId);
      const targetCl = targetCt?.clauses?.find((c) => c.no.trim() === ref.clause.trim());
      item.contractRef = {
        ...ref,
        clause: targetCl ? targetCl.no : ref.clause.trim(),
      };
      if (targetCl) {
        if (!Array.isArray(targetCl.linkedItemIds)) targetCl.linkedItemIds = [];
        if (!targetCl.linkedItemIds.includes(itemId)) targetCl.linkedItemIds.push(itemId);
      }
    } else {
      item.contractRef = null;
    }
    persist();
    pushToast(item.contractRef ? `已关联合同条款 ${item.contractRef.clause}` : `已解除 ${item.id} 的合同条款关联`, 'info');
  }

  function addWorkItemSource(itemId: string, src: SourceRef): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    const label = src.label.trim();
    const quote = src.quote.trim();
    if (!label && !quote && !src.refId?.trim()) return;
    if (!Array.isArray(item.sources)) item.sources = [];
    item.sources.push({
      type: src.type,
      refId: src.refId?.trim() || '',
      label: label || src.type,
      quote,
    });
    persist();
    pushToast(`已为 ${item.id} 新增来源依据`, 'success');
  }

  function updateWorkItemSource(itemId: string, sourceIdx: number, src: SourceRef): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item || !Array.isArray(item.sources) || !item.sources[sourceIdx]) return;
    const label = src.label.trim();
    const quote = src.quote.trim();
    if (!label && !quote && !src.refId?.trim()) return;
    item.sources[sourceIdx] = {
      type: src.type,
      refId: src.refId?.trim() || '',
      label: label || src.type,
      quote,
    };
    persist();
    pushToast(`已更新 ${item.id} 的来源依据`, 'info');
  }

  function removeWorkItemSource(itemId: string, sourceIdx: number): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item || !Array.isArray(item.sources) || !item.sources[sourceIdx]) return;
    item.sources.splice(sourceIdx, 1);
    persist();
    pushToast(`已移除 ${item.id} 的该条来源依据`, 'info');
  }

  function openMeeting(meetingId: string): boolean {
    const mtg = meetings.value.find((m) => m.id === meetingId);
    if (!mtg) {
      pushToast('未找到对应的会议记录', 'warn');
      return false;
    }
    selectedMeetingId.value = mtg.id;
    navigate('meetings', mtg.projectId || null);
    return true;
  }

  function addContractTeam(contractId: string, input: { name: string; scope?: string; leadId?: string; memberIds?: string[] }): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct || !input.name.trim()) return;
    if (!Array.isArray(ct.teams)) ct.teams = [];
    const team: ContractTeam = {
      id: `TEAM-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`,
      name: input.name.trim(),
      leadId: input.leadId || '',
      memberIds: input.memberIds ?? [],
      scope: input.scope?.trim() || '',
    };
    ct.teams.push(team);
    persist();
    pushToast(`已添加合同工作团队：${team.name}`, 'success');
  }

  function removeContractTeam(contractId: string, teamId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct || !Array.isArray(ct.teams)) return;
    ct.teams = ct.teams.filter((t) => t.id !== teamId);
    persist();
    pushToast('已移除该合同团队', 'info');
  }

  function addContractAttachment(contractId: string, input: { name: string; category: AttachmentCategory; path?: string }): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct || !input.name.trim()) return;
    if (!Array.isArray(ct.attachments)) ct.attachments = [];
    ct.attachments.push({
      id: `CATT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`,
      name: input.name.trim(),
      category: input.category,
      path: input.path,
      verified: false,
      addedAt: todayStr(),
    });
    persist();
    pushToast(`已关联文档：${input.name.trim()}`, 'success');
  }

  function removeContractAttachment(contractId: string, attId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    if (!ct || !Array.isArray(ct.attachments)) return;
    ct.attachments = ct.attachments.filter((a) => a.id !== attId);
    persist();
    pushToast('已移除合同附件关联', 'info');
  }

  function removeInstallmentCondition(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins) return;
    ins.conditions.splice(idx, 1);
    persist();
  }

  function removeInstallmentMaterial(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins) return;
    ins.applyMaterials.splice(idx, 1);
    persist();
  }

  function removeInstallmentExtraMaterial(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !Array.isArray(ins.extraMaterials)) return;
    ins.extraMaterials.splice(idx, 1);
    persist();
  }

  function removeInstallmentPayment(contractId: string, installmentId: string, idx: number): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ct || !ins) return;
    ins.payments.splice(idx, 1);
    let paid = 0;
    for (const s of ct.installments) paid += s.payments.reduce((acc, p) => acc + p.amount, 0);
    ct.paidAmount = paid;
    const stagePaid = ins.payments.reduce((acc, p) => acc + p.amount, 0);
    if (stagePaid === 0) ins.status = ins.conditions.length || ins.applyMaterials.length ? '准备申请中' : '未填写';
    else if (ins.amount !== null && stagePaid >= ins.amount) ins.status = '已结清';
    else ins.status = '部分收付';
    persist();
    pushToast('已删除该笔收付款流水', 'info');
  }

  function addInstallmentAttachment(
    contractId: string,
    installmentId: string,
    input: { name: string; category: AttachmentCategory; path?: string }
  ): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !input.name.trim()) return;
    if (!Array.isArray(ins.attachments)) ins.attachments = [];
    const att: BatchAttachment = {
      id: `BATT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`,
      name: input.name.trim(),
      category: input.category,
      path: input.path,
      verified: false,
      addedAt: todayStr(),
    };
    ins.attachments.push(att);
    persist();
    pushToast(`已关联批次材料：${att.name}`, 'success');
  }

  function toggleInstallmentAttachmentVerified(contractId: string, installmentId: string, attId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    const att = ins?.attachments?.find((a) => a.id === attId);
    if (!att) return;
    att.verified = !att.verified;
    persist();
  }

  function removeInstallmentAttachment(contractId: string, installmentId: string, attId: string): void {
    const ct = contracts.value.find((c) => c.id === contractId);
    const ins = ct?.installments.find((i) => i.id === installmentId);
    if (!ins || !Array.isArray(ins.attachments)) return;
    ins.attachments = ins.attachments.filter((a) => a.id !== attId);
    persist();
    pushToast('已移除该批次材料关联', 'info');
  }

  // --------------------------------------------------------------------------
  // Global Confirmation Dialog, Milestones, Risks, Config & Monthly Snapshots
  // --------------------------------------------------------------------------
  function openConfirmDialog(dialog: ConfirmDialogState): void {
    confirmDialog.value = dialog;
  }

  function closeConfirmDialog(): void {
    confirmDialog.value = null;
  }

  function confirmActiveDialog(): void {
    const current = confirmDialog.value;
    confirmDialog.value = null;
    if (current?.onConfirm) current.onConfirm();
  }

  function updateWorkItem(
    itemId: string,
    patch: Partial<
      Pick<
        WorkItem,
        | 'title'
        | 'summary'
        | 'type'
        | 'priority'
        | 'ownerId'
        | 'projectId'
        | 'raisedAt'
        | 'raisedPrecision'
        | 'nextFollowUpAt'
        | 'plannedAt'
        | 'startDate'
        | 'endDate'
        | 'waitingOn'
        | 'nextAction'
        | 'reviewAt'
        | 'estimatedHours'
        | 'linkedItemIds'
      >
    >
  ): void {
    const item = workItems.value.find((w) => w.id === itemId);
    if (!item) return;
    const onlyRaisedMeta =
      (patch.raisedAt !== undefined || patch.raisedPrecision !== undefined) &&
      Object.keys(patch).every((k) => k === 'raisedAt' || k === 'raisedPrecision');
    if (patch.title !== undefined && patch.title.trim()) item.title = patch.title.trim();
    if (patch.summary !== undefined) item.summary = patch.summary;
    if (patch.type !== undefined) item.type = patch.type;
    if (patch.priority !== undefined) item.priority = patch.priority;
    if (patch.ownerId !== undefined) item.ownerId = patch.ownerId;
    if (patch.projectId !== undefined) {
      item.projectId = patch.projectId;
      if (patch.projectId && Array.isArray(item.relatedProjectIds)) {
        item.relatedProjectIds = item.relatedProjectIds.filter((id) => id !== patch.projectId);
      }
    }
    if (patch.raisedPrecision !== undefined) item.raisedPrecision = patch.raisedPrecision;
    if (patch.raisedAt !== undefined) item.raisedAt = patch.raisedAt.trim();
    if (patch.nextFollowUpAt !== undefined) item.nextFollowUpAt = patch.nextFollowUpAt;
    if (patch.plannedAt !== undefined) item.plannedAt = patch.plannedAt;
    if (patch.startDate !== undefined) item.startDate = patch.startDate;
    if (patch.endDate !== undefined) item.endDate = patch.endDate;
    if (patch.waitingOn !== undefined) item.waitingOn = patch.waitingOn.trim() || undefined;
    if (patch.nextAction !== undefined) item.nextAction = patch.nextAction.trim() || undefined;
    if (patch.reviewAt !== undefined) item.reviewAt = patch.reviewAt.trim() || undefined;
    if (patch.estimatedHours !== undefined) {
      item.estimatedHours =
        patch.estimatedHours === null || !Number.isFinite(Number(patch.estimatedHours)) || Number(patch.estimatedHours) <= 0
          ? null
          : Number(patch.estimatedHours);
    }
    if (patch.linkedItemIds !== undefined) {
      item.linkedItemIds = [...new Set(patch.linkedItemIds.filter((id) => id && id !== itemId))];
    }
    if (!onlyRaisedMeta) {
      markNonWorklogMove(item, todayStr());
    }
    persist();
    pushToast(`已更新事项 ${item.id}`, 'success');
  }

  function createMilestone(input: {
    projectId: string;
    phase: string;
    title: string;
    targetDate: string;
    ownerId?: string;
    deliverables?: string;
    note?: string;
    status?: MilestoneStatus;
  }): Milestone {
    const ms: Milestone = {
      id: allocateId('MS', milestones.value.map((m) => m.id)),
      projectId: input.projectId,
      phase: input.phase.trim() || '阶段交付',
      title: input.title.trim(),
      targetDate: input.targetDate || todayStr(),
      status: input.status || '未开始',
      ownerId: input.ownerId || 'U-ME',
      deliverables: input.deliverables?.trim() || '',
      note: input.note?.trim() || '',
      createdBy: 'U-ME',
      source: 'manual',
    };
    milestones.value.push(ms);
    milestones.value.sort((a, b) => a.targetDate.localeCompare(b.targetDate));
    persist();
    pushToast(`已新建里程碑 ${ms.id}`, 'success');
    return ms;
  }

  function updateMilestone(
    msId: string,
    patch: Partial<Pick<Milestone, 'phase' | 'title' | 'targetDate' | 'completedDate' | 'status' | 'ownerId' | 'deliverables' | 'fileIds' | 'note' | 'projectId'>>
  ): void {
    const ms = milestones.value.find((m) => m.id === msId);
    if (!ms) return;
    const prevStatus = ms.status;
    Object.assign(ms, patch);
    if (prevStatus !== '已完成' && patch.status === '已完成' && patch.completedDate === undefined && !ms.completedDate) {
      ms.completedDate = todayStr();
    } else if (prevStatus === '已完成' && ms.status !== '已完成' && patch.completedDate === undefined) {
      ms.completedDate = undefined;
    }
    milestones.value.sort((a, b) => a.targetDate.localeCompare(b.targetDate));
    persist();
    pushToast(`已更新里程碑 ${ms.id}`, 'info');
  }

  function deleteMilestone(msId: string): void {
    milestones.value = milestones.value.filter((m) => m.id !== msId);
    persist();
    pushToast('已删除里程碑', 'info');
  }

  function createRisk(input: {
    projectId: string;
    kind?: RiskKind;
    title: string;
    level?: PriorityLevel;
    probability?: PriorityLevel;
    ownerId?: string;
    linkedItemId?: string;
    mitigation?: string;
    dueDate?: string;
  }): RiskItem {
    const today = todayStr();
    const risk: RiskItem = {
      id: allocateId('RSK', risks.value.map((r) => r.id)),
      projectId: input.projectId,
      kind: input.kind || '风险',
      title: input.title.trim(),
      level: input.level || '中',
      probability: input.probability || '中',
      status: '开放',
      ownerId: input.ownerId || 'U-ME',
      linkedItemId: input.linkedItemId || '',
      mitigation: input.mitigation?.trim() || '',
      dueDate: input.dueDate || '',
      createdAt: today,
      updatedAt: today,
      createdBy: 'U-ME',
      source: 'manual',
    };
    risks.value.unshift(risk);
    persist();
    pushToast(`已登记${risk.kind} ${risk.id}`, 'success');
    return risk;
  }

  function updateRisk(
    riskId: string,
    patch: Partial<Pick<RiskItem, 'kind' | 'title' | 'level' | 'probability' | 'status' | 'ownerId' | 'linkedItemId' | 'mitigation' | 'dueDate' | 'projectId'>>
  ): void {
    const r = risks.value.find((x) => x.id === riskId);
    if (!r) return;
    Object.assign(r, patch);
    r.updatedAt = todayStr();
    persist();
    pushToast(`已更新 ${r.id}`, 'info');
  }

  function deleteRisk(riskId: string): void {
    risks.value = risks.value.filter((r) => r.id !== riskId);
    persist();
    pushToast('已删除风险/问题记录', 'info');
  }

  function updateWorkspaceConfig(patch: Partial<WorkspaceConfig>): void {
    workspaceConfig.value = {
      ...workspaceConfig.value,
      ...patch,
    };
    persist();
    pushToast('已保存系统业务配置', 'success');
  }

  function resetFolderTemplates(): void {
    workspaceConfig.value.folderTemplates = [...PM_LIFECYCLE_FOLDERS];
    persist();
    pushToast('已恢复默认 13 段生命周期目录模板', 'info');
  }

  function resetDefaultHolidays(): void {
    const defaults = createDefaultWorkspaceConfig().holidays;
    // Merge missing built-in rules without overwriting user's custom rules!
    const next: Record<string, HolidayRule> = { ...workspaceConfig.value.holidays };
    let added = 0;
    for (const [d, rule] of Object.entries(defaults)) {
      if (!Object.prototype.hasOwnProperty.call(next, d)) {
        next[d] = rule;
        added += 1;
      }
    }
    workspaceConfig.value.holidays = next;
    // Only clear deletion tombstones for built-in 2025-2027 defaults; preserve out-of-range (e.g. 2028+) tombstones!
    const defaultKeys = new Set(Object.keys(defaults));
    workspaceConfig.value.deletedHolidayDates = (workspaceConfig.value.deletedHolidayDates ?? []).filter(
      (d) => !defaultKeys.has(d)
    );
    persist();
    pushToast(
      added > 0
        ? `已补齐 ${added} 条 2025-2027 内置法定节假日规则（保留了你的全部自定义规则）`
        : '2025-2027 内置节假日规则已全部就绪（保留了你的自定义规则）',
      'info'
    );
  }

  function setHolidayRule(dateStr: string, rule: HolidayRule | null): void {
    const next = { ...workspaceConfig.value.holidays };
    const deleted = new Set<string>(workspaceConfig.value.deletedHolidayDates ?? []);
    if (!rule) {
      delete next[dateStr];
      deleted.add(dateStr);
    } else {
      next[dateStr] = rule;
      deleted.delete(dateStr);
    }
    workspaceConfig.value.holidays = next;
    workspaceConfig.value.deletedHolidayDates = [...deleted];
    persist();
  }

  function getHolidayRule(dateStr: string): HolidayRule | null {
    const explicit = workspaceConfig.value.holidays[dateStr];
    if (explicit) return explicit;
    if ((workspaceConfig.value.deletedHolidayDates ?? []).includes(dateStr)) return null;
    const m = /^(\d{4})-(\d{2}-\d{2})$/.exec(dateStr);
    if (!m) return null;
    const year = Number(m[1]);
    if (year >= 2025 && year <= 2027) return null;
    const md = m[2];
    if (md === '01-01') return { type: 'holiday', label: '元旦' };
    if (md === '05-01') return { type: 'holiday', label: '劳动节' };
    if (md === '10-01' || md === '10-02' || md === '10-03') return { type: 'holiday', label: '国庆节假期' };
    return null;
  }

  const allWorkCategories = computed<string[]>(() => {
    const base =
      workspaceConfig.value.workCategories && workspaceConfig.value.workCategories.length > 0
        ? workspaceConfig.value.workCategories
        : DEFAULT_WORK_CATEGORIES;
    const set = new Set<string>(base);
    for (const wl of worklogs.value) {
      if (wl.workCategory?.trim()) set.add(wl.workCategory.trim());
    }
    return [...set];
  });

  function saveItemView(view: Omit<SavedItemView, 'id'>): SavedItemView {
    const entry: SavedItemView = {
      ...view,
      id: `VIEW-${Date.now().toString(36)}`,
    };
    const next = [...(workspaceConfig.value.savedItemViews ?? []), entry];
    workspaceConfig.value.savedItemViews = next;
    persist();
    pushToast(`已保存筛选视图「${entry.name}」`, 'success');
    return entry;
  }

  function deleteItemView(viewId: string): void {
    workspaceConfig.value.savedItemViews = (workspaceConfig.value.savedItemViews ?? []).filter((v) => v.id !== viewId);
    persist();
    pushToast('已删除保存的筛选视图', 'info');
  }

  async function initFoldersForProject(rootPath: string): Promise<{ created: string[] } | null> {
    if (!rootPath) return null;
    if (!window.desktop?.initProjectFolders) {
      pushToast('目录初始化需在 Electron 桌面端写入本地磁盘', 'warn');
      return null;
    }
    const res = await window.desktop.initProjectFolders(rootPath, [...workspaceConfig.value.folderTemplates]);
    return res;
  }

  function freezeMonthlySnapshot(
    yearMonth: string,
    projectId: string | null = null,
    override?: {
      markdown?: string;
      summary?: string;
      periodLabel?: string;
      personId?: string | null;
      itemIds?: string[];
      milestoneIds?: string[];
      riskIds?: string[];
    }
  ): void {
    const monthLogs = worklogs.value.filter(
      (wl) =>
        wl.date.startsWith(yearMonth) &&
        (!projectId || wl.projectId === projectId) &&
        (!override?.personId || wl.personId === override.personId)
    );
    const totalHours = monthLogs.reduce((s, l) => s + (l.hours ?? 0), 0);
    const totalDays = hoursToManDays(totalHours);
    const proj = getProject(projectId);
    const scopeName = proj ? proj.name : '全部项目';
    const entries = monthLogs.map((wl) => ({
      date: wl.date,
      personId: wl.personId,
      personName: getPerson(wl.personId).name,
      projectId: wl.projectId,
      projectName: wl.projectId ? getProject(wl.projectId)?.name ?? wl.projectId : '日常跨项目协调',
      itemId: wl.itemId,
      hours: wl.hours,
      ...(wl.workCategory ? { workCategory: wl.workCategory } : {}),
      ...(wl.entryType ? { entryType: wl.entryType } : {}),
      note: wl.note,
    }));
    const referenceIds = {
      projectIds: [...new Set([projectId, ...entries.map((e) => e.projectId)].filter((v): v is string => Boolean(v)))],
      personIds: [...new Set([override?.personId, ...entries.map((e) => e.personId)].filter((v): v is string => Boolean(v)))],
      itemIds: [...new Set([...entries.map((e) => e.itemId), ...(override?.itemIds ?? [])].filter(Boolean))],
      ...(override?.milestoneIds?.length ? { milestoneIds: [...new Set(override.milestoneIds)] } : {}),
      ...(override?.riskIds?.length ? { riskIds: [...new Set(override.riskIds)] } : {}),
    };
    const defaultMd = [
      `# 月度工作汇报快照 (${yearMonth} · ${scopeName})`,
      `- 统计区间：${yearMonth} 全月`,
      `- 有效记录：${monthLogs.length} 条 · 已登记工时 ${totalHours.toFixed(1)}h（${totalDays.toFixed(2)} 人天，按 ${hoursPerDay.value}h/人天）`,
      '',
      '## 月度推进明细',
      ...entries.map((wl) => {
        const hrsText = wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时';
        return `- [${wl.date}] ${wl.personName} · ${wl.projectName}${wl.itemId ? ` [${wl.itemId}]` : ''}（${hrsText}）：${wl.note}`;
      }),
    ].join('\n');
    const now = new Date();
    const snap: ReportSnapshot = {
      id: `SNAP-M-${yearMonth}-${Date.now().toString(36).slice(-4)}`,
      kind: 'monthly',
      period: override?.periodLabel || `${yearMonth} 月报${proj ? ` · ${proj.name}` : ''}`,
      createdAt: `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
      totalHours,
      totalDays,
      hoursPerDay: hoursPerDay.value,
      summary:
        override?.summary ||
        `${scopeName} ${yearMonth} 共登记 ${monthLogs.length} 条记录，累计 ${totalHours.toFixed(1)}h（${totalDays.toFixed(2)} 人天）。`,
      markdown: override?.markdown || defaultMd,
      entries,
      referenceIds,
    };
    reportSnapshots.value.unshift(snap);
    persist();
    pushToast(`已冻结 ${yearMonth} 月报快照`, 'success');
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
    notes,
    milestones,
    risks,
    workspaceConfig,
    confirmDialog,
    allProjectRoles,
    allWorkCategories,
    openRiskCount,
    activeMilestoneCount,
    hoursPerDay,
    idSequences,
    isSampleMode,
    saveError,
    backups,
    pendingRelocation,
    projectScanWarnings,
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
    activePeople,
    archivedPeople,
    pinnedProjects,
    unreadNotificationCount,
    meetingLeftoverCount,
    brokenFileCount,
    hydrate,
    flushPendingPersistence,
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
    selectTab,
    closeTab,
    openInspector,
    closeInspector,
    toggleTheme,
    createProject,
    updateProject,
    archiveProject,
    restoreProject,
    deleteProject,
    addProjectMember,
    removeProjectMember,
    createPerson,
    updatePerson,
    archivePerson,
    restorePerson,
    deletePerson,
    toggleWorkItemParticipant,
    addWorkItemAssignment,
    updateWorkItemAssignmentStatus,
    updateWorkItemAssignmentDueDate,
    removeWorkItemAssignment,
    updateWorkItemDevStage,
    toggleWorkItemRelatedProject,
    createMeeting,
    updateMeeting,
    deleteMeeting,
    addMeetingCandidate,
    addMeetingMediaFile,
    removeMeetingMediaFile,
    createNote,
    updateNote,
    deleteNote,
    togglePinNote,
    convertNoteTextToWorkItem,
    createContract,
    updateContract,
    deleteContract,
    addContractClause,
    updateContractClause,
    removeContractClause,
    toggleContractClauseItem,
    setWorkItemContractRef,
    addWorkItemSource,
    updateWorkItemSource,
    removeWorkItemSource,
    openMeeting,
    currentDate,
    refreshCurrentDate,
    getItemEffectiveLastMovedAt,
    getItemStaleDays,
    addContractTeam,
    removeContractTeam,
    addContractAttachment,
    removeContractAttachment,
    addContractInstallment,
    deleteContractInstallment,
    addInstallmentMaterial,
    removeInstallmentCondition,
    removeInstallmentMaterial,
    removeInstallmentExtraMaterial,
    toggleInstallmentExtraMaterial,
    attachInvoiceFileToInstallment,
    removeInvoiceFileFromInstallment,
    removeInstallmentReceipt,
    recordInstallmentPayment,
    removeInstallmentPayment,
    addInstallmentAttachment,
    toggleInstallmentAttachmentVerified,
    removeInstallmentAttachment,
    relocateProjectRoot,
    applyRelocationCandidate,
    batchRelocateSubfolder,
    moveOrRenameFile,
    toggleWorkItemFileLink,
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
    freezeMonthlySnapshot,
    openConfirmDialog,
    closeConfirmDialog,
    confirmActiveDialog,
    updateWorkItem,
    createMilestone,
    updateMilestone,
    deleteMilestone,
    createRisk,
    updateRisk,
    deleteRisk,
    updateWorkspaceConfig,
    saveItemView,
    deleteItemView,
    resetFolderTemplates,
    resetDefaultHolidays,
    setHolidayRule,
    getHolidayRule,
    initFoldersForProject,
    askAi,
    runCliCommand,
    isDateInWeek,
    getWeekRange,
    PM_TODAY,
  };
});
