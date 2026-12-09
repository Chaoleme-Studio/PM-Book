import fs from 'node:fs';
import path from 'node:path';

/** The legacy root path remains preferred when both sources exist. */
export function findIconSourcePath(root) {
  return [path.join(root, 'icon.jpg'), path.join(root, 'public', 'icon.jpg')]
    .find((candidate) => fs.existsSync(candidate));
}

/** Generate assets only when the app icon is missing and a source is available. */
export function shouldGenerateAppIcons(root) {
  return !fs.existsSync(path.join(root, 'public', 'branding', 'app.png')) && Boolean(findIconSourcePath(root));
}
