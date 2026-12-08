import fs from 'node:fs';
import path from 'node:path';

interface AppProfileAdapter {
  isReady(): boolean;
  setPath(name: 'userData' | 'sessionData', value: string): void;
  getPath(name: 'userData' | 'sessionData'): string;
  commandLine: {
    removeSwitch(name: string): void;
    appendSwitch(name: string, value: string): void;
    getSwitchValue(name: string): string;
  };
}

/** Configure one shared Chromium profile before requesting the app lock or ready. */
export function configureAppProfile(app: AppProfileAdapter, homeDir: string): string {
  if (app.isReady()) throw new Error('应用已就绪，无法安全设置统一数据目录');
  if (!path.isAbsolute(homeDir)) throw new Error('应用数据根目录必须是绝对路径');
  const profile = path.join(homeDir, 'electron');
  try {
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    app.commandLine.removeSwitch('user-data-dir');
    app.commandLine.appendSwitch('user-data-dir', profile);
    app.setPath('userData', profile);
    app.setPath('sessionData', profile);
    const samePath = (value: string): boolean => {
      const actual = path.resolve(value);
      const expected = path.resolve(profile);
      return process.platform === 'win32' ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
    };
    if (!samePath(app.getPath('userData')) || !samePath(app.getPath('sessionData')) ||
        !samePath(app.commandLine.getSwitchValue('user-data-dir'))) {
      throw new Error('Electron 数据路径或 Chromium 启动参数未生效');
    }
    return profile;
  } catch (error) {
    throw new Error(`无法设置统一应用数据目录 ${profile}，已阻止启动`, { cause: error });
  }
}
