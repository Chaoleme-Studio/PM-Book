<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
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
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { FreeNote } from '@/types/pmbook';

const store = usePmBookStore();

const searchQuery = ref('');
const projectFilter = ref<string>(store.activeTab.projectId ?? '');
const activeNoteId = ref<string>('');

const titleDraft = ref('');
const tagsDraft = ref('');
const selectedExcerpt = ref('');
const plainTextLength = ref(0);
const lastSavedLabel = ref('已自动保存');

const titleInputRef = ref<HTMLInputElement | null>(null);
const canvasRef = ref<HTMLDivElement | null>(null);
const linkInputRef = ref<HTMLInputElement | null>(null);

const linkPopoverOpen = ref(false);
const linkUrlDraft = ref('');
let savedSelectionRange: Range | null = null;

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
  // eslint-disable-next-line no-control-regex -- strip control chars to block obfuscated javascript:/data: URLs
  const lower = trimmed.toLowerCase().replace(/[\u0000-\u001F\s]+/g, '');
  if (lower.startsWith('http://') || lower.startsWith('https://')) return true;
  return (
    lower.startsWith('data:image/png;') ||
    lower.startsWith('data:image/jpeg;') ||
    lower.startsWith('data:image/jpg;') ||
    lower.startsWith('data:image/gif;') ||
    lower.startsWith('data:image/webp;')
  );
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

  if (tag === 'a') {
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

function htmlToPlainText(html: string): string {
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
    const tag = (node as HTMLElement).tagName.toLowerCase();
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
const filteredNotes = computed<FreeNote[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const pf = projectFilter.value;

  const list = store.notes.filter((note) => {
    if (pf === '__NONE__') {
      if (note.projectId) return false;
    } else if (pf) {
      if (note.projectId !== pf) return false;
    }

    if (!q) return true;
    const titleMatch = note.title.toLowerCase().includes(q);
    const tagMatch = note.tags.some((t) => t.toLowerCase().includes(q));
    const projName = store.getProject(note.projectId)?.name.toLowerCase() ?? '';
    const projMatch = projName.includes(q);
    const bodyMatch = htmlToPlainText(note.contentHtml).toLowerCase().includes(q);
    return titleMatch || tagMatch || projMatch || bodyMatch;
  });

  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
});

const activeNote = computed<FreeNote | null>(
  () => store.notes.find((n) => n.id === activeNoteId.value) ?? null
);

function getNotePreview(note: FreeNote): string {
  const text = htmlToPlainText(note.contentHtml).replace(/\s+/g, ' ').trim();
  if (!text) return '暂无正文，支持直接粘贴网页 / 飞书 / Word / Notion 富文本…';
  return text.length > 64 ? `${text.slice(0, 64)}…` : text;
}

// --------------------------------------------------------------------------
// Editor Synchronization
// --------------------------------------------------------------------------
async function loadActiveNoteIntoEditor(note: FreeNote | null): Promise<void> {
  selectedExcerpt.value = '';
  linkPopoverOpen.value = false;
  linkUrlDraft.value = '';
  savedSelectionRange = null;

  if (!note) {
    titleDraft.value = '';
    tagsDraft.value = '';
    plainTextLength.value = 0;
    await nextTick();
    if (canvasRef.value) canvasRef.value.innerHTML = '';
    return;
  }

  titleDraft.value = note.title;
  tagsDraft.value = note.tags.join(', ');
  const safeHtml = sanitizeRichHtml(note.contentHtml);
  plainTextLength.value = htmlToPlainText(safeHtml).length;
  lastSavedLabel.value = `更新于 ${note.updatedAt}`;

  await nextTick();
  if (canvasRef.value) {
    canvasRef.value.innerHTML = safeHtml;
  }
}

watch(
  activeNoteId,
  () => {
    void loadActiveNoteIntoEditor(activeNote.value);
  },
  { flush: 'post' }
);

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
    const note = activeNote.value;
    if (!note) return;
    if (document.activeElement !== canvasRef.value) {
      if (document.activeElement !== titleInputRef.value && titleDraft.value !== note.title) {
        titleDraft.value = note.title;
      }
      const joinedTags = note.tags.join(', ');
      if (tagsDraft.value !== joinedTags) {
        tagsDraft.value = joinedTags;
      }
      const safeHtml = sanitizeRichHtml(note.contentHtml);
      plainTextLength.value = htmlToPlainText(safeHtml).length;
      lastSavedLabel.value = `更新于 ${note.updatedAt}`;
      if (canvasRef.value && canvasRef.value.innerHTML !== safeHtml) {
        canvasRef.value.innerHTML = safeHtml;
      }
    }
  },
  { flush: 'post' }
);

watch([projectFilter, searchQuery], () => {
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
        (isEditingActive && store.notes.some((n) => n.id === activeNoteId.value)))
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
    projectFilter.value = pid ?? '';
  }
);

onMounted(() => {
  if (!activeNoteId.value && filteredNotes.value[0]) {
    activeNoteId.value = filteredNotes.value[0].id;
  } else if (activeNote.value) {
    void loadActiveNoteIntoEditor(activeNote.value);
  }
});

// --------------------------------------------------------------------------
// Note CRUD & Auto-Save Handlers
// --------------------------------------------------------------------------
async function handleCreateNote(): Promise<void> {
  const targetProjectId =
    projectFilter.value && projectFilter.value !== '__NONE__'
      ? projectFilter.value
      : (store.activeTab.projectId ?? '');
  const created = store.createNote({ projectId: targetProjectId });
  activeNoteId.value = created.id;
  await nextTick();
  titleInputRef.value?.focus();
  titleInputRef.value?.select();
}

function handleSelectNote(noteId: string): void {
  if (activeNoteId.value === noteId) return;
  activeNoteId.value = noteId;
}

function handleDeleteNote(noteId: string): void {
  const wasActive = activeNoteId.value === noteId;
  store.deleteNote(noteId);
  if (wasActive) {
    activeNoteId.value = filteredNotes.value[0]?.id ?? '';
  }
}

function handleTogglePin(noteId: string): void {
  store.togglePinNote(noteId);
}

function handleTitleInput(): void {
  if (!activeNote.value) return;
  store.updateNote(activeNote.value.id, { title: titleDraft.value });
  lastSavedLabel.value = '已自动保存';
}

function handleProjectChange(e: Event): void {
  if (!activeNote.value) return;
  const val = (e.target as HTMLSelectElement).value;
  store.updateNote(activeNote.value.id, { projectId: val });
  lastSavedLabel.value = '已自动保存';
}

function handleTagsCommit(): void {
  if (!activeNote.value) return;
  const tags = Array.from(
    new Set(
      tagsDraft.value
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  );
  store.updateNote(activeNote.value.id, { tags });
  tagsDraft.value = tags.join(', ');
  lastSavedLabel.value = '已自动保存';
}

function saveCanvasContent(): void {
  if (!activeNote.value || !canvasRef.value) return;
  const cleanHtml = sanitizeRichHtml(canvasRef.value.innerHTML);
  plainTextLength.value = htmlToPlainText(cleanHtml).length;
  store.updateNote(activeNote.value.id, { contentHtml: cleanHtml });
  lastSavedLabel.value = `已保存 · ${activeNote.value.updatedAt}`;
}

function handleCanvasInput(): void {
  saveCanvasContent();
  updateSelectionExcerpt();
}

function handlePaste(e: ClipboardEvent): void {
  if (!canvasRef.value) return;
  const html = e.clipboardData?.getData('text/html') ?? '';
  const plain = e.clipboardData?.getData('text/plain') ?? '';

  if (html && html.trim()) {
    e.preventDefault();
    const cleanHtml = sanitizeRichHtml(html);
    if (cleanHtml) {
      const ok = document.execCommand('insertHTML', false, cleanHtml);
      if (!ok) {
        insertHtmlAtSelectionFallback(cleanHtml);
      }
      saveCanvasContent();
      updateSelectionExcerpt();
    }
    return;
  }

  if (plain) {
    e.preventDefault();
    const ok = document.execCommand('insertText', false, plain);
    if (!ok) {
      insertHtmlAtSelectionFallback(escapeHtml(plain).replace(/\n/g, '<br>'));
    }
    saveCanvasContent();
    updateSelectionExcerpt();
  }
}

function insertHtmlAtSelectionFallback(html: string): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !canvasRef.value) return;
  const range = sel.getRangeAt(0);
  if (!canvasRef.value.contains(range.commonAncestorContainer)) return;
  range.deleteContents();
  const frag = range.createContextualFragment(html);
  const lastNode = frag.lastChild;
  range.insertNode(frag);
  if (lastNode) {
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

function updateSelectionExcerpt(): void {
  selectedExcerpt.value = readCanvasSelectionText();
}

function handleConvertToWorkItem(): void {
  if (!activeNote.value) return;
  const liveSel = readCanvasSelectionText() || selectedExcerpt.value;
  const fullPlain = htmlToPlainText(canvasRef.value?.innerHTML ?? activeNote.value.contentHtml);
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
    ? `请结合本地项目台账，提炼自由笔记「${noteTitle}」中的核心事项、待跟进动作与风险点：\n\n${excerpt}`
    : `请结合本地项目台账，帮我梳理与自由笔记「${noteTitle}」相关的活跃事项与风险。`;

  store.aiOpen = true;
  store.askAi(prompt);
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">自由笔记</h1>
          <span class="pill accent tabular">{{ store.notes.length }} 篇</span>
          <span v-if="store.scopedProject" class="pill slate">
            <span
              class="tab-proj-dot"
              :style="{ background: store.scopedProject.color }"
            />
            <span>{{ store.scopedProject.name }}</span>
          </span>
        </div>
        <p class="view-subtitle">
          Obsidian 式富文本长记事本 · 原样保留网页 / 飞书 / Word / Notion 排版，随时划选转为事项或发给 AI 提炼
        </p>
      </div>
      <div class="view-toolbar">
        <button type="button" class="btn-primary" @click="handleCreateNote">
          <Plus :size="14" />
          <span>新建笔记</span>
        </button>
      </div>
    </div>

    <!-- Split Obsidian-Style Notes Workbench -->
    <div class="notes-layout">
      <!-- Left Sidebar: Search + Project Filter + Pinned-First List -->
      <aside class="notes-sidebar" aria-label="笔记列表">
        <div
          style="
            padding: 10px;
            border-bottom: 1px solid var(--border-hairline);
            display: flex;
            flex-direction: column;
            gap: 7px;
          "
        >
          <div style="position: relative; display: flex; align-items: center">
            <Search
              :size="13"
              style="
                position: absolute;
                left: 8px;
                color: var(--text-muted);
                pointer-events: none;
              "
            />
            <input
              v-model="searchQuery"
              type="text"
              class="mini-input"
              style="width: 100%; padding-left: 26px"
              placeholder="搜索标题、标签或正文…"
            />
          </div>

          <div style="display: flex; align-items: center; gap: 6px">
            <select
              v-model="projectFilter"
              class="mini-select"
              style="flex: 1; min-width: 0"
              aria-label="按项目筛选笔记"
            >
              <option value="">全部笔记 ({{ store.notes.length }})</option>
              <option value="__NONE__">未归属项目</option>
              <option v-for="proj in store.projects" :key="proj.id" :value="proj.id">
                {{ proj.name }}
              </option>
            </select>
            <button
              type="button"
              class="btn-primary"
              style="height: 28px; padding: 0 9px"
              title="新建自由笔记"
              @click="handleCreateNote"
            >
              <Plus :size="13" />
              <span>新建</span>
            </button>
          </div>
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
              <div
                style="
                  display: flex;
                  align-items: center;
                  justify-content: space-between;
                  gap: 6px;
                  min-width: 0;
                "
              >
                <div
                  style="
                    display: flex;
                    align-items: center;
                    gap: 5px;
                    min-width: 0;
                    flex: 1;
                  "
                >
                  <Pin
                    v-if="note.pinned"
                    :size="12"
                    style="color: var(--accent); flex-shrink: 0"
                  />
                  <span
                    style="
                      font-size: 12.5px;
                      font-weight: 600;
                      color: var(--text-primary);
                      overflow: hidden;
                      text-overflow: ellipsis;
                      white-space: nowrap;
                    "
                  >
                    {{ note.title || '未命名笔记' }}
                  </span>
                </div>

                <div class="row-icon-actions" @click.stop>
                  <button
                    type="button"
                    class="row-icon-btn"
                    :class="{ active: note.pinned }"
                    :title="note.pinned ? '取消置顶' : '置顶笔记'"
                    :aria-label="note.pinned ? '取消置顶' : '置顶笔记'"
                    @click="handleTogglePin(note.id)"
                  >
                    <Pin :size="12" />
                  </button>
                  <button
                    type="button"
                    class="row-icon-btn danger"
                    title="删除笔记"
                    aria-label="删除笔记"
                    @click="handleDeleteNote(note.id)"
                  >
                    <Trash2 :size="12" />
                  </button>
                </div>
              </div>

              <div
                style="
                  font-size: 11.5px;
                  color: var(--text-muted);
                  overflow: hidden;
                  text-overflow: ellipsis;
                  white-space: nowrap;
                "
              >
                {{ getNotePreview(note) }}
              </div>

              <div
                style="
                  display: flex;
                  align-items: center;
                  justify-content: space-between;
                  gap: 6px;
                  margin-top: 2px;
                "
              >
                <span
                  v-if="store.getProject(note.projectId)"
                  class="pill slate"
                  style="max-width: 125px; overflow: hidden; text-overflow: ellipsis"
                >
                  <span
                    class="tab-proj-dot"
                    :style="{ background: store.getProject(note.projectId)?.color }"
                  />
                  <span style="overflow: hidden; text-overflow: ellipsis">
                    {{ store.getProject(note.projectId)?.name }}
                  </span>
                </span>
                <span v-else class="pill slate" style="opacity: 0.72">通用草稿</span>

                <span
                  class="tabular"
                  style="font-size: 10.5px; color: var(--text-faint); flex-shrink: 0"
                >
                  {{ note.updatedAt }}
                </span>
              </div>
            </div>
          </template>

          <div
            v-else
            style="
              padding: 36px 14px;
              text-align: center;
              display: flex;
              flex-direction: column;
              align-items: center;
              gap: 8px;
              color: var(--text-muted);
            "
          >
            <NotebookPen :size="24" style="opacity: 0.5" />
            <div style="font-size: 12px">
              {{ searchQuery || projectFilter ? '没有匹配的笔记' : '还没有自由笔记' }}
            </div>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px"
              @click="handleCreateNote"
            >
              <Plus :size="12" />
              <span>新建笔记</span>
            </button>
          </div>
        </div>
      </aside>

      <!-- Right Editor Pane -->
      <section class="notes-editor-pane" aria-label="笔记编辑器">
        <template v-if="activeNote">
          <!-- Title & Action Header -->
          <div
            style="
              padding: 12px 16px 10px;
              border-bottom: 1px solid var(--border-hairline);
              display: flex;
              flex-direction: column;
              gap: 8px;
              background: var(--bg-surface);
            "
          >
            <div
              style="
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
              "
            >
              <input
                ref="titleInputRef"
                v-model="titleDraft"
                type="text"
                style="
                  flex: 1;
                  min-width: 180px;
                  border: none;
                  background: transparent;
                  font-size: 17px;
                  font-weight: 680;
                  color: var(--text-primary);
                  outline: none;
                  letter-spacing: -0.015em;
                "
                placeholder="输入笔记标题…"
                @input="handleTitleInput"
              />

              <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                <button
                  type="button"
                  class="row-icon-btn"
                  :class="{ active: activeNote.pinned }"
                  :title="activeNote.pinned ? '取消置顶' : '置顶此笔记'"
                  aria-label="切换置顶状态"
                  @click="handleTogglePin(activeNote.id)"
                >
                  <Pin :size="14" />
                </button>

                <button
                  type="button"
                  class="btn-secondary"
                  style="height: 28px; font-size: 11.5px"
                  title="将当前选中文本（未选中则取全文）转化为正式事项台账"
                  @mousedown.prevent
                  @click="handleConvertToWorkItem"
                >
                  <CheckSquare :size="13" style="color: var(--ok)" />
                  <span>
                    {{ selectedExcerpt ? `转为事项 (${selectedExcerpt.length}字)` : '转为事项' }}
                  </span>
                </button>

                <button
                  type="button"
                  class="btn-primary"
                  style="height: 28px; font-size: 11.5px"
                  title="打开 AI 项目记忆助手并提炼当前笔记内容"
                  @mousedown.prevent
                  @click="handleSendToAi"
                >
                  <Sparkles :size="13" />
                  <span>发给 AI 提炼</span>
                </button>

                <button
                  type="button"
                  class="row-icon-btn danger"
                  title="删除当前笔记"
                  aria-label="删除当前笔记"
                  @click="handleDeleteNote(activeNote.id)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </div>

            <!-- Metadata Row: Project + Tags + Status -->
            <div
              style="
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                font-size: 11.5px;
              "
            >
              <div style="display: inline-flex; align-items: center; gap: 5px">
                <Folder :size="12" style="color: var(--text-muted); flex-shrink: 0" />
                <select
                  :value="activeNote.projectId"
                  class="mini-select"
                  style="height: 25px; font-size: 11.5px"
                  aria-label="笔记归属项目"
                  @change="handleProjectChange"
                >
                  <option value="">通用草稿（不归属项目）</option>
                  <option v-for="proj in store.projects" :key="proj.id" :value="proj.id">
                    {{ proj.name }}
                  </option>
                </select>
              </div>

              <div
                style="
                  display: inline-flex;
                  align-items: center;
                  gap: 5px;
                  flex: 1;
                  min-width: 180px;
                "
              >
                <Tag :size="12" style="color: var(--text-muted); flex-shrink: 0" />
                <input
                  v-model="tagsDraft"
                  type="text"
                  class="mini-input"
                  style="height: 25px; flex: 1; max-width: 300px; font-size: 11.5px"
                  placeholder="标签（逗号分隔，如：方案, 评审, 待确认）"
                  @blur="handleTagsCommit"
                  @keydown.enter.prevent="handleTagsCommit"
                />
              </div>

              <div
                class="tabular"
                style="
                  margin-left: auto;
                  font-size: 11px;
                  color: var(--text-faint);
                  display: flex;
                  align-items: center;
                  gap: 8px;
                  white-space: nowrap;
                "
              >
                <span>{{ plainTextLength }} 字</span>
                <span>·</span>
                <span>{{ lastSavedLabel }}</span>
              </div>
            </div>
          </div>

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

            <span
              style="
                width: 1px;
                height: 15px;
                background: var(--border-hairline);
                margin: 0 3px;
              "
            />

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

            <span
              style="
                width: 1px;
                height: 15px;
                background: var(--border-hairline);
                margin: 0 3px;
              "
            />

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

            <span
              style="
                width: 1px;
                height: 15px;
                background: var(--border-hairline);
                margin: 0 3px;
              "
            />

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
            <div
              v-if="linkPopoverOpen"
              style="
                display: inline-flex;
                align-items: center;
                gap: 5px;
                margin-left: 6px;
                padding-left: 8px;
                border-left: 1px solid var(--border-hairline);
              "
            >
              <input
                ref="linkInputRef"
                v-model="linkUrlDraft"
                type="url"
                class="mini-input"
                style="height: 24px; width: 210px; font-size: 11.5px"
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

          <!-- Rich Paste & Long-Form Editable Canvas -->
          <div
            ref="canvasRef"
            contenteditable="true"
            class="note-rich-canvas"
            data-placeholder="开始自由书写，或直接从网页 / 飞书 / Word / Notion 复制粘贴（完整保留标题、粗体、列表、表格、链接与代码块）…&#10;&#10;提示：划选任意片段后点击右上角「转为事项」即可直接沉淀至正式事项台账。"
            @input="handleCanvasInput"
            @paste="handlePaste"
            @mouseup="updateSelectionExcerpt"
            @keyup="updateSelectionExcerpt"
          />
        </template>

        <!-- Empty Editor State -->
        <div
          v-else
          style="
            flex: 1;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 10px;
            padding: 32px;
            color: var(--text-muted);
            text-align: center;
          "
        >
          <NotebookPen :size="34" style="color: var(--accent); opacity: 0.72" />
          <div style="font-size: 14px; font-weight: 600; color: var(--text-primary)">
            自由思考、长文粘贴与灵感沉淀区
          </div>
          <div style="font-size: 12px; max-width: 380px; line-height: 1.6">
            从飞书文档、Word、Notion 或网页直接复制粘贴即可保留层级标题、表格、列表与代码格式；随时划选关键段落转为项目事项。
          </div>
          <button type="button" class="btn-primary" @click="handleCreateNote">
            <Plus :size="14" />
            <span>新建第一篇自由笔记</span>
          </button>
        </div>
      </section>
    </div>
  </div>
</template>
