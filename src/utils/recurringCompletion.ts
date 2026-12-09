import { formatLocalDate, parseLocalDate } from '@/utils/week';

/** Date-only completions retain their recorded day; timestamps use local time. */
export function recurringCompletionParts(value: string): { date: string; time: string } {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { date: value, time: '' };
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return { date: value.slice(0, 10), time: '' };
  return {
    date: formatLocalDate(date),
    time: `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`,
  };
}

export function recurringCompletionTimestamp(value: string): number {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? parseLocalDate(value)?.getTime()
    : Date.parse(value);
  return time !== undefined && Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

export function formatRecurringCompletion(value: string): string {
  const parts = recurringCompletionParts(value);
  return `${parts.date}${parts.time ? ` ${parts.time}` : ''}`;
}
