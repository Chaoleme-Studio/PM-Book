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
  readWorkspaceFromDb,
  migrateLegacyJsonIfNeeded,
  runDailyBackupIfNeeded,
  exportDatabaseBackup,
  allocateNextId,
  listBackups,
  getDbPath,
} = require('../build/dist-electron/db.js');
const {
  initProjectFolders,
  scanProjectDirectory,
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

test('SQLite migrates legacy JSON with automatic backup, supports daily/manual backups and non-reusable IDs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sqlite-'));
  try {
    const legacyJsonPath = path.join(dir, 'pmbook-workspace.json');
    fs.writeFileSync(
      legacyJsonPath,
      JSON.stringify({
        projects: [{ id: 'P-001', code: 'PRJ-001', name: '历史项目A', archived: false }],
        people: [{ id: 'U-ME', name: '我自己' }],
        workItems: [{ id: 'WI-005', projectId: 'P-001', status: '进行中', title: '迁移事项', ownerId: 'U-ME', lastMovedAt: '2026-12-01' }],
        worklogs: [{ id: 'WL-001', date: '2026-12-01', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-005', hours: 2, note: '旧记录' }],
        theme: 'dark',
        hoursPerDay: 7.5,
      }),
      'utf8'
    );

    const dbPath = getDbPath(dir, false);
    const db = openDatabase(dbPath);
    try {
      const report = migrateLegacyJsonIfNeeded(dir, db);
      assert.equal(report.migrated, true);
      assert.ok(report.backupPath && fs.existsSync(report.backupPath), 'must create timestamped legacy JSON backup');
      assert.equal(fs.existsSync(legacyJsonPath), true, 'must never delete original JSON file');
      assert.equal(report.counts.projects, 1);
      assert.equal(report.counts.workItems, 1);

      const loaded = readWorkspaceFromDb(db);
      assert.equal(loaded.theme, 'dark');
      assert.equal(loaded.hoursPerDay, 7.5);
      assert.equal(loaded.projects[0].name, '历史项目A');

      // Non-reusable IDs even after item deletion
      const nextWi = allocateNextId(db, 'WI', []);
      assert.equal(nextWi, 'WI-006');
      const nextWi2 = allocateNextId(db, 'WI', []);
      assert.equal(nextWi2, 'WI-007');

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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
