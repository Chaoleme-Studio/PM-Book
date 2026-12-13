const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  assertOwnedTarget,
  writeElectronCliWindowsLaunchers,
} = require('../scripts/pack-helpers.cjs');

test('writeElectronCliWindowsLaunchers creates pmbook.cmd and UTF-8 BOM pmbook.ps1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-electron-launchers-'));
  try {
    writeElectronCliWindowsLaunchers(dir);
    const cmd = fs.readFileSync(path.join(dir, 'pmbook.cmd'), 'utf8');
    const ps1 = fs.readFileSync(path.join(dir, 'pmbook.ps1'), 'utf8');
    assert.match(cmd, /ELECTRON_RUN_AS_NODE=1/);
    assert.match(cmd, /PM Book\.exe/);
    assert.ok(ps1.startsWith('\uFEFF'), 'pmbook.ps1 should start with UTF-8 BOM for Windows PowerShell');
    assert.match(ps1, /\$env:ELECTRON_RUN_AS_NODE = '1'/);
    assert.match(ps1, /finally \{/);
    assert.match(ps1, /PM Book\.exe/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pack-cli.cjs builds standalone executable on Windows and refuses unowned directory overwrite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-pack-test-'));
  try {
    const cliDistDir = path.join(dir, 'dist-cli');
    const releaseDir = path.join(dir, 'release');
    fs.mkdirSync(cliDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(cliDistDir, 'pmbook-cli.cjs'),
      "console.log(JSON.stringify({ ok: true, sqlite: typeof require('node:sqlite').DatabaseSync, args: process.argv.slice(2) }));\n",
      'utf8',
    );

    const env = {
      ...process.env,
      PMBOOK_CLI_DIST_DIR: cliDistDir,
      PMBOOK_RELEASE_DIR: releaseDir,
    };
    execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/pack-cli.cjs')], { env });

    const packageName = `PM-Book-${process.platform}-${process.arch}-Cli`;
    const targetDir = path.join(releaseDir, packageName);
    assert.ok(fs.existsSync(path.join(targetDir, '.pmbook-cli-package.json')));

    if (process.platform === 'win32') {
      assert.ok(fs.existsSync(path.join(targetDir, 'pmbook.exe')));
      assert.ok(fs.existsSync(path.join(targetDir, 'pmbook.cmd')));
      assert.ok(fs.existsSync(path.join(targetDir, 'pmbook.ps1')));

      const exeRun = spawnSync(path.join(targetDir, 'pmbook.exe'), ['hello', '中文参数'], { encoding: 'utf8' });
      assert.equal(exeRun.status, 0, exeRun.stderr);
      const parsedExe = JSON.parse(exeRun.stdout.trim());
      assert.equal(parsedExe.ok, true);
      assert.equal(parsedExe.sqlite, 'function');
      assert.deepEqual(parsedExe.args, ['hello', '中文参数']);

      const ps1Run = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(targetDir, 'pmbook.ps1'), 'ps1', '中文'],
        { encoding: 'utf8' },
      );
      assert.equal(ps1Run.status, 0, ps1Run.stderr);
      const parsedPs1 = JSON.parse(ps1Run.stdout.trim());
      assert.equal(parsedPs1.ok, true);
      assert.deepEqual(parsedPs1.args, ['ps1', '中文']);
    } else {
      assert.ok(fs.existsSync(path.join(targetDir, 'pmbook-cli.cjs')));
      assert.ok(fs.existsSync(path.join(targetDir, 'pmbook')));
    }

    // Re-packing over an owned directory succeeds
    execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/pack-cli.cjs')], { env });

    // Refuses to overwrite an unowned directory
    const unownedDir = path.join(dir, 'unowned');
    fs.mkdirSync(unownedDir);
    assert.throws(() => assertOwnedTarget(unownedDir, '.pmbook-cli-package.json', 'pmbook-standalone-cli-pack'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
