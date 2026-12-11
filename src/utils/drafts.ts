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
interface DeferredDraftSave {
  payload: unknown;
  updatedAtMs: number;
  resolve: (saved: boolean) => void;
  localWritePending?: boolean;
}
const deferredDraftSaves = new Map<string, DeferredDraftSave>();
const draftSavesInFlight = new Set<Promise<boolean>>();
let deferredDraftTimer: ReturnType<typeof setTimeout> | null = null;
interface DraftDiskBarrier { run(): Promise<boolean> }
const draftDiskBarriers = new Map<string, DraftDiskBarrier>();
let desktopDraftsHydrated = false;
let hydrationInFlight: Promise<void> | null = null;
let activeDraftNamespace = 'pending';
let lastDraftVersionMs = 0;

function nextDraftVersionMs(): number {
  const now = Date.now();
  lastDraftVersionMs = now > lastDraftVersionMs ? now : lastDraftVersionMs + 1;
  return lastDraftVersionMs;
}

export function setActiveDraftNamespace(namespace: string): void {
  const clean = String(namespace ?? '').trim();
  if (!clean) throw new Error('A workspace draft namespace is required');
  activeDraftNamespace = clean;
}

export function getActiveDraftNamespace(): string {
  return activeDraftNamespace;
}

function toScopedDraftKeyForNs(ns: string, draftKey: string): string {
  const raw = String(draftKey ?? '').trim();
  if (!raw) return raw;
  return `${ns}::${raw}`;
}

function toScopedDraftKey(draftKey: string): string {
  return toScopedDraftKeyForNs(activeDraftNamespace, draftKey);
}

function isDraftEnvelope(val: unknown): val is DraftEnvelope {
  return Boolean(
    val &&
      typeof val === 'object' &&
      (val as DraftEnvelope).__pmbookDraftEnvelope === 1 &&
      typeof (val as DraftEnvelope).updatedAtMs === 'number' &&
      Number.isFinite((val as DraftEnvelope).updatedAtMs) &&
      (val as DraftEnvelope).updatedAtMs > 0 &&
      'payload' in (val as Record<string, unknown>)
  );
}

function unwrapDraftEntry(raw: unknown): CachedDraftEntry | null {
  if (isDraftEnvelope(raw)) {
    return {
      updatedAtMs: raw.updatedAtMs,
      deleted: Boolean(raw.deleted),
      payload: raw.payload,
    };
  }
  return null;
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

function safeWriteLocalDraftEnvelope(scopedKey: string, envelope: DraftEnvelope): boolean {
  const fullKey = `${DRAFT_PREFIX}${scopedKey}`;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(fullKey, JSON.stringify(envelope));
      return true;
    }
  } catch {
    if (envelope.deleted) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(fullKey);
          localStorage.setItem(fullKey, JSON.stringify(envelope));
          return true;
        }
      } catch {
        // Best-effort local tombstone fallback when localStorage throws QuotaExceededError / SecurityError
      }
    }
  }
  return false;
}

function dispatchDesktopDraftSave(scopedKey: string, payload: unknown, updatedAtMs: number): Promise<boolean> {
  try {
    if (typeof window !== 'undefined' && window.desktop?.saveDraftFile) {
      return Promise.resolve(window.desktop.saveDraftFile(scopedKey, payload, updatedAtMs))
        .then((result) => result.ok && !result.skippedStale).catch(() => false);
    }
  } catch {
    return Promise.resolve(false);
  }
  return Promise.resolve(true);
}

function dispatchDesktopDraftClear(scopedKey: string, updatedAtMs: number, expectedUpdatedAtMs?: number): Promise<boolean> {
  try {
    if (typeof window !== 'undefined' && window.desktop?.clearDraftFile) {
      return Promise.resolve(window.desktop.clearDraftFile(scopedKey, updatedAtMs, expectedUpdatedAtMs))
        .then((result) => result.ok && !result.skippedStale).catch(() => false);
    }
  } catch {
    return Promise.resolve(false);
  }
  return Promise.resolve(true);
}

function safeSaveDesktopDraft(scopedKey: string, payload: unknown, updatedAtMs: number): Promise<boolean> {
  const barrier = draftDiskBarriers.get(scopedKey);
  return barrier ? barrier.run().then((ok) => {
    if (!ok) return false;
    if (draftDiskBarriers.get(scopedKey) === barrier) draftDiskBarriers.delete(scopedKey);
    return dispatchDesktopDraftSave(scopedKey, payload, updatedAtMs).then((saved) => {
      if (saved) retryPendingDraftBarriers();
      return saved;
    });
  })
    : dispatchDesktopDraftSave(scopedKey, payload, updatedAtMs).then((saved) => {
      if (saved) retryPendingDraftBarriers();
      return saved;
    });
}

function safeClearDesktopDraft(scopedKey: string, updatedAtMs: number, expectedUpdatedAtMs?: number): Promise<boolean> {
  const barrier = draftDiskBarriers.get(scopedKey);
  return barrier ? barrier.run().then((ok) => {
    if (!ok) return false;
    if (draftDiskBarriers.get(scopedKey) === barrier) draftDiskBarriers.delete(scopedKey);
    return dispatchDesktopDraftClear(scopedKey, updatedAtMs, expectedUpdatedAtMs).then((cleared) => {
      if (cleared) retryPendingDraftBarriers();
      return cleared;
    });
  })
    : dispatchDesktopDraftClear(scopedKey, updatedAtMs, expectedUpdatedAtMs).then((cleared) => {
      if (cleared) retryPendingDraftBarriers();
      return cleared;
    });
}

function createDraftDiskBarrier(dependencies: DraftDiskBarrier[], action: () => Promise<boolean>): DraftDiskBarrier {
  let succeeded = false;
  let inFlight: Promise<boolean> | null = null;
  return {
    run() {
      if (succeeded) return Promise.resolve(true);
      if (inFlight) return inFlight;
      inFlight = Promise.all(dependencies.map((dependency) => dependency.run()))
        .then((results) => results.every(Boolean) ? action() : false)
        .catch(() => false)
        .then((ok) => { succeeded = ok; inFlight = null; return ok; });
      return inFlight;
    },
  };
}

function setDraftDiskBarrier(scopedKey: string, barrier: DraftDiskBarrier): void {
  draftDiskBarriers.set(scopedKey, barrier);
  void barrier.run().then((ok) => {
    if (ok && draftDiskBarriers.get(scopedKey) === barrier) draftDiskBarriers.delete(scopedKey);
  });
}

function retryPendingDraftBarriers(): void {
  for (const [key, barrier] of draftDiskBarriers) {
    void barrier.run().then((ok) => {
      if (ok && draftDiskBarriers.get(key) === barrier) draftDiskBarriers.delete(key);
    });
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
          if (!diskEntry) continue;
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
                void safeClearDesktopDraft(key, localEntry.updatedAtMs);
              }
            } else if (localEntry.updatedAtMs > diskEntry.updatedAtMs) {
              void safeSaveDesktopDraft(key, localEntry.payload, localEntry.updatedAtMs);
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
  if (draftSavesInFlight.size) {
    throw new Error('Draft writes are still in flight; await flushPendingFormDraftSaves() before resetting');
  }
  if (deferredDraftTimer) clearTimeout(deferredDraftTimer);
  deferredDraftTimer = null;
  for (const save of deferredDraftSaves.values()) save.resolve(false);
  deferredDraftSaves.clear();
  desktopDraftCache.clear();
  locallyTouchedDraftKeys.clear();
  draftDiskBarriers.clear();
  desktopDraftsHydrated = false;
  hydrationInFlight = null;
  activeDraftNamespace = 'pending';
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

  return null;
}

function stageScopedDraft<T>(scopedKey: string, payload: T): { payload: T; versionMs: number; localSaved: boolean } {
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
  const localSaved = safeWriteLocalDraftEnvelope(scopedKey, envelope);
  return { payload: clonedPayload, versionMs, localSaved };
}

function writeScopedDraft<T>(scopedKey: string, payload: T): Promise<boolean> {
  if (!scopedKey) return Promise.resolve(false);
  const staged = stageScopedDraft(scopedKey, payload);
  return safeSaveDesktopDraft(scopedKey, staged.payload, staged.versionMs);
}

export function saveFormDraft<T>(draftKey: string, payload: T): void {
  void writeScopedDraft(toScopedDraftKey(draftKey), payload);
}

/** Like saveFormDraft, but lets an editor warn when its durable copy failed. */
export function saveFormDraftWithStatus<T>(draftKey: string, payload: T): Promise<boolean> {
  const scopedKey = toScopedDraftKey(draftKey);
  if (!scopedKey) return Promise.resolve(false);
  const staged = stageScopedDraft(scopedKey, payload);
  return typeof window !== 'undefined' && window.desktop?.saveDraftFile
    ? safeSaveDesktopDraft(scopedKey, staged.payload, staged.versionMs)
    : Promise.resolve(staged.localSaved);
}

/** Preserve an asynchronous operation's draft in its originating workspace. */
export function saveFormDraftForNamespace<T>(namespace: string, draftKey: string, payload: T): Promise<boolean> {
  const clean = String(namespace ?? '').trim();
  if (!clean) return Promise.resolve(false);
  return writeScopedDraft(toScopedDraftKeyForNs(clean, draftKey), payload);
}

/** Stage each edit locally, but coalesce desktop disk writes while typing. */
export function scheduleFormDraftWithStatus<T>(draftKey: string, payload: T): Promise<boolean> {
  const scopedKey = toScopedDraftKey(draftKey);
  if (!scopedKey) return Promise.resolve(false);
  const staged = stageScopedDraft(scopedKey, payload);
  if (typeof window === 'undefined' || !window.desktop?.saveDraftFile) return Promise.resolve(staged.localSaved);
  deferredDraftSaves.get(scopedKey)?.resolve(false);
  const result = new Promise<boolean>((resolve) => {
    deferredDraftSaves.set(scopedKey, { payload: staged.payload, updatedAtMs: staged.versionMs, resolve });
  });
  if (deferredDraftTimer) clearTimeout(deferredDraftTimer);
  if (staged.localSaved) {
    deferredDraftTimer = setTimeout(() => { void flushPendingFormDraftSaves(); }, 350);
  } else {
    // With no local copy, send the disk write immediately.
    void flushPendingFormDraftSaves();
  }
  return result;
}

/**
 * Coalesce very large text edits before serializing them. The latest text is
 * immediately visible to this workspace's in-memory draft cache; the normal
 * draft flush barrier writes it locally and to disk after a short idle period
 * or before a workspace transition. Callers must also flush on editor exit.
 */
export function scheduleTextFormDraftWithStatus(
  draftKey: string,
  payload: { text: string; baseline?: string }
): Promise<boolean> {
  const scopedKey = toScopedDraftKey(draftKey);
  if (!scopedKey) return Promise.resolve(false);
  const versionMs = nextDraftVersionMs();
  const snapshot = { ...payload };
  locallyTouchedDraftKeys.add(scopedKey);
  desktopDraftCache.set(scopedKey, { updatedAtMs: versionMs, deleted: false, payload: snapshot });
  deferredDraftSaves.get(scopedKey)?.resolve(false);
  const result = new Promise<boolean>((resolve) => {
    deferredDraftSaves.set(scopedKey, { payload: snapshot, updatedAtMs: versionMs, resolve, localWritePending: true });
  });
  if (deferredDraftTimer) clearTimeout(deferredDraftTimer);
  deferredDraftTimer = setTimeout(() => { void flushPendingFormDraftSaves(); }, 200);
  return result;
}

/** Drain pending and in-flight drafts before a workspace transition or restart. */
export async function flushPendingFormDraftSaves(): Promise<boolean> {
  if (deferredDraftTimer) clearTimeout(deferredDraftTimer);
  deferredDraftTimer = null;
  while (deferredDraftSaves.size || draftSavesInFlight.size) {
    const batch = [...deferredDraftSaves];
    deferredDraftSaves.clear();
    for (const [key, save] of batch) {
      const latestBeforeWrite = desktopDraftCache.get(key);
      const stillCurrent = Boolean(latestBeforeWrite && latestBeforeWrite.updatedAtMs === save.updatedAtMs && !latestBeforeWrite.deleted);
      // Do this synchronously before the first await, so a pagehide/close
      // handler leaves a recoverable local copy even if IPC cannot finish.
      const localSaved = save.localWritePending && stillCurrent
        ? safeWriteLocalDraftEnvelope(key, {
            __pmbookDraftEnvelope: 1,
            updatedAtMs: save.updatedAtMs,
            deleted: false,
            payload: save.payload,
          })
        : false;
      const operation = Promise.resolve().then(() =>
        !stillCurrent ? false : typeof window !== 'undefined' && window.desktop?.saveDraftFile
          ? safeSaveDesktopDraft(key, save.payload, save.updatedAtMs)
          : localSaved
      ).catch(() => false).then((saved) => {
        const latest = desktopDraftCache.get(key);
        const superseded = !latest || latest.updatedAtMs !== save.updatedAtMs || latest.deleted;
        if (!saved && !superseded && !deferredDraftSaves.has(key)) {
          // Keep a failed latest version available for the next explicit retry.
          deferredDraftSaves.set(key, { ...save, resolve: () => {} });
        }
        const accepted = saved || Boolean(superseded);
        // A superseded write is harmless for the drain, but was not persisted.
        save.resolve(saved);
        return accepted;
      });
      draftSavesInFlight.add(operation);
      void operation.then(() => draftSavesInFlight.delete(operation));
    }
    if (!(await Promise.all([...draftSavesInFlight])).every(Boolean)) return false;
  }
  return true;
}

function stageDraftTombstone(scopedKey: string, versionMs: number, persistLocal = true): void {
  // A deferred save must not resurrect a cleared or remapped draft.
  deferredDraftSaves.get(scopedKey)?.resolve(false);
  deferredDraftSaves.delete(scopedKey);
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
  if (persistLocal) safeWriteLocalDraftEnvelope(scopedKey, tombstoneEnvelope);
}

function writeDraftTombstone(scopedKey: string, versionMs: number): Promise<boolean> {
  if (!scopedKey) return Promise.resolve(false);
  stageDraftTombstone(scopedKey, versionMs);
  return safeClearDesktopDraft(scopedKey, versionMs);
}

export function clearFormDraft(draftKey: string): void {
  const primaryScopedKey = toScopedDraftKey(draftKey);
  if (!primaryScopedKey) return;
  const versionMs = nextDraftVersionMs();
  void writeDraftTombstone(primaryScopedKey, versionMs);
}

export function clearFormDraftForNamespace(namespace: string, draftKey: string): void {
  const clean = String(namespace ?? '').trim();
  if (!clean) return;
  const scoped = toScopedDraftKeyForNs(clean, draftKey);
  if (scoped) void writeDraftTombstone(scoped, nextDraftVersionMs());
}

/** Return the persisted tombstone version only while this exact draft remains current. */
export async function clearFormDraftForNamespaceIfCurrent(
  namespace: string, draftKey: string, expectedPayload: unknown
): Promise<number | null> {
  const clean = String(namespace ?? '').trim();
  if (!clean || typeof window === 'undefined' || !window.desktop?.clearDraftFile) return null;
  const scoped = toScopedDraftKeyForNs(clean, draftKey);
  const current = resolveWinnerForScopedKey(scoped);
  if (!current || current.deleted || JSON.stringify(current.payload) !== JSON.stringify(expectedPayload)) return null;
  const version = nextDraftVersionMs();
  const cleared = await safeClearDesktopDraft(scoped, version, current.updatedAtMs);
  const latest = resolveWinnerForScopedKey(scoped);
  if (!cleared || !latest || latest.deleted || latest.updatedAtMs !== current.updatedAtMs ||
      JSON.stringify(latest.payload) !== JSON.stringify(expectedPayload)) return null;
  stageDraftTombstone(scoped, version);
  return version;
}

export interface ItemDraftRecovery {
  id: string;
  kind: 'progress' | 'recurring' | 'assignment' | 'fields' | 'meeting-notes' | 'meeting-transcript' | 'meeting-metadata' | 'note-content' | 'recovery';
  originalItemId: string;
  payload: unknown;
}

interface DraftRemapOptions {
  kinds: Readonly<Record<string, Exclude<ItemDraftRecovery['kind'], 'recovery'>>>;
  recoveryPrefix: string;
  fileRemaps?: Record<string, string>;
}

/** Snapshot every source and destination before moving any draft. */
function remapEntityFormDrafts(remaps: Record<string, string> | undefined, options: DraftRemapOptions): {
  conflicts: number;
  diskPersisted: Promise<boolean>;
} {
  const pairs = Object.entries(remaps ?? {}).filter(([from, to]) => from && typeof to === 'string' && to && from !== to);
  if (!pairs.length) return { conflicts: 0, diskPersisted: Promise.resolve(true) };
  const prefixes = [...Object.keys(options.kinds), options.recoveryPrefix];
  const snapshots = new Map<string, CachedDraftEntry | null>();
  const scoped = (key: string): string => toScopedDraftKey(key);
  const snapshot = (key: string): CachedDraftEntry | null => {
    const scopedKey = scoped(key);
    if (!snapshots.has(scopedKey)) {
      const entry = resolveWinnerForScopedKey(scopedKey);
      if (entry) lastDraftVersionMs = Math.max(lastDraftVersionMs, entry.updatedAtMs);
      snapshots.set(scopedKey, entry && !entry.deleted ? entry : null);
    }
    return snapshots.get(scopedKey) ?? null;
  };
  for (const [from, to] of pairs) for (const prefix of prefixes) {
    snapshot(`${prefix}${from}`);
    snapshot(`${prefix}${to}`);
  }

  const sourceKeys = new Set<string>();
  const moves = prefixes.flatMap((prefix) => pairs.flatMap(([from, to]) => {
    const source = `${prefix}${from}`;
    const entry = snapshot(source);
    if (!entry) return [];
    sourceKeys.add(source);
    return [{ prefix, from, to, source, target: `${prefix}${to}`, payload: cloneDraftPayload(entry.payload) }];
  }));
  if (!moves.length) return { conflicts: 0, diskPersisted: Promise.resolve(true) };
  const recoveryById = new Map<string, ItemDraftRecovery[]>();
  const recoveriesFor = (id: string): ItemDraftRecovery[] => {
    if (!recoveryById.has(id)) {
      const key = `${options.recoveryPrefix}${id}`;
      const existing = sourceKeys.has(key) ? null : snapshot(key)?.payload;
      recoveryById.set(id, Array.isArray(existing) ? cloneDraftPayload(existing) as ItemDraftRecovery[] : []);
    }
    return recoveryById.get(id)!;
  };
  for (const move of moves.filter((entry) => entry.prefix === options.recoveryPrefix)) {
    const list = recoveriesFor(move.to);
    if (Array.isArray(move.payload)) list.push(...move.payload as ItemDraftRecovery[]);
    else list.push({ id: `draft-${nextDraftVersionMs()}`, kind: 'recovery', originalItemId: move.from, payload: move.payload });
  }

  let conflicts = 0;
  const destinations = new Map<string, unknown>();
  const archive = (id: string, kind: ItemDraftRecovery['kind'], originalItemId: string, payload: unknown): void => {
    conflicts += 1;
    recoveriesFor(id).push({ id: `draft-${nextDraftVersionMs()}`, kind, originalItemId, payload: cloneDraftPayload(payload) });
  };
  for (const move of moves.filter((entry) => entry.prefix !== options.recoveryPrefix)) {
    const kind = options.kinds[move.prefix];
    const recoverPayload = (payload: unknown): unknown => move.prefix.startsWith('item-field:')
      ? { field: move.prefix.slice('item-field:'.length, -1), draft: payload } : payload;
    if (destinations.has(move.target)) {
      archive(move.to, kind, move.from, recoverPayload(move.payload));
      continue;
    }
    const prior = sourceKeys.has(move.target) ? null : snapshot(move.target);
    if (prior) archive(move.to, kind, move.to, recoverPayload(prior.payload));
    let payload = move.payload;
    if (move.prefix === 'item-progress:' && options.fileRemaps && payload && typeof payload === 'object') {
      const progress = payload as Record<string, unknown>;
      if (Array.isArray(progress.attachmentIds)) {
        payload = { ...progress, attachmentIds: progress.attachmentIds.map((id) => typeof id === 'string' ? (options.fileRemaps?.[id] ?? id) : id) };
      }
    }
    destinations.set(move.target, payload);
  }

  const recoveryWrites: DraftDiskBarrier[] = [];
  const targetKeys = new Set(destinations.keys());
  for (const [id, entries] of recoveryById) {
    const key = `${options.recoveryPrefix}${id}`;
    targetKeys.add(key);
    const scopedKey = scoped(key);
    const previous = draftDiskBarriers.get(scopedKey);
    const staged = stageScopedDraft(scopedKey, entries);
    const pending = createDraftDiskBarrier(previous ? [previous] : [],
      () => dispatchDesktopDraftSave(scopedKey, staged.payload, staged.versionMs));
    setDraftDiskBarrier(scopedKey, pending);
    recoveryWrites.push(pending);
  }
  const destinationWrites: DraftDiskBarrier[] = [];
  for (const [key, payload] of destinations) {
    const scopedKey = scoped(key);
    const previous = draftDiskBarriers.get(scopedKey);
    const staged = stageScopedDraft(scopedKey, payload);
    const pending = createDraftDiskBarrier([...recoveryWrites, ...(previous ? [previous] : [])],
      () => dispatchDesktopDraftSave(scopedKey, staged.payload, staged.versionMs));
    setDraftDiskBarrier(scopedKey, pending);
    destinationWrites.push(pending);
  }
  const tombstones: DraftDiskBarrier[] = [];
  for (const key of sourceKeys) {
    if (targetKeys.has(key)) continue;
    const scopedKey = scoped(key);
    const previous = draftDiskBarriers.get(scopedKey);
    const versionMs = nextDraftVersionMs();
    // Keep the source local copy recoverable across a restart until all
    // destinations and their conflict backups have been written to disk.
    stageDraftTombstone(scopedKey, versionMs, false);
    const pending = createDraftDiskBarrier([...recoveryWrites, ...destinationWrites, ...(previous ? [previous] : [])],
      async () => {
        const cleared = await dispatchDesktopDraftClear(scopedKey, versionMs);
        const latest = desktopDraftCache.get(scopedKey);
        if (cleared && latest?.deleted && latest.updatedAtMs === versionMs) {
          safeWriteLocalDraftEnvelope(scopedKey, {
            __pmbookDraftEnvelope: 1, updatedAtMs: versionMs, deleted: true, payload: null,
          });
        }
        return cleared;
      });
    setDraftDiskBarrier(scopedKey, pending);
    tombstones.push(pending);
  }
  return { conflicts, diskPersisted: Promise.all([...recoveryWrites, ...destinationWrites, ...tombstones].map((entry) => entry.run())).then((values) => values.every(Boolean)) };
}

/** Move item drafts before remapping the visible item after a concurrent merge. */
export function remapItemFormDrafts(remaps: Record<string, string> | undefined, fileRemaps?: Record<string, string>): {
  conflicts: number;
  diskPersisted: Promise<boolean>;
} {
  return remapEntityFormDrafts(remaps, {
    kinds: {
      'item-progress:': 'progress', 'item-recurring-editor:': 'recurring', 'item-assignment:': 'assignment',
      ...Object.fromEntries(['title', 'summary', 'plannedAt', 'nextFollowUpAt', 'devStage', 'raisedPrecision', 'raisedAt',
        'startDate', 'endDate', 'waitingOn', 'nextAction', 'reviewAt', 'estimatedHours', 'dueDate', 'riskNote']
        .map((field) => [`item-field:${field}:`, 'fields' as const])),
    },
    recoveryPrefix: 'item-draft-recovery:',
    fileRemaps,
  });
}

/** Move each meeting's minutes and transcript drafts together with its new ID. */
export function remapMeetingFormDrafts(remaps: Record<string, string> | undefined): {
  conflicts: number;
  diskPersisted: Promise<boolean>;
} {
  return remapEntityFormDrafts(remaps, {
    kinds: { 'meeting-notes:': 'meeting-notes', 'meeting-transcript:': 'meeting-transcript', 'meeting-metadata:': 'meeting-metadata' },
    recoveryPrefix: 'meeting-draft-recovery:',
  });
}

/** Move a free note's unsaved editor content when its ID changes. */
export function remapNoteFormDrafts(remaps: Record<string, string> | undefined): {
  conflicts: number;
  diskPersisted: Promise<boolean>;
} {
  return remapEntityFormDrafts(remaps, {
    kinds: { 'note-content:': 'note-content' },
    recoveryPrefix: 'note-draft-recovery:',
  });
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
