import { projectDirectoryKey } from '@core/projectDirectories';

/** Build a filesystem-safe project subfolder name inside a base directory. */
export function buildProjectSubfolderName(
  code: string | undefined,
  name: string | undefined,
  fallbackId = ''
): string {
  const clean = (raw: string | undefined) =>
    (raw ?? '')
      .trim()
      .split('')
      .map((ch) => (ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch))
      .join('')
      .replace(/^[.\s]+|[.\s]+$/g, '');
  const c = clean(code);
  const n = clean(name);
  if (c && n) return n.toLowerCase().includes(c.toLowerCase()) ? n : `${c} ${n}`;
  return c || n || clean(fallbackId) || '新项目';
}

export function joinDirectoryPath(parentDir: string, childName: string): string {
  const sep = parentDir.includes('\\') && !parentDir.startsWith('/') ? '\\' : '/';
  return `${parentDir.replace(/[/\\]+$/, '')}${sep}${childName}`;
}

export function parentDirectoryPath(dirPath: string): string {
  const trimmed = dirPath.trim().replace(/[/\\]+$/, '');
  if (!trimmed) return '';
  const sepIdx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (sepIdx <= 0) return trimmed;
  const parent = trimmed.slice(0, sepIdx);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

export function isSameProjectDirectory(a: string, b: string, ignoreCase: boolean): boolean {
  const ka = projectDirectoryKey(a, ignoreCase);
  const kb = projectDirectoryKey(b, ignoreCase);
  return Boolean(ka && kb && ka === kb);
}
