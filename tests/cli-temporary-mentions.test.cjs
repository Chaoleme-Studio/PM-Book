const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb } = require('../build/dist-electron/db.js');

test('CLI commits temporary mentions with their sources and rolls back on errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-temporary-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const initial = {
    projects: [], contracts: [], workItems: [], meetings: [], worklogs: [], files: [], notes: [], risks: [], reportSnapshots: [],
    people: [
      { id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] },
      { id: 'U-01', name: '李明', short: '李', title: '', dept: '一组', capacityHours: 40, tags: [] },
      { id: 'U-02', name: '同名', short: '同', title: '', dept: '二组', capacityHours: 40, tags: [] },
      { id: 'U-03', name: '同名', short: '同', title: '', dept: '三组', capacityHours: 40, tags: [] },
    ],
    theme: 'light', tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '首页', color: '#000' }], activeTabId: 'T-1',
  };
  let db = openDatabase(dbPath);
  writeWorkspaceToDb(db, initial);
  db.close();
  const run = (...args) => spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', ...args, '--data', dbPath, '--json'], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const read = () => {
    const connection = openDatabase(dbPath);
    try { return readWorkspaceFromDb(connection); } finally { connection.close(); }
  };
  try {
    const created = ok('items', 'create', '--title', '联系 mail@example.com', '--summary', '请 @访客甲 核对，@访客甲 发送；邮件 张三@example.com。').item;
    let state = read();
    const visitorA = state.people.filter((person) => person.name === '访客甲');
    assert.equal(visitorA.length, 1, 'same command reuses the temporary identity');
    assert.equal(visitorA[0].temporary, true);
    assert.deepEqual(created.participantIds, [visitorA[0].id]);
    assert.equal((created.summary.match(new RegExp(visitorA[0].id, 'g')) || []).length, 2);
    assert.equal(state.people.filter((person) => person.temporary).length, 1, 'email addresses are not mentions');
    ok('items', 'progress', '--id', created.id, '--text', '请 @访客乙 跟进');
    const worklog = ok('worklogs', 'add', '--item', created.id, '--note', '请 @访客丙 完成', '--hours', '2').worklog;
    ok('worklogs', 'update', '--id', worklog.id, '--note', '请 @访客丁 复核');
    const meeting = ok('meetings', 'create', '--title', '交流会', '--note', '请 @访客戊 核对').meeting;
    const note = ok('notes', 'create', '--title', '笔记', '--content', '请 @访客己 核对').note;
    ok('risks', 'create', '--title', '风险', '--item', created.id, '--mitigation', '请 @访客庚 协助');
    const contentFile = path.join(dir, 'report.txt');
    fs.writeFileSync(contentFile, '请 @访客辛 核对');
    const report = ok('reports', 'create', '--title', '汇报', '--content-file', contentFile).report;
    state = read();
    const item = state.workItems.find((entry) => entry.id === created.id);
    for (const name of ['访客乙', '访客丙', '访客丁', '访客庚']) {
      const person = state.people.find((entry) => entry.name === name);
      assert.ok(person?.temporary && item.participantIds.includes(person.id), `${name} should participate in the same item`);
    }
    const meetingPerson = state.people.find((entry) => entry.name === '访客戊');
    const notePerson = state.people.find((entry) => entry.name === '访客己');
    const reportPerson = state.people.find((entry) => entry.name === '访客辛');
    assert.match(meeting.notesHtml[0], new RegExp(meetingPerson.id));
    assert.match(note.contentHtml, new RegExp(`data-person-id="${notePerson.id}"`));
    assert.match(report.contentHtml, new RegExp(`data-person-id="${reportPerson.id}"`));
    assert.equal('mentionTodos' in state, false);
    assert.ok(!ok('people', 'list', '--all').some((person) => person.temporary));

    const known = ok('items', 'create', '--title', '已知成员', '--summary', '请 @李明 完成').item;
    assert.ok(known.participantIds.includes('U-01'));
    const explicit = ok('items', 'create', '--title', '明确同名', '--summary', '请 @同名(U-02) 完成').item;
    assert.deepEqual(explicit.participantIds, ['U-02']);
    const byDepartment = ok('items', 'create', '--title', '按部门选择', '--summary', '请 @同名(三组) 完成').item;
    assert.deepEqual(byDepartment.participantIds, ['U-03']);
    const prefix = ok('items', 'create', '--title', '非完整提及', '--summary', '请 @李明后续工作').item;
    assert.ok(!prefix.participantIds.includes('U-01'));
    assert.ok(!read().people.some((person) => person.name === '李明后续工作'));

    const before = read();
    const ambiguous = run('items', 'create', '--title', '无效示例', '--summary', '请 @不应落库 @同名 处理');
    assert.notEqual(ambiguous.status, 0);
    assert.match(ambiguous.stderr, /匹配多位人员/);
    assert.match(ambiguous.stderr, /部门或岗位/);
    assert.doesNotMatch(ambiguous.stderr, /U-0[23]/);
    const invalid = run('items', 'progress', '--id', 'WI-MISSING', '--text', '请 @回滚访客 处理');
    assert.notEqual(invalid.status, 0);
    const sabotage = openDatabase(dbPath);
    sabotage.exec("CREATE TRIGGER reject_example BEFORE INSERT ON work_items BEGIN SELECT RAISE(ABORT, 'simulated item failure'); END");
    sabotage.close();
    const midTransaction = run('items', 'create', '--title', '写入故障', '--summary', '请 @事务回滚 处理');
    assert.notEqual(midTransaction.status, 0);
    const cleanup = openDatabase(dbPath);
    cleanup.exec('DROP TRIGGER reject_example');
    cleanup.close();
    const after = read();
    assert.equal(after.revision, before.revision);
    assert.equal(after.people.length, before.people.length);
    assert.ok(!after.people.some((person) => ['不应落库', '回滚访客', '事务回滚'].includes(person.name)));

    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    const prior = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
    const storage = new Map();
    globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
    globalThis.document = { documentElement: { setAttribute() {} } };
    globalThis.window = { desktop: {}, localStorage: globalThis.localStorage };
    let server;
    let store;
    try {
      server = await createServer({ optimizeDeps: { noDiscovery: true, include: [] }, configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
      const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
      setActivePinia(createPinia());
      store = usePmBookStore();
      store.$patch(after);
      const loadedMeeting = store.meetings.find((entry) => entry.id === meeting.id);
      store.addMeetingCandidate(loadedMeeting.id, 'U-ME', `请 @访客戊(${meetingPerson.id}) 核对`);
      store.confirmMeetingCandidate(loadedMeeting.id, loadedMeeting.candidates[0].id);
      assert.ok(store.workItems.find((entry) => entry.id === loadedMeeting.candidates[0].targetItemId).participantIds.includes(meetingPerson.id));
      const fromNote = store.convertNoteTextToWorkItem(note.id, `请 @访客己(${notePerson.id}) 核对`);
      assert.ok(fromNote.participantIds.includes(notePerson.id));
    } finally {
      if (store) await store.flushPendingPersistence();
      if (server) await server.close();
      globalThis.window = prior.window;
      globalThis.document = prior.document;
      globalThis.localStorage = prior.localStorage;
    }
  } finally {
    // Vite may finish a cache write just after its server closes.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
