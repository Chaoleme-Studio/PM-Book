import fs from 'node:fs';
import path from 'node:path';

export type SettingKey = 'showDock' | 'showTray' | 'showTaskbar' | 'closeToTray';

export interface Settings {
  showDock: boolean;
  showTray: boolean;
  showTaskbar: boolean;
  closeToTray: boolean;
  dbDir?: string;
}

export const defaultSettings: Settings = {
  showDock: true,
  showTray: true,
  showTaskbar: true,
  closeToTray: true,
  dbDir: '',
};

export function isSettingForPlatform(platform: NodeJS.Platform, key: unknown, value: unknown): key is SettingKey {
  if (typeof value !== 'boolean') return false;
  if (key === 'showTray' || key === 'closeToTray') return true;
  if (platform === 'darwin' && key === 'showDock') return true;
  if (platform === 'win32' && key === 'showTaskbar') return true;
  return false;
}

export function readSettings(userDataDir: string): Settings {
  const filePath = path.join(userDataDir, 'settings.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<Settings>;
    return {
      showDock: typeof parsed.showDock === 'boolean' ? parsed.showDock : defaultSettings.showDock,
      showTray: typeof parsed.showTray === 'boolean' ? parsed.showTray : defaultSettings.showTray,
      showTaskbar: typeof parsed.showTaskbar === 'boolean' ? parsed.showTaskbar : defaultSettings.showTaskbar,
      closeToTray: typeof parsed.closeToTray === 'boolean' ? parsed.closeToTray : defaultSettings.closeToTray,
      dbDir: typeof parsed.dbDir === 'string' ? parsed.dbDir : '',
    };
  } catch {
    return { ...defaultSettings };
  }
}

export function writeSettings(userDataDir: string, next: Settings): void {
  fs.mkdirSync(userDataDir, { recursive: true });
  const filePath = path.join(userDataDir, 'settings.json');
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}
