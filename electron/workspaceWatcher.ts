import fs from 'node:fs';
import path from 'node:path';

export interface WorkspaceVersion {
  revision: number;
  workspaceUid: string;
}

/** Coalesce file events, then read the latest committed version instead of dropping recent writes. */
export function watchWorkspaceVersion(
  dbPath: string,
  readVersion: () => WorkspaceVersion,
  notify: (version?: WorkspaceVersion) => void,
  debounceMs = 350
): { close: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let lastVersion: WorkspaceVersion | undefined;
  let readFailed = false;
  try { lastVersion = readVersion(); } catch { /* retry on the first check */ }
  const name = path.basename(dbPath);
  const check = (): void => {
    if (closed) return;
    let version: WorkspaceVersion;
    try {
      version = readVersion();
    } catch {
      // A failed read is not proof that nothing changed; ask for a re-read once.
      if (!readFailed) notify();
      readFailed = true;
      return;
    }
    readFailed = false;
    if (lastVersion?.revision === version.revision && lastVersion.workspaceUid === version.workspaceUid) return;
    lastVersion = version;
    notify(version);
  };
  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      check();
    }, debounceMs);
  };
  let watcher: fs.FSWatcher | undefined;
  try {
    watcher = fs.watch(path.dirname(dbPath), (_event, filename) => {
      if (!filename || filename.toString().startsWith(name)) schedule();
    });
    // A later OS watcher error should not stop the periodic revision check.
    watcher.on('error', () => { watcher?.close(); watcher = undefined; });
  } catch {
    // Revision polling remains active when a platform cannot watch this directory.
  }
  // Some platforms do not report writes to an existing WAL on a directory
  // watcher. Poll metadata as a fallback so a lost event cannot lose a refresh.
  const poll = setInterval(check, 1000);
  return {
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      watcher?.close();
    },
  };
}
