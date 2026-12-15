import { afterEach, describe, expect, it } from 'vitest';

import { BaseAction } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import { MJGlobal } from '@memberjunction/global';
import { GuidedToursSurfaceAdapter } from '@memberjunction/split-tests-client';

import {
  AssignSplitTestSubjectAction,
  ComputeSplitTestSnapshotsAction,
  CreateAndPartitionSplitTestAction,
  GenerateCarryoverToken,
  GetSplitTestResultsAction,
  LoadSplitTestActions,
  SetCarryoverTokenSecret,
  SplitTestEngine,
} from '../index';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
  TEST_ENTITY_IDS,
} from './testProviderHelper';

describe('Split Tests: Core Actions, Predictive Studio & Guided Tours hooks', () => {
  afterEach(() => {
    SplitTestEngine.Instance.RegisterPredictiveScorer(null);
    SetCarryoverTokenSecret(undefined);
  });

  it('registers all 4 Split Tests Core Actions via @RegisterClass(BaseAction, ...)', () => {
    LoadSplitTestActions();
    const factory = MJGlobal.Instance.ClassFactory;

    const createInst = factory.CreateInstance<BaseAction>(BaseAction, 'Split Tests: Create And Partition');
    const assignInst = factory.CreateInstance<BaseAction>(BaseAction, 'Split Tests: Assign Subject');
    const computeInst = factory.CreateInstance<BaseAction>(BaseAction, 'Split Tests: Compute Snapshots');
    const resultsInst = factory.CreateInstance<BaseAction>(BaseAction, 'Split Tests: Get Results');

    expect(createInst).toBeInstanceOf(CreateAndPartitionSplitTestAction);
    expect(assignInst).toBeInstanceOf(AssignSplitTestSubjectAction);
    expect(computeInst).toBeInstanceOf(ComputeSplitTestSnapshotsAction);
    expect(resultsInst).toBeInstanceOf(GetSplitTestResultsAction);
  });

  it('executes all 4 Core Actions end-to-end with Predictive Studio PredictedScore hook', async () => {
    LoadSplitTestActions();
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    // Register Predictive Studio scorer hook supplying PredictedScore + prior strength
    SplitTestEngine.Instance.RegisterPredictiveScorer({
      async ScoreVariant(input) {
        return {
          PredictedScore: input.VariantKey === 'concise-tour' ? 0.72 : 0.45,
          PriorStrength: 20,
        };
      },
    });

    const createAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Create And Partition',
    )!;
    const createParams = new RunActionParams();
    createParams.ContextUser = contextUser;
    createParams.Provider = provider;
    createParams.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Onboarding Guided Tour Test' },
      { Name: 'Slug', Type: 'Input', Value: 'onboarding-guided-tour-test' },
      { Name: 'TargetKind', Type: 'Input', Value: 'Tour' },
      { Name: 'MinSampleSizePerVariant', Type: 'Input', Value: 1 },
      { Name: 'Configuration', Type: 'Input', Value: JSON.stringify({ PredictiveModelID: 'ml-model-onboarding-v1' }) },
      {
        Name: 'Variants',
        Type: 'Input',
        Value: JSON.stringify([
          {
            VariantKey: 'control',
            Name: 'Standard Tour',
            IsControl: true,
            TrafficWeight: 50,
            Configuration: { Payload: { TourID: 'tour-standard', Steps: [{ StepKey: 's1', Title: 'Welcome' }] } },
          },
          {
            VariantKey: 'concise-tour',
            Name: 'Concise Tour',
            TrafficWeight: 50,
            Configuration: { Payload: { TourID: 'tour-concise', Steps: [{ StepKey: 'quick', Title: 'Quickstart' }] } },
          },
        ]),
      },
      {
        Name: 'Goals',
        Type: 'Input',
        Value: JSON.stringify([
          {
            Name: 'Tour Completion',
            GoalRole: 'Primary',
            GoalKind: 'Engagement Event',
            Direction: 'Maximize',
            Configuration: { EventType: 'Tour Complete', Channel: 'Product' },
          },
        ]),
      },
    ];

    const createRes = await createAction.Run(createParams);
    expect(createRes.Success).toBe(true);
    const splitTestId = createParams.Params.find((p) => p.Name === 'SplitTestID' && p.Type === 'Output')?.Value as string;
    expect(splitTestId).toBeTruthy();

    // Verify Predictive Studio PredictedScore & derived Beta priors persisted on variants
    const variantRows = provider
      .GetTableRows('MJ: Split Test Variants')
      .filter((v) => v['SplitTestID'] === splitTestId);
    const conciseRow = variantRows.find((v) => v['VariantKey'] === 'concise-tour');
    expect(conciseRow?.['PredictedScore']).toBe(0.72);
    expect(Number(conciseRow?.['AlphaPrior'])).toBeCloseTo(1 + 0.72 * 20, 3);
    expect(Number(conciseRow?.['BetaPrior'])).toBeCloseTo(1 + 0.28 * 20, 3);

    // Invoke Guided Tours surface adapter hook through SplitTestEngine.EvaluateWithSurfaceAdapter
    const tourAdapter = new GuidedToursSurfaceAdapter();
    const tourEval = await SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(
      tourAdapter,
      { DefaultTourID: 'tour-fallback', UserID: 'user-tour-1' },
      { SplitTestID: splitTestId, RecordExposureImmediately: true },
      { ContextUser: contextUser, Provider: provider },
    );
    expect(['tour-standard', 'tour-concise']).toContain(tourEval.Applied.TourID);
    expect(tourEval.Applied.SuppressTour).toBe(false);

    // Emit canonical Tour Complete engagement event built by GuidedToursSurfaceAdapter
    const tourEventPayload = tourAdapter.BuildTourEngagementEvent(
      {
        AssignmentID: tourEval.Assignment.AssignmentID,
        SplitTestID: tourEval.Assignment.SplitTestID,
        VariantID: tourEval.Assignment.VariantID,
        VariantKey: tourEval.Assignment.VariantKey,
        VariantName: tourEval.Assignment.VariantName,
        IsControl: tourEval.Assignment.IsControl,
        IsHoldout: tourEval.Assignment.IsHoldout,
        SubjectKey: tourEval.Assignment.SubjectKey,
        AssignmentSource: tourEval.Assignment.AssignmentSource,
      },
      'Tour Complete',
      tourEval.Applied.TourID,
    );
    provider.InsertRow('MJ: Engagement Events', {
      ...tourEventPayload,
      PrincipalEntityID: TEST_ENTITY_IDS.Users,
      PrincipalRecordID: 'user-tour-1',
      IsMachineEvent: false,
      Properties: JSON.stringify(tourEventPayload.Properties),
      OccurredAt: new Date(),
    });

    // Assign another subject via Core Action: "Split Tests: Assign Subject"
    const assignAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Assign Subject',
    )!;
    const assignParams = new RunActionParams();
    assignParams.ContextUser = contextUser;
    assignParams.Provider = provider;
    assignParams.Params = [
      { Name: 'SplitTestID', Type: 'Input', Value: splitTestId },
      { Name: 'SubjectKind', Type: 'Input', Value: 'User' },
      { Name: 'RecordID', Type: 'Input', Value: 'user-tour-2' },
      { Name: 'RecordExposureImmediately', Type: 'Input', Value: true },
      { Name: 'ExposureChannel', Type: 'Input', Value: 'Product' },
    ];
    const assignRes = await assignAction.Run(assignParams);
    expect(assignRes.Success).toBe(true);
    expect(assignParams.Params.find((p) => p.Name === 'AssignmentID' && p.Type === 'Output')?.Value).toBeTruthy();

    // Compute snapshots via Core Action: "Split Tests: Compute Snapshots"
    const computeAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Compute Snapshots',
    )!;
    const computeParams = new RunActionParams();
    computeParams.ContextUser = contextUser;
    computeParams.Provider = provider;
    computeParams.Params = [
      { Name: 'SplitTestID', Type: 'Input', Value: splitTestId },
      { Name: 'Seed', Type: 'Input', Value: 99 },
    ];
    const computeRes = await computeAction.Run(computeParams);
    expect(computeRes.Success).toBe(true);
    expect(computeParams.Params.find((p) => p.Name === 'Status' && p.Type === 'Output')?.Value).toBe('Running');

    // Get results via Core Action: "Split Tests: Get Results"
    const getResultsAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Get Results',
    )!;
    const resultsParams = new RunActionParams();
    resultsParams.ContextUser = contextUser;
    resultsParams.Provider = provider;
    resultsParams.Params = [{ Name: 'SplitTestID', Type: 'Input', Value: splitTestId }];
    const getResultsRes = await getResultsAction.Run(resultsParams);
    expect(getResultsRes.Success).toBe(true);

    const parsedResults = JSON.parse(getResultsRes.Message ?? '{}') as {
      SplitTestID: string;
      Goals: Array<{ Variants: Array<{ PredictedScore: number | null; VariantKey: string; ConversionsCount: number }> }>;
    };
    expect(parsedResults.SplitTestID).toBe(splitTestId);
    const conciseSummary = parsedResults.Goals[0].Variants.find((v) => v.VariantKey === 'concise-tour');
    expect(conciseSummary?.PredictedScore).toBe(0.72);
    const tourVariantSummary = parsedResults.Goals[0].Variants.find((v) => v.VariantKey === tourEval.Assignment.VariantKey);
    expect(tourVariantSummary?.ConversionsCount).toBe(1);
  });

  it('returns MISSING_PARAMETER when required action parameters are omitted and INVALID_PARAMETER on bad value-list inputs', async () => {
    LoadSplitTestActions();
    const createAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Create And Partition',
    )!;
    const missingParams = new RunActionParams();
    missingParams.ContextUser = CreateTestContextUser();
    missingParams.Params = [];
    const missingRes = await createAction.Run(missingParams);
    expect(missingRes.Success).toBe(false);
    expect(missingRes.ResultCode).toBe('MISSING_PARAMETER');

    const badTargetParams = new RunActionParams();
    badTargetParams.ContextUser = CreateTestContextUser();
    badTargetParams.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Invalid Target Test' },
      { Name: 'Slug', Type: 'Input', Value: 'invalid-target-test' },
      { Name: 'TargetKind', Type: 'Input', Value: 'NotARealSurface' },
      { Name: 'Variants', Type: 'Input', Value: JSON.stringify([{ VariantKey: 'control', Name: 'Control' }]) },
    ];
    const badTargetRes = await createAction.Run(badTargetParams);
    expect(badTargetRes.Success).toBe(false);
    expect(badTargetRes.ResultCode).toBe('INVALID_PARAMETER');

    const assignAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Assign Subject',
    )!;
    const badSubjectParams = new RunActionParams();
    badSubjectParams.ContextUser = CreateTestContextUser();
    badSubjectParams.Params = [
      { Name: 'Slug', Type: 'Input', Value: 'some-test' },
      { Name: 'SubjectKind', Type: 'Input', Value: 'BogusKind' },
    ];
    const badSubjectRes = await assignAction.Run(badSubjectParams);
    expect(badSubjectRes.Success).toBe(false);
    expect(badSubjectRes.ResultCode).toBe('INVALID_PARAMETER');
  });

  it('rejects a carryover token signed with a caller-supplied CarryoverSecret param', async () => {
    LoadSplitTestActions();
    SetCarryoverTokenSecret('server-secret');
    const groupId = '77777777-0000-0000-0000-000000000071';
    const provider = CreateInMemorySplitTestProvider();
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Security Test Group',
      CohesionKey: 'grp',
      Status: 'Active',
    });
    const user = CreateTestContextUser();
    const t = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'F',
        Slug: 'f',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'C', IsControl: true, TrafficWeight: 100 },
          { VariantKey: 'vip', Name: 'V', TrafficWeight: 0 },
        ],
      },
      { ContextUser: user, Provider: provider },
    );
    const forged = GenerateCarryoverToken('grp', 'vip', { Secret: 'attacker' });
    const action = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, 'Split Tests: Assign Subject')!;
    const p = new RunActionParams();
    p.ContextUser = user;
    p.Provider = provider;
    p.Params = [
      { Name: 'SplitTestID', Type: 'Input', Value: t.SplitTestID },
      { Name: 'SubjectKind', Type: 'Input', Value: 'Visitor' },
      { Name: 'VisitorID', Type: 'Input', Value: '52000003-0000-0000-0000-000000000001' },
      { Name: 'CarryoverToken', Type: 'Input', Value: forged },
      { Name: 'CarryoverSecret', Type: 'Input', Value: 'attacker' },
    ];
    const res = await action.Run(p);
    expect(res.Success).toBe(true);
    const out = JSON.parse(res.Message ?? '{}') as {
      CarryoverTokenStatus: string;
      VariantKey: string;
    };
    expect(out.CarryoverTokenStatus).toBe('InvalidSignature');
    expect(out.VariantKey).toBe('control');
  });

  it('validates parsed JSON shapes for Variants, Goals, AudienceSource, Subject, and ManualGoalMetrics before invoking the engine', async () => {
    LoadSplitTestActions();
    const user = CreateTestContextUser();
    const createAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Create And Partition',
    )!;

    // Malformed JSON in Variants -> INVALID_PARAMETER
    const malformedParams = new RunActionParams();
    malformedParams.ContextUser = user;
    malformedParams.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Bad JSON' },
      { Name: 'Slug', Type: 'Input', Value: 'bad-json' },
      { Name: 'TargetKind', Type: 'Input', Value: 'Page' },
      { Name: 'Variants', Type: 'Input', Value: '{not-valid-json' },
    ];
    const malformedRes = await createAction.Run(malformedParams);
    expect(malformedRes.Success).toBe(false);
    expect(malformedRes.ResultCode).toBe('INVALID_PARAMETER');

    // Wrong shape for Goals (invalid GoalKind) -> INVALID_PARAMETER
    const badGoalsParams = new RunActionParams();
    badGoalsParams.ContextUser = user;
    badGoalsParams.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Bad Goal' },
      { Name: 'Slug', Type: 'Input', Value: 'bad-goal' },
      { Name: 'TargetKind', Type: 'Input', Value: 'Page' },
      { Name: 'Variants', Type: 'Input', Value: JSON.stringify([{ VariantKey: 'control', Name: 'Control' }]) },
      { Name: 'Goals', Type: 'Input', Value: JSON.stringify([{ Name: 'G1', GoalKind: 'NotAGoalKind' }]) },
    ];
    const badGoalsRes = await createAction.Run(badGoalsParams);
    expect(badGoalsRes.Success).toBe(false);
    expect(badGoalsRes.ResultCode).toBe('INVALID_PARAMETER');

    // Wrong shape for AudienceSource (missing EntityName) -> INVALID_PARAMETER
    const badAudienceParams = new RunActionParams();
    badAudienceParams.ContextUser = user;
    badAudienceParams.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Bad Audience' },
      { Name: 'Slug', Type: 'Input', Value: 'bad-audience' },
      { Name: 'TargetKind', Type: 'Input', Value: 'Page' },
      { Name: 'Variants', Type: 'Input', Value: JSON.stringify([{ VariantKey: 'control', Name: 'Control' }]) },
      { Name: 'AudienceSource', Type: 'Input', Value: JSON.stringify({ Kind: 'list' }) },
    ];
    const badAudienceRes = await createAction.Run(badAudienceParams);
    expect(badAudienceRes.Success).toBe(false);
    expect(badAudienceRes.ResultCode).toBe('INVALID_PARAMETER');

    // Wrong shape for Subject JSON (Visitor missing VisitorID) -> INVALID_PARAMETER
    const assignAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Assign Subject',
    )!;
    const badSubjectJson = new RunActionParams();
    badSubjectJson.ContextUser = user;
    badSubjectJson.Params = [
      { Name: 'Slug', Type: 'Input', Value: 'some-test' },
      { Name: 'Subject', Type: 'Input', Value: JSON.stringify({ SubjectKind: 'Visitor' }) },
    ];
    const badSubjectJsonRes = await assignAction.Run(badSubjectJson);
    expect(badSubjectJsonRes.Success).toBe(false);
    expect(badSubjectJsonRes.ResultCode).toBe('INVALID_PARAMETER');

    // Wrong shape for ManualGoalMetrics (negative ConversionsCount) -> INVALID_PARAMETER
    const computeAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Compute Snapshots',
    )!;
    const badMetricsParams = new RunActionParams();
    badMetricsParams.ContextUser = user;
    badMetricsParams.Params = [
      { Name: 'Slug', Type: 'Input', Value: 'some-test' },
      { Name: 'ManualGoalMetrics', Type: 'Input', Value: JSON.stringify({ 'control:g': { ConversionsCount: -5 } }) },
    ];
    const badMetricsRes = await computeAction.Run(badMetricsParams);
    expect(badMetricsRes.Success).toBe(false);
    expect(badMetricsRes.ResultCode).toBe('INVALID_PARAMETER');
  });

  it('returns INVALID_PARAMETER for unparseable or wrong-type numeric and boolean action parameters', async () => {
    LoadSplitTestActions();
    const user = CreateTestContextUser();
    const provider = CreateInMemorySplitTestProvider();

    const createAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Create And Partition',
    )!;

    // Test every numeric parameter on Create And Partition with unparseable string and wrong-type boolean inputs
    const numericParams = [
      'HoldoutPct',
      'HoldoutCount',
      'AttributionWindowHours',
      'MinSampleSizePerVariant',
      'ConfidenceThreshold',
      'Seed',
    ];
    for (const paramName of numericParams) {
      for (const badValue of ['not-a-number', true, Number.NaN, { nested: 1 }]) {
        const p = new RunActionParams();
        p.ContextUser = user;
        p.Provider = provider;
        p.Params = [
          { Name: 'Name', Type: 'Input', Value: `Bad ${paramName}` },
          { Name: 'Slug', Type: 'Input', Value: `bad-${paramName.toLowerCase()}` },
          { Name: 'TargetKind', Type: 'Input', Value: 'Page' },
          { Name: 'Variants', Type: 'Input', Value: JSON.stringify([{ VariantKey: 'control', Name: 'Control' }]) },
          { Name: paramName, Type: 'Input', Value: badValue },
        ];
        const res = await createAction.Run(p);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INVALID_PARAMETER');
        expect(res.Message).toContain(paramName);
      }
    }

    // Test Seed on Compute Snapshots
    const computeAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Compute Snapshots',
    )!;
    const badComputeSeed = new RunActionParams();
    badComputeSeed.ContextUser = user;
    badComputeSeed.Provider = provider;
    badComputeSeed.Params = [
      { Name: 'Slug', Type: 'Input', Value: 'some-test' },
      { Name: 'Seed', Type: 'Input', Value: 'abc' },
    ];
    const badComputeSeedRes = await computeAction.Run(badComputeSeed);
    expect(badComputeSeedRes.Success).toBe(false);
    expect(badComputeSeedRes.ResultCode).toBe('INVALID_PARAMETER');

    // Test boolean parameters on Assign Subject
    const assignAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Assign Subject',
    )!;
    for (const boolParam of ['ThrowOnInvalidCarryoverToken', 'RecordExposureImmediately', 'IsMachineEvent']) {
      for (const badValue of ['maybe', 42, { flag: true }]) {
        const p = new RunActionParams();
        p.ContextUser = user;
        p.Provider = provider;
        p.Params = [
          { Name: 'Slug', Type: 'Input', Value: 'some-test' },
          { Name: 'SubjectKind', Type: 'Input', Value: 'Visitor' },
          { Name: 'VisitorID', Type: 'Input', Value: '54000001-0000-0000-0000-000000000001' },
          { Name: boolParam, Type: 'Input', Value: badValue },
        ];
        const res = await assignAction.Run(p);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INVALID_PARAMETER');
        expect(res.Message).toContain(boolParam);
      }
    }

    // Test boolean parameters + Seed on Get Results
    const resultsAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Get Results',
    )!;
    for (const boolParam of ['RecomputeIfMissing', 'ForceRecompute']) {
      const p = new RunActionParams();
      p.ContextUser = user;
      p.Provider = provider;
      p.Params = [
        { Name: 'Slug', Type: 'Input', Value: 'some-test' },
        { Name: boolParam, Type: 'Input', Value: 'not-a-bool' },
      ];
      const res = await resultsAction.Run(p);
      expect(res.Success).toBe(false);
      expect(res.ResultCode).toBe('INVALID_PARAMETER');
      expect(res.Message).toContain(boolParam);
    }

    const badResultsSeed = new RunActionParams();
    badResultsSeed.ContextUser = user;
    badResultsSeed.Provider = provider;
    badResultsSeed.Params = [
      { Name: 'Slug', Type: 'Input', Value: 'some-test' },
      { Name: 'Seed', Type: 'Input', Value: false },
    ];
    const badResultsSeedRes = await resultsAction.Run(badResultsSeed);
    expect(badResultsSeedRes.Success).toBe(false);
    expect(badResultsSeedRes.ResultCode).toBe('INVALID_PARAMETER');
  });

  it('rejects fractional or non-finite ManualGoalMetrics.ConversionsCount and non-finite ValueSum in both Compute Snapshots action and SplitTestEngine.ComputeSnapshots', async () => {
    LoadSplitTestActions();
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Fractional Manual Metric Test',
        Slug: 'fractional-manual-metric-test',
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'B', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'Offline', GoalRole: 'Primary', GoalKind: 'Manual' }],
      },
      { ContextUser: contextUser, Provider: provider },
    );

    const computeAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Compute Snapshots',
    )!;
    const params = new RunActionParams();
    params.ContextUser = contextUser;
    params.Provider = provider;
    params.Params = [
      { Name: 'SplitTestID', Type: 'Input', Value: created.SplitTestID },
      { Name: 'ManualGoalMetrics', Type: 'Input', Value: JSON.stringify({ 'control:Offline': { ConversionsCount: 2.5 } }) },
    ];
    const res = await computeAction.Run(params);
    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('INVALID_PARAMETER');
    expect(res.Message).toContain('ConversionsCount');

    for (const invalidCount of [2.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        SplitTestEngine.Instance.ComputeSnapshots(
          { SplitTestID: created.SplitTestID, ManualGoalMetrics: { 'control:Offline': { ConversionsCount: invalidCount } } },
          { ContextUser: contextUser, Provider: provider },
        ),
      ).rejects.toThrow(/ConversionsCount/);
    }

    await expect(
      SplitTestEngine.Instance.ComputeSnapshots(
        {
          SplitTestID: created.SplitTestID,
          ManualGoalMetrics: { 'control:Offline': { ConversionsCount: 2, ValueSum: Number.NaN } },
        },
        { ContextUser: contextUser, Provider: provider },
      ),
    ).rejects.toThrow(/ValueSum/);

    // Verify no partial snapshot rows were persisted on failed validation
    expect(provider.GetTableRows('MJ: Split Test Snapshots')).toHaveLength(0);
  });
});
