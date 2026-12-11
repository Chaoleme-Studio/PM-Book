/**
 * Local-timezone calendar date and ISO Monday-Sunday week utilities.
 * Avoids UTC midnight off-by-one bugs in UTC+8 and ensures "this week"
 * calculations strictly filter out historical records from prior weeks.
 */

export interface WeekRange {
  start: string; // Monday YYYY-MM-DD
  end: string; // Sunday YYYY-MM-DD
  isoYear: number;
  isoWeek: number;
  label: string; // e.g. "2026-W49 (11/30 - 12/06)"
}

export function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayLocalStr(now: Date = new Date()): string {
  return formatLocalDate(now);
}

export function parseLocalDate(dateStr: string): Date | null {
  const clean = String(dateStr ?? '').trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(dt.getTime())) return null;
  return dt;
}

export function getWeekRange(refDateStr: string = todayLocalStr()): WeekRange {
  const base = parseLocalDate(refDateStr) ?? new Date();
  const localDay = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  // Convert JS Sunday=0..Saturday=6 into Monday=0..Sunday=6
  const offsetFromMonday = (localDay.getDay() + 6) % 7;

  const monday = new Date(localDay);
  monday.setDate(localDay.getDate() - offsetFromMonday);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  // ISO week number via Thursday of this week
  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const isoYear = thursday.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Offset = (jan4.getDay() + 6) % 7;
  const week1Monday = new Date(jan4);
  week1Monday.setDate(jan4.getDate() - jan4Offset);
  const diffDays = Math.round((monday.getTime() - week1Monday.getTime()) / 86400000);
  const isoWeek = Math.floor(diffDays / 7) + 1;

  const start = formatLocalDate(monday);
  const end = formatLocalDate(sunday);
  const shortStart = `${start.slice(5, 7)}/${start.slice(8, 10)}`;
  const shortEnd = `${end.slice(5, 7)}/${end.slice(8, 10)}`;
  const label = `${isoYear}-W${String(isoWeek).padStart(2, '0')} (${shortStart} - ${shortEnd})`;

  return { start, end, isoYear, isoWeek, label };
}

export function isDateInWeek(dateStr: string, refDateStr: string = todayLocalStr()): boolean {
  const clean = String(dateStr ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  const range = getWeekRange(refDateStr);
  return clean >= range.start && clean <= range.end;
}

export function daysBetween(dateStr: string, refStr: string = todayLocalStr()): number | null {
  if (!dateStr) return null;
  const ref = parseLocalDate(refStr);
  if (!ref) return null;
  const exact = parseLocalDate(dateStr);
  if (exact) return Math.max(0, Math.round((ref.getTime() - exact.getTime()) / 86400000));
  if (/^\d{4}-\d{2}/.test(String(dateStr))) {
    const approximate = parseLocalDate(`${String(dateStr).slice(0, 7)}-15`);
    if (approximate) return Math.max(0, Math.round((ref.getTime() - approximate.getTime()) / 86400000));
  }
  return null;
}

export function filterItemsInCurrentWeek<T extends { date: string }>(
  items: T[],
  refDateStr: string = todayLocalStr()
): T[] {
  const range = getWeekRange(refDateStr);
  return items.filter((item) => {
    const clean = item.date.trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(clean) && clean >= range.start && clean <= range.end;
  });
}

export function nextSequentialId(prefix: string, existingIds: string[], padWidth = 3): string {
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  let maxNum = 0;
  for (const id of existingIds) {
    const m = re.exec(id);
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(padWidth, '0')}`;
}
