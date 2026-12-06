import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import branding from './macos-branding.cjs';

const DISPLAY_NAME = 'PM Book';
const BUNDLE_ID = 'com.pmbook.app.dev';
const CACHE_REVISION = 4;

/** Prepare a branded copy of Electron without changing the installed runtime. */
export function prepareMacDevRuntime(projectRoot, cacheRoot = path.join(projectRoot, 'build', 'dev-runtime')) {
  const electronRoot = path.join(projectRoot, 'node_modules', 'electron');
  const version = JSON.parse(fs.readFileSync(path.join(electronRoot, 'package.json'), 'utf8')).version;
  const source = path.join(electronRoot, 'dist', 'Electron.app');
  if (!fs.existsSync(source)) {
    throw new Error('缺少 Electron 运行时，请先执行 pnpm run electron:install。');
  }

  const iconPath = path.join(projectRoot, 'public', 'branding', 'app.icns');
  const iconHash = crypto.createHash('sha256').update(fs.readFileSync(iconPath)).digest('hex').slice(0, 16);
  const cache = path.join(cacheRoot, `electron-${version}-pmbook-${CACHE_REVISION}-${iconHash}`);
  const bundle = path.join(cache, `${DISPLAY_NAME}.app`);
  const executable = path.join(bundle, 'Contents', 'MacOS', DISPLAY_NAME);
  const marker = path.join(cache, 'pmbook-runtime.json');
  const isReady = () => {
    try {
      const info = JSON.parse(fs.readFileSync(marker, 'utf8'));
      return info.version === version && info.revision === CACHE_REVISION && info.iconHash === iconHash && fs.existsSync(executable);
    } catch {
      return false;
    }
  };
  if (isReady()) return executable;

  fs.mkdirSync(cacheRoot, { recursive: true });
  if (fs.existsSync(cache)) {
    throw new Error(`开发运行包不完整，请检查后删除该缓存目录再重试：${cache}`);
  }

  const temporary = fs.mkdtempSync(path.join(cacheRoot, '.pmbook-runtime-'));
  try {
    const stagedBundle = path.join(temporary, `${DISPLAY_NAME}.app`);
    fs.cpSync(source, stagedBundle, {
      recursive: true,
      verbatimSymlinks: true,
      mode: fs.constants.COPYFILE_FICLONE,
    });
    branding.brandMacApp(stagedBundle, {
      name: DISPLAY_NAME,
      bundleId: BUNDLE_ID,
      iconPath,
    });

    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', stagedBundle], { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', stagedBundle], { stdio: 'inherit' });
    fs.writeFileSync(
      path.join(temporary, 'pmbook-runtime.json'),
      `${JSON.stringify({ version, revision: CACHE_REVISION, iconHash })}\n`
    );

    try {
      fs.renameSync(temporary, cache);
    } catch (error) {
      // Another launcher may have completed the same version concurrently.
      if (!isReady()) throw error;
    }
    return executable;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
