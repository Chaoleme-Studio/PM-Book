import type {
  CanonicalWorkItemType,
  Contract,
  MentionSourceKind,
  MentionTodo,
  Person,
  PersistedWorkspaceData,
  WorkItem,
  WorkItemStatus,
} from '@/types/pmbook';

export const V2_WORK_ITEM_TYPES: readonly CanonicalWorkItemType[] = ['需求', '任务'] as const;

export const V2_LIFECYCLE_FOLDERS: readonly string[] = [
  '00 需求对接',
  '01 采购流程及文件',
  '02 合同材料',
  '03 人员管理',
  '04 工作记录',
  '05 会议纪要',
] as const;

export type TodoTimeBucket = 'today' | 'this_week' | 'overdue' | 'unscheduled' | 'done' | 'terminated' | 'future';

export function isStrictYmdStr(val: string | undefined | null): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.trim().slice(0, 10)));
}

/**
 * Classifies an item's optional deadline into V2 todo management buckets.
 * Never rejects items without a dueDate; they enter `unscheduled` ('未安排时间').
 */
export function classifyTodoTimeBucket(
  dueDate: string | undefined,
  status: WorkItemStatus,
  today: string,
  weekStart: string,
  weekEnd: string
): TodoTimeBucket {
  if (status === '已完成') return 'done';
  if (status === '已终止') return 'terminated';
  if (!isStrictYmdStr(dueDate)) return 'unscheduled';
  const d = dueDate.trim().slice(0, 10);
  if (d < today) return 'overdue';
  if (d === today) return 'today';
  if (d >= weekStart && d <= weekEnd) return 'this_week';
  return 'future';
}

/**
 * Losslessly normalizes any V1 or V2 WorkItem into the canonical V2 model ('需求' | '任务').
 * Note: Leaves `contractScope` undefined when unset on child items so parent/module inheritance works accurately.
 */
export function normalizeWorkItemV2(raw: WorkItem): WorkItem {
  let canonicalType: CanonicalWorkItemType = raw.type === '需求' ? '需求' : '任务';
  let legacyType = raw.legacyType;
  let riskFlag = raw.riskFlag;

  if (raw.type === '专项') {
    canonicalType = '需求';
    legacyType = legacyType || '专项';
  } else if (raw.type === '问题' || raw.type === '风险') {
    canonicalType = '任务';
    legacyType = legacyType || raw.type;
    if (riskFlag === undefined) riskFlag = true;
  } else if (raw.type === '行动项') {
    canonicalType = '任务';
    legacyType = legacyType || '行动项';
  } else if (raw.type !== '需求' && raw.type !== '任务') {
    canonicalType = '任务';
    legacyType = legacyType || String(raw.type);
  }

  const dueDate =
    raw.dueDate !== undefined
      ? raw.dueDate
      : isStrictYmdStr(raw.endDate)
        ? raw.endDate.slice(0, 10)
        : isStrictYmdStr(raw.plannedAt)
          ? raw.plannedAt.slice(0, 10)
          : '';

  const parentId = raw.parentId ?? null;
  const contractId = raw.contractId ?? raw.contractRef?.contractId ?? '';
  const contractModuleId = raw.contractModuleId ?? '';
  const attributionMode =
    raw.attributionMode === 'inherit' || raw.attributionMode === 'unassigned' || raw.attributionMode === 'custom'
      ? raw.attributionMode
      : undefined;
  const contractScope =
    raw.contractScope === 'in' || raw.contractScope === 'out' ? raw.contractScope : undefined;
  const rest = { ...raw };
  delete rest.contractScope;
  delete rest.attributionMode;

  return {
    ...rest,
    type: canonicalType,
    ...(legacyType ? { legacyType } : {}),
    parentId,
    dueDate,
    ...(attributionMode ? { attributionMode } : {}),
    contractId,
    contractModuleId,
    ...(contractScope ? { contractScope } : {}),
    riskFlag: Boolean(riskFlag),
    relatedProjectIds: Array.isArray(raw.relatedProjectIds) ? raw.relatedProjectIds : [],
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    actions: Array.isArray(raw.actions) ? raw.actions : [],
    activities: Array.isArray(raw.activities) ? raw.activities : [],
    fileIds: Array.isArray(raw.fileIds) ? raw.fileIds : [],
  };
}

export function normalizeContractV2(raw: Contract): Contract {
  return {
    ...raw,
    modules: Array.isArray(raw.modules)
      ? raw.modules.map((m) => ({
          ...m,
          contractId: m.contractId || raw.id,
          parentId: m.parentId ?? null,
          code: String(m.code ?? '').trim(),
          ...(m.codeSource === 'explicit' || m.codeSource === 'auto' ? { codeSource: m.codeSource } : {}),
          name: String(m.name ?? '').trim(),
          scope: m.scope === 'out' ? 'out' : 'in',
        }))
      : [],
    clauses: Array.isArray(raw.clauses) ? raw.clauses : [],
    installments: Array.isArray(raw.installments) ? raw.installments : [],
  };
}

/**
 * Extracts all @mentioned Person IDs from free text (supports internal AND external/customer people).
 * Matches longest candidate tokens first so `@王翔` never falsely matches `@王`.
 */
export function extractMentionedPersonIds(text: string, people: Person[]): string[] {
  if (!text || !text.includes('@') || people.length === 0) return [];
  const candidates: Array<{ token: string; personId: string }> = [];
  for (const p of people) {
    const fullName = (p.name || '').trim();
    const firstPart = fullName.split(/\s+/)[0]?.replace(/[（(].*$/, '').trim() || '';
    const shortName = (p.short || '').trim();
    if (fullName) candidates.push({ token: fullName, personId: p.id });
    if (firstPart && firstPart !== fullName) candidates.push({ token: firstPart, personId: p.id });
    if (shortName && shortName.length >= 2 && shortName !== firstPart) {
      candidates.push({ token: shortName, personId: p.id });
    }
    if (p.id) candidates.push({ token: p.id, personId: p.id });
  }
  candidates.sort((a, b) => b.token.length - a.token.length);

  const found: string[] = [];
  const mentionRegex = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)(?:\(([^()\s]+)\))?/g;
  let m: RegExpExecArray | null = mentionRegex.exec(text);
  while (m !== null) {
    const seg = m[1];
    const suffix = m[2];
    const explicitId = suffix && (/^U-[\w.-]+$/.test(suffix) || people.some((person) => person.id === suffix)) ? suffix : '';
    const matches = explicitId
      ? candidates.filter((c) => c.personId === explicitId)
      : candidates.filter((c) => seg === c.token);
    const longest = matches[0]?.token.length ?? 0;
    const ids = [...new Set(matches.filter((c) => explicitId || c.token.length === longest).map((c) => c.personId))];
    // Ambiguous plain names cannot identify a person; selected mentions carry stable IDs.
    if (ids.length === 1 && !found.includes(ids[0])) found.push(ids[0]);
    m = mentionRegex.exec(text);
  }
  return found;
}

/**
 * Synchronizes personal MentionTodos for a single source (item_body, activity, or meeting)
 * without duplicating actual WorkItems, preserving `done` status, and properly clearing `dueDate` when emptied!
 */
export function upsertMentionTodosForSource(params: {
  existingTodos: MentionTodo[];
  personIds: string[];
  projectId: string;
  sourceKind: MentionSourceKind;
  sourceRefId: string;
  text: string;
  dueDate?: string;
  targetItemId?: string;
  activityId?: string;
  meetingId?: string;
  today: string;
  allocateTodoId: () => string;
}): MentionTodo[] {
  const {
    existingTodos,
    personIds,
    projectId,
    sourceKind,
    sourceRefId,
    text,
    dueDate,
    targetItemId,
    activityId,
    meetingId,
    today,
    allocateTodoId,
  } = params;

  const cleanDue = typeof dueDate === 'string' && dueDate.trim() ? dueDate.trim() : undefined;
  const targetPersonSet = new Set(personIds.filter(Boolean));
  const next: MentionTodo[] = [];
  const seenPersons = new Set<string>();

  for (const todo of existingTodos) {
    if (todo.sourceKind === sourceKind && todo.sourceRefId === sourceRefId) {
      if (targetPersonSet.has(todo.personId) && !seenPersons.has(todo.personId)) {
        seenPersons.add(todo.personId);
        const updated: MentionTodo = {
          ...todo,
          projectId,
          text: text.trim(),
          ...(targetItemId !== undefined ? { targetItemId: targetItemId || undefined } : {}),
        };
        if (dueDate !== undefined) {
          if (cleanDue) updated.dueDate = cleanDue;
          else delete updated.dueDate;
        }
        next.push(updated);
      } else if (todo.status === 'done') {
        const preserved: MentionTodo = { ...todo };
        if (dueDate !== undefined) {
          if (cleanDue) preserved.dueDate = cleanDue;
          else delete preserved.dueDate;
        }
        next.push(preserved);
      }
    } else {
      next.push(todo);
    }
  }

  for (const pid of personIds) {
    if (!pid || seenPersons.has(pid)) continue;
    seenPersons.add(pid);
    next.unshift({
      id: allocateTodoId(),
      personId: pid,
      projectId,
      sourceKind,
      sourceRefId,
      ...(targetItemId ? { targetItemId } : {}),
      ...(activityId ? { activityId } : {}),
      ...(meetingId ? { meetingId } : {}),
      text: text.trim(),
      ...(cleanDue ? { dueDate: cleanDue } : {}),
      status: 'pending',
      createdAt: today,
    });
  }

  return next;
}

/**
 * Backfill only unambiguous people on the item itself or explicitly linked
 * historical todos. The marker prevents resurrecting a manual removal later.
 */
export function migrateLegacyMentionParticipants(items: WorkItem[], people: Person[], todos: MentionTodo[]): boolean {
  const known = new Set(people.map((person) => person.id));
  let changed = false;
  for (const item of items) {
    if (item.mentionParticipantsMigrated) continue;
    const ids = new Set<string>();
    const text = [item.titleMentionText || item.title, item.summary].filter(Boolean).join('\n');
    for (const id of extractMentionedPersonIds(text, people)) ids.add(id);
    for (const activity of item.activities ?? []) {
      for (const id of extractMentionedPersonIds(activity.text || '', people)) ids.add(id);
      for (const id of activity.mentions ?? []) if (known.has(id)) ids.add(id);
    }
    for (const todo of todos) {
      if (todo.targetItemId === item.id && known.has(todo.personId)) ids.add(todo.personId);
    }
    if (!ids.size) continue;
    item.participantIds = [...new Set([...(item.participantIds ?? []), ...ids])];
    item.mentionParticipantsMigrated = true;
    changed = true;
  }
  return changed;
}

export function normalizeWorkspaceV2(data: Partial<PersistedWorkspaceData>): Partial<PersistedWorkspaceData> {
  const next: Partial<PersistedWorkspaceData> = { ...data };
  if (Array.isArray(data.workItems)) {
    next.workItems = data.workItems.map(normalizeWorkItemV2);
  }
  if (Array.isArray(data.contracts)) {
    next.contracts = data.contracts.map(normalizeContractV2);
  }
  if (!Array.isArray(data.mentionTodos)) {
    next.mentionTodos = [];
  }
  return next;
}
