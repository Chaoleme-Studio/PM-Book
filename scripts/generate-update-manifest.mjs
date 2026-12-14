#!/usr/bin/env node
/**
 * Generates a validated `update.json` manifest for PM Book GitHub Releases.
 *
 * Usage:
 *   node scripts/generate-update-manifest.mjs \
 *     --tag v0.1.0 \
 *     --repo Chaoleme-Studio/PM-Book \
 *     --dir build/release \
 *     --out build/release/update.json \
 *     [--notes "Release notes..."] \
 *     [--prerelease]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA256_RE = /^[a-f0-9]{64}$/i;
const ZERO_SHA256_RE = /^0{64}$/;
const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function inferPlatformArch(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.sha256') || lower === 'update.json' || lower.includes('-cli-') || lower.includes('-cli.')) return null;
  if (lower.includes('macos') || lower.includes('darwin')) {
    return { platform: 'darwin', arch: lower.includes('x64') ? 'x64' : 'arm64' };
  }
  if (lower.includes('windows') || lower.includes('win32')) {
    return { platform: 'win32', arch: lower.includes('arm64') ? 'arm64' : 'x64' };
  }
  if (lower.includes('linux')) {
    return { platform: 'linux', arch: lower.includes('arm64') ? 'arm64' : 'x64' };
  }
  return null;
}

export function buildUpdateManifestFromDir({ tag, repo, dir, notes = '', prerelease, publishedAt }) {
  if (!tag || typeof tag !== 'string') throw new Error('Missing --tag (e.g. v0.1.0)');
  if (!repo || typeof repo !== 'string') throw new Error('Missing --repo (e.g. Chaoleme-Studio/PM-Book)');
  const version = tag.trim().replace(/^[vV]/, '');
  if (!STRICT_SEMVER_RE.test(version)) {
    throw new Error(`Invalid SemVer tag: ${tag}`);
  }
  const resolvedDir = path.resolve(dir);
  const files = fs.readdirSync(resolvedDir).sort();
  const shaMap = new Map();

  for (const name of files) {
    if (!name.endsWith('.sha256')) continue;
    const content = fs.readFileSync(path.join(resolvedDir, name), 'utf8').trim();
    const firstToken = content.split(/\s+/)[0] || '';
    if (!SHA256_RE.test(firstToken) || ZERO_SHA256_RE.test(firstToken)) {
      throw new Error(`Invalid SHA-256 checksum in ${name}`);
    }
    const targetName = name.slice(0, -'.sha256'.length);
    shaMap.set(targetName, firstToken.toLowerCase());
  }

  const assets = [];
  for (const [assetName, sha256] of shaMap.entries()) {
    const inferred = inferPlatformArch(assetName);
    if (!inferred) continue;
    const fullPath = path.join(resolvedDir, assetName);
    const size = fs.existsSync(fullPath) ? fs.statSync(fullPath).size : undefined;
    assets.push({
      name: assetName,
      platform: inferred.platform,
      arch: inferred.arch,
      url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(assetName)}`,
      sha256,
      ...(typeof size === 'number' ? { size } : {}),
    });
  }

  if (assets.length === 0) {
    throw new Error(`No platform .sha256 assets found in ${resolvedDir}`);
  }

  return {
    schemaVersion: 1,
    version,
    tag,
    prerelease: prerelease !== undefined ? Boolean(prerelease) : version.includes('-'),
    publishedAt: publishedAt || new Date().toISOString(),
    releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
    releaseNotes: notes,
    assets,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const flags = parseArgs(process.argv.slice(2));
  const parsedPrerelease =
    flags.prerelease === true || flags.prerelease === 'true'
      ? true
      : flags.prerelease === 'false'
        ? false
        : undefined;
  const manifest = buildUpdateManifestFromDir({
    tag: flags.tag,
    repo: flags.repo || 'Chaoleme-Studio/PM-Book',
    dir: flags.dir || 'build/release',
    notes: typeof flags.notes === 'string' ? flags.notes : '',
    prerelease: parsedPrerelease,
    publishedAt: typeof flags['published-at'] === 'string' ? flags['published-at'] : undefined,
  });
  const outPath = path.resolve(flags.out || path.join(flags.dir || 'build/release', 'update.json'));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Generated ${outPath} with ${manifest.assets.length} verified platform asset(s).`);
}
