import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DB_FILENAME = 'pmbook.db';
export const SAMPLE_DB_FILENAME = 'pmbook-sample.db';

export interface BackupInfo {
  name: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

export function getDbPath(dataDir: string, sampleMode = false): string {
  return path.join(dataDir, sampleMode ? SAMPLE_DB_FILENAME : DB_FILENAME);
}

export function openDatabase(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT '',
      last_moved_at TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS signals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      folder TEXT NOT NULL DEFAULT '',
      relative_path TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ok',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contracts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT 'receivable',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS worklogs (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      person_id TEXT NOT NULL DEFAULT 'U-ME',
      project_id TEXT NOT NULL DEFAULT '',
      item_id TEXT NOT NULL DEFAULT '',
      hours REAL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS report_snapshots (
      id TEXT PRIMARY KEY,
      period TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS milestones (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      target_date TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '未开始',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT '中',
      status TEXT NOT NULL DEFAULT '开放',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );
  `);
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
}

export function getDbRevision(db: DatabaseSync): number {
  return Number(getMeta(db, 'revision') || '0') || 0;
}

function stableJson(val: unknown): string {
  return JSON.stringify(val ?? null);
}

const COLLECTION_PREFIX_MAP: Record<string, { prefix: string; padWidth: number }> = {
  projects: { prefix: 'P', padWidth: 3 },
  people: { prefix: 'U', padWidth: 2 },
  workItems: { prefix: 'WI', padWidth: 3 },
  signals: { prefix: 'SIG', padWidth: 3 },
  meetings: { prefix: 'MTG', padWidth: 3 },
  files: { prefix: 'F', padWidth: 3 },
  contracts: { prefix: 'CT', padWidth: 3 },
  worklogs: { prefix: 'WL', padWidth: 3 },
  notes: { prefix: 'NOTE', padWidth: 3 },
  milestones: { prefix: 'MS', padWidth: 3 },
  risks: { prefix: 'RSK', padWidth: 3 },
};

const APPENDABLE_SUBARRAY_KEYS = new Set([
  'activities',
  'sources',
  'actions',
  'assignments',
  'candidates',
  'members',
  'clauses',
  'installments',
  'payments',
  'attachments',
  'mediaFiles',
  'notesHtml',
  'fileIds',
  'linkedItemIds',
]);

export interface MergeConflict {
  collection: string;
  id: string;
  field: string;
  cliValue: unknown;
  desktopValue: unknown;
}

function subItemKey(field: string, item: unknown): string {
  if (!item || typeof item !== 'object') return stableJson(item);
  const rec = item as Record<string, unknown>;
  if (field === 'activities' && typeof rec.worklogId === 'string' && rec.worklogId) {
    return `wl:${rec.worklogId}`;
  }
  if (typeof rec.id === 'string' && rec.id) return `id:${rec.id}`;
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
  return stableJson(item);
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

  const baseMap = new Map<string, unknown>();
  for (const x of baseArr) baseMap.set(subItemKey(field, x), x);
  const currMap = new Map<string, unknown>();
  for (const x of currArr) currMap.set(subItemKey(field, x), x);

  const merged: unknown[] = [];
  const seen = new Set<string>();

  // 1. Newly added by desktop
  const addedByDesktop = new Map<string, unknown>();
  for (const item of nextArr) {
    const k = subItemKey(field, item);
    if (!baseMap.has(k) && !seen.has(k)) {
      merged.push(item);
      seen.add(k);
      addedByDesktop.set(k, item);
    }
  }
  // 2. Newly added by CLI
  for (const item of currArr) {
    const k = subItemKey(field, item);
    if (!baseMap.has(k)) {
      if (!seen.has(k)) {
        merged.push(item);
        seen.add(k);
      } else if (addedByDesktop.has(k) && stableJson(addedByDesktop.get(k)) !== stableJson(item)) {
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
    const k = subItemKey(field, item);
    if (seen.has(k)) continue;
    if (currMap.has(k)) {
      const baseItem = baseMap.get(k);
      const currItem = currMap.get(k);
      const desktopModified = stableJson(item) !== stableJson(baseItem);
      const cliModified = stableJson(currItem) !== stableJson(baseItem);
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
    if (currItem && stableJson(currItem) !== stableJson(baseItem)) {
      merged.push(currItem);
      seen.add(k);
    }
  }
  return merged;
}

const DERIVED_CACHE_FIELDS: Record<string, Set<string>> = {
  projects: new Set(['usedDays']),
};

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
    const desktopChanged = stableJson(nextObj[k]) !== stableJson(baseObj[k]);
    const cliChanged = stableJson(currObj[k]) !== stableJson(baseObj[k]);
    if (APPENDABLE_SUBARRAY_KEYS.has(k) && desktopChanged && cliChanged) {
      merged[k] = mergeSubArray(collectionKey, recordId, k, baseObj[k], nextObj[k], currObj[k], conflicts);
    } else if (desktopChanged) {
      if (cliChanged && !derivedSet?.has(k) && stableJson(nextObj[k]) !== stableJson(currObj[k])) {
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
  const signalMap = remappedByCollection.get('signals') ?? new Map<string, string>();
  const noteMap = remappedByCollection.get('notes') ?? new Map<string, string>();
  const worklogMap = remappedByCollection.get('worklogs') ?? new Map<string, string>();
  const milestoneMap = remappedByCollection.get('milestones') ?? new Map<string, string>();
  const riskMap = remappedByCollection.get('risks') ?? new Map<string, string>();
  const allIdMap = new Map<string, string>([
    ...projMap,
    ...personMap,
    ...itemMap,
    ...meetingMap,
    ...fileMap,
    ...contractMap,
    ...signalMap,
    ...noteMap,
    ...worklogMap,
    ...milestoneMap,
    ...riskMap,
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
      if (contractMap.size > 0 && w.contractRef && typeof w.contractRef === 'object' && isNewOrFieldChanged('workItems', w, 'contractRef')) {
        const ref = w.contractRef as Record<string, unknown>;
        w.contractRef = { ...ref, contractId: remapIdValue(ref.contractId, contractMap) };
      }
      if (worklogMap.size > 0 && Array.isArray(w.activities) && isNewOrFieldChanged('workItems', w, 'activities')) {
        w.activities = (w.activities as Array<Record<string, unknown>>).map((a) => ({
          ...a,
          worklogId: remapIdValue(a.worklogId, worklogMap),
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
      if (personMap.size > 0 && isNewOrFieldChanged('worklogs', wl, 'personId')) {
        wl.personId = remapIdValue(wl.personId, personMap);
      }
      if (personMap.size > 0 && typeof wl.recorderId === 'string' && isNewOrFieldChanged('worklogs', wl, 'recorderId')) {
        wl.recorderId = remapIdValue(wl.recorderId, personMap);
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
      if (projMap.size > 0 && isNewOrFieldChanged('meetings', m, 'projectId')) {
        m.projectId = remapIdValue(m.projectId, projMap);
      }
      if (projMap.size > 0 && isNewOrFieldChanged('meetings', m, 'relatedProjectIds')) {
        m.relatedProjectIds = remapIdArray(m.relatedProjectIds, projMap);
      }
      if (personMap.size > 0 && isNewOrFieldChanged('meetings', m, 'attendees')) {
        m.attendees = remapIdArray(m.attendees, personMap);
      }
      if ((itemMap.size > 0 || personMap.size > 0) && Array.isArray(m.candidates) && isNewOrFieldChanged('meetings', m, 'candidates')) {
        m.candidates = (m.candidates as Array<Record<string, unknown>>).map((c) => ({
          ...c,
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

  for (const simpleKey of ['notes', 'signals']) {
    if (Array.isArray(nextClone[simpleKey])) {
      for (const rec of nextClone[simpleKey] as Array<Record<string, unknown>>) {
        if (projMap.size > 0 && isNewOrFieldChanged(simpleKey, rec, 'projectId')) {
          rec.projectId = remapIdValue(rec.projectId, projMap);
        }
        if (simpleKey === 'signals' && personMap.size > 0 && isNewOrFieldChanged('signals', rec, 'mentions')) {
          rec.mentions = remapIdArray(rec.mentions, personMap);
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
      const snapId = typeof snap.id === 'string' ? snap.id : '';
      if (snapId && baseSnapIds.has(snapId)) continue;
      if (Array.isArray(snap.entries)) {
        snap.entries = (snap.entries as Array<Record<string, unknown>>).map((e) => ({
          ...e,
          projectId: remapIdValue(e.projectId, projMap),
          itemId: remapIdValue(e.itemId, itemMap),
          personId: remapIdValue(e.personId, personMap),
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
  for (const curr of currList) {
    const id = typeof curr?.id === 'string' ? curr.id : '';
    if (!id || seen.has(id)) continue;
    if (!baseById.has(id)) {
      result.push(curr);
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

    const desktopChanged = stableJson(next) !== stableJson(base);
    if (!curr) {
      if (desktopChanged) result.push(next);
      continue;
    }

    const cliChanged = stableJson(curr) !== stableJson(base);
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
    if (curr && stableJson(curr) !== stableJson(base)) {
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
      if (curr && stableJson(next) !== stableJson(curr)) {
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
    if (colRemap.size > 0) {
      remappedByCollection.set(key, colRemap);
      if (outIdRemaps) {
        outIdRemaps[key] = Object.fromEntries(colRemap.entries());
      }
    }
  }

  // Pass 2: Rewrite foreign keys strictly inside Desktop's `nextClone` (CLI's `currData` is 100% untouched!)
  remapDesktopCloneReferences(nextClone, baseData, remappedByCollection);

  // Pass 3: Merge all collections cleanly
  const merged: Record<string, unknown> = { ...currData };
  for (const key of arrayKeys) {
    merged[key] = mergeEntityArray(key, baseData[key], nextClone[key], currData[key], conflicts);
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

  const hoursByProj = new Map<string, number>();
  const wlById = new Map<string, Record<string, unknown>>();
  for (const wl of mergedWorklogs) {
    if (typeof wl.id === 'string') wlById.set(wl.id, wl);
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
  merged.idSequences = seqMerged;
  return merged;
}

export function saveWorkspaceSafe(
  db: DatabaseSync,
  rawData: unknown,
  options?: { baseRevision?: number; baseSnapshot?: unknown }
): {
  revision: number;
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
    const currentRev = getDbRevision(db);
    const initialized = getMeta(db, 'initialized') === '1';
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
      if (currData) {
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
              return `${c.id}.${c.field}（CLI原值：${cliFull} ｜ 桌面端保留值：${deskFull}）`;
            })
            .join('；');
          notifs.unshift({
            id: `CONFLICT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            level: 'warn',
            timestamp: nowLocal,
            read: false,
            message: `检测到 ${conflicts.length} 处同字段并发冲突（已保留桌面端修改，CLI 原值留痕如下）：${detailText}`,
          });
          finalData.notifications = notifs.slice(0, 150);
        }
      }
    }

    writeWorkspaceTablesInTx(db, finalData);
    const nextRev = currentRev + 1;
    setMeta(db, 'revision', String(nextRev));
    db.exec('COMMIT');

    if (merged) {
      const fresh = readWorkspaceFromDb(db);
      return {
        revision: nextRev,
        merged: true,
        conflicts,
        ...(Object.keys(idRemaps).length > 0 ? { idRemaps } : {}),
        data: fresh ?? { ...finalData, revision: nextRev },
      };
    }
    return { revision: nextRev, merged: false, conflicts: [] };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore secondary ROLLBACK failure when transaction already ended
    }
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

function writeWorkspaceTablesInTx(db: DatabaseSync, data: Record<string, unknown>): void {
    const tables = [
      'projects',
      'people',
      'work_items',
      'signals',
      'meetings',
      'files',
      'contracts',
      'worklogs',
      'report_snapshots',
      'notifications',
      'notes',
      'milestones',
      'risks',
    ];
    for (const t of tables) {
      db.exec(`DELETE FROM ${t}`);
    }

    const insertProject = db.prepare(
      'INSERT INTO projects(id, code, name, archived, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.projects)) {
      data.projects.forEach((p, idx) => {
        const obj = p as Record<string, unknown>;
        insertProject.run(
          String(obj.id || `P-${idx + 1}`),
          String(obj.code || ''),
          String(obj.name || ''),
          obj.archived ? 1 : 0,
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertPerson = db.prepare('INSERT INTO people(id, name, sort_order, payload) VALUES(?, ?, ?, ?)');
    if (Array.isArray(data.people)) {
      data.people.forEach((p, idx) => {
        const obj = p as Record<string, unknown>;
        insertPerson.run(String(obj.id || `U-${idx + 1}`), String(obj.name || ''), idx, JSON.stringify(obj));
      });
    }

    const insertWorkItem = db.prepare(
      'INSERT INTO work_items(id, project_id, status, owner_id, last_moved_at, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.workItems)) {
      data.workItems.forEach((w, idx) => {
        const obj = w as Record<string, unknown>;
        insertWorkItem.run(
          String(obj.id || `WI-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.status || '未开始'),
          String(obj.ownerId || ''),
          String(obj.lastMovedAt || ''),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertSignal = db.prepare('INSERT INTO signals(id, project_id, sort_order, payload) VALUES(?, ?, ?, ?)');
    if (Array.isArray(data.signals)) {
      data.signals.forEach((s, idx) => {
        const obj = s as Record<string, unknown>;
        insertSignal.run(String(obj.id || `SIG-${idx + 1}`), String(obj.projectId || ''), idx, JSON.stringify(obj));
      });
    }

    const insertMeeting = db.prepare('INSERT INTO meetings(id, project_id, sort_order, payload) VALUES(?, ?, ?, ?)');
    if (Array.isArray(data.meetings)) {
      data.meetings.forEach((m, idx) => {
        const obj = m as Record<string, unknown>;
        insertMeeting.run(String(obj.id || `MTG-${idx + 1}`), String(obj.projectId || ''), idx, JSON.stringify(obj));
      });
    }

    const insertFile = db.prepare(
      'INSERT INTO files(id, project_id, folder, relative_path, status, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.files)) {
      data.files.forEach((f, idx) => {
        const obj = f as Record<string, unknown>;
        insertFile.run(
          String(obj.id || `F-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.folder || ''),
          String(obj.relativePath || ''),
          String(obj.status || 'ok'),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertContract = db.prepare(
      'INSERT INTO contracts(id, project_id, direction, sort_order, payload) VALUES(?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.contracts)) {
      data.contracts.forEach((c, idx) => {
        const obj = c as Record<string, unknown>;
        insertContract.run(
          String(obj.id || `CT-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.direction || 'receivable'),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertWorklog = db.prepare(
      'INSERT INTO worklogs(id, date, person_id, project_id, item_id, hours, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.worklogs)) {
      data.worklogs.forEach((wl, idx) => {
        const obj = wl as Record<string, unknown>;
        const hrs = obj.hours === null || obj.hours === undefined || obj.hours === '' ? null : Number(obj.hours);
        insertWorklog.run(
          String(obj.id || `WL-${idx + 1}`),
          String(obj.date || ''),
          String(obj.personId || 'U-ME'),
          String(obj.projectId || ''),
          String(obj.itemId || ''),
          Number.isFinite(hrs) ? hrs : null,
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertSnapshot = db.prepare(
      'INSERT INTO report_snapshots(id, period, sort_order, payload) VALUES(?, ?, ?, ?)'
    );
    if (Array.isArray(data.reportSnapshots)) {
      data.reportSnapshots.forEach((snap, idx) => {
        const obj = snap as Record<string, unknown>;
        insertSnapshot.run(String(obj.id || `SNAP-${idx + 1}`), String(obj.period || ''), idx, JSON.stringify(obj));
      });
    }

    const insertNotif = db.prepare(
      'INSERT INTO notifications(id, timestamp, read, sort_order, payload) VALUES(?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.notifications)) {
      data.notifications.slice(0, 200).forEach((n, idx) => {
        const obj = n as Record<string, unknown>;
        insertNotif.run(
          String(obj.id || `N-${idx + 1}`),
          String(obj.timestamp || ''),
          obj.read ? 1 : 0,
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertNote = db.prepare(
      'INSERT INTO notes(id, project_id, pinned, updated_at, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.notes)) {
      data.notes.forEach((nt, idx) => {
        const obj = nt as Record<string, unknown>;
        insertNote.run(
          String(obj.id || `NOTE-${idx + 1}`),
          String(obj.projectId || ''),
          obj.pinned ? 1 : 0,
          String(obj.updatedAt || ''),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertMilestone = db.prepare(
      'INSERT INTO milestones(id, project_id, target_date, status, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.milestones)) {
      data.milestones.forEach((ms, idx) => {
        const obj = ms as Record<string, unknown>;
        insertMilestone.run(
          String(obj.id || `MS-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.targetDate || ''),
          String(obj.status || '未开始'),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertRisk = db.prepare(
      'INSERT INTO risks(id, project_id, level, status, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.risks)) {
      data.risks.forEach((r, idx) => {
        const obj = r as Record<string, unknown>;
        insertRisk.run(
          String(obj.id || `RSK-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.level || '中'),
          String(obj.status || '开放'),
          idx,
          JSON.stringify(obj)
        );
      });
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
    setMeta(db, 'initialized', '1');
    setMeta(db, 'updated_at', new Date().toISOString());
    syncSequencesFromData(db, data);
}

export function readWorkspaceFromDb(db: DatabaseSync): Record<string, unknown> | null {
  if (getMeta(db, 'initialized') !== '1') {
    return null;
  }
  const readRows = (table: string): unknown[] =>
    (db.prepare(`SELECT payload FROM ${table} ORDER BY sort_order ASC`).all() as Array<{ payload: string }>).map((r) =>
      JSON.parse(r.payload)
    );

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

  const workItems = readRows('work_items').map((row) => {
    if (!row || typeof row !== 'object') return row;
    const item = row as Record<string, unknown>;
    return {
      ...item,
      relatedProjectIds: Array.isArray(item.relatedProjectIds) ? item.relatedProjectIds : [],
      sources: Array.isArray(item.sources) ? item.sources : [],
      actions: Array.isArray(item.actions) ? item.actions : [],
      activities: Array.isArray(item.activities) ? item.activities : [],
      fileIds: Array.isArray(item.fileIds) ? item.fileIds : [],
    };
  });

  return {
    projects: readRows('projects'),
    people: readRows('people'),
    workItems,
    signals: readRows('signals'),
    meetings: readRows('meetings'),
    files: readRows('files'),
    contracts: readRows('contracts'),
    worklogs: readRows('worklogs'),
    reportSnapshots: readRows('report_snapshots'),
    notifications: readRows('notifications'),
    notes: readRows('notes'),
    milestones: readRows('milestones'),
    risks: readRows('risks'),
    workspaceConfig,
    theme: uiState.theme === 'dark' ? 'dark' : 'light',
    tabs: Array.isArray(uiState.tabs) ? uiState.tabs : undefined,
    activeTabId: typeof uiState.activeTabId === 'string' ? uiState.activeTabId : undefined,
    hoursPerDay: typeof uiState.hoursPerDay === 'number' && uiState.hoursPerDay > 0 ? uiState.hoursPerDay : 8,
    idSequences: seqMap,
    revision: getDbRevision(db),
  };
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
  let real = resolved;
  try {
    if (fs.existsSync(resolved)) real = fs.realpathSync(resolved);
  } catch {
    // Fall back to lexical resolved path when realpath cannot be read
  }
  return process.platform === 'darwin' || process.platform === 'win32' ? real.toLowerCase() : real;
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

export function exportDatabaseBackup(db: DatabaseSync, targetFilePath: string): void {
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
  const tempTarget = path.join(targetDir, `.pmbook-backup-tmp-${process.pid}-${Date.now()}.db`);
  const escaped = tempTarget.replace(/'/g, "''");
  try {
    db.exec(`VACUUM INTO '${escaped}'`);
    fs.renameSync(tempTarget, resolvedTarget);
  } catch (err) {
    try {
      if (fs.existsSync(tempTarget)) fs.unlinkSync(tempTarget);
    } catch {
      // Best-effort temp backup file cleanup
    }
    throw err;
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
