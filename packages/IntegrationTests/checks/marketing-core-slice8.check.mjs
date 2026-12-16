import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '../../MJGlobal/dist/index.js';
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
import { SplitTestEngine, VerifyCarryoverToken } from '../../SplitTests/dist/index.js';
import { MARKETING_CORE_DEMO_DOMAIN, MARKETING_CORE_WORLD } from '../world/marketing-core-world.mjs';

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
 *   - Engagement rows are written the way the server ingestion service persists them: a validated,
 *     parameterized `ExecuteSQL` INSERT (the entity disables API creates). Pass
 *     `options.EngagementIngestor` to route them through a merged ingestion service instead.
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
    // through server-side ingestion only.
    flags: { AllowCreateAPI: false },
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
 * Every record the check writes is run-owned: names and slugs carry a per-run marker, collisions are
 * refused before the first write, and cleanup only ever touches IDs the run created. Cleanup runs on
 * every exit path; read or delete failures are accumulated (never swallowed), the primary error is
 * preserved with `MarketingCoreCleanup` diagnostics attached, and a run whose cleanup cannot be proved
 * complete reports `passed: false`.
 *
 * @param provider - provider exposing `GetEntityObject`, `RunView`, `RunViews`, `EntityByName`, and the
 *   server-side `ExecuteSQL` ingestion surface (unless `options.EngagementIngestor` is supplied).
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
      cleanup = await cleanupRunOwnedRecords(run);
    }
  } finally {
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
    collisionChecked: false,
    created: [],
    owned: { brandKitId: null, splitTestId: null, partitionListIds: new UUIDSet() },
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
  run.collisionChecked = true;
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
  run.owned.brandKitId = String(kit.ID);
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
  if (result.Version?.ID) run.created.push({ entityName: ENTITY.BrandKitVersions, id: String(result.Version.ID) });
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
  run.owned.splitTestId = String(partition.SplitTestID);
  for (const id of [...Object.values(partition.VariantListIDs), partition.HoldoutListID].filter(Boolean)) {
    run.owned.partitionListIds.Add(String(id));
  }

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
    Configuration: { BrandKitVersionID: brandKitVersionId },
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
  await ingestConversionEvents(run, split, plan);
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
    HumanConverterIDs: [...plan.humanA, ...plan.humanB],
    MachineOnlyIDs: plan.machine,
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
  if (saved && event.ID) run.created.push({ entityName: ENTITY.EngagementEvents, id: String(event.ID) });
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
  const persisted = await loadRows(run, ENTITY.EngagementEvents, `SplitTestID='${split.SplitTestID}'`);
  assert.equal(persisted.length, events.length, 'every ingested conversion event must be persisted');
}

/**
 * Writes engagement rows through the server ingestion path. With `options.EngagementIngestor` the merged
 * ingestion service persists them; otherwise the check performs the same validated, parameterized
 * `ExecuteSQL` INSERT the ingestion service uses when the entity disables API creates. Every event ID is
 * registered for cleanup before it is written.
 */
async function ingestEngagementEvents(run, events) {
  for (const event of events) run.created.push({ entityName: ENTITY.EngagementEvents, id: event.ID });
  if (typeof run.options.EngagementIngestor === 'function') {
    run.execution.engagement = 'hook: options.EngagementIngestor (merged engagement ingestion service)';
    await run.options.EngagementIngestor(events, { ContextUser: run.user, Provider: run.provider });
    return;
  }
  run.execution.engagement =
    'engine: SplitTestEngine (Assign, RecordExposure, ComputeSnapshots) + carryover tokens; events: server-side parameterized ExecuteSQL ingestion';
  const provider = requireDirectSqlProvider(run.provider);
  const info = run.provider.EntityByName(ENTITY.EngagementEvents);
  const table = provider.QuoteSchemaAndView(info.SchemaName, info.BaseTable);
  for (const event of events) {
    const columns = Object.keys(event);
    const sql = `INSERT INTO ${table} (${columns.map((c) => provider.QuoteIdentifier(c)).join(', ')}) VALUES (${columns
      .map((_, idx) => provider.BuildParameterPlaceholder(idx))
      .join(', ')})`;
    await provider.ExecuteSQL(sql, columns.map((c) => event[c]), { isMutation: true }, run.user);
  }
}

function requireDirectSqlProvider(provider) {
  const capable = ['ExecuteSQL', 'QuoteSchemaAndView', 'QuoteIdentifier', 'BuildParameterPlaceholder'].every(
    (method) => typeof provider[method] === 'function',
  );
  if (!capable) {
    throw new Error(
      'Provider has no server-side ingestion surface (ExecuteSQL/QuoteSchemaAndView/QuoteIdentifier/BuildParameterPlaceholder); pass options.EngagementIngestor',
    );
  }
  return provider;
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
  const expected = engagement.HumanConverterIDs.filter((id) => audience.Has(id));
  const enroller = isWorkflowEnroller(run.options.WorkflowEnroller) ? hookEnroller(run) : await localEnroller(run);

  const firstPass = await enroller.Enroll(expected);
  const secondPass = await enroller.Enroll(expected);
  assert.equal(firstPass, expected.length);
  assert.equal(secondPass, 0, 're-enrollment must be idempotent');
  record(run, 'workflow-enrollment-is-idempotent');

  const enrolled = await enroller.Members();
  assertSameMembers(enrolled, expected, 'enrollment must equal consented human converters exactly');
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
    for (const item of created ?? []) run.created.push({ entityName: item.entityName, id: String(item.id) });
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

async function saveNew(run, entityName, fields) {
  const entity = await run.provider.GetEntityObject(entityName, run.user);
  entity.NewRecord();
  for (const [key, value] of Object.entries(fields)) {
    entity[key] = value;
  }
  const saved = await entity.Save();
  if (saved) run.created.push({ entityName, id: String(entity.ID) });
  assert.equal(saved, true, `Failed saving ${entityName}: ${entity.LatestResult?.CompleteMessage ?? ''}`);
  return entity;
}

async function loadOne(run, entityName, id) {
  const entity = await run.provider.GetEntityObject(entityName, run.user);
  assert.equal(await entity.Load(id), true, `${entityName} '${id}' must exist`);
  return entity;
}

async function loadRows(run, entityName, filter) {
  const result = await run.provider.RunView({ EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object' }, run.user);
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
// Cleanup — runs on every exit path, touches run-owned IDs only, and never swallows a failure
// ---------------------------------------------------------------------------------------------

/**
 * Removes everything the run created, children first. Each read and delete is guarded on its own, so one
 * failure is recorded (with entity and filter context) and the remaining independent steps still run.
 * Engine-created split-test rows are found through the run-owned split test ID (recovered by the
 * collision-checked run slug when `CreateAndPartition` failed part-way) and the run-owned partition lists.
 */
async function cleanupRunOwnedRecords(run) {
  const outcome = { deleted: 0, failures: [], verified: false };
  if (!run.collisionChecked) {
    outcome.verified = true; // nothing was written: the collision probe runs before the first write
    return outcome;
  }
  const splitTestId = await resolveOwnedSplitTestId(run, outcome);
  if (splitTestId) await deleteSplitTestTree(run, splitTestId, outcome);
  await recoverOwnedPartitionLists(run, outcome);
  for (const listId of run.owned.partitionListIds) {
    await deleteWhere(run, ENTITY.ListDetails, `ListID='${listId}'`, outcome);
    await deleteById(run, ENTITY.Lists, listId, outcome);
  }
  await releaseOwnedBrandKitVersions(run, outcome);
  await deleteTrackedRecords(run, outcome);
  outcome.verified = await verifyCleanupComplete(run, outcome);
  return outcome;
}

async function resolveOwnedSplitTestId(run, outcome) {
  if (run.owned.splitTestId) return run.owned.splitTestId;
  const rows = await checkedRows(run, ENTITY.SplitTests, `Slug='${EscapeSQLString(run.names.splitTestSlug)}'`, outcome);
  if (rows && rows.length > 0) run.owned.splitTestId = String(rows[0].ID);
  return run.owned.splitTestId;
}

async function deleteSplitTestTree(run, splitTestId, outcome) {
  const filter = `SplitTestID='${splitTestId}'`;
  const variants = await checkedRows(run, ENTITY.SplitTestVariants, filter, outcome);
  for (const v of variants ?? []) if (v.TargetListID) run.owned.partitionListIds.Add(String(v.TargetListID));
  const test = await checkedRows(run, ENTITY.SplitTests, `ID='${splitTestId}'`, outcome);
  for (const t of test ?? []) if (t.HoldoutListID) run.owned.partitionListIds.Add(String(t.HoldoutListID));

  for (const entityName of [
    ENTITY.SplitTestSnapshots,
    ENTITY.EngagementEvents,
    ENTITY.SplitTestAssignments,
    ENTITY.SplitTestGoals,
  ]) {
    await deleteWhere(run, entityName, filter, outcome);
  }
  await guard(outcome, `Clear ${ENTITY.SplitTests} ${splitTestId} list/winner pointers`, () => clearSplitTestPointers(run, splitTestId));
  await deleteWhere(run, ENTITY.SplitTestVariants, filter, outcome);
  await deleteById(run, ENTITY.SplitTests, splitTestId, outcome);
}

async function clearSplitTestPointers(run, splitTestId) {
  const test = await run.provider.GetEntityObject(ENTITY.SplitTests, run.user);
  if (!(await test.Load(splitTestId))) return;
  if (!test.WinnerVariantID && !test.HoldoutListID) return;
  test.WinnerVariantID = null;
  test.HoldoutListID = null;
  if (!(await test.Save())) throw new Error(test.LatestResult?.CompleteMessage ?? 'save failed');
}

/** Partition lists created before a mid-partition failure carry the collision-checked run-owned names. */
async function recoverOwnedPartitionLists(run, outcome) {
  const filter = `Name IN (${run.names.partitionListNames.map(quoted).join(', ')})`;
  const rows = await checkedRows(run, ENTITY.Lists, filter, outcome);
  for (const row of rows ?? []) run.owned.partitionListIds.Add(String(row.ID));
}

/** Clears the run-owned kit's published pointer so its versions (all run-owned) can be removed. */
async function releaseOwnedBrandKitVersions(run, outcome) {
  const kitId = run.owned.brandKitId;
  if (!kitId) return;
  await guard(outcome, `Clear ${ENTITY.BrandKits} ${kitId} published pointer`, async () => {
    const kit = await run.provider.GetEntityObject(ENTITY.BrandKits, run.user);
    if (!(await kit.Load(kitId)) || !kit.CurrentPublishedVersionID) return;
    kit.CurrentPublishedVersionID = null;
    if (!(await kit.Save())) throw new Error(kit.LatestResult?.CompleteMessage ?? 'save failed');
  });
  await deleteWhere(run, ENTITY.BrandKitVersions, `BrandKitID='${kitId}'`, outcome);
}

async function deleteTrackedRecords(run, outcome) {
  for (const item of [...run.created].reverse()) {
    await deleteById(run, item.entityName, item.id, outcome);
  }
}

async function deleteById(run, entityName, id, outcome) {
  await guard(outcome, `Delete ${entityName} ${id}`, async () => {
    const entity = await run.provider.GetEntityObject(entityName, run.user);
    if (!(await entity.Load(id))) return; // already removed by a scoped sweep
    if (!(await entity.Delete())) throw new Error(entity.LatestResult?.CompleteMessage ?? 'delete failed');
    outcome.deleted += 1;
  });
}

async function deleteWhere(run, entityName, filter, outcome) {
  const rows = await checkedRows(run, entityName, filter, outcome);
  for (const row of rows ?? []) {
    await guard(outcome, `Delete ${entityName} ${row.ID} [${filter}]`, async () => {
      if (!(await row.Delete())) throw new Error(row.LatestResult?.CompleteMessage ?? 'delete failed');
      outcome.deleted += 1;
    });
  }
}

/** A read whose failure is recorded with entity and filter context; returns `null` when it cannot be trusted. */
async function checkedRows(run, entityName, filter, outcome) {
  try {
    const result = await run.provider.RunView({ EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object' }, run.user);
    if (result.Success) return result.Results ?? [];
    outcome.failures.push(`Read ${entityName} [${filter}] failed: ${result.ErrorMessage ?? 'unknown error'}`);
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

/** Proves every run-owned record is gone; any record still present, or any unreadable check, fails the run. */
async function verifyCleanupComplete(run, outcome) {
  const before = outcome.failures.length;
  const ids = new UUIDMap();
  for (const item of run.created) ids.Set(item.id, item.entityName);
  for (const id of run.owned.partitionListIds) ids.Set(id, ENTITY.Lists);
  if (run.owned.splitTestId) ids.Set(run.owned.splitTestId, ENTITY.SplitTests);
  for (const [id, entityName] of ids) {
    await guard(outcome, `Verify ${entityName} ${id} removed`, async () => {
      const entity = await run.provider.GetEntityObject(entityName, run.user);
      if (await entity.Load(id)) throw new Error('record still present after cleanup');
    });
  }
  const slugRows = await checkedRows(run, ENTITY.SplitTests, `Slug='${EscapeSQLString(run.names.splitTestSlug)}'`, outcome);
  if (slugRows && slugRows.length > 0) outcome.failures.push(`Verify ${ENTITY.SplitTests} slug '${run.names.splitTestSlug}' removed: still present`);
  return outcome.failures.length === before && outcome.failures.length === 0;
}

/** Process-state restoration: reload the Brand Kit cache so no run-owned kit lingers in memory. */
async function restoreProcessState(run, cleanup) {
  try {
    await brandKitEngine(run).Config(true, run.user, run.provider);
  } catch (err) {
    if (cleanup) {
      cleanup.failures.push(`Refresh BrandKitEngine cache: ${errorMessage(err)}`);
      cleanup.verified = false;
    }
  }
}
