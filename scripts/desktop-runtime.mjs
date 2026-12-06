import { createRequire } from 'node:module';
import { prepareMacDevRuntime } from './macos-dev-runtime.mjs';

const require = createRequire(import.meta.url);

// Both the hot-reload launcher and the built-app launcher use the same branded runtime.
export function prepareDesktopRuntime(root) {
  if (process.platform === 'darwin') return prepareMacDevRuntime(root);
  if (process.platform === 'win32') return require('./windows-branding.cjs').prepareWindowsDevRuntime(root);
  if (process.platform === 'linux') return require('./linux-branding.cjs').prepareLinuxDevRuntime(root);
  throw new Error(`不支持的操作系统：${process.platform}`);
}
