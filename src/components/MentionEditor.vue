<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useAttrs, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { applyMentionEditorEdit, createTemporaryMentionPerson, decodeMentionEditorText, encodeMentionEditorText, mentionToken, splitMentionText } from '@/utils/mentions';
import type { Person } from '@/types/pmbook';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ modelValue: string; compact?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const attrs = useAttrs();
const hasSurfaceClass = computed(() => /\b(?:mini-input|field-input|field-textarea)\b/.test(String(attrs.class ?? '')));
const passthroughAttrs = computed(() => {
  const { onKeydown: _ignored, ...rest } = attrs as Record<string, unknown>;
  return rest;
});
const store = usePmBookStore();
const input = ref<HTMLTextAreaElement | null>(null);
const mirror = ref<HTMLDivElement | null>(null);
const match = ref<{ start: number; end: number; query: string } | null>(null);
let dismissed: { start: number; end: number; query: string } | null = null;
const highlighted = ref(0);
const explicitlyNavigated = ref(false);
const composing = ref(false);
const editorState = ref(decodeMentionEditorText(props.modelValue || '', store.people));
let beforeEdit: { start: number; end: number; inputType: string } | undefined;
const segments = computed(() => splitMentionText(encodeMentionEditorText(editorState.value), store.people));
// The mirror duplicates layout work for the entire document.  A normal textarea
// can render long transcripts directly until there is an actual mention to color.
const hasHighlightedMentions = computed(() => segments.value.some((part) => part.mentioned));
const maxMentionQueryLength = computed(() => store.activePeople.reduce((max, person) =>
  Math.max(max, (person.name || '').length, (person.short || '').length, (person.dept || '').length, (person.id || '').length), 80));
watch(() => props.modelValue, (value) => {
  if ((value || '') !== encodeMentionEditorText(editorState.value)) {
    editorState.value = decodeMentionEditorText(value || '', store.people);
  }
});
watch(() => store.people.map((p) => `${p.id}\u0000${p.name}`).join('\n'), () => {
  editorState.value = decodeMentionEditorText(props.modelValue || '', store.people);
});
const suggestions = computed(() => {
  if (!match.value) return [];
  const query = match.value.query.toLocaleLowerCase();
  return [...store.activePeople].filter((person) => !person.temporary)
    .filter((person) => `${person.name} ${person.short} ${person.dept} ${person.id}`.toLocaleLowerCase().includes(query))
    .sort((a, b) => Number(Boolean(a.external)) - Number(Boolean(b.external)) || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 10);
});
const temporaryName = computed(() => {
  const name = match.value?.query.trim() ?? '';
  return name.length <= 80 ? name : '';
});
const exactMatches = computed(() => {
  const name = temporaryName.value.toLocaleLowerCase();
  return name ? store.activePeople.filter((person) => person.name.trim().toLocaleLowerCase() === name) : [];
});

function copyTextStyle(): void {
  if (!input.value || !mirror.value) return;
  const style = getComputedStyle(input.value);
  const target = mirror.value.style;
  target.font = style.font;
  target.lineHeight = style.lineHeight;
  target.letterSpacing = style.letterSpacing;
  target.padding = style.padding;
  target.borderWidth = style.borderWidth;
  target.borderRadius = style.borderRadius;
  target.boxSizing = style.boxSizing;
  target.textAlign = style.textAlign;
  mirror.value.scrollTop = input.value.scrollTop;
  mirror.value.scrollLeft = input.value.scrollLeft;
}

watch(hasHighlightedMentions, (visible) => {
  if (visible) void nextTick(copyTextStyle);
});

function updateQuery(): void {
  const el = input.value;
  if (!el || composing.value || el.selectionStart !== el.selectionEnd) {
    match.value = null;
    return;
  }
  const end = el.selectionStart;
  // A usable query cannot exceed the longest searchable person field (or the
  // 80-character temporary-name limit). Avoid rescanning a whole transcript
  // before the caret for every keypress.
  const offset = Math.max(0, end - maxMentionQueryLength.value - 1);
  const before = el.value.slice(offset, end);
  const found = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]*)$/.exec(before);
  const start = found ? offset + found.index : -1;
  if (!found || (start > 0 && /[a-zA-Z0-9._%+-]/.test(el.value[start - 1]))) {
    match.value = null;
    dismissed = null;
    return;
  }
  if (dismissed && dismissed.start === start && dismissed.end === end && dismissed.query === found[1]) return;
  dismissed = null;
  const previous = match.value;
  if (!previous || previous.start !== start || previous.end !== end || previous.query !== found[1]) {
    highlighted.value = 0;
    explicitlyNavigated.value = false;
  }
  match.value = { start, end, query: found[1] };
}

function rememberEdit(event: InputEvent): void {
  const el = input.value;
  beforeEdit = el ? { start: el.selectionStart, end: el.selectionEnd, inputType: event.inputType } : undefined;
}

function updateValue(event: Event): void {
  const el = event.target as HTMLTextAreaElement;
  editorState.value = applyMentionEditorEdit(editorState.value, el.value, beforeEdit);
  beforeEdit = undefined;
  // A terminated, unselected @name is a new temporary identity. Do not infer
  // an existing person from a name: a namesake may be a different individual.
  // The completed temporary name has at most 80 characters, so a bounded
  // look-behind is sufficient even for very long transcripts.
  const beforeCursor = el.value.slice(Math.max(0, el.selectionStart - 83), el.selectionStart);
  const terminated = /(?:^|[\s，。；、,.;:：!！?？()（）[\]【】"'<>])@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]{1,80})([\s，。；、,.;:：!！?？()（）[\]【】"'<>])$/.exec(beforeCursor);
  if (terminated) {
    const name = terminated[1];
    const end = el.selectionStart - terminated[2].length;
    const start = end - name.length - 1;
    if (!editorState.value.mentions.some((mention) => mention.start < end && mention.end > start)) {
      const temporary = createTemporaryMentionPerson(name);
      editorState.value.mentions.push({ start, end, token: mentionToken(temporary) });
      editorState.value.mentions.sort((a, b) => a.start - b.start);
    }
  }
  emit('update:modelValue', encodeMentionEditorText(editorState.value));
  updateQuery();
}

async function selectPerson(person: Person): Promise<void> {
  const el = input.value;
  const currentMatch = match.value;
  if (!el || !currentMatch) return;
  const after = el.value.slice(currentMatch.end);
  const token = mentionToken(person);
  const visible = `@${person.name.trim()}`;
  const separator = /^\s/.test(after) ? '' : ' ';
  const text = el.value.slice(0, currentMatch.start) + visible + separator + after;
  const next = applyMentionEditorEdit(editorState.value, text, {
    start: currentMatch.start,
    end: currentMatch.end,
    inputType: 'insertReplacementText',
  });
  next.mentions.push({ start: currentMatch.start, end: currentMatch.start + visible.length, token });
  next.mentions.sort((a, b) => a.start - b.start);
  editorState.value = next;
  const cursor = currentMatch.start + visible.length + (separator ? 1 : after ? 1 : 0);
  match.value = null;
  emit('update:modelValue', encodeMentionEditorText(next));
  await nextTick();
  el.focus();
  el.setSelectionRange(cursor, cursor);
  copyTextStyle();
}

async function createTemporaryMention(): Promise<void> {
  if (!temporaryName.value) return;
  await selectPerson(createTemporaryMentionPerson(temporaryName.value));
}

function handleKeydown(event: KeyboardEvent): boolean {
  if (composing.value || event.isComposing) {
    event.stopImmediatePropagation();
    return true;
  }
  if (!match.value) return false;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    dismissed = match.value;
    match.value = null;
    return true;
  }
  if (suggestions.value.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    event.stopImmediatePropagation();
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    highlighted.value = (highlighted.value + direction + suggestions.value.length) % suggestions.value.length;
    explicitlyNavigated.value = true;
    return true;
  }
  if ((event.key === 'Enter' || event.key === 'Tab') && !event.metaKey && !event.ctrlKey && !event.shiftKey && (suggestions.value.length || temporaryName.value)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (explicitlyNavigated.value || (!temporaryName.value && suggestions.value.length)) {
      void selectPerson(suggestions.value[highlighted.value]);
    } else if (exactMatches.value.length === 1) {
      void selectPerson(exactMatches.value[0]);
    } else if (exactMatches.value.length === 0 && temporaryName.value) {
      void createTemporaryMention();
    }
    return true;
  }
  return false;
}

function onTextareaKeydown(event: KeyboardEvent): void {
  if (handleKeydown(event)) return;
  const external = attrs.onKeydown;
  if (typeof external === 'function') {
    external(event);
  } else if (Array.isArray(external)) {
    for (const handler of external) {
      if (typeof handler === 'function') handler(event);
    }
  }
}

onMounted(copyTextStyle);
defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <div class="mention-editor" :class="{ 'mention-editor--compact': compact, 'mention-editor--surface': hasSurfaceClass }">
    <div v-if="hasHighlightedMentions" ref="mirror" class="mention-editor__mirror" aria-hidden="true"><template v-for="(part, index) in segments" :key="index"><span :class="{ 'mention-editor__mention': part.mentioned }">{{ part.display || part.text }}</span></template>{{ '\n' }}</div>
    <textarea
      ref="input"
      :value="editorState.text"
      class="mention-editor__input"
      :class="{ 'mention-editor__input--overlaid': hasHighlightedMentions }"
      autocomplete="off"
      :aria-expanded="Boolean(match && (suggestions.length || temporaryName))"
      aria-autocomplete="list"
      @beforeinput="rememberEdit"
      @input="updateValue"
      @keydown="onTextareaKeydown"
      @keyup="updateQuery"
      @click="updateQuery"
      @focus="copyTextStyle"
      @scroll="copyTextStyle"
      @blur="match = null"
      @compositionstart="composing = true"
      @compositionend="composing = false; updateQuery()"
      v-bind="passthroughAttrs"
    />
    <div v-if="match && (suggestions.length || temporaryName)" class="mention-editor__menu" role="listbox" aria-label="选择提及人员">
      <button
        v-for="(person, index) in suggestions"
        :key="person.id"
        type="button"
        role="option"
        :aria-selected="index === highlighted"
        :class="{ active: index === highlighted }"
        @mousedown.prevent
        @click="selectPerson(person)"
      >
        <span>@{{ person.name }}</span>
        <small>{{ person.dept || person.id }}{{ person.temporary ? ' · 临时' : person.external ? ' · 外部' : '' }}</small>
      </button>
      <button v-if="temporaryName" type="button" @mousedown.prevent @click="createTemporaryMention">使用“{{ temporaryName }}”（临时）</button>
      <div class="mention-editor__hint">Enter 选择唯一同名成员；有重名时用 ↑↓ 选择，空格可使用临时人员</div>
    </div>
  </div>
</template>

<style scoped>
.mention-editor { position: relative; min-width: 0; width: 100%; }
.mention-editor--compact { width: 100%; }
.mention-editor--surface { background-color: var(--bg-surface); border-radius: var(--radius-sm); }
.mention-editor__mirror { position: absolute; inset: 0; overflow: hidden; white-space: pre-wrap; overflow-wrap: break-word; word-wrap: break-word; border: solid transparent; color: var(--text-primary); pointer-events: none; }
.mention-editor__mention { color: var(--accent); }
.mention-editor__input { position: relative; display: block; width: 100%; background: transparent !important; color: var(--text-primary) !important; caret-color: var(--text-primary); }
.mention-editor__input--overlaid { color: transparent !important; }
.mention-editor__input.mini-input[rows="1"] { padding-top: 4px; padding-bottom: 4px; line-height: 18px; min-height: 28px; }
.mention-editor__input[rows="1"] { resize: none; }
.mention-editor__input::selection { background: var(--accent-soft); }
.mention-editor__input::placeholder { color: var(--text-muted); opacity: 1; }
.mention-editor__menu { position: absolute; z-index: 30; left: 0; top: calc(100% + 3px); width: min(320px, 100%); max-height: 260px; overflow: auto; background: var(--bg-surface); border: 1px solid var(--border-hairline); border-radius: var(--radius-sm); box-shadow: 0 8px 24px #0003; }
.mention-editor__menu button { display: flex; width: 100%; justify-content: space-between; gap: 12px; text-align: left; padding: 7px 10px; border: 0; background: transparent; color: var(--text-primary); cursor: pointer; }
.mention-editor__menu button:hover, .mention-editor__menu button.active { background: var(--accent-soft); color: var(--accent); }
.mention-editor__menu small, .mention-editor__hint { color: var(--text-muted); font-size: 11px; }
.mention-editor__hint { padding: 6px 10px; border-top: 1px solid var(--border-hairline); }
</style>
