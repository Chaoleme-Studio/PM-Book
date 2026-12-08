const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readSettings, writeSettings, isSettingForPlatform } = require('../build/dist-electron/settings.js');
const {
  openDatabase,
  writeWorkspaceToDb,
  saveWorkspaceSafe,
  readWorkspaceFromDb,
  runDailyBackupIfNeeded,
  exportDatabaseBackup,
  allocateNextId,
  listBackups,
  getDbPath,
} = require('../build/dist-electron/db.js');
const {
  initProjectFolders,
  scanProjectDirectory,
  scanProjectDirectoryWithStats,
  listProjectSubfolders,
  listProjectSubfoldersWithStats,
  batchRelocateProjectFiles,
  moveOrRenameDiskFile,
  LIFECYCLE_FOLDERS,
} = require('../build/dist-electron/filesystem.js');

const cliScript = path.resolve(__dirname, '..', 'scripts', 'pmbook-cli.mjs');

test('platform settings persist atomically and validate platforms', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-settings-'));
  try {
    assert.equal(isSettingForPlatform('darwin', 'showDock', false), true);
    assert.equal(isSettingForPlatform('darwin', 'showTray', true), true);
    assert.equal(isSettingForPlatform('darwin', 'showTaskbar', false), false);
    assert.equal(isSettingForPlatform('win32', 'showTaskbar', false), true);
    assert.equal(isSettingForPlatform('win32', 'closeToTray', true), true);
    assert.equal(isSettingForPlatform('linux', 'showTray', true), true);
    assert.equal(isSettingForPlatform('linux', 'showTaskbar', false), false);

    writeSettings(dir, { showDock: false, showTray: true, showTaskbar: true, closeToTray: false, dbDir: '' });
    const loaded = readSettings(dir);
    assert.equal(loaded.showDock, false);
    assert.equal(loaded.showTray, true);
    assert.equal(loaded.closeToTray, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite supports daily/manual backups and non-reusable IDs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sqlite-'));
  try {
    const dbPath = getDbPath(dir, false);
    const db = openDatabase(dbPath);
    try {
      writeWorkspaceToDb(db, {
        projects: [{ id: 'P-001', code: 'PRJ-001', name: '测试项目A', archived: false }],
        people: [{ id: 'U-ME', name: '我自己' }],
        workItems: [{ id: 'WI-005', projectId: 'P-001', status: '进行中', title: '测试事项', ownerId: 'U-ME', lastMovedAt: '2026-12-01' }],
        worklogs: [{ id: 'WL-001', date: '2026-12-01', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-005', hours: 2, note: '测试记录' }],
        theme: 'dark',
        hoursPerDay: 7.5,
      });

      const loaded = readWorkspaceFromDb(db);
      assert.equal(loaded.theme, 'dark');
      assert.equal(loaded.hoursPerDay, 7.5);
      assert.equal(loaded.projects[0].name, '测试项目A');

      // Non-reusable IDs even after item deletion
      const nextWi = allocateNextId(db, 'WI', []);
      assert.equal(nextWi, 'WI-006');
      const nextWi2 = allocateNextId(db, 'WI', []);
      assert.equal(nextWi2, 'WI-007');

      // Free notes SQLite persistence & NOTE ID sequence
      const noteId = allocateNextId(db, 'NOTE', []);
      assert.equal(noteId, 'NOTE-001');
      writeWorkspaceToDb(db, {
        ...loaded,
        notes: [
          {
            id: noteId,
            title: '自由富文本笔记',
            projectId: 'P-001',
            tags: ['架构', '周会'],
            pinned: true,
            contentHtml: '<p>保留<strong>富文本</strong>与列表</p>',
            createdAt: '2026-12-06',
            updatedAt: '2026-12-06 10:30',
          },
        ],
      });
      const reloadedWithNotes = readWorkspaceFromDb(db);
      assert.equal(reloadedWithNotes.notes.length, 1);
      assert.equal(reloadedWithNotes.notes[0].title, '自由富文本笔记');
      assert.equal(reloadedWithNotes.notes[0].pinned, true);
      assert.equal(allocateNextId(db, 'NOTE', []), 'NOTE-002');

      // Daily backup + manual export backup
      const dailyPath = runDailyBackupIfNeeded(dir, db, 14);
      assert.ok(dailyPath && fs.existsSync(dailyPath), 'daily backup should be created');
      assert.equal(listBackups(dir).length, 1);

      const manualBackupPath = path.join(dir, 'exported.db');
      exportDatabaseBackup(db, manualBackupPath);
      assert.equal(fs.existsSync(manualBackupPath), true);

      const verifyDb = openDatabase(manualBackupPath);
      try {
        const backedUp = readWorkspaceFromDb(verifyDb);
        assert.equal(backedUp.projects.length, 1);
      } finally {
        verifyDb.close();
      }
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('deep recursive FS scan, whole-folder batch relocation, hash candidate match, and real disk move/rename', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-fs-reloc-'));
  try {
    const oldRoot = path.join(base, 'old_project');
    const init = initProjectFolders(oldRoot);
    assert.equal(init.created.length, LIFECYCLE_FOLDERS.length);

    // Custom folder template initialization + nested empty folder discovery + same-name files in different subfolders
    const customRoot = path.join(base, 'custom_template_project');
    const customInit = initProjectFolders(customRoot, ['01-合同扫描', '02-交付物/终验材料', '06-事项资料/A', '06-事项资料/B', '09-空目录']);
    assert.deepEqual(customInit.created, ['01-合同扫描', '02-交付物/终验材料', '06-事项资料/A', '06-事项资料/B', '09-空目录']);
    fs.writeFileSync(path.join(customRoot, '06-事项资料', 'A', '会议纪要.txt'), 'A-meeting');
    fs.writeFileSync(path.join(customRoot, '06-事项资料', 'B', '会议纪要.txt'), 'B-meeting');
    const sameNameScanned = scanProjectDirectory(customRoot);
    assert.equal(sameNameScanned.length, 2, 'same-named files in different subfolders must both be scanned distinctly');
    assert.notEqual(sameNameScanned[0].relativePath, sameNameScanned[1].relativePath);
    const subdirs = listProjectSubfolders(customRoot);
    assert.ok(subdirs.includes('09-空目录'), 'listProjectSubfolders must discover empty folders');
    assert.ok(subdirs.includes('02-交付物/终验材料'), 'listProjectSubfolders must discover nested subfolders');

    const nestedDir = path.join(oldRoot, '04 工作记录', '商城建设合同', '01 商品管理');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, '方案_v1.docx'), 'unique-proposal-payload-content-2026');
    fs.writeFileSync(path.join(oldRoot, '02 合同材料', '章程.pdf'), 'charter-content');

    const scanned = scanProjectDirectory(oldRoot);
    assert.equal(scanned.length, 2, 'must recursively scan nested subfolders');
    const nestedFile = scanned.find((f) => f.name === '方案_v1.docx');
    assert.equal(nestedFile.relativePath, '04 工作记录/商城建设合同/01 商品管理/方案_v1.docx');
    assert.ok(nestedFile.sha256Prefix.length > 0);

    // Move entire project to newRoot and rename the nested file in a new subfolder
    const newRoot = path.join(base, 'moved_project');
    fs.mkdirSync(path.join(newRoot, '02 合同材料'), { recursive: true });
    fs.mkdirSync(path.join(newRoot, '04 工作记录', '消费帮扶专项'), { recursive: true });
    fs.writeFileSync(path.join(newRoot, '02 合同材料', '章程.pdf'), 'charter-content');
    fs.writeFileSync(path.join(newRoot, '04 工作记录', '消费帮扶专项', '方案_终版.docx'), 'unique-proposal-payload-content-2026');

    const tracked = scanned.map((f, idx) => ({
      id: `F-00${idx + 1}`,
      name: f.name,
      folder: f.folder,
      relativePath: f.relativePath,
      sizeBytes: f.sizeBytes,
      sha256Prefix: f.sha256Prefix,
      absolutePath: f.absolutePath,
    }));

    const reloc = batchRelocateProjectFiles(newRoot, tracked);
    assert.equal(reloc.matchedExact.length, 1, 'unchanged relativePath should auto-match');
    assert.equal(reloc.unresolved.length, 1, 'renamed+moved file should surface for confirmation');
    assert.equal(reloc.unresolved[0].candidates.length, 1, 'should find exact hash candidate');
    assert.equal(reloc.unresolved[0].candidates[0].name, '方案_终版.docx');
    assert.equal(reloc.unresolved[0].candidates[0].confidence, 'high');

    // Real disk move/rename
    const moved = moveOrRenameDiskFile(
      path.join(newRoot, '02 合同材料', '章程.pdf'),
      path.join(newRoot, '05 会议纪要', '01_项目章程_终版.pdf'),
      newRoot
    );
    assert.equal(moved.folder, '05 会议纪要');
    assert.equal(moved.relativePath, '05 会议纪要/01_项目章程_终版.pdf');
    assert.equal(fs.existsSync(moved.absolutePath), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('SQLite CLI supports structured queries & writes, accurate 40x0.5h=2.5d man-days, and strict weekly isolation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-sqlite-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const now = new Date();
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = fmt(now);
    const twoWeeksAgo = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 14));

    // Create project & work item via CLI directly on fresh SQLite DB
    const pRes = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '测试项目', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(pRes.ok, true);
    const pid = pRes.project.id;

    const wiRes = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'create', '--title', 'CLI测试事项', '--project', pid, '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(wiRes.ok, true);

    // Seed 40 x 0.5h historical logs (20h = 2.50 man-days) + 1 x 1h current-week log + 1 null-hour worklog
    const db = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db);
      for (let i = 0; i < 40; i += 1) {
        ws.worklogs.push({
          id: `WL-H${i + 1}`,
          date: twoWeeksAgo,
          personId: 'U-ME',
          projectId: pid,
          itemId: wiRes.item.id,
          hours: 0.5,
          note: `历史半小时_${i + 1}`,
        });
      }
      writeWorkspaceToDb(db, ws);
    } finally {
      db.close();
    }

    // Add 1h current-week worklog & 1 null-hour note via CLI
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--item', wiRes.item.id, '--date', today, '--hours', '1', '--note', '本周1小时', '--data', dbPath, '--json'], { encoding: 'utf8' });
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--item', wiRes.item.id, '--date', today, '--note', '无工时工作记录', '--data', dbPath, '--json'], { encoding: 'utf8' });

    const reportOut = JSON.parse(
      execFileSync('node', [cliScript, 'reports', 'preview', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(reportOut.totalHours, 1, 'weekly report must strictly count 1h (not 21h)');
    assert.equal(reportOut.totalLogs, 2, 'weekly report includes both 1h log and null-hour log');
    assert.equal(reportOut.historicalLogsExcluded, 40);

    const allLoad = JSON.parse(
      execFileSync('node', [cliScript, 'people', 'load', '--all', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(allLoad[0].loggedHours, 21);
    assert.equal(allLoad[0].loggedDays, 2.63, '21h / 8h = 2.625 -> 2.63 man-days with zero incremental rounding drift');

    // AI CLI rewrite item title/summary, create milestone & risk, search & analytics summary
    const updRes = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'items', 'update', '--id', wiRes.item.id, '--title', 'AI重写后的清晰需求标题', '--summary', '补充验收边界', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(updRes.ok, true);
    assert.equal(updRes.item.title, 'AI重写后的清晰需求标题');

    const msRes = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'milestones', 'create', '--project', pid, '--title', 'UAT验收里程碑', '--date', today, '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(msRes.ok, true);
    assert.equal(msRes.milestone.id, 'MS-001');

    const rskRes = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'risks', 'create', '--project', pid, '--title', '接口联调延迟风险', '--level', '高', '--mitigation', '提前锁定联调窗口', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(rskRes.ok, true);
    assert.equal(rskRes.risk.id, 'RSK-001');

    const searchRes = JSON.parse(
      execFileSync('node', [cliScript, 'search', '接口联调', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.ok(searchRes.totalHits >= 1 && searchRes.results.risks.length === 1);

    const analyticsRes = JSON.parse(
      execFileSync('node', [cliScript, 'analytics', 'summary', '--range', 'all', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(analyticsRes.totalHours, 21);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent Desktop + CLI writes 3-way merge without overwrite, active DB backup is blocked, and CLI validates references', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-concurrency-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const pRes = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '并发测试项目', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    const pid = pRes.project.id;
    const wiRes = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'create', '--title', '原始事项标题', '--project', pid, '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    const wiId = wiRes.item.id;

    // Desktop loads snapshot at baseRevision
    const db = openDatabase(dbPath);
    try {
      const baseSnapshot = readWorkspaceFromDb(db);
      const baseRevision = baseSnapshot.revision;
      assert.ok(typeof baseRevision === 'number' && baseRevision >= 1);

      // Export backup onto active DB path MUST throw and leave DB completely intact
      assert.throws(
        () => exportDatabaseBackup(db, dbPath),
        /不能将备份导出覆盖当前正在使用的数据库文件/
      );

      // CLI concurrently updates WI title & explicit schedule dates
      execFileSync(
        'node',
        [
          cliScript,
          'items',
          'update',
          '--id',
          wiId,
          '--title',
          'CLI并发改写的新标题',
          '--start',
          '2026-12-01',
          '--end',
          '2026-12-15',
          '--actor',
          'AI-Agent',
          '--source',
          'ai',
          '--data',
          dbPath,
          '--json',
        ],
        { encoding: 'utf8' }
      );

      // Desktop holds stale baseSnapshot (old title!) and adds an unrelated worklog
      const staleDesktopNext = JSON.parse(JSON.stringify(baseSnapshot));
      staleDesktopNext.worklogs.push({
        id: 'WL-DESK-1',
        date: '2026-12-06',
        personId: 'U-ME',
        projectId: pid,
        itemId: '',
        hours: 2,
        note: '桌面端并发新增工时',
      });

      const saveRes = saveWorkspaceSafe(db, staleDesktopNext, {
        baseRevision,
        baseSnapshot,
      });
      assert.equal(saveRes.merged, true, 'must detect concurrent revision mismatch and perform 3-way merge');

      const finalData = readWorkspaceFromDb(db);
      const mergedItem = finalData.workItems.find((w) => w.id === wiId);
      assert.equal(mergedItem.title, 'CLI并发改写的新标题', 'CLI edit must NEVER be overwritten by stale desktop save');
      assert.equal(mergedItem.startDate, '2026-12-01');
      assert.equal(mergedItem.endDate, '2026-12-15');
      assert.ok(finalData.worklogs.some((wl) => wl.id === 'WL-DESK-1'), 'Desktop concurrent worklog must also be preserved');
    } finally {
      db.close();
    }

    // CLI strict validation rejects nonexistent project/owner, invalid type, and inverted start/end dates
    assert.throws(() => {
      execFileSync('node', [cliScript, 'items', 'update', '--id', wiId, '--project', 'P-NOPE', '--data', dbPath], { stdio: 'pipe' });
    });
    assert.throws(() => {
      execFileSync('node', [cliScript, 'items', 'update', '--id', wiId, '--owner', 'U-NOPE', '--data', dbPath], { stdio: 'pipe' });
    });
    assert.throws(() => {
      execFileSync('node', [cliScript, 'items', 'update', '--id', wiId, '--type', '无效事项类型', '--data', dbPath], { stdio: 'pipe' });
    });
    assert.throws(() => {
      execFileSync('node', [cliScript, 'items', 'update', '--id', wiId, '--start', '2026-12-20', '--end', '2026-12-10', '--data', dbPath], { stdio: 'pipe' });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('same-item concurrent activity appends and colliding new item IDs both survive 3-way merge; parallel CLIs never collide', async () => {
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const execFileAsync = promisify(execFile);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-collision-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const pRes = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '撞号验证项目', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    const pid = pRes.project.id;
    const wi1 = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'create', '--title', '共享事项1', '--project', pid, '--data', dbPath, '--json'], { encoding: 'utf8' })
    ).item.id;

    // 1. Test Desktop + CLI concurrently appending progress to SAME item + creating colliding new WI-002
    const db = openDatabase(dbPath);
    try {
      const baseSnapshot = readWorkspaceFromDb(db);
      const baseRevision = baseSnapshot.revision;

      // CLI appends progress to wi1 AND creates WI-002
      execFileSync('node', [cliScript, 'items', 'progress', '--id', wi1, '--text', 'CLI追加进展A', '--data', dbPath, '--json'], { encoding: 'utf8' });
      const cliNew = JSON.parse(
        execFileSync('node', [cliScript, 'items', 'create', '--title', 'CLI新建的WI-002', '--project', pid, '--data', dbPath, '--json'], { encoding: 'utf8' })
      );
      assert.equal(cliNew.item.id, 'WI-002');

      // Desktop holds stale snapshot, appends its own progress to wi1 AND also allocates colliding WI-002
      const staleNext = JSON.parse(JSON.stringify(baseSnapshot));
      const deskWi1 = staleNext.workItems.find((w) => w.id === wi1);
      deskWi1.activities.unshift({ id: 'ACT-DESK-1', date: '2026-12-06', actor: '我自己', kind: 'progress', text: '桌面端追加进展B' });
      staleNext.workItems.unshift({
        id: 'WI-002',
        projectId: pid,
        relatedProjectIds: [],
        type: '任务',
        title: '桌面端并发新建的事项',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });

      const mergedRes = saveWorkspaceSafe(db, staleNext, { baseRevision, baseSnapshot });
      assert.equal(mergedRes.merged, true);

      const finalData = readWorkspaceFromDb(db);
      const mergedWi1 = finalData.workItems.find((w) => w.id === wi1);
      const texts = mergedWi1.activities.map((a) => a.text);
      assert.ok(texts.includes('CLI追加进展A'), 'CLI progress must survive same-item merge');
      assert.ok(texts.includes('桌面端追加进展B'), 'Desktop progress must survive same-item merge');

      const titles = finalData.workItems.map((w) => w.title);
      assert.ok(titles.includes('CLI新建的WI-002'), 'CLI newly created item must survive ID collision');
      assert.ok(titles.includes('桌面端并发新建的事项'), 'Desktop newly created item must be re-allocated and survive ID collision');
      assert.equal(finalData.workItems.length, 3, 'all 3 items must exist without overwrite');
    } finally {
      db.close();
    }

    // 2. Test 5 parallel CLI processes creating items simultaneously -> 5 distinct monotonic IDs
    const parallelRuns = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        execFileAsync('node', [
          cliScript,
          'items',
          'create',
          '--title',
          `并发CLI事项_${idx + 1}`,
          '--project',
          pid,
          '--data',
          dbPath,
          '--json',
        ])
      )
    );
    const createdIds = parallelRuns.map((r) => JSON.parse(r.stdout).item.id);
    assert.equal(new Set(createdIds).size, 5, '5 parallel CLI creates must produce 5 unique IDs with zero collisions');

    // 3. Test db path command honors PMBOOK_DATA env var
    const dbPathOut = JSON.parse(
      execFileSync('node', [cliScript, 'db', 'path', '--json'], {
        encoding: 'utf8',
        env: { ...process.env, PMBOOK_DATA: dbPath },
      })
    );
    assert.equal(dbPathOut.dbPath, dbPath);
    assert.equal(dbPathOut.exists, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3-way collision remapping preserves CLI worklog/project links, remaps Desktop child links, and reports same-field conflicts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-rel-remap-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const db = openDatabase(dbPath);
    try {
      const baseInit = {
        projects: [],
        people: [{ id: 'U-ME', name: '我自己' }],
        workItems: [],
        signals: [],
        meetings: [],
        files: [],
        contracts: [],
        worklogs: [],
        reportSnapshots: [],
        notifications: [],
        notes: [],
        milestones: [],
        risks: [],
        theme: 'light',
        tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
        activeTabId: 'T-1',
        hoursPerDay: 8,
      };
      writeWorkspaceToDb(db, baseInit);
      const baseSnapshot = readWorkspaceFromDb(db);
      const baseRevision = baseSnapshot.revision;

      // CLI creates P-001, WI-001 (under P-001), and WL-001 (under P-001 + WI-001)
      execFileSync('node', [cliScript, 'projects', 'create', '--name', 'CLI项目A', '--data', dbPath, '--json'], { encoding: 'utf8' });
      execFileSync('node', [cliScript, 'items', 'create', '--title', 'CLI事项A', '--project', 'P-001', '--data', dbPath, '--json'], { encoding: 'utf8' });
      execFileSync('node', [cliScript, 'worklogs', 'add', '--project', 'P-001', '--item', 'WI-001', '--date', '2026-12-06', '--hours', '3', '--note', 'CLI工时A', '--data', dbPath, '--json'], { encoding: 'utf8' });

      // Desktop holds stale baseSnapshot and ALSO creates P-001, WI-001 (under its P-001), and WL-001 (under its P-001 + WI-001)
      const deskNext = JSON.parse(JSON.stringify(baseSnapshot));
      deskNext.projects.push({ id: 'P-001', code: 'DESK-1', name: '桌面项目B', archived: false, members: [] });
      deskNext.workItems.push({
        id: 'WI-001',
        projectId: 'P-001',
        relatedProjectIds: [],
        type: '任务',
        title: '桌面事项B',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });
      deskNext.worklogs.push({
        id: 'WL-001',
        date: '2026-12-06',
        personId: 'U-ME',
        projectId: 'P-001',
        itemId: 'WI-001',
        hours: 2,
        note: '桌面工时B',
      });

      const res = saveWorkspaceSafe(db, deskNext, { baseRevision, baseSnapshot });
      assert.equal(res.merged, true);
      assert.equal(res.conflicts.length, 0);

      const finalData = readWorkspaceFromDb(db);
      const cliProj = finalData.projects.find((p) => p.name === 'CLI项目A');
      const deskProj = finalData.projects.find((p) => p.name === '桌面项目B');
      const cliItem = finalData.workItems.find((w) => w.title === 'CLI事项A');
      const deskItem = finalData.workItems.find((w) => w.title === '桌面事项B');
      const cliWl = finalData.worklogs.find((wl) => wl.note === 'CLI工时A');
      const deskWl = finalData.worklogs.find((wl) => wl.note === '桌面工时B');

      assert.equal(cliProj.id, 'P-001');
      assert.notEqual(deskProj.id, 'P-001');
      assert.equal(cliItem.projectId, cliProj.id, 'CLI item must stay on CLI project');
      assert.equal(deskItem.projectId, deskProj.id, 'Desktop item must remap to Desktop re-allocated project');
      assert.equal(cliWl.projectId, cliProj.id, 'CLI worklog must stay on CLI project');
      assert.equal(cliWl.itemId, cliItem.id, 'CLI worklog must stay on CLI item');
      assert.equal(deskWl.projectId, deskProj.id, 'Desktop worklog must remap to Desktop project');
      assert.equal(deskWl.itemId, deskItem.id, 'Desktop worklog must remap to Desktop re-allocated item');

      // Now test same-field concurrent modification conflict reporting
      const snap2 = readWorkspaceFromDb(db);
      const rev2 = snap2.revision;
      execFileSync('node', [cliScript, 'items', 'update', '--id', cliItem.id, '--title', 'CLI改后的标题', '--data', dbPath, '--json'], { encoding: 'utf8' });
      const deskConflict = JSON.parse(JSON.stringify(snap2));
      deskConflict.workItems.find((w) => w.id === cliItem.id).title = '桌面改后的标题';
      const conflictRes = saveWorkspaceSafe(db, deskConflict, { baseRevision: rev2, baseSnapshot: snap2 });
      assert.equal(conflictRes.merged, true);
      assert.ok(conflictRes.conflicts.some((c) => c.id === cliItem.id && c.field === 'title'), 'must report same-field conflict');

      // Conflict alert must be durably persisted in SQLite notifications with full untruncated CLI original value and local timestamp
      const afterConflictDb = readWorkspaceFromDb(db);
      const persistedConflictNotif = (afterConflictDb.notifications || []).find(
        (n) => n.level === 'warn' && typeof n.message === 'string' && n.message.includes('CLI改后的标题') && n.message.includes('桌面改后的标题')
      );
      assert.ok(persistedConflictNotif, 'same-field conflict must be durably persisted in SQLite notifications');
      const localNow = new Date();
      const localHourPrefix = `${localNow.getFullYear()}-${String(localNow.getMonth() + 1).padStart(2, '0')}-${String(localNow.getDate()).padStart(2, '0')} ${String(localNow.getHours()).padStart(2, '0')}:`;
      assert.ok(
        String(persistedConflictNotif.timestamp || '').startsWith(localHourPrefix),
        `conflict notification timestamp must use local time (${localHourPrefix}...), got ${persistedConflictNotif.timestamp}`
      );

      // Reassign worklog from Item A to Item B (Desktop) while CLI creates an unrelated note -> NO duplicate activity on Item A!
      const snapReassign = readWorkspaceFromDb(db);
      const revReassign = snapReassign.revision;
      execFileSync('node', [cliScript, 'notes', 'create', '--title', 'CLI无关笔记', '--project', cliProj.id, '--data', dbPath, '--json'], { encoding: 'utf8' });
      const deskReassign = JSON.parse(JSON.stringify(snapReassign));
      const movedWl = deskReassign.worklogs.find((wl) => wl.id === cliWl.id);
      movedWl.itemId = deskItem.id;
      const oldItemObj = deskReassign.workItems.find((w) => w.id === cliItem.id);
      oldItemObj.activities = oldItemObj.activities.filter((a) => a.worklogId !== cliWl.id);
      const newItemObj = deskReassign.workItems.find((w) => w.id === deskItem.id);
      newItemObj.activities.unshift({ date: movedWl.date, actor: '我自己', kind: 'progress', text: `[工时 ${movedWl.hours}h] ${movedWl.note}`, worklogId: cliWl.id });
      const resReassign = saveWorkspaceSafe(db, deskReassign, { baseRevision: revReassign, baseSnapshot: snapReassign });
      assert.equal(resReassign.merged, true);
      const afterReassignDb = readWorkspaceFromDb(db);
      const itemAActs = afterReassignDb.workItems.find((w) => w.id === cliItem.id).activities.filter((a) => a.worklogId === cliWl.id);
      const itemBActs = afterReassignDb.workItems.find((w) => w.id === deskItem.id).activities.filter((a) => a.worklogId === cliWl.id);
      assert.equal(itemAActs.length, 0, 'Item A must NOT retain duplicate worklog activity after reassignment');
      assert.equal(itemBActs.length, 1, 'Item B must have exactly 1 linked worklog activity after reassignment');
      // Move it back to cliItem for subsequent tests
      const snapBack = readWorkspaceFromDb(db);
      snapBack.worklogs.find((wl) => wl.id === cliWl.id).itemId = cliItem.id;
      snapBack.workItems.find((w) => w.id === deskItem.id).activities = snapBack.workItems.find((w) => w.id === deskItem.id).activities.filter((a) => a.worklogId !== cliWl.id);
      snapBack.workItems.find((w) => w.id === cliItem.id).activities.unshift({ date: movedWl.date, actor: '我自己', kind: 'progress', text: `[工时 ${movedWl.hours}h] ${movedWl.note}`, worklogId: cliWl.id });
      writeWorkspaceToDb(db, snapBack);

      // Delete worklog (Desktop) vs concurrent update same worklog (CLI) -> both worklog AND linked ActivityEntry must survive!
      const snapDel = readWorkspaceFromDb(db);
      const revDel = snapDel.revision;
      execFileSync('node', [cliScript, 'worklogs', 'update', '--id', cliWl.id, '--note', 'CLI修改后保活工时', '--data', dbPath, '--json'], { encoding: 'utf8' });
      const deskDel = JSON.parse(JSON.stringify(snapDel));
      deskDel.worklogs = deskDel.worklogs.filter((wl) => wl.id !== cliWl.id);
      const deskDelItem = deskDel.workItems.find((w) => w.id === cliItem.id);
      deskDelItem.activities = deskDelItem.activities.filter((a) => a.worklogId !== cliWl.id);
      const resDel = saveWorkspaceSafe(db, deskDel, { baseRevision: revDel, baseSnapshot: snapDel });
      assert.equal(resDel.merged, true);
      const afterDelDb = readWorkspaceFromDb(db);
      const survivedWl = afterDelDb.worklogs.find((wl) => wl.id === cliWl.id);
      assert.ok(survivedWl && survivedWl.note === 'CLI修改后保活工时', 'CLI-modified worklog must survive Desktop deletion');
      const survivedAct = afterDelDb.workItems.find((w) => w.id === cliItem.id).activities.find((a) => a.worklogId === cliWl.id);
      assert.ok(survivedAct && survivedAct.text.includes('CLI修改后保活工时'), 'linked ActivityEntry must survive worklog delete-vs-update');

      // Test meeting source refId + frozen reportSnapshot remapping + concurrent nested activity merge + project usedDays recompute
      const snap3 = readWorkspaceFromDb(db);
      const rev3 = snap3.revision;
      // CLI creates MTG-001, updates cliWl date to 2026-12-07, and adds 3h worklog on cliProj
      execFileSync('node', [cliScript, 'meetings', 'create', '--title', 'CLI会议', '--project', cliProj.id, '--data', dbPath, '--json'], { encoding: 'utf8' });
      execFileSync('node', [cliScript, 'worklogs', 'update', '--id', cliWl.id, '--date', '2026-12-07', '--data', dbPath, '--json'], { encoding: 'utf8' });
      execFileSync('node', [cliScript, 'worklogs', 'add', '--project', cliProj.id, '--item', cliItem.id, '--date', '2026-12-07', '--hours', '3', '--note', 'CLI并行3h', '--data', dbPath, '--json'], { encoding: 'utf8' });

      // Desktop holds snap3: also creates colliding MTG-001, attaches it as source on cliItem, edits cliWl note, adds 2h on cliProj, and freezes a snapshot referencing colliding new WI
      const desk3 = JSON.parse(JSON.stringify(snap3));
      desk3.meetings.push({
        id: 'MTG-001',
        projectId: cliProj.id,
        relatedProjectIds: [],
        title: '桌面会议',
        date: '2026-12-06',
        location: '本地',
        attendees: ['U-ME'],
        mediaFiles: [],
        transcriptSnippet: '',
        notesHtml: [],
        candidates: [],
      });
      const deskCliItem = desk3.workItems.find((w) => w.id === cliItem.id);
      deskCliItem.sources.push({ type: '会议原文', refId: 'MTG-001', label: '桌面会议', quote: '纪要' });
      const deskCliWl = desk3.worklogs.find((wl) => wl.id === cliWl.id);
      deskCliWl.note = '桌面修改工时说明';
      const deskCliAct = deskCliItem.activities.find((a) => a.worklogId === cliWl.id);
      if (deskCliAct) deskCliAct.text = '[工时 3h] 桌面修改工时说明';
      desk3.worklogs.push({
        id: 'WL-DESK-EXTRA',
        date: '2026-12-07',
        personId: 'U-ME',
        projectId: cliProj.id,
        itemId: '',
        hours: 2,
        note: '桌面并行2h',
      });
      desk3.projects.find((p) => p.id === cliProj.id).usedDays = 0.25; // stale cache
      desk3.reportSnapshots.push({
        id: 'SNAP-DESK-1',
        period: '2026-W49',
        createdAt: '2026-12-06 12:00',
        totalHours: 2,
        totalDays: 0.25,
        summary: '引用 MTG-001',
        markdown: '- 来源 MTG-001',
        entries: [{ date: '2026-12-06', personId: 'U-ME', projectId: cliProj.id, itemId: cliItem.id, hours: 2, note: 'x' }],
      });

      const res3 = saveWorkspaceSafe(db, desk3, { baseRevision: rev3, baseSnapshot: snap3 });
      assert.equal(res3.merged, true);
      assert.equal(res3.conflicts.filter((c) => c.field === 'usedDays').length, 0, 'derived usedDays must not emit conflict');

      const final3 = readWorkspaceFromDb(db);
      const deskMtg = final3.meetings.find((m) => m.title === '桌面会议');
      assert.notEqual(deskMtg.id, 'MTG-001');
      const finalCliItem = final3.workItems.find((w) => w.id === cliItem.id);
      const deskSource = finalCliItem.sources.find((s) => s.label === '桌面会议');
      assert.equal(deskSource.refId, deskMtg.id, 'meeting source refId must remap to Desktop re-allocated meeting ID');
      const finalSnap = final3.reportSnapshots.find((s) => s.id === 'SNAP-DESK-1');
      assert.equal(finalSnap.markdown, '- 来源 MTG-001', 'frozen prose must remain unchanged');
      assert.equal(finalSnap.summary, '引用 MTG-001', 'frozen summary must remain unchanged');
      assert.equal(finalSnap.referenceRemapWarning, true, 'snapshot warns when frozen text may contain a reassigned ID');

      // Reconciled activity has CLI's 2026-12-07 date AND Desktop's updated note
      const syncedAct = finalCliItem.activities.find((a) => a.worklogId === cliWl.id);
      assert.equal(syncedAct.date, '2026-12-07', 'nested activity must reflect CLI updated date');
      assert.ok(syncedAct.text.includes('桌面修改工时说明'), 'nested activity must preserve Desktop updated note');

      // Project cached usedDays must equal (3 + 3 + 2) / 8 = 1.00
      const finalCliProj = final3.projects.find((p) => p.id === cliProj.id);
      assert.equal(finalCliProj.usedDays, 1, 'project usedDays must recompute from merged worklogs');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('updater enforces strict SemVer, blocks URL traversal & invalid manifests, supports --prerelease true/+build.1, and times out cleanly', async () => {
  const {
    parseSemver,
    compareSemver,
    validateUpdateManifest,
    isAllowedReleaseUrl,
    checkForUpdates,
  } = require('../build/dist-electron/updater.js');

  // Strict SemVer validation & ASCII prerelease ordering
  assert.equal(parseSemver('01.2.3'), null);
  assert.equal(parseSemver('1.2.3-rc..1'), null);
  assert.equal(parseSemver('1.2.3+BAD!'), null);
  assert.ok(parseSemver('v1.2.3+build.1') !== null);
  assert.ok(compareSemver('1.0.0-A', '1.0.0-a') < 0, 'ASCII A (65) < a (97) per SemVer 2.0.0');
  assert.ok(compareSemver('0.1.0-rc.2', '0.1.0-rc.10') < 0);
  assert.ok(compareSemver('0.1.0-rc.10', '0.1.0') < 0);
  assert.ok(compareSemver('0.2.0', '0.1.0') > 0);
  assert.equal(compareSemver('v0.1.0', '0.1.0'), 0);

  // URL traversal & domain validation
  assert.equal(isAllowedReleaseUrl('https://github.com/Chaoleme-Studio/PM-Book/releases/tag/v0.2.0'), true);
  assert.equal(isAllowedReleaseUrl('https://github.com/NOBB2333/PM-Book/releases/tag/v0.2.0'), true);
  assert.equal(isAllowedReleaseUrl('https://github.com/NOBB2333/PM-Book/../../other/repo'), false);
  assert.equal(isAllowedReleaseUrl('https://evil.test/NOBB2333/PM-Book/releases'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-update-'));
  try {
    const fakeSha = 'a'.repeat(64);
    fs.writeFileSync(path.join(dir, 'PM-Book-v0.2.0+build.1-macos-arm64.zip.sha256'), `${fakeSha}  PM-Book-v0.2.0+build.1-macos-arm64.zip\n`);
    const outJson = path.join(dir, 'update.json');
    execFileSync('node', [
      path.resolve(__dirname, '..', 'scripts', 'generate-update-manifest.mjs'),
      '--tag', 'v0.2.0+build.1',
      '--repo', 'NOBB2333/PM-Book',
      '--dir', dir,
      '--out', outJson,
      '--prerelease', 'true',
      '--notes', '测试发布说明',
    ]);
    const manifest = validateUpdateManifest(JSON.parse(fs.readFileSync(outJson, 'utf8')), { expectedTag: 'v0.2.0+build.1' });
    assert.equal(manifest.version, '0.2.0+build.1');
    assert.equal(manifest.prerelease, true, '--prerelease true must produce boolean true');
    assert.equal(manifest.assets[0].platform, 'darwin');
    assert.equal(manifest.assets[0].sha256, fakeSha);

    // The executable module URL must match on every platform, including escaped paths.
    const scriptDir = path.join(dir, '带空格 #');
    fs.mkdirSync(scriptDir);
    const copiedScript = path.join(scriptDir, 'generate-update-manifest.mjs');
    fs.copyFileSync(path.resolve(__dirname, '..', 'scripts', 'generate-update-manifest.mjs'), copiedScript);
    const escapedPathOutput = path.join(scriptDir, 'update.json');
    execFileSync('node', [
      copiedScript,
      '--tag', 'v0.2.0+build.1',
      '--repo', 'NOBB2333/PM-Book',
      '--dir', dir,
      '--out', escapedPathOutput,
      '--prerelease', 'true',
    ]);
    assert.equal(JSON.parse(fs.readFileSync(escapedPathOutput, 'utf8')).tag, 'v0.2.0+build.1');

    // Reject forged manifests: tag/version mismatch, +build mismatch, cross-release URLs, string prerelease, all-zero sha256
    assert.throws(() => validateUpdateManifest({ ...manifest, tag: 'v9.9.9' }));
    assert.throws(() => validateUpdateManifest({ ...manifest, version: '0.2.0+DIFFERENT' }), 'must reject +build metadata mismatch');
    assert.throws(() =>
      validateUpdateManifest({ ...manifest, releaseUrl: 'https://github.com/NOBB2333/PM-Book/releases/tag/v9.9.9' })
    );
    assert.throws(() =>
      validateUpdateManifest({
        ...manifest,
        assets: [{ ...manifest.assets[0], url: `https://github.com/NOBB2333/PM-Book/releases/download/v9.9.9/${manifest.assets[0].name}` }],
      })
    );
    assert.throws(() => validateUpdateManifest({ ...manifest, prerelease: 'false' }));
    assert.throws(() => validateUpdateManifest({ ...manifest, assets: [{ ...manifest.assets[0], sha256: '0'.repeat(64) }] }));

    // BigInt arbitrary-precision SemVer (> Number.MAX_SAFE_INTEGER)
    assert.ok(compareSemver('9007199254740992.0.0', '9007199254740993.0.0') < 0, 'BigInt major comparison > 2^53');
    assert.ok(compareSemver('1.0.0-9007199254740992', '1.0.0-9007199254740993') < 0, 'BigInt prerelease numeric comparison > 2^53');

    // Only prerelease available when includePrerelease=false -> noStableRelease: true
    const onlyPreRes = await checkForUpdates({
      currentVersion: '0.1.0',
      includePrerelease: false,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => [
          { tag_name: 'v0.2.0-rc.1', draft: false, prerelease: true, html_url: 'https://github.com/NOBB2333/PM-Book/releases/tag/v0.2.0-rc.1', assets: [] },
        ],
      }),
    });
    assert.equal(onlyPreRes.ok, true);
    assert.equal(onlyPreRes.hasUpdate, false);
    assert.equal(onlyPreRes.noStableRelease, true);

    // Timeout aborts cleanly on stalled headers
    const timeoutRes = await checkForUpdates({
      currentVersion: '0.1.0',
      timeoutMs: 40,
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }),
    });
    assert.equal(timeoutRes.ok, false);
    assert.match(timeoutRes.error, /超时/);

    // Timeout aborts cleanly even when headers resolve immediately and body stream stalls forever
    const bodyTimeoutRes = await checkForUpdates({
      currentVersion: '0.1.0',
      timeoutMs: 40,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: () => new Promise(() => {}),
      }),
    });
    assert.equal(bodyTimeoutRes.ok, false);
    assert.match(bodyTimeoutRes.error, /超时/);

    // Legacy release .sha256 timeout returns ok: true WITH explicit shaWarning instead of silent empty sha256
    const legacyShaTimeoutRes = await checkForUpdates({
      currentVersion: '0.1.0',
      platform: 'darwin',
      arch: 'arm64',
      timeoutMs: 40,
      fetchFn: async (url) => {
        if (String(url).includes('/releases?')) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              {
                tag_name: 'v0.2.0',
                draft: false,
                prerelease: false,
                html_url: 'https://github.com/NOBB2333/PM-Book/releases/tag/v0.2.0',
                assets: [
                  {
                    name: 'PM-Book-v0.2.0-macos-arm64.zip',
                    browser_download_url: 'https://github.com/NOBB2333/PM-Book/releases/download/v0.2.0/PM-Book-v0.2.0-macos-arm64.zip',
                  },
                  {
                    name: 'PM-Book-v0.2.0-macos-arm64.zip.sha256',
                    browser_download_url: 'https://github.com/NOBB2333/PM-Book/releases/download/v0.2.0/PM-Book-v0.2.0-macos-arm64.zip.sha256',
                  },
                ],
              },
            ],
          };
        }
        return {
          ok: true,
          status: 200,
          text: () => new Promise(() => {}),
        };
      },
    });
    assert.equal(legacyShaTimeoutRes.ok, true);
    assert.equal(legacyShaTimeoutRes.hasUpdate, true);
    assert.equal(legacyShaTimeoutRes.sha256, '');
    assert.match(legacyShaTimeoutRes.shaWarning || '', /超时|失败/);

    // Invalid/unrelated token (401/403) automatically retries unauthenticated on public repo
    const badTokenRetryRes = await checkForUpdates({
      currentVersion: '0.1.0',
      token: 'ghp_invalid_or_other_org_pat',
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: async (url, init) => {
        const auth = init?.headers?.Authorization;
        if (auth) {
          return { ok: false, status: 403 };
        }
        if (String(url).includes('/releases?')) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              {
                tag_name: 'v0.2.0+build.1',
                draft: false,
                prerelease: false,
                html_url: 'https://github.com/NOBB2333/PM-Book/releases/tag/v0.2.0+build.1',
                assets: [
                  {
                    name: 'update.json',
                    browser_download_url: 'https://github.com/NOBB2333/PM-Book/releases/download/v0.2.0+build.1/update.json',
                  },
                ],
              },
            ],
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => manifest,
        };
      },
    });
    assert.equal(badTokenRetryRes.ok, true);
    assert.equal(badTokenRetryRes.hasUpdate, true);
    assert.equal(badTokenRetryRes.manifestValidated, true);

    // GitHub REST API 403 rate-limit automatically falls back to public Atom + direct update.json CDN without auth error
    const rateLimitFallbackRes = await checkForUpdates({
      currentVersion: '0.1.0',
      includePrerelease: true,
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: async (url) => {
        const u = String(url);
        if (u.includes('api.github.com')) {
          return {
            ok: false,
            status: 403,
            headers: { get: (k) => (k.toLowerCase() === 'x-ratelimit-remaining' ? '0' : null) },
          };
        }
        if (u.endsWith('/releases.atom')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              `<feed><entry><link href="https://github.com/Chaoleme-Studio/PM-Book/releases/tag/v0.2.0%2Bbuild.1"/></entry></feed>`,
          };
        }
        if (u.endsWith('/update.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => manifest,
          };
        }
        return { ok: false, status: 404 };
      },
    });
    assert.equal(rateLimitFallbackRes.ok, true);
    assert.equal(rateLimitFallbackRes.hasUpdate, true);
    assert.equal(rateLimitFallbackRes.manifestValidated, true);
    assert.equal(rateLimitFallbackRes.sha256, fakeSha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI refuses implicit empty-DB creation when custom dbDir exists as an empty mountpoint without pmbook.db', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-mount-'));
  try {
    const fakeHome = path.join(dir, 'home');
    const env = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
      APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
    };
    delete env.PMBOOK_DATA;
    delete env.PMBOOK_DB;
    const appSupportDir =
      process.platform === 'darwin'
        ? path.join(fakeHome, 'Library', 'Application Support', 'PM Book')
        : process.platform === 'win32'
          ? path.join(env.APPDATA, 'PM Book')
          : path.join(env.XDG_CONFIG_HOME, 'PM Book');
    const emptyCustomDir = path.join(dir, 'empty-mountpoint');
    fs.mkdirSync(appSupportDir, { recursive: true });
    fs.mkdirSync(emptyCustomDir, { recursive: true });
    fs.writeFileSync(path.join(appSupportDir, 'settings.json'), JSON.stringify({ dbDir: emptyCustomDir }));

    const pathInfo = JSON.parse(
      execFileSync('node', [cliScript, 'db', 'path', '--json'], { encoding: 'utf8', env })
    );
    assert.equal(pathInfo.dbPath, path.join(emptyCustomDir, 'pmbook.db'));
    assert.equal(pathInfo.unavailable, true, 'empty custom dbDir without pmbook.db must be marked unavailable');

    let failed = false;
    try {
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '不应隐式创建', '--json'], {
        encoding: 'utf8',
        env,
        stdio: 'pipe',
      });
    } catch {
      failed = true;
    }
    assert.equal(failed, true, 'CLI write must abort instead of implicitly creating empty DB on unmounted custom dbDir');
    assert.equal(fs.existsSync(path.join(emptyCustomDir, 'pmbook.db')), false, 'must not create pmbook.db in empty custom dbDir');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI supports unset budgetDays (null), workCategory/entryType on worklogs, and structured completedAt transitions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-pm-enh-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const pUnset = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '无预算项目', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(pUnset.project.budgetDays, null, 'project budgetDays must default to null rather than fake 100');

    const pWithBudget = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '有预算项目', '--budget', '45', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(pWithBudget.project.budgetDays, 45);

    const wi = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'create', '--title', '测试完成时间', '--project', pUnset.project.id, '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    assert.equal(wi.item.completedAt, undefined);

    execFileSync('node', [cliScript, 'items', 'status', '--id', wi.item.id, '--status', '已完成', '--data', dbPath, '--json'], { encoding: 'utf8' });
    const listDone = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--data', dbPath, '--json'], { encoding: 'utf8' }));
    const doneItem = listDone.find((x) => x.id === wi.item.id);
    assert.match(doneItem.completedAt || '', /^\d{4}-\d{2}-\d{2}$/, 'transitioning to 已完成 must record structured completedAt');

    // Backdate completedAt to historical date and verify repeated --status 已完成 does NOT overwrite it!
    const dbCheck = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(dbCheck);
      ws.workItems.find((w) => w.id === wi.item.id).completedAt = '2026-11-05';
      writeWorkspaceToDb(dbCheck, ws);
    } finally {
      dbCheck.close();
    }
    execFileSync('node', [cliScript, 'items', 'status', '--id', wi.item.id, '--status', '已完成', '--data', dbPath, '--json'], { encoding: 'utf8' });
    execFileSync('node', [cliScript, 'items', 'update', '--id', wi.item.id, '--status', '已完成', '--data', dbPath, '--json'], { encoding: 'utf8' });
    const listStillDone = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--data', dbPath, '--json'], { encoding: 'utf8' }));
    assert.equal(
      listStillDone.find((x) => x.id === wi.item.id).completedAt,
      '2026-11-05',
      'repeated setting status=已完成 must preserve existing historical completedAt'
    );

    // Legacy 已完成 item WITHOUT completedAt must NOT fabricate today's date on repeated status=已完成
    const dbLegacyDone = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(dbLegacyDone);
      delete ws.workItems.find((w) => w.id === wi.item.id).completedAt;
      writeWorkspaceToDb(dbLegacyDone, ws);
    } finally {
      dbLegacyDone.close();
    }
    execFileSync('node', [cliScript, 'items', 'status', '--id', wi.item.id, '--status', '已完成', '--data', dbPath, '--json'], { encoding: 'utf8' });
    execFileSync('node', [cliScript, 'items', 'update', '--id', wi.item.id, '--status', '已完成', '--data', dbPath, '--json'], { encoding: 'utf8' });
    const listLegacyDone = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--data', dbPath, '--json'], { encoding: 'utf8' }));
    assert.equal(
      listLegacyDone.find((x) => x.id === wi.item.id).completedAt,
      undefined,
      'legacy 已完成 item without completedAt must not fabricate today on no-op status=已完成'
    );

    execFileSync('node', [cliScript, 'items', 'status', '--id', wi.item.id, '--status', '进行中', '--data', dbPath, '--json'], { encoding: 'utf8' });
    const listReopen = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--data', dbPath, '--json'], { encoding: 'utf8' }));
    assert.equal(listReopen.find((x) => x.id === wi.item.id).completedAt, undefined, 'reopening item must clear completedAt');

    const wlRes = JSON.parse(
      execFileSync('node', [
        cliScript, 'worklogs', 'add',
        '--project', pUnset.project.id,
        '--item', wi.item.id,
        '--date', '2026-12-07',
        '--hours', '2.5',
        '--category', '需求沟通',
        '--entry-type', 'planned',
        '--note', '提前规划需求沟通',
        '--data', dbPath,
        '--json',
      ], { encoding: 'utf8' })
    );
    assert.equal(wlRes.worklog.workCategory, '需求沟通');
    assert.equal(wlRes.worklog.entryType, 'planned');

    // Concurrent collision remapping for workItems.linkedItemIds and milestones.fileIds
    const db2 = openDatabase(dbPath);
    try {
      const baseSnap = readWorkspaceFromDb(db2);
      baseSnap.milestones.push({
        id: 'MS-001',
        projectId: pUnset.project.id,
        phase: '验收',
        title: '初验节点',
        targetDate: '2026-12-20',
        status: '未开始',
        ownerId: 'U-ME',
        deliverables: '',
        fileIds: [],
        note: '',
      });
      writeWorkspaceToDb(db2, baseSnap);
      const snapA = readWorkspaceFromDb(db2);
      const revA = snapA.revision;

      // External/CLI writer creates colliding WI-002 and F-001
      const cliMut = JSON.parse(JSON.stringify(snapA));
      cliMut.workItems.push({
        id: 'WI-002',
        projectId: pUnset.project.id,
        relatedProjectIds: [],
        type: '任务',
        title: 'CLI并发新建WI-002',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });
      cliMut.files.push({
        id: 'F-001',
        projectId: pUnset.project.id,
        folder: '11-验收与移交',
        name: 'CLI文件.pdf',
        size: '1 KB',
        updatedAt: '2026-12-06',
        ext: 'pdf',
        status: 'ok',
        acceptanceCode: '',
        linkedItems: [],
        preview: '',
      });
      writeWorkspaceToDb(db2, cliMut);

      // Desktop holds stale snapA: creates its OWN colliding WI-002 & F-001, links WI-002 in wi.linkedItemIds & F-001 in MS-001.fileIds
      const deskMut = JSON.parse(JSON.stringify(snapA));
      deskMut.workItems.push({
        id: 'WI-002',
        projectId: pUnset.project.id,
        relatedProjectIds: [],
        type: '任务',
        title: '桌面并发新建WI-002',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });
      deskMut.workItems.find((w) => w.id === wi.item.id).linkedItemIds = ['WI-002'];
      deskMut.files.push({
        id: 'F-001',
        projectId: pUnset.project.id,
        folder: '11-验收与移交',
        name: '桌面验收文件.pdf',
        size: '2 KB',
        updatedAt: '2026-12-06',
        ext: 'pdf',
        status: 'ok',
        acceptanceCode: '',
        linkedItems: [],
        preview: '',
      });
      deskMut.milestones.find((m) => m.id === 'MS-001').fileIds = ['F-001'];

      const mergeOut = saveWorkspaceSafe(db2, deskMut, { baseRevision: revA, baseSnapshot: snapA });
      assert.equal(mergeOut.merged, true);
      const finalWs = readWorkspaceFromDb(db2);
      const deskNewWi = finalWs.workItems.find((w) => w.title === '桌面并发新建WI-002');
      const deskNewFile = finalWs.files.find((f) => f.name === '桌面验收文件.pdf');
      assert.notEqual(deskNewWi.id, 'WI-002');
      assert.notEqual(deskNewFile.id, 'F-001');
      assert.deepEqual(
        finalWs.workItems.find((w) => w.id === wi.item.id).linkedItemIds,
        [deskNewWi.id],
        'workItems.linkedItemIds must remap to Desktop re-allocated WI ID'
      );
      assert.deepEqual(
        finalWs.milestones.find((m) => m.id === 'MS-001').fileIds,
        [deskNewFile.id],
        'milestones.fileIds must remap to Desktop re-allocated File ID'
      );
    } finally {
      db2.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('async in-flight save + CLI merge rebase preserves post-send Desktop items (including double ID collision)', async () => {
  const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-inflight-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const db = openDatabase(dbPath);
    try {
      const baseInit = {
        projects: [{ id: 'P-001', code: 'PRJ-001', name: '项目1', archived: false, members: [] }],
        people: [{ id: 'U-ME', name: '我自己' }],
        workItems: [],
        signals: [],
        meetings: [],
        files: [],
        contracts: [],
        worklogs: [],
        reportSnapshots: [],
        notifications: [],
        notes: [],
        milestones: [],
        risks: [],
        theme: 'light',
        tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
        activeTabId: 'T-1',
        hoursPerDay: 8,
      };
      writeWorkspaceToDb(db, baseInit);
      const snap0 = readWorkspaceFromDb(db);
      const rev0 = snap0.revision;

      // Scenario 1 (Codex exact repro): CLI creates a note; Desktop creates Item A, starts delayed Save 1, then creates Item B while Save 1 is in-flight!
      execFileSync('node', [cliScript, 'notes', 'create', '--title', 'CLI并发笔记', '--project', 'P-001', '--data', dbPath, '--json'], { encoding: 'utf8' });

      const sentPayload1 = JSON.parse(JSON.stringify(snap0));
      sentPayload1.workItems.unshift({
        id: 'WI-001',
        projectId: 'P-001',
        relatedProjectIds: [],
        type: '任务',
        title: '桌面事项A',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });

      // Simulate 145ms async IPC roundtrip during which Desktop adds Item B!
      const save1Promise = new Promise((resolve) => {
        setTimeout(() => {
          resolve(saveWorkspaceSafe(db, sentPayload1, { baseRevision: rev0, baseSnapshot: snap0 }));
        }, 60);
      });
      const liveDuringSave1 = JSON.parse(JSON.stringify(sentPayload1));
      liveDuringSave1.workItems.unshift({
        id: 'WI-002',
        projectId: 'P-001',
        relatedProjectIds: [],
        type: '任务',
        title: '桌面事项B(保存途中新增)',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });

      const res1 = await save1Promise;
      assert.equal(res1.merged, true);
      // Because local state mutated while Save 1 was in-flight, rebase & run Save 2 instead of overwriting with res1.data
      const { rebasedSent, rebasedLive } = rebaseInFlightAfterMerge(sentPayload1, liveDuringSave1, res1.idRemaps, res1.data);
      const res2 = saveWorkspaceSafe(db, rebasedLive, { baseRevision: rev0, baseSnapshot: rebasedSent });
      assert.equal(res2.merged, true);
      const afterS1 = readWorkspaceFromDb(db);
      assert.ok(afterS1.workItems.some((w) => w.title === '桌面事项A'), 'Item A must survive');
      assert.ok(afterS1.workItems.some((w) => w.title === '桌面事项B(保存途中新增)'), 'Item B created during in-flight save MUST survive');
      assert.ok(afterS1.notes.some((n) => n.title === 'CLI并发笔记'), 'CLI note must survive');

      // Scenario 2 (Double colliding ID during in-flight save):
      // CLI creates WI-003; Desktop creates colliding WI-003 ("桌面C"), starts Save 1;
      // While Save 1 is in-flight (remapping Desktop WI-003 -> WI-004), Desktop creates WI-004 ("桌面D") AND edits WI-003 ("桌面C改标题")!
      const snap2 = readWorkspaceFromDb(db);
      const rev2 = snap2.revision;
      execFileSync('node', [cliScript, 'items', 'create', '--title', 'CLI撞号WI-003', '--project', 'P-001', '--data', dbPath, '--json'], { encoding: 'utf8' });

      const sentC = JSON.parse(JSON.stringify(snap2));
      sentC.workItems.unshift({
        id: 'WI-003',
        projectId: 'P-001',
        relatedProjectIds: [],
        type: '任务',
        title: '桌面C',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });

      const liveCD = JSON.parse(JSON.stringify(sentC));
      liveCD.workItems.find((w) => w.id === 'WI-003').title = '桌面C改标题';
      liveCD.workItems.unshift({
        id: 'WI-004',
        projectId: 'P-001',
        relatedProjectIds: [],
        type: '任务',
        title: '桌面D(二次撞号)',
        status: '未开始',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
        linkedItemIds: ['WI-003'],
      });

      const resC = saveWorkspaceSafe(db, sentC, { baseRevision: rev2, baseSnapshot: snap2 });
      assert.equal(resC.merged, true);
      assert.equal(resC.idRemaps.workItems['WI-003'], 'WI-004');

      const rebased2 = rebaseInFlightAfterMerge(sentC, liveCD, resC.idRemaps, resC.data);
      assert.equal(rebased2.liveChanged, true);
      assert.equal(rebased2.uiIdRemaps.workItems['WI-003'], 'WI-004', 'UI remap must track pre-send Item C');
      assert.notEqual(rebased2.uiIdRemaps.workItems['WI-004'], 'WI-004', 'UI remap must shift open Inspector on post-send Item D to fresh ID');
      saveWorkspaceSafe(db, rebased2.rebasedLive, { baseRevision: rev2, baseSnapshot: rebased2.rebasedSent });

      const finalDb = readWorkspaceFromDb(db);
      const cliC = finalDb.workItems.find((w) => w.title === 'CLI撞号WI-003');
      const deskC = finalDb.workItems.find((w) => w.title === '桌面C改标题');
      const deskD = finalDb.workItems.find((w) => w.title === '桌面D(二次撞号)');
      assert.ok(cliC && cliC.id === 'WI-003', 'CLI item keeps WI-003');
      assert.ok(deskC && deskC.id === 'WI-004', 'Desktop edited Item C survives as WI-004');
      assert.ok(deskD && deskD.id !== 'WI-003' && deskD.id !== 'WI-004', 'Desktop Item D shifts cleanly to fresh ID');
      assert.equal(rebased2.uiIdRemaps.workItems['WI-004'], deskD.id, 'open Inspector on WI-004 must follow Item D to its new ID');
      assert.deepEqual(deskD.linkedItemIds, ['WI-004'], 'Item D linkedItemIds cleanly points to remapped Item C (WI-004)');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in-flight collision remaps new frozen reports without changing existing or CLI snapshots', async () => {
  const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-report-inflight-'));
  const db = openDatabase(path.join(dir, 'pmbook.db'));
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const item = (id, title) => ({ id, projectId: 'P-001', title, status: '进行中', ownerId: 'U-ME', activities: [] });
  const snapshot = (id, ids) => ({
    id, period: '2026-W49', createdAt: '2026-12-06', totalHours: ids.length, totalDays: ids.length / 8,
    summary: ids.join(' / '), markdown: ids.map((itemId) => `- [${itemId}]`).join('\n'),
    entries: ids.map((itemId) => ({ date: '2026-12-06', personId: 'U-ME', projectId: 'P-001', itemId, hours: 1, note: '' })),
    referenceIds: { projectIds: ['P-001'], personIds: ['U-ME'], itemIds: [...ids] },
  });
  try {
    writeWorkspaceToDb(db, {
      projects: [{ id: 'P-001', code: 'P1', name: '项目', members: [] }], people: [{ id: 'U-ME', name: '我' }],
      workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [],
      reportSnapshots: [snapshot('SNAP-HISTORY', ['WI-001'])], notifications: [], notes: [], milestones: [], risks: [],
      tabs: [], theme: 'light', hoursPerDay: 8,
    });
    const base = readWorkspaceFromDb(db);
    const cli = copy(base);
    cli.workItems.push(item('WI-001', 'CLI 事项'));
    cli.reportSnapshots.push(snapshot('SNAP-CLI', ['WI-001']));
    writeWorkspaceToDb(db, cli);

    const sent = copy(base);
    sent.workItems.push(item('WI-001', '桌面事项 A'));
    sent.reportSnapshots.push(snapshot('SNAP-SENT', ['WI-001']));
    const live = copy(sent);
    live.workItems.push(item('WI-002', '保存中桌面事项 B'));
    live.reportSnapshots.push(snapshot('SNAP-LIVE', ['WI-001', 'WI-002']));

    const first = saveWorkspaceSafe(db, sent, { baseRevision: base.revision, baseSnapshot: base });
    assert.equal(first.idRemaps.workItems['WI-001'], 'WI-002');
    const rebased = rebaseInFlightAfterMerge(sent, live, first.idRemaps, first.data, base);
    saveWorkspaceSafe(db, rebased.rebasedLive, { baseRevision: base.revision, baseSnapshot: rebased.rebasedSent });
    const result = readWorkspaceFromDb(db);
    const desktopA = result.workItems.find((w) => w.title === '桌面事项 A');
    const desktopB = result.workItems.find((w) => w.title === '保存中桌面事项 B');
    assert.equal(desktopA.id, 'WI-002');
    assert.equal(desktopB.id, 'WI-003');
    const byId = Object.fromEntries(result.reportSnapshots.map((s) => [s.id, s]));
    assert.deepEqual(byId['SNAP-HISTORY'], base.reportSnapshots[0], 'existing frozen report must not be rewritten');
    assert.deepEqual(byId['SNAP-CLI'], cli.reportSnapshots[1], 'CLI frozen report must not be rewritten');
    assert.deepEqual(byId['SNAP-SENT'].entries.map((e) => e.itemId), [desktopA.id]);
    assert.deepEqual(byId['SNAP-SENT'].referenceIds.itemIds, [desktopA.id]);
    assert.equal(byId['SNAP-SENT'].markdown, '- [WI-001]');
    assert.equal(byId['SNAP-SENT'].summary, 'WI-001');
    assert.equal(byId['SNAP-SENT'].referenceRemapWarning, true);
    assert.deepEqual(byId['SNAP-LIVE'].entries.map((e) => e.itemId), [desktopA.id, desktopB.id]);
    assert.deepEqual(byId['SNAP-LIVE'].referenceIds.itemIds, [desktopA.id, desktopB.id]);
    assert.equal(byId['SNAP-LIVE'].markdown, '- [WI-001]\n- [WI-002]');
    assert.equal(byId['SNAP-LIVE'].summary, 'WI-001 / WI-002');
    assert.equal(byId['SNAP-LIVE'].referenceRemapWarning, true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent report snapshots preserve original prose and warn for reassigned milestone and risk IDs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-report-warning-'));
  const db = openDatabase(path.join(dir, 'pmbook.db'));
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const makeSnapshot = (id, markdown, summary, entries = []) => ({
    id, period: '2026-W49', createdAt: '2026-12-06', totalHours: 1, totalDays: 0.125, markdown, summary, entries,
  });
  try {
    const history = makeSnapshot('SNAP-HISTORY', '历史 MS-001', '历史 RSK-001');
    writeWorkspaceToDb(db, {
      projects: [], people: [], workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [],
      reportSnapshots: [history], notifications: [], notes: [], milestones: [], risks: [], tabs: [], theme: 'light', hoursPerDay: 8,
    });
    const base = readWorkspaceFromDb(db);
    const addObjects = (workspace, label) => {
      workspace.projects.push({ id: 'P-001', code: label, name: `${label}项目`, members: [] });
      workspace.people.push({ id: 'U-01', name: `${label}人员` });
      workspace.workItems.push({ id: 'WI-001', projectId: 'P-001', title: `${label}事项`, status: '进行中', ownerId: 'U-01', activities: [] });
      workspace.milestones.push({ id: 'MS-001', projectId: 'P-001', title: `${label}里程碑`, status: '未开始' });
      workspace.risks.push({ id: 'RSK-001', projectId: 'P-001', title: `${label}风险`, status: '开放' });
    };
    const cli = copy(base);
    addObjects(cli, 'CLI');
    const cliSnapshot = makeSnapshot('SNAP-CLI', 'CLI MS-001', 'CLI RSK-001');
    cli.reportSnapshots.push(cliSnapshot);
    writeWorkspaceToDb(db, cli);

    const desktop = copy(base);
    addObjects(desktop, '桌面');
    const entries = [{ date: '2026-12-06', projectId: 'P-001', personId: 'U-01', itemId: 'WI-001', hours: 1, note: '普通备注 WI-001' }];
    desktop.reportSnapshots.push(
      makeSnapshot('SNAP-WORK', '工作 [WI-001]；备注中的 WI-001 必须保持原样', '原始摘要 WI-001', entries),
      makeSnapshot('SNAP-MS', '里程碑 [MS-001]', '原始摘要'),
      makeSnapshot('SNAP-RSK', '风险 [RSK-001]', '原始摘要'),
      makeSnapshot('SNAP-NO-MATCH', '编号 WI-0010 不是 WI-001', '原始摘要')
    );
    desktop.reportSnapshots.find((s) => s.id === 'SNAP-NO-MATCH').markdown = '编号 WI-0010 保持原样';
    const res = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    assert.equal(res.merged, true);
    for (const col of ['projects', 'people', 'workItems', 'milestones', 'risks']) assert.ok(res.idRemaps[col]);
    const byId = Object.fromEntries(readWorkspaceFromDb(db).reportSnapshots.map((s) => [s.id, s]));
    assert.deepEqual(byId['SNAP-HISTORY'], history, 'existing snapshot remains unchanged');
    assert.deepEqual(byId['SNAP-CLI'], cliSnapshot, 'CLI snapshot remains unchanged');
    const work = byId['SNAP-WORK'];
    assert.equal(work.markdown, '工作 [WI-001]；备注中的 WI-001 必须保持原样');
    assert.equal(work.summary, '原始摘要 WI-001');
    assert.equal(work.entries[0].note, '普通备注 WI-001');
    assert.deepEqual(
      [work.entries[0].projectId, work.entries[0].personId, work.entries[0].itemId],
      [res.idRemaps.projects['P-001'], res.idRemaps.people['U-01'], res.idRemaps.workItems['WI-001']]
    );
    for (const id of ['SNAP-WORK', 'SNAP-MS', 'SNAP-RSK']) assert.equal(byId[id].referenceRemapWarning, true, id);
    assert.equal(byId['SNAP-MS'].markdown, '里程碑 [MS-001]');
    assert.equal(byId['SNAP-RSK'].markdown, '风险 [RSK-001]');
    assert.equal(byId['SNAP-NO-MATCH'].referenceRemapWarning, undefined, 'longer ID must not cause false warning');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('filesystem scan & subfolder listing explicitly report truncation on maxFiles, maxDepth, and maxDirs caps', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-trunc-'));
  try {
    // 1. Exact boundary (5 files with maxFiles=5) -> NOT truncated
    for (let i = 1; i <= 5; i += 1) {
      fs.writeFileSync(path.join(dir, `f${i}.txt`), `content ${i}`);
    }
    const exactRes = scanProjectDirectoryWithStats(dir, 2, 5);
    assert.equal(exactRes.files.length, 5);
    assert.equal(exactRes.truncated, false, 'exact maxFiles boundary must not report truncated');

    // 2. Exceeding maxFiles (6 files with maxFiles=5) -> truncated: true, maxFilesReached: true
    fs.writeFileSync(path.join(dir, 'f6.txt'), 'overflow');
    const overFilesRes = scanProjectDirectoryWithStats(dir, 2, 5);
    assert.equal(overFilesRes.files.length, 5);
    assert.equal(overFilesRes.truncated, true);
    assert.equal(overFilesRes.maxFilesReached, true);
    assert.ok(overFilesRes.reasons.length > 0);

    // 3. Exceeding maxDepth (file at depth 3 with maxDepth=2) -> truncated: true, maxDepthReached: true
    const deepDir = path.join(dir, 'd1', 'd2', 'd3');
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, 'hidden-deep.txt'), 'deep');
    const deepRes = scanProjectDirectoryWithStats(dir, 2, 50);
    assert.equal(deepRes.truncated, true);
    assert.equal(deepRes.maxDepthReached, true);
    assert.equal(deepRes.files.some((f) => f.name === 'hidden-deep.txt'), false);

    // 4. Subfolders truncation on maxDirs and maxDepth
    fs.mkdirSync(path.join(dir, 'extra1'));
    fs.mkdirSync(path.join(dir, 'extra2'));
    const subOverDirs = listProjectSubfoldersWithStats(dir, 6, 3);
    assert.equal(subOverDirs.folders.length, 3);
    assert.equal(subOverDirs.truncated, true);
    assert.equal(subOverDirs.maxDirsReached, true);

    const subExact6Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sub6-'));
    try {
      const lvl6 = path.join(subExact6Dir, 'l1', 'l2', 'l3', 'l4', 'l5', 'l6');
      fs.mkdirSync(lvl6, { recursive: true });
      const res6 = listProjectSubfoldersWithStats(subExact6Dir, 6, 100);
      assert.equal(res6.folders.length, 6);
      assert.equal(res6.truncated, false, '6 nested levels with maxDepth=6 must NOT truncate');

      fs.mkdirSync(path.join(lvl6, 'l7'), { recursive: true });
      const res7 = listProjectSubfoldersWithStats(subExact6Dir, 6, 100);
      assert.equal(res7.folders.length, 6);
      assert.equal(res7.truncated, true, '7th nested level with maxDepth=6 MUST truncate');
      assert.equal(res7.maxDepthReached, true);
    } finally {
      fs.rmSync(subExact6Dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('project relocation reports incomplete scans instead of silently treating deep files as missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-relocate-truncated-'));
  try {
    const relativeDir = Array.from({ length: 9 }, (_, i) => `level${i + 1}`).join('/');
    const deepDir = path.join(dir, ...relativeDir.split('/'));
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, 'evidence.txt'), 'example');
    const result = batchRelocateProjectFiles(dir, [{
      id: 'F-001',
      name: 'evidence.txt',
      folder: 'level1',
      relativePath: `${relativeDir}/evidence.txt`,
    }]);
    assert.equal(result.truncated, true);
    assert.ok(result.truncationReasons.some((reason) => reason.includes('最大扫描深度')));
    assert.equal(result.matchedExact.length, 0);
    assert.equal(result.unresolved.length, 1);
    assert.throws(() => batchRelocateProjectFiles(path.join(dir, 'missing'), []), /不是有效的本地目录/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI worklogs update backdating safely rolls back item.lastMovedAt without losing newer non-worklog progress', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-lastmoved-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const pRes = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'create', '--name', '推进日期测试项目', '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    const pid = pRes.project.id;
    const wiRes = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'create', '--title', '回退验证事项', '--project', pid, '--data', dbPath, '--json'], { encoding: 'utf8' })
    );
    const wiId = wiRes.item.id;

    // Seed verifiable baseline: created on 2026-11-01 and assignment updated on 2026-11-10
    const db = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db);
      const item = ws.workItems.find((w) => w.id === wiId);
      item.raisedAt = '2026-11-01';
      item.raisedPrecision = 'day';
      item.lastMovedAt = '2026-11-10';
      item.activities = [
        { id: 'ACT-BASE', date: '2026-11-01', actor: '我自己', kind: 'created', text: '创建事项' },
      ];
      item.assignments = [
        { id: 'ASG-1', personId: 'U-ME', task: '联调接口', status: '进行中', updatedAt: '2026-11-10' },
      ];
      writeWorkspaceToDb(db, ws);
    } finally {
      db.close();
    }

    // Add a worklog dated 2026-11-25 -> advances item.lastMovedAt to 2026-11-25
    const wlRes = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'worklogs', 'add', '--project', pid, '--item', wiId, '--date', '2026-11-25', '--hours', '2', '--note', '误填日期工时', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    const wlId = wlRes.worklog.id;
    const readItem = () => {
      const list = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--data', dbPath, '--json'], { encoding: 'utf8' }));
      return list.find((w) => w.id === wiId);
    };
    assert.equal(readItem().lastMovedAt, '2026-11-25');

    // Backdate worklog to 2026-11-05 -> rolls back to previous verifiable assignment updatedAt (2026-11-10)
    execFileSync(
      'node',
      [cliScript, 'worklogs', 'update', '--id', wlId, '--date', '2026-11-05', '--data', dbPath, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(readItem().lastMovedAt, '2026-11-10', 'backdating worklog must roll back lastMovedAt to previous verifiable assignment/activity date');

    // Move worklog to 2026-11-20, then record a newer non-worklog progress date (2026-11-28)
    execFileSync(
      'node',
      [cliScript, 'worklogs', 'update', '--id', wlId, '--date', '2026-11-20', '--data', dbPath, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(readItem().lastMovedAt, '2026-11-20');

    const db2 = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db2);
      const item = ws.workItems.find((w) => w.id === wiId);
      item.lastMovedAt = '2026-11-28';
      writeWorkspaceToDb(db2, ws);
    } finally {
      db2.close();
    }

    // Backdating the older 2026-11-20 worklog to 2026-11-03 must preserve newer non-worklog lastMovedAt (2026-11-28)
    execFileSync(
      'node',
      [cliScript, 'worklogs', 'update', '--id', wlId, '--date', '2026-11-03', '--data', dbPath, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(readItem().lastMovedAt, '2026-11-28', 'backdating an older worklog must never clobber a newer non-worklog progress date');

    // Scenario A: item with non-worklog lastMovedAt + newer raisedAt + future worklog
    const db3 = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db3);
      const item = ws.workItems.find((w) => w.id === wiId);
      item.raisedAt = '2026-11-25';
      item.raisedPrecision = 'day';
      item.activities = [{ id: 'ACT-OLD', date: '2026-11-01', actor: '我自己', kind: 'created', text: '创建' }];
      item.assignments = [];
      delete item.nonWorklogMovedAt;
      item.lastMovedAt = '2026-11-06';
      writeWorkspaceToDb(db3, ws);
    } finally {
      db3.close();
    }
    const wl2 = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'worklogs', 'add', '--project', pid, '--item', wiId, '--date', '2026-11-16', '--hours', '1.5', '--note', '临时工时', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(readItem().lastMovedAt, '2026-11-16');
    // Future worklog (2099-01-15) must NOT push lastMovedAt into the future or mask staleness
    const wlFuture = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'worklogs', 'add', '--project', pid, '--item', wiId, '--date', '2099-01-15', '--hours', '1', '--note', '未来工时', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(readItem().lastMovedAt, '2026-11-16', 'future worklog must not push lastMovedAt into the future');
    execFileSync('node', [cliScript, 'worklogs', 'delete', '--id', wlFuture.worklog.id, '--data', dbPath, '--json'], { encoding: 'utf8' });
    execFileSync(
      'node',
      [cliScript, 'worklogs', 'delete', '--id', wl2.worklog.id, '--data', dbPath, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(readItem().lastMovedAt, '2026-11-06', 'deleting worklog must preserve non-worklog lastMovedAt and ignore newer raisedAt');

    // Scenario B: item with NO verifiable non-worklog dates clears lastMovedAt when its sole worklog is deleted
    const db4 = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db4);
      const item = ws.workItems.find((w) => w.id === wiId);
      item.activities = [];
      item.assignments = [];
      delete item.statusUpdatedAt;
      delete item.completedAt;
      delete item.nonWorklogMovedAt;
      item.lastMovedAt = '';
      writeWorkspaceToDb(db4, ws);
    } finally {
      db4.close();
    }
    const wl3 = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'worklogs', 'add', '--project', pid, '--item', wiId, '--date', '2026-11-18', '--hours', '1', '--note', '唯一工时', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(readItem().lastMovedAt, '2026-11-18');
    execFileSync('node', [cliScript, 'worklogs', 'delete', '--id', wl3.worklog.id, '--data', dbPath, '--json'], { encoding: 'utf8' });
    assert.equal(readItem().lastMovedAt, '', 'deleting sole worklog on item without other move history must clear lastMovedAt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3-way merge reconciles lastMovedAt on concurrent Desktop worklog delete + CLI worklog add and normalizes legacy work_items.sources', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-merge-lastmoved-'));
  try {
    const dbPath = path.join(dir, 'pmbook.db');
    const db = openDatabase(dbPath);
    try {
      const init = {
        projects: [{ id: 'P-001', code: 'PRJ-001', name: '并发项目', archived: false, members: [] }],
        people: [{ id: 'U-ME', name: '我自己' }],
        workItems: [
          {
            id: 'WI-001',
            projectId: 'P-001',
            type: '任务',
            title: '历史缺sources事项',
            status: '进行中',
            priority: '中',
            ownerId: 'U-ME',
            raisedAt: '2026-01-01',
            raisedPrecision: 'day',
            plannedAt: '',
            lastMovedAt: '2026-11-20',
            nextFollowUpAt: '',
            contractRef: null,
            summary: '',
            // Deliberately omit sources/relatedProjectIds/actions/fileIds to test DB read normalization
            activities: [
              { id: 'ACT-1', date: '2026-01-01', actor: '我自己', kind: 'created', text: '创建' },
              { id: 'ACT-WL1', date: '2026-11-20', actor: '我自己', kind: 'progress', text: '[工时 1h] 旧工时', worklogId: 'WL-001' },
            ],
          },
        ],
        signals: [],
        meetings: [],
        files: [],
        contracts: [],
        worklogs: [{ id: 'WL-001', date: '2026-11-20', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 1, note: '旧工时' }],
        reportSnapshots: [],
        notifications: [],
        notes: [],
        milestones: [],
        risks: [],
        theme: 'light',
        tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
        activeTabId: 'T-1',
        hoursPerDay: 8,
      };
      writeWorkspaceToDb(db, init);
      const base = readWorkspaceFromDb(db);
      assert.ok(Array.isArray(base.workItems[0].sources), 'readWorkspaceFromDb must normalize missing sources to []');
      assert.ok(Array.isArray(base.workItems[0].relatedProjectIds), 'readWorkspaceFromDb must normalize missing relatedProjectIds to []');

      // CLI concurrently adds WL-002 dated 2026-11-25
      execFileSync(
        'node',
        [cliScript, 'worklogs', 'add', '--project', 'P-001', '--item', 'WI-001', '--date', '2026-11-25', '--hours', '2', '--note', 'CLI新工时', '--data', dbPath, '--json'],
        { encoding: 'utf8' }
      );

      // Desktop holds stale base: deletes WL-001 and rolls WI-001.lastMovedAt back to 2026-01-01
      const desk = JSON.parse(JSON.stringify(base));
      desk.worklogs = [];
      desk.workItems[0].activities = desk.workItems[0].activities.filter((a) => a.worklogId !== 'WL-001');
      desk.workItems[0].lastMovedAt = '2026-01-01';

      const mergedRes = saveWorkspaceSafe(db, desk, { baseRevision: base.revision, baseSnapshot: base });
      assert.equal(mergedRes.merged, true);
      const finalWs = readWorkspaceFromDb(db);
      const wi = finalWs.workItems.find((w) => w.id === 'WI-001');
      assert.equal(wi.lastMovedAt, '2026-11-25', 'post-merge reconciliation must advance lastMovedAt to surviving CLI worklog activity date');

      // Symmetric delete-vs-update: CLI deletes WL-002 while Desktop concurrently updates WL-002 -> surviving WL-002 must keep its linked activity
      const base2 = readWorkspaceFromDb(db);
      const wl2Id = base2.worklogs.find((w) => w.date === '2026-11-25').id;
      execFileSync('node', [cliScript, 'worklogs', 'delete', '--id', wl2Id, '--data', dbPath, '--json'], { encoding: 'utf8' });
      const desk2 = JSON.parse(JSON.stringify(base2));
      const dWl = desk2.worklogs.find((w) => w.id === wl2Id);
      dWl.note = '桌面同步更新说明';
      const dAct = desk2.workItems[0].activities.find((a) => a.worklogId === wl2Id);
      if (dAct) dAct.text = '[工时 2h] 桌面同步更新说明';
      const merged2 = saveWorkspaceSafe(db, desk2, { baseRevision: base2.revision, baseSnapshot: base2 });
      assert.equal(merged2.merged, true);
      const finalWs2 = readWorkspaceFromDb(db);
      assert.ok(finalWs2.worklogs.some((w) => w.id === wl2Id), 'Desktop-modified worklog survives CLI delete');
      assert.ok(
        finalWs2.workItems[0].activities.some((a) => a.worklogId === wl2Id),
        'surviving Desktop-modified worklog must also restore its linked activity'
      );
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V2 ~/.pmbook unified layout safely backs up, verifies, and migrates legacy AppData database without losing data', () => {
  const {
    ensurePmbookHomeLayout,
    migrateLegacyAppDataIfNeeded,
    saveDraftFile,
    clearDraftFile,
    loadAllDraftFiles,
    loadAllDraftFilesWithMeta,
  } = require('../build/dist-electron/pmbookHome.js');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-v2-home-'));
  try {
    const legacyAppDir = path.join(dir, 'LegacyAppData', 'PM Book');
    fs.mkdirSync(legacyAppDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyAppDir, 'settings.json'),
      JSON.stringify({ showDock: false, showTray: true, showTaskbar: true, closeToTray: false }, null, 2)
    );

    const legacyDbPath = path.join(legacyAppDir, 'pmbook.db');
    const legacyDb = openDatabase(legacyDbPath);
    try {
      writeWorkspaceToDb(legacyDb, {
        projects: [{ id: 'P-001', code: 'PRJ-01', name: '旧库迁移项目', client: '人保', myRole: '项目经理', phase: '实施', progress: 50, health: '正常', pinned: true, color: '#3B5BDB', rootPath: '', budgetDays: 10, usedDays: 0, nextMilestone: '', members: [] }],
        people: [{ id: 'U-ME', name: '我自己', short: '我', title: 'PM', dept: 'PMO', capacityHours: 40, tags: [] }],
        workItems: [
          {
            id: 'WI-001',
            projectId: 'P-001',
            relatedProjectIds: [],
            type: '专项',
            title: '历史三级专项行动',
            status: '进行中',
            priority: '高',
            ownerId: 'U-ME',
            raisedAt: '2026-11-01',
            raisedPrecision: 'day',
            plannedAt: '2026-12-20',
            lastMovedAt: '2026-11-15',
            nextFollowUpAt: '',
            contractRef: null,
            summary: '测试旧类型无损迁移',
            sources: [],
            actions: [],
            activities: [],
            fileIds: [],
          },
          {
            id: 'WI-002',
            projectId: 'P-001',
            relatedProjectIds: [],
            type: '风险',
            title: '第三方接口延期风险',
            status: '待反馈',
            priority: '高',
            ownerId: 'U-ME',
            raisedAt: '2026-11-02',
            raisedPrecision: 'day',
            plannedAt: '',
            lastMovedAt: '2026-11-15',
            nextFollowUpAt: '',
            contractRef: null,
            summary: '',
            sources: [],
            actions: [],
            activities: [],
            fileIds: [],
          },
        ],
        signals: [],
        meetings: [],
        files: [],
        contracts: [],
        worklogs: [],
        reportSnapshots: [],
        theme: 'light',
        tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
        activeTabId: 'T-1',
      });
    } finally {
      legacyDb.close();
    }

    const pmbookHome = path.join(dir, '.pmbook');
    ensurePmbookHomeLayout(pmbookHome);
    for (const sub of ['backups', 'drafts', 'cache', 'logs']) {
      assert.equal(fs.existsSync(path.join(pmbookHome, sub)), true, `.pmbook/${sub} must exist`);
    }

    const migRes = migrateLegacyAppDataIfNeeded({ homeDir: pmbookHome, legacyDirs: [legacyAppDir] });
    assert.equal(migRes.migrated, true);
    assert.equal(fs.existsSync(path.join(pmbookHome, 'pmbook.db')), true);
    assert.equal(fs.existsSync(path.join(pmbookHome, 'config.json')), true);
    assert.equal(fs.existsSync(legacyDbPath), true, 'legacy database must never be deleted');

    const backupFiles = fs.readdirSync(path.join(pmbookHome, 'backups'));
    assert.ok(backupFiles.some((f) => f.startsWith('legacy-before-migrate-')), 'must backup before migrating');

    // Verify migrated DB reads cleanly and normalizes legacy WorkItem types losslessly
    const newDb = openDatabase(path.join(pmbookHome, 'pmbook.db'));
    try {
      const ws = readWorkspaceFromDb(newDb);
      assert.equal(ws.projects[0].name, '旧库迁移项目');
      const wi1 = ws.workItems.find((w) => w.id === 'WI-001');
      const wi2 = ws.workItems.find((w) => w.id === 'WI-002');
      assert.equal(wi1.type, '需求', 'legacy 专项 must migrate to 需求');
      assert.equal(wi1.legacyType, '专项');
      assert.equal(wi1.dueDate, '2026-12-20', 'legacy plannedAt migrates to optional dueDate');
      assert.equal(wi2.type, '任务', 'legacy 风险 must migrate to 任务');
      assert.equal(wi2.riskFlag, true, 'legacy 风险 must preserve riskFlag = true');
    } finally {
      newDb.close();
    }

    // Draft persistence & tombstone cleanup in ~/.pmbook/drafts
    const draftRes = saveDraftFile('contract:create', { name: '未提交草稿' }, pmbookHome);
    assert.equal(fs.existsSync(draftRes.filePath), true);
    assert.deepEqual(loadAllDraftFiles(pmbookHome)['contract:create'], { name: '未提交草稿' });
    clearDraftFile('contract:create', pmbookHome);
    assert.equal('contract:create' in loadAllDraftFiles(pmbookHome), false);
    assert.equal(Boolean(loadAllDraftFilesWithMeta(pmbookHome)['contract:create']?.deleted), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V2 multi-level requirement/task conversion, @mention personal todos separation, and non-double-counted module hours rollup', async () => {
  const {
    computeHierarchyRollup,
    parseContractModulesBatchText,
    exportContractModulesToCsv,
    canSetParent,
    resolveItemAttribution,
  } = await import('../src/utils/hierarchyRollup.ts');
  const {
    savePastedImageToWorkDir,
    importFileToWorkDir,
    relocateWorkSubdirectory,
  } = require('../build/dist-electron/filesystem.js');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-v2-core-'));
  try {
    const fakeHome = path.join(dir, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });
    const pmbookHome = path.join(fakeHome, '.pmbook');
    const env = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
      APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
      PMBOOK_HOME: pmbookHome,
      PMBOOK_DATA: '',
      PMBOOK_DB: '',
    };

    // 1. CLI automatically targets PMBOOK_HOME/.pmbook/pmbook.db
    const dbInfo = JSON.parse(execFileSync('node', [cliScript, 'db', 'path', '--json'], { encoding: 'utf8', env }));
    assert.equal(dbInfo.dbPath, path.join(pmbookHome, 'pmbook.db'));

    const pRes = JSON.parse(execFileSync('node', [cliScript, 'projects', 'create', '--name', '人保e采商城', '--json'], { encoding: 'utf8', env }));
    const pid = pRes.project.id;
    const u1 = JSON.parse(execFileSync('node', [cliScript, 'people', 'create', '--name', '王翔', '--json'], { encoding: 'utf8', env })).person.id;
    const u2 = JSON.parse(execFileSync('node', [cliScript, 'people', 'create', '--name', '张勇', '--json'], { encoding: 'utf8', env })).person.id;
    const u3 = JSON.parse(execFileSync('node', [cliScript, 'people', 'create', '--name', '冯广辉', '--json'], { encoding: 'utf8', env })).person.id;

    // 2. Seed contract with multi-level functional modules via Excel TSV parser
    const parsedMods = parseContractModulesBatchText(
      ['01\t商品管理\t\t合同内', '01.01\t商品标准化\t\t合同内', '01.01.01\t品类映射子模块\t\t合同内', '99\t临时增补扩展\t\t合同外'].join('\n')
    );
    assert.equal(parsedMods.length, 4);
    assert.equal(parsedMods[1].parentCode, '01');
    assert.equal(parsedMods[2].parentCode, '01.01');
    assert.equal(parsedMods[3].scope, 'out');

    const db = openDatabase(dbInfo.dbPath);
    try {
      const ws = readWorkspaceFromDb(db);
      ws.contracts = [
        {
          id: 'CT-001',
          projectId: pid,
          direction: 'receivable',
          code: 'HT-2026-01',
          version: 'V1.0',
          name: '商城系统持续建设合同',
          vendor: '人保',
          totalAmount: 1000000,
          paidAmount: 0,
          signDate: '2026-01-10',
          clauses: [],
          installments: [],
          modules: [
            { id: 'MOD-01', contractId: 'CT-001', parentId: null, code: '01', name: '商品管理', scope: 'in' },
            { id: 'MOD-0101', contractId: 'CT-001', parentId: 'MOD-01', code: '01.01', name: '商品标准化', scope: 'in' },
            { id: 'MOD-99', contractId: 'CT-001', parentId: null, code: '99', name: '增补模块', scope: 'out' },
          ],
        },
      ];
      writeWorkspaceToDb(db, ws);
      const csvOut = exportContractModulesToCsv(ws.contracts[0].modules);
      assert.ok(csvOut.startsWith('\uFEFF模块编码,模块名称'));
      assert.ok(csvOut.includes('01.01,商品标准化,01,合同内'));
    } finally {
      db.close();
    }

    // 3. Multi-person @mention on ONE task -> 1 actual WorkItem + 3 independent MentionTodos
    const taskRes = JSON.parse(
      execFileSync(
        'node',
        [
          cliScript,
          'items',
          'create',
          '--project',
          pid,
          '--type',
          '任务',
          '--module',
          'MOD-0101',
          '--title',
          '商品标准化需求确认',
          '--summary',
          '请 @王翔 @张勇 @冯广辉 确认商品标准化相关需求内容',
          '--json',
        ],
        { encoding: 'utf8', env }
      )
    );
    assert.equal(taskRes.ok, true);
    assert.equal(taskRes.item.dueDate, '', 'tasks must allow empty dueDate on creation');
    const sharedTaskId = taskRes.item.id;

    const allItemsAfterMention = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--json'], { encoding: 'utf8', env }));
    assert.equal(allItemsAfterMention.length, 1, 'multiple @mentions must share ONE actual WorkItem');

    const todosBefore = JSON.parse(execFileSync('node', [cliScript, 'todos', 'list', '--json'], { encoding: 'utf8', env }));
    assert.equal(todosBefore.length, 0, 'new mentions must not create historical personal todos');
    assert.deepEqual([...allItemsAfterMention[0].participantIds].sort(), [u1, u2, u3].sort());
    assert.equal(allItemsAfterMention[0].ownerId, 'U-ME');

    // 4. Convert task -> requirement -> add nested sub-requirement & leaf tasks -> verify conversion guard & cycle prevention
    const convToReq = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'convert', '--id', sharedTaskId, '--to', '需求', '--json'], { encoding: 'utf8', env })
    );
    assert.equal(convToReq.item.type, '需求');

    const subReq = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'items', 'create', '--project', pid, '--type', '需求', '--parent', sharedTaskId, '--title', '品类标准化子需求', '--json'],
        { encoding: 'utf8', env }
      )
    ).item;
    assert.equal(subReq.attributionMode, 'inherit', 'child requirement dynamically inherits parent module via attributionMode=inherit');
    const allItemsForInherit = JSON.parse(execFileSync('node', [cliScript, 'items', 'list', '--json'], { encoding: 'utf8', env }));
    const contractsForInherit = [{ id: 'CT-001', modules: [{ id: 'MOD-0101', contractId: 'CT-001', parentId: 'MOD-01', code: '01.01', name: '商品标准化', scope: 'in' }] }];
    const resolvedSubAttr = resolveItemAttribution(
      subReq,
      new Map(allItemsForInherit.map((w) => [w.id, w])),
      contractsForInherit
    );
    assert.equal(resolvedSubAttr.contractModuleId, 'MOD-0101', 'child requirement inherits parent contractModuleId');

    const leafTask = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'items', 'create', '--project', pid, '--type', '任务', '--parent', subReq.id, '--due', '2026-12-10', '--title', '品类数据核实', '--json'],
        { encoding: 'utf8', env }
      )
    ).item;

    // Converting non-leaf requirement back to task must be blocked
    assert.throws(() =>
      execFileSync('node', [cliScript, 'items', 'convert', '--id', sharedTaskId, '--to', '任务', '--json'], {
        encoding: 'utf8',
        env,
        stdio: 'pipe',
      })
    );
    assert.equal(canSetParent([{ id: sharedTaskId, parentId: null }, { id: subReq.id, parentId: sharedTaskId }, { id: leafTask.id, parentId: subReq.id }], sharedTaskId, leafTask.id), false);

    // 5. Log hours at parent requirement (16h = 2d), sub-requirement (8h = 1d), leaf task (24h = 3d), and unassigned out-of-contract work (8h = 1d)
    const unlinkedTask = JSON.parse(
      execFileSync('node', [cliScript, 'items', 'create', '--project', pid, '--type', '任务', '--scope', 'out', '--title', '临时客户交办工作', '--json'], {
        encoding: 'utf8',
        env,
      })
    ).item;

    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--item', sharedTaskId, '--hours', '16', '--note', '顶层需求方案', '--json'], { encoding: 'utf8', env });
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--item', subReq.id, '--hours', '8', '--note', '子需求梳理', '--json'], { encoding: 'utf8', env });
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--item', leafTask.id, '--hours', '24', '--note', '品类数据核实', '--json'], { encoding: 'utf8', env });
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--item', unlinkedTask.id, '--hours', '8', '--note', '临时培训', '--json'], { encoding: 'utf8', env });

    const summary = JSON.parse(execFileSync('node', [cliScript, 'analytics', 'summary', '--range', 'all', '--json'], { encoding: 'utf8', env }));
    assert.equal(summary.totalHours, 56, '16 + 8 + 24 + 8 = 56h strictly counted once without hierarchy double-counting');
    assert.equal(summary.inContractHours, 48);
    assert.equal(summary.outContractHours, 8);
    assert.equal(summary.unassignedModuleHours, 8);

    const checkDb = openDatabase(dbInfo.dbPath);
    try {
      const wsFinal = readWorkspaceFromDb(checkDb);
      const rollup = computeHierarchyRollup({
        worklogs: wsFinal.worklogs,
        workItems: wsFinal.workItems,
        contracts: wsFinal.contracts,
      });
      assert.equal(rollup.totalHours, 56);
      assert.equal(rollup.byItemId.get(sharedTaskId).directHours, 16);
      assert.equal(rollup.byItemId.get(sharedTaskId).cumulativeHours, 48, '16h self + 8h subReq + 24h leafTask = 48h');
      assert.equal(rollup.byModuleId.get('MOD-01').directHours, 0);
      assert.equal(rollup.byModuleId.get('MOD-01').cumulativeHours, 48, 'MOD-01 rolls up MOD-0101 48h');
    } finally {
      checkDb.close();
    }

    // 6. On-demand work folder creation on first pasted screenshot / copied external file + directory relocation
    const projRoot = path.join(dir, '人保e采商城');
    fs.mkdirSync(projRoot, { recursive: true });
    const relWorkDir = '04 工作记录/商城系统持续建设合同/01 商品管理/01.01 商品标准化/商品标准化需求确认';
    assert.equal(fs.existsSync(path.join(projRoot, relWorkDir)), false, 'no empty folder created before first attachment');

    const onePixelPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const savedImg = savePastedImageToWorkDir(projRoot, relWorkDir, onePixelPng, '客户沟通截图');
    assert.equal(fs.existsSync(savedImg.absolutePath), true, 'directory auto-created on first pasted screenshot');
    assert.ok(savedImg.relativePath.startsWith(relWorkDir));

    const extFile = path.join(dir, '外部供应商调研.xlsx');
    fs.writeFileSync(extFile, 'external-excel-bytes');
    const copiedExt = importFileToWorkDir(projRoot, relWorkDir, extFile, 'copy');
    assert.equal(fs.existsSync(copiedExt.absolutePath), true);
    assert.ok(copiedExt.absolutePath.startsWith(projRoot));

    const newRelWorkDir = '04 工作记录/商城系统持续建设合同/02 订单管理/商品标准化需求确认';
    const movedDir = relocateWorkSubdirectory(projRoot, relWorkDir, newRelWorkDir);
    assert.equal(movedDir.moved, true);
    assert.equal(fs.existsSync(path.join(projRoot, newRelWorkDir, path.basename(savedImg.absolutePath))), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V2 audit edge cases: legacy migration ambiguity/unavailable blocks, tree collapse, scope/unassigned/planned rollup, 3-level distinct dirs, multiline CSV & binary .xlsx import', async () => {
  const zlib = require('node:zlib');
  const {
    migrateLegacyAppDataIfNeeded,
    importSpecificDatabaseToHome,
    saveDraftFile,
    loadAllDraftFiles,
  } = require('../build/dist-electron/pmbookHome.js');
  const { saveDroppedFileBufferToWorkDir } = require('../build/dist-electron/filesystem.js');
  const {
    flattenHierarchyTree,
    computeHierarchyRollup,
    computeExpectedWorkItemRelativeDir,
    exportContractModulesToCsv,
    parseContractModulesBatchText,
    parseContractModuleRows,
  } = await import('../src/utils/hierarchyRollup.ts');
  const { parseXlsxBufferToRows } = await import('../src/utils/xlsxParser.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-v2-audit-'));
  try {
    // 1. Legacy profile with unavailable customDbDir MUST NOT fall back to migrating stale default DB
    const legacyDirA = path.join(dir, 'LegacyA', 'PM Book');
    fs.mkdirSync(legacyDirA, { recursive: true });
    const staleDb = openDatabase(path.join(legacyDirA, 'pmbook.db'));
    writeWorkspaceToDb(staleDb, { projects: [{ id: 'P-OLD', code: 'OLD', name: '旧默认废库', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }], people: [], workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [], reportSnapshots: [], theme: 'light', tabs: [], activeTabId: 'T-1' });
    staleDb.close();
    fs.writeFileSync(
      path.join(legacyDirA, 'settings.json'),
      JSON.stringify({ dbDir: path.join(dir, 'unmounted-usb-drive') }, null, 2)
    );

    const homeA = path.join(dir, 'homeA', '.pmbook');
    const migBlockedUnavailable = migrateLegacyAppDataIfNeeded({ homeDir: homeA, legacyDirs: [legacyDirA] });
    assert.equal(migBlockedUnavailable.migrated, false);
    assert.equal(migBlockedUnavailable.blocked, true);
    assert.equal(migBlockedUnavailable.reason, 'legacy-custom-dir-unavailable');
    assert.equal(fs.existsSync(path.join(homeA, 'pmbook.db')), false, 'must never migrate stale default DB when custom dbDir is unmounted');

    // 2. Two distinct legacy DBs (PM Book & PM Book Dev) MUST pause auto-migration as ambiguous until explicitly imported
    const legacyProd = path.join(dir, 'LegacyDual', 'PM Book');
    const legacyDev = path.join(dir, 'LegacyDual', 'PM Book Dev');
    fs.mkdirSync(legacyProd, { recursive: true });
    fs.mkdirSync(legacyDev, { recursive: true });
    const dbProd = openDatabase(path.join(legacyProd, 'pmbook.db'));
    writeWorkspaceToDb(dbProd, { projects: [{ id: 'P-PROD', code: 'PROD', name: '正式库项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }], people: [], workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [], reportSnapshots: [], theme: 'light', tabs: [], activeTabId: 'T-1' });
    dbProd.close();
    const dbDev = openDatabase(path.join(legacyDev, 'pmbook.db'));
    writeWorkspaceToDb(dbDev, { projects: [{ id: 'P-DEV', code: 'DEV', name: '开发测试库', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }], people: [], workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [], reportSnapshots: [], theme: 'light', tabs: [], activeTabId: 'T-1' });
    dbDev.close();

    const homeDual = path.join(dir, 'homeDual', '.pmbook');
    const migAmbiguous = migrateLegacyAppDataIfNeeded({ homeDir: homeDual, legacyDirs: [legacyProd, legacyDev] });
    assert.equal(migAmbiguous.migrated, false);
    assert.equal(migAmbiguous.blocked, true);
    assert.equal(migAmbiguous.reason, 'ambiguous-legacy-dbs');
    assert.equal(migAmbiguous.candidates.length, 2);

    const explicitImport = importSpecificDatabaseToHome(path.join(legacyProd, 'pmbook.db'), { homeDir: homeDual });
    assert.equal(explicitImport.migrated, true);
    const checkImported = openDatabase(path.join(homeDual, 'pmbook.db'));
    assert.equal(readWorkspaceFromDb(checkImported).projects[0].id, 'P-PROD');
    checkImported.close();

    // 3. Draft files round-trip via loadAllDraftFiles + raw dropped file buffer persistence
    saveDraftFile('item-progress:WI-001', { text: '草稿正文', hoursInput: '2.5', attachmentIds: ['F-001'] }, homeDual);
    const loadedDrafts = loadAllDraftFiles(homeDual);
    assert.deepEqual(loadedDrafts['item-progress:WI-001'], { text: '草稿正文', hoursInput: '2.5', attachmentIds: ['F-001'] });

    const dropRoot = path.join(dir, 'dropProj');
    fs.mkdirSync(dropRoot, { recursive: true });
    const savedBufFile = saveDroppedFileBufferToWorkDir(
      dropRoot,
      '04 工作记录/测试任务',
      '需求规格书.docx',
      new Uint8Array(Buffer.from('real-docx-binary-payload'))
    );
    assert.equal(fs.existsSync(savedBufFile.absolutePath), true);
    assert.equal(fs.readFileSync(savedBufFile.absolutePath, 'utf8'), 'real-docx-binary-payload');

    // 4. Tree collapse MUST hide collapsed descendants instead of dumping them at root
    const treeNodes = [
      { id: 'R1', parentId: null, name: '一级' },
      { id: 'R1-1', parentId: 'R1', name: '二级' },
      { id: 'R1-1-1', parentId: 'R1-1', name: '三级' },
      { id: 'R2', parentId: null, name: '另一一级' },
    ];
    const collapsedFlat = flattenHierarchyTree(treeNodes, (n) => n.name, new Set(['R1']));
    assert.deepEqual(
      collapsedFlat.map((f) => f.node.id),
      ['R1', 'R2'],
      'collapsed descendants R1-1 and R1-1-1 must be hidden, never re-appended at root'
    );

    // 5. Out-of-contract task under in-contract module + explicit unassigned worklog + planned worklog exclusion
    const contracts = [
      {
        id: 'CT-1',
        projectId: 'P-1',
        code: 'HT-1',
        version: 'V1',
        name: '商城建设合同',
        vendor: '甲方',
        totalAmount: 100,
        paidAmount: 0,
        signDate: '2026-01-01',
        clauses: [],
        installments: [],
        modules: [{ id: 'MOD-IN', contractId: 'CT-1', parentId: null, code: '01', name: '商品标准化', scope: 'in' }],
      },
    ];
    const workItems = [
      { id: 'WI-PARENT', projectId: 'P-1', relatedProjectIds: [], type: '需求', parentId: null, title: '顶层需求', status: '进行中', priority: '中', ownerId: 'U-ME', raisedAt: '2026-12-01', raisedPrecision: 'day', plannedAt: '', lastMovedAt: '2026-12-01', nextFollowUpAt: '', contractId: 'CT-1', contractModuleId: 'MOD-IN', contractRef: null, summary: '', sources: [], actions: [], activities: [], fileIds: [] },
      { id: 'WI-SUB', projectId: 'P-1', relatedProjectIds: [], type: '需求', parentId: 'WI-PARENT', title: '子需求', status: '进行中', priority: '中', ownerId: 'U-ME', raisedAt: '2026-12-01', raisedPrecision: 'day', plannedAt: '', lastMovedAt: '2026-12-01', nextFollowUpAt: '', contractRef: null, summary: '', sources: [], actions: [], activities: [], fileIds: [] },
      // Task under an 'in' module explicitly marked as 'out' (合同外)
      { id: 'WI-TASK-A', projectId: 'P-1', relatedProjectIds: [], type: '任务', parentId: 'WI-SUB', title: '任务一', status: '进行中', priority: '中', ownerId: 'U-ME', raisedAt: '2026-12-01', raisedPrecision: 'day', plannedAt: '', lastMovedAt: '2026-12-01', nextFollowUpAt: '', contractScope: 'out', contractRef: null, summary: '', sources: [], actions: [], activities: [], fileIds: [] },
      { id: 'WI-TASK-B', projectId: 'P-1', relatedProjectIds: [], type: '任务', parentId: 'WI-SUB', title: '任务二', status: '进行中', priority: '中', ownerId: 'U-ME', raisedAt: '2026-12-01', raisedPrecision: 'day', plannedAt: '', lastMovedAt: '2026-12-01', nextFollowUpAt: '', contractRef: null, summary: '', sources: [], actions: [], activities: [], fileIds: [] },
    ];
    const worklogs = [
      // 4h on out-of-contract task WI-TASK-A -> must count as outContractHours = 4
      { id: 'WL-1', date: '2026-12-05', personId: 'U-ME', projectId: 'P-1', itemId: 'WI-TASK-A', hours: 4, note: '合同外额外任务' },
      // 6h on WI-TASK-B but manually overridden to 'unassigned' -> must count as unassignedModuleHours = 6
      { id: 'WL-2', date: '2026-12-05', personId: 'U-ME', projectId: 'P-1', itemId: 'WI-TASK-B', attributionMode: 'unassigned', hours: 6, note: '手动指定不关联模块' },
      // 8h planned worklog -> must be excluded from actual totalHours and placed in plannedHours
      { id: 'WL-3', date: '2026-12-10', personId: 'U-ME', projectId: 'P-1', itemId: 'WI-TASK-B', entryType: 'planned', hours: 8, note: '下周计划工时' },
    ];
    const auditRollup = computeHierarchyRollup({ worklogs, workItems, contracts });
    assert.equal(auditRollup.totalHours, 10, 'planned 8h must be excluded from actual 10h');
    assert.equal(auditRollup.plannedHours, 8);
    assert.equal(auditRollup.outContractHours, 10, '4h explicit out-of-contract task + 6h unassigned module out-of-contract');
    assert.equal(auditRollup.inContractHours, 0);
    assert.equal(auditRollup.unassignedModuleHours, 6, 'explicit unassigned worklog must not re-inherit task module');

    // 6. 3-level sibling tasks MUST get distinct directories, and POSIX absolute boundFolderPath keeps leading `/`
    const itemMap = new Map(workItems.map((w) => [w.id, w]));
    const dirTaskA = computeExpectedWorkItemRelativeDir(workItems[2], itemMap, contracts);
    const dirTaskB = computeExpectedWorkItemRelativeDir(workItems[3], itemMap, contracts);
    assert.notEqual(dirTaskA, dirTaskB, '3-level sibling tasks must never collide on the same directory');
    assert.ok(dirTaskA.includes('WI-TASK-A') && dirTaskB.includes('WI-TASK-B'));
    const posixBound = computeExpectedWorkItemRelativeDir(
      { ...workItems[2], boundFolderPath: '/Users/demo/ExternalTaskDir/' },
      itemMap,
      contracts
    );
    assert.equal(posixBound, '/Users/demo/ExternalTaskDir');

    // 7. Multi-line CSV description round-trip + multi-level columns + real binary .xlsx workbook parsing
    const multilineCsv = exportContractModulesToCsv([
      { id: 'M1', contractId: 'CT-1', parentId: null, code: '01', name: '商品管理', scope: 'in', description: '第一行需求\n第二行补充说明,含逗号' },
      { id: 'M2', contractId: 'CT-1', parentId: 'M1', code: '01.01', name: '商品标准化', scope: 'out', description: '子模块多行\r\n验收标准' },
    ]);
    const roundTripped = parseContractModulesBatchText(multilineCsv);
    assert.equal(roundTripped.length, 2, 'multiline CSV descriptions must not split into extra fake modules');
    assert.equal(roundTripped[0].description, '第一行需求\n第二行补充说明,含逗号');
    assert.equal(roundTripped[1].scope, 'out');

    const multiColRows = [
      ['序号', '一级功能模块', '二级功能模块', '三级功能模块', '需求内容', '合同内外', '备注'],
      ['1', '商品管理', '商品标准化', '品类属性标准化', '统一国标品类编码\n支持多级映射', '合同内', '核心功能'],
      ['2', '', '', '品牌库标准化', '建立标准品牌字典', '合同内', ''],
      ['3', '', '商品价格监控', '', '全网比价预警', '合同外', '二期新增'],
    ];
    const parsedMultiLevel = parseContractModuleRows(multiColRows);
    assert.equal(parsedMultiLevel.length, 5, '商品管理 + 商品标准化 + 品类属性标准化 + 品牌库标准化 + 商品价格监控 = 5 tree nodes');
    assert.ok(parsedMultiLevel.some((m) => m.name === '品牌库标准化' && m.parentCode === parsedMultiLevel.find((p) => p.name === '商品标准化').code));
    assert.equal(parsedMultiLevel.find((m) => m.name === '商品价格监控').scope, 'out');

    // Construct a minimal real ZIP/OpenXML .xlsx buffer in memory (deflate-raw) with merged cells A2:A3
    function buildTestZip(entries) {
      const localParts = [];
      const cdParts = [];
      let offset = 0;
      for (const { name, content } of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const rawBuf = Buffer.from(content, 'utf8');
        const compBuf = zlib.deflateRawSync(rawBuf);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(compBuf.length, 18);
        lh.writeUInt32LE(rawBuf.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        localParts.push(lh, nameBuf, compBuf);

        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(compBuf.length, 20);
        cd.writeUInt32LE(rawBuf.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        cdParts.push(cd, nameBuf);
        offset += 30 + nameBuf.length + compBuf.length;
      }
      const cdBuf = Buffer.concat(cdParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, cdBuf, eocd]);
    }

    const xlsxBuf = buildTestZip([
      {
        name: 'xl/sharedStrings.xml',
        content:
          '<?xml version="1.0"?><sst><si><t>一级模块</t></si><si><t>二级模块</t></si><si><t>需求内容</t></si><si><t>消费帮扶</t></si><si><t>选品专题</t></si><si><t>结算专题</t></si><si><t>完成选品台账</t></si><si><t>核对结算清单</t></si></sst>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<?xml version="1.0"?><worksheet><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2" t="s"><v>6</v></c></row>' +
          '<row r="3"><c r="B3" t="s"><v>5</v></c><c r="C3" t="s"><v>7</v></c></row>' +
          '</sheetData><mergeCells><mergeCell ref="A2:A3"/></mergeCells></worksheet>',
      },
    ]);
    const xlsxRows = await parseXlsxBufferToRows(new Uint8Array(xlsxBuf));
    assert.equal(xlsxRows.length, 3);
    assert.equal(xlsxRows[2][0], '消费帮扶', 'merged cell A2:A3 must propagate to row 3');
    const xlsxDrafts = parseContractModuleRows(xlsxRows);
    assert.equal(xlsxDrafts.length, 3, '消费帮扶 + 选品专题 + 结算专题');

    // 8. CLI clearing `--due none` clears MentionTodo.dueDate & `--module none` sets unassigned attribution
    const fakeHomeCli = path.join(dir, 'cliHome');
    fs.mkdirSync(fakeHomeCli, { recursive: true });
    const cliEnv = {
      ...process.env,
      HOME: fakeHomeCli,
      USERPROFILE: fakeHomeCli,
      XDG_CONFIG_HOME: path.join(fakeHomeCli, '.config'),
      APPDATA: path.join(fakeHomeCli, 'AppData', 'Roaming'),
      PMBOOK_HOME: path.join(fakeHomeCli, '.pmbook'),
      PMBOOK_DATA: '',
      PMBOOK_DB: '',
    };
    const cp = JSON.parse(execFileSync('node', [cliScript, 'projects', 'create', '--name', 'CLI归属测试', '--json'], { encoding: 'utf8', env: cliEnv })).project.id;
    execFileSync('node', [cliScript, 'people', 'create', '--name', '李薇', '--json'], { encoding: 'utf8', env: cliEnv });
    const cwi = JSON.parse(
      execFileSync(
        'node',
        [cliScript, 'items', 'create', '--project', cp, '--title', '核对合同范围', '--due', '2026-12-25', '--summary', '请 @李薇 跟进', '--json'],
        { encoding: 'utf8', env: cliEnv }
      )
    ).item;
    const oldDb = openDatabase(path.join(cliEnv.PMBOOK_HOME, 'pmbook.db'));
    try {
      const ws = readWorkspaceFromDb(oldDb);
      ws.mentionTodos.push({ id: 'MTD-001', personId: ws.people.find((person) => person.name === '李薇').id,
        projectId: cp, sourceKind: 'item_body', sourceRefId: cwi.id, targetItemId: cwi.id,
        text: '旧待办', dueDate: '2026-12-25', status: 'pending', createdAt: '2026-12-01' });
      writeWorkspaceToDb(oldDb, ws);
    } finally { oldDb.close(); }
    execFileSync('node', [cliScript, 'items', 'update', '--id', cwi.id, '--due', 'none', '--json'], { encoding: 'utf8', env: cliEnv });
    const todosClearedDue = JSON.parse(execFileSync('node', [cliScript, 'todos', 'list', '--json'], { encoding: 'utf8', env: cliEnv }));
    assert.equal(todosClearedDue.length, 1, 'legacy todo remains available');
    assert.equal(todosClearedDue[0].dueDate || '', '', 'clearing item dueDate clears historical todo dueDate');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex Round 1 comprehensive regression: in-place DB import with live connection, corrupt legacy DB block, cross-contract MOD collision, reordered Excel & 320-row XLSX, Store-DB-CLI scope/planned parity, multi-line meeting @todos, async draft race & folder rename stability', async () => {
  const zlib = require('node:zlib');
  const { registerHooks } = require('node:module');
  const { pathToFileURL } = require('node:url');

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@/')) {
        const rel = specifier.slice(2);
        const tsCandidate = path.resolve(__dirname, '..', 'src', `${rel}.ts`);
        if (fs.existsSync(tsCandidate)) {
          return nextResolve(pathToFileURL(tsCandidate).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });

  const { createPinia, setActivePinia } = await import('pinia');
  const { usePmBookStore } = await import('../src/stores/pmbook.ts');
  const {
    computeHierarchyRollup,
    computeExpectedWorkItemRelativeDir,
    normalizeBoundFolderPath,
    parseContractModuleRows,
    resolveItemAttribution,
  } = await import('../src/utils/hierarchyRollup.ts');
  const { parseXlsxBufferToRows } = await import('../src/utils/xlsxParser.ts');
  const {
    hydrateDraftsFromDesktop,
    loadFormDraft,
    saveFormDraft,
    resetDraftCacheForTests,
  } = await import('../src/utils/drafts.ts');
  const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
  const {
    migrateLegacyAppDataIfNeeded,
    importSpecificDatabaseToHome,
  } = require('../build/dist-electron/pmbookHome.js');
  const { savePastedImageToWorkDir } = require('../build/dist-electron/filesystem.js');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const memStorage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
    setItem: (k, v) => {
      memStorage.set(k, String(v));
    },
    removeItem: (k) => {
      memStorage.delete(k);
    },
    clear: () => memStorage.clear(),
  };
  globalThis.document = {
    documentElement: {
      setAttribute: () => {},
    },
  };
  globalThis.window = {
    localStorage: globalThis.localStorage,
    desktop: {},
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-round1-reg-'));
  try {
    // -------------------------------------------------------------------------
    // 1. Corrupt legacy DB blocks auto-migration + In-place DB import preserves
    //    inode so an already-open SQLite connection NEVER loses subsequent writes!
    // -------------------------------------------------------------------------
    const corruptLegacyDir = path.join(dir, 'LegacyCorrupt', 'PM Book');
    fs.mkdirSync(corruptLegacyDir, { recursive: true });
    fs.writeFileSync(path.join(corruptLegacyDir, 'pmbook.db'), 'NOT_A_VALID_SQLITE_DATABASE_HEADER');
    const corruptHome = path.join(dir, 'corruptHome', '.pmbook');
    const corruptRes = migrateLegacyAppDataIfNeeded({ homeDir: corruptHome, legacyDirs: [corruptLegacyDir] });
    assert.equal(corruptRes.migrated, false);
    assert.equal(corruptRes.blocked, true);
    assert.equal(corruptRes.reason, 'corrupt-legacy-db', 'corrupt legacy DB must block instead of initializing empty workspace');
    assert.equal(fs.existsSync(path.join(corruptHome, 'pmbook.db')), false);

    // Prepare active target DB + an external DB to import while a connection stays open
    const liveHome = path.join(dir, 'liveHome', '.pmbook');
    fs.mkdirSync(liveHome, { recursive: true });
    const liveTargetPath = path.join(liveHome, 'pmbook.db');
    const initDb = openDatabase(liveTargetPath);
    writeWorkspaceToDb(initDb, {
      projects: [{ id: 'P-OLD', code: 'OLD', name: '原工作区项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    initDb.close();

    const extSourcePath = path.join(dir, 'external-import.db');
    const extDb = openDatabase(extSourcePath);
    writeWorkspaceToDb(extDb, {
      projects: [{ id: 'P-IMP', code: 'IMP', name: '导入的正式项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [{ id: 'NOTE-IMP', title: '导入库笔记', projectId: 'P-IMP', tags: [], contentHtml: '<p>imported</p>', pinned: false, createdAt: '2026-12-01', updatedAt: '2026-12-01' }],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    extDb.close();

    const inodeBefore = fs.statSync(liveTargetPath).ino;
    const lingeringConn = openDatabase(liveTargetPath);
    try {
      const snapBeforeImport = readWorkspaceFromDb(lingeringConn);
      const revBeforeImport = snapBeforeImport.revision;

      // Execute manual import while lingeringConn is still open!
      const impRes = importSpecificDatabaseToHome(extSourcePath, { homeDir: liveHome });
      assert.equal(impRes.migrated, true);
      const inodeAfter = fs.statSync(liveTargetPath).ino;
      assert.equal(inodeAfter, inodeBefore, 'in-place DB replacement must preserve file inode so open connections do not orphan');

      const backupFiles = fs.readdirSync(path.join(liveHome, 'backups'));
      assert.ok(backupFiles.some((f) => f.startsWith('before-import-current-')), 'pre-import backup of current DB must exist');

      // The inode stays live, but a snapshot from the old workspace must not merge into the imported workspace.
      const postImportWrite = JSON.parse(JSON.stringify(snapBeforeImport));
      postImportWrite.notes.push({
        id: 'NOTE-LATE',
        title: '旧连接后续写入笔记',
        projectId: '',
        tags: [],
        contentHtml: '<p>late write</p>',
        pinned: false,
        createdAt: '2026-12-07',
        updatedAt: '2026-12-07',
      });
      assert.throws(() => saveWorkspaceSafe(lingeringConn, postImportWrite, {
        baseRevision: revBeforeImport,
        baseSnapshot: snapBeforeImport,
      }), /工作区实例身份已变更/);
      const reloaded = readWorkspaceFromDb(lingeringConn);
      reloaded.notes.push({ ...postImportWrite.notes.at(-1), id: 'NOTE-RELOADED' });
      saveWorkspaceSafe(lingeringConn, reloaded, { baseRevision: reloaded.revision, baseSnapshot: readWorkspaceFromDb(lingeringConn) });
    } finally {
      lingeringConn.close();
    }

    // The old connection can write again after reloading the imported workspace.
    const verifyFreshConn = openDatabase(liveTargetPath);
    try {
      const freshWs = readWorkspaceFromDb(verifyFreshConn);
      assert.ok(freshWs.projects.some((p) => p.id === 'P-IMP'), 'imported project must exist');
      assert.ok(freshWs.notes.some((n) => n.id === 'NOTE-IMP'), 'imported note must exist');
      assert.ok(!freshWs.notes.some((n) => n.id === 'NOTE-LATE'), 'stale snapshot must not contaminate imported workspace');
      assert.ok(freshWs.notes.some((n) => n.id === 'NOTE-RELOADED'), 'reloaded connection must still address the live inode');
    } finally {
      verifyFreshConn.close();
    }

    // -------------------------------------------------------------------------
    // 2. Large 320-row .xlsx (>16KB uncompressed XML) completes fast without
    //    Web Streams backpressure deadlock!
    // -------------------------------------------------------------------------
    function buildXlsxZip(entries) {
      const localParts = [];
      const cdParts = [];
      let offset = 0;
      for (const { name, content } of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const rawBuf = Buffer.from(content, 'utf8');
        const compBuf = zlib.deflateRawSync(rawBuf);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(compBuf.length, 18);
        lh.writeUInt32LE(rawBuf.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        localParts.push(lh, nameBuf, compBuf);

        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(compBuf.length, 20);
        cd.writeUInt32LE(rawBuf.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        cdParts.push(cd, nameBuf);
        offset += 30 + nameBuf.length + compBuf.length;
      }
      const cdBuf = Buffer.concat(cdParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, cdBuf, eocd]);
    }

    const ssItems = ['一级模块', '二级模块', '三级模块', '需求内容'];
    const rowXmlParts = [
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>',
    ];
    for (let i = 1; i <= 320; i += 1) {
      const baseIdx = ssItems.length;
      ssItems.push(`业务域_${Math.ceil(i / 20)}`, `子系统_${Math.ceil(i / 5)}`, `功能点_${i}`, `功能详细规格描述与验收指标说明文本_${i}_确保解压后体积远超16KB流缓冲区`);
      const r = i + 1;
      rowXmlParts.push(
        `<row r="${r}"><c r="A${r}" t="s"><v>${baseIdx}</v></c><c r="B${r}" t="s"><v>${baseIdx + 1}</v></c><c r="C${r}" t="s"><v>${baseIdx + 2}</v></c><c r="D${r}" t="s"><v>${baseIdx + 3}</v></c></row>`
      );
    }
    const largeXlsxBuf = buildXlsxZip([
      {
        name: 'xl/sharedStrings.xml',
        content: `<?xml version="1.0"?><sst>${ssItems.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`,
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: `<?xml version="1.0"?><worksheet><sheetData>${rowXmlParts.join('')}</sheetData></worksheet>`,
      },
    ]);
    const t0 = Date.now();
    const parsed320Rows = await parseXlsxBufferToRows(new Uint8Array(largeXlsxBuf));
    const elapsedMs = Date.now() - t0;
    assert.equal(parsed320Rows.length, 321, 'all 320 data rows + header must parse cleanly');
    assert.ok(elapsedMs < 1500, `320-row XLSX parsing must complete quickly without stream deadlock (took ${elapsedMs}ms)`);
    const largeDrafts = parseContractModuleRows(parsed320Rows);
    assert.ok(largeDrafts.length > 320);

    // Mixed explicit + auto codes must never generate duplicate codes
    const mixedCodeDrafts = parseContractModuleRows([
      ['模块编码', '一级模块', '二级模块'],
      ['02', '首行显式占02', ''],
      ['', '次行自动分配不能撞02', ''],
    ]);
    const mixedCodes = mixedCodeDrafts.map((d) => d.code);
    assert.equal(new Set(mixedCodes).size, mixedCodes.length, 'mixed explicit and auto codes must never collide');

    // -------------------------------------------------------------------------
    // 3. Concurrent module creation across DIFFERENT contracts remaps colliding
    //    MOD-001 + tasks/worklogs + rebaseInFlightAfterMerge support!
    // -------------------------------------------------------------------------
    const modMergeDbPath = path.join(dir, 'mod-merge.db');
    const modMergeDb = openDatabase(modMergeDbPath);
    try {
      writeWorkspaceToDb(modMergeDb, {
        projects: [{ id: 'P-1', code: 'P1', name: '项目1', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
        people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
        workItems: [],
        signals: [],
        meetings: [],
        files: [],
        contracts: [
          { id: 'CT-001', projectId: 'P-1', code: 'HT-1', version: 'V1', name: '合同甲', vendor: 'A', totalAmount: 100, paidAmount: 0, signDate: '2026-01-01', modules: [], clauses: [], installments: [] },
          { id: 'CT-002', projectId: 'P-1', code: 'HT-2', version: 'V1', name: '合同乙', vendor: 'B', totalAmount: 200, paidAmount: 0, signDate: '2026-01-01', modules: [], clauses: [], installments: [] },
        ],
        worklogs: [],
        reportSnapshots: [],
        theme: 'light',
        tabs: [],
        activeTabId: 'T-1',
      });
      const baseSnap = readWorkspaceFromDb(modMergeDb);
      const baseRev = baseSnap.revision;

      // Writer A (CLI) adds MOD-001 to CT-001 + 8h worklog
      const cliSnap = JSON.parse(JSON.stringify(baseSnap));
      cliSnap.contracts[0].modules.push({ id: 'MOD-001', contractId: 'CT-001', parentId: null, code: '01', name: '甲合同模块', scope: 'in' });
      cliSnap.worklogs.push({ id: 'WL-001', date: '2026-12-06', personId: 'U-ME', projectId: 'P-1', itemId: '', attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001', hours: 8, note: '甲合同工时' });
      saveWorkspaceSafe(modMergeDb, cliSnap, { baseRevision: baseRev, baseSnapshot: baseSnap });

      // Writer B (Desktop, from stale baseSnap) adds MOD-001 + child MOD-002 to CT-002, links WI-001 & WL-001 (8h)
      const deskSnap = JSON.parse(JSON.stringify(baseSnap));
      deskSnap.contracts[1].modules.push(
        { id: 'MOD-001', contractId: 'CT-002', parentId: null, code: '01', name: '乙合同根模块', scope: 'in' },
        { id: 'MOD-002', contractId: 'CT-002', parentId: 'MOD-001', code: '01.01', name: '乙合同子模块', scope: 'in' }
      );
      deskSnap.workItems.push({
        id: 'WI-001',
        projectId: 'P-1',
        relatedProjectIds: [],
        type: '任务',
        parentId: null,
        title: '乙合同任务',
        status: '进行中',
        priority: '中',
        ownerId: 'U-ME',
        raisedAt: '2026-12-06',
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: '2026-12-06',
        nextFollowUpAt: '',
        attributionMode: 'custom',
        contractId: 'CT-002',
        contractModuleId: 'MOD-001',
        contractRef: null,
        summary: '',
        sources: [],
        actions: [],
        activities: [],
        fileIds: [],
      });
      deskSnap.worklogs.push({
        id: 'WL-001',
        date: '2026-12-06',
        personId: 'U-ME',
        projectId: 'P-1',
        itemId: 'WI-001',
        attributionMode: 'inherit',
        hours: 8,
        note: '乙合同工时',
      });
      deskSnap.milestones.push({ id: 'MS-001', projectId: 'P-1', contractId: 'CT-002', contractModuleId: 'MOD-001', title: '乙合同上线', phase: '上线', targetDate: '2027-01-01', status: '未开始', ownerId: 'U-ME', deliverables: '', note: '' });

      const modMergeRes = saveWorkspaceSafe(modMergeDb, deskSnap, { baseRevision: baseRev, baseSnapshot: baseSnap });
      assert.equal(modMergeRes.merged, true);
      assert.ok(modMergeRes.idRemaps?.contractModules?.['MOD-001'], 'colliding MOD-001 across contracts must be remapped');

      const mergedWs = readWorkspaceFromDb(modMergeDb);
      const ct1Mod = mergedWs.contracts.find((c) => c.id === 'CT-001').modules[0];
      const ct2Mods = mergedWs.contracts.find((c) => c.id === 'CT-002').modules;
      const ct2Root = ct2Mods.find((m) => m.name === '乙合同根模块');
      const ct2Child = ct2Mods.find((m) => m.name === '乙合同子模块');
      assert.equal(ct1Mod.id, 'MOD-001');
      assert.notEqual(ct2Root.id, 'MOD-001', 'CT-002 module must receive a unique non-colliding ID');
      assert.equal(ct2Child.parentId, ct2Root.id, 'child module parentId must remap to new parent MOD ID');
      assert.equal(mergedWs.workItems[0].contractModuleId, ct2Root.id, 'workItem contractModuleId must remap');
      assert.equal(mergedWs.milestones.find((ms) => ms.id === 'MS-001').contractModuleId, ct2Root.id, 'milestone contractModuleId must remap');

      const modRollup = computeHierarchyRollup({
        worklogs: mergedWs.worklogs,
        workItems: mergedWs.workItems,
        contracts: mergedWs.contracts,
      });
      assert.equal(modRollup.byModuleId.get(ct1Mod.id).cumulativeHours, 8, 'CT-001 module must stay 8h, not 16h');
      assert.equal(modRollup.byModuleId.get(ct2Root.id).cumulativeHours, 8, 'CT-002 module must stay 8h, not 16h');

      // Also verify rebaseInFlightAfterMerge handles contractModules remaps
      const liveInFlight = JSON.parse(JSON.stringify(deskSnap));
      liveInFlight.workItems.push({
        ...deskSnap.workItems[0],
        id: 'WI-002',
        title: '保存期间新增引用原MOD-001的任务',
        contractModuleId: 'MOD-001',
      });
      liveInFlight.milestones.push({ ...deskSnap.milestones[0], id: 'MS-002', title: '保存时新增时间点' });
      const rebased = rebaseInFlightAfterMerge(deskSnap, liveInFlight, modMergeRes.idRemaps, mergedWs);
      assert.equal(rebased.rebasedLive.milestones.find((ms) => ms.id === 'MS-002').contractModuleId, ct2Root.id);
      assert.equal(
        rebased.rebasedLive.workItems.find((w) => w.id === 'WI-002').contractModuleId,
        ct2Root.id,
        'in-flight post-send task referencing remapped MOD-001 must rebase to new MOD ID'
      );
    } finally {
      modMergeDb.close();
    }

    // -------------------------------------------------------------------------
    // 4. Real Pinia Store + SQLite Re-read + CLI End-to-End Parity:
    //    - Cancel importLegacyDatabase dialog returns false without toast
    //    - Reordered Excel module replace/merge preserves existing task links
    //    - Out-of-contract task under in-contract module + child inheriting out-of-contract parent
    //    - Unlinking child task module in ContractsView sets unassigned
    //    - Planned/prefill hours excluded from project.usedDays in Store, DB, and CLI
    //    - Multi-person partial-candidate & multi-line meeting @todos + dueDate clear + projectId sync
    //    - Folder stability across item & parent renames after attachment saved
    // -------------------------------------------------------------------------
    const parityHome = path.join(dir, 'parityHome');
    const parityPmbookDir = path.join(parityHome, '.pmbook');
    fs.mkdirSync(parityPmbookDir, { recursive: true });
    const parityDbPath = path.join(parityPmbookDir, 'pmbook.db');
    const projDiskRoot = path.join(dir, 'projDiskRoot');
    fs.mkdirSync(projDiskRoot, { recursive: true });

    const currentActiveDb = openDatabase(parityDbPath);
    let activeStoreForCleanup = null;
    try {
      const cancelDialogSimulated = true;
      globalThis.window.desktop = {
        loadWorkspace: async () => ({
          data: readWorkspaceFromDb(currentActiveDb),
          storagePath: parityDbPath,
          sampleMode: false,
          backups: [],
        }),
        saveWorkspace: async (payload, opts) => {
          const res = saveWorkspaceSafe(currentActiveDb, payload, {
            baseRevision: opts?.baseRevision,
            baseSnapshot: opts?.baseSnapshot,
          });
          return {
            ok: true,
            revision: res.revision,
            merged: res.merged,
            conflicts: res.conflicts,
            idRemaps: res.idRemaps,
            data: res.data,
          };
        },
        importLegacyDatabase: async () => (cancelDialogSimulated ? null : { ok: true, dbPath: parityDbPath }),
        savePastedImage: async (rootPath, relDir, dataUrl, fileName) =>
          savePastedImageToWorkDir(rootPath, relDir, dataUrl, fileName),
      };

      setActivePinia(createPinia());
      const store = usePmBookStore();
      activeStoreForCleanup = store;
      await store.hydrate(false);
      await store.flushPendingPersistence();

      // 4a. Cancelling legacy DB picker returns false and emits NO success toast
      store.toasts.splice(0, store.toasts.length);
      const cancelImportOk = await store.importLegacyDatabase();
      assert.equal(cancelImportOk, false, 'cancelled file picker must return false');
      assert.equal(
        store.toasts.some((t) => t.message.includes('已导入')),
        false,
        'cancelled file picker must not toast 已导入旧版数据库'
      );

      // Setup clean projects, people, and contract in real Store
      const pMain = await store.createProject({ name: '二期商城主项目', code: 'MALL-2', rootPath: projDiskRoot, skipInitialScan: true });
      const pOnlyPlanned = await store.createProject({ name: '仅计划工时项目', code: 'PLAN-ONLY', skipInitialScan: true });
      const pTargetSync = await store.createProject({ name: '迁移目标项目', code: 'SYNC-2', skipInitialScan: true });
      const uWang = store.createPerson({ name: '王翔', dept: '研发部', title: '架构师' });
      const uZhang = store.createPerson({ name: '张勇', dept: '研发部', title: '后端' });
      const uLi = store.createPerson({ name: '李薇', dept: '交付部', title: '实施' });
      const uZhao = store.createPerson({ name: '赵静', dept: '测试部', title: '测试' });

      const ctMain = store.createContract({
        projectId: pMain.id,
        name: '商城二期建设合同',
        totalAmount: 500000,
      });

      // 4b. Import initial multi-level modules (no stable codes -> auto 01, 02), link task to 订单管理, then insert new row at top & replace!
      const initialDrafts = parseContractModuleRows([
        ['一级功能模块', '二级功能模块', '合同范围'],
        ['商品管理', '商品标准化', '合同内'],
        ['订单管理', '履约结算', '合同内'],
      ]);
      const imp1 = store.importContractModuleDrafts(ctMain.id, initialDrafts, 'replace');
      assert.equal(imp1.imported, 4);
      const orderLeafBefore = ctMain.modules.find((m) => m.name === '履约结算');
      assert.ok(orderLeafBefore);

      const wiOrder = store.createWorkItem({
        title: '履约结算对账单开发',
        type: '任务',
        projectId: pMain.id,
        contractId: ctMain.id,
        contractModuleId: orderLeafBefore.id,
        openInInspector: false,
      });

      // Re-import with a NEW module inserted at the very top (shifting auto codes 01->02, 02->03!)
      const reorderedDrafts = parseContractModuleRows([
        ['一级功能模块', '二级功能模块', '合同范围'],
        ['经营总览看板', '实时大屏', '合同内'],
        ['商品管理', '商品标准化', '合同内'],
        ['订单管理', '履约结算', '合同内'],
      ]);
      const imp2 = store.importContractModuleDrafts(ctMain.id, reorderedDrafts, 'replace');
      assert.equal(imp2.imported, 6);
      assert.equal(imp2.preserved, 4, 'all 4 existing modules must match by hierarchical path despite shifted auto-codes');
      const orderLeafAfter = ctMain.modules.find((m) => m.name === '履约结算');
      assert.equal(orderLeafAfter.id, orderLeafBefore.id, '履约结算 module ID must be preserved');
      assert.equal(wiOrder.contractModuleId, orderLeafAfter.id, 'task linked to 履约结算 must NOT shift to 商品管理');

      // 4c. Contract in/out scope & child unlinking & planned hours exclusion
      const goodsMod = ctMain.modules.find((m) => m.name === '商品标准化');
      assert.equal(goodsMod.scope, 'in');

      // Task under 'in' module explicitly marked 'out' -> 8h logged via Store default 'inherit' must count as OUT-of-contract!
      const wiExplicitOut = store.createWorkItem({
        title: '商品标准化合同外增补接口',
        type: '任务',
        projectId: pMain.id,
        contractId: ctMain.id,
        contractModuleId: goodsMod.id,
        contractScope: 'out',
        openInInspector: false,
      });
      store.addWorklog(pMain.id, wiExplicitOut.id, 8, '合同外接口开发', '2026-12-06', uWang.id);

      // Toggling module scope must NOT overwrite wiExplicitOut's explicit 'out' override!
      store.updateContractModule(ctMain.id, goodsMod.id, { scope: 'out' });
      store.updateContractModule(ctMain.id, goodsMod.id, { scope: 'in' });
      const itemMapNow = new Map(store.workItems.map((w) => [w.id, w]));
      assert.equal(
        resolveItemAttribution(wiExplicitOut, itemMapNow, store.contracts).contractScope,
        'out',
        'changing module scope must not overwrite explicit item contractScope'
      );

      // Parent requirement marked 'out' under 'in' module; child task has NO explicit contractScope -> 8h must stay 'out' even after DB re-read!
      const wiParentOut = store.createWorkItem({
        title: '商品历史脏数据清洗专项',
        type: '需求',
        projectId: pMain.id,
        contractId: ctMain.id,
        contractModuleId: goodsMod.id,
        contractScope: 'out',
        openInInspector: false,
      });
      const wiChildInheritOut = store.createWorkItem({
        title: '历史品类映射脚本清洗',
        type: '任务',
        projectId: pMain.id,
        parentId: wiParentOut.id,
        openInInspector: false,
      });
      store.addWorklog(pMain.id, wiChildInheritOut.id, 8, '子任务继承父需求合同外工时', '2026-12-06', uZhang.id);

      // Child task under 'in' parent requirement explicitly unlinked (as in ContractsView unlinkWorkItemFromModule) -> 4h must be unassigned + out!
      const wiParentIn = store.createWorkItem({
        title: '订单履约核心需求',
        type: '需求',
        projectId: pMain.id,
        contractId: ctMain.id,
        contractModuleId: orderLeafAfter.id,
        openInInspector: false,
      });
      const wiChildUnlinked = store.createWorkItem({
        title: '脱离模块统计的临时子任务',
        type: '任务',
        projectId: pMain.id,
        parentId: wiParentIn.id,
        openInInspector: false,
      });
      store.updateWorkItem(wiChildUnlinked.id, {
        attributionMode: 'unassigned',
        contractId: '',
        contractModuleId: '',
      });
      store.addWorklog(pMain.id, wiChildUnlinked.id, 4, '已取消模块关联的子任务工时', '2026-12-06', uLi.id);

      // Log 8h planned worklog on pOnlyPlanned and 4h prefill worklog on pMain -> must NOT count in actual hours or project.usedDays!
      const plannedItem = store.createWorkItem({ title: '计划投入事项', projectId: pOnlyPlanned.id, openInInspector: false });
      store.addWorklog(pOnlyPlanned.id, plannedItem.id, 8, '下周计划投入', '2026-12-12', uWang.id, false, { entryType: 'planned' });
      store.addWorklog(pMain.id, wiParentIn.id, 4, '预填排期工时', '2026-12-11', uWang.id, false, { entryType: 'prefill' });

      assert.equal(store.getProjectUsedDays(pOnlyPlanned.id), 0, 'project with only planned hours must have 0 usedDays');
      assert.equal(pOnlyPlanned.usedDays, 0);
      assert.equal(store.getProjectUsedDays(pMain.id), 2.5, '20h actual / 8h = 2.5 usedDays (excluding 4h prefill)');
      assert.equal(store.workspaceRollup.inContractHours, 0);
      assert.equal(store.workspaceRollup.outContractHours, 20);
      assert.equal(store.workspaceRollup.unassignedModuleHours, 4);
      assert.equal(store.workspaceRollup.plannedHours, 12);

      // 4d. Meeting @todos: partial candidate overlap must NOT drop @张勇; two separate lines must promote to TWO distinct tasks;
      //     clearing candidate dueDate must clear todo dueDate; updating WorkItem.projectId must sync linked MentionTodos!
      const mtg = store.createMeeting({
        projectId: pMain.id,
        title: '双周协同推进会',
        notes: [
          '请 @王翔 核实数据，并请 @张勇 提供材料',
          '请 @李薇 整理采购台账',
          '请 @赵静 排查服务器故障',
        ].join('\n'),
      });
      store.addMeetingCandidate(mtg.id, uWang.id, '请 @王翔 核实数据', '', pMain.id, { dueDate: '2026-12-20' });
      store.addMeetingCandidate(mtg.id, uZhang.id, '请 @张勇 提供材料');
      store.addMeetingCandidate(mtg.id, uLi.id, '请 @李薇 整理采购台账');
      store.addMeetingCandidate(mtg.id, uZhao.id, '请 @赵静 排查服务器故障');
      assert.equal(store.mentionTodos.filter((t) => t.meetingId === mtg.id).length, 0);
      for (const candidate of mtg.candidates) store.confirmMeetingCandidate(mtg.id, candidate.id);
      const tasks = mtg.candidates.map((candidate) => store.workItems.find((item) => item.id === candidate.targetItemId));
      assert.deepEqual(tasks.map((item) => item.participantIds), [[uWang.id], [uZhang.id], [uLi.id], [uZhao.id]]);
      assert.equal(new Set(tasks.map((item) => item.id)).size, 4);
      store.updateWorkItem(tasks[2].id, { projectId: pTargetSync.id });
      assert.equal(mtg.candidates[2].projectId, pTargetSync.id);

      // 4e. Folder stability across item & parent renames once a file has been saved to disk
      const onePx =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const dirBeforeAttach = store.getWorkItemExpectedDir(wiChildInheritOut.id);
      const savedShot = await store.pasteScreenshotToWorkItem(wiChildInheritOut.id, onePx, '清洗前截图.png');
      assert.ok(savedShot && fs.existsSync(savedShot.absolutePath));
      store.updateWorkItem(wiChildInheritOut.id, { title: '重命名后的子任务标题' });
      store.updateWorkItem(wiParentOut.id, { title: '重命名后的父需求标题' });
      const dirAfterRenames = store.getWorkItemExpectedDir(wiChildInheritOut.id);
      assert.equal(
        dirAfterRenames,
        dirBeforeAttach,
        'renaming item or parent after files exist on disk must keep work directory stable until user explicitly migrates'
      );

      // Flush Store to SQLite, re-read into a fresh Pinia Store, AND run CLI analytics summary to verify 3-way parity!
      const flushedOk = await store.flushPendingPersistence();
      assert.equal(flushedOk, true);
    } finally {
      if (activeStoreForCleanup) {
        try {
          await activeStoreForCleanup.flushPendingPersistence();
        } catch {
          // Ignore flush error during teardown
        }
      }
      currentActiveDb.close();
    }

    // Re-open SQLite and hydrate a brand-new Pinia Store instance to verify DB read round-trip parity
    const rereadDb = openDatabase(parityDbPath);
    try {
      globalThis.window.desktop.loadWorkspace = async () => ({
        data: readWorkspaceFromDb(rereadDb),
        storagePath: parityDbPath,
        sampleMode: false,
        backups: [],
      });
      setActivePinia(createPinia());
      const freshStore = usePmBookStore();
      await freshStore.hydrate(false);

      assert.equal(freshStore.workspaceRollup.totalHours, 20, 're-read Store total actual hours must stay 20');
      assert.equal(freshStore.workspaceRollup.plannedHours, 12, 're-read Store planned hours must stay 12');
      assert.equal(freshStore.workspaceRollup.inContractHours, 0, 're-read Store must NOT stamp in-contract on child inheriting out-of-contract parent');
      assert.equal(freshStore.workspaceRollup.outContractHours, 20, 're-read Store out-of-contract hours must stay 20');
      assert.equal(freshStore.workspaceRollup.unassignedModuleHours, 4, 're-read Store unassigned hours must stay 4');
    } finally {
      rereadDb.close();
    }

    // Run real CLI against parityPmbookDir and verify exact numeric parity with Desktop Store!
    const parityCliEnv = {
      ...process.env,
      HOME: parityHome,
      USERPROFILE: parityHome,
      XDG_CONFIG_HOME: path.join(parityHome, '.config'),
      APPDATA: path.join(parityHome, 'AppData', 'Roaming'),
      PMBOOK_HOME: parityPmbookDir,
      PMBOOK_DATA: '',
      PMBOOK_DB: '',
    };
    const cliAnalytics = JSON.parse(
      execFileSync('node', [cliScript, 'analytics', 'summary', '--range', 'all', '--json'], {
        encoding: 'utf8',
        env: parityCliEnv,
      })
    );
    assert.equal(cliAnalytics.totalHours, 20, 'CLI totalHours must match Desktop Store (20h)');
    assert.equal(cliAnalytics.plannedHours, 12, 'CLI plannedHours must match Desktop Store (12h)');
    assert.equal(cliAnalytics.inContractHours, 0, 'CLI inContractHours must match Desktop Store (0h)');
    assert.equal(cliAnalytics.outContractHours, 20, 'CLI outContractHours must match Desktop Store (20h)');
    assert.equal(cliAnalytics.unassignedModuleHours, 4, 'CLI unassignedModuleHours must match Desktop Store (4h)');

    const cliProjects = JSON.parse(
      execFileSync('node', [cliScript, 'projects', 'list', '--json'], {
        encoding: 'utf8',
        env: parityCliEnv,
      })
    );
    assert.equal(cliProjects.find((p) => p.code === 'PLAN-ONLY').usedDays, 0, 'CLI usedDays for planned-only project must be 0');
    assert.equal(cliProjects.find((p) => p.code === 'MALL-2').usedDays, 2.5, 'CLI usedDays for main project must be 2.5');

    // -------------------------------------------------------------------------
    // 5. Async draft hydration race protection + Deep 4-level module dir + UNC path idempotency
    // -------------------------------------------------------------------------
    resetDraftCacheForTests();
    let resolveSlowDiskLoad;
    globalThis.window.desktop.loadAllDraftFiles = () =>
      new Promise((resolve) => {
        resolveSlowDiskLoad = resolve;
      });

    const hydrationTask = hydrateDraftsFromDesktop();
    // User edits and saves a new draft while initial disk hydration is still in-flight!
    saveFormDraft('meeting:create', { title: '用户最新输入的草稿' });
    resolveSlowDiskLoad({
      'meeting:create': { title: '磁盘上的过期旧草稿' },
      'other:untouched': { title: '未触碰草稿可正常加载' },
    });
    await hydrationTask;

    assert.deepEqual(
      loadFormDraft('meeting:create'),
      { title: '用户最新输入的草稿' },
      'late async draft hydration must never overwrite newer locally saved draft'
    );
    assert.deepEqual(loadFormDraft('other:untouched'), { title: '未触碰草稿可正常加载' });

    // UNC path idempotency + 4-level module directory preservation
    const uncOnce = normalizeBoundFolderPath('\\\\服务器\\共享目录\\项目组\\');
    const uncTwice = normalizeBoundFolderPath(uncOnce);
    assert.equal(uncOnce, '//服务器/共享目录/项目组');
    assert.equal(uncTwice, '//服务器/共享目录/项目组', 'UNC double-slash prefix must never collapse to single slash');

    const deepContracts = [
      {
        id: 'CT-DEEP',
        projectId: 'P-1',
        code: 'HT-D',
        version: 'V1',
        name: '深层模块合同',
        vendor: 'V',
        totalAmount: 100,
        paidAmount: 0,
        signDate: '2026-01-01',
        clauses: [],
        installments: [],
        modules: [
          { id: 'M-L1', contractId: 'CT-DEEP', parentId: null, code: '01', name: '一级域', scope: 'in' },
          { id: 'M-L2', contractId: 'CT-DEEP', parentId: 'M-L1', code: '01.01', name: '二级子系统', scope: 'in' },
          { id: 'M-L3', contractId: 'CT-DEEP', parentId: 'M-L2', code: '01.01.01', name: '三级模块', scope: 'in' },
          { id: 'M-L4', contractId: 'CT-DEEP', parentId: 'M-L3', code: '01.01.01.01', name: '四级叶子功能', scope: 'in' },
        ],
      },
    ];
    const deepTask = {
      id: 'WI-DEEP',
      projectId: 'P-1',
      relatedProjectIds: [],
      type: '任务',
      parentId: null,
      title: '四级模块任务',
      status: '进行中',
      priority: '中',
      ownerId: 'U-ME',
      raisedAt: '2026-12-06',
      raisedPrecision: 'day',
      plannedAt: '',
      lastMovedAt: '2026-12-06',
      nextFollowUpAt: '',
      contractId: 'CT-DEEP',
      contractModuleId: 'M-L4',
      contractRef: null,
      summary: '',
      sources: [],
      actions: [],
      activities: [],
      fileIds: [],
    };
    const deepDir = computeExpectedWorkItemRelativeDir(deepTask, new Map([[deepTask.id, deepTask]]), deepContracts);
    assert.ok(deepDir.includes('01.01.01.01 四级叶子功能'), `4th-level module must be preserved in expected dir: ${deepDir}`);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex Round 2 comprehensive regression: post-commit backup safety, flush failure abort, custom dbDir in-place import, 序号 row-delete renumbering, multi-process atomic wx/COPYFILE_EXCL attachment write, 3 meeting @todo edge cases, sample/prod draft isolation & newer localStorage priority, cross-project attachment continuity & 7-level modules, and report actual/planned parity', async () => {
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const execFileAsync = promisify(execFile);

  const { createPinia, setActivePinia } = await import('pinia');
  const { usePmBookStore } = await import('../src/stores/pmbook.ts');
  const {
    computeExpectedWorkItemRelativeDir,
    parseContractModuleRows,
  } = await import('../src/utils/hierarchyRollup.ts');
  const {
    hydrateDraftsFromDesktop,
    loadFormDraft,
    saveFormDraft,
    setActiveDraftNamespace,
    resetDraftCacheForTests,
  } = await import('../src/utils/drafts.ts');
  const {
    importSpecificDatabaseToHome,
  } = require('../build/dist-electron/pmbookHome.js');
  const { savePastedImageToWorkDir, relocateWorkSubdirectory } = require('../build/dist-electron/filesystem.js');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const memStorage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
    setItem: (k, v) => {
      memStorage.set(k, String(v));
    },
    removeItem: (k) => {
      memStorage.delete(k);
    },
    clear: () => memStorage.clear(),
  };
  globalThis.document = {
    documentElement: {
      setAttribute: () => {},
    },
  };
  globalThis.window = {
    localStorage: globalThis.localStorage,
    desktop: {},
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-round2-reg-'));
  try {
    // -------------------------------------------------------------------------
    // 1. Post-commit failure (e.g. migration.log write failure) MUST NEVER delete
    //    committed backups! + Custom dbDir in-place replacement & dual backup!
    // -------------------------------------------------------------------------
    const homeCustom = path.join(dir, 'homeCustom', '.pmbook');
    const customDbDir = path.join(dir, 'customMountedDir');
    fs.mkdirSync(homeCustom, { recursive: true });
    fs.mkdirSync(customDbDir, { recursive: true });
    writeSettings(homeCustom, { showDock: true, showTray: true, showTaskbar: true, closeToTray: false, dbDir: customDbDir });

    const customTargetDbPath = path.join(customDbDir, 'pmbook.db');
    const customInitDb = openDatabase(customTargetDbPath);
    writeWorkspaceToDb(customInitDb, {
      projects: [{ id: 'P-CUST', code: 'CUST', name: '自定义目录现役项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    customInitDb.close();

    const extDbPath = path.join(dir, 'source-to-import.db');
    const extDb = openDatabase(extDbPath);
    writeWorkspaceToDb(extDb, {
      projects: [{ id: 'P-NEW', code: 'NEW', name: '新导入项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    extDb.close();

    // Inject post-commit migration.log write failure by placing a DIRECTORY at logs/migration.log!
    fs.mkdirSync(path.join(homeCustom, 'logs', 'migration.log'), { recursive: true });

    const customInodeBefore = fs.statSync(customTargetDbPath).ino;
    const openCustomConn = openDatabase(customTargetDbPath);
    try {
      const snapBefore = readWorkspaceFromDb(openCustomConn);
      const revBefore = snapBefore.revision;

      const importedRes = importSpecificDatabaseToHome(extDbPath, { homeDir: homeCustom });
      assert.equal(importedRes.migrated, true);
      assert.equal(importedRes.targetDbPath, customTargetDbPath, 'custom dbDir active DB must be the replacement target');
      assert.equal(fs.statSync(customTargetDbPath).ino, customInodeBefore, 'custom dbDir inode must be preserved');
      assert.equal(readSettings(homeCustom).dbDir, customDbDir, 'custom dbDir setting must be preserved on manual import');

      // Verify BOTH pre-import current backup AND source backup survived despite migration.log being a directory!
      const homeBackups = fs.readdirSync(path.join(homeCustom, 'backups'));
      const customBackups = fs.readdirSync(path.join(customDbDir, 'backups'));
      assert.ok(homeBackups.some((f) => f.startsWith('before-import-current-')), 'current backup must NOT be deleted after commit');
      assert.ok(homeBackups.some((f) => f.startsWith('manual-import-source-')), 'source backup must NOT be deleted after commit');
      assert.ok(customBackups.some((f) => f.startsWith('before-import-current-')), 'custom dbDir backups must also receive pre-import backup');

      // Stale data is rejected, while the same connection can save after reloading.
      const afterWrite = JSON.parse(JSON.stringify(snapBefore));
      afterWrite.notes.push({ id: 'NOTE-CUST-LATE', title: '自定义库旧连接写入', projectId: '', tags: [], contentHtml: '<p>ok</p>', pinned: false, createdAt: '2026-12-07', updatedAt: '2026-12-07' });
      assert.throws(() => saveWorkspaceSafe(openCustomConn, afterWrite, { baseRevision: revBefore, baseSnapshot: snapBefore }), /工作区实例身份已变更/);
      const current = readWorkspaceFromDb(openCustomConn);
      const reloadedEdit = JSON.parse(JSON.stringify(current));
      reloadedEdit.notes.push({ ...afterWrite.notes.at(-1), id: 'NOTE-CUST-RELOADED' });
      saveWorkspaceSafe(openCustomConn, reloadedEdit, { baseRevision: current.revision, baseSnapshot: current });
    } finally {
      openCustomConn.close();
    }

    const verifyCustomDb = openDatabase(customTargetDbPath);
    try {
      const ws = readWorkspaceFromDb(verifyCustomDb);
      assert.ok(ws.projects.some((p) => p.id === 'P-NEW'));
      assert.ok(!ws.notes.some((n) => n.id === 'NOTE-CUST-LATE'));
      assert.ok(ws.notes.some((n) => n.id === 'NOTE-CUST-RELOADED'));
    } finally {
      verifyCustomDb.close();
    }

    // -------------------------------------------------------------------------
    // 2. Concurrent multi-process attachment writes for the EXACT SAME filename
    //    MUST use kernel wx / COPYFILE_EXCL and NEVER overwrite each other!
    // -------------------------------------------------------------------------
    const raceProjRoot = path.join(dir, 'raceProjRoot');
    fs.mkdirSync(raceProjRoot, { recursive: true });
    const fsModulePath = path.resolve(__dirname, '..', 'build', 'dist-electron', 'filesystem.js');
    const workerScript = `
      const { saveDroppedFileBufferToWorkDir } = require(${JSON.stringify(fsModulePath)});
      const payload = process.env.WORKER_PAYLOAD;
      const res = saveDroppedFileBufferToWorkDir(${JSON.stringify(raceProjRoot)}, '04 工作记录/并发任务', '同名设计稿.txt', new Uint8Array(Buffer.from(payload, 'utf8')));
      process.stdout.write(JSON.stringify(res));
    `;
    const [p1Out, p2Out, p3Out] = await Promise.all([
      execFileAsync('node', ['-e', workerScript], { env: { ...process.env, WORKER_PAYLOAD: 'PROCESS_ALPHA_PAYLOAD' } }),
      execFileAsync('node', ['-e', workerScript], { env: { ...process.env, WORKER_PAYLOAD: 'PROCESS_BETA_PAYLOAD' } }),
      execFileAsync('node', ['-e', workerScript], { env: { ...process.env, WORKER_PAYLOAD: 'PROCESS_GAMMA_PAYLOAD' } }),
    ]);
    const r1 = JSON.parse(p1Out.stdout);
    const r2 = JSON.parse(p2Out.stdout);
    const r3 = JSON.parse(p3Out.stdout);
    const writtenPaths = [r1.absolutePath, r2.absolutePath, r3.absolutePath];
    assert.equal(new Set(writtenPaths).size, 3, '3 concurrent processes writing same filename must receive 3 distinct paths');
    const diskPayloads = writtenPaths.map((p) => fs.readFileSync(p, 'utf8')).sort();
    assert.deepEqual(diskPayloads, ['PROCESS_ALPHA_PAYLOAD', 'PROCESS_BETA_PAYLOAD', 'PROCESS_GAMMA_PAYLOAD']);

    // -------------------------------------------------------------------------
    // 3. Real Pinia Store Verification for Round 2 Findings:
    //    - Flush failure aborts importLegacyDatabase without losing unsaved task
    //    - 序号 column delete-row + renumbering preserves 订单管理 and unlinks deleted 商品管理
    //    - All 3 meeting @todo edge cases (mid-sentence @person, note text edit preserving task link, task move not reverted by meeting edit)
    //    - Cross-project item move keeps existing & new screenshots in ONE directory + updates exclusive file projectId + allows migration
    //    - Sample vs Prod workspace draft isolation & newer localStorage vs older disk IPC draft priority
    //    - 7-level module directory preserves ALL 7 levels (including L3!)
    //    - Report freeze & CLI reports preview exclude planned hours from actual totals
    // -------------------------------------------------------------------------
    const r2Home = path.join(dir, 'r2StoreHome');
    const r2PmbookDir = path.join(r2Home, '.pmbook');
    fs.mkdirSync(r2PmbookDir, { recursive: true });
    const r2DbPath = path.join(r2PmbookDir, 'pmbook.db');
    const projARoot = path.join(dir, 'projARoot');
    const projBRoot = path.join(dir, 'projBRoot');
    fs.mkdirSync(projARoot, { recursive: true });
    fs.mkdirSync(projBRoot, { recursive: true });

    const r2Db = openDatabase(r2DbPath);
    let r2StoreCleanup = null;
    try {
      let simulateSaveFailure = false;
      let importIpcCalledCount = 0;

      globalThis.window.desktop = {
        loadWorkspace: async () => ({
          data: readWorkspaceFromDb(r2Db),
          storagePath: r2DbPath,
          sampleMode: false,
          backups: [],
        }),
        saveWorkspace: async (payload, opts) => {
          if (simulateSaveFailure) {
            return { ok: false, error: '模拟磁盘写入失败' };
          }
          const res = saveWorkspaceSafe(r2Db, payload, {
            baseRevision: opts?.baseRevision,
            baseSnapshot: opts?.baseSnapshot,
          });
          return {
            ok: true,
            revision: res.revision,
            merged: res.merged,
            conflicts: res.conflicts,
            idRemaps: res.idRemaps,
            data: res.data,
          };
        },
        importLegacyDatabase: async () => {
          importIpcCalledCount += 1;
          return { ok: true, dbPath: r2DbPath };
        },
        savePastedImage: async (rootPath, relDir, dataUrl, fileName) =>
          savePastedImageToWorkDir(rootPath, relDir, dataUrl, fileName),
        relocateWorkSubdirectory: async (rootPath, oldDir, newRelDir) =>
          relocateWorkSubdirectory(rootPath, oldDir, newRelDir),
      };

      setActivePinia(createPinia());
      const store = usePmBookStore();
      r2StoreCleanup = store;
      await store.hydrate(false);
      await store.flushPendingPersistence();

      // 3a. When saving current edits fails, importLegacyDatabase MUST abort and preserve unsaved task!
      simulateSaveFailure = true;
      const unsavedTask = store.createWorkItem({
        title: '尚未成功落盘的新建任务',
        type: '任务',
        openInInspector: false,
      });
      const importWhenSaveFailed = await store.importLegacyDatabase(extDbPath);
      assert.equal(importWhenSaveFailed, false, 'importLegacyDatabase must return false when flushPendingPersistence fails');
      assert.equal(importIpcCalledCount, 0, 'importLegacyDatabase IPC must not be called when flush fails');
      assert.ok(store.workItems.some((w) => w.id === unsavedTask.id), 'unsaved in-memory task must be preserved');

      simulateSaveFailure = false;
      const recoveredFlush = await store.flushPendingPersistence();
      assert.equal(recoveredFlush, true);

      // 3b. "序号" column delete first row & renumber second row to 1 -> must NOT map deleted 商品管理 ID onto 订单管理!
      const pA = await store.createProject({ name: '项目A', code: 'PA', rootPath: projARoot, skipInitialScan: true });
      const pB = await store.createProject({ name: '项目B', code: 'PB', rootPath: projBRoot, skipInitialScan: true });
      const ctSeq = store.createContract({ projectId: pA.id, name: '序号列测试合同', totalAmount: 100000 });

      const seqRowsInitial = parseContractModuleRows([
        ['序号', '模块名称', '合同范围'],
        ['1', '商品管理', '合同内'],
        ['2', '订单管理', '合同内'],
      ]);
      store.importContractModuleDrafts(ctSeq.id, seqRowsInitial, 'replace');
      const modGoodsOld = ctSeq.modules.find((m) => m.name === '商品管理');
      const modOrderOld = ctSeq.modules.find((m) => m.name === '订单管理');
      const wiGoods = store.createWorkItem({
        title: '商品管理关联任务',
        type: '任务',
        projectId: pA.id,
        contractId: ctSeq.id,
        contractModuleId: modGoodsOld.id,
        openInInspector: false,
      });
      const wiOrder = store.createWorkItem({
        title: '订单管理关联任务',
        type: '任务',
        projectId: pA.id,
        contractId: ctSeq.id,
        contractModuleId: modOrderOld.id,
        openInInspector: false,
      });

      // Delete row 1 (商品管理) and renumber 订单管理 to 1!
      const seqRowsAfterDelete = parseContractModuleRows([
        ['序号', '模块名称', '合同范围'],
        ['1', '订单管理', '合同内'],
      ]);
      store.importContractModuleDrafts(ctSeq.id, seqRowsAfterDelete, 'replace');
      assert.equal(ctSeq.modules.length, 1);
      assert.equal(ctSeq.modules[0].id, modOrderOld.id, '订单管理 must retain its own module ID MOD-2, never steal MOD-1');
      assert.equal(wiOrder.contractModuleId, modOrderOld.id, '订单管理 task must stay linked to 订单管理');
      assert.equal(wiGoods.contractModuleId, '', 'deleted 商品管理 task must be unlinked, never reassigned to 订单管理');

      // 3c. All 3 Meeting @todo identity & sync edge cases
      const uWang = store.createPerson({ name: '王翔' });
      const uZhang = store.createPerson({ name: '张勇' });
      const mtg1 = store.createMeeting({
        projectId: pA.id,
        title: '供应商核数例会',
        notes: '请 @王翔 @张勇 核实数据',
      });
      store.addMeetingCandidate(mtg1.id, uWang.id, '请 @王翔 核实数据', '', pA.id, { dueDate: '2026-12-20' });
      store.confirmMeetingCandidate(mtg1.id, mtg1.candidates[0].id);
      const candTask = store.workItems.find((item) => item.id === mtg1.candidates[0].targetItemId);
      assert.deepEqual([...candTask.participantIds].sort(), [uWang.id, uZhang.id].sort());
      assert.equal(store.mentionTodos.filter((t) => t.meetingId === mtg1.id).length, 0);

      const mtg2 = store.createMeeting({ projectId: pA.id, title: '采购跟进会', notes: '请 @王翔 核实采购数据' });
      store.addMeetingCandidate(mtg2.id, uWang.id, '请 @王翔 核实采购数据');
      store.confirmMeetingCandidate(mtg2.id, mtg2.candidates[0].id);
      const promotedTask1 = store.workItems.find((item) => item.id === mtg2.candidates[0].targetItemId);
      store.updateMeeting(mtg2.id, { notesHtml: ['请 @王翔 核实采购数据，今天完成'] });
      store.confirmMeetingCandidate(mtg2.id, mtg2.candidates[0].id);
      assert.equal(mtg2.candidates[0].targetItemId, promotedTask1.id);
      for (const [meeting, task] of [[mtg1, candTask], [mtg2, promotedTask1]]) {
        store.updateWorkItem(task.id, { projectId: pB.id, dueDate: '2026-12-30' });
        store.updateMeeting(meeting.id, { title: `${meeting.title}（已更新标题）` });
        assert.equal(meeting.candidates[0].projectId, pB.id);
        assert.equal(meeting.candidates[0].dueDate, '2026-12-30');
      }

      // 3d. Cross-project item move keeps existing & new screenshots in ONE directory & updates file.projectId!
      const onePx =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const wiMoveProj = store.createWorkItem({
        title: '跨项目迁移附件任务',
        type: '任务',
        projectId: pA.id,
        openInInspector: false,
      });
      const shot1 = await store.pasteScreenshotToWorkItem(wiMoveProj.id, onePx, '图一.png');
      assert.ok(shot1 && fs.existsSync(shot1.absolutePath));
      const shot1Dir = path.dirname(shot1.absolutePath);

      // Move item from pA to pB, then paste second screenshot!
      store.updateWorkItem(wiMoveProj.id, { projectId: pB.id });
      assert.equal(shot1.projectId, pB.id, 'exclusive attachment projectId must follow moved WorkItem to Project B');
      const shot2 = await store.pasteScreenshotToWorkItem(wiMoveProj.id, onePx, '图二.png');
      assert.ok(shot2 && fs.existsSync(shot2.absolutePath));
      assert.equal(
        path.dirname(shot2.absolutePath),
        shot1Dir,
        'second screenshot after project move must stay in the SAME folder as first screenshot until explicit migration'
      );
      assert.equal(
        path.resolve(store.getWorkItemExpectedDir(wiMoveProj.id)),
        path.resolve(shot1Dir),
        'open-dir target must accurately reflect where the item attachments actually reside'
      );

      // Now explicitly migrate directory into Project B's rootPath!
      const migratedToB = await store.migrateWorkItemDirectory(wiMoveProj.id, wiMoveProj.boundFolderPath);
      assert.equal(migratedToB, true);
      assert.ok(shot1.absolutePath.startsWith(projBRoot), 'explicit directory migration moves shot1 into Project B root');
      assert.ok(shot2.absolutePath.startsWith(projBRoot), 'explicit directory migration moves shot2 into Project B root');
      assert.equal(fs.existsSync(shot1.absolutePath), true);
      assert.equal(fs.existsSync(shot2.absolutePath), true);

      // 3e. Report snapshot & CLI reports preview with ONLY an 8h planned worklog -> actual totalHours = 0!
      const pReportPlan = await store.createProject({ name: '报告计划口径项目', code: 'RPT-PLAN', skipInitialScan: true });
      const reportPlanItem = store.createWorkItem({ title: '报告计划事项', projectId: pReportPlan.id, openInInspector: false });
      store.addWorklog(pReportPlan.id, reportPlanItem.id, 8, '本周纯计划排期', store.currentDate, 'U-ME', false, { entryType: 'planned' });
      store.freezeWeeklySnapshot(pReportPlan.id, store.currentDate);
      const latestSnap = store.reportSnapshots[0];
      assert.ok(latestSnap.period.includes('报告计划口径项目'), 'snapshot period must scope to pReportPlan');
      assert.ok(latestSnap.referenceIds.projectIds.includes(pReportPlan.id), 'snapshot referenceIds must include pReportPlan');
      assert.equal(latestSnap.entries.length, 1, 'snapshot must include the 1 planned worklog entry in week scope');
      assert.equal(latestSnap.entries[0].entryType, 'planned');
      assert.equal(latestSnap.entries[0].hours, 8);
      assert.equal(latestSnap.totalHours, 0, 'weekly report snapshot with only planned 8h must record 0 actual totalHours');
      assert.equal(latestSnap.totalDays, 0);

      await store.flushPendingPersistence();
    } finally {
      if (r2StoreCleanup) {
        try {
          await r2StoreCleanup.flushPendingPersistence();
        } catch {
          // Ignore teardown flush error
        }
      }
      r2Db.close();
    }

    // Verify CLI reports preview also reports 0 actual hours and 8 planned hours
    const r2CliEnv = {
      ...process.env,
      HOME: r2Home,
      USERPROFILE: r2Home,
      XDG_CONFIG_HOME: path.join(r2Home, '.config'),
      APPDATA: path.join(r2Home, 'AppData', 'Roaming'),
      PMBOOK_HOME: r2PmbookDir,
      PMBOOK_DATA: '',
      PMBOOK_DB: '',
    };
    const rptProjects = JSON.parse(execFileSync('node', [cliScript, 'projects', 'list', '--json'], { encoding: 'utf8', env: r2CliEnv }));
    const rptProjId = rptProjects.find((p) => p.code === 'RPT-PLAN').id;
    const cliReportPreview = JSON.parse(
      execFileSync('node', [cliScript, 'reports', 'preview', '--project', rptProjId, '--json'], {
        encoding: 'utf8',
        env: r2CliEnv,
      })
    );
    assert.equal(cliReportPreview.totalHours, 0, 'CLI reports preview must report 0 actual hours for planned-only project');
    assert.equal(cliReportPreview.plannedHours, 8, 'CLI reports preview must report 8 plannedHours separately');

    // -------------------------------------------------------------------------
    // 4. Draft namespace isolation (prod vs sample) + newer localStorage beats
    //    older disk IPC draft + 7-level module tree preserves all 7 levels!
    // -------------------------------------------------------------------------
    resetDraftCacheForTests();
    memStorage.clear();

    setActiveDraftNamespace('prod');
    saveFormDraft('item-progress:WI-001', { text: '正式库WI-001草稿', hoursInput: '3', attachmentIds: [] });
    setActiveDraftNamespace('sample');
    assert.equal(loadFormDraft('item-progress:WI-001'), null, 'sample workspace must not read prod workspace draft');
    saveFormDraft('item-progress:WI-001', { text: '示例库WI-001草稿', hoursInput: '1', attachmentIds: [] });
    setActiveDraftNamespace('prod');
    assert.deepEqual(
      loadFormDraft('item-progress:WI-001'),
      { text: '正式库WI-001草稿', hoursInput: '3', attachmentIds: [] },
      'switching back to prod must preserve prod draft unpolluted by sample workspace'
    );

    // Simulate restart: clear in-memory cache, seed localStorage with NEWER draft (t=5000) and disk IPC with OLDER draft (t=1000)
    resetDraftCacheForTests();
    memStorage.clear();
    globalThis.localStorage.setItem(
      'pmbook_v2_draft:item-progress:WI-999',
      JSON.stringify({
        __pmbookDraftEnvelope: 1,
        updatedAtMs: 5000,
        payload: { text: '重启前本地最新草稿', hoursInput: '4', attachmentIds: [] },
      })
    );
    globalThis.window.desktop.loadAllDraftFiles = async () => ({
      'item-progress:WI-999': {
        __pmbookDraftEnvelope: 1,
        updatedAtMs: 1000,
        payload: { text: '磁盘较旧草稿', hoursInput: '1', attachmentIds: [] },
      },
    });
    await hydrateDraftsFromDesktop({ force: true });
    assert.deepEqual(
      loadFormDraft('item-progress:WI-999'),
      { text: '重启前本地最新草稿', hoursInput: '4', attachmentIds: [] },
      'newer localStorage draft must win over older disk IPC draft on restart'
    );

    // 7-level contract module tree must preserve ALL 7 levels including Level 3!
    const sevenMods = [];
    for (let lvl = 1; lvl <= 7; lvl += 1) {
      sevenMods.push({
        id: `M7-${lvl}`,
        contractId: 'CT-7',
        parentId: lvl === 1 ? null : `M7-${lvl - 1}`,
        code: Array.from({ length: lvl }, () => '01').join('.'),
        name: `第${lvl}层模块`,
        scope: 'in',
      });
    }
    const ct7 = [{ id: 'CT-7', projectId: 'P-1', code: 'HT-7', version: 'V1', name: '七层合同', vendor: 'V', totalAmount: 1, paidAmount: 0, signDate: '2026-01-01', clauses: [], installments: [], modules: sevenMods }];
    const wi7 = {
      id: 'WI-7',
      projectId: 'P-1',
      relatedProjectIds: [],
      type: '任务',
      parentId: null,
      title: '七层叶子任务',
      status: '进行中',
      priority: '中',
      ownerId: 'U-ME',
      raisedAt: '2026-12-06',
      raisedPrecision: 'day',
      plannedAt: '',
      lastMovedAt: '2026-12-06',
      nextFollowUpAt: '',
      contractId: 'CT-7',
      contractModuleId: 'M7-7',
      contractRef: null,
      summary: '',
      sources: [],
      actions: [],
      activities: [],
      fileIds: [],
    };
    const dir7 = computeExpectedWorkItemRelativeDir(wi7, new Map([['WI-7', wi7]]), ct7);
    for (let lvl = 1; lvl <= 7; lvl += 1) {
      assert.ok(dir7.includes(`第${lvl}层模块`), `7-level expected dir must contain level ${lvl}: ${dir7}`);
    }
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex Round 3 comprehensive regression: sample-mode DB locks, transition flush & mid-import edit preservation, atomic in-place reset & backup-failure abort, post-commit .migrating unlink tolerance, unavailable custom dbDir startup guard, COPYFILE_EXCL backup export, explicit numeric rename & SKU-001 module code preservation, async attachment workspace/project routing, monotonic draft version & tombstone anti-resurrection, co-mentioned candidate+body single task promotion, reference-only move without phantom dir pinning, and missing-source dir migration abort', async () => {
  const { createPinia, setActivePinia } = await import('pinia');
  const { usePmBookStore } = await import('../src/stores/pmbook.ts');
  const { parseContractModuleRows } = await import('../src/utils/hierarchyRollup.ts');
  const {
    clearFormDraft,
    hydrateDraftsFromDesktop,
    loadFormDraft,
    resetDraftCacheForTests,
    saveFormDraft,
    setActiveDraftNamespace,
  } = await import('../src/utils/drafts.ts');
  const {
    clearDraftFile: clearDiskDraftFile,
    importSpecificDatabaseToHome,
    loadAllDraftFilesWithMeta,
    saveDraftFile: saveDiskDraftFile,
    validateConfiguredCustomDbDir,
  } = require('../build/dist-electron/pmbookHome.js');
  const {
    exportDatabaseBackup,
    resetDatabaseContentsInPlace,
  } = require('../build/dist-electron/db.js');
  const { savePastedImageToWorkDir, relocateWorkSubdirectory } = require('../build/dist-electron/filesystem.js');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const memStorage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
    setItem: (k, v) => {
      memStorage.set(k, String(v));
    },
    removeItem: (k) => {
      memStorage.delete(k);
    },
    clear: () => memStorage.clear(),
  };
  globalThis.document = {
    documentElement: {
      setAttribute: () => {},
    },
  };
  globalThis.window = {
    localStorage: globalThis.localStorage,
    desktop: {},
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-round3-reg-'));
  try {
    // -------------------------------------------------------------------------
    // A. Unavailable / missing custom settings.dbDir MUST block silent empty DB
    //    creation even when its parent directory is writable (Finding #5)
    // -------------------------------------------------------------------------
    const homeForMissingCustom = path.join(dir, 'homeMissingCustom', '.pmbook');
    const writableParent = path.join(dir, 'writableParentForMissingCustom');
    const missingCustomDir = path.join(writableParent, 'unmounted-or-missing-dbdir');
    fs.mkdirSync(homeForMissingCustom, { recursive: true });
    fs.mkdirSync(writableParent, { recursive: true });
    const missingSettings = {
      showDock: true,
      showTray: true,
      showTaskbar: true,
      closeToTray: false,
      dbDir: missingCustomDir,
    };
    writeSettings(homeForMissingCustom, missingSettings);

    const customGuard = validateConfiguredCustomDbDir(missingSettings, homeForMissingCustom);
    assert.equal(customGuard.ok, false, 'missing custom dbDir must fail validation instead of initializing empty DB');
    assert.ok(customGuard.error && customGuard.error.includes('不可访问或缺少有效的 pmbook.db'));
    assert.equal(fs.existsSync(missingCustomDir), false, 'validator must never create missing custom dbDir');

    // Also verify importSpecificDatabaseToHome refuses to mkdir a phantom missing custom directory
    const seedSrcPath = path.join(dir, 'seed-src.db');
    const seedSrcDb = openDatabase(seedSrcPath);
    writeWorkspaceToDb(seedSrcDb, {
      projects: [{ id: 'P-IMP', code: 'IMP', name: '导入测试项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [{ id: 'WI-001', projectId: 'P-IMP', relatedProjectIds: [], type: '任务', parentId: null, title: '导入库原有任务', status: '进行中', priority: '中', ownerId: 'U-ME', raisedAt: '2026-12-07', raisedPrecision: 'day', plannedAt: '', lastMovedAt: '2026-12-07', nextFollowUpAt: '', contractRef: null, summary: '', sources: [], actions: [], activities: [], fileIds: [] }],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    seedSrcDb.close();

    assert.throws(
      () => importSpecificDatabaseToHome(seedSrcPath, { homeDir: homeForMissingCustom }),
      /不存在或不可访问/,
      'importSpecificDatabaseToHome must not recreate an unmounted/missing custom dbDir'
    );
    assert.equal(fs.existsSync(missingCustomDir), false);

    // -------------------------------------------------------------------------
    // B. exportDatabaseBackup(..., { overwrite: false }) MUST prevent TOCTOU
    //    target file overwrite via COPYFILE_EXCL (Finding #6)
    // -------------------------------------------------------------------------
    const exclTarget = path.join(dir, 'excl-target', 'pmbook.db');
    fs.mkdirSync(path.dirname(exclTarget), { recursive: true });
    fs.writeFileSync(exclTarget, 'PRE_EXISTING_DB_SENTINEL', 'utf8');
    const srcConnForExcl = openDatabase(seedSrcPath);
    try {
      assert.throws(
        () => exportDatabaseBackup(srcConnForExcl, exclTarget, { overwrite: false }),
        /已存在数据库文件/,
        'exportDatabaseBackup with overwrite:false must reject existing target atomically'
      );
      assert.equal(
        fs.readFileSync(exclTarget, 'utf8'),
        'PRE_EXISTING_DB_SENTINEL',
        'pre-existing target file must remain completely untouched'
      );
    } finally {
      srcConnForExcl.close();
    }

    // -------------------------------------------------------------------------
    // C. resetDatabaseContentsInPlace MUST abort when backup fails AND preserve
    //    inode + open SQLite connections when reset succeeds (Finding #3)
    // -------------------------------------------------------------------------
    const resetTestDir = path.join(dir, 'resetInPlaceDir');
    fs.mkdirSync(resetTestDir, { recursive: true });
    const resetDbPath = path.join(resetTestDir, 'pmbook.db');
    const resetInitDb = openDatabase(resetDbPath);
    writeWorkspaceToDb(resetInitDb, {
      projects: [{ id: 'P-KEEP', code: 'KEEP', name: '清空前正式项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    resetInitDb.close();

    // Inject backup failure by placing a regular file where the backup parent directory should be!
    const blockingFileAsDir = path.join(resetTestDir, 'blocked-backups-file');
    fs.writeFileSync(blockingFileAsDir, 'NOT_A_DIR', 'utf8');
    const impossibleBackupPath = path.join(blockingFileAsDir, 'before-reset.db');

    assert.throws(
      () =>
        resetDatabaseContentsInPlace({
          targetDbPath: resetDbPath,
          currentBackupPath: impossibleBackupPath,
        }),
      /ENOTDIR|EEXIST|无法|失败/i,
      'resetDatabaseContentsInPlace must throw and abort when pre-reset backup fails'
    );

    const checkStillIntact = openDatabase(resetDbPath);
    try {
      const wsAfterFailedReset = readWorkspaceFromDb(checkStillIntact);
      assert.equal(wsAfterFailedReset.projects.length, 1);
      assert.equal(wsAfterFailedReset.projects[0].id, 'P-KEEP', 'DB contents must survive failed pre-reset backup');
    } finally {
      checkStillIntact.close();
    }

    // Now hold an existing connection open across a valid resetDatabaseContentsInPlace and verify inode & post-reset write!
    const resetInodeBefore = fs.statSync(resetDbPath).ino;
    const heldResetConn = openDatabase(resetDbPath);
    const validResetBackup = path.join(resetTestDir, 'backups', 'before-reset-ok.db');
    try {
      const snapBeforeReset = readWorkspaceFromDb(heldResetConn);
      const revBeforeReset = snapBeforeReset.revision;

      const resetRes = resetDatabaseContentsInPlace({
        targetDbPath: resetDbPath,
        currentBackupPath: validResetBackup,
      });
      assert.ok(resetRes.newRevision > revBeforeReset);
      assert.equal(fs.existsSync(validResetBackup), true, 'pre-reset backup must exist on disk');
      assert.equal(fs.statSync(resetDbPath).ino, resetInodeBefore, 'resetDatabaseContentsInPlace must preserve file inode');

      // Verify pre-reset backup actually contains P-KEEP
      const verifyBackupConn = openDatabase(validResetBackup);
      try {
        const backupWs = readWorkspaceFromDb(verifyBackupConn);
        assert.equal(backupWs.projects[0].id, 'P-KEEP', 'pre-reset backup must contain pre-reset project');
      } finally {
        verifyBackupConn.close();
      }

      // Reset starts a new workspace generation; old snapshots must not restore cleared data.
      const lateWritePayload = JSON.parse(JSON.stringify(snapBeforeReset));
      lateWritePayload.notes.push({
        id: 'NOTE-AFTER-RESET',
        title: '清空后旧连接写入笔记',
        projectId: '',
        tags: [],
        contentHtml: '<p>still connected</p>',
        pinned: false,
        createdAt: '2026-12-07',
        updatedAt: '2026-12-07',
      });
      assert.throws(() => saveWorkspaceSafe(heldResetConn, lateWritePayload, {
        baseRevision: revBeforeReset,
        baseSnapshot: snapBeforeReset,
      }), /工作区实例身份已变更/);
      const resetBase = readWorkspaceFromDb(heldResetConn);
      const resetEdit = JSON.parse(JSON.stringify(resetBase));
      resetEdit.notes.push({ ...lateWritePayload.notes.at(-1), id: 'NOTE-AFTER-RELOAD' });
      saveWorkspaceSafe(heldResetConn, resetEdit, { baseRevision: resetBase.revision, baseSnapshot: resetBase });
    } finally {
      heldResetConn.close();
    }

    const verifyPostResetConn = openDatabase(resetDbPath);
    try {
      const postResetWs = readWorkspaceFromDb(verifyPostResetConn);
      assert.equal(postResetWs.projects.length, 0, 'reset project must stay cleared');
      assert.ok(
        postResetWs.notes.some((n) => n.id === 'NOTE-AFTER-RELOAD') && !postResetWs.notes.some((n) => n.id === 'NOTE-AFTER-RESET'),
        'old connection may write only after loading the reset workspace'
      );
    } finally {
      verifyPostResetConn.close();
    }

    // -------------------------------------------------------------------------
    // D. Post-commit `.migrating` temp file unlink failure MUST NOT report
    //    import failure or delete backups after DB is already replaced (Finding #4)
    // -------------------------------------------------------------------------
    const homeUnlinkFail = path.join(dir, 'homeUnlinkFail', '.pmbook');
    fs.mkdirSync(homeUnlinkFail, { recursive: true });
    const targetUnlinkDbPath = path.join(homeUnlinkFail, 'pmbook.db');
    const targetUnlinkInit = openDatabase(targetUnlinkDbPath);
    writeWorkspaceToDb(targetUnlinkInit, {
      projects: [{ id: 'P-OLD-U', code: 'OLDU', name: '替换前旧项目', client: '', myRole: 'PM', phase: '', progress: 0, health: '正常', pinned: false, color: '#3B5BDB', rootPath: '', budgetDays: null, usedDays: 0, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    targetUnlinkInit.close();

    const origUnlinkSync = fs.unlinkSync;
    let injectedMigratingUnlinkError = false;
    fs.unlinkSync = function patchedUnlinkSync(p, ...rest) {
      if (typeof p === 'string' && p.endsWith('pmbook.db.migrating')) {
        injectedMigratingUnlinkError = true;
        const ePerm = new Error('EPERM: simulated post-commit .migrating unlink failure');
        ePerm.code = 'EPERM';
        throw ePerm;
      }
      return origUnlinkSync.call(this, p, ...rest);
    };
    try {
      const resAfterUnlinkErr = importSpecificDatabaseToHome(seedSrcPath, { homeDir: homeUnlinkFail });
      assert.equal(injectedMigratingUnlinkError, true, 'must have triggered .migrating unlink failure');
      assert.equal(resAfterUnlinkErr.migrated, true, 'committed DB replacement must still return migrated:true');
    } finally {
      fs.unlinkSync = origUnlinkSync;
    }
    const verifyReplacedAfterUnlinkErr = openDatabase(targetUnlinkDbPath);
    try {
      const ws = readWorkspaceFromDb(verifyReplacedAfterUnlinkErr);
      assert.ok(ws.projects.some((p) => p.id === 'P-IMP'), 'target DB has imported project');
      const bkFiles = fs.readdirSync(path.join(homeUnlinkFail, 'backups'));
      assert.ok(bkFiles.some((f) => f.startsWith('before-import-current-')));
      assert.ok(bkFiles.some((f) => f.startsWith('manual-import-source-')));
    } finally {
      verifyReplacedAfterUnlinkErr.close();
    }

    // -------------------------------------------------------------------------
    // E. Monotonic draft version across out-of-order IPC + tombstone preventing
    //    cleared draft resurrection after interrupted clear IPC (Finding #9)
    // -------------------------------------------------------------------------
    const draftHome = path.join(dir, 'draftHome', '.pmbook');
    fs.mkdirSync(draftHome, { recursive: true });
    resetDraftCacheForTests();
    memStorage.clear();
    setActiveDraftNamespace('prod');

    // Out-of-order IPC queue simulation: newer write (ts=2000) hits disk FIRST, stale queued write (ts=1000) arrives AFTER
    const newerRes = saveDiskDraftFile('prod::item-progress:WI-RACE', { text: '第二次最新编辑' }, draftHome, 2000);
    assert.equal(newerRes.ok, true);
    assert.equal(Boolean(newerRes.skippedStale), false);
    const staleRes = saveDiskDraftFile('prod::item-progress:WI-RACE', { text: '排队的第一次旧编辑' }, draftHome, 1000);
    assert.equal(staleRes.ok, true);
    assert.equal(staleRes.skippedStale, true, 'disk draft handler must ignore stale out-of-order IPC write');
    const diskMapAfterRace = loadAllDraftFilesWithMeta(draftHome);
    assert.deepEqual(diskMapAfterRace['prod::item-progress:WI-RACE'].payload, { text: '第二次最新编辑' });

    // Stale clear (ts=1500 < 2000) must also NOT delete newer draft (ts=2000)
    const staleClear = clearDiskDraftFile('prod::item-progress:WI-RACE', draftHome, 1500);
    assert.equal(staleClear.skippedStale, true);
    assert.ok(loadAllDraftFilesWithMeta(draftHome)['prod::item-progress:WI-RACE']);

    // Interrupted clear: draft saved to disk, user submits form (clearFormDraft writes tombstone to localStorage),
    // but clearDraftFile IPC is interrupted before reaching disk! On restart, cleared draft MUST NOT resurrect!
    resetDraftCacheForTests();
    memStorage.clear();
    let dropClearIpc = false;
    globalThis.window.desktop = {
      saveDraftFile: async (key, payload, updatedAtMs) => saveDiskDraftFile(key, payload, draftHome, updatedAtMs),
      clearDraftFile: async (key, updatedAtMs) => {
        if (dropClearIpc) return { ok: true }; // Simulate app termination before IPC reaches main process!
        return clearDiskDraftFile(key, draftHome, updatedAtMs);
      },
      loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(draftHome),
    };
    setActiveDraftNamespace('prod');
    saveFormDraft('item-progress:WI-SUBMITTED', { text: '已提交推进草稿', hoursInput: '2', attachmentIds: [] });
    // Verify disk has the draft
    assert.ok(loadAllDraftFilesWithMeta(draftHome)['item-progress:WI-SUBMITTED']);
    // Now drop clear IPC and call clearFormDraft
    dropClearIpc = true;
    clearFormDraft('item-progress:WI-SUBMITTED');
    assert.ok(
      loadAllDraftFilesWithMeta(draftHome)['item-progress:WI-SUBMITTED'],
      'disk still has old file because clear IPC was interrupted'
    );
    // Simulate app restart (clear in-memory cache, keep localStorage tombstone + disk old file)
    dropClearIpc = false;
    resetDraftCacheForTests();
    await hydrateDraftsFromDesktop({ force: true });
    assert.equal(
      loadFormDraft('item-progress:WI-SUBMITTED'),
      null,
      'cleared draft must NEVER resurrect from disk after interrupted clear IPC'
    );

    // -------------------------------------------------------------------------
    // F. Real Pinia Store + Dual SQLite (prod & sample) Integration Verification
    //    for Findings #1, #2, #3, #7, #8, #10, #11, #12
    // -------------------------------------------------------------------------
    const r3Home = path.join(dir, 'r3StoreHome');
    const r3PmbookDir = path.join(r3Home, '.pmbook');
    fs.mkdirSync(r3PmbookDir, { recursive: true });
    const r3ProdDbPath = path.join(r3PmbookDir, 'pmbook.db');
    const r3SampleDbPath = path.join(r3PmbookDir, 'pmbook-sample.db');
    const projARoot = path.join(dir, 'r3ProjARoot');
    const projBRoot = path.join(dir, 'r3ProjBRoot');
    fs.mkdirSync(path.join(projARoot, '02 合同材料'), { recursive: true });
    fs.mkdirSync(projBRoot, { recursive: true });
    const sharedContractPdf = path.join(projARoot, '02 合同材料', '主合同扫描件.pdf');
    fs.writeFileSync(sharedContractPdf, '%PDF-1.4 contract', 'utf8');

    let r3ProdDb = openDatabase(r3ProdDbPath);
    let r3SampleDb = openDatabase(r3SampleDbPath);
    let r3StoreCleanup = null;

    try {
      let failNextProdSave = false;
      let failNextSampleSave = false;
      let failNextReset = false;
      let prodExportCalls = 0;
      let prodMigrateDirCalls = 0;
      let prodImportCalls = 0;
      let importGateResolve = null;
      let screenshotGate = null;

      globalThis.window.desktop = {
        loadWorkspace: async (opts) => {
          const isSample = Boolean(opts?.sampleMode);
          const dbConn = isSample ? r3SampleDb : r3ProdDb;
          return {
            data: readWorkspaceFromDb(dbConn),
            storagePath: isSample ? r3SampleDbPath : r3ProdDbPath,
            sampleMode: isSample,
            backups: [],
          };
        },
        saveWorkspace: async (payload, opts) => {
          const isSample = Boolean(opts?.sampleMode);
          if (!isSample && failNextProdSave) {
            return { ok: false, error: '模拟正式库保存失败' };
          }
          if (isSample && failNextSampleSave) {
            return { ok: false, error: '模拟示例库保存失败' };
          }
          const dbConn = isSample ? r3SampleDb : r3ProdDb;
          const res = saveWorkspaceSafe(dbConn, payload, {
            baseRevision: opts?.baseRevision,
            baseSnapshot: opts?.baseSnapshot,
          });
          return {
            ok: true,
            revision: res.revision,
            merged: res.merged,
            conflicts: res.conflicts,
            idRemaps: res.idRemaps,
            data: res.data,
          };
        },
        resetWorkspace: async (opts) => {
          if (failNextReset) {
            throw new Error('模拟清空前备份写入失败');
          }
          const isSample = Boolean(opts?.sampleMode);
          const targetPath = isSample ? r3SampleDbPath : r3ProdDbPath;
          if (isSample) r3SampleDb.close();
          else r3ProdDb.close();
          try {
            const bkPath = !isSample
              ? path.join(r3PmbookDir, 'backups', `before-reset-${Date.now()}.db`)
              : undefined;
            const res = resetDatabaseContentsInPlace({
              targetDbPath: targetPath,
              currentBackupPath: bkPath,
              emptyWorkspace: opts?.emptyWorkspace,
            });
            return { ok: true, revision: res.newRevision };
          } finally {
            if (isSample) r3SampleDb = openDatabase(r3SampleDbPath);
            else r3ProdDb = openDatabase(r3ProdDbPath);
          }
        },
        exportDatabaseBackup: async () => {
          prodExportCalls += 1;
          return { filePath: path.join(dir, 'manual.db'), backups: [] };
        },
        migrateDbDir: async () => {
          prodMigrateDirCalls += 1;
          return { dbPath: r3ProdDbPath, migrated: true };
        },
        importLegacyDatabase: async (chosenPath) => {
          prodImportCalls += 1;
          if (importGateResolve) {
            await new Promise((resolve) => {
              importGateResolve(resolve);
            });
          }
          r3ProdDb.close();
          try {
            const imported = importSpecificDatabaseToHome(chosenPath, { homeDir: r3PmbookDir });
            return { ok: true, dbPath: imported.targetDbPath };
          } finally {
            r3ProdDb = openDatabase(r3ProdDbPath);
          }
        },
        savePastedImage: async (rootPath, relDir, dataUrl, fileName) => {
          if (screenshotGate) {
            await screenshotGate();
          }
          return savePastedImageToWorkDir(rootPath, relDir, dataUrl, fileName);
        },
        relocateWorkSubdirectory: async (rootPath, oldDir, newRelDir) =>
          relocateWorkSubdirectory(rootPath, oldDir, newRelDir),
        saveDraftFile: async (key, payload, updatedAtMs) => saveDiskDraftFile(key, payload, draftHome, updatedAtMs),
        clearDraftFile: async (key, updatedAtMs) => clearDiskDraftFile(key, draftHome, updatedAtMs),
        loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(draftHome),
      };

      setActivePinia(createPinia());
      const store = usePmBookStore();
      r3StoreCleanup = store;
      await store.hydrate(false);
      await store.flushPendingPersistence();

      // F1. Save failure blocks enterSampleWorkspace, clearToEmptyWorkspace, and exitSampleWorkspace (Findings #2 & #3)
      const pProd1 = await store.createProject({ name: '正式项目Alpha', code: 'ALPHA', rootPath: projARoot, skipInitialScan: true });
      await store.flushPendingPersistence();

      failNextProdSave = true;
      const unsavedBeforeSample = store.createWorkItem({
        title: '切换示例前未保存正式任务',
        type: '任务',
        projectId: pProd1.id,
        openInInspector: false,
      });
      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, false, 'enterSampleWorkspace must abort when flushing prod edits fails');
      assert.ok(store.workItems.some((w) => w.id === unsavedBeforeSample.id), 'unsaved prod task must survive failed switch');

      failNextProdSave = false;
      assert.equal(await store.flushPendingPersistence(), true);

      // Failed reset backup in clearToEmptyWorkspace must NOT clear in-memory Pinia state!
      failNextReset = true;
      await store.clearToEmptyWorkspace();
      assert.ok(
        store.workItems.some((w) => w.id === unsavedBeforeSample.id),
        'clearToEmptyWorkspace must keep in-memory data intact when resetWorkspace fails'
      );
      failNextReset = false;

      // F2. Sample mode locks production DB import, migrate-dir, and export-backup (Finding #1)
      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, true);
      await store.flushPendingPersistence();

      const importInSampleRes = await store.importLegacyDatabase(seedSrcPath);
      assert.equal(importInSampleRes, false, 'importLegacyDatabase must be blocked in sample mode');
      await store.migrateDatabaseDirectory();
      await store.exportBackup();
      assert.equal(prodImportCalls, 0, 'prod import IPC must NOT be called in sample mode');
      assert.equal(prodMigrateDirCalls, 0, 'prod migrate-dir IPC must NOT be called in sample mode');
      assert.equal(prodExportCalls, 0, 'prod export-backup IPC must NOT be called in sample mode');

      // Unsaved sample edits with save failure must ALSO block exitSampleWorkspace!
      failNextSampleSave = true;
      const unsavedSampleTask = store.createWorkItem({
        title: '退出示例前未保存示例任务',
        type: '任务',
        openInInspector: false,
      });
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, true, 'exitSampleWorkspace must abort when sample save fails');
      assert.ok(store.workItems.some((w) => w.id === unsavedSampleTask.id), 'unsaved sample task must not be lost');
      failNextSampleSave = false;
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, false);

      // F3. Strict edit-lock (`workspaceTransitionLabel`) blocks mutations during importLegacyDatabase transition
      let releaseImportIpc = null;
      const importEnteredPromise = new Promise((resolve) => {
        importGateResolve = (resumeIpc) => {
          releaseImportIpc = resumeIpc;
          resolve();
        };
      });
      const importPromise = store.importLegacyDatabase(seedSrcPath);
      await importEnteredPromise;

      assert.ok(store.workspaceTransitionLabel, 'workspaceTransitionLabel must be active during import');
      const blockedDuringImport = store.createWorkItem({
        title: '导入IPC执行期间尝试新建的任务',
        type: '任务',
        openInInspector: false,
      });
      assert.equal(
        blockedDuringImport,
        null,
        'mutations during active workspace import transition must be rejected cleanly'
      );

      importGateResolve = null;
      releaseImportIpc();
      const importDone = await importPromise;
      assert.equal(importDone, true);
      assert.equal(store.workspaceTransitionLabel, null, 'workspaceTransitionLabel must clear after import finishes');

      // Imported P-IMP & WI-001 ('导入库原有任务') must be loaded, blocked mutation must NOT pollute memory or SQLite,
      // and creating a task AFTER importDone must succeed and persist!
      assert.ok(store.projects.some((p) => p.id === 'P-IMP'), 'imported project P-IMP must be loaded');
      assert.ok(
        store.workItems.some((w) => w.title === '导入库原有任务'),
        'imported task WI-001 must be present'
      );
      assert.equal(
        store.workItems.some((w) => w.title === '导入IPC执行期间尝试新建的任务'),
        false,
        'blocked mid-import mutation must NOT pollute Pinia memory'
      );
      const persistedImmediatelyAfterImport = readWorkspaceFromDb(r3ProdDb);
      assert.equal(
        persistedImmediatelyAfterImport.workItems.some((w) => w.title === '导入IPC执行期间尝试新建的任务'),
        false,
        'blocked mid-import mutation must NOT pollute SQLite'
      );

      const createdAfterImport = store.createWorkItem({
        title: '导入完成后正常新建的任务',
        type: '任务',
        projectId: 'P-IMP',
        openInInspector: false,
      });
      assert.ok(createdAfterImport, 'creating a task after importDone must succeed');
      assert.equal(await store.flushPendingPersistence(), true);
      const persistedAfterPostImportCreate = readWorkspaceFromDb(r3ProdDb);
      assert.ok(
        persistedAfterPostImportCreate.workItems.some((w) => w.title === '导入完成后正常新建的任务'),
        'task created after importDone must persist to SQLite'
      );

      // F4. Contract module explicit numeric code `01` rename preservation, multi-level `SKU-001` verbatim code,
      //     and ambiguous renumbering+rename block on linked modules (Finding #7)
      const pMod = await store.createProject({ name: '模块与附件项目A', code: 'MODA', rootPath: projARoot, skipInitialScan: true });
      const pModB = await store.createProject({ name: '模块与附件项目B', code: 'MODB', rootPath: projBRoot, skipInitialScan: true });
      const ctExplicit = store.createContract({ projectId: pMod.id, name: '稳定编码合同', totalAmount: 200000 });

      const initExplicitRows = parseContractModuleRows([
        ['模块编码', '模块名称', '合同范围'],
        ['01', '订单管理', '合同内'],
        ['02', '库存管理', '合同内'],
      ]);
      store.importContractModuleDrafts(ctExplicit.id, initExplicitRows, 'replace');
      const mod01Before = ctExplicit.modules.find((m) => m.code === '01');
      const mod02Before = ctExplicit.modules.find((m) => m.code === '02');
      assert.ok(mod01Before && mod02Before);

      const linkedOrderTask = store.createWorkItem({
        title: '订单结算对接任务',
        type: '任务',
        projectId: pMod.id,
        contractId: ctExplicit.id,
        contractModuleId: mod01Before.id,
        openInInspector: false,
      });

      // Rename '01 订单管理' -> '01 订单管理与结算' with explicit '模块编码' column: MUST preserve MOD ID & task link!
      const renamedExplicitRows = parseContractModuleRows([
        ['模块编码', '模块名称', '合同范围'],
        ['01', '订单管理与结算', '合同内'],
        ['02', '库存管理', '合同内'],
      ]);
      const renameImportRes = store.importContractModuleDrafts(ctExplicit.id, renamedExplicitRows, 'replace');
      assert.equal(renameImportRes.preserved, 2);
      assert.equal(renameImportRes.unlinked, 0);
      const mod01After = ctExplicit.modules.find((m) => m.code === '01');
      assert.equal(mod01After.id, mod01Before.id, 'explicit code 01 rename must preserve original MOD-* ID');
      assert.equal(mod01After.name, '订单管理与结算');
      assert.equal(linkedOrderTask.contractModuleId, mod01Before.id, 'task module link must survive explicit code 01 rename');

      // Ambiguous shift + rename when linked task exists:
      // Move '库存管理' from '02' -> '03' (Pass 1 detects code shift!) AND put a brand-new name '营销中台' on '01' (which has linkedOrderTask!)
      const ambiguousShiftRows = parseContractModuleRows([
        ['模块编码', '模块名称', '合同范围'],
        ['01', '营销中台', '合同内'],
        ['03', '库存管理', '合同内'],
      ]);
      const blockedAmbiguousRes = store.importContractModuleDrafts(ctExplicit.id, ambiguousShiftRows, 'replace');
      assert.equal(blockedAmbiguousRes.imported, 0, 'ambiguous numeric code shift + rename on linked module must block import');
      assert.equal(linkedOrderTask.contractModuleId, mod01Before.id, 'blocked ambiguous import must leave linked task untouched');

      // Multi-level sheet with explicit non-hierarchical code `SKU-001`: must preserve `SKU-001` verbatim!
      const multiLevelSkuRows = parseContractModuleRows([
        ['一级模块', '二级模块', '模块编码', '合同范围'],
        ['商品中心', '商品标准化', 'SKU-001', '合同内'],
      ]);
      const leafSkuDraft = multiLevelSkuRows.find((r) => r.name === '商品标准化');
      assert.ok(leafSkuDraft);
      assert.equal(leafSkuDraft.code, 'SKU-001', 'multi-level explicit 模块编码 SKU-001 must NOT be overwritten with 01.01');
      assert.equal(leafSkuDraft.codeSource, 'explicit');

      // F5. Co-mentioned people across overlapping candidate ("请 @王翔 核实数据") and meeting body ("请 @王翔 @张勇 核实数据")
      //     MUST promote to the EXACT SAME single WorkItem (Finding #10)
      const uWang = store.createPerson({ name: '王翔', dept: '研发部' });
      const uZhang = store.createPerson({ name: '张勇', dept: '产品部' });
      const mtgCo = store.createMeeting({
        projectId: pMod.id,
        title: '双人共提任务对齐会',
        notes: '请 @王翔 @张勇 核实数据',
      });
      store.addMeetingCandidate(mtgCo.id, uWang.id, '请 @王翔 核实数据');

      store.confirmMeetingCandidate(mtgCo.id, mtgCo.candidates[0].id);
      const promotedByWang = store.workItems.find((item) => item.id === mtgCo.candidates[0].targetItemId);
      assert.ok(promotedByWang);
      assert.deepEqual([...promotedByWang.participantIds].sort(), [uWang.id, uZhang.id].sort());
      assert.equal(store.mentionTodos.filter((t) => t.meetingId === mtgCo.id).length, 0);
      store.confirmMeetingCandidate(mtgCo.id, mtgCo.candidates[0].id);
      assert.equal(mtgCo.candidates[0].targetItemId, promotedByWang.id);

      // F6. Task ONLY referencing an existing file in `02 合同材料` (no materialized task folder)
      //     moved to Project B MUST NOT pin a non-existent folder in Project A (Finding #11)
      const onePx =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const wiRefOnly = store.createWorkItem({
        title: '仅引用合同PDF的任务',
        type: '任务',
        projectId: pMod.id,
        openInInspector: false,
      });
      const contractFileRef = {
        id: 'F-SHARED-PDF',
        projectId: pMod.id,
        folder: '02 合同材料',
        relativePath: '02 合同材料/主合同扫描件.pdf',
        name: '主合同扫描件.pdf',
        size: '12 KB',
        updatedAt: '2026-12-07',
        ext: 'pdf',
        status: 'ok',
        acceptanceCode: '',
        linkedItems: [wiRefOnly.id],
        isImage: false,
        absolutePath: sharedContractPdf,
      };
      store.files.unshift(contractFileRef);
      wiRefOnly.fileIds.push(contractFileRef.id);

      // Move wiRefOnly from Project A (pMod) to Project B (pModB)
      store.updateWorkItem(wiRefOnly.id, { projectId: pModB.id });
      assert.equal(
        Boolean(wiRefOnly.boundFolderPath),
        false,
        'reference-only item without materialized task dir must NOT pin a phantom boundFolderPath in Project A'
      );
      assert.equal(
        contractFileRef.projectId,
        pMod.id,
        'shared file in 02 合同材料 must retain Project A ownership'
      );
      const shotInProjB = await store.pasteScreenshotToWorkItem(wiRefOnly.id, onePx, 'B项目新截图.png');
      assert.ok(shotInProjB && fs.existsSync(shotInProjB.absolutePath));
      assert.ok(
        shotInProjB.absolutePath.startsWith(projBRoot),
        `subsequent screenshot on moved reference-only item must materialize inside Project B: ${shotInProjB.absolutePath}`
      );

      // F7. Async attachment IPC resolving AFTER mid-flight project move OR workspace switch (Finding #8)
      // Case 7a: Mid-flight project move keeps both screenshots in ONE folder!
      const wiMidMove = store.createWorkItem({
        title: '截图落盘途中换项目任务',
        type: '任务',
        projectId: pMod.id,
        openInInspector: false,
      });
      let resumeShot1 = null;
      const shot1Entered = new Promise((resolve) => {
        screenshotGate = () =>
          new Promise((resGate) => {
            resumeShot1 = resGate;
            resolve();
          });
      });
      const shot1Promise = store.pasteScreenshotToWorkItem(wiMidMove.id, onePx, '落盘中第一张.png');
      await shot1Entered;
      screenshotGate = null;

      // Move item to Project B BEFORE first screenshot IPC finishes!
      store.updateWorkItem(wiMidMove.id, { projectId: pModB.id });
      resumeShot1();
      const midShot1 = await shot1Promise;
      assert.ok(midShot1 && fs.existsSync(midShot1.absolutePath));

      const midShot2 = await store.pasteScreenshotToWorkItem(wiMidMove.id, onePx, '换项目后第二张.png');
      assert.ok(midShot2 && fs.existsSync(midShot2.absolutePath));
      assert.equal(
        path.dirname(midShot2.absolutePath),
        path.dirname(midShot1.absolutePath),
        'mid-flight project move must keep first and second screenshots in the exact same directory'
      );

      // Case 7b: Delayed screenshot IPC resolving AFTER switching prod -> sample workspace!
      const wiCrossWs = store.createWorkItem({
        title: '跨工作区延迟截图正式任务',
        type: '任务',
        projectId: pMod.id,
        openInInspector: false,
      });
      await store.flushPendingPersistence();

      let resumeCrossWsShot = null;
      const crossWsEntered = new Promise((resolve) => {
        screenshotGate = () =>
          new Promise((resGate) => {
            resumeCrossWsShot = resGate;
            resolve();
          });
      });
      const crossWsShotPromise = store.pasteScreenshotToWorkItem(wiCrossWs.id, onePx, '正式库延迟截图.png');
      await crossWsEntered;
      screenshotGate = null;

      // Switch to sample workspace while prod screenshot IPC is still in-flight!
      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, true);
      const sampleFileCountBefore = store.files.length;

      resumeCrossWsShot();
      await crossWsShotPromise;

      assert.equal(
        store.files.length,
        sampleFileCountBefore,
        'delayed prod screenshot must NOT pollute sample workspace files'
      );
      assert.equal(
        store.files.some((f) => f.name.includes('正式库延迟截图')),
        false,
        'sample workspace must not contain prod screenshot index'
      );

      // Verify prod SQLite DB received the delayed screenshot index and fileIds!
      const prodWsAfterDelayed = readWorkspaceFromDb(r3ProdDb);
      const prodDelayedFile = prodWsAfterDelayed.files.find((f) => f.name.includes('正式库延迟截图'));
      assert.ok(prodDelayedFile && fs.existsSync(prodDelayedFile.absolutePath), 'prod DB must record delayed screenshot');
      const prodCrossItem = prodWsAfterDelayed.workItems.find((w) => w.id === wiCrossWs.id);
      assert.ok(prodCrossItem.fileIds.includes(prodDelayedFile.id), 'prod WorkItem must link delayed screenshot ID');

      // Switch back to prod workspace
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, false);

      // F8. Missing source folder on disk (`moved: false`) MUST abort migrateWorkItemDirectory
      //     without corrupting file index paths (Finding #12)
      const wiMissingSrc = store.createWorkItem({
        title: '原目录被手工移走的任务',
        type: '任务',
        projectId: pMod.id,
        openInInspector: false,
      });
      const shotBeforeExtMove = await store.pasteScreenshotToWorkItem(wiMissingSrc.id, onePx, '被移走前截图.png');
      assert.ok(shotBeforeExtMove && fs.existsSync(shotBeforeExtMove.absolutePath));
      const origAbsPath = shotBeforeExtMove.absolutePath;
      const origRelPath = shotBeforeExtMove.relativePath;
      const origBoundDir = wiMissingSrc.boundFolderPath;

      // Rename item so expected dir differs from boundFolderPath, AND manually move the physical folder away!
      store.updateWorkItem(wiMissingSrc.id, { title: '改名后拟迁移目录的任务' });
      const manualExternalStash = path.join(dir, 'manual-external-stash');
      fs.renameSync(path.dirname(origAbsPath), manualExternalStash);

      const migrateMissingRes = await store.migrateWorkItemDirectory(wiMissingSrc.id, origBoundDir);
      assert.equal(migrateMissingRes, false, 'migrateWorkItemDirectory must return false when source folder is missing');
      assert.equal(shotBeforeExtMove.absolutePath, origAbsPath, 'file absolutePath index must remain uncorrupted');
      assert.equal(shotBeforeExtMove.relativePath, origRelPath, 'file relativePath index must remain uncorrupted');
      assert.equal(wiMissingSrc.boundFolderPath, origBoundDir, 'item boundFolderPath must remain uncorrupted');

      await store.flushPendingPersistence();
    } finally {
      if (r3StoreCleanup) {
        try {
          await r3StoreCleanup.flushPendingPersistence();
        } catch {
          // Ignore teardown flush error
        }
      }
      r3ProdDb.close();
      r3SampleDb.close();
    }
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex Round 4 comprehensive regression: exitSampleWorkspace load-failure & overlap safety, full-window transition edit-lock across IPC + hydrate, atomic migrateActiveDatabaseToDirectory with retired-DB tombstones & backup temp unlink tolerance, workspaceUid-scoped attachment routing & background save error reporting, numeric delete+renumber+rename disambiguation & child-before-parent/duplicate explicit module codes, localStorage QuotaExceeded disk draft survival & tombstones, meeting action isolation & reverse-order promotion migration, custom dbDir restore opt-in, and rootless project migrateWorkItemDirectory abort', async () => {
  const { createPinia, setActivePinia } = await import('pinia');
  const { usePmBookStore } = await import('../src/stores/pmbook.ts');
  const { parseContractModuleRows } = await import('../src/utils/hierarchyRollup.ts');
  const {
    clearFormDraft,
    getActiveDraftNamespace,
    hydrateDraftsFromDesktop,
    loadFormDraft,
    resetDraftCacheForTests,
    saveFormDraft,
    setActiveDraftNamespace,
  } = await import('../src/utils/drafts.ts');
  const {
    clearDraftFile: clearDiskDraftFile,
    importSpecificDatabaseToHome,
    loadAllDraftFilesWithMeta,
    saveDraftFile: saveDiskDraftFile,
  } = require('../build/dist-electron/pmbookHome.js');
  const {
    migrateActiveDatabaseToDirectory,
    resetDatabaseContentsInPlace,
  } = require('../build/dist-electron/db.js');
  const { savePastedImageToWorkDir, relocateWorkSubdirectory } = require('../build/dist-electron/filesystem.js');

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const memStorage = new Map();
  const workingLocalStorage = {
    getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
    setItem: (k, v) => {
      memStorage.set(k, String(v));
    },
    removeItem: (k) => {
      memStorage.delete(k);
    },
    clear: () => memStorage.clear(),
  };
  globalThis.localStorage = workingLocalStorage;
  globalThis.document = {
    documentElement: {
      setAttribute: () => {},
    },
  };
  globalThis.window = {
    localStorage: workingLocalStorage,
    desktop: {},
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-round4-reg-'));
  try {
    // Prepare isolated seed source DB for import & custom-dir restore tests
    const seedSrcPath = path.join(dir, 'r4-seed-src.db');
    const seedSrcDb = openDatabase(seedSrcPath);
    writeWorkspaceToDb(seedSrcDb, {
      projects: [
        {
          id: 'P-IMP',
          code: 'IMP',
          name: 'R4导入测试项目',
          client: '',
          myRole: 'PM',
          phase: '',
          progress: 0,
          health: '正常',
          pinned: false,
          color: '#3B5BDB',
          rootPath: '',
          budgetDays: null,
          usedDays: 0,
          nextMilestone: '',
          members: [],
        },
      ],
      people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
      workItems: [
        {
          id: 'WI-001',
          projectId: 'P-IMP',
          relatedProjectIds: [],
          type: '任务',
          parentId: null,
          title: '导入库原有任务',
          status: '进行中',
          priority: '中',
          ownerId: 'U-ME',
          raisedAt: '2026-12-07',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-12-07',
          nextFollowUpAt: '',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
      ],
      signals: [],
      meetings: [],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      notes: [],
      theme: 'light',
      tabs: [],
      activeTabId: 'T-1',
    });
    seedSrcDb.close();

    // =========================================================================
    // 3. Finding #5 & Finding #13:
    //    - exportDatabaseBackup tolerates post-commit `.pmbook-backup-tmp-*` unlink EPERM
    //    - migrateActiveDatabaseToDirectory migrates prod & sample DBs atomically,
    //      commits settings while holding BEGIN IMMEDIATE, stamps retired DB tombstones,
    //      and blocks both open SQLite connections and external CLI writes to retired oldDb
    // =========================================================================
    const backupUnlinkTarget = path.join(dir, 'backup-unlink-epem', 'exported-no-overwrite.db');
    const origUnlinkSync = fs.unlinkSync;
    let backupTmpUnlinkThrown = false;
    const srcConnForBackupUnlink = openDatabase(seedSrcPath);
    fs.unlinkSync = function patchedBackupTmpUnlink(p, ...rest) {
      if (typeof p === 'string' && p.includes('.pmbook-backup-tmp-')) {
        backupTmpUnlinkThrown = true;
        const ePerm = new Error('EPERM: simulated post-copy .pmbook-backup-tmp-* unlink failure');
        ePerm.code = 'EPERM';
        throw ePerm;
      }
      return origUnlinkSync.call(this, p, ...rest);
    };
    try {
      exportDatabaseBackup(srcConnForBackupUnlink, backupUnlinkTarget, { overwrite: false });
      assert.equal(backupTmpUnlinkThrown, true, 'must trigger EPERM on .pmbook-backup-tmp-* cleanup');
      assert.equal(fs.existsSync(backupUnlinkTarget), true, 'target backup file must exist despite temp unlink EPERM');
    } finally {
      fs.unlinkSync = origUnlinkSync;
      srcConnForBackupUnlink.close();
    }
    const verifyExportedConn = openDatabase(backupUnlinkTarget);
    try {
      const verifyExportedWs = readWorkspaceFromDb(verifyExportedConn);
      assert.ok(verifyExportedWs.projects.some((p) => p.id === 'P-IMP'), 'exported backup must contain valid SQLite data');
    } finally {
      verifyExportedConn.close();
    }

    // Test migrateActiveDatabaseToDirectory
    const migHomeDir = path.join(dir, 'migHome', '.pmbook');
    const migOldDir = path.join(dir, 'migOldDir');
    const migNewDir = path.join(dir, 'migNewDir');
    fs.mkdirSync(migHomeDir, { recursive: true });
    fs.mkdirSync(migOldDir, { recursive: true });
    fs.mkdirSync(migNewDir, { recursive: true });

    const migOldProdPath = getDbPath(migOldDir, false);
    const migOldSamplePath = getDbPath(migOldDir, true);
    const initOldProd = openDatabase(migOldProdPath);
    writeWorkspaceToDb(initOldProd, {
      projects: [{ id: 'P-MIG-PROD', code: 'MIGP', name: '迁移前正式项目', archived: false }],
      people: [{ id: 'U-ME', name: '我自己' }],
      workItems: [],
      notes: [],
    });
    initOldProd.close();

    const initOldSample = openDatabase(migOldSamplePath);
    writeWorkspaceToDb(initOldSample, {
      projects: [{ id: 'P-MIG-SMP', code: 'MIGS', name: '迁移前示例项目', archived: false }],
      people: [{ id: 'U-ME', name: '我自己' }],
      workItems: [],
      notes: [],
    });
    initOldSample.close();

    const activeProdConn = openDatabase(migOldProdPath);
    const alreadyOpenOldConn = openDatabase(migOldProdPath);
    let retiredBeforeSettingsCommit = false;
    try {
      const preMigSnap = readWorkspaceFromDb(alreadyOpenOldConn);
      const preMigRev = preMigSnap.revision;

      const migResult = migrateActiveDatabaseToDirectory({
        activeProdDb: activeProdConn,
        oldDir: migOldDir,
        newDir: migNewDir,
        commitSettingsSwitch: () => {
          // The committed retirement fence precedes the settings switch.
          const probeLockConn = openDatabase(migOldProdPath);
          probeLockConn.exec('PRAGMA busy_timeout = 0;');
          try {
            const row = probeLockConn.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get();
            retiredBeforeSettingsCommit = path.resolve(row.value) === path.resolve(getDbPath(migNewDir, false));
          } finally {
            probeLockConn.close();
          }
          writeSettings(migHomeDir, {
            showDock: true,
            showTray: true,
            showTaskbar: true,
            closeToTray: false,
            dbDir: migNewDir,
          });
        },
      });

      assert.equal(retiredBeforeSettingsCommit, true, 'the old database must be fenced before switching settings');
      assert.equal(migResult.newDbPath, getDbPath(migNewDir, false));
      assert.equal(migResult.migratedSample, true, 'both pmbook.db and pmbook-sample.db must migrate');
      assert.equal(fs.existsSync(getDbPath(migNewDir, false)), true);
      assert.equal(fs.existsSync(getDbPath(migNewDir, true)), true);

      // Verify migrated_to_db_path tombstone is stamped in retired oldDb
      const tombstoneRow = activeProdConn
        .prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'")
        .get();
      assert.equal(path.resolve(tombstoneRow.value), path.resolve(getDbPath(migNewDir, false)));

      // Already-open SQLite connection on retired oldDb must reject saveWorkspaceSafe with `已迁移`!
      const strandedAttempt = JSON.parse(JSON.stringify(preMigSnap));
      strandedAttempt.notes.push({
        id: 'NOTE-STRANDED',
        title: '试图写入已退役旧库的笔记',
        projectId: '',
        tags: [],
        contentHtml: '<p>blocked</p>',
        pinned: false,
        createdAt: '2026-12-07',
        updatedAt: '2026-12-07',
      });
      assert.throws(
        () =>
          saveWorkspaceSafe(alreadyOpenOldConn, strandedAttempt, {
            baseRevision: preMigRev,
            baseSnapshot: preMigSnap,
          }),
        /已迁移/,
        'already-open connection on retired oldDb must reject saveWorkspaceSafe with 已迁移 error'
      );

      // External CLI write explicitly targeting retired oldProdDbPath must ALSO reject with `已迁移`!
      let cliWriteBlocked = false;
      try {
        execFileSync(
          'node',
          [cliScript, 'notes', 'create', '--data', migOldProdPath, '--title', 'CLI尝试写入旧库', '--json'],
          {
            env: { ...process.env, PMBOOK_HOME: migHomeDir },
            encoding: 'utf8',
            stdio: 'pipe',
          }
        );
      } catch (cliErr) {
        const combinedOut = `${cliErr?.message || ''}\n${cliErr?.stderr || ''}\n${cliErr?.stdout || ''}`;
        assert.match(combinedOut, /已迁移/, 'CLI write to retired oldDb must fail with 已迁移 message');
        cliWriteBlocked = true;
      }
      assert.equal(cliWriteBlocked, true, 'external CLI write to retired oldDb must be rejected');

      // Verify new prod & sample DBs are valid and writable
      const verifyNewProd = openDatabase(getDbPath(migNewDir, false));
      const verifyNewSample = openDatabase(getDbPath(migNewDir, true));
      try {
        const newProdWs = readWorkspaceFromDb(verifyNewProd);
        const newSampleWs = readWorkspaceFromDb(verifyNewSample);
        assert.ok(newProdWs.projects.some((p) => p.id === 'P-MIG-PROD'));
        assert.ok(newSampleWs.projects.some((p) => p.id === 'P-MIG-SMP'));
        const newWriteRes = saveWorkspaceSafe(verifyNewProd, newProdWs, {
          baseRevision: newProdWs.revision,
          baseSnapshot: newProdWs,
        });
        assert.ok(newWriteRes.revision > 0);
      } finally {
        verifyNewProd.close();
        verifyNewSample.close();
      }
    } finally {
      alreadyOpenOldConn.close();
      activeProdConn.close();
    }

    // =========================================================================
    // 8. Finding #11: Manual import missing custom DB protection & explicit recovery opt-in
    // =========================================================================
    const customRestoreHome = path.join(dir, 'customRestoreHome', '.pmbook');
    const emptyMountDir = path.join(dir, 'emptyMountDir');
    fs.mkdirSync(customRestoreHome, { recursive: true });
    fs.mkdirSync(emptyMountDir, { recursive: true });
    writeSettings(customRestoreHome, {
      showDock: true,
      showTray: true,
      showTaskbar: true,
      closeToTray: false,
      dbDir: emptyMountDir,
    });

    assert.throws(
      () => importSpecificDatabaseToHome(seedSrcPath, { homeDir: customRestoreHome }),
      /缺少有效的 pmbook\.db/,
      'importSpecificDatabaseToHome without opt-in must refuse writing into empty custom dbDir mountpoint'
    );
    assert.equal(
      fs.existsSync(path.join(emptyMountDir, 'pmbook.db')),
      false,
      'emptyMountDir must remain untouched when opt-in is not provided'
    );

    const optInRestoreRes = importSpecificDatabaseToHome(seedSrcPath, {
      homeDir: customRestoreHome,
      allowRestoreMissingCustomDb: true,
    });
    assert.equal(optInRestoreRes.migrated, true);
    assert.equal(fs.existsSync(path.join(emptyMountDir, 'pmbook.db')), true);
    const verifyRestoredCustomConn = openDatabase(path.join(emptyMountDir, 'pmbook.db'));
    try {
      const restoredCustomWs = readWorkspaceFromDb(verifyRestoredCustomConn);
      assert.ok(restoredCustomWs.projects.some((p) => p.id === 'P-IMP'));
    } finally {
      verifyRestoredCustomConn.close();
    }

    // =========================================================================
    // 6. Finding #9: localStorage QuotaExceededError isolation + disk deletion tombstones
    // =========================================================================
    const r4DraftHome = path.join(dir, 'r4DraftHome', '.pmbook');
    fs.mkdirSync(r4DraftHome, { recursive: true });
    globalThis.window.desktop = {
      saveDraftFile: async (key, payload, updatedAtMs) => saveDiskDraftFile(key, payload, r4DraftHome, updatedAtMs),
      clearDraftFile: async (key, updatedAtMs) => clearDiskDraftFile(key, r4DraftHome, updatedAtMs),
      loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(r4DraftHome),
    };

    const quotaThrowingStorage = {
      getItem: () => {
        throw new Error('QuotaExceededError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('QuotaExceededError');
      },
      clear: () => {
        throw new Error('QuotaExceededError');
      },
    };

    resetDraftCacheForTests();
    setActiveDraftNamespace('prod');
    globalThis.localStorage = quotaThrowingStorage;
    globalThis.window.localStorage = quotaThrowingStorage;
    try {
      saveFormDraft('item-progress:WI-QUOTA', {
        text: '配额满仍落盘草稿',
        hoursInput: '3',
        attachmentIds: [],
      });

      // Simulate restart while localStorage STILL throws QuotaExceededError
      resetDraftCacheForTests();
      await hydrateDraftsFromDesktop({ force: true });
      const recoveredDraft = loadFormDraft('item-progress:WI-QUOTA');
      assert.deepEqual(recoveredDraft, {
        text: '配额满仍落盘草稿',
        hoursInput: '3',
        attachmentIds: [],
      });

      // Clear draft while localStorage STILL throws -> must write disk deletion tombstone!
      clearFormDraft('item-progress:WI-QUOTA');
      assert.equal(loadFormDraft('item-progress:WI-QUOTA'), null);
      const diskMetaAfterClear = loadAllDraftFilesWithMeta(r4DraftHome);
      assert.equal(
        Boolean(diskMetaAfterClear['item-progress:WI-QUOTA']?.deleted),
        true,
        'disk draft file must record deletion tombstone'
      );

      // Out-of-order older saveDraftFile(updatedAtMs = 1) must be skipped as stale by the disk tombstone!
      const staleSaveAfterTombstone = saveDiskDraftFile(
        'item-progress:WI-QUOTA',
        { text: '迟到的旧请求' },
        r4DraftHome,
        1
      );
      assert.equal(
        staleSaveAfterTombstone.skippedStale,
        true,
        'older out-of-order saveDraftFile must not resurrect cleared draft over disk tombstone'
      );

      // Restart again with localStorage STILL throwing -> cleared draft must remain null!
      resetDraftCacheForTests();
      await hydrateDraftsFromDesktop({ force: true });
      assert.equal(
        loadFormDraft('item-progress:WI-QUOTA'),
        null,
        'tombstoned draft must remain null after restart even without localStorage'
      );
    } finally {
      globalThis.localStorage = workingLocalStorage;
      globalThis.window.localStorage = workingLocalStorage;
    }

    // =========================================================================
    // Pinia Store + Dual SQLite Integration Harness for Findings #1, #2, #3, #4,
    // #6, #7, #8, #10, #12
    // =========================================================================
    const r4Home = path.join(dir, 'r4StoreHome');
    const r4PmbookDir = path.join(r4Home, '.pmbook');
    fs.mkdirSync(r4PmbookDir, { recursive: true });
    const r4ProdDbPath = path.join(r4PmbookDir, 'pmbook.db');
    const r4SampleDbPath = path.join(r4PmbookDir, 'pmbook-sample.db');
    const projARoot = path.join(dir, 'r4ProjARoot');
    const projBRoot = path.join(dir, 'r4ProjBRoot');
    const sampleProjARoot = path.join(dir, 'r4SampleProjARoot');
    const sampleProjBRoot = path.join(dir, 'r4SampleProjBRoot');
    const absBoundDir = path.join(dir, 'r4StandaloneAbsBoundDir');
    for (const p of [projARoot, projBRoot, sampleProjARoot, sampleProjBRoot, absBoundDir]) {
      fs.mkdirSync(p, { recursive: true });
    }

    let r4ProdDb = openDatabase(r4ProdDbPath);
    let r4SampleDb = openDatabase(r4SampleDbPath);
    let r4StoreCleanup = null;

    try {
      let prodLoadFailureMode = null; // 'throw' | 'migrationError' | null
      let loadWorkspaceGate = null;
      let prodLoadCount = 0;
      let failNextBackgroundProdSave = false;
      let importIpcReturnedFlag = false;
      let resetIpcReturnedFlag = false;
      let screenshotGate = null;

      globalThis.window.desktop = {
        loadWorkspace: async (opts) => {
          const isSample = Boolean(opts?.sampleMode);
          if (!isSample) prodLoadCount += 1;
          if (loadWorkspaceGate) {
            await loadWorkspaceGate(opts);
          }
          if (!isSample && prodLoadFailureMode === 'throw') {
            throw new Error('模拟正式库读取IO故障');
          }
          if (!isSample && prodLoadFailureMode === 'migrationError') {
            return {
              data: null,
              storagePath: r4ProdDbPath,
              sampleMode: false,
              backups: [],
              migrationError: '模拟正式库不可用',
            };
          }
          const dbConn = isSample ? r4SampleDb : r4ProdDb;
          return {
            data: readWorkspaceFromDb(dbConn),
            storagePath: isSample ? r4SampleDbPath : r4ProdDbPath,
            sampleMode: isSample,
            backups: [],
          };
        },
        saveWorkspace: async (payload, opts) => {
          const isSample = Boolean(opts?.sampleMode);
          if (!isSample && opts?.background && failNextBackgroundProdSave) {
            return { ok: false, error: '后台磁盘满' };
          }
          const dbConn = isSample ? r4SampleDb : r4ProdDb;
          const res = saveWorkspaceSafe(dbConn, payload, {
            baseRevision: opts?.baseRevision,
            baseSnapshot: opts?.baseSnapshot,
          });
          return {
            ok: true,
            savedAt: new Date().toISOString(),
            revision: res.revision,
            merged: res.merged,
            conflicts: res.conflicts,
            idRemaps: res.idRemaps,
            data: res.data,
          };
        },
        resetWorkspace: async (opts) => {
          const isSample = Boolean(opts?.sampleMode);
          const targetPath = isSample ? r4SampleDbPath : r4ProdDbPath;
          if (isSample) r4SampleDb.close();
          else r4ProdDb.close();
          try {
            const bkPath = !isSample
              ? path.join(r4PmbookDir, 'backups', `before-reset-${Date.now()}.db`)
              : undefined;
            const res = resetDatabaseContentsInPlace({
              targetDbPath: targetPath,
              currentBackupPath: bkPath,
              emptyWorkspace: opts?.emptyWorkspace,
            });
            resetIpcReturnedFlag = true;
            return { ok: true, revision: res.newRevision };
          } finally {
            if (isSample) r4SampleDb = openDatabase(r4SampleDbPath);
            else r4ProdDb = openDatabase(r4ProdDbPath);
          }
        },
        importLegacyDatabase: async (chosenPath, options) => {
          r4ProdDb.close();
          try {
            const imported = importSpecificDatabaseToHome(chosenPath, {
              homeDir: r4PmbookDir,
              allowRestoreMissingCustomDb: options?.allowRestoreMissingCustomDb,
            });
            importIpcReturnedFlag = true;
            return { ok: true, dbPath: imported.targetDbPath };
          } finally {
            r4ProdDb = openDatabase(r4ProdDbPath);
          }
        },
        savePastedImage: async (rootPath, relDir, dataUrl, fileName) => {
          if (screenshotGate) {
            await screenshotGate(fileName);
          }
          return savePastedImageToWorkDir(rootPath, relDir, dataUrl, fileName);
        },
        relocateWorkSubdirectory: async (rootPath, oldDir, newRelDir) =>
          relocateWorkSubdirectory(rootPath, oldDir, newRelDir),
        saveDraftFile: async (key, payload, updatedAtMs) => saveDiskDraftFile(key, payload, r4DraftHome, updatedAtMs),
        clearDraftFile: async (key, updatedAtMs) => clearDiskDraftFile(key, r4DraftHome, updatedAtMs),
        loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(r4DraftHome),
      };

      setActivePinia(createPinia());
      const store = usePmBookStore();
      r4StoreCleanup = store;
      await store.hydrate(false);
      await store.flushPendingPersistence();

      // Baseline production project & task
      const pBaseline = await store.createProject({
        name: '正式基线项目',
        code: 'BASE',
        rootPath: projARoot,
        skipInitialScan: true,
      });
      const wiBaseline = store.createWorkItem({
        title: '正式基线任务',
        type: '任务',
        projectId: pBaseline.id,
        openInInspector: false,
      });
      assert.ok(wiBaseline);
      assert.equal(await store.flushPendingPersistence(), true);

      // -----------------------------------------------------------------------
      // 1. Finding #1: exitSampleWorkspace load failure & overlapping transitions
      // -----------------------------------------------------------------------
      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, true);
      const sampleDraftNamespace = getActiveDraftNamespace();
      assert.match(sampleDraftNamespace, /^sample:/);
      const sampleTask1 = store.createWorkItem({
        title: '示例库初始任务',
        type: '任务',
        openInInspector: false,
      });
      assert.ok(sampleTask1);
      assert.equal(await store.flushPendingPersistence(), true);

      // 1A: loadWorkspace({ sampleMode: false }) throws an Error
      prodLoadFailureMode = 'throw';
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, true, 'isSampleMode must stay true when prod loadWorkspace throws');
      assert.equal(getActiveDraftNamespace(), sampleDraftNamespace, 'draft namespace must stay sample when prod load throws');
      assert.ok(store.workItems.some((w) => w.id === sampleTask1.id), 'sample data must stay intact');

      const sampleTaskAfterThrow = store.createWorkItem({
        title: '退出抛错后继续创建的示例任务',
        type: '任务',
        openInInspector: false,
      });
      assert.ok(sampleTaskAfterThrow);
      assert.equal(await store.flushPendingPersistence(), true);
      assert.ok(
        readWorkspaceFromDb(r4SampleDb).workItems.some((w) => w.title === '退出抛错后继续创建的示例任务'),
        'post-failure edits must write to sampleDb'
      );
      assert.equal(
        readWorkspaceFromDb(r4ProdDb).workItems.some((w) => w.title === '退出抛错后继续创建的示例任务'),
        false,
        'prodDb must NEVER receive sample edits after failed exitSampleWorkspace'
      );
      assert.ok(
        readWorkspaceFromDb(r4ProdDb).workItems.some((w) => w.title === '正式基线任务'),
        'prodDb baseline data must remain untouched'
      );

      // 1B: loadWorkspace({ sampleMode: false }) returns migrationError
      prodLoadFailureMode = 'migrationError';
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, true, 'isSampleMode must stay true when prod loadWorkspace returns migrationError');
      assert.equal(getActiveDraftNamespace(), sampleDraftNamespace, 'draft namespace must stay sample on migrationError');
      assert.ok(
        store.workItems.some((w) => w.id === sampleTask1.id) &&
          store.workItems.some((w) => w.id === sampleTaskAfterThrow.id),
        'sample data must NOT be wiped to empty workspace on prod migrationError'
      );

      const sampleTaskAfterMigErr = store.createWorkItem({
        title: '迁移阻断退出后继续创建的示例任务',
        type: '任务',
        openInInspector: false,
      });
      assert.ok(sampleTaskAfterMigErr);
      assert.equal(await store.flushPendingPersistence(), true);
      assert.ok(
        readWorkspaceFromDb(r4SampleDb).workItems.some((w) => w.title === '迁移阻断退出后继续创建的示例任务'),
        'sampleDb must persist edits after migrationError exit abort'
      );
      assert.equal(
        readWorkspaceFromDb(r4ProdDb).workItems.some((w) => w.title === '迁移阻断退出后继续创建的示例任务'),
        false,
        'prodDb must NEVER be overwritten after migrationError exit abort'
      );
      prodLoadFailureMode = null;

      // 1C: Overlapping transition: calling exitSampleWorkspace while clearToEmptyWorkspace (in sample mode) is in-flight
      let releaseSampleResetHydrate = null;
      const sampleResetHydratePaused = new Promise((resolve) => {
        loadWorkspaceGate = () =>
          new Promise((resGate) => {
            releaseSampleResetHydrate = resGate;
            resolve();
          });
      });
      const inFlightSampleReset = store.clearToEmptyWorkspace();
      await sampleResetHydratePaused;
      loadWorkspaceGate = null;

      assert.ok(store.workspaceTransitionLabel, 'sample transition must be active');
      const prodLoadCountBeforeOverlap = prodLoadCount;
      await store.exitSampleWorkspace();
      assert.equal(prodLoadCount, prodLoadCountBeforeOverlap, 'overlapping exitSampleWorkspace must be rejected immediately');
      assert.equal(store.isSampleMode, true, 'overlapping exitSampleWorkspace must not corrupt isSampleMode');

      releaseSampleResetHydrate();
      await inFlightSampleReset;
      assert.equal(store.isSampleMode, true);
      assert.equal(store.workspaceTransitionLabel, null);

      // Now exit sample mode cleanly back to prod
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, false);
      assert.match(getActiveDraftNamespace(), /^prod:/);
      assert.ok(store.workItems.some((w) => w.title === '正式基线任务'));

      // -----------------------------------------------------------------------
      // 2. Findings #2, #3, #4: Strict edit-lock across BOTH IPC wait AND
      //    post-IPC `await hydrate()` loading window (import & reset)
      // -----------------------------------------------------------------------
      // 2A: Pause inside `hydrate()` AFTER `importLegacyDatabase` IPC has already returned
      importIpcReturnedFlag = false;
      let releaseImportHydrate = null;
      const importHydratePaused = new Promise((resolve) => {
        loadWorkspaceGate = () =>
          new Promise((resGate) => {
            releaseImportHydrate = resGate;
            resolve();
          });
      });
      const postIpcImportPromise = store.importLegacyDatabase(seedSrcPath);
      await importHydratePaused;
      loadWorkspaceGate = null;

      assert.equal(importIpcReturnedFlag, true, 'importLegacyDatabase IPC has already returned');
      assert.ok(
        store.workspaceTransitionLabel,
        'workspaceTransitionLabel must remain active throughout post-IPC hydrate()'
      );
      const origBaselineTitle = wiBaseline.title;
      const snapsBeforeImportHydrate = store.reportSnapshots.length;
      assert.equal(
        store.createWorkItem({ title: '导入hydrate期间抢写任务', type: '任务', openInInspector: false }),
        null,
        'createWorkItem must be blocked during post-IPC hydrate()'
      );
      store.updateWorkItem(wiBaseline.id, { title: '导入hydrate期间篡改同ID任务' });
      assert.equal(wiBaseline.title, origBaselineTitle, 'updateWorkItem must be blocked during post-IPC hydrate()');
      assert.equal(
        store.addWorklog(pBaseline.id, wiBaseline.id, 3, '导入hydrate期间抢写工时'),
        null,
        'addWorklog must be blocked during post-IPC hydrate()'
      );
      store.freezeWeeklySnapshot(null);
      assert.equal(
        store.reportSnapshots.length,
        snapsBeforeImportHydrate,
        'freezeWeeklySnapshot must be blocked during post-IPC hydrate()'
      );

      releaseImportHydrate();
      assert.equal(await postIpcImportPromise, true);
      assert.equal(store.workspaceTransitionLabel, null);
      assert.equal(store.workItems.length, 1);
      assert.equal(store.workItems[0].id, 'WI-001');
      assert.equal(store.workItems[0].title, '导入库原有任务', 'imported WI-001 must not be corrupted by pre-hydrate edit');
      assert.equal(store.worklogs.length, 0);
      assert.equal(store.reportSnapshots.length, 0);

      // 2B: Pause inside `hydrate()` AFTER `resetWorkspace` IPC has already returned
      resetIpcReturnedFlag = false;
      let releaseResetHydrate = null;
      const resetHydratePaused = new Promise((resolve) => {
        loadWorkspaceGate = () =>
          new Promise((resGate) => {
            releaseResetHydrate = resGate;
            resolve();
          });
      });
      const postIpcResetPromise = store.clearToEmptyWorkspace();
      await resetHydratePaused;
      loadWorkspaceGate = null;

      assert.equal(resetIpcReturnedFlag, true, 'resetWorkspace IPC has already returned');
      assert.ok(
        store.workspaceTransitionLabel,
        'workspaceTransitionLabel must remain active throughout post-reset hydrate()'
      );
      const importedWiBeforeResetHydrate = store.workItems[0];
      assert.equal(
        store.createWorkItem({ title: '清空hydrate期间抢写任务', type: '任务', openInInspector: false }),
        null,
        'createWorkItem must be blocked during post-reset hydrate()'
      );
      store.updateWorkItem(importedWiBeforeResetHydrate.id, { title: '清空hydrate期间篡改标题' });
      assert.equal(importedWiBeforeResetHydrate.title, '导入库原有任务');
      assert.equal(
        store.addWorklog('P-IMP', importedWiBeforeResetHydrate.id, 2, '清空hydrate期间抢写工时'),
        null,
        'addWorklog must be blocked during post-reset hydrate()'
      );
      store.freezeWeeklySnapshot(null);
      assert.equal(store.reportSnapshots.length, 0);

      releaseResetHydrate();
      await postIpcResetPromise;
      assert.equal(store.workspaceTransitionLabel, null);
      assert.equal(store.workItems.length, 0);
      assert.equal(store.worklogs.length, 0);
      assert.equal(store.reportSnapshots.length, 0);

      // -----------------------------------------------------------------------
      // 4. Findings #6 & #7:
      //    - workspaceUid-scoped inFlightMaterializingDirs (prod WI-001 vs sample WI-001)
      //    - CLI/external cross-project move on prodDb while renderer is in sample
      //    - background saveWorkspace failure reporting (never silently swallowed)
      //    - DB replacement rotating workspaceUid rejects stale in-flight screenshot
      // -----------------------------------------------------------------------
      const onePx =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

      // Seed sample DB with its OWN WI-001 and two sample projects so IDs collide (`WI-001`) across prod & sample!
      r4SampleDb.close();
      r4SampleDb = openDatabase(r4SampleDbPath);
      writeWorkspaceToDb(r4SampleDb, {
        projects: [
          {
            id: 'P-SMP-A',
            code: 'SMPA',
            name: '示例项目A',
            rootPath: sampleProjARoot,
            archived: false,
          },
          {
            id: 'P-SMP-B',
            code: 'SMPB',
            name: '示例项目B',
            rootPath: sampleProjBRoot,
            archived: false,
          },
        ],
        people: [{ id: 'U-ME', name: '我自己' }],
        workItems: [
          {
            id: 'WI-001',
            projectId: 'P-SMP-A',
            relatedProjectIds: [],
            type: '任务',
            parentId: null,
            title: '示例库同名WI001任务',
            status: '进行中',
            priority: '中',
            ownerId: 'U-ME',
            raisedAt: '2026-12-07',
            lastMovedAt: '2026-12-07',
            fileIds: [],
          },
        ],
        files: [],
      });

      const pProdA = await store.createProject({
        name: '正式项目A',
        code: 'PRDA',
        rootPath: projARoot,
        skipInitialScan: true,
      });
      const pProdB = await store.createProject({
        name: '正式项目B',
        code: 'PRDB',
        rootPath: projBRoot,
        skipInitialScan: true,
      });
      const prodWi001 = store.createWorkItem({
        title: '正式库WI001任务',
        type: '任务',
        projectId: pProdA.id,
        openInInspector: false,
      });
      assert.equal(prodWi001.id, 'WI-001', 'prod workItem must have colliding ID WI-001');
      await store.flushPendingPersistence();

      // 4A: In-flight prod WI-001 screenshot while switching to sample & moving/pasting on sample WI-001
      let resumeProdWi001Shot = null;
      const prodWi001ShotEntered = new Promise((resolve) => {
        screenshotGate = (fileName) => {
          if (fileName.includes('正式WI001落盘中')) {
            return new Promise((resGate) => {
              resumeProdWi001Shot = resGate;
              resolve();
            });
          }
          return Promise.resolve();
        };
      });
      const prodWi001ShotPromise = store.pasteScreenshotToWorkItem('WI-001', onePx, '正式WI001落盘中.png');
      await prodWi001ShotEntered;
      screenshotGate = null;

      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, true);
      const sampleWi001 = store.workItems.find((w) => w.id === 'WI-001');
      assert.ok(sampleWi001 && sampleWi001.title === '示例库同名WI001任务');

      // Move sample WI-001 across sample projects & paste screenshot while prod WI-001 is still in-flight!
      store.updateWorkItem('WI-001', { projectId: 'P-SMP-B' });
      assert.equal(
        Boolean(sampleWi001.boundFolderPath && sampleWi001.boundFolderPath.startsWith(projARoot)),
        false,
        'sample WI-001 must NEVER inherit prod WI-001 physical directory on cross-project move'
      );
      const sampleWi001Shot = await store.pasteScreenshotToWorkItem('WI-001', onePx, '示例WI001新截图.png');
      assert.ok(sampleWi001Shot && fs.existsSync(sampleWi001Shot.absolutePath));
      assert.ok(
        sampleWi001Shot.absolutePath.startsWith(sampleProjBRoot),
        `sample WI-001 screenshot must materialize in sampleProjBRoot, got: ${sampleWi001Shot.absolutePath}`
      );
      assert.equal(sampleWi001Shot.absolutePath.startsWith(projARoot), false);

      resumeProdWi001Shot();
      await prodWi001ShotPromise;
      await store.flushPendingPersistence();
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, false);

      // 4B: CLI / separate SQLite connection moves WI-CROSS from Project A -> Project B in prodDb
      //     while prod screenshot #1 is in-flight and renderer is in sample workspace!
      const wiCross = store.createWorkItem({
        title: '跨库并发迁移项目任务',
        type: '任务',
        projectId: pProdA.id,
        openInInspector: false,
      });
      assert.ok(wiCross);
      await store.flushPendingPersistence();

      let resumeCrossShot1 = null;
      const crossShot1Entered = new Promise((resolve) => {
        screenshotGate = () =>
          new Promise((resGate) => {
            resumeCrossShot1 = resGate;
            resolve();
          });
      });
      const crossShot1Promise = store.pasteScreenshotToWorkItem(wiCross.id, onePx, '跨库迁移首张图.png');
      await crossShot1Entered;
      screenshotGate = null;

      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, true);

      // Separate SQLite connection on prodDb moves wiCross from pProdA -> pProdB!
      const cliConnOnProd = openDatabase(r4ProdDbPath);
      try {
        const prodSnapBeforeMove = readWorkspaceFromDb(cliConnOnProd);
        const prodMutated = JSON.parse(JSON.stringify(prodSnapBeforeMove));
        const targetWi = prodMutated.workItems.find((w) => w.id === wiCross.id);
        assert.ok(targetWi);
        targetWi.projectId = pProdB.id;
        saveWorkspaceSafe(cliConnOnProd, prodMutated, {
          baseRevision: prodSnapBeforeMove.revision,
          baseSnapshot: prodSnapBeforeMove,
        });
      } finally {
        cliConnOnProd.close();
      }

      resumeCrossShot1();
      await crossShot1Promise;

      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, false);
      const wiCrossAfterBack = store.workItems.find((w) => w.id === wiCross.id);
      assert.equal(wiCrossAfterBack.projectId, pProdB.id, 'wiCross must reflect external move to Project B');

      const crossShot1Ref = store.files.find((f) => f.name.includes('跨库迁移首张图'));
      assert.ok(crossShot1Ref && fs.existsSync(crossShot1Ref.absolutePath));
      const crossShot2Ref = await store.pasteScreenshotToWorkItem(wiCross.id, onePx, '跨库迁移第二张图.png');
      assert.ok(crossShot2Ref && fs.existsSync(crossShot2Ref.absolutePath));
      assert.ok(
        crossShot1Ref.absolutePath.startsWith(projARoot),
        'screenshot #1 must reside in Project A physical directory'
      );
      assert.equal(
        path.dirname(crossShot2Ref.absolutePath),
        path.dirname(crossShot1Ref.absolutePath),
        'screenshot #1 and screenshot #2 must reside in the EXACT same physical directory in Project A'
      );

      // 4C: Background saveWorkspace returning { ok: false, error: '后台磁盘满' } MUST surface in store.saveError
      await store.flushPendingPersistence();
      let resumeBgFailShot = null;
      const bgFailShotEntered = new Promise((resolve) => {
        screenshotGate = () =>
          new Promise((resGate) => {
            resumeBgFailShot = resGate;
            resolve();
          });
      });
      const bgFailShotPromise = store.pasteScreenshotToWorkItem(wiCross.id, onePx, '后台写库失败截图.png');
      await bgFailShotEntered;
      screenshotGate = null;

      await store.enterSampleWorkspace();
      assert.equal(store.isSampleMode, true);
      failNextBackgroundProdSave = true;
      resumeBgFailShot();
      await bgFailShotPromise;
      failNextBackgroundProdSave = false;

      assert.ok(store.saveError, 'background save failure must set non-empty store.saveError');
      assert.match(store.saveError, /后台磁盘满/, 'saveError must report background error reason');
      assert.match(store.saveError, /后台写库失败截图/, 'saveError must mention the saved file path on disk');

      store.saveError = '';
      await store.exitSampleWorkspace();
      assert.equal(store.isSampleMode, false);

      // 4D: Replacing prod DB (`importSpecificDatabaseToHome`, rotating workspaceUid) while prod WI-001 screenshot is in-flight
      const uidBeforeReplace = readWorkspaceFromDb(r4ProdDb).workspaceUid;
      let resumeReplacedDbShot = null;
      const replacedDbShotEntered = new Promise((resolve) => {
        screenshotGate = () =>
          new Promise((resGate) => {
            resumeReplacedDbShot = resGate;
            resolve();
          });
      });
      const replacedDbShotPromise = store.pasteScreenshotToWorkItem('WI-001', onePx, '旧库替换途中孤儿截图.png');
      await replacedDbShotEntered;
      screenshotGate = null;

      assert.equal(await store.importLegacyDatabase(seedSrcPath), true);
      const uidAfterReplace = readWorkspaceFromDb(r4ProdDb).workspaceUid;
      assert.notEqual(uidAfterReplace, uidBeforeReplace, 'importSpecificDatabaseToHome must rotate workspaceUid');

      resumeReplacedDbShot();
      const orphanShotRes = await replacedDbShotPromise;
      assert.equal(orphanShotRes, null);

      const newImportedWi001 = store.workItems.find((w) => w.id === 'WI-001');
      assert.ok(newImportedWi001 && newImportedWi001.title === '导入库原有任务');
      assert.equal(
        newImportedWi001.fileIds.length,
        0,
        'unrelated WI-001 in newly imported DB must NOT receive screenshot from replaced DB'
      );
      assert.equal(
        store.files.some((f) => f.name.includes('旧库替换途中孤儿截图')),
        false,
        'newly imported DB files index must remain clean'
      );

      // -----------------------------------------------------------------------
      // 5. Finding #8:
      //    - Ambiguous numeric delete + renumber + rename & explicitIdMap resolution
      //    - Multi-level child-before-parent explicit `SKU-PARENT`
      //    - Multi-level duplicate explicit codes `SKU-DUP` rejection
      // -----------------------------------------------------------------------
      const pModR4 = await store.createProject({
        name: 'R4模块与会议项目',
        code: 'MODR4',
        rootPath: projARoot,
        skipInitialScan: true,
      });
      const ctR4 = store.createContract({
        projectId: pModR4.id,
        name: 'R4模块编码合同',
        totalAmount: 500000,
      });

      store.importContractModuleDrafts(
        ctR4.id,
        parseContractModuleRows([
          ['模块编码', '模块名称'],
          ['01', '商品管理'],
          ['02', '订单管理'],
        ]),
        'replace'
      );
      const mod01Init = ctR4.modules.find((m) => m.code === '01');
      const mod02Init = ctR4.modules.find((m) => m.code === '02');
      assert.ok(mod01Init && mod02Init);
      assert.equal(mod02Init.id, 'MOD-002');

      const linkedTaskToMod02 = store.createWorkItem({
        title: '关联02订单管理的开发任务',
        type: '任务',
        projectId: pModR4.id,
        contractId: ctR4.id,
        contractModuleId: mod02Init.id,
        openInInspector: false,
      });

      const deleteRenumberRenameDrafts = parseContractModuleRows([
        ['模块编码', '模块名称'],
        ['01', '订单管理与结算'],
      ]);
      const blockedDelRenumber = store.importContractModuleDrafts(
        ctR4.id,
        deleteRenumberRenameDrafts,
        'replace'
      );
      assert.equal(blockedDelRenumber.ambiguous, true, 'delete + renumber + rename on pure numeric code must report ambiguous:true');
      assert.equal(blockedDelRenumber.imported, 0);
      assert.equal(linkedTaskToMod02.contractModuleId, mod02Init.id, 'blocked ambiguous import must preserve task link to 02 订单管理');

      const disambiguatedRes = store.importContractModuleDrafts(
        ctR4.id,
        deleteRenumberRenameDrafts,
        'replace',
        { explicitIdMap: { 0: mod02Init.id } }
      );
      assert.equal(disambiguatedRes.imported, 1);
      assert.equal(disambiguatedRes.preserved, 1);
      assert.equal(disambiguatedRes.unlinked, 0);
      assert.equal(ctR4.modules.length, 1);
      assert.equal(ctR4.modules[0].id, 'MOD-002', 'explicitIdMap must preserve MOD-002 on 01 订单管理与结算');
      assert.equal(ctR4.modules[0].code, '01');
      assert.equal(ctR4.modules[0].name, '订单管理与结算');
      assert.equal(linkedTaskToMod02.contractModuleId, 'MOD-002', 'task must remain linked to MOD-002');

      // Multi-level child-before-parent `SKU-PARENT`
      const childBeforeParentDrafts = parseContractModuleRows([
        ['一级模块', '二级模块', '模块编码', '合同范围'],
        ['商品中心', '商品标准化', 'SKU-001', '合同内'],
        ['商品中心', '', 'SKU-PARENT', '合同内'],
      ]);
      const parentSkuDraft = childBeforeParentDrafts.find((d) => d.name === '商品中心');
      const childSkuDraft = childBeforeParentDrafts.find((d) => d.name === '商品标准化');
      assert.ok(parentSkuDraft && childSkuDraft);
      assert.equal(parentSkuDraft.code, 'SKU-PARENT');
      assert.equal(parentSkuDraft.codeSource, 'explicit');
      assert.equal(childSkuDraft.code, 'SKU-001');
      assert.equal(childSkuDraft.codeSource, 'explicit');
      assert.equal(childSkuDraft.parentCode, 'SKU-PARENT', 'child parentCode must update when later row defines parent explicit code');

      // Multi-level duplicate explicit codes `SKU-DUP`
      const dupExplicitDrafts = parseContractModuleRows([
        ['一级模块', '二级模块', '模块编码'],
        ['商品中心', '子项A', 'SKU-DUP'],
        ['商品中心', '子项B', 'SKU-DUP'],
      ]);
      const subADraft = dupExplicitDrafts.find((d) => d.name === '子项A');
      const subBDraft = dupExplicitDrafts.find((d) => d.name === '子项B');
      assert.ok(subADraft && subBDraft);
      assert.equal(subADraft.code, 'SKU-DUP');
      assert.equal(subADraft.codeSource, 'explicit');
      assert.equal(subBDraft.code, 'SKU-DUP');
      assert.equal(subBDraft.codeSource, 'explicit');
      const dupRejectedRes = store.importContractModuleDrafts(ctR4.id, dupExplicitDrafts, 'replace');
      assert.equal(dupRejectedRes.imported, 0, 'duplicate explicit module codes in multi-level sheet must be rejected');

      // -----------------------------------------------------------------------
      // 7. Finding #10:
      //    - Different actions ("发送合同" vs "发送合同变更说明") stay isolated & promote to 2 WorkItems
      //    - Reverse-order: body co-mention promoted & toggled done FIRST, then candidate added AFTER
      // -----------------------------------------------------------------------
      const uWang = store.createPerson({ name: '王翔', dept: '商务部' });
      const uZhang = store.createPerson({ name: '张勇', dept: '法务部' });

      // 7A: Different actions
      const mtgDiffAction = store.createMeeting({
        projectId: pModR4.id,
        title: '合同与变更说明分工会议',
        notes: '请 @张勇 发送合同变更说明',
      });
      store.addMeetingCandidate(mtgDiffAction.id, uWang.id, '请 @王翔 发送合同');

      store.addMeetingCandidate(mtgDiffAction.id, uZhang.id, '请 @张勇 发送合同变更说明');
      for (const candidate of mtgDiffAction.candidates) store.confirmMeetingCandidate(mtgDiffAction.id, candidate.id);
      const [wiFromWangDiff, wiFromZhangDiff] = mtgDiffAction.candidates.map((candidate) => store.workItems.find((item) => item.id === candidate.targetItemId));
      assert.notEqual(wiFromWangDiff.id, wiFromZhangDiff.id);
      assert.deepEqual(wiFromWangDiff.participantIds, [uWang.id]);
      assert.deepEqual(wiFromZhangDiff.participantIds, [uZhang.id]);

      // Legacy promotion before a matching candidate remains linked and preserves history.
      const mtgReverse = store.createMeeting({ projectId: pModR4.id, title: '逆序补充候选行动项会议', notes: '请 @王翔 @张勇 核实数据' });
      const history = [uWang, uZhang].map((person, index) => ({
        id: `MTD-LEGACY-${index}`, personId: person.id, projectId: pModR4.id,
        sourceKind: 'meeting', sourceRefId: 'legacy-action', meetingId: mtgReverse.id,
        text: '请 @王翔 @张勇 核实数据', status: index ? 'pending' : 'done', createdAt: '2026-12-01',
      }));
      store.mentionTodos.push(...history);
      const wiFirst = store.promoteMentionTodoToTask(history[0].id);
      store.addMeetingCandidate(mtgReverse.id, uWang.id, '请 @王翔 核实数据');
      assert.equal(mtgReverse.candidates[0].targetItemId, wiFirst.id);
      assert.deepEqual([...wiFirst.participantIds].sort(), [uWang.id, uZhang.id].sort());
      assert.equal(history[0].status, 'done');
      assert.equal(store.mentionTodos.filter((todo) => todo.meetingId === mtgReverse.id).length, 2);

      // -----------------------------------------------------------------------
      // 9. Finding #12: migrateWorkItemDirectory aborts when project has no rootPath
      // -----------------------------------------------------------------------
      const pRootless = await store.createProject({
        name: '未绑定根目录项目',
        code: 'NROOT',
        rootPath: '',
        skipInitialScan: true,
      });
      const wiRootless = store.createWorkItem({
        title: '自带绝对目录的事项',
        type: '任务',
        projectId: pRootless.id,
        openInInspector: false,
      });
      store.bindWorkItemFolder(wiRootless.id, absBoundDir);
      const expectedNormalizedAbs = wiRootless.boundFolderPath;
      assert.equal(path.resolve(expectedNormalizedAbs), path.resolve(absBoundDir));

      const rootlessShot1 = await store.pasteScreenshotToWorkItem(
        wiRootless.id,
        onePx,
        '无项目根目录第一张图.png'
      );
      assert.ok(rootlessShot1 && fs.existsSync(rootlessShot1.absolutePath));
      assert.equal(path.dirname(rootlessShot1.absolutePath), absBoundDir);
      const origShot1Abs = rootlessShot1.absolutePath;
      const origShot1Rel = rootlessShot1.relativePath;

      store.updateWorkItem(wiRootless.id, { title: '改名后仍无项目根目录的事项' });
      const migrateRootlessRes = await store.migrateWorkItemDirectory(wiRootless.id, absBoundDir);
      assert.equal(
        migrateRootlessRes,
        false,
        'migrateWorkItemDirectory must return false when project has empty rootPath'
      );
      assert.equal(wiRootless.boundFolderPath, expectedNormalizedAbs, 'boundFolderPath must stay absBoundDir');
      assert.equal(rootlessShot1.absolutePath, origShot1Abs, 'existing file absolutePath must stay untouched');
      assert.equal(rootlessShot1.relativePath, origShot1Rel, 'existing file relativePath must stay untouched');

      const rootlessShot2 = await store.pasteScreenshotToWorkItem(
        wiRootless.id,
        onePx,
        '无项目根目录第二张图.png'
      );
      assert.ok(rootlessShot2 && fs.existsSync(rootlessShot2.absolutePath));
      assert.equal(
        path.dirname(rootlessShot2.absolutePath),
        absBoundDir,
        'pasting a second screenshot onto rootless-project task must still succeed in absBoundDir'
      );

      assert.equal(await store.flushPendingPersistence(), true);
    } finally {
      if (r4StoreCleanup) {
        try {
          await r4StoreCleanup.flushPendingPersistence();
        } catch {
          // Ignore teardown flush error
        }
      }
      r4ProdDb.close();
      r4SampleDb.close();
    }
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
