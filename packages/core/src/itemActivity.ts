import type { WorkItem, Worklog } from './types/pmbook.ts';

const STRICT_YMD = /^\d{4}-\d{2}-\d{2}$/;

export function isStrictYmd(val: unknown): val is string {
  return typeof val === 'string' && STRICT_YMD.test(val.trim());
}

export function isPlannedWorklog(wl: Pick<Worklog, 'entryType'> | undefined): boolean {
  return wl?.entryType === 'planned' || wl?.entryType === 'prefill';
}

/**
 * Computes the latest verifiable actual progress date for a WorkItem on or before `asOfDate`.
 * - Ignores future dates (> asOfDate) so future/planned worklogs never mask staleness.
 * - Ignores activities linked to worklogs tagged `planned` or `prefill`.
 * - Automatically recognizes a scheduled (non-planned) worklog once `asOfDate` reaches its date.
 */
export function getEffectiveLastMovedAt(
  item: Pick<
    WorkItem,
    'lastMovedAt' | 'nonWorklogMovedAt' | 'statusUpdatedAt' | 'completedAt' | 'activities' | 'assignments'
  >,
  asOfDate: string,
  worklogById?: ReadonlyMap<string, Pick<Worklog, 'entryType' | 'date'>>
): string {
  const cap = isStrictYmd(asOfDate) ? asOfDate.trim() : '';
  const stored = isStrictYmd(item.lastMovedAt) ? item.lastMovedAt.trim() : '';
  const candidates: string[] = [];
  const push = (val: unknown) => {
    if (!isStrictYmd(val)) return;
    const d = val.trim();
    if (!cap || d <= cap) candidates.push(d);
  };

  // Non-planned worklog activities that have reached asOfDate advance effective progress automatically (cross-day refresh)
  const matureWorklogDates: string[] = [];
  for (const act of item.activities ?? []) {
    if (!act?.worklogId) continue;
    if (worklogById && isPlannedWorklog(worklogById.get(act.worklogId))) continue;
    if (isStrictYmd(act.date)) {
      const d = act.date.trim();
      if (!cap || d <= cap) matureWorklogDates.push(d);
    }
  }

  // Case 1: stored lastMovedAt is empty (unknown) -> only mature non-planned worklogs can establish a move date
  if (!stored) {
    if (matureWorklogDates.length === 0) return '';
    matureWorklogDates.sort();
    return matureWorklogDates[matureWorklogDates.length - 1];
  }

  // Case 2: stored lastMovedAt is <= asOfDate -> trust stored (unless exclusively from a planned worklog) + mature worklogs
  if (!cap || stored <= cap) {
    const onlyFromPlanned =
      Boolean(worklogById) &&
      (item.activities ?? []).some((a) => {
        if (!a?.worklogId || !isStrictYmd(a.date) || a.date.trim() !== stored) return false;
        return isPlannedWorklog(worklogById!.get(a.worklogId));
      }) &&
      !matureWorklogDates.some((d) => d >= stored) &&
      (!isStrictYmd(item.nonWorklogMovedAt) || item.nonWorklogMovedAt.trim() < stored) &&
      (!isStrictYmd(item.statusUpdatedAt) || item.statusUpdatedAt.trim() < stored) &&
      (!isStrictYmd(item.completedAt) || item.completedAt.trim() < stored);

    if (!onlyFromPlanned) {
      candidates.push(stored, ...matureWorklogDates);
      candidates.sort();
      return candidates[candidates.length - 1];
    }
  }

  // Case 3: stored lastMovedAt is in the future (> asOfDate) or solely from a planned worklog -> derive from all verifiable facts <= asOfDate
  for (const act of item.activities ?? []) {
    if (!act) continue;
    if (act.worklogId && worklogById && isPlannedWorklog(worklogById.get(act.worklogId))) continue;
    push(act.date);
  }
  for (const asg of item.assignments ?? []) {
    push(asg?.updatedAt);
  }
  push(item.statusUpdatedAt);
  push(item.completedAt);
  push(item.nonWorklogMovedAt);

  if (candidates.length === 0) return '';
  candidates.sort();
  return candidates[candidates.length - 1];
}

export function diffYmdDays(fromYmd: string, toYmd: string): number | null {
  if (!isStrictYmd(fromYmd) || !isStrictYmd(toYmd)) return null;
  const [fy, fm, fd] = fromYmd.trim().split('-').map(Number);
  const [ty, tm, td] = toYmd.trim().split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.max(0, Math.round((toUtc - fromUtc) / 86_400_000));
}

export function getEffectiveStaleDays(
  item: Pick<
    WorkItem,
    'lastMovedAt' | 'nonWorklogMovedAt' | 'statusUpdatedAt' | 'completedAt' | 'activities' | 'assignments'
  >,
  asOfDate: string,
  worklogById?: ReadonlyMap<string, Pick<Worklog, 'entryType' | 'date'>>
): number | null {
  const effective = getEffectiveLastMovedAt(item, asOfDate, worklogById);
  if (!effective) return null;
  return diffYmdDays(effective, asOfDate);
}
