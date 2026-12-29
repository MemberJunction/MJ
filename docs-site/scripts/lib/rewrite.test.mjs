import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transformRepoMarkdown, buildFrontmatter, extractDescription } from './markdown.mjs';
import { rewriteHtmlValue, rewriteLinkTarget, rewriteImageTarget } from './rewrite.mjs';
import { compareReleasesDesc, guideSlug, labelFromSlug, packageSlug, relativeSiteLink, relativeStaticLink, releaseSlug, releaseVersion, resolveRepoPath } from './site-map.mjs';
import { copyStaticGuideFiles, discoverNestedGuideAssets, discoverNestedGuideEntries, discoverStaticHtmlGuides } from './guides.mjs';

const SHA = 'abc1234';

function makeCtx(overrides = {}) {
  const warnings = [];
  return {
    srcRepoPath: 'guides/CACHING_AND_PUBSUB_GUIDE.md',
    currentSlug: 'guides/caching-and-pubsub',
    siteMap: new Map([
      ['guides/CACHING_AND_PUBSUB_GUIDE.md', 'guides/caching-and-pubsub'],
      ['guides/DASHBOARD_BEST_PRACTICES.md', 'guides/dashboard'],
      ['guides/README.md', 'guides'],
      ['packages/MJCore/README.md', 'packages/mjcore'],
      ['README.md', 'overview'],
    ]),
    sha: SHA,
    fileKind: (p) =>
      ({
        'packages/Angular/CLAUDE.md': 'file',
        'packages/MJCore/src/generic/baseEngine.ts': 'file',
        'packages/Angular': 'dir',
        'MJ_logo.webp': 'file',
        'MJ_logo_dark.png': 'file',
      })[p] ?? null,
    warn: (msg) => warnings.push(msg),
    warnings,
    ...overrides,
  };
}

test('slug derivation strips _GUIDE and kebab-cases', () => {
  assert.equal(guideSlug('CACHING_AND_PUBSUB_GUIDE.md'), 'caching-and-pubsub');
  assert.equal(guideSlug('DASHBOARD_BEST_PRACTICES.md'), 'dashboard');
  assert.equal(guideSlug('THEMING.md'), 'theming');
  assert.equal(guideSlug('UPGRADE-v5.0.md'), 'upgrade-v5-0');
});

test('package slug lowercases each segment', () => {
  assert.equal(packageSlug('packages/AI/Providers/OpenAI'), 'packages/ai/providers/openai');
});

test('release slug and version parsing', () => {
  assert.equal(releaseSlug('v5.51.0.md'), 'v5-51-0');
  assert.deepEqual(releaseVersion('v5.51.0.md'), [5, 51, 0]);
  assert.equal(releaseVersion('notes.md'), null);
});

test('releases sort newest-first with numeric (not lexical) comparison', () => {
  const files = ['v5.9.0.md', 'v5.51.0.md', 'v6.0.0.md', 'v5.51.1.md', 'weird.md'];
  assert.deepEqual(files.sort(compareReleasesDesc), ['v6.0.0.md', 'v5.51.1.md', 'v5.51.0.md', 'v5.9.0.md', 'weird.md']);
});

test('label from slug title-cases the last segment', () => {
  assert.equal(labelFromSlug('guides/caching-and-pubsub'), 'Caching And Pubsub');
});

test('relative site links are base-agnostic and slash-terminated', () => {
  assert.equal(relativeSiteLink('guides/caching-and-pubsub', 'guides/dashboard'), '../dashboard/');
  assert.equal(relativeSiteLink('guides/caching-and-pubsub', 'guides'), '../');
  assert.equal(relativeSiteLink('overview', 'packages/mjcore'), '../packages/mjcore/');
  assert.equal(relativeSiteLink('guides/a', 'guides/a', 'anchor'), '#anchor');
  assert.equal(relativeSiteLink('guides/a', 'guides/a'), './');
});

test('resolveRepoPath handles ./, ../, root-relative, and repo escapes', () => {
  assert.equal(resolveRepoPath('guides/A.md', './B.md'), 'guides/B.md');
  assert.equal(resolveRepoPath('guides/A.md', '../packages/X/README.md'), 'packages/X/README.md');
  assert.equal(resolveRepoPath('guides/A.md', '/README.md'), 'README.md');
  assert.equal(resolveRepoPath('README.md', '../outside.md'), null);
});

test('sibling rendered file becomes a relative site link with anchor preserved', () => {
  const ctx = makeCtx();
  assert.equal(rewriteLinkTarget('./DASHBOARD_BEST_PRACTICES.md#page-chrome', ctx), '../dashboard/#page-chrome');
  assert.equal(ctx.warnings.length, 0);
});

test('unrendered repo file becomes SHA-pinned GitHub blob URL', () => {
  const ctx = makeCtx();
  assert.equal(
    rewriteLinkTarget('../packages/Angular/CLAUDE.md', ctx),
    `https://github.com/MemberJunction/MJ/blob/${SHA}/packages/Angular/CLAUDE.md`
  );
});

test('directory target becomes SHA-pinned GitHub tree URL', () => {
  const ctx = makeCtx();
  assert.equal(
    rewriteLinkTarget('../packages/Angular/', ctx),
    `https://github.com/MemberJunction/MJ/tree/${SHA}/packages/Angular`
  );
});

test('absolute, mailto, and pure-anchor links pass through untouched', () => {
  const ctx = makeCtx();
  for (const url of ['https://example.com/x.md', 'mailto:hi@example.com', '#local-heading', '//cdn.example.com/a']) {
    assert.equal(rewriteLinkTarget(url, ctx), url);
  }
  assert.equal(ctx.warnings.length, 0);
});

test('missing target is left unchanged and warned', () => {
  const ctx = makeCtx();
  assert.equal(rewriteLinkTarget('./DOES_NOT_EXIST.md', ctx), './DOES_NOT_EXIST.md');
  assert.equal(ctx.warnings.length, 1);
  assert.match(ctx.warnings[0], /not found/);
});

test('relative image becomes SHA-pinned raw URL', () => {
  const ctx = makeCtx({ srcRepoPath: 'README.md', currentSlug: 'overview' });
  assert.equal(
    rewriteImageTarget('./MJ_logo.webp', ctx),
    `https://raw.githubusercontent.com/MemberJunction/MJ/${SHA}/MJ_logo.webp`
  );
});

test('raw HTML blocks get src/srcset/href rewritten (the README <picture> case)', () => {
  const ctx = makeCtx({ srcRepoPath: 'README.md', currentSlug: 'overview' });
  const html = '<picture><source srcset="./MJ_logo_dark.png"><img src="./MJ_logo.webp" width="400"></picture>';
  const out = rewriteHtmlValue(html, ctx);
  assert.match(out, new RegExp(`srcset="https://raw\\.githubusercontent\\.com/MemberJunction/MJ/${SHA}/MJ_logo_dark\\.png"`));
  assert.match(out, new RegExp(`src="https://raw\\.githubusercontent\\.com/MemberJunction/MJ/${SHA}/MJ_logo\\.webp"`));
  const link = rewriteHtmlValue('<a href="./guides/CACHING_AND_PUBSUB_GUIDE.md">x</a>', ctx);
  assert.equal(link, '<a href="../guides/caching-and-pubsub/">x</a>');
});

test('transformRepoMarkdown extracts title, keeps GFM tables, rewrites links', () => {
  const ctx = makeCtx();
  const source = [
    '# The Caching Guide',
    '',
    'Intro paragraph about caching.',
    '',
    '| A | B |',
    '|---|---|',
    '| 1 | [dash](./DASHBOARD_BEST_PRACTICES.md) |',
    '',
    '```mermaid',
    'graph TD; A-->B',
    '```',
  ].join('\n');
  const { title, description, body } = transformRepoMarkdown(source, ctx);
  assert.equal(title, 'The Caching Guide');
  assert.equal(description, 'Intro paragraph about caching.');
  assert.doesNotMatch(body, /# The Caching Guide/);
  assert.match(body, /\| *A *\| *B *\|/);
  assert.match(body, /\(\.\.\/dashboard\/\)/);
  assert.match(body, /```mermaid/);
});

test('frontmatter escapes special characters safely', () => {
  const fm = buildFrontmatter({ title: 'A "quoted": title', sidebarLabel: 'X', sidebarOrder: 0 });
  assert.match(fm, /title: "A \\"quoted\\": title"/);
  assert.match(fm, /label: "X"/);
  assert.match(fm, /order: 0/);
});

test('description truncates long first paragraphs', () => {
  const tree = {
    children: [{ type: 'paragraph', children: [{ type: 'text', value: 'word '.repeat(100) }] }],
  };
  const description = extractDescription(tree);
  assert.ok(description.length <= 200);
  assert.match(description, /…$/);
});

// Release notes put their summary under `## TL;DR`; their first paragraph is the
// standing-context line, which is identical on every release page (see releases/README.md).
test('description prefers TL;DR bullets over the first paragraph', () => {
  const source = [
    '# Identity Claims and hardened networking',
    '',
    '## TL;DR',
    '- Guest users can now claim their records.',
    '- PostgreSQL deployments unblocked.',
    '',
    'Edge builds are prereleases. They publish under the `edge` dist-tag.',
    '',
    '## Bug Fixes',
    '- Something was fixed.',
  ].join('\n');
  const { description } = transformRepoMarkdown(source, makeCtx({ srcRepoPath: 'releases/v6.1.0-edge.4.md' }));
  assert.equal(description, 'Guest users can now claim their records. PostgreSQL deployments unblocked.');
  assert.doesNotMatch(description, /Edge builds are prereleases/);
  // Bullets must not be concatenated without a separator.
  assert.doesNotMatch(description, /records\.PostgreSQL/);
});

test('description reads a TL;DR written as a paragraph', () => {
  const source = ['# A release', '', '## TL;DR', '', 'One paragraph summary.', '', '## Bug Fixes', '- x'].join('\n');
  const { description } = transformRepoMarkdown(source, makeCtx({ srcRepoPath: 'releases/v5.52.0.md' }));
  assert.equal(description, 'One paragraph summary.');
});

test('description falls back to the first paragraph without a TL;DR', () => {
  // The 12 release files written before the TL;DR was required must keep working.
  const source = ['# An older release', '', 'The fifth Edge build of the 6.1 line.', '', '## Bug Fixes', '- x'].join('\n');
  const { description } = transformRepoMarkdown(source, makeCtx({ srcRepoPath: 'releases/v6.1.0-edge.4.md' }));
  assert.equal(description, 'The fifth Edge build of the 6.1 line.');
});

test('description falls back when a TL;DR heading has no content', () => {
  const source = ['# A release', '', '## TL;DR', '', '## Bug Fixes', '', 'Fallback paragraph.'].join('\n');
  const { description } = transformRepoMarkdown(source, makeCtx({ srcRepoPath: 'releases/v5.52.0.md' }));
  assert.equal(description, 'Fallback paragraph.');
});

test('relativeStaticLink produces base-agnostic paths without trailing slashes', () => {
  assert.equal(
    relativeStaticLink('guides/testing-framework', 'guides/testing-framework/assets/overview.png'),
    'assets/overview.png'
  );
  assert.equal(
    relativeStaticLink('guides/testing-framework/workbench-and-ui', 'guides/testing-framework/assets/overview.png'),
    '../assets/overview.png'
  );
  assert.equal(
    relativeStaticLink('guides', 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'),
    'MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'
  );
  assert.equal(
    relativeStaticLink('guides/caching-and-pubsub', 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html', 'sec-2'),
    '../MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html#sec-2'
  );
  assert.equal(
    relativeStaticLink('overview', 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'),
    '../guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'
  );
});

test('nested guide README.md -> index.md and sibling links rewrite cleanly', () => {
  const ctx = makeCtx({
    srcRepoPath: 'guides/testing-framework/README.md',
    currentSlug: 'guides/testing-framework',
    siteMap: new Map([
      ['guides/README.md', 'guides'],
      ['guides/testing-framework/README.md', 'guides/testing-framework'],
      ['guides/testing-framework/workbench-and-ui.md', 'guides/testing-framework/workbench-and-ui'],
      ['guides/testing-framework/agent-evals-and-mj-bench.md', 'guides/testing-framework/agent-evals-and-mj-bench'],
    ]),
  });
  assert.equal(rewriteLinkTarget('./workbench-and-ui.md', ctx), 'workbench-and-ui/');
  assert.equal(rewriteLinkTarget('agent-evals-and-mj-bench.md#mj-bench', ctx), 'agent-evals-and-mj-bench/#mj-bench');
  assert.equal(rewriteLinkTarget('../README.md', ctx), '../');

  const subCtx = {
    ...ctx,
    srcRepoPath: 'guides/testing-framework/workbench-and-ui.md',
    currentSlug: 'guides/testing-framework/workbench-and-ui',
  };
  assert.equal(rewriteLinkTarget('./README.md', subCtx), '../');
  assert.equal(rewriteLinkTarget('./agent-evals-and-mj-bench.md', subCtx), '../agent-evals-and-mj-bench/');
  assert.equal(ctx.warnings.length, 0);
});

test('nested guide relative assets/*.png images rewrite to copied public static paths', () => {
  const staticAssets = new Map([
    ['guides/testing-framework/assets/workbench-overview.png', 'guides/testing-framework/assets/workbench-overview.png'],
  ]);
  const hubCtx = makeCtx({
    srcRepoPath: 'guides/testing-framework/README.md',
    currentSlug: 'guides/testing-framework',
    staticAssets,
  });
  assert.equal(rewriteImageTarget('assets/workbench-overview.png', hubCtx), 'assets/workbench-overview.png');

  const subCtx = makeCtx({
    srcRepoPath: 'guides/testing-framework/workbench-and-ui.md',
    currentSlug: 'guides/testing-framework/workbench-and-ui',
    staticAssets,
  });
  assert.equal(rewriteImageTarget('./assets/workbench-overview.png', subCtx), '../assets/workbench-overview.png');

  // With currentOut set (ingest mode for Astro content-collection assets), paths are relative to the .md file.
  const astroSubCtx = makeCtx({
    srcRepoPath: 'guides/testing-framework/workbench-and-ui.md',
    currentSlug: 'guides/testing-framework/workbench-and-ui',
    currentOut: 'guides/testing-framework/workbench-and-ui.md',
    staticAssets,
  });
  assert.equal(rewriteImageTarget('assets/workbench-overview.png', astroSubCtx), 'assets/workbench-overview.png');
  assert.equal(hubCtx.warnings.length, 0);
  assert.equal(subCtx.warnings.length, 0);
  assert.equal(astroSubCtx.warnings.length, 0);
});

test('missing local images become pending placeholders when fallbackMissingImages is enabled', () => {
  const ctx = makeCtx({
    srcRepoPath: 'guides/testing-framework/workbench-and-ui.md',
    currentSlug: 'guides/testing-framework/workbench-and-ui',
    currentOut: 'guides/testing-framework/workbench-and-ui.md',
    fallbackMissingImages: true,
  });
  const { body } = transformRepoMarkdown('![Workbench Overview](assets/workbench-overview.png)', ctx);
  assert.match(body, /Screenshot pending: Workbench Overview \(`assets\/workbench-overview\.png`\)/);
  assert.doesNotMatch(body, /!\[/);
  assert.equal(ctx.warnings.length, 1);
});

test('static HTML guide links rewrite without trailing slashes and preserve anchors', () => {
  const staticFiles = new Map([
    ['guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html', 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'],
    ['guides/interactive/demo.html', 'guides/interactive/demo.html'],
  ]);
  const guidesCtx = makeCtx({
    srcRepoPath: 'guides/README.md',
    currentSlug: 'guides',
    staticFiles,
  });
  assert.equal(
    rewriteLinkTarget('./MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html', guidesCtx),
    'MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'
  );
  assert.equal(
    rewriteLinkTarget('./interactive/demo.html#svg-map', guidesCtx),
    'interactive/demo.html#svg-map'
  );

  const flatCtx = makeCtx({
    srcRepoPath: 'guides/CACHING_AND_PUBSUB_GUIDE.md',
    currentSlug: 'guides/caching-and-pubsub',
    staticFiles,
  });
  assert.equal(
    rewriteLinkTarget('./MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html#tokens', flatCtx),
    '../MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html#tokens'
  );

  const htmlBlock = rewriteHtmlValue('<a href="./MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html">UI</a>', flatCtx);
  assert.equal(htmlBlock, '<a href="../MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html">UI</a>');
  assert.equal(guidesCtx.warnings.length, 0);
  assert.equal(flatCtx.warnings.length, 0);
});

test('discoverNestedGuideEntries, discoverNestedGuideAssets, discoverStaticHtmlGuides, and copyStaticGuideFiles', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'mj-docs-guides-'));
  try {
    const guidesDir = path.join(tmp, 'guides');
    const publicDir = path.join(tmp, 'public');
    const write = (rel, content = '') => {
      const full = path.join(tmp, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    };

    // Valid nested topic folder
    write('guides/testing-framework/README.md', '# Testing Framework');
    write('guides/testing-framework/workbench-and-ui.md', '# Workbench');
    write('guides/testing-framework/assets/overview.png', 'PNGDATA');
    write('guides/testing-framework/assets/.gitkeep', '');
    write('guides/testing-framework/assets/README.md', 'placeholder');

    // Excluded directories
    write('guides/complete/DRAFT.md', '# Draft');
    write('guides/complete/old.html', '<html></html>');
    write('guides/images/foo.md', '# Should ignore');
    write('guides/assets/bar.md', '# Should ignore');

    // Standalone HTML guides
    write('guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html', '<h1>Standalone</h1>');
    write('guides/testing-framework/interactive.html', '<h1>Interactive</h1>');

    const nested = discoverNestedGuideEntries(guidesDir);
    assert.deepEqual(
      nested.map((e) => ({ src: e.src, slug: e.slug, out: e.out, sidebarLabel: e.sidebarLabel, sidebarOrder: e.sidebarOrder })),
      [
        {
          src: 'guides/testing-framework/README.md',
          slug: 'guides/testing-framework',
          out: 'guides/testing-framework/index.md',
          sidebarLabel: 'Overview',
          sidebarOrder: 0,
        },
        {
          src: 'guides/testing-framework/workbench-and-ui.md',
          slug: 'guides/testing-framework/workbench-and-ui',
          out: 'guides/testing-framework/workbench-and-ui.md',
          sidebarLabel: 'Workbench And UI',
          sidebarOrder: undefined,
        },
      ]
    );

    const assets = discoverNestedGuideAssets(guidesDir);
    assert.deepEqual(assets, [
      {
        src: 'guides/testing-framework/assets/overview.png',
        publicPath: 'guides/testing-framework/assets/overview.png',
      },
    ]);

    const htmls = discoverStaticHtmlGuides(guidesDir);
    assert.deepEqual(htmls, [
      {
        src: 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html',
        publicPath: 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html',
      },
      {
        src: 'guides/testing-framework/interactive.html',
        publicPath: 'guides/testing-framework/interactive.html',
      },
    ]);

    const copied = copyStaticGuideFiles(tmp, publicDir, [...assets, ...htmls]);
    assert.equal(copied, 3);
    assert.equal(readFileSync(path.join(publicDir, 'guides/testing-framework/assets/overview.png'), 'utf8'), 'PNGDATA');
    assert.equal(readFileSync(path.join(publicDir, 'guides/MJ_STANDALONE_LIBRARIES_AND_UI_GUIDE.html'), 'utf8'), '<h1>Standalone</h1>');
    assert.equal(readFileSync(path.join(publicDir, 'guides/testing-framework/interactive.html'), 'utf8'), '<h1>Interactive</h1>');
    assert.equal(existsSync(path.join(publicDir, 'guides/complete/old.html')), false);
    assert.equal(existsSync(path.join(publicDir, 'guides/testing-framework/assets/.gitkeep')), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
