/**
 * Discovery and static-copy helpers for nested guide folders (`guides/<topic>/`)
 * and standalone HTML guides (`guides/**\/*.html`).
 *
 * Excluded from nested markdown guide discovery:
 *   - `guides/complete`  (archived/internal drafts)
 *   - `guides/images`    (shared image assets for flat guides)
 *   - `guides/assets`    (shared media assets for flat guides)
 *
 * Excluded from static HTML guide publishing:
 *   - `guides/complete`
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { guideSlug, labelFromSlug } from './site-map.mjs';

export const EXCLUDED_GUIDE_DIRS = new Set(['complete', 'images', 'assets']);
export const EXCLUDED_HTML_DIRS = new Set(['complete']);
const EXCLUDED_ASSET_FILES = new Set(['.gitkeep', '.DS_Store', 'README.md']);

/**
 * Discover nested guide folders under `guidesDir` (`guides/<topic>/README.md` ->
 * `guides/<topic>/index.md`, plus sibling `*.md` sub-pages).
 *
 * @param {string} guidesDir Absolute path to `<repo>/guides`
 * @param {{ internalGuides?: Set<string> }} [options]
 */
export function discoverNestedGuideEntries(guidesDir, { internalGuides = new Set() } = {}) {
  if (!existsSync(guidesDir)) return [];
  const entries = [];
  const children = readdirSync(guidesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

  for (const child of children) {
    if (!child.isDirectory() || child.name.startsWith('.') || EXCLUDED_GUIDE_DIRS.has(child.name)) continue;
    const topicSlug = guideSlug(child.name);
    walkTopicDir(path.join(guidesDir, child.name), child.name, topicSlug, internalGuides, entries);
  }
  return entries;
}

function walkTopicDir(absDir, relFromGuides, slugPrefix, internalGuides, entries) {
  const items = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (item.name.startsWith('.')) continue;
    const absItem = path.join(absDir, item.name);
    const relItem = `${relFromGuides}/${item.name}`;

    if (item.isDirectory()) {
      // Asset folders live alongside markdown but are copied statically, never rendered as pages.
      if (item.name === 'assets' || item.name === 'images') continue;
      walkTopicDir(absItem, relItem, `${slugPrefix}/${guideSlug(item.name)}`, internalGuides, entries);
      continue;
    }

    if (!item.isFile() || !item.name.endsWith('.md')) continue;
    if (internalGuides.has(relItem) || internalGuides.has(item.name)) continue;

    const src = `guides/${relItem}`;
    if (item.name === 'README.md') {
      entries.push({
        src,
        slug: `guides/${slugPrefix}`,
        out: `guides/${slugPrefix}/index.md`,
        fallbackTitle: labelFromSlug(slugPrefix),
        sidebarLabel: 'Overview',
        sidebarOrder: 0,
        topic: slugPrefix.split('/')[0],
      });
    } else {
      const pageSlug = `${slugPrefix}/${guideSlug(item.name)}`;
      entries.push({
        src,
        slug: `guides/${pageSlug}`,
        out: `guides/${pageSlug}.md`,
        fallbackTitle: labelFromSlug(pageSlug),
        sidebarLabel: labelFromSlug(pageSlug),
        topic: slugPrefix.split('/')[0],
      });
    }
  }
}

/**
 * Discover static asset files inside nested guide `assets/` folders
 * (`guides/<topic>/assets/**`), excluding placeholder files.
 *
 * Returns `{ src, publicPath }` pairs preserving relative paths under `guides/`.
 *
 * @param {string} guidesDir Absolute path to `<repo>/guides`
 */
export function discoverNestedGuideAssets(guidesDir) {
  if (!existsSync(guidesDir)) return [];
  const assets = [];
  const children = readdirSync(guidesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

  for (const child of children) {
    if (!child.isDirectory() || child.name.startsWith('.') || EXCLUDED_GUIDE_DIRS.has(child.name)) continue;
    const assetsDir = path.join(guidesDir, child.name, 'assets');
    if (!existsSync(assetsDir)) continue;
    walkStaticFiles(assetsDir, `guides/${child.name}/assets`, assets, {
      skipFiles: EXCLUDED_ASSET_FILES,
      accept: () => true,
    });
  }
  return assets;
}

/**
 * Discover standalone HTML guides under `guides/**\/*.html` (excluding `guides/complete`).
 *
 * Returns `{ src, publicPath }` pairs preserving relative paths under `guides/`.
 *
 * @param {string} guidesDir Absolute path to `<repo>/guides`
 */
export function discoverStaticHtmlGuides(guidesDir) {
  if (!existsSync(guidesDir)) return [];
  const files = [];
  walkStaticFiles(guidesDir, 'guides', files, {
    skipTopDirs: EXCLUDED_HTML_DIRS,
    accept: (name) => /\.html?$/i.test(name),
  });
  return files;
}

function walkStaticFiles(absDir, relRepoPath, out, { skipTopDirs = new Set(), skipFiles = new Set(), accept }, isTop = true) {
  const items = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (item.name.startsWith('.')) continue;
    const absItem = path.join(absDir, item.name);
    const relItem = `${relRepoPath}/${item.name}`;

    if (item.isDirectory()) {
      if (isTop && skipTopDirs.has(item.name)) continue;
      walkStaticFiles(absItem, relItem, out, { skipTopDirs, skipFiles, accept }, false);
      continue;
    }

    if (!item.isFile() || skipFiles.has(item.name) || !accept(item.name)) continue;
    out.push({ src: relItem, publicPath: relItem });
  }
}

/**
 * Copy discovered `{ src, publicPath }` files from `repoRoot` into `publicRoot`.
 *
 * @param {string} repoRoot
 * @param {string} publicRoot
 * @param {Array<{ src: string, publicPath: string }>} files
 * @returns {number} Number of files copied
 */
export function copyStaticGuideFiles(repoRoot, publicRoot, files) {
  let count = 0;
  for (const file of files) {
    const dest = path.join(publicRoot, file.publicPath);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(repoRoot, file.src), dest);
    count++;
  }
  return count;
}
