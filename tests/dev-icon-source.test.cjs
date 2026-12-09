const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('development icon generation finds the current and legacy source without overwriting existing assets', async () => {
  const { findIconSourcePath, shouldGenerateAppIcons } = await import('../scripts/icon-paths.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-icon-paths-'));
  const publicDir = path.join(root, 'public');
  const brandingDir = path.join(publicDir, 'branding');
  const currentSource = path.join(publicDir, 'icon.jpg');
  const legacySource = path.join(root, 'icon.jpg');
  const appIcon = path.join(brandingDir, 'app.png');
  try {
    fs.mkdirSync(brandingDir, { recursive: true });
    assert.equal(findIconSourcePath(root), undefined);
    assert.equal(shouldGenerateAppIcons(root), false);

    fs.writeFileSync(currentSource, 'source image fixture');
    assert.equal(findIconSourcePath(root), currentSource);
    assert.equal(shouldGenerateAppIcons(root), true, 'the current public source triggers generation');

    fs.writeFileSync(appIcon, 'existing icon fixture');
    assert.equal(shouldGenerateAppIcons(root), false, 'existing generated icons remain untouched');
    fs.unlinkSync(appIcon);
    fs.unlinkSync(currentSource);
    fs.writeFileSync(legacySource, 'legacy fixture');
    assert.equal(findIconSourcePath(root), legacySource);
    assert.equal(shouldGenerateAppIcons(root), true, 'legacy projects remain supported');

    fs.writeFileSync(currentSource, 'new fixture');
    assert.equal(findIconSourcePath(root), legacySource, 'preserve legacy source preference when both exist');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
