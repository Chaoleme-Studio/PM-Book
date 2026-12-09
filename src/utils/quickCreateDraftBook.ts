// Drafts for quick creation belong to a workspace and a project. Keep a list
// per project so an ID remap can never overwrite another unsent draft.
export const QUICK_CREATE_BOOK_KEY = 'items-quick-create-book';
export const QUICK_CREATE_PREFS_KEY = 'items-quick-create-prefs';

export type QuickCreatePrefType = '需求' | '任务' | '会议';
export type QuickCreatePrefScope = 'in' | 'out';

export interface QuickCreatePrefs {
  type: QuickCreatePrefType;
  moduleId: string;
  scope: QuickCreatePrefScope;
  ownerId: string;
}

export const DEFAULT_QUICK_CREATE_PREFS: QuickCreatePrefs = {
  type: '需求',
  moduleId: '',
  scope: 'in',
  ownerId: 'U-ME',
};

export interface QuickCreateDraftForm {
  contextProjectId: string;
  meetingProjectId: string;
  moduleId: string;
  ownerId: string;
}

export interface QuickCreateDraftEntry {
  id: string;
  form: QuickCreateDraftForm;
  pending?: { submitted: QuickCreateDraftForm };
}

export function isQuickCreateDraftBook(value: unknown): value is Record<string, QuickCreateDraftEntry[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const isForm = (form: unknown): form is QuickCreateDraftForm => {
    if (!form || typeof form !== 'object' || Array.isArray(form)) return false;
    const fields = form as Record<string, unknown>;
    return ['contextProjectId', 'meetingProjectId', 'moduleId', 'ownerId'].every((key) => typeof fields[key] === 'string');
  };
  return Object.values(value).every((entries) => Array.isArray(entries) && entries.every((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const draft = entry as Record<string, unknown>;
    if (typeof draft.id !== 'string' || !draft.id || !isForm(draft.form)) return false;
    if (draft.pending === undefined) return true;
    return Boolean(draft.pending && typeof draft.pending === 'object' &&
      isForm((draft.pending as Record<string, unknown>).submitted));
  }));
}

export function remapQuickCreateDraftBook<T extends QuickCreateDraftEntry>(
  book: Record<string, T[]>, remaps: Record<string, Record<string, string>>,
): Record<string, T[]> {
  const result: Record<string, T[]> = {};
  const remapForm = <F extends QuickCreateDraftForm>(form: F): F => ({
    ...form,
    contextProjectId: remaps.projects?.[form.contextProjectId] ?? form.contextProjectId,
    meetingProjectId: remaps.projects?.[form.meetingProjectId] ?? form.meetingProjectId,
    moduleId: remaps.contractModules?.[form.moduleId] ?? form.moduleId,
    ownerId: remaps.people?.[form.ownerId] ?? form.ownerId,
  });
  for (const [oldProject, entries] of Object.entries(book)) {
    if (!Array.isArray(entries)) continue;
    const project = remaps.projects?.[oldProject] ?? oldProject;
    const dest = result[project] ?? (result[project] = []);
    for (const entry of entries) {
      if (!entry?.id || !entry.form) continue;
      dest.push({ ...entry, form: remapForm(entry.form), ...(entry.pending
        ? { pending: { ...entry.pending, submitted: remapForm(entry.pending.submitted) } }
        : {}) });
    }
  }
  return result;
}

export function isQuickCreatePrefsBook(value: unknown): value is Record<string, QuickCreatePrefs> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const prefs = entry as Record<string, unknown>;
    return (
      (prefs.type === '需求' || prefs.type === '任务' || prefs.type === '会议') &&
      typeof prefs.moduleId === 'string' &&
      (prefs.scope === 'in' || prefs.scope === 'out') &&
      typeof prefs.ownerId === 'string'
    );
  });
}

export function remapQuickCreatePrefsBook(
  prefsBook: Record<string, QuickCreatePrefs>,
  remaps: Record<string, Record<string, string>>,
): Record<string, QuickCreatePrefs> {
  const result: Record<string, QuickCreatePrefs> = {};
  for (const [oldProject, prefs] of Object.entries(prefsBook)) {
    if (!prefs || typeof prefs !== 'object') continue;
    const project = oldProject === '__ALL__' ? '__ALL__' : (remaps.projects?.[oldProject] ?? oldProject);
    result[project] = {
      type: prefs.type === '任务' || prefs.type === '会议' ? prefs.type : '需求',
      moduleId: remaps.contractModules?.[prefs.moduleId] ?? prefs.moduleId,
      scope: prefs.scope === 'out' ? 'out' : 'in',
      ownerId: remaps.people?.[prefs.ownerId] ?? prefs.ownerId,
    };
  }
  return result;
}
