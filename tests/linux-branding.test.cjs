'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { prepareLinuxDevRuntime, installDesktopEntry, installDevDesktopEntry, writeLinuxDesktopSupport } = require('../scripts/linux-branding.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-linux-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Linux development runtime is cached without changing the installed Electron runtime', (t) => {
  const dir = fixture(t);
  const electron = path.join(dir, 'node_modules', 'electron');
  const source = path.join(electron, 'dist');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(electron, 'package.json'), '{"version":"45.3.4"}');
  fs.writeFileSync(path.join(source, 'electron'), 'runtime', { mode: 0o755 });
  fs.writeFileSync(path.join(source, 'resource.pak'), 'resource');
  const exe = prepareLinuxDevRuntime(dir);
  assert.equal(path.basename(exe), 'pm-book');
  assert.equal(fs.readFileSync(exe, 'utf8'), 'runtime');
  assert.equal(fs.readFileSync(path.join(path.dirname(exe), 'resource.pak'), 'utf8'), 'resource');
  assert.equal(fs.readFileSync(path.join(source, 'electron'), 'utf8'), 'runtime');
  assert.equal(prepareLinuxDevRuntime(dir), exe);
});

test('Linux desktop registration is opt-in, relocatable, and does not overwrite unowned entries', { skip: process.platform === 'win32' ? 'requires POSIX shell and filenames' : false }, (t) => {
  const dir = fixture(t);
  const root = path.join(dir, 'PM Book = 空间 % dollar$ quote" back`slash\\');
  const icon = path.join(root, 'resources', 'app', 'build', 'dist', 'branding', 'app.png');
  const data = path.join(dir, 'xdg');
  fs.mkdirSync(path.dirname(icon), { recursive: true });
  fs.writeFileSync(icon, 'icon');
  fs.writeFileSync(path.join(root, 'pm-book'), '#!/bin/sh\nexec node "$@"\n', { mode: 0o755 });
  writeLinuxDesktopSupport(root);
  assert.equal(fs.existsSync(data), false, 'packaging does not install a desktop entry');
  execFileSync(path.join(root, 'pmbook-install-desktop'), [], { env: { ...process.env, XDG_DATA_HOME: data } });
  const entry = path.join(data, 'applications', 'com.pmbook.app.desktop');
  const content = fs.readFileSync(entry, 'utf8');
  assert.match(content, /^Name=PM Book$/m);
  assert.match(content, /^StartupWMClass=com\.pmbook\.app$/m);
  assert.match(content, /^Exec=\/bin\/sh ".*%%.*"$/m);
  assert.match(content, /^Icon=.*app\.png$/m);

  const moved = path.join(dir, 'PM Book moved');
  fs.renameSync(root, moved);
  assert.equal(installDesktopEntry(moved, data), entry);
  assert.match(fs.readFileSync(entry, 'utf8'), /PM Book moved/);

  fs.writeFileSync(entry, '[Desktop Entry]\nName=Some other application\n');
  assert.throws(() => installDesktopEntry(moved, data), /未覆盖/);
  assert.match(fs.readFileSync(entry, 'utf8'), /Some other application/);
  fs.unlinkSync(entry);
  fs.symlinkSync(path.join(dir, 'no-such-file'), entry);
  assert.throws(() => installDesktopEntry(moved, data), /拒绝覆盖符号链接/);
});

test('Linux development desktop entry is explicitly installed, separate, and launches the cached development runtime', { skip: process.platform === 'win32' ? 'requires POSIX shell and filenames' : false }, (t) => {
  const dir = fixture(t);
  const root = path.join(dir, `Dev PM Book ' = $ \` \\`);
  const source = path.join(root, 'node_modules', 'electron', 'dist');
  const data = path.join(dir, 'xdg');
  const output = path.join(dir, 'result');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(path.dirname(source), 'package.json'), '{"version":"45.3.4"}');
  fs.writeFileSync(path.join(source, 'electron'), '#!/bin/sh\nprintf "%s\\n" "$PMBOOK_DEV_MODE" "$1" "$PWD" > "$PMBOOK_LINUX_TEST_RESULT"\n', { mode: 0o755 });
  for (const relative of ['public/branding/app.png', 'build/dist/index.html', 'build/dist-electron/main.js']) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture');
  }
  const exe = prepareLinuxDevRuntime(root);
  assert.equal(fs.existsSync(data), false, 'starting the development runtime does not register anything');
  const entry = installDevDesktopEntry(root, data);
  assert.equal(path.basename(entry), 'com.pmbook.app.dev.desktop');
  const content = fs.readFileSync(entry, 'utf8');
  assert.match(content, /^Name=PM Book Dev$/m);
  assert.match(content, /^StartupWMClass=com\.pmbook\.app\.dev$/m);
  assert.match(content, /^Exec=\/bin\/sh .*pmbook-dev-launch/m);
  assert.equal(fs.existsSync(path.join(data, 'applications', 'com.pmbook.app.desktop')), false);
  const launcher = path.join(root, 'build', 'dev-runtime', 'pmbook-dev-launch');
  execFileSync(launcher, [], { env: { ...process.env, PMBOOK_LINUX_TEST_RESULT: output } });
  assert.deepEqual(fs.readFileSync(output, 'utf8').trim().split('\n'), ['1', fs.realpathSync(root), fs.realpathSync(root)]);
  assert.equal(installDevDesktopEntry(root, data), entry);
  assert.equal(prepareLinuxDevRuntime(root), exe);

  fs.writeFileSync(entry, '[Desktop Entry]\nName=Other dev entry\n');
  assert.throws(() => installDevDesktopEntry(root, data), /未覆盖/);
  assert.match(fs.readFileSync(entry, 'utf8'), /Other dev entry/);
  fs.writeFileSync(launcher, '#!/bin/sh\necho user script\n');
  assert.throws(() => installDevDesktopEntry(root, data), /未覆盖/);
});
