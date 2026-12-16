import assert from 'node:assert/strict';

import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { BrandKitEngine } from '../../MJCoreEntities/dist/index.js';
import { CommsSurfaceAdapter } from '../../SplitTestsClient/dist/index.js';
import { SetCarryoverTokenSecret, SplitTestEngine, VerifyCarryoverToken } from '../../SplitTests/dist/index.js';
import { MARKETING_CORE_DEMO_DOMAIN, MARKETING_CORE_WORLD } from '../world/marketing-core-world.mjs';

/**
 * Ordered cross-pillar stages. Each stage builds on the invariants proven by the previous one:
 *
 *   brand       BrandKitEngine resolves the live kit, enforces the generation policy, and publishes
 *               an immutable version that pinned consumers can resolve.
 *   split-test  SplitTestEngine stratifies `MJ: Lists` into Control `A` / Treatment `B` + holdout,
 *               with every variant pinned to the published Brand Kit Version.
 *   engagement  Sticky assignment + signed carryover, exposures, and snapshots that exclude
 *               `IsMachineEvent` traffic.
 *   comms       Carryover-decorated outbound links, holdout send suppression, and consent subtraction.
 *   workflow    Idempotent enrollment of consented human converters into `Northstar Onboarding`.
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
  Lists: 'MJ: Lists',
  ListDetails: 'MJ: List Details',
  UserViews: 'MJ: User Views',
  CommunicationActivities: 'MJ: Communication Activities',
  Users: 'MJ: Users',
  People: 'People',
});

export const MARKETING_CORE_ENTITY_NAMES = ENTITY;

/** Builds `EntityInfo` metadata for every entity the check touches, granting the world role full CRUD. */
export function buildMarketingCoreWorldEntityInfos() {
  const { entities, roles } = MARKETING_CORE_WORLD;
  const role = roles[0];
  const makeEntity = (id, name, extraFields) =>
    new EntityInfo({
      ID: id,
      Name: name,
      DisplayName: name,
      Status: 'Active',
      EntityFields: ['ID', ...extraFields].map((fieldName, idx) => ({
        ID: `${id.slice(0, -4)}${String(idx).padStart(4, '0')}`,
        EntityID: id,
        Name: fieldName,
        IsPrimaryKey: fieldName === 'ID',
        IsNameField: fieldName === 'Name',
        Type: fieldName.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
        ReadOnly: false,
        AllowUpdateAPI: true,
      })),
      EntityPermissions: [
        {
          ID: `${id.slice(0, -4)}ffff`,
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

  return [
    makeEntity(entities.Brands, ENTITY.Brands, ['Name', 'Slug', 'Status']),
    makeEntity(entities.BrandKits, ENTITY.BrandKits, ['Name', 'BrandID', 'Status']),
    makeEntity(entities.BrandKitAssets, ENTITY.BrandKitAssets, ['Name', 'BrandKitID', 'AssetType']),
    makeEntity(entities.BrandKitVersions, ENTITY.BrandKitVersions, ['BrandKitID', 'VersionNumber', 'Status']),
    makeEntity(entities.SplitTests, ENTITY.SplitTests, ['Name', 'Slug', 'Status']),
    makeEntity(entities.SplitTestVariants, ENTITY.SplitTestVariants, ['Name', 'VariantKey', 'SplitTestID']),
    makeEntity(entities.SplitTestGoals, ENTITY.SplitTestGoals, ['Name', 'SplitTestID']),
    makeEntity(entities.SplitTestAssignments, ENTITY.SplitTestAssignments, ['SplitTestID', 'SubjectKey']),
    makeEntity(entities.SplitTestSnapshots, ENTITY.SplitTestSnapshots, ['SplitTestID', 'SplitTestVariantID']),
    makeEntity(entities.SplitTestGroups, ENTITY.SplitTestGroups, ['Name', 'CohesionKey']),
    makeEntity(entities.EngagementEvents, ENTITY.EngagementEvents, ['SplitTestID', 'EventType', 'IsMachineEvent']),
    makeEntity(entities.Lists, ENTITY.Lists, ['Name', 'EntityID', 'UserID']),
    makeEntity(entities.ListDetails, ENTITY.ListDetails, ['ListID', 'RecordID', 'Status']),
    makeEntity(entities.UserViews, ENTITY.UserViews, ['Name', 'EntityID']),
    makeEntity(entities.CommunicationActivities, ENTITY.CommunicationActivities, ['EventType']),
    makeEntity(entities.Users, ENTITY.Users, ['Name', 'Email', 'Type']),
    makeEntity(entities.People, ENTITY.People, ['Name', 'Email', 'Region', 'Tier']),
  ];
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
 * Pure audience builder for the Comms stage: every principal placed into a non-holdout variant list,
 * minus holdout members, minus anyone whose recorded marketing consent is not `Opted In`.
 */
export function BuildSummitCommsAudience(people, variantMemberIds, holdoutMemberIds) {
  const inAny = (ids, id) => ids.some((candidate) => UUIDsEqual(candidate, id));
  return people.filter(
    (p) => inAny(variantMemberIds, p.ID) && !inAny(holdoutMemberIds, p.ID) && p.MarketingConsent === 'Opted In',
  );
}

/**
 * Runs the deterministic cross-pillar check against any `IMetadataProvider`-shaped provider
 * (an in-memory world provider in `node --test`, or a seeded database provider).
 *
 * Every record the check creates — directly or through the engines — is removed in `finally`,
 * and the Brand Kit's `CurrentPublishedVersionID` pointer is restored, whether the run passes,
 * fails an assertion, or hits an injected failure (`options.InjectFailureAt`).
 *
 * @param provider - provider exposing `GetEntityObject`, `RunView`, `RunViews`, `EntityByName`.
 * @param options - `{ InjectFailureAt?: string; RunTag?: string }`. `RunTag` suffixes slugs and list
 *   names so repeated runs against a shared database never collide.
 */
export async function runMarketingCoreSlice8Check(provider, options = {}) {
  const run = createRunContext(provider, options);
  SetCarryoverTokenSecret(MARKETING_CORE_WORLD.carryoverSecret);
  let report = null;
  let failure = null;
  try {
    const brand = await runBrandStage(run);
    const split = await runSplitTestStage(run, brand);
    const engagement = await runEngagementStage(run, split);
    const comms = await runCommsStage(run, split, engagement);
    const workflow = await runWorkflowStage(run, engagement, comms);
    report = {
      check: 'marketing-core-slice8',
      passed: true,
      stages: [...MARKETING_CORE_STAGES],
      assertionsPassed: run.assertions.length,
      assertions: [...run.assertions],
      summary: buildSummary(split, engagement, comms, workflow),
    };
  } catch (err) {
    failure = err;
  } finally {
    const cleanup = await cleanupCreatedRecords(run);
    SetCarryoverTokenSecret(undefined);
    await refreshBrandKitCache(run);
    if (failure) {
      failure.MarketingCoreCleanup = cleanup;
    } else if (report) {
      report.cleanup = cleanup;
      report.passed = cleanup.failures.length === 0;
    }
  }
  if (failure) throw failure;
  return report;
}

function createRunContext(provider, options) {
  const tag = typeof options.RunTag === 'string' && options.RunTag.length > 0 ? options.RunTag : '';
  return {
    provider,
    user: buildMarketingCoreContextUser(),
    now: new Date(MARKETING_CORE_WORLD.campaignNow),
    conversionAt: new Date(MARKETING_CORE_WORLD.conversionAt),
    injectFailureAt: options.InjectFailureAt ?? null,
    suffix: tag ? `-${tag}` : '',
    created: [],
    restorers: [],
    splitTestSlug: null,
    partitionListIds: [],
    assertions: [],
  };
}

function engineOptions(run, now = run.now) {
  return { ContextUser: run.user, Provider: run.provider, Now: now };
}

function record(run, name) {
  run.assertions.push(name);
}

function maybeInjectFailure(run, stage) {
  if (run.injectFailureAt === stage) {
    throw new Error(`Injected failure at stage '${stage}'`);
  }
}

// ---------------------------------------------------------------------------------------------
// Stage 1 — Brand -> Brand Kit
// ---------------------------------------------------------------------------------------------

async function runBrandStage(run) {
  const w = MARKETING_CORE_WORLD;
  const engine = BrandKitEngine.Instance;
  await engine.Config(true, run.user, run.provider);

  const live = await engine.ResolveBrandKit({ brandId: w.brand.ID });
  assert.ok(live, 'Northstar Labs must resolve a live brand kit');
  assert.ok(UUIDsEqual(live.BrandKit.ID, w.brandKit.ID));
  assert.equal(live.IsPinnedVersion, false);
  assertGenerationGuardrails(engine, live.BrandKit);
  record(run, 'brand-resolves-live-kit-with-fail-closed-generation-policy');

  const published = await publishSummitBrandKit(run, engine);
  const pinned = await engine.ResolveBrandKit({
    brandKitId: w.brandKit.ID,
    brandKitVersionId: published.ID,
  });
  assert.ok(pinned, 'published version must resolve in pinned mode');
  assert.equal(pinned.IsPinnedVersion, true);
  assert.equal(pinned.Style?.Palette[0].Value, '#1E3A8A');
  assert.deepEqual(pinned.NeverInvent, JSON.parse(w.brandKit.NeverInvent));
  assert.deepEqual(pinned.EditorialVoice?.ToneTraits, ['Curious', 'Precise']);
  assert.equal(pinned.Voice?.VoiceID, 'northstar-narrator-demo');
  assert.equal(pinned.WebTokens?.BorderRadiusPx, 10);
  record(run, 'brand-kit-version-published-and-pinned-snapshot-immutable');

  maybeInjectFailure(run, 'brand');
  return { BrandKitVersionID: published.ID, VersionNumber: pinned.VersionNumber };
}

function assertGenerationGuardrails(engine, kit) {
  const policy = engine.GetEffectiveGenerationPolicy(kit);
  assert.equal(policy.AllowGeneratedImages, true);
  assert.equal(policy.AllowGeneratedVideo, false);
  assert.equal(policy.AllowSyntheticPeople, false);
  const referenceNames = engine.GetGenerationReferenceAssets(kit.ID).map((a) => a.Name);
  assert.deepEqual(referenceNames, ['Northstar Primary Logo', 'Summit 2027 Hero Texture']);
}

async function publishSummitBrandKit(run, engine) {
  const kitId = MARKETING_CORE_WORLD.brandKit.ID;
  const originalPointer = await readKitPublishedPointer(run, kitId);
  run.restorers.push(() => restoreKitPublishedPointer(run, kitId, originalPointer));

  const result = await engine.PublishBrandKitVersion({
    brandKitId: kitId,
    changeSummary: 'Summit 2027 launch palette',
    publishedByUser: run.user,
    provider: run.provider,
  });
  assert.equal(result.Success, true, result.ErrorMessage);
  assert.ok(result.Version);
  run.created.push({ entityName: ENTITY.BrandKitVersions, id: result.Version.ID });
  assert.equal(result.Version.Status, 'Published');
  return result.Version;
}

async function readKitPublishedPointer(run, kitId) {
  const kit = await run.provider.GetEntityObject(ENTITY.BrandKits, run.user);
  assert.equal(await kit.Load(kitId), true, `Brand kit '${kitId}' must exist`);
  return kit.CurrentPublishedVersionID ?? null;
}

async function restoreKitPublishedPointer(run, kitId, pointer) {
  const kit = await run.provider.GetEntityObject(ENTITY.BrandKits, run.user);
  if (!(await kit.Load(kitId))) return `Brand kit '${kitId}' vanished before restore`;
  kit.CurrentPublishedVersionID = pointer;
  return (await kit.Save()) ? null : `Restore kit pointer failed: ${kit.LatestResult?.CompleteMessage ?? ''}`;
}

// ---------------------------------------------------------------------------------------------
// Stage 2 — Brand Kit -> Split Test
// ---------------------------------------------------------------------------------------------

async function runSplitTestStage(run, brand) {
  const w = MARKETING_CORE_WORLD;
  run.splitTestSlug = `${w.splitTest.Slug}${run.suffix}`;
  const partition = await SplitTestEngine.Instance.CreateAndPartition(
    buildSummitSplitTestInput(run, brand.BrandKitVersionID),
    engineOptions(run),
  );
  run.partitionListIds = [...Object.values(partition.VariantListIDs), partition.HoldoutListID].filter(Boolean);

  assert.equal(partition.TotalAudienceCount, w.people.length);
  assert.equal(partition.HoldoutCount, 2);
  assert.equal(
    partition.PartitionCounts['A'] + partition.PartitionCounts['B'] + partition.HoldoutCount,
    w.people.length,
  );
  assert.ok(partition.HoldoutListID);
  record(run, 'split-test-stratified-partition-with-holdout-list-writeback');

  await assertVariantsPinBrandKitVersion(run, partition.SplitTestID, brand.BrandKitVersionID);
  record(run, 'split-test-variants-pin-published-brand-kit-version');

  maybeInjectFailure(run, 'split-test');
  return {
    SplitTestID: partition.SplitTestID,
    VariantIDsByKey: partition.VariantIDsByKey,
    VariantListIDs: partition.VariantListIDs,
    HoldoutListID: partition.HoldoutListID,
    PartitionCounts: { A: partition.PartitionCounts['A'], B: partition.PartitionCounts['B'] },
    HoldoutCount: partition.HoldoutCount,
  };
}

function buildSummitSplitTestInput(run, brandKitVersionId) {
  const w = MARKETING_CORE_WORLD;
  return {
    Name: w.splitTest.Name,
    Slug: run.splitTestSlug,
    SplitTestGroupID: w.splitTestGroup.ID,
    TargetKind: 'Page',
    AudienceSource: { Kind: 'list', EntityName: ENTITY.People, ListID: w.sourceList.ID },
    PartitionStrategy: 'Stratified',
    StratifyByFields: ['Region', 'Tier'],
    AllocationMode: 'Percentage',
    HoldoutPct: 10,
    MinSampleSizePerVariant: 3,
    Configuration: { BrandKitVersionID: brandKitVersionId },
    Variants: [
      buildVariant('A', 'Control: Reserve your seat', true, brandKitVersionId),
      buildVariant('B', 'Treatment: Join Summit 2027', false, brandKitVersionId),
    ],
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

function buildVariant(key, name, isControl, brandKitVersionId) {
  return {
    VariantKey: key,
    Name: name,
    IsControl: isControl,
    TrafficWeight: 50,
    Configuration: {
      Payload: { HeroCTA: name.split(': ')[1], BrandKitVersionID: brandKitVersionId },
    },
  };
}

async function assertVariantsPinBrandKitVersion(run, splitTestId, brandKitVersionId) {
  const variants = await loadEntities(run, ENTITY.SplitTestVariants, `SplitTestID='${splitTestId}'`);
  const served = variants.filter((v) => v.VariantKey === 'A' || v.VariantKey === 'B');
  assert.equal(served.length, 2);
  for (const v of served) {
    const configText = typeof v.Configuration === 'string' ? v.Configuration : JSON.stringify(v.Configuration);
    assert.ok(configText.includes(brandKitVersionId), `variant ${v.VariantKey} must pin the published brand kit version`);
  }
}

// ---------------------------------------------------------------------------------------------
// Stage 3 — Split Test -> Engagement
// ---------------------------------------------------------------------------------------------

async function runEngagementStage(run, split) {
  const members = await loadVariantMembers(run, split);
  const treatmentAssignment = await assertStickyPrincipalCarryover(run, split, members.B[0]);
  await assertStickyVisitorAssignment(run, split);
  record(run, 'engagement-sticky-assignment-and-signed-carryover');

  const exposed = await exposePartitionedPrincipals(run, split);
  const plan = buildConversionPlan(members);
  await recordConversionEvents(run, split, plan);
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

async function loadVariantMembers(run, split) {
  const listIds = [split.VariantListIDs['A'], split.VariantListIDs['B'], split.HoldoutListID];
  const details = await loadEntities(run, ENTITY.ListDetails, `ListID IN (${listIds.map((id) => `'${id}'`).join(', ')})`);
  const idsFor = (listId) => details.filter((d) => UUIDsEqual(d.ListID, listId)).map((d) => String(d.RecordID));
  const byId = (a, b) => a.localeCompare(b);
  return {
    A: idsFor(split.VariantListIDs['A']).sort(byId),
    B: idsFor(split.VariantListIDs['B']).sort(byId),
    Holdout: idsFor(split.HoldoutListID).sort(byId),
  };
}

function principalSubject(recordId) {
  return { SubjectKind: 'Principal', EntityID: MARKETING_CORE_WORLD.entities.People, RecordID: recordId };
}

async function assertStickyPrincipalCarryover(run, split, treatmentPersonId) {
  const assignment = await SplitTestEngine.Instance.Assign(
    { SplitTestID: split.SplitTestID, Subject: principalSubject(treatmentPersonId) },
    engineOptions(run),
  );
  assert.equal(assignment.WasExisting, true);
  assert.equal(assignment.VariantKey, 'B');
  assert.ok(assignment.CarryoverToken);
  assert.equal(VerifyCarryoverToken(assignment.CarryoverToken).Valid, true);
  return assignment;
}

async function assertStickyVisitorAssignment(run, split) {
  const visitorId = MARKETING_CORE_WORLD.visitors[0].ID;
  const subject = { SubjectKind: 'Visitor', VisitorID: visitorId };
  const first = await SplitTestEngine.Instance.Assign(
    { SplitTestID: split.SplitTestID, Subject: subject, RecordExposureImmediately: true },
    engineOptions(run),
  );
  const again = await SplitTestEngine.Instance.Assign({ SplitTestID: split.SplitTestID, Subject: subject }, engineOptions(run));
  assert.equal(again.WasExisting, true);
  assert.equal(again.VariantKey, first.VariantKey);
  assert.ok(UUIDsEqual(again.AssignmentID, first.AssignmentID));
}

async function exposePartitionedPrincipals(run, split) {
  const assignments = await loadEntities(run, ENTITY.SplitTestAssignments, `SplitTestID='${split.SplitTestID}'`);
  let exposed = 0;
  for (const a of assignments) {
    if (a.RecordID == null) continue;
    const result = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: String(a.ID), Channel: 'Web' },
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

async function recordConversionEvents(run, split, plan) {
  const save = (variantKey, recordId, isMachine) =>
    saveNew(run, ENTITY.EngagementEvents, {
      SplitTestID: split.SplitTestID,
      SplitTestVariantID: split.VariantIDsByKey[variantKey],
      PrincipalEntityID: MARKETING_CORE_WORLD.entities.People,
      PrincipalRecordID: recordId,
      EventType: 'Form Submit',
      Channel: 'Web',
      IsMachineEvent: isMachine,
      OccurredAt: run.conversionAt,
    });
  for (const id of plan.humanA) await save('A', id, false);
  for (const id of plan.humanB) await save('B', id, false);
  for (const id of plan.machine) await save('A', id, true);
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
  const treatmentPersonId = engagement.Members.B[0];
  const applied = adapter.ApplyVariant(
    {
      PrincipalEntityID: MARKETING_CORE_WORLD.entities.People,
      PrincipalRecordID: treatmentPersonId,
      OutboundLinks: [registerLink],
    },
    engagement.TreatmentAssignment,
  );
  assert.equal(applied.SuppressSend, false);
  assert.ok(applied.DecoratedLinks[0].includes('mj_stg='));
  record(run, 'comms-links-carry-signed-split-test-token');

  await assertHoldoutSuppressed(run, split, adapter, engagement.Members.Holdout[0], registerLink);
  record(run, 'comms-holdout-send-suppressed');

  const audience = BuildSummitCommsAudience(
    MARKETING_CORE_WORLD.people,
    [...engagement.Members.A, ...engagement.Members.B],
    engagement.Members.Holdout,
  );
  assertAudienceInvariants(audience, engagement.Members);
  record(run, 'comms-audience-subtracts-holdout-and-opt-outs');

  maybeInjectFailure(run, 'comms');
  return { AudienceIDs: audience.map((p) => p.ID) };
}

async function assertHoldoutSuppressed(run, split, adapter, holdoutPersonId, link) {
  const evaluation = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
    adapter,
    { PrincipalEntityID: MARKETING_CORE_WORLD.entities.People, PrincipalRecordID: holdoutPersonId, OutboundLinks: [link] },
    { SplitTestID: split.SplitTestID },
    engineOptions(run),
  );
  assert.equal(evaluation.Assignment.IsHoldout, true);
  assert.equal(evaluation.Applied.SuppressSend, true);
}

function assertAudienceInvariants(audience, members) {
  const optedOut = MARKETING_CORE_WORLD.people.filter((p) => p.MarketingConsent !== 'Opted In');
  for (const person of audience) {
    assert.ok(!members.Holdout.some((id) => UUIDsEqual(id, person.ID)), 'holdout principal leaked into audience');
    assert.ok(!optedOut.some((p) => UUIDsEqual(p.ID, person.ID)), 'opted-out principal leaked into audience');
    assert.ok(person.Email.endsWith(`@${MARKETING_CORE_DEMO_DOMAIN}`));
  }
  const optedOutServed = optedOut.filter((p) => [...members.A, ...members.B].some((id) => UUIDsEqual(id, p.ID)));
  assert.equal(audience.length, members.A.length + members.B.length - optedOutServed.length);
}

// ---------------------------------------------------------------------------------------------
// Stage 5 — Comms -> Workflow enrollment
// ---------------------------------------------------------------------------------------------

async function runWorkflowStage(run, engagement, comms) {
  const w = MARKETING_CORE_WORLD;
  const list = await saveNew(run, ENTITY.Lists, {
    Name: `${w.workflow.EnrollmentListName}${run.suffix}`,
    EntityID: w.entities.People,
    UserID: w.users[0].ID,
  });
  const eligible = engagement.HumanConverterIDs.filter((id) => comms.AudienceIDs.some((a) => UUIDsEqual(a, id)));

  const firstPass = await enrollPrincipals(run, list.ID, eligible);
  const secondPass = await enrollPrincipals(run, list.ID, eligible);
  assert.equal(firstPass, eligible.length);
  assert.equal(secondPass, 0, 're-enrollment must be idempotent');
  record(run, 'workflow-enrollment-is-idempotent');

  const enrolled = await loadEntities(run, ENTITY.ListDetails, `ListID='${list.ID}'`);
  for (const machineOnlyId of engagement.MachineOnlyIDs) {
    assert.ok(!enrolled.some((d) => UUIDsEqual(d.RecordID, machineOnlyId)), 'bot-only principal must never enroll');
  }
  record(run, 'workflow-excludes-machine-only-and-non-consented-principals');

  maybeInjectFailure(run, 'workflow');
  return { Workflow: w.workflow.Name, EnrolledCount: enrolled.length };
}

/** Adds `MJ: List Details` rows for principals not already enrolled; returns how many were added. */
async function enrollPrincipals(run, listId, principalIds) {
  const existing = await loadEntities(run, ENTITY.ListDetails, `ListID='${listId}'`);
  let added = 0;
  for (const id of principalIds) {
    if (existing.some((d) => UUIDsEqual(d.RecordID, id))) continue;
    await saveNew(run, ENTITY.ListDetails, { ListID: listId, RecordID: id, Status: 'Active', Sequence: added });
    added += 1;
  }
  return added;
}

// ---------------------------------------------------------------------------------------------
// Shared data helpers
// ---------------------------------------------------------------------------------------------

async function saveNew(run, entityName, fields) {
  const entity = await run.provider.GetEntityObject(entityName, run.user);
  entity.NewRecord();
  for (const [key, value] of Object.entries(fields)) {
    entity[key] = value;
  }
  const saved = await entity.Save();
  assert.equal(saved, true, `Failed saving ${entityName}: ${entity.LatestResult?.CompleteMessage ?? ''}`);
  run.created.push({ entityName, id: String(entity.ID) });
  return entity;
}

async function loadEntities(run, entityName, filter) {
  const result = await run.provider.RunView(
    { EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object' },
    run.user,
  );
  assert.equal(result.Success, true, `RunView on ${entityName} failed: ${result.ErrorMessage ?? ''}`);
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
    Workflow: workflow.Workflow,
    EnrolledCount: workflow.EnrolledCount,
  };
}

// ---------------------------------------------------------------------------------------------
// Cleanup — runs on every exit path
// ---------------------------------------------------------------------------------------------

/**
 * Removes everything the run created, child rows first, then restores mutated seed rows.
 * Records created inside the engines are found by `SplitTestID` / partition `ListID`, so a
 * failure part-way through `CreateAndPartition` still cleans up on a real database.
 */
async function cleanupCreatedRecords(run) {
  const outcome = { deleted: 0, failures: [] };
  await runRestorers(run, outcome);
  const splitTestIds = await findCreatedSplitTestIds(run);
  for (const splitTestId of splitTestIds) {
    for (const entityName of [
      ENTITY.SplitTestSnapshots,
      ENTITY.EngagementEvents,
      ENTITY.SplitTestAssignments,
      ENTITY.SplitTestGoals,
      ENTITY.SplitTestVariants,
    ]) {
      await deleteWhere(run, entityName, `SplitTestID='${splitTestId}'`, outcome);
    }
    await deleteWhere(run, ENTITY.SplitTests, `ID='${splitTestId}'`, outcome);
  }
  for (const listId of run.partitionListIds) {
    await deleteWhere(run, ENTITY.ListDetails, `ListID='${listId}'`, outcome);
    await deleteWhere(run, ENTITY.Lists, `ID='${listId}'`, outcome);
  }
  await deleteTrackedRecords(run, outcome);
  return outcome;
}

async function runRestorers(run, outcome) {
  for (const restore of run.restorers.reverse()) {
    try {
      const problem = await restore();
      if (problem) outcome.failures.push(problem);
    } catch (err) {
      outcome.failures.push(err instanceof Error ? err.message : String(err));
    }
  }
}

async function findCreatedSplitTestIds(run) {
  if (!run.splitTestSlug) return [];
  const rows = await safeLoad(run, ENTITY.SplitTests, `Slug='${run.splitTestSlug}'`);
  return rows.map((r) => String(r.ID));
}

async function deleteTrackedRecords(run, outcome) {
  for (const item of [...run.created].reverse()) {
    const entity = await run.provider.GetEntityObject(item.entityName, run.user);
    if (!(await entity.Load(item.id))) continue; // already removed by a scoped sweep
    if (await entity.Delete()) outcome.deleted += 1;
    else outcome.failures.push(`Delete ${item.entityName} ${item.id}: ${entity.LatestResult?.CompleteMessage ?? ''}`);
  }
}

async function deleteWhere(run, entityName, filter, outcome) {
  const rows = await safeLoad(run, entityName, filter);
  for (const row of rows) {
    if (await row.Delete()) outcome.deleted += 1;
    else outcome.failures.push(`Delete ${entityName}: ${row.LatestResult?.CompleteMessage ?? ''}`);
  }
}

async function safeLoad(run, entityName, filter) {
  try {
    const result = await run.provider.RunView(
      { EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object' },
      run.user,
    );
    return result.Success ? (result.Results ?? []) : [];
  } catch {
    return [];
  }
}

async function refreshBrandKitCache(run) {
  try {
    await BrandKitEngine.Instance.Config(true, run.user, run.provider);
  } catch {
    // Cache refresh is best-effort; the next Config(true) call reloads from the provider.
  }
}
