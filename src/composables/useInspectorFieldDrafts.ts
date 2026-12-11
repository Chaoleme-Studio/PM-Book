import { computed, onBeforeUnmount, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, flushPendingFormDraftSaves, loadFormDraft, saveFormDraftWithStatus, scheduleFormDraftWithStatus } from '@/utils/drafts';
import type { WorkItem } from '@/types/pmbook';

export interface InspectorFieldDraft { value: string; base: string; submitted?: string; mentionSession?: string; peopleEpoch?: number }
const mentionSession = crypto.randomUUID();

/** Match the editor's @ boundary: email addresses are ordinary text. */
function hasMention(text: string): boolean {
  return /(?:^|[^a-zA-Z0-9._%+-])@[^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+/.test(text);
}

/** Keep each in-progress field independent of refreshed workspace values. */
export function useInspectorFieldDrafts<K extends string>(
  item: ComputedRef<WorkItem | null>,
  values: ComputedRef<Record<K, string>>,
  inputs: Record<K, Ref<string>>,
  valuesForItem: (item: WorkItem | null) => Record<K, string>,
) {
  const store = usePmBookStore();
  const keys = Object.keys(inputs) as K[];
  const entries = ref<Partial<Record<K, InspectorFieldDraft>>>({});
  const failures = shallowRef<Set<K>>(new Set());
  const draftWriteFailed = computed(() => failures.value.size > 0);
  watch(() => store.inspectorDraftFlushEpoch, () => {
    if (typeof window !== 'undefined' && window.desktop?.saveDraftFile) failures.value = new Set();
  }, { flush: 'sync' });
  const writeSequence = new Map<K, number>();
  let restoring = false;
  let loadedScope = '';
  let scopeVersion = 0;
  const scope = computed(() => `${store.activeWorkspaceNamespace}::${item.value?.id ?? ''}`);
  const draftKey = (id: string, key: K) => `item-field:${key}:${id}`;

  function markFailure(key: K, failed: boolean): void {
    const next = new Set(failures.value);
    if (failed) next.add(key); else next.delete(key);
    failures.value = next;
  }

  function persist(changed: K[]): void {
    const id = item.value?.id;
    if (!id || scope.value !== loadedScope) return;
    const version = scopeVersion;
    for (const key of changed) {
      const sequence = (writeSequence.get(key) ?? 0) + 1;
      writeSequence.set(key, sequence);
      const entry = entries.value[key];
      if (!entry) {
        if (loadFormDraft(draftKey(id, key))) clearFormDraft(draftKey(id, key));
        markFailure(key, false);
      } else {
        void scheduleFormDraftWithStatus(draftKey(id, key), entry).then((saved) => {
          if (version === scopeVersion && sequence === writeSequence.get(key)) markFailure(key, !saved);
        });
      }
    }
  }

  watch(scope, (nextScope) => {
    if (loadedScope && loadedScope !== nextScope) void flushPendingFormDraftSaves();
    restoring = true;
    try {
      scopeVersion += 1;
      writeSequence.clear();
      loadedScope = nextScope;
      const id = item.value?.id;
      const fields: Partial<Record<K, InspectorFieldDraft>> = {};
      for (const key of keys) {
        const entry = id ? loadFormDraft<InspectorFieldDraft>(draftKey(id, key)) : null;
        if (entry && typeof entry.value === 'string' && typeof entry.base === 'string' &&
            (entry.submitted === undefined || typeof entry.submitted === 'string')) fields[key] = entry;
        inputs[key].value = fields[key]?.value ?? values.value[key];
      }
      entries.value = fields;
      failures.value = new Set();
    } finally { restoring = false; }
  }, { immediate: true, flush: 'sync' });

  onBeforeUnmount(() => { void flushPendingFormDraftSaves(); });

  watch(values, (next) => {
    if (restoring || scope.value !== loadedScope) return;
    restoring = true;
    try { for (const key of keys) if (!entries.value[key]) inputs[key].value = next[key]; }
    finally { restoring = false; }
  }, { flush: 'sync' });

  watch(keys.map((key) => inputs[key]), () => {
    if (restoring || !item.value || scope.value !== loadedScope) return;
    const next = { ...entries.value };
    const changed: K[] = [];
    for (const key of keys) {
      const value = String(inputs[key].value ?? '');
      const previous = next[key];
      if (previous && previous.value !== value) {
        if (previous.submitted === undefined && value === previous.base && values.value[key] === previous.base) delete next[key];
        else next[key] = { ...previous, value, ...(!hasMention(value) ? { mentionSession, peopleEpoch: store.inspectorPeopleEpoch } : {}) };
        changed.push(key);
      } else if (!previous && value !== values.value[key]) {
        next[key] = { value, base: values.value[key], mentionSession, peopleEpoch: store.inspectorPeopleEpoch };
        changed.push(key);
      }
    }
    if (changed.length) { entries.value = next; persist(changed); }
  }, { flush: 'sync' });

  const conflicts = computed(() => keys.filter((key) => {
    const entry = entries.value[key];
    return Boolean(entry && item.value && values.value[key] !== entry.base && values.value[key] !== entry.value);
  }));
  const unconfirmedMentions = computed(() => keys.filter((key) => {
    const entry = entries.value[key];
    return Boolean(entry && hasMention(entry.value) &&
      (entry.mentionSession !== mentionSession || entry.peopleEpoch !== store.inspectorPeopleEpoch));
  }));

  function markSubmitted(keysToSubmit: K[]): Map<K, string> {
    const submitted = new Map<K, string>();
    const next = { ...entries.value };
    for (const key of keysToSubmit) {
      const entry = next[key];
      if (!entry) continue;
      submitted.set(key, entry.value);
      next[key] = { ...entry, submitted: entry.value };
    }
    entries.value = next;
    persist([...submitted.keys()]);
    return submitted;
  }

  function savedValue(saved: WorkItem, key: K): string {
    if (key === 'dueDate') return saved.dueDate ?? '';
    return valuesForItem(saved)[key];
  }

  function matchesSaved(key: K, submitted: string, saved: string): boolean {
    const left = submitted.trim(); const right = saved.trim();
    return left === right || (key === 'estimatedHours' && Boolean(left && right) && Number(left) === Number(right));
  }

  function clearCommitted(key: K, submitted: string): void {
    const entry = entries.value[key];
    if (!entry || !item.value || entry.submitted !== submitted) return;
    const saved = store.inspectorSavedItem(item.value.id);
    if (!saved || !matchesSaved(key, submitted, savedValue(saved, key))) return;
    const next = { ...entries.value };
    if (entry.value === submitted) {
      delete next[key];
      restoring = true;
      try { inputs[key].value = values.value[key]; } finally { restoring = false; }
    } else next[key] = { ...entry, base: savedValue(saved, key), submitted: undefined };
    entries.value = next;
    persist([key]);
  }

  // A retry can succeed after the original submit callback has already failed.
  watch(() => store.inspectorSavedEpoch, () => {
    for (const key of keys) {
      const submitted = entries.value[key]?.submitted;
      if (submitted !== undefined) clearCommitted(key, submitted);
    }
  }, { flush: 'sync' });

  /** A successful save may finish after the user opened another item. */
  function clearDetached(itemId: string, submitted: Map<K, string>): void {
    const saved = store.inspectorSavedItem(itemId);
    if (!saved) return;
    for (const [key, value] of submitted) {
      const entry = loadFormDraft<InspectorFieldDraft>(draftKey(itemId, key));
      if (!entry || entry.submitted !== value || !matchesSaved(key, value, savedValue(saved, key))) continue;
      if (entry.value === value) clearFormDraft(draftKey(itemId, key));
      else void saveFormDraftWithStatus(draftKey(itemId, key), { ...entry, base: savedValue(saved, key), submitted: undefined });
    }
  }

  function acceptDatabase(key: K): boolean {
    if (entries.value[key]?.submitted !== undefined) return false;
    restoring = true;
    try {
      inputs[key].value = values.value[key];
      const next = { ...entries.value }; delete next[key]; entries.value = next;
    } finally { restoring = false; }
    persist([key]);
    return true;
  }

  return { entries, conflicts, unconfirmedMentions, draftWriteFailed, markSubmitted, clearCommitted, clearDetached, acceptDatabase };
}
