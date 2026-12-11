'use strict';

const { and, eq } = require('drizzle-orm');
const { sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');
const { projectsTable: projects } = require('./projects.cjs');
const { getAncillaryTable } = require('./relational-ancillary.cjs');

const noteMedia = sqliteTable('note_media', {
  id: text('id').primaryKey(),
  noteId: text('note_id'),
  reportId: text('report_id'),
  projectId: text('project_id').notNull().default(''),
  relativePath: text('relative_path').notNull(),
  rootSnapshot: text('root_snapshot').notNull(),
  originalName: text('original_name').notNull(),
  sha256: text('sha256').notNull(),
  createdAt: text('created_at').notNull(),
});

const notes = getAncillaryTable('notes');
const reports = getAncillaryTable('report_snapshots');

const noteMediaDDL = `CREATE TABLE note_media (
  id TEXT PRIMARY KEY,
  note_id TEXT,
  report_id TEXT,
  project_id TEXT NOT NULL DEFAULT '',
  relative_path TEXT NOT NULL,
  root_snapshot TEXT NOT NULL,
  original_name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((note_id IS NOT NULL AND report_id IS NULL) OR (note_id IS NULL AND report_id IS NOT NULL))
);
CREATE INDEX idx_note_media_note ON note_media(note_id);
CREATE INDEX idx_note_media_report ON note_media(report_id);
CREATE INDEX idx_note_media_project ON note_media(project_id);`;

function ownerColumn(kind) {
  if (kind === 'note') return noteMedia.noteId;
  if (kind === 'report') return noteMedia.reportId;
  throw new Error('无效的媒体所属类型。');
}

function readOwner(db, kind, id) {
  const orm = drizzleNodeSqlite(db);
  if (kind === 'note') return orm.select({ id: notes.id, title: notes.title }).from(notes).where(eq(notes.id, id)).get();
  if (kind === 'report') {
    const row = orm.select({ id: reports.id, title: reports.reportTitle, period: reports.period }).from(reports).where(eq(reports.id, id)).get();
    return row && { id: row.id, title: row.title || row.period };
  }
  throw new Error('无效的媒体所属类型。');
}

function readProject(db, id) {
  return drizzleNodeSqlite(db).select({ id: projects.id, rootPath: projects.rootPath }).from(projects).where(eq(projects.id, id)).get();
}

function readAsset(db, id) {
  return drizzleNodeSqlite(db).select().from(noteMedia).where(eq(noteMedia.id, id)).get();
}

function readOwnerAssets(db, kind, id) {
  return drizzleNodeSqlite(db).select().from(noteMedia).where(eq(ownerColumn(kind), id)).all();
}

function readProjectAssets(db, id) {
  return drizzleNodeSqlite(db).select().from(noteMedia).where(eq(noteMedia.projectId, id)).all();
}

function readAllNoteMedia(db) {
  return drizzleNodeSqlite(db).select().from(noteMedia).all();
}

/** Used only while replacing an entire database, after the owners are restored. */
function replaceAllNoteMedia(db, assets) {
  const orm = drizzleNodeSqlite(db);
  orm.delete(noteMedia).run();
  for (const asset of assets) orm.insert(noteMedia).values(asset).run();
}

function insertAsset(db, asset) {
  drizzleNodeSqlite(db).insert(noteMedia).values(asset).run();
}

function updateAssetLocation(db, id, kind, ownerId, location) {
  return drizzleNodeSqlite(db).update(noteMedia).set(location)
    .where(and(eq(noteMedia.id, id), eq(ownerColumn(kind), ownerId))).run();
}

module.exports = { noteMediaDDL, readOwner, readProject, readAsset, readOwnerAssets, readProjectAssets,
  readAllNoteMedia, replaceAllNoteMedia, insertAsset, updateAssetLocation };
