'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const {
  projectsDDL,
  projectMembersDDL,
  projectIndexesDDL,
  projectsTableState,
  readProjects,
  upsertProject,
  deleteProject,
} = require('../packages/sqlite/src/projects.cjs');

test('relational project writes keep order, avoid redundant updates, and roll back atomically', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(projectsDDL);
    db.exec(projectMembersDDL);
    db.exec(projectIndexesDDL);
    assert.equal(projectsTableState(db), 'relational');
    db.exec('CREATE TABLE project_audit(id TEXT); CREATE TRIGGER audit_project AFTER UPDATE ON projects BEGIN INSERT INTO project_audit VALUES(new.id); END');
    const original = { id: 'P-1', name: '项目', budgetDays: null, members: [{ personId: 'U-1', role: '', since: '' }] };
    upsertProject(db, original, 5);
    upsertProject(db, original, 1);
    assert.equal(db.prepare('SELECT sort_order FROM projects').get().sort_order, 5);
    assert.equal(db.prepare('SELECT count(*) AS n FROM project_audit').get().n, 0);
    db.exec('BEGIN IMMEDIATE');
    upsertProject(db, { ...original, name: '未提交', members: [{ personId: 'U-2' }] }, 1, { updateSortOrder: true });
    assert.equal(readProjects(db)[0].name, '未提交');
    db.exec('ROLLBACK');
    assert.deepEqual(readProjects(db), [original]);
    db.exec('BEGIN IMMEDIATE');
    deleteProject(db, original.id);
    assert.deepEqual(readProjects(db), []);
    db.exec('ROLLBACK');
    assert.deepEqual(readProjects(db), [original]);
  } finally {
    db.close();
  }
});

test('unknown project and member fields are rejected cleanly', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(projectsDDL);
    db.exec(projectMembersDDL);
    for (const row of [{ id: 'P-1', name: 'X', unknown: 1 }, { id: 'P-1', name: 'X', members: [{ personId: 'U-1', mystery: true }] }]) {
      assert.throws(() => upsertProject(db, row, 0), /尚未映射/);
    }
    assert.deepEqual(readProjects(db), []);
  } finally {
    db.close();
  }

});

test('standalone project upsert rolls back parent and membership on SQL failure', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(projectsDDL);
    db.exec(projectMembersDDL);
    const base = { id: 'P-1', name: 'old', budgetDays: null, members: [{ personId: 'U-1' }] };
    upsertProject(db, base, 0);
    db.exec("CREATE TRIGGER reject_member BEFORE INSERT ON project_members WHEN new.person_id='U-BLOCK' BEGIN SELECT RAISE(ABORT,'member blocked'); END");
    assert.throws(() => upsertProject(db, { ...base, name: 'new', members: [{ personId: 'U-BLOCK' }] }, 0), /member blocked/);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(readProjects(db), [base]);
  } finally {
    db.close();
  }
});

test('project root ownership is checked in the write transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(projectsDDL); db.exec(projectMembersDDL);
    upsertProject(db, { id: 'P-1', name: '项目一', rootPath: '/pmbook-projects/one', members: [] }, 0);
    assert.throws(() => upsertProject(db, { id: 'P-2', name: '项目二', rootPath: '/pmbook-projects/one/child', members: [] }, 1), /目录重叠/);
    assert.equal(readProjects(db).length, 1);
    upsertProject(db, { id: 'P-2', name: '项目二', rootPath: '/pmbook-projects/two', members: [] }, 1);
    assert.throws(() => upsertProject(db, { id: 'P-2', name: '项目二', rootPath: '/pmbook-projects', members: [] }, 1), /目录重叠/);
    assert.equal(readProjects(db).find((project) => project.id === 'P-2').rootPath, '/pmbook-projects/two');
  } finally { db.close(); }
});

test('project with missing budget and minimal member fields roundtrips with unbudgeted null state', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(projectsDDL);
    db.exec(projectMembersDDL);
    const project = { id: 'P-1', name: 'old', budgetDays: null, members: [{ personId: 'U-X' }] };
    upsertProject(db, project, 0);
    assert.deepEqual(readProjects(db), [project]);
  } finally {
    db.close();
  }
});
