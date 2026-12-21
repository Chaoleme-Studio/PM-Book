import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeFileQuickHash } from './db';

export const LIFECYCLE_FOLDERS: readonly string[] = [
  '00 需求对接',
  '01 采购流程及文件',
  '02 合同材料',
  '03 人员管理',
  '04 工作记录',
  '05 会议纪要',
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

/** Create a single direct subdirectory inside an existing directory without altering other files. */
export function ensureProjectSubdir(parentDir: string, folderName: string): string {
  const resolvedParent = path.resolve(parentDir);
  if (!fs.existsSync(resolvedParent) || !fs.statSync(resolvedParent).isDirectory()) {
    throw new Error(`总目录不存在或不是有效文件夹：${parentDir}`);
  }
  const cleanName = String(folderName ?? '')
    .trim()
    .split('')
    .map((ch) => (ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error('项目子目录名称无效。');
  }
  const target = path.resolve(resolvedParent, cleanName);
  if (path.dirname(target) !== resolvedParent) {
    throw new Error('项目子目录必须位于总目录的直接下一级。');
  }
  fs.mkdirSync(target, { recursive: true });
  return fs.realpathSync(target);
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

function atomicMoveFileWithoutOverwrite(sourcePath: string, targetPath: string): void {
  try {
    fs.linkSync(sourcePath, targetPath);
    try {
      fs.unlinkSync(sourcePath);
    } catch (unlinkErr) {
      console.warn('源文件硬链接移动后清理旧路径失败:', unlinkErr);
    }
  } catch (linkErr) {
    const code = (linkErr as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      throw new Error(`目标位置已存在同名文件，已取消覆盖: ${targetPath}`, { cause: linkErr });
    }
    if (code === 'EXDEV' || code === 'ENOTSUP' || code === 'ENOSYS' || code === 'EPERM') {
      try {
        fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
          throw new Error(`目标位置已存在同名文件，已取消覆盖: ${targetPath}`, { cause: copyErr });
        }
        throw copyErr;
      }
      try {
        fs.unlinkSync(sourcePath);
      } catch (unlinkErr) {
        console.warn('源文件跨卷复制移动后清理旧路径失败:', unlinkErr);
      }
      return;
    }
    throw linkErr;
  }
}

/**
 * Real disk move / rename within or across folders (kernel-atomic, refuses silent overwrite).
 */
export function moveOrRenameDiskFile(
  oldAbsolutePath: string,
  newAbsolutePath: string,
  projectRootPath?: string
): { absolutePath: string; relativePath: string; folder: string; name: string } {
  const src = path.resolve(oldAbsolutePath);
  const dst = path.resolve(newAbsolutePath);
  let srcStat: fs.Stats;
  try {
    srcStat = fs.lstatSync(src);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`原文件不存在: ${src}`, { cause: err });
    }
    throw err;
  }
  if (!srcStat.isFile()) {
    throw new Error(`原路径不是普通文件，无法移动或重命名: ${src}`);
  }
  if (src === dst) {
    const rel = projectRootPath ? toPosixRel(path.resolve(projectRootPath), dst) : path.basename(dst);
    return { absolutePath: dst, relativePath: rel, folder: topFolderFromRel(rel), name: path.basename(dst) };
  }

  let dstStat: fs.Stats | null = null;
  try {
    dstStat = fs.lstatSync(dst);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  if (dstStat) {
    const sameDirCaseOnly =
      normalizeComparePath(src) === normalizeComparePath(dst) ||
      (normalizeComparePath(path.dirname(src)) === normalizeComparePath(path.dirname(dst)) &&
        path.basename(src).toLowerCase() === path.basename(dst).toLowerCase());
    const isSameInodeCaseRename =
      srcStat.dev === dstStat.dev && srcStat.ino === dstStat.ino && srcStat.ino > 0 && sameDirCaseOnly;
    if (!isSameInodeCaseRename) {
      throw new Error(`目标位置已存在同名文件，已取消覆盖: ${dst}`);
    }
    const tempSibling = path.join(
      path.dirname(src),
      `.pmbook-case-tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
    );
    fs.renameSync(src, tempSibling);
    atomicMoveFileWithoutOverwrite(tempSibling, dst);
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    atomicMoveFileWithoutOverwrite(src, dst);
  }

  const rel = projectRootPath ? toPosixRel(path.resolve(projectRootPath), dst) : path.basename(dst);
  return {
    absolutePath: dst,
    relativePath: rel,
    folder: topFolderFromRel(rel),
    name: path.basename(dst),
  };
}

export interface RelocateWorkDirResult {
  moved: boolean;
  oldAbsPath: string;
  newAbsPath: string;
  newRelDir: string;
}

function normalizeComparePath(p: string): string {
  const resolved = path.resolve(p);
  let cursor = resolved;
  const trailing: string[] = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  let baseReal = cursor;
  try {
    if (fs.existsSync(cursor)) baseReal = fs.realpathSync(cursor);
  } catch {
    // Fall back to lexical resolved path
  }
  const combined = trailing.length > 0 ? path.join(baseReal, ...trailing) : baseReal;
  return process.platform === 'darwin' || process.platform === 'win32' ? combined.toLowerCase() : combined;
}

function isInsideOrEqual(parentDir: string, childPath: string): boolean {
  const normParent = normalizeComparePath(parentDir);
  const normChild = normalizeComparePath(childPath);
  if (normParent === normChild) return true;
  const rel = path.relative(normParent, normChild);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function hasParentTraversal(rawPath: string): boolean {
  return String(rawPath ?? '')
    .split(/[/\\]+/)
    .some((seg) => seg === '..');
}

function resolveWorkTargetDir(projectRootPath: string, targetDirPath: string): { resolvedRoot: string; resolvedTargetDir: string } {
  const rawTarget = String(targetDirPath ?? '').trim();
  if (!rawTarget) {
    throw new Error('目标工作目录不能为空。');
  }
  if (hasParentTraversal(rawTarget)) {
    throw new Error(`非法目录路径（禁止包含 .. 越界片段）：${targetDirPath}`);
  }

  const hasRoot = Boolean(projectRootPath && projectRootPath.trim());
  const resolvedRoot = hasRoot ? path.resolve(projectRootPath.trim()) : '';

  const isAbsTarget =
    path.isAbsolute(rawTarget) || /^[A-Za-z]:[\\/]/.test(rawTarget) || /^(?:\\\\|\/\/)/.test(rawTarget);
  if (isAbsTarget) {
    const resolvedTarget = path.resolve(rawTarget);
    if (resolvedRoot && isInsideOrEqual(resolvedRoot, resolvedTarget)) {
      if (fs.existsSync(resolvedTarget) && !fs.statSync(resolvedTarget).isDirectory()) {
        throw new Error(`目标路径已存在且不是目录：${resolvedTarget}`);
      }
      return { resolvedRoot, resolvedTargetDir: resolvedTarget };
    }
    if (fs.existsSync(resolvedTarget)) {
      if (!fs.statSync(resolvedTarget).isDirectory()) {
        throw new Error(`目标路径已存在且不是目录：${resolvedTarget}`);
      }
      return { resolvedRoot, resolvedTargetDir: resolvedTarget };
    }
    const parentDir = path.dirname(resolvedTarget);
    if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) {
      throw new Error(`外部绑定目录不存在或父目录无效：${resolvedTarget}`);
    }
    return { resolvedRoot, resolvedTargetDir: resolvedTarget };
  }

  if (!resolvedRoot || !fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error('项目本地根目录未设置或不存在，无法解析相对工作目录。');
  }
  const cleanRel = rawTarget.replace(/^[/\\]+|[/\\]+$/g, '');
  const resolvedTarget = cleanRel ? path.resolve(resolvedRoot, cleanRel) : resolvedRoot;
  if (!isInsideOrEqual(resolvedRoot, resolvedTarget)) {
    throw new Error(`目标目录越界逃逸出项目根目录：${targetDirPath}`);
  }
  if (fs.existsSync(resolvedTarget) && !fs.statSync(resolvedTarget).isDirectory()) {
    throw new Error(`目标路径已存在且不是目录：${resolvedTarget}`);
  }
  return { resolvedRoot, resolvedTargetDir: resolvedTarget };
}

function buildScannedFileForTarget(resolvedRoot: string, fullPath: string, stat: fs.Stats): ScannedDiskFile {
  if (resolvedRoot && isInsideOrEqual(resolvedRoot, fullPath)) {
    return buildScannedFile(resolvedRoot, fullPath, stat);
  }
  const name = path.basename(fullPath);
  const ext = path.extname(name).replace(/^\./, '').toLowerCase() || 'file';
  return {
    folder: '99-未归档',
    relativePath: name,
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

function buildUniqueCandidatePath(targetDir: string, stem: string, extWithDot: string, idx: number): string {
  return idx === 0
    ? path.join(targetDir, `${stem}${extWithDot}`)
    : path.join(targetDir, `${stem}-${idx}${extWithDot}`);
}

function writeBufferExclusivelyToUniquePath(
  targetDir: string,
  stem: string,
  extWithDot: string,
  buffer: Buffer
): string {
  for (let idx = 0; idx < 10000; idx += 1) {
    const candidate = buildUniqueCandidatePath(targetDir, stem, extWithDot, idx);
    let fd: number;
    try {
      fd = fs.openSync(candidate, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        continue;
      }
      throw err;
    }
    let closed = false;
    try {
      fs.writeFileSync(fd, buffer);
      return candidate;
    } catch (writeErr) {
      try {
        fs.closeSync(fd);
        closed = true;
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      } catch {
        // Ignore cleanup error
      }
      throw writeErr;
    } finally {
      if (!closed) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
    }
  }
  throw new Error('目标目录同名文件过多，无法分配唯一文件名。');
}

function copyFileExclusivelyToUniquePath(
  sourcePath: string,
  targetDir: string,
  stem: string,
  extWithDot: string
): string {
  for (let idx = 0; idx < 10000; idx += 1) {
    const candidate = buildUniqueCandidatePath(targetDir, stem, extWithDot, idx);
    try {
      fs.copyFileSync(sourcePath, candidate, fs.constants.COPYFILE_EXCL);
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        continue;
      }
      throw err;
    }
  }
  throw new Error('目标目录同名文件过多，无法分配唯一文件名。');
}

function formatImageTimestamp(date: Date): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

export function savePastedImageToWorkDir(
  projectRootPath: string,
  targetDirPath: string,
  dataUrl: string,
  suggestedName?: string
): ScannedDiskFile {
  const { resolvedRoot, resolvedTargetDir } = resolveWorkTargetDir(projectRootPath, targetDirPath);
  const raw = String(dataUrl ?? '').trim();
  if (!raw) {
    throw new Error('截图数据为空，无法保存。');
  }

  let ext = 'png';
  let base64Body = raw;
  if (raw.startsWith('data:')) {
    const match = /^data:image\/(png|jpeg|jpg|webp|gif)(?:;[^;,=]+=[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
    if (!match) {
      throw new Error('不支持的图片数据格式，仅支持 PNG/JPEG/WEBP/GIF 的 Base64 数据。');
    }
    ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    base64Body = match[2];
  }

  const buffer = Buffer.from(base64Body.replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    throw new Error('截图内容解码后为空，保存已取消。');
  }

  fs.mkdirSync(resolvedTargetDir, { recursive: true });

  let stem = `截图-${formatImageTimestamp(new Date())}`;
  if (typeof suggestedName === 'string' && suggestedName.trim()) {
    const baseOnly = path.basename(suggestedName.trim());
    const parsed = path.parse(baseOnly);
    const rawStem = /\.(png|jpe?g|webp|gif)$/i.test(baseOnly) ? parsed.name : baseOnly;
    const sanitized = rawStem
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\.+$/, '');
    if (sanitized) stem = sanitized.slice(0, 80);
  }

  const destPath = writeBufferExclusivelyToUniquePath(resolvedTargetDir, stem, `.${ext}`, buffer);
  const stat = fs.statSync(destPath);
  return buildScannedFileForTarget(resolvedRoot, destPath, stat);
}

export function saveDroppedFileBufferToWorkDir(
  projectRootPath: string,
  targetDirPath: string,
  fileName: string,
  bytes: Uint8Array
): ScannedDiskFile {
  const rawName = path.basename(String(fileName ?? '').trim());
  if (!rawName || rawName === '.' || rawName === '..') {
    throw new Error('文件名不能为空。');
  }
  if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength <= 0) {
    throw new Error('文件内容为空，保存已取消。');
  }

  const { resolvedRoot, resolvedTargetDir } = resolveWorkTargetDir(projectRootPath, targetDirPath);
  fs.mkdirSync(resolvedTargetDir, { recursive: true });

  const parsed = path.parse(rawName);
  const sanitizedStem = parsed.name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  const safeStem = (sanitizedStem || 'file').slice(0, 120);
  const safeExt = parsed.ext.replace(/[<>:"/\\|?*\p{Cc}]/gu, '');

  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const destPath = writeBufferExclusivelyToUniquePath(resolvedTargetDir, safeStem, safeExt, buffer);
  const stat = fs.statSync(destPath);
  return buildScannedFileForTarget(resolvedRoot, destPath, stat);
}

export function importFileToWorkDir(
  projectRootPath: string,
  targetDirPath: string,
  sourceAbsPath: string,
  mode: 'copy' | 'reference'
): ScannedDiskFile {
  const rawSource = String(sourceAbsPath ?? '').trim();
  if (!rawSource) {
    throw new Error('源文件路径不能为空。');
  }
  const resolvedSource = path.resolve(rawSource);
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isFile()) {
    throw new Error(`源文件不存在或不是有效文件：${sourceAbsPath}`);
  }

  const hasRoot = Boolean(projectRootPath && projectRootPath.trim());
  const resolvedRoot = hasRoot ? path.resolve(projectRootPath.trim()) : '';
  const hasTarget = Boolean(targetDirPath && targetDirPath.trim());

  if (mode === 'reference') {
    const stat = fs.statSync(resolvedSource);
    return buildScannedFileForTarget(resolvedRoot, resolvedSource, stat);
  }

  const targetInfo = resolveWorkTargetDir(projectRootPath, hasTarget ? targetDirPath : '');
  const resolvedTargetDir = targetInfo.resolvedTargetDir;
  if (isInsideOrEqual(resolvedTargetDir, resolvedSource)) {
    const stat = fs.statSync(resolvedSource);
    return buildScannedFileForTarget(targetInfo.resolvedRoot, resolvedSource, stat);
  }

  fs.mkdirSync(resolvedTargetDir, { recursive: true });
  const parsed = path.parse(path.basename(resolvedSource));
  const destPath = copyFileExclusivelyToUniquePath(resolvedSource, resolvedTargetDir, parsed.name || 'file', parsed.ext);
  const stat = fs.statSync(destPath);
  return buildScannedFileForTarget(targetInfo.resolvedRoot, destPath, stat);
}

export function relocateWorkSubdirectory(
  projectRootPath: string,
  oldRelOrAbsDir: string,
  newRelDir: string,
  allowedOldRootPath?: string
): RelocateWorkDirResult {
  if (!projectRootPath || !projectRootPath.trim()) {
    throw new Error('未配置项目本地根目录，无法迁移工作目录。');
  }
  const resolvedRoot = path.resolve(projectRootPath.trim());
  const rawOld = String(oldRelOrAbsDir ?? '').trim();
  const rawNew = String(newRelDir ?? '').trim();
  if (!rawOld || !rawNew) {
    throw new Error('原目录与目标目录路径均不能为空。');
  }
  if (hasParentTraversal(rawOld) || hasParentTraversal(rawNew)) {
    throw new Error('目录路径不能包含 .. 越界片段。');
  }

  const isAbsOld = path.isAbsolute(rawOld);
  const oldAbsPath = isAbsOld
    ? path.resolve(rawOld)
    : path.resolve(resolvedRoot, rawOld.replace(/^[/\\]+|[/\\]+$/g, ''));

  const isSameAsCurrentRoot = normalizeComparePath(oldAbsPath) === normalizeComparePath(resolvedRoot);
  const resolvedAllowedOldRoot =
    typeof allowedOldRootPath === 'string' && allowedOldRootPath.trim()
      ? path.resolve(allowedOldRootPath.trim())
      : '';
  const isSameAsAllowedOldRoot =
    Boolean(resolvedAllowedOldRoot) &&
    normalizeComparePath(oldAbsPath) === normalizeComparePath(resolvedAllowedOldRoot);

  const isInsideCurrentRoot = isInsideOrEqual(resolvedRoot, oldAbsPath) && !isSameAsCurrentRoot;
  const isInsideAllowedOldRoot =
    isAbsOld &&
    Boolean(resolvedAllowedOldRoot) &&
    fs.existsSync(resolvedAllowedOldRoot) &&
    fs.statSync(resolvedAllowedOldRoot).isDirectory() &&
    isInsideOrEqual(resolvedAllowedOldRoot, oldAbsPath) &&
    !isSameAsAllowedOldRoot;
  const isExistingAbsDir =
    isAbsOld &&
    !isSameAsCurrentRoot &&
    !isSameAsAllowedOldRoot &&
    fs.existsSync(oldAbsPath) &&
    fs.statSync(oldAbsPath).isDirectory();

  if (!isInsideCurrentRoot && !isInsideAllowedOldRoot && !isExistingAbsDir) {
    throw new Error(`原目录必须位于项目根目录内的子目录：${oldRelOrAbsDir}`);
  }

  const cleanNewRel = path.isAbsolute(rawNew) ? rawNew : rawNew.replace(/^[/\\]+|[/\\]+$/g, '');
  const newAbsPath = path.isAbsolute(cleanNewRel)
    ? path.resolve(cleanNewRel)
    : path.resolve(resolvedRoot, cleanNewRel);
  if (!isInsideOrEqual(resolvedRoot, newAbsPath) || normalizeComparePath(newAbsPath) === normalizeComparePath(resolvedRoot)) {
    throw new Error(`目标目录必须位于项目根目录内的子目录：${newRelDir}`);
  }

  const normalizedNewRelDir = toPosixRel(resolvedRoot, newAbsPath);
  if (!fs.existsSync(oldAbsPath) || !fs.statSync(oldAbsPath).isDirectory()) {
    return { moved: false, oldAbsPath, newAbsPath, newRelDir: normalizedNewRelDir };
  }
  if (normalizeComparePath(oldAbsPath) === normalizeComparePath(newAbsPath)) {
    return { moved: false, oldAbsPath, newAbsPath, newRelDir: normalizedNewRelDir };
  }
  if (isInsideOrEqual(oldAbsPath, newAbsPath)) {
    throw new Error(`目标目录不能位于原目录内部：${normalizedNewRelDir}`);
  }

  if (fs.existsSync(newAbsPath)) {
    const st = fs.lstatSync(newAbsPath);
    if (!st.isDirectory()) {
      throw new Error(`目标路径已存在同名文件，无法迁移目录：${newAbsPath}`);
    }
    if (fs.readdirSync(newAbsPath).length > 0) {
      throw new Error(`目标目录已存在且非空，已拒绝覆盖：${newAbsPath}`);
    }
    fs.rmdirSync(newAbsPath);
  }

  fs.mkdirSync(path.dirname(newAbsPath), { recursive: true });
  try {
    fs.renameSync(oldAbsPath, newAbsPath);
  } catch (renameErr) {
    if ((renameErr as NodeJS.ErrnoException)?.code !== 'EXDEV') {
      throw renameErr;
    }
    fs.cpSync(oldAbsPath, newAbsPath, { recursive: true, force: false, errorOnExist: true });
    fs.rmSync(oldAbsPath, { recursive: true, force: true });
  }

  return {
    moved: true,
    oldAbsPath,
    newAbsPath,
    newRelDir: normalizedNewRelDir,
  };
}
