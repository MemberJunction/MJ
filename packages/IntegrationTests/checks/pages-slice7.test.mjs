import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { UserInfo } from '../../MJCore/dist/index.js';
import { CreatePagesWorldProvider, CreateSqlDialectPagesProvider, CountSeededPagesWorldRecords, SeedPagesWorld } from '../world/pages-world.mjs';
import {
  runPagesSlice7Check,
  runPagesSlice7DbCheck,
  runPagesSlice7MultiBrandCheck,
  SeedWebStudioPagesWorld,
  StartPagesServer,
  WebStudioKitPrimary,
  PAGES_SLICE7_MULTI_BRAND_ASSERTIONS,
  TeamPassesArmCopy,
  PAGES_SLICE7_PINNED_PRIMARY,
  PAGES_SLICE7_LIVE_EDIT_PRIMARY,
} from './pages-slice7.check.mjs';
import { BuildBrandKitVersionAssetSnapshot, BuildBrandKitVersionConfiguration, BuildPageVersionPlan, ListWebStudioDomains, WEB_STUDIO_WORLD } from '../world/web-studio-seed.mjs';
import { DefaultPagesBrandResolver, ToPageBrandResolution } from '../../MJServer/dist/pages/index.js';
import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { BrandKitEngine } from '../../MJCoreEntities/dist/index.js';

/** Every entity the DB check writes; each must be empty after a run, pass or fail. */
const DB_CHECK_ENTITIES = ['MJ: Pages', 'MJ: Page Versions', 'MJ: Page Domains', 'MJ: Engagement Events', 'MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Brands', 'MJ: Brand Kits', 'MJ: Brand Kit Versions'];

/** The SQL dialects the DB check must pass on, mirroring the real SQL Server + PostgreSQL providers. */
const DIALECTS = ['sqlserver', 'postgresql'];

/** Generated slug shape: `summit-` + the first 8 hex chars of a UUID (see `lifecycle` in the check). */
const SLUG_LOOKUP = /^Slug='(summit-[0-9a-f]{8})' AND (?:PageDomainID='([^']+)'|PageDomainID IS NULL)$/;

/** Upper bound for checks that must fail fast (a listen error must reject, never hang the run). */
const FAIL_FAST_TIMEOUT_MS = 10_000; // generous for a loopback-only in-memory run that takes ~20ms

/**
 * The live database test needs a configured database AND an explicit opt-in, so `node --test` on a
 * developer machine never writes to whatever `DB_DATABASE` happens to point at.
 */
const LIVE_DB_SKIP_REASON = !process.env.DB_DATABASE
  ? 'DB_DATABASE is not set — no integration database configured (set DB_PLATFORM/DB_HOST/DB_PORT/DB_DATABASE/DB_USERNAME/DB_PASSWORD and MJ_INTEGRATION_TEST=1 to run against a real SQL Server or PostgreSQL provider)'
  : process.env.MJ_INTEGRATION_TEST !== '1'
    ? 'MJ_INTEGRATION_TEST=1 is not set — the live Pages check writes (and then deletes) fixture rows, so it only runs when explicitly enabled'
    : false;

function assertNothingLeaked(provider) {
  for (const entityName of DB_CHECK_ENTITIES) {
    assert.equal(provider.Rows(entityName).length, 0, `${entityName} left behind: ${JSON.stringify(provider.Rows(entityName).map((r) => r.ID))}`);
  }
}

/**
 * `BrandKitEngine` is a process singleton whose provider binding is first-wins (BaseEngine.SetProvider),
 * as on a real server where one database provider owns it. Like brand-core-slice1.test.mjs, unbind it
 * so each test's fresh SQL-dialect provider owns the engine for that test.
 */
function resetBrandKitEngineBinding() {
  const engine = BrandKitEngine.Instance;
  engine._provider = undefined;
  engine._loaded = false;
}

/** A fresh SQL-dialect world (own InstanceConnectionString, FK enforcement, TransactionGroup) that owns BrandKitEngine. */
function freshDialectWorld(PlatformKey = 'sqlserver') {
  resetBrandKitEngineBinding();
  return CreateSqlDialectPagesProvider({ UserInfo, PlatformKey });
}

const failedView = (message) => ({ Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: message });

/**
 * Wraps `provider.RunView` so that the FIRST slug lookup Create runs (`FindPageBySlug`) calls
 * `inject(slug, domainID)` before the lookup executes — i.e. a foreign page appears right before
 * the create action checks for conflicts.
 */
function injectBeforeSlugLookup(provider, inject) {
  const original = provider.RunView;
  const state = { Fired: false };
  provider.RunView = async (params, user) => {
    const match = params.EntityName === 'MJ: Pages' ? SLUG_LOOKUP.exec(params.ExtraFilter ?? '') : null;
    if (match && !state.Fired) {
      state.Fired = true;
      inject(match[1], match[2] ?? null);
    }
    return original(params, user);
  };
  return state;
}

/** Inserts a foreign (not run-owned) Published page with a Published version, as another user would have. */
function insertForeignPublishedPage(provider, { Name, Slug, PageDomainID }) {
  const page = provider.Insert('MJ: Pages', {
    Name, Slug, Status: 'Published', PageKind: 'Landing', PageGoal: 'CTA Click', RobotsPolicy: 'Index, Follow',
    PageDomainID, ParentPageID: null, BrandID: null, BrandKitID: null, SplitTestID: null, Configuration: null,
  });
  const version = provider.Insert('MJ: Page Versions', {
    PageID: page.ID, VersionNumber: 1, Status: 'Published', Title: Name, MetaDescription: null,
    SpecJSON: JSON.stringify({ SchemaVersion: 1, Blocks: [] }), Configuration: null, PinnedBrandKitVersionID: null, PublishedAt: new Date(),
  });
  page.CurrentPublishedVersionID = version.ID;
  return { PageID: page.ID, VersionID: version.ID };
}

function assertRowSurvives(provider, entityName, id, label) {
  assert.ok(provider.Rows(entityName).some((r) => r.ID === id), `${label} must survive cleanup`);
}

/** Binds a loopback TCP port and keeps it busy until `release()` is called. */
async function occupyLoopbackPort() {
  const blocker = createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', resolve);
  });
  return { Port: blocker.address().port, release: () => new Promise((resolve) => blocker.close(resolve)) };
}

describe('MJ Pages (Slice 7) Cross-Stack Integration Suite', () => {
  it('seeds a realistic world', () => {
    const world = CreatePagesWorldProvider({ UserInfo });
    SeedPagesWorld(world.Provider);
    assert.ok(CountSeededPagesWorldRecords(world.Provider) >= 6);
  });

  it('runs create → clone variant → publish (BrandKit pin) → domain SSR → flicker-free split → beacon → metrics', async () => {
    const report = await runPagesSlice7Check(CreatePagesWorldProvider({ UserInfo }));
    assert.equal(report.passed, true);
    assert.equal(report.assertionsPassed, 6);
  });

  for (const platform of DIALECTS) {
    it(`[${platform}] DB lifecycle check pins a real branded fixture through a TransactionGroup publish, requires 200 + exact pinned color + variant HTML + persisted events + metrics on its own domain, survives a live kit edit, and cleans up every row`, async () => {
      const world = freshDialectWorld(platform);
      const createGroup = world.Provider.CreateTransactionGroup;
      let transactionGroups = 0;
      world.Provider.CreateTransactionGroup = async () => {
        transactionGroups++;
        return createGroup();
      };
      const report = await runPagesSlice7DbCheck(world.Provider, world.User);
      assert.equal(report.passed, true);
      assert.equal(transactionGroups, 2, 'BrandKitEngine published the snapshot AND the live edit through the provider TransactionGroup');
      assert.equal(report.check, 'pages-slice7');
      assert.equal(report.platform, platform, 'the SQL-dialect provider path ran');
      if (platform === 'postgresql') assert.equal(report.pageID, report.pageID.toLowerCase(), 'PostgreSQL-cased UUIDs flowed through');
      else assert.equal(report.pageID, report.pageID.toUpperCase(), 'SQL Server-cased UUIDs flowed through');
      assert.equal(report.RenderedPrimary, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), 'exact pinned primary rendered');
      assert.equal(report.LatestKitPrimary, PAGES_SLICE7_LIVE_EDIT_PRIMARY, 'the live kit really changed after publish');
      assert.equal(report.RenderedPrimaryAfterLiveEdit, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), 'published page still serves the pinned snapshot');
      assert.ok(report.PinnedBrandKitVersionID, 'snapshot ID reported');
      assertNothingLeaked(world.Provider);
    });
  }

  it('the SQL-dialect provider enforces foreign keys and rejects unparseable filters like a database', async () => {
    const { Provider: provider } = freshDialectWorld();
    const domain = provider.Insert('MJ: Page Domains', { Hostname: 'fk.integration.test', Status: 'Verified', BrandID: null, DefaultPageID: null });
    provider.Insert('MJ: Pages', { Name: 'FK child', Slug: 'fk-child', PageDomainID: domain.ID });
    const entity = await provider.GetEntityObject('MJ: Page Domains');
    assert.equal(await entity.Load(domain.ID), true);
    assert.equal(await entity.Delete(), false, 'a referenced parent cannot be deleted');
    assert.match(entity.LatestResult.CompleteMessage, /REFERENCE constraint on MJ: Pages\.PageDomainID/);
    const bad = await provider.RunView({ EntityName: 'MJ: Pages', ExtraFilter: "Slug LIKE 'fk%'" });
    assert.equal(bad.Success, false, 'an unsupported clause fails instead of matching every row');
    const quoted = await provider.RunView({ EntityName: 'MJ: Pages', ExtraFilter: `[Slug]='fk-child' AND "PageDomainID"='${domain.ID.toLowerCase()}'` });
    assert.equal(quoted.Results.length, 1, 'bracket / double-quote identifiers and case-insensitive UUIDs both resolve');
  });

  it('DB lifecycle check rejects a router that follows the live kit instead of the pinned snapshot', async () => {
    const world = freshDialectWorld();
    // Broken resolver: ignores PinnedBrandKitVersionID and renders whatever the kit currently resolves to.
    const followLatest = {
      async Resolve({ Page }) {
        const live = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: Page.BrandKitID });
        return live ? { Style: live.Style, WebTokens: live.WebTokens, BrandKitVersionID: live.BrandKitVersion?.ID ?? null } : null;
      },
    };
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User, { BrandResolver: followLatest }), /must keep the pinned BrandKit snapshot color/);
    assertNothingLeaked(world.Provider);
  });

  it('DB lifecycle check never accepts a 404 after publishing', async () => {
    const world = freshDialectWorld();
    const original = world.Provider.RunView;
    // Sabotage: slug lookups find nothing, so the freshly published page answers 404.
    world.Provider.RunView = async (params, user) => (params.EntityName === 'MJ: Pages' ? { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' } : original(params, user));
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /must serve 200, got 404/);
    world.Provider.RunView = original;
    assertNothingLeaked(world.Provider);
  });

  it('DB check cleanup unlinks the published version before deleting versions and reports failed deletes', async () => {
    const world = freshDialectWorld();
    const original = world.Provider.GetEntityObject;
    world.Provider.GetEntityObject = async (name, user) => {
      const entity = await original(name, user);
      if (name === 'MJ: Split Tests') entity.Delete = async () => false;
      return entity;
    };
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /cleanup failed: MJ: Split Tests/);
    assert.equal(world.Provider.Rows('MJ: Pages').length, 0);
    assert.equal(world.Provider.Rows('MJ: Page Versions').length, 0);
    assert.equal(world.Provider.Rows('MJ: Split Tests').length, 1, 'only the record whose delete failed remains');
    for (const entityName of ['MJ: Split Test Variants', 'MJ: Page Domains', 'MJ: Brands', 'MJ: Brand Kits', 'MJ: Brand Kit Versions']) {
      assert.equal(world.Provider.Rows(entityName).length, 0, `a failed delete never skips later cleanup (${entityName})`);
    }
  });

  it('a clone failure after the page was created still cleans up the page, its draft, the split test, the domain, and the brand fixture', async () => {
    const world = freshDialectWorld();
    const original = world.Provider.RunView;
    let armed = true;
    // One-shot sabotage: the clone action's version lookup fails; cleanup's own lookups succeed.
    world.Provider.RunView = async (params, user) => {
      if (armed && params.EntityName === 'MJ: Page Versions') {
        armed = false;
        return failedView('injected version lookup failure');
      }
      return original(params, user);
    };
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /Clone Page As Split Variant failed/);
    assert.equal(armed, false, 'the sabotage actually fired');
    assertNothingLeaked(world.Provider);
  });

  it('a clone failure whose version lookups keep failing is cleaned up from the ledger and reports both the primary and the cleanup failure', async () => {
    const world = freshDialectWorld();
    const original = world.Provider.RunView;
    world.Provider.RunView = async (params, user) => (params.EntityName === 'MJ: Page Versions' ? failedView('version catalog offline') : original(params, user));
    const error = await runPagesSlice7DbCheck(world.Provider, world.User).then(() => null, (e) => e);
    assert.ok(error instanceof AggregateError, 'primary + cleanup failures are reported together');
    assert.match(error.message, /Clone Page As Split Variant failed/, 'the primary failure leads the message');
    assert.match(error.message, /cleanup failed: MJ: Page Versions lookup/, 'the cleanup failure is reported too');
    assert.match(String(error.cause?.message), /Clone Page As Split Variant failed/, 'the primary failure is the cause');
    assertNothingLeaked(world.Provider);
  });

  it('a publish failure still cleans up the page, its versions, the split test, the domain, and the brand fixture', async () => {
    const world = freshDialectWorld();
    const original = world.Provider.GetEntityObject;
    let fired = false;
    // Sabotage: pointing the page at the newly published version fails.
    world.Provider.GetEntityObject = async (name, user) => {
      const entity = await original(name, user);
      if (name === 'MJ: Pages') {
        const save = entity.Save;
        entity.Save = async () => {
          if (entity.Status !== 'Published') return save();
          fired = true;
          entity.LatestResult = { CompleteMessage: 'injected page save failure' };
          return false;
        };
      }
      return entity;
    };
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /Publish Page failed/);
    assert.equal(fired, true, 'the sabotage actually fired');
    assertNothingLeaked(world.Provider);
  });

  it('SLUG_CONFLICT on the run domain: a pre-existing same-slug page and its Published version survive cleanup (never discovered by slug)', async () => {
    const world = freshDialectWorld();
    let foreign = null;
    const sabotage = injectBeforeSlugLookup(world.Provider, (slug, domainID) => {
      foreign = insertForeignPublishedPage(world.Provider, { Name: 'Existing partner summit page', Slug: slug, PageDomainID: domainID });
    });
    const error = await runPagesSlice7DbCheck(world.Provider, world.User).then(() => null, (e) => e);
    assert.equal(sabotage.Fired, true, 'the foreign page was injected right before Create looked up the slug');
    assert.ok(error, 'the check fails');
    assert.match(error.message, /Create Page From Brief failed: SLUG_CONFLICT/, 'Create refused the taken slug');
    assertRowSurvives(world.Provider, 'MJ: Pages', foreign.PageID, 'the pre-existing page');
    assertRowSurvives(world.Provider, 'MJ: Page Versions', foreign.VersionID, "the pre-existing page's Published version");
    const survivor = world.Provider.Rows('MJ: Pages').find((r) => r.ID === foreign.PageID);
    assert.equal(survivor.CurrentPublishedVersionID, foreign.VersionID, 'the foreign page was not even unlinked');
    assert.equal(world.Provider.Rows('MJ: Pages').length, 1, 'no other page exists');
    // The foreign page still references the run's domain (and through it, the run's brand), so the
    // database refuses those two deletes; cleanup reports that instead of touching the foreign rows.
    assert.ok(error instanceof AggregateError, 'blocked owned deletes are reported with the primary failure');
    assert.match(error.message, /MJ: Page Domains .*REFERENCE constraint on MJ: Pages\.PageDomainID/);
    for (const entityName of ['MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Brand Kits', 'MJ: Brand Kit Versions', 'MJ: Engagement Events']) {
      assert.equal(world.Provider.Rows(entityName).length, 0, `${entityName} owned by the run is still cleaned up`);
    }
  });

  it('SLUG_CONFLICT on a caller-owned domain: the pre-existing page, its version, and the domain all survive; every run-owned row is removed', async () => {
    const world = freshDialectWorld();
    const shared = world.Provider.Insert('MJ: Page Domains', { Hostname: 'events.partner.integration.test', Status: 'Verified', SSLMode: 'Reverse Proxy', BrandID: null, DefaultPageID: null, Configuration: null });
    let foreign = null;
    injectBeforeSlugLookup(world.Provider, (slug, domainID) => {
      foreign = insertForeignPublishedPage(world.Provider, { Name: 'Existing partner summit page', Slug: slug, PageDomainID: domainID });
    });
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User, { PageDomainID: shared.ID, Hostname: shared.Hostname }), (error) => {
      assert.ok(!(error instanceof AggregateError), `cleanup itself is clean: ${error.message}`);
      assert.match(error.message, /SLUG_CONFLICT/);
      return true;
    });
    assert.ok(foreign && foreign.PageID, 'the foreign page was injected');
    assert.ok(world.Provider.Rows('MJ: Pages')[0]?.PageDomainID === shared.ID, 'the foreign page is on the caller-owned domain');
    assertRowSurvives(world.Provider, 'MJ: Pages', foreign.PageID, 'the pre-existing page');
    assertRowSurvives(world.Provider, 'MJ: Page Versions', foreign.VersionID, "the pre-existing page's Published version");
    assertRowSurvives(world.Provider, 'MJ: Page Domains', shared.ID, 'the caller-owned domain');
    assert.equal(world.Provider.Rows('MJ: Pages').length, 1);
    assert.equal(world.Provider.Rows('MJ: Page Versions').length, 1);
    for (const entityName of ['MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Brands', 'MJ: Brand Kits', 'MJ: Brand Kit Versions']) {
      assert.equal(world.Provider.Rows(entityName).length, 0, `${entityName} owned by the run is cleaned up`);
    }
  });

  it('a same-slug page on another domain (and a domain-less one) does not conflict and survives a passing run', async () => {
    const world = freshDialectWorld();
    const otherDomain = world.Provider.Insert('MJ: Page Domains', { Hostname: 'other.partner.integration.test', Status: 'Verified', SSLMode: 'Reverse Proxy', BrandID: null, DefaultPageID: null, Configuration: null });
    const foreign = [];
    const sabotage = injectBeforeSlugLookup(world.Provider, (slug) => {
      foreign.push(insertForeignPublishedPage(world.Provider, { Name: 'Other domain summit page', Slug: slug, PageDomainID: otherDomain.ID }));
      foreign.push(insertForeignPublishedPage(world.Provider, { Name: 'Domain-less summit page', Slug: slug, PageDomainID: null }));
    });
    const report = await runPagesSlice7DbCheck(world.Provider, world.User);
    assert.equal(sabotage.Fired, true);
    assert.equal(report.passed, true, 'a same slug on a different domain is not a conflict');
    for (const { PageID, VersionID } of foreign) {
      assertRowSurvives(world.Provider, 'MJ: Pages', PageID, 'the cross-domain same-slug page');
      assertRowSurvives(world.Provider, 'MJ: Page Versions', VersionID, "the cross-domain page's Published version");
    }
    assert.equal(world.Provider.Rows('MJ: Pages').length, 2, 'only the two foreign pages remain');
    assert.equal(world.Provider.Rows('MJ: Page Versions').length, 2);
    assert.deepEqual(world.Provider.Rows('MJ: Page Domains').map((d) => d.ID), [otherDomain.ID], 'only the foreign domain remains');
    for (const entityName of ['MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Brands', 'MJ: Brand Kits', 'MJ: Brand Kit Versions', 'MJ: Engagement Events']) {
      assert.equal(world.Provider.Rows(entityName).length, 0, `${entityName} left behind`);
    }
  });

  it('a Create that inserted the page but failed before reporting its ID is recovered by its run name AND run domain', async () => {
    const world = freshDialectWorld();
    // Without entity transactions Create falls back to compensating writes; make that compensation fail.
    world.Provider.SupportsEntityTransactions = false;
    const original = world.Provider.GetEntityObject;
    const fired = { VersionSave: false, PageUndo: false };
    world.Provider.GetEntityObject = async (name, user) => {
      const entity = await original(name, user);
      if (name === 'MJ: Page Versions') {
        const save = entity.Save;
        entity.Save = async () => {
          if (fired.VersionSave || entity.VersionNumber !== 1) return save();
          fired.VersionSave = true;
          entity.LatestResult = { CompleteMessage: 'injected draft save failure' };
          return false;
        };
      }
      if (name === 'MJ: Pages') {
        const del = entity.Delete;
        entity.Delete = async () => {
          if (fired.PageUndo || !fired.VersionSave) return del();
          fired.PageUndo = true;
          entity.LatestResult = { CompleteMessage: 'injected compensation failure' };
          return false;
        };
      }
      return entity;
    };
    await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User), /Create Page From Brief failed/);
    assert.deepEqual(fired, { VersionSave: true, PageUndo: true }, 'Create inserted the page and could not undo it');
    assertNothingLeaked(world.Provider);
  });

  it('a listen failure (port already in use) rejects promptly instead of hanging, and data cleanup still runs', { timeout: FAIL_FAST_TIMEOUT_MS }, async () => {
    const busy = await occupyLoopbackPort();
    try {
      await assert.rejects(StartPagesServer({ CreateRequestContext: async () => ({}) }, { Port: busy.Port }), /EADDRINUSE/, 'StartPagesServer surfaces the listen error');
      const world = freshDialectWorld();
      await assert.rejects(runPagesSlice7DbCheck(world.Provider, world.User, { ServerPort: busy.Port }), /EADDRINUSE/);
      assertNothingLeaked(world.Provider);
    } finally {
      await busy.release();
    }
  });

  it('live database: runs the registered pages-slice7 check against a real SQL Server / PostgreSQL provider', { skip: LIVE_DB_SKIP_REASON }, async () => {
    resetBrandKitEngineBinding();
    const report = await runPagesSlice7DbCheck();
    assert.equal(report.passed, true);
    assert.equal(report.check, 'pages-slice7');
    assert.equal(report.RenderedPrimaryAfterLiveEdit, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase());
  });
});


/**
 * A fresh SQL-dialect Pages world for the Web Studio multi-brand check (`ProviderType: 'Database'`,
 * real TransactionGroup) that owns the `BrandKitEngine` binding, so the check drives the real engine.
 */
const webStudioWorld = () => freshDialectWorld('sqlserver');

/**
 * Broken resolver: ignores PinnedBrandKitVersionID and renders whatever the real BrandKitEngine
 * resolves for the page's LIVE kit — correct until a newer kit version is published.
 */
function followLatestKitResolver() {
  return {
    async Resolve({ Page, ContextUser, Provider }) {
      if (!Page.BrandKitID) return null;
      await BrandKitEngine.Instance.Config(false, ContextUser, Provider);
      const live = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: Page.BrandKitID });
      return live ? ToPageBrandResolution(live) : null;
    },
  };
}

describe('MJ Pages (Slice 7) multi-brand / dual-domain SSR over the Web Studio world', () => {
  it('seeds both brands as real BrandKitEngine data (brands, kits, logo assets, versions with AssetSnapshot), both domains and all ten pages', () => {
    const { Provider: provider } = webStudioWorld();
    const seeded = SeedWebStudioPagesWorld(provider);
    assert.equal(provider.Rows('MJ: Pages').length, 10);
    assert.equal(provider.Rows('MJ: Page Versions').length, BuildPageVersionPlan().length);
    assert.deepEqual(provider.Rows('MJ: Page Domains').map((d) => d.Hostname), [WEB_STUDIO_WORLD.domain.Hostname, WEB_STUDIO_WORLD.secondaryDomain.Hostname]);
    assert.deepEqual(provider.Rows('MJ: Brands').map((b) => b.Name), ['Northstar Labs', 'Harborline Events']);
    assert.equal(provider.Rows('MJ: Brand Kit Assets').length, 4, 'primary + dark-mode logo per brand');
    const versions = provider.Rows('MJ: Brand Kit Versions');
    assert.equal(versions.length, 5);
    for (const v of versions) assert.equal(JSON.parse(v.AssetSnapshot).length, 2, `${v.ID} AssetSnapshot carries both logos`);
    for (const kit of provider.Rows('MJ: Brand Kits')) {
      const current = versions.find((v) => UUIDsEqual(v.ID, kit.CurrentPublishedVersionID));
      assert.equal(current?.Status, 'Published', `${kit.Name} CurrentPublishedVersionID points at its Published version`);
    }
    assert.equal(seeded.PublishedVersionIDs.speak, null, 'a draft page has no published version');
    const teamPasses = WEB_STUDIO_WORLD.teamPassesSplitTest;
    assert.ok(UUIDsEqual(provider.Rows('MJ: Pages').find((p) => UUIDsEqual(p.ID, seeded.PageIDs.teams)).SplitTestID, teamPasses.ID), 'the team-pass page carries the 6-arm test');
    assert.deepEqual(provider.Rows('MJ: Split Test Variants').filter((v) => UUIDsEqual(v.SplitTestID, teamPasses.ID)).map((v) => `${v.VariantKey}:${v.IsControl}`), ['A:true', 'B:false', 'C:false', 'D:false', 'E:false', 'F:false']);
    assert.ok(seeded.PublishedVersionIDs.workshops, 'Harborline workshops is published');
  });

  it('serves both domains through the real BrandKitEngine + DefaultPagesBrandResolver: isolated pinned tokens, navigable links, Summit B/C and 6-path team-pass A/D/F overrides, machine control, redirects, and pins that survive a real kit publish and live edits', async () => {
    const report = await runPagesSlice7MultiBrandCheck(webStudioWorld());
    assert.equal(report.passed, true);
    assert.equal(report.assertionsPassed, PAGES_SLICE7_MULTI_BRAND_ASSERTIONS);
    assert.equal(report.NorthstarPrimary, WebStudioKitPrimary('northstar', 3), 'Northstar renders its Published v3 pin');
    assert.equal(report.HarborlinePrimary, WebStudioKitPrimary('harborline', 1), 'Harborline renders its Published v1 pin');
    assert.notEqual(report.NorthstarPrimary, report.HarborlinePrimary);
    for (const domain of ListWebStudioDomains()) {
      assert.ok(report.LinksFollowed[`/pages/domain/${domain.Hostname}`].length >= 2, `${domain.Hostname} root links were followed`);
    }
    assert.ok(report.LinksFollowed['/pages/domain/summit.northstar-demo.example'].includes('/pages/domain/summit.northstar-demo.example/agenda-2027'), 'the Summit root links to the agenda on its own domain');
    assert.equal(report.HarborlineAfterKitPublish.LivePrimary, WebStudioKitPrimary('harborline', 2), 'the live kit follows the newly published v2');
    assert.deepEqual(report.HarborlineAfterKitPublish.Rendered, { workshops: report.HarborlinePrimary, 'leadership-forum': report.HarborlinePrimary }, 'both Harborline pages keep the pin after v2 is published');
    assert.deepEqual(report.HarborlineAfterLiveEdits, { workshops: report.HarborlinePrimary, 'leadership-forum': report.HarborlinePrimary }, 'and after live kit + logo edits');
    const engine = BrandKitEngine.Instance;
    const v1 = await engine.ResolveBrandKit({ brandKitVersionId: WEB_STUDIO_WORLD.secondaryBrandKitVersions[0].ID });
    assert.deepEqual(v1.AssetSnapshot, BuildBrandKitVersionAssetSnapshot('harborline', 1), 'the engine still serves the original v1 logo snapshot');
  });

  it('rejects a resolver that follows the live kit once Harborline publishes its draft (pinned version immutability)', async () => {
    await assert.rejects(runPagesSlice7MultiBrandCheck(webStudioWorld(), { BrandResolver: followLatestKitResolver() }), /must keep the pinned BrandKit snapshot color after the kit publish/);
  });

  it('rejects a resolver that bleeds one brand\'s tokens onto the other domain', async () => {
    const northstarV3 = BuildBrandKitVersionConfiguration('northstar', 3);
    const bleeding = { async Resolve() { return { Style: northstarV3.Style, WebTokens: northstarV3.WebTokens, BrandKitVersionID: WEB_STUDIO_WORLD.brandKitVersions[2].ID }; } };
    await assert.rejects(runPagesSlice7MultiBrandCheck(webStudioWorld(), { BrandResolver: bleeding }), /events\.harborline-demo\.example must (render its pinned BrandKit primary|not bleed)/);
  });

  it('rejects a resolver that pins the wrong kit version of the right brand', async () => {
    const production = new DefaultPagesBrandResolver();
    const draftV2 = BuildBrandKitVersionConfiguration('harborline', 2);
    // Renders Harborline's DRAFT v2 for Harborline pages: right brand, unpublished snapshot.
    const wrongVersion = {
      async Resolve(input) {
        const resolved = await production.Resolve(input);
        return resolved && WEB_STUDIO_WORLD.secondaryBrandKitVersions.some((v) => UUIDsEqual(v.ID, resolved.BrandKitVersionID)) ? { ...resolved, Style: draftV2.Style } : resolved;
      },
    };
    await assert.rejects(runPagesSlice7MultiBrandCheck(webStudioWorld(), { BrandResolver: wrongVersion }), /must render its pinned BrandKit primary/);
  });
});

describe('MJ Pages (Slice 7) 6-path team-pass page (teamPasses A–F)', () => {
  it('ships a distinct hero CTA and subheadline for every arm, so each arm is identifiable on the first byte', () => {
    const copy = TeamPassesArmCopy();
    assert.deepEqual(Object.keys(copy).sort(), ['A', 'B', 'C', 'D', 'E', 'F']);
    const phrases = Object.values(copy).flat();
    assert.equal(new Set(phrases).size, phrases.length, 'no two arms share a CTA or subheadline');
    assert.equal(copy.A[0], 'Start a team checkout', 'control A keeps the original CTA');
    assert.equal(copy.D[0], 'Build my seat bundle');
    assert.equal(copy.F[0], 'Request a team invoice');
  });
});
