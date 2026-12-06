#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { prepareDesktopRuntime } from './desktop-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const command = prepareDesktopRuntime(root);
  const args = [root, ...process.argv.slice(2)];
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, PMBOOK_DEV_MODE: '1' },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
} catch (error) {
  console.error('无法启动 PM Book：', error instanceof Error ? error.message : error);
  process.exit(1);
}
