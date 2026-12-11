import type { PersistedWorkspaceData } from '@/types/pmbook';

export type IdRemapTable = Record<string, Record<string, string>>;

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

function remapStr(val: unknown, map: Record<string, string> | undefined): unknown {
  if (!map || typeof val !== 'string' || !val) return val;
  return map[val] ?? val;
}

function remapStrArr(arr: unknown, map: Record<string, string> | undefined): unknown {
  if (!map || !Array.isArray(arr)) return arr;
  return arr.map((v) => remapStr(v, map));
}

// A pre-existing broken reference may have the same ID as a concurrently
// created desktop record. Only references added after the common base can
// point at that new record; preserve the older occurrences as they were.
function remapAddedReferences(arr: unknown, map: Record<string, string> | undefined, baseline: unknown): unknown {
  if (!map || !Array.isArray(arr)) return arr;
  const counts = new Map<unknown, number>();
  if (Array.isArray(baseline)) for (const id of baseline) counts.set(id, (counts.get(id) ?? 0) + 1);
  return arr.map((id) => {
    const count = counts.get(id) ?? 0;
    if (count > 0) { counts.set(id, count - 1); return id; }
    return remapStr(id, map);
  });
}

function remapMentionMarkup(value: unknown, people: Record<string, string>): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/(@[^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)\(([^()\s]+)\)/g,
        (full, name: string, id: string) => people[id] ? `${name}(${people[id]})` : full)
      .replace(/(data-person-id=["'])([^"']+)(["'])/g,
        (full, prefix: string, id: string, suffix: string) => people[id] ? `${prefix}${people[id]}${suffix}` : full);
  }
  if (Array.isArray(value)) return value.map((entry) => remapMentionMarkup(entry, people));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, remapMentionMarkup(entry, people)]));
  }
  return value;
}

function applyRefRemapsToPayload(
  payload: Record<string, unknown>,
  remaps: IdRemapTable,
  onlyRecordIdsByCol?: Record<string, Set<string>>,
  baseNotes?: Map<string, Record<string, unknown>>
): void {
  const projMap = remaps.projects;
  const personMap = remaps.people;
  const itemMap = remaps.workItems;
  const meetingMap = remaps.meetings;
  const meetingCandidateMap = remaps.meetingCandidates;
  const meetingMediaMap = remaps.meetingMedia;
  const fileMap = remaps.files;
  const contractMap = remaps.contracts;
  const moduleMap = remaps.contractModules;
  const worklogMap = remaps.worklogs;
  const allMap: Record<string, string> = {};
  for (const colMap of Object.values(remaps)) {
    Object.assign(allMap, colMap);
  }
  if (Object.keys(allMap).length === 0) return;

  const shouldTouch = (col: string, rec: Record<string, unknown>): boolean => {
    if (!onlyRecordIdsByCol) return true;
    const set = onlyRecordIdsByCol[col];
    if (!set) return false;
    return typeof rec.id === 'string' && set.has(rec.id);
  };

  if (personMap) {
    const fields: Record<string, string[]> = {
      workItems: ['title', 'titleMentionText', 'summary', 'activities'], meetings: ['title', 'notesHtml', 'transcriptSnippet', 'candidates'],
      notes: ['contentHtml'], reportSnapshots: ['reportContentHtml'], risks: ['mitigation'], mentionTodos: ['text'], worklogs: ['note'], signals: ['raw'],
    };
    for (const [collection, names] of Object.entries(fields)) {
      if (!Array.isArray(payload[collection])) continue;
      for (const record of payload[collection] as Array<Record<string, unknown>>) {
        if (!shouldTouch(collection, record)) continue;
        for (const name of names) record[name] = remapMentionMarkup(record[name], personMap);
      }
    }
  }

  if (Array.isArray(payload.projects) && personMap) {
    for (const p of payload.projects as Array<Record<string, unknown>>) {
      if (!shouldTouch('projects', p)) continue;
      if (Array.isArray(p.members)) {
        p.members = (p.members as Array<Record<string, unknown>>).map((m) => ({
          ...m,
          personId: remapStr(m.personId, personMap),
        }));
      }
    }
  }

  if (Array.isArray(payload.workItems)) {
    for (const w of payload.workItems as Array<Record<string, unknown>>) {
      if (!shouldTouch('workItems', w)) continue;
      w.projectId = remapStr(w.projectId, projMap);
      w.relatedProjectIds = remapStrArr(w.relatedProjectIds, projMap);
      w.ownerId = remapStr(w.ownerId, personMap);
      w.participantIds = remapStrArr(w.participantIds, personMap);
      w.fileIds = remapStrArr(w.fileIds, fileMap);
      w.linkedItemIds = remapStrArr(w.linkedItemIds, itemMap);
      if (typeof w.parentId === 'string') {
        w.parentId = remapStr(w.parentId, itemMap);
      }
      if (typeof w.contractId === 'string') {
        w.contractId = remapStr(w.contractId, contractMap);
      }
      if (typeof w.contractModuleId === 'string') {
        w.contractModuleId = remapStr(w.contractModuleId, moduleMap);
      }
      if (Array.isArray(w.assignments) && personMap) {
        w.assignments = (w.assignments as Array<Record<string, unknown>>).map((a) => ({
          ...a,
          personId: remapStr(a.personId, personMap),
        }));
      }
      if (Array.isArray(w.actions) && personMap) {
        w.actions = (w.actions as Array<Record<string, unknown>>).map((act) => ({
          ...act,
          ownerId: remapStr(act.ownerId, personMap),
        }));
      }
      if (contractMap && w.contractRef && typeof w.contractRef === 'object') {
        const ref = w.contractRef as Record<string, unknown>;
        w.contractRef = { ...ref, contractId: remapStr(ref.contractId, contractMap) };
      }
      if (Array.isArray(w.activities) && (worklogMap || fileMap || personMap)) {
        w.activities = (w.activities as Array<Record<string, unknown>>).map((a) => ({
          ...a,
          worklogId: remapStr(a.worklogId, worklogMap),
          ...(Array.isArray(a.attachmentFileIds)
            ? { attachmentFileIds: remapStrArr(a.attachmentFileIds, fileMap) }
            : {}),
          ...(Array.isArray(a.mentions) ? { mentions: remapStrArr(a.mentions, personMap) } : {}),
        }));
      }
      if (Array.isArray(w.sources)) {
        w.sources = (w.sources as Array<Record<string, unknown>>).map((s) =>
          typeof s.refId === 'string' && s.refId ? { ...s, refId: remapStr(s.refId, allMap) } : s
        );
      }
    }
  }

  if (Array.isArray(payload.worklogs)) {
    for (const wl of payload.worklogs as Array<Record<string, unknown>>) {
      if (!shouldTouch('worklogs', wl)) continue;
      wl.projectId = remapStr(wl.projectId, projMap);
      wl.itemId = remapStr(wl.itemId, itemMap);
      if (typeof wl.meetingId === 'string') wl.meetingId = remapStr(wl.meetingId, meetingMap);
      wl.personId = remapStr(wl.personId, personMap);
      if (typeof wl.recorderId === 'string') {
        wl.recorderId = remapStr(wl.recorderId, personMap);
      }
      if (typeof wl.contractId === 'string') {
        wl.contractId = remapStr(wl.contractId, contractMap);
      }
      if (typeof wl.contractModuleId === 'string') {
        wl.contractModuleId = remapStr(wl.contractModuleId, moduleMap);
      }
    }
  }

  if (Array.isArray(payload.files)) {
    for (const f of payload.files as Array<Record<string, unknown>>) {
      if (!shouldTouch('files', f)) continue;
      f.projectId = remapStr(f.projectId, projMap);
      f.linkedItems = remapStrArr(f.linkedItems, itemMap);
    }
  }

  if (Array.isArray(payload.meetings)) {
    for (const m of payload.meetings as Array<Record<string, unknown>>) {
      if (!shouldTouch('meetings', m)) continue;
      if (typeof m.seriesId === 'string') m.seriesId = remapStr(m.seriesId, meetingMap);
      if (typeof m.id === 'string') {
        for (const [field, map] of [['candidates', meetingCandidateMap], ['mediaFiles', meetingMediaMap]] as const) {
          if (!map || !Array.isArray(m[field])) continue;
          for (const child of m[field] as Array<Record<string, unknown>>) {
            if (typeof child.id === 'string') child.id = map[`${m.id}|${child.id}`] ?? child.id;
          }
        }
      }
      m.projectId = remapStr(m.projectId, projMap);
      m.relatedProjectIds = remapStrArr(m.relatedProjectIds, projMap);
      m.attendees = remapStrArr(m.attendees, personMap);
      if (Array.isArray(m.candidates)) {
        m.candidates = (m.candidates as Array<Record<string, unknown>>).map((c) => ({
          ...c,
          ...(typeof c.projectId === 'string' ? { projectId: remapStr(c.projectId, projMap) } : {}),
          ...(typeof c.contractModuleId === 'string'
            ? { contractModuleId: remapStr(c.contractModuleId, moduleMap) }
            : {}),
          ownerId: remapStr(c.ownerId, personMap),
          targetItemId: remapStr(c.targetItemId, itemMap),
        }));
      }
    }
  }

  if (Array.isArray(payload.contracts)) {
    for (const c of payload.contracts as Array<Record<string, unknown>>) {
      if (!shouldTouch('contracts', c)) continue;
      c.projectId = remapStr(c.projectId, projMap);
      if (Array.isArray(c.clauses) && itemMap) {
        c.clauses = (c.clauses as Array<Record<string, unknown>>).map((cl) => ({
          ...cl,
          linkedItemIds: remapStrArr(cl.linkedItemIds, itemMap),
        }));
      }
      if (Array.isArray(c.teams) && personMap) {
        c.teams = (c.teams as Array<Record<string, unknown>>).map((t) => ({
          ...t,
          ...(typeof t.leadId === 'string' ? { leadId: remapStr(t.leadId, personMap) } : {}),
          memberIds: remapStrArr(t.memberIds, personMap),
        }));
      }
      if (Array.isArray(c.modules) && (contractMap || moduleMap)) {
        c.modules = (c.modules as Array<Record<string, unknown>>).map((mod) => ({
          ...mod,
          ...(typeof mod.contractId === 'string' ? { contractId: remapStr(mod.contractId, contractMap) } : {}),
          ...(typeof mod.parentId === 'string' ? { parentId: remapStr(mod.parentId, moduleMap) } : {}),
        }));
      }
    }
  }

  if (Array.isArray(payload.milestones)) {
    for (const ms of payload.milestones as Array<Record<string, unknown>>) {
      if (!shouldTouch('milestones', ms)) continue;
      ms.projectId = remapStr(ms.projectId, projMap);
      ms.ownerId = remapStr(ms.ownerId, personMap);
      ms.contractId = remapStr(ms.contractId, contractMap);
      ms.contractModuleId = remapStr(ms.contractModuleId, moduleMap);
      ms.fileIds = remapStrArr(ms.fileIds, fileMap);
    }
  }

  if (Array.isArray(payload.risks)) {
    for (const r of payload.risks as Array<Record<string, unknown>>) {
      if (!shouldTouch('risks', r)) continue;
      r.projectId = remapStr(r.projectId, projMap);
      r.linkedItemId = remapStr(r.linkedItemId, itemMap);
      r.ownerId = remapStr(r.ownerId, personMap);
    }
  }

  if (Array.isArray(payload.notes)) {
    for (const n of payload.notes as Array<Record<string, unknown>>) {
      if (!shouldTouch('notes', n)) continue;
      n.projectId = remapStr(n.projectId, projMap);
      const base = typeof n.id === 'string' ? baseNotes?.get(n.id) : undefined;
      n.linkedMeetingIds = remapAddedReferences(n.linkedMeetingIds, meetingMap, base?.linkedMeetingIds);
      n.linkedItemIds = remapAddedReferences(n.linkedItemIds, itemMap, base?.linkedItemIds);
    }
  }

  if (Array.isArray(payload.signals)) {
    for (const s of payload.signals as Array<Record<string, unknown>>) {
      if (!shouldTouch('signals', s)) continue;
      s.projectId = remapStr(s.projectId, projMap);
      s.mentions = remapStrArr(s.mentions, personMap);
    }
  }

  if (Array.isArray(payload.mentionTodos)) {
    for (const mt of payload.mentionTodos as Array<Record<string, unknown>>) {
      if (!shouldTouch('mentionTodos', mt)) continue;
      mt.personId = remapStr(mt.personId, personMap);
      mt.projectId = remapStr(mt.projectId, projMap);
      if (typeof mt.targetItemId === 'string') {
        mt.targetItemId = remapStr(mt.targetItemId, itemMap);
      }
      if (typeof mt.meetingId === 'string') {
        mt.meetingId = remapStr(mt.meetingId, meetingMap);
      }
      if (meetingCandidateMap && mt.sourceKind === 'meeting' && typeof mt.meetingId === 'string' && typeof mt.sourceRefId === 'string') {
        const prefix = mt.sourceRefId.startsWith('cand:') ? 'cand:' : '';
        const candidateId = prefix ? mt.sourceRefId.slice(prefix.length) : mt.sourceRefId;
        const remapped = meetingCandidateMap[`${mt.meetingId}|${candidateId}`];
        if (remapped) mt.sourceRefId = `${prefix}${remapped}`;
      }
      if (typeof mt.sourceRefId === 'string') {
        if (mt.sourceKind === 'item_body') {
          mt.sourceRefId = remapStr(mt.sourceRefId, itemMap);
        } else if (mt.sourceKind === 'meeting') {
          mt.sourceRefId = remapStr(mt.sourceRefId, meetingMap);
        } else if (mt.sourceKind === 'note') {
          mt.sourceRefId = remapStr(mt.sourceRefId, remaps.notes);
        } else if (mt.sourceKind === 'risk') {
          mt.sourceRefId = remapStr(mt.sourceRefId, remaps.risks);
        }
      }
    }
  }
}

/** Only reports created after the common base can refer to the new desktop IDs. */
function remapNewReportSnapshots(
  payload: Record<string, unknown>,
  remaps: IdRemapTable,
  existingSnapshotIds: Set<string>
): void {
  if (!Array.isArray(payload.reportSnapshots)) return;
  const allIds = Object.assign({}, ...Object.values(remaps)) as Record<string, string>;
  const ids = Object.keys(allIds).sort((a, b) => b.length - a.length);
  if (!ids.length) return;
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_-])(?:${ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z0-9_-])`
  );
  for (const snapshot of payload.reportSnapshots as Array<Record<string, unknown>>) {
    snapshot.reportProjectId = remapStr(snapshot.reportProjectId, remaps.projects);
    if (typeof snapshot.id !== 'string' || existingSnapshotIds.has(snapshot.id)) continue;
    if (Array.isArray(snapshot.entries)) {
      for (const entry of snapshot.entries as Array<Record<string, unknown>>) {
        entry.projectId = remapStr(entry.projectId, remaps.projects);
        entry.itemId = remapStr(entry.itemId, remaps.workItems);
        entry.personId = remapStr(entry.personId, remaps.people);
        entry.worklogId = remapStr(entry.worklogId, remaps.worklogs);
        entry.meetingId = remapStr(entry.meetingId, remaps.meetings);
      }
    }
    if (snapshot.referenceIds && typeof snapshot.referenceIds === 'object') {
      const refs = snapshot.referenceIds as Record<string, unknown>;
      const remapList = (list: unknown, map?: Record<string, string>) =>
        Array.isArray(list)
          ? [...new Set(list.map((v) => remapStr(v, map)).filter((v): v is string => typeof v === 'string' && Boolean(v)))]
          : undefined;
      snapshot.referenceIds = {
        projectIds: remapList(refs.projectIds, remaps.projects) ?? [],
        personIds: remapList(refs.personIds, remaps.people) ?? [],
        itemIds: remapList(refs.itemIds, remaps.workItems) ?? [],
        ...(Array.isArray(refs.milestoneIds) ? { milestoneIds: remapList(refs.milestoneIds, remaps.milestones) } : {}),
        ...(Array.isArray(refs.riskIds) ? { riskIds: remapList(refs.riskIds, remaps.risks) } : {}),
      };
    }
    if (['markdown', 'summary'].some((field) => typeof snapshot[field] === 'string' && pattern.test(snapshot[field] as string))) {
      snapshot.referenceRemapWarning = true;
    }
  }
}

function allocateFreshLocalId(
  col: string,
  usedIds: Set<string>,
  sequences: Record<string, number>
): string {
  const meta = COLLECTION_PREFIX_MAP[col];
  if (!meta) {
    let fallback = `${col.toUpperCase()}-${Date.now().toString(36)}`;
    let i = 1;
    while (usedIds.has(fallback)) fallback = `${col.toUpperCase()}-${Date.now().toString(36)}-${i++}`;
    usedIds.add(fallback);
    return fallback;
  }
  const re = new RegExp(`^${meta.prefix}-(\\d+)$`);
  let maxNum = Number(sequences[meta.prefix] ?? 0);
  for (const id of usedIds) {
    const m = re.exec(id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  let nextNum = maxNum + 1;
  let candidate = `${meta.prefix}-${String(nextNum).padStart(meta.padWidth, '0')}`;
  while (usedIds.has(candidate)) {
    nextNum += 1;
    candidate = `${meta.prefix}-${String(nextNum).padStart(meta.padWidth, '0')}`;
  }
  sequences[meta.prefix] = nextNum;
  usedIds.add(candidate);
  return candidate;
}

/**
 * When local mutations occur while an earlier saveWorkspace IPC call is in-flight
 * and that earlier save merged with external CLI writes (potentially remapping colliding IDs),
 * rebase both `sentPayload` (the new base snapshot for Save 2) and `livePayload` (current Pinia state)
 * so Save 2's SQLite 3-way merge cleanly preserves ALL post-send local mutations and ALL CLI writes.
 */
export function rebaseInFlightAfterMerge(
  sentPayload: PersistedWorkspaceData,
  livePayload: PersistedWorkspaceData,
  idRemaps: IdRemapTable | undefined,
  mergedServerData: Partial<PersistedWorkspaceData> | undefined,
  preSendBaseSnapshot?: Partial<PersistedWorkspaceData> | null
): {
  rebasedSent: PersistedWorkspaceData;
  rebasedLive: PersistedWorkspaceData;
  liveChanged: boolean;
  uiIdRemaps: IdRemapTable;
} {
  const hasRemaps = Boolean(
    idRemaps && Object.values(idRemaps).some((m) => m && Object.keys(m).length > 0)
  );
  if (!hasRemaps || !idRemaps) {
    return {
      rebasedSent: sentPayload,
      rebasedLive: livePayload,
      liveChanged: false,
      uiIdRemaps: {},
    };
  }

  const rebasedSent = JSON.parse(JSON.stringify(sentPayload)) as Record<string, unknown>;
  const rebasedLive = JSON.parse(JSON.stringify(livePayload)) as Record<string, unknown>;
  const serverRec = (mergedServerData ?? {}) as Record<string, unknown>;
  const baseNotes = new Map((preSendBaseSnapshot?.notes ?? []).map((note) => [note.id, note as unknown as Record<string, unknown>]));
  const existingSnapshotIds = new Set(
    (preSendBaseSnapshot?.reportSnapshots ?? sentPayload.reportSnapshots ?? []).map((snapshot) => snapshot.id)
  );
  const mergedSeq: Record<string, number> = {
    ...((serverRec.idSequences as Record<string, number> | undefined) ?? {}),
    ...((rebasedLive.idSequences as Record<string, number> | undefined) ?? {}),
  };

  // Step 1: Identify post-send local records whose ID collides with any remapped target ID or server ID
  const postSendRemaps: IdRemapTable = {};
  const postSendNewIdsByCol: Record<string, Set<string>> = {};

  for (const [col, colMap] of Object.entries(idRemaps)) {
    if (!colMap || Object.keys(colMap).length === 0) continue;
    if (col === 'contractModules') {
      const extractMods = (contractsVal: unknown): Array<Record<string, unknown>> =>
        (Array.isArray(contractsVal) ? (contractsVal as Array<Record<string, unknown>>) : []).flatMap((c) =>
          Array.isArray(c.modules) ? (c.modules as Array<Record<string, unknown>>) : []
        );
      const sentMods = extractMods(rebasedSent.contracts);
      const liveMods = extractMods(rebasedLive.contracts);
      const serverMods = extractMods(serverRec.contracts);

      const sentIdSet = new Set(sentMods.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean));
      const occupiedIds = new Set<string>([
        ...Object.values(colMap),
        ...serverMods.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean),
      ]);
      const allUsedIds = new Set<string>([
        ...occupiedIds,
        ...sentIdSet,
        ...liveMods.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean),
      ]);

      const newPostIds = new Set<string>();
      for (const rec of liveMods) {
        const id = typeof rec.id === 'string' ? rec.id : '';
        if (!id || sentIdSet.has(id)) continue;
        if (occupiedIds.has(id)) {
          const fresh = allocateFreshLocalId('contractModules', allUsedIds, mergedSeq);
          if (!postSendRemaps.contractModules) postSendRemaps.contractModules = {};
          postSendRemaps.contractModules[id] = fresh;
          rec.id = fresh;
          newPostIds.add(fresh);
        } else {
          newPostIds.add(id);
        }
      }
      postSendNewIdsByCol.contractModules = newPostIds;
      continue;
    }
    const sentList = Array.isArray(rebasedSent[col]) ? (rebasedSent[col] as Array<Record<string, unknown>>) : [];
    const liveList = Array.isArray(rebasedLive[col]) ? (rebasedLive[col] as Array<Record<string, unknown>>) : [];
    const serverList = Array.isArray(serverRec[col]) ? (serverRec[col] as Array<Record<string, unknown>>) : [];

    const sentIdSet = new Set(sentList.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean));
    const occupiedIds = new Set<string>([
      ...Object.values(colMap),
      ...serverList.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean),
    ]);
    const allUsedIds = new Set<string>([
      ...occupiedIds,
      ...sentIdSet,
      ...liveList.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean),
    ]);

    const newPostIds = new Set<string>();
    for (const rec of liveList) {
      const id = typeof rec.id === 'string' ? rec.id : '';
      if (!id || sentIdSet.has(id)) continue;
      if (col === 'meetings' && typeof rec.seriesId === 'string' && typeof rec.occurrenceDate === 'string' &&
          id === `${rec.seriesId}@${rec.occurrenceDate}` && colMap[rec.seriesId]) {
        const shifted = `${colMap[rec.seriesId]}@${rec.occurrenceDate}`;
        if (!postSendRemaps.meetings) postSendRemaps.meetings = {};
        postSendRemaps.meetings[id] = shifted;
        rec.id = shifted;
        newPostIds.add(shifted);
        continue;
      }
      if (occupiedIds.has(id)) {
        const fresh = allocateFreshLocalId(col, allUsedIds, mergedSeq);
        if (!postSendRemaps[col]) postSendRemaps[col] = {};
        postSendRemaps[col][id] = fresh;
        rec.id = fresh;
        newPostIds.add(fresh);
      } else {
        newPostIds.add(id);
      }
    }
    postSendNewIdsByCol[col] = newPostIds;
  }

  // Rewrite references pointing to shifted post-send records inside live payload
  if (Object.keys(postSendRemaps).length > 0) {
    applyRefRemapsToPayload(rebasedLive, postSendRemaps, undefined, baseNotes);
    remapNewReportSnapshots(rebasedLive, postSendRemaps, existingSnapshotIds);
  }

  // Step 2: Apply Save 1's idRemaps to sentPayload AND to matching pre-existing records/refs in livePayload
  for (const [col, colMap] of Object.entries(idRemaps)) {
    if (!colMap || Object.keys(colMap).length === 0) continue;
    if (col === 'contractModules') {
      const postNewSet = postSendNewIdsByCol.contractModules ?? new Set<string>();
      for (const ct of (Array.isArray(rebasedSent.contracts) ? rebasedSent.contracts : []) as Array<Record<string, unknown>>) {
        for (const mod of (Array.isArray(ct.modules) ? ct.modules : []) as Array<Record<string, unknown>>) {
          if (typeof mod.id === 'string' && colMap[mod.id]) mod.id = colMap[mod.id];
        }
      }
      for (const ct of (Array.isArray(rebasedLive.contracts) ? rebasedLive.contracts : []) as Array<Record<string, unknown>>) {
        for (const mod of (Array.isArray(ct.modules) ? ct.modules : []) as Array<Record<string, unknown>>) {
          if (typeof mod.id === 'string' && !postNewSet.has(mod.id) && colMap[mod.id]) mod.id = colMap[mod.id];
        }
      }
      continue;
    }
    const sentList = Array.isArray(rebasedSent[col]) ? (rebasedSent[col] as Array<Record<string, unknown>>) : [];
    const liveList = Array.isArray(rebasedLive[col]) ? (rebasedLive[col] as Array<Record<string, unknown>>) : [];
    const postNewSet = postSendNewIdsByCol[col] ?? new Set<string>();

    for (const rec of sentList) {
      if (typeof rec.id === 'string' && colMap[rec.id]) {
        rec.id = colMap[rec.id];
      }
    }
    for (const rec of liveList) {
      if (typeof rec.id === 'string' && !postNewSet.has(rec.id) && colMap[rec.id]) {
        rec.id = colMap[rec.id];
      }
    }
  }

  applyRefRemapsToPayload(rebasedSent, idRemaps, undefined, baseNotes);
  applyRefRemapsToPayload(rebasedLive, idRemaps, undefined, baseNotes);
  remapNewReportSnapshots(rebasedSent, idRemaps, existingSnapshotIds);
  remapNewReportSnapshots(rebasedLive, idRemaps, existingSnapshotIds);
  rebasedLive.idSequences = mergedSeq;
  rebasedSent.idSequences = { ...mergedSeq };

  // Build effective UI ID remaps for currently open Inspector / selections:
  // If an ID was a post-send record that got shifted (e.g. B: WI-002 -> WI-003), that takes precedence
  // over pre-send remaps (e.g. A: WI-001 -> WI-002), since UI selection refers to the live record!
  const uiIdRemaps: IdRemapTable = {};
  for (const [col, colMap] of Object.entries(idRemaps)) {
    if (colMap && Object.keys(colMap).length > 0) {
      uiIdRemaps[col] = { ...colMap };
    }
  }
  for (const [col, postMap] of Object.entries(postSendRemaps)) {
    if (postMap && Object.keys(postMap).length > 0) {
      uiIdRemaps[col] = { ...(uiIdRemaps[col] ?? {}), ...postMap };
    }
  }

  return {
    rebasedSent: rebasedSent as unknown as PersistedWorkspaceData,
    rebasedLive: rebasedLive as unknown as PersistedWorkspaceData,
    liveChanged: true,
    uiIdRemaps,
  };
}
