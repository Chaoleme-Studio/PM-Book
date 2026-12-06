'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function setPlistValue(plist, key, value) {
  let exists = true;
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { stdio: 'ignore' });
  } catch {
    exists = false;
  }
  const command = exists
    ? `Set :${key} ${JSON.stringify(value)}`
    : `Add :${key} string ${JSON.stringify(value)}`;
  execFileSync('/usr/libexec/PlistBuddy', ['-c', command, plist]);
}

/** Rename Electron and its macOS helpers, and give each bundle the app icon. */
function brandMacApp(bundle, { name = 'PM Book', bundleId, iconPath, version }) {
  const contents = path.join(bundle, 'Contents');
  const mainPlist = path.join(contents, 'Info.plist');
  const mainExecutable = path.join(contents, 'MacOS', name);
  fs.renameSync(path.join(contents, 'MacOS', 'Electron'), mainExecutable);

  const values = {
    CFBundleExecutable: name,
    CFBundleName: name,
    CFBundleDisplayName: name,
    CFBundleIdentifier: bundleId,
  };
  if (version) {
    values.CFBundleVersion = version;
    values.CFBundleShortVersionString = version;
  }
  for (const [key, value] of Object.entries(values)) setPlistValue(mainPlist, key, value);
  if (iconPath) fs.copyFileSync(iconPath, path.join(contents, 'Resources', 'electron.icns'));

  const frameworks = path.join(contents, 'Frameworks');
  const helpers = fs.readdirSync(frameworks).filter((entry) => /^Electron Helper(?: \([^/]+\))?\.app$/.test(entry));
  if (!helpers.includes('Electron Helper.app') || !helpers.includes('Electron Helper (Renderer).app')) {
    throw new Error('Electron 运行包缺少必要的 macOS Helper，无法安全设置应用名称。');
  }
  for (const entry of helpers) {
    const oldName = entry.slice(0, -4);
    const suffix = oldName.slice('Electron Helper'.length);
    const newName = `${name} Helper${suffix}`;
    const oldBundle = path.join(frameworks, entry);
    const helperContents = path.join(oldBundle, 'Contents');
    fs.renameSync(path.join(helperContents, 'MacOS', oldName), path.join(helperContents, 'MacOS', newName));

    const kind = suffix.replace(/[^a-zA-Z0-9]+/g, '').toLowerCase();
    const helperPlist = path.join(helperContents, 'Info.plist');
    for (const [key, value] of Object.entries({
      CFBundleExecutable: newName,
      CFBundleName: kind ? newName : name,
      CFBundleDisplayName: newName,
      CFBundleIdentifier: `${bundleId}.helper${kind ? `.${kind}` : ''}`,
    })) setPlistValue(helperPlist, key, value);

    if (iconPath) {
      const resources = path.join(helperContents, 'Resources');
      fs.mkdirSync(resources, { recursive: true });
      fs.copyFileSync(iconPath, path.join(resources, 'app.icns'));
      setPlistValue(helperPlist, 'CFBundleIconFile', 'app.icns');
    }
    fs.renameSync(oldBundle, path.join(frameworks, `${newName}.app`));
  }
  return { executable: mainExecutable, helperCount: helpers.length };
}

module.exports = { brandMacApp };
