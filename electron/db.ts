import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

export const DB_FILENAME = 'pmbook.db';
export const SAMPLE_DB_FILENAME = 'pmbook-sample.db';
export const DIR_MIGRATION_JOURNAL_FILENAME = 'dir-migration-journal.json';

export interface DirMigrationJournal {
  phase: 'prepared';
  homeDir: string;
  oldDir: string;
  newDir: string;
  oldProdDbPath: string;
  newProdDbPath: string;
  oldSampleDbPath: string;
  newSampleDbPath: string;
  hasSample: boolean;
  startedAt: string;
}

export interface BackupInfo {
  name: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

export function getDbPath(dataDir: string, sampleMode = false): string {
  return path.join(dataDir, sampleMode ? SAMPLE_DB_FILENAME : DB_FILENAME);
}

export function generateWorkspaceUid(): string {
  return `ws_${crypto.randomUUID()}`;
}

export function openDatabase(dbPath: string): DatabaseSync {
  const existing = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  const checkWritable = (conn: DatabaseSync) => {
    const hasMeta = conn.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get();
    if (hasMeta) assertDatabaseNotRetired(conn, dbPath);
  };
  // Check retirement and interrupted migrations before opening the file for
  // writes, changing its journal mode or creating a schema backup.
  if (existing) {
    const probe = new DatabaseSync(dbPath, { readOnly: true });
    try { checkWritable(probe); } finally { probe.close(); }
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (!existing) db.exec('PRAGMA journal_mode = WAL;');
    const { beginWriteWithSchemaBackup } = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'schema-open.cjs')
    ) as { beginWriteWithSchemaBackup(db: DatabaseSync, dbPath: string, guard: (conn: DatabaseSync) => void): void };
    beginWriteWithSchemaBackup(db, dbPath, checkWritable);
    if (getMeta(db, 'initialized') === '1' && !(getMeta(db, 'workspace_uid') || '').trim()) {
      setMeta(db, 'workspace_uid', generateWorkspaceUid());
    }
    db.exec('COMMIT');
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* retain the original error */ }
    db.close();
    throw error;
  }
  return db;
}

export function initSchema(db: DatabaseSync): void {
  const { ensureWorkspaceSchema } = createRequire(__filename)(
    path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'migrations.cjs')
  ) as { ensureWorkspaceSchema(db: DatabaseSync): void };
  ensureWorkspaceSchema(db);
}

function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: string } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value
  );
}

interface PeopleRepository {
  peopleTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readPeople(db: DatabaseSync): unknown[];
  upsertPerson(db: DatabaseSync, person: unknown, sortOrder: number, options?: { updateSortOrder?: boolean }): void;
  deletePerson(db: DatabaseSync, id: string): void;
}

interface ProjectsRepository {
  projectsTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readProjects(db: DatabaseSync): unknown[];
  upsertProject(db: DatabaseSync, project: unknown, sortOrder: number, options?: { updateSortOrder?: boolean }): void;
  deleteProject(db: DatabaseSync, id: string): void;
}

interface WorkItemsRepository {
  workItemsTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readWorkItems(db: DatabaseSync): unknown[];
  canonicalizeWorkItem(item: unknown, sortOrder: number): unknown;
  upsertWorkItem(db: DatabaseSync, item: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteWorkItem(db: DatabaseSync, id: string): void;
}

interface WorklogsRepository {
  worklogsTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readWorklogs(db: DatabaseSync): unknown[];
  upsertWorklog(db: DatabaseSync, worklog: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteWorklog(db: DatabaseSync, id: string): void;
}

interface MeetingsRepository {
  meetingsTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readMeetings(db: DatabaseSync): unknown[];
  canonicalizeMeeting(meeting: unknown, sortOrder: number): unknown;
  upsertMeeting(db: DatabaseSync, meeting: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteMeeting(db: DatabaseSync, id: string): void;
}

interface ContractsRepository {
  contractTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readContracts(db: DatabaseSync): unknown[];
  validateContract(contract: unknown, id: string): void;
  canonicalContract(contract: unknown): unknown;
  upsertContract(db: DatabaseSync, contract: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteContract(db: DatabaseSync, id: string): void;
}

interface FilesRepository {
  filesTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readFiles(db: DatabaseSync): unknown[];
  canonicalizeFile(file: unknown, sortOrder: number): unknown;
  upsertFile(db: DatabaseSync, file: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteFileReference(db: DatabaseSync, id: string): void;
}

interface MilestonesRepository {
  milestonesTableState(db: DatabaseSync): 'missing' | 'legacy' | 'relational';
  readMilestones(db: DatabaseSync): unknown[];
  canonicalizeMilestone(milestone: unknown, sortOrder: number): unknown;
  upsertMilestone(db: DatabaseSync, milestone: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteMilestone(db: DatabaseSync, id: string): void;
}

interface AncillaryRepository {
  ancillaryTableState(db: DatabaseSync, table: string): 'missing' | 'legacy' | 'relational';
  readAncillary(db: DatabaseSync, table: string): unknown[];
  canonicalizeAncillary(table: string, record: unknown): unknown;
  upsertAncillary(db: DatabaseSync, table: string, record: unknown, sortOrder: number, options: { updateSortOrder: boolean }): void;
  deleteAncillary(db: DatabaseSync, table: string, id: string): void;
}

export interface FtsSearchInput {
  query: string;
  projectId?: string;
  limit?: number;
  sampleMode?: boolean;
}

export interface FtsSearchHit {
  entityType: string;
  entityId: string;
  projectId: string;
  title: string;
  snippet: string;
}

export interface AnalyticsQueryInput {
  projectId?: string;
  personId?: string;
  startDate?: string;
  endDate?: string;
  sampleMode?: boolean;
}

export interface WorkspaceAnalyticsSummary {
  hoursSummary: {
    totalActualHours: number;
    totalPlannedHours: number;
    worklogCount: number;
  };
  byProject: Array<{
    projectId: string;
    projectName: string;
    budgetDays: number | null;
    actualHours: number;
    plannedHours: number;
    worklogCount: number;
    openItemCount: number;
    doneItemCount: number;
  }>;
  byPerson: Array<{
    personId: string;
    personName: string;
    actualHours: number;
    plannedHours: number;
    worklogCount: number;
  }>;
  byContractScope: Array<{
    scope: string;
    actualHours: number;
    worklogCount: number;
  }>;
  byWorkCategory: Array<{
    category: string;
    actualHours: number;
    worklogCount: number;
  }>;
  itemHealth: {
    totalItems: number;
    activeItems: number;
    doneItems: number;
    terminatedItems: number;
    waitingFeedbackItems: number;
    overdueCount: number;
  };
}

interface RecordNotification {
  id: string;
  message: string;
  level: 'info' | 'success' | 'warn' | 'error';
  timestamp: string;
  read: boolean;
}

export interface WorklogSaveRequest {
  sampleMode?: boolean;
  expectedWorkspaceUid: string;
  expectedRevision: number;
  worklog: Record<string, unknown>;
  sortOrder?: number;
  notification?: RecordNotification;
}

export interface NoteSaveRequest {
  sampleMode?: boolean;
  expectedWorkspaceUid: string;
  expectedRevision: number;
  note: Record<string, unknown>;
  sortOrder?: number;
}

export interface DeleteRecordRequest {
  sampleMode?: boolean;
  expectedWorkspaceUid: string;
  expectedRevision: number;
  id: string;
  notification?: RecordNotification;
}

export interface RecordMutationResult {
  revision: number;
  workspaceUid: string;
}

interface SearchFtsRepository {
  rebuildWorkspaceFts(db: DatabaseSync): { indexedCount: number };
  syncWorkspaceFts(db: DatabaseSync, changes: Record<string, string[]>): { indexedCount: number };
  searchWorkspaceFts(
    db: DatabaseSync,
    rawQuery: string,
    options?: { projectId?: string; limit?: number; entityTypes?: string[] }
  ): FtsSearchHit[];
}

interface AnalyticsQueriesRepository {
  queryWorkspaceAnalytics(
    db: DatabaseSync,
    options?: { projectId?: string; personId?: string; startDate?: string; endDate?: string }
  ): WorkspaceAnalyticsSummary;
}

interface SchemaValidator<T> {
  parse(value: unknown, label?: string): T;
}

interface CoreValidationModule {
  ftsQueryInputSchema: SchemaValidator<{ query: string; projectId?: string; limit?: number }>;
  analyticsQueryInputSchema: SchemaValidator<{ projectId?: string; personId?: string; startDate?: string; endDate?: string }>;
  worklogSaveCommandSchema: SchemaValidator<{
    expectedWorkspaceUid: string;
    expectedRevision: number;
    worklog: Record<string, unknown> & {
      id: string;
      date?: string;
      personId?: string;
      projectId?: string;
      itemId?: string;
      hours?: number | null;
      note?: string;
    };
    sortOrder?: number;
    notification?: RecordNotification;
  }>;
  noteSaveCommandSchema: SchemaValidator<{
    expectedWorkspaceUid: string;
    expectedRevision: number;
    note: Record<string, unknown> & {
      id: string;
      title: string;
      projectId: string;
      contentHtml: string;
      pinned: boolean;
      createdAt: string;
      updatedAt: string;
    };
    sortOrder?: number;
  }>;
  deleteRecordCommandSchema: SchemaValidator<{
    expectedWorkspaceUid: string;
    expectedRevision: number;
    id: string;
    notification?: RecordNotification;
  }>;
}

let peopleRepository: PeopleRepository | undefined;
let projectsRepository: ProjectsRepository | undefined;
let workItemsRepository: WorkItemsRepository | undefined;
let ancillaryRepository: AncillaryRepository | undefined;
let worklogsRepository: WorklogsRepository | undefined;
let meetingsRepository: MeetingsRepository | undefined;
let contractsRepository: ContractsRepository | undefined;
let filesRepository: FilesRepository | undefined;
let milestonesRepository: MilestonesRepository | undefined;
let searchFtsRepository: SearchFtsRepository | undefined;
let analyticsQueriesRepository: AnalyticsQueriesRepository | undefined;
let coreValidationModule: CoreValidationModule | undefined;

function getPeopleRepository(): PeopleRepository {
  if (!peopleRepository) {
    peopleRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'people.cjs')
    ) as PeopleRepository;
  }
  return peopleRepository;
}

function getProjectsRepository(): ProjectsRepository {
  if (!projectsRepository) {
    projectsRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'projects.cjs')
    ) as ProjectsRepository;
  }
  return projectsRepository;
}

function getSearchFtsRepository(): SearchFtsRepository {
  if (!searchFtsRepository) {
    searchFtsRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'search-fts.cjs')
    ) as SearchFtsRepository;
  }
  return searchFtsRepository;
}

function getAnalyticsQueriesRepository(): AnalyticsQueriesRepository {
  if (!analyticsQueriesRepository) {
    analyticsQueriesRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'analytics-queries.cjs')
    ) as AnalyticsQueriesRepository;
  }
  return analyticsQueriesRepository;
}

function getCoreValidation(): CoreValidationModule {
  if (!coreValidationModule) {
    coreValidationModule = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'core', 'src', 'validation.ts')
    ) as CoreValidationModule;
  }
  return coreValidationModule;
}

function getWorkItemsRepository(): WorkItemsRepository {
  if (!workItemsRepository) {
    workItemsRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'work-items.cjs')
    ) as WorkItemsRepository;
  }
  return workItemsRepository;
}

function getWorklogsRepository(): WorklogsRepository {
  if (!worklogsRepository) {
    worklogsRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'worklogs.cjs')
    ) as WorklogsRepository;
  }
  return worklogsRepository;
}

function getMeetingsRepository(): MeetingsRepository {
  if (!meetingsRepository) {
    meetingsRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'meetings.cjs')
    ) as MeetingsRepository;
  }
  return meetingsRepository;
}

function getContractsRepository(): ContractsRepository {
  if (!contractsRepository) {
    contractsRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'relational-contracts.cjs')
    ) as ContractsRepository;
  }
  return contractsRepository;
}

function getFilesRepository(): FilesRepository {
  if (!filesRepository) filesRepository = createRequire(__filename)(
    path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'files.cjs')
  ) as FilesRepository;
  return filesRepository;
}

function getMilestonesRepository(): MilestonesRepository {
  if (!milestonesRepository) milestonesRepository = createRequire(__filename)(
    path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'milestones.cjs')
  ) as MilestonesRepository;
  return milestonesRepository;
}

function getAncillaryRepository(): AncillaryRepository {
  if (!ancillaryRepository) {
    ancillaryRepository = createRequire(__filename)(
      path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'relational-ancillary.cjs')
    ) as AncillaryRepository;
  }
  return ancillaryRepository;
}

export function allocateNextId(db: DatabaseSync, prefix: string, existingIds: string[] = [], padWidth = 3): string {
  const metaKey = `seq:${prefix}`;
  const stored = Number(getMeta(db, metaKey) || '0');
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  let maxExisting = stored;
  for (const id of existingIds) {
    const m = re.exec(id);
    if (m) {
      const n = Number(m[1]);
      if (n > maxExisting) maxExisting = n;
    }
  }
  const next = maxExisting + 1;
  setMeta(db, metaKey, String(next));
  return `${prefix}-${String(next).padStart(padWidth, '0')}`;
}

function syncSequencesFromData(db: DatabaseSync, data: Record<string, unknown>): void {
  const pairs: Array<[string, unknown, number]> = [
    ['P', data.projects, 3],
    ['U', data.people, 2],
    ['WI', data.workItems, 3],
    ['MTG', data.meetings, 3],
    ['F', data.files, 3],
    ['CT', data.contracts, 3],
    ['SIG', data.signals, 3],
    ['WL', data.worklogs, 3],
    ['NOTE', data.notes, 3],
    ['MS', data.milestones, 3],
    ['RSK', data.risks, 3],
    ['MTD', data.mentionTodos, 3],
  ];
  for (const [prefix, list] of pairs) {
    if (!Array.isArray(list)) continue;
    const metaKey = `seq:${prefix}`;
    let maxNum = Number(getMeta(db, metaKey) || '0');
    const re = new RegExp(`^${prefix}-(\\d+)$`);
    for (const item of list) {
      const id = (item as { id?: unknown })?.id;
      if (typeof id === 'string') {
        const m = re.exec(id);
        if (m) {
          const n = Number(m[1]);
          if (n > maxNum) maxNum = n;
        }
      }
    }
    setMeta(db, metaKey, String(maxNum));
  }

  const modMetaKey = 'seq:MOD';
  let maxModNum = Number(getMeta(db, modMetaKey) || '0');
  const modRe = /^MOD-(\d+)$/;
  if (Array.isArray(data.contracts)) {
    for (const ct of data.contracts) {
      const mods = (ct as { modules?: unknown })?.modules;
      if (!Array.isArray(mods)) continue;
      for (const mod of mods) {
        const id = (mod as { id?: unknown })?.id;
        if (typeof id === 'string') {
          const m = modRe.exec(id);
          if (m) {
            const n = Number(m[1]);
            if (n > maxModNum) maxModNum = n;
          }
        }
      }
    }
  }
  setMeta(db, modMetaKey, String(maxModNum));
}

export function getDbRevision(db: DatabaseSync): number {
  return Number(getMeta(db, 'revision') || '0') || 0;
}

/** Read identity and revision from the same SQLite snapshot. */
export function getWorkspaceVersion(db: DatabaseSync): { revision: number; workspaceUid: string } {
  const rows = db.prepare("SELECT key, value FROM meta WHERE key IN ('revision', 'workspace_uid')").all() as Array<{ key: string; value: string }>;
  const values = new Map(rows.map((row) => [row.key, row.value]));
  return { revision: Number(values.get('revision') || '0') || 0, workspaceUid: values.get('workspace_uid') || '' };
}

function stableJson(val: unknown): string {
  return JSON.stringify(val ?? null);
}

// Relation migration reconstructs records in a different key order and turns
// a few legacy omissions into explicit domain defaults. Compare only those
// migrated entity types semantically; keep other collections' merge policy intact.
const RELATIONAL_ENTITY_KEYS = new Set(['projects', 'people', 'workItems', 'worklogs', 'meetings', 'contracts', 'files', 'milestones', 'signals', 'notes', 'notifications', 'mentionTodos', 'risks', 'reportSnapshots']);
const WORK_ITEM_RELATIONS = new Set([
  'relatedProjectIds', 'participantIds', 'assignments', 'linkedItemIds', 'sources',
  'actions', 'activities', 'fileIds', 'recurringCompletions',
]);
function normalizeJsonShape(value: unknown): unknown {
  if (typeof value === 'number' && value === 0) return 0;
  if (Array.isArray(value)) return value.map((entry) => entry === undefined ? null : normalizeJsonShape(entry));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, normalizeJsonShape(entry)]));
  }
  return value;
}
function emptyRelation(value: unknown): unknown {
  return value === undefined || value === null ? [] : value;
}
function normalizeActivityForMerge(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const activity = { ...(value as Record<string, unknown>) };
  activity.mentions = emptyRelation(activity.mentions);
  activity.attachmentFileIds = emptyRelation(activity.attachmentFileIds);
  return activity;
}
function normalizeMeetingCandidateForMerge(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const candidate = { ...(value as Record<string, unknown>) };
  if (candidate.parentId === null) delete candidate.parentId;
  return candidate;
}
function normalizeMeetingRecurrenceForMerge(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return value;
  const recurrence = { ...(value as Record<string, unknown>) };
  if (recurrence.exceptions === undefined || recurrence.exceptions === null) recurrence.exceptions = {};
  return recurrence;
}
const CONTRACT_COLLECTIONS = new Set(['modules', 'clauses', 'teams', 'attachments', 'installments']);
const INSTALLMENT_COLLECTIONS = new Set(['conditions', 'applyMaterials', 'extraMaterials', 'invoiceFiles', 'attachments', 'payments', 'receipts']);
function contractIdForMerge(recordId: string): string {
  const childIndex = recordId.search(/\.(?:modules|clauses|teams|installments|attachments)\[/);
  return childIndex < 0 ? recordId : recordId.slice(0, childIndex);
}
function normalizeContractChildForMerge(field: string, value: unknown, contractId: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const child = { ...(value as Record<string, unknown>) };
  if (field === 'modules') {
    if (child.contractId === undefined || child.contractId === '') child.contractId = contractId;
    if (child.parentId === undefined) child.parentId = null;
    if (child.code === undefined) child.code = '';
    if (child.name === undefined) child.name = '';
    if (child.scope === undefined) child.scope = 'in';
  } else if (field === 'clauses' && child.linkedItemIds === undefined) child.linkedItemIds = [];
  else if (field === 'teams' && child.memberIds === undefined) child.memberIds = [];
  else if (field === 'installments') {
    for (const key of INSTALLMENT_COLLECTIONS) if (child[key] === undefined) child[key] = [];
  }
  return child;
}
function sortedJsonShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJsonShape);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, sortedJsonShape(entry)])
  );
  return value;
}
function normalizeMergeField(collection: string, recordId: string, field: string, value: unknown): unknown {
  if (collection === 'projects') {
    if (field === 'members' && value === undefined) return [];
    if (field === 'budgetDays' && value === undefined) return null;
  }
  if (collection === 'people' && field === 'tags' && value === undefined) return [];
  if (collection === 'worklogs' && field === 'hours' && value === undefined) return null;
  if ((collection === 'files' && field === 'linkedItems') || (collection === 'milestones' && field === 'fileIds')) return emptyRelation(value);
  if (((collection === 'signals' && field === 'mentions') || (collection === 'notes' && ['tags', 'linkedMeetingIds', 'linkedItemIds'].includes(field)) ||
       (collection === 'reportSnapshots' && field === 'reportTags')) && value === undefined) return [];
  if (collection === 'contracts') {
    const parentId = contractIdForMerge(recordId);
    if (CONTRACT_COLLECTIONS.has(field)) {
      const normalized = value === undefined ? [] : value;
      return Array.isArray(normalized) ? normalized.map((entry) => normalizeContractChildForMerge(field, entry, parentId)) : normalized;
    }
    if (recordId.includes('.modules[')) {
      if (field === 'parentId' && value === undefined) return null;
      if (field === 'contractId' && (value === undefined || value === '')) return parentId;
      if ((field === 'code' || field === 'name') && value === undefined) return '';
      if (field === 'scope' && value === undefined) return 'in';
    }
    if ((recordId.includes('.clauses[') && field === 'linkedItemIds') ||
        (recordId.includes('.teams[') && field === 'memberIds') ||
        (recordId.includes('.installments[') && INSTALLMENT_COLLECTIONS.has(field))) {
      if (value === undefined) return [];
    }
  }
  if (collection === 'meetings') {
    if (recordId.includes('.candidates[') && field === 'parentId' && value === null) return undefined;
    if (field === 'recurrence') return normalizeMeetingRecurrenceForMerge(value);
    if (['relatedProjectIds', 'attendees', 'mediaFiles', 'notesHtml', 'chapters', 'candidates'].includes(field)) {
      const normalized = emptyRelation(value);
      if (field === 'candidates' && Array.isArray(normalized)) return normalized.map(normalizeMeetingCandidateForMerge);
      return normalized;
    }
  }
  if (collection === 'workItems') {
    if (recordId.includes('.activities[') && (field === 'mentions' || field === 'attachmentFileIds')) return emptyRelation(value);
    if (WORK_ITEM_RELATIONS.has(field)) {
      const normalized = emptyRelation(value);
      if (field === 'activities' && Array.isArray(normalized)) return normalized.map(normalizeActivityForMerge);
      return normalized;
    }
    if ((field === 'parentId' || field === 'contractRef' || field === 'attributionMode' || field === 'contractScope' || field === 'estimatedHours') && value === undefined) return null;
    if (field === 'recurrence' && value === null) return undefined;
  }
  return value;
}
function mergeFieldEqual(collection: string, recordId: string, field: string, left: unknown, right: unknown): boolean {
  // An absent recurrence exception means the meeting takes place normally;
  // an explicit null means cancellation. Their difference must survive merge.
  if (collection === 'meetings' && recordId.endsWith('.exceptions')) {
    return isDeepStrictEqual(normalizeJsonShape(left), normalizeJsonShape(right));
  }
  if (!RELATIONAL_ENTITY_KEYS.has(collection)) return stableJson(left) === stableJson(right);
  return isDeepStrictEqual(normalizeJsonShape(normalizeMergeField(collection, recordId, field, left)), normalizeJsonShape(normalizeMergeField(collection, recordId, field, right)));
}
function normalizedEntityForMerge(collection: string, value: Record<string, unknown>): Record<string, unknown> {
  const entity = { ...value };
  const defaults: Record<string, string[]> = {
    projects: ['members', 'budgetDays'], people: ['tags'], worklogs: ['hours'],
    meetings: ['relatedProjectIds', 'attendees', 'mediaFiles', 'notesHtml', 'chapters', 'candidates', 'recurrence'],
    contracts: [...CONTRACT_COLLECTIONS],
    files: ['linkedItems'], milestones: ['fileIds'],
    signals: ['mentions'], notes: ['tags', 'linkedMeetingIds', 'linkedItemIds'], reportSnapshots: ['reportTags'],
    workItems: [...WORK_ITEM_RELATIONS, 'parentId', 'contractRef', 'attributionMode', 'contractScope', 'estimatedHours', 'recurrence'],
  };
  for (const key of defaults[collection] ?? []) {
    const normalized = normalizeMergeField(collection, typeof entity.id === 'string' ? entity.id : '', key, entity[key]);
    if (normalized === undefined) delete entity[key];
    else entity[key] = normalized;
  }
  return entity;
}
function mergeEntityEqual(collection: string, left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  if (!RELATIONAL_ENTITY_KEYS.has(collection)) return stableJson(left) === stableJson(right);
  return isDeepStrictEqual(normalizeJsonShape(normalizedEntityForMerge(collection, left)), normalizeJsonShape(normalizedEntityForMerge(collection, right)));
}
function mergeSubItemEqual(collection: string, field: string, left: unknown, right: unknown, recordId = ''): boolean {
  if (collection === 'workItems' && field === 'activities') {
    return isDeepStrictEqual(normalizeJsonShape(normalizeActivityForMerge(left)), normalizeJsonShape(normalizeActivityForMerge(right)));
  }
  if (collection === 'meetings' && field === 'candidates') {
    return isDeepStrictEqual(normalizeJsonShape(normalizeMeetingCandidateForMerge(left)), normalizeJsonShape(normalizeMeetingCandidateForMerge(right)));
  }
  if (collection === 'contracts' && CONTRACT_COLLECTIONS.has(field)) {
    return isDeepStrictEqual(normalizeJsonShape(normalizeContractChildForMerge(field, left, contractIdForMerge(recordId))),
      normalizeJsonShape(normalizeContractChildForMerge(field, right, contractIdForMerge(recordId))));
  }
  if (collection === 'contracts' && recordId.includes('.installments[') && INSTALLMENT_COLLECTIONS.has(field)) {
    return isDeepStrictEqual(normalizeJsonShape(left), normalizeJsonShape(right));
  }
  const relationalChildren = collection === 'projects' ? new Set(['members'])
    : collection === 'workItems' ? new Set(['assignments', 'sources', 'actions', 'recurringCompletions'])
      : collection === 'meetings' ? new Set(['mediaFiles', 'chapters']) : null;
  return relationalChildren?.has(field)
    ? isDeepStrictEqual(normalizeJsonShape(left), normalizeJsonShape(right))
    : stableJson(left) === stableJson(right);
}

const COLLECTION_PREFIX_MAP: Record<string, { prefix: string; padWidth: number }> = {
  projects: { prefix: 'P', padWidth: 3 },
  people: { prefix: 'U', padWidth: 2 },
  workItems: { prefix: 'WI', padWidth: 3 },
  signals: { prefix: 'SIG', padWidth: 3 },
  meetings: { prefix: 'MTG', padWidth: 3 },
  files: { prefix: 'F', padWidth: 3 },
  contracts: { prefix: 'CT', padWidth: 3 },
  contractModules: { prefix: 'MOD', padWidth: 3 },
  worklogs: { prefix: 'WL', padWidth: 3 },
  notes: { prefix: 'NOTE', padWidth: 3 },
  milestones: { prefix: 'MS', padWidth: 3 },
  risks: { prefix: 'RSK', padWidth: 3 },
  mentionTodos: { prefix: 'MTD', padWidth: 3 },
};

const APPENDABLE_SUBARRAY_KEYS = new Set([
  'activities',
  'recurringCompletions',
  'sources',
  'actions',
  'assignments',
  'candidates',
  'members',
  'teams',
  'conditions',
  'applyMaterials',
  'extraMaterials',
  'invoiceFiles',
  'receipts',
  'modules',
  'clauses',
  'installments',
  'payments',
  'attachments',
  'mediaFiles',
  'notesHtml',
  'chapters',
  'fileIds',
  'linkedItemIds',
  'participantIds',
]);

export interface MergeConflict {
  collection: string;
  id: string;
  field: string;
  cliValue: unknown;
  desktopValue: unknown;
}

function subItemKey(field: string, item: unknown, collection = '', recordId = ''): string {
  if (!item || typeof item !== 'object') return stableJson(item);
  const rec = item as Record<string, unknown>;
  if (field === 'activities' && typeof rec.worklogId === 'string' && rec.worklogId) {
    return `wl:${rec.worklogId}`;
  }
  // A completion belongs to an occurrence, even if another client used a
  // different ID. Different occurrence dates must never collapse by ID.
  if (field === 'recurringCompletions' && typeof rec.occurrenceDate === 'string' && rec.occurrenceDate) {
    return `occ:${rec.occurrenceDate}`;
  }
  if (typeof rec.id === 'string' && rec.id) return `id:${rec.id}`;
  if (field === 'candidates' && collection === 'meetings') {
    return `candidate:${JSON.stringify(sortedJsonShape(normalizeJsonShape(normalizeMeetingCandidateForMerge(item))))}`;
  }
  if (field === 'activities') {
    return `act:${rec.date ?? ''}|${rec.actor ?? ''}|${rec.kind ?? ''}|${rec.text ?? ''}`;
  }
  if (field === 'sources') {
    return `src:${rec.type ?? ''}|${rec.refId ?? ''}|${rec.label ?? ''}|${rec.quote ?? ''}`;
  }
  if (field === 'members') {
    return `mem:${rec.personId ?? ''}`;
  }
  if (field === 'clauses') {
    return `cls:${String(rec.no ?? '').trim()}`;
  }
  if (field === 'payments') {
    return `pay:${rec.date ?? ''}|${rec.amount ?? ''}|${rec.channel ?? ''}|${rec.note ?? ''}`;
  }
  // Contract rows reconstructed by SQLite use a fixed property order. Legacy
  // anonymous conditions/materials/attachments may use another order, so
  // their identity must follow the same semantic defaults as their equality.
  if (collection === 'contracts') {
    const normalized = normalizeContractChildForMerge(field, item, contractIdForMerge(recordId));
    return `contract-child:${JSON.stringify(sortedJsonShape(normalizeJsonShape(normalized)))}`;
  }
  return stableJson(item);
}

// Legacy arrays may contain indistinguishable historical entries. A Map keyed
// by their derived identity silently collapses those entries. Pair unchanged
// occurrences first, then conservatively pair the remaining occurrences and
// retain edited entries that concurrently disappear on the other side.
function mergeSubArrayWithDuplicates(
  collectionKey: string,
  recordId: string,
  field: string,
  base: unknown[],
  next: unknown[],
  current: unknown[],
  conflicts: MergeConflict[]
): unknown[] {
  const keys = base.map((entry) => subItemKey(field, entry, collectionKey, recordId));
  const match = (side: unknown[]) => {
    const sideKeys = side.map((entry) => subItemKey(field, entry, collectionKey, recordId));
    const baseToSide = new Map<number, number>();
    const usedSide = new Set<number>();
    for (let s = 0; s < side.length; s += 1) {
      const b = base.findIndex((entry, index) => !baseToSide.has(index) && keys[index] === sideKeys[s] && mergeSubItemEqual(collectionKey, field, entry, side[s], recordId));
      if (b >= 0) { baseToSide.set(b, s); usedSide.add(s); }
    }
    for (let s = 0; s < side.length; s += 1) {
      if (usedSide.has(s)) continue;
      const b = keys.findIndex((key, index) => !baseToSide.has(index) && key === sideKeys[s]);
      if (b >= 0) { baseToSide.set(b, s); usedSide.add(s); }
    }
    return { baseToSide, usedSide, sideKeys };
  };
  const a = match(next);
  const b = match(current);
  const added: unknown[] = [];
  const pairedCurrentAdds = new Set<number>();
  for (let ni = 0; ni < next.length; ni += 1) {
    if (a.usedSide.has(ni)) continue;
    const candidate = next[ni];
    const anonymousActivity = field === 'activities' && candidate && typeof candidate === 'object' &&
      !(candidate as Record<string, unknown>).id && !(candidate as Record<string, unknown>).worklogId;
    let ci = -1;
    if (!anonymousActivity) {
      ci = current.findIndex((value, index) => !b.usedSide.has(index) && !pairedCurrentAdds.has(index) &&
        b.sideKeys[index] === a.sideKeys[ni] && mergeSubItemEqual(collectionKey, field, candidate, value, recordId));
      if (ci < 0) ci = current.findIndex((_value, index) => !b.usedSide.has(index) && !pairedCurrentAdds.has(index) && b.sideKeys[index] === a.sideKeys[ni]);
    }
    added.push(candidate);
    if (ci >= 0) {
      pairedCurrentAdds.add(ci);
      if (!mergeSubItemEqual(collectionKey, field, candidate, current[ci], recordId)) {
        conflicts.push({ collection: collectionKey, id: recordId, field: `${field}[${a.sideKeys[ni]}]`, desktopValue: candidate, cliValue: current[ci] });
      }
    }
  }
  for (let ci = 0; ci < current.length; ci += 1) if (!b.usedSide.has(ci) && !pairedCurrentAdds.has(ci)) added.push(current[ci]);

  const retained: Array<{ order: number; value: unknown }> = [];
  for (let index = 0; index < base.length; index += 1) {
    const ni = a.baseToSide.get(index);
    const ci = b.baseToSide.get(index);
    const before = base[index];
    const desktop = ni === undefined ? undefined : next[ni];
    const external = ci === undefined ? undefined : current[ci];
    const changedDesktop = ni !== undefined && !mergeSubItemEqual(collectionKey, field, before, desktop, recordId);
    const changedExternal = ci !== undefined && !mergeSubItemEqual(collectionKey, field, before, external, recordId);
    if (ni === undefined && ci === undefined) continue;
    if (ni === undefined || ci === undefined) {
      if (!changedDesktop && !changedExternal) continue;
      conflicts.push({ collection: collectionKey, id: recordId, field: `${field}[${keys[index]}]`, desktopValue: desktop, cliValue: external });
      retained.push({ order: ni ?? next.length + (ci ?? 0), value: ni === undefined ? external : desktop });
      continue;
    }
    let value = changedDesktop ? desktop : external;
    if (changedDesktop && changedExternal && before && desktop && external &&
        typeof before === 'object' && typeof desktop === 'object' && typeof external === 'object' &&
        !Array.isArray(before) && !Array.isArray(desktop) && !Array.isArray(external)) {
      value = mergeRecordFields(collectionKey, `${recordId}.${field}[${keys[index]}]`,
        before as Record<string, unknown>, desktop as Record<string, unknown>, external as Record<string, unknown>, conflicts);
    }
    retained.push({ order: ni, value });
  }
  retained.sort((left, right) => left.order - right.order);
  return [...added, ...retained.map((entry) => entry.value)];
}

function mergeSubArray(
  collectionKey: string,
  recordId: string,
  field: string,
  baseVal: unknown,
  nextVal: unknown,
  currVal: unknown,
  conflicts: MergeConflict[]
): unknown[] {
  const baseArr = Array.isArray(baseVal) ? baseVal : [];
  const nextArr = Array.isArray(nextVal) ? nextVal : [];
  const currArr = Array.isArray(currVal) ? currVal : [];

  const hasRepeatedKey = (entries: unknown[]) => {
    const keys = entries.map((entry) => subItemKey(field, entry, collectionKey, recordId));
    return new Set(keys).size !== keys.length;
  };
  // Two clients may independently append identical legacy activities, even
  // when there was no duplicate in the base. Without an ID those are two
  // distinct observations, not a shared identity to collapse.
  const baseKeys = new Set(baseArr.map((entry) => subItemKey(field, entry, collectionKey, recordId)));
  const anonymousKey = (entry: unknown): string | null => {
    if (field !== 'activities' || !entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const activity = entry as Record<string, unknown>;
    if (activity.id || activity.worklogId) return null;
    const key = subItemKey(field, entry, collectionKey, recordId);
    return baseKeys.has(key) ? null : key;
  };
  const currentAnonymousAdds = new Set(currArr.map(anonymousKey).filter((key): key is string => key !== null));
  const concurrentAnonymousAdd = nextArr.some((entry) => {
    const key = anonymousKey(entry);
    return key !== null && currentAnonymousAdds.has(key);
  });
  if (concurrentAnonymousAdd || [baseArr, nextArr, currArr].some(hasRepeatedKey)) {
    return mergeSubArrayWithDuplicates(collectionKey, recordId, field, baseArr, nextArr, currArr, conflicts);
  }

  const baseMap = new Map<string, unknown>();
  for (const x of baseArr) baseMap.set(subItemKey(field, x, collectionKey, recordId), x);
  const currMap = new Map<string, unknown>();
  for (const x of currArr) currMap.set(subItemKey(field, x, collectionKey, recordId), x);

  const merged: unknown[] = [];
  const seen = new Set<string>();

  // 1. Newly added by desktop
  const addedByDesktop = new Map<string, unknown>();
  for (const item of nextArr) {
    const k = subItemKey(field, item, collectionKey, recordId);
    if (!baseMap.has(k) && !seen.has(k)) {
      merged.push(item);
      seen.add(k);
      addedByDesktop.set(k, item);
    }
  }
  // 2. Newly added by CLI
  for (const item of currArr) {
    const k = subItemKey(field, item, collectionKey, recordId);
    if (!baseMap.has(k)) {
      if (!seen.has(k)) {
        merged.push(item);
        seen.add(k);
      } else if (addedByDesktop.has(k) && !mergeSubItemEqual(collectionKey, field, addedByDesktop.get(k), item, recordId)) {
        conflicts.push({
          collection: collectionKey,
          id: recordId,
          field: `${field}[${k}]`,
          desktopValue: addedByDesktop.get(k),
          cliValue: item,
        });
      }
    }
  }
  // 3. Existing items from base: field-level 3-way merge when BOTH sides modified the same nested object!
  for (const item of nextArr) {
    const k = subItemKey(field, item, collectionKey, recordId);
    if (seen.has(k)) continue;
    if (currMap.has(k)) {
      const baseItem = baseMap.get(k);
      const currItem = currMap.get(k);
      const desktopModified = !mergeSubItemEqual(collectionKey, field, item, baseItem, recordId);
      const cliModified = !mergeSubItemEqual(collectionKey, field, currItem, baseItem, recordId);
      if (
        desktopModified &&
        cliModified &&
        baseItem &&
        item &&
        currItem &&
        typeof baseItem === 'object' &&
        typeof item === 'object' &&
        typeof currItem === 'object' &&
        !Array.isArray(item)
      ) {
        merged.push(
          mergeRecordFields(
            collectionKey,
            `${recordId}.${field}[${k}]`,
            baseItem as Record<string, unknown>,
            item as Record<string, unknown>,
            currItem as Record<string, unknown>,
            conflicts
          )
        );
      } else {
        merged.push(desktopModified ? item : currItem);
      }
      seen.add(k);
    }
  }
  // 4. Items deleted by desktop (in base, absent from next): preserve if CLI concurrently modified them!
  for (const [k, baseItem] of baseMap.entries()) {
    if (seen.has(k)) continue;
    const currItem = currMap.get(k);
    if (currItem && !mergeSubItemEqual(collectionKey, field, currItem, baseItem, recordId)) {
      merged.push(currItem);
      seen.add(k);
    }
  }
  return merged;
}

const DERIVED_CACHE_FIELDS: Record<string, Set<string>> = {
  projects: new Set(['usedDays']),
};

function isRecurringDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function isStoppedRecurringWindow(rule: Record<string, unknown>): boolean {
  return isRecurringDate(rule.startDate) && isRecurringDate(rule.until) && rule.until < rule.startDate;
}

/** A finite end newly set or moved earlier is an explicit restriction on the series. */
function isShortenedRecurringEnd(rule: Record<string, unknown>, base: Record<string, unknown>): boolean {
  if (!isRecurringDate(rule.until)) return false;
  if (base.until === undefined || base.until === null || base.until === '') return true;
  return isRecurringDate(base.until) && rule.until < base.until;
}

const RECURRING_SCHEDULE_FIELDS = ['frequency', 'startDate', 'until'] as const;

function recurringSchedule(rule: Record<string, unknown>): string {
  // Missing, null and empty end dates are all equivalent to no limit.
  return stableJson([rule.frequency, rule.startDate, rule.until || null]);
}

function mergeRecordFields(
  collectionKey: string,
  recordId: string,
  baseObj: Record<string, unknown>,
  nextObj: Record<string, unknown>,
  currObj: Record<string, unknown>,
  conflicts: MergeConflict[]
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...currObj };
  const derivedSet = DERIVED_CACHE_FIELDS[collectionKey];
  const keys = new Set([...Object.keys(baseObj), ...Object.keys(nextObj), ...Object.keys(currObj)]);
  for (const k of keys) {
    const desktopChanged = !mergeFieldEqual(collectionKey, recordId, k, nextObj[k], baseObj[k]);
    const cliChanged = !mergeFieldEqual(collectionKey, recordId, k, currObj[k], baseObj[k]);
    if (collectionKey === 'meetings' && k === 'recurrence' && desktopChanged && cliChanged &&
        baseObj[k] && nextObj[k] && currObj[k] &&
        typeof baseObj[k] === 'object' && typeof nextObj[k] === 'object' && typeof currObj[k] === 'object') {
      const baseRule = baseObj[k] as Record<string, unknown>;
      const nextRule = nextObj[k] as Record<string, unknown>;
      const currRule = currObj[k] as Record<string, unknown>;
      const withoutExceptions = (rule: Record<string, unknown>) => Object.fromEntries(Object.entries(rule).filter(([field]) => field !== 'exceptions'));
      const mergedRule = mergeRecordFields(collectionKey, recordId, withoutExceptions(baseRule), withoutExceptions(nextRule), withoutExceptions(currRule), conflicts);
      if (baseRule.exceptions || nextRule.exceptions || currRule.exceptions) {
        mergedRule.exceptions = mergeRecordFields(collectionKey, `${recordId}.exceptions`,
          (baseRule.exceptions ?? {}) as Record<string, unknown>, (nextRule.exceptions ?? {}) as Record<string, unknown>,
          (currRule.exceptions ?? {}) as Record<string, unknown>, conflicts);
      }
      merged[k] = mergedRule;
    } else if (collectionKey === 'workItems' && k === 'recurrence' && desktopChanged && cliChanged &&
        baseObj[k] && nextObj[k] && currObj[k] &&
        typeof baseObj[k] === 'object' && typeof nextObj[k] === 'object' && typeof currObj[k] === 'object') {
      const baseRule = baseObj[k] as Record<string, unknown>;
      const nextRule = nextObj[k] as Record<string, unknown>;
      const currRule = currObj[k] as Record<string, unknown>;
      const withoutSchedule = (rule: Record<string, unknown>) => Object.fromEntries(
        Object.entries(rule).filter(([field]) => !(RECURRING_SCHEDULE_FIELDS as readonly string[]).includes(field))
      );
      const mergedRule = mergeRecordFields(collectionKey, `${recordId}.recurrence`,
        withoutSchedule(baseRule), withoutSchedule(nextRule), withoutSchedule(currRule), conflicts);
      const baseSchedule = recurringSchedule(baseRule);
      const nextSchedule = recurringSchedule(nextRule);
      const currSchedule = recurringSchedule(currRule);
      const desktopChangedSchedule = nextSchedule !== baseSchedule;
      const cliChangedSchedule = currSchedule !== baseSchedule;
      let chosenRule = desktopChangedSchedule ? nextRule : currRule;
      if (desktopChangedSchedule && cliChangedSchedule && nextSchedule !== currSchedule) {
        // The frequency and date bounds describe one schedule. Never invent a
        // combination neither client chose; retain both versions for recovery.
        conflicts.push({ collection: collectionKey, id: recordId, field: 'recurrence', desktopValue: nextRule, cliValue: currRule });
        // Preserve an explicit stop before the first occurrence. Otherwise an
        // end newly set or shortened takes priority over a concurrent change
        // that would extend or remove it. If both ends shorten, keep the earlier.
        const desktopStopped = isStoppedRecurringWindow(nextRule);
        const cliStopped = isStoppedRecurringWindow(currRule);
        if (cliStopped && !desktopStopped) {
          chosenRule = currRule;
        } else if (!desktopStopped && !cliStopped) {
          const desktopShortened = isShortenedRecurringEnd(nextRule, baseRule);
          const cliShortened = isShortenedRecurringEnd(currRule, baseRule);
          if (cliShortened && (!desktopShortened || String(currRule.until) < String(nextRule.until))) chosenRule = currRule;
        }
      }
      for (const field of RECURRING_SCHEDULE_FIELDS) {
        if (chosenRule[field] === undefined) delete mergedRule[field];
        else mergedRule[field] = chosenRule[field];
      }
      merged[k] = mergedRule;
    } else if ((APPENDABLE_SUBARRAY_KEYS.has(k) ||
        (collectionKey === 'files' && k === 'linkedItems') ||
        (collectionKey === 'notes' && (k === 'linkedMeetingIds' || k === 'linkedItemIds')) ||
        (collectionKey === 'workItems' && recordId.includes('.activities[') && (k === 'mentions' || k === 'attachmentFileIds'))) && desktopChanged && cliChanged) {
      merged[k] = mergeSubArray(collectionKey, recordId, k, baseObj[k], nextObj[k], currObj[k], conflicts);
    } else if (desktopChanged) {
      if (cliChanged && !derivedSet?.has(k) && !mergeFieldEqual(collectionKey, recordId, k, nextObj[k], currObj[k])) {
        conflicts.push({
          collection: collectionKey,
          id: recordId,
          field: k,
          cliValue: currObj[k],
          desktopValue: nextObj[k],
        });
      }
      if (nextObj[k] === undefined) delete merged[k];
      else merged[k] = nextObj[k];
    }
  }
  return merged;
}

function remapIdValue(val: unknown, map: Map<string, string>): unknown {
  return typeof val === 'string' && map.has(val) ? map.get(val) : val;
}

function remapIdArray(arr: unknown, map: Map<string, string>): unknown {
  if (!Array.isArray(arr)) return arr;
  return arr.map((v) => remapIdValue(v, map));
}

function remapAddedIdArray(arr: unknown, base: unknown, map: Map<string, string>): unknown {
  if (!Array.isArray(arr)) return arr;
  const counts = new Map<unknown, number>();
  if (Array.isArray(base)) for (const value of base) counts.set(value, (counts.get(value) ?? 0) + 1);
  return arr.map((value) => {
    const count = counts.get(value) ?? 0;
    if (count > 0) { counts.set(value, count - 1); return value; }
    return remapIdValue(value, map);
  });
}

function remapMentionMarkup(value: unknown, people: Map<string, string>): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/(@[^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)\(([^()\s]+)\)/g,
        (full, name: string, id: string) => people.has(id) ? `${name}(${people.get(id)})` : full)
      .replace(/(data-person-id=["'])([^"']+)(["'])/g,
        (full, prefix: string, id: string, suffix: string) => people.has(id) ? `${prefix}${people.get(id)}${suffix}` : full);
  }
  if (Array.isArray(value)) return value.map((entry) => remapMentionMarkup(entry, people));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, remapMentionMarkup(entry, people)]));
  }
  return value;
}

/**
 * Rewrites foreign-key references ONLY inside Desktop's cloned `nextData`
 * (never touching any CLI record from `currData`!) after Desktop's colliding
 * newly created IDs have been re-allocated.
 */
function remapDesktopCloneReferences(
  nextClone: Record<string, unknown>,
  baseData: Record<string, unknown>,
  remappedByCollection: Map<string, Map<string, string>>
): void {
  const projMap = remappedByCollection.get('projects') ?? new Map<string, string>();
  const personMap = remappedByCollection.get('people') ?? new Map<string, string>();
  const itemMap = remappedByCollection.get('workItems') ?? new Map<string, string>();
  const meetingMap = remappedByCollection.get('meetings') ?? new Map<string, string>();
  const fileMap = remappedByCollection.get('files') ?? new Map<string, string>();
  const contractMap = remappedByCollection.get('contracts') ?? new Map<string, string>();
  const moduleMap = remappedByCollection.get('contractModules') ?? new Map<string, string>();
  const signalMap = remappedByCollection.get('signals') ?? new Map<string, string>();
  const noteMap = remappedByCollection.get('notes') ?? new Map<string, string>();
  const baseNotes = new Map(((Array.isArray(baseData.notes) ? baseData.notes : []) as Array<Record<string, unknown>>)
    .filter((note) => typeof note.id === 'string').map((note) => [note.id as string, note]));
  const worklogMap = remappedByCollection.get('worklogs') ?? new Map<string, string>();
  const milestoneMap = remappedByCollection.get('milestones') ?? new Map<string, string>();
  const riskMap = remappedByCollection.get('risks') ?? new Map<string, string>();
  const mentionTodoMap = remappedByCollection.get('mentionTodos') ?? new Map<string, string>();
  const allIdMap = new Map<string, string>([
    ...projMap,
    ...personMap,
    ...itemMap,
    ...meetingMap,
    ...fileMap,
    ...contractMap,
    ...moduleMap,
    ...signalMap,
    ...noteMap,
    ...worklogMap,
    ...milestoneMap,
    ...riskMap,
    ...mentionTodoMap,
  ]);
  if (allIdMap.size === 0) {
    return;
  }

  const baseIdSet = (key: string): Set<string> =>
    new Set(
      (Array.isArray(baseData[key]) ? baseData[key] : [])
        .map((r) => (r as { id?: unknown })?.id)
        .filter((id): id is string => typeof id === 'string')
    );

  // Helper: remap record's FK fields ONLY if the record is new in desktop OR that field changed from base
  const isNewOrFieldChanged = (key: string, rec: Record<string, unknown>, field: string): boolean => {
    const id = typeof rec.id === 'string' ? rec.id : '';
    if (!id || !baseIdSet(key).has(id)) return true;
    const baseRec = (Array.isArray(baseData[key]) ? baseData[key] : []).find(
      (b) => (b as { id?: unknown })?.id === id
    ) as Record<string, unknown> | undefined;
    return !baseRec || stableJson(rec[field]) !== stableJson(baseRec[field]);
  };

  if (personMap.size > 0) {
    const fields: Record<string, string[]> = {
      workItems: ['title', 'titleMentionText', 'summary', 'activities'], meetings: ['title', 'summary', 'notesHtml', 'chapters', 'transcriptSnippet', 'candidates'],
      notes: ['contentHtml'], reportSnapshots: ['reportContentHtml'], risks: ['mitigation'], mentionTodos: ['text'], worklogs: ['note'], signals: ['raw'],
    };
    for (const [collection, names] of Object.entries(fields)) {
      if (!Array.isArray(nextClone[collection])) continue;
      for (const record of nextClone[collection] as Array<Record<string, unknown>>) {
        for (const name of names) {
          if (isNewOrFieldChanged(collection, record, name)) record[name] = remapMentionMarkup(record[name], personMap);
        }
      }
    }
  }

  if (Array.isArray(nextClone.projects)) {
    for (const p of nextClone.projects as Array<Record<string, unknown>>) {
      if (personMap.size > 0 && Array.isArray(p.members) && isNewOrFieldChanged('projects', p, 'members')) {
        p.members = (p.members as Array<Record<string, unknown>>).map((m) => ({
          ...m,
          personId: remapIdValue(m.personId, personMap),
        }));
      }
    }
  }

  if (Array.isArray(nextClone.workItems)) {
    for (const w of nextClone.workItems as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('workItems', w, 'projectId')) {
        w.projectId = remapIdValue(w.projectId, projMap);
      }
      if (projMap.size > 0 && isNewOrFieldChanged('workItems', w, 'relatedProjectIds')) {
        w.relatedProjectIds = remapIdArray(w.relatedProjectIds, projMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('workItems', w, 'ownerId')) {
        w.ownerId = remapIdValue(w.ownerId, personMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('workItems', w, 'participantIds')) {
        w.participantIds = remapIdArray(w.participantIds, personMap);
      }
      if (personMap.size > 0 && Array.isArray(w.assignments) && isNewOrFieldChanged('workItems', w, 'assignments')) {
        w.assignments = (w.assignments as Array<Record<string, unknown>>).map((a) => ({
          ...a,
          personId: remapIdValue(a.personId, personMap),
        }));
      }
      if (personMap.size > 0 && Array.isArray(w.actions) && isNewOrFieldChanged('workItems', w, 'actions')) {
        w.actions = (w.actions as Array<Record<string, unknown>>).map((act) => ({
          ...act,
          ownerId: remapIdValue(act.ownerId, personMap),
        }));
      }
      if (fileMap.size > 0 && isNewOrFieldChanged('workItems', w, 'fileIds')) {
        w.fileIds = remapIdArray(w.fileIds, fileMap);
      }
      if (itemMap.size > 0 && isNewOrFieldChanged('workItems', w, 'linkedItemIds')) {
        w.linkedItemIds = remapIdArray(w.linkedItemIds, itemMap);
      }
      if (itemMap.size > 0 && typeof w.parentId === 'string' && isNewOrFieldChanged('workItems', w, 'parentId')) {
        w.parentId = remapIdValue(w.parentId, itemMap);
      }
      if (contractMap.size > 0 && typeof w.contractId === 'string' && isNewOrFieldChanged('workItems', w, 'contractId')) {
        w.contractId = remapIdValue(w.contractId, contractMap);
      }
      if (moduleMap.size > 0 && typeof w.contractModuleId === 'string' && isNewOrFieldChanged('workItems', w, 'contractModuleId')) {
        w.contractModuleId = remapIdValue(w.contractModuleId, moduleMap);
      }
      if (contractMap.size > 0 && w.contractRef && typeof w.contractRef === 'object' && isNewOrFieldChanged('workItems', w, 'contractRef')) {
        const ref = w.contractRef as Record<string, unknown>;
        w.contractRef = { ...ref, contractId: remapIdValue(ref.contractId, contractMap) };
      }
      if (
        (worklogMap.size > 0 || fileMap.size > 0 || personMap.size > 0) &&
        Array.isArray(w.activities) &&
        isNewOrFieldChanged('workItems', w, 'activities')
      ) {
        w.activities = (w.activities as Array<Record<string, unknown>>).map((a) => ({
          ...a,
          worklogId: remapIdValue(a.worklogId, worklogMap),
          ...(Array.isArray(a.attachmentFileIds)
            ? { attachmentFileIds: remapIdArray(a.attachmentFileIds, fileMap) }
            : {}),
          ...(Array.isArray(a.mentions) ? { mentions: remapIdArray(a.mentions, personMap) } : {}),
        }));
      }
      if (Array.isArray(w.sources) && isNewOrFieldChanged('workItems', w, 'sources')) {
        const baseRec = (Array.isArray(baseData.workItems) ? baseData.workItems : []).find(
          (b) => (b as { id?: unknown })?.id === w.id
        ) as Record<string, unknown> | undefined;
        const baseSourceKeys = new Set(
          (Array.isArray(baseRec?.sources) ? baseRec.sources : []).map((s) => subItemKey('sources', s))
        );
        w.sources = (w.sources as Array<Record<string, unknown>>).map((s) => {
          if (baseRec && baseSourceKeys.has(subItemKey('sources', s))) return s;
          if (typeof s.refId !== 'string' || !s.refId) return s;
          return { ...s, refId: remapIdValue(s.refId, allIdMap) };
        });
      }
    }
  }

  if (Array.isArray(nextClone.worklogs)) {
    for (const wl of nextClone.worklogs as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('worklogs', wl, 'projectId')) {
        wl.projectId = remapIdValue(wl.projectId, projMap);
      }
      if (itemMap.size > 0 && isNewOrFieldChanged('worklogs', wl, 'itemId')) {
        wl.itemId = remapIdValue(wl.itemId, itemMap);
      }
      if (meetingMap.size > 0 && isNewOrFieldChanged('worklogs', wl, 'meetingId')) {
        wl.meetingId = remapIdValue(wl.meetingId, meetingMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('worklogs', wl, 'personId')) {
        wl.personId = remapIdValue(wl.personId, personMap);
      }
      if (personMap.size > 0 && typeof wl.recorderId === 'string' && isNewOrFieldChanged('worklogs', wl, 'recorderId')) {
        wl.recorderId = remapIdValue(wl.recorderId, personMap);
      }
      if (contractMap.size > 0 && typeof wl.contractId === 'string' && isNewOrFieldChanged('worklogs', wl, 'contractId')) {
        wl.contractId = remapIdValue(wl.contractId, contractMap);
      }
      if (moduleMap.size > 0 && typeof wl.contractModuleId === 'string' && isNewOrFieldChanged('worklogs', wl, 'contractModuleId')) {
        wl.contractModuleId = remapIdValue(wl.contractModuleId, moduleMap);
      }
    }
  }

  if (Array.isArray(nextClone.files)) {
    for (const f of nextClone.files as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('files', f, 'projectId')) {
        f.projectId = remapIdValue(f.projectId, projMap);
      }
      if (itemMap.size > 0 && isNewOrFieldChanged('files', f, 'linkedItems')) {
        f.linkedItems = remapIdArray(f.linkedItems, itemMap);
      }
    }
  }

  if (Array.isArray(nextClone.meetings)) {
    for (const m of nextClone.meetings as Array<Record<string, unknown>>) {
      if (meetingMap.size > 0 && isNewOrFieldChanged('meetings', m, 'seriesId')) {
        m.seriesId = remapIdValue(m.seriesId, meetingMap);
      }
      if (projMap.size > 0 && isNewOrFieldChanged('meetings', m, 'projectId')) {
        m.projectId = remapIdValue(m.projectId, projMap);
      }
      if (projMap.size > 0 && isNewOrFieldChanged('meetings', m, 'relatedProjectIds')) {
        m.relatedProjectIds = remapIdArray(m.relatedProjectIds, projMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('meetings', m, 'attendees')) {
        m.attendees = remapIdArray(m.attendees, personMap);
      }
      if (
        (itemMap.size > 0 || personMap.size > 0 || projMap.size > 0 || moduleMap.size > 0) &&
        Array.isArray(m.candidates) &&
        isNewOrFieldChanged('meetings', m, 'candidates')
      ) {
        m.candidates = (m.candidates as Array<Record<string, unknown>>).map((c) => ({
          ...c,
          ...(typeof c.projectId === 'string' ? { projectId: remapIdValue(c.projectId, projMap) } : {}),
          ...(typeof c.contractModuleId === 'string'
            ? { contractModuleId: remapIdValue(c.contractModuleId, moduleMap) }
            : {}),
          ownerId: remapIdValue(c.ownerId, personMap),
          targetItemId: remapIdValue(c.targetItemId, itemMap),
        }));
      }
    }
  }

  if (Array.isArray(nextClone.contracts)) {
    for (const c of nextClone.contracts as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('contracts', c, 'projectId')) {
        c.projectId = remapIdValue(c.projectId, projMap);
      }
      if (itemMap.size > 0 && Array.isArray(c.clauses) && isNewOrFieldChanged('contracts', c, 'clauses')) {
        c.clauses = (c.clauses as Array<Record<string, unknown>>).map((cl) => ({
          ...cl,
          linkedItemIds: remapIdArray(cl.linkedItemIds, itemMap),
        }));
      }
      if (personMap.size > 0 && Array.isArray(c.teams) && isNewOrFieldChanged('contracts', c, 'teams')) {
        c.teams = (c.teams as Array<Record<string, unknown>>).map((t) => ({
          ...t,
          ...(typeof t.leadId === 'string' ? { leadId: remapIdValue(t.leadId, personMap) } : {}),
          memberIds: remapIdArray(t.memberIds, personMap),
        }));
      }
      if (
        (contractMap.size > 0 || moduleMap.size > 0) &&
        Array.isArray(c.modules) &&
        isNewOrFieldChanged('contracts', c, 'modules')
      ) {
        const baseContract = (Array.isArray(baseData.contracts) ? baseData.contracts : []).find(
          (bc) => (bc as { id?: unknown })?.id === c.id
        ) as Record<string, unknown> | undefined;
        const baseContractMods = Array.isArray(baseContract?.modules)
          ? (baseContract.modules as Array<Record<string, unknown>>)
          : [];
        const baseModById = new Map<string, Record<string, unknown>>();
        for (const bm of baseContractMods) {
          if (typeof bm?.id === 'string') baseModById.set(bm.id, bm);
        }
        c.modules = (c.modules as Array<Record<string, unknown>>).map((mod) => {
          const modId = typeof mod?.id === 'string' ? mod.id : '';
          const baseMod = modId ? baseModById.get(modId) : undefined;
          const shouldRemapParent =
            typeof mod.parentId === 'string' && (!baseMod || baseMod.parentId !== mod.parentId);
          return {
            ...mod,
            ...(typeof mod.contractId === 'string' ? { contractId: remapIdValue(mod.contractId, contractMap) } : {}),
            ...(shouldRemapParent ? { parentId: remapIdValue(mod.parentId, moduleMap) } : {}),
          };
        });
      }
    }
  }

  if (Array.isArray(nextClone.milestones)) {
    for (const ms of nextClone.milestones as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('milestones', ms, 'projectId')) {
        ms.projectId = remapIdValue(ms.projectId, projMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('milestones', ms, 'ownerId')) {
        ms.ownerId = remapIdValue(ms.ownerId, personMap);
      }
      if (contractMap.size > 0 && isNewOrFieldChanged('milestones', ms, 'contractId')) {
        ms.contractId = remapIdValue(ms.contractId, contractMap);
      }
      if (moduleMap.size > 0 && isNewOrFieldChanged('milestones', ms, 'contractModuleId')) {
        ms.contractModuleId = remapIdValue(ms.contractModuleId, moduleMap);
      }
      if (fileMap.size > 0 && isNewOrFieldChanged('milestones', ms, 'fileIds')) {
        ms.fileIds = remapIdArray(ms.fileIds, fileMap);
      }
    }
  }

  if (Array.isArray(nextClone.risks)) {
    for (const r of nextClone.risks as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('risks', r, 'projectId')) {
        r.projectId = remapIdValue(r.projectId, projMap);
      }
      if (itemMap.size > 0 && isNewOrFieldChanged('risks', r, 'linkedItemId')) {
        r.linkedItemId = remapIdValue(r.linkedItemId, itemMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('risks', r, 'ownerId')) {
        r.ownerId = remapIdValue(r.ownerId, personMap);
      }
    }
  }

  if (Array.isArray(nextClone.mentionTodos)) {
    for (const mt of nextClone.mentionTodos as Array<Record<string, unknown>>) {
      if (personMap.size > 0 && isNewOrFieldChanged('mentionTodos', mt, 'personId')) {
        mt.personId = remapIdValue(mt.personId, personMap);
      }
      if (projMap.size > 0 && isNewOrFieldChanged('mentionTodos', mt, 'projectId')) {
        mt.projectId = remapIdValue(mt.projectId, projMap);
      }
      if (itemMap.size > 0 && typeof mt.targetItemId === 'string' && isNewOrFieldChanged('mentionTodos', mt, 'targetItemId')) {
        mt.targetItemId = remapIdValue(mt.targetItemId, itemMap);
      }
      if (meetingMap.size > 0 && typeof mt.meetingId === 'string' && isNewOrFieldChanged('mentionTodos', mt, 'meetingId')) {
        mt.meetingId = remapIdValue(mt.meetingId, meetingMap);
      }
      if (typeof mt.sourceRefId === 'string' && isNewOrFieldChanged('mentionTodos', mt, 'sourceRefId')) {
        if (mt.sourceKind === 'item_body' && itemMap.size > 0) {
          mt.sourceRefId = remapIdValue(mt.sourceRefId, itemMap);
        } else if (mt.sourceKind === 'meeting' && meetingMap.size > 0) {
          mt.sourceRefId = remapIdValue(mt.sourceRefId, meetingMap);
        } else if (mt.sourceKind === 'note' && noteMap.size > 0) {
          mt.sourceRefId = remapIdValue(mt.sourceRefId, noteMap);
        } else if (mt.sourceKind === 'risk' && riskMap.size > 0) {
          mt.sourceRefId = remapIdValue(mt.sourceRefId, riskMap);
        } else if (mt.sourceKind === 'signal' && signalMap.size > 0) {
          mt.sourceRefId = remapIdValue(mt.sourceRefId, signalMap);
        }
      }
    }
  }

  for (const simpleKey of ['notes', 'signals']) {
    if (Array.isArray(nextClone[simpleKey])) {
      for (const rec of nextClone[simpleKey] as Array<Record<string, unknown>>) {
        if (projMap.size > 0 && isNewOrFieldChanged(simpleKey, rec, 'projectId')) {
          rec.projectId = remapIdValue(rec.projectId, projMap);
        }
        if (simpleKey === 'signals' && personMap.size > 0 && isNewOrFieldChanged('signals', rec, 'mentions')) {
          rec.mentions = remapIdArray(rec.mentions, personMap);
        }
        if (simpleKey === 'notes' && meetingMap.size > 0 && isNewOrFieldChanged('notes', rec, 'linkedMeetingIds')) {
          const base = typeof rec.id === 'string' ? baseNotes.get(rec.id) : undefined;
          rec.linkedMeetingIds = remapAddedIdArray(rec.linkedMeetingIds, base?.linkedMeetingIds, meetingMap);
        }
        if (simpleKey === 'notes' && itemMap.size > 0 && isNewOrFieldChanged('notes', rec, 'linkedItemIds')) {
          const base = typeof rec.id === 'string' ? baseNotes.get(rec.id) : undefined;
          rec.linkedItemIds = remapAddedIdArray(rec.linkedItemIds, base?.linkedItemIds, itemMap);
        }
      }
    }
  }

  if (projMap.size > 0 && Array.isArray(nextClone.tabs)) {
    nextClone.tabs = (nextClone.tabs as Array<Record<string, unknown>>).map((t) => ({
      ...t,
      projectId: remapIdValue(t.projectId, projMap),
    }));
  }

  // Keep frozen prose unchanged: it may contain user text, not just system references.
  if (Array.isArray(nextClone.reportSnapshots)) {
    const baseSnapIds = baseIdSet('reportSnapshots');
    const mayContainOldId = (text: unknown): boolean => {
      if (typeof text !== 'string') return false;
      for (const oldId of allIdMap.keys()) {
        const escaped = oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text)) return true;
      }
      return false;
    };
    for (const snap of nextClone.reportSnapshots as Array<Record<string, unknown>>) {
      if (projMap.size > 0 && isNewOrFieldChanged('reportSnapshots', snap, 'reportProjectId')) {
        snap.reportProjectId = remapIdValue(snap.reportProjectId, projMap);
      }
      const snapId = typeof snap.id === 'string' ? snap.id : '';
      if (snapId && baseSnapIds.has(snapId)) continue;
      if (Array.isArray(snap.entries)) {
        snap.entries = (snap.entries as Array<Record<string, unknown>>).map((e) => ({
          ...e,
          projectId: remapIdValue(e.projectId, projMap),
          itemId: remapIdValue(e.itemId, itemMap),
          personId: remapIdValue(e.personId, personMap),
          ...(typeof e.worklogId === 'string' ? { worklogId: remapIdValue(e.worklogId, worklogMap) } : {}),
          ...(typeof e.meetingId === 'string' ? { meetingId: remapIdValue(e.meetingId, meetingMap) } : {}),
        }));
      }
      if (snap.referenceIds && typeof snap.referenceIds === 'object') {
        const refs = snap.referenceIds as Record<string, unknown>;
        const remapList = (list: unknown, map: Map<string, string>) =>
          Array.isArray(list)
            ? [...new Set(list.map((v) => remapIdValue(v, map)).filter((v): v is string => typeof v === 'string' && Boolean(v)))]
            : undefined;
        snap.referenceIds = {
          projectIds: remapList(refs.projectIds, projMap) ?? [],
          personIds: remapList(refs.personIds, personMap) ?? [],
          itemIds: remapList(refs.itemIds, itemMap) ?? [],
          ...(Array.isArray(refs.milestoneIds) ? { milestoneIds: remapList(refs.milestoneIds, milestoneMap) } : {}),
          ...(Array.isArray(refs.riskIds) ? { riskIds: remapList(refs.riskIds, riskMap) } : {}),
        };
      }
      if (mayContainOldId(snap.markdown) || mayContainOldId(snap.summary)) snap.referenceRemapWarning = true;
    }
  }
}

function mergeEntityArray(
  collectionKey: string,
  baseArr: unknown,
  nextArr: unknown,
  currArr: unknown,
  conflicts: MergeConflict[]
): unknown[] {
  const baseList = Array.isArray(baseArr) ? (baseArr as Array<Record<string, unknown>>) : [];
  const nextList = Array.isArray(nextArr) ? (nextArr as Array<Record<string, unknown>>) : [];
  const currList = Array.isArray(currArr) ? (currArr as Array<Record<string, unknown>>) : [];

  const baseById = new Map<string, Record<string, unknown>>();
  for (const r of baseList) if (typeof r?.id === 'string') baseById.set(r.id, r);
  const currById = new Map<string, Record<string, unknown>>();
  for (const r of currList) if (typeof r?.id === 'string') currById.set(r.id, r);

  const result: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  // 1. Preserve CLI-added records (present in current DB, absent in base) — untouched!
  const nextById = new Map(nextList.filter((r) => typeof r?.id === 'string').map((r) => [r.id as string, r]));
  for (const curr of currList) {
    const id = typeof curr?.id === 'string' ? curr.id : '';
    if (!id || seen.has(id)) continue;
    if (!baseById.has(id)) {
      const next = nextById.get(id);
      if (collectionKey === 'meetings' && next && curr.seriesId && curr.seriesId === next.seriesId &&
          curr.occurrenceDate && curr.occurrenceDate === next.occurrenceDate) {
        // Two windows opened the same occurrence before either saved. Keep a single
        // identity for worklog links and preserve independently written content.
        const combined: Record<string, unknown> = { ...curr, ...next };
        for (const field of ['notesHtml', 'chapters', 'mediaFiles', 'candidates']) {
          const values = [...(Array.isArray(curr[field]) ? curr[field] : []), ...(Array.isArray(next[field]) ? next[field] : [])];
          const seenValues = new Set<string>();
          combined[field] = values.filter((value) => {
            const key = stableJson(value);
            if (seenValues.has(key)) return false;
            seenValues.add(key);
            return true;
          });
        }
        if (curr.transcriptSnippet && next.transcriptSnippet && curr.transcriptSnippet !== next.transcriptSnippet) {
          combined.transcriptSnippet = `${curr.transcriptSnippet}\n\n${next.transcriptSnippet}`;
        }
        result.push(combined);
      } else {
        result.push(curr);
      }
      seen.add(id);
    }
  }

  // 2. Process all records in nextList (already pre-remapped so colliding desktop new IDs are unique!)
  for (const next of nextList) {
    const id = typeof next?.id === 'string' ? next.id : '';
    if (!id) {
      result.push(next);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);

    const base = baseById.get(id);
    const curr = currById.get(id);

    if (!base) {
      result.push(next);
      continue;
    }

    const desktopChanged = !mergeEntityEqual(collectionKey, next, base);
    if (!curr) {
      if (desktopChanged) result.push(next);
      continue;
    }

    const cliChanged = !mergeEntityEqual(collectionKey, curr, base);
    if (!desktopChanged) {
      result.push(curr);
    } else if (!cliChanged) {
      result.push(next);
    } else {
      result.push(mergeRecordFields(collectionKey, id, base, next, curr, conflicts));
    }
  }

  // 3. Records deleted by desktop (in base, not in next): keep if CLI concurrently modified them
  for (const base of baseList) {
    const id = typeof base?.id === 'string' ? base.id : '';
    if (!id || seen.has(id)) continue;
    const curr = currById.get(id);
    if (curr && !mergeEntityEqual(collectionKey, curr, base)) {
      result.push(curr);
      seen.add(id);
    }
  }

  return result;
}

export function mergeWorkspacesThreeWay(
  baseData: Record<string, unknown>,
  nextData: Record<string, unknown>,
  currData: Record<string, unknown>,
  allocateFreshId?: (prefix: string, usedIds: string[], padWidth: number) => string,
  outConflicts?: MergeConflict[],
  outIdRemaps?: Record<string, Record<string, string>>
): Record<string, unknown> {
  const arrayKeys = [
    'projects',
    'people',
    'workItems',
    'signals',
    'meetings',
    'files',
    'contracts',
    'worklogs',
    'reportSnapshots',
    'notifications',
    'notes',
    'milestones',
    'risks',
    'mentionTodos',
  ];

  const conflicts: MergeConflict[] = outConflicts ?? [];
  // Deep-clone nextData so we can cleanly re-allocate colliding desktop IDs & rewrite ONLY desktop references
  const nextClone = JSON.parse(JSON.stringify(nextData)) as Record<string, unknown>;
  const remappedByCollection = new Map<string, Map<string, string>>();

  // Pass 1: Detect colliding new IDs in Desktop (`!base && curr && next !== curr`) & assign fresh IDs
  for (const key of arrayKeys) {
    const baseList = Array.isArray(baseData[key]) ? (baseData[key] as Array<Record<string, unknown>>) : [];
    const currList = Array.isArray(currData[key]) ? (currData[key] as Array<Record<string, unknown>>) : [];
    const nextList = Array.isArray(nextClone[key]) ? (nextClone[key] as Array<Record<string, unknown>>) : [];

    const baseIds = new Set(baseList.map((r) => (typeof r?.id === 'string' ? r.id : '')).filter(Boolean));
    const currById = new Map<string, Record<string, unknown>>();
    for (const r of currList) if (typeof r?.id === 'string') currById.set(r.id, r);
    const allUsedIds = new Set<string>([
      ...baseIds,
      ...currById.keys(),
      ...nextList.map((r) => (typeof r?.id === 'string' ? r.id : '')).filter(Boolean),
    ]);

    const colRemap = new Map<string, string>();
    for (const next of nextList) {
      const id = typeof next?.id === 'string' ? next.id : '';
      if (!id || baseIds.has(id)) continue;
      const curr = currById.get(id);
      const seriesId = key === 'meetings' && typeof next.seriesId === 'string' ? next.seriesId : '';
      const baseSeriesExists = seriesId && baseIds.has(seriesId);
      const currSeries = seriesId ? currById.get(seriesId) : undefined;
      const nextSeries = seriesId ? nextList.find((row) => row.id === seriesId) : undefined;
      const sameOccurrence = Boolean(seriesId && curr && curr.seriesId === seriesId && next.occurrenceDate &&
        curr.occurrenceDate === next.occurrenceDate && (baseSeriesExists || (currSeries && nextSeries && stableJson(currSeries) === stableJson(nextSeries))));
      if (curr && !mergeEntityEqual(key, next, curr) && !sameOccurrence) {
        const meta = COLLECTION_PREFIX_MAP[key];
        const freshId =
          meta && allocateFreshId
            ? allocateFreshId(meta.prefix, [...allUsedIds], meta.padWidth)
            : `${id}-D${Date.now().toString(36).slice(-3)}`;
        allUsedIds.add(freshId);
        colRemap.set(id, freshId);
        next.id = freshId;
      }
    }
    if (key === 'meetings') {
      // A derived occurrence must follow its series even when its own ID did
      // not collide; otherwise another series can later claim the old ID.
      for (const occurrence of nextList) {
        if (typeof occurrence.seriesId !== 'string' || typeof occurrence.occurrenceDate !== 'string') continue;
        const newSeriesId = colRemap.get(occurrence.seriesId);
        if (!newSeriesId) continue;
        const oldId = `${occurrence.seriesId}@${occurrence.occurrenceDate}`;
        if (occurrence.id !== oldId && occurrence.id !== colRemap.get(oldId)) continue;
        const newId = `${newSeriesId}@${occurrence.occurrenceDate}`;
        occurrence.id = newId;
        colRemap.set(oldId, newId);
      }
    }
    if (colRemap.size > 0) {
      remappedByCollection.set(key, colRemap);
      if (outIdRemaps) {
        outIdRemaps[key] = Object.fromEntries(colRemap.entries());
      }
    }
  }

  // Global MOD-* ID collision detection & remapping across all contracts' nested modules
  const collectNestedModuleIds = (src: Record<string, unknown>): Set<string> => {
    const ids = new Set<string>();
    const contracts = Array.isArray(src.contracts) ? (src.contracts as Array<Record<string, unknown>>) : [];
    for (const ct of contracts) {
      const mods = Array.isArray(ct?.modules) ? (ct.modules as Array<Record<string, unknown>>) : [];
      for (const mod of mods) {
        if (typeof mod?.id === 'string' && mod.id) ids.add(mod.id);
      }
    }
    return ids;
  };
  const baseModIds = collectNestedModuleIds(baseData);
  const currModById = new Map<string, { contractId: string; mod: Record<string, unknown> }>();
  for (const ct of (Array.isArray(currData.contracts) ? currData.contracts : []) as Array<Record<string, unknown>>) {
    const ctId = typeof ct?.id === 'string' ? ct.id : '';
    const mods = Array.isArray(ct?.modules) ? (ct.modules as Array<Record<string, unknown>>) : [];
    for (const mod of mods) {
      if (typeof mod?.id === 'string' && mod.id) {
        currModById.set(mod.id, { contractId: ctId, mod });
      }
    }
  }
  const allUsedModIds = new Set<string>([...baseModIds, ...currModById.keys(), ...collectNestedModuleIds(nextClone)]);
  const modRemap = new Map<string, string>();
  const seenNextModIds = new Set<string>();
  for (const ct of (Array.isArray(nextClone.contracts) ? nextClone.contracts : []) as Array<Record<string, unknown>>) {
    const ctId = typeof ct?.id === 'string' ? ct.id : '';
    const mods = Array.isArray(ct?.modules) ? (ct.modules as Array<Record<string, unknown>>) : [];
    for (const mod of mods) {
      const modId = typeof mod?.id === 'string' ? mod.id : '';
      if (!modId) continue;
      if (!baseModIds.has(modId)) {
        const currEntry = currModById.get(modId);
        const needsRemap =
          (currEntry && (currEntry.contractId !== ctId || stableJson(mod) !== stableJson(currEntry.mod))) ||
          seenNextModIds.has(modId);
        if (needsRemap) {
          const freshModId = allocateFreshId
            ? allocateFreshId('MOD', [...allUsedModIds], 3)
            : `${modId}-D${Date.now().toString(36).slice(-3)}`;
          allUsedModIds.add(freshModId);
          seenNextModIds.add(freshModId);
          modRemap.set(modId, freshModId);
          mod.id = freshModId;
        } else {
          seenNextModIds.add(modId);
        }
      } else {
        seenNextModIds.add(modId);
      }
    }
  }
  if (modRemap.size > 0) {
    remappedByCollection.set('contractModules', modRemap);
    if (outIdRemaps) {
      outIdRemaps.contractModules = Object.fromEntries(modRemap.entries());
    }
  }

  // Pass 2: Rewrite foreign keys strictly inside Desktop's `nextClone` (CLI's `currData` is 100% untouched!)
  remapDesktopCloneReferences(nextClone, baseData, remappedByCollection);

  // A meeting occurrence can be materialized independently by two clients. Its
  // candidate/media IDs are scoped to that meeting, so remap concurrent new
  // collisions before combining the arrays and preserve their references.
  const currentMeetings = new Map(((Array.isArray(currData.meetings) ? currData.meetings : []) as Array<Record<string, unknown>>).map((meeting) => [meeting.id, meeting]));
  const baseMeetings = new Map(((Array.isArray(baseData.meetings) ? baseData.meetings : []) as Array<Record<string, unknown>>).map((meeting) => [meeting.id, meeting]));
  const baseTodos = new Map(((Array.isArray(baseData.mentionTodos) ? baseData.mentionTodos : []) as Array<Record<string, unknown>>).map((todo) => [todo.id, todo]));
  for (const meeting of (Array.isArray(nextClone.meetings) ? nextClone.meetings : []) as Array<Record<string, unknown>>) {
    if (typeof meeting.id !== 'string') continue;
    const current = currentMeetings.get(meeting.id);
    if (!current) continue;
    const base = baseMeetings.get(meeting.id);
    for (const [field, remapCollection] of [['candidates', 'meetingCandidates'], ['mediaFiles', 'meetingMedia']] as const) {
      const nextChildren = (Array.isArray(meeting[field]) ? meeting[field] : []) as Array<Record<string, unknown>>;
      const currentChildren = (Array.isArray(current[field]) ? current[field] : []) as Array<Record<string, unknown>>;
      const baseChildren = (Array.isArray(base?.[field]) ? base[field] : []) as Array<Record<string, unknown>>;
      const baseIds = new Set(baseChildren.map((child) => child.id));
      const currentById = new Map(currentChildren.map((child) => [child.id, child]));
      const used = new Set([...nextChildren, ...currentChildren].map((child) => child.id));
      for (const child of nextChildren) {
        const oldId = child.id;
        if (typeof oldId !== 'string' || baseIds.has(oldId)) continue;
        const existing = currentById.get(oldId);
        if (!existing || stableJson(existing) === stableJson(child)) continue;
        let suffix = 1;
        while (used.has(`${oldId}-D${suffix}`)) suffix += 1;
        const newId = `${oldId}-D${suffix}`;
        used.add(newId);
        child.id = newId;
        if (outIdRemaps) (outIdRemaps[remapCollection] ??= {})[`${meeting.id}|${oldId}`] = newId;
        if (field === 'candidates') {
          for (const todo of (Array.isArray(nextClone.mentionTodos) ? nextClone.mentionTodos : []) as Array<Record<string, unknown>>) {
            if (todo.meetingId !== meeting.id || todo.sourceKind !== 'meeting' || stableJson(todo) === stableJson(baseTodos.get(todo.id))) continue;
            if (todo.sourceRefId === oldId) todo.sourceRefId = newId;
            else if (todo.sourceRefId === `cand:${oldId}`) todo.sourceRefId = `cand:${newId}`;
          }
        }
      }
    }
  }

  // Pass 3: Merge all collections cleanly
  const merged: Record<string, unknown> = { ...currData };
  for (const key of arrayKeys) {
    merged[key] = mergeEntityArray(key, baseData[key], nextClone[key], currData[key], conflicts);
  }

  // Preserve the complete external version of a concurrently edited report as a
  // visible conflict copy. Notifications alone are not a usable rich-text backup.
  const reportConflictIds = new Set(conflicts
    .filter((entry) => entry.collection === 'reportSnapshots' && entry.field.startsWith('report'))
    .map((entry) => entry.id));
  if (reportConflictIds.size && Array.isArray(currData.reportSnapshots) && Array.isArray(merged.reportSnapshots)) {
    const reports = merged.reportSnapshots as Array<Record<string, unknown>>;
    for (const original of currData.reportSnapshots as Array<Record<string, unknown>>) {
      if (typeof original.id !== 'string' || !reportConflictIds.has(original.id)) continue;
      reports.unshift({
        ...original,
        id: `REPORT-CONFLICT-${crypto.randomUUID()}`,
        reportTitle: `${String(original.reportTitle ?? original.period ?? '报告')}（外部修改冲突副本）`,
        reportUpdatedAt: new Date().toISOString(),
        isFreeReport: true,
      });
    }
  }

  for (const scalarKey of ['theme', 'tabs', 'activeTabId', 'hoursPerDay', 'workspaceConfig']) {
    if (stableJson(nextClone[scalarKey]) !== stableJson(baseData[scalarKey])) {
      merged[scalarKey] = nextClone[scalarKey];
    } else if (currData[scalarKey] !== undefined) {
      merged[scalarKey] = currData[scalarKey];
    } else {
      merged[scalarKey] = nextClone[scalarKey];
    }
  }

  // Pass 4: Reconcile derived caches & worklog-linked activities cleanly
  const hpd = typeof merged.hoursPerDay === 'number' && merged.hoursPerDay > 0 ? merged.hoursPerDay : 8;
  const mergedWorklogs = Array.isArray(merged.worklogs) ? (merged.worklogs as Array<Record<string, unknown>>) : [];
  const mergedProjects = Array.isArray(merged.projects) ? (merged.projects as Array<Record<string, unknown>>) : [];
  const mergedItems = Array.isArray(merged.workItems) ? (merged.workItems as Array<Record<string, unknown>>) : [];

  // A concurrent note link must not reintroduce a reference to an object
  // actually deleted by the resolved merge. Keep the note and its other links.
  const removedIds = (key: 'meetings' | 'workItems'): Set<string> => {
    const before = Array.isArray(baseData[key]) ? baseData[key] as Array<Record<string, unknown>> : [];
    const after = Array.isArray(merged[key]) ? merged[key] as Array<Record<string, unknown>> : [];
    const live = new Set(after.map((row) => row.id).filter((id): id is string => typeof id === 'string'));
    return new Set(before.map((row) => row.id).filter((id): id is string => typeof id === 'string' && !live.has(id)));
  };
  const removedMeetings = removedIds('meetings');
  const removedItems = removedIds('workItems');
  for (const note of (Array.isArray(merged.notes) ? merged.notes : []) as Array<Record<string, unknown>>) {
    if (removedMeetings.size && Array.isArray(note.linkedMeetingIds)) {
      note.linkedMeetingIds = note.linkedMeetingIds.filter((id) => typeof id !== 'string' || !removedMeetings.has(id));
    }
    if (removedItems.size && Array.isArray(note.linkedItemIds)) {
      note.linkedItemIds = note.linkedItemIds.filter((id) => typeof id !== 'string' || !removedItems.has(id));
    }
  }

  const hoursByProj = new Map<string, number>();
  const wlById = new Map<string, Record<string, unknown>>();
  for (const wl of mergedWorklogs) {
    if (typeof wl.id === 'string') wlById.set(wl.id, wl);
    if (wl.entryType === 'planned' || wl.entryType === 'prefill') continue;
    const pid = typeof wl.projectId === 'string' ? wl.projectId : '';
    const h = typeof wl.hours === 'number' && Number.isFinite(wl.hours) ? wl.hours : 0;
    if (pid && h > 0) hoursByProj.set(pid, (hoursByProj.get(pid) ?? 0) + h);
  }
  const baseProjectsWithLogs = new Set<string>();
  for (const wl of (Array.isArray(baseData.worklogs) ? baseData.worklogs : []) as Array<Record<string, unknown>>) {
    if (typeof wl?.projectId === 'string' && wl.projectId) baseProjectsWithLogs.add(wl.projectId);
  }
  for (const wl of (Array.isArray(currData.worklogs) ? currData.worklogs : []) as Array<Record<string, unknown>>) {
    if (typeof wl?.projectId === 'string' && wl.projectId) baseProjectsWithLogs.add(wl.projectId);
  }
  for (const proj of mergedProjects) {
    const pid = typeof proj.id === 'string' ? proj.id : '';
    const sumH = hoursByProj.get(pid);
    if (sumH && sumH > 0) {
      proj.usedDays = Number((sumH / hpd).toFixed(2));
    } else if (pid && baseProjectsWithLogs.has(pid)) {
      proj.usedDays = 0;
    }
  }
  for (const item of mergedItems) {
    if (!Array.isArray(item.activities)) item.activities = [];
    const itemId = typeof item.id === 'string' ? item.id : '';
    const acts = item.activities as Array<Record<string, unknown>>;
    const existingWlActIds = new Set<string>();
    const keptActs: Array<Record<string, unknown>> = [];
    for (const act of acts) {
      const wlId = typeof act.worklogId === 'string' ? act.worklogId : '';
      if (!wlId) {
        keptActs.push(act);
        continue;
      }
      const wl = wlById.get(wlId);
      if (!wl) {
        keptActs.push(act);
        continue;
      }
      // If the worklog now belongs to a different item (or no item), remove this stale linked activity!
      const wlItemId = typeof wl.itemId === 'string' ? wl.itemId : '';
      if (wlItemId !== itemId) {
        continue;
      }
      if (existingWlActIds.has(wlId)) {
        continue;
      }
      existingWlActIds.add(wlId);
      if (typeof wl.date === 'string' && wl.date) act.date = wl.date;
      if (typeof wl.recurringOccurrenceDate === 'string' && wl.recurringOccurrenceDate) act.recurringOccurrenceDate = wl.recurringOccurrenceDate;
      else delete act.recurringOccurrenceDate;
      const hrsTag = typeof wl.hours === 'number' && wl.hours > 0 ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
      if (typeof wl.note === 'string') act.text = `${hrsTag}${wl.note}`;
      keptActs.push(act);
    }
    // If a worklog survived delete-vs-update concurrency on either side (CLI or Desktop),
    // restore its linked activity ONLY when wl.itemId === itemId
    const currItemRec = (Array.isArray(currData.workItems) ? currData.workItems : []).find(
      (ci) => (ci as { id?: unknown })?.id === itemId
    ) as Record<string, unknown> | undefined;
    const nextItemRec = (Array.isArray(nextClone.workItems) ? nextClone.workItems : []).find(
      (ni) => (ni as { id?: unknown })?.id === itemId
    ) as Record<string, unknown> | undefined;
    const candidateRestoreActs = [
      ...(Array.isArray(currItemRec?.activities) ? (currItemRec.activities as Array<Record<string, unknown>>) : []),
      ...(Array.isArray(nextItemRec?.activities) ? (nextItemRec.activities as Array<Record<string, unknown>>) : []),
    ];
    for (const ca of candidateRestoreActs) {
      const wlId = typeof ca.worklogId === 'string' ? ca.worklogId : '';
      if (wlId && wlById.has(wlId) && !existingWlActIds.has(wlId)) {
        const wl = wlById.get(wlId)!;
        const wlItemId = typeof wl.itemId === 'string' ? wl.itemId : '';
        if (wlItemId !== itemId) continue;
        const hrsTag = typeof wl.hours === 'number' && wl.hours > 0 ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
        keptActs.unshift({
          ...ca,
          date: typeof wl.date === 'string' && wl.date ? wl.date : ca.date,
          text: typeof wl.note === 'string' ? `${hrsTag}${wl.note}` : ca.text,
          recurringOccurrenceDate: typeof wl.recurringOccurrenceDate === 'string' && wl.recurringOccurrenceDate ? wl.recurringOccurrenceDate : undefined,
        });
        existingWlActIds.add(wlId);
      }
    }
    item.activities = keptActs;
    // Reconcile lastMovedAt so concurrent Desktop rollback + CLI new actual activity never leaves lastMovedAt stale,
    // while never letting future (> today) or planned/prefill worklogs mask staleness.
    const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
    const nowLocal = new Date();
    const todayIso = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
    let maxActivityDate = '';
    const consider = (val: unknown) => {
      if (typeof val !== 'string') return;
      const d = val.trim();
      if (ymdRe.test(d) && d <= todayIso && d > maxActivityDate) {
        maxActivityDate = d;
      }
    };
    for (const act of keptActs) {
      const wlId = typeof act.worklogId === 'string' ? act.worklogId : '';
      if (wlId) {
        const wl = wlById.get(wlId);
        if (wl && (wl.entryType === 'planned' || wl.entryType === 'prefill')) continue;
      }
      consider(act.date);
    }
    for (const asg of (Array.isArray(item.assignments) ? item.assignments : []) as Array<Record<string, unknown>>) {
      consider(asg?.updatedAt);
    }
    consider(item.nonWorklogMovedAt);
    consider(item.statusUpdatedAt);
    consider(item.completedAt);
    const curLastMoved = typeof item.lastMovedAt === 'string' && ymdRe.test(item.lastMovedAt.trim()) ? item.lastMovedAt.trim() : '';
    if (curLastMoved && curLastMoved > todayIso) {
      item.lastMovedAt = maxActivityDate;
    } else if (maxActivityDate && (!curLastMoved || maxActivityDate > curLastMoved)) {
      item.lastMovedAt = maxActivityDate;
    }
  }

  const seqMerged: Record<string, number> = {};
  for (const src of [baseData.idSequences, currData.idSequences, nextClone.idSequences]) {
    if (src && typeof src === 'object') {
      for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
        const num = Number(v) || 0;
        if (num > (seqMerged[k] ?? 0)) seqMerged[k] = num;
      }
    }
  }
  let maxMergedModNum = seqMerged.MOD ?? 0;
  const mergedModRe = /^MOD-(\d+)$/;
  if (Array.isArray(merged.contracts)) {
    for (const ct of merged.contracts) {
      const mods = (ct as { modules?: unknown })?.modules;
      if (!Array.isArray(mods)) continue;
      for (const mod of mods) {
        const id = (mod as { id?: unknown })?.id;
        if (typeof id === 'string') {
          const m = mergedModRe.exec(id);
          if (m) {
            const n = Number(m[1]);
            if (n > maxMergedModNum) maxMergedModNum = n;
          }
        }
      }
    }
  }
  if (maxMergedModNum > 0) {
    seqMerged.MOD = Math.max(seqMerged.MOD ?? 0, maxMergedModNum);
  }
  merged.idSequences = seqMerged;
  return merged;
}

export interface ProtectedWorkspaceField {
  collection: 'contracts' | 'meetings' | 'workItems' | 'milestones' | 'notes' | 'reportSnapshots';
  id: string;
  field: string;
}

export interface ProtectedWorkspaceConflict extends ProtectedWorkspaceField {
  baseValue: unknown;
  currentValue: unknown;
  desktopValue: unknown;
  currentRecordMissing?: boolean;
}

export class ProtectedWorkspaceConflictError extends Error {
  constructor(public readonly protectedConflicts: ProtectedWorkspaceConflict[]) {
    super('数据库中的合同、会议或关联资料已被其他来源修改，保存已安全中止。');
    this.name = 'ProtectedWorkspaceConflictError';
  }
}

const PROTECTED_WORKSPACE_FIELDS: Record<ProtectedWorkspaceField['collection'], ReadonlySet<string>> = {
  contracts: new Set(['projectId', 'direction', 'code', 'version', 'name', 'vendor', 'totalAmount', 'signDate', 'clauses']),
  meetings: new Set(['notesHtml', 'transcriptSnippet', 'chapters']),
  workItems: new Set(['contractRef', 'boundFolderPath', 'expectedFolderPath']),
  milestones: new Set(['contractId', 'contractModuleId']),
  notes: new Set(['contentHtml', '$delete']),
  reportSnapshots: new Set(['reportContentHtml', '$delete']),
};

function changedProtectedWorkspaceFields(base: Record<string, unknown>, next: Record<string, unknown>): ProtectedWorkspaceField[] {
  const result: ProtectedWorkspaceField[] = [];
  for (const [collection, fields] of Object.entries(PROTECTED_WORKSPACE_FIELDS) as Array<[ProtectedWorkspaceField['collection'], ReadonlySet<string>]>) {
    const before = Array.isArray(base[collection]) ? base[collection] as Array<Record<string, unknown>> : [];
    const after = Array.isArray(next[collection]) ? next[collection] as Array<Record<string, unknown>> : [];
    const baseById = new Map(before.filter((entry) => typeof entry?.id === 'string').map((entry) => [entry.id, entry]));
    if (fields.has('$delete')) {
      const afterIds = new Set(after.map((record) => record?.id));
      for (const original of before) {
        if (typeof original?.id === 'string' && !afterIds.has(original.id)) result.push({ collection, id: original.id, field: '$delete' });
      }
    }
    for (const record of after) {
      if (typeof record?.id !== 'string') continue;
      const original = baseById.get(record.id);
      if (!original) continue; // New-record ID conflicts use the existing remapping path.
      for (const field of fields) {
        if (field === '$delete') continue;
        if (!mergeFieldEqual(collection, record.id, field, original[field], record[field])) {
          result.push({ collection, id: record.id, field });
        }
      }
    }
  }
  return result;
}

function checkProtectedWorkspaceFields(base: Record<string, unknown>, next: Record<string, unknown>,
  current: Record<string, unknown>, fields: ProtectedWorkspaceField[]): void {
  const conflicts: ProtectedWorkspaceConflict[] = [];
  const getRecord = (workspace: Record<string, unknown>, collection: string, id: string) =>
    (Array.isArray(workspace[collection]) ? workspace[collection] as Array<Record<string, unknown>> : [])
      .find((entry) => entry && entry.id === id);
  for (const guard of fields) {
    if (!guard || !PROTECTED_WORKSPACE_FIELDS[guard.collection]?.has(guard.field) ||
        typeof guard.id !== 'string' || !guard.id.trim()) {
      throw new Error('受保护字段参数无效，拒绝写入数据库。');
    }
    const original = getRecord(base, guard.collection, guard.id);
    const desired = getRecord(next, guard.collection, guard.id);
    const latest = getRecord(current, guard.collection, guard.id);
    if (guard.field === '$delete') {
      if (original && !desired && latest && !mergeEntityEqual(guard.collection, original, latest)) {
        conflicts.push({ ...guard, baseValue: original, currentValue: latest, desktopValue: null });
      }
      continue;
    }
    if (!desired) continue;
    if (!original || !latest) {
      if (original !== latest) conflicts.push({ ...guard, baseValue: original ?? null, currentValue: latest ?? null, desktopValue: desired, currentRecordMissing: !latest });
      continue;
    }
    const baseValue = original[guard.field];
    const currentValue = latest[guard.field];
    const desktopValue = desired[guard.field];
    // Report content conflicts are handled by mergeWorkspacesThreeWay: it
    // commits the desktop version and a complete external conflict copy in
    // the same transaction. Missing/deleted reports remain guarded above.
    if (guard.collection === 'reportSnapshots' && guard.field === 'reportContentHtml') continue;
    if (!mergeFieldEqual(guard.collection, guard.id, guard.field, baseValue, desktopValue) &&
        !mergeFieldEqual(guard.collection, guard.id, guard.field, baseValue, currentValue) &&
        !mergeFieldEqual(guard.collection, guard.id, guard.field, desktopValue, currentValue)) {
      conflicts.push({ ...guard, baseValue, currentValue, desktopValue });
    }
  }
  if (conflicts.length) throw new ProtectedWorkspaceConflictError(conflicts);
}

export function saveWorkspaceSafe(
  db: DatabaseSync,
  rawData: unknown,
  options?: { baseRevision?: number; baseSnapshot?: unknown; expectedWorkspaceUid?: string }
): {
  revision: number;
  workspaceUid: string;
  merged: boolean;
  conflicts: MergeConflict[];
  idRemaps?: Record<string, Record<string, string>>;
  data?: Record<string, unknown>;
} {
  if (!rawData || typeof rawData !== 'object') {
    throw new Error('无效的工作区数据，拒绝写入数据库。');
  }
  const nextData = rawData as Record<string, unknown>;

  db.exec('BEGIN IMMEDIATE');
  try {
    assertDatabaseNotRetired(db);
    const currentRev = getDbRevision(db);
    const initialized = getMeta(db, 'initialized') === '1';
    const currentDbUid = (getMeta(db, 'workspace_uid') || '').trim();
    const optExpectedUid =
      typeof options?.expectedWorkspaceUid === 'string' ? options.expectedWorkspaceUid.trim() : '';
    const snapExpectedUid =
      options?.baseSnapshot &&
      typeof options.baseSnapshot === 'object' &&
      typeof (options.baseSnapshot as Record<string, unknown>).workspaceUid === 'string'
        ? String((options.baseSnapshot as Record<string, unknown>).workspaceUid).trim()
        : '';
    const payloadExpectedUid = typeof nextData.workspaceUid === 'string' ? nextData.workspaceUid.trim() : '';
    const requestedUids = [optExpectedUid, snapExpectedUid, payloadExpectedUid].filter(Boolean);
    if (new Set(requestedUids).size > 1) {
      throw new Error('保存请求中的工作区实例身份不一致，已拒绝跨工作区写入。');
    }
    const expectedUid = optExpectedUid || snapExpectedUid || payloadExpectedUid;
    if (initialized && currentDbUid && !expectedUid) {
      throw new Error('保存请求缺少工作区实例身份，已拒绝写入；请重新读取工作区后重试。');
    }
    if (initialized && currentDbUid && expectedUid && expectedUid !== currentDbUid) {
      throw new Error(
        `工作区实例身份已变更（当前数据库 ${currentDbUid} 与待写入快照 ${expectedUid} 不属于同一工作区，可能刚完成导入替换或清空重置），已拒绝跨工作区写入或合并。`
      );
    }
    const hasConflict =
      initialized &&
      typeof options?.baseRevision === 'number' &&
      options.baseRevision !== currentRev &&
      options.baseSnapshot &&
      typeof options.baseSnapshot === 'object';

    let finalData = nextData;
    let merged = false;
    const conflicts: MergeConflict[] = [];
    const idRemaps: Record<string, Record<string, string>> = {};

    if (hasConflict) {
      const currData = readWorkspaceFromDb(db);
      if (!currData) throw new Error('无法读取当前工作区以校验并发修改，已阻止保存。');
      if (currData) {
        const baseData = options!.baseSnapshot as Record<string, unknown>;
        const protectedFields = changedProtectedWorkspaceFields(baseData, nextData);
        if (protectedFields.length) checkProtectedWorkspaceFields(baseData, nextData, currData, protectedFields);
        finalData = mergeWorkspacesThreeWay(
          options.baseSnapshot as Record<string, unknown>,
          nextData,
          currData,
          (prefix, usedIds, padWidth) => allocateNextId(db, prefix, usedIds, padWidth),
          conflicts,
          idRemaps
        );
        merged = true;
        // Durably persist full conflict details into SQLite notifications in the same transaction
        if (conflicts.length > 0) {
          const notifs = Array.isArray(finalData.notifications)
            ? [...(finalData.notifications as Array<Record<string, unknown>>)]
            : [];
          const now = new Date();
          const pad2 = (n: number) => String(n).padStart(2, '0');
          const nowLocal = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
          const detailText = conflicts
            .map((c) => {
              const cliFull = typeof c.cliValue === 'string' ? c.cliValue : JSON.stringify(c.cliValue);
              const deskFull = typeof c.desktopValue === 'string' ? c.desktopValue : JSON.stringify(c.desktopValue);
              return `${c.id}.${c.field}（CLI 值：${cliFull} ｜ 桌面值：${deskFull}）`;
            })
            .join('；');
          notifs.unshift({
            id: `CONFLICT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            level: 'warn',
            timestamp: nowLocal,
            read: false,
            message: `检测到 ${conflicts.length} 处并发冲突，已记录双方版本，请检查合并结果：${detailText}`,
          });
          finalData.notifications = notifs.slice(0, 150);
        }
      }
    }

    writeWorkspaceTablesInTx(db, finalData);
    const nextRev = currentRev + 1;
    setMeta(db, 'revision', String(nextRev));
    const authoritativeUid = (getMeta(db, 'workspace_uid') || '').trim();
    // Read the merged result while the write transaction is still active. A
    // post-commit read could both observe a different writer's revision and
    // report a failed save even though our changes were already committed.
    if (merged) {
      const fresh = readWorkspaceFromDb(db);
      if (!fresh) throw new Error('保存后无法验证工作区快照，已回滚。');
      const result = {
        revision: nextRev,
        workspaceUid: authoritativeUid,
        merged: true,
        conflicts,
        ...(Object.keys(idRemaps).length > 0 ? { idRemaps } : {}),
        data: fresh,
      };
      db.exec('COMMIT');
      return result;
    }
    db.exec('COMMIT');
    return { revision: nextRev, workspaceUid: authoritativeUid, merged: false, conflicts: [] };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore secondary ROLLBACK failure when transaction already ended
    }
    throw error;
  }
}

/**
 * Deletes an item and its selected dependencies as one revision-checked
 * transaction. Never touch the filesystem: file records and originals remain.
 */
export interface DeleteWorkItemRequest {
  sampleMode?: boolean;
  itemId: string;
  expectedWorkspaceUid: string;
  expectedRevision: number;
  deleteChildren: boolean;
  deleteWorklogs: boolean;
}

export interface DeleteWorkItemResult {
  revision: number;
  workspaceUid: string;
  data: Record<string, unknown>;
  deletedItemIds: string[];
  deletedWorklogIds: string[];
}

export function deleteWorkItemAtomic(db: DatabaseSync, request: DeleteWorkItemRequest): DeleteWorkItemResult {
  if (!request || typeof request.itemId !== 'string' || !request.itemId.trim() ||
      typeof request.expectedWorkspaceUid !== 'string' || !request.expectedWorkspaceUid.trim() ||
      !Number.isSafeInteger(request.expectedRevision) || typeof request.deleteChildren !== 'boolean' ||
      typeof request.deleteWorklogs !== 'boolean') throw new Error('删除请求缺少有效的工作区版本或处理选项');
  db.exec('BEGIN IMMEDIATE');
  try {
    assertDatabaseNotRetired(db);
    const currentUid = (getMeta(db, 'workspace_uid') || '').trim();
    const currentRevision = getDbRevision(db);
    if (currentUid !== request.expectedWorkspaceUid || currentRevision !== request.expectedRevision) {
      throw new Error('工作区在确认后已发生变化，未执行删除，请刷新后重新确认');
    }
    const data = readWorkspaceFromDb(db);
    if (!data) throw new Error('工作区尚未初始化，未执行删除');
    // The same pure transformation is used by the bundled and standalone CLI.
    const helper = createRequire(__filename)(path.join(__dirname, '..', '..', 'scripts', 'work-item-deletion.cjs')) as {
      deleteWorkItemFromWorkspace(data: Record<string, unknown>, itemId: string, options: { deleteChildren: boolean; deleteWorklogs: boolean }): {
        data: Record<string, unknown>; deletedItemIds: string[]; deletedWorklogIds: string[];
      };
    };
    const result = helper.deleteWorkItemFromWorkspace(data, request.itemId, request);
    writeWorkspaceTablesInTx(db, result.data);
    const revision = currentRevision + 1;
    setMeta(db, 'revision', String(revision));
    const snapshot = readWorkspaceFromDb(db);
    if (!snapshot) throw new Error('删除后无法验证工作区快照，已回滚');
    db.exec('COMMIT');
    return { revision, workspaceUid: currentUid, data: snapshot,
      deletedItemIds: result.deletedItemIds, deletedWorklogIds: result.deletedWorklogIds };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* keep original error */ }
    throw error;
  }
}

export function writeWorkspaceToDb(db: DatabaseSync, rawData: unknown): number {
  if (!rawData || typeof rawData !== 'object') {
    throw new Error('无效的工作区数据，拒绝写入数据库。');
  }
  const data = rawData as Record<string, unknown>;

  db.exec('BEGIN IMMEDIATE');
  try {
    assertDatabaseNotRetired(db);
    writeWorkspaceTablesInTx(db, data);
    const nextRev = getDbRevision(db) + 1;
    setMeta(db, 'revision', String(nextRev));
    db.exec('COMMIT');
    return nextRev;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore secondary ROLLBACK failure when transaction already ended
    }
    throw error;
  }
}

function withoutUndefined(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function indexRelationalRows(db: DatabaseSync, table: 'projects' | 'people' | 'worklogs' | 'work_items' | 'meetings' | 'contracts' | 'files' | 'milestones' | 'signals' | 'report_snapshots' | 'notifications' | 'notes' | 'risks' | 'mention_todos', rows: Array<{ id: string }>) {
  const records = new Map(rows.map((row) => [row.id, row]));
  const orders = new Map((db.prepare(`SELECT id, sort_order FROM ${table}`).all() as Array<{ id: string; sort_order: number }>)
    .map((row) => [row.id, row.sort_order]));
  return { records, orders };
}

function normalizedSnapshot(input: Record<string, unknown>, table: 'projects' | 'people' | 'worklogs') {
  const result = withoutUndefined(input);
  if (table === 'people' && result.tags === undefined) result.tags = [];
  if (table === 'projects') {
    if (result.budgetDays === undefined) result.budgetDays = null;
    if (result.members === undefined) result.members = [];
    else if (Array.isArray(result.members)) result.members = result.members.map((member) =>
      member && typeof member === 'object' && !Array.isArray(member) ? withoutUndefined(member as Record<string, unknown>) : member);
  }
  if (table === 'worklogs' && result.hours === undefined) result.hours = null;
  return result;
}

function assertWorklogChangeInTransaction(db: DatabaseSync, worklog: unknown, deletedItemIds: string[] = []): void {
  const validator = createRequire(__filename)(
    path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'worklog-validation.cjs')
  ) as { assertWorklogChangeInTransaction(db: DatabaseSync, worklog: unknown, options: { deletedItemIds: string[] }): void };
  validator.assertWorklogChangeInTransaction(db, worklog, { deletedItemIds });
}

function writeWorkspaceTablesInTx(db: DatabaseSync, data: Record<string, unknown>,
  options: { importedExistingWorklogs?: boolean } = {}): void {
    const ftsChanges: Record<string, string[]> = {};
    const markFts = (table: string, id: string) => (ftsChanges[table] ??= []).push(id);
    const projectRepository = getProjectsRepository();
    const oldProjects = projectRepository.readProjects(db) as Array<{ id: string }>;
    const projectIndex = indexRelationalRows(db, 'projects', oldProjects);
    const wantedProjects = new Set<string>();
    if (Array.isArray(data.projects)) {
      data.projects.forEach((p, idx) => {
        const obj = p as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('项目缺少有效 ID，无法保存。');
        if (wantedProjects.has(obj.id)) {
          db.prepare('INSERT INTO projects(id, name, sort_order) VALUES(?, ?, ?)').run(obj.id, String(obj.name || ''), idx);
        }
        wantedProjects.add(obj.id);
        if (projectIndex.orders.get(obj.id) === idx &&
            isDeepStrictEqual(projectIndex.records.get(obj.id), normalizedSnapshot(obj, 'projects'))) return;
        projectRepository.upsertProject(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldProjects) {
      if (!wantedProjects.has(previous.id)) projectRepository.deleteProject(db, previous.id);
    }

    // Reconcile people using the relational repository and tag table. The
    // surrounding workspace transaction covers rows, tags and other entities.
    const personRepository = getPeopleRepository();
    const oldPeople = personRepository.readPeople(db) as Array<{ id: string }>;
    const personIndex = indexRelationalRows(db, 'people', oldPeople);
    const wantedPeople = new Set<string>();
    if (Array.isArray(data.people)) {
      data.people.forEach((p, idx) => {
        const obj = p as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('人员缺少有效 ID，无法保存。');
        if (wantedPeople.has(obj.id)) {
          db.prepare('INSERT INTO people(id, name, sort_order) VALUES(?, ?, ?)').run(obj.id, String(obj.name || ''), idx);
        }
        wantedPeople.add(obj.id);
        if (personIndex.orders.get(obj.id) === idx &&
            isDeepStrictEqual(personIndex.records.get(obj.id), normalizedSnapshot(obj, 'people'))) return;
        personRepository.upsertPerson(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldPeople) {
      if (!wantedPeople.has(previous.id)) personRepository.deletePerson(db, previous.id);
    }

    const workItemRepository = getWorkItemsRepository();
    const oldWorkItems = workItemRepository.readWorkItems(db) as Array<{ id: string }>;
    const itemIndex = indexRelationalRows(db, 'work_items', oldWorkItems);
    const wantedItems = new Set<string>();
    const deletedItemIds: string[] = [];
    if (Array.isArray(data.workItems)) {
      data.workItems.forEach((item, idx) => {
        const obj = item as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('事项缺少有效 ID，无法保存。');
        if (wantedItems.has(obj.id)) {
          db.prepare('INSERT INTO work_items(id, sort_order) VALUES(?, ?)').run(obj.id, idx);
        }
        wantedItems.add(obj.id);
        const canonical = workItemRepository.canonicalizeWorkItem(obj, idx);
        const current = itemIndex.records.get(obj.id);
        const unchanged = Boolean(current) && isDeepStrictEqual(workItemRepository.canonicalizeWorkItem(current!, idx), canonical);
        if (unchanged && itemIndex.orders.get(obj.id) === idx) return;
        if (!unchanged) markFts('work_items', obj.id);
        workItemRepository.upsertWorkItem(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldWorkItems) {
      if (!wantedItems.has(previous.id)) {
        workItemRepository.deleteWorkItem(db, previous.id);
        markFts('work_items', previous.id);
        deletedItemIds.push(previous.id);
      }
    }

    const meetingRepository = getMeetingsRepository();
    const oldMeetings = meetingRepository.readMeetings(db) as Array<{ id: string }>;
    const meetingIndex = indexRelationalRows(db, 'meetings', oldMeetings);
    const wantedMeetings = new Set<string>();
    if (Array.isArray(data.meetings)) {
      data.meetings.forEach((m, idx) => {
        const obj = m as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('会议缺少有效 ID，无法保存。');
        if (wantedMeetings.has(obj.id)) db.prepare('INSERT INTO meetings(id, sort_order) VALUES(?, ?)').run(obj.id, idx);
        wantedMeetings.add(obj.id);
        const canonical = meetingRepository.canonicalizeMeeting(obj, idx);
        const unchanged = isDeepStrictEqual(meetingIndex.records.get(obj.id), canonical);
        if (meetingIndex.orders.get(obj.id) === idx && unchanged) return;
        if (!unchanged) markFts('meetings', obj.id);
        meetingRepository.upsertMeeting(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldMeetings) {
      if (!wantedMeetings.has(previous.id)) { meetingRepository.deleteMeeting(db, previous.id); markFts('meetings', previous.id); }
    }

    const fileRepository = getFilesRepository();
    const oldFiles = fileRepository.readFiles(db) as Array<{ id: string }>;
    const fileIndex = indexRelationalRows(db, 'files', oldFiles);
    const wantedFiles = new Set<string>();
    if (Array.isArray(data.files)) {
      data.files.forEach((f, idx) => {
        const obj = f as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('文件索引缺少有效 ID，无法保存。');
        if (wantedFiles.has(obj.id)) db.prepare('INSERT INTO files(id, sort_order) VALUES(?, ?)').run(obj.id, idx);
        wantedFiles.add(obj.id);
        const canonical = fileRepository.canonicalizeFile(obj, idx);
        const unchanged = isDeepStrictEqual(fileIndex.records.get(obj.id), canonical);
        if (fileIndex.orders.get(obj.id) === idx && unchanged) return;
        if (!unchanged) markFts('files', obj.id);
        fileRepository.upsertFile(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldFiles) if (!wantedFiles.has(previous.id)) { fileRepository.deleteFileReference(db, previous.id); markFts('files', previous.id); }

    const contractRepository = getContractsRepository();
    const oldContracts = contractRepository.readContracts(db) as Array<{ id: string }>;
    const contractIndex = indexRelationalRows(db, 'contracts', oldContracts);
    const wantedContracts = new Set<string>();
    if (Array.isArray(data.contracts)) {
      data.contracts.forEach((c, idx) => {
        const obj = c as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('合同缺少有效 ID，无法保存。');
        if (wantedContracts.has(obj.id)) db.prepare('INSERT INTO contracts(id, sort_order) VALUES(?, ?)').run(obj.id, idx);
        wantedContracts.add(obj.id);
        contractRepository.validateContract(obj, obj.id);
        const canonical = contractRepository.canonicalContract(obj);
        const unchanged = isDeepStrictEqual(contractIndex.records.get(obj.id), canonical);
        if (contractIndex.orders.get(obj.id) === idx && unchanged) return;
        if (!unchanged) markFts('contracts', obj.id);
        contractRepository.upsertContract(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldContracts) {
      if (!wantedContracts.has(previous.id)) { contractRepository.deleteContract(db, previous.id); markFts('contracts', previous.id); }
    }

    const worklogRepository = getWorklogsRepository();
    const oldWorklogs = worklogRepository.readWorklogs(db) as Array<{ id: string }>;
    const worklogIndex = indexRelationalRows(db, 'worklogs', oldWorklogs);
    const wantedWorklogs = new Set<string>();
    if (Array.isArray(data.worklogs)) {
      data.worklogs.forEach((wl, idx) => {
        const obj = wl as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('工作记录缺少有效 ID，无法保存。');
        if (wantedWorklogs.has(obj.id)) {
          db.prepare('INSERT INTO worklogs(id,date,person_id,project_id,item_id,note,sort_order) VALUES(?,?,?,?,?,?,?)')
            .run(obj.id, String(obj.date || ''), String(obj.personId || ''), String(obj.projectId || ''),
              String(obj.itemId || ''), String(obj.note || ''), idx);
        }
        wantedWorklogs.add(obj.id);
        const unchanged = isDeepStrictEqual(worklogIndex.records.get(obj.id), normalizedSnapshot(obj, 'worklogs'));
        if (worklogIndex.orders.get(obj.id) === idx && unchanged) return;
        if (!unchanged && !options.importedExistingWorklogs) assertWorklogChangeInTransaction(db, obj, deletedItemIds);
        worklogRepository.upsertWorklog(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldWorklogs) {
      if (!wantedWorklogs.has(previous.id)) worklogRepository.deleteWorklog(db, previous.id);
    }

    const milestoneRepository = getMilestonesRepository();
    const oldMilestones = milestoneRepository.readMilestones(db) as Array<{ id: string }>;
    const milestoneIndex = indexRelationalRows(db, 'milestones', oldMilestones);
    const wantedMilestones = new Set<string>();
    if (Array.isArray(data.milestones)) {
      data.milestones.forEach((ms, idx) => {
        const obj = ms as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error('里程碑缺少有效 ID，无法保存。');
        if (wantedMilestones.has(obj.id)) db.prepare('INSERT INTO milestones(id, sort_order) VALUES(?, ?)').run(obj.id, idx);
        wantedMilestones.add(obj.id);
        const canonical = milestoneRepository.canonicalizeMilestone(obj, idx);
        const unchanged = isDeepStrictEqual(milestoneIndex.records.get(obj.id), canonical);
        if (milestoneIndex.orders.get(obj.id) === idx && unchanged) return;
        if (!unchanged) markFts('milestones', obj.id);
        milestoneRepository.upsertMilestone(db, obj, idx, { updateSortOrder: true });
      });
    }
    for (const previous of oldMilestones) if (!wantedMilestones.has(previous.id)) { milestoneRepository.deleteMilestone(db, previous.id); markFts('milestones', previous.id); }

    const ancillary = getAncillaryRepository();
    const collections = [
      ['signals', data.signals], ['report_snapshots', data.reportSnapshots],
      ['notifications', Array.isArray(data.notifications) ? data.notifications.slice(0, 200) : data.notifications],
      ['notes', data.notes], ['risks', data.risks], ['mention_todos', data.mentionTodos],
    ] as const;
    for (const [table, input] of collections) {
      const previous = ancillary.readAncillary(db, table) as Array<{ id: string }>;
      const index = indexRelationalRows(db, table, previous);
      const wanted = new Set<string>();
      if (Array.isArray(input)) input.forEach((entry, position) => {
        const obj = entry as Record<string, unknown>;
        if (!obj || typeof obj.id !== 'string' || !obj.id) throw new Error(`${table} 记录缺少有效 ID，无法保存。`);
        if (wanted.has(obj.id)) db.prepare(`INSERT INTO ${table}(id, sort_order) VALUES(?, ?)`).run(obj.id, position);
        wanted.add(obj.id);
        const canonical = ancillary.canonicalizeAncillary(table, obj);
        const unchanged = isDeepStrictEqual(index.records.get(obj.id), canonical);
        if (index.orders.get(obj.id) === position && unchanged) return;
        if (!unchanged && (table === 'signals' || table === 'notes' || table === 'risks')) markFts(table, obj.id);
        ancillary.upsertAncillary(db, table, obj, position, { updateSortOrder: true });
      });
      for (const entry of previous) if (!wanted.has(entry.id)) {
        ancillary.deleteAncillary(db, table, entry.id);
        if (table === 'signals' || table === 'notes' || table === 'risks') markFts(table, entry.id);
      }
    }

    if (data.workspaceConfig && typeof data.workspaceConfig === 'object') {
      setMeta(db, 'workspace_config', JSON.stringify(data.workspaceConfig));
    }

    setMeta(
      db,
      'ui_state',
      JSON.stringify({
        theme: data.theme === 'dark' ? 'dark' : 'light',
        tabs: Array.isArray(data.tabs) ? data.tabs : [],
        activeTabId: typeof data.activeTabId === 'string' ? data.activeTabId : 'T-1',
        hoursPerDay: typeof data.hoursPerDay === 'number' && data.hoursPerDay > 0 ? data.hoursPerDay : 8,
      })
    );
    const existingWorkspaceUid = getMeta(db, 'workspace_uid');
    if (!existingWorkspaceUid || !existingWorkspaceUid.trim()) {
      const uid =
        typeof data.workspaceUid === 'string' && data.workspaceUid.trim()
          ? data.workspaceUid.trim()
          : generateWorkspaceUid();
      setMeta(db, 'workspace_uid', uid);
    }
    setMeta(db, 'initialized', '1');
    setMeta(db, 'updated_at', new Date().toISOString());
    syncSequencesFromData(db, data);
    if (Object.keys(ftsChanges).length) getSearchFtsRepository().syncWorkspaceFts(db, ftsChanges);
}

export function readWorkspaceFromDb(db: DatabaseSync): Record<string, unknown> | null {
  // SAVEPOINT starts a deferred transaction when called on its own, and nests
  // safely when the caller already owns a write transaction. The first read
  // fixes the WAL snapshot for all tables, workspace metadata and revision.
  db.exec('SAVEPOINT pmbook_read_workspace');
  try {
    const snapshot = readWorkspaceSnapshot(db);
    db.exec('RELEASE SAVEPOINT pmbook_read_workspace');
    return snapshot;
  } catch (error) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT pmbook_read_workspace');
      db.exec('RELEASE SAVEPOINT pmbook_read_workspace');
    } catch {
      // Preserve the original read error; the caller retains its own outer transaction.
    }
    throw error;
  }
}

function readWorkspaceSnapshot(db: DatabaseSync): Record<string, unknown> | null {
  if (getMeta(db, 'initialized') !== '1') {
    return null;
  }
  const tableExists = (table: string): boolean => {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table) as { name?: string } | undefined;
    return row?.name === table;
  };
  const readRows = (table: string): unknown[] =>
    tableExists(table) ? getAncillaryRepository().readAncillary(db, table) : [];

  let uiState: Record<string, unknown> = {};
  try {
    const rawUi = getMeta(db, 'ui_state');
    if (rawUi) uiState = JSON.parse(rawUi) as Record<string, unknown>;
  } catch {
    // Fall back to default UI state when stored metadata JSON is malformed
  }

  let workspaceConfig: Record<string, unknown> | undefined;
  try {
    const rawCfg = getMeta(db, 'workspace_config');
    if (rawCfg) workspaceConfig = JSON.parse(rawCfg) as Record<string, unknown>;
  } catch {
    // Fall back to default workspace config when stored metadata JSON is malformed
  }

  const seqMap: Record<string, number> = {};
  const seqRows = db.prepare("SELECT key, value FROM meta WHERE key LIKE 'seq:%'").all() as Array<{
    key: string;
    value: string;
  }>;
  for (const row of seqRows) {
    seqMap[row.key.slice(4)] = Number(row.value) || 0;
  }

  const workItems = tableExists('work_items') ? getWorkItemsRepository().readWorkItems(db) : [];

  const contracts = (tableExists('contracts') ? getContractsRepository().readContracts(db) : []).map((row) => {
    if (!row || typeof row !== 'object') return row;
    const contract = row as Record<string, unknown>;
    const modules = Array.isArray(contract.modules)
      ? contract.modules.map((mod) => {
          if (!mod || typeof mod !== 'object') return mod;
          const m = mod as Record<string, unknown>;
          const codeSource = m.codeSource === 'explicit' || m.codeSource === 'auto' ? m.codeSource : undefined;
          const modBase = { ...m };
          delete modBase.codeSource;
          return {
            ...modBase,
            ...(codeSource ? { codeSource } : {}),
          };
        })
      : [];
    return {
      ...contract,
      modules,
    };
  });

  const wsUid = getMeta(db, 'workspace_uid') || '';
  const wsUidRotated = getMeta(db, 'workspace_uid_rotated') === '1';

  return {
    workspaceUid: wsUid,
    workspaceUidRotated: wsUidRotated,
    projects: tableExists('projects') ? getProjectsRepository().readProjects(db) : [],
    people: tableExists('people') ? getPeopleRepository().readPeople(db) : [],
    workItems,
    signals: readRows('signals'),
    meetings: tableExists('meetings') ? getMeetingsRepository().readMeetings(db) : [],
    files: tableExists('files') ? getFilesRepository().readFiles(db) : [],
    contracts,
    worklogs: tableExists('worklogs') ? getWorklogsRepository().readWorklogs(db) : [],
    reportSnapshots: readRows('report_snapshots'),
    notifications: readRows('notifications'),
    notes: readRows('notes'),
    milestones: tableExists('milestones') ? getMilestonesRepository().readMilestones(db) : [],
    risks: readRows('risks'),
    mentionTodos: readRows('mention_todos'),
    workspaceConfig,
    theme: uiState.theme === 'dark' ? 'dark' : 'light',
    tabs: Array.isArray(uiState.tabs) ? uiState.tabs : undefined,
    activeTabId: typeof uiState.activeTabId === 'string' ? uiState.activeTabId : undefined,
    hoursPerDay: typeof uiState.hoursPerDay === 'number' && uiState.hoursPerDay > 0 ? uiState.hoursPerDay : 8,
    idSequences: seqMap,
    revision: getDbRevision(db),
  };
}

function runRecordMutationTx(
  db: DatabaseSync,
  expectedWorkspaceUid: string,
  expectedRevision: number,
  fn: () => void,
  notification?: RecordNotification
): RecordMutationResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    assertDatabaseNotRetired(db);
    if (getMeta(db, 'initialized') !== '1') {
      throw new Error('工作区尚未初始化，无法执行单记录更新');
    }
    const currentUid = (getMeta(db, 'workspace_uid') || '').trim();
    const currentRevision = getDbRevision(db);
    if (!currentUid || currentUid !== expectedWorkspaceUid || currentRevision !== expectedRevision) {
      throw new Error('工作区版本已变化，无法执行单记录更新，请刷新后重试');
    }
    fn();
    if (notification) {
      if (db.prepare('SELECT 1 FROM notifications WHERE id = ?').get(notification.id)) {
        throw new Error('通知编号已存在，记录未保存，请重试');
      }
      const first = db.prepare('SELECT MIN(sort_order) AS value FROM notifications').get() as { value?: unknown } | undefined;
      const current = first?.value;
      if (current != null && (typeof current !== 'number' || !Number.isSafeInteger(current) || current <= Number.MIN_SAFE_INTEGER)) {
        throw new Error('通知排序范围不足，请使用工作区保存后重试');
      }
      const sortOrder = typeof current === 'number' ? current - 1 : 0;
      getAncillaryRepository().upsertAncillary(db, 'notifications', notification, sortOrder, { updateSortOrder: true });
      db.exec('DELETE FROM notifications WHERE id IN (SELECT id FROM notifications ORDER BY sort_order, rowid LIMIT -1 OFFSET 150)');
    }
    const nextRevision = currentRevision + 1;
    setMeta(db, 'revision', String(nextRevision));
    setMeta(db, 'updated_at', new Date().toISOString());
    db.exec('COMMIT');
    return { revision: nextRevision, workspaceUid: currentUid };
  } catch (error) {
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } catch {
      // Preserve original error
    }
    throw error;
  }
}

function resolveRecordSortOrder(
  db: DatabaseSync,
  table: 'worklogs' | 'notes',
  id: string,
  requestedSortOrder?: number
): { sortOrder: number; updateSortOrder: boolean } {
  const existing = db.prepare(`SELECT sort_order FROM ${table} WHERE id = ?`).get(id) as
    | { sort_order?: unknown }
    | undefined;
  if (requestedSortOrder === 0 && !existing) {
    const first = db.prepare(`SELECT MIN(sort_order) AS value FROM ${table}`).get() as { value?: unknown } | undefined;
    if (first?.value === null || first?.value === undefined) return { sortOrder: 0, updateSortOrder: true };
    if (typeof first.value !== 'number' || !Number.isSafeInteger(first.value) || first.value <= Number.MIN_SAFE_INTEGER) {
      throw new Error('记录排序范围不足，请使用工作区保存后重试');
    }
    return { sortOrder: first.value - 1, updateSortOrder: true };
  }
  if (requestedSortOrder !== undefined) {
    return { sortOrder: requestedSortOrder, updateSortOrder: true };
  }
  if (existing && typeof existing.sort_order === 'number' && Number.isSafeInteger(existing.sort_order)) {
    return { sortOrder: existing.sort_order, updateSortOrder: false };
  }
  return { sortOrder: 0, updateSortOrder: true };
}

export function searchWorkspaceFts(db: DatabaseSync, rawQuery: unknown): FtsSearchHit[] {
  const { ftsQueryInputSchema } = getCoreValidation();
  const parsed = ftsQueryInputSchema.parse(rawQuery, 'ftsQuery');
  return getSearchFtsRepository().searchWorkspaceFts(db, parsed.query, {
    ...(parsed.projectId ? { projectId: parsed.projectId } : {}),
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
  });
}

export function queryWorkspaceAnalyticsSummary(
  db: DatabaseSync,
  rawOptions: unknown = {}
): WorkspaceAnalyticsSummary {
  const { analyticsQueryInputSchema } = getCoreValidation();
  const parsed = analyticsQueryInputSchema.parse(rawOptions === undefined ? {} : rawOptions, 'analyticsQuery');
  return getAnalyticsQueriesRepository().queryWorkspaceAnalytics(db, {
    ...(parsed.projectId ? { projectId: parsed.projectId } : {}),
    ...(parsed.personId ? { personId: parsed.personId } : {}),
    ...(parsed.startDate ? { startDate: parsed.startDate } : {}),
    ...(parsed.endDate ? { endDate: parsed.endDate } : {}),
  });
}

export function upsertWorklogAtomic(db: DatabaseSync, rawReq: unknown): RecordMutationResult {
  const { worklogSaveCommandSchema } = getCoreValidation();
  const req = worklogSaveCommandSchema.parse(rawReq, 'worklogSave');
  return runRecordMutationTx(db, req.expectedWorkspaceUid, req.expectedRevision, () => {
    const { sortOrder, updateSortOrder } = resolveRecordSortOrder(db, 'worklogs', req.worklog.id, req.sortOrder);
    assertWorklogChangeInTransaction(db, req.worklog);
    getWorklogsRepository().upsertWorklog(db, req.worklog, sortOrder, { updateSortOrder });
    syncSequencesFromData(db, { worklogs: [req.worklog] });
  }, req.notification);
}

export function deleteWorklogAtomic(db: DatabaseSync, rawReq: unknown): RecordMutationResult {
  const { deleteRecordCommandSchema } = getCoreValidation();
  const req = deleteRecordCommandSchema.parse(rawReq, 'worklogDelete');
  return runRecordMutationTx(db, req.expectedWorkspaceUid, req.expectedRevision, () => {
    getWorklogsRepository().deleteWorklog(db, req.id);
  }, req.notification);
}

export function upsertNoteAtomic(db: DatabaseSync, rawReq: unknown): RecordMutationResult {
  const { noteSaveCommandSchema } = getCoreValidation();
  const req = noteSaveCommandSchema.parse(rawReq, 'noteSave');
  return runRecordMutationTx(db, req.expectedWorkspaceUid, req.expectedRevision, () => {
    const { sortOrder, updateSortOrder } = resolveRecordSortOrder(db, 'notes', req.note.id, req.sortOrder);
    getAncillaryRepository().upsertAncillary(db, 'notes', req.note, sortOrder, { updateSortOrder });
    syncSequencesFromData(db, { notes: [req.note] });
    getSearchFtsRepository().syncWorkspaceFts(db, { notes: [req.note.id] });
  });
}

export function deleteNoteAtomic(db: DatabaseSync, rawReq: unknown): RecordMutationResult {
  const { deleteRecordCommandSchema } = getCoreValidation();
  const req = deleteRecordCommandSchema.parse(rawReq, 'noteDelete');
  return runRecordMutationTx(db, req.expectedWorkspaceUid, req.expectedRevision, () => {
    getAncillaryRepository().deleteAncillary(db, 'notes', req.id);
    getSearchFtsRepository().syncWorkspaceFts(db, { notes: [req.id] });
  }, req.notification);
}

export function getBackupDir(dataDir: string): string {
  return path.join(dataDir, 'backups');
}

export function runDailyBackupIfNeeded(dataDir: string, db: DatabaseSync, keepCount = 14): string | null {
  if (getMeta(db, 'initialized') !== '1') return null;
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const backupDir = getBackupDir(dataDir);
  fs.mkdirSync(backupDir, { recursive: true });
  const target = path.join(backupDir, `pmbook-${dateStr}.db`);
  if (fs.existsSync(target)) return null;

  const escaped = target.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);

  // Prune older daily backups beyond keepCount
  const all = fs
    .readdirSync(backupDir)
    .filter((f) => /^pmbook-\d{4}-\d{2}-\d{2}\.db$/.test(f))
    .sort()
    .reverse();
  for (const oldFile of all.slice(keepCount)) {
    try {
      fs.unlinkSync(path.join(backupDir, oldFile));
    } catch {
      // Best-effort old backup pruning
    }
  }
  return target;
}

function normalizeComparePath(p: string): string {
  const resolved = path.resolve(p);
  let cursor = resolved;
  const trailing: string[] = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  let baseReal = cursor;
  try {
    if (fs.existsSync(cursor)) baseReal = fs.realpathSync(cursor);
  } catch {
    // Fall back to lexical resolved path when realpath cannot be read
  }
  const combined = trailing.length > 0 ? path.join(baseReal, ...trailing) : baseReal;
  return process.platform === 'darwin' || process.platform === 'win32' ? combined.toLowerCase() : combined;
}

function getActiveMainDbPath(db: DatabaseSync): string {
  try {
    const rows = db.prepare('PRAGMA database_list').all() as Array<{ name?: string; file?: string }>;
    const mainRow = rows.find((r) => r.name === 'main');
    return typeof mainRow?.file === 'string' ? mainRow.file : '';
  } catch {
    return '';
  }
}

export function assertDatabaseNotRetired(db: DatabaseSync, explicitDbPath?: string): void {
  const pendingMigration = getMeta(db, 'migration_pending');
  if (pendingMigration) {
    throw new Error(`数据库目录迁移尚未完成（${pendingMigration}），已阻止对目标库写入，请先恢复迁移。`);
  }
  const migratedTo = getMeta(db, 'migrated_to_db_path');
  const trimmedTarget = typeof migratedTo === 'string' ? migratedTo.trim() : '';
  if (!trimmedTarget) return;
  const curPath =
    (typeof explicitDbPath === 'string' && explicitDbPath.trim() ? explicitDbPath.trim() : '') ||
    getActiveMainDbPath(db);
  if (!curPath || normalizeComparePath(trimmedTarget) !== normalizeComparePath(curPath)) {
    throw new Error(
      `当前数据库已迁移至新目录（${trimmedTarget}）并退役，为防止数据分叉已拒绝在旧副本上执行写入、重置或再次迁移。`
    );
  }
}

function markMigrationTargetPending(dbPath: string, journalPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = DELETE; BEGIN IMMEDIATE');
    setMeta(db, 'migration_pending', path.resolve(journalPath));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function activateMigrationTarget(dbPath: string, journalPath: string): void {
  const db = new DatabaseSync(dbPath);
  let inTx = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    inTx = true;
    const pending = getMeta(db, 'migration_pending');
    if (pending && normalizeComparePath(pending) !== normalizeComparePath(journalPath)) {
      throw new Error('目标数据库属于另一项未完成的迁移，已阻止切换。');
    }
    if (pending) db.prepare("DELETE FROM meta WHERE key = 'migration_pending' AND value = ?").run(pending);
    db.exec('COMMIT');
    inTx = false;
  } finally {
    if (inTx) {
      try { db.exec('ROLLBACK'); } catch { /* retain recovery journal */ }
    }
    db.close();
  }
}

export function exportDatabaseBackup(
  db: DatabaseSync,
  targetFilePath: string,
  options?: { overwrite?: boolean }
): void {
  const allowOverwrite = options?.overwrite !== false;
  const resolvedTarget = path.resolve(targetFilePath);
  const activePath = getActiveMainDbPath(db);
  if (activePath) {
    const normTarget = normalizeComparePath(resolvedTarget);
    const forbidden = [activePath, `${activePath}-wal`, `${activePath}-shm`].map(normalizeComparePath);
    if (forbidden.includes(normTarget)) {
      throw new Error('不能将备份导出覆盖当前正在使用的数据库文件，请另选其他文件名或目录。');
    }
  }

  const targetDir = path.dirname(resolvedTarget);
  fs.mkdirSync(targetDir, { recursive: true });
  const tempTarget = path.join(
    targetDir,
    `.pmbook-backup-tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.db`
  );
  const escaped = tempTarget.replace(/'/g, "''");
  let targetCommitted = false;
  try {
    db.exec(`VACUUM INTO '${escaped}'`);
    if (allowOverwrite) {
      fs.renameSync(tempTarget, resolvedTarget);
      targetCommitted = true;
    } else {
      try {
        fs.copyFileSync(tempTarget, resolvedTarget, fs.constants.COPYFILE_EXCL);
        targetCommitted = true;
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
          throw new Error(`目标路径已存在数据库文件，为防止覆盖已有数据已中止操作：${resolvedTarget}`, {
            cause: copyErr,
          });
        }
        throw copyErr;
      }
    }
    if (targetCommitted && !allowOverwrite) {
      try {
        fs.unlinkSync(tempTarget);
      } catch (cleanupErr) {
        console.warn('清理临时备份文件失败（目标数据库备份已完成落盘）:', cleanupErr);
      }
    }
  } catch (err) {
    if (targetCommitted) {
      return;
    }
    try {
      if (fs.existsSync(tempTarget)) fs.unlinkSync(tempTarget);
    } catch {
      // Best-effort temp backup file cleanup
    }
    throw err;
  }
}

export function migrateActiveDatabaseToDirectory(params: {
  activeProdDb: DatabaseSync;
  oldDir: string;
  newDir: string;
  homeDir?: string;
  commitSettingsSwitch: () => void;
}): { newDbPath: string; migratedSample: boolean } {
  const { activeProdDb, oldDir, newDir, homeDir, commitSettingsSwitch } = params;
  const resolvedOldDir = path.resolve(oldDir);
  const resolvedNewDir = path.resolve(newDir);
  const journalDir =
    typeof homeDir === 'string' && homeDir.trim() ? path.resolve(homeDir.trim()) : resolvedOldDir;
  const journalPath = path.join(journalDir, DIR_MIGRATION_JOURNAL_FILENAME);
  const oldProdDbPath = getDbPath(resolvedOldDir, false);
  const newDbPath = getDbPath(resolvedNewDir, false);
  const oldSamplePath = getDbPath(resolvedOldDir, true);
  const newSamplePath = getDbPath(resolvedNewDir, true);
  const prodCurrentPath = getActiveMainDbPath(activeProdDb) || oldProdDbPath;

  assertDatabaseNotRetired(activeProdDb, prodCurrentPath);

  if (fs.existsSync(newDbPath)) {
    throw new Error(
      '目标目录已存在 pmbook.db 数据库文件。为防止覆盖已有数据，已取消迁移；请选择空目录或先移走目标目录中的旧库。'
    );
  }
  if (fs.existsSync(oldSamplePath) && fs.existsSync(newSamplePath)) {
    throw new Error('目标目录已存在 pmbook-sample.db 文件，为防止覆盖已取消迁移。');
  }

  const readDataVersion = (dbConn: DatabaseSync): number => {
    const row = dbConn.prepare('PRAGMA data_version').get() as { data_version?: unknown } | undefined;
    return typeof row?.data_version === 'number' ? row.data_version : Number(row?.data_version ?? 0) || 0;
  };

  const cleanupExportedDb = (dbFilePath: string): void => {
    for (const suffix of ['', '-wal', '-shm']) {
      const candidate = `${dbFilePath}${suffix}`;
      try {
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      } catch {
        // Best-effort rollback cleanup of uncommitted migrated database file
      }
    }
  };

  fs.mkdirSync(resolvedNewDir, { recursive: true });
  const stagingToken = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const stagingProdPath = path.join(resolvedNewDir, `.pmbook-dirmig-prod-${stagingToken}.db`);
  const stagingSamplePath = path.join(resolvedNewDir, `.pmbook-dirmig-sample-${stagingToken}.db`);

  let createdStagingProd = false;
  let createdStagingSample = false;
  let createdNewDbFile = false;
  let createdNewSampleFile = false;
  let journalWritten = false;
  let inProdTx = false;
  let inSampleTx = false;
  let oldSampleDb: DatabaseSync | null = null;
  let prodTombstoneCommitted = false;
  let sampleTombstoneCommitted = false;
  let settingsCommitted = false;
  let migratedSample = false;

  try {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      assertDatabaseNotRetired(activeProdDb, prodCurrentPath);
      const revBefore = getDbRevision(activeProdDb);
      const dvBefore = readDataVersion(activeProdDb);
      exportDatabaseBackup(activeProdDb, stagingProdPath, { overwrite: attempt > 1 });
      createdStagingProd = true;
      activeProdDb.exec('BEGIN IMMEDIATE');
      inProdTx = true;
      assertDatabaseNotRetired(activeProdDb, prodCurrentPath);
      const revLocked = getDbRevision(activeProdDb);
      const dvLocked = readDataVersion(activeProdDb);
      if (revLocked === revBefore && dvLocked === dvBefore) {
        break;
      }
      activeProdDb.exec('ROLLBACK');
      inProdTx = false;
    }

    if (!inProdTx) {
      throw new Error('当前数据库正有其他进程持续并发写入，为防止遗漏最新数据已中止目录迁移，请稍后重试。');
    }

    if (fs.existsSync(oldSamplePath)) {
      if (fs.existsSync(newSamplePath)) {
        throw new Error('目标目录已存在 pmbook-sample.db 文件，为防止覆盖已取消迁移。');
      }
      oldSampleDb = openDatabase(oldSamplePath);
      assertDatabaseNotRetired(oldSampleDb, oldSamplePath);
      for (let sampleAttempt = 1; sampleAttempt <= maxAttempts; sampleAttempt += 1) {
        const sRevBefore = getDbRevision(oldSampleDb);
        const sDvBefore = readDataVersion(oldSampleDb);
        exportDatabaseBackup(oldSampleDb, stagingSamplePath, { overwrite: sampleAttempt > 1 });
        createdStagingSample = true;
        oldSampleDb.exec('BEGIN IMMEDIATE');
        inSampleTx = true;
        assertDatabaseNotRetired(oldSampleDb, oldSamplePath);
        const sRevLocked = getDbRevision(oldSampleDb);
        const sDvLocked = readDataVersion(oldSampleDb);
        if (sRevLocked === sRevBefore && sDvLocked === sDvBefore) {
          break;
        }
        oldSampleDb.exec('ROLLBACK');
        inSampleTx = false;
      }
      if (!inSampleTx) {
        throw new Error('示例数据库正有其他进程持续并发写入，为防止遗漏最新数据已中止目录迁移，请稍后重试。');
      }
    }

    // Published targets remain fenced until their configuration switch commits.
    markMigrationTargetPending(stagingProdPath, journalPath);
    if (oldSampleDb && inSampleTx) markMigrationTargetPending(stagingSamplePath, journalPath);

    // Materialize final target database files via single-shot kernel-exclusive COPYFILE_EXCL
    try {
      fs.copyFileSync(stagingProdPath, newDbPath, fs.constants.COPYFILE_EXCL);
      createdNewDbFile = true;
    } catch (copyErr) {
      if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
        throw new Error('目标目录已存在 pmbook.db（或并发创建了同名库），为防止覆盖已取消迁移', {
          cause: copyErr,
        });
      }
      throw copyErr;
    }
    cleanupExportedDb(stagingProdPath);
    createdStagingProd = false;

    if (oldSampleDb && inSampleTx) {
      try {
        fs.copyFileSync(stagingSamplePath, newSamplePath, fs.constants.COPYFILE_EXCL);
        createdNewSampleFile = true;
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
          throw new Error('目标目录已存在 pmbook-sample.db（或并发创建了同名库），为防止覆盖已取消迁移', {
            cause: copyErr,
          });
        }
        throw copyErr;
      }
      cleanupExportedDb(stagingSamplePath);
      createdStagingSample = false;
    }

    // Phase A: Write crash-recovery migration intent journal atomically before committing oldDb tombstones
    fs.mkdirSync(journalDir, { recursive: true });
    const journalPayload: DirMigrationJournal = {
      phase: 'prepared',
      homeDir: journalDir,
      oldDir: resolvedOldDir,
      newDir: resolvedNewDir,
      oldProdDbPath,
      newProdDbPath: newDbPath,
      oldSampleDbPath: oldSamplePath,
      newSampleDbPath: newSamplePath,
      hasSample: Boolean(oldSampleDb),
      startedAt: new Date().toISOString(),
    };
    const journalTmpPath = `${journalPath}.tmp-${stagingToken}`;
    try {
      fs.writeFileSync(journalTmpPath, JSON.stringify(journalPayload, null, 2), { encoding: 'utf8', mode: 0o600 });
      try {
        if (process.platform !== 'win32') fs.chmodSync(journalTmpPath, 0o600);
      } catch {
        // Best-effort permission lock
      }
      fs.renameSync(journalTmpPath, journalPath);
      journalWritten = true;
    } finally {
      try {
        if (fs.existsSync(journalTmpPath)) fs.unlinkSync(journalTmpPath);
      } catch {
        // Ignore temp journal cleanup error
      }
    }

    // Phase B: Commit migrated_to_db_path tombstone on activeProdDb (and oldSampleDb) FIRST
    setMeta(activeProdDb, 'migrated_to_db_path', path.resolve(newDbPath));
    if (oldSampleDb && inSampleTx) {
      setMeta(oldSampleDb, 'migrated_to_db_path', path.resolve(newSamplePath));
    }

    // Retire the sample first. If the process crashes between commits, production
    // is still authoritative and recovery can safely undo the sample tombstone.
    // Committing production first would let an old sample connection write into
    // an unfenced database after the crash, losing that write on roll-forward.
    if (oldSampleDb && inSampleTx) {
      oldSampleDb.exec('COMMIT');
      inSampleTx = false;
      sampleTombstoneCommitted = true;
      migratedSample = true;
    }

    activeProdDb.exec('COMMIT');
    inProdTx = false;
    prodTombstoneCommitted = true;

    // Phase C: Switch settings to newDir and remove completed intent journal
    commitSettingsSwitch();
    settingsCommitted = true;

    activateMigrationTarget(newDbPath, journalPath);
    if (migratedSample) activateMigrationTarget(newSamplePath, journalPath);

    if (journalWritten) {
      try {
        if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
      } catch (cleanupJournalErr) {
        console.warn('清理目录迁移意向日志失败（目录迁移已完成）:', cleanupJournalErr);
      }
    }

    return { newDbPath, migratedSample };
  } catch (err) {
    if (oldSampleDb && inSampleTx) {
      try {
        oldSampleDb.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      inSampleTx = false;
    }
    if (inProdTx) {
      try {
        activeProdDb.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      inProdTx = false;
    }
    if (!prodTombstoneCommitted && !settingsCommitted) {
      let sampleRestored = !sampleTombstoneCommitted;
      if (sampleTombstoneCommitted && oldSampleDb) {
        try {
          oldSampleDb.exec('BEGIN IMMEDIATE');
          oldSampleDb.prepare("DELETE FROM meta WHERE key = 'migrated_to_db_path' AND value = ?")
            .run(path.resolve(newSamplePath));
          oldSampleDb.exec('COMMIT');
          sampleRestored = true;
        } catch {
          try { oldSampleDb.exec('ROLLBACK'); } catch { /* recovery retains the journal */ }
        }
      }
      if (sampleRestored) {
        if (createdNewSampleFile) {
          cleanupExportedDb(newSamplePath);
        }
        if (createdNewDbFile) {
          cleanupExportedDb(newDbPath);
        }
        if (journalWritten) {
          try {
            if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
          } catch {
            // Ignore journal cleanup error
          }
        }
      }
    }
    // Once production is retired, never undo its marker or delete its destination:
    // the settings callback may have committed before throwing. The durable
    // journal lets the next operation finish the switch safely.
    throw err;
  } finally {
    if (createdStagingSample) {
      cleanupExportedDb(stagingSamplePath);
    }
    if (createdStagingProd) {
      cleanupExportedDb(stagingProdPath);
    }
    if (oldSampleDb) {
      if (inSampleTx) {
        try {
          oldSampleDb.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
      }
      try {
        oldSampleDb.close();
      } catch {
        // Ignore close error
      }
    }
    if (inProdTx) {
      try {
        activeProdDb.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
    }
  }
}

/**
 * Replaces the workspace contents of an existing target SQLite database in place
 * (preserving its exact file inode and WAL/SHM coordination for any open connections).
 */
export function replaceDatabaseContentsInPlace(params: {
  targetDbPath: string;
  validatedSourceDbPath: string;
  currentBackupPath: string;
}): { previousRevision: number; newRevision: number; workspaceUid: string } {
  const { targetDbPath, validatedSourceDbPath, currentBackupPath } = params;
  let importedData: Record<string, unknown> | null;
  let importedRev: number;

  let sourceDb: DatabaseSync | null = null;
  try {
    sourceDb = new DatabaseSync(validatedSourceDbPath, { readOnly: true });
    importedData = readWorkspaceFromDb(sourceDb);
    importedRev = getDbRevision(sourceDb);
  } finally {
    if (sourceDb) {
      try {
        sourceDb.close();
      } catch {
        // Ignore close error
      }
    }
  }

  if (!importedData || typeof importedData !== 'object') {
    throw new Error('导入源数据库工作区数据无效或尚未初始化。');
  }

  const backupExistedBefore = fs.existsSync(currentBackupPath);
  let createdBackup = false;
  let targetDb: DatabaseSync | null = null;
  let inTx = false;
  try {
    targetDb = openDatabase(targetDbPath);
    targetDb.exec('PRAGMA busy_timeout = 5000;');
    assertDatabaseNotRetired(targetDb, targetDbPath);

    let revLocked = 0;
    let lockConsistentWithBackup = false;
    const readDataVersion = (dbConn: DatabaseSync): number => {
      const row = dbConn.prepare('PRAGMA data_version').get() as { data_version?: unknown } | undefined;
      return typeof row?.data_version === 'number' ? row.data_version : Number(row?.data_version ?? 0) || 0;
    };
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      assertDatabaseNotRetired(targetDb, targetDbPath);
      const revBefore = getDbRevision(targetDb);
      const dvBefore = readDataVersion(targetDb);
      if (fs.existsSync(currentBackupPath)) fs.unlinkSync(currentBackupPath);
      exportDatabaseBackup(targetDb, currentBackupPath);
      createdBackup = true;
      targetDb.exec('BEGIN IMMEDIATE');
      inTx = true;
      assertDatabaseNotRetired(targetDb, targetDbPath);
      revLocked = getDbRevision(targetDb);
      const dvLocked = readDataVersion(targetDb);
      if (revLocked === revBefore && dvLocked === dvBefore) {
        lockConsistentWithBackup = true;
        break;
      }
      targetDb.exec('ROLLBACK');
      inTx = false;
    }

    if (!lockConsistentWithBackup) {
      throw new Error('当前数据库正有其他进程持续并发写入，为确保导入前备份完整无损，已中止本次替换，请稍后重试。');
    }

    if (!importedData.workspaceConfig) {
      targetDb.exec("DELETE FROM meta WHERE key = 'workspace_config'");
    }
    // The source database already owns these rows; its historical references
    // may legitimately outlive a deleted person, project, item or meeting.
    writeWorkspaceTablesInTx(targetDb, importedData, { importedExistingWorklogs: true });
    const nextWorkspaceUid = generateWorkspaceUid();
    setMeta(targetDb, 'workspace_uid', nextWorkspaceUid);
    setMeta(targetDb, 'workspace_uid_rotated', '1');
    const nextRev = Math.max(revLocked, importedRev) + 1;
    setMeta(targetDb, 'revision', String(nextRev));
    setMeta(targetDb, 'initialized', '1');
    targetDb.exec('COMMIT');
    inTx = false;

    return { previousRevision: revLocked, newRevision: nextRev, workspaceUid: nextWorkspaceUid };
  } catch (err) {
    if (createdBackup && !backupExistedBefore) {
      try {
        if (fs.existsSync(currentBackupPath)) fs.unlinkSync(currentBackupPath);
      } catch {
        // Best-effort cleanup of backup created for an aborted replacement
      }
    }
    throw err;
  } finally {
    if (targetDb) {
      if (inTx) {
        try {
          targetDb.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
      }
      try {
        targetDb.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

/**
 * Resets workspace tables in place within a single transaction (preserving the exact file inode
 * and WAL/SHM coordination for any open connections). When a backup path is requested for an
 * initialized database, aborts immediately without modifying the database if backup fails.
 */
export function resetDatabaseContentsInPlace(params: {
  targetDbPath: string;
  currentBackupPath?: string;
  emptyWorkspace?: Record<string, unknown>;
}): { previousRevision: number; newRevision: number; workspaceUid: string; backupPath?: string } {
  const { targetDbPath, currentBackupPath, emptyWorkspace } = params;
  const emptyData: Record<string, unknown> =
    emptyWorkspace && typeof emptyWorkspace === 'object'
      ? emptyWorkspace
      : {
          projects: [],
          people: [
            {
              id: 'U-ME',
              name: '我',
              short: '我',
              title: '项目经理',
              dept: '项目组',
              capacityHours: 40,
              tags: [],
            },
          ],
          workItems: [],
          signals: [],
          meetings: [],
          files: [],
          contracts: [],
          worklogs: [],
          reportSnapshots: [],
          notifications: [],
          notes: [],
          milestones: [],
          risks: [],
          mentionTodos: [],
          theme: 'light',
          tabs: [{ id: 'T-1', title: '全局驾驶舱', route: 'cockpit', projectId: null, closable: false }],
          activeTabId: 'T-1',
          hoursPerDay: 8,
        };

  let targetDb: DatabaseSync | null = null;
  let inTx = false;
  let finalBackupPath: string | undefined;

  try {
    targetDb = openDatabase(targetDbPath);
    targetDb.exec('PRAGMA busy_timeout = 5000;');
    assertDatabaseNotRetired(targetDb, targetDbPath);
    const wasInitialized = getMeta(targetDb, 'initialized') === '1';

    let revLocked = 0;
    if (currentBackupPath && wasInitialized) {
      let lockConsistentWithBackup = false;
      const parsedBackup = path.parse(currentBackupPath);
      const makeCandidatePath = (idx: number): string =>
        idx === 0
          ? currentBackupPath
          : path.join(parsedBackup.dir, `${parsedBackup.name}-${idx}${parsedBackup.ext || '.db'}`);
      const readDataVersion = (dbConn: DatabaseSync): number => {
        const row = dbConn.prepare('PRAGMA data_version').get() as { data_version?: unknown } | undefined;
        return typeof row?.data_version === 'number' ? row.data_version : Number(row?.data_version ?? 0) || 0;
      };

      const maxAttempts = 5;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        assertDatabaseNotRetired(targetDb, targetDbPath);
        const revBefore = getDbRevision(targetDb);
        const dvBefore = readDataVersion(targetDb);

        if (!finalBackupPath) {
          for (let idx = 0; idx < 1000; idx += 1) {
            const candidate = makeCandidatePath(idx);
            if (fs.existsSync(candidate)) continue;
            try {
              exportDatabaseBackup(targetDb, candidate, { overwrite: false });
              finalBackupPath = candidate;
              break;
            } catch (backupErr) {
              if ((backupErr as { cause?: { code?: string } })?.cause?.code === 'EEXIST') {
                continue;
              }
              throw backupErr;
            }
          }
          if (!finalBackupPath) {
            throw new Error(`无法为清空前备份分配唯一文件路径：${currentBackupPath}`);
          }
        } else {
          exportDatabaseBackup(targetDb, finalBackupPath, { overwrite: true });
        }

        targetDb.exec('BEGIN IMMEDIATE');
        inTx = true;
        assertDatabaseNotRetired(targetDb, targetDbPath);
        revLocked = getDbRevision(targetDb);
        const dvLocked = readDataVersion(targetDb);
        if (revLocked === revBefore && dvLocked === dvBefore) {
          lockConsistentWithBackup = true;
          break;
        }
        targetDb.exec('ROLLBACK');
        inTx = false;
      }

      if (!lockConsistentWithBackup) {
        throw new Error('当前数据库正有其他进程持续并发写入，为确保清空前备份完整无损，已中止清空操作，请稍后重试。');
      }
    } else {
      targetDb.exec('BEGIN IMMEDIATE');
      inTx = true;
      assertDatabaseNotRetired(targetDb, targetDbPath);
      revLocked = getDbRevision(targetDb);
    }

    targetDb.exec("DELETE FROM meta WHERE key = 'workspace_config' OR key LIKE 'seq:%'");
    writeWorkspaceTablesInTx(targetDb, emptyData);
    const nextWorkspaceUid = generateWorkspaceUid();
    setMeta(targetDb, 'workspace_uid', nextWorkspaceUid);
    setMeta(targetDb, 'workspace_uid_rotated', '1');
    const nextRev = revLocked + 1;
    setMeta(targetDb, 'revision', String(nextRev));
    setMeta(targetDb, 'initialized', '1');
    targetDb.exec('COMMIT');
    inTx = false;

    return {
      previousRevision: revLocked,
      newRevision: nextRev,
      workspaceUid: nextWorkspaceUid,
      ...(finalBackupPath ? { backupPath: finalBackupPath } : {}),
    };
  } catch (err) {
    if (finalBackupPath) {
      try {
        if (fs.existsSync(finalBackupPath)) fs.unlinkSync(finalBackupPath);
      } catch {
        // Best-effort cleanup of backup created for an aborted reset
      }
    }
    throw err;
  } finally {
    if (targetDb) {
      if (inTx) {
        try {
          targetDb.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
      }
      try {
        targetDb.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

export function listBackups(dataDir: string): BackupInfo[] {
  const backupDir = getBackupDir(dataDir);
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((name) => {
      const filePath = path.join(backupDir, name);
      const st = fs.statSync(filePath);
      return {
        name,
        filePath,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString().slice(0, 19).replace('T', ' '),
      };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

export function computeFileQuickHash(filePath: string): string {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const sampleLen = Math.min(stat.size, 65536);
      const buf = Buffer.alloc(sampleLen);
      fs.readSync(fd, buf, 0, sampleLen, 0);
      return crypto
        .createHash('sha256')
        .update(String(stat.size))
        .update(':')
        .update(buf)
        .digest('hex')
        .slice(0, 16);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}
