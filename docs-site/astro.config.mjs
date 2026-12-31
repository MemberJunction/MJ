// @ts-check
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { remarkMermaidToHtml } from './scripts/lib/remark-mermaid.mjs';
import { labelFromSlug } from './scripts/lib/site-map.mjs';

/**
 * Deploy-time knobs (set by .github/workflows/docs.yml):
 *   DOCS_BASE  path prefix the site is served under. '/MJ' on github.io today;
 *              unset (root) after the docs.memberjunction.org CNAME flip.
 *   DOCS_SITE  canonical origin for sitemap/OG URLs.
 * All cross-page links in generated content are RELATIVE (see ingest), so the
 * base can change without touching content.
 */
const base = normalizeBase(process.env.DOCS_BASE ?? '/');
const site = process.env.DOCS_SITE ?? 'https://memberjunction.github.io';
const apiHref = base === '/' ? '/api/' : `${base}/api/`;

/**
 * Upgrade guides are era-specific: each sidebar entry appears only when its
 * source doc exists at the CONTENT root this build ingests (the repo the
 * docs-site tooling is overlaid into). lts/5 has no UPGRADE-v6.0.md, so the
 * v5 site gets only "Upgrading to v5" — hardcoding the slugs would break its
 * build on the missing page. Newest first.
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const upgradeItems = [
  { label: 'Upgrading to v6', slug: 'upgrade-v6', src: 'UPGRADE-v6.0.md' },
  { label: 'Upgrading to v5', slug: 'upgrade-v5', src: 'UPGRADE-v5.0.md' },
]
  .filter((doc) => existsSync(path.join(REPO_ROOT, doc.src)))
  .map(({ label, slug }) => ({ label, slug }));

/**
 * The BizApps catalog gets its own top-level entry, but only when ingest wrote
 * the page: it is skipped on documentation sets that predate Open Apps, and
 * Starlight fails the build on a sidebar slug with no page behind it. (Ingest
 * runs before `astro build` loads this file.)
 */
const CONTENT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src/content/docs');
const bizAppsItems = ['guides/bizapps.mdx', 'guides/bizapps.md'].some((file) => existsSync(path.join(CONTENT_DIR, file)))
  ? [{ label: 'BizApps', slug: 'guides/bizapps' }]
  : [];
const cliRefItems = existsSync(path.join(CONTENT_DIR, 'packages/MJCLI/index.md'))
  ? [{ label: 'CLI Reference (mj)', slug: 'packages/mjcli' }]
  : [];
// Starlight automatically prepends `base` (e.g. `/v6`) to root-relative sidebar links.
// Guarded on `guides/CHIEF_OF_STAFF_GUIDE.md` so v5 LTS builds (which overlay docs-site/) omit it.
const cosShowcaseItems = existsSync(path.join(REPO_ROOT, 'guides/CHIEF_OF_STAFF_GUIDE.md'))
  ? [{ label: 'Chief of Staff Showcase ↗', link: '/chief-of-staff/' }]
  : [];
const capabilityItems = [
  { label: 'Docs, Sheets, Slides & Diagrams', slug: 'capabilities/docs-sheets-slides', src: 'guides/DOCS_SLIDES_SHEETS_ARCHITECTURE.md' },
  { label: 'Workflow Studio & Agent Manager', slug: 'capabilities/workflows-and-agent-manager', src: 'guides/WORKFLOWS_FOR_BUSINESS_USERS.md' },
  { label: 'Diagramming Core', slug: 'capabilities/diagram-core', src: 'guides/DIAGRAM_CORE_GUIDE.md' },
  { label: 'Unified Inbox & Connected Accounts', slug: 'capabilities/unified-inbox', src: 'guides/UNIFIED_INBOX_GUIDE.md' },
]
  .filter((doc) => existsSync(path.join(REPO_ROOT, doc.src)))
  .map(({ label, slug }) => ({ label, slug }));

/**
 * Build the Guides sidebar entry so nested guide folders (e.g.
 * `guides/testing-framework/`) appear as cleanly labeled collapsible groups
 * without duplicating entries that Starlight's recursive autogenerate would
 * otherwise emit twice.
 */
function buildGuideSidebar() {
  const guidesRoot = path.join(CONTENT_DIR, 'guides');
  if (!existsSync(guidesRoot)) {
    return { label: 'Guides', collapsed: true, autogenerate: { directory: 'guides', collapsed: true } };
  }
  const entries = readdirSync(guidesRoot, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.'));
  const nestedDirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  if (nestedDirs.length === 0) {
    return { label: 'Guides', collapsed: true, autogenerate: { directory: 'guides', collapsed: true } };
  }
  const nestedGroups = nestedDirs.map((dir) => ({
    label: labelFromSlug(dir),
    collapsed: true,
    autogenerate: { directory: `guides/${dir}`, collapsed: true },
  }));
  const topLevelSlugs = entries
    .filter((entry) => entry.isFile() && /\.(md|mdx)$/i.test(entry.name) && entry.name !== 'bizapps.mdx' && entry.name !== 'bizapps.md')
    .map((entry) => entry.name.replace(/\.(md|mdx)$/i, ''))
    .sort((a, b) => (a === 'index' ? -1 : b === 'index' ? 1 : a.localeCompare(b)))
    .map((stem) => ({
      slug: stem === 'index' ? 'guides' : `guides/${stem}`,
    }));
  return {
    label: 'Guides',
    collapsed: true,
    items: [...nestedGroups, ...topLevelSlugs],
  };
}

export default defineConfig({
  site,
  base,
  markdown: {
    remarkPlugins: [remarkMermaidToHtml],
  },
  integrations: [
    starlight({
      title: 'MemberJunction',
      description: 'The AI-native data platform — unify your data, add intelligence, build AI-native apps on top of it.',
      /*
       * Horizontal lockup (948x132). The previous stacked pair was 200px wide,
       * which renders soft on retina and reads as a tiny mark once the header
       * bar constrains it by height. `light`/`dark` name the THEME the file is
       * shown in, so `light` carries the navy-ink artwork.
       */
      logo: {
        light: './src/assets/MJ_logo_wide.png',
        dark: './src/assets/MJ_logo_wide_dark.png',
        replacesTitle: true,
      },
      /*
       * favicon.svg (Starlight's default path) carries the MJ mark with a
       * prefers-color-scheme swap baked in; these two cover Safari/iOS,
       * which don't take SVG favicons. Hrefs must carry the base prefix
       * themselves — Starlight doesn't rewrite head-entry URLs.
       */
      head: [
        { tag: 'link', attrs: { rel: 'icon', type: 'image/png', sizes: '32x32', href: `${base === '/' ? '' : base}/favicon-32.png` } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', sizes: '180x180', href: `${base === '/' ? '' : base}/apple-touch-icon.png` } },
      ],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/MemberJunction/MJ' }],
      editLink: { baseUrl: 'https://github.com/MemberJunction/MJ/edit/next/docs-site/' },
      lastUpdated: true,
      customCss: ['./src/styles/custom.css'],
      components: {
        Footer: './src/components/Footer.astro',
        // Appends the documented-line version pill next to the logo lockup.
        SiteTitle: './src/components/SiteTitle.astro',
        // Adds the documentation-version switcher next to the theme select
        // on versioned deploys (DOCS_VERSION/DOCS_VERSIONS set by docs.yml).
        ThemeSelect: './src/components/ThemeSelect.astro',
      },
      sidebar: [
        {
          label: 'Start Here',
          items: [
            { label: 'What is MemberJunction?', slug: 'overview' },
            { label: 'Getting Started', slug: 'getting-started' },
            ...upgradeItems,
          ],
        },
        { label: 'Release Notes', collapsed: true, autogenerate: { directory: 'releases', collapsed: true } },
        { label: 'Architecture', slug: 'architecture' },
        { label: 'Building Apps on MJ', slug: 'custom-apps' },
        ...bizAppsItems,
        ...(capabilityItems.length > 0 ? [{ label: 'Platform Capabilities', items: capabilityItems }] : []),
        buildGuideSidebar(),
        {
          label: 'AI & Agents',
          items: [
            { label: 'Overview', slug: 'ai-and-agents' },
            { label: 'Agent Skills', slug: 'ai-and-agents/skills' },
            ...cosShowcaseItems,
          ],
        },
        { label: 'Packages', collapsed: true, autogenerate: { directory: 'packages', collapsed: true } },
        {
          label: 'Reference',
          items: [
            { label: 'Metadata System', slug: 'metadata' },
            ...cliRefItems,
            { label: 'API Reference (TypeDoc)', link: apiHref },
          ],
        },
        { label: 'Ecosystem', slug: 'ecosystem' },
        { label: 'Community', slug: 'community' },
        { label: 'MemberJunction Certified', slug: 'mjcertified' },
        {
          label: 'MJ Central — hosted MJ ↗',
          link: 'https://central.memberjunction.com',
          attrs: { target: '_blank', rel: 'noopener' },
          badge: { text: 'MJC', variant: 'tip' },
        },
      ],
    }),
  ],
});

/**
 * '/MJ/' -> '/MJ'; '' -> '/'; guarantees a leading slash, no trailing slash.
 * @param {string} value
 */
function normalizeBase(value) {
  const trimmed = `/${value}`.replace(/^\/+/, '/').replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}
