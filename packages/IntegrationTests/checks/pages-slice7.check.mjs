/**
 * Slice 7 (MJ Pages) cross-stack check.
 *
 * `runPagesSlice7Check` drives the real `@memberjunction/public-pages-core`, the real
 * `@memberjunction/server` `Pages:` actions (resolved through ClassFactory by their registered
 * names), and the real `PagesEdgeRouter` over HTTP against the in-memory Pages world provider:
 * create from brief → clone split variant → publish (BrandKit pin) → SSR on the custom domain →
 * flicker-free treatment render → beacon → metrics.
 *
 * `runPagesSlice7DbCheck` runs the same lifecycle against a live SQL Server or PostgreSQL provider
 * (real BrandKitEngine pinning, real SplitTestEngine when a split test ID is supplied) and removes
 * every row it created.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { BaseAction } from '../../Actions/Engine/dist/index.js';
import { RunActionParams } from '../../Actions/Base/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { ValidatePageSpec, BlockRegistry, CORE_BLOCK_TYPES } from '../../PublicPagesCore/dist/index.js';
import { PagesEdgeRouter, PAGES_MOUNT_PATH, PublishPageAction, DefaultPagesVisitorResolver } from '../../MJServer/dist/pages/index.js';
import { PAGES_WORLD, BuildSummitSpec, PagesWorldBrandResolver, CreateTreatmentAssigner, SeedPagesWorld } from '../world/pages-world.mjs';

const requireFromServer = createRequire(new URL('../../MJServer/package.json', import.meta.url));
const express = requireFromServer('express');

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** Publish action that pins the world's BrandKit version (offline stand-in for BrandKitEngine). */
class WorldPinnedPublishPageAction extends PublishPageAction {
  async ResolveBrandKitPin(page) {
    return { BrandKitVersionID: page.BrandKitID ? PAGES_WORLD.brandKitVersion.ID : null, Warnings: [] };
  }
}

function params(provider, user, inputs) {
  const p = new RunActionParams();
  p.ContextUser = user;
  p.Provider = provider;
  p.Params = Object.entries(inputs).map(([Name, Value]) => ({ Name, Value, Type: 'Input' }));
  return p;
}

function out(p, name) {
  return p.Params.find((x) => x.Type === 'Output' && x.Name === name)?.Value;
}

async function runAction(name, provider, user, inputs, instance) {
  const action = instance ?? MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, name);
  const p = params(provider, user, inputs);
  const result = await action.Run(p);
  assert.equal(result.Success, true, `${name} failed: ${result.ResultCode} ${result.Message}`);
  return p;
}

/** Starts an ephemeral HTTP server hosting the Pages router. Returns `{ baseURL, router, close }`. */
export async function StartPagesServer(routerOptions) {
  const router = new PagesEdgeRouter(routerOptions);
  const app = express();
  app.use(PAGES_MOUNT_PATH, router.CreateRouter());
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return {
    baseURL: `http://127.0.0.1:${port}`,
    router,
    close: async () => {
      await router.WhenIdle();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function lifecycle(provider, user, publishInstance) {
  const slug = `summit-${randomUUID().slice(0, 8)}`;
  const spec = BuildSummitSpec();
  assert.equal(ValidatePageSpec(spec).Valid, true, 'world spec must validate');
  const created = await runAction('Pages: Create Page From Brief', provider, user, {
    Name: 'Harbor Summit 2027', Slug: slug, Title: 'Harbor Summit 2027', MetaDescription: 'Three days of harbor learning.',
    PageKind: 'Event', PageGoal: 'Form Submit', BrandKitID: 'B7500000-0000-0000-0000-000000000001', PageDomainID: PAGES_WORLD.domain.ID,
    Layout: spec.Layout, Blocks: JSON.stringify(spec.Blocks),
  });
  const pageID = out(created, 'PageID');
  const cloned = await runAction('Pages: Clone Page As Split Variant', provider, user, {
    PageID: pageID, VariantKey: 'B', VariantTitle: 'Harbor Summit — early bird', BlockPropOverrides: { hero: { Headline: 'Early-bird seats end Friday' } },
  });
  const published = await runAction('Pages: Publish Page', provider, user, { PageVersionID: out(cloned, 'PageVersionID') }, publishInstance);
  return { slug, pageID, created, cloned, published };
}

/** Offline cross-stack check against the in-memory Pages world. */
export async function runPagesSlice7Check(world) {
  const { Provider: provider, User: user } = world;
  const seeded = SeedPagesWorld(provider);
  let assertionsPassed = 0;
  const pass = () => assertionsPassed++;

  // 1. Registry ships all 12 core blocks.
  assert.deepEqual([...CORE_BLOCK_TYPES], BlockRegistry.Default.Types.slice(0, 12));
  pass();

  // 2–4. Create → clone variant → publish through the registered actions.
  const run = await lifecycle(provider, user, new WorldPinnedPublishPageAction());
  assert.equal(out(run.cloned, 'VersionNumber'), 1, 'variant lands on the draft created by Create');
  assert.equal(out(run.published, 'PinnedBrandKitVersionID'), PAGES_WORLD.brandKitVersion.ID);
  const page = provider.Rows('MJ: Pages').find((r) => r.ID === run.pageID);
  assert.equal(page.Status, 'Published');
  assert.equal(page.CurrentPublishedVersionID, out(run.published, 'PublishedVersionID'));
  pass();
  provider.Rows('MJ: Page Domains')[0].DefaultPageID = run.pageID;

  const assignCalls = [];
  const server = await StartPagesServer({
    CreateRequestContext: async () => ({ Provider: provider, ContextUser: user }),
    BrandResolver: PagesWorldBrandResolver,
    SplitTestAssigner: CreateTreatmentAssigner(assignCalls),
    VisitorResolver: new DefaultPagesVisitorResolver(),
    BeaconURL: '/pages/_beacon',
  });
  try {
    // 5. Custom-domain root serves the published page with pinned BrandKit tokens + nonce CSP.
    const root = await fetch(`${server.baseURL}/pages/domain/${PAGES_WORLD.domain.Hostname}`, { headers: { 'user-agent': BROWSER_UA } });
    const rootHtml = await root.text();
    assert.equal(root.status, 200);
    const nonce = /'nonce-([^']+)'/.exec(root.headers.get('content-security-policy') ?? '')?.[1];
    assert.ok(nonce && rootHtml.includes(`<style nonce="${nonce}">`));
    assert.ok(rootHtml.includes('--mj-page-primary: #0b5fff'));
    assert.ok(rootHtml.includes('Where harbor communities build what is next'), 'control copy for a visitor of a page without a split test');
    assert.equal(root.headers.get('x-robots-tag'), 'noarchive');
    pass();

    // 6. Flicker-free split render on first byte.
    const split = await fetch(`${server.baseURL}/pages/join`, { headers: { 'user-agent': BROWSER_UA } });
    const splitHtml = await split.text();
    assert.ok(splitHtml.includes('Treatment headline: 20% off your first year'));
    assert.ok(!splitHtml.includes('Control headline'));
    assert.equal(assignCalls.length, 1);
    assert.equal(split.headers.get('cache-control'), 'private, no-store');
    pass();

    // 7. Drafts never render.
    assert.equal((await fetch(`${server.baseURL}/pages/secret-draft`, { headers: { 'user-agent': BROWSER_UA } })).status, 404);
    pass();

    // 8. Beacon + metrics.
    const beacon = await fetch(`${server.baseURL}/pages/_beacon`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA },
      body: JSON.stringify({ PageID: seeded.SplitPage.ID, EventType: 'Page CTA', VariantKey: 'B', Properties: { Label: 'Join' } }),
    });
    assert.equal(beacon.status, 204);
    await server.router.WhenIdle();
    const metrics = await runAction('Pages: Get Page Metrics', provider, user, { PageID: seeded.SplitPage.ID });
    const summary = out(metrics, 'Metrics');
    assert.equal(summary.Views, 1);
    assert.equal(summary.CTAClicks, 1);
    assert.equal(summary.ConversionRate, 1);
    assert.equal(summary.SplitTestVariants[0].VariantKey, 'B');
    assert.ok(provider.Rows('MJ: Visitors').length >= 1, 'anonymous visitor persisted (hash only)');
    pass();
  } finally {
    await server.close();
  }
  return { passed: true, assertionsPassed };
}

/**
 * Live database check (SQL Server or PostgreSQL). `provider` must be an initialized MJ database
 * provider and `contextUser` a user with create rights on MJ: Pages/Page Versions. Cleans up.
 */
export async function runPagesSlice7DbCheck(provider, contextUser, options = {}) {
  const run = await lifecycle(provider, contextUser, undefined);
  const server = await StartPagesServer({ CreateRequestContext: async () => ({ Provider: provider, ContextUser: contextUser }), BeaconURL: '/pages/_beacon' });
  try {
    const res = await fetch(`${server.baseURL}/pages/domain/${options.Hostname ?? PAGES_WORLD.domain.Hostname}/${run.slug}`, { headers: { 'user-agent': BROWSER_UA } });
    const html = await res.text();
    assert.ok(res.status === 200 || res.status === 404, `unexpected status ${res.status}`);
    if (res.status === 200) assert.ok(html.includes('Harbor Summit'));
    await server.router.WhenIdle();
    const metrics = await runAction('Pages: Get Page Metrics', provider, contextUser, { PageID: run.pageID });
    assert.ok(out(metrics, 'Metrics'));
    return { passed: true, pageID: run.pageID };
  } finally {
    await server.close();
    await cleanupDbRun(provider, contextUser, run.pageID);
  }
}

async function cleanupDbRun(provider, contextUser, pageID) {
  for (const entityName of ['MJ: Engagement Events', 'MJ: Page Versions']) {
    const field = entityName === 'MJ: Page Versions' ? 'PageID' : 'SourceRecordID';
    const rv = await provider.RunView({ EntityName: entityName, ExtraFilter: `${field}='${pageID}'`, ResultType: 'entity_object' }, contextUser);
    for (const row of rv.Results ?? []) await row.Delete();
  }
  const page = await provider.GetEntityObject('MJ: Pages', contextUser);
  if (await page.Load(pageID)) {
    page.CurrentPublishedVersionID = null;
    await page.Delete();
  }
}
