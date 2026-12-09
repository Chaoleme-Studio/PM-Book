/** Split one quick note into its first non-empty title line and remaining body.
 * The source should still be stored separately, including project/person tokens.
 */
export function splitQuickCapture(raw: string): { title: string; summary: string } {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex((line) => Boolean(line.trim()));
  if (first < 0) return { title: '', summary: '' };
  const rawTitle = lines[first].trim();
  // Project hashtags select a project; mentions remain part of the title and
  // retain their stable identity for the WorkItem participant relationship.
  const title = rawTitle.replace(/#[^\s，。；@#,.]+/g, '').trim() || rawTitle;
  return { title, summary: lines.slice(first + 1).join('\n').trim() };
}
