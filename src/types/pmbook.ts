export type WorkItemStatus =
  | '待梳理'
  | '待确认'
  | '未开始'
  | '进行中'
  | '待反馈'
  | '已阻塞'
  | '已搁置'
  | '已完成'
  | '已终止';

export type AssignmentStatus = '未开始' | '进行中' | '待反馈' | '已阻塞' | '已完成';

export type CanonicalWorkItemType = '需求' | '任务';
/** Canonical V2 types are '需求' | '任务'; legacy union members remain only for lossless migration input typing. */
export type WorkItemType = CanonicalWorkItemType | '专项' | '问题' | '风险' | '行动项';
export type ContractScope = 'in' | 'out';
export type WorkAttributionMode = 'inherit' | 'unassigned' | 'custom';
export type PriorityLevel = '高' | '中' | '低';
export type ProjectHealth = '正常' | '关注' | '风险';
export type ProjectRole = string;
export type SemanticTone = 'accent' | 'ok' | 'warn' | 'danger' | 'indigo' | 'slate';
export type ContractDirection = 'receivable' | 'payable';
export type NotificationLevel = 'info' | 'success' | 'warn' | 'error';

export type RouteKey =
  | 'cockpit'
  | 'projects'
  | 'inbox'
  | 'notes'
  | 'items'
  | 'milestones'
  | 'risks'
  | 'meetings'
  | 'people'
  | 'calendar'
  | 'hours-dashboard'
  | 'project-analytics'
  | 'reports'
  | 'files'
  | 'contracts'
  | 'worklogs'
  | 'settings';

export type RecordSource = 'manual' | 'ai' | 'cli' | 'import';
export type MilestoneStatus = '未开始' | '进行中' | '已完成' | '已延期';
export type RiskKind = '风险' | '问题' | '决策';
export type RiskStatus = '开放' | '应对中' | '已缓解' | '已关闭';

export interface StatusMeta {
  key: WorkItemStatus;
  tone: SemanticTone;
  desc: string;
}

export interface AcceptanceTemplateItem {
  code: string;
  name: string;
  folder: string;
  required: boolean;
}

export interface Person {
  id: string;
  name: string;
  short: string;
  title: string;
  dept: string;
  capacityHours: number;
  /** Temporary contacts retain their identity in references without joining the shared pool. */
  temporary?: boolean;
  phone?: string;
  email?: string;
  company?: string;
  notes?: string;
  external?: boolean;
  archived?: boolean;
  archivedAt?: string;
  tags: string[];
}

export interface ProjectMember {
  personId: string;
  role: string;
  since: string;
}

export interface Project {
  id: string;
  code: string;
  name: string;
  client: string;
  myRole: ProjectRole;
  phase: string;
  progress: number;
  health: ProjectHealth;
  pinned: boolean;
  color: string;
  rootPath: string;
  budgetDays: number | null;
  usedDays: number;
  nextMilestone: string;
  members: ProjectMember[];
  archived?: boolean;
  archivedAt?: string;
}

export interface SourceRef {
  type: '会议原文' | '合同条款' | '客户反馈' | '本地文件' | '手工记录';
  refId: string;
  label: string;
  quote: string;
}

export interface ContractRef {
  contractId: string;
  version: string;
  clause: string;
}

export interface ActionItem {
  id: string;
  title: string;
  ownerId: string;
  done: boolean;
}

export interface WorkItemAssignment {
  id: string;
  personId: string;
  task: string;
  status: AssignmentStatus;
  dueDate?: string;
  updatedAt?: string;
}

/** A task's first due date anchors every later weekly or monthly occurrence. */
export interface RecurringTaskRule {
  frequency: 'weekly' | 'monthly';
  startDate: string;
  until?: string;
  showOnCalendar?: boolean;
}

export interface RecurringCompletion {
  id: string;
  occurrenceDate: string;
  completedAt: string;
  note?: string;
}

export interface ActivityEntry {
  id?: string;
  date: string;
  actor: string;
  kind: 'created' | 'progress' | 'meeting' | 'status' | 'terminated';
  text: string;
  worklogId?: string;
  recurringOccurrenceDate?: string;
  attachmentFileIds?: string[];
  mentions?: string[];
}

export interface WorkItem {
  id: string;
  /** Identifies an optional, repeatably supplementable example in the sample workspace. */
  sampleFixtureKey?: string;
  projectId: string;
  relatedProjectIds: string[];
  type: WorkItemType;
  pinned?: boolean;
  recurrence?: RecurringTaskRule;
  recurringCompletions?: RecurringCompletion[];
  legacyType?: string;
  parentId?: string | null;
  title: string;
  /** Canonical title with selected @ identities; title itself remains human-readable. */
  titleMentionText?: string;
  status: WorkItemStatus;
  priority: PriorityLevel;
  ownerId: string;
  participantIds?: string[];
  /** One-time migration marker so a later manual removal is not undone on reload. */
  mentionParticipantsMigrated?: boolean;
  assignments?: WorkItemAssignment[];
  devStage?: string;
  raisedAt: string;
  raisedPrecision: 'day' | 'month' | 'unknown';
  dueDate?: string;
  plannedAt: string;
  startDate?: string;
  endDate?: string;
  lastMovedAt: string;
  nonWorklogMovedAt?: string;
  nextFollowUpAt: string;
  statusUpdatedAt?: string;
  completedAt?: string;
  waitingOn?: string;
  nextAction?: string;
  reviewAt?: string;
  estimatedHours?: number | null;
  linkedItemIds?: string[];
  attributionMode?: WorkAttributionMode;
  /** Keep the saved contract/module/scope instead of filling missing fields from ancestors. */
  attributionBoundary?: boolean;
  contractId?: string;
  contractModuleId?: string;
  contractScope?: ContractScope;
  contractRef: ContractRef | null;
  riskFlag?: boolean;
  riskNote?: string;
  boundFolderPath?: string;
  expectedFolderPath?: string;
  summary: string;
  terminationReason?: string;
  sources: SourceRef[];
  actions: ActionItem[];
  activities: ActivityEntry[];
  fileIds: string[];
  createdBy?: string;
  source?: RecordSource;
}

export interface SignalCapture {
  id: string;
  createdAt: string;
  projectId: string;
  raw: string;
  mentions: string[];
  sourceHint: string;
  aiSuggestion: string;
}

export interface MeetingCandidate {
  id: string;
  projectId?: string;
  ownerId: string;
  text: string;
  targetItemId: string;
  mode: 'new' | 'append';
  itemType?: CanonicalWorkItemType;
  dueDate?: string;
  parentId?: string | null;
  contractModuleId?: string;
  confirmed: boolean;
}

export interface MeetingMediaFile {
  id: string;
  name: string;
  kind: 'audio' | 'video' | 'doc';
  path: string;
  size?: string;
}

export interface MeetingChapter {
  id: string;
  title: string;
  timestamp?: string;
  summary: string;
}

export interface Meeting {
  id: string;
  /** Stable identity for optional, repeatably supplemented sample data. */
  sampleFixtureKey?: string;
  projectId: string;
  relatedProjectIds: string[];
  title: string;
  /** Optional agenda or background, independent of the meeting minutes. */
  summary?: string;
  date: string;
  /** Recurring occurrences are identified by their original local calendar date. */
  recurrence?: {
    frequency: 'daily' | 'weekly' | 'monthly';
    until?: string;
    exceptions?: Record<string, string | null>;
  };
  seriesId?: string;
  occurrenceDate?: string;
  /** Cancelled instances retain their notes and worklogs in meeting history. */
  cancelledOccurrence?: boolean;
  /** A stopped series remains available as historical meeting evidence. */
  cancelledSeries?: boolean;
  createdAt?: string;
  location: string;
  attendees: string[];
  mediaFiles: MeetingMediaFile[];
  transcriptSnippet: string;
  notesHtml: string[];
  chapters?: MeetingChapter[];
  candidates: MeetingCandidate[];
}

export interface LocalFileRef {
  id: string;
  projectId: string;
  folder: string;
  relativePath?: string;
  name: string;
  size: string;
  sizeBytes?: number;
  mtimeMs?: number;
  sha256Prefix?: string;
  updatedAt: string;
  ext: string;
  status: 'ok' | 'missing';
  acceptanceCode: string;
  linkedItems: string[];
  activityId?: string;
  workItemDir?: string;
  isImage?: boolean;
  absolutePath?: string;
  expectedPath?: string;
  detectedCandidate?: string;
  preview: string;
}

export interface ContractModule {
  id: string;
  contractId: string;
  parentId: string | null;
  code: string;
  codeSource?: 'explicit' | 'auto';
  name: string;
  scope: ContractScope;
  description?: string;
  sortOrder?: number;
}

export interface ContractClause {
  no: string;
  title: string;
  linkedItemIds: string[];
}

export type InstallmentStatus = '未填写' | '未触发' | '准备申请中' | '部分收付' | '已到账' | '已结清';

export type AttachmentCategory = '发票' | '付款申请书' | '银行回单' | '验收证明' | '合同扫描件' | '其他材料';

export interface BatchAttachment {
  id: string;
  name: string;
  category: AttachmentCategory;
  path?: string;
  verified: boolean;
  addedAt?: string;
}

export interface ContractTeam {
  id: string;
  name: string;
  leadId?: string;
  memberIds: string[];
  scope: string;
}

export interface PaymentInstallment {
  id: string;
  name: string;
  teamName?: string;
  amount: number | null;
  status: InstallmentStatus;
  conditions: { text: string; met: boolean }[];
  applyMaterials: { name: string; ready: boolean }[];
  extraMaterials?: { name: string; ready: boolean }[];
  invoiceFiles?: string[];
  attachments?: BatchAttachment[];
  payments: { date: string; amount: number; channel: string; note: string }[];
  receipts: { name: string; verified: boolean; remaining: number }[];
}

export interface Contract {
  id: string;
  projectId: string;
  direction?: ContractDirection;
  code: string;
  version: string;
  name: string;
  vendor: string;
  totalAmount: number;
  paidAmount: number;
  signDate: string;
  teams?: ContractTeam[];
  attachments?: BatchAttachment[];
  modules?: ContractModule[];
  clauses: ContractClause[];
  installments: PaymentInstallment[];
}

export interface FreeNote {
  id: string;
  title: string;
  projectId: string;
  tags: string[];
  contentHtml: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export type WorklogEntryType = 'actual' | 'planned' | 'prefill';

export type WorklogAttributionMode = WorkAttributionMode;

export interface Worklog {
  id: string;
  /** Identifies an optional, repeatably supplementable example in the sample workspace. */
  sampleFixtureKey?: string;
  date: string;
  personId: string;
  recorderId?: string;
  projectId: string;
  itemId: string;
  /** Last known item title when its worklog is retained after deletion. */
  itemTitle?: string;
  recurringOccurrenceDate?: string;
  meetingId?: string;
  meetingOccurrenceDate?: string;
  /** Last known displayed date of the meeting, retained if it is deleted. */
  meetingActualDate?: string;
  meetingTitle?: string;
  attributionMode?: WorklogAttributionMode;
  contractId?: string;
  contractModuleId?: string;
  contractScope?: ContractScope;
  hours: number | null;
  workCategory?: string;
  entryType?: WorklogEntryType;
  syncToItemProgress?: boolean;
  note: string;
  createdBy?: string;
  source?: RecordSource;
}

export type MentionSourceKind = 'item_body' | 'activity' | 'meeting' | 'note' | 'risk' | 'signal';

export interface MentionTodo {
  id: string;
  personId: string;
  projectId: string;
  sourceKind: MentionSourceKind;
  sourceRefId: string;
  targetItemId?: string;
  activityId?: string;
  meetingId?: string;
  text: string;
  dueDate?: string;
  status: 'pending' | 'done';
  createdAt: string;
  completedAt?: string;
}

export interface Milestone {
  id: string;
  sampleFixtureKey?: string;
  projectId: string;
  contractId?: string;
  contractModuleId?: string;
  phase: string;
  title: string;
  targetDate: string;
  completedDate?: string;
  status: MilestoneStatus;
  ownerId: string;
  deliverables: string;
  fileIds?: string[];
  note: string;
  createdBy?: string;
  source?: RecordSource;
}

export interface RiskItem {
  id: string;
  projectId: string;
  kind: RiskKind;
  title: string;
  level: PriorityLevel;
  probability: PriorityLevel;
  status: RiskStatus;
  ownerId: string;
  linkedItemId?: string;
  mitigation: string;
  dueDate?: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  source?: RecordSource;
}

export interface HolidayRule {
  type: 'holiday' | 'workday';
  label: string;
}

export interface SavedItemView {
  id: string;
  name: string;
  status?: string;
  type?: string;
  projectId?: string;
  personId?: string;
  timeFilter?: string;
  customStart?: string;
  customEnd?: string;
  contractId?: string;
  contractModuleId?: string;
  contractScope?: string;
  riskOnly?: boolean;
  viewMode?: 'items' | 'mentions';
  onlyMine?: boolean;
  stagnantDays?: number;
  hasWaitingOn?: boolean;
  query?: string;
}

export interface WorkspaceConfig {
  folderTemplates: string[];
  rolePresets: string[];
  workCategories?: string[];
  savedItemViews?: SavedItemView[];
  weeklyTargetHours: number;
  defaultAutoInitFolders: boolean;
  holidays: Record<string, HolidayRule>;
  deletedHolidayDates?: string[];
}

export interface ConfirmDialogState {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => void;
}

export interface ReportSnapshotEntry {
  worklogId?: string;
  meetingId?: string;
  meetingTitle?: string;
  meetingOccurrenceDate?: string;
  meetingActualDate?: string;
  date: string;
  personId: string;
  personName?: string;
  projectId: string;
  projectName?: string;
  itemId: string;
  itemTitle?: string;
  hours: number | null;
  workCategory?: string;
  entryType?: WorklogEntryType;
  note: string;
}

export interface ReportSnapshotReferences {
  projectIds: string[];
  personIds: string[];
  itemIds: string[];
  milestoneIds?: string[];
  riskIds?: string[];
}

export interface ReportSnapshot {
  id: string;
  kind?: 'weekly' | 'monthly';
  period: string;
  createdAt: string;
  totalHours: number;
  totalDays: number;
  hoursPerDay?: number;
  summary: string;
  markdown?: string;
  entries?: ReportSnapshotEntry[];
  referenceIds?: ReportSnapshotReferences;
  referenceRemapWarning?: boolean;
  /** Editable report fields are separate from the original snapshot and its references. */
  reportKind?: 'daily' | 'weekly' | 'monthly' | 'other';
  reportTitle?: string;
  reportProjectId?: string;
  reportTags?: string[];
  reportContentHtml?: string;
  reportPinned?: boolean;
  reportUpdatedAt?: string;
  isFreeReport?: boolean;
}

export interface WorkspaceTab {
  id: string;
  route: RouteKey;
  projectId: string | null;
  label: string;
  color: string;
}

export interface InspectorState {
  type: 'item' | 'person' | 'file';
  id: string;
  tab: 'overview' | 'timeline' | 'files' | 'time';
}

export interface AiCitation {
  type: 'item' | 'file';
  id: string;
  label: string;
}

export interface AiMessage {
  role: 'user' | 'assistant';
  text: string;
  cites?: AiCitation[];
}

export interface ToastItem {
  id: string;
  message: string;
  level?: NotificationLevel;
}

export interface AppNotification {
  id: string;
  message: string;
  level: NotificationLevel;
  timestamp: string;
  read: boolean;
}

export interface PersistedWorkspaceData {
  workspaceUid?: string;
  projects: Project[];
  people: Person[];
  workItems: WorkItem[];
  signals: SignalCapture[];
  meetings: Meeting[];
  files: LocalFileRef[];
  contracts: Contract[];
  worklogs: Worklog[];
  reportSnapshots: ReportSnapshot[];
  notifications?: AppNotification[];
  notes?: FreeNote[];
  milestones?: Milestone[];
  risks?: RiskItem[];
  mentionTodos?: MentionTodo[];
  workspaceConfig?: WorkspaceConfig;
  hoursPerDay?: number;
  idSequences?: Record<string, number>;
  revision?: number;
  theme: 'light' | 'dark';
  tabs: WorkspaceTab[];
  activeTabId: string;
}
