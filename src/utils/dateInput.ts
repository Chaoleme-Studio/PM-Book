import { isValidCalendarDate } from '@core/meetingSchedule';

/** Normalize compact or loosely separated date text (`YYYYMMDD`, `YYYY/M/D`) to `YYYY-MM-DD`. */
export function normalizeCalendarDateText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const separated = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(trimmed);
  if (separated) {
    return `${separated[1]}-${separated[2].padStart(2, '0')}-${separated[3].padStart(2, '0')}`;
  }
  return trimmed;
}

/** Validate a user-entered calendar date string, optionally enforcing an upper bound. */
export function validateCalendarDateInput(
  raw: string,
  fallbackDate: string,
  options?: { maxDate?: string; maxDateError?: string }
): { ok: true; date: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, date: fallbackDate };
  const normalized = normalizeCalendarDateText(trimmed);
  if (!isValidCalendarDate(normalized)) {
    return { ok: false, error: '日期格式须为 YYYY-MM-DD（如 2026-12-14），且为有效日期' };
  }
  if (options?.maxDate && normalized > options.maxDate) {
    return {
      ok: false,
      error: options.maxDateError || `日期不能晚于当前日期（${options.maxDate}）`,
    };
  }
  return { ok: true, date: normalized };
}
