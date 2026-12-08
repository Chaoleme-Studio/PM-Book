import type { ConfirmDialogState } from '@/types/pmbook';

const DRAFT_PREFIX = 'pmbook_v2_draft:';

interface DraftEnvelope {
  __pmbookDraftEnvelope: 1;
  updatedAtMs: number;
  deleted?: boolean;
  payload: unknown;
}

interface CachedDraftEntry {
  updatedAtMs: number;
  deleted?: boolean;
  payload: unknown;
}

const desktopDraftCache = new Map<string, CachedDraftEntry>();
const locallyTouchedDraftKeys = new Set<string>();
let desktopDraftsHydrated = false;
let hydrationInFlight: Promise<void> | null = null;
let activeDraftNamespace = 'prod';
let legacyFallbackDraftNamespace: string | null = null;
let lastDraftVersionMs = 0;

function nextDraftVersionMs(): number {
  const now = Date.now();
  lastDraftVersionMs = now > lastDraftVersionMs ? now : lastDraftVersionMs + 1;
  return lastDraftVersionMs;
}

export function setActiveDraftNamespace(
  namespace: string,
  options?: { legacyFallbackNamespace?: string | null }
): void {
  const clean = String(namespace ?? '').trim();
  activeDraftNamespace = clean || 'prod';
  const cleanFallback =
    typeof options?.legacyFallbackNamespace === 'string'
      ? options.legacyFallbackNamespace.trim()
      : '';
  legacyFallbackDraftNamespace =
    cleanFallback && cleanFallback !== activeDraftNamespace ? cleanFallback : null;
}

export function getActiveDraftNamespace(): string {
  return activeDraftNamespace;
}

function toScopedDraftKeyForNs(ns: string, draftKey: string): string {
  const raw = String(draftKey ?? '').trim();
  if (!raw) return raw;
  return ns === 'prod' ? raw : `${ns}::${raw}`;
}

function toScopedDraftKey(draftKey: string): string {
  return toScopedDraftKeyForNs(activeDraftNamespace, draftKey);
}

function isDraftEnvelope(val: unknown): val is DraftEnvelope {
  return Boolean(
    val &&
      typeof val === 'object' &&
      (val as DraftEnvelope).__pmbookDraftEnvelope === 1 &&
      'payload' in (val as Record<string, unknown>)
  );
}

function unwrapDraftEntry(raw: unknown): CachedDraftEntry {
  if (isDraftEnvelope(raw)) {
    const ts = typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs) ? raw.updatedAtMs : 0;
    return {
      updatedAtMs: ts,
      deleted: Boolean(raw.deleted),
      payload: raw.payload,
    };
  }
  return { updatedAtMs: 0, deleted: false, payload: raw };
}

function cloneDraftPayload<T>(payload: T): T {
  if (payload === null || payload === undefined || typeof payload !== 'object') {
    return payload;
  }
  try {
    return JSON.parse(JSON.stringify(payload)) as T;
  } catch {
    return payload;
  }
}

/**
 * Returns true when `a` is strictly newer than `b`, or at equal `updatedAtMs` when `a` is a tombstone
 * (or both have identical deletion state). Ensures deletion tombstones always win timestamp ties.
 */
function isFirstEntryPreferred(a: CachedDraftEntry, b: CachedDraftEntry): boolean {
  if (a.updatedAtMs !== b.updatedAtMs) {
    return a.updatedAtMs > b.updatedAtMs;
  }
  if (Boolean(a.deleted) !== Boolean(b.deleted)) {
    return Boolean(a.deleted);
  }
  return true;
}

function safeReadLocalDraftEntry(scopedKey: string): CachedDraftEntry | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${scopedKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return unwrapDraftEntry(parsed);
  } catch {
    return null;
  }
}

function safeWriteLocalDraftEnvelope(scopedKey: string, envelope: DraftEnvelope): void {
  const fullKey = `${DRAFT_PREFIX}${scopedKey}`;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(fullKey, JSON.stringify(envelope));
    }
  } catch {
    if (envelope.deleted) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(fullKey);
          localStorage.setItem(fullKey, JSON.stringify(envelope));
        }
      } catch {
        // Best-effort local tombstone fallback when localStorage throws QuotaExceededError / SecurityError
      }
    }
  }
}

function safeSaveDesktopDraft(scopedKey: string, payload: unknown, updatedAtMs: number): void {
  try {
    if (typeof window !== 'undefined' && window.desktop?.saveDraftFile) {
      void Promise.resolve(window.desktop.saveDraftFile(scopedKey, payload, updatedAtMs)).catch(() => {
        // Best-effort disk draft persistence
      });
    }
  } catch {
    // Best-effort disk draft persistence
  }
}

function safeClearDesktopDraft(scopedKey: string, updatedAtMs: number): void {
  try {
    if (typeof window !== 'undefined' && window.desktop?.clearDraftFile) {
      void Promise.resolve(window.desktop.clearDraftFile(scopedKey, updatedAtMs)).catch(() => {
        // Best-effort disk draft tombstone persistence
      });
    }
  } catch {
    // Best-effort disk draft tombstone persistence
  }
}

/**
 * Hydrates in-memory draft cache from `~/.pmbook/drafts/*.json` via Electron IPC.
 * - Never overwrites newer keys modified/cleared in memory after hydration started (`locallyTouchedDraftKeys`).
 * - Compares monotonic `updatedAtMs` + deletion tombstones against `localStorage` so neither a newer
 *   local draft nor an already-submitted/cleared draft is ever overwritten or resurrected by a stale disk file!
 * - Continues cleanly from `desktopDraftCache` even if `localStorage` throws `QuotaExceededError` or `SecurityError`.
 */
export async function hydrateDraftsFromDesktop(options?: { force?: boolean }): Promise<void> {
  if (typeof window === 'undefined' || !window.desktop?.loadAllDraftFiles) return;
  if (desktopDraftsHydrated && !options?.force) return;
  if (hydrationInFlight) {
    await hydrationInFlight;
    if (!options?.force) return;
  }
  let run: Promise<void> | null = null;
  run = (async () => {
    try {
      const map = await window.desktop!.loadAllDraftFiles!();
      if (map && typeof map === 'object') {
        for (const [key, val] of Object.entries(map)) {
          const diskEntry = unwrapDraftEntry(val);
          if (diskEntry.updatedAtMs > lastDraftVersionMs) {
            lastDraftVersionMs = diskEntry.updatedAtMs;
          }
          if (!options?.force && locallyTouchedDraftKeys.has(key)) {
            const memEntry = desktopDraftCache.get(key);
            if (memEntry && isFirstEntryPreferred(memEntry, diskEntry)) {
              if (memEntry.updatedAtMs > lastDraftVersionMs) {
                lastDraftVersionMs = memEntry.updatedAtMs;
              }
              continue;
            }
          }
          const localEntry = safeReadLocalDraftEntry(key);
          if (localEntry && localEntry.updatedAtMs > lastDraftVersionMs) {
            lastDraftVersionMs = localEntry.updatedAtMs;
          }
          const localWins = localEntry !== null && isFirstEntryPreferred(localEntry, diskEntry);
          if (localWins && localEntry) {
            desktopDraftCache.set(key, localEntry);
            if (localEntry.deleted) {
              if (!diskEntry.deleted || localEntry.updatedAtMs > diskEntry.updatedAtMs) {
                safeClearDesktopDraft(key, localEntry.updatedAtMs);
              }
            } else if (localEntry.updatedAtMs > diskEntry.updatedAtMs) {
              safeSaveDesktopDraft(key, localEntry.payload, localEntry.updatedAtMs);
            }
          } else {
            desktopDraftCache.set(key, diskEntry);
            safeWriteLocalDraftEnvelope(key, {
              __pmbookDraftEnvelope: 1,
              updatedAtMs: diskEntry.updatedAtMs,
              deleted: Boolean(diskEntry.deleted),
              payload: diskEntry.deleted ? null : diskEntry.payload,
            });
          }
        }
        desktopDraftsHydrated = true;
      }
    } catch {
      // Best-effort draft hydration
    } finally {
      if (hydrationInFlight === run) {
        hydrationInFlight = null;
      }
    }
  })();
  hydrationInFlight = run;
  await run;
}

export function isDesktopDraftsHydrated(): boolean {
  return desktopDraftsHydrated;
}

export function resetDraftCacheForTests(): void {
  desktopDraftCache.clear();
  locallyTouchedDraftKeys.clear();
  desktopDraftsHydrated = false;
  hydrationInFlight = null;
  activeDraftNamespace = 'prod';
  legacyFallbackDraftNamespace = null;
  lastDraftVersionMs = 0;
}

function resolveWinnerForScopedKey(scopedKey: string): CachedDraftEntry | null {
  if (!scopedKey) return null;
  const localEntry = safeReadLocalDraftEntry(scopedKey);
  const cachedEntry = desktopDraftCache.get(scopedKey) ?? null;

  return localEntry && cachedEntry
    ? isFirstEntryPreferred(localEntry, cachedEntry)
      ? localEntry
      : cachedEntry
    : (localEntry ?? cachedEntry);
}

export function loadFormDraft<T>(draftKey: string): T | null {
  const primaryScopedKey = toScopedDraftKey(draftKey);
  if (!primaryScopedKey) return null;

  const primaryWinner = resolveWinnerForScopedKey(primaryScopedKey);
  if (primaryWinner) {
    if (primaryWinner.deleted || primaryWinner.payload === undefined) {
      return null;
    }
    return cloneDraftPayload(primaryWinner.payload) as T;
  }

  if (legacyFallbackDraftNamespace && legacyFallbackDraftNamespace !== activeDraftNamespace) {
    const fallbackScopedKey = toScopedDraftKeyForNs(legacyFallbackDraftNamespace, draftKey);
    const fallbackWinner = resolveWinnerForScopedKey(fallbackScopedKey);
    if (fallbackWinner && !fallbackWinner.deleted && fallbackWinner.payload !== undefined) {
      return cloneDraftPayload(fallbackWinner.payload) as T;
    }
  }

  return null;
}

export function saveFormDraft<T>(draftKey: string, payload: T): void {
  const scopedKey = toScopedDraftKey(draftKey);
  if (!scopedKey) return;
  const versionMs = nextDraftVersionMs();
  const clonedPayload = cloneDraftPayload(payload);
  const envelope: DraftEnvelope = {
    __pmbookDraftEnvelope: 1,
    updatedAtMs: versionMs,
    deleted: false,
    payload: clonedPayload,
  };
  locallyTouchedDraftKeys.add(scopedKey);
  desktopDraftCache.set(scopedKey, {
    updatedAtMs: versionMs,
    deleted: false,
    payload: clonedPayload,
  });
  safeWriteLocalDraftEnvelope(scopedKey, envelope);
  safeSaveDesktopDraft(scopedKey, clonedPayload, versionMs);
}

function writeDraftTombstone(scopedKey: string, versionMs: number): void {
  if (!scopedKey) return;
  const tombstoneEnvelope: DraftEnvelope = {
    __pmbookDraftEnvelope: 1,
    updatedAtMs: versionMs,
    deleted: true,
    payload: null,
  };
  locallyTouchedDraftKeys.add(scopedKey);
  desktopDraftCache.set(scopedKey, {
    updatedAtMs: versionMs,
    deleted: true,
    payload: null,
  });
  safeWriteLocalDraftEnvelope(scopedKey, tombstoneEnvelope);
  safeClearDesktopDraft(scopedKey, versionMs);
}

export function clearFormDraft(draftKey: string): void {
  const primaryScopedKey = toScopedDraftKey(draftKey);
  if (!primaryScopedKey) return;
  const versionMs = nextDraftVersionMs();
  writeDraftTombstone(primaryScopedKey, versionMs);
  if (legacyFallbackDraftNamespace && legacyFallbackDraftNamespace !== activeDraftNamespace) {
    const fallbackScopedKey = toScopedDraftKeyForNs(legacyFallbackDraftNamespace, draftKey);
    if (fallbackScopedKey && fallbackScopedKey !== primaryScopedKey) {
      writeDraftTombstone(fallbackScopedKey, versionMs);
    }
  }
}

/**
 * Guards modal/drawer dismissal when a form has unsaved user edits.
 */
export function guardDirtyFormClose(params: {
  isDirty: boolean;
  openConfirmDialog: (dialog: ConfirmDialogState) => void;
  onDiscardAndClose: () => void;
  title?: string;
  message?: string;
}): void {
  const {
    isDirty,
    openConfirmDialog,
    onDiscardAndClose,
    title = '放弃未提交的编辑内容？',
    message = '当前表单包含尚未提交的内容，已自动为你暂存草稿。确定现在关闭弹窗吗？',
  } = params;

  if (!isDirty) {
    onDiscardAndClose();
    return;
  }

  openConfirmDialog({
    title,
    message,
    confirmText: '关闭（保留草稿）',
    danger: false,
    onConfirm: onDiscardAndClose,
  });
}
