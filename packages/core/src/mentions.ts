import type { Person } from './types/pmbook.ts';

/** Read only stored identities, never guess a person from unselected prose. */
export function extractMentionedPersonIds(text: string, people: Person[]): string[] {
  if (!text || !text.includes('@') || !people.length) return [];
  const known = new Set(people.map((person) => person.id));
  const found = new Set<string>();
  const pattern = /@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)\(([^()\s]+)\)/g;
  for (const match of text.matchAll(pattern)) {
    if (known.has(match[2])) found.add(match[2]);
  }
  return [...found];
}
