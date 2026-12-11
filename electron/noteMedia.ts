import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { withCurrentDraftTombstone } from './pmbookHome';

export type NoteMediaKind = 'note' | 'report';
export interface NoteMediaIdentity { workspaceUid: string; expectedRevision: number; kind: NoteMediaKind; ownerId: string }
export interface SaveNoteMediaRequest extends NoteMediaIdentity { projectId: string; fileName: string; bytes: Uint8Array }
export interface RelocateNoteMediaRequest extends NoteMediaIdentity { projectId: string }
export interface CopyNoteMediaRequest extends NoteMediaIdentity { projectId: string; source: string }
export interface StageNoteMediaRequest { workspaceUid: string; fileName: string; bytes: Uint8Array }
export interface CommitStagedNoteMediaRequest extends NoteMediaIdentity { projectId: string; stageId: string; fileName: string }
export interface CleanupStagedNoteMediaRequest extends NoteMediaIdentity { stageIds: string[]; clearedAtMs: number }
export interface ProjectMediaMoveRequest { workspaceUid: string; expectedRevision: number; projectId: string; oldRootPath: string; newRootPath: string }

interface Asset {
  id: string; noteId: string | null; reportId: string | null; projectId: string;
  relativePath: string; rootSnapshot: string; originalName: string; sha256: string; createdAt: string;
}
interface MediaRepository {
  readOwner(db: DatabaseSync, kind: NoteMediaKind, id: string): { id: string; title: string | null } | undefined;
  readProject(db: DatabaseSync, id: string): { id: string; rootPath: string | null } | undefined;
  readAsset(db: DatabaseSync, id: string): Asset | undefined;
  readOwnerAssets(db: DatabaseSync, kind: NoteMediaKind, id: string): Asset[];
  readProjectAssets(db: DatabaseSync, id: string): Asset[];
  insertAsset(db: DatabaseSync, asset: Asset): void;
  updateAssetLocation(db: DatabaseSync, id: string, kind: NoteMediaKind, ownerId: string,
    location: { projectId: string; relativePath: string; rootSnapshot: string }): unknown;
}

interface PendingProjectMove { workspaceUid: string; projectId: string; newRoot: string; assets: Asset[] }
const pendingProjectMoves = new Map<string, PendingProjectMove>();

function assertProjectNotMoving(workspaceUid: string, projectId: string): void {
  if (!projectId) return;
  for (const pending of pendingProjectMoves.values()) {
    if (pending.workspaceUid === workspaceUid && pending.projectId === projectId) {
      throw new Error('项目媒体正在迁移，请等待完成后重试。');
    }
  }
}

const repository = createRequire(__filename)(
  path.join(__dirname, '..', '..', 'packages', 'sqlite', 'src', 'note-media.cjs')
) as MediaRepository;

const PROJECT_MEDIA_DIRECTORY = '媒体资料';
const HOME_MEDIA_DIRECTORY = '媒体资料';
const validImageExtension = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function assertWorkspace(db: DatabaseSync, workspaceUid: string, expectedRevision?: number): void {
  if (!workspaceUid || typeof workspaceUid !== 'string') throw new Error('缺少工作区标识，图片未保存。');
  const row = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get() as { value?: string } | undefined;
  if (row?.value !== workspaceUid) throw new Error('工作区已切换，图片未写入其他工作区。');
  if (expectedRevision !== undefined) {
    const revision = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get() as { value?: string } | undefined;
    if (!Number.isSafeInteger(expectedRevision) || Number(revision?.value || 0) !== expectedRevision) {
      throw new Error('工作区已变化，请刷新后重试媒体操作。');
    }
  }
  const retired = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get() as { value?: string } | undefined;
  if (retired?.value?.trim()) throw new Error('工作区已迁移，图片未写入旧数据库。');
}

function assertIdentity(identity: NoteMediaIdentity): void {
  if (!identity || !['note', 'report'].includes(identity.kind) ||
      typeof identity.ownerId !== 'string' || !identity.ownerId.trim() || identity.ownerId.length > 300 ||
      !Number.isSafeInteger(identity.expectedRevision)) {
    throw new Error('无效的笔记或报告标识。');
  }
}

function safeName(value: string, fallback: string): string {
  const name = value.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '').slice(0, 50).trim();
  if (!name || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) return fallback;
  return name;
}

function ownerDirectory(identity: NoteMediaIdentity, title: string): string {
  const label = safeName(title, identity.kind === 'note' ? '未命名笔记' : '未命名报告');
  const id = safeName(identity.ownerId, identity.kind).slice(0, 32);
  const suffix = crypto.createHash('sha256').update(`${identity.workspaceUid}\0${identity.kind}\0${identity.ownerId}`).digest('hex').slice(0, 12);
  return `${identity.kind === 'note' ? '笔记' : '报告'}/${label} [${id}-${suffix}]`;
}

function assertRoot(raw: string): string {
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error('媒体目录所属的项目根目录不存在，请先绑定有效目录。');
  return fs.realpathSync(resolved);
}

function rootForProject(db: DatabaseSync, homeDir: string, projectId: string): string {
  if (!projectId) {
    fs.mkdirSync(homeDir, { recursive: true });
    return assertRoot(homeDir);
  }
  const project = repository.readProject(db, projectId);
  if (!project) throw new Error('关联的项目不存在，图片未保存。');
  if (!project.rootPath?.trim()) {
    fs.mkdirSync(homeDir, { recursive: true });
    return assertRoot(homeDir);
  }
  return assertRoot(project.rootPath);
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Reject symlinked intermediate directories so a media path cannot escape its root. */
function ensureDirectory(root: string, relativeDir: string): string {
  const target = path.resolve(root, relativeDir);
  if (!inside(root, target)) throw new Error('媒体目录越界。');
  let current = root;
  for (const segment of path.relative(root, target).split(path.sep)) {
    current = path.join(current, segment);
    if (fs.existsSync(current)) {
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('媒体目录包含无效或符号链接目录。');
    } else fs.mkdirSync(current);
  }
  return target;
}

function existingFile(root: string, relativePath: string): string | null {
  const target = path.resolve(root, relativePath);
  if (!inside(root, target) || !fs.existsSync(target)) return null;
  const lstat = fs.lstatSync(target);
  if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
  const real = fs.realpathSync(target);
  return inside(root, real) ? real : null;
}

function pathRelative(root: string, absolute: string): string {
  if (!inside(root, absolute)) throw new Error('媒体文件路径越界。');
  return path.relative(root, absolute).split(path.sep).join('/');
}

function writeExclusive(directory: string, fileName: string, data: Uint8Array): string {
  const parsed = path.parse(fileName);
  const ext = parsed.ext.toLowerCase();
  if (!validImageExtension.has(ext)) throw new Error('仅支持 PNG、JPEG、GIF 或 WebP 图片。');
  const stem = safeName(parsed.name, '图片');
  for (let i = 0; i < 10000; i += 1) {
    const candidate = path.join(directory, `${stem}${i ? `-${i}` : ''}${ext}`);
    try { fs.writeFileSync(candidate, data, { flag: 'wx' }); return candidate; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  throw new Error('媒体目录同名图片过多。');
}

function fileHash(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function locateAssetFile(db: DatabaseSync, homeDir: string, asset: Asset): { root: string; file: string } | null {
  const project = asset.projectId ? repository.readProject(db, asset.projectId) : undefined;
  const preferred = asset.projectId ? project?.rootPath?.trim() || asset.rootSnapshot : homeDir;
  const paths = [...new Set([preferred, asset.rootSnapshot].filter(Boolean).map((value) => path.resolve(value)))];
  for (const candidate of paths) {
    if (!fs.existsSync(candidate)) continue;
    let root: string;
    try { root = assertRoot(candidate); } catch { continue; }
    const file = existingFile(root, asset.relativePath);
    if (!file) continue;
    if (paths.length > 1 && fileHash(file) !== asset.sha256) continue;
    return { root, file };
  }
  return null;
}

function assetUrl(assetId: string): string {
  return `pmbook-media://asset/${encodeURIComponent(assetId)}`;
}

function stagingDirectory(homeDir: string, workspaceUid: string): string {
  fs.mkdirSync(homeDir, { recursive: true });
  const root = assertRoot(homeDir);
  const scope = crypto.createHash('sha256').update(workspaceUid).digest('hex').slice(0, 24);
  return ensureDirectory(root, `drafts/media-staging/${scope}`);
}

export function stageNoteMedia(db: DatabaseSync, homeDir: string, request: StageNoteMediaRequest): { stageId: string; fileName: string; sha256: string } {
  assertWorkspace(db, request.workspaceUid);
  if (typeof request.fileName !== 'string' || !(request.bytes instanceof Uint8Array) || !request.bytes.byteLength) throw new Error('图片暂存数据无效。');
  const extension = path.extname(request.fileName).toLowerCase();
  if (!validImageExtension.has(extension)) throw new Error('仅支持 PNG、JPEG、GIF 或 WebP 图片。');
  const stageId = `${crypto.randomUUID()}${extension}`;
  fs.writeFileSync(path.join(stagingDirectory(homeDir, request.workspaceUid), stageId), request.bytes, { flag: 'wx' });
  return { stageId, fileName: request.fileName, sha256: crypto.createHash('sha256').update(request.bytes).digest('hex') };
}

export function commitStagedNoteMedia(db: DatabaseSync, homeDir: string, request: CommitStagedNoteMediaRequest): { src: string; name: string } {
  assertWorkspace(db, request.workspaceUid, request.expectedRevision);
  if (typeof request.stageId !== 'string' || !/^[0-9a-f-]{36}\.(?:png|jpe?g|gif|webp)$/i.test(request.stageId)) throw new Error('图片暂存标识无效。');
  const file = existingFile(stagingDirectory(homeDir, request.workspaceUid), request.stageId);
  if (!file) throw new Error('暂存图片不存在，请重新粘贴。');
  return saveNoteMedia(db, homeDir, { ...request, bytes: fs.readFileSync(file) });
}

/** Remove only this paste's files while its draft remains durably cleared. */
export function cleanupStagedNoteMedia(
  db: DatabaseSync, homeDir: string, request: CleanupStagedNoteMediaRequest, sampleMode = false
): { removed: number; skipped: boolean } {
  assertIdentity(request);
  if (!Array.isArray(request.stageIds) ||
      request.stageIds.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}\.(?:png|jpe?g|gif|webp)$/i.test(id))) {
    throw new Error('图片暂存清理参数无效。');
  }
  const key = `${sampleMode ? 'sample' : 'prod'}:${request.workspaceUid}::note-media-pending:${request.kind}:${request.ownerId}`;
  db.exec('BEGIN IMMEDIATE');
  try {
    assertWorkspace(db, request.workspaceUid, request.expectedRevision);
    const removed = withCurrentDraftTombstone(key, request.clearedAtMs, homeDir, () => {
      const directory = stagingDirectory(homeDir, request.workspaceUid);
      let count = 0;
      for (const id of new Set(request.stageIds)) {
        const file = existingFile(directory, id);
        if (file) { fs.unlinkSync(file); count += 1; }
      }
      return count;
    });
    db.exec('COMMIT');
    return { removed: removed ?? 0, skipped: removed === undefined };
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* preserve original */ }
    throw error;
  }
}

export function saveNoteMedia(db: DatabaseSync, homeDir: string, request: SaveNoteMediaRequest): { src: string; name: string } {
  assertIdentity(request);
  if (typeof request.projectId !== 'string' || typeof request.fileName !== 'string' ||
      !(request.bytes instanceof Uint8Array) || request.bytes.byteLength === 0) throw new Error('图片数据无效。');
  assertProjectNotMoving(request.workspaceUid, request.projectId);
  db.exec('BEGIN IMMEDIATE');
  try {
    assertWorkspace(db, request.workspaceUid, request.expectedRevision);
    const owner = repository.readOwner(db, request.kind, request.ownerId);
    if (!owner) throw new Error('笔记或报告不存在，请保存后重试。');
    const root = rootForProject(db, homeDir, request.projectId);
    const relDir = `${request.projectId ? PROJECT_MEDIA_DIRECTORY : HOME_MEDIA_DIRECTORY}/${ownerDirectory(request, owner.title || '')}`;
    const directory = ensureDirectory(root, relDir);
    const created = writeExclusive(directory, request.fileName, request.bytes);
    const assetId = crypto.randomUUID();
    repository.insertAsset(db, {
      id: assetId, noteId: request.kind === 'note' ? request.ownerId : null,
      reportId: request.kind === 'report' ? request.ownerId : null,
      projectId: request.projectId, relativePath: pathRelative(root, created), rootSnapshot: root,
      originalName: path.basename(created), sha256: fileHash(created), createdAt: new Date().toISOString(),
    });
    db.exec('COMMIT');
    return { src: assetUrl(assetId), name: path.basename(created) };
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* preserve original */ }
    // A second workspace or an interrupted commit may already reference the file.
    // Retain a safe copy until an explicit cross-workspace cleanup is requested.
    throw error;
  }
}

/** Rename or move one note's files using copy -> DB commit, retaining source files. */
export function relocateNoteMedia(db: DatabaseSync, homeDir: string, request: RelocateNoteMediaRequest): { moved: number; cleanupWarnings: string[] } {
  assertIdentity(request);
  if (typeof request.projectId !== 'string') throw new Error('项目标识无效。');
  assertProjectNotMoving(request.workspaceUid, request.projectId);
  let moved = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    assertWorkspace(db, request.workspaceUid, request.expectedRevision);
    const owner = repository.readOwner(db, request.kind, request.ownerId);
    if (!owner) throw new Error('笔记或报告不存在。');
    const assets = repository.readOwnerAssets(db, request.kind, request.ownerId);
    for (const asset of assets) assertProjectNotMoving(request.workspaceUid, asset.projectId);
    if (!assets.length) { db.exec('COMMIT'); return { moved, cleanupWarnings: [] }; }
    const root = rootForProject(db, homeDir, request.projectId);
    const relDir = `${request.projectId ? PROJECT_MEDIA_DIRECTORY : HOME_MEDIA_DIRECTORY}/${ownerDirectory(request, owner.title || '')}`;
    const targetDir = ensureDirectory(root, relDir);
    for (const asset of assets) {
      const oldFile = locateAssetFile(db, homeDir, asset)?.file ?? null;
      const target = path.join(targetDir, path.basename(asset.relativePath));
      if (oldFile && path.resolve(oldFile) === path.resolve(target)) {
        if (asset.projectId !== request.projectId || asset.rootSnapshot !== root) {
          repository.updateAssetLocation(db, asset.id, request.kind, request.ownerId,
            { projectId: request.projectId, relativePath: asset.relativePath, rootSnapshot: root });
        }
        continue;
      }
      let newFile = existingFile(root, pathRelative(root, target));
      if (newFile && fileHash(newFile) !== asset.sha256) throw new Error(`目标目录存在不同内容的同名图片：${target}`);
      if (!newFile) {
        if (!oldFile || fileHash(oldFile) !== asset.sha256) throw new Error(`原图片缺失或已更改：${asset.originalName}`);
        fs.copyFileSync(oldFile, target, fs.constants.COPYFILE_EXCL);
        newFile = target;
      }
      repository.updateAssetLocation(db, asset.id, request.kind, request.ownerId,
        { projectId: request.projectId, relativePath: pathRelative(root, newFile), rootSnapshot: root });
      moved += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* preserve original */ }
    // Copies can be shared by another workspace even if this transaction failed.
    throw error;
  }
  // Another workspace or an exported database can still reference these
  // physical files. Keep originals until an explicit, cross-workspace cleanup.
  return { moved, cleanupWarnings: [] };
}

export function resolveNoteMedia(db: DatabaseSync, homeDir: string, url: URL): string | null {
  const id = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const asset = repository.readAsset(db, id);
  if (!asset) return null;
  return locateAssetFile(db, homeDir, asset)?.file ?? null;
}

/** Copy only an existing registered image, never an arbitrary filesystem path. */
export function copyNoteMedia(db: DatabaseSync, homeDir: string, request: CopyNoteMediaRequest): { src: string; name: string } {
  assertIdentity(request);
  assertWorkspace(db, request.workspaceUid, request.expectedRevision);
  const url = new URL(request.source);
  if (url.protocol !== 'pmbook-media:') throw new Error('图片来源无效。');
  let resolved: string | null = null;
  if (url.hostname === 'asset') {
    const id = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const asset = repository.readAsset(db, id);
    if (!asset) throw new Error('来源图片不存在。');
    if ((request.kind === 'note' ? asset.noteId : asset.reportId) === request.ownerId && asset.projectId === request.projectId) {
      return { src: assetUrl(asset.id), name: asset.originalName };
    }
    resolved = resolveNoteMedia(db, homeDir, url);
  } else if (url.hostname === 'local') {
    const rawPath = url.searchParams.get('path');
    if (rawPath && isRegisteredExternalMedia(db, path.resolve(rawPath))) resolved = path.resolve(rawPath);
  }
  if (!resolved || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new Error('来源图片无法访问。');
  return saveNoteMedia(db, homeDir, { ...request, fileName: path.basename(resolved), bytes: fs.readFileSync(resolved) });
}

/** Existing media URLs may only access files explicitly selected by the user. */
export function isRegisteredExternalMedia(db: DatabaseSync, filePath: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM meeting_media WHERE path = ? LIMIT 1').get(filePath) ||
    db.prepare('SELECT 1 FROM files WHERE absolute_path = ? LIMIT 1').get(filePath));
}

/** Prepare a root change without touching original files or database references. */
export function prepareProjectNoteMediaMove(db: DatabaseSync, request: ProjectMediaMoveRequest): { token: string; count: number } {
  db.exec('BEGIN IMMEDIATE');
  try {
    assertWorkspace(db, request.workspaceUid, request.expectedRevision);
    db.exec('COMMIT');
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* preserve original */ }
    throw error;
  }
  assertProjectNotMoving(request.workspaceUid, request.projectId);
  const project = repository.readProject(db, request.projectId);
  const currentRoot = project?.rootPath?.trim() || '';
  const expectedRoot = request.oldRootPath?.trim() || '';
  if (!project || Boolean(currentRoot) !== Boolean(expectedRoot) ||
      (currentRoot && path.resolve(currentRoot) !== path.resolve(expectedRoot))) throw new Error('项目目录已变化，请重新迁移。');
  const newRoot = assertRoot(request.newRootPath);
  const assets = repository.readProjectAssets(db, request.projectId);
  {
    for (const asset of assets) {
      const source = locateAssetFile(db, request.oldRootPath, asset)?.file ?? null;
      const targetDir = ensureDirectory(newRoot, path.dirname(asset.relativePath));
      const target = path.join(targetDir, path.basename(asset.relativePath));
      const existingTarget = existingFile(newRoot, asset.relativePath);
      if (existingTarget) {
        if (fileHash(existingTarget) !== asset.sha256) throw new Error(`新项目目录存在不同内容的同名媒体：${target}`);
        continue;
      }
      if (!source || fileHash(source) !== asset.sha256) throw new Error(`无法找到或核验项目媒体：${asset.originalName}`);
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      assertWorkspace(db, request.workspaceUid, request.expectedRevision);
      const latestProject = repository.readProject(db, request.projectId);
      const latestRoot = latestProject?.rootPath?.trim() || '';
      if (!latestProject || Boolean(latestRoot) !== Boolean(expectedRoot) ||
          (latestRoot && path.resolve(latestRoot) !== path.resolve(expectedRoot))) throw new Error('复制期间项目目录已变化，请重试。');
      const signature = (items: Asset[]) => JSON.stringify(items.map((item) => [item.id, item.relativePath, item.sha256]).sort());
      if (signature(repository.readProjectAssets(db, request.projectId)) !== signature(assets)) throw new Error('复制期间媒体索引已变化，请重试。');
      db.exec('COMMIT');
    } catch (error) {
      try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* preserve original */ }
      throw error;
    }
  }
  const token = crypto.randomUUID();
  pendingProjectMoves.set(token, { workspaceUid: request.workspaceUid, projectId: request.projectId, newRoot, assets });
  return { token, count: assets.length };
}

export function finishProjectNoteMediaMove(db: DatabaseSync, token: string): { cleanupWarnings: string[] } {
  const pending = pendingProjectMoves.get(token);
  if (!pending) throw new Error('媒体目录迁移已失效，请重新操作。');
  db.exec('BEGIN IMMEDIATE');
  try {
    assertWorkspace(db, pending.workspaceUid);
    const project = repository.readProject(db, pending.projectId);
    if (!project?.rootPath || fs.realpathSync(project.rootPath) !== pending.newRoot) throw new Error('项目新目录尚未保存，原媒体保留。');
    const latest = repository.readProjectAssets(db, pending.projectId);
    const snapshot = (items: Asset[]) => JSON.stringify(items.map((item) => [item.id, item.relativePath, item.sha256]).sort());
    if (snapshot(latest) !== snapshot(pending.assets)) throw new Error('迁移期间媒体发生变化，原文件均已保留，请重新核验。');
    for (const asset of pending.assets) {
      const target = existingFile(pending.newRoot, asset.relativePath);
      if (!target || fileHash(target) !== asset.sha256) throw new Error(`迁移后的媒体无法核验：${asset.originalName}`);
      const kind: NoteMediaKind = asset.noteId ? 'note' : 'report';
      repository.updateAssetLocation(db, asset.id, kind, asset.noteId || asset.reportId || '',
        { projectId: pending.projectId, relativePath: asset.relativePath, rootSnapshot: pending.newRoot });
    }
    db.exec('COMMIT');
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* preserve original */ }
    throw error;
  }
  pendingProjectMoves.delete(token);
  // A different workspace or a DB backup may still point to the old root.
  // The new project root is live; retaining old copies prevents data loss.
  return { cleanupWarnings: [] };
}

export function cancelProjectNoteMediaMove(db: DatabaseSync, token: string): void {
  const pending = pendingProjectMoves.get(token);
  if (!pending) return;
  try { assertWorkspace(db, pending.workspaceUid); }
  catch { pendingProjectMoves.delete(token); return; }
  // Never delete prepared files: an independent workspace or restored backup
  // may already reference the same physical path.
  pendingProjectMoves.delete(token);
}
