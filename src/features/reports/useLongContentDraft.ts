import { ref, shallowRef, type Ref } from 'vue';
import type { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, getActiveDraftNamespace, loadFormDraft, scheduleTextFormDraftWithStatus } from '@/utils/drafts';
import { reportAsNote } from '@core/reports';
import type { FreeNote } from '@/types/pmbook';

interface PendingCanvasDraft {
  id: string;
  namespace: string;
  html: string;
  baseline: string | null;
  reports: boolean;
  version: number;
}

interface LongContentDraftOptions {
  store: ReturnType<typeof usePmBookStore>;
  reports: boolean;
  isReportEntity?: (id: string) => boolean;
  activeNote: Ref<FreeNote | null>;
  activeNoteId: Ref<string>;
  isMeeting: () => boolean;
  sanitize: (html: string) => string;
  plainTextLength: (html: string) => number;
  displayTime: (date: string) => string;
  textLength: Ref<number>;
  status: Ref<string>;
  conflict: Ref<boolean>;
}

/** Coalesces large editor changes while retaining a recoverable per-record draft. */
export function useLongContentDraft(options: LongContentDraftOptions) {
  const { store } = options;
  const pendingCanvasDraft = shallowRef<PendingCanvasDraft | null>(null);
  const canvasBaselineHtml = ref<string | null>(null);
  const canvasSaveInFlight = ref(false);
  const canvasSubmittedHtml = ref<string | null>(null);
  const selfSubmittedHtmls = new Map<string, Set<string>>();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let version = 0;
  let remapEpoch = 0;
  let inFlightNoteId = '';

  function submissionKey(namespace: string, id: string): string {
    return `${namespace}::${id}`;
  }

  function recordSelfSubmission(id: string, namespace: string, cleanHtml: string): void {
    const key = submissionKey(namespace, id);
    let set = selfSubmittedHtmls.get(key);
    if (!set) {
      set = new Set();
      selfSubmittedHtmls.set(key, set);
    }
    set.add(cleanHtml);
  }

  function isSelfSubmission(id: string, namespace: string, cleanHtml: string): boolean {
    if (canvasSaveInFlight.value && cleanHtml === canvasSubmittedHtml.value) return true;
    return Boolean(selfSubmittedHtmls.get(submissionKey(namespace, id))?.has(cleanHtml));
  }

  function isReportRecord(id: string): boolean {
    return options.isReportEntity ? options.isReportEntity(id) : options.reports;
  }

  function canvasDraftKey(id: string, reports = isReportRecord(id)): string {
    return `${reports ? 'report' : 'note'}-content:${id}`;
  }

  function resetPendingDraft(): void {
    pendingCanvasDraft.value = null;
    canvasBaselineHtml.value = null;
    selfSubmittedHtmls.clear();
    version += 1;
  }

  function recoverDraft(note: FreeNote, namespace: string, html: string, baseline: string | null): void {
    pendingCanvasDraft.value = { id: note.id, namespace, html, baseline, reports: isReportRecord(note.id), version: ++version };
  }

  // Called before a merged workspace is installed. Never let an old timer or
  // completion write the draft to the unrelated record that now owns its ID.
  function remapPendingNoteIds(remaps: Record<string, string>): void {
    if (options.reports) return;
    const draft = pendingCanvasDraft.value;
    const mapped = draft ? remaps[draft.id] : undefined;
    const movedInFlight = Boolean(inFlightNoteId && remaps[inFlightNoteId]);
    for (const [oldId, newId] of Object.entries(remaps)) {
      for (const key of Array.from(selfSubmittedHtmls.keys())) {
        const suffix = `::${oldId}`;
        if (!key.endsWith(suffix)) continue;
        const namespace = key.slice(0, key.length - suffix.length);
        const entries = selfSubmittedHtmls.get(key);
        selfSubmittedHtmls.delete(key);
        if (entries?.size) {
          const targetKey = submissionKey(namespace, newId);
          const targetSet = selfSubmittedHtmls.get(targetKey) ?? new Set<string>();
          for (const entry of entries) targetSet.add(entry);
          selfSubmittedHtmls.set(targetKey, targetSet);
        }
      }
    }
    if (mapped && draft) pendingCanvasDraft.value = { ...draft, id: mapped, version: ++version };
    if (mapped || movedInFlight) remapEpoch += 1;
    if (movedInFlight) inFlightNoteId = remaps[inFlightNoteId]!;
  }

  function queueLongCanvas(html: string, queueOptions?: { silentStatus?: boolean }): void {
    const note = options.activeNote.value;
    if (!note || options.isMeeting()) return;
    const namespace = getActiveDraftNamespace();
    if (namespace !== store.activeWorkspaceNamespace) return;
    const previous = pendingCanvasDraft.value?.id === note.id && pendingCanvasDraft.value.namespace === namespace ? pendingCanvasDraft.value : null;
    const draft: PendingCanvasDraft = {
      id: note.id, namespace, html, reports: isReportRecord(note.id), version: ++version,
      baseline: previous ? previous.baseline : canvasBaselineHtml.value ?? options.sanitize(note.contentHtml),
    };
    pendingCanvasDraft.value = draft;
    if (!queueOptions?.silentStatus) {
      options.status.value = '正在暂存';
    }
    void scheduleTextFormDraftWithStatus(canvasDraftKey(draft.id, draft.reports), {
      text: draft.html, ...(draft.baseline !== null ? { baseline: draft.baseline } : {}),
    }).then((ok) => {
      if (!ok && pendingCanvasDraft.value?.version === draft.version) options.status.value = '草稿暂存失败，请重试';
    });
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; flushPendingCanvas(); }, 250);
  }

  function flushPendingCanvas(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    const draft = pendingCanvasDraft.value;
    if (!draft || canvasSaveInFlight.value || store.workspaceReadBlocked || store.workspaceTransitionLabel ||
        draft.namespace !== getActiveDraftNamespace() || draft.namespace !== store.activeWorkspaceNamespace) return;
    const report = draft.reports ? store.reportSnapshots.find((entry) => entry.id === draft.id) : undefined;
    const note = draft.reports ? (report ? reportAsNote(report) : undefined) : store.notes.find((entry) => entry.id === draft.id);
    if (!note) return;
    const cleanHtml = options.sanitize(draft.html);
    const latest = options.sanitize(note.contentHtml);
    if (draft.baseline === null || (latest !== draft.baseline && latest !== cleanHtml)) {
      if (options.activeNoteId.value === draft.id) {
        options.conflict.value = true;
        options.status.value = '检测到外部修改，草稿已保留';
      }
      return;
    }
    canvasSaveInFlight.value = true;
    const epoch = remapEpoch;
    inFlightNoteId = draft.reports ? '' : draft.id;
    canvasSubmittedHtml.value = cleanHtml;
    recordSelfSubmission(draft.id, draft.namespace, cleanHtml);
    options.textLength.value = options.plainTextLength(cleanHtml);
    if (latest !== cleanHtml) {
      if (draft.reports) store.updateReport(draft.id, { contentHtml: cleanHtml });
      else store.updateNote(draft.id, { contentHtml: cleanHtml });
    }
    void store.flushPendingPersistence().then((ok) => {
      if (epoch !== remapEpoch) return;
      if (!ok) {
        if (options.activeNoteId.value === draft.id && draft.namespace === getActiveDraftNamespace()) options.status.value = '保存失败，草稿已保留';
        return;
      }
      if (draft.namespace !== getActiveDraftNamespace() || draft.namespace !== store.activeWorkspaceNamespace) return;
      const currentReport = draft.reports ? store.reportSnapshots.find((entry) => entry.id === draft.id) : undefined;
      const currentNote = draft.reports ? (currentReport ? reportAsNote(currentReport) : undefined) : store.notes.find((entry) => entry.id === draft.id);
      if (!currentNote || options.sanitize(currentNote.contentHtml) !== cleanHtml) return;
      const currentDraft = pendingCanvasDraft.value;
      if (currentDraft?.id === draft.id && currentDraft.namespace === draft.namespace && currentDraft.version !== draft.version) {
        currentDraft.baseline = cleanHtml;
        void scheduleTextFormDraftWithStatus(canvasDraftKey(currentDraft.id, currentDraft.reports), { text: currentDraft.html, baseline: cleanHtml });
        return;
      }
      const savedDraft = loadFormDraft<{ text?: string }>(canvasDraftKey(draft.id, draft.reports));
      if (savedDraft?.text === draft.html) clearFormDraft(canvasDraftKey(draft.id, draft.reports));
      if (currentDraft?.version === draft.version) {
        pendingCanvasDraft.value = null;
        selfSubmittedHtmls.delete(submissionKey(draft.namespace, draft.id));
      }
      if (options.activeNoteId.value === draft.id) {
        canvasBaselineHtml.value = cleanHtml;
        options.status.value = `已保存 · ${options.displayTime(currentNote.updatedAt)}`;
      }
    }).catch(() => {
      if (epoch !== remapEpoch) return;
      if (options.activeNoteId.value === draft.id && draft.namespace === getActiveDraftNamespace()) options.status.value = '保存失败，草稿已保留';
    }).finally(() => {
      canvasSaveInFlight.value = false;
      inFlightNoteId = '';
      canvasSubmittedHtml.value = null;
      if (pendingCanvasDraft.value && (pendingCanvasDraft.value.version !== draft.version || epoch !== remapEpoch) &&
          pendingCanvasDraft.value.namespace === getActiveDraftNamespace()) {
        saveTimer = setTimeout(() => { saveTimer = null; flushPendingCanvas(); }, 0);
      }
    });
  }

  return {
    pendingCanvasDraft, canvasBaselineHtml, canvasSaveInFlight, canvasSubmittedHtml,
    canvasDraftKey, resetPendingDraft, recoverDraft, remapPendingNoteIds,
    recordSelfSubmission, isSelfSubmission, queueLongCanvas, flushPendingCanvas,
  };
}
