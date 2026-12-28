/**
 * Pure slug + URL math for the docs site. No I/O in this module.
 *
 * The site uses Astro's default "directory" build format, so every page URL
 * ends with a trailing slash. All cross-page links are emitted RELATIVE so the
 * site works unchanged under any deploy base path (/MJ/ on github.io today,
 * / after the docs.memberjunction.org CNAME flip).
 */
import path from 'node:path';

const GUIDE_SUFFIXES = [/_GUIDE$/i, /_BEST_PRACTICES$/i];

/** 'CACHING_AND_PUBSUB_GUIDE.md' -> 'caching-and-pubsub' */
export function guideSlug(filename) {
  let stem = filename.replace(/\.md$/i, '');
  for (const suffix of GUIDE_SUFFIXES) {
    if (stem.replace(suffix, '') !== '') stem = stem.replace(suffix, '');
  }
  return stem.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const ACRONYMS = new Map(
  ['ai', 'api', 'ui', 'ux', 'uuid', 'rag', 'sql', 'db', 'mj', 'esm', 'mcp', 'a2a'].map((a) => [a, a.toUpperCase()])
);

/** 'caching-and-pubsub' -> 'Caching And Pubsub' (sidebar fallback label) */
export function labelFromSlug(slug) {
  const last = slug.split('/').at(-1);
  return last
    .split('-')
    .map((w) => ACRONYMS.get(w) ?? w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** 'packages/AI/Providers/OpenAI' -> 'packages/ai/providers/openai' */
export function packageSlug(dirRelPath) {
  return dirRelPath.split('/').map((seg) => seg.toLowerCase()).join('/');
}

/** 'v5.51.0.md' -> 'v5-51-0' */
export function releaseSlug(filename) {
  return filename.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Sort key for release filenames: higher versions sort FIRST (newest-first).
 * 'v5.51.0.md' -> [5, 51, 0]; unparseable names sort last (and should be
 * warned about by the caller).
 */
export function releaseVersion(filename) {
  const match = filename.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareReleasesDesc(a, b) {
  const va = releaseVersion(a);
  const vb = releaseVersion(b);
  if (va === null && vb === null) return a.localeCompare(b);
  if (va === null) return 1;
  if (vb === null) return -1;
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return vb[i] - va[i];
  }
  return 0;
}

/**
 * Relative URL from one site slug to another (both without leading/trailing
 * slashes). Returns a path ending in '/', or '#anchor'-only for self-links.
 */
export function relativeSiteLink(fromSlug, toSlug, anchor = '') {
  const hash = anchor ? `#${anchor}` : '';
  if (fromSlug === toSlug) return hash || './';
  const fromDir = fromSlug ? `/${fromSlug}/` : '/';
  const toDir = `/${toSlug}/`;
  const rel = path.posix.relative(fromDir, toDir);
  return `${rel}/${hash}`;
}

/**
 * Relative URL from a rendered site page slug (directory format, trailing slash)
 * to a static file served directly from `public/` (no trailing slash).
 * Example: ('guides/caching-and-pubsub', 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html')
 *          -> '../MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'
 */
export function relativeStaticLink(fromSlug, toPublicPath, anchor = '') {
  const hash = anchor ? `#${anchor}` : '';
  const fromDir = fromSlug ? `/${fromSlug}/` : '/';
  const toFile = `/${toPublicPath.replace(/^\/+/, '')}`;
  return `${path.posix.relative(fromDir, toFile)}${hash}`;
}

/**
 * Relative path from an ingested content markdown file (e.g.
 * 'guides/testing-framework/workbench-and-ui.md') to a co-located asset copied
 * under `src/content/docs/` (e.g. 'guides/testing-framework/assets/x.png').
 * Astro resolves markdown image paths relative to the `.md` file directory.
 */
export function relativeContentAssetLink(fromOutPath, toAssetPath) {
  const fromDir = path.posix.dirname(fromOutPath);
  return path.posix.relative(fromDir, toAssetPath);
}

/** Split 'a/b.md#section' into { file: 'a/b.md', anchor: 'section' } */
export function splitAnchor(url) {
  const idx = url.indexOf('#');
  if (idx === -1) return { file: url, anchor: '' };
  return { file: url.slice(0, idx), anchor: url.slice(idx + 1) };
}

/**
 * Resolve a link target found in `srcRepoPath` (a repo-relative file path)
 * to a repo-relative path. Returns null if the target escapes the repo.
 */
export function resolveRepoPath(srcRepoPath, target) {
  const decoded = safeDecode(target);
  const base = decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(path.posix.dirname(srcRepoPath), decoded);
  const normalized = path.posix.normalize(base);
  if (normalized === '..' || normalized.startsWith('../')) return null;
  return normalized.replace(/\/+$/, '');
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
