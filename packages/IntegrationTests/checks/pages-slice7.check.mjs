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
 * `runPagesSlice7MultiBrandCheck` serves the two-brand Web Studio world (Northstar Labs on
 * `summit.northstar-demo.example`, Harborline Events on `events.harborline-demo.example`) through the
 * real `PagesEdgeRouter` over HTTP — branded by the real `BrandKitEngine` through the production
 * `DefaultPagesBrandResolver` over seeded `MJ: Brands` / `MJ: Brand Kits` / `MJ: Brand Kit Assets` /
 * `MJ: Brand Kit Versions` rows — and proves dual-domain SSR with BrandKit pin isolation: each domain
 * renders exactly its own pinned kit tokens (no cross-brand bleed), every rendered nav / footer / CTA
 * link followed from both domain roots serves 200, the 10-block Summit spec renders its Variant B / C
 * overrides with no control flash, machine traffic gets the control, domain redirects + response
 * headers apply (protected headers are refused), slugs never cross domains, and publishing
 * Harborline's v2 draft through `BrandKitEngine.PublishBrandKitVersion` — then editing the live kit and
 * its logos — moves the live kit but never changes an already-published page or its pinned snapshot.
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
import { ValidatePageSpec, BlockRegistry, CORE_BLOCK_TYPES, CompileBrandKitCssVariables, RenderPageDocument } from '../../PublicPagesCore/dist/index.js';
import { PagesEdgeRouter, PAGES_MOUNT_PATH, PageUnlockCookieName, PublishPageAction, DefaultPagesBrandResolver, DefaultPagesVisitorResolver, EvaluatePageConsent, MatchDomainRedirect, SanitizeDomainResponseHeaders } from '../../MJServer/dist/pages/index.js';
import { RunWithPagePasswordHashRead } from '../../MJCoreEntitiesServer/dist/index.js';
import { PAGES_WORLD, BuildSummitSpec, PagesWorldBrandResolver, CreateTreatmentAssigner, SeedPagesWorld } from '../world/pages-world.mjs';
import {
  BuildBrandKitVersionAssetSnapshot,
  BuildBrandKitVersionConfiguration,
  BuildPageSpec,
  BuildPageVersionPlan,
  BuildSummitLandingSpec,
  DeterministicUUID,
  ListWebStudioBrands,
  ListWebStudioDomains,
  ListWebStudioSplitTests,
  WEB_STUDIO_WORLD,
} from '../world/web-studio-seed.mjs';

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
    await verifyDbPasswordGate(provider, contextUser, server, path, run.pageID, splitTest.ID);
    return { passed: true, pageID: run.pageID, PinnedBrandKitVersionID: ctx.brand.PinnedVersionID, RenderedPrimary: primary, RenderedPrimaryAfterLiveEdit: afterPrimary, LatestKitPrimary: latestKitPrimary, PasswordGateVerified: true };
  } finally {
    await server.close();
  }
}

/**
 * Verifies the full native per-page password-protection lifecycle against the live SQL Server / PostgreSQL DB:
 * generate memorable password → PasswordHash redacted from RunView → locked GET leaks zero protected content →
 * wrong passcode 401 → valid passcode 303 + HttpOnly cookie → unlocked GET 200 with private/no-store + noindex →
 * password rotation immediately invalidates existing cookie → ClearPassword restores public access.
 */
async function verifyDbPasswordGate(provider, contextUser, server, path, pageID, splitTestID) {
  const setRes = await runAction('Pages: Set Page Password', provider, contextUser, {
    PageID: pageID,
    GenerateMemorable: true,
    PasswordHint: 'Check your printed invite card',
  });
  const generated = out(setRes, 'GeneratedPassword');
  assert.ok(typeof generated === 'string' && /^[A-Z]+-[A-Z0-9]{4}$/.test(generated), `Expected WORD-XXXX generated password, got ${generated}`);
  assert.equal(out(setRes, 'IsPasswordProtected'), true, 'IsPasswordProtected must be true');

  // PasswordHash must be redacted on non-system RunView AND refused in aggregates / filters (C1)
  const rv = await provider.RunView({ EntityName: 'MJ: Pages', ExtraFilter: `ID='${EscapeSQLString(pageID)}'`, Fields: ['ID', 'IsPasswordProtected', 'PasswordHash', 'PasswordHint'], BypassCache: true, ResultType: 'simple' }, contextUser);
  assert.equal(rv.Success, true);
  assert.equal(rv.Results[0]?.IsPasswordProtected, true);
  assert.equal(rv.Results[0]?.PasswordHash ?? null, null, 'PasswordHash must NEVER be returned to non-system RunView callers');

  const aggProbe = await provider.RunView({ EntityName: 'MJ: Pages', ExtraFilter: `ID='${EscapeSQLString(pageID)}'`, Aggregates: [{ expression: 'MAX(PasswordHash)' }], BypassCache: true, ResultType: 'simple' }, contextUser);
  assert.equal(aggProbe.Success, false, 'RunView Aggregate referencing PasswordHash must be refused');

  const filterProbe = await provider.RunView({ EntityName: 'MJ: Pages', ExtraFilter: `PasswordHash IS NOT NULL`, BypassCache: true, ResultType: 'simple' }, contextUser);
  assert.equal(filterProbe.Success, false, 'RunView ExtraFilter referencing PasswordHash must be refused');

  // Unrelated save on a protected page must NOT write PasswordHash into MJ: Record Changes (C2)
  const pageForEdit = await provider.GetEntityObject('MJ: Pages', contextUser);
  assert.equal(await pageForEdit.Load(pageID), true);
  pageForEdit.Name = `${pageForEdit.Name}`;
  pageForEdit.RobotsPolicy = 'Noindex, Nofollow';
  await saveOrThrow(pageForEdit, 'MJ: Pages');
  const rcRows = await provider.RunView({
    EntityName: 'MJ: Record Changes',
    ExtraFilter: `RecordID LIKE '%${EscapeSQLString(pageID)}%'`,
    OrderBy: 'ChangedAt DESC',
    MaxRows: 5,
    BypassCache: true,
    ResultType: 'simple',
  }, contextUser);
  assert.equal(rcRows.Success, true);
  for (const rc of rcRows.Results) {
    assert.ok(!(rc.FullRecordJSON ?? '').includes('scrypt$'), 'MJ: Record Changes FullRecordJSON must never contain scrypt$ PasswordHash');
    assert.ok(!(rc.ChangesJSON ?? '').includes('scrypt$'), 'MJ: Record Changes ChangesJSON must never contain scrypt$ PasswordHash');
  }

  // Locked GET renders BrandKit unlock page with ZERO protected content
  const lockedRes = await fetch(`${server.baseURL}${path}`, { headers: { 'user-agent': BROWSER_UA, cookie: `mj_stv=${splitTestID}:B` } });
  const lockedHtml = await lockedRes.text();
  assert.equal(lockedRes.status, 200);
  assert.ok(lockedHtml.includes('data-password-gate="true"'), 'locked GET must render password gate');
  assert.ok(lockedHtml.includes('Check your printed invite card'), 'locked GET renders PasswordHint');
  assert.equal(renderedPrimary(lockedHtml), PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), 'unlock page inherits pinned BrandKit primary');
  assert.ok(!lockedHtml.includes('Early-bird seats end Friday'), 'locked GET must NOT leak protected variant headline');
  assert.ok(!lockedHtml.includes('Where harbor communities build what is next'), 'locked GET must NOT leak protected body');
  assert.equal(lockedRes.headers.get('cache-control'), 'private, no-store, no-cache, must-revalidate');
  assert.equal(lockedRes.headers.get('x-robots-tag'), 'noindex, nofollow');

  const csrf = /name="_csrf"\s+value="([^"]+)"/.exec(lockedHtml)?.[1];
  assert.ok(csrf, 'unlock page must embed signed _csrf token');
  const origin = new URL(server.baseURL).origin;

  // Wrong passcode returns 401
  const wrongRes = await fetch(`${server.baseURL}${path}/_unlock`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'user-agent': BROWSER_UA, 'content-type': 'application/x-www-form-urlencoded', origin },
    body: new URLSearchParams({ _csrf: csrf, passcode: 'WRONG-PASS' }).toString(),
  });
  assert.equal(wrongRes.status, 401, 'wrong passcode must return 401');

  // Valid passcode returns 303 + HttpOnly cookie
  const unlockRes = await fetch(`${server.baseURL}${path}/_unlock`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'user-agent': BROWSER_UA, 'content-type': 'application/x-www-form-urlencoded', origin },
    body: new URLSearchParams({ _csrf: csrf, passcode: generated }).toString(),
  });
  assert.equal(unlockRes.status, 303, 'valid passcode must return 303 See Other');
  const setCookie = unlockRes.headers.get('set-cookie') ?? '';
  const cookieName = PageUnlockCookieName(pageID);
  assert.ok(setCookie.includes(`${cookieName}=`) && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Lax') && setCookie.includes('Path=/'), 'must set HttpOnly SameSite=Lax Path=/ unlock cookie');
  const cookiePair = new RegExp(`${cookieName}=([^;]+)`).exec(setCookie)?.[0];
  assert.ok(cookiePair, 'unlock cookie value must parse');

  // Unlocked GET returns 200 with protected content + strict private/no-store + noindex
  const unlockedRes = await fetch(`${server.baseURL}${path}`, {
    headers: { 'user-agent': BROWSER_UA, cookie: `${cookiePair}; mj_stv=${splitTestID}:B` },
  });
  const unlockedHtml = await unlockedRes.text();
  assert.equal(unlockedRes.status, 200);
  assert.ok(unlockedHtml.includes('Early-bird seats end Friday'), 'unlocked GET must render protected content');
  assert.equal(unlockedRes.headers.get('cache-control'), 'private, no-store, no-cache, must-revalidate');
  assert.equal(unlockedRes.headers.get('x-robots-tag'), 'noindex, nofollow');

  // Rotating password immediately invalidates the old cookie
  await new Promise((r) => setTimeout(r, 20));
  await runAction('Pages: Set Page Password', provider, contextUser, { PageID: pageID, Password: 'ROTATED-INTEGRATION-CODE' });
  const afterRotateRes = await fetch(`${server.baseURL}${path}`, {
    headers: { 'user-agent': BROWSER_UA, cookie: `${cookiePair}; mj_stv=${splitTestID}:B` },
  });
  const afterRotateHtml = await afterRotateRes.text();
  assert.equal(afterRotateRes.status, 200);
  assert.ok(afterRotateHtml.includes('data-password-gate="true"'), 'old cookie must be invalidated immediately on password rotation');
  assert.ok(!afterRotateHtml.includes('Early-bird seats end Friday'), 'old cookie must not leak protected content');

  // ClearPassword restores public rendering AND actually clears PasswordHash to NULL in DB (H1)
  await runAction('Pages: Set Page Password', provider, contextUser, { PageID: pageID, ClearPassword: true });
  const clearedRow = await RunWithPagePasswordHashRead(async () =>
    provider.RunView({
      EntityName: 'MJ: Pages',
      ExtraFilter: `ID='${EscapeSQLString(pageID)}'`,
      Fields: ['ID', 'IsPasswordProtected', 'PasswordHash'],
      BypassCache: true,
      ResultType: 'simple',
    }, contextUser),
  );
  assert.equal(clearedRow.Success, true);
  assert.equal(clearedRow.Results[0]?.IsPasswordProtected, false, 'IsPasswordProtected must be false after ClearPassword');
  assert.equal(clearedRow.Results[0]?.PasswordHash ?? null, null, 'PasswordHash column must be NULL in DB after ClearPassword');

  const afterClearRes = await fetch(`${server.baseURL}${path}`, { headers: { 'user-agent': BROWSER_UA, cookie: `mj_stv=${splitTestID}:B` } });
  const afterClearHtml = await afterClearRes.text();
  assert.equal(afterClearRes.status, 200);
  assert.ok(afterClearHtml.includes('Early-bird seats end Friday'), 'cleared page must render publicly again');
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


// ---------------------------------------------------------------------------------------------
// Multi-brand / dual-domain SSR over the Web Studio world (Northstar Labs + Harborline Events)
// ---------------------------------------------------------------------------------------------

/** Number of assertion groups `runPagesSlice7MultiBrandCheck` passes on success. */
export const PAGES_SLICE7_MULTI_BRAND_ASSERTIONS = 16;

/** Compiled `--mj-page-primary` (lower-case) of a brand-kit version snapshot. */
export function WebStudioKitPrimary(brandKey, versionNumber) {
  const config = BuildBrandKitVersionConfiguration(brandKey, versionNumber);
  return CompileBrandKitCssVariables({ Style: config.Style, WebTokens: config.WebTokens }).Variables['--mj-page-primary'];
}

const webStudioPageID = (pageKey) => DeterministicUUID(`page:${pageKey}`);
const webStudioBrand = (brandKey) => ListWebStudioBrands().find((b) => b.Key === brandKey);

/**
 * Seeds the Web Studio brands as real BrandKitEngine data: `MJ: Brands`, `MJ: Brand Kits` (live style,
 * editorial configuration and `CurrentPublishedVersionID`), `MJ: Brand Kit Assets` (both logos) and
 * every `MJ: Brand Kit Versions` snapshot (`Configuration` + `AssetSnapshot`).
 */
function seedWebStudioBrandKits(provider) {
  const publishedAt = new Date();
  for (const brand of ListWebStudioBrands()) {
    const published = brand.Versions.find((v) => v.Status === 'Published');
    provider.Insert('MJ: Brands', { ID: brand.Brand.ID, Name: brand.Brand.Name, Slug: brand.Brand.Slug, Status: brand.Brand.Status, WebsiteURL: brand.Brand.WebsiteURL, ParentBrandID: null, CompanyID: null });
    provider.Insert('MJ: Brand Kits', {
      ID: brand.Kit.ID, Name: brand.Kit.Name, Description: brand.Kit.Description, BrandID: brand.Brand.ID, CompanyID: null, IsDefault: brand.Key === 'northstar', Status: brand.Kit.Status,
      Style: JSON.stringify(brand.Kit.Style), GenerationPolicy: JSON.stringify(brand.Kit.GenerationPolicy), NeverInvent: JSON.stringify(brand.Kit.NeverInvent), Configuration: JSON.stringify(brand.Kit.Configuration),
      Voice: null, CurrentPublishedVersionID: published.ID,
    });
    for (const a of brand.Assets) {
      provider.Insert('MJ: Brand Kit Assets', { ID: a.ID, BrandKitID: brand.Kit.ID, Name: a.Name, AssetType: a.AssetType, FileID: DeterministicUUID(a.FileKey), Usage: a.Usage, IsPrimary: a.IsPrimary, Sequence: a.Sequence, IsGenerationReference: a.IsGenerationReference, Configuration: JSON.stringify(a.Configuration) });
    }
    for (const v of brand.Versions) {
      provider.Insert('MJ: Brand Kit Versions', {
        ID: v.ID, BrandKitID: brand.Kit.ID, VersionNumber: v.VersionNumber, Status: v.Status, ChangeSummary: v.ChangeSummary,
        Configuration: JSON.stringify(BuildBrandKitVersionConfiguration(brand.Key, v.VersionNumber)), AssetSnapshot: JSON.stringify(BuildBrandKitVersionAssetSnapshot(brand.Key, v.VersionNumber)),
        PublishedAt: v.Status === 'Draft' ? null : publishedAt, PublishedByUserID: null,
      });
    }
  }
}

/**
 * Seeds the Web Studio world into an in-memory Pages world provider: real brand / kit / asset /
 * kit-version rows (see {@link seedWebStudioBrandKits}), both verified domains, the split tests' arms,
 * and all ten pages with every planned version (SpecJSON + PinnedBrandKitVersionID). Returns
 * `{ PageIDs, PublishedVersionIDs }`.
 */
export function SeedWebStudioPagesWorld(provider) {
  seedWebStudioBrandKits(provider);
  for (const d of ListWebStudioDomains()) {
    provider.Insert('MJ: Page Domains', { ID: d.ID, Hostname: d.Hostname, Status: d.Status, SSLMode: d.SSLMode, VerificationToken: d.VerificationToken, BrandID: webStudioBrand(d.BrandKey).Brand.ID, DefaultPageID: webStudioPageID(d.DefaultPageKey), Configuration: d.Configuration ? JSON.stringify(d.Configuration) : null });
  }
  for (const t of ListWebStudioSplitTests()) {
    provider.Insert('MJ: Split Tests', { ID: t.Test.ID, Name: t.Test.Name, Slug: t.Test.Slug, Status: t.Test.Status, TargetKind: t.Test.TargetKind });
    for (const v of t.Variants) provider.Insert('MJ: Split Test Variants', { ID: v.ID, SplitTestID: t.Test.ID, VariantKey: v.VariantKey, Name: v.Name, IsControl: v.IsControl, IsHoldout: v.IsHoldout === true });
  }
  const published = {};
  for (const page of WEB_STUDIO_WORLD.pages) published[page.Key] = insertWebStudioPage(provider, page);
  return { PageIDs: Object.fromEntries(WEB_STUDIO_WORLD.pages.map((p) => [p.Key, webStudioPageID(p.Key)])), PublishedVersionIDs: published };
}

function insertWebStudioPage(provider, page) {
  const brand = webStudioBrand(page.Brand);
  const domain = ListWebStudioDomains().find((d) => d.Key === page.Domain) ?? null;
  const splitTest = page.SplitTestKey ? ListWebStudioSplitTests().find((t) => t.Key === page.SplitTestKey).Test.ID : null;
  let publishedID = null;
  for (const v of BuildPageVersionPlan().filter((x) => x.PageKey === page.Key)) {
    provider.Insert('MJ: Page Versions', {
      ID: v.ID, PageID: webStudioPageID(page.Key), VersionNumber: v.VersionNumber, Status: v.Status, Title: `${page.Name} · ${brand.Brand.Name}`, MetaDescription: `${page.Name} — synthetic Web Studio demo page.`,
      SpecJSON: JSON.stringify(BuildPageSpec(page.Key, v.VersionNumber)), Configuration: null, PinnedBrandKitVersionID: v.PinnedKitVersion?.ID ?? null, PublishedAt: v.Status === 'Draft' ? null : new Date(),
    });
    if (v.Status === 'Published') publishedID = v.ID;
  }
  provider.Insert('MJ: Pages', {
    ID: webStudioPageID(page.Key), Name: page.Name, Slug: page.Slug, Status: page.Status, PageKind: page.PageKind, PageGoal: page.PageGoal, RobotsPolicy: page.Status === 'Published' ? 'Index, Follow' : 'Noindex, Nofollow',
    PageDomainID: domain?.ID ?? null, ParentPageID: page.Parent ? webStudioPageID(page.Parent) : null, BrandID: brand.Brand.ID, BrandKitID: page.PinKit ? brand.Kit.ID : null, SplitTestID: splitTest,
    CurrentPublishedVersionID: publishedID, Configuration: JSON.stringify({ EnableBeacon: true, ConsentMode: 'jurisdiction_auto' }),
  });
  return publishedID;
}

/**
 * Loads the seeded brand data into the real `BrandKitEngine` bound to `provider` (the process
 * singleton's provider binding is first-wins; callers hand it a fresh binding — see
 * pages-slice7.test.mjs) and proves every non-draft kit version resolves through `ResolveBrandKit`
 * as a pinned snapshot with its own asset snapshot, while drafts never resolve as a pin.
 */
async function bindBrandKitEngine(provider, user) {
  const engine = BrandKitEngine.Instance;
  await engine.Config(true, user, provider);
  assert.equal(engine.ProviderToUse, provider, 'BrandKitEngine must be bound to the Web Studio world provider');
  for (const brand of ListWebStudioBrands()) {
    for (const v of brand.Versions) {
      const resolved = await engine.ResolveBrandKit({ brandKitVersionId: v.ID });
      if (v.Status === 'Draft') {
        assert.equal(resolved, null, `${brand.Key} v${v.VersionNumber}: a draft never resolves as a pin`);
        continue;
      }
      assert.ok(resolved?.IsPinnedVersion, `${brand.Key} v${v.VersionNumber} resolves as a pinned BrandKitEngine snapshot`);
      assert.deepEqual(resolved.AssetSnapshot, BuildBrandKitVersionAssetSnapshot(brand.Key, v.VersionNumber), `${brand.Key} v${v.VersionNumber} AssetSnapshot (primary + dark-mode logos)`);
    }
  }
  return engine;
}

/** Rendered `--mj-<role>` value (lower-cased) from the nonce-protected style, or null. */
function renderedToken(html, name) {
  return new RegExp(`<style nonce="[^"]+">[^<]*--mj-page-${name}:\\s*(#[0-9a-fA-F]{3,8})`).exec(html)?.[1]?.toLowerCase() ?? null;
}

/** Every palette hex a brand's kit versions (and dark mode) can emit, lower-cased. */
function brandHexes(brandKey) {
  const brand = ListWebStudioBrands().find((b) => b.Key === brandKey);
  const values = brand.Versions.flatMap((v) => BuildBrandKitVersionConfiguration(brandKey, v.VersionNumber).Style.Palette.map((c) => c.Value));
  return new Set([...values, ...brand.Kit.DarkModePalette.map((c) => c.Value)].map((v) => v.toLowerCase()));
}

/** Hexes unique to one brand (shared neutrals such as white never count as bleed). */
function uniqueBrandHexes(brandKey, otherKey) {
  const other = brandHexes(otherKey);
  return [...brandHexes(brandKey)].filter((hex) => !other.has(hex) && hex !== '#ffffff');
}

function assertWebStudioSpecsValid() {
  for (const v of BuildPageVersionPlan()) {
    const result = ValidatePageSpec(BuildPageSpec(v.PageKey, v.VersionNumber));
    assert.equal(result.Valid, true, `${v.PageKey} v${v.VersionNumber} spec must validate: ${JSON.stringify(result.Errors)}`);
  }
  const summit = BuildSummitLandingSpec(3);
  assert.equal(summit.Blocks.length, 10, 'the published Summit landing spec has 10 blocks');
  assert.deepEqual(Object.keys(summit.VariantOverrides).sort(), ['B', 'C'], 'Variant B and Variant C overrides ship on the published spec');
}

/**
 * Distinguishing copy of the 6-path team-pass page, per arm: the hero CTA + subheadline each arm's
 * visitor must see on the first byte — and every OTHER arm's visitor must never see.
 */
export function TeamPassesArmCopy() {
  const spec = BuildPageSpec('teams');
  const control = spec.Blocks.find((b) => b.ID === 'hero').Props;
  const copy = { A: [control.CtaLabel, control.Subheadline] };
  for (const [key, override] of Object.entries(spec.VariantOverrides)) copy[key] = [override.BlockPropOverrides.hero.CtaLabel, override.BlockPropOverrides.hero.Subheadline];
  return copy;
}

/** Asserts `html` carries arm `key`'s copy and no other arm's copy (zero control flash, zero arm leakage). */
function assertOnlyArmCopy(html, key, label) {
  for (const [other, phrases] of Object.entries(TeamPassesArmCopy())) {
    for (const phrase of phrases) {
      assert.equal(html.includes(phrase), other === key, `${label}: ${other === key ? 'must render' : 'must never render'} arm ${other} copy '${phrase}'`);
    }
  }
}

/**
 * The 6-path team-pass spec (control A + challengers B–F, one per `teamPasses` arm) validates with no
 * warnings, and the pure renderer gives control A, leader D and invoice path F each their own copy
 * with no flash of any other arm (D hides the stats strip, F hides the FAQ).
 */
function assertTeamPassesSpec() {
  const spec = BuildPageSpec('teams');
  const result = ValidatePageSpec(spec);
  assert.equal(result.Valid, true, `teams spec must validate: ${JSON.stringify(result.Errors)}`);
  assert.deepEqual(result.Warnings, [], 'teams spec has no warnings');
  const arms = ListWebStudioSplitTests().find((t) => t.Key === 'teamPasses').Variants;
  assert.deepEqual(Object.keys(spec.VariantOverrides).sort(), arms.filter((v) => !v.IsControl).map((v) => v.VariantKey), 'one override per challenger arm B–F');
  const render = (key) => RenderPageDocument({ Spec: spec, Title: 'Enterprise Team Passes', VariantKey: key });
  const a = render('A');
  assert.equal(a.AppliedVariantKey, null, 'A is the control layout');
  assertOnlyArmCopy(a.Html, 'A', 'control A');
  const d = render('D');
  assert.equal(d.AppliedVariantKey, 'D');
  assertOnlyArmCopy(d.Html, 'D', 'leader D');
  assert.ok(!d.Html.includes('How team passes work') && d.Html.includes('Seat bundle checkout'), 'D hides the stats strip and re-headlines the checkout');
  assert.equal(d.Title, 'Enterprise Team Passes · Build your bundle');
  const f = render('F');
  assertOnlyArmCopy(f.Html, 'F', 'invoice path F');
  assert.ok(!f.Html.includes('Team pass questions') && f.Html.includes('Invoice request'), 'F hides the FAQ and re-headlines the checkout');
  assert.equal(new Set(['A', 'B', 'C', 'D', 'E', 'F'].map((key) => render(key).Html)).size, 6, 'all six arms render distinct documents');
}

/** Control A, leader D and invoice path F on the live team-pass page, chosen by the sticky cookie — never a flash of another arm. */
async function assertTeamPassesVariants(server) {
  const host = WEB_STUDIO_WORLD.domain.Hostname;
  const testID = WEB_STUDIO_WORLD.teamPassesSplitTest.ID;
  const page = (cookie) => fetchWebStudio(server, `/pages/domain/${host}/team-passes`, { cookie });
  const control = await page(null);
  assert.equal(control.res.status, 200);
  assertOnlyArmCopy(control.html, 'A', 'served control A');
  const d = await page(`mj_stv=${testID}:D`);
  assertOnlyArmCopy(d.html, 'D', 'served leader D');
  assert.ok(d.html.includes('data-variant-key="D"'), 'Variant D stamped on the page');
  assert.ok(d.html.includes('<title>Enterprise Team Passes · Build your bundle</title>'), 'Variant D title override');
  assert.equal(d.res.headers.get('cache-control'), 'private, no-store', 'a split render is never shared-cached');
  const f = await page(`mj_stv=${testID.toLowerCase()}:F`);
  assertOnlyArmCopy(f.html, 'F', 'served invoice path F');
  assert.ok(f.html.includes('data-variant-key="F"') && !f.html.includes('Team pass questions'), 'Variant F stamped, FAQ hidden (cookie test ID compared case-insensitively)');
}

/** Every pinned kit version (and both dark-mode palettes) passes WCAG 2.1 AA; pins never cross brands or pin a draft. */
function assertPinnedKitsAccessible() {
  for (const v of BuildPageVersionPlan().filter((x) => x.PinnedKitVersion)) {
    const brand = ListWebStudioBrands().find((b) => b.Key === v.BrandKey);
    assert.ok(brand.Versions.some((kv) => kv.ID === v.PinnedKitVersion.ID), `${v.PageKey} v${v.VersionNumber} pins its OWN brand's kit`);
    assert.notEqual(v.PinnedKitVersion.Status, 'Draft', `${v.PageKey} v${v.VersionNumber} never pins a draft kit version`);
    const config = BuildBrandKitVersionConfiguration(v.BrandKey, v.PinnedKitVersion.VersionNumber);
    const compiled = CompileBrandKitCssVariables({ Style: config.Style, WebTokens: config.WebTokens });
    assert.equal(compiled.Contrast.PassesAA, true, `${v.PageKey} pinned kit passes WCAG 2.1 AA: ${compiled.Contrast.Warnings.join('; ')}`);
  }
  for (const brand of ListWebStudioBrands()) {
    assert.equal(CompileBrandKitCssVariables({ Style: { Palette: brand.Kit.DarkModePalette } }).Contrast.PassesAA, true, `${brand.Key} dark-mode palette passes AA`);
  }
}

/** Harborline's redirects resolve and its unsafe header override is refused by the edge sanitizer. */
function assertDomainEdgeConfig() {
  const config = WEB_STUDIO_WORLD.secondaryDomain.Configuration;
  assert.deepEqual(MatchDomainRedirect(config.Redirects, '/Workshops-2026/'), { Location: '/pages/domain/events.harborline-demo.example/workshops', StatusCode: 301 });
  assert.equal(MatchDomainRedirect(config.Redirects, '/forum')?.StatusCode, 302);
  assert.equal(MatchDomainRedirect(config.Redirects, '/workshops'), null, 'only configured paths redirect');
  const headers = SanitizeDomainResponseHeaders(config.ResponseHeaders);
  assert.equal(headers['X-Harborline-Edge'], 'demo-edge-1');
  assert.ok(headers['Permissions-Policy'], 'a safe custom header is kept');
  assert.equal(headers['X-Frame-Options'], undefined, 'a protected security header is refused');
}

/** The jurisdiction-aware consent personas agree with the edge consent evaluator. */
function assertConsentPersonas() {
  for (const persona of WEB_STUDIO_WORLD.consentPersonas) {
    const decision = EvaluatePageConsent({
      Configuration: { ConsentMode: 'jurisdiction_auto' }, Cookies: persona.ConsentCookie ? { mj_consent: persona.ConsentCookie } : {}, PrivacySignal: persona.PrivacySignal, CountryCode: persona.CountryCode,
    });
    assert.equal(decision.AnalyticsAllowed, persona.State === 'Granted', `${persona.Key} (${persona.JurisdictionCode}) analytics allowed ⇔ consent Granted (${decision.Reason})`);
  }
}

async function fetchWebStudio(server, path, { cookie, userAgent = BROWSER_UA, redirect = 'follow' } = {}) {
  const res = await fetch(`${server.baseURL}${path}`, { redirect, headers: { 'user-agent': userAgent, ...(cookie ? { cookie } : {}) } });
  return { res, html: await res.text() };
}

/** A domain root serves its brand's page with EXACTLY its pinned primary and none of the other brand's colors. */
async function assertBrandedDomainRoot(server, domainKey, expected) {
  const domain = ListWebStudioDomains().find((d) => d.Key === domainKey);
  const other = domain.BrandKey === 'northstar' ? 'harborline' : 'northstar';
  const { res, html } = await fetchWebStudio(server, `/pages/domain/${domain.Hostname}`);
  assert.equal(res.status, 200, `${domain.Hostname} root must serve 200, got ${res.status}`);
  const primary = renderedToken(html, 'primary');
  assert.equal(primary, expected.Primary, `${domain.Hostname} must render its pinned BrandKit primary (rendered ${primary})`);
  const lower = html.toLowerCase();
  for (const hex of uniqueBrandHexes(other, domain.BrandKey)) assert.ok(!lower.includes(hex), `${domain.Hostname} must not bleed ${other} color ${hex}`);
  assert.ok(!html.includes(ListWebStudioBrands().find((b) => b.Key === other).Brand.Name), `${domain.Hostname} carries no ${other} copy`);
  assert.ok(html.includes(expected.Copy), `${domain.Hostname} renders its own copy`);
  return { res, html, primary };
}

/** Every navigable href a page renders (nav, footer, CTAs, markdown links); in-page `#` anchors excluded. */
function renderedLinks(html) {
  const hrefs = [...html.matchAll(/<a\b[^>]*?\shref="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  return [...new Set(hrefs.filter((href) => !href.startsWith('#')))];
}

/**
 * Follows every rendered link exactly as a browser would — resolved against the URL the page was
 * actually served from (`new URL(href, res.url)`) — and requires HTTP 200 for each.
 */
async function assertRenderedLinksResolve(label, res, html, expectedHost) {
  const links = renderedLinks(html);
  assert.ok(links.length > 0, `${label} renders navigation links`);
  const followed = [];
  for (const href of links) {
    const target = new URL(href, res.url);
    assert.equal(target.origin, new URL(res.url).origin, `${label} link ${href} stays on the edge`);
    const home = `${PAGES_MOUNT_PATH}/domain/${expectedHost}`;
    assert.ok(target.pathname === home || target.pathname.startsWith(`${home}/`), `${label} link ${href} stays on ${expectedHost}`);
    const next = await fetch(target, { headers: { 'user-agent': BROWSER_UA } });
    await next.text();
    assert.equal(next.status, 200, `${label} link ${href} → ${target.pathname} must serve 200, got ${next.status}`);
    followed.push(target.pathname);
  }
  return followed;
}

/**
 * From BOTH domain roots (served at `/pages/domain/<host>`, no trailing slash) and their sub-pages,
 * every rendered nav / footer / CTA link resolves and serves 200. Also proves why the links are
 * domain-safe paths: a bare relative slug resolved from a domain root would have 404'd.
 */
async function assertDomainLinksNavigable(server) {
  const followed = {};
  for (const domain of ListWebStudioDomains()) {
    const pages = [`/pages/domain/${domain.Hostname}`, ...WEB_STUDIO_WORLD.pages.filter((p) => p.Domain === domain.Key && p.Status === 'Published').map((p) => `/pages/domain/${domain.Hostname}/${p.Slug}`)];
    for (const path of pages) {
      const { res, html } = await fetchWebStudio(server, path);
      assert.equal(res.status, 200, `${path} must serve 200`);
      followed[path] = await assertRenderedLinksResolve(path, res, html, domain.Hostname);
    }
    const root = await fetchWebStudio(server, `/pages/domain/${domain.Hostname}`);
    const sibling = WEB_STUDIO_WORLD.pages.find((p) => p.Domain === domain.Key && p.Key !== domain.DefaultPageKey && p.Status === 'Published');
    const naive = new URL(sibling.Slug, root.res.url);
    const broken = await fetch(naive, { headers: { 'user-agent': BROWSER_UA } });
    await broken.text();
    assert.equal(broken.status, 404, `a bare relative '${sibling.Slug}' from the ${domain.Hostname} root resolves to ${naive.pathname} and 404s — the regression the domain-safe links prevent`);
  }
  return followed;
}

/** Control, B and C on the 10-block Summit page, chosen by the sticky cookie — never a flash of another arm. */
async function assertSummitVariants(server) {
  const host = WEB_STUDIO_WORLD.domain.Hostname;
  const heroTestID = WEB_STUDIO_WORLD.splitTest.ID;
  const page = (cookie) => fetchWebStudio(server, `/pages/domain/${host}/summit-2027`, { cookie });
  const control = await page(null);
  assert.equal(control.res.status, 200);
  assert.equal((control.html.match(/data-block-type="/g) ?? []).length, 10, 'all 10 Summit blocks render for the control');
  assert.ok(control.html.includes('Reserve your seat') && !control.html.includes('Save my early-bird seat') && !control.html.includes('Price a team pass'), 'control renders only control copy');
  const b = await page(`mj_stv=${heroTestID}:B`);
  assert.ok(b.html.includes('Save my early-bird seat') && b.html.includes('Lock in early-bird pricing'), 'Variant B copy on first byte');
  assert.ok(!b.html.includes('Reserve your seat'), 'no control flash under Variant B');
  assert.ok(b.html.includes('data-variant-key="B"'), 'Variant B stamped on the page');
  assert.equal(b.res.headers.get('cache-control'), 'private, no-store', 'a split render is never shared-cached');
  const c = await page(`mj_stv=${heroTestID.toLowerCase()}:C`);
  assert.ok(c.html.includes('Price a team pass') && c.html.includes('Bring your whole team to Summit 2027'), 'Variant C copy on first byte (cookie test ID compared case-insensitively)');
  assert.ok(!c.html.includes('Reserve your seat') && !c.html.includes('Build what is next, together'), 'no control flash under Variant C');
  assert.ok(!c.html.includes('x-countdown') && (c.html.match(/data-block-type="/g) ?? []).length === 9, 'Variant C hides the countdown island');
  assert.ok(c.html.includes('<title>Northstar Summit 2027 · Team passes</title>'), 'Variant C title override');
}

/** A BotEventClassifier-flagged request with a B cookie still gets the control, and its view is recorded as machine traffic. */
async function assertMachineGetsControl(server, provider) {
  const host = WEB_STUDIO_WORLD.domain.Hostname;
  const before = provider.Rows('MJ: Engagement Events').length;
  const crawl = await fetchWebStudio(server, `/pages/domain/${host}/summit-2027`, { cookie: `mj_stv=${WEB_STUDIO_WORLD.splitTest.ID}:B`, userAgent: WEB_STUDIO_WORLD.crawler.UserAgent });
  assert.equal(crawl.res.status, 200);
  assert.ok(crawl.html.includes('Reserve your seat') && !crawl.html.includes('Save my early-bird seat'), 'machine traffic is never put in a treatment arm');
  await server.router.WhenIdle();
  const recorded = provider.Rows('MJ: Engagement Events').slice(before);
  assert.ok(recorded.length > 0 && recorded.every((e) => e.IsMachineEvent === true), 'the crawler page view is persisted with IsMachineEvent = true');
  assert.ok(recorded.every((e) => !e.SplitTestVariantID), 'machine page views are never attributed to an arm');
}

/** Redirects + headers apply on Harborline only; slugs and drafts never cross domains. */
async function assertDomainRoutingIsolation(server) {
  const ns = WEB_STUDIO_WORLD.domain.Hostname;
  const hb = WEB_STUDIO_WORLD.secondaryDomain.Hostname;
  const moved = await fetchWebStudio(server, `/pages/domain/${hb}/workshops-2026`, { redirect: 'manual' });
  assert.equal(moved.res.status, 301);
  assert.equal(moved.res.headers.get('location'), '/pages/domain/events.harborline-demo.example/workshops');
  const forum = await fetchWebStudio(server, `/pages/domain/${hb}/forum`, { redirect: 'manual' });
  assert.equal(forum.res.status, 302);
  const workshops = await fetchWebStudio(server, `/pages/domain/${hb}/workshops`);
  assert.equal(workshops.res.headers.get('x-harborline-edge'), 'demo-edge-1', 'domain custom header applied');
  assert.notEqual(workshops.res.headers.get('x-frame-options'), 'ALLOWALL', 'a domain can never weaken the frame policy');
  const teams = await fetchWebStudio(server, `/pages/domain/${ns}/team-passes`);
  assert.equal(teams.res.status, 200, 'a published child page serves on its own domain');
  assert.equal(teams.res.headers.get('x-harborline-edge'), null, 'Harborline headers never leak onto Northstar');
  assert.equal(renderedToken(teams.html, 'primary'), WebStudioKitPrimary('northstar', 3));
  for (const [host, slug] of [[ns, 'workshops'], [ns, 'leadership-forum'], [hb, 'team-passes'], [hb, 'summit-2027'], [ns, 'speak']]) {
    assert.equal((await fetchWebStudio(server, `/pages/domain/${host}/${slug}`)).res.status, 404, `${host}/${slug} must 404 (foreign-domain slug or draft)`);
  }
}

/**
 * Renders both published Harborline pages, requires each to render EXACTLY the pinned v1 primary
 * (`${when}` names the event the pin must survive) and none of the `forbidden` values, and returns
 * `{ [slug]: renderedPrimary }`.
 */
async function assertHarborlinePagesKeepPin(server, when, forbidden) {
  const pinned = WebStudioKitPrimary('harborline', 1);
  const rendered = {};
  for (const slug of ['workshops', 'leadership-forum']) {
    const { res, html } = await fetchWebStudio(server, `/pages/domain/${WEB_STUDIO_WORLD.secondaryDomain.Hostname}/${slug}`);
    assert.equal(res.status, 200);
    rendered[slug] = renderedToken(html, 'primary');
    assert.equal(rendered[slug], pinned, `published page must keep the pinned BrandKit snapshot color ${when} (${slug} rendered ${rendered[slug]})`);
    for (const value of forbidden) assert.ok(!html.toLowerCase().includes(value.toLowerCase()), `${slug} never renders ${value} ${when}`);
  }
  return rendered;
}

/**
 * Publishes Harborline's v2 DRAFT through the real `BrandKitEngine.PublishBrandKitVersion` (the engine
 * snapshots the draft into a new Published version, supersedes v1 and moves the kit's
 * `CurrentPublishedVersionID`) and proves BOTH sides: the live kit now resolves to the v2 palette,
 * while every already-published Harborline page still renders its pinned v1 snapshot.
 */
async function assertPinnedSnapshotSurvivesKitPublish(server, provider, user, engine) {
  const kit = WEB_STUDIO_WORLD.secondaryBrandKit;
  const [v1, v2] = WEB_STUDIO_WORLD.secondaryBrandKitVersions;
  const pinned = WebStudioKitPrimary('harborline', 1);
  const latest = WebStudioKitPrimary('harborline', 2);
  assert.notEqual(pinned, latest, 'the draft really changes the primary');
  const published = await engine.PublishBrandKitVersion({ brandKitId: kit.ID, sourceDraftVersionId: v2.ID, publishedByUser: user, provider, changeSummary: 'Publish the Harborline autumn draft (v2)' });
  assert.equal(published.Success, true, `BrandKitEngine.PublishBrandKitVersion failed: ${published.ErrorMessage}`);
  assert.equal(published.SupersededVersionIDs.length, 1);
  assert.ok(UUIDsEqual(published.SupersededVersionIDs[0], v1.ID), 'publishing supersedes the previously published v1');
  const kitRow = provider.Rows('MJ: Brand Kits').find((r) => UUIDsEqual(r.ID, kit.ID));
  assert.ok(UUIDsEqual(kitRow.CurrentPublishedVersionID, published.Version.ID), 'the kit now points at the new published version');
  assert.equal(provider.Rows('MJ: Brand Kit Versions').find((r) => UUIDsEqual(r.ID, v1.ID)).Status, 'Superseded');
  const live = await engine.ResolveBrandKit({ brandKitId: kit.ID });
  assert.ok(UUIDsEqual(live?.BrandKitVersion?.ID, published.Version.ID), 'the live kit resolves to the newly published version');
  assert.equal(primaryOf(live.Style)?.toLowerCase(), latest, `the live kit renders the published v2 primary ${latest}`);
  assert.deepEqual(live.AssetSnapshot, BuildBrandKitVersionAssetSnapshot('harborline', 2), 'the new version carries the draft\'s asset snapshot');
  const rendered = await assertHarborlinePagesKeepPin(server, 'after the kit publish', [latest]);
  return { Pinned: pinned, Latest: latest, Rendered: rendered, PublishedVersionID: published.Version.ID, LivePrimary: primaryOf(live.Style).toLowerCase() };
}

/** A hex no Web Studio palette uses — the live kit is edited to it after publication. */
const LIVE_EDIT_PRIMARY = '#7C2D12';

/**
 * After publication, edits the LIVE Harborline kit deeply (nested palette entry, typography, web
 * tokens) and both logo asset rows (public URL + alt text), reloads `BrandKitEngine`, and proves the
 * pinned v1 snapshot, the newly published version and every pinned page are untouched.
 */
async function assertPinnedSnapshotSurvivesLiveEdits(server, provider, user, engine, publishedVersionID) {
  const kit = WEB_STUDIO_WORLD.secondaryBrandKit;
  const [v1] = WEB_STUDIO_WORLD.secondaryBrandKitVersions;
  const kitRow = provider.Rows('MJ: Brand Kits').find((r) => UUIDsEqual(r.ID, kit.ID));
  const style = JSON.parse(kitRow.Style);
  style.Palette.find((c) => c.Name === 'Primary').Value = LIVE_EDIT_PRIMARY;
  style.Typography[0].FontFamily = 'Impact';
  kitRow.Style = JSON.stringify(style);
  const configuration = JSON.parse(kitRow.Configuration);
  configuration.WebTokens.ButtonStyle = 'pill';
  kitRow.Configuration = JSON.stringify(configuration);
  for (const asset of provider.Rows('MJ: Brand Kit Assets').filter((r) => UUIDsEqual(r.BrandKitID, kit.ID))) {
    asset.Configuration = JSON.stringify({ ...JSON.parse(asset.Configuration), PublicURL: 'data:image/svg+xml;base64,ZWRpdGVk', AltText: 'edited after publish' });
  }
  await engine.Config(true, user, provider);
  const pinned = await engine.ResolveBrandKit({ brandKitVersionId: v1.ID });
  assert.equal(primaryOf(pinned.Style)?.toLowerCase(), WebStudioKitPrimary('harborline', 1), 'the pinned v1 palette is untouched by live edits');
  assert.equal(pinned.Style.Typography[0].FontFamily, 'Georgia', 'the pinned v1 typography is untouched by live edits');
  assert.deepEqual(pinned.AssetSnapshot, BuildBrandKitVersionAssetSnapshot('harborline', 1), 'the pinned v1 logos are untouched by asset edits');
  const newest = await engine.ResolveBrandKit({ brandKitVersionId: publishedVersionID });
  assert.deepEqual(newest.AssetSnapshot, BuildBrandKitVersionAssetSnapshot('harborline', 2), 'the freshly published snapshot is untouched by asset edits too');
  assert.equal(primaryOf(newest.Style)?.toLowerCase(), WebStudioKitPrimary('harborline', 2));
  return assertHarborlinePagesKeepPin(server, 'after live kit + logo edits', [LIVE_EDIT_PRIMARY, 'ZWRpdGVk']);
}

function startWebStudioServer(provider, user, options) {
  return StartPagesServer({
    CreateRequestContext: async () => ({ Provider: provider, ContextUser: user }),
    // The production resolver: a pinned version renders ONLY from its BrandKitEngine snapshot.
    BrandResolver: options.BrandResolver ?? new DefaultPagesBrandResolver(),
    // No visitor rows: the sticky assignment cookie selects the arm deterministically.
    VisitorResolver: { ResolveVisitor: async () => ({ VisitorID: null, VisitorKeyToSet: null }) },
    SplitTestAssigner: { Assign: async () => { throw new Error('assignment is not expected without a visitor'); } },
    BeaconURL: '/pages/_beacon',
  });
}

/**
 * Offline multi-brand / dual-domain check over the Web Studio world, through the real
 * `BrandKitEngine` and `DefaultPagesBrandResolver`. `world` is a fresh SQL-dialect Pages world
 * (`CreateSqlDialectPagesProvider`) whose provider the caller has made the engine's binding;
 * `options.BrandResolver` overrides the production resolver (tests use it to prove the check rejects
 * a resolver that bleeds brands, pins the wrong version, or follows the live kit).
 */
export async function runPagesSlice7MultiBrandCheck(world, options = {}) {
  const { Provider: provider, User: user } = world;
  SeedWebStudioPagesWorld(provider);
  let assertionsPassed = 0;
  const pass = () => assertionsPassed++;
  assertWebStudioSpecsValid();
  pass();
  assertTeamPassesSpec();
  pass();
  assertPinnedKitsAccessible();
  pass();
  assertDomainEdgeConfig();
  pass();
  assertConsentPersonas();
  pass();
  const engine = await bindBrandKitEngine(provider, user);
  pass();
  const server = await startWebStudioServer(provider, user, options);
  try {
    const northstar = await assertBrandedDomainRoot(server, 'northstar', { Primary: WebStudioKitPrimary('northstar', 3), Copy: 'Build what is next, together' });
    pass();
    const harborline = await assertBrandedDomainRoot(server, 'harborline', { Primary: WebStudioKitPrimary('harborline', 1), Copy: 'Hands-on workshops by the water' });
    assert.notEqual(renderedToken(harborline.html, 'primary'), WebStudioKitPrimary('harborline', 2), 'Harborline renders its pinned v1, never the live draft v2');
    assert.equal(harborline.res.headers.get('x-harborline-edge'), 'demo-edge-1');
    pass();
    assert.notEqual(northstar.primary, harborline.primary, 'two brands, two pinned primaries');
    pass();
    const links = await assertDomainLinksNavigable(server);
    pass();
    await assertSummitVariants(server);
    pass();
    await assertTeamPassesVariants(server);
    pass();
    await assertMachineGetsControl(server, provider);
    pass();
    await assertDomainRoutingIsolation(server);
    pass();
    const afterPublish = await assertPinnedSnapshotSurvivesKitPublish(server, provider, user, engine);
    pass();
    const afterLiveEdits = await assertPinnedSnapshotSurvivesLiveEdits(server, provider, user, engine, afterPublish.PublishedVersionID);
    pass();
    return { passed: true, assertionsPassed, NorthstarPrimary: northstar.primary, HarborlinePrimary: harborline.primary, LinksFollowed: links, HarborlineAfterKitPublish: afterPublish, HarborlineAfterLiveEdits: afterLiveEdits };
  } finally {
    await server.close();
  }
}
