const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  openDatabase,
  readWorkspaceFromDb,
  saveWorkspaceSafe,
  writeWorkspaceToDb,
  replaceDatabaseContentsInPlace,
  resetDatabaseContentsInPlace,
} = require(process.env.PMBOOK_TEST_DB_MODULE || '../build/dist-electron/db.js');

function createFixture() {
  return {
    workspaceUid: 'ws-transaction-test',
    projects: [{ id: 'P-001', name: '旧项目', code: 'OLD' }],
    workItems: [{ id: 'WI-001', projectId: 'P-001', title: '旧任务', type: '任务', status: '未开始' }],
    people: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [],
    reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [],
  };
}

function fixtureDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-workspace-snapshot-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = openDatabase(dbPath);
  const external = openDatabase(dbPath);
  writeWorkspaceToDb(db, createFixture());
  return {
    db, external,
    close() {
      external.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// Intercept a precise statement boundary while SQLite remains the real engine.
function wrapDb(db, { onAll = (_sql, run) => run(), onExec = (_sql, run) => run(), onPrepare = () => {} } = {}) {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'exec') return (sql) => onExec(sql, () => target.exec(sql));
      if (key === 'prepare') return (sql) => {
        onPrepare(sql);
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(inner, property) {
            if (property === 'all') return (...args) => onAll(sql, () => inner.all(...args));
            const value = Reflect.get(inner, property, inner);
            return typeof value === 'function' ? value.bind(inner) : value;
          },
        });
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function isContractRead(sql) {
  const normalized = sql.toLowerCase().replaceAll('"', '');
  return normalized.startsWith('select ') && normalized.includes(' from contracts');
}

function updateExternally(db) {
  const current = readWorkspaceFromDb(db);
  const changed = structuredClone(current);
  changed.projects[0].name = '外部项目';
  changed.workItems[0].title = '外部任务';
  saveWorkspaceSafe(db, changed, {
    baseRevision: current.revision,
    baseSnapshot: current,
    expectedWorkspaceUid: current.workspaceUid,
  });
}

test('a reader sees one revision when another connection commits mid-read, and a later save preserves the external changes', () => {
  const f = fixtureDb();
  try {
    let concurrentWriteDone = false;
    const reader = wrapDb(f.db, {
      onAll(sql, run) {
        const rows = run();
        if (!concurrentWriteDone && isContractRead(sql)) {
          concurrentWriteDone = true;
          updateExternally(f.external);
        }
        return rows;
      },
    });
    const base = readWorkspaceFromDb(reader);
    assert.equal(concurrentWriteDone, true);
    assert.equal(base.revision, 1);
    assert.equal(base.projects[0].name, '旧项目');
    assert.equal(base.workItems[0].title, '旧任务');
    assert.equal(readWorkspaceFromDb(f.external).revision, 2);

    const local = structuredClone(base);
    local.projects[0].code = 'LOCAL';
    const result = saveWorkspaceSafe(f.db, local, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.equal(result.merged, true);
    const saved = readWorkspaceFromDb(f.db);
    assert.equal(saved.revision, 3);
    assert.equal(saved.projects[0].name, '外部项目');
    assert.equal(saved.projects[0].code, 'LOCAL');
    assert.equal(saved.workItems[0].title, '外部任务');
  } finally { f.close(); }
});

test('nested reads preserve the outer transaction, including when a read fails', () => {
  const f = fixtureDb();
  try {
    f.db.exec('BEGIN IMMEDIATE');
    const changed = { ...createFixture().projects[0], name: '事务内修改' };
    f.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(changed.name, changed.id);
    assert.equal(readWorkspaceFromDb(f.db).projects[0].name, '事务内修改');
    assert.equal(f.db.isTransaction, true);
    const failing = wrapDb(f.db, {
      onAll(sql, run) {
        if (isContractRead(sql)) throw new Error('injected read failure');
        return run();
      },
    });
    assert.throws(() => readWorkspaceFromDb(failing), /injected read failure/);
    assert.equal(f.db.isTransaction, true);
    assert.equal(readWorkspaceFromDb(f.db).projects[0].name, '事务内修改');
    f.db.exec('ROLLBACK');
    assert.equal(readWorkspaceFromDb(f.db).projects[0].name, '旧项目');
  } finally { f.close(); }
});

test('a failed standalone read releases its snapshot so that the connection remains reusable', () => {
  const f = fixtureDb();
  try {
    const failing = wrapDb(f.db, {
      onAll(sql, run) {
        if (isContractRead(sql)) throw new Error('injected read failure');
        return run();
      },
    });
    assert.throws(() => readWorkspaceFromDb(failing), /injected read failure/);
    assert.equal(f.db.isTransaction, false);
    updateExternally(f.external);
    assert.equal(readWorkspaceFromDb(f.db).projects[0].name, '外部项目');
  } finally { f.close(); }
});

test('a merged save does not read after COMMIT and returns its own committed revision', () => {
  const f = fixtureDb();
  try {
    const base = readWorkspaceFromDb(f.db);
    updateExternally(f.external);
    const local = structuredClone(base);
    local.projects[0].code = 'LOCAL';
    let committed = false;
    const noPostCommitReads = wrapDb(f.db, {
      onExec(sql, run) {
        const result = run();
        if (sql === 'COMMIT') committed = true;
        return result;
      },
      onPrepare() {
        if (committed) throw new Error('injected post-commit read failure');
      },
    });
    const result = saveWorkspaceSafe(noPostCommitReads, local, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.equal(committed, true);
    assert.equal(result.merged, true);
    assert.equal(result.revision, 3);
    assert.equal(result.data.revision, 3);
    assert.equal(result.data.projects[0].name, '外部项目');
    assert.equal(result.data.projects[0].code, 'LOCAL');
    assert.equal(result.data.workItems[0].title, '外部任务');
    assert.deepEqual(result.data, readWorkspaceFromDb(f.db));
  } finally { f.close(); }
});

test('a merged result read failure happens before COMMIT and rolls back the entire local save', () => {
  const f = fixtureDb();
  try {
    const base = readWorkspaceFromDb(f.db);
    updateExternally(f.external);
    const local = structuredClone(base);
    local.projects[0].code = 'LOCAL';
    let contractReads = 0;
    const failing = wrapDb(f.db, {
      onAll(sql, run) {
        if (isContractRead(sql) && ++contractReads === 2) {
          throw new Error('injected merged result read failure');
        }
        return run();
      },
    });
    assert.throws(() => saveWorkspaceSafe(failing, local, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    }), /injected merged result read failure/);
    assert.equal(f.db.isTransaction, false);
    const saved = readWorkspaceFromDb(f.db);
    assert.equal(saved.revision, 2);
    assert.equal(saved.projects[0].name, '外部项目');
    assert.equal(saved.projects[0].code, 'OLD');
    assert.equal(saved.workItems[0].title, '外部任务');
  } finally { f.close(); }
});

const businessTables = [
  'projects', 'people', 'work_items', 'signals', 'meetings', 'files', 'contracts', 'worklogs',
  'report_snapshots', 'notifications', 'notes', 'milestones', 'risks', 'mention_todos',
];

function auditWrites(db) {
  db.exec('CREATE TEMP TABLE write_audit (table_name TEXT, operation TEXT, id TEXT)');
  for (const table of businessTables) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const row = action === 'DELETE' ? 'OLD' : 'NEW';
      db.exec(`CREATE TEMP TRIGGER audit_${table}_${action} AFTER ${action} ON main.${table}
        BEGIN INSERT INTO write_audit VALUES ('${table}', '${action}', ${row}.id); END`);
    }
  }
  return () => db.prepare('SELECT table_name, operation, id FROM write_audit ORDER BY rowid').all()
    .map((row) => ({ ...row }));
}

function canonicalizeFixture(db) {
  const snapshot = readWorkspaceFromDb(db);
  writeWorkspaceToDb(db, snapshot);
  return readWorkspaceFromDb(db);
}

test('normal saves do not write unchanged rows and update only the changed item', () => {
  const f = fixtureDb();
  try {
    const base = canonicalizeFixture(f.db);
    const audit = auditWrites(f.db);
    saveWorkspaceSafe(f.db, base, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.deepEqual(audit(), []);

    const next = readWorkspaceFromDb(f.db);
    const edit = structuredClone(next);
    edit.workItems[0].title = '更新标题';
    saveWorkspaceSafe(f.db, edit, {
      baseRevision: next.revision, baseSnapshot: next, expectedWorkspaceUid: next.workspaceUid,
    });
    assert.deepEqual(audit(), [{ table_name: 'work_items', operation: 'UPDATE', id: 'WI-001' }]);
    assert.equal(readWorkspaceFromDb(f.db).workItems[0].title, '更新标题');
  } finally { f.close(); }
});

test('desktop projects use relational ORM and leave unchanged rows untouched', () => {
  const f = fixtureDb();
  try {
    const initial = readWorkspaceFromDb(f.db);
    initial.projects = [
      { id: 'P-A', code: 'A', name: '甲项目', client: '保留客户', budgetDays: null, members: [] },
      { id: 'P-B', code: 'B', name: '乙项目', archived: true, budgetDays: null, members: [] },
    ];
    writeWorkspaceToDb(f.db, initial);
    const rows = f.db.prepare('SELECT id, code, name, archived FROM projects ORDER BY sort_order').all().map((row) => ({ ...row }));
    assert.deepEqual(rows.map((row) => row.id), ['P-A', 'P-B']);
    assert.equal(rows[1].archived, 1);
    assert.ok(!f.db.prepare('PRAGMA table_info(projects)').all().some((row) => row.name === 'payload'));
    const base = canonicalizeFixture(f.db);
    assert.deepEqual(base.projects, initial.projects);
    const audit = auditWrites(f.db);
    saveWorkspaceSafe(f.db, base, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.deepEqual(audit(), []);
    const afterNoop = readWorkspaceFromDb(f.db);
    const edited = structuredClone(afterNoop);
    edited.projects[0].name = '甲项目修改';
    saveWorkspaceSafe(f.db, edited, {
      baseRevision: afterNoop.revision, baseSnapshot: afterNoop, expectedWorkspaceUid: afterNoop.workspaceUid,
    });
    assert.deepEqual(audit(), [{ table_name: 'projects', operation: 'UPDATE', id: 'P-A' }]);
    assert.equal(readWorkspaceFromDb(f.db).projects[0].name, '甲项目修改');
  } finally { f.close(); }
});

test('desktop ORM projects preserve ordering and reject duplicate or missing IDs atomically', () => {
  const f = fixtureDb();
  try {
    const initial = readWorkspaceFromDb(f.db);
    initial.projects = [{ id: 'P-A', code: 'A', name: '甲' }, { id: 'P-B', code: 'B', name: '乙' }];
    writeWorkspaceToDb(f.db, initial);
    const base = canonicalizeFixture(f.db);
    const audit = auditWrites(f.db);
    const reordered = structuredClone(base);
    reordered.projects.reverse();
    saveWorkspaceSafe(f.db, reordered, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.deepEqual(audit(), [
      { table_name: 'projects', operation: 'UPDATE', id: 'P-B' },
      { table_name: 'projects', operation: 'UPDATE', id: 'P-A' },
    ]);
    const current = readWorkspaceFromDb(f.db);
    assert.deepEqual(current.projects.map((project) => project.id), ['P-B', 'P-A']);
    const collision = structuredClone(current);
    collision.projects = [{ id: 'P-2', name: '显式' }, { id: 'P-2', name: '主键冲突' }];
    assert.throws(() => saveWorkspaceSafe(f.db, collision, {
      baseRevision: current.revision, baseSnapshot: current, expectedWorkspaceUid: current.workspaceUid,
    }), (error) => error.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed: projects\.id/.test(error.message));
    assert.deepEqual(readWorkspaceFromDb(f.db), current);
    collision.projects = [{ name: '缺失 ID' }];
    assert.throws(() => saveWorkspaceSafe(f.db, collision, { baseRevision: current.revision, baseSnapshot: current, expectedWorkspaceUid: current.workspaceUid }), /项目缺少有效 ID/);
    assert.deepEqual(readWorkspaceFromDb(f.db), current);
  } finally { f.close(); }
});

test('legacy payload databases are rejected cleanly on openDatabase', () => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-legacy-reject-'));
  const file = path.join(dir, 'old.db');
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec('CREATE TABLE signals(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,sort_order INTEGER NOT NULL,payload TEXT NOT NULL)');
    legacy.prepare('INSERT INTO signals VALUES(?,?,?,?)').run('SIG-1', '', 0, JSON.stringify({ id: 'SIG-1', raw: '旧信号' }));
    legacy.close();
    assert.throws(() => openDatabase(file), /payload/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop people use the relational ORM without touching unchanged rows', () => {
  const f = fixtureDb();
  try {
    const initial = readWorkspaceFromDb(f.db);
    initial.people = [
      { id: 'U-A', name: '甲', phone: '123', tags: [] },
      { id: 'U-B', name: '乙', tags: ['成员'] },
    ];
    writeWorkspaceToDb(f.db, initial);
    const rows = f.db.prepare('SELECT id, name FROM people ORDER BY sort_order').all().map((row) => ({ ...row }));
    assert.deepEqual(rows.map((row) => row.id), ['U-A', 'U-B']);
    assert.ok(!f.db.prepare('PRAGMA table_info(people)').all().some((row) => row.name === 'payload'));
    const base = canonicalizeFixture(f.db);
    assert.deepEqual(base.people, initial.people);
    const audit = auditWrites(f.db);
    saveWorkspaceSafe(f.db, base, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.deepEqual(audit(), []);
    const afterNoop = readWorkspaceFromDb(f.db);
    const edited = structuredClone(afterNoop);
    edited.people[0].name = '甲修改';
    saveWorkspaceSafe(f.db, edited, {
      baseRevision: afterNoop.revision, baseSnapshot: afterNoop, expectedWorkspaceUid: afterNoop.workspaceUid,
    });
    assert.deepEqual(audit(), [{ table_name: 'people', operation: 'UPDATE', id: 'U-A' }]);
    assert.equal(readWorkspaceFromDb(f.db).people[0].name, '甲修改');
  } finally { f.close(); }
});

test('desktop ORM people preserve ordering and reject duplicate or missing IDs atomically', () => {
  const f = fixtureDb();
  try {
    const initial = readWorkspaceFromDb(f.db);
    initial.people = [{ id: 'U-A', name: '甲' }, { id: 'U-B', name: '乙' }];
    writeWorkspaceToDb(f.db, initial);
    const base = canonicalizeFixture(f.db);
    const audit = auditWrites(f.db);
    const reordered = structuredClone(base);
    reordered.people.reverse();
    saveWorkspaceSafe(f.db, reordered, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.deepEqual(audit(), [
      { table_name: 'people', operation: 'UPDATE', id: 'U-B' },
      { table_name: 'people', operation: 'UPDATE', id: 'U-A' },
    ]);
    const current = readWorkspaceFromDb(f.db);
    assert.deepEqual(current.people.map((person) => person.id), ['U-B', 'U-A']);
    const collision = structuredClone(current);
    collision.projects[0].name = '不应提交';
    collision.people = [{ id: 'U-2', name: '显式' }, { id: 'U-2', name: '主键冲突' }];
    assert.throws(() => saveWorkspaceSafe(f.db, collision, {
      baseRevision: current.revision, baseSnapshot: current, expectedWorkspaceUid: current.workspaceUid,
    }), (error) => error.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed: people\.id/.test(error.message));
    assert.deepEqual(readWorkspaceFromDb(f.db), current);
    collision.people = [{ name: '缺失 ID' }];
    assert.throws(() => saveWorkspaceSafe(f.db, collision, { baseRevision: current.revision, baseSnapshot: current, expectedWorkspaceUid: current.workspaceUid }), /人员缺少有效 ID/);
    assert.deepEqual(readWorkspaceFromDb(f.db), current);
  } finally { f.close(); }
});

test('inserts, removed rows and changed ordering write exactly the affected records', () => {
  const f = fixtureDb();
  try {
    const initial = readWorkspaceFromDb(f.db);
    initial.workItems = ['WI-A', 'WI-B', 'WI-C'].map((id) => ({
      ...initial.workItems[0], id, title: id,
    }));
    writeWorkspaceToDb(f.db, initial);
    const base = canonicalizeFixture(f.db);
    const audit = auditWrites(f.db);
    const edit = structuredClone(base);
    const [a, , c] = edit.workItems;
    edit.workItems = [c, a, { ...a, id: 'WI-D', title: '新任务' }];
    saveWorkspaceSafe(f.db, edit, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    });
    assert.deepEqual(audit(), [
      { table_name: 'work_items', operation: 'UPDATE', id: 'WI-C' },
      { table_name: 'work_items', operation: 'UPDATE', id: 'WI-A' },
      { table_name: 'work_items', operation: 'INSERT', id: 'WI-D' },
      { table_name: 'work_items', operation: 'DELETE', id: 'WI-B' },
    ]);
    assert.deepEqual(readWorkspaceFromDb(f.db).workItems.map((item) => item.id), ['WI-C', 'WI-A', 'WI-D']);
  } finally { f.close(); }
});

test('duplicate IDs still raise a SQLite constraint error and roll back earlier changes', () => {
  const f = fixtureDb();
  try {
    const base = canonicalizeFixture(f.db);
    const audit = auditWrites(f.db);
    const edit = structuredClone(base);
    edit.projects[0].name = '不应提交的项目修改';
    edit.workItems.push({ ...edit.workItems[0], title: '重复事项' });
    assert.throws(() => saveWorkspaceSafe(f.db, edit, {
      baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid,
    }), (error) => error.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed: work_items\.id/.test(error.message));
    assert.deepEqual(audit(), []);
    assert.deepEqual(readWorkspaceFromDb(f.db), base);
    assert.equal(f.db.isTransaction, false);
  } finally { f.close(); }
});

test('notifications remain limited to 200 and removed collections are deleted', () => {
  const f = fixtureDb();
  try {
    const base = canonicalizeFixture(f.db);
    const edit = structuredClone(base);
    edit.notifications = Array.from({ length: 201 }, (_, index) => ({
      id: `N-${index}`, timestamp: '2026-01-01', message: `消息 ${index}`,
    }));
    writeWorkspaceToDb(f.db, edit);
    assert.equal(readWorkspaceFromDb(f.db).notifications.length, 200);
    const reduced = readWorkspaceFromDb(f.db);
    delete reduced.notifications;
    writeWorkspaceToDb(f.db, reduced);
    assert.deepEqual(readWorkspaceFromDb(f.db).notifications, []);
  } finally { f.close(); }
});

test('concurrent structured signal writer and desktop save merge under the revision lock', () => {
  const { upsertAncillary }=require('../packages/sqlite/src/relational-ancillary.cjs');const f=fixtureDb();
  try {
    const base=canonicalizeFixture(f.db);f.external.exec('BEGIN IMMEDIATE');
    const signal={id:'SIG-external',projectId:'P-001',raw:'外部客户端写入',mentions:[]};upsertAncillary(f.external,'signals',signal,0);
    f.external.prepare("UPDATE meta SET value = ? WHERE key = 'revision'").run(String(base.revision+1));f.external.exec('COMMIT');
    const edit=structuredClone(base);edit.projects[0].code='LOCAL';const result=saveWorkspaceSafe(f.db,edit,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
    assert.equal(result.merged,true);assert.equal(result.data.projects[0].code,'LOCAL');assert.equal(result.data.signals[0].raw,'外部客户端写入');
  } finally { f.close(); }
});

test('a stale legacy work-item writer fails within its transaction and cannot erase migrated rows', () => {
  const f = fixtureDb();
  try {
    const base = canonicalizeFixture(f.db);
    f.external.exec('BEGIN IMMEDIATE');
    f.external.exec('DELETE FROM work_items');
    assert.throws(() => f.external.prepare('INSERT INTO work_items (id, payload) VALUES (?, ?)'), /payload/);
    f.external.exec('ROLLBACK');
    assert.deepEqual(readWorkspaceFromDb(f.db), base);
  } finally { f.close(); }
});

test('in-place import and reset still replace removed rows, preserve backup and rotate workspace identities', () => {
  const f = fixtureDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-incremental-import-'));
  const sourcePath = path.join(dir, 'source.db');
  const backupPath = path.join(dir, 'before-import.db');
  const resetBackup = path.join(dir, 'before-reset.db');
  const source = openDatabase(sourcePath);
  try {
    const imported = createFixture();
    imported.workspaceUid = 'source-workspace';
    imported.projects = [{ id: 'P-NEW', name: '导入项目', code: 'N' }];
    imported.workItems = [];
    writeWorkspaceToDb(source, imported);
    const targetPath = f.db.prepare('PRAGMA database_list').all().find((row) => row.name === 'main').file;
    const original = readWorkspaceFromDb(f.db);
    const result = replaceDatabaseContentsInPlace({ targetDbPath: targetPath, validatedSourceDbPath: sourcePath, currentBackupPath: backupPath });
    assert.notEqual(result.workspaceUid, original.workspaceUid);
    assert.equal(fs.existsSync(backupPath), true);
    let current = readWorkspaceFromDb(f.db);
    assert.deepEqual(current.projects.map((project) => project.id), ['P-NEW']);
    assert.deepEqual(current.workItems, []);
    const reset = resetDatabaseContentsInPlace({ targetDbPath: targetPath, currentBackupPath: resetBackup });
    assert.notEqual(reset.workspaceUid, result.workspaceUid);
    assert.equal(fs.existsSync(resetBackup), true);
    current = readWorkspaceFromDb(f.db);
    assert.deepEqual(current.projects, []);
    assert.deepEqual(current.workItems, []);
  } finally {
    source.close();
    f.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
