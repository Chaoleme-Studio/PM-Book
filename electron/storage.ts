import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const WORKSPACE_FILENAME = 'pmbook-workspace.json';

export function getWorkspaceFilePath(userDataDir: string): string {
  return path.join(userDataDir, WORKSPACE_FILENAME);
}

export function readWorkspace(userDataDir: string): unknown | null {
  const filename = getWorkspaceFilePath(userDataDir);
  try {
    const raw = readFileSync(filename, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return parsed ?? null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('无法读取工作区数据，使用默认状态。', error);
    }
    return null;
  }
}

export function writeWorkspace(userDataDir: string, data: unknown): void {
  mkdirSync(userDataDir, { recursive: true });
  const filename = getWorkspaceFilePath(userDataDir);
  const temporary = `${filename}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, filename);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      /* Nothing to clean up. */
    }
    throw error;
  }
}

export function resetWorkspace(userDataDir: string): void {
  const filename = getWorkspaceFilePath(userDataDir);
  try {
    unlinkSync(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}
