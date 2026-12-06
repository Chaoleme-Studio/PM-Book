'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DESKTOP_ID = 'com.pmbook.app';
const DEV_DESKTOP_ID = 'com.pmbook.app.dev';
const CACHE_REVISION = 1;
const MANAGED_MARKER = 'X-PMBook-Managed=true';
const DEV_LAUNCHER_MARKER = '# PMBook managed development launcher';

/** Create a versioned development runtime without changing Electron in node_modules. */
function prepareLinuxDevRuntime(projectRoot, cacheRoot = path.join(projectRoot, 'build', 'dev-runtime')) {
  const electronRoot = path.join(projectRoot, 'node_modules', 'electron');
  const { version } = JSON.parse(fs.readFileSync(path.join(electronRoot, 'package.json'), 'utf8'));
  const source = path.join(electronRoot, 'dist');
  if (!fs.existsSync(path.join(source, 'electron'))) {
    throw new Error('缺少 Electron 运行时，请先执行 pnpm run electron:install。');
  }

  const cache = path.join(cacheRoot, `electron-${version}-pmbook-linux-${process.arch}-${CACHE_REVISION}`);
  const executable = path.join(cache, 'pm-book');
  const marker = path.join(cache, 'pmbook-runtime.json');
  const isReady = () => {
    try {
      const info = JSON.parse(fs.readFileSync(marker, 'utf8'));
      return info.version === version && info.revision === CACHE_REVISION && fs.existsSync(executable);
    } catch {
      return false;
    }
  };
  if (isReady()) return executable;

  fs.mkdirSync(cacheRoot, { recursive: true });
  if (fs.existsSync(cache)) {
    throw new Error(`开发运行包不完整，请检查后删除该缓存目录再重试：${cache}`);
  }

  const temporary = fs.mkdtempSync(path.join(cacheRoot, '.pmbook-linux-runtime-'));
  try {
    fs.cpSync(source, temporary, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
    fs.renameSync(path.join(temporary, 'electron'), path.join(temporary, 'pm-book'));
    fs.chmodSync(path.join(temporary, 'pm-book'), 0o755);

    // If the installed runtime has an administrator-configured setuid sandbox,
    // keep using that actual file: an unprivileged copy cannot preserve ownership.
    const sourceSandbox = path.join(source, 'chrome-sandbox');
    const targetSandbox = path.join(temporary, 'chrome-sandbox');
    if (fs.existsSync(sourceSandbox) && fs.existsSync(targetSandbox)) {
      const original = fs.statSync(sourceSandbox);
      const copied = fs.statSync(targetSandbox);
      if (original.uid === 0 && (original.mode & 0o4000) !== 0 && (copied.uid !== 0 || (copied.mode & 0o4000) === 0)) {
        fs.unlinkSync(targetSandbox);
        fs.symlinkSync(fs.realpathSync(sourceSandbox), targetSandbox);
      }
    }

    fs.writeFileSync(path.join(temporary, 'pmbook-runtime.json'), `${JSON.stringify({ version, revision: CACHE_REVISION })}\n`);
    try {
      fs.renameSync(temporary, cache);
    } catch (error) {
      if (!isReady()) throw error;
    }
    return executable;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function escapeDesktopString(value) {
  // eslint-disable-next-line no-control-regex -- reject control chars in desktop entry fields
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('路径中不能包含控制字符。');
  return value.replace(/\\/g, '\\\\');
}

/** Quote one Exec argument using both desktop-entry string and Exec escaping. */
function quoteDesktopExec(value) {
  // eslint-disable-next-line no-control-regex -- reject control chars in desktop entry fields
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('路径中不能包含控制字符。');
  const execEscaped = value.replace(/%/g, '%%').replace(/[\\"`$]/g, '\\$&');
  return `"${escapeDesktopString(execEscaped)}"`;
}

function desktopEntry({ name, id, launcher, icon }) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${name}`,
    'Comment=Project Manager Book',
    `Exec=/bin/sh ${quoteDesktopExec(launcher)}`,
    `Icon=${escapeDesktopString(icon)}`,
    `StartupWMClass=${id}`,
    'Terminal=false',
    'Categories=Office;',
    MANAGED_MARKER,
    '',
  ].join('\n');
}

function createDesktopEntry(packageRoot) {
  return desktopEntry({
    name: 'PM Book',
    id: DESKTOP_ID,
    launcher: path.join(packageRoot, 'pmbook-launch'),
    icon: path.join(packageRoot, 'resources', 'app', 'build', 'dist', 'branding', 'app.png'),
  });
}

function writeDesktopEntry(id, content, dataHome) {
  const xdgHome = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(os.homedir(), '.local', 'share');
  const applications = path.join(xdgHome, 'applications');
  const target = path.join(applications, `${id}.desktop`);
  fs.mkdirSync(applications, { recursive: true });
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isSymbolicLink()) throw new Error(`拒绝覆盖符号链接：${target}`);
    if (!fs.readFileSync(target, 'utf8').split(/\r?\n/).includes(MANAGED_MARKER)) {
      throw new Error(`桌面入口已存在且不是由 PM Book 创建，未覆盖：${target}`);
    }
  }
  const temporary = fs.mkdtempSync(path.join(applications, '.pmbook-entry-'));
  try {
    const staged = path.join(temporary, `${id}.desktop`);
    fs.writeFileSync(staged, content, { encoding: 'utf8', mode: 0o644 });
    fs.renameSync(staged, target);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  return target;
}

/** Installed only when the user explicitly invokes pmbook-install-desktop. */
function installDesktopEntry(packageRoot, dataHome = process.env.XDG_DATA_HOME) {
  const root = fs.realpathSync(packageRoot);
  for (const relative of ['pm-book', 'pmbook-launch', path.join('resources', 'app', 'build', 'dist', 'branding', 'app.png')]) {
    if (!fs.existsSync(path.join(root, relative))) throw new Error(`缺少运行文件：${relative}`);
  }
  return writeDesktopEntry(DESKTOP_ID, createDesktopEntry(root), dataHome);
}

function quoteShellArgument(value) {
  // eslint-disable-next-line no-control-regex -- reject control chars in desktop entry fields
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('路径中不能包含控制字符。');
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Register a separate development identity only after explicit user action. */
function installDevDesktopEntry(projectRoot, dataHome = process.env.XDG_DATA_HOME) {
  const root = fs.realpathSync(projectRoot);
  for (const relative of ['public/branding/app.png', 'build/dist/index.html', 'build/dist-electron/main.js']) {
    if (!fs.existsSync(path.join(root, relative))) throw new Error(`缺少开发构建文件：${relative}，请先运行 pnpm run build。`);
  }
  const executable = prepareLinuxDevRuntime(root);
  const cacheRoot = path.join(root, 'build', 'dev-runtime');
  const launcher = path.join(cacheRoot, 'pmbook-dev-launch');
  const existing = fs.lstatSync(launcher, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isSymbolicLink()) throw new Error(`拒绝覆盖符号链接：${launcher}`);
    if (!fs.readFileSync(launcher, 'utf8').split(/\r?\n/).includes(DEV_LAUNCHER_MARKER)) {
      throw new Error(`开发启动脚本已存在且不是由 PM Book 创建，未覆盖：${launcher}`);
    }
  }
  const script = `#!/bin/sh\n${DEV_LAUNCHER_MARKER}\nset -eu\ncd ${quoteShellArgument(root)}\nexport PMBOOK_DEV_MODE=1\nexec ${quoteShellArgument(executable)} ${quoteShellArgument(root)} "$@"\n`;
  const temporary = fs.mkdtempSync(path.join(cacheRoot, '.pmbook-launch-'));
  try {
    const staged = path.join(temporary, 'pmbook-dev-launch');
    fs.writeFileSync(staged, script, { encoding: 'utf8', mode: 0o755 });
    fs.chmodSync(staged, 0o755);
    fs.renameSync(staged, launcher);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  const content = desktopEntry({ name: 'PM Book Dev', id: DEV_DESKTOP_ID, launcher, icon: path.join(root, 'public', 'branding', 'app.png') });
  return writeDesktopEntry(DEV_DESKTOP_ID, content, dataHome);
}

/** Add relocatable launch and opt-in desktop registration scripts to a Linux bundle. */
function writeLinuxDesktopSupport(packageRoot) {
  const launcher = '#!/bin/sh\nset -eu\nAPP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$APP_DIR/pm-book" "$@"\n';
  const installer = '#!/bin/sh\nset -eu\nAPP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexport ELECTRON_RUN_AS_NODE=1\nexec "$APP_DIR/pm-book" "$APP_DIR/pmbook-linux-desktop.cjs" install-desktop "$APP_DIR"\n';
  for (const [name, content] of [['pmbook-launch', launcher], ['pmbook-install-desktop', installer]]) {
    const target = path.join(packageRoot, name);
    fs.writeFileSync(target, content, { encoding: 'utf8', mode: 0o755 });
    fs.chmodSync(target, 0o755);
  }
  fs.copyFileSync(__filename, path.join(packageRoot, 'pmbook-linux-desktop.cjs'));
  fs.writeFileSync(path.join(packageRoot, 'README-linux.txt'),
    'PM Book Linux 便携包\n\n运行 ./pmbook-launch 启动应用。\n如需在应用菜单和任务栏中显示 PM Book 名称及图标，可运行 ./pmbook-install-desktop 安装当前用户的桌面入口。\n移动此目录后，请重新执行安装脚本更新路径。\n', 'utf8');
}

module.exports = { DESKTOP_ID, DEV_DESKTOP_ID, prepareLinuxDevRuntime, createDesktopEntry, installDesktopEntry, installDevDesktopEntry, writeLinuxDesktopSupport };

if (require.main === module) {
  try {
    if (process.argv[2] === 'install-dev-desktop') {
      if (process.platform !== 'linux') throw new Error('开发版桌面入口只能在 Linux 上注册。');
      const target = installDevDesktopEntry(process.argv[3] || path.resolve(__dirname, '..'));
      console.log(`已安装 PM Book Dev 桌面入口：${target}。桌面入口启动上一次构建；移动项目或升级 Electron 后请重新注册。`);
      return;
    }
    if (process.argv[2] !== 'install-desktop') throw new Error('未知命令。');
    const target = installDesktopEntry(process.argv[3] || __dirname);
    console.log(`已安装 PM Book 桌面入口：${target}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
