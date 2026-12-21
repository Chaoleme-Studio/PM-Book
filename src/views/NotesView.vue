<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  Bold,
  Check,
  CheckSquare,
  Code,
  Folder,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  NotebookPen,
  Pin,
  Plus,
  Quote,
  RemoveFormatting,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { createTemporaryMentionPerson, displayMentionText, mentionPersonDescription } from '@/utils/mentions';
import { clearFormDraft, clearFormDraftForNamespace, clearFormDraftForNamespaceIfCurrent, flushPendingFormDraftSaves, getActiveDraftNamespace, loadFormDraft, saveFormDraftForNamespace, type ItemDraftRecovery } from '@/utils/drafts';
import type { FreeNote, Meeting, Person, ReportSnapshotEntry } from '@/types/pmbook';
import { isMeetingScopedNote, reportAsNote, reportKind, reportKindLabels, reportProjectAssignment, type ReportKind } from '@core/reports';
import { resolveMeetingWorklog } from '@core/meetingSchedule';
import MeetingMinutesEditor from '@/features/reports/MeetingMinutesEditor.vue';
import NoteAssociations from '@/features/reports/NoteAssociations.vue';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
import { useLongContentDraft } from '@/features/reports/useLongContentDraft';
import { pendingNoteMediaKey, pendingNoteMediaPastes, type PendingNoteMediaPaste } from '@/features/reports/noteMediaPaste';

const props = withDefaults(defineProps<{ reports?: boolean; selectedReportId?: string; meetingId?: string; embedded?: boolean }>(), { reports: false, selectedReportId: '', meetingId: '', embedded: false });

const store = usePmBookStore();

const searchQuery = ref('');
const projectFilter = ref<string>(props.meetingId ? '' : (store.activeTab.projectId ?? ''));
const noteToLink = ref('');
const activeNoteId = ref<string>(
  props.reports
    ? (props.selectedReportId || store.selectedReportId)
    : (props.embedded ? '' : store.selectedNoteId)
);
watch(() => store.selectedNoteId, (noteId) => {
  if (!props.reports && !props.embedded && noteId) {
    const note = store.notes.find((entry) => entry.id === noteId);
    if (note && !isMeetingScopedNote(note)) activeNoteId.value = noteId;
  }
});
watch(() => props.selectedReportId, (id) => {
  if (props.reports && id && (store.reportSnapshots.some((report) => report.id === id) || store.notes.some((note) => note.id === id && isMeetingScopedNote(note)))) {
    activeNoteId.value = id;
    store.selectedReportId = id;
  }
});

const titleDraft = ref('');
const tagsDraft = ref('');
const selectedExcerpt = ref('');
const selectedExcerptWithIds = ref('');
const plainTextLength = ref(0);
const lastSavedLabel = ref('已自动保存');

const titleInputRef = ref<HTMLInputElement | null>(null);
const tagsInputRef = ref<HTMLInputElement | null>(null);
const canvasWrapRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLDivElement | null>(null);
const linkInputRef = ref<HTMLInputElement | null>(null);
const lightboxRef = ref<HTMLDivElement | null>(null);

const linkPopoverOpen = ref(false);
const externalConflict = ref(false);
const linkUrlDraft = ref('');
let savedSelectionRange: Range | null = null;
const richMention = ref<{ node: Text; start: number; end: number; query: string; left: number; top: number } | null>(null);
let dismissedRichMention: { node: Text; start: number; end: number; query: string } | null = null;
const richMentionIndex = ref(0);
const richMentionNavigated = ref(false);
const richMentionComposing = ref(false);
const richMentionOptions = computed(() => {
  if (!richMention.value) return [];
  const query = richMention.value.query.toLocaleLowerCase();
  return [...store.activePeople].filter((person) => !person.temporary)
    .filter((person) => `${person.name} ${person.short} ${person.dept} ${person.title}`.toLocaleLowerCase().includes(query))
    .sort((a, b) => Number(Boolean(a.external)) - Number(Boolean(b.external)) || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 10);
});
const richExactMatches = computed(() => {
  const name = richMention.value?.query.trim().toLocaleLowerCase() ?? '';
  return name ? store.activePeople.filter((person) => person.name.trim().toLocaleLowerCase() === name) : [];
});

function updateRichMention(): void {
  if (richMentionComposing.value || !canvasRef.value) return;
  const selection = window.getSelection();
  if (!selection || !selection.isCollapsed || !selection.anchorNode || selection.anchorNode.nodeType !== Node.TEXT_NODE || !canvasRef.value.contains(selection.anchorNode)) {
    richMention.value = null;
    return;
  }
  const node = selection.anchorNode as Text;
  const end = selection.anchorOffset;
  // Mention search only needs the token immediately before the caret, not a
  // rescan of a potentially very large text node on every keypress.
  const offset = Math.max(0, end - 82);
  const before = node.data.slice(offset, end);
  const found = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]*)$/.exec(before);
  const start = found ? offset + found.index : -1;
  if (!found || (start > 0 && /[a-zA-Z0-9._%+-]/.test(node.data[start - 1]))) {
    richMention.value = null;
    dismissedRichMention = null;
    return;
  }
  if (dismissedRichMention && dismissedRichMention.node === node && dismissedRichMention.start === start && dismissedRichMention.end === end && dismissedRichMention.query === found[1]) return;
  dismissedRichMention = null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  const previous = richMention.value;
  if (!previous || previous.node !== node || previous.start !== start || previous.end !== end || previous.query !== found[1]) {
    richMentionIndex.value = 0;
    richMentionNavigated.value = false;
  }
  richMention.value = { node, start, end, query: found[1], left: Math.max(8, Math.min(rect.left, window.innerWidth - 300)), top: Math.min(rect.bottom + 5, window.innerHeight - 210) };
}

function insertRichMention(person: Person, separator = ' '): void {
  const current = richMention.value;
  const selection = window.getSelection();
  if (!current || !selection || !canvasRef.value?.contains(current.node)) return;
  const range = document.createRange();
  range.setStart(current.node, current.start);
  range.setEnd(current.node, current.end);
  range.deleteContents();
  const tag = document.createElement('span');
  tag.className = 'pm-mention';
  tag.dataset.personId = person.id;
  tag.contentEditable = 'false';
  tag.textContent = `@${person.name.trim()}`;
  const space = document.createTextNode(separator);
  range.insertNode(space);
  range.insertNode(tag);
  range.setStartAfter(space);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  richMention.value = null;
  canvasRef.value.focus();
  saveCanvasContent();
}

function handleRichMentionKeydown(event: KeyboardEvent): void {
  if (!richMention.value || richMentionComposing.value || event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    dismissedRichMention = richMention.value;
    richMention.value = null;
  } else if (richMentionOptions.value.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    richMentionIndex.value = (richMentionIndex.value + step + richMentionOptions.value.length) % richMentionOptions.value.length;
    richMentionNavigated.value = true;
  } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.metaKey && !event.ctrlKey && (richMentionOptions.value.length || richMention.value.query.trim())) {
    event.preventDefault();
    if (richMentionNavigated.value || (!richMention.value.query.trim() && richMentionOptions.value.length)) {
      insertRichMention(richMentionOptions.value[richMentionIndex.value]);
    } else if (richExactMatches.value.length === 1) {
      insertRichMention(richExactMatches.value[0]);
    } else if (richExactMatches.value.length === 0 && richMention.value.query.length <= 80) {
      insertRichMention(createTemporaryMentionPerson(richMention.value.query.trim()));
    }
  } else if (richMention.value.query.trim() && richMention.value.query.length <= 80 && /^[\s，。；、,.;:：!！?？]$/.test(event.key)) {
    event.preventDefault();
    const name = richMention.value.query.trim();
    insertRichMention(createTemporaryMentionPerson(name), event.key);
  }
}

// --------------------------------------------------------------------------
// Rich HTML Sanitizer (Preserves Feishu / Word / Notion / Web Formatting)
// --------------------------------------------------------------------------
const BLOCKED_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'noscript',
  'template',
  'svg',
  'math',
]);

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'div',
  'span',
  'br',
  'hr',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'ins',
  'mark',
  'small',
  'sub',
  'sup',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'blockquote',
  'pre',
  'code',
  'kbd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
  'a',
  'img',
  'figure',
  'figcaption',
]);

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) return true;
  // eslint-disable-next-line no-control-regex -- strip control chars to block obfuscated javascript:/data: URLs
  const lower = trimmed.toLowerCase().replace(/[\u0000-\u001F\s]+/g, '');
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('mailto:')
  );
}

function isSafeImgSrc(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'pmbook-media:' && url.hostname === 'asset' && !url.username && !url.password &&
      !url.port && !url.search && !url.hash && /^\/[a-f0-9-]{36}$/i.test(url.pathname);
  } catch {
    return false;
  }
}

const IMG_DATA_WIDTH_RE = /^(25%|35%|50%|60%|75%|85%|100%|\d{2,4}px)$/;
const IMG_PIXEL_WIDTH_RE = /^\d{2,4}$/;

function clampImgPixelWidth(value: number): number {
  return Math.max(80, Math.min(1600, Math.round(value)));
}

function sanitizeNode(node: Node, doc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (BLOCKED_TAGS.has(tag)) {
    return null;
  }

  if (!ALLOWED_TAGS.has(tag)) {
    const frag = doc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cleanChild = sanitizeNode(child, doc);
      if (cleanChild) frag.appendChild(cleanChild);
    }
    return frag;
  }

  const cleanEl = doc.createElement(tag);

  if (tag === 'span' && el.classList.contains('pm-mention')) {
    const personId = el.getAttribute('data-person-id') ?? '';
    if (/^[\w.-]{1,80}$/.test(personId)) {
      cleanEl.className = 'pm-mention';
      cleanEl.setAttribute('data-person-id', personId);
      cleanEl.setAttribute('contenteditable', 'false');
      const person = store.people.find((candidate) => candidate.id === personId);
      const display = person?.name.trim() || (el.textContent ?? '').replace(/\(U-[\w.-]+\)$/, '');
      cleanEl.textContent = person ? `@${display}` : display;
      return cleanEl;
    }
  } else if (tag === 'a') {
    const href = el.getAttribute('href') ?? '';
    if (isSafeHref(href)) {
      cleanEl.setAttribute('href', href.trim());
      cleanEl.setAttribute('target', '_blank');
      cleanEl.setAttribute('rel', 'noopener noreferrer');
    }
    const title = el.getAttribute('title');
    if (title) cleanEl.setAttribute('title', title);
  } else if (tag === 'img') {
    const src = el.getAttribute('src') ?? '';
    if (!isSafeImgSrc(src)) {
      return null;
    }
    cleanEl.setAttribute('src', src.trim());
    const alt = el.getAttribute('alt');
    if (alt) cleanEl.setAttribute('alt', alt);
    const title = el.getAttribute('title');
    if (title) cleanEl.setAttribute('title', title);

    const rawDataWidth = (el.getAttribute('data-img-width') ?? '').trim();
    const rawWidth = (el.getAttribute('width') ?? '').trim();
    if (IMG_DATA_WIDTH_RE.test(rawDataWidth)) {
      if (rawDataWidth.endsWith('px')) {
        const clamped = clampImgPixelWidth(Number.parseInt(rawDataWidth, 10));
        cleanEl.setAttribute('data-img-width', `${clamped}px`);
        cleanEl.setAttribute('width', String(clamped));
      } else {
        cleanEl.setAttribute('data-img-width', rawDataWidth);
      }
    } else if (IMG_PIXEL_WIDTH_RE.test(rawWidth)) {
      const clamped = clampImgPixelWidth(Number.parseInt(rawWidth, 10));
      cleanEl.setAttribute('width', String(clamped));
    }
  } else if (tag === 'td' || tag === 'th') {
    const colspan = el.getAttribute('colspan');
    const rowspan = el.getAttribute('rowspan');
    if (colspan && /^\d+$/.test(colspan)) cleanEl.setAttribute('colspan', colspan);
    if (rowspan && /^\d+$/.test(rowspan)) cleanEl.setAttribute('rowspan', rowspan);
  }

  for (const child of Array.from(el.childNodes)) {
    const cleanChild = sanitizeNode(child, doc);
    if (cleanChild) cleanEl.appendChild(cleanChild);
  }

  return cleanEl;
}

function sanitizeRichHtml(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  const parser = new DOMParser();
  const parsed = parser.parseFromString(rawHtml, 'text/html');
  const outDoc = document.implementation.createHTMLDocument('');
  const container = outDoc.createElement('div');

  for (const child of Array.from(parsed.body.childNodes)) {
    const clean = sanitizeNode(child, outDoc);
    if (clean) container.appendChild(clean);
  }

  return container.innerHTML;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlToPlainText(html: string, preserveMentions = false): string {
  if (!html) return '';
  const parser = new DOMParser();
  const parsed = parser.parseFromString(html, 'text/html');
  const blockTags = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'tr']);
  const parts: string[] = [];

  function walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const tag = element.tagName.toLowerCase();
    const personId = element.dataset.personId;
    if (tag === 'span' && element.classList.contains('pm-mention') && personId) {
      const person = store.people.find((candidate) => candidate.id === personId);
      const display = person ? `@${person.name.trim()}` : (element.textContent ?? '').replace(/\(U-[\w.-]+\)$/, '');
      if (display.startsWith('@')) {
        parts.push(preserveMentions ? `${display}(${personId})` : display);
        return;
      }
    }
    if (tag === 'br') {
      parts.push('\n');
      return;
    }
    for (const child of Array.from(node.childNodes)) {
      walk(child);
    }
    if (blockTags.has(tag)) {
      parts.push('\n');
    } else if (tag === 'td' || tag === 'th') {
      parts.push(' ');
    }
  }

  walk(parsed.body);
  return parts
    .join('')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// --------------------------------------------------------------------------
// Filtered & Sorted Notes List (Pinned-First)
// --------------------------------------------------------------------------
const MEETING_REPORT_PREFIX = 'meeting-minutes:';
function meetingReportKey(id: string): string { return `${MEETING_REPORT_PREFIX}${id}`; }
function hasMeetingMinutesContent(meeting: Meeting): boolean {
  if ((meeting.notesHtml ?? []).some((line) => line.trim().length > 0)) return true;
  if (activeNoteId.value === meetingReportKey(meeting.id)) return true;
  const draft = loadFormDraft<{ text?: string }>(`meeting-notes:${meeting.id}`);
  return Boolean(draft && typeof draft.text === 'string' && draft.text.trim().length > 0);
}
const meetingReportsByKey = computed(() => new Map(
  props.reports
    ? store.meetings.filter(hasMeetingMinutesContent).map((meeting) => [meetingReportKey(meeting.id), meeting] as const)
    : []
));
function meetingForReport(key: string): Meeting | undefined { return meetingReportsByKey.value.get(key); }
const meetingNotesForReportById = computed(() => new Map(
  props.reports
    ? store.notes.filter(isMeetingScopedNote).map((note) => [note.id, note] as const)
    : []
));
function meetingNoteForReport(id: string): FreeNote | undefined { return meetingNotesForReportById.value.get(id); }
function isReportEntry(id: string): boolean { return Boolean(props.reports && store.reportSnapshots.some((entry) => entry.id === id)); }
const visibleNotes = computed<FreeNote[]>(() => {
  if (!props.reports) return props.meetingId
    ? store.notes.filter((note) => (note.linkedMeetingIds ?? []).includes(props.meetingId))
    : store.notes.filter((note) => !isMeetingScopedNote(note));
  const meetings: FreeNote[] = store.meetings
    .filter(hasMeetingMinutesContent)
    .map((meeting) => ({
      id: meetingReportKey(meeting.id), title: meeting.title, projectId: meeting.projectId || '',
      tags: [], contentHtml: '', pinned: false, createdAt: meeting.createdAt || meeting.date, updatedAt: meeting.date,
    }));
  const meetingNotes = store.notes.filter(isMeetingScopedNote);
  return [...store.reportSnapshots.map(reportAsNote), ...meetings, ...meetingNotes];
});
const activeReport = computed(() => props.reports ? store.reportSnapshots.find((report) => report.id === activeNoteId.value) : undefined);
const activeMeetingReport = computed(() => props.reports ? meetingForReport(activeNoteId.value) : undefined);
const activeLinkedMeetingNote = computed(() => props.reports ? meetingNoteForReport(activeNoteId.value) : undefined);
const sourceProjects = computed(() => new Map(store.reportSnapshots.map((report) => [report.id, reportProjectAssignment(report).sourceProjectId])));
const activeSourceProject = computed(() => activeReport.value ? reportProjectAssignment(activeReport.value).sourceProjectId : '');
const reportKindFilter = ref<ReportKind | 'meeting' | ''>('');
const filteredNotes = computed<FreeNote[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const pf = projectFilter.value;

  const list = visibleNotes.value.filter((note) => {
    if (props.reports && reportKindFilter.value) {
      const meeting = meetingForReport(note.id);
      const meetingNote = meetingNoteForReport(note.id);
      if (reportKindFilter.value === 'meeting') {
        if (!meeting && !meetingNote) return false;
      } else {
        const report = store.reportSnapshots.find((entry) => entry.id === note.id);
        if (!report || reportKind(report) !== reportKindFilter.value) return false;
      }
    }
    if (pf === '__NONE__') {
      // A historical source project helps discovery, but is not an explicit assignment.
      if (note.projectId && (!props.reports || !sourceProjects.value.get(note.id))) return false;
    } else if (pf) {
      const meeting = meetingForReport(note.id);
      const linkedMeetingProjects = (note.linkedMeetingIds ?? []).flatMap((id) => {
        const entry = store.meetings.find((m) => m.id === id);
        return entry ? [entry.projectId, ...(entry.relatedProjectIds ?? [])] : [];
      });
      const relatedProjects = meeting ? (meeting.relatedProjectIds ?? []) : linkedMeetingProjects;
      if (note.projectId !== pf && !relatedProjects.includes(pf)) return false;
    }

    if (!q) return true;
    const titleMatch = note.title.toLowerCase().includes(q);
    const tagMatch = note.tags.some((t) => t.toLowerCase().includes(q));
    const projName = store.getProject(note.projectId)?.name.toLowerCase() ?? '';
    const projMatch = projName.includes(q);
    const meeting = meetingForReport(note.id);
    const bodyMatch = (meeting ? (meeting.notesHtml ?? []).join('\n') : htmlToPlainText(note.contentHtml)).toLowerCase().includes(q);
    return titleMatch || tagMatch || projMatch || bodyMatch;
  });

  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
});

const activeNote = computed<FreeNote | null>(
  () => visibleNotes.value.find((n) => n.id === activeNoteId.value) ?? null
);

const pendingMediaPaste = shallowRef<PendingNoteMediaPaste | null>(null);
const pendingMediaFragment = ref('');
const mediaPasteBusy = ref(false);
const mediaLayoutError = ref('');
const missingMedia = ref(false);
let mediaLayoutTimer: ReturnType<typeof setTimeout> | null = null;

function mediaKind(id = activeNoteId.value): 'note' | 'report' { return isReportEntry(id) ? 'report' : 'note'; }
function mediaDraftKey(ownerId: string): string { return `note-media-pending:${mediaKind()}:${ownerId}`; }
function mediaWorkspaceUid(namespace: string): string {
  const match = /^(?:prod|sample):(.+)$/.exec(namespace);
  if (!match) throw new Error('工作区尚未准备好，请稍后重试。');
  return match[1];
}

function noteMediaProject(note: FreeNote): { projectId: string; error?: string } {
  if (note.projectId) return { projectId: note.projectId };
  const projects = new Set<string>();
  for (const id of note.linkedItemIds ?? []) {
    const item = store.workItems.find((entry) => entry.id === id);
    if (item?.projectId) projects.add(item.projectId);
    for (const projectId of item?.relatedProjectIds ?? []) if (projectId) projects.add(projectId);
  }
  for (const id of note.linkedMeetingIds ?? []) {
    const meeting = store.meetings.find((entry) => entry.id === id);
    if (meeting?.projectId) projects.add(meeting.projectId);
    for (const projectId of meeting?.relatedProjectIds ?? []) if (projectId) projects.add(projectId);
  }
  if (props.meetingId) {
    const meeting = store.meetings.find((entry) => entry.id === props.meetingId);
    if (meeting?.projectId) projects.add(meeting.projectId);
    for (const projectId of meeting?.relatedProjectIds ?? []) if (projectId) projects.add(projectId);
  }
  if (projects.size > 1) return { projectId: '', error: '笔记关联了多个项目，请先在上方选择图片所属项目。' };
  return { projectId: [...projects][0] ?? '' };
}

function syncPendingMediaState(): void {
  const namespace = getActiveDraftNamespace();
  const id = activeNoteId.value;
  const key = id ? pendingNoteMediaKey(namespace, mediaKind(), id) : '';
  const saved = id ? loadFormDraft<{ html?: string; pending?: boolean; saved?: Record<string, { src: string; name: string }>; stageIds?: string[] }>(mediaDraftKey(id)) : null;
  if (id && saved?.pending && typeof saved.html === 'string' && Array.isArray(saved.stageIds) && !pendingNoteMediaPastes.has(key)) {
    pendingNoteMediaPastes.set(key, { namespace, ownerId: id, kind: mediaKind(), html: saved.html, files: [],
      saved: saved.saved ?? {}, stageIds: saved.stageIds, range: null, running: false, generation: 0, staged: true, durable: true });
  }
  pendingMediaPaste.value = id ? pendingNoteMediaPastes.get(key) ?? null : null;
  pendingMediaFragment.value = !saved?.pending && typeof saved?.html === 'string' ? saved.html : '';
  missingMedia.value = false;
  mediaLayoutError.value = '';
}
watch([activeNoteId, () => store.activeWorkspaceNamespace], syncPendingMediaState, { immediate: true, flush: 'post' });

async function syncMediaLayout(): Promise<void> {
  const note = activeNote.value;
  const relocate = window.desktop?.relocateNoteMedia;
  if (!note || !relocate || activeMeetingReport.value || store.workspaceReadBlocked || store.workspaceTransitionLabel) return;
  const namespace = getActiveDraftNamespace();
  const project = noteMediaProject(note);
  const expectedTitle = note.title;
  if (project.error) { mediaLayoutError.value = project.error; return; }
  try {
    const workspaceUid = mediaWorkspaceUid(namespace);
    if (!await store.flushPendingPersistence() || namespace !== store.activeWorkspaceNamespace || note.id !== activeNote.value?.id) return;
    if (activeNote.value.title !== expectedTitle || noteMediaProject(activeNote.value).projectId !== project.projectId) {
      scheduleMediaLayout();
      return;
    }
    const version = store.getPersistedWorkspaceVersion();
    if (!version || version.workspaceUid !== workspaceUid) return;
    const result = await relocate({ workspaceUid, expectedRevision: version.revision, kind: mediaKind(), ownerId: note.id, projectId: project.projectId });
    if (namespace !== store.activeWorkspaceNamespace || note.id !== activeNote.value?.id) return;
    if (activeNote.value.title !== expectedTitle || noteMediaProject(activeNote.value).projectId !== project.projectId) scheduleMediaLayout();
    await adoptReferencedMedia(note.id, namespace, project.projectId);
    mediaLayoutError.value = result.cleanupWarnings.length ? '媒体已移动，部分原文件未能清理。' : '';
  } catch (error) {
    if (namespace === store.activeWorkspaceNamespace && note.id === activeNote.value?.id) {
      mediaLayoutError.value = `媒体目录未同步：${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

// A report conflict copy or rich-text paste can refer to another note's asset.
// Give each owner its own copy so changing project does not leave the image in
// an unrelated project's media directory. Never overwrite a newer editor draft.
async function adoptReferencedMedia(ownerId: string, namespace: string, projectId: string): Promise<void> {
  const copy = window.desktop?.copyNoteMedia;
  const note = activeNote.value;
  if (!copy || !note || note.id !== ownerId) return;
  if (mediaPasteBusy.value || pendingCanvasDraft.value || canvasSaveInFlight.value) { scheduleMediaLayout(); return; }
  const original = note.contentHtml;
  const doc = new DOMParser().parseFromString(original, 'text/html');
  const images = Array.from(doc.body.querySelectorAll('img')).filter((image) =>
    /^pmbook-media:\/\/asset\//i.test((image.getAttribute('src') ?? '').trim()));
  if (!images.length) return;
  const version = store.getPersistedWorkspaceVersion();
  if (!version || version.workspaceUid !== mediaWorkspaceUid(namespace)) { scheduleMediaLayout(); return; }
  const remapped = new Map<string, string>();
  for (const image of images) {
    const source = image.getAttribute('src')!.trim();
    let destination = remapped.get(source);
    if (!destination) {
      const copied = await copy({ workspaceUid: version.workspaceUid, expectedRevision: version.revision,
        kind: mediaKind(), ownerId, projectId, source });
      destination = copied.src;
      remapped.set(source, destination);
    }
    image.setAttribute('src', destination);
  }
  if (![...remapped].some(([source, destination]) => source !== destination)) return;
  if (namespace !== store.activeWorkspaceNamespace || activeNote.value?.id !== ownerId ||
      activeNote.value.contentHtml !== original || noteMediaProject(activeNote.value).projectId !== projectId ||
      pendingCanvasDraft.value || canvasSaveInFlight.value || mediaPasteBusy.value) {
    scheduleMediaLayout();
    return;
  }
  const canvas = canvasRef.value;
  if (canvas && sanitizeRichHtml(canvas.innerHTML) !== sanitizeRichHtml(original)) {
    scheduleMediaLayout();
    return;
  }
  const html = sanitizeRichHtml(doc.body.innerHTML);
  if (isReportEntry(ownerId)) store.updateReport(ownerId, { contentHtml: html });
  else store.updateNote(ownerId, { contentHtml: html });
  if (canvas) {
    for (const image of Array.from(canvas.querySelectorAll('img'))) {
      const source = (image.getAttribute('src') ?? '').trim();
      const destination = remapped.get(source);
      if (destination) image.setAttribute('src', destination);
    }
  }
  if (!await store.flushPendingPersistence()) throw new Error('图片副本已保存，但正文更新尚未保存，请重试。');
}

function scheduleMediaLayout(): void {
  if (mediaLayoutTimer) clearTimeout(mediaLayoutTimer);
  mediaLayoutTimer = setTimeout(() => { mediaLayoutTimer = null; void syncMediaLayout(); }, 800);
}

watch(() => {
  const note = activeNote.value;
  if (!note) return '';
  const project = noteMediaProject(note);
  return JSON.stringify([note.id, note.title, note.projectId, note.linkedItemIds ?? [], note.linkedMeetingIds ?? [], project,
    project.projectId ? store.getProject(project.projectId)?.rootPath ?? '' : '']);
}, scheduleMediaLayout, { flush: 'post', immediate: true });

const noteDraftRecoveries = ref<ItemDraftRecovery[]>([]);
watch([() => activeNote.value?.id, () => store.activeWorkspaceNamespace], ([id]) => {
  const drafts = id && !props.reports ? loadFormDraft<ItemDraftRecovery[]>(`note-draft-recovery:${id}`) : null;
  noteDraftRecoveries.value = Array.isArray(drafts) ? drafts : [];
}, { immediate: true, flush: 'sync' });
function noteRecoverySource(entry: ItemDraftRecovery): string {
  if (typeof entry.payload === 'string') return entry.payload;
  if (entry.payload && typeof entry.payload === 'object' && 'text' in entry.payload) return String((entry.payload as { text?: unknown }).text ?? '');
  return JSON.stringify(entry.payload, null, 2) ?? '';
}

const {
  pendingCanvasDraft, canvasBaselineHtml, canvasSaveInFlight,
  canvasDraftKey, resetPendingDraft, recoverDraft, remapPendingNoteIds,
  recordSelfSubmission, isSelfSubmission, queueLongCanvas, flushPendingCanvas,
} = useLongContentDraft({
  store, reports: props.reports, isReportEntity: isReportEntry, activeNote, activeNoteId,
  isMeeting: () => Boolean(activeMeetingReport.value),
  sanitize: sanitizeRichHtml, plainTextLength: (html) => htmlToPlainText(html).length,
  displayTime: displayNoteTime, textLength: plainTextLength, status: lastSavedLabel, conflict: externalConflict,
});

const mentionNames = computed(() => store.people.map((person) => `${person.id}\u0000${person.name}`).join('\n'));
watch(mentionNames, () => {
  for (const element of Array.from(canvasRef.value?.querySelectorAll<HTMLElement>('.pm-mention[data-person-id]') ?? [])) {
    const person = store.people.find((candidate) => candidate.id === element.dataset.personId);
    if (person) element.textContent = `@${person.name.trim()}`;
  }
});
const notePreviewCache = new Map<string, { content: string; lines?: string[]; mentionNames: string; preview: string }>();
function getNotePreview(note: FreeNote): string {
  const meeting = meetingForReport(note.id);
  const cached = notePreviewCache.get(note.id);
  if (cached && cached.content === note.contentHtml && cached.lines === meeting?.notesHtml && cached.mentionNames === mentionNames.value) return cached.preview;
  const text = (meeting ? displayMentionText((meeting.notesHtml ?? []).join('\n'), store.people) : htmlToPlainText(note.contentHtml)).replace(/\s+/g, ' ').trim();
  const preview = !text
    ? meeting ? '暂无会议纪要' : '暂无正文，支持直接粘贴网页 / 飞书 / Word / Notion 富文本…'
    : text.length > 64 ? `${text.slice(0, 64)}…` : text;
  notePreviewCache.set(note.id, { content: note.contentHtml, lines: meeting?.notesHtml, mentionNames: mentionNames.value, preview });
  return preview;
}

function displayNoteTime(value: string): string {
  if (!props.reports || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The source is a snapshot: never re-resolve its date from later meeting edits.
function snapshotMeetingText(entry: ReportSnapshotEntry): string {
  const info = resolveMeetingWorklog(entry, []);
  const id = entry.meetingTitle && entry.meetingId ? `（${entry.meetingId}）` : '';
  const date = info.date ? `${info.dateLabel} ${info.date}` : info.dateLabel;
  const original = info.dateLabel === '场次' && entry.meetingOccurrenceDate && entry.meetingOccurrenceDate !== info.date
    ? `（原场次 ${entry.meetingOccurrenceDate}）` : '';
  return `${info.title}${id} · ${date}${original}`;
}

// --------------------------------------------------------------------------
// Image Selection, Resize Toolbar, Drag Handle & Lightbox Preview
// --------------------------------------------------------------------------
const IMG_WIDTH_PRESETS = [
  { label: '小 (35%)', value: '35%' },
  { label: '适中 (60%)', value: '60%' },
  { label: '大 (85%)', value: '85%' },
  { label: '撑满 (100%)', value: '100%' },
  { label: '默认适屏', value: '' },
] as const;

const selectedImgEl = ref<HTMLImageElement | null>(null);
const selectedImgState = ref<{
  dataWidth: string;
  pixelWidth: number | null;
  top: number;
  left: number;
} | null>(null);
const lightboxImage = ref<{ src: string; alt: string } | null>(null);
let activeDragCleanup: (() => void) | null = null;

const imgToolbarStyle = computed(() => {
  if (!selectedImgState.value) return {};
  return {
    top: `${selectedImgState.value.top}px`,
    left: `${selectedImgState.value.left}px`,
  };
});

function computeImgToolbarCoords(img: HTMLImageElement): { top: number; left: number } {
  const wrap = canvasWrapRef.value;
  if (!wrap) return { top: 8, left: 12 };
  const wrapRect = wrap.getBoundingClientRect();
  const imgRect = img.getBoundingClientRect();
  const wrapWidth = wrapRect.width > 0 ? wrapRect.width : 640;
  const rawTop = imgRect.top - wrapRect.top - 42;
  const top = rawTop >= 8 ? rawTop : Math.max(8, Math.min(imgRect.bottom - wrapRect.top + 8, Math.max(8, (wrapRect.height || 400) - 44)));
  const left = Math.max(12, Math.min(imgRect.left - wrapRect.left, Math.max(12, wrapWidth - 460)));
  return { top: Math.round(top), left: Math.round(left) };
}

function syncSelectedImgState(): void {
  const img = selectedImgEl.value;
  if (!img || !canvasRef.value?.contains(img)) {
    selectedImgState.value = null;
    selectedImgEl.value = null;
    return;
  }
  const dataWidth = (img.getAttribute('data-img-width') ?? '').trim();
  const widthAttr = Number.parseInt(img.getAttribute('width') ?? '', 10);
  const pixelWidth = Number.isFinite(widthAttr) && widthAttr > 0 ? widthAttr : null;
  const coords = computeImgToolbarCoords(img);
  selectedImgState.value = {
    dataWidth,
    pixelWidth,
    top: coords.top,
    left: coords.left,
  };
}

function clearSelectedImage(): void {
  cleanupImageDrag();
  if (canvasRef.value) {
    for (const el of Array.from(canvasRef.value.querySelectorAll('img[data-img-selected]'))) {
      el.removeAttribute('data-img-selected');
    }
  }
  if (selectedImgEl.value) {
    selectedImgEl.value.removeAttribute('data-img-selected');
  }
  selectedImgEl.value = null;
  selectedImgState.value = null;
}

function selectCanvasImage(img: HTMLImageElement): void {
  if (!canvasRef.value?.contains(img)) return;
  if (selectedImgEl.value && selectedImgEl.value !== img) {
    selectedImgEl.value.removeAttribute('data-img-selected');
  }
  for (const el of Array.from(canvasRef.value.querySelectorAll('img[data-img-selected]'))) {
    if (el !== img) el.removeAttribute('data-img-selected');
  }
  img.setAttribute('data-img-selected', 'true');
  selectedImgEl.value = img;
  syncSelectedImgState();
}

function applyImageWidthPreset(presetValue: string): void {
  const img = selectedImgEl.value;
  if (!img || !canvasRef.value?.contains(img)) {
    clearSelectedImage();
    return;
  }
  if (!presetValue) {
    img.removeAttribute('data-img-width');
    img.removeAttribute('width');
  } else if (presetValue.endsWith('%')) {
    img.setAttribute('data-img-width', presetValue);
    img.removeAttribute('width');
  } else if (presetValue.endsWith('px')) {
    const px = clampImgPixelWidth(Number.parseInt(presetValue, 10));
    img.setAttribute('data-img-width', `${px}px`);
    img.setAttribute('width', String(px));
  }
  syncSelectedImgState();
  saveCanvasContent();
}

function cleanupImageDrag(): void {
  if (activeDragCleanup) {
    activeDragCleanup();
    activeDragCleanup = null;
  }
}

function startImageDrag(e: PointerEvent | MouseEvent): void {
  const img = selectedImgEl.value;
  if (!img || !canvasRef.value?.contains(img) || activeDragCleanup) return;
  const startX = e.clientX;
  const rect = img.getBoundingClientRect();
  const rawWidth = (img.getAttribute('width') ?? '').trim();
  const rawDataWidth = (img.getAttribute('data-img-width') ?? '').trim();
  const pxAttr = IMG_PIXEL_WIDTH_RE.test(rawWidth)
    ? Number.parseInt(rawWidth, 10)
    : rawDataWidth.endsWith('px')
      ? Number.parseInt(rawDataWidth, 10)
      : Number.NaN;
  const pctMatch = /^(\d+)%$/.exec(rawDataWidth);
  const wrapWidth = canvasWrapRef.value?.getBoundingClientRect().width || 600;
  const startWidth = rect.width > 0
    ? rect.width
    : Number.isFinite(pxAttr) && pxAttr > 0
      ? pxAttr
      : pctMatch
        ? Math.round((wrapWidth * Number.parseInt(pctMatch[1], 10)) / 100)
        : img.naturalWidth > 0
          ? Math.min(img.naturalWidth, 520)
          : 360;

  const onMove = (ev: PointerEvent | MouseEvent): void => {
    const nextWidth = Math.max(120, Math.min(1200, Math.round(startWidth + (ev.clientX - startX))));
    img.setAttribute('data-img-width', `${nextWidth}px`);
    img.setAttribute('width', String(nextWidth));
    syncSelectedImgState();
  };

  const onEnd = (): void => {
    cleanupImageDrag();
    syncSelectedImgState();
    saveCanvasContent();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('mouseup', onEnd);
  activeDragCleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('mouseup', onEnd);
  };
}

function openImageLightbox(img: HTMLImageElement): void {
  const src = (img.getAttribute('src') ?? img.src ?? '').trim();
  if (!src || !isSafeImgSrc(src)) return;
  const alt = (img.getAttribute('alt') ?? '').trim() || '图片预览';
  lightboxImage.value = { src, alt };
  void nextTick(() => {
    lightboxRef.value?.focus();
  });
}

function openSelectedLightbox(): void {
  if (selectedImgEl.value) openImageLightbox(selectedImgEl.value);
}

function closeLightbox(): void {
  lightboxImage.value = null;
}

function handleCanvasClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  if (target && target.tagName === 'IMG') {
    selectCanvasImage(target as HTMLImageElement);
  } else {
    clearSelectedImage();
  }
}

function handleCanvasDblClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  if (target && target.tagName === 'IMG') {
    openImageLightbox(target as HTMLImageElement);
  }
}

function handleCanvasScroll(): void {
  if (selectedImgEl.value) syncSelectedImgState();
}

function handleDocumentMouseDown(e: MouseEvent): void {
  if (!selectedImgEl.value) return;
  const target = e.target as Node | null;
  if (target && canvasWrapRef.value?.contains(target)) return;
  clearSelectedImage();
}

function handleWindowKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && lightboxImage.value) {
    e.preventDefault();
    e.stopPropagation();
    closeLightbox();
  }
}

// --------------------------------------------------------------------------
// Editor Synchronization
// --------------------------------------------------------------------------
async function loadActiveNoteIntoEditor(note: FreeNote | null): Promise<void> {
  externalConflict.value = false;
  selectedExcerpt.value = '';
  selectedExcerptWithIds.value = '';
  linkPopoverOpen.value = false;
  linkUrlDraft.value = '';
  savedSelectionRange = null;
  clearSelectedImage();
  closeLightbox();
  const namespace = getActiveDraftNamespace();
  const noteId = note?.id ?? '';
  resetPendingDraft();

  if (!note) {
    titleDraft.value = '';
    tagsDraft.value = '';
    plainTextLength.value = 0;
    await nextTick();
    if (activeNoteId.value === noteId && getActiveDraftNamespace() === namespace && canvasRef.value) canvasRef.value.innerHTML = '';
    return;
  }

  titleDraft.value = note.title;
  tagsDraft.value = note.tags.join(', ');
  const safeHtml = sanitizeRichHtml(note.contentHtml);
  const saved = loadFormDraft<{ text?: string; baseline?: string }>(canvasDraftKey(note.id));
  const recovered = typeof saved?.text === 'string' ? sanitizeRichHtml(saved.text) : '';
  const hasRecovered = typeof saved?.text === 'string' && recovered !== safeHtml;
  const baseline = typeof saved?.baseline === 'string' ? saved.baseline : null;
  const editorHtml = hasRecovered ? recovered : safeHtml;
  canvasBaselineHtml.value = hasRecovered ? baseline : safeHtml;
  if (hasRecovered) {
    recoverDraft(note, namespace, saved!.text!, baseline);
    externalConflict.value = baseline === null || baseline !== safeHtml;
  }
  plainTextLength.value = htmlToPlainText(editorHtml).length;
  lastSavedLabel.value = `更新于 ${displayNoteTime(note.updatedAt)}`;
  if (hasRecovered) lastSavedLabel.value = externalConflict.value ? '检测到外部修改，草稿已保留' : '已恢复未保存草稿';

  await nextTick();
  if (activeNoteId.value === noteId && getActiveDraftNamespace() === namespace && canvasRef.value) {
    canvasRef.value.innerHTML = editorHtml;
  }
}

let remappingNoteId = false;
watch(activeNoteId, (next, previous) => {
  if (next !== previous && !remappingNoteId) flushPendingCanvas();
}, { flush: 'sync' });

const stopNoteRemap = (store as typeof store & {
  onBeforeNoteIdRemap?: (listener: (remaps: Record<string, string>) => void) => () => void;
}).onBeforeNoteIdRemap?.((remaps) => {
  if (props.reports) return;
  remapPendingNoteIds(remaps);
  const namespace = getActiveDraftNamespace();
  for (const [oldId, newId] of Object.entries(remaps)) {
    const oldKey = pendingNoteMediaKey(namespace, 'note', oldId);
    const job = pendingNoteMediaPastes.get(oldKey);
    if (!job) continue;
    pendingNoteMediaPastes.delete(oldKey);
    job.ownerId = newId;
    job.generation += 1;
    job.saved = {};
    pendingNoteMediaPastes.set(pendingNoteMediaKey(namespace, 'note', newId), job);
    if (job.staged) void persistPendingMediaJob(job).then(() => {
      clearFormDraftForNamespace(namespace, `note-media-pending:note:${oldId}`);
    }).catch(() => { job.durable = false; });
  }
  const nextId = remaps[activeNoteId.value];
  if (!nextId) return;
  remappingNoteId = true;
  try { activeNoteId.value = nextId; } finally { remappingNoteId = false; }
});

watch(
  activeNoteId,
  () => {
    if (activeMeetingReport.value) return;
    void loadActiveNoteIntoEditor(activeNote.value);
  },
  { flush: 'post' }
);

// A different workspace may contain the same note ID. Reload its own content
// and draft even if the selected ID happens to remain unchanged.
watch(() => store.activeWorkspaceNamespace, (namespace, previous) => {
  if (namespace === previous) return;
  resetPendingDraft();
  if (!activeMeetingReport.value) void loadActiveNoteIntoEditor(activeNote.value);
}, { flush: 'post' });

// A remapped selection can temporarily have no object while a workspace load
// is blocked. When the record arrives, load its own recovered draft once.
watch(() => activeNote.value?.id ?? '', (next, previous) => {
  if (next && !previous && next === activeNoteId.value && !activeMeetingReport.value) {
    void loadActiveNoteIntoEditor(activeNote.value);
  }
}, { flush: 'post' });

// A blocked refresh can consume the idle timer while keeping the draft.
// Once the workspace is readable again, retry against the restored record.
watch(() => store.workspaceReadBlocked, (blocked, previous) => {
  if (previous && !blocked) void nextTick(() => flushPendingCanvas());
}, { flush: 'post' });

watch(
  () =>
    activeNote.value
      ? ([
          activeNote.value.id,
          activeNote.value.title,
          activeNote.value.contentHtml,
          activeNote.value.tags.join('\u0000'),
          activeNote.value.updatedAt,
        ] as const)
      : null,
  (next, prev) => {
    if (!next || !prev || next[0] !== prev[0]) return;
    if (activeMeetingReport.value) return;
    const note = activeNote.value;
    if (!note) return;
    const safeHtml = sanitizeRichHtml(note.contentHtml);
    const joinedTags = note.tags.join(', ');
    if (pendingCanvasDraft.value?.id === note.id && pendingCanvasDraft.value.namespace === getActiveDraftNamespace()) {
      if ((pendingCanvasDraft.value.baseline === null || safeHtml !== pendingCanvasDraft.value.baseline) &&
          !isSelfSubmission(note.id, getActiveDraftNamespace(), safeHtml)) {
        externalConflict.value = true;
        lastSavedLabel.value = '检测到外部修改，草稿已保留';
      }
      if (document.activeElement !== titleInputRef.value) titleDraft.value = note.title;
      if (document.activeElement !== tagsInputRef.value) tagsDraft.value = joinedTags;
      return;
    }
    const focusedConflict = props.reports && (
      (document.activeElement === canvasRef.value && canvasRef.value && sanitizeRichHtml(canvasRef.value.innerHTML) !== safeHtml) ||
      (document.activeElement === titleInputRef.value && titleDraft.value !== note.title) ||
      (document.activeElement === tagsInputRef.value && tagsDraft.value !== joinedTags && next[3] !== prev[3])
    );
    if (focusedConflict || externalConflict.value) {
      externalConflict.value = true;
      lastSavedLabel.value = '检测到外部修改';
      return;
    }
    if (document.activeElement !== titleInputRef.value) titleDraft.value = note.title;
    if (document.activeElement !== tagsInputRef.value) tagsDraft.value = joinedTags;
    canvasBaselineHtml.value = safeHtml;
    plainTextLength.value = htmlToPlainText(safeHtml).length;
    lastSavedLabel.value = `更新于 ${displayNoteTime(note.updatedAt)}`;
    if (canvasRef.value && document.activeElement !== canvasRef.value && sanitizeRichHtml(canvasRef.value.innerHTML) !== safeHtml) {
      clearSelectedImage();
      canvasRef.value.innerHTML = safeHtml;
    }
  },
  { flush: 'post' }
);

watch([projectFilter, searchQuery, reportKindFilter], () => {
  if (activeNoteId.value && !filteredNotes.value.some((n) => n.id === activeNoteId.value)) {
    activeNoteId.value = filteredNotes.value[0]?.id ?? '';
  }
});

watch(
  filteredNotes,
  (list) => {
    const isEditingActive =
      document.activeElement === canvasRef.value ||
      document.activeElement === titleInputRef.value;
    if (
      activeNoteId.value &&
      (list.some((n) => n.id === activeNoteId.value) ||
        (isEditingActive && visibleNotes.value.some((n) => n.id === activeNoteId.value)))
    ) {
      return;
    }
    activeNoteId.value = list[0]?.id ?? '';
  },
  { immediate: true }
);

watch(
  () => store.activeTab.projectId,
  (pid) => {
    if (!props.meetingId) projectFilter.value = pid ?? '';
  }
);

watch(() => props.meetingId, () => {
  flushPendingCanvas();
  activeNoteId.value = '';
  projectFilter.value = '';
  searchQuery.value = '';
  noteToLink.value = '';
}, { flush: 'sync' });

onMounted(() => {
  document.addEventListener('mousedown', handleDocumentMouseDown);
  window.addEventListener('keydown', handleWindowKeydown);
  window.addEventListener('pagehide', flushEditorOnExit);
  if (!activeNoteId.value && filteredNotes.value[0]) {
    activeNoteId.value = filteredNotes.value[0].id;
  } else if (activeNote.value && !activeMeetingReport.value) {
    void loadActiveNoteIntoEditor(activeNote.value);
  }
});

onBeforeUnmount(() => {
  if (mediaLayoutTimer) {
    clearTimeout(mediaLayoutTimer);
    mediaLayoutTimer = null;
    void syncMediaLayout();
  }
  stopNoteRemap?.();
  flushEditorOnExit();
  void flushPendingFormDraftSaves();
  cleanupImageDrag();
  document.removeEventListener('mousedown', handleDocumentMouseDown);
  window.removeEventListener('keydown', handleWindowKeydown);
  window.removeEventListener('pagehide', flushEditorOnExit);
});

// --------------------------------------------------------------------------
// Note CRUD & Auto-Save Handlers
// --------------------------------------------------------------------------
async function handleCreateNote(): Promise<void> {
  const targetProjectId =
    projectFilter.value && projectFilter.value !== '__NONE__'
      ? projectFilter.value
      : (store.activeTab.projectId ?? '');
  const selectedKind = reportKindFilter.value;
  const kind: ReportKind = selectedKind === 'meeting' || !selectedKind ? 'weekly' : selectedKind;
  if (reportKindFilter.value === 'meeting') reportKindFilter.value = '';
  const meeting = props.meetingId ? store.meetings.find((entry) => entry.id === props.meetingId) : undefined;
  const noteInput = {
    projectId: targetProjectId || meeting?.projectId || '',
    noteScope: (props.meetingId ? 'meeting' : 'free') as 'free' | 'meeting',
    ...(props.meetingId ? { linkedMeetingIds: [props.meetingId] } : {}),
  };
  const created = props.reports
    ? store.createReport({ projectId: targetProjectId, kind })
    : store.createNote(noteInput);
  if (!created) return;
  activeNoteId.value = created.id;
  if (props.reports) store.selectedReportId = created.id;
  else if (!props.embedded) store.selectedNoteId = created.id;
  await nextTick();
  titleInputRef.value?.focus();
  titleInputRef.value?.select();
}

function handleSelectNote(noteId: string): void {
  if (activeNoteId.value === noteId) return;
  activeNoteId.value = noteId;
  if (props.reports) store.selectedReportId = noteId;
  else if (!props.embedded) store.selectedNoteId = noteId;
}

const availableNotesToLink = computed(() => props.meetingId
  ? store.notes.filter((note) => !(note.linkedMeetingIds ?? []).includes(props.meetingId))
  : []);
const availableNoteLinkOptions = computed<SearchableSelectOption[]>(() =>
  availableNotesToLink.value.map((note) => ({
    value: note.id,
    label: note.title || '未命名笔记',
    keywords: `${note.id} ${note.title || ''} ${note.projectId || ''}`,
  }))
);
function linkExistingNote(): void {
  if (!props.meetingId || !noteToLink.value || store.workspaceReadBlocked || store.workspaceTransitionLabel ||
      getActiveDraftNamespace() !== store.activeWorkspaceNamespace) return;
  const note = store.notes.find((entry) => entry.id === noteToLink.value) as FreeNote | undefined;
  if (!note || !store.meetings.some((meeting) => meeting.id === props.meetingId)) return;
  const patch: Partial<Pick<FreeNote, 'linkedMeetingIds' | 'noteScope'>> = {
    linkedMeetingIds: [...new Set([...(note.linkedMeetingIds ?? []), props.meetingId])],
    ...(!note.noteScope && !(note.linkedMeetingIds?.length) ? { noteScope: 'free' as const } : {}),
  };
  store.updateNote(note.id, patch);
  projectFilter.value = '';
  searchQuery.value = '';
  activeNoteId.value = note.id;
  noteToLink.value = '';
}

function handleClearMeetingReport(meetingId: string): void {
  const meeting = store.meetings.find((entry) => entry.id === meetingId);
  if (!meeting) return;
  const namespace = store.activeWorkspaceNamespace;
  const snapshot = JSON.stringify(meeting.notesHtml ?? []);
  store.openConfirmDialog({
    title: '从工作报告移除会议纪要？',
    message: `确定清空「${meeting.title}」的会议纪要正文吗？清空后将不再显示在「工作报告」中，会议本身及会议待办、工时仍保留。`,
    confirmText: '清空并移除',
    danger: true,
    onConfirm: () => {
      const latest = store.meetings.find((entry) => entry.id === meetingId);
      if (!latest || store.activeWorkspaceNamespace !== namespace || JSON.stringify(latest.notesHtml ?? []) !== snapshot) {
        store.pushToast('会议纪要或工作区已变化，请重新确认后再清空', 'warn');
        return;
      }
      const reportKey = meetingReportKey(meetingId);
      const wasActive = activeNoteId.value === reportKey;
      clearFormDraft(`meeting-notes:${meetingId}`);
      if (wasActive) activeNoteId.value = '';
      store.updateMeeting(meetingId, { notesHtml: [] });
      if (wasActive) {
        activeNoteId.value = filteredNotes.value[0]?.id ?? '';
        store.selectedReportId = activeNoteId.value;
      } else if (store.selectedReportId === reportKey) {
        store.selectedReportId = activeNoteId.value;
      }
      store.pushToast('已清空该会议纪要并从工作报告移除', 'info');
    },
  });
}

function handleDeleteNote(noteId: string): void {
  if (isReportEntry(noteId)) {
    const report = store.reportSnapshots.find((entry) => entry.id === noteId);
    if (!report?.isFreeReport) return;
    const namespace = store.activeWorkspaceNamespace;
    const snapshot = JSON.stringify(report);
    store.openConfirmDialog({
      title: '删除报告',
      message: `确定删除「${report.reportTitle || report.period}」吗？工作记录及来源数据会保留。`,
      confirmText: '删除报告',
      danger: true,
      onConfirm: () => {
        const latest = store.reportSnapshots.find((entry) => entry.id === noteId);
        if (!latest || store.activeWorkspaceNamespace !== namespace || JSON.stringify(latest) !== snapshot) {
          store.pushToast('报告或工作区已变化，请重新确认后删除', 'warn');
          return;
        }
        store.deleteReport(noteId);
        if (activeNoteId.value === noteId) {
          activeNoteId.value = filteredNotes.value[0]?.id ?? '';
          store.selectedReportId = activeNoteId.value;
        } else if (store.selectedReportId === noteId) {
          store.selectedReportId = activeNoteId.value;
        }
      },
    });
    return;
  }
  const note = store.notes.find((entry) => entry.id === noteId);
  if (!note) return;
  const namespace = store.activeWorkspaceNamespace;
  if (props.meetingId) {
    const meetingId = props.meetingId;
    const title = note.title;
    const snapshot = JSON.stringify(note);
    const staysInLabel = isMeetingScopedNote(note) ? '工作报告' : '自由笔记';
    store.openConfirmDialog({
      title: '从当前会议移出笔记？',
      message: `确定将笔记「${title || '未命名笔记'}」从当前会议中移出吗？仅解除与本会议的关联，原笔记正文仍保留在「${staysInLabel}」中。`,
      confirmText: '确认移出',
      danger: true,
      onConfirm: () => {
        const latest = store.notes.find((entry) => entry.id === noteId);
        if (!latest || store.activeWorkspaceNamespace !== namespace || JSON.stringify(latest) !== snapshot) {
          store.pushToast('笔记或其关联已变化，请重新确认后再移出', 'warn');
          return;
        }
        const linkedMeetingIds = (latest.linkedMeetingIds ?? []).filter((id) => id !== meetingId);
        store.updateNote(noteId, {
          linkedMeetingIds,
          ...(isMeetingScopedNote(latest) && !latest.noteScope ? { noteScope: 'meeting' as const } : {}),
        });
      },
    });
    return;
  }
  const meetingIds = [...(note.linkedMeetingIds ?? [])];
  const itemIds = [...(note.linkedItemIds ?? [])];
  const title = note.title;
  const snapshot = JSON.stringify(note);
  store.openConfirmDialog({
    title: '确认删除笔记',
    message: `确定删除「${title || '未命名笔记'}」吗？该笔记与 ${meetingIds.length} 个会议、${itemIds.length} 个需求或任务的关联也将解除；会议及需求、任务本身会保留。`,
    confirmText: '删除笔记', danger: true,
    onConfirm: () => {
      const latest = store.notes.find((entry) => entry.id === noteId);
      if (!latest || store.activeWorkspaceNamespace !== namespace || JSON.stringify(latest) !== snapshot) {
        store.pushToast('笔记或其关联已变化，请重新确认后删除', 'warn');
        return;
      }
      const wasActive = activeNoteId.value === noteId;
      store.deleteNote(noteId);
      if (wasActive) {
        activeNoteId.value = filteredNotes.value[0]?.id ?? '';
        if (props.reports) store.selectedReportId = activeNoteId.value;
      } else if (props.reports && store.selectedReportId === noteId) {
        store.selectedReportId = activeNoteId.value;
      }
    },
  });
}

function handleTogglePin(noteId: string): void {
  if (isReportEntry(noteId)) {
    const report = store.reportSnapshots.find((entry) => entry.id === noteId);
    if (report) store.updateReport(noteId, { pinned: !reportAsNote(report).pinned });
  } else store.togglePinNote(noteId);
}

// When an external refresh reaches an actively edited field, the next edit is
// saved as a separate report, retaining both the external and local versions.
function forkConflictingReport(): boolean {
  if (!props.reports || !externalConflict.value || !activeReport.value) return false;
  const original = activeReport.value;
  const draft = pendingCanvasDraft.value?.id === original.id ? pendingCanvasDraft.value : null;
  const created = store.createReport({
    kind: reportKind(original),
    title: `${titleDraft.value || original.period}（本地编辑冲突副本）`,
    projectId: original.reportProjectId ?? '',
    preserveSourceProject: !Object.prototype.hasOwnProperty.call(original, 'reportProjectId'),
    contentHtml: sanitizeRichHtml(canvasRef.value?.innerHTML ?? ''),
    source: original,
  });
  if (!created) return true;
  const tags = [...new Set(tagsDraft.value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))];
  if (tags.length) store.updateReport(created.id, { tags });
  externalConflict.value = false;
  activeNoteId.value = created.id;
  store.pushToast('外部修改已保留，当前编辑已保存为冲突副本', 'warn');
  if (draft) {
    void store.flushPendingPersistence().then((ok) => {
      if (!ok || getActiveDraftNamespace() !== draft.namespace) return;
      const saved = loadFormDraft<{ text?: string }>(canvasDraftKey(draft.id, draft.reports));
      if (saved?.text === draft.html) clearFormDraft(canvasDraftKey(draft.id, draft.reports));
    });
  }
  return true;
}

function handleTitleInput(): void {
  if (!activeNote.value) return;
  if (forkConflictingReport()) return;
  if (isReportEntry(activeNote.value.id)) store.updateReport(activeNote.value.id, { title: titleDraft.value });
  else store.updateNote(activeNote.value.id, { title: titleDraft.value });
  lastSavedLabel.value = '已自动保存';
}

async function handleProjectChange(e: Event): Promise<void> {
  if (!activeNote.value) return;
  const select = e.target as HTMLSelectElement;
  const val = select.value;
  if (val === '__REPORT_SOURCE__') return;
  const note = activeNote.value;
  const destination = noteMediaProject({ ...note, projectId: val });
  if (destination.error) {
    select.value = note.projectId;
    store.pushToast(destination.error, 'warn');
    return;
  }
  const namespace = getActiveDraftNamespace();
  const relocate = window.desktop?.relocateNoteMedia;
  try {
    const previousProjectId = note.projectId;
    if (isReportEntry(note.id)) store.updateReport(note.id, { projectId: val });
    else store.updateNote(note.id, { projectId: val });
    const saved = await store.flushPendingPersistence();
    if (!saved || namespace !== store.activeWorkspaceNamespace || note.id !== activeNote.value?.id) {
      if (!saved && namespace === store.activeWorkspaceNamespace) store.pushToast('项目归属尚未保存，媒体仍在原位置。', 'warn');
      return;
    }
    if (relocate) {
      try {
        const version = store.getPersistedWorkspaceVersion();
        if (!version || version.workspaceUid !== mediaWorkspaceUid(namespace)) throw new Error('工作区尚未保存，请重试。');
        const result = await relocate({ workspaceUid: version.workspaceUid, expectedRevision: version.revision,
          kind: mediaKind(note.id), ownerId: note.id, projectId: destination.projectId });
        if (namespace !== store.activeWorkspaceNamespace || note.id !== activeNote.value?.id) return;
        if (result.cleanupWarnings.length) store.pushToast('媒体已移动，部分原文件未能清理。', 'warn');
      } catch (error) {
        if (namespace === store.activeWorkspaceNamespace && note.id === activeNote.value?.id && activeNote.value.projectId === val) {
          if (isReportEntry(note.id)) store.updateReport(note.id, { projectId: previousProjectId });
          else store.updateNote(note.id, { projectId: previousProjectId });
          if (!await store.flushPendingPersistence()) store.pushToast('恢复原项目归属尚未保存，请留在当前页面重试。', 'error');
        }
        throw error;
      }
    }
  } catch (error) {
    select.value = note.projectId;
    store.pushToast(`项目媒体未移动：${error instanceof Error ? error.message : String(error)}`, 'error');
    return;
  }
  lastSavedLabel.value = '已自动保存';
}

function handleReportKindChange(e: Event): void {
  if (!activeReport.value) return;
  const kind = (e.target as HTMLSelectElement).value as ReportKind;
  store.updateReport(activeReport.value.id, { kind });
}

function handleTagsCommit(): void {
  if (!activeNote.value) return;
  if (forkConflictingReport()) return;
  const tags = Array.from(
    new Set(
      tagsDraft.value
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  );
  if (isReportEntry(activeNote.value.id)) store.updateReport(activeNote.value.id, { tags });
  else store.updateNote(activeNote.value.id, { tags });
  tagsDraft.value = tags.join(', ');
  lastSavedLabel.value = '已自动保存';
}

function flushEditorOnExit(): void {
  flushPendingCanvas();
  void flushPendingFormDraftSaves();
}

function saveCanvasContent(): void {
  if (!activeNote.value || !canvasRef.value) return;
  const html = canvasRef.value.innerHTML;
  const silentStatus = html.length < 8192;
  if (externalConflict.value && props.reports && (pendingCanvasDraft.value || html.length >= 8192)) {
    queueLongCanvas(html, { silentStatus });
  }
  if (forkConflictingReport()) return;
  // Stage short edits as drafts too, but avoid flashing "正在暂存" before immediate flush.
  queueLongCanvas(html, { silentStatus });
  if (html.length < 8192) {
    const cleanHtml = sanitizeRichHtml(html);
    plainTextLength.value = htmlToPlainText(cleanHtml).length;
    recordSelfSubmission(activeNote.value.id, getActiveDraftNamespace(), cleanHtml);
    if (isReportEntry(activeNote.value.id)) store.updateReport(activeNote.value.id, { contentHtml: cleanHtml });
    else store.updateNote(activeNote.value.id, { contentHtml: cleanHtml });
  }
  flushPendingCanvas();
}

function handleCanvasInput(): void {
  if (selectedImgEl.value && !canvasRef.value?.contains(selectedImgEl.value)) {
    clearSelectedImage();
  } else if (selectedImgEl.value) {
    syncSelectedImgState();
  }
  const html = canvasRef.value?.innerHTML ?? '';
  if (canvasRef.value && (html.length >= 8192 || (pendingCanvasDraft.value?.html.length ?? 0) >= 8192)) {
    if (externalConflict.value && props.reports) {
      queueLongCanvas(html);
      if (forkConflictingReport()) return;
    }
    queueLongCanvas(html);
  } else {
    saveCanvasContent();
  }
  updateSelectionExcerpt();
  updateRichMention();
}

function handleCanvasBlur(): void {
  richMention.value = null;
  flushEditorOnExit();
}

function discardCanvasDraft(): void {
  const note = activeNote.value;
  if (!note) return;
  clearFormDraft(canvasDraftKey(note.id));
  resetPendingDraft();
  void loadActiveNoteIntoEditor(note);
}

function confirmOverwriteCanvasDraft(): void {
  const draft = pendingCanvasDraft.value;
  if (!draft || draft.reports || draft.id !== activeNoteId.value) return;
  const note = store.notes.find((entry) => entry.id === draft.id);
  if (!note) return;
  const latest = sanitizeRichHtml(note.contentHtml);
  store.openConfirmDialog({
    title: '覆盖外部更新的笔记？',
    message: '笔记正文已发生变化。确认后将使用本地草稿覆盖最新正文；取消可继续检查两份内容。',
    confirmText: '使用草稿覆盖',
    onConfirm: () => {
      const current = store.notes.find((entry) => entry.id === draft.id);
      if (!current || getActiveDraftNamespace() !== draft.namespace || store.activeWorkspaceNamespace !== draft.namespace ||
          pendingCanvasDraft.value?.version !== draft.version || sanitizeRichHtml(current.contentHtml) !== latest) {
        store.pushToast('笔记、工作区或草稿已变化，请重新确认', 'warn');
        return;
      }
      draft.baseline = latest;
      externalConflict.value = false;
      flushPendingCanvas();
    },
  });
}

function readImageBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => reader.result instanceof ArrayBuffer
      ? resolve(new Uint8Array(reader.result)) : reject(new Error('无法读取粘贴的图片'));
    reader.onerror = () => reject(reader.error ?? new Error('读取粘贴图片失败'));
    reader.readAsArrayBuffer(file);
  });
}

function pastedImageName(name: string, mime: string): string {
  const suffix = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
    'image/gif': 'gif', 'image/webp': 'webp' } as Record<string, string>)[mime.toLowerCase()];
  if (!suffix) throw new Error('仅支持 PNG、JPEG、GIF 或 WebP 图片。');
  const clean = name.trim() || '粘贴图片';
  return /\.(png|jpe?g|webp|gif)$/i.test(clean) ? clean : `${clean}.${suffix}`;
}

function decodePastedImage(source: string): { bytes: Uint8Array; name: string } {
  const match = /^data:image\/(png|jpeg|jpg|gif|webp)(?:;[^;,=]+=[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(source);
  if (!match) throw new Error('图文内容中包含不支持的图片格式。');
  const binary = atob(match[2].replace(/\s+/g, ''));
  if (!binary.length) throw new Error('图文内容中的图片为空。');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { bytes, name: `粘贴图片.${match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase()}` };
}

async function fetchPastedImage(source: string): Promise<{ bytes: Uint8Array; name: string }> {
  const url = new URL(source);
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || hostname === 'localhost' ||
      hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal') ||
      /^[\d.]+$/.test(hostname) || hostname.includes(':')) {
    throw new Error('外链图片仅支持公开的 HTTPS 地址，请复制图片本身后重试。');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url.href, { mode: 'cors', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: controller.signal });
    if (!response.ok) throw new Error(`图片请求失败（${response.status}）`);
    const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (Number(response.headers.get('content-length') || 0) > 100 * 1024 * 1024) throw new Error('图片超过 100 MB');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 100 * 1024 * 1024) throw new Error('图片为空或超过 100 MB');
    return { bytes, name: pastedImageName('外链图片', mime) };
  } catch (error) {
    throw new Error(`无法读取外链图片，请复制图片本身后重试：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally { clearTimeout(timer); }
}

function insertRichFragmentAtCaret(html: string, preferredRange: Range | null = null): void {
  if (!canvasRef.value) return;
  const sel = window.getSelection();
  if (sel && preferredRange && canvasRef.value.contains(preferredRange.commonAncestorContainer)) {
    sel.removeAllRanges();
    sel.addRange(preferredRange);
  }
  const canUseExec =
    typeof document.execCommand === 'function' &&
    Boolean(sel && sel.rangeCount > 0 && canvasRef.value.contains(sel.getRangeAt(0).commonAncestorContainer));
  if (canUseExec && document.execCommand('insertHTML', false, html)) {
    return;
  }
  insertHtmlAtSelectionFallback(html, preferredRange);
}

async function clearSavedMediaDraft(
  namespace: string,
  kind: 'note' | 'report',
  ownerId: string,
  draft: { html: string; stageIds: string[] },
  sameJob: () => boolean
): Promise<void> {
  if (namespace !== getActiveDraftNamespace() || namespace !== store.activeWorkspaceNamespace ||
      store.workspaceTransitionLabel || !sameJob()) return;
  // This runs only after the note and its identity have been persisted.
  const workspaceUid = mediaWorkspaceUid(namespace);
  if (store.getPersistedWorkspaceVersion()?.workspaceUid !== workspaceUid) return;
  try {
    const clearedAtMs = await clearFormDraftForNamespaceIfCurrent(namespace, `note-media-pending:${kind}:${ownerId}`, draft);
    if (clearedAtMs === null || !draft.stageIds.length || !window.desktop?.cleanupStagedNoteMedia) return;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (namespace !== getActiveDraftNamespace() || namespace !== store.activeWorkspaceNamespace ||
          store.workspaceTransitionLabel || !sameJob()) return;
      const version = store.getPersistedWorkspaceVersion();
      if (!version || version.workspaceUid !== workspaceUid) return;
      try {
        await window.desktop.cleanupStagedNoteMedia({
          workspaceUid, expectedRevision: version.revision, kind, ownerId,
          stageIds: [...draft.stageIds], clearedAtMs,
        });
        return;
      } catch {
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  } catch {
    // The note is already saved. Leave temporary copies when cleanup cannot be confirmed.
  }
}

async function persistPendingMediaJob(job: PendingNoteMediaPaste): Promise<void> {
  const saved = await saveFormDraftForNamespace(job.namespace, `note-media-pending:${job.kind}:${job.ownerId}`,
    { pending: true, html: job.html, saved: job.saved, stageIds: [...job.stageIds] });
  job.durable = saved;
  if (!saved) throw new Error('图片已暂存，但恢复信息保存失败，请勿关闭应用并重试。');
}

async function stagePendingMediaJob(job: PendingNoteMediaPaste): Promise<void> {
  if (job.staged) return;
  if (!window.desktop?.stageNoteMedia) throw new Error('当前环境无法暂存图片，请使用桌面应用。');
  const uid = mediaWorkspaceUid(job.namespace);
  const parsed = new DOMParser().parseFromString(job.html || '<body></body>', 'text/html');
  const seen = new Map<string, { stageId: string; fileName: string }>();
  for (const image of Array.from(parsed.body.querySelectorAll('img'))) {
    const source = (image.getAttribute('src') ?? '').trim();
    const data = /^data:/i.test(source) ? decodePastedImage(source)
      : /^https?:/i.test(source) ? await fetchPastedImage(source) : null;
    if (!data) continue;
    const staged = await window.desktop.stageNoteMedia({ workspaceUid: uid, fileName: data.name, bytes: data.bytes });
    job.stageIds.push(staged.stageId);
    const chosen = seen.get(staged.sha256) ?? staged;
    seen.set(staged.sha256, chosen);
    image.setAttribute('src', `pmbook-stage:${chosen.stageId}`);
    image.setAttribute('data-pmbook-filename', chosen.fileName);
    image.setAttribute('data-pmbook-sha256', staged.sha256);
  }
  for (const file of job.files) {
    const name = pastedImageName(file.name, file.type);
    const bytes = await readImageBytes(file);
    const staged = await window.desktop.stageNoteMedia({ workspaceUid: uid, fileName: name, bytes });
    job.stageIds.push(staged.stageId);
    if (seen.has(staged.sha256)) continue;
    seen.set(staged.sha256, staged);
    const image = parsed.createElement('img');
    image.setAttribute('src', `pmbook-stage:${staged.stageId}`);
    image.setAttribute('data-pmbook-filename', staged.fileName);
    image.setAttribute('data-pmbook-sha256', staged.sha256);
    image.setAttribute('data-pmbook-from-file', '1');
    image.setAttribute('alt', staged.fileName);
    parsed.body.appendChild(image);
  }
  job.html = parsed.body.innerHTML;
  job.files = [];
  job.staged = true;
  await persistPendingMediaJob(job);
}

async function pastePendingMedia(job: PendingNoteMediaPaste): Promise<void> {
  if (mediaPasteBusy.value || job.running) return;
  job.running = true;
  const attemptGeneration = job.generation;
  const attemptOwnerId = job.ownerId;
  const assertSameJob = (): void => {
    if (job.generation !== attemptGeneration || job.ownerId !== attemptOwnerId) {
      throw new Error('笔记编号发生变化，请回到该笔记重试图片。');
    }
  };
  const key = pendingNoteMediaKey(job.namespace, job.kind, job.ownerId);
  pendingNoteMediaPastes.set(key, job);
  pendingMediaPaste.value = job;
  mediaPasteBusy.value = true;
  try {
    if (!window.desktop?.commitStagedNoteMedia) throw new Error('当前环境无法保存图片，请使用桌面应用。');
    if (job.namespace !== getActiveDraftNamespace() || job.namespace !== store.activeWorkspaceNamespace || store.workspaceTransitionLabel) {
      throw new Error('请回到图片所属的工作区后重试。');
    }
    const report = job.kind === 'report' ? store.reportSnapshots.find((entry) => entry.id === job.ownerId) : undefined;
    const note = job.kind === 'report' ? (report ? reportAsNote(report) : null)
      : store.notes.find((entry) => entry.id === job.ownerId) ?? null;
    if (!note) throw new Error('原笔记或报告不存在，图片仍保留在待重试区。');
    const uid = mediaWorkspaceUid(job.namespace);
    await stagePendingMediaJob(job);
    assertSameJob();
    const project = noteMediaProject(note);
    if (project.error) throw new Error(project.error);
    if (!await store.flushPendingPersistence()) throw new Error('笔记尚未保存成功，请稍后重试图片。');
    assertSameJob();
    if (job.namespace !== store.activeWorkspaceNamespace || job.namespace !== getActiveDraftNamespace()) {
      throw new Error('工作区已切换，请回到原工作区重试图片。');
    }
    const freshReport = job.kind === 'report' ? store.reportSnapshots.find((entry) => entry.id === job.ownerId) : undefined;
    const freshNote = job.kind === 'report' ? (freshReport ? reportAsNote(freshReport) : null)
      : store.notes.find((entry) => entry.id === job.ownerId) ?? null;
    if (!freshNote || noteMediaProject(freshNote).error || noteMediaProject(freshNote).projectId !== project.projectId) {
      throw new Error('笔记或所属项目已变化，请重新尝试插入图片。');
    }
    const version = store.getPersistedWorkspaceVersion();
    if (!version || version.workspaceUid !== uid) throw new Error('工作区尚未保存，请稍后重试图片。');
    const persist = async (index: string, name: string, stageId: string): Promise<{ src: string; name: string }> => {
      const cacheKey = `${project.projectId}:${index}`;
      if (job.saved[cacheKey]) return job.saved[cacheKey];
      if (job.namespace !== store.activeWorkspaceNamespace || job.namespace !== getActiveDraftNamespace()) {
        throw new Error('工作区已切换，请回到原工作区重试图片。');
      }
      assertSameJob();
      const saved = await window.desktop!.commitStagedNoteMedia({ workspaceUid: uid, expectedRevision: version.revision, kind: job.kind, ownerId: job.ownerId,
        projectId: project.projectId, fileName: name, stageId });
      assertSameJob();
      job.saved[cacheKey] = saved;
      await persistPendingMediaJob(job);
      if (job.namespace === store.activeWorkspaceNamespace) {
        const latestReport = job.kind === 'report' ? store.reportSnapshots.find((entry) => entry.id === job.ownerId) : undefined;
        const latest = job.kind === 'report' ? (latestReport ? reportAsNote(latestReport) : null)
          : store.notes.find((entry) => entry.id === job.ownerId) ?? null;
        if (!latest || noteMediaProject(latest).projectId !== project.projectId || noteMediaProject(latest).error) {
          throw new Error('笔记项目已变化，请在原笔记中重新尝试插入图片。');
        }
      }
      return saved;
    };
    let fragment = '';
    let embeddedCount = 0;
    if (job.html.trim()) {
      const parsed = new DOMParser().parseFromString(job.html, 'text/html');
      for (const image of Array.from(parsed.body.querySelectorAll('img'))) {
        const src = image.getAttribute('src') ?? '';
        if (!src.trim()) throw new Error('粘贴内容中有无法读取的图片。');
        let saved: { src: string; name: string };
        if (/^pmbook-stage:/i.test(src.trim())) {
          saved = await persist(`html-${embeddedCount++}`, image.getAttribute('data-pmbook-filename') || '图片.png', src.slice('pmbook-stage:'.length));
        } else if (/^pmbook-media:/i.test(src.trim()) && window.desktop?.copyNoteMedia) {
          const cacheKey = `${project.projectId}:html-${embeddedCount++}`;
          assertSameJob();
          saved = job.saved[cacheKey] ?? await window.desktop.copyNoteMedia({ workspaceUid: uid, expectedRevision: version.revision,
            kind: job.kind, ownerId: job.ownerId, projectId: project.projectId, source: src.trim() });
          assertSameJob();
          job.saved[cacheKey] = saved;
          await persistPendingMediaJob(job);
        } else throw new Error('无法读取粘贴内容中的图片，请复制图片本身后重试。');
        image.setAttribute('src', saved.src);
        image.setAttribute('alt', image.getAttribute('alt') || saved.name);
      }
      const originalHashes = new Set(Array.from(parsed.body.querySelectorAll('img:not([data-pmbook-from-file])'))
        .map((image) => image.getAttribute('data-pmbook-sha256')).filter(Boolean));
      for (const image of Array.from(parsed.body.querySelectorAll('img[data-pmbook-from-file]'))) {
        if (originalHashes.has(image.getAttribute('data-pmbook-sha256'))) image.remove();
      }
      fragment = sanitizeRichHtml(parsed.body.innerHTML);
    }
    if (!fragment) throw new Error('没有可插入的图片。');
    assertSameJob();
    if (job.namespace === store.activeWorkspaceNamespace) {
      const currentReport = job.kind === 'report' ? store.reportSnapshots.find((entry) => entry.id === job.ownerId) : undefined;
      const currentNote = job.kind === 'report' ? (currentReport ? reportAsNote(currentReport) : null)
        : store.notes.find((entry) => entry.id === job.ownerId) ?? null;
      if (!currentNote || noteMediaProject(currentNote).error || noteMediaProject(currentNote).projectId !== project.projectId) {
        throw new Error('笔记或所属项目已变化，请重新尝试插入图片。');
      }
    }
    const fragmentDraft = { html: fragment, stageIds: [...job.stageIds] };
    if (!await saveFormDraftForNamespace(job.namespace, `note-media-pending:${job.kind}:${job.ownerId}`,
      fragmentDraft)) {
      throw new Error('图片已保存，但待插入草稿暂存失败，请回到原笔记重试。');
    }
    assertSameJob();
    const stillInOrigin = job.namespace === store.activeWorkspaceNamespace && job.namespace === getActiveDraftNamespace() &&
      activeNote.value?.id === job.ownerId && !store.workspaceTransitionLabel && Boolean(canvasRef.value);
    if (stillInOrigin) {
      insertRichFragmentAtCaret(fragment, job.range);
      handleCanvasInput();
      flushEditorOnExit();
      const intended = sanitizeRichHtml(canvasRef.value?.innerHTML ?? '');
      const saved = await store.flushPendingPersistence();
      const storedReport = job.kind === 'report' ? store.reportSnapshots.find((entry) => entry.id === job.ownerId) : undefined;
      const storedNote = job.kind === 'report' ? (storedReport ? reportAsNote(storedReport) : null)
        : store.notes.find((entry) => entry.id === job.ownerId) ?? null;
      if (saved && storedNote && sanitizeRichHtml(storedNote.contentHtml) === intended &&
          job.namespace === store.activeWorkspaceNamespace && job.namespace === getActiveDraftNamespace() &&
          job.generation === attemptGeneration && job.ownerId === attemptOwnerId && activeNote.value?.id === job.ownerId) {
        await clearSavedMediaDraft(job.namespace, job.kind, job.ownerId, fragmentDraft, () =>
          job.generation === attemptGeneration && job.ownerId === attemptOwnerId && pendingNoteMediaPastes.get(key) === job);
      }
      else if (job.namespace === store.activeWorkspaceNamespace && activeNote.value?.id === job.ownerId) {
        pendingMediaFragment.value = fragment;
        store.pushToast('图片已保存在草稿中，笔记保存成功后请检查内容。', 'warn');
      }
    }
    if (job.generation === attemptGeneration && job.ownerId === attemptOwnerId && pendingNoteMediaPastes.get(key) === job) {
      pendingNoteMediaPastes.delete(key);
      if (job.namespace === store.activeWorkspaceNamespace && job.namespace === getActiveDraftNamespace() &&
          activeNote.value?.id === attemptOwnerId) pendingMediaPaste.value = null;
      else if (job.namespace === store.activeWorkspaceNamespace && activeNote.value?.id === job.ownerId) syncPendingMediaState();
    }
  } catch (error) {
    if (job.namespace === store.activeWorkspaceNamespace && activeNote.value?.id === job.ownerId) {
      pendingMediaPaste.value = job;
      store.pushToast(`图片未插入：${error instanceof Error ? error.message : String(error)}。可保留内容后重试。`, 'warn');
    }
  } finally {
    job.running = false;
    mediaPasteBusy.value = false;
  }
}

function queueMediaPaste(html: string, files: File[], range: Range | null): void {
  const note = activeNote.value;
  if (!note || activeMeetingReport.value) return;
  if (mediaPasteBusy.value) {
    store.pushToast('另一张图片正在保存，请完成后重新粘贴。', 'warn');
    return;
  }
  const namespace = getActiveDraftNamespace();
  const key = pendingNoteMediaKey(namespace, mediaKind(note.id), note.id);
  if (pendingNoteMediaPastes.has(key)) {
    store.pushToast('请先重试或放弃尚未插入的图片。', 'warn');
    return;
  }
  const job: PendingNoteMediaPaste = { namespace, ownerId: note.id, kind: mediaKind(note.id), html, files, saved: {}, range,
    stageIds: [], running: false, generation: 0, staged: false, durable: false };
  void pastePendingMedia(job);
}

async function insertPendingMediaFragment(): Promise<void> {
  if (!pendingMediaFragment.value || !activeNote.value) return;
  const noteId = activeNote.value.id;
  const namespace = getActiveDraftNamespace();
  const html = pendingMediaFragment.value;
  const draft = loadFormDraft<{ html: string; stageIds: string[] }>(mediaDraftKey(noteId));
  insertRichFragmentAtCaret(html);
  pendingMediaFragment.value = '';
  handleCanvasInput();
  flushEditorOnExit();
  const intended = sanitizeRichHtml(canvasRef.value?.innerHTML ?? '');
  const saved = await store.flushPendingPersistence();
  if (saved && namespace === getActiveDraftNamespace() && namespace === store.activeWorkspaceNamespace &&
      activeNote.value?.id === noteId && sanitizeRichHtml(activeNote.value.contentHtml) === intended) {
    if (draft?.html === html && Array.isArray(draft.stageIds)) {
      await clearSavedMediaDraft(namespace, mediaKind(), noteId, draft, () => activeNote.value?.id === noteId);
    }
  } else if (namespace === getActiveDraftNamespace() && activeNote.value?.id === noteId) {
    pendingMediaFragment.value = html;
    store.pushToast('待插入图片尚未保存成功，原草稿已保留。', 'warn');
  }
}

function discardPendingMediaPaste(): void {
  if (!pendingMediaPaste.value) return;
  const job = pendingMediaPaste.value;
  pendingNoteMediaPastes.delete(pendingNoteMediaKey(job.namespace, job.kind, job.ownerId));
  clearFormDraftForNamespace(job.namespace, `note-media-pending:${job.kind}:${job.ownerId}`);
  pendingMediaPaste.value = null;
}

function handleCanvasMediaError(event: Event): void {
  const target = event.target as HTMLImageElement | null;
  if (target?.tagName === 'IMG' && target.src.startsWith('pmbook-media:')) missingMedia.value = true;
}

function handleCanvasDrop(event: DragEvent): void {
  const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  queueMediaPaste('', files, null);
}

function handlePaste(e: ClipboardEvent): void {
  if (!canvasRef.value) return;
  const html = e.clipboardData?.getData('text/html') ?? '';
  const plain = e.clipboardData?.getData('text/plain') ?? '';

  const itemImageFiles = Array.from(e.clipboardData?.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  const imageFiles = itemImageFiles.length > 0
    ? itemImageFiles
    : Array.from(e.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));

  const hasEmbeddedImage = Boolean(html && new DOMParser().parseFromString(html, 'text/html').querySelector('img'));
  if (imageFiles.length > 0 || hasEmbeddedImage) {
    e.preventDefault();
    const sel = window.getSelection();
    const preferredRange =
      sel && sel.rangeCount > 0 && canvasRef.value.contains(sel.getRangeAt(0).commonAncestorContainer)
        ? sel.getRangeAt(0).cloneRange()
        : null;
    queueMediaPaste(html, imageFiles, preferredRange);
    return;
  }

  if (html && html.trim()) {
    e.preventDefault();
    const cleanHtml = sanitizeRichHtml(html);
    if (cleanHtml) {
      insertRichFragmentAtCaret(cleanHtml);
      saveCanvasContent();
      void flushPendingFormDraftSaves();
      updateSelectionExcerpt();
    }
    return;
  }

  if (plain) {
    e.preventDefault();
    const canExecText = typeof document.execCommand === 'function';
    const ok = canExecText ? document.execCommand('insertText', false, plain) : false;
    if (!ok) {
      insertHtmlAtSelectionFallback(escapeHtml(plain).replace(/\n/g, '<br>'));
    }
    saveCanvasContent();
    void flushPendingFormDraftSaves();
    updateSelectionExcerpt();
  }
}

function insertHtmlAtSelectionFallback(html: string, preferredRange: Range | null = null): void {
  if (!canvasRef.value) return;
  const sel = window.getSelection();
  let range: Range | null = null;
  if (sel && sel.rangeCount > 0 && canvasRef.value.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    range = sel.getRangeAt(0);
  } else if (preferredRange && canvasRef.value.contains(preferredRange.commonAncestorContainer)) {
    range = preferredRange;
  }

  if (range) {
    range.deleteContents();
    const frag = range.createContextualFragment(html);
    const lastNode = frag.lastChild;
    range.insertNode(frag);
    if (lastNode && sel) {
      const nextRange = document.createRange();
      nextRange.setStartAfter(lastNode);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    return;
  }

  const temp = document.createElement('div');
  temp.innerHTML = html;
  const frag = document.createDocumentFragment();
  let lastNode: Node | null = null;
  while (temp.firstChild) {
    lastNode = temp.firstChild;
    frag.appendChild(lastNode);
  }
  canvasRef.value.appendChild(frag);
  if (lastNode && sel) {
    const nextRange = document.createRange();
    nextRange.setStartAfter(lastNode);
    nextRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nextRange);
  }
}

// --------------------------------------------------------------------------
// Formatting Toolbar Commands
// --------------------------------------------------------------------------
function execFormat(command: string, value?: string): void {
  if (!canvasRef.value) return;
  canvasRef.value.focus();
  document.execCommand(command, false, value);
  saveCanvasContent();
}

function toggleInlineCode(): void {
  if (!canvasRef.value) return;
  canvasRef.value.focus();
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;

  const range = sel.getRangeAt(0);
  if (!canvasRef.value.contains(range.commonAncestorContainer)) return;

  // If already inside a <code> tag, unwrap it back to plain text
  let cur: Node | null = range.commonAncestorContainer;
  let codeEl: HTMLElement | null = null;
  while (cur && cur !== canvasRef.value) {
    if (cur.nodeType === Node.ELEMENT_NODE && (cur as HTMLElement).tagName.toLowerCase() === 'code') {
      codeEl = cur as HTMLElement;
      break;
    }
    cur = cur.parentNode;
  }

  if (codeEl && codeEl.parentNode) {
    const textNode = document.createTextNode(codeEl.textContent ?? '');
    codeEl.parentNode.replaceChild(textNode, codeEl);
    const nextRange = document.createRange();
    nextRange.selectNodeContents(textNode);
    sel.removeAllRanges();
    sel.addRange(nextRange);
    saveCanvasContent();
    return;
  }

  const selectedText = sel.toString();
  if (selectedText) {
    document.execCommand('insertHTML', false, `<code>${escapeHtml(selectedText)}</code>`);
  } else {
    document.execCommand('insertHTML', false, '<code>代码</code>');
  }
  saveCanvasContent();
}

async function openLinkPopover(): Promise<void> {
  if (!canvasRef.value) return;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && canvasRef.value.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    savedSelectionRange = sel.getRangeAt(0).cloneRange();
  } else {
    savedSelectionRange = null;
  }
  linkUrlDraft.value = 'https://';
  linkPopoverOpen.value = true;
  await nextTick();
  linkInputRef.value?.focus();
  linkInputRef.value?.select();
}

function cancelLinkPopover(): void {
  linkPopoverOpen.value = false;
  linkUrlDraft.value = '';
  savedSelectionRange = null;
  canvasRef.value?.focus();
}

function confirmInsertLink(): void {
  const raw = linkUrlDraft.value.trim();
  if (!raw || raw === 'https://') {
    cancelLinkPopover();
    return;
  }
  const normalizedUrl = /^https?:\/\/|^mailto:/i.test(raw) ? raw : `https://${raw}`;
  if (!isSafeHref(normalizedUrl)) {
    store.pushToast('仅支持 http / https / mailto 链接地址', 'warn');
    return;
  }

  if (canvasRef.value) {
    canvasRef.value.focus();
    const sel = window.getSelection();
    if (sel && savedSelectionRange) {
      sel.removeAllRanges();
      sel.addRange(savedSelectionRange);
    }
    const selText = window.getSelection()?.toString().trim() ?? '';
    if (selText) {
      document.execCommand('createLink', false, normalizedUrl);
    } else {
      const safeHref = escapeHtml(normalizedUrl);
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a>`
      );
    }
    saveCanvasContent();
  }

  linkPopoverOpen.value = false;
  linkUrlDraft.value = '';
  savedSelectionRange = null;
}

// --------------------------------------------------------------------------
// Selection Tracking + Convert to WorkItem + Send to AI
// --------------------------------------------------------------------------
function readCanvasSelectionText(): string {
  if (!canvasRef.value) return '';
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return '';
  const range = sel.getRangeAt(0);
  if (!canvasRef.value.contains(range.commonAncestorContainer)) return '';
  return sel.toString().trim();
}

function readCanvasSelectionWithIds(): string {
  const sel = window.getSelection();
  if (!canvasRef.value || !sel || !sel.rangeCount || sel.isCollapsed) return '';
  const range = sel.getRangeAt(0);
  if (!canvasRef.value.contains(range.commonAncestorContainer)) return '';
  const holder = document.createElement('div');
  holder.appendChild(range.cloneContents());
  return htmlToPlainText(holder.innerHTML, true);
}

function updateSelectionExcerpt(): void {
  selectedExcerpt.value = readCanvasSelectionText();
  selectedExcerptWithIds.value = readCanvasSelectionWithIds();
}

function handleConvertToWorkItem(): void {
  if (!activeNote.value) return;
  const liveSel = readCanvasSelectionWithIds() || selectedExcerptWithIds.value;
  const fullPlain = htmlToPlainText(canvasRef.value?.innerHTML ?? activeNote.value.contentHtml, true);
  const targetText = liveSel || fullPlain || titleDraft.value.trim();

  if (!targetText) {
    store.pushToast('请先输入笔记内容或划选需要转化的片段', 'warn');
    return;
  }

  store.convertNoteTextToWorkItem(
    activeNote.value.id,
    targetText,
    activeNote.value.projectId || undefined
  );
}

function handleSendToAi(): void {
  if (!activeNote.value) return;
  const liveSel = readCanvasSelectionText() || selectedExcerpt.value;
  const fullPlain = htmlToPlainText(canvasRef.value?.innerHTML ?? activeNote.value.contentHtml);
  const rawBody = liveSel || fullPlain;
  const noteTitle = titleDraft.value.trim() || activeNote.value.title || '未命名笔记';

  if (!rawBody && !noteTitle) {
    store.pushToast('当前笔记暂无可供 AI 提炼的内容', 'warn');
    return;
  }

  const excerpt = rawBody.length > 600 ? `${rawBody.slice(0, 600)}…` : rawBody;
  const prompt = excerpt
    ? `请结合本地项目台账，提炼自由笔记「${noteTitle}」中的核心需求与任务、待跟进动作与风险点：\n\n${excerpt}`
    : `请结合本地项目台账，帮我梳理与自由笔记「${noteTitle}」相关的活跃需求、任务与风险。`;

  store.aiOpen = true;
  store.askAi(prompt);
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div v-if="!props.embedded" class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">{{ props.reports ? '工作报告' : '自由笔记' }}</h1>
          <span class="pill accent tabular">{{ props.reports ? filteredNotes.length : visibleNotes.length }} 篇</span>
          <span v-if="store.scopedProject && (!props.reports || projectFilter === store.scopedProject.id)" class="pill slate">
            <span
              class="tab-proj-dot"
              :style="{ background: store.scopedProject.color }"
            />
            <span>{{ store.scopedProject.name }}</span>
          </span>
        </div>
        <p class="view-subtitle">
          {{ props.reports ? '日报、周报、月报与其他报告均可自由书写和持续修改；历史快照的原文与来源会保留。' : 'Obsidian 式富文本长记事本 · 原样保留网页 / 飞书 / Word / Notion 排版，随时划选转入需求与任务或发给 AI 提炼' }}
        </p>
      </div>
      <div class="view-toolbar">
        <button type="button" class="btn-primary" @click="handleCreateNote">
          <Plus :size="14" />
          <span>{{ props.reports ? '新建报告' : '新建笔记' }}</span>
        </button>
      </div>
    </div>

    <!-- Split Obsidian-Style Notes Workbench -->
    <div class="notes-layout">
      <!-- Left Sidebar: Search + Project Filter + Pinned-First List -->
      <aside class="notes-sidebar" :aria-label="props.reports ? '报告列表' : '笔记列表'">
        <div class="notes-sidebar-filters">
          <div class="notes-search-wrap">
            <Search
              :size="13"
              class="notes-search-icon"
            />
            <input
              v-model="searchQuery"
              type="text"
              class="mini-input notes-search-input"
              placeholder="搜索标题、标签或正文…"
            />
          </div>

          <div class="notes-filter-row">
            <select
              v-model="projectFilter"
              class="mini-select notes-project-filter"
              :aria-label="props.reports ? '按项目筛选报告' : '按项目筛选笔记'"
            >
              <option value="">全部{{ props.reports ? '报告' : '笔记' }} ({{ visibleNotes.length }})</option>
              <option value="__NONE__">未归属项目</option>
              <option v-for="proj in store.projects" :key="proj.id" :value="proj.id">
                {{ proj.name }}
              </option>
            </select>
            <button
              type="button"
              class="btn-primary btn-create-compact"
              :title="props.reports ? '新建报告' : '新建自由笔记'"
              @click="handleCreateNote"
            >
              <Plus :size="13" />
              <span>新建</span>
            </button>
          </div>
          <div v-if="props.meetingId" class="notes-filter-row">
            <SearchableSelect
              v-model="noteToLink"
              class="notes-project-filter"
              trigger-class="mini-select"
              aria-label="选择关联已有笔记"
              placeholder="选择已有笔记"
              search-placeholder="搜索已有笔记标题..."
              :empty-option="{ value: '', label: '选择已有笔记' }"
              :options="availableNoteLinkOptions"
            />
            <button type="button" class="btn-secondary" :disabled="!noteToLink" @click="linkExistingNote">关联已有</button>
          </div>
          <select v-if="props.reports" v-model="reportKindFilter" class="mini-select" aria-label="按类型筛选报告">
            <option value="">全部类型</option>
            <option value="meeting">会议纪要 / 笔记</option>
            <option v-for="(label, kind) in reportKindLabels" :key="kind" :value="kind">{{ label }}</option>
          </select>
        </div>

        <div class="notes-list">
          <template v-if="filteredNotes.length > 0">
            <div
              v-for="note in filteredNotes"
              :key="note.id"
              role="button"
              tabindex="0"
              class="note-list-item"
              :class="{ active: note.id === activeNoteId }"
              @click="handleSelectNote(note.id)"
              @keydown.enter.prevent="handleSelectNote(note.id)"
            >
              <div class="note-item-head">
                <div class="note-item-title-wrap">
                  <Pin
                    v-if="note.pinned"
                    :size="12"
                    class="note-pin-icon"
                  />
                  <span class="note-item-title">
                    {{ note.title || (props.reports ? '未命名报告' : '未命名笔记') }}
                  </span>
                  <span v-if="meetingForReport(note.id)" class="pill slate">会议纪要</span>
                  <span v-else-if="meetingNoteForReport(note.id)" class="pill slate">会议笔记</span>
                </div>

                <div class="row-icon-actions" @click.stop>
                  <button
                    v-if="!meetingForReport(note.id)"
                    type="button"
                    class="row-icon-btn"
                    :class="{ active: note.pinned }"
                    :title="note.pinned ? '取消置顶' : (props.reports ? '置顶报告' : '置顶笔记')"
                    :aria-label="note.pinned ? '取消置顶' : (props.reports ? '置顶报告' : '置顶笔记')"
                    @click="handleTogglePin(note.id)"
                  >
                    <Pin :size="12" />
                  </button>
                  <button
                    v-if="meetingForReport(note.id)"
                    type="button"
                    class="row-icon-btn danger"
                    title="清空会议纪要并从工作报告移除"
                    aria-label="清空会议纪要"
                    @click="handleClearMeetingReport(meetingForReport(note.id)!.id)"
                  >
                    <Trash2 :size="12" />
                  </button>
                  <button
                    v-else-if="!props.reports || store.reportSnapshots.find((report) => report.id === note.id)?.isFreeReport || Boolean(meetingNoteForReport(note.id))"
                    type="button"
                    class="row-icon-btn danger"
                    :title="props.meetingId ? '解除本会议关联，保留笔记' : (props.reports ? '删除报告' : '删除笔记')"
                    :aria-label="props.meetingId ? '解除本会议关联' : (props.reports ? '删除报告' : '删除笔记')"
                    @click="handleDeleteNote(note.id)"
                  >
                    <X v-if="props.meetingId" :size="12" />
                    <Trash2 v-else :size="12" />
                  </button>
                </div>
              </div>

              <div class="note-item-preview">
                {{ getNotePreview(note) }}
              </div>

              <div class="note-item-foot">
                <span
                  v-if="store.getProject(note.projectId) || (props.reports && note.projectId)"
                  class="pill slate note-proj-pill"
                  :title="props.reports && sourceProjects.get(note.id) ? `来源项目：${store.getProject(note.projectId)?.name || note.projectId}（非显式归属）` : (store.getProject(note.projectId)?.name || note.projectId)"
                >
                  <span
                    class="tab-proj-dot"
                    :style="{ background: store.getProject(note.projectId)?.color }"
                  />
                  <span class="note-proj-pill-text">
                    {{ props.reports && sourceProjects.get(note.id) ? '来源项目 · ' : '' }}{{ store.getProject(note.projectId)?.name || note.projectId }}
                  </span>
                </span>
                <span v-else class="pill slate note-proj-pill-empty">{{ props.reports ? '未关联项目' : '通用草稿' }}</span>

                <span class="tabular note-item-time">
                  {{ displayNoteTime(note.updatedAt) }}
                </span>
              </div>
            </div>
          </template>

          <div v-else class="notes-empty-list">
            <NotebookPen :size="24" class="notes-empty-icon" />
            <div class="notes-empty-text">
              {{ searchQuery || projectFilter || reportKindFilter ? `没有匹配的${props.reports ? '报告' : '笔记'}` : (props.reports ? '还没有报告' : '还没有自由笔记') }}
            </div>
            <button
              type="button"
              class="btn-secondary btn-empty-create"
              @click="handleCreateNote"
            >
              <Plus :size="12" />
              <span>{{ props.reports ? '新建报告' : '新建笔记' }}</span>
            </button>
          </div>
        </div>
      </aside>

      <!-- Right Editor Pane -->
      <section class="notes-editor-pane" :aria-label="props.reports ? '报告编辑器' : '笔记编辑器'">
        <MeetingMinutesEditor v-if="activeMeetingReport" :meeting="activeMeetingReport" @clear="handleClearMeetingReport(activeMeetingReport.id)" />
        <template v-else-if="activeNote">
          <!-- Title & Action Header -->
          <div class="note-editor-header">
            <div class="note-title-row">
              <input
                ref="titleInputRef"
                v-model="titleDraft"
                type="text"
                class="note-title-input"
                :placeholder="props.reports ? '输入报告标题…' : '输入笔记标题…'"
                @input="handleTitleInput"
              />

              <div class="note-header-actions">
                <button
                  type="button"
                  class="row-icon-btn"
                  :class="{ active: activeNote.pinned }"
                  :title="activeNote.pinned ? '取消置顶' : (props.reports ? '置顶此报告' : '置顶此笔记')"
                  aria-label="切换置顶状态"
                  @click="handleTogglePin(activeNote.id)"
                >
                  <Pin :size="14" />
                </button>

                <button
                  v-if="!props.reports"
                  type="button"
                  class="btn-secondary btn-header-action"
                  title="将当前选中文本（未选中则取全文）转入需求与任务"
                  @mousedown.prevent
                  @click="handleConvertToWorkItem"
                >
                  <CheckSquare :size="13" class="icon-ok" />
                  <span>
                    {{ selectedExcerpt ? `转为需求 (${selectedExcerpt.length}字)` : '转为需求' }}
                  </span>
                </button>

                <button
                  v-if="!props.reports"
                  type="button"
                  class="btn-primary btn-header-action"
                  title="打开 AI 项目记忆助手并提炼当前笔记内容"
                  @mousedown.prevent
                  @click="handleSendToAi"
                >
                  <Sparkles :size="13" />
                  <span>发给 AI 提炼</span>
                </button>

                <button
                  v-if="!props.reports || activeReport?.isFreeReport || Boolean(activeLinkedMeetingNote)"
                  type="button"
                  class="row-icon-btn danger"
                  :title="props.meetingId ? '解除本会议关联，保留笔记' : (props.reports ? '删除当前报告' : '删除当前笔记')"
                  :aria-label="props.meetingId ? '解除本会议关联' : (props.reports ? '删除当前报告' : '删除当前笔记')"
                  @click="handleDeleteNote(activeNote.id)"
                >
                  <X v-if="props.meetingId" :size="14" />
                  <Trash2 v-else :size="14" />
                </button>
              </div>
            </div>

            <!-- Metadata Row: Project + Tags + Status -->
            <div class="note-meta-row">
              <select v-if="activeReport" :value="reportKind(activeReport)" class="mini-select" aria-label="报告类型" @change="handleReportKindChange">
                <option v-for="(label, kind) in reportKindLabels" :key="kind" :value="kind">{{ label }}</option>
              </select>
              <div class="note-meta-project">
                <Folder :size="12" class="note-meta-icon" />
                <select
                  :value="activeSourceProject ? '__REPORT_SOURCE__' : activeNote.projectId"
                  class="mini-select note-meta-select"
                  :aria-label="props.reports ? '报告归属项目' : '笔记归属项目'"
                  @change="handleProjectChange"
                >
                  <option v-if="activeSourceProject" value="__REPORT_SOURCE__" disabled>来源项目：{{ store.getProject(activeSourceProject)?.name || activeSourceProject }}（非显式归属）</option>
                  <option value="">{{ props.reports ? '不归属项目' : '通用草稿（不归属项目）' }}</option>
                  <option v-if="activeNote.projectId && !activeSourceProject && !store.getProject(activeNote.projectId)" :value="activeNote.projectId" disabled>{{ activeNote.projectId }}（项目不存在）</option>
                  <option v-for="proj in store.projects" :key="proj.id" :value="proj.id">
                    {{ proj.name }}
                  </option>
                </select>
              </div>

              <div class="note-meta-tags">
                <Tag :size="12" class="note-meta-icon" />
                <input
                  ref="tagsInputRef"
                  v-model="tagsDraft"
                  type="text"
                  class="mini-input note-tags-input"
                  placeholder="标签（逗号分隔，如：方案, 评审, 待确认）"
                  @blur="handleTagsCommit"
                  @keydown.enter.prevent="handleTagsCommit"
                />
              </div>

              <div class="tabular note-meta-stats">
                <span>{{ plainTextLength }} 字</span>
                <span aria-hidden="true">·</span>
                <span class="note-meta-status">{{ lastSavedLabel }}</span>
              </div>
            </div>
          </div>

          <NoteAssociations v-if="activeNote && (!props.reports || Boolean(activeLinkedMeetingNote))" :note="activeNote" :meeting-id="props.meetingId" />
          <details v-if="!props.reports && noteDraftRecoveries.length" class="note-recoveries" aria-label="保留的笔记冲突草稿">
            <summary>已保留 {{ noteDraftRecoveries.length }} 份编号冲突前的笔记草稿</summary>
            <p>草稿与当前正文分开保存，可复制内容后自行整理。</p>
            <div v-for="entry in noteDraftRecoveries" :key="entry.id" class="note-recovery-entry">
              <strong>原笔记编号 {{ entry.originalItemId }}</strong>
              <textarea readonly class="field-textarea" aria-label="保留的笔记草稿正文" :value="htmlToPlainText(noteRecoverySource(entry))" />
              <details><summary>查看富文本源码</summary><pre>{{ noteRecoverySource(entry) }}</pre></details>
            </div>
          </details>
          <div v-if="externalConflict" role="alert" class="note-conflict-banner">
            {{ activeReport ? '此报告已被外部修改。继续输入会自动创建本地编辑冲突副本，保留两个版本。' : '此笔记已被外部修改，本地草稿已保留。' }}
            <button type="button" class="btn-secondary" @click="discardCanvasDraft">放弃草稿并加载外部版本</button>
            <button v-if="!activeReport && pendingCanvasDraft" type="button" class="btn-secondary" @click="confirmOverwriteCanvasDraft">使用本地草稿</button>
          </div>
          <details v-if="activeReport && (activeReport.markdown || activeReport.summary || activeReport.entries?.length || activeReport.referenceIds)" class="report-snapshot-details">
            <summary>查看原始快照与来源（不会随正文编辑改变）</summary>
            <div v-if="activeReport.referenceRemapWarning" role="alert">来源编号曾被重分配，原文中的旧编号请核对。</div>
            <pre class="report-paper">{{ displayMentionText(activeReport.markdown || activeReport.summary || '', store.people) }}</pre>
            <div v-if="activeReport.referenceIds">项目：{{ activeReport.referenceIds.projectIds.join('、') || '无' }}；人员：{{ activeReport.referenceIds.personIds.map((id) => store.getPerson(id).name).join('、') || '无' }}；事项：{{ activeReport.referenceIds.itemIds.join('、') || '无' }}；里程碑：{{ activeReport.referenceIds.milestoneIds?.join('、') || '无' }}；风险：{{ activeReport.referenceIds.riskIds?.join('、') || '无' }}</div>
            <div v-for="(entry, index) in activeReport.entries ?? []" :key="index" class="report-snapshot-entry">
              {{ entry.date }} · {{ entry.personName || store.getPerson(entry.personId).name }} · {{ entry.projectName || entry.projectId || '跨项目' }}
              · {{ entry.entryType === 'planned' || entry.entryType === 'prefill' ? '计划/预填' : '实际' }}
              · {{ entry.hours === null ? '待补工时' : `${entry.hours}h` }} · {{ displayMentionText(entry.note, store.people) }}
              <span v-if="entry.worklogId"> · 工作记录 {{ entry.worklogId }}</span>
              <span v-if="entry.meetingId || entry.meetingTitle || entry.meetingOccurrenceDate || entry.meetingActualDate"> · 会议 {{ snapshotMeetingText(entry) }}</span>
              <span v-if="entry.itemId"> · 事项 {{ entry.itemId }}</span>
              <span v-if="entry.workCategory"> · 类别 {{ entry.workCategory }}</span>
            </div>
          </details>

          <!-- Rich Formatting Toolbar -->
          <div class="note-toolbar" role="toolbar" aria-label="富文本格式工具栏">
            <button
              type="button"
              class="row-icon-btn"
              title="一级标题 (H1)"
              aria-label="一级标题"
              @mousedown.prevent
              @click="execFormat('formatBlock', '<h1>')"
            >
              <Heading1 :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="二级标题 (H2)"
              aria-label="二级标题"
              @mousedown.prevent
              @click="execFormat('formatBlock', '<h2>')"
            >
              <Heading2 :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="三级标题 (H3)"
              aria-label="三级标题"
              @mousedown.prevent
              @click="execFormat('formatBlock', '<h3>')"
            >
              <Heading3 :size="14" />
            </button>

            <span class="note-toolbar-sep" />

            <button
              type="button"
              class="row-icon-btn"
              title="加粗 (⌘B)"
              aria-label="加粗"
              @mousedown.prevent
              @click="execFormat('bold')"
            >
              <Bold :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="斜体 (⌘I)"
              aria-label="斜体"
              @mousedown.prevent
              @click="execFormat('italic')"
            >
              <Italic :size="14" />
            </button>

            <span class="note-toolbar-sep" />

            <button
              type="button"
              class="row-icon-btn"
              title="无序列表"
              aria-label="无序列表"
              @mousedown.prevent
              @click="execFormat('insertUnorderedList')"
            >
              <List :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="有序列表"
              aria-label="有序列表"
              @mousedown.prevent
              @click="execFormat('insertOrderedList')"
            >
              <ListOrdered :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="引用块"
              aria-label="引用块"
              @mousedown.prevent
              @click="execFormat('formatBlock', '<blockquote>')"
            >
              <Quote :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="行内代码"
              aria-label="行内代码"
              @mousedown.prevent
              @click="toggleInlineCode"
            >
              <Code :size="14" />
            </button>

            <span class="note-toolbar-sep" />

            <button
              type="button"
              class="row-icon-btn"
              :class="{ active: linkPopoverOpen }"
              title="插入链接"
              aria-label="插入链接"
              @mousedown.prevent
              @click="openLinkPopover"
            >
              <Link2 :size="14" />
            </button>
            <button
              type="button"
              class="row-icon-btn"
              title="清除格式"
              aria-label="清除格式"
              @mousedown.prevent
              @click="execFormat('removeFormat')"
            >
              <RemoveFormatting :size="14" />
            </button>

            <!-- Inline Link Input Bar (Electron-safe, no window.prompt) -->
            <div v-if="linkPopoverOpen" class="note-link-popover">
              <input
                ref="linkInputRef"
                v-model="linkUrlDraft"
                type="url"
                class="mini-input note-link-input"
                placeholder="https://example.com"
                @keydown.enter.prevent="confirmInsertLink"
                @keydown.esc.prevent="cancelLinkPopover"
              />
              <button
                type="button"
                class="row-icon-btn active"
                title="确认插入链接"
                aria-label="确认插入链接"
                @click="confirmInsertLink"
              >
                <Check :size="13" />
              </button>
              <button
                type="button"
                class="row-icon-btn"
                title="取消"
                aria-label="取消插入链接"
                @click="cancelLinkPopover"
              >
                <X :size="13" />
              </button>
            </div>
          </div>

          <div v-if="pendingMediaPaste || pendingMediaFragment || mediaLayoutError || missingMedia" class="note-media-status" role="status">
            <template v-if="pendingMediaPaste">
              图片尚未插入；原图仍保留在待重试区。
              <button type="button" class="text-btn" :disabled="mediaPasteBusy" @click="pastePendingMedia(pendingMediaPaste)">重试图片</button>
              <button type="button" class="text-btn" :disabled="mediaPasteBusy" @click="discardPendingMediaPaste">放弃本次粘贴</button>
            </template>
            <template v-if="pendingMediaFragment">
              有一段图片内容等待插入原笔记。
              <button type="button" class="text-btn" @click="insertPendingMediaFragment">插入内容</button>
            </template>
            <template v-if="mediaLayoutError">
              {{ mediaLayoutError }}
              <button type="button" class="text-btn" @click="syncMediaLayout">重试目录同步</button>
            </template>
            <span v-if="missingMedia">图片文件无法访问，请检查项目或 PM Book 媒体目录。</span>
          </div>

          <!-- Rich Paste & Long-Form Editable Canvas -->
          <div ref="canvasWrapRef" class="note-canvas-wrap">
            <div
              ref="canvasRef"
              contenteditable="true"
              class="note-rich-canvas"
              :data-placeholder="props.reports ? '开始自由书写报告，或从网页、飞书、Word 等复制粘贴。' : '开始自由书写，或直接从网页 / 飞书 / Word / Notion 复制粘贴（完整保留标题、粗体、列表、表格、链接与代码块）…\n\n提示：划选任意片段后点击右上角「转为需求」即可直接转入需求与任务。'"
              @input="handleCanvasInput"
              @paste="handlePaste"
              @drop="handleCanvasDrop"
              @error.capture="handleCanvasMediaError"
              @click="handleCanvasClick"
              @dblclick="handleCanvasDblClick"
              @scroll="handleCanvasScroll"
              @keydown="handleRichMentionKeydown"
              @compositionstart="richMentionComposing = true"
              @compositionend="richMentionComposing = false; updateRichMention()"
              @blur="handleCanvasBlur"
              @mouseup="updateSelectionExcerpt"
              @keyup="updateSelectionExcerpt(); updateRichMention()"
            />

            <div
              v-if="selectedImgState"
              class="note-img-toolbar"
              contenteditable="false"
              role="toolbar"
              aria-label="图片尺寸与预览工具栏"
              :style="imgToolbarStyle"
              @mousedown.stop
              @click.stop
            >
              <button
                v-for="preset in IMG_WIDTH_PRESETS"
                :key="preset.label"
                type="button"
                class="note-img-tool-btn"
                :class="{ active: selectedImgState.dataWidth === preset.value }"
                @click="applyImageWidthPreset(preset.value)"
              >
                {{ preset.label }}
              </button>
              <span v-if="selectedImgState.dataWidth" class="note-img-width-badge tabular">
                {{ selectedImgState.dataWidth }}
              </span>
              <span class="note-img-toolbar-sep" />
              <button
                type="button"
                class="note-img-drag-handle"
                title="按住左右拖拽调整图片宽度"
                aria-label="拖拽调宽"
                @pointerdown.prevent="startImageDrag"
                @mousedown.prevent="startImageDrag"
              >
                ↘ 拖拽调宽
              </button>
              <button
                type="button"
                class="note-img-tool-btn"
                title="放大查看原图"
                aria-label="放大查看"
                @click="openSelectedLightbox"
              >
                <ZoomIn :size="13" />
                <span>放大查看</span>
              </button>
            </div>
          </div>
          <div v-if="richMention && (richMentionOptions.length || richMention.query.trim())" class="note-mention-menu" role="listbox"
            :style="{ left: `${richMention.left}px`, top: `${richMention.top}px` }" aria-label="选择提及人员">
            <button v-for="(person, index) in richMentionOptions" :key="person.id" type="button" role="option"
              :aria-selected="index === richMentionIndex" :class="{ active: index === richMentionIndex }"
              @mousedown.prevent @click="insertRichMention(person)">
              <span>@{{ person.name }}</span><small>{{ mentionPersonDescription(person) }}</small>
            </button>
            <button v-if="richMention.query.trim() && richMention.query.length <= 80" type="button" @mousedown.prevent @click="insertRichMention(createTemporaryMentionPerson(richMention.query))">
              使用“{{ richMention.query }}”（临时）
            </button>
            <div>↑↓ 选择 · Enter 确认 · Esc 关闭</div>
          </div>
        </template>

        <!-- Empty Editor State -->
        <div v-else class="note-empty-editor">
          <NotebookPen :size="34" class="note-empty-editor-icon" />
          <div class="note-empty-editor-title">
            {{ props.reports ? '自由书写工作报告' : '自由思考、长文粘贴与灵感沉淀区' }}
          </div>
          <div class="note-empty-editor-desc">
            {{ props.reports ? '新建日报、周报、月报或其他报告，随时继续编辑。' : '从飞书文档、Word、Notion 或网页直接复制粘贴即可保留层级标题、表格、列表与代码格式；随时划选关键段落转入项目需求与任务。' }}
          </div>
          <button type="button" class="btn-primary" @click="handleCreateNote">
            <Plus :size="14" />
            <span>{{ props.reports ? '新建第一篇报告' : '新建第一篇自由笔记' }}</span>
          </button>
        </div>
      </section>
    </div>

    <!-- Image Lightbox Preview Modal -->
    <div
      v-if="lightboxImage"
      ref="lightboxRef"
      class="note-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="图片放大预览"
      tabindex="-1"
      @click.self="closeLightbox"
      @keydown.esc.stop.prevent="closeLightbox"
    >
      <div class="note-lightbox-dialog">
        <div class="note-lightbox-header">
          <span class="note-lightbox-title">{{ lightboxImage.alt }}</span>
          <button
            type="button"
            class="row-icon-btn note-lightbox-close"
            title="关闭预览 (Esc)"
            aria-label="关闭预览"
            @click="closeLightbox"
          >
            <X :size="16" />
          </button>
        </div>
        <div class="note-lightbox-body">
          <img :src="lightboxImage.src" :alt="lightboxImage.alt" class="note-lightbox-img" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Obsidian-Style Free Notes & Reports Workbench */
.notes-layout {
  display: grid;
  grid-template-columns: 270px minmax(0, 1fr);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  height: calc(100vh - 150px);
  min-height: 480px;
  overflow: hidden;
}

@container main-canvas (max-width: 820px) {
  .notes-layout {
    grid-template-columns: 1fr;
    height: auto;
  }
}

.notes-sidebar {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-hairline);
  background: var(--bg-shell);
  min-height: 0;
}

.notes-sidebar-filters {
  padding: 10px;
  border-bottom: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.notes-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.notes-search-icon {
  position: absolute;
  left: 8px;
  color: var(--text-muted);
  pointer-events: none;
}

.notes-search-input {
  width: 100%;
  padding-left: 26px;
}

.notes-filter-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.notes-project-filter {
  flex: 1;
  min-width: 0;
}

.btn-create-compact {
  height: 28px;
  padding: 0 9px;
}

.notes-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
}

.note-list-item {
  width: 100%;
  text-align: left;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  margin-bottom: 3px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.note-list-item:hover {
  background: var(--bg-hover);
}

.note-list-item.active {
  background: var(--bg-active);
  border-color: var(--border-hairline);
}

.note-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.note-item-title-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.note-pin-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.note-item-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-item-preview {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-item-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 2px;
}

.note-proj-pill {
  max-width: 125px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-proj-pill-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-proj-pill-empty {
  opacity: 0.72;
}

.note-item-time {
  font-size: 10.5px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.notes-empty-list {
  padding: 36px 14px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
}

.notes-empty-icon {
  opacity: 0.5;
}

.notes-empty-text {
  font-size: 12px;
}

.btn-empty-create {
  height: 27px;
  font-size: 11.5px;
}

/* Editor Pane */
.notes-editor-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--bg-surface);
}

.note-editor-header {
  padding: 12px 16px 10px;
  border-bottom: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--bg-surface);
}

.note-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.note-title-input {
  flex: 1;
  min-width: 180px;
  border: none;
  background: transparent;
  font-size: 17px;
  font-weight: 680;
  color: var(--text-primary);
  outline: none;
  letter-spacing: -0.015em;
}

.note-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.btn-header-action {
  height: 28px;
  font-size: 11.5px;
}

.icon-ok {
  color: var(--ok);
}

.note-meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
}

.note-meta-project {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.note-meta-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.note-meta-select {
  height: 25px;
  font-size: 11.5px;
}

.note-meta-tags {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 120px;
}

.note-tags-input {
  height: 25px;
  flex: 1;
  max-width: 300px;
  font-size: 11.5px;
}

.note-meta-stats {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-faint);
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex-shrink: 0;
  min-width: 190px;
  font-variant-numeric: tabular-nums;
  gap: 6px;
  white-space: nowrap;
}

.note-meta-status {
  min-width: 126px;
  text-align: right;
}

.note-recoveries { padding: 8px 16px; font-size: 12px; color: var(--text-muted); }
.note-recoveries summary { cursor: pointer; }
.note-recovery-entry { display: grid; gap: 6px; padding-top: 8px; }
.note-recovery-entry textarea { min-height: 72px; }
.note-recovery-entry pre { white-space: pre-wrap; overflow-wrap: anywhere; }

.note-conflict-banner {
  padding: 8px 16px;
  color: var(--warn);
}

.report-snapshot-details {
  padding: 6px 16px;
  font-size: 12px;
}

.report-snapshot-details[open] {
  max-height: 200px;
  overflow-y: auto;
  border-bottom: 1px solid var(--border-hairline);
}

.report-snapshot-entry {
  padding-top: 5px;
  overflow-wrap: anywhere;
}

.report-paper {
  margin: 0;
  padding: 16px 18px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-primary);
  background: var(--bg-surface);
}

.note-toolbar {
  position: sticky;
  top: 0;
  z-index: 5;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  flex-wrap: wrap;
}

.note-toolbar-sep {
  width: 1px;
  height: 15px;
  background: var(--border-hairline);
  margin: 0 3px;
}

.note-link-popover {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 6px;
  padding-left: 8px;
  border-left: 1px solid var(--border-hairline);
}

.note-link-input {
  height: 24px;
  width: 210px;
  font-size: 11.5px;
}

/* Rich Contenteditable Canvas & :deep() Rules for Dynamic HTML */
.note-media-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 16px;
  color: var(--text-muted);
  font-size: 12px;
}

.note-canvas-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.note-rich-canvas {
  flex: 1;
  overflow-y: auto;
  padding: 18px 24px 36px;
  outline: none;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--text-primary);
}

.note-rich-canvas:empty::before {
  content: attr(data-placeholder);
  color: var(--text-faint);
  pointer-events: none;
}

.note-rich-canvas :deep(h1) {
  font-size: 20px;
  font-weight: 700;
  margin: 14px 0 8px;
}

.note-rich-canvas :deep(h2) {
  font-size: 16.5px;
  font-weight: 650;
  margin: 12px 0 6px;
}

.note-rich-canvas :deep(h3) {
  font-size: 14.5px;
  font-weight: 650;
  margin: 10px 0 4px;
}

.note-rich-canvas :deep(p) {
  margin: 0 0 8px;
}

.note-rich-canvas :deep(ul),
.note-rich-canvas :deep(ol) {
  margin: 4px 0 10px 20px;
  padding: 0;
}

.note-rich-canvas :deep(blockquote) {
  margin: 8px 0;
  padding: 6px 12px;
  border-left: 3px solid var(--accent);
  background: var(--bg-surface-2);
  color: var(--text-secondary);
}

.note-rich-canvas :deep(pre),
.note-rich-canvas :deep(code) {
  font-family: var(--font-mono);
  background: var(--bg-code);
  border-radius: var(--radius-xs);
}

.note-rich-canvas :deep(pre) {
  padding: 10px 12px;
  overflow-x: auto;
  margin: 8px 0;
}

.note-rich-canvas :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin: 10px 0;
}

.note-rich-canvas :deep(th),
.note-rich-canvas :deep(td) {
  border: 1px solid var(--border-strong);
  padding: 6px 9px;
}

.note-rich-canvas :deep(a) {
  color: var(--accent);
  text-decoration: underline;
}

.note-rich-canvas :deep(img) {
  display: inline-block;
  vertical-align: middle;
  margin: 6px 0;
  border-radius: var(--radius-sm);
  cursor: zoom-in;
  transition: box-shadow 0.15s ease;
}

.note-rich-canvas :deep(img:not([data-img-width])) {
  max-width: min(520px, 100%);
  max-height: 360px;
  width: auto;
  height: auto;
  object-fit: contain;
}

.note-rich-canvas :deep(img[data-img-width]) {
  max-width: 100%;
  height: auto;
}

.note-rich-canvas :deep(img[data-img-width="25%"]) {
  width: 25%;
}

.note-rich-canvas :deep(img[data-img-width="35%"]) {
  width: 35%;
}

.note-rich-canvas :deep(img[data-img-width="50%"]) {
  width: 50%;
}

.note-rich-canvas :deep(img[data-img-width="60%"]) {
  width: 60%;
}

.note-rich-canvas :deep(img[data-img-width="75%"]) {
  width: 75%;
}

.note-rich-canvas :deep(img[data-img-width="85%"]) {
  width: 85%;
}

.note-rich-canvas :deep(img[data-img-width="100%"]) {
  width: 100%;
}

.note-rich-canvas :deep(img[data-img-selected="true"]) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.14);
}

/* Floating Image Resize & Preview Toolbar */
.note-img-toolbar {
  position: absolute;
  z-index: 30;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  flex-wrap: wrap;
  max-width: calc(100% - 24px);
}

.note-img-tool-btn,
.note-img-drag-handle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.note-img-tool-btn:hover,
.note-img-drag-handle:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.note-img-tool-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent);
  font-weight: 600;
}

.note-img-drag-handle {
  cursor: ew-resize;
  border-color: var(--border-hairline);
  background: var(--bg-surface-2);
}

.note-img-width-badge {
  font-size: 11px;
  color: var(--text-muted);
  padding: 0 4px;
}

.note-img-toolbar-sep {
  width: 1px;
  height: 14px;
  background: var(--border-hairline);
  margin: 0 2px;
}

/* Lightbox Modal */
.note-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.72);
  outline: none;
}

.note-lightbox-dialog {
  display: flex;
  flex-direction: column;
  max-width: min(92vw, 1280px);
  max-height: 90vh;
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}

.note-lightbox-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
}

.note-lightbox-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-lightbox-close {
  flex-shrink: 0;
}

.note-lightbox-body {
  padding: 16px;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-shell);
}

.note-lightbox-img {
  max-width: 100%;
  max-height: calc(90vh - 90px);
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--radius-xs);
}

.note-rich-canvas :deep(.pm-mention) {
  color: var(--accent);
  font-weight: 650;
}

/* @Mention Floating Menu */
.note-mention-menu {
  position: fixed;
  z-index: 2000;
  width: 290px;
  max-height: 210px;
  overflow: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  box-shadow: 0 8px 24px #0003;
}

.note-mention-menu button {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}

.note-mention-menu button:hover,
.note-mention-menu button.active {
  color: var(--accent);
  background: var(--accent-soft);
}

.note-mention-menu small,
.note-mention-menu > div {
  color: var(--text-muted);
  font-size: 11px;
}

.note-mention-menu > div {
  padding: 6px 10px;
  border-top: 1px solid var(--border-hairline);
}

/* Empty Editor State */
.note-empty-editor {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px;
  color: var(--text-muted);
  text-align: center;
}

.note-empty-editor-icon {
  color: var(--accent);
  opacity: 0.72;
}

.note-empty-editor-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.note-empty-editor-desc {
  font-size: 12px;
  max-width: 380px;
  line-height: 1.6;
}
</style>
