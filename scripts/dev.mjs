#!/usr/bin/env node
/**
 * PM Book Pre-start & Development Launcher
 * 1. Ensures branding icons exist
 * 2. Runs typecheck + Vite build (build/dist) + Electron TS build (build/dist-electron)
 * 3. Launches Electron cleanly
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: rootDir, stdio: 'inherit', shell: process.platform === 'win32' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

if (!fs.existsSync(path.join(rootDir, 'public', 'branding', 'app.png')) && fs.existsSync(path.join(rootDir, 'icon.jpg'))) {
  run('node', ['scripts/generate-icons.mjs']);
}

run('pnpm', ['run', 'build']);
run('pnpm', ['exec', 'electron', '.']);
