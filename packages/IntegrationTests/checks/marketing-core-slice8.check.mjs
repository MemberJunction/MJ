import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { EscapeSQLString, GroupByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
  BrandKitEngine,
  MJBrandEntity,
  MJBrandKitAssetEntity,
  MJBrandKitEntity,
  MJBrandKitVersionEntity,
  MJEngagementEventEntity,
  MJFileEntity,
  MJListDetailEntity,
  MJListEntity,
  MJSplitTestAssignmentEntity,
  MJSplitTestEntity,
  MJSplitTestGoalEntity,
  MJSplitTestGroupEntity,
  MJSplitTestSnapshotEntity,
  MJSplitTestVariantEntity,
  MJUserEntity,
  MJVisitorEntity,
} from '../../MJCoreEntities/dist/index.js';
import { CommsSurfaceAdapter, ExtractCarryoverTokenFromURL } from '../../SplitTestsClient/dist/index.js';
import { ComputeBanditWeights, ComputeGoalStatistics, EvaluateGuardrailBreaches, HashStringToSeed, SplitTestEngine, VerifyCarryoverToken } from '../../SplitTests/dist/index.js';
import { MARKETING_CORE_DEMO_DOMAIN, MARKETING_CORE_WORLD } from '../world/marketing-core-world.mjs';
import { CompileBrandKitCssVariables } from '../../PublicPagesCore/dist/index.js';
// The classifier's own leaf module: `visitors/index.js` also loads the server config (needs a database).
import { BotEventClassifier } from '../../MJServer/dist/visitors/BotEventClassifier.js';
import {
  BuildBrandKitVersionConfiguration,
  BuildDailyCumulativeTrajectories,
  BuildTraffic,
  ComputeArmStatistics,
  CountSplitTestOutcomes,
  DeterministicUUID,
  EvaluateGuardrails,
  IsInBurnIn,
  ListWebStudioBrands,
  ListWebStudioSplitTests,
  ResolveTrafficIDs,
  TeamPassesBanditShares,
  WebStudioGdprTombstoneFixture,
  WEB_STUDIO_HUMAN_USER_AGENT,
  WEB_STUDIO_WORLD,
} from '../world/web-studio-seed.mjs';

/**
 * Ordered cross-pillar stages. Each stage builds on the invariants proven by the previous one:
 *
 *   brand       BrandKitEngine resolves a run-owned live kit, applies the generation-policy defaults,
 *               publishes an immutable version, and keeps serving the pinned snapshot after the working
 *               kit is edited.
 *   split-test  SplitTestEngine stratifies `MJ: Lists` into Control `A` / Treatment `B` + holdout, with
 *               every variant (and the test) pinned to the published Brand Kit Version.
 *   engagement  Sticky assignment + signed carryover (explicit secret and clock), exposures without
 *               API-created engagement rows, conversion events written through the server-side
 *               ingestion path, and snapshots that exclude `IsMachineEvent` traffic.
 *   comms       Carryover-decorated outbound links (token decoded and verified), exact holdout
 *               suppression, and the consent-subtracted audience.
 *   workflow    Idempotent enrollment of consented human converters, asserted as an exact member set.
 *
 * What executes where (also returned as `report.execution`):
 *   - `BrandKitEngine`, `SplitTestEngine`, `CommsSurfaceAdapter` and the carryover token functions run
 *     for real against the supplied provider.
 *   - Engagement rows: pass `options.EngagementIngestor` (a validated ingestion adapter, e.g. the merged
 *     `EngagementEventService`). Without one, the check only writes rows itself when that is honest:
 *     on the in-memory fixture provider (a synthetic, entity-validated parameterized INSERT), or on a
 *     provider whose `MJ: Engagement Events` metadata opts in with `AllowDirectSQLInsert`. Anything else
 *     refuses before the first engagement write. `report.execution.engagement` names the path taken.
 *   - The comms audience and workflow enrollment are local contract implementations. On a stack where the
 *     communications consent pipeline and workflow enrollment service are merged, pass
 *     `options.CommsAudienceSender` / `options.WorkflowEnroller` and the check asserts the same exact
 *     member sets against those services instead.
 */
export const MARKETING_CORE_STAGES = Object.freeze(['brand', 'split-test', 'engagement', 'comms', 'workflow']);

const ENTITY = Object.freeze({
  Brands: 'MJ: Brands',
  BrandKits: 'MJ: Brand Kits',
  BrandKitAssets: 'MJ: Brand Kit Assets',
  BrandKitVersions: 'MJ: Brand Kit Versions',
  SplitTests: 'MJ: Split Tests',
  SplitTestVariants: 'MJ: Split Test Variants',
  SplitTestGoals: 'MJ: Split Test Goals',
  SplitTestAssignments: 'MJ: Split Test Assignments',
  SplitTestSnapshots: 'MJ: Split Test Snapshots',
  SplitTestGroups: 'MJ: Split Test Groups',
  EngagementEvents: 'MJ: Engagement Events',
  Visitors: 'MJ: Visitors',
  Lists: 'MJ: Lists',
  ListDetails: 'MJ: List Details',
  Users: 'MJ: Users',
  Files: 'MJ: Files',
  People: 'People',
});

export const MARKETING_CORE_ENTITY_NAMES = ENTITY;

/** Error thrown before any write when a run-owned name or slug already exists in the target database. */
export class MarketingCoreCollisionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MarketingCoreCollisionError';
  }
}

/**
 * Error thrown before any read or write when the process-wide `BrandKitEngine` is already bound to a
 * different provider (it binds first-wins). Run each provider's check in its own process.
 */
export class MarketingCoreProviderMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MarketingCoreProviderMismatchError';
  }
}

// ---------------------------------------------------------------------------------------------
// Fixture metadata
// ---------------------------------------------------------------------------------------------

/**
 * Per-entity fixture metadata. Field lists come from the generated entity classes (the schema's source
 * of truth), so the in-memory provider rejects writes to fields the real entity does not have. `required`
 * lists the NOT NULL columns without a database default; `foreignKeys` maps a column to its target entity.
 */
const ENTITY_SPECS = [
  { key: 'Brands', cls: MJBrandEntity, required: ['Name', 'Slug'], foreignKeys: {} },
  {
    key: 'BrandKits',
    cls: MJBrandKitEntity,
    required: ['Name'],
    foreignKeys: { BrandID: ENTITY.Brands, CurrentPublishedVersionID: ENTITY.BrandKitVersions },
  },
  {
    key: 'BrandKitAssets',
    cls: MJBrandKitAssetEntity,
    required: ['BrandKitID', 'Name', 'AssetType', 'FileID'],
    foreignKeys: { BrandKitID: ENTITY.BrandKits, FileID: ENTITY.Files },
  },
  {
    key: 'BrandKitVersions',
    cls: MJBrandKitVersionEntity,
    required: ['BrandKitID', 'VersionNumber', 'Status', 'Configuration'],
    foreignKeys: { BrandKitID: ENTITY.BrandKits, PublishedByUserID: ENTITY.Users },
  },
  {
    key: 'SplitTests',
    cls: MJSplitTestEntity,
    required: ['Name', 'Slug', 'TargetKind'],
    foreignKeys: {
      SplitTestGroupID: ENTITY.SplitTestGroups,
      HoldoutListID: ENTITY.Lists,
      WinnerVariantID: ENTITY.SplitTestVariants,
    },
  },
  {
    key: 'SplitTestVariants',
    cls: MJSplitTestVariantEntity,
    required: ['SplitTestID', 'VariantKey', 'Name'],
    foreignKeys: { SplitTestID: ENTITY.SplitTests, TargetListID: ENTITY.Lists },
  },
  {
    key: 'SplitTestGoals',
    cls: MJSplitTestGoalEntity,
    required: ['SplitTestID', 'Name', 'GoalKind'],
    foreignKeys: { SplitTestID: ENTITY.SplitTests },
  },
  {
    key: 'SplitTestAssignments',
    cls: MJSplitTestAssignmentEntity,
    required: ['SplitTestID', 'SplitTestVariantID', 'SubjectKind', 'SubjectKey'],
    foreignKeys: {
      SplitTestID: ENTITY.SplitTests,
      SplitTestVariantID: ENTITY.SplitTestVariants,
      SplitTestGroupID: ENTITY.SplitTestGroups,
      VisitorID: ENTITY.Visitors,
      PromotedFromVisitorID: ENTITY.Visitors,
    },
  },
  {
    key: 'SplitTestSnapshots',
    cls: MJSplitTestSnapshotEntity,
    required: ['SplitTestID', 'SplitTestVariantID', 'SplitTestGoalID'],
    foreignKeys: {
      SplitTestID: ENTITY.SplitTests,
      SplitTestVariantID: ENTITY.SplitTestVariants,
      SplitTestGoalID: ENTITY.SplitTestGoals,
    },
  },
  { key: 'SplitTestGroups', cls: MJSplitTestGroupEntity, required: ['Name', 'CohesionKey'], foreignKeys: {} },
  {
    key: 'EngagementEvents',
    cls: MJEngagementEventEntity,
    required: ['EventType', 'Channel', 'OccurredAt'],
    foreignKeys: {
      VisitorID: ENTITY.Visitors,
      SplitTestID: ENTITY.SplitTests,
      SplitTestVariantID: ENTITY.SplitTestVariants,
    },
    // Mirrors metadata/entities/.marketing-core-entities.json: API creates are disabled; rows arrive
    // through server-side ingestion only, and the entity does not opt in to direct SQL inserts.
    flags: { AllowCreateAPI: false, AllowDirectSQLInsert: false },
    table: { SchemaName: '__mj', BaseTable: 'EngagementEvent' },
  },
  {
    key: 'Visitors',
    cls: MJVisitorEntity,
    required: ['VisitorKeyHash', 'FirstSeenAt', 'LastSeenAt'],
    foreignKeys: { MergedIntoVisitorID: ENTITY.Visitors },
  },
  { key: 'Lists', cls: MJListEntity, required: ['Name', 'EntityID', 'UserID'], foreignKeys: { UserID: ENTITY.Users } },
  {
    key: 'ListDetails',
    cls: MJListDetailEntity,
    required: ['ListID', 'RecordID'],
    foreignKeys: { ListID: ENTITY.Lists },
  },
  { key: 'Users', cls: MJUserEntity, required: ['Name', 'Email'], foreignKeys: {} },
  { key: 'Files', cls: MJFileEntity, required: ['Name', 'ProviderID'], foreignKeys: {} },
  {
    key: 'People',
    fields: ['ID', 'Name', 'Email', 'Region', 'Tier', 'MarketingConsent'],
    required: ['Name', 'Email'],
    foreignKeys: {},
  },
];

/** Settable data fields of a generated entity class (virtual `*Object` JSON accessors excluded). */
function generatedFieldNames(entityClass) {
  const setters = Object.entries(Object.getOwnPropertyDescriptors(entityClass.prototype))
    .filter(([, descriptor]) => typeof descriptor.set === 'function')
    .map(([name]) => name);
  const names = new Set(setters);
  return setters.filter((name) => !(name.endsWith('Object') && names.has(name.slice(0, -'Object'.length))));
}

/** Deterministic, globally unique fixture UUID built from an entity index and an item index. */
function fixtureUuid(prefix, entityIndex, itemIndex) {
  return `${prefix}${entityIndex.toString(16).padStart(5, '0')}-0000-4000-8000-${itemIndex.toString(16).padStart(12, '0')}`;
}

function buildEntityFields(spec, entityId, entityIndex) {
  const required = new Set(spec.required);
  const fieldNames = spec.cls ? generatedFieldNames(spec.cls) : spec.fields;
  return fieldNames.map((fieldName, idx) => ({
    ID: fixtureUuid('a8f', entityIndex, idx + 1),
    EntityID: entityId,
    Name: fieldName,
    Sequence: idx + 1,
    IsPrimaryKey: fieldName === 'ID',
    IsNameField: fieldName === 'Name',
    Type: fieldName === 'ID' || spec.foreignKeys[fieldName] ? 'uniqueidentifier' : 'nvarchar',
    AllowsNull: !(fieldName === 'ID' || required.has(fieldName)),
    RelatedEntity: spec.foreignKeys[fieldName] ?? null,
    ReadOnly: false,
    AllowUpdateAPI: true,
  }));
}

/**
 * Builds `EntityInfo` metadata for every entity the check touches, granting the world role full CRUD.
 * Every entity, field and permission ID is unique; the function throws if that ever stops holding.
 */
export function buildMarketingCoreWorldEntityInfos() {
  const { entities, roles } = MARKETING_CORE_WORLD;
  const role = roles[0];
  const infos = ENTITY_SPECS.map((spec, entityIndex) => {
    const id = entities[spec.key];
    return new EntityInfo({
      ID: id,
      Name: ENTITY[spec.key],
      DisplayName: ENTITY[spec.key],
      Status: 'Active',
      SchemaName: spec.table?.SchemaName ?? '__mj',
      BaseTable: spec.table?.BaseTable ?? spec.key,
      AllowCreateAPI: spec.flags?.AllowCreateAPI ?? true,
      AllowDirectSQLInsert: spec.flags?.AllowDirectSQLInsert ?? false,
      AllowUpdateAPI: true,
      AllowDeleteAPI: true,
      EntityFields: buildEntityFields(spec, id, entityIndex + 1),
      EntityPermissions: [
        {
          ID: fixtureUuid('a8e', entityIndex + 1, 1),
          EntityID: id,
          RoleID: role.ID,
          RoleName: role.Name,
          CanRead: true,
          CanCreate: true,
          CanUpdate: true,
          CanDelete: true,
        },
      ],
    });
  });
  assertFixtureIdsUnique(infos);
  return infos;
}

/** Collects every entity, field and permission ID of the fixture metadata. */
export function collectFixtureMetadataIds(infos) {
  const ids = [];
  for (const info of infos) {
    ids.push(info.ID, ...info.Fields.map((f) => f.ID), ...info.Permissions.map((p) => p.ID));
  }
  return ids;
}

function assertFixtureIdsUnique(infos) {
  const ids = collectFixtureMetadataIds(infos);
  const unique = new UUIDSet(ids);
  if (unique.Size !== ids.length) {
    throw new Error(`Fixture metadata IDs are not unique (${ids.length} IDs, ${unique.Size} distinct)`);
  }
}

/** Builds the world owner as a `UserInfo` carrying the world's marketing role. */
export function buildMarketingCoreContextUser() {
  const spec = MARKETING_CORE_WORLD.users[0];
  const role = MARKETING_CORE_WORLD.roles[0];
  return new UserInfo(null, {
    ID: spec.ID,
    Name: spec.Name,
    Email: spec.Email,
    Type: spec.Type,
    IsActive: true,
    UserRoles: [{ UserID: spec.ID, RoleID: role.ID, Role: role.Name }],
  });
}

/**
 * Local comms-audience contract: every principal placed into a non-holdout variant list, minus holdout
 * members, minus anyone whose recorded marketing consent is not `Opted In`.
 */
export function BuildSummitCommsAudience(people, variantMemberIds, holdoutMemberIds) {
  const served = new UUIDSet(variantMemberIds);
  const holdout = new UUIDSet(holdoutMemberIds);
  return people.filter((p) => served.Has(p.ID) && !holdout.Has(p.ID) && p.MarketingConsent === 'Opted In');
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/**
 * Runs the deterministic cross-pillar check against any `IMetadataProvider`-shaped provider (an in-memory
 * world provider in `node --test`, or a seeded database provider).
 *
 * Ownership is proved by creation IDs, never by names. While the stages run, every entity object the
 * provider hands out for this run's own `contextUser` (a `UserInfo` instance built per run, so no other
 * caller can present it) has its primary key registered *before* a create `Save()` is attempted — so a
 * save that commits and then throws is still cleaned up, and engine-created rows (`CreateAndPartition`
 * lists, variants, assignments, snapshots, Brand Kit versions) are captured as they are created.
 * Engagement event IDs are generated and registered before ingestion. Names and slugs carry a per-run
 * marker and collisions are refused before the first write, but cleanup never recovers records by name
 * or slug: a same-named record the run did not create is never deleted, and a run-owned parent that a
 * foreign row still references fails its delete (reported) instead of the foreign row being removed.
 *
 * Cleanup runs on every exit path. Deletes and the absence proof use checked, uncached `RunView` reads
 * (`BypassCache: true`); a failed read is a recorded failure, never proof of absence. The Brand Kit cache
 * refresh is verified against provider reads. The primary error is preserved with `MarketingCoreCleanup`
 * diagnostics attached, and a run whose cleanup cannot be proved complete reports `passed: false`.
 *
 * @param provider - provider exposing `GetEntityObject`, `RunView`, `RunViews` and `EntityByName`. Must
 *   be the provider the process-wide `BrandKitEngine` is bound to (checked before any read or write).
 * @param options - `{ InjectFailureAt?, RunTag?, EngagementIngestor?, CommsAudienceSender?, WorkflowEnroller? }`.
 *   `RunTag` overrides the generated per-run marker (lowercase letters, digits and dashes).
 */
export async function runMarketingCoreSlice8Check(provider, options = {}) {
  const run = createRunContext(provider, options);
  let report = null;
  let failure = null;
  let cleanup = null;
  try {
    try {
      report = await runStages(run);
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
    } finally {
      stopOwnershipRecorder(run);
      cleanup = await cleanupRunOwnedRecords(run);
    }
  } finally {
    stopOwnershipRecorder(run);
    await restoreProcessState(run, cleanup);
  }
  if (failure) {
    failure.MarketingCoreCleanup = cleanup;
    throw failure;
  }
  report.cleanup = cleanup;
  report.passed = cleanup.failures.length === 0 && cleanup.verified;
  return report;
}

async function runStages(run) {
  assertBrandKitEngineBoundToRunProvider(run);
  startOwnershipRecorder(run);
  await assertNoRunOwnedCollisions(run);
  const brand = await runBrandStage(run);
  const split = await runSplitTestStage(run, brand);
  const engagement = await runEngagementStage(run, split);
  const comms = await runCommsStage(run, split, engagement);
  const workflow = await runWorkflowStage(run, engagement, comms);
  return {
    check: 'marketing-core-slice8',
    passed: true,
    runMarker: run.marker,
    stages: [...MARKETING_CORE_STAGES],
    execution: { ...run.execution },
    assertionsPassed: run.assertions.length,
    assertions: [...run.assertions],
    summary: buildSummary(split, engagement, comms, workflow),
    membership: {
      PartitionA: sortIds(split.Members.A),
      PartitionB: sortIds(split.Members.B),
      HoldoutIDs: sortIds(split.Members.Holdout),
      AudienceIDs: comms.AudienceIDs,
      SuppressedIDs: comms.SuppressedIDs,
      EnrolledIDs: workflow.EnrolledIDs,
      HumanConverterIDs: sortIds(engagement.HumanConverterIDs),
      MachineOnlyIDs: sortIds(engagement.MachineOnlyIDs),
    },
  };
}

const RUN_TAG_PATTERN = /^[a-z0-9][a-z0-9-]{2,31}$/;

function createRunContext(provider, options) {
  const tag = typeof options.RunTag === 'string' && options.RunTag.length > 0 ? options.RunTag : null;
  if (tag && !RUN_TAG_PATTERN.test(tag)) {
    throw new Error(`RunTag '${tag}' must match ${RUN_TAG_PATTERN}`);
  }
  const marker = tag ?? `run-${randomUUID().slice(0, 8)}`;
  const w = MARKETING_CORE_WORLD;
  return {
    provider,
    options,
    user: buildMarketingCoreContextUser(),
    now: new Date(w.campaignNow),
    conversionAt: new Date(w.conversionAt),
    injectFailureAt: options.InjectFailureAt ?? null,
    marker,
    names: buildRunOwnedNames(marker),
    engineBound: false,
    recorder: null,
    owned: new UUIDMap(),
    ownedSequence: 0,
    execution: {},
    assertions: [],
  };
}

/** Every name or slug the run will write, each carrying the per-run marker. */
function buildRunOwnedNames(marker) {
  const w = MARKETING_CORE_WORLD;
  const splitTestName = `${w.splitTest.Name} [${marker}]`;
  return {
    brandName: `${w.brand.Name} [${marker}]`,
    brandSlug: `${w.brand.Slug}-${marker}`,
    brandKitName: `${w.brandKit.Name} [${marker}]`,
    splitTestName,
    splitTestSlug: `${w.splitTest.Slug}-${marker}`,
    partitionListNames: [
      `${splitTestName} — Holdout`,
      ...SUMMIT_VARIANTS.map((v) => `${splitTestName} — ${v.Name}`),
    ],
    enrollmentListName: `${w.workflow.EnrollmentListName} [${marker}]`,
  };
}

function engineOptions(run, now = run.now) {
  return {
    ContextUser: run.user,
    Provider: run.provider,
    Now: now,
    CarryoverSecret: MARKETING_CORE_WORLD.carryoverSecret,
  };
}

function brandKitEngine(run) {
  return BrandKitEngine.GetProviderInstance(run.provider, BrandKitEngine);
}

/**
 * `BrandKitEngine` is process-wide and binds to the first provider it loads from. Refuses, before any read
 * or write, to run against a different provider: the engine would otherwise resolve kits from (and refresh)
 * another provider's cache. Run each provider's check in its own process.
 */
function assertBrandKitEngineBoundToRunProvider(run) {
  const engine = brandKitEngine(run);
  if (engine.ProviderToUse !== run.provider) {
    throw new MarketingCoreProviderMismatchError(
      'BrandKitEngine is bound to a different provider in this process; nothing was read or written. Run the check for each provider in its own process.',
    );
  }
  run.engineBound = true;
}

// ---------------------------------------------------------------------------------------------
// Ownership — creation IDs captured before each create is attempted
// ---------------------------------------------------------------------------------------------

/** Registers a run-owned primary key (idempotent); the sequence preserves creation order. */
function registerOwned(run, entityName, id) {
  if (id == null || String(id).length === 0 || run.owned.Has(String(id))) return;
  run.ownedSequence += 1;
  run.owned.Set(String(id), { entityName, id: String(id), sequence: run.ownedSequence });
}

/**
 * Intercepts `GetEntityObject` on the run's provider for the duration of the stages. Only objects requested
 * with this run's own `UserInfo` instance are tracked, and only creates: the primary key (generated by
 * `NewRecord()` before any save) is registered *before* `Save()` runs. Restored by `stopOwnershipRecorder`.
 */
function startOwnershipRecorder(run) {
  const provider = run.provider;
  const ownDescriptor = Object.getOwnPropertyDescriptor(provider, 'GetEntityObject');
  const original = provider.GetEntityObject;
  const recording = async (entityName, contextUser, ...rest) => {
    const entity = await original.call(provider, entityName, contextUser, ...rest);
    if (entity && contextUser === run.user) trackCreates(run, entity, entityName);
    return entity;
  };
  Object.defineProperty(provider, 'GetEntityObject', { value: recording, configurable: true, writable: true });
  run.recorder = { ownDescriptor };
}

function trackCreates(run, entity, requestedName) {
  const entityName = entity.EntityInfo?.Name ?? requestedName;
  const save = entity.Save;
  entity.Save = async (...args) => {
    if (!entity.IsSaved) registerOwned(run, entityName, entity.ID);
    return save.apply(entity, args);
  };
}

function stopOwnershipRecorder(run) {
  if (!run.recorder) return;
  const { ownDescriptor } = run.recorder;
  if (ownDescriptor) Object.defineProperty(run.provider, 'GetEntityObject', ownDescriptor);
  else delete run.provider.GetEntityObject;
  run.recorder = null;
}

function record(run, name) {
  run.assertions.push(name);
}

function maybeInjectFailure(run, stage) {
  if (run.injectFailureAt === stage) {
    throw new Error(`Injected failure at stage '${stage}'`);
  }
}

/** Refuses to start when any run-owned name or slug already exists, before anything is registered. */
async function assertNoRunOwnedCollisions(run) {
  const n = run.names;
  const probes = [
    { entityName: ENTITY.Brands, filter: `Slug='${EscapeSQLString(n.brandSlug)}'` },
    { entityName: ENTITY.BrandKits, filter: `Name='${EscapeSQLString(n.brandKitName)}'` },
    { entityName: ENTITY.SplitTests, filter: `Slug='${EscapeSQLString(n.splitTestSlug)}'` },
    { entityName: ENTITY.Lists, filter: `Name IN (${[...n.partitionListNames, n.enrollmentListName].map(quoted).join(', ')})` },
  ];
  for (const probe of probes) {
    const rows = await loadRows(run, probe.entityName, probe.filter);
    if (rows.length > 0) {
      throw new MarketingCoreCollisionError(
        `Run marker '${run.marker}' collides with ${rows.length} existing ${probe.entityName} row(s) [${probe.filter}]; nothing was written`,
      );
    }
  }
}

const quoted = (value) => `'${EscapeSQLString(value)}'`;

// ---------------------------------------------------------------------------------------------
// Stage 1 — Brand -> Brand Kit
// ---------------------------------------------------------------------------------------------

async function runBrandStage(run) {
  const w = MARKETING_CORE_WORLD;
  const kit = await createRunOwnedBrandKit(run);
  const engine = brandKitEngine(run);
  await engine.Config(true, run.user, run.provider);
  run.execution.brand = 'engine: BrandKitEngine (ResolveBrandKit, PublishBrandKitVersion, policy + asset lookups)';

  const live = await engine.ResolveBrandKit({ brandId: kit.BrandID });
  assert.ok(live, 'the run-owned brand must resolve a live brand kit');
  assert.ok(UUIDsEqual(live.BrandKit.ID, kit.ID));
  assert.equal(live.IsPinnedVersion, false);
  assertGenerationGuardrails(engine, live.BrandKit);
  await assertGenerationPolicyDefaults(run, engine);
  record(run, 'brand-resolves-live-kit-with-fail-closed-generation-policy');

  const published = await publishSummitBrandKit(run, engine, kit.ID);
  const originalPrimary = JSON.parse(w.brandKit.Style).Palette[0].Value;
  await assertPinnedSnapshot(run, engine, kit.ID, published.ID, originalPrimary);
  await assertPinnedSnapshotSurvivesWorkingKitEdit(run, engine, kit.ID, published.ID, originalPrimary);
  record(run, 'brand-kit-version-published-and-pinned-snapshot-immutable');

  maybeInjectFailure(run, 'brand');
  return { BrandKitID: kit.ID, BrandKitVersionID: published.ID };
}

/** Creates a run-owned Brand, Brand Kit and assets from the world template; pre-existing kits are never touched. */
async function createRunOwnedBrandKit(run) {
  const w = MARKETING_CORE_WORLD;
  const brand = await saveNew(run, ENTITY.Brands, { Name: run.names.brandName, Slug: run.names.brandSlug, Status: 'Active' });
  const kit = await saveNew(run, ENTITY.BrandKits, {
    Name: run.names.brandKitName,
    BrandID: brand.ID,
    IsDefault: false,
    Status: 'Active',
    Style: w.brandKit.Style,
    Voice: w.brandKit.Voice,
    GenerationPolicy: w.brandKit.GenerationPolicy,
    NeverInvent: w.brandKit.NeverInvent,
    Configuration: w.brandKit.Configuration,
  });
  for (const asset of w.brandKitAssets) {
    await saveNew(run, ENTITY.BrandKitAssets, {
      BrandKitID: kit.ID,
      Name: asset.Name,
      AssetType: asset.AssetType,
      FileID: asset.FileID,
      IsPrimary: asset.IsPrimary,
      Sequence: asset.Sequence,
      IsGenerationReference: asset.IsGenerationReference,
    });
  }
  return kit;
}

function assertGenerationGuardrails(engine, kit) {
  const policy = engine.GetEffectiveGenerationPolicy(kit);
  assert.equal(policy.AllowGeneratedImages, true);
  assert.equal(policy.AllowGeneratedVideo, false);
  assert.equal(policy.AllowSyntheticPeople, false);
  const referenceNames = engine.GetGenerationReferenceAssets(kit.ID).map((a) => a.Name);
  assert.deepEqual(referenceNames, ['Northstar Primary Logo', 'Summit 2027 Hero Texture']);
}

/** A missing kit, or a kit with no `GenerationPolicy`, must fall back to the fail-closed defaults. */
async function assertGenerationPolicyDefaults(run, engine) {
  const noKit = engine.GetEffectiveGenerationPolicy(null);
  assert.equal(noKit.AllowSyntheticPeople, false, 'a missing kit must never allow synthetic people');
  const unsaved = await run.provider.GetEntityObject(ENTITY.BrandKits, run.user);
  unsaved.NewRecord();
  unsaved.Name = `${run.names.brandKitName} (unsaved policy probe)`;
  const noPolicy = engine.GetEffectiveGenerationPolicy(unsaved);
  assert.equal(noPolicy.AllowSyntheticPeople, false, 'a kit without a policy must never allow synthetic people');
  assert.deepEqual(noPolicy, noKit, 'a kit without a policy must resolve the default policy');
}

async function publishSummitBrandKit(run, engine, kitId) {
  const result = await engine.PublishBrandKitVersion({
    brandKitId: kitId,
    changeSummary: 'Summit 2027 launch palette',
    publishedByUser: run.user,
    provider: run.provider,
  });
  assert.equal(result.Success, true, result.ErrorMessage);
  assert.ok(result.Version);
  assert.equal(result.Version.Status, 'Published');
  assert.deepEqual(result.SupersededVersionIDs, [], 'a first publish of a run-owned kit supersedes nothing');
  return result.Version;
}

async function assertPinnedSnapshot(run, engine, kitId, versionId, expectedPrimary) {
  const w = MARKETING_CORE_WORLD;
  const pinned = await engine.ResolveBrandKit({ brandKitId: kitId, brandKitVersionId: versionId });
  assert.ok(pinned, 'published version must resolve in pinned mode');
  assert.equal(pinned.IsPinnedVersion, true);
  assert.equal(pinned.Style?.Palette[0].Value, expectedPrimary);
  assert.deepEqual(pinned.NeverInvent, JSON.parse(w.brandKit.NeverInvent));
  assert.deepEqual(pinned.EditorialVoice?.ToneTraits, ['Curious', 'Precise']);
  assert.equal(pinned.Voice?.VoiceID, 'northstar-narrator-demo');
  assert.equal(pinned.WebTokens?.BorderRadiusPx, 10);
}

const EDITED_PRIMARY_COLOR = '#B91C1C';

/** Edits the live working kit after publishing: pinned reads keep the snapshot, live reads see the edit. */
async function assertPinnedSnapshotSurvivesWorkingKitEdit(run, engine, kitId, versionId, originalPrimary) {
  const originalStyle = await setWorkingKitPrimaryColor(run, kitId, EDITED_PRIMARY_COLOR);
  await engine.Config(true, run.user, run.provider);
  const live = await engine.ResolveBrandKit({ brandKitId: kitId });
  assert.equal(live?.BrandKit.StyleObject?.Palette?.[0]?.Value ?? JSON.parse(live.BrandKit.Style).Palette[0].Value, EDITED_PRIMARY_COLOR);
  await assertPinnedSnapshot(run, engine, kitId, versionId, originalPrimary);

  await writeWorkingKitStyle(run, kitId, originalStyle);
  await engine.Config(true, run.user, run.provider);
  const restored = await engine.ResolveBrandKit({ brandKitId: kitId, brandKitVersionId: versionId });
  assert.equal(restored?.Style?.Palette[0].Value, originalPrimary);
}

async function setWorkingKitPrimaryColor(run, kitId, color) {
  const kit = await loadOne(run, ENTITY.BrandKits, kitId);
  const originalStyle = kit.Style;
  const style = JSON.parse(originalStyle);
  style.Palette[0].Value = color;
  await writeWorkingKitStyle(run, kitId, JSON.stringify(style));
  return originalStyle;
}

async function writeWorkingKitStyle(run, kitId, styleJson) {
  const kit = await loadOne(run, ENTITY.BrandKits, kitId);
  kit.Style = styleJson;
  assert.equal(await kit.Save(), true, `Saving working kit style failed: ${kit.LatestResult?.CompleteMessage ?? ''}`);
}

// ---------------------------------------------------------------------------------------------
// Stage 2 — Brand Kit -> Split Test
// ---------------------------------------------------------------------------------------------

const SUMMIT_VARIANTS = Object.freeze([
  { VariantKey: 'A', Name: 'Control: Reserve your seat', IsControl: true },
  { VariantKey: 'B', Name: 'Treatment: Join Summit 2027', IsControl: false },
]);

async function runSplitTestStage(run, brand) {
  const w = MARKETING_CORE_WORLD;
  run.execution['split-test'] = 'engine: SplitTestEngine.CreateAndPartition (StratifiedPartitioner)';
  const partition = await SplitTestEngine.Instance.CreateAndPartition(
    buildSummitSplitTestInput(run, brand.BrandKitVersionID),
    engineOptions(run),
  );
  assertPartitionRowsOwned(run, partition);

  assert.equal(partition.TotalAudienceCount, w.people.length);
  assert.equal(partition.HoldoutCount, 2);
  assert.equal(partition.PartitionCounts['A'] + partition.PartitionCounts['B'] + partition.HoldoutCount, w.people.length);
  assert.ok(partition.HoldoutListID);
  const members = await loadVariantMembers(run, partition);
  assertStrataBalanced(partition, members);
  record(run, 'split-test-stratified-partition-with-holdout-list-writeback');

  await assertSplitTestPinsBrandKitVersion(run, partition.SplitTestID, brand.BrandKitVersionID);
  record(run, 'split-test-variants-pin-published-brand-kit-version');

  maybeInjectFailure(run, 'split-test');
  return {
    SplitTestID: partition.SplitTestID,
    VariantIDsByKey: partition.VariantIDsByKey,
    VariantListIDs: partition.VariantListIDs,
    HoldoutListID: partition.HoldoutListID,
    PartitionCounts: { A: partition.PartitionCounts['A'], B: partition.PartitionCounts['B'] },
    HoldoutCount: partition.HoldoutCount,
    Members: members,
  };
}

/** Every engine-created row the result names must have been captured as a run-owned create. */
function assertPartitionRowsOwned(run, partition) {
  const ids = [
    partition.SplitTestID,
    partition.HoldoutListID,
    ...Object.values(partition.VariantListIDs),
    ...Object.values(partition.VariantIDsByKey),
  ].filter(Boolean);
  for (const id of ids) assert.ok(run.owned.Has(String(id)), `engine-created row ${id} must be captured as run-owned`);
}

/**
 * Stable partition salt. Without it the engine salts with the (per-run, randomized) slug, so bucket
 * membership would change from run to run; with it, two clean runs partition identically.
 */
export const SUMMIT_PARTITION_HASH_SALT = 'northstar-summit-2027-partition-v1';

function buildSummitSplitTestInput(run, brandKitVersionId) {
  const w = MARKETING_CORE_WORLD;
  return {
    Name: run.names.splitTestName,
    Slug: run.names.splitTestSlug,
    SplitTestGroupID: w.splitTestGroup.ID,
    TargetKind: 'Page',
    AudienceSource: { Kind: 'list', EntityName: ENTITY.People, ListID: w.sourceList.ID },
    PartitionStrategy: 'Stratified',
    StratifyByFields: ['Region', 'Tier'],
    AllocationMode: 'Percentage',
    HoldoutPct: 10,
    MinSampleSizePerVariant: 3,
    Configuration: { BrandKitVersionID: brandKitVersionId, HashSalt: SUMMIT_PARTITION_HASH_SALT },
    Variants: SUMMIT_VARIANTS.map((v) => buildVariant(v, brandKitVersionId)),
    Goals: [
      {
        Name: w.splitTest.PrimaryGoalName,
        GoalRole: 'Primary',
        GoalKind: 'Engagement Event',
        Direction: 'Maximize',
        Configuration: { EventType: 'Form Submit' },
      },
      {
        Name: w.splitTest.GuardrailGoalName,
        GoalRole: 'Guardrail',
        GoalKind: 'Engagement Event',
        Direction: 'Minimize',
        GuardrailKillThreshold: 0.9,
        Configuration: { EventType: 'Custom' },
      },
    ],
  };
}

function buildVariant(variant, brandKitVersionId) {
  return {
    VariantKey: variant.VariantKey,
    Name: variant.Name,
    IsControl: variant.IsControl,
    TrafficWeight: 50,
    Configuration: {
      Payload: { HeroCTA: variant.Name.split(': ')[1], BrandKitVersionID: brandKitVersionId },
    },
  };
}

/**
 * Independently recomputes the per-stratum distribution from the persisted list memberships and the
 * people's `Region`/`Tier`, then checks it against the engine's `StrataBreakdown`: every stratum is fully
 * partitioned and both served arms receive members in every stratum.
 */
function assertStrataBalanced(partition, members) {
  const strata = computeStrataFromMembers(members);
  const people = MARKETING_CORE_WORLD.people;
  const expectedStrata = new Set(people.map((p) => `${p.Region}|${p.Tier}`));
  assert.equal(strata.size, expectedStrata.size, 'every Region/Tier stratum must be represented');
  for (const [stratum, counts] of strata) {
    const total = counts.A + counts.B + counts.Holdout;
    const expectedTotal = people.filter((p) => `${p.Region}|${p.Tier}` === stratum).length;
    assert.equal(total, expectedTotal, `stratum ${stratum} must be fully partitioned`);
    assert.ok(counts.A >= 1 && counts.B >= 1, `stratum ${stratum} must place members in both served arms`);
  }
  const engineCounts = Object.values(partition.StrataBreakdown ?? {}).map((byVariant) => sortedCounts(byVariant));
  const recomputed = [...strata.values()].map((c) => sortedCounts({ A: c.A, B: c.B, Holdout: c.Holdout }));
  assert.deepEqual(engineCounts.sort(compareCountVectors), recomputed.sort(compareCountVectors));
}

function computeStrataFromMembers(members) {
  const byPerson = new UUIDMap();
  for (const p of MARKETING_CORE_WORLD.people) byPerson.Set(p.ID, p);
  const strata = new Map();
  for (const [arm, ids] of [['A', members.A], ['B', members.B], ['Holdout', members.Holdout]]) {
    for (const id of ids) {
      const person = byPerson.Get(id);
      assert.ok(person, `partitioned record ${id} must be a seeded person`);
      const key = `${person.Region}|${person.Tier}`;
      const counts = strata.get(key) ?? { A: 0, B: 0, Holdout: 0 };
      counts[arm] += 1;
      strata.set(key, counts);
    }
  }
  return strata;
}

/** Normalizes one stratum's per-variant counts to a sorted count vector (variant keys differ per source). */
function sortedCounts(byVariant) {
  return Object.values(byVariant)
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
}

function compareCountVectors(a, b) {
  return JSON.stringify(a).localeCompare(JSON.stringify(b));
}

/** Parses the stored JSON configurations and compares the pinned version IDs exactly. */
async function assertSplitTestPinsBrandKitVersion(run, splitTestId, brandKitVersionId) {
  const test = await loadOne(run, ENTITY.SplitTests, splitTestId);
  const testConfig = parseJsonField(test.Configuration);
  assert.ok(UUIDsEqual(testConfig?.BrandKitVersionID, brandKitVersionId), 'split test must pin the published brand kit version');
  assert.equal(testConfig?.HashSalt, SUMMIT_PARTITION_HASH_SALT, 'split test must persist the stable partition salt');

  const variants = await loadRows(run, ENTITY.SplitTestVariants, `SplitTestID='${splitTestId}'`);
  const served = variants.filter((v) => v.VariantKey === 'A' || v.VariantKey === 'B');
  assert.equal(served.length, 2);
  for (const v of served) {
    const config = parseJsonField(v.Configuration);
    assert.ok(
      UUIDsEqual(config?.Payload?.BrandKitVersionID, brandKitVersionId),
      `variant ${v.VariantKey} must pin the published brand kit version`,
    );
  }
}

function parseJsonField(value) {
  if (value == null) return null;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

// ---------------------------------------------------------------------------------------------
// Stage 3 — Split Test -> Engagement
// ---------------------------------------------------------------------------------------------

async function runEngagementStage(run, split) {
  const members = split.Members;
  await assertEngagementApiCreateFailsClosed(run);
  record(run, 'engagement-api-create-fails-closed');

  const treatmentAssignment = await assertStickyPrincipalCarryover(run, split, members.B[0]);
  await assertStickyVisitorAssignment(run, split);
  record(run, 'engagement-sticky-assignment-and-signed-carryover');

  const exposed = await exposePartitionedPrincipals(run, split);
  const plan = buildConversionPlan(members);
  const intended = await ingestConversionEvents(run, split, plan);
  const persisted = await assertPersistedConversionsExact(run, split, intended, plan);
  record(run, 'engagement-persisted-events-match-expected-attribution');
  const snapshots = await SplitTestEngine.Instance.ComputeSnapshots(
    { SplitTestID: split.SplitTestID },
    engineOptions(run, run.conversionAt),
  );
  assert.equal(snapshots.Killed, false);
  assert.equal(snapshots.ExcludedMachineEventCount, plan.machine.length);
  const primaryA = findPrimarySnapshot(snapshots, 'A');
  const primaryB = findPrimarySnapshot(snapshots, 'B');
  assert.equal(primaryA.ConversionsCount, plan.humanA.length);
  assert.equal(primaryB.ConversionsCount, plan.humanB.length);
  record(run, 'engagement-snapshots-exclude-machine-events');

  maybeInjectFailure(run, 'engagement');
  return {
    Members: members,
    TreatmentAssignment: treatmentAssignment,
    ExposedPrincipals: exposed,
    // Derived from the persisted rows, not from the plan: enrollment must follow what was recorded.
    HumanConverterIDs: persisted.HumanConverterIDs,
    MachineOnlyIDs: persisted.MachineOnlyIDs,
    PlannedHumanConverterIDs: [...plan.humanA, ...plan.humanB],
    ConversionsA: primaryA.ConversionsCount,
    ConversionsB: primaryB.ConversionsCount,
    ExcludedMachineEventCount: snapshots.ExcludedMachineEventCount,
  };
}

/**
 * `MJ: Engagement Events` disables API creates. Confirms the flag on the provider's metadata and that an
 * ordinary `BaseEntity.Save()` of a new event is refused (thrown or `false`).
 */
async function assertEngagementApiCreateFailsClosed(run) {
  const info = run.provider.EntityByName(ENTITY.EngagementEvents);
  assert.ok(info, `${ENTITY.EngagementEvents} must exist in the provider metadata`);
  assert.equal(info.AllowCreateAPI, false, `${ENTITY.EngagementEvents} must keep AllowCreateAPI disabled`);

  const event = await run.provider.GetEntityObject(ENTITY.EngagementEvents, run.user);
  event.NewRecord();
  event.EventType = 'Page View';
  event.Channel = 'Web';
  event.IsMachineEvent = false;
  event.OccurredAt = run.now;
  let saved = false;
  let refusal = '';
  try {
    saved = await event.Save();
    refusal = event.LatestResult?.CompleteMessage ?? '';
  } catch (err) {
    refusal = err instanceof Error ? err.message : String(err);
  }
  assert.equal(saved, false, `API create of ${ENTITY.EngagementEvents} must be refused`);
  assert.match(refusal, /CREATE not allowed|AllowCreateAPI|not allowed/i);
}

async function loadVariantMembers(run, partition) {
  const listIds = [partition.VariantListIDs['A'], partition.VariantListIDs['B'], partition.HoldoutListID];
  const details = await loadRows(run, ENTITY.ListDetails, `ListID IN (${listIds.map((id) => `'${id}'`).join(', ')})`);
  const idsFor = (listId) =>
    details
      .filter((d) => UUIDsEqual(d.ListID, listId))
      .map((d) => String(d.RecordID))
      .sort((a, b) => a.localeCompare(b));
  return {
    A: idsFor(partition.VariantListIDs['A']),
    B: idsFor(partition.VariantListIDs['B']),
    Holdout: idsFor(partition.HoldoutListID),
  };
}

function principalSubject(recordId) {
  return { SubjectKind: 'Principal', EntityID: MARKETING_CORE_WORLD.entities.People, RecordID: recordId };
}

/** Carryover is signed and verified with an explicit secret and clock; it expires exactly at its TTL. */
async function assertStickyPrincipalCarryover(run, split, treatmentPersonId) {
  const w = MARKETING_CORE_WORLD;
  const assignment = await SplitTestEngine.Instance.Assign(
    { SplitTestID: split.SplitTestID, Subject: principalSubject(treatmentPersonId), RecordExposureImmediately: false },
    engineOptions(run),
  );
  assert.equal(assignment.WasExisting, true);
  assert.equal(assignment.VariantKey, 'B');
  assert.ok(assignment.CarryoverToken);
  const verifyAt = (nowMs) => VerifyCarryoverToken(assignment.CarryoverToken, { NowMs: nowMs, Secret: w.carryoverSecret });
  const valid = verifyAt(run.now.getTime());
  assert.equal(valid.Valid, true, valid.ErrorMessage);
  assert.equal(valid.VariantKey, 'B');
  const ttlHours = JSON.parse(w.splitTestGroup.Configuration).CarryoverTokenTTLHours;
  assert.equal(valid.ExpiresAtMs, run.now.getTime() + ttlHours * MS_PER_HOUR, 'token expiry must equal the group TTL');
  assert.equal(verifyAt(valid.ExpiresAtMs + MS_PER_SECOND).ErrorCode, 'EXPIRED_TOKEN');
  return assignment;
}

const MS_PER_HOUR = 60 * 60 * 1000; // Millisecond conversion for the group's CarryoverTokenTTLHours
const MS_PER_SECOND = 1000; // One second past expiry probes the TTL boundary

async function assertStickyVisitorAssignment(run, split) {
  const visitorId = MARKETING_CORE_WORLD.visitors[0].ID;
  const subject = { SubjectKind: 'Visitor', VisitorID: visitorId };
  const assign = () =>
    SplitTestEngine.Instance.Assign(
      { SplitTestID: split.SplitTestID, Subject: subject, RecordExposureImmediately: false },
      engineOptions(run),
    );
  const first = await assign();
  const again = await assign();
  assert.equal(again.WasExisting, true);
  assert.equal(again.VariantKey, first.VariantKey);
  assert.ok(UUIDsEqual(again.AssignmentID, first.AssignmentID));
}

/** Records exposure counters on assignments only (no API-created `'Split Test Expose'` events). */
async function exposePartitionedPrincipals(run, split) {
  const assignments = await loadRows(run, ENTITY.SplitTestAssignments, `SplitTestID='${split.SplitTestID}'`);
  let exposed = 0;
  for (const a of assignments) {
    if (a.RecordID == null) continue;
    const result = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: String(a.ID), Channel: 'Web', EmitEngagementEvent: false },
      engineOptions(run),
    );
    if (result.Recorded) exposed += 1;
  }
  assert.equal(exposed, split.PartitionCounts.A + split.PartitionCounts.B, 'holdout principals must never be exposed');
  return exposed;
}

/** Deterministic conversion plan: 2 human Control converters, 4 human Treatment converters, 3 bot-only Control hits. */
function buildConversionPlan(members) {
  return {
    humanA: members.A.slice(0, 2),
    humanB: members.B.slice(0, 4),
    machine: members.A.slice(2, 5),
  };
}

async function ingestConversionEvents(run, split, plan) {
  const build = (variantKey, recordId, isMachine) => ({
    ID: randomUUID(),
    SplitTestID: split.SplitTestID,
    SplitTestVariantID: split.VariantIDsByKey[variantKey],
    PrincipalEntityID: MARKETING_CORE_WORLD.entities.People,
    PrincipalRecordID: recordId,
    EventType: 'Form Submit',
    Channel: 'Web',
    CampaignCode: 'SUMMIT2027',
    IsMachineEvent: isMachine,
    OccurredAt: run.conversionAt,
  });
  const events = [
    ...plan.humanA.map((id) => build('A', id, false)),
    ...plan.humanB.map((id) => build('B', id, false)),
    ...plan.machine.map((id) => build('A', id, true)),
  ];
  await ingestEngagementEvents(run, events);
  return events;
}

/** Attribution tuple of one engagement row; UUID parts are case-normalized for set comparison. */
function attributionKey(row) {
  const id = (value) => String(value ?? '').toLowerCase();
  return [id(row.PrincipalEntityID), id(row.PrincipalRecordID), id(row.SplitTestVariantID), row.EventType, Boolean(row.IsMachineEvent)].join('|');
}

/**
 * Reads the persisted `MJ: Engagement Events` rows back (checked, uncached) and requires them to equal the
 * expected `(PrincipalEntityID, PrincipalRecordID, SplitTestVariantID, EventType, IsMachineEvent)` tuples
 * exactly — aggregate arm totals alone cannot detect events attributed to the wrong person. Returns the
 * human converters and machine-only principals as derived from the persisted rows, after independently
 * checking them against the plan.
 */
async function assertPersistedConversionsExact(run, split, intended, plan) {
  const persisted = await loadRows(run, ENTITY.EngagementEvents, `SplitTestID='${split.SplitTestID}'`);
  const actualKeys = persisted.map(attributionKey).sort();
  const expectedKeys = intended.map(attributionKey).sort();
  assert.deepEqual(actualKeys, expectedKeys, 'persisted engagement events must match the expected attribution tuples exactly');

  const humanConverters = uniqueIds(persisted.filter((e) => !Boolean(e.IsMachineEvent) && e.EventType === 'Form Submit').map((e) => e.PrincipalRecordID));
  assertSameMembers(humanConverters, [...plan.humanA, ...plan.humanB], 'persisted human converters must equal the planned converters');
  const humanSet = new UUIDSet(humanConverters);
  const machineOnly = uniqueIds(persisted.filter((e) => Boolean(e.IsMachineEvent)).map((e) => e.PrincipalRecordID)).filter((id) => !humanSet.Has(id));
  assertSameMembers(machineOnly, plan.machine, 'persisted machine-only principals must equal the planned bot traffic');
  return { HumanConverterIDs: humanConverters, MachineOnlyIDs: machineOnly };
}

function uniqueIds(ids) {
  const seen = new UUIDSet();
  const out = [];
  for (const id of ids.map(String)) {
    if (seen.Has(id)) continue;
    seen.Add(id);
    out.push(id);
  }
  return out;
}

/**
 * Writes engagement rows through a validated ingestion path. Every event ID is registered as run-owned
 * before anything is written.
 *
 *   1. `options.EngagementIngestor` — the caller's validated ingestion adapter (e.g. the merged
 *      `EngagementEventService`) persists them.
 *   2. Otherwise each event is built as an `MJ: Engagement Events` entity object and must pass
 *      `Validate()` (as the ingestion service requires before its direct insert), and then a
 *      parameterized `ExecuteSQL` INSERT runs only where it is honest to do so: on the in-memory fixture
 *      provider (reported as synthetic), or where the entity metadata opts in with `AllowDirectSQLInsert`.
 *   3. Anything else throws before the first engagement write.
 */
async function ingestEngagementEvents(run, events) {
  for (const event of events) registerOwned(run, ENTITY.EngagementEvents, event.ID);
  if (typeof run.options.EngagementIngestor === 'function') {
    run.execution.engagement = 'hook: options.EngagementIngestor (validated engagement ingestion adapter)';
    // Copies: an adapter must not be able to rewrite the expected attribution the check verifies against.
    await run.options.EngagementIngestor(events.map((e) => ({ ...e })), { ContextUser: run.user, Provider: run.provider });
    return;
  }
  const path = resolveDirectInsertPath(run);
  run.execution.engagement = `engine: SplitTestEngine (Assign, RecordExposure, ComputeSnapshots) + carryover tokens; events: ${path}`;
  const provider = run.provider;
  const info = provider.EntityByName(ENTITY.EngagementEvents);
  const table = provider.QuoteSchemaAndView(info.SchemaName, info.BaseTable);
  for (const event of events) {
    await assertEngagementEventValid(run, event);
    const columns = Object.keys(event);
    const sql = `INSERT INTO ${table} (${columns.map((c) => provider.QuoteIdentifier(c)).join(', ')}) VALUES (${columns
      .map((_, idx) => provider.BuildParameterPlaceholder(idx))
      .join(', ')})`;
    await provider.ExecuteSQL(sql, columns.map((c) => event[c]), { isMutation: true }, run.user);
  }
}

const DIRECT_SQL_METHODS = ['ExecuteSQL', 'QuoteSchemaAndView', 'QuoteIdentifier', 'BuildParameterPlaceholder'];

/** Decides whether the check may insert engagement rows itself, and how the path is reported. */
function resolveDirectInsertPath(run) {
  const provider = run.provider;
  const capable = DIRECT_SQL_METHODS.every((method) => typeof provider[method] === 'function');
  const info = provider.EntityByName(ENTITY.EngagementEvents);
  if (capable && provider.MarketingCoreFixture === true) {
    return 'synthetic entity-validated parameterized INSERT on the in-memory fixture provider (production runs pass options.EngagementIngestor)';
  }
  if (capable && info?.AllowDirectSQLInsert === true) {
    return 'entity-validated parameterized INSERT (MJ: Engagement Events opts in with AllowDirectSQLInsert)';
  }
  throw new Error(
    `${ENTITY.EngagementEvents} does not opt in to direct SQL inserts (AllowDirectSQLInsert) and this is not the in-memory fixture provider; pass options.EngagementIngestor (a validated ingestion adapter such as EngagementEventService)`,
  );
}

/** Builds the event as an entity object and requires `Validate()` to pass before the row is written. */
async function assertEngagementEventValid(run, event) {
  const entity = await run.provider.GetEntityObject(ENTITY.EngagementEvents, run.user);
  entity.NewRecord();
  for (const [key, value] of Object.entries(event)) entity[key] = value;
  assert.equal(typeof entity.Validate, 'function', `${ENTITY.EngagementEvents} entity objects must expose Validate()`);
  const validation = entity.Validate();
  const details = (validation.Errors ?? []).map((e) => e.Message).join('; ');
  assert.equal(validation.Success, true, `engagement event ${event.ID} failed validation: ${details}`);
}

function findPrimarySnapshot(snapshots, variantKey) {
  const snap = snapshots.Snapshots.find(
    (s) => s.VariantKey === variantKey && s.GoalName === MARKETING_CORE_WORLD.splitTest.PrimaryGoalName,
  );
  assert.ok(snap, `primary snapshot for variant ${variantKey} must exist`);
  return snap;
}

// ---------------------------------------------------------------------------------------------
// Stage 4 — Engagement -> Comms
// ---------------------------------------------------------------------------------------------

async function runCommsStage(run, split, engagement) {
  const adapter = new CommsSurfaceAdapter();
  const registerLink = `https://summit.${MARKETING_CORE_DEMO_DOMAIN}/register?utm_source=email`;
  assertDecoratedLinkCarriesVerifiedToken(run, adapter, engagement, registerLink);
  record(run, 'comms-links-carry-signed-split-test-token');

  const suppressed = await evaluateSuppression(run, split, adapter, registerLink);
  assertSameMembers(suppressed, engagement.Members.Holdout, 'exactly the holdout members must be send-suppressed');
  record(run, 'comms-holdout-send-suppressed');

  const audienceIds = await resolveCommsAudience(run, split, engagement);
  assertSameMembers(audienceIds, expectedAudienceIds(engagement.Members), 'comms audience must equal served minus holdout minus opt-outs');
  for (const id of audienceIds) {
    assert.ok(personById(id).Email.endsWith(`@${MARKETING_CORE_DEMO_DOMAIN}`));
  }
  record(run, 'comms-audience-subtracts-holdout-and-opt-outs');

  maybeInjectFailure(run, 'comms');
  return { AudienceIDs: sortIds(audienceIds), SuppressedIDs: sortIds(suppressed) };
}

/** Decodes the token from the decorated URL and verifies it with the explicit secret and clock. */
function assertDecoratedLinkCarriesVerifiedToken(run, adapter, engagement, registerLink) {
  const w = MARKETING_CORE_WORLD;
  const applied = adapter.ApplyVariant(
    {
      PrincipalEntityID: w.entities.People,
      PrincipalRecordID: engagement.Members.B[0],
      OutboundLinks: [registerLink],
    },
    engagement.TreatmentAssignment,
  );
  assert.equal(applied.SuppressSend, false);
  const token = ExtractCarryoverTokenFromURL(applied.DecoratedLinks[0]);
  assert.ok(token, 'decorated link must carry a carryover token');
  const verified = VerifyCarryoverToken(token, { NowMs: run.now.getTime(), Secret: w.carryoverSecret });
  assert.equal(verified.Valid, true, verified.ErrorMessage);
  assert.equal(verified.VariantKey, 'B');
  assert.equal(token, engagement.TreatmentAssignment.CarryoverToken);
  const decorated = new URL(applied.DecoratedLinks[0]);
  assert.equal(decorated.searchParams.get('utm_source'), 'email', 'decoration must preserve existing query parameters');
}

/** Evaluates every partitioned principal; returns the IDs whose send is suppressed. */
async function evaluateSuppression(run, split, adapter, link) {
  const m = split.Members;
  const suppressed = [];
  for (const id of [...m.A, ...m.B, ...m.Holdout]) {
    const evaluation = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      adapter,
      { PrincipalEntityID: MARKETING_CORE_WORLD.entities.People, PrincipalRecordID: id, OutboundLinks: [link] },
      { SplitTestID: split.SplitTestID },
      engineOptions(run),
    );
    assert.equal(evaluation.Applied.SuppressSend, evaluation.Assignment.IsHoldout);
    if (evaluation.Applied.SuppressSend) suppressed.push(id);
  }
  return suppressed;
}

async function resolveCommsAudience(run, split, engagement) {
  const m = engagement.Members;
  if (typeof run.options.CommsAudienceSender === 'function') {
    run.execution.comms = 'engine: CommsSurfaceAdapter + EvaluateWithSurfaceAdapter; audience: hook options.CommsAudienceSender';
    const result = await run.options.CommsAudienceSender({
      SplitTestID: split.SplitTestID,
      VariantListIDs: split.VariantListIDs,
      HoldoutListID: split.HoldoutListID,
      ContextUser: run.user,
      Provider: run.provider,
    });
    return result.RecipientRecordIDs.map(String);
  }
  run.execution.comms = 'engine: CommsSurfaceAdapter + EvaluateWithSurfaceAdapter; audience: local consent contract';
  return BuildSummitCommsAudience(MARKETING_CORE_WORLD.people, [...m.A, ...m.B], m.Holdout).map((p) => p.ID);
}

/** Expected audience computed from the world's consent records, independent of the audience builder. */
function expectedAudienceIds(members) {
  const optedIn = new UUIDSet(MARKETING_CORE_WORLD.people.filter((p) => p.MarketingConsent === 'Opted In').map((p) => p.ID));
  const holdout = new UUIDSet(members.Holdout);
  return [...members.A, ...members.B].filter((id) => optedIn.Has(id) && !holdout.Has(id));
}

function personById(id) {
  const person = MARKETING_CORE_WORLD.people.find((p) => UUIDsEqual(p.ID, id));
  assert.ok(person, `record ${id} must be a seeded person`);
  return person;
}

// ---------------------------------------------------------------------------------------------
// Stage 5 — Comms -> Workflow enrollment
// ---------------------------------------------------------------------------------------------

async function runWorkflowStage(run, engagement, comms) {
  const audience = new UUIDSet(comms.AudienceIDs);
  // Candidates come from the persisted human conversions; the expected set is computed independently
  // from the plan, and both must agree.
  const expected = engagement.HumanConverterIDs.filter((id) => audience.Has(id));
  const plannedExpected = engagement.PlannedHumanConverterIDs.filter((id) => audience.Has(id));
  assertSameMembers(expected, plannedExpected, 'enrollment candidates from persisted conversions must equal the expected enrollment set');
  const enroller = isWorkflowEnroller(run.options.WorkflowEnroller) ? hookEnroller(run) : await localEnroller(run);

  const firstPass = await enroller.Enroll(expected);
  const secondPass = await enroller.Enroll(expected);
  assert.equal(firstPass, expected.length);
  assert.equal(secondPass, 0, 're-enrollment must be idempotent');
  record(run, 'workflow-enrollment-is-idempotent');

  const enrolled = await enroller.Members();
  assertSameMembers(enrolled, expected, 'enrollment must equal consented human converters exactly');
  assertSameMembers(enrolled, plannedExpected, 'enrollment must equal the independently expected enrollment set');
  const enrolledSet = new UUIDSet(enrolled);
  for (const machineOnlyId of engagement.MachineOnlyIDs) {
    assert.ok(!enrolledSet.Has(machineOnlyId), 'bot-only principal must never enroll');
  }
  record(run, 'workflow-excludes-machine-only-and-non-consented-principals');

  maybeInjectFailure(run, 'workflow');
  return { Workflow: MARKETING_CORE_WORLD.workflow.Name, EnrolledCount: enrolled.length, EnrolledIDs: sortIds(enrolled) };
}

/** Local enrollment contract: an `MJ: Lists` enrollment list with idempotent `MJ: List Details` rows. */
async function localEnroller(run) {
  const w = MARKETING_CORE_WORLD;
  run.execution.workflow = 'local enrollment contract (MJ: Lists + MJ: List Details)';
  const list = await saveNew(run, ENTITY.Lists, {
    Name: run.names.enrollmentListName,
    EntityID: w.entities.People,
    UserID: w.users[0].ID,
  });
  const members = async () =>
    (await loadRows(run, ENTITY.ListDetails, `ListID='${list.ID}'`)).map((d) => String(d.RecordID));
  return {
    Members: members,
    async Enroll(principalIds) {
      const existing = new UUIDSet(await members());
      let added = 0;
      for (const id of principalIds) {
        if (existing.Has(id)) continue;
        await saveNew(run, ENTITY.ListDetails, { ListID: list.ID, RecordID: id, Status: 'Active', Sequence: existing.Size + added });
        added += 1;
      }
      return added;
    },
  };
}

function isWorkflowEnroller(candidate) {
  return candidate != null && typeof candidate.Enroll === 'function' && typeof candidate.Members === 'function';
}

/**
 * Post-merge hook: a workflow enrollment service supplied by the caller as
 * `{ Enroll(ids, ctx) -> { EnrolledCount, CreatedRecords? }, Members(ctx) -> ids }`; created rows join cleanup.
 */
function hookEnroller(run) {
  run.execution.workflow = 'hook: options.WorkflowEnroller (merged workflow enrollment service)';
  const enroller = run.options.WorkflowEnroller;
  const context = { ContextUser: run.user, Provider: run.provider, Workflow: MARKETING_CORE_WORLD.workflow.Name };
  const track = (created) => {
    for (const item of created ?? []) registerOwned(run, item.entityName, item.id);
  };
  return {
    async Enroll(principalIds) {
      const result = await enroller.Enroll(principalIds, context);
      track(result.CreatedRecords);
      return result.EnrolledCount;
    },
    async Members() {
      return (await enroller.Members(context)).map(String);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

function sortIds(ids) {
  return [...ids].map(String).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

function assertSameMembers(actual, expected, message) {
  const actualSet = new UUIDSet(actual);
  const expectedSet = new UUIDSet(expected);
  assert.equal(actualSet.Size, actual.length, `${message} (duplicate members)`);
  assert.equal(actualSet.Size, expectedSet.Size, message);
  for (const id of expected) assert.ok(actualSet.Has(id), `${message} (missing ${id})`);
}

/** Creates a record; its ID is registered as run-owned before `Save()` is attempted. */
async function saveNew(run, entityName, fields) {
  const entity = await run.provider.GetEntityObject(entityName, run.user);
  entity.NewRecord();
  for (const [key, value] of Object.entries(fields)) {
    entity[key] = value;
  }
  registerOwned(run, entity.EntityInfo?.Name ?? entityName, entity.ID);
  const saved = await entity.Save();
  assert.equal(saved, true, `Failed saving ${entityName}: ${entity.LatestResult?.CompleteMessage ?? ''}`);
  return entity;
}

async function loadOne(run, entityName, id) {
  const entity = await run.provider.GetEntityObject(entityName, run.user);
  assert.equal(await entity.Load(id), true, `${entityName} '${id}' must exist`);
  return entity;
}

async function loadRows(run, entityName, filter) {
  const result = await run.provider.RunView(
    { EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object', BypassCache: true },
    run.user,
  );
  assert.equal(result.Success, true, `RunView on ${entityName} [${filter}] failed: ${result.ErrorMessage ?? ''}`);
  return result.Results ?? [];
}

function buildSummary(split, engagement, comms, workflow) {
  return {
    PartitionCounts: split.PartitionCounts,
    HoldoutCount: split.HoldoutCount,
    ExposedPrincipals: engagement.ExposedPrincipals,
    ConversionsA: engagement.ConversionsA,
    ConversionsB: engagement.ConversionsB,
    ExcludedMachineEventCount: engagement.ExcludedMachineEventCount,
    AudienceSize: comms.AudienceIDs.length,
    SuppressedCount: comms.SuppressedIDs.length,
    Workflow: workflow.Workflow,
    EnrolledCount: workflow.EnrolledCount,
  };
}

// ---------------------------------------------------------------------------------------------
// Cleanup — runs on every exit path, deletes captured creation IDs only, and never swallows a failure
// ---------------------------------------------------------------------------------------------

/**
 * Children before parents. Run-owned entities not listed here (e.g. rows a workflow hook reports) are
 * deleted afterwards in reverse creation order.
 */
const DELETE_ORDER = Object.freeze([
  ENTITY.EngagementEvents,
  ENTITY.SplitTestSnapshots,
  ENTITY.SplitTestAssignments,
  ENTITY.ListDetails,
  ENTITY.SplitTestGoals,
  ENTITY.SplitTestVariants,
  ENTITY.SplitTests,
  ENTITY.Lists,
  ENTITY.BrandKitVersions,
  ENTITY.BrandKitAssets,
  ENTITY.BrandKits,
  ENTITY.Brands,
]);

/** Run-owned pointers that must be cleared before their targets can be deleted. */
const OWNED_POINTERS = Object.freeze([
  { entityName: ENTITY.SplitTests, fields: ['WinnerVariantID', 'HoldoutListID'] },
  { entityName: ENTITY.BrandKits, fields: ['CurrentPublishedVersionID'] },
]);

/**
 * Removes exactly the run-owned creation IDs. Each read and delete is guarded on its own, so one failure
 * is recorded (with entity and filter context) and the remaining independent steps still run. Nothing is
 * ever selected by name, slug or foreign key, so a record the run did not create cannot be deleted.
 */
async function cleanupRunOwnedRecords(run) {
  const outcome = { deleted: 0, failures: [], verified: false };
  const groups = groupOwnedByEntity(run);
  for (const pointer of OWNED_POINTERS) {
    const ids = groups.get(pointer.entityName);
    if (ids) await clearOwnedPointers(run, pointer, ids, outcome);
  }
  for (const [entityName, ids] of groups) {
    await deleteOwnedRows(run, entityName, ids, outcome);
  }
  outcome.verified = await verifyCleanupComplete(run, groups, outcome);
  return outcome;
}

/** Run-owned IDs grouped by entity, in delete order (children first, then reverse creation order). */
function groupOwnedByEntity(run) {
  const items = [...run.owned.Values()].sort((a, b) => b.sequence - a.sequence);
  const rank = (entityName) => {
    const idx = DELETE_ORDER.indexOf(entityName);
    return idx >= 0 ? idx : DELETE_ORDER.length;
  };
  const entityNames = [...new Set(items.map((i) => i.entityName))].sort((a, b) => rank(a) - rank(b));
  const groups = new Map();
  for (const entityName of entityNames) groups.set(entityName, items.filter((i) => i.entityName === entityName).map((i) => i.id));
  return groups;
}

const idInFilter = (ids) => `ID IN (${ids.map(quoted).join(', ')})`;

async function clearOwnedPointers(run, pointer, ids, outcome) {
  const rows = await checkedRows(run, pointer.entityName, idInFilter(ids), outcome);
  for (const row of rows ?? []) {
    if (pointer.fields.every((field) => row[field] == null)) continue;
    await guard(outcome, `Clear ${pointer.entityName} ${row.ID} ${pointer.fields.join('/')}`, async () => {
      for (const field of pointer.fields) row[field] = null;
      if (!(await row.Save())) throw new Error(row.LatestResult?.CompleteMessage ?? 'save failed');
    });
  }
}

/** Deletes the rows a checked read finds for the owned IDs; an ID the read does not return was never written. */
async function deleteOwnedRows(run, entityName, ids, outcome) {
  const filter = idInFilter(ids);
  const rows = await checkedRows(run, entityName, filter, outcome);
  for (const row of rows ?? []) {
    await guard(outcome, `Delete ${entityName} ${row.ID}`, async () => {
      if (!(await row.Delete())) throw new Error(row.LatestResult?.CompleteMessage ?? 'delete failed');
      outcome.deleted += 1;
    });
  }
}

/**
 * A checked, uncached read whose failure is recorded with entity and filter context. Returns `null` when
 * the result cannot be trusted — a failed read is never treated as an empty one.
 */
async function checkedRows(run, entityName, filter, outcome, resultType = 'entity_object') {
  try {
    const params = { EntityName: entityName, ExtraFilter: filter, ResultType: resultType, BypassCache: true };
    if (resultType === 'simple') params.Fields = ['ID'];
    const result = await run.provider.RunView(params, run.user);
    if (result?.Success === true) return result.Results ?? [];
    outcome.failures.push(`Read ${entityName} [${filter}] failed: ${result?.ErrorMessage || 'unknown error'}`);
  } catch (err) {
    outcome.failures.push(`Read ${entityName} [${filter}] threw: ${errorMessage(err)}`);
  }
  return null;
}

async function guard(outcome, label, operation) {
  try {
    await operation();
  } catch (err) {
    outcome.failures.push(`${label}: ${errorMessage(err)}`);
  }
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Proves absence: for every entity, a successful uncached read of the owned IDs must return zero rows.
 * A failed read is a failure (absence unproven), never a pass.
 */
async function verifyCleanupComplete(run, groups, outcome) {
  for (const [entityName, ids] of groups) {
    const filter = idInFilter(ids);
    const rows = await checkedRows(run, entityName, filter, outcome, 'simple');
    if (rows && rows.length > 0) {
      outcome.failures.push(`Verify ${entityName} removed: ${rows.length} run-owned row(s) still present [${rows.map((r) => r.ID).join(', ')}]`);
    }
  }
  return outcome.failures.length === 0;
}

// ---------------------------------------------------------------------------------------------
// Process state — the Brand Kit cache must provably hold no run-owned record
// ---------------------------------------------------------------------------------------------

const BRAND_KIT_CACHE = Object.freeze([
  { entityName: ENTITY.BrandKits, property: '_brandKits', read: (engine) => engine.BrandKits },
  { entityName: ENTITY.BrandKitAssets, property: '_brandKitAssets', read: (engine) => engine.BrandKitAssets },
  { entityName: ENTITY.Brands, property: '_brands', read: (engine) => engine.Brands },
  { entityName: ENTITY.BrandKitVersions, property: '_brandKitVersions', read: (engine) => engine.BrandKitVersions },
]);

/**
 * Reloads the Brand Kit cache and proves the reload. `BaseEngine.Config()` logs a failed refresh and
 * resolves normally, and `Loaded` stays true, so neither a thrown error nor `Loaded` is evidence. Instead,
 * for every cached entity: the property must report a successful load, the cached ID set must equal a
 * successful uncached provider read, and no run-owned ID may remain. Skipped when the run wrote nothing
 * or never verified the engine is bound to its provider (another provider's cache is never refreshed).
 */
async function restoreProcessState(run, cleanup) {
  if (!cleanup || !run.engineBound || run.owned.Size === 0) return;
  const engine = brandKitEngine(run);
  const before = cleanup.failures.length;
  if (engine.ProviderToUse !== run.provider) {
    cleanup.failures.push('Refresh BrandKitEngine cache: engine is bound to a different provider; refresh skipped');
  } else {
    await guard(cleanup, 'Refresh BrandKitEngine cache', () => engine.Config(true, run.user, run.provider));
    for (const cache of BRAND_KIT_CACHE) await verifyBrandKitCache(run, engine, cache, cleanup);
  }
  if (cleanup.failures.length > before) cleanup.verified = false;
}

async function verifyBrandKitCache(run, engine, cache, cleanup) {
  const label = `Verify BrandKitEngine ${cache.entityName} cache`;
  if (!engine.PropertyLoadedSuccessfully(cache.property)) {
    cleanup.failures.push(`${label}: refresh did not load successfully`);
    return;
  }
  const providerRows = await checkedRows(run, cache.entityName, '', cleanup, 'simple');
  if (!providerRows) {
    cleanup.failures.push(`${label}: refresh completeness cannot be proved (provider read failed)`);
    return;
  }
  const cached = (cache.read(engine) ?? []).map((r) => String(r.ID));
  const lingering = cached.filter((id) => run.owned.Has(id));
  if (lingering.length > 0) cleanup.failures.push(`${label}: run-owned record(s) still cached [${lingering.join(', ')}]`);
  const cachedSet = new UUIDSet(cached);
  const providerIds = providerRows.map((r) => String(r.ID));
  const missing = providerIds.filter((id) => !cachedSet.Has(id));
  if (cachedSet.Size !== providerIds.length || missing.length > 0) {
    cleanup.failures.push(`${label}: cache (${cachedSet.Size}) does not match the provider (${providerIds.length})`);
  }
}


// ---------------------------------------------------------------------------------------------
// Cross-pillar Web Studio checks: multi-brand AA, holdout isolation, machine-event exclusion via
// BotEventClassifier, and GDPR tombstone boundaries (pure — no provider, no writes)
// ---------------------------------------------------------------------------------------------

/** Fixed clock for the cross-pillar check (matches the world's `campaignNow`). */
const CROSS_PILLAR_NOW = Date.parse(MARKETING_CORE_WORLD.campaignNow);

/** Assertion groups `runMarketingCoreWebStudioCrossPillarCheck` passes on success. */
export const MARKETING_CORE_CROSS_PILLAR_ASSERTIONS = Object.freeze(['multi-brand-aa', 'engine-parity', 'lifecycles', 'multi-arm-bandit', 'holdout-isolation', 'machine-exclusion', 'gdpr-tombstone', 'personas']);

function parseConfig(value) {
  return typeof value === 'string' && value.length > 0 ? JSON.parse(value) : value ?? null;
}

const compilePalette = (style, webTokens = null) => CompileBrandKitCssVariables({ Style: style, WebTokens: webTokens });

/**
 * WCAG 2.1 AA for every brand palette in the world: the Marketing Core Northstar kit, every
 * Web Studio kit version of BOTH brands, and both dark-mode palettes. The two brands' primaries differ.
 */
function auditMultiBrandAccessibility() {
  const audits = [{ Label: 'marketing-core:northstar', Compiled: compilePalette(parseConfig(MARKETING_CORE_WORLD.brandKit.Style)) }];
  for (const brand of ListWebStudioBrands()) {
    for (const v of brand.Versions) {
      const config = BuildBrandKitVersionConfiguration(brand.Key, v.VersionNumber);
      audits.push({ Label: `${brand.Key}:v${v.VersionNumber}:${v.Status}`, Compiled: compilePalette(config.Style, config.WebTokens) });
    }
    audits.push({ Label: `${brand.Key}:dark-mode`, Compiled: compilePalette({ Palette: brand.Kit.DarkModePalette }) });
  }
  for (const audit of audits) {
    assert.equal(audit.Compiled.Contrast.PassesAA, true, `${audit.Label} must pass WCAG 2.1 AA: ${audit.Compiled.Contrast.Warnings.join('; ')}`);
  }
  const northstar = MARKETING_CORE_WORLD.primaryWebBrandKit.Versions.find((v) => v.Status === 'Published').Primary;
  const harborline = MARKETING_CORE_WORLD.secondaryBrandKit.Versions.find((v) => v.Status === 'Published').Primary;
  assert.notEqual(northstar.toLowerCase(), harborline.toLowerCase(), 'the two brands publish distinct primaries');
  assert.ok(!UUIDsEqual(MARKETING_CORE_WORLD.secondaryBrand.ID, MARKETING_CORE_WORLD.brand.ID), 'Harborline is a separate brand');
  assert.ok(UUIDsEqual(MARKETING_CORE_WORLD.secondaryBrandKit.BrandID, MARKETING_CORE_WORLD.secondaryBrand.ID), 'the Harborline kit belongs to Harborline');
  return audits.map((a) => ({ Label: a.Label, PassesAA: a.Compiled.Contrast.PassesAA, Primary: a.Compiled.Variables['--mj-page-primary'] }));
}

// ── Real SplitTestEngine / StatisticsEngine computation over the Web Studio traffic ──────────

/** A Web Studio split test as the engine's projections (`splitTest`, variants, goals) for `ids`. */
function engineProjections(testKey, ids) {
  const entry = ListWebStudioSplitTests().find((t) => t.Key === testKey);
  const r = ResolveTrafficIDs(ids);
  const splitTest = { ID: r.tests[testKey], Status: entry.Test.Status, AttributionWindowHours: entry.Test.AttributionWindowHours, MinSampleSizePerVariant: entry.Test.MinSampleSizePerVariant };
  const variants = entry.Variants.map((v) => ({ ID: r.arms[testKey][v.VariantKey], VariantKey: v.VariantKey, IsControl: v.IsControl, IsHoldout: v.IsHoldout === true, AlphaPrior: null, BetaPrior: null }));
  const goals = entry.Goals.map((g) => ({ ID: g.ID, Name: g.Name, GoalRole: g.GoalRole, GoalKind: 'Engagement Event', Direction: g.Direction, GuardrailKillThreshold: g.GuardrailKillThreshold, Configuration: JSON.stringify(g.Configuration) }));
  return { Entry: entry, SplitTest: splitTest, Variants: variants, Goals: goals };
}

/**
 * Runs the REAL `SplitTestEngine` snapshot counting (`buildGoalMetricInputs` — the per-goal pass
 * `ComputeSnapshots` runs after loading rows) and its burn-in rule (`countExposedByVariant` vs.
 * `MinSampleSizePerVariant`) over in-memory Web Studio traffic. Engagement-Event goals never touch
 * the provider, so no database is needed. The engine is handed EVERY event of the test — machine
 * rows included — so its own `IsMachineEvent` guard is exercised too.
 * Returns `{ Metrics: { [goalName]: VariantGoalMetricInput[] }, InBurnIn, Projections }`.
 */
export async function ComputeWebStudioEngineGoalMetrics(traffic, testKey, ids = {}) {
  const projections = engineProjections(testKey, ids);
  const engine = SplitTestEngine.Instance;
  const assignments = traffic.Assignments.filter((a) => UUIDsEqual(a.SplitTestID, projections.SplitTest.ID));
  const assignmentsByVariant = GroupByUUID(assignments, (a) => a.SplitTestVariantID);
  const events = traffic.Events.filter((e) => UUIDsEqual(e.SplitTestID, projections.SplitTest.ID));
  const metrics = {};
  for (const goal of projections.Goals) {
    // TS-private engine step, called directly: it is the exact production counting code.
    metrics[goal.Name] = await engine.buildGoalMetricInputs(null, null, projections.SplitTest, projections.Variants, goal, assignmentsByVariant, events, [], new UUIDMap(), {});
  }
  const exposed = engine.countExposedByVariant(assignmentsByVariant);
  const inBurnIn = projections.Variants.filter((v) => !v.IsHoldout).some((v) => (exposed.Get(v.ID) ?? 0) < projections.SplitTest.MinSampleSizePerVariant);
  return { Metrics: metrics, InBurnIn: inBurnIn, Projections: projections };
}

/** `[VariantKey, Assigned, Exposed, Conversions]` rows, comparable between the fixture and the engine. */
export const OutcomeTuples = (arms) => arms.map((a) => [a.Key ?? a.VariantKey, a.Assigned ?? a.AssignedCount, a.Exposed ?? a.ExposedCount, a.Conversions ?? a.ConversionsCount]);

/** The engine's guardrail evaluation for one test: real `ComputeGoalStatistics` + `EvaluateGuardrailBreaches`. */
export function EvaluateEngineGuardrails(engineResult, killThresholdOverride = null) {
  const { Projections: projections, Metrics: metrics } = engineResult;
  const inputs = projections.Goals.filter((g) => g.GoalRole === 'Guardrail').map((g) => ({
    GoalID: g.ID, GoalName: g.Name, Direction: g.Direction, GuardrailKillThreshold: killThresholdOverride ?? g.GuardrailKillThreshold ?? 0,
    MinSampleSize: projections.SplitTest.MinSampleSizePerVariant,
    Variants: ComputeGoalStatistics(metrics[g.Name], { Direction: g.Direction, Seed: WEB_STUDIO_WORLD.rngSeed }).map((stat) => ({
      VariantID: stat.VariantID, VariantKey: stat.VariantKey, IsHoldout: projections.Variants.find((v) => v.VariantKey === stat.VariantKey).IsHoldout,
      ExposedCount: stat.ExposedCount, ConversionRate: stat.ConversionRate, CredibleIntervalLow: stat.CredibleIntervalLow, CredibleIntervalHigh: stat.CredibleIntervalHigh,
    })),
  }));
  return EvaluateGuardrailBreaches(inputs);
}

/**
 * Sensitivity probe for machine-event exclusion: picks an ALREADY EXPOSED assignee of `armKey` who
 * never converted on the test's primary goal and injects ONE in-window conversion for them, flagged
 * `IsMachineEvent = true`. A statistic that honours the flag is unchanged; flipping the flag to
 * `false` must add exactly one conversion on that arm — so a missing `IsMachineEvent` filter is
 * always visible. Returns `{ Traffic, Event, Assignment, GoalName }` (the input traffic is not mutated).
 */
export function InjectMachineConversionProbe(traffic, testKey, armKey, ids = {}) {
  const r = ResolveTrafficIDs(ids);
  const entry = ListWebStudioSplitTests().find((t) => t.Key === testKey);
  const goal = entry.Goals.find((g) => g.GoalRole === 'Primary');
  const armID = r.arms[testKey][armKey];
  const converters = new UUIDSet(traffic.Events.filter((e) => !e.IsMachineEvent && e.EventType === goal.Configuration.EventType && UUIDsEqual(e.SplitTestID, r.tests[testKey])).map((e) => e.VisitorID));
  const assignment = traffic.Assignments.find((a) => UUIDsEqual(a.SplitTestVariantID, armID) && (a.ExposureCount ?? 0) > 0 && a.FirstExposedAt && !converters.Has(a.VisitorID));
  assert.ok(assignment, `${testKey}/${armKey} has an exposed non-converter to probe with`);
  const occurredAt = new Date(new Date(assignment.FirstExposedAt).getTime() + 60_000); // one minute after exposure: well inside every window
  const event = {
    ...traffic.Events[0], ID: randomUUID().toUpperCase(), VisitorID: assignment.VisitorID, PrincipalEntityID: null, PrincipalRecordID: null, EventType: goal.Configuration.EventType, Channel: goal.Configuration.Channel,
    SplitTestID: r.tests[testKey], SplitTestVariantID: armID, IsMachineEvent: true, Properties: JSON.stringify({ ClassifierCategory: 'HeadlessBrowser', ClassifierRule: 'headless_automation_ua', UserAgent: 'HeadlessChrome/131.0' }), OccurredAt: occurredAt,
  };
  return { Traffic: { ...traffic, Events: [...traffic.Events, event] }, Event: event, Assignment: assignment, GoalName: goal.Name };
}

/** Flags the probe event human (`IsMachineEvent = false`) — the "filter was lost" counterfactual. */
export function UnflagProbe(probe) {
  return { ...probe.Traffic, Events: probe.Traffic.Events.map((e) => (e === probe.Event ? { ...e, IsMachineEvent: false } : e)) };
}

/** The fixture's counts equal the real engine's for every goal and arm of every Web Studio test. */
async function assertEngineParity(traffic) {
  const parity = {};
  for (const t of ListWebStudioSplitTests()) {
    const fixture = CountSplitTestOutcomes(traffic, t.Key);
    const engine = await ComputeWebStudioEngineGoalMetrics(traffic, t.Key);
    for (const goal of t.Goals) {
      assert.deepEqual(OutcomeTuples(engine.Metrics[goal.Name]), OutcomeTuples(fixture[goal.Name]), `${t.Key} ${goal.Name}: the fixture counts must equal the real SplitTestEngine counts`);
    }
    assert.equal(engine.InBurnIn, IsInBurnIn(fixture[t.Goals[0].Name], t.Test.MinSampleSizePerVariant), `${t.Key}: fixture and engine agree on burn-in`);
    parity[t.Key] = { InBurnIn: engine.InBurnIn };
  }
  return parity;
}

/** Running / Completed / Paused: the summary agrees with the statistics the traffic produces (fixture AND real engine). */
async function assertSplitTestLifecycles(traffic) {
  const byKey = Object.fromEntries(MARKETING_CORE_WORLD.multiLifecycleSplitTests.map((t) => [t.Key, t]));
  assert.deepEqual(Object.values(byKey).map((t) => t.Status).sort(), ['Completed', 'Paused', 'Running', 'Running']);
  const entries = Object.fromEntries(ListWebStudioSplitTests().map((t) => [t.Key, t]));
  const renewal = await ComputeWebStudioEngineGoalMetrics(traffic, 'renewal');
  const primary = entries.renewal.Goals.find((g) => g.GoalRole === 'Primary');
  const stats = ComputeGoalStatistics(renewal.Metrics[primary.Name], { Direction: primary.Direction, Seed: WEB_STUDIO_WORLD.rngSeed });
  const leader = [...stats].sort((a, b) => (b.BayesianProbBeatBest ?? 0) - (a.BayesianProbBeatBest ?? 0))[0];
  assert.equal(leader.VariantKey, byKey.renewal.WinnerVariantKey, 'the promoted winner leads the completed test (real StatisticsEngine)');
  assert.ok(leader.BayesianProbBeatBest > 0.95, `the completed winner is decisive (P(best) ${leader.BayesianProbBeatBest})`);
  const hero = await ComputeWebStudioEngineGoalMetrics(traffic, 'hero');
  assert.equal(hero.InBurnIn, false, 'both competing hero arms have exited burn-in, so the bandit may shift traffic');
  const webinarEntry = entries.webinar;
  const webinar = EvaluateGuardrails(CountSplitTestOutcomes(traffic, 'webinar'), webinarEntry.Goals, webinarEntry.Test.MinSampleSizePerVariant);
  assert.ok(webinar.every((g) => g.Armed), 'every webinar arm has enough exposed visitors for the guardrail kill switch to be armed');
  assert.ok(webinar.some((g) => g.Warning && !g.Breach), 'the paused test sits in its (display-only) warning band, short of the kill threshold');
  const engineWebinar = await ComputeWebStudioEngineGoalMetrics(traffic, 'webinar');
  assert.deepEqual(EvaluateEngineGuardrails(engineWebinar), [], 'the real engine finds no guardrail breach on the paused test');
  const atWarning = EvaluateEngineGuardrails(engineWebinar, webinarEntry.Goals.find((g) => g.GoalRole === 'Guardrail').Configuration.Custom.GuardrailWarningThreshold);
  assert.deepEqual(atWarning.map((b) => b.VariantKey), ['A'], 'only if the kill threshold were lowered to the warning threshold would the engine kill control A');
  return { RenewalWinner: leader.VariantKey, RenewalPBest: leader.BayesianProbBeatBest, HeroInBurnIn: hero.InBurnIn, WebinarGuardrails: webinar };
}

// ── 6-arm adaptive Thompson Sampling test (teamPasses) ───────────────────────────────────────

/** Arm keys the 6-path team-pass test must carry, control first. */
export const TEAM_PASSES_ARM_KEYS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F']);
/** P(best) the leading arm must reach (real StatisticsEngine) before the world counts as decisive. */
export const TEAM_PASSES_MIN_LEADER_PBEST = 0.9; // requirement: D leads with P(best) > 0.90
/** Tolerance on Σ P(best) = 1 (Monte Carlo win fractions are rounded to 6 places per arm). */
const PBEST_SUM_TOLERANCE = 1e-4; // 6 arms × 0.5e-6 rounding, with headroom
/** Days at either end of the run whose pooled daily shares characterise the bandit ramp. */
const RAMP_WINDOW_DAYS = 7; // one week of exploration vs. the final week of exploitation

/** The 6-arm design: A–F, A the only control, no holdout, bandit weights favouring D then C. */
function assertTeamPassesDesign(entry, summary) {
  assert.deepEqual(entry.Variants.map((v) => v.VariantKey), [...TEAM_PASSES_ARM_KEYS], 'the team-pass test carries exactly the six arms A–F');
  assert.deepEqual(entry.Variants.filter((v) => v.IsControl).map((v) => v.VariantKey), ['A'], 'A is the only control');
  assert.ok(entry.Variants.every((v) => v.IsHoldout !== true), 'no holdout arm on the team-pass test');
  assert.equal(entry.Test.PartitionStrategy, 'Thompson Sampling');
  assert.equal(entry.Test.Status, 'Running');
  assert.equal(entry.Variants.reduce((n, v) => n + v.TrafficWeight, 0), 100, 'current bandit weights sum to 100');
  const byWeight = [...entry.Variants].sort((a, b) => b.TrafficWeight - a.TrafficWeight).map((v) => v.VariantKey);
  assert.deepEqual(byWeight.slice(0, 2), [summary.ExpectedLeaderVariantKey, summary.ExpectedRunnerUpVariantKey], 'the bandit now weights the leader and runner-up highest');
}

/** Real StatisticsEngine over real engine counts: D leads decisively, Σ P(best) = 1, valid 95% intervals, clear rate separation. */
function assertTeamPassesStatistics(engine, entry, summary) {
  const primary = entry.Goals.find((g) => g.GoalRole === 'Primary');
  const stats = ComputeGoalStatistics(engine.Metrics[primary.Name], { Direction: primary.Direction, Seed: WEB_STUDIO_WORLD.rngSeed });
  assert.deepEqual(stats.map((s) => s.VariantKey), [...TEAM_PASSES_ARM_KEYS], 'statistics cover all six arms');
  const pBestSum = stats.reduce((n, s) => n + s.BayesianProbBeatBest, 0);
  assert.ok(Math.abs(pBestSum - 1) < PBEST_SUM_TOLERANCE, `Σ P(best) over the six arms is 1 (got ${pBestSum})`);
  for (const s of stats) {
    assert.ok(s.CredibleIntervalLow < s.ConversionRate && s.ConversionRate < s.CredibleIntervalHigh, `${s.VariantKey}: 95% credible interval [${s.CredibleIntervalLow}, ${s.CredibleIntervalHigh}] brackets ${s.ConversionRate}`);
  }
  const leader = [...stats].sort((a, b) => b.BayesianProbBeatBest - a.BayesianProbBeatBest)[0];
  assert.equal(leader.VariantKey, summary.ExpectedLeaderVariantKey, 'the designed leader leads under the real StatisticsEngine');
  assert.ok(leader.BayesianProbBeatBest > TEAM_PASSES_MIN_LEADER_PBEST, `P(${leader.VariantKey} best) ${leader.BayesianProbBeatBest} > ${TEAM_PASSES_MIN_LEADER_PBEST}`);
  const designedOrder = [...summary.Arms].sort((a, b) => b.DesignedConversionRate - a.DesignedConversionRate).map((a) => a.VariantKey);
  const observedOrder = [...stats].sort((a, b) => b.ConversionRate - a.ConversionRate).map((s) => s.VariantKey);
  assert.deepEqual(observedOrder, designedOrder, 'observed conversion rates keep the designed separation across all six arms');
  assert.equal(new Set(stats.map((s) => s.ConversionRate)).size, stats.length, 'no two arms tie on conversion rate');
  const prodStats = ComputeGoalStatistics(engine.Metrics[primary.Name], { Direction: primary.Direction, Seed: HashStringToSeed(`${entry.Test.ID}:${primary.ID}`) });
  const bandit = ComputeBanditWeights(
    entry.Variants.map((v, i) => ({
      VariantID: v.ID, VariantKey: v.VariantKey, IsHoldout: v.IsHoldout === true, TrafficWeight: v.TrafficWeight,
      ExposedCount: engine.Metrics[primary.Name][i].ExposedCount, ConversionsCount: engine.Metrics[primary.Name][i].ConversionsCount,
      BayesianProbBeatBest: prodStats[i].BayesianProbBeatBest,
    })),
    {
      Strategy: entry.Test.PartitionStrategy, Direction: primary.Direction, MinSampleSizePerVariant: entry.Test.MinSampleSizePerVariant,
      MinWeightFloor: entry.Test.Configuration.BanditMinWeightFloor, Seed: HashStringToSeed(`${entry.Test.ID}:bandit`),
    },
  );
  assert.equal(bandit.InBurnIn, false);
  assert.equal(bandit.WeightsShifted, false, 'teamPasses TrafficWeight matches real ComputeBanditWeights under production default seeds');
  return { Leader: leader.VariantKey, LeaderPBest: leader.BayesianProbBeatBest, PBestSum: pBestSum, RateOrder: observedOrder, WeightsShifted: bandit.WeightsShifted };
}

/** Every arm has exited burn-in (fixture AND engine), and both guardrails have positive sub-threshold telemetry on every arm. */
function assertTeamPassesGuardrails(traffic, engine, entry) {
  const outcomes = CountSplitTestOutcomes(traffic, 'teamPasses');
  const minSample = entry.Test.MinSampleSizePerVariant;
  for (const arm of outcomes[entry.Goals[0].Name]) assert.ok(arm.Exposed >= minSample, `${arm.Key}: ${arm.Exposed} exposed ≥ MinSampleSizePerVariant ${minSample}`);
  assert.equal(IsInBurnIn(outcomes[entry.Goals[0].Name], minSample), false, 'fixture: no team-pass arm is in burn-in');
  assert.equal(engine.InBurnIn, false, 'real SplitTestEngine: InBurnIn === false on the 6-arm test');
  const guardrails = EvaluateGuardrails(outcomes, entry.Goals, minSample);
  assert.equal(guardrails.length, 2 * TEAM_PASSES_ARM_KEYS.length, 'two guardrails × six arms');
  for (const g of guardrails) assert.ok(g.Armed && !g.Breach && !g.Warning && g.Rate > 0, `${g.Goal} ${g.Key}: ${g.Rate} armed, positive, and below the ${g.KillThreshold} kill threshold`);
  assert.deepEqual(EvaluateEngineGuardrails(engine), [], 'the real engine finds no guardrail breach on any of the six arms');
  for (const goal of entry.Goals.filter((g) => g.Configuration?.Custom?.EventName)) {
    const collisions = traffic.Events.filter((e) => !e.IsMachineEvent && UUIDsEqual(e.SplitTestID, entry.Test.ID) && e.EventType === goal.Configuration.EventType && e.Channel === goal.Configuration.Channel && parseConfig(e.Properties)?.EventName !== goal.Configuration.Custom.EventName);
    assert.equal(collisions.length, 0, `${goal.Name}: zero unrelated human Custom events on (${goal.Configuration.EventType}, ${goal.Configuration.Channel})`);
  }
  return guardrails;
}

/** Positive funnel & exposure telemetry presence and per-visitor/variant/time ordering for teamPasses. */
function assertTeamPassesTelemetry(traffic, entry) {
  const testEvents = traffic.Events.filter((e) => !e.IsMachineEvent && UUIDsEqual(e.SplitTestID, entry.Test.ID));
  const exposes = testEvents.filter((e) => e.EventType === 'Split Test Expose');
  const exposedByKey = new Map();
  for (const e of exposes) {
    const k = `${String(e.VisitorID).toLowerCase()}|${String(e.SplitTestVariantID).toLowerCase()}`;
    const list = exposedByKey.get(k) ?? [];
    list.push(e);
    exposedByKey.set(k, list);
  }
  const testAssignments = traffic.Assignments.filter((a) => UUIDsEqual(a.SplitTestID, entry.Test.ID));
  assert.ok(exposes.length > 0 && exposes.length === testAssignments.reduce((n, a) => n + (a.ExposureCount ?? 0), 0), 'teamPasses Split Test Expose count matches assignment exposures');
  for (const a of testAssignments) {
    const mine = (exposedByKey.get(`${String(a.VisitorID).toLowerCase()}|${String(a.SplitTestVariantID).toLowerCase()}`) ?? []).sort((x, y) => new Date(x.OccurredAt) - new Date(y.OccurredAt));
    assert.equal(mine.length, a.ExposureCount ?? 0, `assignment ${a.ID} expose event count matches ExposureCount on same (VisitorID, SplitTestVariantID)`);
    assert.equal(mine[0] ? new Date(mine[0].OccurredAt).getTime() : null, a.FirstExposedAt ? new Date(a.FirstExposedAt).getTime() : null, `assignment ${a.ID} FirstExposedAt matches`);
    assert.equal(mine.at(-1) ? new Date(mine.at(-1).OccurredAt).getTime() : null, a.LastExposedAt ? new Date(a.LastExposedAt).getTime() : null, `assignment ${a.ID} LastExposedAt matches`);
  }
  const assignmentByVisitor = new Map(testAssignments.map((a) => [String(a.VisitorID).toLowerCase(), a]));
  const starts = testEvents.filter((e) => e.EventType === 'Checkout Start' && e.Channel === 'Product');
  const completes = testEvents.filter((e) => e.EventType === 'Checkout Complete' && e.Channel === 'Product');
  const errors = testEvents.filter((e) => e.EventType === 'Custom' && e.Channel === 'Product' && parseConfig(e.Properties)?.EventName === 'checkout-error');
  const bounces = testEvents.filter((e) => e.EventType === 'Custom' && e.Channel === 'Web' && parseConfig(e.Properties)?.EventName === 'bounce');
  assert.ok(starts.length > 0 && starts.length >= completes.length + errors.length, `teamPasses Checkout Start funnel (${starts.length}) covers completes + errors (${completes.length + errors.length})`);
  assert.ok(errors.length > 0 && bounces.length > 0, 'teamPasses carries positive bounce and checkout-error telemetry');
  for (const s of starts) {
    const a = assignmentByVisitor.get(String(s.VisitorID).toLowerCase());
    assert.ok(a && (a.ExposureCount ?? 0) > 0 && a.FirstExposedAt, `Checkout Start ${s.ID} belongs to an exposed teamPasses assignee`);
    assert.ok(UUIDsEqual(s.SplitTestVariantID, a.SplitTestVariantID), `Checkout Start ${s.ID} matches the visitor's assigned variant`);
    assert.ok(new Date(s.OccurredAt).getTime() >= new Date(a.FirstExposedAt).getTime(), `Checkout Start ${s.ID} occurred at or after exposure`);
  }
  const startsByVisitor = GroupByUUID(starts, (e) => e.VisitorID);
  for (const e of [...completes, ...errors]) {
    const a = assignmentByVisitor.get(String(e.VisitorID).toLowerCase());
    assert.ok(a && (a.ExposureCount ?? 0) > 0 && UUIDsEqual(e.SplitTestVariantID, a.SplitTestVariantID), `${e.ID} matches an exposed assignee on its variant`);
    const match = (startsByVisitor.Get(e.VisitorID) ?? []).some(
      (s) => UUIDsEqual(s.SplitTestVariantID, e.SplitTestVariantID) && s.SessionID === e.SessionID && new Date(s.OccurredAt).getTime() < new Date(e.OccurredAt).getTime(),
    );
    assert.ok(match, `${e.ID} is preceded by a Checkout Start on the same visitor, variant and session`);
  }
  return { ExposeEvents: exposes.length, CheckoutStarts: starts.length, Bounces: bounces.length, CheckoutErrors: errors.length };
}

/** Pooled new-assignment share per arm across `days`. */
function pooledShares(days) {
  const assigned = Object.fromEntries(TEAM_PASSES_ARM_KEYS.map((k) => [k, days.reduce((n, d) => n + d.Arms[k].AssignedToday, 0)]));
  const total = Object.values(assigned).reduce((n, v) => n + v, 0);
  return Object.fromEntries(TEAM_PASSES_ARM_KEYS.map((k) => [k, assigned[k] / total]));
}

/**
 * The adaptive ramp + daily cumulative trajectories: near-uniform first week, burn-in exited before the
 * ramp starts, final week led by D then C, cumulative counts monotone every day for all six arms, and
 * the last day equal to the live counts.
 */
function assertTeamPassesTrajectories(traffic, now, entry, summary) {
  const trajectory = BuildDailyCumulativeTrajectories(traffic, 'teamPasses', { Now: now });
  assert.equal(trajectory.Days.length, entry.Test.StartedDaysAgo, 'one trajectory point per day of the run');
  const uniform = 1 / TEAM_PASSES_ARM_KEYS.length;
  assert.ok(Object.values(TeamPassesBanditShares(0)).every((s) => Math.abs(s - uniform) < 1e-12), 'the bandit starts exactly uniform (1/6)');
  const early = pooledShares(trajectory.Days.slice(0, RAMP_WINDOW_DAYS));
  for (const [key, share] of Object.entries(early)) assert.ok(Math.abs(share - uniform) < 0.06, `first week: ${key} share ${share.toFixed(3)} is near-uniform`);
  const rampStart = trajectory.Days[summary.UniformExplorationDays - 1];
  for (const key of TEAM_PASSES_ARM_KEYS) assert.ok(rampStart.Arms[key].Exposed >= entry.Test.MinSampleSizePerVariant, `${key} exited burn-in (${rampStart.Arms[key].Exposed} exposed) before the bandit moved traffic`);
  const late = pooledShares(trajectory.Days.slice(-RAMP_WINDOW_DAYS));
  const lateOrder = Object.entries(late).sort((a, b) => b[1] - a[1]).map(([key]) => key);
  assert.deepEqual(lateOrder.slice(0, 2), [summary.ExpectedLeaderVariantKey, summary.ExpectedRunnerUpVariantKey], `final week is led by D then C (${lateOrder.join(' > ')})`);
  assert.ok(late.D > early.D + 0.2, `D's share grows from ${early.D.toFixed(3)} to ${late.D.toFixed(3)}`);
  for (const key of TEAM_PASSES_ARM_KEYS) assertMonotoneTrajectory(trajectory, key);
  const final = CountSplitTestOutcomes(traffic, 'teamPasses')[trajectory.GoalName];
  for (const arm of final) {
    const last = trajectory.Days.at(-1).Arms[arm.Key];
    assert.deepEqual([last.Assigned, last.Exposed, last.Conversions], [arm.Assigned, arm.Exposed, arm.Conversions], `${arm.Key}: the last trajectory point equals the live counts`);
  }
  return { EarlyShares: early, LateShares: late, Days: trajectory.Days.length };
}

/** Cumulative Assigned / Exposed / Conversions never decrease and conversions never exceed exposures. */
function assertMonotoneTrajectory(trajectory, key) {
  trajectory.Days.forEach((day, i) => {
    const arm = day.Arms[key];
    assert.ok(arm.Conversions <= arm.Exposed && arm.Exposed <= arm.Assigned, `${key} day ${day.Day}: conversions ≤ exposed ≤ assigned`);
    if (i === 0) return;
    const prev = trajectory.Days[i - 1].Arms[key];
    assert.ok(arm.Assigned >= prev.Assigned && arm.Exposed >= prev.Exposed && arm.Conversions >= prev.Conversions, `${key} day ${day.Day}: cumulative counts never decrease`);
  });
}

/**
 * The 6-arm adaptive Thompson Sampling test (`teamPasses`) end to end: design, real StatisticsEngine
 * leader / P(best) / credible intervals / rate separation, burn-in + guardrails (fixture AND real
 * engine), and the adaptive ramp with daily cumulative trajectories over the 28-day run.
 */
export async function RunTeamPassesBanditCheck(traffic, now) {
  const entry = ListWebStudioSplitTests().find((t) => t.Key === 'teamPasses');
  const summary = MARKETING_CORE_WORLD.adaptiveMultiArmSplitTest;
  assertTeamPassesDesign(entry, summary);
  const engine = await ComputeWebStudioEngineGoalMetrics(traffic, 'teamPasses');
  const guardrails = assertTeamPassesGuardrails(traffic, engine, entry);
  const telemetry = assertTeamPassesTelemetry(traffic, entry);
  const statistics = assertTeamPassesStatistics(engine, entry, summary);
  const ramp = assertTeamPassesTrajectories(traffic, now, entry, summary);
  return { ...statistics, InBurnIn: engine.InBurnIn, Guardrails: guardrails, Telemetry: telemetry, Ramp: ramp };
}

/**
 * Holdout isolation on the Running hero test: holdout assignees are never exposed, never receive an
 * expose event or a competing arm's events, and never compete for P(best) — yet are still measured.
 */
function assertHoldoutIsolation(traffic) {
  const hero = MARKETING_CORE_WORLD.multiLifecycleSplitTests.find((t) => t.Key === 'hero');
  const holdoutArms = hero.Arms.filter((a) => a.IsHoldout);
  assert.equal(holdoutArms.length, 1, 'exactly one holdout arm');
  assert.equal(hero.HoldoutPct, holdoutArms[0].TrafficWeight, 'HoldoutPct matches the holdout arm weight');
  const holdoutID = WEB_STUDIO_WORLD.variants.find((v) => v.IsHoldout).ID;
  const holdoutAssignments = traffic.Assignments.filter((a) => UUIDsEqual(a.SplitTestVariantID, holdoutID));
  assert.ok(holdoutAssignments.length > 0, 'the holdout arm has assigned visitors');
  for (const a of holdoutAssignments) {
    assert.equal(a.FirstExposedAt, null, `holdout assignment ${a.ID} must never be exposed`);
    assert.equal(a.ExposureCount, 0, `holdout assignment ${a.ID} has zero exposures`);
  }
  const holdoutVisitors = new UUIDSet(holdoutAssignments.map((a) => a.VisitorID));
  const leaks = traffic.Events.filter((e) => !e.IsMachineEvent && holdoutVisitors.Has(e.VisitorID) && (e.EventType === 'Split Test Expose' || (e.SplitTestVariantID && !UUIDsEqual(e.SplitTestVariantID, holdoutID))));
  assert.equal(leaks.length, 0, `holdout visitors must never see a treatment or an exposure (${leaks.map((e) => e.ID).join(', ')})`);
  const outcomes = CountSplitTestOutcomes(traffic, 'hero');
  const holdout = outcomes['Form Submit'].find((a) => a.IsHoldout);
  const stats = ComputeArmStatistics(outcomes['Form Submit'], 'Maximize', WEB_STUDIO_WORLD.rngSeed);
  assert.equal(stats[holdout.Key].PBest, null, 'the holdout never competes for P(best)');
  assert.equal(holdout.Exposed, 0);
  return { HoldoutAssigned: holdout.Assigned, HoldoutConversions: holdout.Conversions };
}

function machineSignals(event) {
  const props = parseConfig(event.Properties) ?? {};
  return { UserAgent: props.UserAgent, PurposeHeader: props.PurposeHeader ?? null, Category: props.ClassifierCategory, Rule: props.ClassifierRule };
}

/**
 * Machine traffic: every `IsMachineEvent` row's recorded signals classify as machine traffic with the
 * recorded category under the real `BotEventClassifier`, human traffic classifies Human, every
 * split-test statistic is identical with the machine rows removed, and — the sensitivity probe — a
 * flagged in-window conversion for an exposed non-converter changes nothing until its flag is lost,
 * at which point the fixture AND the real engine each count exactly one more conversion.
 */
async function assertMachineExclusion(traffic, classifier) {
  assert.equal(classifier.Classify({ UserAgent: WEB_STUDIO_HUMAN_USER_AGENT }).IsMachineEvent, false, 'the human browser UA classifies Human');
  const machine = traffic.Events.filter((e) => e.IsMachineEvent);
  assert.ok(machine.length > 0, 'the world carries machine traffic');
  const categories = new Set();
  for (const event of machine) {
    const signals = machineSignals(event);
    const verdict = classifier.Classify({ UserAgent: signals.UserAgent, PurposeHeader: signals.PurposeHeader });
    assert.equal(verdict.IsMachineEvent, true, `${event.ID} (${signals.UserAgent || 'no UA'}) must classify as machine traffic`);
    assert.equal(verdict.Category, signals.Category, `${event.ID} classifier category`);
    categories.add(verdict.Category);
  }
  const unflagged = traffic.Events.filter((e) => !e.IsMachineEvent && machineSignals(e).Category);
  assert.equal(unflagged.length, 0, `classified machine rows must carry IsMachineEvent (${unflagged.map((e) => e.ID).join(', ')})`);
  const humanOnly = { ...traffic, Events: traffic.Events.filter((e) => !e.IsMachineEvent) };
  for (const t of ListWebStudioSplitTests()) {
    assert.deepEqual(CountSplitTestOutcomes(traffic, t.Key), CountSplitTestOutcomes(humanOnly, t.Key), `${t.Key} statistics are unaffected by machine traffic`);
  }
  const probes = [];
  for (const [testKey, armKey] of [['hero', 'B'], ['renewal', 'A'], ['webinar', 'A'], ['teamPasses', 'D'], ['teamPasses', 'F']]) probes.push(await assertMachineProbe(traffic, testKey, armKey));
  return { MachineEvents: machine.length, Categories: [...categories].sort(), Probes: probes };
}

/** One sensitivity probe (see {@link InjectMachineConversionProbe}) against the fixture and the real engine. */
async function assertMachineProbe(traffic, testKey, armKey) {
  const probe = InjectMachineConversionProbe(traffic, testKey, armKey);
  const conversionsOf = (arms) => arms.find((a) => (a.Key ?? a.VariantKey) === armKey);
  const baseline = conversionsOf(CountSplitTestOutcomes(traffic, testKey)[probe.GoalName]).Conversions;
  const flagged = conversionsOf(CountSplitTestOutcomes(probe.Traffic, testKey)[probe.GoalName]).Conversions;
  const lost = conversionsOf(CountSplitTestOutcomes(UnflagProbe(probe), testKey)[probe.GoalName]).Conversions;
  assert.equal(flagged, baseline, `${testKey}/${armKey}: a flagged machine conversion must not count`);
  assert.equal(lost, baseline + 1, `${testKey}/${armKey}: the same conversion counts once IsMachineEvent is false (the probe is sensitive)`);
  const engineFlagged = conversionsOf((await ComputeWebStudioEngineGoalMetrics(probe.Traffic, testKey)).Metrics[probe.GoalName]).ConversionsCount;
  const engineLost = conversionsOf((await ComputeWebStudioEngineGoalMetrics(UnflagProbe(probe), testKey)).Metrics[probe.GoalName]).ConversionsCount;
  assert.deepEqual([engineFlagged, engineLost], [baseline, baseline + 1], `${testKey}/${armKey}: the real SplitTestEngine excludes the flagged conversion and counts the unflagged one`);
  return { Test: testKey, Arm: armKey, Baseline: baseline, Flagged: flagged, Unflagged: lost };
}

/**
 * The `/forget` tombstone matches what `CoreVisitorService.ForgetVisitor` leaves: no identity, no
 * attribution, `Configuration = NULL`, consent Denied, the ORIGINAL (unrotated) key hash, and nothing
 * references it.
 */
function assertGdprTombstone(traffic, now) {
  const expected = MARKETING_CORE_WORLD.gdprTombstone;
  const tombstoneID = DeterministicUUID(`visitor:${expected.VisitorKey}`);
  const row = traffic.Visitors.find((v) => UUIDsEqual(v.ID, tombstoneID));
  assert.ok(row, 'the tombstone visitor row exists');
  for (const [field, value] of Object.entries(expected.ExpectedVisitor)) assert.equal(row[field], value, `tombstone ${field}`);
  assert.equal(row.VisitorKeyHash, WebStudioGdprTombstoneFixture(now).VisitorKeyHash, 'the tombstone keeps its original key hash so a replayed event for that key resolves to the erased row');
  assert.equal(row.PrincipalEntityID, null);
  assert.equal(row.ResolvedAt, null);
  const serialized = JSON.stringify(row);
  assert.ok(!serialized.includes('@'), 'no email survives erasure');
  for (const persona of MARKETING_CORE_WORLD.personas) assert.ok(!serialized.includes(persona.Name), `no persona name survives erasure (${persona.Name})`);
  assert.equal(traffic.Events.filter((e) => UUIDsEqual(e.VisitorID, tombstoneID)).length, 0, 'no engagement event references the tombstone');
  assert.equal(traffic.Assignments.filter((a) => UUIDsEqual(a.VisitorID, tombstoneID)).length, 0, 'no split-test assignment references the tombstone');
  const erased = traffic.Visitors.filter((v) => v.IsErased);
  assert.equal(erased.length, 1, 'only the tombstone is erased');
  return { TombstoneID: row.ID, ErasedVisitors: erased.length };
}

/** Personas span both brands, include Devon Cole's Anonymous → Self Asserted → Verified progression, and use the demo domain. */
function assertCrossPillarPersonas() {
  const devon = MARKETING_CORE_WORLD.personas.find((p) => p.Name === 'Devon Cole');
  assert.ok(devon, 'Devon Cole is a persona');
  assert.deepEqual(devon.IdentityProgression, ['Anonymous', 'Self Asserted', 'Verified']);
  assert.equal(devon.IdentityConfidence, 'Verified');
  for (const persona of MARKETING_CORE_WORLD.personas) {
    assert.ok(persona.Email.endsWith(`@${MARKETING_CORE_DEMO_DOMAIN}`), `${persona.Email} uses the reserved demo domain`);
    assert.equal(persona.IdentityProgression[persona.IdentityProgression.length - 1], persona.IdentityConfidence, `${persona.Name} ends at the stored confidence`);
  }
  return { Personas: MARKETING_CORE_WORLD.personas.length };
}

/**
 * Cross-pillar Web Studio check (pure — no provider, no writes; async because it drives the real
 * SplitTestEngine counting). Options: `Traffic` (pre-built traffic — tests tamper with it
 * to prove each guard fails closed), `Classifier` (a `BotEventClassifier`-shaped object; default the
 * real one), `Now` (clock for generated traffic).
 */
export async function runMarketingCoreWebStudioCrossPillarCheck(options = {}) {
  const now = options.Now ?? CROSS_PILLAR_NOW;
  const traffic = options.Traffic ?? BuildTraffic(now, {});
  const classifier = options.Classifier ?? BotEventClassifier;
  const accessibility = auditMultiBrandAccessibility();
  const engineParity = await assertEngineParity(traffic);
  const lifecycles = await assertSplitTestLifecycles(traffic);
  const bandit = await RunTeamPassesBanditCheck(traffic, now);
  const holdout = assertHoldoutIsolation(traffic);
  const machine = await assertMachineExclusion(traffic, classifier);
  const tombstone = assertGdprTombstone(traffic, now);
  const personas = assertCrossPillarPersonas();
  return { check: 'marketing-core-web-studio-cross-pillar', passed: true, assertions: [...MARKETING_CORE_CROSS_PILLAR_ASSERTIONS], accessibility, engineParity, lifecycles, bandit, holdout, machine, tombstone, personas };
}
