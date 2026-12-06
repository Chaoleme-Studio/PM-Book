const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Data, NtExecutable, NtExecutableResource, Resource } = require('resedit');
const { brandWindowsExecutable, prepareWindowsDevRuntime } = require('../scripts/windows-branding.cjs');

const iconPath = path.resolve(__dirname, '../public/branding/app.ico');

function electronFixture() {
  const exe = NtExecutable.createEmpty(false, false);
  const resources = NtExecutableResource.from(exe);
  const oldIcon = Data.IconFile.from(fs.readFileSync(iconPath)).icons[0].data;
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, 1033, [oldIcon]);
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, 1041, [oldIcon]);
  Resource.VersionInfo.create(1033, {}, [
    { lang: 1033, codepage: 1200, values: { ProductName: 'Electron', FileDescription: 'Electron' } },
    { lang: 1041, codepage: 1200, values: { ProductName: 'Electron', FileDescription: 'Electron' } },
  ]).outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  return Buffer.from(exe.generate());
}

function readPE(executable) {
  const exe = NtExecutable.from(fs.readFileSync(executable));
  return NtExecutableResource.from(exe).entries;
}

test('Windows EXE receives app names, version and all icon sizes in every language', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-win-brand-'));
  try {
    const executable = path.join(dir, 'PM Book.exe');
    fs.writeFileSync(executable, electronFixture());
    assert.equal(brandWindowsExecutable(executable, { iconPath, version: '0.1.2-rc.1' }), executable);
    const entries = readPE(executable);
    const groups = Resource.IconGroupEntry.fromEntries(entries);
    assert.equal(groups.length, 2);
    for (const group of groups) assert.equal(group.getIconItemsFromEntries(entries).length, 7);
    for (const info of Resource.VersionInfo.fromEntries(entries)) {
      for (const language of info.getAllLanguagesForStringValues()) {
        const values = info.getStringValues(language);
        assert.equal(values.ProductName, 'PM Book');
        assert.equal(values.FileDescription, 'PM Book');
        assert.equal(values.OriginalFilename, 'PM Book.exe');
        assert.equal(values.ProductVersion, '0.1.2-rc.1');
      }
    }
    const beforeInvalidInput = fs.readFileSync(executable);
    assert.throws(() => brandWindowsExecutable(executable, { iconPath, version: 'not-a-version' }));
    assert.deepEqual(fs.readFileSync(executable), beforeInvalidInput);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows development runtime is copied and cached without changing installed Electron', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-win-dev-'));
  try {
    const electronRoot = path.join(root, 'node_modules', 'electron');
    const runtime = path.join(electronRoot, 'dist');
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(path.join(root, 'public', 'branding'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.2' }));
    fs.writeFileSync(path.join(electronRoot, 'package.json'), JSON.stringify({ version: '45.6.1' }));
    const original = electronFixture();
    fs.writeFileSync(path.join(runtime, 'electron.exe'), original);
    fs.writeFileSync(path.join(runtime, 'electron_wer.dll'), 'fixture');
    fs.copyFileSync(iconPath, path.join(root, 'public', 'branding', 'app.ico'));
    const branded = prepareWindowsDevRuntime(root);
    assert.equal(path.basename(branded), 'PM Book.exe');
    assert.deepEqual(fs.readFileSync(path.join(runtime, 'electron.exe')), original);
    assert.ok(fs.existsSync(path.join(path.dirname(branded), 'PM Book_wer.dll')));
    assert.equal(prepareWindowsDevRuntime(root), branded);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.3' }));
    assert.notEqual(prepareWindowsDevRuntime(root), branded);
    assert.deepEqual(fs.readFileSync(path.join(runtime, 'electron.exe')), original);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
