import fs from 'node:fs';
import path from 'node:path';

/** Locate the project's icon source. */
export function findIconSourcePath(root) {
  const source = path.join(root, 'public', 'icon.jpg');
  return fs.existsSync(source) ? source : undefined;
}

/** Generate assets only when the app icon is missing and a source is available. */
export function shouldGenerateAppIcons(root) {
  return !fs.existsSync(path.join(root, 'public', 'branding', 'app.png')) && Boolean(findIconSourcePath(root));
}
