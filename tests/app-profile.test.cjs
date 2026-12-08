const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { configureAppProfile } = require('../build/dist-electron/appProfile.js');
const { getPmbookHomeDir } = require('../build/dist-electron/pmbookHome.js');

function fakeApp({ ready = false, failPath = '' } = {}) {
  const events = [];
  const paths = { userData: '/legacy/user', sessionData: '/legacy/session' };
  const switches = new Map([['user-data-dir', '/legacy/command-line']]);
  return {
    events,
    isReady: () => ready,
    setPath: (name, value) => {
      events.push(`set:${name}`);
      if (name === failPath) throw new Error('simulated setPath failure');
      paths[name] = value;
    },
    getPath: (name) => paths[name],
    commandLine: {
      removeSwitch: (name) => { events.push(`remove:${name}`); switches.delete(name); },
      appendSwitch: (name, value) => { events.push(`append:${name}`); switches.set(name, value); },
      getSwitchValue: (name) => switches.get(name) || '',
    },
  };
}

test('development and packaged app profiles share one explicit PMBOOK_HOME path before locking', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-app-profile-'));
  const oldOverride = process.env.PMBOOK_HOME;
  try {
    process.env.PMBOOK_HOME = path.join(root, 'home');
    const home = getPmbookHomeDir();
    fs.mkdirSync(path.join(home, 'backups'), { recursive: true });
    for (const file of ['pmbook.db', 'pmbook-sample.db', 'config.json', 'backups/existing.db']) {
      fs.writeFileSync(path.join(home, file), `existing:${file}`);
    }
    const development = fakeApp();
    const packaged = fakeApp();
    const profile = configureAppProfile(development, home);
    assert.equal(configureAppProfile(packaged, home), profile);
    assert.equal(profile, path.join(home, 'electron'));
    assert.equal(development.getPath('userData'), profile);
    assert.equal(development.getPath('sessionData'), profile);
    assert.equal(development.commandLine.getSwitchValue('user-data-dir'), profile);
    assert.deepEqual(development.events, ['remove:user-data-dir', 'append:user-data-dir', 'set:userData', 'set:sessionData']);
    for (const file of ['pmbook.db', 'pmbook-sample.db', 'config.json', 'backups/existing.db']) {
      assert.equal(fs.readFileSync(path.join(home, file), 'utf8'), `existing:${file}`);
    }
    assert.throws(() => configureAppProfile(fakeApp({ ready: true }), home), /应用已就绪/);
    const blocked = path.join(root, 'blocked');
    fs.writeFileSync(blocked, 'file');
    const blockedApp = fakeApp();
    assert.throws(() => configureAppProfile(blockedApp, blocked), /已阻止启动/);
    assert.deepEqual(blockedApp.events, []);
    assert.throws(() => configureAppProfile(fakeApp({ failPath: 'sessionData' }), home), /已阻止启动/);
  } finally {
    if (oldOverride === undefined) delete process.env.PMBOOK_HOME;
    else process.env.PMBOOK_HOME = oldOverride;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('main configures the profile before the shared instance lock and ready', () => {
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.ts'), 'utf8');
  const profile = source.indexOf('configureAppProfile(app,');
  const lock = source.indexOf('app.requestSingleInstanceLock()');
  const ready = source.indexOf('.whenReady()');
  assert.ok(profile >= 0 && profile < lock && lock < ready);
  assert.match(source, /if \(!hasLock\)[\s\S]*?console\.error\([\s\S]*?app\.quit\(\)/);
  assert.doesNotMatch(source, /configureSessionData|sessionDataMigration/);
});

test('default legacy database discovery is isolated, preserves its source and never overwrites an existing target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-profile-legacy-'));
  const home = path.join(root, 'home');
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(root, 'xdg-config'),
    XDG_DATA_HOME: path.join(root, 'xdg-data'),
    XDG_CACHE_HOME: path.join(root, 'xdg-cache'),
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'),
    PMBOOK_HOME: path.join(home, '.pmbook'),
    TMPDIR: path.join(root, 'tmp'),
  };
  delete env.PMBOOK_DATA;
  delete env.PMBOOK_DB;
  fs.mkdirSync(env.TMPDIR, { recursive: true });
  const script = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const { openDatabase, writeWorkspaceToDb } = require('./build/dist-electron/db.js');
    const { migrateLegacyAppDataIfNeeded } = require('./build/dist-electron/pmbookHome.js');
    const parent = process.platform === 'darwin' ? path.join(process.env.HOME, 'Library', 'Application Support')
      : process.platform === 'win32' ? process.env.APPDATA : process.env.XDG_CONFIG_HOME;
    const legacyDir = path.join(parent, 'PM Book');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacy = path.join(legacyDir, 'pmbook.db');
    const db = openDatabase(legacy);
    writeWorkspaceToDb(db, { projects: [{ id: 'P-OLD', code: 'OLD', name: '旧项目' }] });
    db.exec("CREATE TABLE profile_probe (value TEXT); INSERT INTO profile_probe VALUES ('old-data')");
    db.close();
    const result = migrateLegacyAppDataIfNeeded();
    assert.equal(result.migrated, true, JSON.stringify(result));
    assert.equal(result.sourceDbPath, legacy);
    assert.ok(fs.existsSync(legacy));
    assert.ok(fs.existsSync(result.backupPath));
    const target = openDatabase(result.targetDbPath);
    assert.equal(target.prepare('SELECT value FROM profile_probe').get().value, 'old-data');
    target.exec("UPDATE profile_probe SET value = 'existing-target'");
    target.close();
    assert.equal(migrateLegacyAppDataIfNeeded().reason, 'target-db-exists');
    const existing = openDatabase(result.targetDbPath);
    assert.equal(existing.prepare('SELECT value FROM profile_probe').get().value, 'existing-target');
    existing.close();
    const original = openDatabase(legacy);
    assert.equal(original.prepare('SELECT value FROM profile_probe').get().value, 'old-data');
    original.close();
  `;
  try {
    const result = spawnSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
