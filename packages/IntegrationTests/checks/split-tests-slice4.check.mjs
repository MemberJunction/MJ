import assert from 'node:assert/strict';

import { BaseAction } from '../../Actions/Engine/dist/index.js';
import { RunActionParams } from '../../Actions/Base/dist/index.js';
import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import {
  CommsSurfaceAdapter,
  CreateDefaultSurfaceAdapterRegistry,
  GuidedToursSurfaceAdapter,
  PagesSurfaceAdapter,
} from '../../SplitTestsClient/dist/index.js';
import {
  LoadSplitTestActions,
  SetCarryoverTokenSecret,
  SplitTestEngine,
  VerifyCarryoverToken,
} from '../../SplitTests/dist/index.js';
import { SPLIT_TESTS_WORLD } from '../world/split-tests-world.mjs';

export function buildSplitTestsWorldEntityInfos() {
  const { entities } = SPLIT_TESTS_WORLD;
  const makeEntity = (id, name, extraFields = []) =>
    new EntityInfo({
      ID: id,
      Name: name,
      DisplayName: name,
      Status: 'Active',
      EntityFields: ['ID', ...extraFields].map((fieldName, idx) => ({
        ID: `${id}-f-${idx}`,
        EntityID: id,
        Name: fieldName,
        IsPrimaryKey: fieldName === 'ID',
        IsNameField: fieldName === 'Name',
        Type: fieldName.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
        ReadOnly: false,
        AllowUpdateAPI: true,
      })),
      EntityPermissions: [],
    });

  return [
    makeEntity(entities.SplitTests, 'MJ: Split Tests', ['Name', 'Slug', 'Status']),
    makeEntity(entities.SplitTestVariants, 'MJ: Split Test Variants', ['Name', 'VariantKey', 'SplitTestID']),
    makeEntity(entities.SplitTestGoals, 'MJ: Split Test Goals', ['Name', 'SplitTestID']),
    makeEntity(entities.SplitTestAssignments, 'MJ: Split Test Assignments', ['SplitTestID', 'SubjectKey']),
    makeEntity(entities.SplitTestSnapshots, 'MJ: Split Test Snapshots', ['SplitTestID', 'SplitTestVariantID']),
    makeEntity(entities.SplitTestGroups, 'MJ: Split Test Groups', ['Name', 'CohesionKey']),
    makeEntity(entities.EngagementEvents, 'MJ: Engagement Events', ['SplitTestID', 'EventType', 'IsMachineEvent']),
    makeEntity(entities.Lists, 'MJ: Lists', ['Name', 'EntityID', 'UserID']),
    makeEntity(entities.ListDetails, 'MJ: List Details', ['ListID', 'RecordID', 'Status']),
    makeEntity(entities.UserViews, 'MJ: User Views', ['Name', 'EntityID']),
    makeEntity(entities.CommunicationActivities, 'MJ: Communication Activities', ['EventType']),
    makeEntity(entities.Users, 'MJ: Users', ['Name', 'Email', 'Type']),
    makeEntity(entities.People, 'People', ['Name', 'Email', 'Region', 'Tier', 'OrganizationID']),
    makeEntity(entities.Organizations, 'Organizations', ['Name', 'Industry']),
  ];
}

/**
 * Exercises the complete cross-stack Split Tests lifecycle:
 *   1. Stratified MJ: Lists partition + write-back + Predictive Studio hook
 *   2. Sticky assignment + Comms/Pages HMAC ?mj_stg= cross-channel carryover + tamper rejection
 *   3. Anonymous visitor promotion via PromotedFromVisitorID
 *   4. Machine-event exclusion (IsMachineEvent = 1)
 *   5. Statistical snapshots, bandit burn-in floor & guardrail kill-switch (Status = 'Killed', KillReason)
 *   6. All 4 Core Actions + Guided Tours surface adapter hook
 */
export async function runSplitTestsSlice4Check(provider) {
  const assertions = [];
  const record = (name) => assertions.push(name);

  LoadSplitTestActions();
  SetCarryoverTokenSecret(SPLIT_TESTS_WORLD.carryoverSecret);

  const ownerSpec = SPLIT_TESTS_WORLD.users[0];
  const contextUser = new UserInfo(null, {
    ID: ownerSpec.ID,
    Name: ownerSpec.Name,
    Email: ownerSpec.Email,
    Type: ownerSpec.Type,
    IsActive: true,
    UserRoles: ownerSpec.Roles.map((r) => ({ UserID: ownerSpec.ID, RoleID: r.RoleID, Role: r.Role })),
  });

  const baseTime = new Date('2026-12-14T10:00:00.000Z');
  const conversionTime = new Date('2026-12-14T10:30:00.000Z');

  // Verify client surface adapter registry covers all 6 surfaces
  const adapterRegistry = CreateDefaultSurfaceAdapterRegistry();
  assert.deepEqual(
    adapterRegistry.ListAdapters().map((a) => a.SurfaceKind).sort(),
    ['Agent', 'Checkout', 'Email', 'Page', 'Prompt', 'Tour'],
  );
  record('client-six-surface-adapters-registered');

  // Register Predictive Studio variant scorer hook
  SplitTestEngine.Instance.RegisterPredictiveScorer({
    async ScoreVariant(input) {
      return {
        PredictedScore: input.VariantKey === 'roi-angle' ? 0.64 : 0.42,
        PriorStrength: 10,
      };
    },
  });

  try {
    // 1. CreateAndPartition stratified Email test with 10% holdout + MJ: Lists write-back
    const emailPartition = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Annual Upgrade Email Subject Test',
        Slug: 'annual-upgrade-email-test',
        SplitTestGroupID: SPLIT_TESTS_WORLD.splitTestGroup.ID,
        TargetKind: 'Email',
        AudienceSource: {
          Kind: 'list',
          EntityName: 'People',
          ListID: SPLIT_TESTS_WORLD.sourceList.ID,
        },
        PartitionStrategy: 'Stratified',
        StratifyByFields: ['Region', 'Tier'],
        AllocationMode: 'Percentage',
        HoldoutPct: 10,
        MinSampleSizePerVariant: 4,
        Configuration: {
          PredictiveModelID: 'ml-model-upgrade-propensity',
          AutoKillOnGuardrailBreach: true,
        },
        Variants: [
          {
            VariantKey: 'control',
            Name: 'Standard Subject',
            IsControl: true,
            TrafficWeight: 50,
            Configuration: { SubjectOverride: 'Annual Plan Summary' },
          },
          {
            VariantKey: 'roi-angle',
            Name: 'ROI Calculator Subject',
            TrafficWeight: 50,
            Configuration: { SubjectOverride: 'Calculate your 2027 ROI in 60 seconds' },
          },
        ],
        Goals: [
          {
            Name: 'Upgrade Conversion',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Checkout Complete', ValuePropertyPath: 'Amount' },
          },
          {
            Name: 'High Bounce Guardrail',
            GoalRole: 'Guardrail',
            GoalKind: 'Engagement Event',
            Direction: 'Minimize',
            GuardrailKillThreshold: 0.25,
            Configuration: { EventType: 'Custom' },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );

    assert.equal(emailPartition.TotalAudienceCount, 30);
    assert.equal(emailPartition.HoldoutCount, 3);
    assert.ok(emailPartition.HoldoutListID);
    assert.ok(emailPartition.VariantListIDs['control']);
    assert.ok(emailPartition.VariantListIDs['roi-angle']);
    assert.equal(
      emailPartition.PartitionCounts['control'] + emailPartition.PartitionCounts['roi-angle'] + emailPartition.HoldoutCount,
      30,
    );
    record('stratified-partition-and-list-writeback');

    // 2. Create linked Landing Page test in the same SplitTestGroup
    const pageTest = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Annual Upgrade Landing Page Test',
        Slug: 'annual-upgrade-page-test',
        SplitTestGroupID: SPLIT_TESTS_WORLD.splitTestGroup.ID,
        TargetKind: 'Page',
        Variants: [
          {
            VariantKey: 'control',
            Name: 'Control Landing Page',
            IsControl: true,
            TrafficWeight: 100,
            Configuration: { PageVersionID: 'pv-control' },
          },
          {
            VariantKey: 'roi-angle',
            Name: 'ROI Landing Page',
            TrafficWeight: 0,
            Configuration: { PageVersionID: 'pv-roi', Payload: { ShowCalculator: true } },
          },
        ],
      },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );

    // Find a contact partitioned into 'roi-angle' on the email test and verify sticky assignment + signed ?mj_stg= carryover
    const roiListDetails = provider
      .GetTableRows('MJ: List Details')
      .filter((d) => String(d.ListID).toLowerCase() === emailPartition.VariantListIDs['roi-angle'].toLowerCase());
    assert.ok(roiListDetails.length > 0);
    const roiPersonId = String(roiListDetails[0].RecordID);

    const stickyEmailAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: emailPartition.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: SPLIT_TESTS_WORLD.entities.People,
          RecordID: roiPersonId,
        },
      },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );
    assert.equal(stickyEmailAssign.WasExisting, true);
    assert.equal(stickyEmailAssign.VariantKey, 'roi-angle');
    assert.ok(stickyEmailAssign.CarryoverToken);
    assert.equal(VerifyCarryoverToken(stickyEmailAssign.CarryoverToken, { NowMs: baseTime.getTime() }).Valid, true);

    // Decorate email CTA link using CommsSurfaceAdapter and consume it on Landing Page via PagesSurfaceAdapter
    const commsAdapter = new CommsSurfaceAdapter();
    const commsApplied = commsAdapter.ApplyVariant(
      {
        PrincipalEntityID: SPLIT_TESTS_WORLD.entities.People,
        PrincipalRecordID: roiPersonId,
        OutboundLinks: ['https://meridian.test/upgrade?utm_source=email'],
      },
      stickyEmailAssign,
    );
    assert.equal(commsApplied.SuppressSend, false);
    assert.ok(commsApplied.DecoratedLinks[0].includes('mj_stg='));

    const pagesAdapter = new PagesSurfaceAdapter();
    const pageEval = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      pagesAdapter,
      {
        PageID: 'page-upgrade',
        RequestURL: commsApplied.DecoratedLinks[0],
        VisitorID: SPLIT_TESTS_WORLD.visitors[0].ID,
      },
      { SplitTestID: pageTest.SplitTestID, RecordExposureImmediately: true },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );
    assert.equal(pageEval.Assignment.VariantKey, 'roi-angle');
    assert.equal(pageEval.Assignment.AssignmentSource, 'Group Carryover');
    assert.equal(pageEval.Applied.PageVersionID, 'pv-roi');

    // Tampered ?mj_stg= token must be rejected
    const tamperedAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: SPLIT_TESTS_WORLD.visitors[1].ID },
        CarryoverToken: `${stickyEmailAssign.CarryoverToken}TAMPERED`,
      },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );
    assert.equal(tamperedAssign.CarryoverTokenStatus, 'InvalidSignature');
    assert.equal(tamperedAssign.VariantKey, 'control');
    record('sticky-assignment-hmac-carryover-and-tamper-rejection');

    // 3. Anonymous visitor -> Principal promotion via PromotedFromVisitorID
    const anonVisitorId = SPLIT_TESTS_WORLD.visitors[2].ID;
    const anonAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: anonVisitorId },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );
    const promoted = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: SPLIT_TESTS_WORLD.entities.People,
          RecordID: SPLIT_TESTS_WORLD.people[0].ID,
        },
        AnonymousVisitorID: anonVisitorId,
      },
      { ContextUser: contextUser, Provider: provider, Now: conversionTime },
    );
    assert.equal(promoted.WasPromoted, true);
    assert.equal(promoted.VariantID, anonAssign.VariantID);
    assert.equal(promoted.PromotedFromVisitorID, anonVisitorId);

    // Returning anonymously with the same VisitorID after promotion MUST stay sticky on the promoted assignment
    const returningAfterPromotion = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: pageTest.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: anonVisitorId },
      },
      { ContextUser: contextUser, Provider: provider, Now: conversionTime },
    );
    assert.equal(returningAfterPromotion.WasExisting, true);
    assert.equal(returningAfterPromotion.AssignmentID, promoted.AssignmentID);
    assert.equal(returningAfterPromotion.VariantID, anonAssign.VariantID);
    assert.equal(returningAfterPromotion.SubjectKey, `v:${anonVisitorId.toLowerCase()}`);
    record('visitor-promotion-preserves-variant-and-promoted-from-id');

    // 4. Record human exposures, inject IsMachineEvent = 1 bot conversions, and trigger guardrail kill-switch
    const emailAssignments = provider
      .GetTableRows('MJ: Split Test Assignments')
      .filter((a) => String(a.SplitTestID).toLowerCase() === emailPartition.SplitTestID.toLowerCase());
    const ctrlAssignments = emailAssignments.filter(
      (a) => String(a.SplitTestVariantID).toLowerCase() === emailPartition.VariantIDsByKey['control'].toLowerCase(),
    );
    const roiAssignments = emailAssignments.filter(
      (a) => String(a.SplitTestVariantID).toLowerCase() === emailPartition.VariantIDsByKey['roi-angle'].toLowerCase(),
    );

    // Expose 5 control and 5 roi-angle subjects (all human); plus 1 bot exposure on control[5] that must NOT count
    for (let i = 0; i < 5; i++) {
      await SplitTestEngine.Instance.RecordExposure(
        { AssignmentID: String(ctrlAssignments[i].ID), Channel: 'Email' },
        { ContextUser: contextUser, Provider: provider, Now: baseTime },
      );
      await SplitTestEngine.Instance.RecordExposure(
        { AssignmentID: String(roiAssignments[i].ID), Channel: 'Email' },
        { ContextUser: contextUser, Provider: provider, Now: baseTime },
      );
    }
    const skippedBot = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: String(ctrlAssignments[5].ID), Channel: 'Email', IsMachineEvent: true },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );
    assert.equal(skippedBot.SkippedAsMachineEvent, true);
    assert.equal(skippedBot.ExposureCount, 0);

    // Direct RecordExposure on a holdout assignment during a Running test MUST skip with SkipReason: 'Holdout'
    const holdoutAssignments = emailAssignments.filter(
      (a) => String(a.SplitTestVariantID).toLowerCase() === emailPartition.VariantIDsByKey['holdout'].toLowerCase(),
    );
    assert.ok(holdoutAssignments.length > 0);
    const skippedHoldout = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: String(holdoutAssignments[0].ID), Channel: 'Email' },
      { ContextUser: contextUser, Provider: provider, Now: baseTime },
    );
    assert.equal(skippedHoldout.Recorded, false);
    assert.equal(skippedHoldout.SkipReason, 'Holdout');
    assert.equal(skippedHoldout.ExposureCount, 0);

    // 1 human conversion on control + 4 BOT conversions (IsMachineEvent = true) on control
    provider.InsertRow('MJ: Engagement Events', {
      SplitTestID: emailPartition.SplitTestID,
      SplitTestVariantID: emailPartition.VariantIDsByKey['control'],
      PrincipalEntityID: SPLIT_TESTS_WORLD.entities.People,
      PrincipalRecordID: String(ctrlAssignments[0].RecordID),
      EventType: 'Checkout Complete',
      Channel: 'Web',
      IsMachineEvent: false,
      Properties: JSON.stringify({ Amount: 250 }),
      OccurredAt: conversionTime,
    });
    for (let i = 1; i < 5; i++) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: emailPartition.SplitTestID,
        SplitTestVariantID: emailPartition.VariantIDsByKey['control'],
        PrincipalEntityID: SPLIT_TESTS_WORLD.entities.People,
        PrincipalRecordID: String(ctrlAssignments[i].RecordID),
        EventType: 'Checkout Complete',
        Channel: 'Web',
        IsMachineEvent: true,
        Properties: JSON.stringify({ Amount: 5000 }),
        OccurredAt: conversionTime,
      });
    }

    // 3 human conversions + 2 guardrail bounce events on roi-angle (2/5 = 0.40 > 0.25 -> KILL!)
    for (let i = 0; i < 3; i++) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: emailPartition.SplitTestID,
        SplitTestVariantID: emailPartition.VariantIDsByKey['roi-angle'],
        PrincipalEntityID: SPLIT_TESTS_WORLD.entities.People,
        PrincipalRecordID: String(roiAssignments[i].RecordID),
        EventType: 'Checkout Complete',
        Channel: 'Web',
        IsMachineEvent: false,
        Properties: JSON.stringify({ Amount: 300 }),
        OccurredAt: conversionTime,
      });
    }
    for (let i = 0; i < 2; i++) {
      provider.InsertRow('MJ: Engagement Events', {
        SplitTestID: emailPartition.SplitTestID,
        SplitTestVariantID: emailPartition.VariantIDsByKey['roi-angle'],
        PrincipalEntityID: SPLIT_TESTS_WORLD.entities.People,
        PrincipalRecordID: String(roiAssignments[i].RecordID),
        EventType: 'Custom',
        Channel: 'Web',
        IsMachineEvent: false,
        OccurredAt: conversionTime,
      });
    }

    // 5. Invoke Core Actions ("Split Tests: Compute Snapshots" and "Split Tests: Get Results")
    const computeAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Split Tests: Compute Snapshots');
    assert.ok(computeAction);
    const computeParams = new RunActionParams();
    computeParams.ContextUser = contextUser;
    computeParams.Provider = provider;
    computeParams.Params = [
      { Name: 'SplitTestID', Type: 'Input', Value: emailPartition.SplitTestID },
      { Name: 'Seed', Type: 'Input', Value: 77 },
    ];
    const computeRes = await computeAction.Run(computeParams);
    assert.equal(computeRes.Success, true);

    const computePayload = JSON.parse(computeRes.Message);
    assert.equal(computePayload.Killed, true);
    assert.equal(computePayload.Status, 'Killed');
    assert.ok(computePayload.KillReason.includes('High Bounce Guardrail'));
    assert.ok(computePayload.ExcludedMachineEventCount >= 4);

    const ctrlSnap = computePayload.Snapshots.find(
      (s) => s.VariantKey === 'control' && s.GoalName === 'Upgrade Conversion',
    );
    assert.equal(ctrlSnap.ExposedCount, 5);
    assert.equal(ctrlSnap.ConversionsCount, 1);
    assert.equal(ctrlSnap.ValueSum, 250);
    record('machine-event-exclusion-and-guardrail-kill-switch');

    // Verify lifecycle gating on the newly Killed test:
    // (a) inbound valid ?mj_stg= carryover token MUST be ignored in favour of control
    const postKillAssign = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: emailPartition.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '51000000-0000-0000-0000-000000000099' },
        CarryoverToken: stickyEmailAssign.CarryoverToken,
      },
      { ContextUser: contextUser, Provider: provider, Now: conversionTime },
    );
    assert.equal(postKillAssign.VariantKey, 'control');
    assert.equal(postKillAssign.SplitTestStatus, 'Killed');
    assert.equal(postKillAssign.LifecycleOverridden, true);
    assert.equal(postKillAssign.CarryoverTokenStatus, 'IgnoredLifecycle');

    // (b) pre-partitioned treatment subject MUST also serve control while keeping their persisted treatment row intact
    const prePartitionedAfterKill = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: emailPartition.SplitTestID,
        Subject: {
          SubjectKind: 'Principal',
          EntityID: SPLIT_TESTS_WORLD.entities.People,
          RecordID: roiPersonId,
        },
        RecordExposureImmediately: true,
      },
      { ContextUser: contextUser, Provider: provider, Now: conversionTime },
    );
    assert.equal(prePartitionedAfterKill.WasExisting, true);
    assert.equal(prePartitionedAfterKill.SplitTestStatus, 'Killed');
    assert.equal(prePartitionedAfterKill.LifecycleOverridden, true);
    assert.equal(prePartitionedAfterKill.VariantKey, 'control');
    assert.equal(prePartitionedAfterKill.PersistedVariantKey, 'roi-angle');

    // (b2) direct RecordExposure on Killed test MUST skip with LifecycleNotRunning and emit no engagement events
    const engagementEventsBeforePostKillExposure = provider.GetTableRows('MJ: Engagement Events').length;
    const postKillExposure = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: prePartitionedAfterKill.AssignmentID, Channel: 'Email' },
      { ContextUser: contextUser, Provider: provider, Now: conversionTime },
    );
    assert.equal(postKillExposure.Recorded, false);
    assert.equal(postKillExposure.SkipReason, 'LifecycleNotRunning');
    assert.equal(postKillExposure.SplitTestStatus, 'Killed');
    assert.equal(provider.GetTableRows('MJ: Engagement Events').length, engagementEventsBeforePostKillExposure);

    // (c) pre-partitioned holdout subject MUST remain suppressed in holdout after kill (never exposed to control)
    const holdoutListDetails = provider
      .GetTableRows('MJ: List Details')
      .filter((d) => String(d.ListID).toLowerCase() === emailPartition.HoldoutListID.toLowerCase());
    assert.ok(holdoutListDetails.length > 0);
    const holdoutEvalAfterKill = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      commsAdapter,
      {
        PrincipalEntityID: SPLIT_TESTS_WORLD.entities.People,
        PrincipalRecordID: String(holdoutListDetails[0].RecordID),
        OutboundLinks: ['https://meridian.test/upgrade'],
      },
      { SplitTestID: emailPartition.SplitTestID },
      { ContextUser: contextUser, Provider: provider, Now: conversionTime },
    );
    assert.equal(holdoutEvalAfterKill.Assignment.VariantKey, 'holdout');
    assert.equal(holdoutEvalAfterKill.Assignment.IsHoldout, true);
    assert.equal(holdoutEvalAfterKill.Assignment.LifecycleOverridden, false);
    assert.equal(holdoutEvalAfterKill.Applied.SuppressSend, true);
    record('post-kill-lifecycle-gates-carryover-to-control-and-preserves-holdout');

    const getResultsAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Split Tests: Get Results');
    assert.ok(getResultsAction);
    const resultsParams = new RunActionParams();
    resultsParams.ContextUser = contextUser;
    resultsParams.Provider = provider;
    resultsParams.Params = [{ Name: 'SplitTestID', Type: 'Input', Value: emailPartition.SplitTestID }];
    const resultsRes = await getResultsAction.Run(resultsParams);
    assert.equal(resultsRes.Success, true);
    const resultsDto = JSON.parse(resultsRes.Message);
    assert.equal(resultsDto.Status, 'Killed');
    assert.equal(resultsDto.HoldoutListID, emailPartition.HoldoutListID);
    const roiSummary = resultsDto.Goals[0].Variants.find((v) => v.VariantKey === 'roi-angle');
    assert.equal(roiSummary.PredictedScore, 0.64);
    record('core-actions-compute-snapshots-and-get-results');

    // 6. Verify remaining Core Actions ("Create And Partition" & "Assign Subject") + Guided Tours hook
    const createAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Split Tests: Create And Partition');
    assert.ok(createAction);
    const createParams = new RunActionParams();
    createParams.ContextUser = contextUser;
    createParams.Provider = provider;
    createParams.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Guided Tour Onboarding Test' },
      { Name: 'Slug', Type: 'Input', Value: 'guided-tour-onboarding-test' },
      { Name: 'TargetKind', Type: 'Input', Value: 'Tour' },
      {
        Name: 'Variants',
        Type: 'Input',
        Value: JSON.stringify([
          {
            VariantKey: 'control',
            Name: 'Default Tour',
            IsControl: true,
            TrafficWeight: 50,
            Configuration: { Payload: { TourID: 'tour-default', Steps: [{ StepKey: 's1', Title: 'Intro' }] } },
          },
          {
            VariantKey: 'interactive',
            Name: 'Interactive Tour',
            TrafficWeight: 50,
            Configuration: { Payload: { TourID: 'tour-interactive', Steps: [{ StepKey: 'i1', Title: 'Try It' }] } },
          },
        ]),
      },
    ];
    const tourCreateRes = await createAction.Run(createParams);
    assert.equal(tourCreateRes.Success, true);
    const tourTestId = JSON.parse(tourCreateRes.Message).SplitTestID;

    const assignAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Split Tests: Assign Subject');
    assert.ok(assignAction);
    const assignParams = new RunActionParams();
    assignParams.ContextUser = contextUser;
    assignParams.Provider = provider;
    assignParams.Params = [
      { Name: 'SplitTestID', Type: 'Input', Value: tourTestId },
      { Name: 'SubjectKind', Type: 'Input', Value: 'User' },
      { Name: 'RecordID', Type: 'Input', Value: ownerSpec.ID },
    ];
    const tourAssignRes = await assignAction.Run(assignParams);
    assert.equal(tourAssignRes.Success, true);
    const tourAssignment = JSON.parse(tourAssignRes.Message);
    const persistedTourAssignment = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((a) => String(a.ID).toLowerCase() === String(tourAssignment.AssignmentID).toLowerCase());
    assert.ok(persistedTourAssignment);
    assert.equal(persistedTourAssignment.EntityID, SPLIT_TESTS_WORLD.entities.Users);
    assert.equal(persistedTourAssignment.RecordID, ownerSpec.ID);

    const tourAdapter = new GuidedToursSurfaceAdapter();
    const appliedTour = tourAdapter.ApplyVariant({ DefaultTourID: 'tour-fallback', UserID: ownerSpec.ID }, tourAssignment);
    assert.ok(['tour-default', 'tour-interactive'].includes(appliedTour.TourID));
    record('core-actions-create-assign-and-guided-tours-hook');

    return {
      passed: true,
      assertionsPassed: assertions.length,
      assertions,
    };
  } finally {
    SplitTestEngine.Instance.RegisterPredictiveScorer(null);
    SetCarryoverTokenSecret(undefined);
  }
}
