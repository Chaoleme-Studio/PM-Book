import type { HolidayRule, Meeting, MeetingHolidayPolicy, Worklog } from './types/pmbook.ts';

export interface MeetingOccurrence {
  /** The original date is stable even when an occurrence is moved. */
  key: string;
  date: string;
  /** Present only for calendar display; cancelled occurrences are not valid worklog targets. */
  cancelled?: boolean;
  /** Original scheduled date when automatically shifted away from a holiday. */
  adjustedFrom?: string;
}

export const MEETING_HOLIDAY_POLICY_LABELS: Record<MeetingHolidayPolicy, string> = {
  none: '不调整（按原周期日期）',
  next_workday: '遇节假日顺延至下一工作日',
  prev_workday: '遇节假日提前至上一工作日',
  skip: '遇节假日跳过本次',
};

const MAX_HOLIDAY_SHIFT_DAYS = 30;

function isWorkday(dateYmd: string, holidays?: Readonly<Record<string, HolidayRule>>): boolean {
  const rule = holidays?.[dateYmd];
  if (rule?.type === 'holiday') return false;
  if (rule?.type === 'workday') return true;
  const ms = dateNumber(dateYmd);
  if (ms === null) return false;
  const day = new Date(ms).getUTCDay();
  return day !== 0 && day !== 6;
}

/**
 * Recommends a sensible holiday adjustment policy from the series anchor weekday:
 * Friday meetings default to moving earlier (Thursday) so they stay in the same week;
 * Monday–Thursday meetings default to moving to the next workday.
 */
export function suggestedMeetingHolidayPolicy(
  dateYmd: string,
  frequency?: 'daily' | 'weekly' | 'monthly'
): MeetingHolidayPolicy {
  const ms = dateNumber(String(dateYmd || '').slice(0, 10));
  if (ms === null) return 'none';
  if (frequency === 'daily') return 'next_workday';
  const day = new Date(ms).getUTCDay();
  if (day === 5) return 'prev_workday';
  if (day >= 1 && day <= 4) return 'next_workday';
  return 'none';
}

function shiftDateForHoliday(
  dateYmd: string,
  policy: MeetingHolidayPolicy | undefined,
  holidays?: Readonly<Record<string, HolidayRule>>
): { date: string; skip: boolean; adjustedFrom?: string } {
  if (!policy || policy === 'none' || !holidays || holidays[dateYmd]?.type !== 'holiday') {
    return { date: dateYmd, skip: false };
  }
  if (policy === 'skip') {
    return { date: dateYmd, skip: true };
  }
  const baseMs = dateNumber(dateYmd);
  if (baseMs === null) return { date: dateYmd, skip: false };
  const dir = policy === 'prev_workday' ? -1 : 1;
  const dayMs = 86_400_000;
  for (let step = 1; step <= MAX_HOLIDAY_SHIFT_DAYS; step += 1) {
    const candidate = dateString(baseMs + dir * step * dayMs);
    if (isWorkday(candidate, holidays)) {
      return { date: candidate, skip: false, adjustedFrom: dateYmd };
    }
  }
  return { date: dateYmd, skip: false };
}

function dateNumber(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

export function isValidCalendarDate(value: string): boolean {
  return dateNumber(value) !== null;
}

/** Resolve a series' original occurrence key to its currently displayed date. */
export function meetingWorklogDate(
  meeting: Meeting,
  occurrenceDate: string | undefined,
  meetings: readonly Meeting[],
  holidays?: Readonly<Record<string, HolidayRule>>
): string | undefined {
  if (meeting.recurrence && !occurrenceDate) return undefined;
  // A former series can be changed to a single meeting; its start date does
  // not identify the dates of its historical occurrences.
  if (!meeting.recurrence && !meeting.seriesId && occurrenceDate) return undefined;
  if (meeting.recurrence && occurrenceDate) {
    const instance = meetings.find((entry) => entry.seriesId === meeting.id && entry.occurrenceDate === occurrenceDate);
    const instanceDate = String(instance?.date || '').slice(0, 10);
    if (instanceDate && isValidCalendarDate(instanceDate)) return instanceDate;
    const exception = meeting.recurrence.exceptions?.[occurrenceDate];
    if (exception === null) return undefined;
    if (exception) return isValidCalendarDate(exception) ? exception : undefined;
    const shifted = shiftDateForHoliday(occurrenceDate, meeting.recurrence.holidayPolicy, holidays);
    if (shifted.skip) return undefined;
    return isValidCalendarDate(shifted.date) ? shifted.date : undefined;
  }
  const date = String(meeting.date || '').slice(0, 10);
  return isValidCalendarDate(date) ? date : undefined;
}

export function resolveMeetingWorklog(
  log: Pick<Worklog, 'meetingId' | 'meetingTitle' | 'meetingOccurrenceDate' | 'meetingActualDate'>,
  meetings: readonly Meeting[],
  holidays?: Readonly<Record<string, HolidayRule>>
): { title: string; date?: string; dateLabel: string; target?: Meeting } {
  const meeting = meetings.find((entry) => entry.id === log.meetingId);
  const instance = log.meetingId && log.meetingOccurrenceDate
    ? meetings.find((entry) => entry.seriesId === log.meetingId && entry.occurrenceDate === log.meetingOccurrenceDate)
    : undefined;
  const date = (instance ? meetingWorklogDate(instance, log.meetingOccurrenceDate, meetings, holidays) :
    meeting ? meetingWorklogDate(meeting, log.meetingOccurrenceDate, meetings, holidays) : undefined) ||
    (log.meetingActualDate && isValidCalendarDate(log.meetingActualDate) ? log.meetingActualDate : undefined);
  const original = log.meetingOccurrenceDate && isValidCalendarDate(log.meetingOccurrenceDate) ? log.meetingOccurrenceDate : undefined;
  return {
    title: instance?.title || meeting?.title || log.meetingTitle || log.meetingId || '历史会议',
    date: date || original,
    dateLabel: date ? '场次' : original ? '原场次' : '场次日期未知',
    target: instance || meeting,
  };
}

function dateString(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

/** Expand only the requested window; calendar dates use UTC arithmetic to avoid DST shifts. */
function expandMeetingOccurrences(
  meeting: Meeting,
  from: string,
  to: string,
  includeCancelled: boolean,
  holidays?: Readonly<Record<string, HolidayRule>>
): MeetingOccurrence[] {
  const start = String(meeting.date || '').slice(0, 10);
  const startMs = dateNumber(start);
  const fromMs = dateNumber(from);
  const toMs = dateNumber(to);
  if (startMs === null || fromMs === null || toMs === null || fromMs > toMs) return [];
  const rule = meeting.recurrence;
  if (!rule) return start >= from && start <= to ? [{ key: start, date: start }] : [];
  const until = rule.until && dateNumber(rule.until) !== null ? rule.until : '9999-12-31';
  const originalDates = new Set<string>();
  const dayMs = 86_400_000;
  // Widen scan window when holiday shifting is enabled so shifts across month/year
  // boundaries (e.g. Friday 2027-01-01 moving earlier to Thursday 2026-12-31) remain visible.
  const scanPadMs = rule.holidayPolicy && rule.holidayPolicy !== 'none' ? MAX_HOLIDAY_SHIFT_DAYS * dayMs : 0;
  const scanFromMs = fromMs - scanPadMs;
  const scanToMs = toMs + scanPadMs;
  const scanFrom = dateString(scanFromMs);
  const scanTo = dateString(scanToMs);
  if (rule.frequency === 'daily' || rule.frequency === 'weekly') {
    const step = rule.frequency === 'daily' ? 1 : 7;
    const skip = Math.max(0, Math.ceil((scanFromMs - startMs) / (dayMs * step)));
    for (let at = startMs + skip * dayMs * step; at <= scanToMs && dateString(at) <= until; at += dayMs * step) {
      originalDates.add(dateString(at));
    }
  } else if (rule.frequency === 'monthly') {
    const origin = new Date(startMs);
    const first = new Date(scanFromMs);
    const last = new Date(scanToMs);
    const originMonth = origin.getUTCFullYear() * 12 + origin.getUTCMonth();
    const fromMonth = first.getUTCFullYear() * 12 + first.getUTCMonth();
    const toMonth = last.getUTCFullYear() * 12 + last.getUTCMonth();
    for (let month = Math.max(originMonth, fromMonth); month <= toMonth; month += 1) {
      const year = Math.floor(month / 12);
      const index = month % 12;
      const day = Math.min(origin.getUTCDate(), new Date(Date.UTC(year, index + 1, 0)).getUTCDate());
      const value = dateString(Date.UTC(year, index, day));
      if (value >= start && value <= until) originalDates.add(value);
    }
  }
  // Moved occurrences may originate outside the requested window.
  for (const [key, moved] of Object.entries(rule.exceptions ?? {})) {
    const keyMs = dateNumber(key);
    if (!moved || moved < scanFrom || moved > scanTo || dateNumber(moved) === null || keyMs === null || key < start || key > until) continue;
    const dayOffset = (keyMs - startMs) / dayMs;
    const origin = new Date(startMs);
    const candidate = new Date(keyMs);
    const expectedDay = Math.min(origin.getUTCDate(), new Date(Date.UTC(candidate.getUTCFullYear(), candidate.getUTCMonth() + 1, 0)).getUTCDate());
    const matches = rule.frequency === 'daily' ||
      (rule.frequency === 'weekly' && dayOffset % 7 === 0) ||
      (rule.frequency === 'monthly' && candidate.getUTCDate() === expectedDay);
    if (matches) originalDates.add(key);
  }
  return [...originalDates]
    .flatMap((key): MeetingOccurrence[] => {
      const exception = rule.exceptions?.[key];
      if (exception === null) return includeCancelled && key >= from && key <= to ? [{ key, date: key, cancelled: true }] : [];
      if (exception) {
        return dateNumber(exception) !== null && exception >= from && exception <= to ? [{ key, date: exception }] : [];
      }
      const shifted = shiftDateForHoliday(key, rule.holidayPolicy, holidays);
      if (shifted.skip) return [];
      const date = shifted.date;
      if (dateNumber(date) === null || date < from || date > to) return [];
      return [{ key, date, ...(shifted.adjustedFrom ? { adjustedFrom: shifted.adjustedFrom } : {}) }];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

/** Valid, non-cancelled occurrences for worklog validation and normal selection. */
export function meetingOccurrences(
  meeting: Meeting,
  from: string,
  to: string,
  holidays?: Readonly<Record<string, HolidayRule>>
): MeetingOccurrence[] {
  return expandMeetingOccurrences(meeting, from, to, false, holidays);
}

/** Calendar-only expansion, including cancelled occurrences in grey. */
export function meetingCalendarOccurrences(
  meeting: Meeting,
  from: string,
  to: string,
  holidays?: Readonly<Record<string, HolidayRule>>
): MeetingOccurrence[] {
  return expandMeetingOccurrences(meeting, from, to, true, holidays);
}
