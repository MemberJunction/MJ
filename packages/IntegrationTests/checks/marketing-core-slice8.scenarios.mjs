/**
 * Isolated-provider scenarios for the Marketing Core cross-pillar check.
 *
 * `BrandKitEngine` is a process-wide engine that binds to the first provider it loads from, so a scenario
 * that needs its own world (foreign pre-existing rows, injected cleanup faults) runs in a fresh Node
 * process: `node marketing-core-slice8.scenarios.mjs <scenario>` prints one JSON result line. The shared
 * provider used by the rest of the suite is never touched.
 */
import { fileURLToPath } from 'node:url';

import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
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

export const MARKETING_CORE_SCENARIOS = Object.freeze({
  foreignRecordsSurvive,
  deleteFailure,
  readFailureDuringCleanup,
  throwingDeleteDuringCleanup,
  foreignBrandKitUntouched,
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
