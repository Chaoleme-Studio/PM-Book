const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, migrateActiveDatabaseToDirectory, resetDatabaseContentsInPlace } = require('../build/dist-electron/db.js');
const { reconcilePendingDirMigration, clearDraftFile, loadAllDraftFilesWithMeta, saveDraftFile } = require('../build/dist-electron/pmbookHome.js');
const { readSettings, writeSettings } = require('../build/dist-electron/settings.js');
const { moveOrRenameDiskFile } = require('../build/dist-electron/filesystem.js');

const dbModule = path.resolve(__dirname, '../build/dist-electron/db.js');
const cliScript = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');

function makeDb(file, projectName) {
  const db = openDatabase(file);
  writeWorkspaceToDb(db, {
    projects: [{ id: 'P-001', code: 'P', name: projectName, members: [] }],
    people: [], workItems: [], contracts: [], worklogs: [], meetings: [], files: [], notes: [],
  });
  db.close();
}

function setupMigration() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-crash-fix-'));
  const home = path.join(dir, 'home');
  const oldDir = path.join(dir, 'old');
  const newDir = path.join(dir, 'new');
  for (const item of [home, oldDir, newDir]) fs.mkdirSync(item);
  makeDb(path.join(oldDir, 'pmbook.db'), '正式项目');
  makeDb(path.join(oldDir, 'pmbook-sample.db'), '示例项目');
  writeSettings(home, { showDock: true, showTray: true, showTaskbar: true, closeToTray: false, dbDir: oldDir });
  return { dir, home, oldDir, newDir };
}

const crashWorker = `
  const path = require('node:path');
  const {openDatabase,migrateActiveDatabaseToDirectory} = require(${JSON.stringify(dbModule)});
  const db = openDatabase(path.join(process.env.OLD_DIR, 'pmbook.db'));
  const wrapped = new Proxy(db, { get(target, prop) {
    if (prop === 'exec') return (sql) => {
      if (process.env.CRASH_POINT === 'before-prod-commit' && sql === 'COMMIT') process.exit(71);
      return target.exec(sql);
    };
    const value = target[prop]; return typeof value === 'function' ? value.bind(target) : value;
  }});
  migrateActiveDatabaseToDirectory({activeProdDb: wrapped, oldDir: process.env.OLD_DIR,
    newDir: process.env.NEW_DIR, homeDir: process.env.PMBOOK_HOME,
    commitSettingsSwitch: () => { process.exit(72); }});
`;

test('directory migration fences both workspaces across hard crashes and recovers without losing old writes', () => {
  for (const crashPoint of ['before-prod-commit', 'before-settings']) {
    const fixture = setupMigration();
    // Open both connections before the migration to test the already-open
    // clients' write fence as well as the new-connection guard.
    const prod = openDatabase(path.join(fixture.oldDir, 'pmbook.db'));
    const sample = openDatabase(path.join(fixture.oldDir, 'pmbook-sample.db'));
    try {
      const child = spawnSync(process.execPath, ['-e', crashWorker], {
        env: { ...process.env, PMBOOK_HOME: fixture.home, OLD_DIR: fixture.oldDir, NEW_DIR: fixture.newDir, CRASH_POINT: crashPoint },
        encoding: 'utf8',
      });
      assert.equal(child.status, crashPoint === 'before-prod-commit' ? 71 : 72, child.stderr);
      try {
        assert.throws(() => openDatabase(path.join(fixture.oldDir, 'pmbook-sample.db')), /已迁移/);
        if (crashPoint === 'before-settings') {
          assert.throws(() => openDatabase(path.join(fixture.oldDir, 'pmbook.db')), /已迁移/);
        }
        const sampleBase = readWorkspaceFromDb(sample);
        assert.throws(() => saveWorkspaceSafe(sample, sampleBase, { baseRevision: sampleBase.revision, baseSnapshot: sampleBase }), /已迁移/);
        const prodBase = readWorkspaceFromDb(prod);
        if (crashPoint === 'before-prod-commit') {
          const edit = structuredClone(prodBase);
          edit.projects[0].name = '崩溃后写入旧正式库';
          saveWorkspaceSafe(prod, edit, { baseRevision: prodBase.revision, baseSnapshot: prodBase });
        } else {
          assert.throws(() => saveWorkspaceSafe(prod, prodBase, { baseRevision: prodBase.revision, baseSnapshot: prodBase }), /已迁移/);
          const targetPath = path.join(fixture.newDir, 'pmbook.db');
          assert.throws(() => openDatabase(targetPath), /迁移尚未完成/);
          // Raw connection simulates a client that opened the target before the
          // fence was installed; the transactional write must reject it too.
          const pendingTarget = new (require('node:sqlite').DatabaseSync)(targetPath);
          try {
            const targetBase = readWorkspaceFromDb(pendingTarget);
            assert.throws(() => saveWorkspaceSafe(pendingTarget, targetBase, { baseRevision: targetBase.revision, baseSnapshot: targetBase }), /迁移尚未完成/);
          } finally { pendingTarget.close(); }
        }
      } finally { prod.close(); sample.close(); }
      reconcilePendingDirMigration(fixture.home);
      const activeDir = readSettings(fixture.home).dbDir;
      if (crashPoint === 'before-prod-commit') {
        assert.equal(activeDir, fixture.oldDir);
        assert.equal(fs.existsSync(path.join(fixture.newDir, 'pmbook.db')), false);
        const restored = openDatabase(path.join(activeDir, 'pmbook.db'));
        const restoredSample = openDatabase(path.join(activeDir, 'pmbook-sample.db'));
        try {
          assert.equal(readWorkspaceFromDb(restored).projects[0].name, '崩溃后写入旧正式库');
          const snap = readWorkspaceFromDb(restoredSample);
          saveWorkspaceSafe(restoredSample, snap, { baseRevision: snap.revision, baseSnapshot: snap });
        } finally { restored.close(); restoredSample.close(); }
      } else {
        assert.equal(activeDir, fixture.newDir);
        const migrated = openDatabase(path.join(activeDir, 'pmbook.db'));
        try {
          const snap = readWorkspaceFromDb(migrated);
          assert.equal(snap.projects[0].name, '正式项目');
          saveWorkspaceSafe(migrated, snap, { baseRevision: snap.revision, baseSnapshot: snap });
        } finally { migrated.close(); }
      }
    } finally { fs.rmSync(fixture.dir, { recursive: true, force: true }); }
  }
});

test('a settings callback that commits then throws is recovered forward; malformed journals block access', () => {
  const fixture = setupMigration();
  try {
    const db = openDatabase(path.join(fixture.oldDir, 'pmbook.db'));
    try {
      assert.throws(() => migrateActiveDatabaseToDirectory({
        activeProdDb: db, oldDir: fixture.oldDir, newDir: fixture.newDir, homeDir: fixture.home,
        commitSettingsSwitch: () => {
          writeSettings(fixture.home, { ...readSettings(fixture.home), dbDir: fixture.newDir });
          throw new Error('模拟配置写入后异常');
        },
      }), /模拟配置写入后异常/);
    } finally { db.close(); }
    assert.equal(fs.existsSync(path.join(fixture.newDir, 'pmbook.db')), true);
    assert.equal(reconcilePendingDirMigration(fixture.home), true);
    assert.equal(readSettings(fixture.home).dbDir, fixture.newDir);
    const journal = path.join(fixture.home, 'dir-migration-journal.json');
    fs.writeFileSync(journal, '{broken');
    assert.throws(() => reconcilePendingDirMigration(fixture.home), /日志无法读取/);
    assert.equal(fs.existsSync(journal), true);
    const cli = spawnSync(process.execPath, [cliScript, 'projects', 'list', '--json'], {
      env: { ...process.env, PMBOOK_HOME: fixture.home, PMBOOK_DATA: '', PMBOOK_DB: '' }, encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /日志无法读取/);
  } finally { fs.rmSync(fixture.dir, { recursive: true, force: true }); }
});

test('recovery refuses a replacement target belonging to another workspace', () => {
  const fixture = setupMigration();
  try {
    const child = spawnSync(process.execPath, ['-e', crashWorker], {
      env: { ...process.env, PMBOOK_HOME: fixture.home, OLD_DIR: fixture.oldDir, NEW_DIR: fixture.newDir, CRASH_POINT: 'before-settings' }, encoding: 'utf8',
    });
    assert.equal(child.status, 72, child.stderr);
    const target = path.join(fixture.newDir, 'pmbook.db');
    fs.unlinkSync(target);
    makeDb(target, '不相关工作区');
    assert.throws(() => reconcilePendingDirMigration(fixture.home), /身份不一致/);
    assert.equal(readSettings(fixture.home).dbDir, fixture.oldDir);
    assert.equal(fs.existsSync(path.join(fixture.home, 'dir-migration-journal.json')), true);
    const db = openDatabase(target);
    try { assert.equal(readWorkspaceFromDb(db).projects[0].name, '不相关工作区'); }
    finally { db.close(); }
  } finally { fs.rmSync(fixture.dir, { recursive: true, force: true }); }
});

test('rollback never deletes an unrelated file substituted at the migration target', () => {
  const fixture = setupMigration();
  try {
    const child = spawnSync(process.execPath, ['-e', crashWorker], {
      env: { ...process.env, PMBOOK_HOME: fixture.home, OLD_DIR: fixture.oldDir, NEW_DIR: fixture.newDir, CRASH_POINT: 'before-prod-commit' }, encoding: 'utf8',
    });
    assert.equal(child.status, 71, child.stderr);
    const target = path.join(fixture.newDir, 'pmbook.db');
    fs.unlinkSync(target);
    makeDb(target, '不能删除的工作区');
    assert.throws(() => reconcilePendingDirMigration(fixture.home), /缺少匹配标记/);
    const db = openDatabase(target);
    try { assert.equal(readWorkspaceFromDb(db).projects[0].name, '不能删除的工作区'); }
    finally { db.close(); }
  } finally { fs.rmSync(fixture.dir, { recursive: true, force: true }); }
});

test('migration never overwrites a concurrent target and retired databases cannot be reset or migrated again', () => {
  const fixture = setupMigration();
  const oldDb = openDatabase(path.join(fixture.oldDir, 'pmbook.db'));
  const dest = path.join(fixture.newDir, 'pmbook.db');
  const originalCopy = fs.copyFileSync;
  try {
    fs.copyFileSync = (source, target, flags) => {
      if (target === dest && !fs.existsSync(dest)) fs.writeFileSync(dest, 'OTHER PROCESS');
      return originalCopy(source, target, flags);
    };
    assert.throws(() => migrateActiveDatabaseToDirectory({ activeProdDb: oldDb, oldDir: fixture.oldDir, newDir: fixture.newDir, homeDir: fixture.home, commitSettingsSwitch() {} }), /已存在|并发/);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'OTHER PROCESS');
    fs.copyFileSync = originalCopy;
    fs.unlinkSync(dest);
    migrateActiveDatabaseToDirectory({ activeProdDb: oldDb, oldDir: fixture.oldDir, newDir: fixture.newDir, homeDir: fixture.home, commitSettingsSwitch: () => writeSettings(fixture.home, { ...readSettings(fixture.home), dbDir: fixture.newDir }) });
    const otherDir = path.join(fixture.dir, 'other');
    fs.mkdirSync(otherDir);
    assert.throws(() => migrateActiveDatabaseToDirectory({ activeProdDb: oldDb, oldDir: fixture.oldDir, newDir: otherDir, homeDir: fixture.home, commitSettingsSwitch() {} }), /已迁移/);
    assert.throws(() => resetDatabaseContentsInPlace({ targetDbPath: path.join(fixture.oldDir, 'pmbook.db') }), /已迁移/);
  } finally {
    fs.copyFileSync = originalCopy;
    oldDb.close();
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('cross-process draft writes serialize and a tombstone wins equal timestamps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-draft-race-'));
  const ready = path.join(dir, 'ready');
  const release = path.join(dir, 'release');
  const modulePath = path.resolve(__dirname, '../build/dist-electron/pmbookHome.js');
  const writer = `
    const fs = require('node:fs'); const mod = require(${JSON.stringify(modulePath)});
    const original = fs.renameSync;
    fs.renameSync = (from, to) => { if (to.endsWith('.json')) { fs.writeFileSync(process.env.READY, '1');
      while (!fs.existsSync(process.env.RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }
      return original(from, to); };
    mod.saveDraftFile('shared', {text:'old'}, process.env.DRAFT_HOME, 100);
  `;
  const clearer = `require(${JSON.stringify(modulePath)}).clearDraftFile('shared', process.env.DRAFT_HOME, 200);`;
  const waitExit = (child) => new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`draft worker exited ${code}`)));
  });
  const env = { ...process.env, DRAFT_HOME: dir, READY: ready, RELEASE: release };
  let oldWrite;
  let clear;
  try {
    oldWrite = spawn(process.execPath, ['-e', writer], { env, stdio: 'ignore' });
    const writeDone = waitExit(oldWrite);
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fs.existsSync(ready), true, 'writer reached rename while holding the lock');
    clear = spawn(process.execPath, ['-e', clearer], { env, stdio: 'ignore' });
    const clearDone = waitExit(clear);
    await new Promise((resolve) => setTimeout(resolve, 50));
    fs.writeFileSync(release, '1');
    await Promise.all([writeDone, clearDone]);
    const disk = loadAllDraftFilesWithMeta(dir).shared;
    assert.equal(disk.deleted, true);
    assert.equal(saveDraftFile('shared', { text: 'same timestamp' }, dir, 200).skippedStale, true);
    assert.equal(clearDraftFile('shared', dir, 201).ok, true);
  } finally {
    if (!fs.existsSync(release)) fs.writeFileSync(release, '1');
    oldWrite?.kill();
    clear?.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file move refuses a destination created between the existence check and the atomic move', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-move-race-'));
  const source = path.join(dir, 'source.txt');
  const target = path.join(dir, 'target.txt');
  fs.writeFileSync(source, 'SOURCE');
  const original = fs.linkSync;
  try {
    fs.linkSync = (src, dst) => {
      if (dst === target) fs.writeFileSync(target, 'CONCURRENT');
      return original(src, dst);
    };
    assert.throws(() => moveOrRenameDiskFile(source, target, dir), /已存在/);
    assert.equal(fs.readFileSync(source, 'utf8'), 'SOURCE');
    assert.equal(fs.readFileSync(target, 'utf8'), 'CONCURRENT');
  } finally {
    fs.linkSync = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent person ID collisions remap explicit mentions in notes and their personal todos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-mention-remap-'));
  const db = openDatabase(path.join(dir, 'pmbook.db'));
  try {
    writeWorkspaceToDb(db, { projects: [], people: [{ id: 'U-ME', name: '我' }], notes: [], signals: [], mentionTodos: [] });
    const base = readWorkspaceFromDb(db);
    const unidentified = structuredClone(base);
    delete unidentified.workspaceUid;
    assert.throws(() => saveWorkspaceSafe(db, unidentified), /缺少工作区实例身份/);
    const first = structuredClone(base);
    first.people.push({ id: 'U-01', name: '其他人', short: '其' });
    first.signals.push({ id: 'SIG-001', projectId: '', raw: '已有信号', mentions: [], sourceHint: '', aiSuggestion: '', createdAt: '' });
    saveWorkspaceSafe(db, first, { baseRevision: base.revision, baseSnapshot: base });
    const second = structuredClone(base);
    second.people.push({ id: 'U-01', name: '张三', short: '张' });
    second.notes.push({ id: 'NOTE-001', title: '笔记', projectId: '', tags: [], contentHtml: '<p><span class="pm-mention" data-person-id="U-01">@张三(U-01)</span></p>', pinned: false, createdAt: '', updatedAt: '' });
    second.workItems.push({ id: 'WI-001', projectId: '', title: '请 @张三 核实', titleMentionText: '请 @张三(U-01) 核实', summary: '', activities: [], relatedProjectIds: [] });
    second.mentionTodos.push({ id: 'MTD-001', personId: 'U-01', projectId: '', sourceKind: 'note', sourceRefId: 'NOTE-001', text: '@张三(U-01)', status: 'pending', createdAt: '2026-12-08' });
    second.signals.push({ id: 'SIG-001', projectId: '', raw: '@张三(U-01) 复核', mentions: ['U-01'], sourceHint: '', aiSuggestion: '', createdAt: '' });
    second.mentionTodos.push({ id: 'MTD-002', personId: 'U-01', projectId: '', sourceKind: 'signal', sourceRefId: 'SIG-001', text: '@张三(U-01) 复核', status: 'pending', createdAt: '2026-12-08' });
    const result = saveWorkspaceSafe(db, second, { baseRevision: base.revision, baseSnapshot: base });
    const newId = result.idRemaps.people['U-01'];
    assert.ok(newId);
    const stored = readWorkspaceFromDb(db);
    assert.equal(stored.mentionTodos[0].personId, newId);
    assert.match(stored.mentionTodos[0].text, new RegExp(`\\(${newId}\\)`));
    assert.ok(stored.notes[0].contentHtml.includes(`data-person-id="${newId}"`));
    assert.ok(stored.notes[0].contentHtml.includes(`@张三(${newId})`));
    assert.equal(stored.workItems[0].titleMentionText, `请 @张三(${newId}) 核实`);
    const remappedSignal = stored.signals.find((signal) => signal.raw.includes('复核'));
    const remappedTodo = stored.mentionTodos.find((todo) => todo.sourceKind === 'signal');
    assert.notEqual(remappedSignal.id, 'SIG-001');
    assert.equal(remappedTodo.sourceRefId, remappedSignal.id);
    assert.equal(remappedTodo.personId, newId);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mention picker disambiguates identical names and milestone links survive SQLite and CLI round trips', { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-mentions-'));
  const { createServer } = await import('vite');
  const { createPinia, setActivePinia } = await import('pinia');
  const previous = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
  globalThis.document = { documentElement: { setAttribute() {} } };
  globalThis.window = { desktop: {}, localStorage: globalThis.localStorage };
  const server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
  try {
    const { mentionToken, splitMentionText, decodeMentionEditorText, encodeMentionEditorText, applyMentionEditorEdit } = await server.ssrLoadModule('/src/utils/mentions.ts');
    const { extractMentionedPersonIds } = await server.ssrLoadModule('/src/utils/v2Migration.ts');
    const { parseContractModuleRows } = await server.ssrLoadModule('/src/utils/hierarchyRollup.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    drafts.setActiveDraftNamespace('prod:old-generation', { legacyFallbackNamespace: null });
    drafts.saveFormDraft('item-progress:WI-001', { text: '旧草稿' });
    drafts.setActiveDraftNamespace('prod:new-generation', { legacyFallbackNamespace: null });
    assert.equal(drafts.loadFormDraft('item-progress:WI-001'), null);
    const people = [{ id: 'U-01', name: '张三', short: '张', dept: '一组' }, { id: 'U-02', name: '张三', short: '张', dept: '二组' }];
    const token = mentionToken(people[1]);
    assert.equal(token, '@张三(U-02)');
    assert.deepEqual(extractMentionedPersonIds(`${token} 请核实`, people), ['U-02']);
    assert.deepEqual(extractMentionedPersonIds('@旧名字(U-02) 请核实', people), ['U-02']);
    assert.deepEqual(extractMentionedPersonIds('@张三(U-02) 请核实', [people[0]]), []);
    assert.equal(splitMentionText(`${token} 请核实`, people).filter((part) => part.mentioned)[0].text, token);
    const editor = decodeMentionEditorText(`请 ${token} 核实`, people);
    assert.equal(editor.text, '请 @张三 核实');
    assert.equal(encodeMentionEditorText(editor), `请 ${token} 核实`);
    const prefixed = applyMentionEditorEdit(editor, `紧急${editor.text}`, { start: 0, end: 0, inputType: 'insertText' });
    assert.equal(encodeMentionEditorText(prefixed), `紧急请 ${token} 核实`);
    const changed = applyMentionEditorEdit(prefixed, prefixed.text.replace('张三', '张四'));
    assert.equal(encodeMentionEditorText(changed), '紧急请 @张四 核实');
    const repeated = decodeMentionEditorText(`${token}${token}`, people);
    const deleteFirst = applyMentionEditorEdit(repeated, '@张三', { start: 0, end: 3, inputType: 'deleteContentForward' });
    assert.equal(encodeMentionEditorText(deleteFirst), token);

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    const store = usePmBookStore();
    const project = await store.createProject({ name: '项目', code: 'PROJ', rootPath: '', skipInitialScan: true });
    const first = store.createPerson({ name: '张三', dept: '一组' });
    const second = store.createPerson({ name: '张三', dept: '二组' });
    const selectedToken = mentionToken(second);
    const namedTitle = store.createWorkItem({ title: `请 ${selectedToken} 核实标题`, projectId: project.id, openInInspector: false });
    assert.equal(namedTitle.title, '请 @张三 核实标题');
    assert.equal(namedTitle.titleMentionText, `请 ${selectedToken} 核实标题`);
    assert.deepEqual(namedTitle.participantIds, [second.id]);
    assert.deepEqual(extractMentionedPersonIds('@张三 核实', [first, second]), [], 'ambiguous plain names are not assigned');
    store.toggleWorkItemParticipant(namedTitle.id, first.id);
    store.updateWorkItem(namedTitle.id, { title: '已移除提及' });
    assert.deepEqual([...namedTitle.participantIds].sort(), [first.id, second.id].sort(), 'manual participants remain');
    store.updateWorkItem(namedTitle.id, { title: `请 ${selectedToken} 补充标题`, dueDate: '2027-01-19' });
    assert.equal(namedTitle.titleMentionText, `请 ${selectedToken} 补充标题`);
    store.addSignal(`请 ${selectedToken} 和 ${mentionToken(first)} 核实`, project.id, []);
    const signal = store.signals[0];
    const historical = { id: 'MTD-OLD', personId: second.id, projectId: project.id, sourceKind: 'signal', sourceRefId: signal.id,
      text: signal.raw, status: 'done', createdAt: '2026-12-01' };
    store.mentionTodos.push(historical);
    const fromSignal = store.convertSignalToWorkItem(signal.id);
    assert.equal(fromSignal.ownerId, 'U-ME');
    assert.deepEqual([...fromSignal.participantIds].sort(), [first.id, second.id].sort());
    assert.equal(historical.status, 'done');
    assert.equal(historical.targetItemId, fromSignal.id);
    assert.equal(historical.sourceKind, 'signal');
    store.addSignal(`再请 ${selectedToken} 处理`, project.id, []);
    assert.equal(store.appendSignalToExistingItem(store.signals[0].id, fromSignal.id), true);
    const note = store.createNote({ projectId: project.id, contentHtml: `<p>请 <span class="pm-mention" data-person-id="${second.id}">@张三</span> 核实</p>` });
    const noteItem = store.convertNoteTextToWorkItem(note.id, `请 ${selectedToken} 核实`, project.id);
    assert.deepEqual(noteItem.participantIds, [second.id]);
    store.createRisk({ projectId: project.id, title: '风险', mitigation: `${selectedToken} 核实数据`, linkedItemId: namedTitle.id });
    assert.ok(namedTitle.participantIds.includes(second.id));
    const wang = store.createPerson({ name: '王翔' });
    const zhang = store.createPerson({ name: '张勇' });
    const meeting = store.createMeeting({ projectId: project.id, title: '核实会议', notes: '请 @王翔 @张勇 核实数据，今天完成' });
    store.addMeetingCandidate(meeting.id, wang.id, '请 @王翔 核实数据');
    store.confirmMeetingCandidate(meeting.id, meeting.candidates[0].id);
    const meetingTask = store.workItems.find((item) => item.id === meeting.candidates[0].targetItemId);
    assert.deepEqual([...meetingTask.participantIds].sort(), [wang.id, zhang.id].sort());
    assert.equal(store.mentionTodos.filter((todo) => todo.meetingId === meeting.id).length, 0);
    const separateMeeting = store.createMeeting({ projectId: project.id, title: '分别核实', notes: '请 @王翔 核实数据，今天完成' });
    store.addMeetingCandidate(separateMeeting.id, wang.id, '请 @王翔 核实数据');
    store.confirmMeetingCandidate(separateMeeting.id, separateMeeting.candidates[0].id);
    assert.notEqual(separateMeeting.candidates[0].targetItemId, meetingTask.id);
    const contract = store.createContract({ projectId: project.id, name: '商城合同', totalAmount: 1 });
    const module = store.addContractModule(contract.id, { name: '商品标准化' });
    const milestone = store.createMilestone({ projectId: project.id, contractId: contract.id, contractModuleId: module.id, phase: '上线', title: '开始试运行', targetDate: '2027-03-01' });
    assert.equal(milestone.contractModuleId, module.id);
    const another = store.createContract({ projectId: project.id, name: '另一份合同', totalAmount: 1 });
    const header = ['模块编码', '模块名称', '上级模块编码', '合同范围', '说明'];
    store.importContractModuleDrafts(another.id, parseContractModuleRows([header, ['01', '商品管理', '', '合同内', ''], ['02', '订单管理', '', '合同内', '']]), 'replace');
    const goods = another.modules.find((entry) => entry.code === '01');
    const orders = another.modules.find((entry) => entry.code === '02');
    const goodsTask = store.createWorkItem({ title: '商品任务', projectId: project.id, contractId: another.id, contractModuleId: goods.id, openInInspector: false });
    const swap = store.importContractModuleDrafts(another.id, parseContractModuleRows([header, ['01', '订单及售后', '', '合同内', ''], ['02', '商品及价格', '', '合同内', '']]), 'replace');
    assert.equal(swap.ambiguous, true);
    assert.equal(goodsTask.contractModuleId, goods.id);
    const beforeMerge = JSON.stringify(another.modules);
    const mapped = store.importContractModuleDrafts(another.id, parseContractModuleRows([header, ['01', '订单及结算', '', '合同内', '']]), 'merge', { explicitIdMap: { 0: orders.id } });
    assert.equal(mapped.imported, 0);
    assert.equal(JSON.stringify(another.modules), beforeMerge);
    const dbPath = path.join(dir, 'pmbook.db');
    const db = openDatabase(dbPath);
    writeWorkspaceToDb(db, { projects: store.projects, contracts: store.contracts, milestones: store.milestones, people: store.people, workItems: store.workItems, mentionTodos: store.mentionTodos });
    assert.equal(readWorkspaceFromDb(db).milestones.find((ms) => ms.id === milestone.id).contractModuleId, module.id);
    db.close();
    execFileSync(process.execPath, [cliScript, 'items', 'update', '--data', dbPath, '--id', namedTitle.id, '--due', '2027-01-22', '--json'], { encoding: 'utf8' });
    const titleRoundTrip = openDatabase(dbPath);
    try {
      const roundTrip = readWorkspaceFromDb(titleRoundTrip);
      assert.equal(roundTrip.workItems.find((item) => item.id === namedTitle.id).titleMentionText, `请 ${selectedToken} 补充标题`);
      assert.deepEqual([...roundTrip.workItems.find((item) => item.id === namedTitle.id).participantIds].sort(), [first.id, second.id].sort());
    } finally { titleRoundTrip.close(); }
    const cliCreated = JSON.parse(execFileSync(process.execPath, [cliScript, 'items', 'create', '--data', dbPath, '--project', project.id, '--title', `CLI ${selectedToken} 核实`, '--json'], { encoding: 'utf8' })).item;
    assert.equal(cliCreated.title, 'CLI @张三 核实');
    assert.equal(cliCreated.titleMentionText, `CLI ${selectedToken} 核实`);
    execFileSync(process.execPath, [cliScript, 'items', 'update', '--data', dbPath, '--id', cliCreated.id, '--title', `CLI ${selectedToken} 补充`, '--json'], { encoding: 'utf8' });
    const cliTitleRoundTrip = openDatabase(dbPath);
    try {
      const roundTrip = readWorkspaceFromDb(cliTitleRoundTrip);
      assert.equal(roundTrip.workItems.find((item) => item.id === cliCreated.id).title, 'CLI @张三 补充');
      assert.deepEqual(roundTrip.workItems.find((item) => item.id === cliCreated.id).participantIds, [second.id]);
    } finally { cliTitleRoundTrip.close(); }
    const out = JSON.parse(execFileSync(process.execPath, [cliScript, 'milestones', 'create', '--data', dbPath, '--project', project.id, '--contract', contract.id, '--module', module.id, '--title', '上线', '--date', '2027-04-01', '--json'], { encoding: 'utf8' }));
    assert.equal(out.milestone.contractModuleId, module.id);
    const cliNote = JSON.parse(execFileSync(process.execPath, [cliScript, 'notes', 'create', '--data', dbPath, '--project', project.id, '--title', 'CLI 笔记', '--content', `${selectedToken} 确认`, '--json'], { encoding: 'utf8' })).note;
    const cliRisk = JSON.parse(execFileSync(process.execPath, [cliScript, 'risks', 'create', '--data', dbPath, '--project', project.id, '--title', 'CLI 风险', '--mitigation', `${selectedToken} 处理`, '--json'], { encoding: 'utf8' })).risk;
    const verifyCli = openDatabase(dbPath);
    try {
      const saved = readWorkspaceFromDb(verifyCli);
      assert.ok(saved.notes.some((entry) => entry.id === cliNote.id && entry.contentHtml.includes(second.id)));
      assert.ok(saved.risks.some((entry) => entry.id === cliRisk.id && entry.mitigation.includes(second.id)));
      assert.equal(saved.mentionTodos.length, 1, 'only historical todo remains');
    } finally { verifyCli.close(); }
    execFileSync(process.execPath, [cliScript, 'risks', 'update', '--data', dbPath, '--id', cliRisk.id, '--mitigation', '已改为其他措施', '--json'], { encoding: 'utf8' });
    const verifyRemoved = openDatabase(dbPath);
    try { assert.equal(readWorkspaceFromDb(verifyRemoved).mentionTodos.length, 1); }
    finally { verifyRemoved.close(); }
    store.deleteContractModule(contract.id, module.id);
    assert.equal(milestone.contractModuleId, '');
    await store.flushPendingPersistence();

    const projectWithFiles = await store.createProject({ name: '文件项目', code: 'FILES', rootPath: dir, skipInitialScan: true });
    const oldPath = path.join(dir, 'old.txt');
    fs.writeFileSync(oldPath, 'important');
    store.files.push({ id: 'F-900', projectId: projectWithFiles.id, folder: '', relativePath: 'old.txt', name: 'old.txt', size: '9 B', updatedAt: '2026-12-08', ext: 'txt', status: 'ok', acceptanceCode: '', linkedItems: [], absolutePath: oldPath });
    store.createWorkItem({ title: '使文件索引待保存', projectId: projectWithFiles.id, openInInspector: false });
    await store.flushPendingPersistence();
    let releaseMove;
    let signalMove;
    const moveEntered = new Promise((resolve) => { signalMove = resolve; });
    globalThis.window.desktop.moveDiskFile = async (source, target, rootPath) => {
      signalMove();
      await new Promise((resolve) => { releaseMove = resolve; });
      return moveOrRenameDiskFile(source, target, rootPath);
    };
    const moving = store.moveOrRenameFile('F-900', '', 'renamed.txt');
    await moveEntered;
    const switching = store.enterSampleWorkspace();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(store.isSampleMode, false, 'workspace switch waits for in-flight physical move');
    releaseMove();
    assert.equal(await moving, true);
    await switching;
    const oldWorkspace = JSON.parse(storage.get('pmbook_prod_v2_workspace'));
    assert.equal(oldWorkspace.files.find((file) => file.id === 'F-900').absolutePath, path.join(dir, 'renamed.txt'));
    assert.equal(fs.readFileSync(path.join(dir, 'renamed.txt'), 'utf8'), 'important');
  } finally {
    await server.close();
    Object.assign(globalThis, previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent workspace saves merge added participants and honor a base participant removal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-participants-merge-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const first = openDatabase(dbPath);
  let second;
  try {
    writeWorkspaceToDb(first, {
      projects: [], people: [{ id: 'U-00', name: '旧参与人' }, { id: 'U-01', name: '甲' }, { id: 'U-02', name: '乙' }],
      workItems: [{ id: 'WI-001', projectId: '', status: '进行中', title: '协作任务', ownerId: 'U-ME', participantIds: ['U-00'] }],
    });
    second = openDatabase(dbPath);
    const base = readWorkspaceFromDb(first);
    const desktop = structuredClone(base);
    const cli = structuredClone(base);
    desktop.workItems[0].participantIds = ['U-01'];
    cli.workItems[0].participantIds = ['U-00', 'U-02'];
    saveWorkspaceSafe(second, cli, { baseRevision: base.revision, baseSnapshot: base });
    const merged = saveWorkspaceSafe(first, desktop, { baseRevision: base.revision, baseSnapshot: base });
    assert.equal(merged.merged, true);
    assert.deepEqual([...readWorkspaceFromDb(first).workItems[0].participantIds].sort(), ['U-01', 'U-02']);
  } finally {
    second?.close();
    first.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy mentions backfill once through the identity-checked SQLite save and preserve manual removals', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-legacy-mentions-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const db = openDatabase(dbPath);
  const previous = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
  globalThis.document = { documentElement: { setAttribute() {} } };
  const { createServer } = await import('vite');
  const { createPinia, setActivePinia } = await import('pinia');
  let server;
  try {
    writeWorkspaceToDb(db, {
      projects: [], people: [{ id: 'U-ME', name: '我' }, { id: 'U-01', name: '张三' }, { id: 'U-02', name: '张三' }, { id: 'U-03', name: '李四' }],
      workItems: [
        { id: 'WI-001', projectId: '', type: '任务', status: '进行中', title: '请 @张三(U-02) 校对', ownerId: 'U-ME', participantIds: [], summary: '', activities: [{ text: '推进', mentions: ['U-03'] }], actions: [], sources: [], fileIds: [] },
        { id: 'WI-002', projectId: '', type: '任务', status: '进行中', title: '请 @张三 复核', ownerId: 'U-ME', participantIds: [], summary: '', activities: [], actions: [], sources: [], fileIds: [] },
      ],
      mentionTodos: [
        { id: 'MTD-001', personId: 'U-01', projectId: '', sourceKind: 'meeting', sourceRefId: 'old', targetItemId: 'WI-001', text: '已处理', status: 'done', createdAt: '2026-12-01' },
        { id: 'MTD-002', personId: 'U-03', projectId: '', sourceKind: 'meeting', sourceRefId: 'unknown', text: '尚未关联任务', status: 'pending', createdAt: '2026-12-01' },
      ],
    });
    globalThis.window = { localStorage: globalThis.localStorage, desktop: {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
      saveWorkspace: async (payload, options) => ({ ok: true, ...saveWorkspaceSafe(db, payload, options) }),
    } };
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    const store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    assert.equal(await store.flushPendingPersistence(), true);
    let saved = readWorkspaceFromDb(db);
    assert.deepEqual([...saved.workItems.find((item) => item.id === 'WI-001').participantIds].sort(), ['U-01', 'U-02', 'U-03']);
    assert.deepEqual(saved.workItems.find((item) => item.id === 'WI-002').participantIds, []);
    assert.equal(saved.workItems.find((item) => item.id === 'WI-001').ownerId, 'U-ME');
    assert.equal(saved.mentionTodos.find((todo) => todo.id === 'MTD-001').status, 'done');
    assert.equal(saved.mentionTodos.length, 2);
    store.toggleWorkItemParticipant('WI-001', 'U-01');
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(await store.hydrate(), true);
    assert.equal(await store.flushPendingPersistence(), true);
    saved = readWorkspaceFromDb(db);
    assert.deepEqual([...saved.workItems.find((item) => item.id === 'WI-001').participantIds].sort(), ['U-02', 'U-03']);
    assert.equal(saved.mentionTodos.find((todo) => todo.id === 'MTD-001').status, 'done');
  } finally {
    if (server) await server.close();
    db.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.localStorage = previous.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
