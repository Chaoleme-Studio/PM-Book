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

    const nestedDir = path.join(oldRoot, '06-事项资料', '价格监控');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, '方案_v1.docx'), 'unique-proposal-payload-content-2026');
    fs.writeFileSync(path.join(oldRoot, '04-项目档案', '章程.pdf'), 'charter-content');

    const scanned = scanProjectDirectory(oldRoot);
    assert.equal(scanned.length, 2, 'must recursively scan nested subfolders');
    const nestedFile = scanned.find((f) => f.name === '方案_v1.docx');
    assert.equal(nestedFile.relativePath, '06-事项资料/价格监控/方案_v1.docx');
    assert.ok(nestedFile.sha256Prefix.length > 0);

    // Move entire project to newRoot and rename the nested file in a new subfolder
    const newRoot = path.join(base, 'moved_project');
    fs.mkdirSync(path.join(newRoot, '04-项目档案'), { recursive: true });
    fs.mkdirSync(path.join(newRoot, '06-事项资料', '比价专项'), { recursive: true });
    fs.writeFileSync(path.join(newRoot, '04-项目档案', '章程.pdf'), 'charter-content');
    fs.writeFileSync(path.join(newRoot, '06-事项资料', '比价专项', '方案_终版.docx'), 'unique-proposal-payload-content-2026');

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
      path.join(newRoot, '04-项目档案', '章程.pdf'),
      path.join(newRoot, '11-验收与移交', '01_项目章程_终版.pdf'),
      newRoot
    );
    assert.equal(moved.folder, '11-验收与移交');
    assert.equal(moved.relativePath, '11-验收与移交/01_项目章程_终版.pdf');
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
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--date', today, '--hours', '1', '--note', '本周1小时', '--data', dbPath, '--json'], { encoding: 'utf8' });
    execFileSync('node', [cliScript, 'worklogs', 'add', '--project', pid, '--date', today, '--note', '无工时工作记录', '--data', dbPath, '--json'], { encoding: 'utf8' });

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
      execFileSync('node', [cliScript, 'worklogs', 'add', '--project', cliProj.id, '--date', '2026-12-07', '--hours', '3', '--note', 'CLI并行3h', '--data', dbPath, '--json'], { encoding: 'utf8' });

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
              `<feed><entry><link href="https://github.com/NOBB2333/PM-Book/releases/tag/v0.2.0%2Bbuild.1"/></entry></feed>`,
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
