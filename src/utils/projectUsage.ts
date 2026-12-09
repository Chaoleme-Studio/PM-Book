import type { Project } from '@/types/pmbook';

export type ProjectUsage = Record<string, { days: Record<string, number>; lastUsedAt: string }>;
const DAY_MS = 86_400_000;

function windowStart(today: string): string {
  const date = Date.parse(`${today}T00:00:00Z`);
  return Number.isFinite(date) ? new Date(date - 29 * DAY_MS).toISOString().slice(0, 10) : today;
}

/** Ignore malformed old configuration and keep only the rolling 30-day window. */
export function normalizeProjectUsage(raw: unknown, today: string): ProjectUsage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const start = windowStart(today);
  const result: ProjectUsage = {};
  for (const [projectId, value] of Object.entries(raw)) {
    if (!projectId || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const entry = value as { days?: unknown; lastUsedAt?: unknown };
    const days: Record<string, number> = {};
    if (entry.days && typeof entry.days === 'object' && !Array.isArray(entry.days)) {
      for (const [date, count] of Object.entries(entry.days)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date >= start && date <= today &&
            typeof count === 'number' && Number.isFinite(count) && count > 0) {
          days[date] = Math.floor(count);
        }
      }
    }
    const lastUsedAt = typeof entry.lastUsedAt === 'string' && Number.isFinite(Date.parse(entry.lastUsedAt))
      ? entry.lastUsedAt : '';
    if (Object.keys(days).length || lastUsedAt) result[projectId] = { days, lastUsedAt };
  }
  return result;
}

export function recordProjectUsage(raw: unknown, projectId: string, today: string, now: string): ProjectUsage {
  const next = normalizeProjectUsage(raw, today);
  const entry = next[projectId] ?? { days: {}, lastUsedAt: '' };
  entry.days[today] = (entry.days[today] ?? 0) + 1;
  entry.lastUsedAt = now;
  next[projectId] = entry;
  return next;
}

/** Preserve manually pinned projects, then fill up to five by usage and recency. */
export function recommendProjects(projects: Project[], raw: unknown, today: string): Project[] {
  const usage = normalizeProjectUsage(raw, today);
  const active = projects.filter((project) => !project.archived);
  const pinned = active.filter((project) => project.pinned);
  const order = new Map(active.map((project, index) => [project.id, index]));
  const remaining = active.filter((project) => !project.pinned).sort((a, b) => {
    const aUsage = usage[a.id];
    const bUsage = usage[b.id];
    const count = (entry: typeof aUsage): number => Object.values(entry?.days ?? {}).reduce((sum, value) => sum + value, 0);
    return count(bUsage) - count(aUsage) || (bUsage?.lastUsedAt ?? '').localeCompare(aUsage?.lastUsedAt ?? '') ||
      (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  });
  return [...pinned, ...remaining.slice(0, Math.max(0, 5 - pinned.length))];
}
