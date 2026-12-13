#!/usr/bin/env node
'use strict';

// Assemble a standalone CLI package from build/dist-cli/pmbook-cli.cjs.
// On Windows, builds a self-contained pmbook.exe via Node SEA (no Node install needed on target PCs).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {
  readPackContext,
  assertOwnedTarget,
  swapStagedTarget,
  writePowerShellScript,
  writePosixLauncher,
} = require('./pack-helpers.cjs');

const root = path.resolve(__dirname, '..');
const { build, releaseDir, platform, arch, metadata, version } = readPackContext(root);
const cliDistDir = path.resolve(process.env.PMBOOK_CLI_DIST_DIR || path.join(build, 'dist-cli'));
const compiledCli = path.join(cliDistDir, 'pmbook-cli.cjs');
const packageName = `PM-Book-${platform}-${arch}-Cli`;
const target = path.join(releaseDir, packageName);
const markerName = '.pmbook-cli-package.json';
const generatorId = 'pmbook-standalone-cli-pack';

if (!fs.existsSync(compiledCli)) {
  throw new Error(`CLI 编译产物缺失: ${compiledCli}。请先运行 pnpm run build:cli。`);
}

fs.mkdirSync(releaseDir, { recursive: true });
assertOwnedTarget(target, markerName, generatorId);

const temporary = fs.mkdtempSync(path.join(releaseDir, '.pmbook-cli-pack-'));
const staged = path.join(temporary, packageName);

try {
  fs.mkdirSync(staged);

  if (platform === 'win32') {
    const seaConfigPath = path.join(temporary, 'sea-config.json');
    const seaBlobPath = path.join(temporary, 'pmbook.blob');
    fs.writeFileSync(seaConfigPath, `${JSON.stringify({
      main: compiledCli,
      output: seaBlobPath,
      disableExperimentalSEAWarning: true,
    }, null, 2)}\n`);

    execFileSync(process.execPath, [`--experimental-sea-config=${seaConfigPath}`], { stdio: 'inherit' });
    const seaBlob = fs.readFileSync(seaBlobPath);
    const exePath = path.join(staged, 'pmbook.exe');
    fs.copyFileSync(process.execPath, exePath);

    require('./windows-branding.cjs').brandWindowsExecutable(exePath, {
      iconPath: path.join(root, 'public', 'branding', 'app.ico'),
      version,
      name: `${metadata.productName} CLI`,
      exeName: 'pmbook.exe',
      description: `${metadata.productName} Standalone CLI`,
      seaBlob,
    });

    const cmdLauncher = [
      '@echo off',
      '"%~dp0pmbook.exe" %*',
      'exit /b %errorlevel%',
    ].join('\r\n');
    fs.writeFileSync(path.join(staged, 'pmbook.cmd'), `${cmdLauncher}\r\n`);

    writePowerShellScript(path.join(staged, 'pmbook.ps1'), [
      "$ErrorActionPreference = 'Stop'",
      "& (Join-Path $PSScriptRoot 'pmbook.exe') @args",
      'exit $LASTEXITCODE',
    ]);
  } else {
    const stagedCli = path.join(staged, 'pmbook-cli.cjs');
    fs.copyFileSync(compiledCli, stagedCli);
    fs.chmodSync(stagedCli, 0o755);
    writePosixLauncher(path.join(staged, 'pmbook'), [
      '#!/bin/sh',
      'set -eu',
      'CLI_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
      'exec node --disable-warning=ExperimentalWarning "$CLI_DIR/pmbook-cli.cjs" "$@"',
    ]);
  }

  fs.writeFileSync(path.join(staged, markerName), `${JSON.stringify({
    generatedBy: generatorId,
    version,
    platform,
    arch,
    nodeVersion: process.versions.node,
  }, null, 2)}\n`);

  swapStagedTarget(staged, target, temporary);
  console.log(`PM Book CLI ${version} ${platform}/${arch} 独立包: ${target}`);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
