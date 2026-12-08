import path from 'node:path';

export const DEFAULT_UPDATE_REPO = 'Chaoleme-Studio/PM-Book';
export const LEGACY_UPDATE_REPOS: readonly string[] = ['NOBB2333/PM-Book'];

export interface UpdateAsset {
  name: string;
  platform: 'darwin' | 'win32' | 'linux';
  arch: 'arm64' | 'x64';
  url: string;
  sha256: string;
  size?: number;
}

export interface UpdateManifest {
  schemaVersion: 1;
  version: string;
  tag: string;
  prerelease: boolean;
  publishedAt: string;
  releaseUrl: string;
  releaseNotes?: string;
  assets: UpdateAsset[];
}

export interface UpdateCheckResult {
  ok: boolean;
  hasUpdate: boolean;
  noStableRelease?: boolean;
  currentVersion: string;
  latestVersion: string;
  tag: string;
  prerelease: boolean;
  publishedAt: string;
  releaseUrl: string;
  downloadUrl: string;
  assetName: string;
  sha256: string;
  shaWarning?: string;
  notes: string;
  manifestValidated: boolean;
  error?: string;
}

interface ParsedSemver {
  major: bigint;
  minor: bigint;
  patch: bigint;
  pre: Array<bigint | string>;
  build: string;
}

// Strict SemVer 2.0.0 grammar (forbids leading zeros, empty segments, and invalid build metadata chars)
export const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function normalizeVersion(raw: string): string {
  return String(raw ?? '').trim().replace(/^[vV]/, '');
}

export function stripBuildMetadata(raw: string): string {
  return normalizeVersion(raw).split('+')[0];
}

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = normalizeVersion(raw);
  const m = STRICT_SEMVER_RE.exec(clean);
  if (!m) return null;
  const pre = m[4]
    ? m[4].split('.').map((part) => (/^\d+$/.test(part) ? BigInt(part) : part))
    : [];
  return {
    major: BigInt(m[1]),
    minor: BigInt(m[2]),
    patch: BigInt(m[3]),
    pre,
    build: m[5] || '',
  };
}

/**
 * Strict SemVer 2.0.0 comparison (arbitrary-precision BigInt numeric comparison + ASCII prerelease order;
 * build metadata ignored for precedence). Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = normalizeVersion(a);
    const nb = normalizeVersion(b);
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;

  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.pre.length) return -1;
    if (i >= pb.pre.length) return 1;
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === y) continue;
    const xNum = typeof x === 'bigint';
    const yNum = typeof y === 'bigint';
    if (xNum && yNum) return (x as bigint) < (y as bigint) ? -1 : 1;
    if (xNum) return -1;
    if (yNum) return 1;
    const sx = String(x);
    const sy = String(y);
    return sx < sy ? -1 : sx > sy ? 1 : 0;
  }
  return 0;
}

const SHA256_RE = /^[a-f0-9]{64}$/i;
const ZERO_SHA256_RE = /^0{64}$/;

/**
 * Strictly validates that an external URL targets only the official repository's GitHub Releases pages/downloads.
 * Blocks path-traversal bypasses like `https://github.com/NOBB2333/PM-Book/../../other/repo`.
 */
export function isAllowedReleaseUrl(rawUrl: string, repo = DEFAULT_UPDATE_REPO): boolean {
  try {
    const trimmed = String(rawUrl ?? '').trim();
    if (!trimmed) return false;
    // Reject explicit parent-directory traversal segments before URL normalization
    if (/(?:^|\/)\.\.(?:\/|$)|%2e%2e/i.test(trimmed)) return false;
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.hostname.toLowerCase() !== 'github.com') return false;
    const normalizedPath = path.posix.normalize(decodeURIComponent(u.pathname));
    const allowedRepos = repo === DEFAULT_UPDATE_REPO ? [repo, ...LEGACY_UPDATE_REPOS] : [repo];
    return allowedRepos.some((r) => {
      const expectedPrefix = `/${r}/releases`;
      return (
        normalizedPath === expectedPrefix ||
        normalizedPath === `${expectedPrefix}/` ||
        normalizedPath.startsWith(`${expectedPrefix}/`)
      );
    });
  } catch {
    return false;
  }
}

export function validateUpdateManifest(
  raw: unknown,
  options?: { expectedTag?: string; repo?: string }
): UpdateManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('更新清单格式无效：根节点必须为 JSON 对象。');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error(`不支持的更新清单版本: ${String(obj.schemaVersion)}`);
  }
  const version = typeof obj.version === 'string' ? normalizeVersion(obj.version) : '';
  if (!parseSemver(version)) {
    throw new Error(`更新清单版本号不符合 SemVer 2.0.0: ${String(obj.version)}`);
  }
  const tag = typeof obj.tag === 'string' ? obj.tag.trim() : '';
  if (!tag || !parseSemver(tag)) {
    throw new Error(`更新清单标签无效: ${String(obj.tag)}`);
  }
  // Exact match including build metadata: manifest version and tag must identify the exact same build
  if (normalizeVersion(tag) !== version) {
    throw new Error(`更新清单 tag（${tag}）与 version（${version}）不完全一致。`);
  }
  if (options?.expectedTag && tag !== options.expectedTag) {
    throw new Error(`更新清单 tag（${tag}）与发布标签（${options.expectedTag}）不匹配。`);
  }
  if (typeof obj.prerelease !== 'boolean') {
    throw new Error('更新清单 prerelease 字段必须为布尔值。');
  }
  const allowedRepos =
    options?.repo && options.repo !== DEFAULT_UPDATE_REPO
      ? [options.repo]
      : [DEFAULT_UPDATE_REPO, ...LEGACY_UPDATE_REPOS];
  const releaseUrl = typeof obj.releaseUrl === 'string' ? obj.releaseUrl.trim() : '';
  if (!allowedRepos.some((r) => isAllowedReleaseUrl(releaseUrl, r))) {
    throw new Error('更新清单 releaseUrl 不是合法的官方 GitHub Releases 链接。');
  }
  const releaseUrlPath = path.posix.normalize(decodeURIComponent(new URL(releaseUrl).pathname));
  const repo =
    allowedRepos.find((r) => releaseUrlPath === `/${r}/releases` || releaseUrlPath.startsWith(`/${r}/releases/`)) ||
    allowedRepos[0];
  if (releaseUrlPath !== `/${repo}/releases/tag/${tag}`) {
    throw new Error(`更新清单 releaseUrl（${releaseUrl}）与当前发布标签（${tag}）不匹配。`);
  }
  if (!Array.isArray(obj.assets) || obj.assets.length === 0) {
    throw new Error('更新清单缺少有效的 assets 列表。');
  }

  const assets: UpdateAsset[] = [];
  for (const item of obj.assets) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('更新清单包含非法资产条目。');
    }
    const a = item as Record<string, unknown>;
    const platform = a.platform;
    const arch = a.arch;
    const name = typeof a.name === 'string' ? a.name.trim() : '';
    const url = typeof a.url === 'string' ? a.url.trim() : '';
    const sha256 = typeof a.sha256 === 'string' ? a.sha256.trim().toLowerCase() : '';
    if (!name || !isAllowedReleaseUrl(url, repo)) {
      throw new Error(`更新清单资产「${name || '未知'}」下载链接非法。`);
    }
    const assetPath = path.posix.normalize(decodeURIComponent(new URL(url).pathname));
    if (assetPath !== `/${repo}/releases/download/${tag}/${name}`) {
      throw new Error(`更新清单资产「${name}」下载路径与当前发布标签（${tag}）不匹配。`);
    }
    if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') {
      throw new Error(`更新清单资产「${name}」平台标识无效: ${String(platform)}`);
    }
    if (arch !== 'arm64' && arch !== 'x64') {
      throw new Error(`更新清单资产「${name}」架构标识无效: ${String(arch)}`);
    }
    if (!SHA256_RE.test(sha256) || ZERO_SHA256_RE.test(sha256)) {
      throw new Error(`更新清单资产「${name}」缺少合法非全零 SHA-256 校验值。`);
    }
    assets.push({
      name,
      platform,
      arch,
      url,
      sha256,
      size: typeof a.size === 'number' ? a.size : undefined,
    });
  }

  return {
    schemaVersion: 1,
    version,
    tag,
    prerelease: obj.prerelease,
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : '',
    releaseUrl,
    releaseNotes: typeof obj.releaseNotes === 'string' ? obj.releaseNotes : '',
    assets,
  };
}

export function inferPlatformArchFromAssetName(
  name: string
): { platform: 'darwin' | 'win32' | 'linux'; arch: 'arm64' | 'x64' } | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.sha256') || lower === 'update.json') return null;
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

export function selectPlatformAsset(
  assets: UpdateAsset[],
  platform: string,
  arch: string
): UpdateAsset | null {
  return assets.find((a) => a.platform === platform && a.arch === arch) ?? null;
}

interface GithubReleaseAsset {
  name?: string;
  url?: string;
  browser_download_url?: string;
  size?: number;
}

interface GithubRelease {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  html_url?: string;
  body?: string;
  assets?: GithubReleaseAsset[];
}

const releaseListCache = new Map<string, { etag: string; releases: GithubRelease[] }>();

async function fetchBodyWithTimeout<T>(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  bodyKind: 'json' | 'text'
): Promise<{ ok: boolean; status: number; body?: T; etag?: string; rateLimitRemaining?: string }> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error(`检查更新超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络连接或代理设置。`));
    }, timeoutMs);
  });

  try {
    const work = (async () => {
      const resp = await fetcher(url, { ...init, signal: controller.signal });
      const etag = typeof resp.headers?.get === 'function' ? resp.headers.get('etag') ?? undefined : undefined;
      const rateLimitRemaining =
        typeof resp.headers?.get === 'function' ? resp.headers.get('x-ratelimit-remaining') ?? undefined : undefined;
      if (resp.status === 304) {
        return { ok: true, status: 304, etag, rateLimitRemaining };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status, etag, rateLimitRemaining };
      }
      const body = (bodyKind === 'json' ? await resp.json() : await resp.text()) as T;
      return { ok: true, status: resp.status, body, etag, rateLimitRemaining };
    })();
    return await Promise.race([work, timeoutPromise]);
  } catch (err) {
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      throw new Error(`检查更新超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络连接或代理设置。`, {
        cause: err,
      });
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function extractReleaseTagsFromAtom(atomXml: string, repo = DEFAULT_UPDATE_REPO): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const escapedRepo = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const linkRe = new RegExp(`https://github\\.com/${escapedRepo}/releases/tag/([^"'<>\\s?]+)`, 'gi');
  let m: RegExpExecArray | null = linkRe.exec(atomXml);
  while (m !== null) {
    try {
      const tag = decodeURIComponent(m[1]).trim();
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
    } catch {
      // Ignore malformed URI component in feed entry
    }
    m = linkRe.exec(atomXml);
  }
  return tags;
}

function buildResultFromManifest(
  manifest: UpdateManifest,
  currentVersion: string,
  platform: string,
  arch: string
): UpdateCheckResult {
  const matchedAsset = selectPlatformAsset(manifest.assets, platform, arch);
  const hasUpdate = compareSemver(manifest.version, currentVersion) > 0;
  return {
    ok: true,
    hasUpdate,
    noStableRelease: false,
    currentVersion,
    latestVersion: manifest.version,
    tag: manifest.tag,
    prerelease: Boolean(manifest.prerelease || (parseSemver(manifest.version)?.pre.length ?? 0) > 0),
    publishedAt: manifest.publishedAt || '',
    releaseUrl: manifest.releaseUrl,
    downloadUrl: matchedAsset?.url || manifest.releaseUrl,
    assetName: matchedAsset?.name || '',
    sha256: matchedAsset?.sha256 || '',
    notes: manifest.releaseNotes || '',
    manifestValidated: true,
  };
}

async function tryDirectPublicUpdateManifest(params: {
  fetcher: typeof fetch;
  repo: string;
  currentVersion: string;
  includePrerelease: boolean;
  platform: string;
  arch: string;
  timeoutMs: number;
  baseEmpty: UpdateCheckResult;
}): Promise<UpdateCheckResult | null> {
  const { fetcher, repo, currentVersion, includePrerelease, platform, arch, timeoutMs, baseEmpty } = params;
  const webHeaders = { 'User-Agent': `PM-Book/${currentVersion}` };

  // 1. Direct stable latest update.json from github.com CDN (zero REST API quota, zero auth)
  if (!includePrerelease) {
    const directLatest = await fetchBodyWithTimeout<unknown>(
      fetcher,
      `https://github.com/${repo}/releases/latest/download/update.json`,
      { headers: webHeaders },
      timeoutMs,
      'json'
    );
    if (directLatest.ok && directLatest.body && typeof directLatest.body === 'object' && !Array.isArray(directLatest.body)) {
      const manifest = validateUpdateManifest(directLatest.body, { repo });
      if (!manifest.prerelease && (parseSemver(manifest.version)?.pre.length ?? 0) === 0) {
        return buildResultFromManifest(manifest, currentVersion, platform, arch);
      }
    }
  }

  // 2. Public Atom feed discovery -> direct release update.json download (supports RC/Beta & no-stable-yet repos)
  const atomResp = await fetchBodyWithTimeout<string>(
    fetcher,
    `https://github.com/${repo}/releases.atom`,
    { headers: webHeaders },
    timeoutMs,
    'text'
  );
  if (!atomResp.ok || typeof atomResp.body !== 'string') {
    return null;
  }

  const allTags = extractReleaseTagsFromAtom(atomResp.body, repo).filter((t) => parseSemver(t) !== null);
  const candidates = allTags
    .filter((t) => includePrerelease || (parseSemver(t)?.pre.length ?? 0) === 0)
    .sort((a, b) => compareSemver(b, a));

  if (candidates.length === 0) {
    const hasOnlyPrerelease = allTags.length > 0 && !includePrerelease;
    return {
      ...baseEmpty,
      ok: true,
      hasUpdate: false,
      noStableRelease: hasOnlyPrerelease,
      notes: hasOnlyPrerelease
        ? '当前仓库暂未发布正式版，仅存在预发布（RC/Beta）版本；如需体验可开启「包含预发布版本」后重新检查。'
        : '暂未发现任何已发布版本。',
    };
  }

  for (const tag of candidates.slice(0, 3)) {
    const mResp = await fetchBodyWithTimeout<unknown>(
      fetcher,
      `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/update.json`,
      { headers: webHeaders },
      timeoutMs,
      'json'
    );
    if (!mResp.ok || !mResp.body) continue;
    const manifest = validateUpdateManifest(mResp.body, { expectedTag: tag, repo });
    if (!includePrerelease && manifest.prerelease) continue;
    return buildResultFromManifest(manifest, currentVersion, platform, arch);
  }

  return null;
}

export async function checkForUpdates(options: {
  currentVersion: string;
  includePrerelease?: boolean;
  token?: string;
  timeoutMs?: number;
  platform?: string;
  arch?: string;
  repo?: string;
  fetchFn?: typeof fetch;
}): Promise<UpdateCheckResult> {
  const currentVersion = normalizeVersion(options.currentVersion || '0.0.0');
  const includePrerelease = Boolean(options.includePrerelease);
  let activeToken = String(options.token || '').trim();
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 12000;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const repo = options.repo || DEFAULT_UPDATE_REPO;
  const fetcher = options.fetchFn || fetch;
  const useCache = !options.fetchFn && !activeToken;

  const baseEmpty: UpdateCheckResult = {
    ok: false,
    hasUpdate: false,
    currentVersion,
    latestVersion: currentVersion,
    tag: `v${currentVersion}`,
    prerelease: false,
    publishedAt: '',
    releaseUrl: `https://github.com/${repo}/releases`,
    downloadUrl: '',
    assetName: '',
    sha256: '',
    notes: '',
    manifestValidated: false,
  };

  const buildApiHeaders = (tok: string, etag?: string): Record<string, string> => {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': `PM-Book/${currentVersion}`,
    };
    if (tok) headers.Authorization = `Bearer ${tok}`;
    if (etag) headers['If-None-Match'] = etag;
    return headers;
  };

  try {
    const cachedEntry = useCache ? releaseListCache.get(repo) : undefined;
    let resp = await fetchBodyWithTimeout<GithubRelease[]>(
      fetcher,
      `https://api.github.com/repos/${repo}/releases?per_page=20`,
      { headers: buildApiHeaders(activeToken, cachedEntry?.etag) },
      timeoutMs,
      'json'
    );

    // If an ambient/expired token caused 401/403 on a public repo, immediately retry unauthenticated
    if (!resp.ok && activeToken && (resp.status === 401 || resp.status === 403)) {
      activeToken = '';
      resp = await fetchBodyWithTimeout<GithubRelease[]>(
        fetcher,
        `https://api.github.com/repos/${repo}/releases?per_page=20`,
        { headers: buildApiHeaders('') },
        timeoutMs,
        'json'
      );
    }

    let releases: GithubRelease[] | undefined;
    if (resp.ok && resp.status === 304 && cachedEntry) {
      releases = cachedEntry.releases;
    } else if (resp.ok) {
      releases = resp.body;
      if (useCache && resp.etag && Array.isArray(releases)) {
        releaseListCache.set(repo, { etag: resp.etag, releases });
      }
    } else {
      // Public zero-auth fallback: bypass api.github.com rate limits (HTTP 403/429/5xx) by fetching update.json directly from github.com
      if (!activeToken && (resp.status === 403 || resp.status === 429 || resp.status >= 500)) {
        const directRes = await tryDirectPublicUpdateManifest({
          fetcher,
          repo,
          currentVersion,
          includePrerelease,
          platform,
          arch,
          timeoutMs,
          baseEmpty,
        });
        if (directRes) return directRes;
      }

      if (resp.status === 404 && !activeToken) {
        return {
          ...baseEmpty,
          error: `无法访问公开仓库 ${repo}（HTTP 404），请确认发布仓库已公开且存在 GitHub Releases。`,
        };
      }
      if (resp.status === 403 || resp.status === 429) {
        const isRateLimited = resp.status === 429 || resp.rateLimitRemaining === '0' || !activeToken;
        if (isRateLimited) {
          return {
            ...baseEmpty,
            error: `GitHub 公开接口请求频率已达上限（HTTP ${resp.status}），请稍后再试。`,
          };
        }
      }
      if (resp.status === 401 || resp.status === 403) {
        return {
          ...baseEmpty,
          error: `访问私有仓库认证失败（HTTP ${resp.status}），请检查环境变量 PMBOOK_GITHUB_TOKEN。`,
        };
      }
      return { ...baseEmpty, error: `请求 GitHub Releases 失败（HTTP ${resp.status}）` };
    }

    if (!Array.isArray(releases)) {
      return { ...baseEmpty, error: 'GitHub Releases 返回数据格式异常。' };
    }

    const validReleases = releases.filter(
      (r) => !r.draft && typeof r.tag_name === 'string' && parseSemver(r.tag_name) !== null
    );
    const candidates = validReleases
      .filter((r) => includePrerelease || (!r.prerelease && (parseSemver(r.tag_name!)?.pre.length ?? 0) === 0))
      .sort((a, b) => compareSemver(b.tag_name!, a.tag_name!));

    if (candidates.length === 0) {
      const hasOnlyPrerelease = validReleases.length > 0 && !includePrerelease;
      return {
        ...baseEmpty,
        ok: true,
        hasUpdate: false,
        noStableRelease: hasOnlyPrerelease,
        notes: hasOnlyPrerelease
          ? '当前仓库暂未发布正式版，仅存在预发布（RC/Beta）版本；如需体验可开启「包含预发布版本」后重新检查。'
          : '暂未发现任何已发布版本。',
      };
    }

    const latest = candidates[0];
    const latestTag = latest.tag_name!;
    const latestVersion = normalizeVersion(latestTag);
    const releaseAssets = Array.isArray(latest.assets) ? latest.assets : [];
    const manifestAsset = releaseAssets.find((a) => a.name === 'update.json' && (a.url || a.browser_download_url));

    let manifestValidated = false;
    let matchedAsset: UpdateAsset | null = null;
    let releaseUrl = latest.html_url || `https://github.com/${repo}/releases/tag/${latestTag}`;
    let notes = typeof latest.body === 'string' ? latest.body : '';
    let publishedAt = typeof latest.published_at === 'string' ? latest.published_at : '';

    const fetchReleaseAssetBody = async <T,>(
      asset: GithubReleaseAsset,
      kind: 'json' | 'text'
    ): Promise<{ ok: boolean; status: number; body?: T }> => {
      if (activeToken && asset.url) {
        return fetchBodyWithTimeout<T>(
          fetcher,
          asset.url,
          {
            headers: {
              Accept: 'application/octet-stream',
              Authorization: `Bearer ${activeToken}`,
              'User-Agent': `PM-Book/${currentVersion}`,
            },
          },
          timeoutMs,
          kind
        );
      }
      return fetchBodyWithTimeout<T>(
        fetcher,
        asset.browser_download_url || asset.url || '',
        { headers: { 'User-Agent': `PM-Book/${currentVersion}` } },
        timeoutMs,
        kind
      );
    };

    let shaWarning: string | undefined;
    if (manifestAsset) {
      const mResp = await fetchReleaseAssetBody<unknown>(manifestAsset, 'json');
      if (!mResp.ok) {
        return { ...baseEmpty, error: `读取更新清单 update.json 失败（HTTP ${mResp.status}）` };
      }
      const manifest = validateUpdateManifest(mResp.body, { expectedTag: latestTag, repo });
      if (manifest.version !== latestVersion) {
        return {
          ...baseEmpty,
          error: `更新清单版本号（${manifest.version}）与发布标签（${latestTag}）不完全一致，已拒绝采信。`,
        };
      }
      manifestValidated = true;
      matchedAsset = selectPlatformAsset(manifest.assets, platform, arch);
      releaseUrl = manifest.releaseUrl;
      if (manifest.releaseNotes) notes = manifest.releaseNotes;
      if (manifest.publishedAt) publishedAt = manifest.publishedAt;
    } else {
      const fallbackAssets: UpdateAsset[] = [];
      for (const ra of releaseAssets) {
        if (!ra.name || !ra.browser_download_url) continue;
        const inferred = inferPlatformArchFromAssetName(ra.name);
        if (!inferred) continue;
        fallbackAssets.push({
          name: ra.name,
          platform: inferred.platform,
          arch: inferred.arch,
          url: ra.browser_download_url,
          sha256: '',
          size: ra.size,
        });
      }
      matchedAsset = selectPlatformAsset(fallbackAssets, platform, arch);
      if (matchedAsset) {
        const shaAsset = releaseAssets.find(
          (a) => a.name === `${matchedAsset!.name}.sha256` && (a.url || a.browser_download_url)
        );
        if (shaAsset) {
          try {
            const sResp = await fetchReleaseAssetBody<string>(shaAsset, 'text');
            if (sResp.ok && typeof sResp.body === 'string') {
              const rawText = sResp.body.trim();
              const hashToken = rawText.split(/\s+/)[0] || '';
              if (SHA256_RE.test(hashToken) && !ZERO_SHA256_RE.test(hashToken)) {
                matchedAsset.sha256 = hashToken.toLowerCase();
              } else {
                shaWarning = '未能从旧版 .sha256 资产解析出有效的 SHA-256 哈希，下载安装包后请手动核对。';
              }
            } else {
              shaWarning = `未能获取旧版 .sha256 校验文件（HTTP ${sResp.status}），下载安装包后请手动核对。`;
            }
          } catch (shaErr) {
            const msg = shaErr instanceof Error ? shaErr.message : String(shaErr);
            shaWarning = `获取旧版 .sha256 校验文件失败（${msg}），下载安装包后请手动核对。`;
          }
        } else {
          shaWarning = '该旧版 Release 未附带 .sha256 校验文件，下载安装包后请自行核对来源。';
        }
      }
    }

    const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
    return {
      ok: true,
      hasUpdate,
      noStableRelease: false,
      currentVersion,
      latestVersion,
      tag: latestTag,
      prerelease: Boolean(latest.prerelease || (parseSemver(latestVersion)?.pre.length ?? 0) > 0),
      publishedAt,
      releaseUrl,
      downloadUrl: matchedAsset?.url || releaseUrl,
      assetName: matchedAsset?.name || '',
      sha256: matchedAsset?.sha256 || '',
      ...(shaWarning ? { shaWarning } : {}),
      notes,
      manifestValidated,
    };
  } catch (err) {
    return {
      ...baseEmpty,
      error: err instanceof Error ? err.message : '检查更新时发生网络或解析异常。',
    };
  }
}
