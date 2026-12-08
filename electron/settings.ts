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

export const CONFIG_FILENAME = 'config.json';
export const LEGACY_SETTINGS_FILENAME = 'settings.json';

export function readSettings(baseDir: string): Settings {
  const configPath = path.join(baseDir, CONFIG_FILENAME);
  const legacyPath = path.join(baseDir, LEGACY_SETTINGS_FILENAME);
  const targetPath = fs.existsSync(configPath) ? configPath : legacyPath;
  try {
    const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as Partial<Settings>;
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

export function writeSettings(baseDir: string, next: Settings): void {
  fs.mkdirSync(baseDir, { recursive: true });
  const filePath = path.join(baseDir, CONFIG_FILENAME);
  let existing: Record<string, unknown> = {};
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    }
  } catch {
    // Ignore malformed existing config when overwriting
  }
  const merged = { ...existing, ...next };
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o600);
  } catch {
    // Best-effort permission lock
  }
  fs.renameSync(tmpPath, filePath);
}
