import type {
  AppNotification, Contract, FreeNote, LocalFileRef, Meeting, MentionTodo, Milestone,
  NotificationLevel, Person, Project, ReportSnapshot, RiskItem, SignalCapture, WorkItem, Worklog, WorkspaceConfig,
} from '../../packages/core/src/types/pmbook.ts';
export * from '../../packages/core/src/types/pmbook.ts';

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

export interface ConfirmDialogState {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => void;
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
