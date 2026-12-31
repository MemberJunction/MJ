import { afterEach, describe, expect, it } from 'vitest';

import { BaseAction } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import { ServerOperationScopeManager } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';

import {
  AI_CANARY_CONTROL_OPS,
  AI_CANARY_SNAPSHOT_OPS,
  AssertCanComputeSplitTestSnapshots,
  AssertCanCreateSplitTestConfiguration,
  LoadSplitTestActions,
  SplitTestEngine,
} from '../index';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
} from './testProviderHelper';

describe('SplitTests AI-canary write guards (P1-02)', () => {
  afterEach(() => {
    SplitTestEngine.Instance.RegisterPredictiveScorer(null);
  });

  it('allows ordinary non-AI split tests through CreateAndPartition and ComputeSnapshots', async () => {
    LoadSplitTestActions();
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    const created = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Ordinary Hero Test',
        Slug: 'ordinary-hero-test',
        TargetKind: 'Page',
        Status: 'Running',
        Variants: [
          { VariantKey: 'a', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Treatment', TrafficWeight: 50 },
        ],
        Goals: [{ Name: 'Click CTA', GoalRole: 'Primary', GoalKind: 'Manual' }],
      },
      { Provider: provider, ContextUser: contextUser },
    );

    expect(created.SplitTestID).toBeTruthy();

    const computed = await SplitTestEngine.Instance.ComputeSnapshots(
      { SplitTestID: created.SplitTestID },
      { Provider: provider, ContextUser: contextUser },
    );
    expect(computed.Snapshots.length).toBeGreaterThan(0);
  });

  it('rejects AI-canary creation via SplitTestEngine and CreateAndPartitionSplitTestAction outside authorized scope', async () => {
    LoadSplitTestActions();
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();

    const aiConfig = {
      aiExperiment: {
        targetType: 'Prompt' as const,
        targetId: '00000000-0000-4000-8000-000000000001',
        eligibilitySuiteRunId: '00000000-0000-4000-8000-000000000002',
        sampleRatePct: 10,
        stickinessScope: 'User' as const,
        excludeSharedConversations: true,
        authoritativeKillCheck: true as const,
      },
    };

    await expect(
      SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: 'Unauthorized AI Canary',
          Slug: 'unauthorized-ai-canary',
          TargetKind: 'Prompt',
          Configuration: aiConfig,
          Variants: [
            { VariantKey: 'a', Name: 'Control', IsControl: true, TrafficWeight: 50 },
            { VariantKey: 'b', Name: 'Challenger', TrafficWeight: 50 },
          ],
        },
        { Provider: provider, ContextUser: contextUser },
      ),
    ).rejects.toThrow(/Testing\.CreateCanaryDraft/);

    const createAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
      BaseAction,
      'Split Tests: Create And Partition',
    )!;
    const params = new RunActionParams();
    params.ContextUser = contextUser;
    params.Provider = provider;
    params.Params = [
      { Name: 'Name', Type: 'Input', Value: 'Unauthorized AI Action' },
      { Name: 'Slug', Type: 'Input', Value: 'unauthorized-ai-action' },
      { Name: 'TargetKind', Type: 'Input', Value: 'Prompt' },
      { Name: 'Configuration', Type: 'Input', Value: JSON.stringify(aiConfig) },
      {
        Name: 'Variants',
        Type: 'Input',
        Value: JSON.stringify([
          { VariantKey: 'a', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'b', Name: 'Challenger', TrafficWeight: 50 },
        ]),
      },
    ];
    const res = await createAction.Run(params);
    expect(res.Success).toBe(false);
    expect(res.Message).toMatch(/Testing\.CreateCanaryDraft/);
  });

  it('rejects aiOverride variants and AI-managed goals outside authorized scope', () => {
    const contextUser = CreateTestContextUser();

    expect(() =>
      AssertCanCreateSplitTestConfiguration(
        {
          Variants: [{ Configuration: { aiOverride: { modelId: 'model-x' } } }],
        },
        contextUser,
      ),
    ).toThrow(/aiOverride/);

    expect(() =>
      AssertCanCreateSplitTestConfiguration(
        {
          Goals: [{ Configuration: { managedBy: 'AIExperimentScoring' } }],
        },
        contextUser,
      ),
    ).toThrow(/managedBy/);

    expect(() =>
      AssertCanCreateSplitTestConfiguration(
        {
          Goals: [{ Configuration: { Custom: { ManagedBy: 'AIExperimentScoring' } } }],
        },
        contextUser,
      ),
    ).toThrow(/managedBy/);

    expect(() =>
      AssertCanCreateSplitTestConfiguration(
        {
          Goals: [{ Configuration: { oracleScoring: { oracleType: 'Rubric', direction: 'HigherIsBetter' } } }],
        },
        contextUser,
      ),
    ).toThrow(/oracleScoring/);
  });

  it('rejects ComputeSnapshots and external ManualGoalMetrics on AI-managed goals outside authorized scope', () => {
    const contextUser = CreateTestContextUser();
    const goalId = '11111111-1111-4111-8111-111111111111';
    const managedGoals = [
      { ID: goalId, Name: 'AI Rubric Score', Configuration: JSON.stringify({ managedBy: 'AIExperimentScoring' }) },
    ];

    expect(() =>
      AssertCanComputeSplitTestSnapshots(null, managedGoals, undefined, contextUser),
    ).toThrow(/AI-managed goal/);

    expect(() =>
      AssertCanComputeSplitTestSnapshots(
        null,
        managedGoals,
        { [goalId]: { ConversionsCount: 1 } },
        contextUser,
      ),
    ).toThrow(/AI-managed goal/);
  });

  it('rejects ManualGoalMetrics for AI-managed goals even inside snapshot scope (both composite key formats)', async () => {
    const contextUser = CreateTestContextUser();
    const goalId = '22222222-2222-4222-8222-222222222222';
    const variantId = '33333333-3333-4333-8333-333333333333';
    const variants = [{ ID: variantId, VariantKey: 'treatment' }];
    const managedGoals = [
      { ID: goalId, Name: 'AI Rubric: Score', Configuration: JSON.stringify({ managedBy: 'AIExperimentScoring' }) },
    ];

    await ServerOperationScopeManager.Instance.RunWithAuthority(
      {
        operationKey: AI_CANARY_SNAPSHOT_OPS[1],
        source: 'RemoteOperation',
        allowedEntities: ['MJ: Split Test Snapshots'],
      },
      async () => {
        // Composite format 1: `${variant.ID}:${goal.ID}`
        expect(() =>
          AssertCanComputeSplitTestSnapshots(
            null,
            managedGoals,
            { [`${variantId}:${goalId}`]: { ConversionsCount: 99 } },
            contextUser,
            variants,
          ),
        ).toThrow(/External ManualGoalMetrics/);

        // Composite format 2: `${variant.VariantKey}:${goal.Name}` (including colon inside goal.Name)
        expect(() =>
          AssertCanComputeSplitTestSnapshots(
            null,
            managedGoals,
            { ['treatment:AI Rubric: Score']: { ConversionsCount: 99 } },
            contextUser,
            variants,
          ),
        ).toThrow(/External ManualGoalMetrics/);

        // Bare goal ID still rejected defensively
        expect(() =>
          AssertCanComputeSplitTestSnapshots(
            null,
            managedGoals,
            { [goalId]: { ConversionsCount: 99 } },
            contextUser,
            variants,
          ),
        ).toThrow(/External ManualGoalMetrics/);

        // Ordinary goal whose name shares a suffix with a managed goal is NOT falsely rejected when variants are supplied
        expect(() =>
          AssertCanComputeSplitTestSnapshots(
            null,
            [
              { ID: goalId, Name: 'Rubric:Score', Configuration: JSON.stringify({ managedBy: 'AIExperimentScoring' }) },
              { ID: '44444444-4444-4444-8444-444444444444', Name: 'Store:Rubric:Score', Configuration: JSON.stringify({}) },
            ],
            { ['treatment:Store:Rubric:Score']: { ConversionsCount: 5 } },
            contextUser,
            variants,
          ),
        ).not.toThrow();
      },
    );

    await ServerOperationScopeManager.Instance.RunWithAuthority(
      {
        operationKey: AI_CANARY_CONTROL_OPS[0],
        source: 'RemoteOperation',
        allowedEntities: ['MJ: Split Tests'],
      },
      async () => {
        expect(() =>
          AssertCanCreateSplitTestConfiguration(
            {
              Configuration: {
                aiExperiment: {
                  targetType: 'Agent',
                  targetId: '00000000-0000-4000-8000-000000000001',
                  eligibilitySuiteRunId: '00000000-0000-4000-8000-000000000002',
                  sampleRatePct: 5,
                  stickinessScope: 'User',
                  excludeSharedConversations: true,
                  authoritativeKillCheck: true,
                },
              },
            },
            contextUser,
          ),
        ).not.toThrow();
      },
    );
  });
});
