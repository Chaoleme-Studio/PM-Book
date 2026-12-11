const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
