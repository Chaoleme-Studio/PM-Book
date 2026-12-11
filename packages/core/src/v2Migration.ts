import type { Contract, MentionTodo, Person, WorkItem } from './types/pmbook.ts';

export function isStrictYmdStr(val: string | undefined | null): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.trim().slice(0, 10)));
}

function normalizeItem(raw: WorkItem): WorkItem {
  if (raw.type !== '需求' && raw.type !== '任务') throw new Error(`不支持的事项类型：${String(raw.type)}`);
  const parentId = raw.parentId ?? null;
  const dueDate = raw.dueDate ?? '';
  const contractId = raw.contractId ?? raw.contractRef?.contractId ?? '';
  const contractModuleId = raw.contractModuleId ?? '';
  const attributionMode =
    raw.attributionMode === 'inherit' || raw.attributionMode === 'unassigned' || raw.attributionMode === 'custom'
      ? raw.attributionMode
      : undefined;
  const contractScope = raw.contractScope === 'in' || raw.contractScope === 'out' ? raw.contractScope : undefined;
  const rest = { ...raw };
  delete rest.contractScope;
  delete rest.attributionMode;
  return {
    ...rest,
    parentId,
    dueDate,
    ...(attributionMode ? { attributionMode } : {}),
    contractId,
    contractModuleId,
    ...(contractScope ? { contractScope } : {}),
    riskFlag: Boolean(raw.riskFlag),
    contractRef: raw.contractRef ?? null,
    relatedProjectIds: Array.isArray(raw.relatedProjectIds) ? raw.relatedProjectIds : [],
    participantIds: Array.isArray(raw.participantIds) ? raw.participantIds : [],
    assignments: Array.isArray(raw.assignments) ? raw.assignments : [],
    linkedItemIds: Array.isArray(raw.linkedItemIds) ? raw.linkedItemIds : [],
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    actions: Array.isArray(raw.actions) ? raw.actions : [],
    activities: Array.isArray(raw.activities) ? raw.activities : [],
    fileIds: Array.isArray(raw.fileIds) ? raw.fileIds : [],
    recurringCompletions: Array.isArray(raw.recurringCompletions) ? raw.recurringCompletions : [],
  };
}

export function normalizeWorkItemV2(raw: WorkItem): WorkItem {
  return normalizeItem(raw);
}

export function normalizeCliWorkItemV2(raw: WorkItem): WorkItem {
  return normalizeItem(raw);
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

function extractMentions(text: string, people: Person[], cli: boolean): string[] {
  if (!text || !text.includes('@') || (cli && !Array.isArray(people)) || people.length === 0) return [];
  const candidates: Array<{ token: string; personId: string }> = [];
  for (const p of people) {
    const fullName = cli ? String(p.name || '').trim() : (p.name || '').trim();
    const firstPart = fullName.split(/\s+/)[0]?.replace(/[（(].*$/, '').trim() || '';
    const shortName = cli ? String(p.short || '').trim() : (p.short || '').trim();
    if (fullName) candidates.push({ token: fullName, personId: p.id });
    if (firstPart && firstPart !== fullName) candidates.push({ token: firstPart, personId: p.id });
    if (shortName && shortName.length >= 2 && shortName !== firstPart) candidates.push({ token: shortName, personId: p.id });
    if (p.id) candidates.push({ token: p.id, personId: p.id });
  }
  candidates.sort((a, b) => b.token.length - a.token.length);
  const found: string[] = [];
  const mentionRegex = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)(?:\(([^()\s]+)\))?/g;
  let match: RegExpExecArray | null = mentionRegex.exec(text);
  while (match !== null) {
    const segment = match[1];
    const suffix = match[2];
    const explicitId = suffix && (/^U-[\w.-]+$/.test(suffix) || people.some((person) => person.id === suffix)) ? suffix : '';
    const matches = explicitId
      ? candidates.filter((candidate) => candidate.personId === explicitId)
      : candidates.filter((candidate) => segment === candidate.token);
    const longest = matches[0]?.token.length ?? 0;
    const ids = [...new Set(matches.filter((candidate) => explicitId || candidate.token.length === longest).map((candidate) => candidate.personId))];
    if (ids.length === 1 && !found.includes(ids[0])) found.push(ids[0]);
    match = mentionRegex.exec(text);
  }
  return found;
}

export function extractMentionedPersonIds(text: string, people: Person[]): string[] {
  return extractMentions(text, people, false);
}

export function extractCliMentionedPersonIds(text: string, people: Person[]): string[] {
  return extractMentions(text, people, true);
}

export function syncItemMentionParticipants(item: WorkItem, people: Person[], todos: MentionTodo[]): boolean {
  if (item.mentionParticipantsMigrated) return false;
  const known = new Set(people.map((person) => person.id));
  const ids = new Set<string>();
  const text = [item.titleMentionText || item.title, item.summary].filter(Boolean).join('\n');
  for (const id of extractMentions(text, people, false)) ids.add(id);
  for (const activity of item.activities ?? []) {
    for (const id of extractMentions(activity.text || '', people, false)) ids.add(id);
    for (const id of activity.mentions ?? []) if (known.has(id)) ids.add(id);
  }
  for (const todo of todos) if (todo.targetItemId === item.id && known.has(todo.personId)) ids.add(todo.personId);
  if (!ids.size) return false;
  item.participantIds = [...new Set([...(item.participantIds ?? []), ...ids])];
  item.mentionParticipantsMigrated = true;
  return true;
}
