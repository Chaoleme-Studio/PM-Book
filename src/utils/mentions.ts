import type { Person } from '@/types/pmbook';

/** Compact name used in a mention token. */
export function mentionName(person: Person): string {
  const full = person.name.trim();
  return full.split(/[\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+/)[0] || '未命名人员';
}

/** Persist the selected identity so a later rename or same-name member cannot retarget it. */
export function mentionToken(person: Person): string {
  const name = mentionName(person);
  return `@${name}(${person.id})`;
}

/** Describe a suggestion using only information meant for people to read. */
export function mentionPersonDescription(person: Person): string {
  const details = [person.dept, person.title].map((value) => value?.trim()).filter(Boolean);
  if (person.temporary) details.push('临时');
  else if (person.external) details.push('外部');
  else if (!details.length) details.push('项目成员');
  return details.join(' · ');
}

/** Generate a draft-only identity; the store persists it only with its source. */
export function createTemporaryMentionPerson(rawName: string): Person {
  const name = rawName.trim();
  if (!name || name.length > 80 || /[\r\n]/.test(name)) {
    throw new Error('请输入 80 字以内的临时人员姓名');
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const id = `U-TMP-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  return { id, name, short: name.slice(0, 1), title: '', dept: '', capacityHours: 0, external: true, temporary: true, tags: [] };
}

/** Parse only explicit, securely generated draft tokens; never infer from plain prose. */
export function temporaryMentionsInText(text: string): Array<{ id: string; name: string }> {
  const result: Array<{ id: string; name: string }> = [];
  const pattern = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]{1,80})\((U-TMP-[a-f0-9]{32})\)/gi;
  for (const match of text.matchAll(pattern)) result.push({ name: match[1], id: match[2] });
  return result;
}

export interface MentionSegment {
  text: string;
  mentioned: boolean;
  display?: string;
}

/** Segment explicit mentions without injecting HTML or inferring an identity from a name. */
export function splitMentionText(text: string, people: Person[]): MentionSegment[] {
  if (!text.includes('@')) return [{ text, mentioned: false }];
  const result: MentionSegment[] = [];
  const pattern = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)(?:\(([^()\s]+)\))?/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const value = match[1];
    const id = match[2];
    const person = id ? people.find((candidate) => candidate.id === id) : undefined;
    const explicit = Boolean(id && (person || /^U-[\w.-]+$/i.test(id)));
    if (!explicit || match.index === undefined) continue;
    const end = match.index + match[0].length;
    if (match.index > cursor) result.push({ text: text.slice(cursor, match.index), mentioned: false });
    result.push({ text: text.slice(match.index, end), mentioned: true, display: `@${person?.name.trim() || value}` });
    cursor = end;
  }
  if (cursor < text.length) result.push({ text: text.slice(cursor), mentioned: false });
  return result.length ? result : [{ text, mentioned: false }];
}

/** Human-readable text for previews and exports. */
export function displayMentionText(text: string, people: Person[]): string {
  return splitMentionText(text, people).map((part) => part.display || part.text).join('');
}

export interface MentionEditorRange {
  start: number;
  end: number;
  token: string;
}

export interface MentionEditorState {
  text: string;
  mentions: MentionEditorRange[];
}

/** Keep the persisted identity separately from the editable, human-readable name. */
export function decodeMentionEditorText(raw: string, people: Person[]): MentionEditorState {
  let text = '';
  const mentions: MentionEditorRange[] = [];
  for (const part of splitMentionText(raw, people)) {
    const visible = part.display || part.text;
    if (part.mentioned && part.display) {
      mentions.push({ start: text.length, end: text.length + visible.length, token: part.text });
    }
    text += visible;
  }
  return { text, mentions };
}

export function encodeMentionEditorText(state: MentionEditorState): string {
  let result = '';
  let cursor = 0;
  for (const mention of state.mentions) {
    result += state.text.slice(cursor, mention.start) + mention.token;
    cursor = mention.end;
  }
  return result + state.text.slice(cursor);
}

/** Preserve identities outside an edit and remove the identity if its visible name was edited. */
export function applyMentionEditorEdit(
  state: MentionEditorState,
  text: string,
  before?: { start: number; end: number; inputType: string }
): MentionEditorState {
  const old = state.text;
  if (old === text) return state;
  // There are no stored identities to relocate. Avoid walking a long
  // transcript character by character on every input event.
  if (state.mentions.length === 0) return { text, mentions: [] };
  let start = 0;
  let end = old.length;
  let usedSelection = false;
  if (before && !before.inputType.startsWith('history')) {
    let from = before.start;
    let to = before.end;
    const removed = old.length - text.length;
    if (from === to && removed > 0 && before.inputType.startsWith('delete')) {
      if (before.inputType.includes('Backward')) from = Math.max(0, from - removed);
      else to = Math.min(old.length, to + removed);
    }
    const suffixLength = old.length - to;
    if (from >= 0 && to >= from && suffixLength <= text.length - from &&
      old.slice(0, from) === text.slice(0, from) &&
      old.slice(to) === text.slice(text.length - suffixLength)) {
      start = from;
      end = to;
      usedSelection = true;
    }
  }
  if (!usedSelection) {
    while (start < old.length && start < text.length && old[start] === text[start]) start += 1;
    let nextEnd = text.length;
    while (end > start && nextEnd > start && old[end - 1] === text[nextEnd - 1]) {
      end -= 1;
      nextEnd -= 1;
    }
  }
  const delta = text.length - old.length;
  const mentions = state.mentions.flatMap((mention) => {
    if (mention.end <= start) return [mention];
    if (mention.start >= end) return [{ ...mention, start: mention.start + delta, end: mention.end + delta }];
    return [];
  });
  return { text, mentions };
}
