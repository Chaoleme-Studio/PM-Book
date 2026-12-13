'use strict';

// A synchronous, cross-platform PE resource editor. This is a build-time tool;
// neither the published app nor its CLI need the resedit dependency at runtime.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit');

const NAME = 'PM Book';
const EXE_NAME = `${NAME}.exe`;
const CACHE_REVISION = 1;
const NODE_SEA_FUSE = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0');

const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');

function readResources(binary, ignoreCert = false) {
  const executable = NtExecutable.from(binary, ignoreCert ? { ignoreCert: true } : undefined);
  return { executable, resources: NtExecutableResource.from(executable) };
}

function versionParts(version) {
  if (version == null) return null;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(version));
  if (!match) throw new Error(`无效的 Windows 应用版本: ${version}`);
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => !Number.isSafeInteger(part) || part > 65535)) {
    throw new Error(`Windows 版本数字必须在 0 到 65535 之间: ${version}`);
  }
  return [...parts, 0];
}

function iconHashes(icons) {
  return icons.map((item) => {
    const data = item.data || item;
    return digest(Buffer.from(data.isRaw() ? data.bin : data.generate()));
  }).sort();
}

function assertBranded(binary, expectedHashes, version, branding = {}) {
  const appName = branding.name || NAME;
  const fileDescription = branding.description || appName;
  const exeName = branding.exeName || `${appName}.exe`;
  const { resources } = readResources(binary, Boolean(branding.ignoreCert));
  const infos = Resource.VersionInfo.fromEntries(resources.entries);
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  if (!infos.length || !groups.length) throw new Error('品牌校验失败：Windows 可执行文件缺少版本信息或图标资源。');
  for (const info of infos) {
    const languages = info.getAllLanguagesForStringValues();
    if (!languages.length) throw new Error('品牌校验失败：Windows 版本信息缺少语言资源。');
    for (const language of languages) {
      const values = info.getStringValues(language);
      if (values.FileDescription !== fileDescription || values.ProductName !== appName ||
          values.InternalName !== appName || values.OriginalFilename !== exeName ||
          (version != null && (values.FileVersion !== String(version) || values.ProductVersion !== String(version)))) {
        throw new Error('品牌校验失败：Windows 可执行文件的名称或版本信息不匹配。');
      }
    }
  }
  for (const group of groups) {
    const actualHashes = iconHashes(group.getIconItemsFromEntries(resources.entries));
    if (JSON.stringify(actualHashes) !== JSON.stringify(expectedHashes)) {
      throw new Error('品牌校验失败：Windows 可执行文件的图标资源不匹配。');
    }
  }
  if (branding.requireSeaBlob) {
    const hasBlob = resources.entries.some((entry) => entry.type === 10 && entry.id === 'NODE_SEA_BLOB');
    if (!hasBlob) throw new Error('Node SEA 校验失败：Windows 可执行文件缺少 NODE_SEA_BLOB 资源。');
  }
}

function enableNodeSeaFuse(binary) {
  const index = binary.indexOf(NODE_SEA_FUSE);
  if (index < 0) throw new Error('未在 Node 可执行文件中找到 NODE_SEA_FUSE 标记。');
  const updated = Buffer.from(binary);
  updated[index + NODE_SEA_FUSE.length - 1] = 0x31;
  return updated;
}

/** Set the executable's Windows version strings, icon, and optional Node SEA blob. Throws on failure. */
function brandWindowsExecutable(exePath, options = {}) {
  const appName = options.name || NAME;
  const exeName = options.exeName || `${appName}.exe`;
  const companyName = options.companyName || NAME;
  const ignoreCert = Boolean(options.ignoreCert || options.seaBlob);
  const iconPath = options.iconPath || path.join(__dirname, '..', 'public', 'branding', 'app.ico');
  const parts = versionParts(options.version);
  const iconFile = Data.IconFile.from(fs.readFileSync(iconPath));
  if (!iconFile.icons.length) throw new Error(`Windows 图标没有可用图像: ${iconPath}`);
  const expectedHashes = iconHashes(iconFile.icons);
  let inputBinary = fs.readFileSync(exePath);
  if (options.seaBlob) inputBinary = enableNodeSeaFuse(inputBinary);
  const { executable, resources } = readResources(inputBinary, ignoreCert);
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  const infos = Resource.VersionInfo.fromEntries(resources.entries);
  if (!groups.length || !infos.length) throw new Error(`可执行文件缺少图标或版本资源: ${exePath}`);

  if (options.seaBlob) {
    const blob = Buffer.from(options.seaBlob);
    resources.entries = resources.entries.filter((entry) => !(entry.type === 10 && entry.id === 'NODE_SEA_BLOB'));
    resources.entries.push({
      type: 10,
      id: 'NODE_SEA_BLOB',
      lang: 1033,
      bin: blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength),
    });
  }

  for (const group of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, iconFile.icons.map((item) => item.data));
  }
  for (const info of infos) {
    const languages = info.getAllLanguagesForStringValues();
    if (!languages.length) throw new Error(`可执行文件版本信息缺少语言资源: ${exePath}`);
    if (parts) {
      info.setFileVersion(...parts, languages[0].lang);
      info.setProductVersion(...parts, languages[0].lang);
    }
    for (const language of languages) {
      info.setStringValues(language, {
        FileDescription: options.description || appName,
        ProductName: appName,
        InternalName: appName,
        OriginalFilename: exeName,
        CompanyName: companyName,
        ...(parts ? { FileVersion: String(options.version), ProductVersion: String(options.version) } : {}),
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(executable);
  const generated = Buffer.from(executable.generate());
  const verifyOptions = {
    name: appName,
    description: options.description || appName,
    exeName,
    ignoreCert,
    requireSeaBlob: Boolean(options.seaBlob),
  };
  assertBranded(generated, expectedHashes, options.version, verifyOptions);

  // Only the staged copy is replaced; failure must never report a good build.
  const tempDir = fs.mkdtempSync(path.join(path.dirname(exePath), '.pmbook-pe-'));
  try {
    const tempExe = path.join(tempDir, exeName);
    fs.writeFileSync(tempExe, generated, { mode: fs.statSync(exePath).mode });
    assertBranded(fs.readFileSync(tempExe), expectedHashes, options.version, verifyOptions);
    fs.renameSync(tempExe, exePath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  return exePath;
}

/** Prepare an independent Windows dev runtime, leaving node_modules untouched. */
function prepareWindowsDevRuntime(projectRoot, cacheRoot = path.join(projectRoot, 'build', 'dev-runtime')) {
  const electronRoot = path.join(projectRoot, 'node_modules', 'electron');
  const electronVersion = JSON.parse(fs.readFileSync(path.join(electronRoot, 'package.json'), 'utf8')).version;
  const productVersion = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version;
  const source = path.join(electronRoot, 'dist');
  const iconPath = path.join(projectRoot, 'public', 'branding', 'app.ico');
  if (!fs.existsSync(path.join(source, 'electron.exe'))) {
    throw new Error('缺少 Windows Electron 运行时，请先执行 pnpm run electron:install。');
  }
  const cacheKey = digest(Buffer.concat([
    fs.readFileSync(iconPath),
    Buffer.from(`\0${productVersion}\0${process.arch}\0${CACHE_REVISION}`),
  ])).slice(0, 16);
  const cache = path.join(cacheRoot, `electron-${electronVersion}-win-${cacheKey}`);
  const executable = path.join(cache, EXE_NAME);
  const marker = path.join(cache, 'pmbook-runtime.json');
  const isReady = () => {
    try {
      const info = JSON.parse(fs.readFileSync(marker, 'utf8'));
      return info.generatedBy === 'pmbook-windows-dev-runtime' && info.cacheKey === cacheKey &&
        info.electronVersion === electronVersion && fs.statSync(executable).isFile();
    } catch {
      return false;
    }
  };
  if (isReady()) return executable;
  fs.mkdirSync(cacheRoot, { recursive: true });
  if (fs.existsSync(cache)) throw new Error(`开发运行包不完整，请检查后删除该缓存目录再重试：${cache}`);

  const temporary = fs.mkdtempSync(path.join(cacheRoot, '.pmbook-win-runtime-'));
  try {
    fs.cpSync(source, temporary, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
    const stagedExe = path.join(temporary, EXE_NAME);
    fs.renameSync(path.join(temporary, 'electron.exe'), stagedExe);
    const wer = path.join(temporary, 'electron_wer.dll');
    if (fs.existsSync(wer)) fs.renameSync(wer, path.join(temporary, 'PM Book_wer.dll'));
    brandWindowsExecutable(stagedExe, { iconPath, version: productVersion });
    fs.writeFileSync(path.join(temporary, 'pmbook-runtime.json'), `${JSON.stringify({
      generatedBy: 'pmbook-windows-dev-runtime', cacheKey, electronVersion, productVersion,
    })}\n`);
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

module.exports = { brandWindowsExecutable, prepareWindowsDevRuntime };
