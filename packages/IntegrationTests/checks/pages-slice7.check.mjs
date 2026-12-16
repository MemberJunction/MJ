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
 * (real BrandKitEngine pinning when `options.BrandKitID` is supplied, a real Running split test with
 * control `A` / treatment `B` arms it creates itself) and REQUIRES the published page to serve
 * `200 OK` with the treatment HTML, `--mj-page-*` BrandKit CSS variables, a persisted
 * `MJ: Engagement Events` row attributed to the arm, and matching `Pages: Get Page Metrics` counts.
 * Cleanup runs in `finally`, unlinks the page's published version before deleting versions, and
 * asserts every delete succeeded.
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

async function lifecycle(provider, user, publishInstance, links = { BrandKitID: 'B7500000-0000-0000-0000-000000000001', PageDomainID: PAGES_WORLD.domain.ID, SplitTestID: null }) {
  const slug = `summit-${randomUUID().slice(0, 8)}`;
  const spec = BuildSummitSpec();
  assert.equal(ValidatePageSpec(spec).Valid, true, 'world spec must validate');
  const created = await runAction('Pages: Create Page From Brief', provider, user, {
    Name: 'Harbor Summit 2027', Slug: slug, Title: 'Harbor Summit 2027', MetaDescription: 'Three days of harbor learning.',
    PageKind: 'Event', PageGoal: 'Form Submit', ...(links.BrandKitID ? { BrandKitID: links.BrandKitID } : {}), ...(links.PageDomainID ? { PageDomainID: links.PageDomainID } : {}),
    Layout: spec.Layout, Blocks: JSON.stringify(spec.Blocks),
  });
  const pageID = out(created, 'PageID');
  const cloned = await runAction('Pages: Clone Page As Split Variant', provider, user, {
    PageID: pageID, VariantKey: 'B', VariantTitle: 'Harbor Summit — early bird', BlockPropOverrides: { hero: { Headline: 'Early-bird seats end Friday' } },
    ...(links.SplitTestID ? { SplitTestID: links.SplitTestID } : {}),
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
    assert.ok(rootHtml.includes('Where harbor communities build what is next'));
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
    assert.ok(splitHtml.includes(`data-variant-id="${PAGES_WORLD.splitTest.TreatmentVariantID}"`), 'beacon carries the assigned arm ID');
    await server.router.WhenIdle();
    const splitView = provider.Rows('MJ: Engagement Events').find((e) => e.EventType === 'Page View' && e.SourceRecordID === seeded.SplitPage.ID);
    assert.equal(splitView?.SplitTestVariantID, PAGES_WORLD.splitTest.TreatmentVariantID, 'Page View persisted with the arm');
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
    const byKey = Object.fromEntries(summary.SplitTestVariants.map((v) => [v.VariantKey, v]));
    assert.deepEqual([byKey.B?.Views, byKey.B?.Conversions, byKey.B?.ConversionRate], [1, 1, 1], 'treatment arm attributed');
    assert.deepEqual([byKey.A?.Views, byKey.A?.Conversions], [0, 0], 'control arm reported even without traffic');
    assert.ok(provider.Rows('MJ: Visitors').length >= 1, 'anonymous visitor persisted (hash only)');
    pass();
  } finally {
    await server.close();
  }
  return { passed: true, assertionsPassed };
}

/**
 * Live database check (SQL Server or PostgreSQL). `provider` must be an initialized MJ database
 * provider and `contextUser` a user with create/delete rights on MJ: Pages, Page Versions, Split
 * Tests, Split Test Variants, and Engagement Events.
 *
 * Options: `BrandKitID` (pin a real BrandKit; the publish fails closed if it cannot be pinned),
 * `PageDomainID` + `Hostname` (serve on a verified custom domain instead of the domain-less path).
 */
export async function runPagesSlice7DbCheck(provider, contextUser, options = {}) {
  const created = { PageID: null, SplitTestID: null, VariantIDs: [] };
  let primaryError = null;
  try {
    const splitTest = await createDbSplitTest(provider, contextUser, created);
    const run = await lifecycle(provider, contextUser, undefined, { BrandKitID: options.BrandKitID ?? null, PageDomainID: options.PageDomainID ?? null, SplitTestID: splitTest.ID });
    created.PageID = run.pageID;
    if (options.BrandKitID) assert.ok(out(run.published, 'PinnedBrandKitVersionID'), 'a branded page must publish with an immutable BrandKit pin');
    return await verifyDbRender(provider, contextUser, run, splitTest, options);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    const failures = await cleanupDbRun(provider, contextUser, created);
    if (failures.length > 0) {
      const message = `Pages DB check cleanup failed: ${failures.join('; ')}`;
      if (primaryError) console.error(message);
      else throw new Error(message);
    }
  }
}

/** Creates a Running split test with control `A` and treatment `B` arms. */
async function createDbSplitTest(provider, contextUser, created) {
  const test = await provider.GetEntityObject('MJ: Split Tests', contextUser);
  test.NewRecord();
  test.Name = `Pages slice 7 check ${randomUUID().slice(0, 8)}`;
  test.Slug = `pages-s7-${randomUUID().slice(0, 8)}`;
  test.TargetKind = 'Page';
  test.Status = 'Running';
  assert.equal(await test.Save(), true, `MJ: Split Tests save failed: ${test.LatestResult?.CompleteMessage}`);
  created.SplitTestID = test.ID;
  const variants = {};
  for (const [key, isControl] of [['A', true], ['B', false]]) {
    const variant = await provider.GetEntityObject('MJ: Split Test Variants', contextUser);
    variant.NewRecord();
    variant.SplitTestID = test.ID;
    variant.VariantKey = key;
    variant.Name = isControl ? 'Control' : 'Treatment';
    variant.IsControl = isControl;
    variant.IsHoldout = false;
    variant.TrafficWeight = 1;
    assert.equal(await variant.Save(), true, `MJ: Split Test Variants save failed: ${variant.LatestResult?.CompleteMessage}`);
    created.VariantIDs.push(variant.ID);
    variants[key] = variant.ID;
  }
  return { ID: test.ID, ControlVariantID: variants.A, TreatmentVariantID: variants.B };
}

/** Serves the published page (treatment arm via the sticky assignment cookie), beacons a conversion, and checks metrics. */
async function verifyDbRender(provider, contextUser, run, splitTest, options) {
  const server = await StartPagesServer({
    CreateRequestContext: async () => ({ Provider: provider, ContextUser: contextUser }),
    // No visitor rows are created; the sticky assignment cookie selects the arm deterministically.
    VisitorResolver: { ResolveVisitor: async () => ({ VisitorID: null, VisitorKeyToSet: null }) },
    SplitTestAssigner: { Assign: async () => { throw new Error('assignment is not expected without a visitor'); } },
    BeaconURL: '/pages/_beacon',
  });
  try {
    const path = options.Hostname ? `/pages/domain/${options.Hostname}/${run.slug}` : `/pages/${run.slug}`;
    const res = await fetch(`${server.baseURL}${path}`, { headers: { 'user-agent': BROWSER_UA, cookie: `mj_stv=${splitTest.ID}:B` } });
    const html = await res.text();
    assert.equal(res.status, 200, `published page must serve 200, got ${res.status}`);
    assert.ok(html.includes('<main id="mjp-main">') && html.includes('Harbor Summit'), 'rendered HTML body');
    assert.ok(/<style nonce="[^"]+">[^<]*--mj-page-primary:/.test(html), 'BrandKit CSS variables in the nonce-protected style');
    assert.ok(html.includes('Early-bird seats end Friday'), 'treatment variant HTML');
    assert.ok(!html.includes('Where harbor communities build what is next'), 'no control flash');
    assert.ok(html.includes('data-variant-key="B"'), 'assigned arm stamped on the page');
    await server.router.WhenIdle();
    const beacon = await fetch(`${server.baseURL}/pages/_beacon`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA },
      body: JSON.stringify({ PageID: run.pageID, EventType: 'Form Submit', VariantKey: 'B', SplitTestID: splitTest.ID, Properties: { IslandID: 'form' } }),
    });
    assert.equal(beacon.status, 204);
    await server.router.WhenIdle();
    await assertPersistedEvents(provider, contextUser, run.pageID, splitTest);
    const metrics = out(await runAction('Pages: Get Page Metrics', provider, contextUser, { PageID: run.pageID }), 'Metrics');
    assert.equal(metrics.Views, 1);
    assert.equal(metrics.Conversions, 1);
    assert.equal(metrics.ConversionRate, 1);
    const treatment = metrics.SplitTestVariants.find((v) => v.VariantKey === 'B');
    const control = metrics.SplitTestVariants.find((v) => v.VariantKey === 'A');
    assert.deepEqual([treatment?.Views, treatment?.Conversions, treatment?.ConversionRate], [1, 1, 1]);
    assert.deepEqual([control?.Views, control?.Conversions], [0, 0], 'control arm reported even without traffic');
    return { passed: true, pageID: run.pageID };
  } finally {
    await server.close();
  }
}

async function assertPersistedEvents(provider, contextUser, pageID, splitTest) {
  const rv = await provider.RunView({ EntityName: 'MJ: Engagement Events', ExtraFilter: `SourceRecordID='${pageID}'`, ResultType: 'simple' }, contextUser);
  assert.equal(rv.Success, true, `MJ: Engagement Events query failed: ${rv.ErrorMessage}`);
  const view = rv.Results.find((e) => e.EventType === 'Page View');
  const submit = rv.Results.find((e) => e.EventType === 'Form Submit');
  assert.ok(view, 'Page View persisted');
  assert.ok(submit, 'Form Submit beacon persisted');
  for (const event of [view, submit]) {
    assert.equal(String(event.SplitTestVariantID).toLowerCase(), String(splitTest.TreatmentVariantID).toLowerCase(), `${event.EventType} attributed to the treatment arm`);
  }
}

/** Deletes everything the DB check created; returns failure messages (empty = clean). */
async function cleanupDbRun(provider, contextUser, created) {
  const failures = [];
  const remove = async (entity, label) => {
    if (!(await entity.Delete())) failures.push(`${label}: ${entity.LatestResult?.CompleteMessage ?? 'delete failed'}`);
  };
  const removeWhere = async (entityName, filter) => {
    const rv = await provider.RunView({ EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object' }, contextUser);
    if (!rv.Success) {
      failures.push(`${entityName} lookup: ${rv.ErrorMessage}`);
      return;
    }
    for (const row of rv.Results ?? []) await remove(row, `${entityName} ${row.ID}`);
  };
  if (created.PageID) {
    await removeWhere('MJ: Engagement Events', `SourceRecordID='${created.PageID}'`);
    const page = await provider.GetEntityObject('MJ: Pages', contextUser);
    if (await page.Load(created.PageID)) {
      // Unlink first: the page's FK to its published version (and split test) blocks those deletes.
      page.CurrentPublishedVersionID = null;
      page.SplitTestID = null;
      if (!(await page.Save())) failures.push(`MJ: Pages unlink: ${page.LatestResult?.CompleteMessage ?? 'save failed'}`);
      await removeWhere('MJ: Page Versions', `PageID='${created.PageID}'`);
      await remove(page, `MJ: Pages ${created.PageID}`);
    }
  }
  if (created.SplitTestID) {
    await removeWhere('MJ: Engagement Events', `SplitTestID='${created.SplitTestID}'`);
    await removeWhere('MJ: Split Test Variants', `SplitTestID='${created.SplitTestID}'`);
    const test = await provider.GetEntityObject('MJ: Split Tests', contextUser);
    if (await test.Load(created.SplitTestID)) await remove(test, `MJ: Split Tests ${created.SplitTestID}`);
  }
  return failures;
}
