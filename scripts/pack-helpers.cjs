'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Resolve shared build/release paths, platform metadata and validated app version. */
function readPackContext(root) {
  const build = path.resolve(process.env.PMBOOK_BUILD_ROOT || path.join(root, 'build'));
  const releaseDir = path.resolve(process.env.PMBOOK_RELEASE_DIR || path.join(build, 'release'));
  const platform = process.platform;
  const arch = process.arch;
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = String(process.env.RELEASE_VERSION || metadata.version).trim().replace(/^v/, '');

  if (!['darwin', 'win32', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
    throw new Error(`不支持的打包平台或架构: ${platform}/${arch}`);
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`无效的应用版本: ${version}`);
  }

  return { root, build, releaseDir, platform, arch, metadata, version };
}

/** Refuse to overwrite symlinks or directories that do not belong to PM Book packaging. */
function assertOwnedTarget(target, markerName, expectedGenerator) {
  if (!fs.existsSync(target)) return;
  if (fs.lstatSync(target).isSymbolicLink()) {
    throw new Error(`拒绝覆盖符号链接: ${target}`);
  }
  const marker = path.join(target, markerName);
  let generatedBy = '';
  try {
    generatedBy = JSON.parse(fs.readFileSync(marker, 'utf8')).generatedBy;
  } catch {
    // Missing or unreadable marker means this directory is not an owned PM Book build
  }
  if (generatedBy !== expectedGenerator) {
    throw new Error(`目录已存在且不是 PM Book 打包输出，拒绝覆盖: ${target}`);
  }
}

/** Atomically swap a staged directory into the release target, restoring previous build on error. */
function swapStagedTarget(staged, target, temporary) {
  let oldTarget = '';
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
}

/** Write a PowerShell script with UTF-8 BOM and CRLF line endings for Windows PowerShell 5.1 / pwsh. */
function writePowerShellScript(filePath, lines) {
  const content = `\uFEFF${lines.join('\r\n')}\r\n`;
  fs.writeFileSync(filePath, content, 'utf8');
}

/** Write a POSIX shell launcher with executable permissions. */
function writePosixLauncher(filePath, lines) {
  const content = `${lines.join('\n')}\n`;
  fs.writeFileSync(filePath, content, { mode: 0o755 });
  fs.chmodSync(filePath, 0o755);
}

/** Write Windows CMD and PowerShell launchers that invoke PM Book.exe as Node for the CLI. */
function writeElectronCliWindowsLaunchers(staged) {
  const cmdLauncher = [
    '@echo off',
    'setlocal',
    'set "ELECTRON_RUN_AS_NODE=1"',
    '"%~dp0PM Book.exe" "%~dp0resources\\app\\scripts\\pmbook-cli.mjs" %*',
    'exit /b %errorlevel%',
  ].join('\r\n');
  fs.writeFileSync(path.join(staged, 'pmbook.cmd'), `${cmdLauncher}\r\n`);

  writePowerShellScript(path.join(staged, 'pmbook.ps1'), [
    "$ErrorActionPreference = 'Stop'",
    '$appDir = $PSScriptRoot',
    '$previousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE',
    "$env:ELECTRON_RUN_AS_NODE = '1'",
    'try {',
    "  & (Join-Path $appDir 'PM Book.exe') (Join-Path $appDir 'resources\\app\\scripts\\pmbook-cli.mjs') @args",
    '  exit $LASTEXITCODE',
    '} finally {',
    '  if ($null -eq $previousElectronRunAsNode) {',
    '    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '  } else {',
    '    $env:ELECTRON_RUN_AS_NODE = $previousElectronRunAsNode',
    '  }',
    '}',
  ]);
}

module.exports = {
  readPackContext,
  assertOwnedTarget,
  swapStagedTarget,
  writePowerShellScript,
  writePosixLauncher,
  writeElectronCliWindowsLaunchers,
};
