import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UserInfo } from '../../MJCore/dist/index.js';
import { CreatePagesWorldProvider, CountSeededPagesWorldRecords, SeedPagesWorld } from '../world/pages-world.mjs';
import { runPagesSlice7Check, runPagesSlice7DbCheck, PAGES_SLICE7_PINNED_PRIMARY, PAGES_SLICE7_LIVE_EDIT_PRIMARY } from './pages-slice7.check.mjs';
import { BrandKitEngine } from '../../MJCoreEntities/dist/index.js';

/** Every entity the DB check writes; each must be empty after a run, pass or fail. */
const DB_CHECK_ENTITIES = ['MJ: Pages', 'MJ: Page Versions', 'MJ: Engagement Events', 'MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Brands', 'MJ: Brand Kits', 'MJ: Brand Kit Versions'];

function assertNothingLeaked(provider) {
  for (const entityName of DB_CHECK_ENTITIES) {
    assert.equal(provider.Rows(entityName).length, 0, `${entityName} left behind: ${JSON.stringify(provider.Rows(entityName).map((r) => r.ID))}`);
  }
}

/**
 * One world for every DB-check test: `BrandKitEngine` is a process singleton whose provider binding
 * is first-wins (as on a real server, where one database provider owns it), so the DB checks share
 * the provider the engine bound to. Every run must leave it empty, which each test asserts.
 */
const dbWorld = CreatePagesWorldProvider({ UserInfo });

/** Replaces provider members for the duration of `work`, restoring them afterwards. */
async function withProviderOverrides(overrides, work) {
  const provider = dbWorld.Provider;
  const originals = Object.fromEntries(Object.keys(overrides).map((key) => [key, provider[key]]));
  Object.assign(provider, overrides);
  try {
    return await work(provider);
  } finally {
    Object.assign(provider, originals);
  }
}

const failedView = (message) => ({ Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: message });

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

  it('DB lifecycle check pins a real branded fixture, requires 200 + exact pinned color + variant HTML + persisted events + metrics, survives a live kit edit, and cleans up every row', async () => {
    const report = await runPagesSlice7DbCheck(dbWorld.Provider, dbWorld.User);
    assert.equal(report.passed, true);
    assert.equal(report.RenderedPrimary, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), 'exact pinned primary rendered');
    assert.equal(report.LatestKitPrimary, PAGES_SLICE7_LIVE_EDIT_PRIMARY, 'the live kit really changed after publish');
    assert.equal(report.RenderedPrimaryAfterLiveEdit, PAGES_SLICE7_PINNED_PRIMARY.toLowerCase(), 'published page still serves the pinned snapshot');
    assert.ok(report.PinnedBrandKitVersionID, 'snapshot ID reported');
    assertNothingLeaked(dbWorld.Provider);
  });

  it('DB lifecycle check rejects a router that follows the live kit instead of the pinned snapshot', async () => {
    // Broken resolver: ignores PinnedBrandKitVersionID and renders whatever the kit currently resolves to.
    const followLatest = {
      async Resolve({ Page }) {
        const live = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: Page.BrandKitID });
        return live ? { Style: live.Style, WebTokens: live.WebTokens, BrandKitVersionID: live.BrandKitVersion?.ID ?? null } : null;
      },
    };
    await assert.rejects(runPagesSlice7DbCheck(dbWorld.Provider, dbWorld.User, { BrandResolver: followLatest }), /must keep the pinned BrandKit snapshot color/);
    assertNothingLeaked(dbWorld.Provider);
  });

  it('DB lifecycle check never accepts a 404 after publishing', async () => {
    const original = dbWorld.Provider.RunView;
    // Sabotage: slug lookups find nothing, so the freshly published page answers 404.
    const RunView = async (params, user) => (params.EntityName === 'MJ: Pages' ? { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' } : original(params, user));
    await withProviderOverrides({ RunView }, (provider) => assert.rejects(runPagesSlice7DbCheck(provider, dbWorld.User), /must serve 200, got 404/));
    assertNothingLeaked(dbWorld.Provider);
  });

  it('DB check cleanup unlinks the published version before deleting versions and reports failed deletes', async () => {
    const original = dbWorld.Provider.GetEntityObject;
    const GetEntityObject = async (name, user) => {
      const entity = await original(name, user);
      if (name === 'MJ: Split Tests') entity.Delete = async () => false;
      return entity;
    };
    await withProviderOverrides({ GetEntityObject }, (provider) => assert.rejects(runPagesSlice7DbCheck(provider, dbWorld.User), /cleanup failed: MJ: Split Tests/));
    assert.equal(dbWorld.Provider.Rows('MJ: Pages').length, 0);
    assert.equal(dbWorld.Provider.Rows('MJ: Page Versions').length, 0);
    assert.equal(dbWorld.Provider.Rows('MJ: Split Tests').length, 1, 'only the record whose delete failed remains');
    for (const entityName of ['MJ: Split Test Variants', 'MJ: Brands', 'MJ: Brand Kits', 'MJ: Brand Kit Versions']) {
      assert.equal(dbWorld.Provider.Rows(entityName).length, 0, `a failed delete never skips later cleanup (${entityName})`);
    }
    dbWorld.Provider.Rows('MJ: Split Tests').length = 0; // the deliberately undeletable row; later tests assert an empty world
  });

  it('a clone failure after the page was created still cleans up the page, its draft, the split test, and the brand fixture', async () => {
    const original = dbWorld.Provider.RunView;
    let armed = true;
    // One-shot sabotage: the clone action's version lookup fails; cleanup's own lookups succeed.
    const RunView = async (params, user) => {
      if (armed && params.EntityName === 'MJ: Page Versions') {
        armed = false;
        return failedView('injected version lookup failure');
      }
      return original(params, user);
    };
    await withProviderOverrides({ RunView }, (provider) => assert.rejects(runPagesSlice7DbCheck(provider, dbWorld.User), /Clone Page As Split Variant failed/));
    assert.equal(armed, false, 'the sabotage actually fired');
    assertNothingLeaked(dbWorld.Provider);
  });

  it('a clone failure whose version lookups keep failing is cleaned up from the ledger and reports both the primary and the cleanup failure', async () => {
    const original = dbWorld.Provider.RunView;
    const RunView = async (params, user) => (params.EntityName === 'MJ: Page Versions' ? failedView('version catalog offline') : original(params, user));
    const error = await withProviderOverrides({ RunView }, (provider) => runPagesSlice7DbCheck(provider, dbWorld.User).then(() => null, (e) => e));
    assert.ok(error instanceof AggregateError, 'primary + cleanup failures are reported together');
    assert.match(error.message, /Clone Page As Split Variant failed/, 'the primary failure leads the message');
    assert.match(error.message, /cleanup failed: MJ: Page Versions lookup/, 'the cleanup failure is reported too');
    assert.match(String(error.cause?.message), /Clone Page As Split Variant failed/, 'the primary failure is the cause');
    assertNothingLeaked(dbWorld.Provider);
  });

  it('a publish failure still cleans up the page, its versions, the split test, and the brand fixture', async () => {
    const original = dbWorld.Provider.GetEntityObject;
    let fired = false;
    // Sabotage: pointing the page at the newly published version fails.
    const GetEntityObject = async (name, user) => {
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
    await withProviderOverrides({ GetEntityObject }, (provider) => assert.rejects(runPagesSlice7DbCheck(provider, dbWorld.User), /Publish Page failed/));
    assert.equal(fired, true, 'the sabotage actually fired');
    assertNothingLeaked(dbWorld.Provider);
  });
});
