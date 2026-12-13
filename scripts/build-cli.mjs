#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.resolve(process.env.PMBOOK_CLI_DIST_DIR || path.join(root, 'build', 'dist-cli'));
const entry = path.join(root, 'scripts', 'pmbook-cli.mjs');
const outputFile = path.join(outDir, 'pmbook-cli.cjs');

await build({
  configFile: false,
  logLevel: 'warn',
  resolve: {
    alias: {
      '@core': path.join(root, 'packages', 'core', 'src'),
    },
  },
  ssr: {
    noExternal: true,
    target: 'node',
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    ssr: entry,
    rolldownOptions: {
      external: [/^node:/],
      output: {
        format: 'cjs',
        entryFileNames: 'pmbook-cli.cjs',
        codeSplitting: false,
      },
    },
  },
});

const built = fs.readFileSync(outputFile, 'utf8');
if (!built.startsWith('#!/usr/bin/env node')) {
  fs.writeFileSync(outputFile, `#!/usr/bin/env node\n${built}`, 'utf8');
}
console.log(`PM Book CLI 纯 JS 编译产物: ${outputFile}`);
