'use strict';

const { isDeepStrictEqual } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { asc, eq, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');
const { findProjectDirectoryConflict } = require('../../core/src/projectDirectories.ts');

const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  code: text('code'),
  client: text('client'),
  myRole: text('my_role'),
  phase: text('phase'),
  progress: real('progress'),
  health: text('health'),
  pinned: integer('pinned'),
  color: text('color'),
  rootPath: text('root_path'),
  budgetDays: real('budget_days'),
  usedDays: real('used_days'),
  nextMilestone: text('next_milestone'),
  archived: integer('archived'),
  archivedAt: text('archived_at'),
  createdBy: text('created_by'),
  source: text('source'),
  sortOrder: zeroDefaultInteger('sort_order'),
});

const projectMembers = sqliteTable('project_members', {
  projectId: text('project_id').notNull(),
  position: integer('position').notNull(),
  personId: text('person_id').notNull(),
  role: text('role'),
  since: text('since'),
});

const projectsDDL = `CREATE TABLE projects (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT,
  client TEXT,
  my_role TEXT,
  phase TEXT,
  progress REAL,
  health TEXT,
  pinned INTEGER CHECK(pinned IN (0,1)),
  color TEXT,
  root_path TEXT,
  budget_days REAL,
  used_days REAL,
  next_milestone TEXT,
  archived INTEGER CHECK(archived IN (0,1)),
  archived_at TEXT,
  created_by TEXT,
  source TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
)`;

const projectMembersDDL = `CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position >= 0),
  person_id TEXT NOT NULL,
  role TEXT,
  since TEXT,
  PRIMARY KEY(project_id, position)
)`;

const projectIndexesDDL = `CREATE INDEX IF NOT EXISTS idx_projects_archived_sort ON projects(archived, sort_order);
CREATE INDEX IF NOT EXISTS idx_project_members_person ON project_members(person_id)`;

const stringFields = [
  'code', 'client', 'myRole', 'phase', 'health', 'color', 'rootPath',
  'nextMilestone', 'archivedAt', 'createdBy', 'source',
];
const numberFields = ['progress', 'usedDays'];
const booleanFields = ['pinned', 'archived'];
const allowedProject = new Set(['id', 'name', 'budgetDays', 'members', ...stringFields, ...numberFields, ...booleanFields]);
const allowedMember = new Set(['personId', 'role', 'since']);

function projectsTableState(db) {
  const columns = db.prepare("PRAGMA table_info('projects')").all();
  if (!columns.length) return 'missing';
  return 'relational';
}

function assertRelationalProjects(db) {
  const state = projectsTableState(db);
  if (state === 'missing') throw new Error('项目表尚未初始化。');
}

function validateProject(project, id) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('项目记录不是对象，无法安全保存。');
  if (typeof id !== 'string' || !id || project.id !== id) throw new Error('项目 ID 缺失或与数据库主键不一致，无法安全保存。');
  if (typeof project.name !== 'string') throw new Error(`项目 ${id} 的名称无效。`);
  for (const key of Object.keys(project)) {
    if (!allowedProject.has(key) && project[key] !== undefined) throw new Error(`项目 ${id} 包含尚未映射的字段 ${key}，已保留原始数据库。`);
  }
  for (const key of stringFields) {
    if (project[key] !== undefined && typeof project[key] !== 'string') throw new Error(`项目 ${id} 的 ${key} 不是字符串。`);
  }
  for (const key of numberFields) {
    if (project[key] !== undefined && (typeof project[key] !== 'number' || !Number.isFinite(project[key]))) {
      throw new Error(`项目 ${id} 的 ${key} 不是有效数字。`);
    }
  }
  if (project.budgetDays !== undefined && project.budgetDays !== null &&
      (typeof project.budgetDays !== 'number' || !Number.isFinite(project.budgetDays))) {
    throw new Error(`项目 ${id} 的预算人天无效。`);
  }
  for (const key of booleanFields) {
    if (project[key] !== undefined && typeof project[key] !== 'boolean') throw new Error(`项目 ${id} 的 ${key} 不是布尔值。`);
  }
  if (project.members !== undefined && !Array.isArray(project.members)) throw new Error(`项目 ${id} 的成员列表无效。`);
  const memberIds = new Set();
  for (const member of project.members || []) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) throw new Error(`项目 ${id} 的成员不是对象。`);
    for (const key of Object.keys(member)) {
      if (!allowedMember.has(key) && member[key] !== undefined) throw new Error(`项目 ${id} 的成员包含尚未映射的字段 ${key}。`);
    }
    if (typeof member.personId !== 'string' || !member.personId) throw new Error(`项目 ${id} 的成员缺少人员 ID。`);
    if (memberIds.has(member.personId)) throw new Error(`项目 ${id} 的成员身份重复。`);
    memberIds.add(member.personId);
    for (const key of ['role', 'since']) {
      if (member[key] !== undefined && typeof member[key] !== 'string') throw new Error(`项目 ${id} 的成员 ${key} 不是字符串。`);
    }
  }
  return project;
}

function projectToRow(project, sortOrder) {
  validateProject(project, project.id);
  if (!Number.isSafeInteger(sortOrder)) throw new Error('项目排序值无效。');
  const row = {
    id: project.id,
    name: project.name,
    sortOrder,
    budgetDays: project.budgetDays === undefined ? null : project.budgetDays,
  };
  for (const key of stringFields) row[key] = project[key] === undefined ? null : project[key];
  for (const key of numberFields) row[key] = project[key] === undefined ? null : project[key];
  for (const key of booleanFields) row[key] = project[key] === undefined ? null : Number(project[key]);
  return row;
}

function readProjects(connection) {
  const state = projectsTableState(connection);
  if (state === 'missing') return [];
  const db = drizzleNodeSqlite(connection);
  const rows = db.select().from(projects).orderBy(asc(projects.sortOrder)).all();
  const members = db.select().from(projectMembers).orderBy(asc(projectMembers.projectId), asc(projectMembers.position)).all();
  const membersByProject = new Map();
  for (const member of members) {
    if (!membersByProject.has(member.projectId)) membersByProject.set(member.projectId, []);
    const mapped = { personId: member.personId };
    if (member.role !== null) mapped.role = member.role;
    if (member.since !== null) mapped.since = member.since;
    membersByProject.get(member.projectId).push(mapped);
  }
  return rows.map((row) => {
    const project = { id: row.id, name: row.name, budgetDays: row.budgetDays };
    for (const key of stringFields) if (row[key] !== null) project[key] = row[key];
    for (const key of numberFields) if (row[key] !== null) project[key] = row[key];
    for (const key of booleanFields) if (row[key] !== null) project[key] = Boolean(row[key]);
    project.members = membersByProject.get(row.id) || [];
    return project;
  });
}

function withProjectTransaction(connection, callback) {
  if (connection.isTransaction) return callback();
  connection.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    connection.exec('COMMIT');
    return result;
  } catch (error) {
    if (connection.isTransaction) {
      try { connection.exec('ROLLBACK'); } catch { /* keep original failure */ }
    }
    throw error;
  }
}

function canonicalProjectPath(raw) {
  if (!raw || !raw.trim()) return '';
  // A path from another platform cannot be resolved against this machine.
  if (process.platform !== 'win32' && /^[A-Za-z]:[\\/]/.test(raw)) return raw;
  const resolved = path.resolve(raw);
  let ancestor = resolved;
  const suffix = [];
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    suffix.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  try { ancestor = fs.realpathSync(ancestor); } catch { /* keep the resolved lexical path */ }
  return path.join(ancestor, ...suffix);
}

function upsertProject(connection, project, sortOrder, options = {}) {
  assertRelationalProjects(connection);
  const input = project;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validateProject(input, id);
  const row = projectToRow(input, sortOrder);
  return withProjectTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    const current = connection.prepare('SELECT root_path FROM projects WHERE id=?').get(id);
    const nextRoot = input.rootPath || '';
    if (nextRoot.trim() && (!current || (current.root_path || '') !== nextRoot)) {
      const otherProjects = connection.prepare("SELECT id,name,root_path AS rootPath FROM projects WHERE id<>? AND root_path IS NOT NULL AND trim(root_path)<>''")
        .all(id).map((entry) => ({ ...entry, rootPath: canonicalProjectPath(entry.rootPath) }));
      const conflict = findProjectDirectoryConflict(canonicalProjectPath(nextRoot), otherProjects, id,
        process.platform === 'win32' || process.platform === 'darwin');
      if (conflict) throw new Error(`目录与项目「${conflict.name}」的目录重叠，请选择独立文件夹。`);
    }
    const updates = { ...row };
    delete updates.id;
    if (!options.updateSortOrder) delete updates.sortOrder;
    const keys = Object.keys(updates);
    const conditions = keys.map((key) => sql`${projects[key]} IS NOT ${updates[key]}`);
    db.insert(projects).values(row).onConflictDoUpdate({ target: projects.id, set: updates, setWhere: or(...conditions) }).run();
    const existing = db.select({ personId: projectMembers.personId, role: projectMembers.role, since: projectMembers.since })
      .from(projectMembers).where(eq(projectMembers.projectId, id)).orderBy(asc(projectMembers.position)).all();
    const next = (input.members || []).map((member) => ({ personId: member.personId, role: member.role ?? null, since: member.since ?? null }));
    if (!isDeepStrictEqual(existing, next)) {
      db.delete(projectMembers).where(eq(projectMembers.projectId, id)).run();
      if (next.length) db.insert(projectMembers).values(next.map((member, position) => ({ projectId: id, position, ...member }))).run();
    }
  });
}

function deleteProject(connection, id) {
  assertRelationalProjects(connection);
  return withProjectTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    db.delete(projectMembers).where(eq(projectMembers.projectId, id)).run();
    db.delete(projects).where(eq(projects.id, id)).run();
  });
}

module.exports = {
  projectsTable: projects,
  projectsDDL,
  projectMembersDDL,
  projectIndexesDDL,
  projectsTableState,
  readProjects,
  upsertProject,
  deleteProject,
  validateProject,
};
