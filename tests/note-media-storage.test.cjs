'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
const { saveNoteMedia, stageNoteMedia, commitStagedNoteMedia, cleanupStagedNoteMedia, resolveNoteMedia, relocateNoteMedia, copyNoteMedia,
  prepareProjectNoteMediaMove, finishProjectNoteMediaMove, cancelProjectNoteMediaMove } = require('../build/dist-electron/noteMedia.js');
const { saveDraftFile, clearDraftFile } = require('../build/dist-electron/pmbookHome.js');
const { readAllNoteMedia, replaceAllNoteMedia } = require('../packages/sqlite/src/note-media.cjs');

function workspace(uid, projectRoot) {
  return { workspaceUid: uid, projects: [{ id: 'P-1', name: '项目', rootPath: projectRoot }], people: [],
    workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [], reportSnapshots: [],
    notifications: [], notes: [{ id: 'NOTE-1', title: '第一版笔记', projectId: 'P-1', pinned: false,
      createdAt: '2026-01-01', updatedAt: '2026-01-01', contentHtml: '<p>正文</p>', tags: [] }],
    milestones: [], risks: [] };
}

function commit(db, mutate) {
  const base = readWorkspaceFromDb(db);
  const next = structuredClone(base);
  mutate(next);
  saveWorkspaceSafe(db, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
  return readWorkspaceFromDb(db);
}

function identity(db, ownerId = 'NOTE-1') {
  const { workspaceUid, revision } = readWorkspaceFromDb(db);
  return { workspaceUid, expectedRevision: revision, ownerId, kind: 'note' };
}

test('暂存清理只在对应草稿被确认清除后删除本次图片', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-stage-cleanup-'));
  const home = path.join(dir, 'home'); fs.mkdirSync(home);
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    writeWorkspaceToDb(db, workspace('stage-workspace', ''));
    const stage = (contents) => stageNoteMedia(db, home, {
      workspaceUid: 'stage-workspace', fileName: '图片.png', bytes: Buffer.from(contents),
    });
    const first = stage('first'), duplicate = stage('duplicate'), unrelated = stage('unrelated');
    const scope = crypto.createHash('sha256').update('stage-workspace').digest('hex').slice(0, 24);
    const pathFor = (entry) => path.join(home, 'drafts', 'media-staging', scope, entry.stageId);
    const key = 'prod:stage-workspace::note-media-pending:note:NOTE-1';
    const request = { ...identity(db),
      stageIds: [first.stageId, duplicate.stageId], clearedAtMs: 101 };
    saveDraftFile(key, { html: '待插入', stageIds: request.stageIds }, home, 100);
    assert.deepEqual(cleanupStagedNoteMedia(db, home, request), { removed: 0, skipped: true });
    assert.equal(clearDraftFile(key, home, 101, 99).skippedStale, true);
    assert.ok(fs.existsSync(pathFor(first)) && fs.existsSync(pathFor(duplicate)));
    assert.equal(clearDraftFile(key, home, 101, 100).skippedStale, undefined);
    assert.deepEqual(cleanupStagedNoteMedia(db, home, request), { removed: 2, skipped: false });
    assert.ok(!fs.existsSync(pathFor(first)) && !fs.existsSync(pathFor(duplicate)));
    assert.ok(fs.existsSync(pathFor(unrelated)), '其他粘贴任务的暂存文件不应受影响');

    const retry = stage('retry');
    const next = { ...request, stageIds: [retry.stageId], clearedAtMs: 103 };
    saveDraftFile(key, { html: '新草稿', stageIds: next.stageIds }, home, 102);
    assert.equal(clearDraftFile(key, home, 103, 102).skippedStale, undefined);
    saveDraftFile(key, { html: '更晚草稿', stageIds: next.stageIds }, home, 104);
    assert.deepEqual(cleanupStagedNoteMedia(db, home, next), { removed: 0, skipped: true });
    assert.ok(fs.existsSync(pathFor(retry)), '较新草稿仍引用的文件必须保留');
    assert.throws(() => cleanupStagedNoteMedia(db, home, { ...next, workspaceUid: 'other' }), /工作区已切换/);
    assert.ok(fs.existsSync(pathFor(retry)));

    const moved = stage('revision changed');
    const stale = { ...request, stageIds: [moved.stageId], clearedAtMs: 106 };
    saveDraftFile(key, { html: '内容已保存', stageIds: stale.stageIds }, home, 105);
    assert.equal(clearDraftFile(key, home, 106, 105).skippedStale, undefined);
    commit(db, (data) => { data.notes[0].title = '工作区已发生变化'; });
    assert.throws(() => cleanupStagedNoteMedia(db, home, stale), /工作区已变化/);
    assert.ok(fs.existsSync(pathFor(moved)), '工作区修订变化后不得清理原任务暂存');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('媒体文件按项目归档，首绑根目录后迁移并保护旧副本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-media-'));
  const home = path.join(dir, 'home'); const root = path.join(dir, 'project');
  fs.mkdirSync(home); fs.mkdirSync(root);
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    writeWorkspaceToDb(db, workspace('media-prod', ''));
    const staged = stageNoteMedia(db, home, { workspaceUid: 'media-prod', fileName: '截图.png', bytes: Buffer.from('picture-one') });
    const saved = commitStagedNoteMedia(db, home, { ...identity(db), projectId: 'P-1', ...staged });
    assert.match(saved.src, /^pmbook-media:\/\/asset\//);
    const original = resolveNoteMedia(db, home, new URL(saved.src));
    assert.ok(original && original.startsWith(fs.realpathSync(home) + path.sep));
    assert.equal(readAllNoteMedia(db)[0].projectId, 'P-1');
    const before = readWorkspaceFromDb(db);
    const prepared = prepareProjectNoteMediaMove(db, { workspaceUid: before.workspaceUid, expectedRevision: before.revision,
      projectId: 'P-1', oldRootPath: '', newRootPath: root });
    assert.equal(prepared.count, 1);
    assert.ok(fs.existsSync(original));
    commit(db, (data) => { data.projects[0].rootPath = root; });
    finishProjectNoteMediaMove(db, prepared.token);
    const moved = resolveNoteMedia(db, home, new URL(saved.src));
    assert.ok(moved && moved.startsWith(fs.realpathSync(root) + path.sep));
    assert.deepEqual(fs.readFileSync(moved), Buffer.from('picture-one'));
    assert.ok(fs.existsSync(original), '旧副本供其他工作区和备份使用');
    assert.ok(!moved.includes('需求') && !moved.includes('任务'));
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('项目迁移目标损坏时从已登记旧根恢复，后续可重新迁移', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-media-recovery-'));
  const home = path.join(dir, 'home'), a = path.join(dir, 'a'), b = path.join(dir, 'b'), c = path.join(dir, 'c');
  for (const root of [home, a, b, c]) fs.mkdirSync(root);
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    writeWorkspaceToDb(db, workspace('media-prod', a));
    const saved = saveNoteMedia(db, home, { ...identity(db), projectId: 'P-1', fileName: '图片.png', bytes: Buffer.from('original') });
    const old = resolveNoteMedia(db, home, new URL(saved.src));
    const first = prepareProjectNoteMediaMove(db, { ...identity(db), projectId: 'P-1', oldRootPath: a, newRootPath: b });
    const asset = readAllNoteMedia(db)[0];
    const copied = path.join(b, asset.relativePath);
    commit(db, (data) => { data.projects[0].rootPath = b; });
    fs.writeFileSync(copied, 'different');
    assert.throws(() => finishProjectNoteMediaMove(db, first.token), /无法核验/);
    assert.equal(resolveNoteMedia(db, home, new URL(saved.src)), old);
    cancelProjectNoteMediaMove(db, first.token);
    const second = prepareProjectNoteMediaMove(db, { ...identity(db), projectId: 'P-1', oldRootPath: b, newRootPath: c });
    commit(db, (data) => { data.projects[0].rootPath = c; });
    finishProjectNoteMediaMove(db, second.token);
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(db, home, new URL(saved.src))), Buffer.from('original'));
    assert.ok(fs.existsSync(old));
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('媒体操作拒绝过期版本，同名碰撞不覆盖，导入副本重命名不影响源库', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-media-sharing-'));
  const home = path.join(dir, 'home'), root = path.join(dir, 'project'), target = path.join(dir, 'target');
  for (const item of [home, root, target]) fs.mkdirSync(item);
  const a = openDatabase(path.join(dir, 'a.db')); const b = openDatabase(path.join(dir, 'b.db'));
  try {
    writeWorkspaceToDb(a, workspace('workspace-a', root));
    writeWorkspaceToDb(b, workspace('workspace-b', root));
    const stale = identity(a);
    commit(a, (data) => { data.notes[0].title = '已更新'; });
    assert.throws(() => saveNoteMedia(a, home, { ...stale, projectId: 'P-1', fileName: '图片.png', bytes: Buffer.from('A') }), /工作区已变化/);
    const saved = saveNoteMedia(a, home, { ...identity(a), projectId: 'P-1', fileName: '图片.png', bytes: Buffer.from('shared') });
    const old = resolveNoteMedia(a, home, new URL(saved.src));
    b.exec('BEGIN IMMEDIATE'); replaceAllNoteMedia(b, readAllNoteMedia(a)); b.exec('COMMIT');
    commit(b, (data) => { data.notes[0].title = '副本改名'; });
    relocateNoteMedia(b, home, { ...identity(b), projectId: 'P-1' });
    assert.equal(resolveNoteMedia(a, home, new URL(saved.src)), old);
    assert.deepEqual(fs.readFileSync(old), Buffer.from('shared'));
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(b, home, new URL(saved.src))), Buffer.from('shared'));
    const row = readAllNoteMedia(a)[0];
    const conflict = path.join(target, row.relativePath);
    fs.mkdirSync(path.dirname(conflict), { recursive: true }); fs.writeFileSync(conflict, 'other');
    assert.throws(() => prepareProjectNoteMediaMove(a, { ...identity(a), projectId: 'P-1', oldRootPath: root, newRootPath: target }), /不同内容/);
    assert.equal(fs.readFileSync(conflict, 'utf8'), 'other');
    assert.equal(fs.readFileSync(old, 'utf8'), 'shared');
  } finally { a.close(); b.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('跨项目复制图片后保留各自归属与原文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-media-copy-'));
  const home = path.join(dir, 'home'), first = path.join(dir, 'first'), second = path.join(dir, 'second');
  for (const root of [home, first, second]) fs.mkdirSync(root);
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    const data = workspace('media-prod', first);
    data.projects.push({ id: 'P-2', name: '第二项目', rootPath: second });
    data.notes.push({ ...data.notes[0], id: 'NOTE-2', title: '复制笔记', projectId: 'P-2' });
    writeWorkspaceToDb(db, data);
    const original = saveNoteMedia(db, home, { ...identity(db), projectId: 'P-1', fileName: '图片.png', bytes: Buffer.from('shared-image') });
    const originalPath = resolveNoteMedia(db, home, new URL(original.src));
    const copy = copyNoteMedia(db, home, { ...identity(db, 'NOTE-2'), projectId: 'P-2', source: original.src });
    assert.notEqual(copy.src, original.src);
    const copiedPath = resolveNoteMedia(db, home, new URL(copy.src));
    assert.ok(copiedPath.startsWith(fs.realpathSync(second) + path.sep));
    assert.deepEqual(fs.readFileSync(copiedPath), Buffer.from('shared-image'));
    commit(db, (next) => { next.notes = next.notes.filter((item) => item.id !== 'NOTE-1'); });
    assert.ok(fs.existsSync(originalPath));
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(db, home, new URL(original.src))), Buffer.from('shared-image'),
      '原笔记删除不能使其他正文已引用的图片失效');
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(db, home, new URL(copy.src))), Buffer.from('shared-image'));
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('仅能将已登记的本地文件复制到笔记媒体目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-media-registered-'));
  const home = path.join(dir, 'home'); const root = path.join(dir, 'project');
  fs.mkdirSync(home); fs.mkdirSync(root);
  const registered = path.join(root, '已有图片.png');
  const unregistered = path.join(root, '未登记.png');
  fs.writeFileSync(registered, 'registered');
  fs.writeFileSync(unregistered, 'unregistered');
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    const data = workspace('media-prod', root);
    data.files = [{ id: 'F-1', projectId: 'P-1', folder: '', relativePath: '已有图片.png',
      name: '已有图片.png', ext: 'png', status: 'ok', absolutePath: registered, linkedItems: [] }];
    writeWorkspaceToDb(db, data);
    const localUrl = (file) => `pmbook-media://local?path=${encodeURIComponent(file)}`;
    const copied = copyNoteMedia(db, home, { ...identity(db), projectId: 'P-1', source: localUrl(registered) });
    assert.match(copied.src, /^pmbook-media:\/\/asset\//);
    assert.equal(fs.readFileSync(resolveNoteMedia(db, home, new URL(copied.src)), 'utf8'), 'registered');
    assert.throws(() => copyNoteMedia(db, home, { ...identity(db), projectId: 'P-1', source: localUrl(unregistered) }), /来源图片无法访问/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
