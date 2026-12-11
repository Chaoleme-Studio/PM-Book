'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe,
  exportDatabaseBackup, replaceDatabaseContentsInPlace, resetDatabaseContentsInPlace,
} = require('../build/dist-electron/db.js');
const { saveNoteMedia, resolveNoteMedia } = require('../build/dist-electron/noteMedia.js');

function initWorkspace(db, uid, projectRoot, title) {
  writeWorkspaceToDb(db, {
    workspaceUid: uid,
    projects: [{ id: 'P-1', name: title, rootPath: projectRoot, members: [] }],
    notes: [{ id: 'NOTE-1', projectId: 'P-1', title, contentHtml: '', tags: [],
      createdAt: '2026-12-10', updatedAt: '2026-12-10' }],
    people: [], workItems: [], meetings: [], contracts: [], worklogs: [],
    signals: [], files: [], reportSnapshots: [], notifications: [], milestones: [], risks: [], });
}

function putImage(db, homeDir, image) {
  const before = readWorkspaceFromDb(db);
  const result = saveNoteMedia(db, homeDir, {
    workspaceUid: before.workspaceUid, expectedRevision: before.revision,
    kind: 'note', ownerId: 'NOTE-1', projectId: 'P-1', fileName: 'image.png', bytes: image,
  });
  const edited = structuredClone(before);
  edited.notes[0].contentHtml = `<p><img src="${result.src}"></p>`;
  saveWorkspaceSafe(db, edited, {
    baseRevision: before.revision, baseSnapshot: before, expectedWorkspaceUid: before.workspaceUid,
  });
  return result.src;
}

test('database backup restores its own media index after identity rotation, without mixing same-ID notes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-media-import-'));
  const sourceRoot = path.join(dir, 'source-project');
  const targetRoot = path.join(dir, 'target-project');
  const homeDir = path.join(dir, '.pmbook');
  fs.mkdirSync(sourceRoot);
  fs.mkdirSync(targetRoot);
  fs.mkdirSync(homeDir);
  const sourcePath = path.join(dir, 'source.db');
  const targetPath = path.join(dir, 'target.db');
  const backupPath = path.join(dir, 'source-backup.db');
  const beforeTargetPath = path.join(dir, 'target-before-import.db');
  const source = openDatabase(sourcePath);
  const target = openDatabase(targetPath);
  let restored;
  try {
    initWorkspace(source, 'ws-media-source', sourceRoot, '原笔记');
    initWorkspace(target, 'ws-media-target', targetRoot, '另一篇同编号笔记');
    const sourceBytes = Buffer.from('original image bytes');
    const targetBytes = Buffer.from('unrelated target bytes');
    const sourceUrl = putImage(source, homeDir, sourceBytes);
    const oldTargetUrl = putImage(target, homeDir, targetBytes);
    const sourceFile = resolveNoteMedia(source, homeDir, new URL(sourceUrl));
    const oldTargetFile = resolveNoteMedia(target, homeDir, new URL(oldTargetUrl));
    assert.deepEqual(fs.readFileSync(sourceFile), sourceBytes);
    assert.deepEqual(fs.readFileSync(oldTargetFile), targetBytes);
    exportDatabaseBackup(source, backupPath);

    const result = replaceDatabaseContentsInPlace({
      targetDbPath: targetPath, validatedSourceDbPath: backupPath, currentBackupPath: beforeTargetPath,
    });
    assert.notEqual(result.workspaceUid, 'ws-media-source');
    assert.notEqual(result.workspaceUid, 'ws-media-target');
    restored = openDatabase(targetPath);
    const snapshot = readWorkspaceFromDb(restored);
    assert.equal(snapshot.workspaceUid, result.workspaceUid);
    assert.ok(snapshot.notes[0].contentHtml.includes(sourceUrl));
    const restoredFile = resolveNoteMedia(restored, homeDir, new URL(sourceUrl));
    assert.deepEqual(fs.readFileSync(restoredFile), sourceBytes);
    assert.equal(resolveNoteMedia(restored, homeDir, new URL(oldTargetUrl)), null);
    assert.deepEqual(fs.readFileSync(oldTargetFile), targetBytes, '替换只替换索引，不删除旧库文件');
    assert.ok(fs.existsSync(beforeTargetPath), '替换前数据库仍有备份');
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(source, homeDir, new URL(sourceUrl))), sourceBytes);

    const reset = resetDatabaseContentsInPlace({ targetDbPath: targetPath, currentBackupPath: path.join(dir, 'before-reset.db') });
    assert.equal(resolveNoteMedia(restored, homeDir, new URL(sourceUrl)), null, '清空工作区时索引也必须清空');
    assert.deepEqual(fs.readFileSync(sourceFile), sourceBytes, '清空工作区不能删除实体图片');
    const resetBackup = openDatabase(reset.backupPath);
    try { assert.equal(resolveNoteMedia(resetBackup, homeDir, new URL(sourceUrl)), sourceFile); }
    finally { resetBackup.close(); }
  } finally {
    restored?.close();
    target.close();
    source.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
