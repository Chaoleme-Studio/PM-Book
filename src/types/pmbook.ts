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

export type WorkItemType = '专项' | '需求' | '任务' | '问题' | '风险' | '行动项';
export type PriorityLevel = '高' | '中' | '低';
export type ProjectHealth = '正常' | '关注' | '风险';
export type ProjectRole = '项目经理' | '项目负责人' | '主管' | '项目参与者' | '技术顾问';
export type SemanticTone = 'accent' | 'ok' | 'warn' | 'danger' | 'indigo' | 'slate';
export type ContractDirection = 'receivable' | 'payable';
export type NotificationLevel = 'info' | 'success' | 'warn' | 'error';

export type RouteKey =
  | 'cockpit'
  | 'projects'
  | 'inbox'
  | 'items'
  | 'meetings'
  | 'people'
  | 'files'
  | 'contracts'
  | 'worklogs'
  | 'settings';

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
  external?: boolean;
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
  budgetDays: number;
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
  updatedAt?: string;
}

export interface ActivityEntry {
  date: string;
  actor: string;
  kind: 'created' | 'progress' | 'meeting' | 'status' | 'terminated';
  text: string;
}

export interface WorkItem {
  id: string;
  projectId: string;
  relatedProjectIds: string[];
  type: WorkItemType;
  title: string;
  status: WorkItemStatus;
  priority: PriorityLevel;
  ownerId: string;
  participantIds?: string[];
  assignments?: WorkItemAssignment[];
  devStage?: string;
  raisedAt: string;
  raisedPrecision: 'day' | 'month' | 'unknown';
  plannedAt: string;
  lastMovedAt: string;
  nextFollowUpAt: string;
  contractRef: ContractRef | null;
  summary: string;
  terminationReason?: string;
  sources: SourceRef[];
  actions: ActionItem[];
  activities: ActivityEntry[];
  fileIds: string[];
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
  ownerId: string;
  text: string;
  targetItemId: string;
  mode: 'new' | 'append';
  confirmed: boolean;
}

export interface Meeting {
  id: string;
  projectId: string;
  relatedProjectIds: string[];
  title: string;
  date: string;
  location: string;
  attendees: string[];
  audioFile: string;
  transcriptSnippet: string;
  notesHtml: string[];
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
  absolutePath?: string;
  expectedPath?: string;
  detectedCandidate?: string;
  preview: string;
}

export interface ContractClause {
  no: string;
  title: string;
  linkedItemIds: string[];
}

export type InstallmentStatus = '未填写' | '未触发' | '准备申请中' | '部分收付' | '已到账' | '已结清';

export interface PaymentInstallment {
  id: string;
  name: string;
  amount: number | null;
  status: InstallmentStatus;
  conditions: { text: string; met: boolean }[];
  applyMaterials: { name: string; ready: boolean }[];
  extraMaterials?: { name: string; ready: boolean }[];
  invoiceFiles?: string[];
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
  clauses: ContractClause[];
  installments: PaymentInstallment[];
}

export interface Worklog {
  id: string;
  date: string;
  personId: string;
  recorderId?: string;
  projectId: string;
  itemId: string;
  hours: number | null;
  note: string;
}

export interface ReportSnapshotEntry {
  date: string;
  personId: string;
  projectId: string;
  itemId: string;
  hours: number | null;
  note: string;
}

export interface ReportSnapshot {
  id: string;
  period: string;
  createdAt: string;
  totalHours: number;
  totalDays: number;
  hoursPerDay?: number;
  summary: string;
  markdown?: string;
  entries?: ReportSnapshotEntry[];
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
  hoursPerDay?: number;
  idSequences?: Record<string, number>;
  theme: 'light' | 'dark';
  tabs: WorkspaceTab[];
  activeTabId: string;
}
