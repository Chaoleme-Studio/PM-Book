import fs from 'node:fs';
import path from 'node:path';
import { computeFileQuickHash } from './db';

export const LIFECYCLE_FOLDERS: readonly string[] = [
  '01-前期对接',
  '02-采购与立项',
  '03-合同与付款',
  '04-项目档案',
  '05-人员协作',
  '06-事项资料',
  '07-会议记录',
  '08-研发与交付',
  '09-运营与运维',
  '10-汇报与沟通',
  '11-验收与移交',
  '12-结项归档',
  '99-未归档',
];

export interface ScannedDiskFile {
  folder: string;
  relativePath: string;
  name: string;
  size: string;
  sizeBytes: number;
  mtimeMs: number;
  updatedAt: string;
  ext: string;
  absolutePath: string;
  sha256Prefix: string;
}

export interface RelocationCandidate {
  fileId: string;
  oldName: string;
  oldRelativePath: string;
  candidates: Array<{
    relativePath: string;
    absolutePath: string;
    folder: string;
    name: string;
    reason: string;
    confidence: 'high' | 'medium';
  }>;
}

export interface BatchRelocateResult {
  newRootPath: string;
  matchedExact: Array<{
    fileId: string;
    folder: string;
    relativePath: string;
    absolutePath: string;
    name: string;
    size: string;
    sizeBytes: number;
    mtimeMs: number;
    updatedAt: string;
    sha256Prefix: string;
  }>;
  unresolved: RelocationCandidate[];
  scannedCount: number;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  const kb = bytes / 1024;
  return `${kb >= 10 ? Math.round(kb) : Math.max(0.1, Number(kb.toFixed(1)))} KB`;
}

function formatDateYMD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shouldSkipEntry(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules' || name === '$RECYCLE.BIN';
}

function toPosixRel(rootPath: string, fullPath: string): string {
  return path.relative(rootPath, fullPath).split(path.sep).join('/');
}

function topFolderFromRel(relPath: string): string {
  const parts = relPath.split('/');
  return parts.length > 1 ? parts[0] : '99-未归档';
}

function buildScannedFile(rootPath: string, fullPath: string, stat: fs.Stats): ScannedDiskFile {
  const relativePath = toPosixRel(rootPath, fullPath);
  const name = path.basename(fullPath);
  const ext = path.extname(name).replace(/^\./, '').toLowerCase() || 'file';
  return {
    folder: topFolderFromRel(relativePath),
    relativePath,
    name,
    size: formatFileSize(stat.size),
    sizeBytes: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    updatedAt: formatDateYMD(stat.mtime),
    ext,
    absolutePath: fullPath,
    sha256Prefix: computeFileQuickHash(fullPath),
  };
}

/**
 * Recursively scans a project root directory (up to maxDepth=8, maxFiles=5000).
 * Read-only: never writes EXIF or symlinks.
 */
export function scanProjectDirectory(rootPath: string, maxDepth = 8, maxFiles = 5000): ScannedDiskFile[] {
  const resolvedRoot = path.resolve(rootPath);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    return [];
  }

  const results: ScannedDiskFile[] = [];

  function walk(dir: string, depth: number): void {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (shouldSkipEntry(entry.name)) continue;
      if (entry.isSymbolicLink()) continue; // Do not chase symlinks

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          results.push(buildScannedFile(resolvedRoot, fullPath, stat));
        } catch {}
      }
    }
  }

  walk(resolvedRoot, 0);
  return results;
}

export function initProjectFolders(rootPath: string): { created: string[] } {
  const resolvedRoot = path.resolve(rootPath);
  fs.mkdirSync(resolvedRoot, { recursive: true });
  const created: string[] = [];
  for (const folder of LIFECYCLE_FOLDERS) {
    const target = path.join(resolvedRoot, folder);
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: true });
      created.push(folder);
    }
  }
  return { created };
}

export function checkPathsExist(paths: string[]): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const target of paths) {
    if (typeof target !== 'string' || !target) continue;
    try {
      result[target] = fs.existsSync(target);
    } catch {
      result[target] = false;
    }
  }
  return result;
}

export interface TrackedFileInput {
  id: string;
  name: string;
  folder: string;
  relativePath?: string;
  sizeBytes?: number;
  sha256Prefix?: string;
  absolutePath?: string;
}

/**
 * Batch-relocates tracked files against a new or changed project root directory.
 * 1. Exact relativePath match (auto-matched when whole project or folder structure stays intact).
 * 2. Otherwise searches by read-only sha256Prefix+sizeBytes or filename+size, returning
 *    candidates for user confirmation when ambiguous (never silently guesses wrong!).
 */
export function batchRelocateProjectFiles(
  newRootPath: string,
  trackedFiles: TrackedFileInput[]
): BatchRelocateResult {
  const resolvedRoot = path.resolve(newRootPath);
  const scanned = scanProjectDirectory(resolvedRoot);
  const byRelPath = new Map<string, ScannedDiskFile>();
  const byHash = new Map<string, ScannedDiskFile[]>();
  const byName = new Map<string, ScannedDiskFile[]>();

  for (const sf of scanned) {
    byRelPath.set(sf.relativePath, sf);
    if (sf.sha256Prefix) {
      const list = byHash.get(sf.sha256Prefix) || [];
      list.push(sf);
      byHash.set(sf.sha256Prefix, list);
    }
    const nameKey = sf.name.toLowerCase();
    const nList = byName.get(nameKey) || [];
    nList.push(sf);
    byName.set(nameKey, nList);
  }

  const matchedExact: BatchRelocateResult['matchedExact'] = [];
  const unresolved: RelocationCandidate[] = [];

  for (const tf of trackedFiles) {
    const expectedRel = tf.relativePath || (tf.folder && tf.folder !== '99-未归档' ? `${tf.folder}/${tf.name}` : tf.name);
    const exact = byRelPath.get(expectedRel);
    if (exact) {
      // Verify not replaced by a completely different file if hash was recorded
      const hashConflict = Boolean(tf.sha256Prefix && exact.sha256Prefix && tf.sha256Prefix !== exact.sha256Prefix);
      if (!hashConflict) {
        matchedExact.push({
          fileId: tf.id,
          folder: exact.folder,
          relativePath: exact.relativePath,
          absolutePath: exact.absolutePath,
          name: exact.name,
          size: exact.size,
          sizeBytes: exact.sizeBytes,
          mtimeMs: exact.mtimeMs,
          updatedAt: exact.updatedAt,
          sha256Prefix: exact.sha256Prefix,
        });
        continue;
      }
    }

    const candidates: RelocationCandidate['candidates'] = [];
    const seen = new Set<string>();

    // Priority 1: Hash + size match (works even when renamed or moved to another subfolder)
    if (tf.sha256Prefix) {
      const hashMatches = (byHash.get(tf.sha256Prefix) || []).filter(
        (m) => !tf.sizeBytes || m.sizeBytes === tf.sizeBytes
      );
      for (const m of hashMatches) {
        seen.add(m.relativePath);
        candidates.push({
          relativePath: m.relativePath,
          absolutePath: m.absolutePath,
          folder: m.folder,
          name: m.name,
          reason: '文件内容指纹与大小一致',
          confidence: hashMatches.length === 1 ? 'high' : 'medium',
        });
      }
    }

    // Priority 2: Same filename (may be renamed/replaced, mark medium confidence for user confirmation)
    const nameMatches = byName.get(tf.name.toLowerCase()) || [];
    for (const m of nameMatches) {
      if (seen.has(m.relativePath)) continue;
      seen.add(m.relativePath);
      const sameSize = Boolean(tf.sizeBytes && m.sizeBytes === tf.sizeBytes);
      candidates.push({
        relativePath: m.relativePath,
        absolutePath: m.absolutePath,
        folder: m.folder,
        name: m.name,
        reason: sameSize ? '同名且文件大小一致（建议核对）' : '同名文件（内容或大小已变化，请核对）',
        confidence: 'medium',
      });
    }

    unresolved.push({
      fileId: tf.id,
      oldName: tf.name,
      oldRelativePath: expectedRel,
      candidates: candidates.slice(0, 8),
    });
  }

  return {
    newRootPath: resolvedRoot,
    matchedExact,
    unresolved,
    scannedCount: scanned.length,
  };
}

/**
 * Real disk move / rename within or across folders (safe, refuses silent overwrite).
 */
export function moveOrRenameDiskFile(
  oldAbsolutePath: string,
  newAbsolutePath: string,
  projectRootPath?: string
): { absolutePath: string; relativePath: string; folder: string; name: string } {
  const src = path.resolve(oldAbsolutePath);
  const dst = path.resolve(newAbsolutePath);
  if (!fs.existsSync(src)) {
    throw new Error(`原文件不存在: ${src}`);
  }
  if (src === dst) {
    const rel = projectRootPath ? toPosixRel(path.resolve(projectRootPath), dst) : path.basename(dst);
    return { absolutePath: dst, relativePath: rel, folder: topFolderFromRel(rel), name: path.basename(dst) };
  }
  if (fs.existsSync(dst)) {
    throw new Error(`目标位置已存在同名文件，已取消覆盖: ${dst}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
  } catch {
    // Fallback for cross-device move
    fs.copyFileSync(src, dst);
    fs.unlinkSync(src);
  }
  const rel = projectRootPath ? toPosixRel(path.resolve(projectRootPath), dst) : path.basename(dst);
  return {
    absolutePath: dst,
    relativePath: rel,
    folder: topFolderFromRel(rel),
    name: path.basename(dst),
  };
}
