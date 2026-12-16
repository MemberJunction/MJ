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
 * (or any provider shaped like one). It creates a dedicated branded fixture (`MJ: Brands` →
 * `MJ: Brand Kits` → a `BrandKitEngine`-published `MJ: Brand Kit Versions` snapshot) and a real
 * Running split test with control `A` / treatment `B` arms, then REQUIRES the published page to pin
 * exactly that snapshot (`PinnedBrandKitVersionID`), serve `200 OK` with the treatment HTML and the
 * exact pinned `--mj-page-primary` hex, persist an `MJ: Engagement Events` row attributed to the arm,
 * report matching `Pages: Get Page Metrics` counts, and KEEP serving the pinned color after the live
 * kit's primary color is edited and re-published.
 *
 * Called with no provider (as `test-harnesses/integration.mjs --check pages-slice7` does), it
 * connects to the database named by `DB_PLATFORM` / `DB_HOST` / `DB_PORT` / `DB_DATABASE` /
 * `DB_USERNAME` / `DB_PASSWORD` / `MJ_CORE_SCHEMA` and runs as the first active Owner user.
 *
 * Cleanup is ownership-driven: it deletes ONLY records this run proved it created — IDs recorded
 * after the creating call returned them (page, versions, split test, page domain, brand fixture).
 * It never discovers rows by slug, so a pre-existing page (the one that makes Create answer
 * `SLUG_CONFLICT`) or a same-slug page on another domain is never touched. The one query-based
 * recovery (a Create that inserted a page and then failed before reporting its ID) deletes a page
 * only when it carries BOTH this run's unique page name AND this run's own page domain. Every delete
 * runs independently (one failure never skips the rest), load/save/delete results are checked, the
 * page's published-version pointer is cleared before versions are deleted, and cleanup failures are
 * reported together with — never instead of — the primary failure.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { BaseAction } from '../../Actions/Engine/dist/index.js';
import { RunActionParams } from '../../Actions/Base/dist/index.js';
import { MJGlobal, UUIDsEqual, EscapeSQLString } from '../../MJGlobal/dist/index.js';
import { SetProvider } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import { BrandKitEngine } from '../../MJCoreEntities/dist/index.js';
import { ValidatePageSpec, BlockRegistry, CORE_BLOCK_TYPES } from '../../PublicPagesCore/dist/index.js';
import { PagesEdgeRouter, PAGES_MOUNT_PATH, PublishPageAction, DefaultPagesVisitorResolver } from '../../MJServer/dist/pages/index.js';
import { PAGES_WORLD, BuildSummitSpec, PagesWorldBrandResolver, CreateTreatmentAssigner, SeedPagesWorld } from '../world/pages-world.mjs';

const requireFromServer = createRequire(new URL('../../MJServer/package.json', import.meta.url));
const express = requireFromServer('express');
const require = createRequire(import.meta.url);

/** Loopback only: the check's HTTP server must never be reachable from another host. */
const LOOPBACK_HOST = '127.0.0.1';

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

/**
 * Listens on `port` (0 = ephemeral) and resolves once bound; REJECTS on a listen error (e.g.
 * `EADDRINUSE`) instead of hanging on a `'listening'` event that never comes. Whichever event fires
 * first detaches the other listener.
 */
function listenOrReject(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

/**
 * Starts an HTTP server hosting the Pages router on loopback. `listen.Port` defaults to 0
 * (ephemeral). Rejects when the server cannot listen. Returns `{ baseURL, router, close }`.
 */
export async function StartPagesServer(routerOptions, listen = {}) {
  const router = new PagesEdgeRouter(routerOptions);
  const app = express();
  app.use(PAGES_MOUNT_PATH, router.CreateRouter());
  const server = await listenOrReject(app, listen.Port ?? 0, LOOPBACK_HOST);
  const { port } = server.address();
  return {
    baseURL: `http://${LOOPBACK_HOST}:${port}`,
    router,
    close: async () => {
      await router.WhenIdle();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Adds `id` to a ledger list once (IDs compare case-insensitively, as UUIDs do across platforms). */
function track(list, id) {
  if (id && !list.some((existing) => UUIDsEqual(existing, id))) list.push(id);
}

/**
 * Every record a lifecycle run owns. ID fields are filled only AFTER the creating call returned them.
 * `OwnedPageName` is not an ID: it is the unique per-run page name, the ownership marker that — only
 * together with this run's own `DomainID` — lets cleanup recover a page a failed Create inserted.
 */
export function NewPagesSlice7Ledger() {
  return { OwnedPageName: null, DomainID: null, PageID: null, VersionIDs: [], SplitTestID: null, VariantIDs: [], BrandID: null, BrandKitID: null, BrandKitVersionIDs: [] };
}

async function lifecycle(provider, user, publishInstance, links, created) {
  // First 8 hex chars of a UUID: unique enough per run, short enough for a readable slug and name.
  const runTag = randomUUID().slice(0, 8);
  const slug = `summit-${runTag}`;
  const pageName = `Harbor Summit 2027 (pages-s7 run ${runTag})`;
  created.OwnedPageName = pageName;
  const spec = BuildSummitSpec();
  assert.equal(ValidatePageSpec(spec).Valid, true, 'world spec must validate');
  const createdPage = await runAction('Pages: Create Page From Brief', provider, user, {
    Name: pageName, Slug: slug, Title: 'Harbor Summit 2027', MetaDescription: 'Three days of harbor learning.',
    PageKind: 'Event', PageGoal: 'Form Submit', ...(links.BrandKitID ? { BrandKitID: links.BrandKitID } : {}), ...(links.PageDomainID ? { PageDomainID: links.PageDomainID } : {}),
    Layout: spec.Layout, Blocks: JSON.stringify(spec.Blocks),
  });
  const pageID = out(createdPage, 'PageID');
  // runAction asserted success, so this ID is confirmed: Create returned it for the page it inserted.
  created.PageID = pageID;
  track(created.VersionIDs, out(createdPage, 'PageVersionID'));
  const cloned = await runAction('Pages: Clone Page As Split Variant', provider, user, {
    PageID: pageID, VariantKey: 'B', VariantTitle: 'Harbor Summit — early bird', BlockPropOverrides: { hero: { Headline: 'Early-bird seats end Friday' } },
    ...(links.SplitTestID ? { SplitTestID: links.SplitTestID } : {}),
  });
  track(created.VersionIDs, out(cloned, 'PageVersionID'));
  const published = await runAction('Pages: Publish Page', provider, user, { PageVersionID: out(cloned, 'PageVersionID') }, publishInstance);
  return { slug, pageID, created: createdPage, cloned, published };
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
  const run = await lifecycle(provider, user, new WorldPinnedPublishPageAction(), { BrandKitID: 'B7500000-0000-0000-0000-000000000001', PageDomainID: PAGES_WORLD.domain.ID, SplitTestID: null }, NewPagesSlice7Ledger());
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


/** Primary color of the dedicated fixture kit when the page is published (the pinned snapshot). */
export const PAGES_SLICE7_PINNED_PRIMARY = '#1F4E8C';
/** Primary color the live kit is edited to AFTER the page is published; the page must never render it. */
export const PAGES_SLICE7_LIVE_EDIT_PRIMARY = '#B4231A';

/**
 * Live database check (SQL Server or PostgreSQL). `provider` must be an initialized MJ database
 * provider and `contextUser` a user with create/delete rights on MJ: Brands, Brand Kits, Brand Kit
 * Versions, Page Domains, Pages, Page Versions, Split Tests, Split Test Variants, and Engagement
 * Events. With no `provider` it connects from the `DB_*` environment (see the file header) and runs
 * as the first active Owner; with no `contextUser` it resolves that user from `UserCache`.
 *
 * The run creates and serves on its OWN verified page domain (a unique `*.integration.test`
 * hostname), so cleanup can prove page ownership. Options: `PageDomainID` + `Hostname` (serve on a
 * caller-owned domain instead — the run then never deletes that domain, and skips query-based page
 * recovery because it cannot prove ownership there); `BrandResolver` (router brand-resolver override —
 * tests use it to prove the pinned-color assertion rejects a resolver that follows the live kit);
 * `ServerPort` (port for the check's HTTP server, default ephemeral — tests use it to force a listen
 * failure).
 *
 * Returns `{ check, platform, passed, pageID, PinnedBrandKitVersionID, RenderedPrimary, RenderedPrimaryAfterLiveEdit, LatestKitPrimary }`.
 */
export async function runPagesSlice7DbCheck(provider = null, contextUser = null, options = {}) {
  const conn = provider ? { platform: provider.PlatformKey ?? 'custom', provider, close: async () => {} } : await connectRealPlatform();
  try {
    const user = contextUser ?? (await resolveOwnerUser(conn.provider, !provider));
    const report = await runDbLifecycle(conn.provider, user, options);
    return { check: 'pages-slice7', platform: conn.platform, ...report };
  } finally {
    await conn.close();
  }
}

/** Runs the lifecycle; data cleanup ALWAYS runs (try/finally), then the outcome is settled. */
async function runDbLifecycle(provider, contextUser, options) {
  const created = NewPagesSlice7Ledger();
  let report = null;
  let primaryError = null;
  let cleanupFailures = [];
  try {
    const brand = await createDbBrandFixture(provider, contextUser, created);
    const domain = await resolveDbPageDomain(provider, contextUser, brand, created, options);
    const splitTest = await createDbSplitTest(provider, contextUser, created);
    const run = await lifecycle(provider, contextUser, undefined, { BrandKitID: brand.BrandKitID, PageDomainID: domain.ID, SplitTestID: splitTest.ID }, created);
    await assertPinnedSnapshot(provider, contextUser, run, brand);
    report = await verifyDbRender(provider, contextUser, { run, splitTest, brand, created, hostname: domain.Hostname }, options);
  } catch (error) {
    primaryError = error;
  } finally {
    cleanupFailures = await cleanupDbRun(provider, contextUser, created);
  }
  settleDbCheck(primaryError, cleanupFailures);
  return report;
}

/** The caller-owned domain from options, or a fresh verified domain this run creates and owns. */
async function resolveDbPageDomain(provider, contextUser, brand, created, options) {
  if (options.PageDomainID) {
    assert.ok(options.Hostname, 'options.Hostname is required with options.PageDomainID');
    return { ID: options.PageDomainID, Hostname: options.Hostname };
  }
  // First 8 hex chars of a UUID: a unique, valid DNS label per run. `.test` is reserved (RFC 2606).
  const suffix = randomUUID().slice(0, 8);
  const domain = await provider.GetEntityObject('MJ: Page Domains', contextUser);
  domain.NewRecord();
  domain.Hostname = `pages-s7-${suffix}.integration.test`;
  domain.BrandID = brand.BrandID;
  domain.VerificationToken = `mj-verify-pages-s7-${suffix}`;
  domain.Status = 'Verified';
  domain.SSLMode = 'Reverse Proxy';
  domain.DefaultPageID = null;
  domain.Configuration = null;
  await saveOrThrow(domain, 'MJ: Page Domains');
  created.DomainID = domain.ID;
  return { ID: domain.ID, Hostname: domain.Hostname };
}

/** Connects to the database named by the `DB_*` environment, like the other dual-platform checks. */
async function connectRealPlatform() {
  const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
  const host = process.env.DB_HOST ?? process.env.PG_HOST ?? 'localhost';
  // Platform default ports (PostgreSQL 5432, SQL Server 1433) when DB_PORT is unset.
  const port = Number(process.env.DB_PORT ?? process.env.PG_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
  const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
  assert.ok(database, 'DB_DATABASE must name the integration database for the live Pages check');
  const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
  const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';
  const coreSchema = process.env.MJ_CORE_SCHEMA ?? '__mj';
  if (platform === 'postgresql') {
    const provider = new PostgreSQLDataProvider();
    // 30s connection timeout, matching the other dual-platform checks.
    const configured = await provider.Config(new PostgreSQLProviderConfigData({ Host: host, Port: port, Database: database, User: user, Password: password }, coreSchema, 30, undefined, undefined, false));
    assert.equal(configured, true, 'PostgreSQLDataProvider.Config must succeed');
    return { platform, provider, close: async () => (typeof provider.Dispose === 'function' ? provider.Dispose() : provider.Pool?.end?.()) };
  }
  const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
  const pool = await new mssql.ConnectionPool({ server: host, port, database, user, password, options: { encrypt: false, trustServerCertificate: true } }).connect();
  const provider = new SQLServerDataProvider();
  await provider.Config(new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false));
  return { platform: 'sqlserver', provider, close: async () => pool.close() };
}

/** The first active Owner (else active) user; on a real connection the user cache is refreshed first. */
async function resolveOwnerUser(provider, isRealConnection) {
  if (isRealConnection) {
    // global-provider-ok: harness entry point — this process owns exactly this one connection.
    SetProvider(provider);
    await UserCache.Instance.Refresh(provider);
  }
  const users = UserCache.Instance?.Users ?? [];
  const user = users.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ?? users.find((u) => u.IsActive) ?? provider.CurrentUser;
  assert.ok(user, 'an active Owner user must exist for the Pages DB check');
  return user;
}

/**
 * Throws the outcome of a DB check run: the primary failure alone, the cleanup failures alone, or —
 * when both happened — an `AggregateError` whose message leads with the primary failure (so callers
 * matching on it still match), lists every cleanup failure, and carries the primary as `cause`.
 */
function settleDbCheck(primaryError, cleanupFailures) {
  if (cleanupFailures.length === 0) {
    if (primaryError) throw primaryError;
    return;
  }
  const cleanupMessage = `Pages DB check cleanup failed: ${cleanupFailures.join('; ')}`;
  if (!primaryError) throw new Error(cleanupMessage);
  const primaryMessage = primaryError instanceof Error ? primaryError.message : String(primaryError);
  throw new AggregateError([primaryError, new Error(cleanupMessage)], `${primaryMessage} [and ${cleanupMessage}]`, { cause: primaryError });
}

function brandStyle(primary) {
  return {
    Palette: [
      { Name: 'Primary', Value: primary },
      { Name: 'Background', Value: '#FFFFFF' },
      { Name: 'Text', Value: '#14213D' },
    ],
    Typography: [{ Role: 'Body', FontFamily: 'Helvetica' }],
  };
}

function primaryOf(style) {
  return style?.Palette?.find((entry) => /^primary$/i.test(entry.Name ?? ''))?.Value ?? null;
}

async function saveOrThrow(entity, entityName) {
  assert.equal(await entity.Save(), true, `${entityName} save failed: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
}

/** Creates a Brand + Brand Kit and publishes the kit's first immutable version through BrandKitEngine. */
async function createDbBrandFixture(provider, contextUser, created) {
  // First 8 hex chars of a UUID keep fixture names unique per run and readable.
  const suffix = randomUUID().slice(0, 8);
  const brand = await provider.GetEntityObject('MJ: Brands', contextUser);
  brand.NewRecord();
  brand.Name = `Pages slice 7 brand ${suffix}`;
  brand.Slug = `pages-s7-brand-${suffix}`;
  brand.Status = 'Active';
  await saveOrThrow(brand, 'MJ: Brands');
  created.BrandID = brand.ID;
  const kit = await provider.GetEntityObject('MJ: Brand Kits', contextUser);
  kit.NewRecord();
  kit.Name = `Pages slice 7 kit ${suffix}`;
  kit.BrandID = brand.ID;
  kit.IsDefault = false;
  kit.Status = 'Active';
  kit.Style = JSON.stringify(brandStyle(PAGES_SLICE7_PINNED_PRIMARY));
  await saveOrThrow(kit, 'MJ: Brand Kits');
  created.BrandKitID = kit.ID;
  const engine = BrandKitEngine.Instance;
  await engine.Config(true, contextUser, provider);
  const published = await engine.PublishBrandKitVersion({ brandKitId: kit.ID, publishedByUser: contextUser, provider, changeSummary: 'Pages slice 7 check: initial snapshot' });
  assert.equal(published.Success, true, `BrandKit snapshot publish failed: ${published.ErrorMessage}`);
  track(created.BrandKitVersionIDs, published.Version?.ID);
  return { BrandID: brand.ID, BrandKitID: kit.ID, PinnedVersionID: published.Version.ID };
}

/** The published page version must pin exactly the fixture's snapshot, and that snapshot must carry the pinned primary. */
async function assertPinnedSnapshot(provider, contextUser, run, brand) {
  const pinnedID = out(run.published, 'PinnedBrandKitVersionID');
  assert.ok(UUIDsEqual(pinnedID, brand.PinnedVersionID), `PinnedBrandKitVersionID must be the fixture snapshot ${brand.PinnedVersionID}, got ${pinnedID}`);
  const version = await provider.GetEntityObject('MJ: Page Versions', contextUser);
  assert.equal(await version.Load(out(run.published, 'PublishedVersionID')), true, 'published page version must load');
  assert.equal(version.Status, 'Published');
  assert.ok(UUIDsEqual(version.PinnedBrandKitVersionID, brand.PinnedVersionID), 'persisted PinnedBrandKitVersionID matches the snapshot');
  const snapshot = await provider.GetEntityObject('MJ: Brand Kit Versions', contextUser);
  assert.equal(await snapshot.Load(brand.PinnedVersionID), true, 'pinned BrandKit version must load');
  assert.ok(UUIDsEqual(snapshot.BrandKitID, brand.BrandKitID), 'pinned snapshot belongs to the fixture kit');
  assert.equal(primaryOf(snapshot.ConfigurationObject?.Style), PAGES_SLICE7_PINNED_PRIMARY, 'pinned snapshot carries the published primary color');
}

/** Creates a Running split test with control `A` and treatment `B` arms. */
async function createDbSplitTest(provider, contextUser, created) {
  const test = await provider.GetEntityObject('MJ: Split Tests', contextUser);
  test.NewRecord();
  // First 8 hex chars of a UUID: unique per run, readable in the split-test list.
  test.Name = `Pages slice 7 check ${randomUUID().slice(0, 8)}`;
  test.Slug = `pages-s7-${randomUUID().slice(0, 8)}`;
  test.TargetKind = 'Page';
  test.Status = 'Running';
  await saveOrThrow(test, 'MJ: Split Tests');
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
    // Equal weights; the sticky cookie selects the arm, so the split ratio is irrelevant here.
    variant.TrafficWeight = 1;
    await saveOrThrow(variant, 'MJ: Split Test Variants');
    track(created.VariantIDs, variant.ID);
    variants[key] = variant.ID;
  }
  return { ID: test.ID, ControlVariantID: variants.A, TreatmentVariantID: variants.B };
}

/** Extracts the rendered `--mj-page-primary` value (lower-cased), or null. */
function renderedPrimary(html) {
  return /<style nonce="[^"]+">[^<]*--mj-page-primary:\s*(#[0-9a-fA-F]{3,8})/.exec(html)?.[1]?.toLowerCase() ?? null;
}

/**
 * Serves the published page (treatment arm via the sticky assignment cookie), beacons a conversion,
 * checks metrics, then edits + re-publishes the live kit and proves the page still renders the pin.
 */
async function verifyDbRender(provider, contextUser, ctx, options) {
  const { run, splitTest, hostname } = ctx;
  const server = await StartPagesServer({
    CreateRequestContext: async () => ({ Provider: provider, ContextUser: contextUser }),
    // No visitor rows are created; the sticky assignment cookie selects the arm deterministically.
    VisitorResolver: { ResolveVisitor: async () => ({ VisitorID: null, VisitorKeyToSet: null }) },
    SplitTestAssigner: { Assign: async () => { throw new Error('assignment is not expected without a visitor'); } },
    BeaconURL: '/pages/_beacon',
    ...(options.BrandResolver ? { BrandResolver: options.BrandResolver } : {}),
  }, { Port: options.ServerPort ?? 0 });
  try {
    const path = `/pages/domain/${hostname}/${run.slug}`;
    const fetchPage = () => fetch(`${server.baseURL}${path}`, { headers: { 'user-agent': BROWSER_UA, cookie: `mj_stv=${splitTest.ID}:B` } });
    const res = await fetchPage();
    const html = await res.text();
    assert.equal(res.status, 200, `published page must serve 200, got ${res.status}`);
    assert.ok(html.includes('<main id="mjp-main">') && html.includes('Harbor Summit'), 'rendered HTML body');
    const primary = renderedPrimary(html);
    assert.equal(primary, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), 'exact pinned BrandKit primary in the nonce-protected style');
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
    const latestKitPrimary = await editAndRepublishLiveKit(provider, contextUser, ctx);
    const after = await fetchPage();
    const afterHtml = await after.text();
    assert.equal(after.status, 200, `published page must keep serving 200 after the kit edit, got ${after.status}`);
    const afterPrimary = renderedPrimary(afterHtml);
    assert.equal(afterPrimary, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), `published page must keep the pinned BrandKit snapshot color after the live kit changed (rendered ${afterPrimary})`);
    assert.ok(!afterHtml.toLowerCase().includes(PAGES_SLICE7_LIVE_EDIT_PRIMARY.toLowerCase()), 'the live kit edit never leaks into the published page');
    return { passed: true, pageID: run.pageID, PinnedBrandKitVersionID: ctx.brand.PinnedVersionID, RenderedPrimary: primary, RenderedPrimaryAfterLiveEdit: afterPrimary, LatestKitPrimary: latestKitPrimary };
  } finally {
    await server.close();
  }
}

/**
 * Edits the live kit's primary color and publishes it as the kit's new current version, so a
 * follow-latest consumer would now see the new color. Returns the latest resolved primary.
 */
async function editAndRepublishLiveKit(provider, contextUser, ctx) {
  const { brand, created } = ctx;
  const kit = await provider.GetEntityObject('MJ: Brand Kits', contextUser);
  assert.equal(await kit.Load(brand.BrandKitID), true, 'fixture kit must load for the live edit');
  kit.Style = JSON.stringify(brandStyle(PAGES_SLICE7_LIVE_EDIT_PRIMARY));
  await saveOrThrow(kit, 'MJ: Brand Kits');
  const engine = BrandKitEngine.Instance;
  await engine.Config(true, contextUser, provider);
  const republished = await engine.PublishBrandKitVersion({ brandKitId: brand.BrandKitID, publishedByUser: contextUser, provider, changeSummary: 'Pages slice 7 check: live edit after page publish' });
  assert.equal(republished.Success, true, `BrandKit re-publish failed: ${republished.ErrorMessage}`);
  track(created.BrandKitVersionIDs, republished.Version?.ID);
  await engine.Config(true, contextUser, provider);
  const latest = await engine.ResolveBrandKit({ brandKitId: brand.BrandKitID });
  const latestPrimary = primaryOf(latest?.Style);
  assert.equal(latestPrimary, PAGES_SLICE7_LIVE_EDIT_PRIMARY, 'the live kit edit is what follow-latest consumers now resolve');
  return latestPrimary;
}

async function assertPersistedEvents(provider, contextUser, pageID, splitTest) {
  const rv = await provider.RunView({ EntityName: 'MJ: Engagement Events', ExtraFilter: `SourceRecordID='${EscapeSQLString(pageID)}'`, ResultType: 'simple' }, contextUser);
  assert.equal(rv.Success, true, `MJ: Engagement Events query failed: ${rv.ErrorMessage}`);
  const view = rv.Results.find((e) => e.EventType === 'Page View');
  const submit = rv.Results.find((e) => e.EventType === 'Form Submit');
  assert.ok(view, 'Page View persisted');
  assert.ok(submit, 'Form Submit beacon persisted');
  for (const event of [view, submit]) {
    assert.ok(UUIDsEqual(event.SplitTestVariantID, splitTest.TreatmentVariantID), `${event.EventType} attributed to the treatment arm`);
  }
}

function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The page IDs this run provably owns: the ledger's confirmed `PageID`, plus — only to recover a page
 * a failed Create inserted without reporting its ID — a page whose Name is EXACTLY this run's unique
 * name AND whose PageDomainID is this run's OWN domain. Never a slug match: a pre-existing page (the
 * `SLUG_CONFLICT` cause) or a same-slug page on another domain is never returned.
 */
async function findOwnedPageIDs(provider, contextUser, created, step) {
  const ids = created.PageID ? [created.PageID] : [];
  if (!created.OwnedPageName || !created.DomainID) return ids;
  await step('MJ: Pages ownership lookup', async () => {
    const filter = `Name='${EscapeSQLString(created.OwnedPageName)}' AND PageDomainID='${EscapeSQLString(created.DomainID)}'`;
    const rv = await provider.RunView({ EntityName: 'MJ: Pages', Fields: ['ID', 'Name', 'PageDomainID'], ExtraFilter: filter, ResultType: 'simple' }, contextUser);
    if (!rv.Success) throw new Error(rv.ErrorMessage || 'query failed');
    for (const row of rv.Results ?? []) {
      // Re-checked here: a case-insensitive collation must not widen the exact-name ownership marker.
      if (row.Name === created.OwnedPageName && UUIDsEqual(row.PageDomainID, created.DomainID)) track(ids, row.ID);
    }
  });
  return ids;
}

/**
 * Deletes every record this run owns. Every step is independent — a failed load, save, delete, or
 * lookup is recorded and the remaining steps still run. Returns failure messages (empty = clean).
 */
async function cleanupDbRun(provider, contextUser, created) {
  const failures = [];
  const step = async (label, work) => {
    try {
      await work();
    } catch (error) {
      failures.push(`${label}: ${describeError(error)}`);
    }
  };
  /** Loads a row for cleanup; null when it is already gone. Throws when it exists but cannot be loaded. */
  const loadExisting = async (entityName, id) => {
    const entity = await provider.GetEntityObject(entityName, contextUser);
    if (await entity.Load(id)) return entity;
    const rv = await provider.RunView({ EntityName: entityName, ExtraFilter: `ID='${EscapeSQLString(id)}'`, ResultType: 'simple' }, contextUser);
    if (!rv.Success) throw new Error(`load failed and the existence check failed too (${rv.ErrorMessage})`);
    if ((rv.Results ?? []).length > 0) throw new Error(`load failed though the row exists (${entity.LatestResult?.CompleteMessage ?? 'no detail'})`);
    return null;
  };
  const deleteByID = (entityName, id) => step(`${entityName} ${id}`, async () => {
    const entity = await loadExisting(entityName, id);
    if (entity && !(await entity.Delete())) throw new Error(entity.LatestResult?.CompleteMessage || 'delete failed');
  });
  /** Ledger IDs plus the children of an OWNED parent that `filter` finds; a failed lookup is recorded and the ledger IDs are still returned. */
  const idsWhere = async (entityName, filter, known) => {
    const ids = [...known];
    await step(`${entityName} lookup (${filter})`, async () => {
      const rv = await provider.RunView({ EntityName: entityName, ExtraFilter: filter, ResultType: 'simple' }, contextUser);
      if (!rv.Success) throw new Error(rv.ErrorMessage || 'query failed');
      for (const row of rv.Results ?? []) track(ids, row.ID);
    });
    return ids;
  };
  /** Clears the named FK columns on a row (when set) so the rows it references can be deleted. */
  const unlink = (entityName, id, fields) => step(`${entityName} ${id} unlink`, async () => {
    const entity = await loadExisting(entityName, id);
    if (!entity || fields.every((field) => !entity[field])) return;
    for (const field of fields) entity[field] = null;
    if (!(await entity.Save())) throw new Error(entity.LatestResult?.CompleteMessage || 'save failed');
  });
  /** Deletes the children of an owned parent (`fkField = ownedParentID`) plus any ledger IDs. */
  const deleteChildren = async (entityName, fkField, ownedParentID, known) => {
    for (const id of await idsWhere(entityName, `${fkField}='${EscapeSQLString(ownedParentID)}'`, known)) await deleteByID(entityName, id);
  };

  const pageIDs = await findOwnedPageIDs(provider, contextUser, created, step);
  for (const pageID of pageIDs) {
    await deleteChildren('MJ: Engagement Events', 'SourceRecordID', pageID, []);
    // The page's FKs to its published version and split test block those deletes: unlink first.
    await unlink('MJ: Pages', pageID, ['CurrentPublishedVersionID', 'SplitTestID']);
    await deleteChildren('MJ: Page Versions', 'PageID', pageID, created.VersionIDs);
    await deleteByID('MJ: Pages', pageID);
  }
  if (pageIDs.length === 0) for (const id of created.VersionIDs) await deleteByID('MJ: Page Versions', id);
  if (created.SplitTestID) {
    await deleteChildren('MJ: Engagement Events', 'SplitTestID', created.SplitTestID, []);
    await deleteChildren('MJ: Split Test Variants', 'SplitTestID', created.SplitTestID, created.VariantIDs);
    await deleteByID('MJ: Split Tests', created.SplitTestID);
  }
  // Only a domain this run created; a caller-owned domain (options.PageDomainID) is never in the ledger.
  if (created.DomainID) await deleteByID('MJ: Page Domains', created.DomainID);
  if (created.BrandKitID) {
    // The kit's FK to its current version blocks deleting that version: unlink first.
    await unlink('MJ: Brand Kits', created.BrandKitID, ['CurrentPublishedVersionID']);
    await deleteChildren('MJ: Brand Kit Versions', 'BrandKitID', created.BrandKitID, created.BrandKitVersionIDs);
    await deleteByID('MJ: Brand Kits', created.BrandKitID);
  }
  if (created.BrandID) await deleteByID('MJ: Brands', created.BrandID);
  return failures;
}
