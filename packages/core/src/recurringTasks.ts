import type { RecurringTaskRule } from './types/pmbook.ts';

const DAY_MS = 86_400_000;

function dateNumber(value: string): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** A series stopped before its first date is already ended; otherwise the end day remains inclusive. */
export function isRecurringTaskEnded(rule: RecurringTaskRule, asOf: string): boolean {
  return Boolean(rule?.until && dateNumber(rule.until) !== null && dateNumber(asOf) !== null &&
    (rule.until < asOf || (dateNumber(rule.startDate) !== null && rule.until < rule.startDate)));
}

/**
 * Return original occurrence dates in the inclusive window. Each month is
 * calculated from the original day, so January 31 -> February 28/29 -> March 31.
 * UTC date arithmetic avoids daylight-saving and local-time-zone shifts.
 */
export function getRecurringTaskOccurrences(rule: RecurringTaskRule, from: string, to: string): string[] {
  if (!rule || (rule.frequency !== 'weekly' && rule.frequency !== 'monthly')) return [];
  const start = dateNumber(rule.startDate);
  const first = dateNumber(from);
  const last = dateNumber(to);
  const end = rule.until ? dateNumber(rule.until) : last;
  if (start === null || first === null || last === null || end === null || first > last || end < start) return [];
  const upper = Math.min(last, end);
  if (upper < first || upper < start) return [];

  const dates: string[] = [];
  if (rule.frequency === 'weekly') {
    const interval = 7 * DAY_MS;
    const skip = Math.max(0, Math.ceil((first - start) / interval));
    for (let at = start + skip * interval; at <= upper; at += interval) {
      dates.push(new Date(at).toISOString().slice(0, 10));
    }
    return dates;
  }

  const origin = new Date(start);
  const firstDate = new Date(Math.max(start, first));
  const lastDate = new Date(upper);
  const firstMonth = firstDate.getUTCFullYear() * 12 + firstDate.getUTCMonth();
  const lastMonth = lastDate.getUTCFullYear() * 12 + lastDate.getUTCMonth();
  for (let serialMonth = firstMonth; serialMonth <= lastMonth; serialMonth += 1) {
    const year = Math.floor(serialMonth / 12);
    const month = serialMonth % 12 + 1;
    const day = Math.min(origin.getUTCDate(), daysInMonth(year, month));
    const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (date >= rule.startDate && date >= from && date <= to && (!rule.until || date <= rule.until)) dates.push(date);
  }
  return dates;
}
