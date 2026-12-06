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
  truncated: boolean;
  truncationReasons: string[];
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

export interface ScanDirectoryResult {
  files: ScannedDiskFile[];
  truncated: boolean;
  maxFilesReached: boolean;
  maxDepthReached: boolean;
  maxFiles: number;
  maxDepth: number;
  unreadableDirs: number;
  unreadableFiles: number;
  reasons: string[];
}

export interface ListSubfoldersResult {
  folders: string[];
  truncated: boolean;
  maxDirsReached: boolean;
  maxDepthReached: boolean;
  maxDirs: number;
  maxDepth: number;
  unreadableDirs: number;
  reasons: string[];
}

/**
 * Recursively scans a project root directory (up to maxDepth=8, maxFiles=5000)
 * and reports explicit truncation metadata whenever limits or permission errors are hit.
 * Read-only: never writes EXIF or symlinks.
 */
export function scanProjectDirectoryWithStats(
  rootPath: string,
  maxDepth = 8,
  maxFiles = 5000
): ScanDirectoryResult {
  const resolvedRoot = path.resolve(rootPath);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    return {
      files: [],
      truncated: false,
      maxFilesReached: false,
      maxDepthReached: false,
      maxFiles,
      maxDepth,
      unreadableDirs: 0,
      unreadableFiles: 0,
      reasons: [],
    };
  }

  const results: ScannedDiskFile[] = [];
  let maxFilesReached = false;
  let maxDepthReached = false;
  let unreadableDirs = 0;
  let unreadableFiles = 0;

  function hasAnyNonSkippedEntry(dir: string): boolean {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries.some((e) => !shouldSkipEntry(e.name) && !e.isSymbolicLink());
    } catch {
      unreadableDirs += 1;
      return true;
    }
  }

  function walk(dir: string, depth: number): void {
    if (maxFilesReached) return;
    if (depth > maxDepth) {
      if (hasAnyNonSkippedEntry(dir)) {
        maxDepthReached = true;
      }
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadableDirs += 1;
      return;
    }

    for (const entry of entries) {
      if (maxFilesReached) break;
      if (shouldSkipEntry(entry.name)) continue;
      if (entry.isSymbolicLink()) continue; // Do not chase symlinks

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        if (results.length >= maxFiles) {
          maxFilesReached = true;
          break;
        }
        try {
          const stat = fs.statSync(fullPath);
          results.push(buildScannedFile(resolvedRoot, fullPath, stat));
        } catch {
          unreadableFiles += 1;
        }
      }
    }
  }

  walk(resolvedRoot, 0);

  const reasons: string[] = [];
  if (maxFilesReached) {
    reasons.push(`已达到单次文件扫描上限（${maxFiles} 份），超出文件未纳入映射`);
  }
  if (maxDepthReached) {
    reasons.push(`存在超过最大扫描深度（${maxDepth} 层）的子目录，深层文件未纳入映射`);
  }
  if (unreadableDirs > 0) {
    reasons.push(`有 ${unreadableDirs} 个目录无访问权限或无法读取`);
  }
  if (unreadableFiles > 0) {
    reasons.push(`有 ${unreadableFiles} 份文件无法读取元数据`);
  }

  return {
    files: results,
    truncated: reasons.length > 0,
    maxFilesReached,
    maxDepthReached,
    maxFiles,
    maxDepth,
    unreadableDirs,
    unreadableFiles,
    reasons,
  };
}

/**
 * Recursively scans a project root directory (up to maxDepth=8, maxFiles=5000).
 * Read-only: never writes EXIF or symlinks.
 */
export function scanProjectDirectory(rootPath: string, maxDepth = 8, maxFiles = 5000): ScannedDiskFile[] {
  return scanProjectDirectoryWithStats(rootPath, maxDepth, maxFiles).files;
}

/**
 * Recursively lists ALL real subdirectories (including empty ones) under rootPath as POSIX relative paths,
 * reporting explicit truncation metadata if depth or count caps are exceeded.
 */
export function listProjectSubfoldersWithStats(
  rootPath: string,
  maxDepth = 6,
  maxDirs = 1000
): ListSubfoldersResult {
  const resolvedRoot = path.resolve(rootPath);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    return {
      folders: [],
      truncated: false,
      maxDirsReached: false,
      maxDepthReached: false,
      maxDirs,
      maxDepth,
      unreadableDirs: 0,
      reasons: [],
    };
  }
  const folders: string[] = [];
  let maxDirsReached = false;
  let maxDepthReached = false;
  let unreadableDirs = 0;

  function walk(dir: string, depth: number): void {
    if (maxDirsReached) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadableDirs += 1;
      return;
    }
    for (const entry of entries) {
      if (maxDirsReached) break;
      if (shouldSkipEntry(entry.name) || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (depth >= maxDepth) {
        maxDepthReached = true;
        return;
      }
      if (folders.length >= maxDirs) {
        maxDirsReached = true;
        break;
      }
      const fullPath = path.join(dir, entry.name);
      folders.push(toPosixRel(resolvedRoot, fullPath));
      walk(fullPath, depth + 1);
    }
  }
  walk(resolvedRoot, 0);

  const reasons: string[] = [];
  if (maxDirsReached) {
    reasons.push(`目录树已达到数量上限（${maxDirs} 个子目录），其余目录未展开`);
  }
  if (maxDepthReached) {
    reasons.push(`目录树超过最大展示深度（${maxDepth} 层），更深层目录未展开`);
  }
  if (unreadableDirs > 0) {
    reasons.push(`有 ${unreadableDirs} 个子目录无法读取`);
  }

  return {
    folders: folders.sort((a, b) => a.localeCompare(b, 'zh-CN')),
    truncated: reasons.length > 0,
    maxDirsReached,
    maxDepthReached,
    maxDirs,
    maxDepth,
    unreadableDirs,
    reasons,
  };
}

/**
 * Recursively lists ALL real subdirectories (including empty ones) under rootPath as POSIX relative paths.
 */
export function listProjectSubfolders(rootPath: string, maxDepth = 6, maxDirs = 1000): string[] {
  return listProjectSubfoldersWithStats(rootPath, maxDepth, maxDirs).folders;
}

export function initProjectFolders(rootPath: string, customFolders?: string[]): { created: string[] } {
  const resolvedRoot = path.resolve(rootPath);
  fs.mkdirSync(resolvedRoot, { recursive: true });
  const folderList =
    Array.isArray(customFolders) && customFolders.length > 0
      ? customFolders
          .map((f) => String(f ?? '').trim().replace(/^[/\\]+|[/\\]+$/g, ''))
          .filter((f) => f.length > 0 && !f.includes('..'))
      : [...LIFECYCLE_FOLDERS];
  const created: string[] = [];
  for (const folder of folderList) {
    const target = path.resolve(resolvedRoot, folder);
    if (!target.startsWith(resolvedRoot + path.sep) && target !== resolvedRoot) continue;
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
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`路径不是有效的本地目录：${newRootPath}`);
  }
  const scanResult = scanProjectDirectoryWithStats(resolvedRoot);
  const scanned = scanResult.files;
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
    truncated: scanResult.truncated,
    truncationReasons: scanResult.reasons,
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
