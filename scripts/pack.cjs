#!/usr/bin/env node
'use strict';

// Assemble a portable app from the Electron runtime installed for this host.
// Run on each target platform/architecture; no cross-compilation is assumed.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { brandMacApp } = require('./macos-branding.cjs');

const root = path.resolve(__dirname, '..');
const build = path.resolve(process.env.PMBOOK_BUILD_ROOT || path.join(root, 'build'));
const releaseDir = path.resolve(process.env.PMBOOK_RELEASE_DIR || path.join(build, 'release'));
const platform = process.platform;
const arch = process.arch;
const packageName = `PM-Book-${platform}-${arch}`;
const target = path.join(releaseDir, packageName);
const markerName = '.pmbook-portable-package.json';
const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = String(process.env.RELEASE_VERSION || metadata.version).trim().replace(/^v/, '');

if (!['darwin', 'win32', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
  throw new Error(`不支持的打包平台或架构: ${platform}/${arch}`);
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`无效的应用版本: ${version}`);
}

const runtime = path.join(root, 'node_modules', 'electron', 'dist');
const dist = path.join(build, 'dist');
const distElectron = path.join(build, 'dist-electron');
const cli = path.join(root, 'scripts', 'pmbook-cli.mjs');
const deletionHelper = path.join(root, 'scripts', 'work-item-deletion.cjs');
const sharedPackages = path.join(root, 'packages');
const drizzleRoot = path.dirname(require.resolve('drizzle-orm'));
const icon = path.join(root, 'public', 'branding', 'app.icns');
for (const required of [runtime, path.join(dist, 'index.html'), path.join(distElectron, 'main.js'), cli, deletionHelper,
  path.join(sharedPackages, 'core', 'package.json'), path.join(sharedPackages, 'core', 'src'),
  path.join(sharedPackages, 'sqlite', 'package.json'), path.join(sharedPackages, 'sqlite', 'src'), drizzleRoot]) {
  if (!fs.existsSync(required)) throw new Error(`打包文件缺失: ${required}。请先运行 pnpm run build。`);
}
if (platform === 'darwin' && !fs.existsSync(icon)) throw new Error(`缺少 macOS 图标: ${icon}`);

fs.mkdirSync(releaseDir, { recursive: true });
if (fs.existsSync(target)) {
  // Never replace a directory we cannot identify as our own previous build.
  if (fs.lstatSync(target).isSymbolicLink()) throw new Error(`拒绝覆盖符号链接: ${target}`);
  const marker = path.join(target, markerName);
  let generatedBy = '';
  try {
    generatedBy = JSON.parse(fs.readFileSync(marker, 'utf8')).generatedBy;
  } catch {
    // Missing or unreadable marker means this directory is not an owned PM Book portable build
  }
  if (generatedBy !== 'pmbook-portable-pack') throw new Error(`目录已存在且不是 PM Book 打包输出，拒绝覆盖: ${target}`);
}

const temporary = fs.mkdtempSync(path.join(releaseDir, '.pmbook-pack-'));
const staged = path.join(temporary, packageName);
let oldTarget = '';

try {
  fs.mkdirSync(staged);
  let resources;
  let executable;

  if (platform === 'darwin') {
    const bundle = path.join(staged, 'PM Book.app');
    fs.cpSync(path.join(runtime, 'Electron.app'), bundle, { recursive: true, verbatimSymlinks: true });
    resources = path.join(bundle, 'Contents', 'Resources');
    ({ executable } = brandMacApp(bundle, { name: 'PM Book', bundleId: 'com.pmbook.app', iconPath: icon, version }));
  } else {
    fs.cpSync(runtime, staged, { recursive: true, verbatimSymlinks: true });
    const oldName = platform === 'win32' ? 'electron.exe' : 'electron';
    const newName = platform === 'win32' ? 'PM Book.exe' : 'pm-book';
    executable = path.join(staged, newName);
    fs.renameSync(path.join(staged, oldName), executable);
    if (platform === 'win32' && fs.existsSync(path.join(staged, 'electron_wer.dll'))) {
      fs.renameSync(path.join(staged, 'electron_wer.dll'), path.join(staged, 'PM Book_wer.dll'));
    }
    if (platform === 'win32') {
      require('./windows-branding.cjs').brandWindowsExecutable(executable, {
        iconPath: path.join(root, 'public', 'branding', 'app.ico'),
        version,
      });
    }
    if (platform === 'linux') fs.chmodSync(executable, 0o755);
    resources = path.join(staged, 'resources');
  }

  // Include only the built app, CLI, shared core and its selected runtime
  // dependencies. Never copy the workspace, repository, or user files.
  const appDir = path.join(resources, 'app');
  fs.mkdirSync(path.join(appDir, 'build'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
  fs.cpSync(dist, path.join(appDir, 'build', 'dist'), { recursive: true });
  fs.cpSync(distElectron, path.join(appDir, 'build', 'dist-electron'), { recursive: true });
  fs.copyFileSync(cli, path.join(appDir, 'scripts', 'pmbook-cli.mjs'));
  fs.copyFileSync(deletionHelper, path.join(appDir, 'scripts', 'work-item-deletion.cjs'));
  for (const name of ['core', 'sqlite']) {
    const destination = path.join(appDir, 'packages', name);
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(path.join(sharedPackages, name, 'package.json'), path.join(destination, 'package.json'));
    fs.cpSync(path.join(sharedPackages, name, 'src'), path.join(destination, 'src'), { recursive: true });
  }
  const packagedModules = path.join(appDir, 'node_modules');
  fs.mkdirSync(packagedModules, { recursive: true });
  fs.cpSync(drizzleRoot, path.join(packagedModules, 'drizzle-orm'), { recursive: true, dereference: true });
  fs.writeFileSync(path.join(appDir, 'package.json'), `${JSON.stringify({
    name: metadata.name,
    productName: metadata.productName,
    version,
    description: metadata.description,
    license: metadata.license,
    main: metadata.main,
  }, null, 2)}\n`);
  if (platform === 'linux') {
    require('./linux-branding.cjs').writeLinuxDesktopSupport(staged);
  }

  for (const licenseFile of ['LICENSE', 'LICENSES.chromium.html']) {
    const src = path.join(runtime, licenseFile);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(staged, licenseFile));
  }

  // Reuse Electron's Node runtime so the CLI has the same built-in SQLite API
  // even when the user's system Node is absent or older.
  if (platform === 'win32') {
    const launcher = '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%~dp0PM Book.exe" "%~dp0resources\\app\\scripts\\pmbook-cli.mjs" %*\r\nexit /b %errorlevel%\r\n';
    fs.writeFileSync(path.join(staged, 'pmbook.cmd'), launcher);
  } else {
    const bin = platform === 'darwin' ? 'PM Book.app/Contents/MacOS/PM Book' : 'pm-book';
    const script = platform === 'darwin' ? 'PM Book.app/Contents/Resources/app/scripts/pmbook-cli.mjs' : 'resources/app/scripts/pmbook-cli.mjs';
    const launcher = `#!/bin/sh\nset -eu\nAPP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexport ELECTRON_RUN_AS_NODE=1\nexec "$APP_DIR/${bin}" "$APP_DIR/${script}" "$@"\n`;
    const launcherPath = path.join(staged, 'pmbook');
    fs.writeFileSync(launcherPath, launcher, { mode: 0o755 });
    fs.chmodSync(launcherPath, 0o755);
  }

  if (platform === 'darwin') {
    const bundle = path.join(staged, 'PM Book.app');
    // Electron's original signature is invalid after changing its bundle.
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  }

  fs.writeFileSync(path.join(staged, markerName), `${JSON.stringify({
    generatedBy: 'pmbook-portable-pack', version, platform, arch,
    electronVersion: require('electron/package.json').version,
  }, null, 2)}\n`);

  if (fs.existsSync(target)) {
    oldTarget = path.join(temporary, 'previous-build');
    fs.renameSync(target, oldTarget);
  }
  try {
    fs.renameSync(staged, target);
  } catch (error) {
    if (oldTarget) fs.renameSync(oldTarget, target);
    throw error;
  }
  console.log(`PM Book ${version} ${platform}/${arch} 便携包: ${target}`);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
