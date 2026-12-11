import type { RiskItem, WorkItem, Worklog } from '@/types/pmbook';

export interface SummaryGroup {
  hours: number;
  itemCount: number;
  blocked: number;
  done: number;
  completedInRange: number;
  openRisks: number;
}

/** Group once for both project and person views, keeping related items distinct per group. */
export function buildSummaryGroups(
  logs: readonly Worklog[], items: readonly WorkItem[], risks: readonly RiskItem[],
  inRange: (date: string) => boolean
): { projects: Map<string, SummaryGroup>; people: Map<string, SummaryGroup>; categories: Map<string, number> } {
  const projects = new Map<string, SummaryGroup>();
  const people = new Map<string, SummaryGroup>();
  const categories = new Map<string, number>();
  function getGroup(groups: Map<string, SummaryGroup>, id: string): SummaryGroup {
    let group = groups.get(id);
    if (!group) {
      group = { hours: 0, itemCount: 0, blocked: 0, done: 0, completedInRange: 0, openRisks: 0 };
      groups.set(id, group);
    }
    return group;
  }
  for (const log of logs) {
    const hours = log.hours ?? 0;
    getGroup(projects, log.projectId || 'COMMON').hours += hours;
    getGroup(people, log.personId).hours += hours;
    if (hours > 0) {
      const category = log.workCategory?.trim() || '未分类';
      categories.set(category, (categories.get(category) ?? 0) + hours);
    }
  }
  for (const item of items) {
    const projectIds = new Set([item.projectId || 'COMMON', ...item.relatedProjectIds]);
    const personIds = new Set([item.ownerId, ...(item.participantIds ?? []),
      ...(item.assignments ?? []).map((assignment) => assignment.personId),
      ...item.actions.filter((action) => !action.done).map((action) => action.ownerId)]);
    const done = !item.recurrence && item.status === '已完成';
    const blocked = !item.recurrence && item.status === '已阻塞';
    const completedInRange = done && Boolean(item.completedAt) && inRange(item.completedAt!);
    for (const [groups, ids] of [[projects, projectIds], [people, personIds]] as const) {
      for (const id of ids) {
        const group = getGroup(groups, id);
        group.itemCount += 1;
        group.blocked += Number(blocked);
        group.done += Number(done);
        group.completedInRange += Number(completedInRange);
      }
    }
  }
  for (const risk of risks) {
    if (risk.status === '已关闭' || risk.status === '已缓解') continue;
    getGroup(projects, risk.projectId).openRisks += 1;
    getGroup(people, risk.ownerId).openRisks += 1;
  }

  return { projects, people, categories };
}

/** SQLite and JavaScript can sum floating-point values differently. */
export function matchingDatabaseHours(liveHours: number, databaseHours: number | undefined): number {
  return databaseHours === liveHours ? databaseHours : liveHours;
}

/** Accumulate the trend once instead of scanning all records for every point. */
export function buildTrendGroups(
  logs: readonly Worklog[], topIds: ReadonlySet<string>, perspective: 'project' | 'person',
  bucketForDate: (date: string) => string, validDate: (date: string) => boolean
): { keys: string[]; totals: Map<string, Map<string, number>> } {
  const keys = new Set<string>();
  const totals = new Map<string, Map<string, number>>();
  for (const log of logs) {
    const date = (log.date ?? '').slice(0, 10);
    if (!validDate(date)) continue;
    const key = bucketForDate(date);
    if (log.hours && log.hours > 0) keys.add(key);
    const id = perspective === 'project' ? log.projectId || 'COMMON' : log.personId;
    if (!topIds.has(id)) continue;
    let buckets = totals.get(id);
    if (!buckets) { buckets = new Map(); totals.set(id, buckets); }
    buckets.set(key, (buckets.get(key) ?? 0) + (log.hours ?? 0));
  }
  return { keys: [...keys].sort(), totals };
}
