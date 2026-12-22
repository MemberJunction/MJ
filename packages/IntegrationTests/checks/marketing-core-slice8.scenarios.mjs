/**
 * Isolated-provider scenarios for the Marketing Core cross-pillar check.
 *
 * `BrandKitEngine` is a process-wide engine that binds to the first provider it loads from, so a scenario
 * that needs its own world (foreign pre-existing rows, injected cleanup faults) runs in a fresh Node
 * process: `node marketing-core-slice8.scenarios.mjs <scenario>` prints one JSON result line. The shared
 * provider used by the rest of the suite is never touched.
 */
import { fileURLToPath } from 'node:url';

import { UUIDSet, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { BrandKitEngine } from '../../MJCoreEntities/dist/index.js';
import { MARKETING_CORE_WORLD } from '../world/marketing-core-world.mjs';
import { MARKETING_CORE_ENTITY_NAMES as N, runMarketingCoreSlice8Check } from './marketing-core-slice8.check.mjs';
import { createMarketingCoreWorldProvider } from './marketing-core-slice8.provider.mjs';

/** A pre-existing, unrelated split test that shares the check's base slug, plus its lists and variant. */
export function buildForeignSplitTestSeeds(slug) {
  const w = MARKETING_CORE_WORLD;
  const testId = 'a8a00000-0000-4000-8000-000000000001';
  const listId = 'a8a00000-0000-4000-8000-000000000002';
  const holdoutListId = 'a8a00000-0000-4000-8000-000000000003';
  return {
    [N.Lists]: [
      { ID: listId, Name: 'Foreign Hero CTA — Control', EntityID: w.entities.People, UserID: w.users[0].ID },
      { ID: holdoutListId, Name: 'Foreign Hero CTA — Holdout', EntityID: w.entities.People, UserID: w.users[0].ID },
    ],
    [N.ListDetails]: [
      { ID: 'a8a00000-0000-4000-8000-000000000004', ListID: listId, RecordID: w.people[0].ID, Status: 'Active', Sequence: 0 },
      { ID: 'a8a00000-0000-4000-8000-000000000005', ListID: holdoutListId, RecordID: w.people[1].ID, Status: 'Active', Sequence: 0 },
    ],
    [N.SplitTests]: [
      { ID: testId, Name: 'Foreign Hero CTA', Slug: slug, TargetKind: 'Page', Status: 'Running', HoldoutListID: holdoutListId },
    ],
    [N.SplitTestVariants]: [
      { ID: 'a8a00000-0000-4000-8000-000000000006', SplitTestID: testId, VariantKey: 'A', Name: 'Foreign Control', IsControl: true, IsHoldout: false, TrafficWeight: 100, TargetListID: listId },
    ],
  };
}

/** A pre-existing published version on the world's (foreign) Brand Kit. */
export function buildForeignBrandKitVersionSeeds() {
  const w = MARKETING_CORE_WORLD;
  const versionId = 'a8b00000-0000-4000-8000-000000000001';
  return {
    version: {
      ID: versionId,
      BrandKitID: w.brandKit.ID,
      VersionNumber: 1,
      Status: 'Published',
      Configuration: JSON.stringify({ Style: JSON.parse(w.brandKit.Style) }),
    },
    versionId,
  };
}

function mergeSeeds(...seeds) {
  const out = {};
  for (const seed of seeds) {
    for (const [entityName, rows] of Object.entries(seed)) out[entityName] = [...(out[entityName] ?? []), ...rows];
  }
  return out;
}

/** Foreign rows survive both an early injected failure and a full successful run, byte for byte. */
async function foreignRecordsSurvive() {
  const foreignTests = buildForeignSplitTestSeeds(MARKETING_CORE_WORLD.splitTest.Slug);
  const { version, versionId } = buildForeignBrandKitVersionSeeds();
  const provider = createMarketingCoreWorldProvider({
    ExtraSeeds: mergeSeeds(foreignTests, { [N.BrandKitVersions]: [version] }),
  });
  provider.GetTableRows(N.BrandKits)[0].CurrentPublishedVersionID = versionId;
  const before = provider.SnapshotTables();

  let earlyFailure = null;
  try {
    await runMarketingCoreSlice8Check(provider, { InjectFailureAt: 'brand' });
  } catch (err) {
    earlyFailure = { message: err.message, cleanup: err.MarketingCoreCleanup };
  }
  const afterEarly = provider.SnapshotTables();
  const report = await runMarketingCoreSlice8Check(provider);
  const afterFull = provider.SnapshotTables();
  return { before, afterEarly, afterFull, earlyFailure, passed: report.passed, rejected: provider.RejectedQueries };
}

/** A failed delete during cleanup is reported and fails the run; other cleanup still happens. */
async function deleteFailure() {
  const provider = createMarketingCoreWorldProvider();
  const before = provider.SnapshotTables();
  provider.FailDeleteFor = N.EngagementEvents;
  const report = await runMarketingCoreSlice8Check(provider);
  const leftoverEvents = provider.GetTableRows(N.EngagementEvents).length;
  provider.FailDeleteFor = null;
  return { passed: report.passed, cleanup: report.cleanup, leftoverEvents, before, after: provider.SnapshotTables() };
}

/** A read that fails once cleanup starts is recorded with context; the primary error is preserved. */
async function readFailureDuringCleanup() {
  const provider = createMarketingCoreWorldProvider();
  provider.BeforeDelete = () => {
    provider.FailReadFor = N.Lists;
  };
  try {
    await runMarketingCoreSlice8Check(provider, { InjectFailureAt: 'workflow' });
    return { threw: false };
  } catch (err) {
    return {
      threw: true,
      message: err.message,
      cleanup: err.MarketingCoreCleanup,
      leftoverBrands: provider.GetTableRows(N.Brands).length,
    };
  }
}

/** A delete that throws is accumulated, does not replace the primary error, and does not stop other cleanup. */
async function throwingDeleteDuringCleanup() {
  const provider = createMarketingCoreWorldProvider();
  const seededBrandKits = provider.GetTableRows(N.BrandKits).length;
  provider.ThrowDeleteFor = N.SplitTestGoals;
  try {
    await runMarketingCoreSlice8Check(provider, { InjectFailureAt: 'engagement' });
    return { threw: false };
  } catch (err) {
    const runOwnedKitsLeft = provider.GetTableRows(N.BrandKits).length - seededBrandKits;
    return { threw: true, message: err.message, cleanup: err.MarketingCoreCleanup, runOwnedKitsLeft };
  }
}

/** The world's foreign Brand Kit keeps its published version status and pointer. */
async function foreignBrandKitUntouched() {
  const { version, versionId } = buildForeignBrandKitVersionSeeds();
  const provider = createMarketingCoreWorldProvider({ ExtraSeeds: { [N.BrandKitVersions]: [version] } });
  provider.GetTableRows(N.BrandKits)[0].CurrentPublishedVersionID = versionId;
  const report = await runMarketingCoreSlice8Check(provider);
  const kit = provider.GetTableRows(N.BrandKits)[0];
  const stored = provider.GetTableRows(N.BrandKitVersions).find((v) => UUIDsEqual(v.ID, versionId));
  return { passed: report.passed, pointer: kit.CurrentPublishedVersionID, status: stored?.Status ?? null };
}

/** The run-owned partition list names for a fixed run tag (mirrors the engine's `<test name> — <variant>`). */
function partitionListNamesFor(tag) {
  const testName = `${MARKETING_CORE_WORLD.splitTest.Name} [${tag}]`;
  return [`${testName} — Holdout`, `${testName} — Control: Reserve your seat`, `${testName} — Treatment: Join Summit 2027`];
}

/**
 * Foreign rows another writer could create concurrently with a run: lists that reuse the run's exact
 * partition list names (with memberships) and, optionally, a split test that reuses the run's exact slug.
 */
function buildConcurrentForeignRows(tag, { includeSplitTest }) {
  const w = MARKETING_CORE_WORLD;
  const prefix = includeSplitTest ? 'a8d' : 'a8f';
  const id = (n) => `${prefix}00000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
  const lists = partitionListNamesFor(tag).map((Name, idx) => ({ ID: id(idx + 1), Name, EntityID: w.entities.People, UserID: w.users[0].ID }));
  const rows = {
    [N.Lists]: lists,
    [N.ListDetails]: lists.map((l, idx) => ({ ID: id(idx + 11), ListID: l.ID, RecordID: w.people[idx].ID, Status: 'Active', Sequence: 0 })),
  };
  if (includeSplitTest) {
    const testId = id(21);
    rows[N.SplitTests] = [{ ID: testId, Name: 'Concurrent Writer Test', Slug: `${w.splitTest.Slug}-${tag}`, TargetKind: 'Page', Status: 'Running', HoldoutListID: lists[0].ID }];
    rows[N.SplitTestVariants] = [
      { ID: id(22), SplitTestID: testId, VariantKey: 'A', Name: 'Concurrent Control', IsControl: true, IsHoldout: false, TrafficWeight: 100, TargetListID: lists[1].ID },
    ];
  }
  return rows;
}

function insertRows(provider, rowsByEntity) {
  for (const [entityName, rows] of Object.entries(rowsByEntity)) provider.GetTableRows(entityName).push(...rows.map((r) => ({ ...r })));
}

function countForeignRows(provider, rowsByEntity) {
  let present = 0;
  let total = 0;
  for (const [entityName, rows] of Object.entries(rowsByEntity)) {
    for (const row of rows) {
      total += 1;
      const stored = provider.GetTableRows(entityName).find((r) => UUIDsEqual(r.ID, row.ID));
      if (stored && JSON.stringify(stored) === JSON.stringify(row)) present += 1;
    }
  }
  return { present, total };
}

/**
 * Inserts foreign rows once, right after the view matching `trigger` completes. `snapshot` is the world
 * before the run plus those foreign rows: what cleanup must return the world to exactly.
 */
function injectAfterView(provider, foreign, trigger) {
  const state = { injected: false, snapshot: mergeIntoSnapshot(provider.SnapshotTables(), foreign) };
  provider.AfterView = (params) => {
    if (state.injected || !trigger(params)) return;
    state.injected = true;
    insertRows(provider, foreign);
  };
  return state;
}

function mergeIntoSnapshot(snapshot, rowsByEntity) {
  for (const [entityName, rows] of Object.entries(rowsByEntity)) snapshot[entityName].push(...rows.map((r) => ({ ...r })));
  return snapshot;
}

const isCollisionListProbe = (params) => params.EntityName === N.Lists && String(params.ExtraFilter ?? '').startsWith('Name IN (');

/** C1: a same-slug test and same-name lists appear after the collision check; the run then fails at 'brand'. */
async function concurrentCollisionBeforeBrandFailure() {
  const tag = 'race-01';
  const provider = createMarketingCoreWorldProvider();
  const foreign = buildConcurrentForeignRows(tag, { includeSplitTest: true });
  const state = injectAfterView(provider, foreign, isCollisionListProbe);
  let error = null;
  try {
    await runMarketingCoreSlice8Check(provider, { RunTag: tag, InjectFailureAt: 'brand' });
  } catch (err) {
    error = { message: err.message, cleanup: err.MarketingCoreCleanup };
  }
  return { injected: state.injected, error, foreign: countForeignRows(provider, foreign), restored: state.snapshot, after: provider.SnapshotTables() };
}

/** C1: same-name lists appear after partitioning; the run completes and its cleanup must not take them. */
async function concurrentListsAfterPartition() {
  const tag = 'race-02';
  const provider = createMarketingCoreWorldProvider();
  const foreign = buildConcurrentForeignRows(tag, { includeSplitTest: false });
  const afterPartition = (params) => params.EntityName === N.ListDetails && String(params.ExtraFilter ?? '').startsWith('ListID IN (');
  const state = injectAfterView(provider, foreign, afterPartition);
  const report = await runMarketingCoreSlice8Check(provider, { RunTag: tag });
  return { injected: state.injected, passed: report.passed, cleanup: report.cleanup, foreign: countForeignRows(provider, foreign), restored: state.snapshot, after: provider.SnapshotTables() };
}

/** The run-owned slug already exists before the run: refused before the first write. */
async function collisionRefused() {
  const tag = 'collide-01';
  const provider = createMarketingCoreWorldProvider({ ExtraSeeds: buildForeignSplitTestSeeds(`${MARKETING_CORE_WORLD.splitTest.Slug}-${tag}`) });
  const before = provider.SnapshotTables();
  try {
    await runMarketingCoreSlice8Check(provider, { RunTag: tag });
    return { threw: false };
  } catch (err) {
    return { threw: true, name: err.name, cleanup: err.MarketingCoreCleanup, before, after: provider.SnapshotTables() };
  }
}

/** H1: the brand save commits and then throws; the committed row must still be cleaned up. */
async function saveCommitsThenThrows() {
  const provider = createMarketingCoreWorldProvider();
  const before = provider.SnapshotTables();
  provider.ThrowAfterSaveFor = N.Brands;
  try {
    await runMarketingCoreSlice8Check(provider);
    return { threw: false };
  } catch (err) {
    provider.ThrowAfterSaveFor = null;
    return { threw: true, message: err.message, cleanup: err.MarketingCoreCleanup, before, after: provider.SnapshotTables() };
  }
}

/**
 * H1: once cleanup starts, `Load()` of a brand returns false with a read-failure diagnostic. With
 * `failReads`, uncached brand reads fail too. A false `Load()` must never count as absence.
 */
async function loadFailsDuringCleanup(failReads) {
  const provider = createMarketingCoreWorldProvider();
  const before = provider.SnapshotTables();
  provider.BeforeDelete = () => {
    provider.FailLoadFor = N.Brands;
    if (failReads) provider.FailReadWhen = (params) => params.EntityName === N.Brands;
  };
  try {
    await runMarketingCoreSlice8Check(provider, { InjectFailureAt: 'workflow' });
    return { threw: false };
  } catch (err) {
    provider.FailLoadFor = null;
    provider.FailReadWhen = null;
    return {
      threw: true,
      message: err.message,
      cleanup: err.MarketingCoreCleanup,
      leftoverBrands: provider.GetTableRows(N.Brands).length - before[N.Brands].length,
      before,
      after: provider.SnapshotTables(),
    };
  }
}

/**
 * H2: after cleanup starts, Brand Kit reads fail. With `engineOnly`, only the engine's batched `RunViews`
 * refresh fails (the check's own reads succeed), isolating the silent `BaseEngine.Config()` failure.
 */
async function brandKitCacheRefreshFails(engineOnly) {
  const provider = createMarketingCoreWorldProvider();
  provider.BeforeDelete = () => {
    provider.FailReadWhen = (params, isBatch) => params.EntityName === N.BrandKits && (!engineOnly || isBatch);
  };
  let report = null;
  let thrown = null;
  try {
    report = await runMarketingCoreSlice8Check(provider);
  } catch (err) {
    thrown = err.message;
  }
  provider.FailReadWhen = null;
  const engine = BrandKitEngine.GetProviderInstance(provider, BrandKitEngine);
  const seededKits = new UUIDSet(provider.GetTableRows(N.BrandKits).map((k) => k.ID));
  const staleCachedKits = engine.BrandKits.filter((k) => !seededKits.Has(k.ID)).length;
  return { thrown, passed: report?.passed ?? null, cleanup: report?.cleanup ?? null, staleCachedKits };
}

/** M2: two fresh providers in one process. The second is refused before any read or write. */
async function sequentialFreshProviders() {
  const first = createMarketingCoreWorldProvider();
  const firstReport = await runMarketingCoreSlice8Check(first);
  const second = createMarketingCoreWorldProvider();
  const secondBefore = second.SnapshotTables();
  let mismatch = null;
  try {
    await runMarketingCoreSlice8Check(second);
  } catch (err) {
    mismatch = { name: err.name, message: err.message, cleanup: err.MarketingCoreCleanup };
  }
  const engine = BrandKitEngine.GetProviderInstance(first, BrandKitEngine);
  return {
    firstPassed: firstReport.passed,
    mismatch,
    secondUntouched: JSON.stringify(second.SnapshotTables()) === JSON.stringify(secondBefore),
    secondViews: second.ViewLog.length,
    engineBoundToFirst: engine.ProviderToUse === first,
    engineKitsMatchFirst: engine.BrandKits.length === first.GetTableRows(N.BrandKits).length,
  };
}

export const MARKETING_CORE_SCENARIOS = Object.freeze({
  foreignRecordsSurvive,
  deleteFailure,
  readFailureDuringCleanup,
  throwingDeleteDuringCleanup,
  foreignBrandKitUntouched,
  collisionRefused,
  concurrentCollisionBeforeBrandFailure,
  concurrentListsAfterPartition,
  saveCommitsThenThrows,
  loadFailsDuringCleanup: () => loadFailsDuringCleanup(false),
  loadAndReadFailDuringCleanup: () => loadFailsDuringCleanup(true),
  brandKitCacheRefreshFails: () => brandKitCacheRefreshFails(true),
  brandKitReadsFailDuringCleanup: () => brandKitCacheRefreshFails(false),
  sequentialFreshProviders,
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const scenario = MARKETING_CORE_SCENARIOS[process.argv[2]];
  if (!scenario) {
    process.stderr.write(`Unknown scenario '${process.argv[2]}'\n`);
    process.exit(2);
  }
  const result = await scenario();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
