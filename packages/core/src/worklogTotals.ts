import type { Worklog } from './types/pmbook.ts';
import { isPlannedWorklog } from './itemActivity.ts';

type ProjectWorklog = Pick<Worklog, 'projectId' | 'hours' | 'entryType'>;

/** Total actual, finite recorded hours in one project, before any rounding. */
export function sumActualProjectHours(worklogs: readonly ProjectWorklog[], projectId: string): number {
  let hours = 0;
  for (const worklog of worklogs) {
    if (worklog.projectId === projectId && !isPlannedWorklog(worklog) &&
        typeof worklog.hours === 'number' && Number.isFinite(worklog.hours)) {
      hours += worklog.hours;
    }
  }
  return hours;
}

/** Convert the aggregated hours only once to avoid per-record rounding drift. */
export function hoursToPersonDays(hours: number, hoursPerDay: number): number {
  const divisor = hoursPerDay > 0 ? hoursPerDay : 8;
  return Number((hours / divisor).toFixed(2));
}
