/** Compare directory paths without changing or accessing the files themselves. */
export function projectDirectoryKey(raw: string, caseInsensitive: boolean): string {
  const value = raw.trim().replace(/\\/g, '/');
  if (!value) return '';
  const prefix = value.startsWith('//') ? '//' : value.startsWith('/') ? '/' : '';
  const anchored = Boolean(prefix) || /^[A-Za-z]:\//.test(value);
  const parts: string[] = [];
  for (const part of value.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..' && !/^[A-Za-z]:$/.test(parts.at(-1)!)) parts.pop();
    else if (part !== '..' || !anchored) parts.push(part);
  }
  const result = `${prefix}${parts.join('/')}`;
  return caseInsensitive ? result.toLowerCase() : result;
}

export function findProjectDirectoryConflict<T extends { id: string; rootPath?: string }>(
  root: string, projects: readonly T[], excludedId: string, caseInsensitive: boolean
): T | undefined {
  const candidate = projectDirectoryKey(root, caseInsensitive);
  if (!candidate) return undefined;
  const contains = (parent: string, child: string) => parent === '/' ? child.startsWith('/') : child.startsWith(`${parent}/`);
  return projects.find((project) => {
    if (project.id === excludedId) return false;
    const existing = projectDirectoryKey(project.rootPath || '', caseInsensitive);
    return Boolean(existing && (candidate === existing || contains(existing, candidate) || contains(candidate, existing)));
  });
}
