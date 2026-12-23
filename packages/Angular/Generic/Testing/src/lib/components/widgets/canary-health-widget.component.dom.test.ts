import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponentFixture, text, query } from '@memberjunction/ng-test-utils';
import type {
  IMetadataProvider,
  IRemoteOperationProvider,
  RemoteOpInvokeOptions,
  RemoteOpResult,
} from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { CanaryHealthWidgetComponent } from './canary-health-widget.component';
import {
  CANARY_PREFS_SETTING_KEY,
  type CanaryPromoteRunEvent,
  type CanaryReportDTO,
} from '../../models/canary-stats';

function makeSampleReport(overrides?: Partial<CanaryReportDTO>): CanaryReportDTO {
  return {
    SplitTestID: '11111111-1111-4111-8111-111111111111',
    Name: 'Sage Prompt Canary',
    Slug: 'sage-prompt-canary',
    Status: 'Running',
    TargetType: 'Prompt',
    TargetID: '22222222-2222-4222-8222-222222222222',
    EligibilitySuiteRunID: '33333333-3333-4333-8333-333333333333',
    StickinessScope: 'User',
    SampleRatePct: 25,
    KillReason: null,
    StartedAt: '2026-12-20T00:00:00Z',
    EndedAt: null,
    ConfidenceThreshold: 0.95,
    MinSampleSizePerVariant: 100,
    DenominatorPolicy: 'Evaluated Only',
    ExcludedSharedConversationCount: 4,
    SRM: {
      ChiSquare: 8.42,
      DegreesOfFreedom: 1,
      PValue: 0.0037,
      AlertTriggered: true,
      Alpha: 0.01,
      TotalObserved: 200,
      ObservedCounts: [160, 40],
      ExpectedCounts: [180, 20],
    },
    WorkQueueLag: {
      PendingCount: 5,
      RunningCount: 2,
      ScoredCount: 150,
      FailedCount: 1,
      UnavailableCount: 0,
      ExcludedCount: 0,
    },
    Variants: [
      {
        VariantID: '44444444-4444-4444-8444-444444444444',
        VariantKey: 'control',
        Name: 'Control (A)',
        IsControl: true,
        IsHoldout: false,
        TrafficWeight: 90,
        AssignedCount: 160,
        ExposedCount: 155,
        EvaluatedDenominator: 120,
        FailedCount: 4,
        ErrorRatePct: 2.5,
        P50LatencyMS: 620,
        P95LatencyMS: 1400,
        MeanCostUSD: 0.012,
        CostPer1kUSD: 12,
      },
      {
        VariantID: '55555555-5555-4555-8555-555555555555',
        VariantKey: 'challenger',
        Name: 'Challenger (B)',
        IsControl: false,
        IsHoldout: false,
        TrafficWeight: 10,
        AssignedCount: 40,
        ExposedCount: 38,
        EvaluatedDenominator: 30,
        FailedCount: 1,
        ErrorRatePct: 2.5,
        P50LatencyMS: 510,
        P95LatencyMS: 1120,
        MeanCostUSD: 0.009,
        CostPer1kUSD: 9,
      },
    ],
    Goals: [
      {
        GoalID: '66666666-6666-4666-8666-666666666666',
        GoalName: 'Pass Rate',
        GoalRole: 'Primary',
        Direction: 'Maximize',
        IsAIManaged: true,
        EvaluatedStats: [
          {
            VariantID: '44444444-4444-4444-8444-444444444444',
            VariantKey: 'control',
            AssignedCount: 160,
            ExposedCount: 155,
            ConversionsCount: 96,
            ValueSum: 96,
            ConversionRate: 0.8,
            PosteriorAlpha: 97,
            PosteriorBeta: 25,
            BayesianProbBeatBest: 0.08,
            ExpectedLoss: 0.09,
            FrequentistPValue: null,
            CredibleIntervalLow: 0.72,
            CredibleIntervalHigh: 0.87,
            EvaluatedDenominator: 120,
          },
          {
            VariantID: '55555555-5555-4555-8555-555555555555',
            VariantKey: 'challenger',
            AssignedCount: 40,
            ExposedCount: 38,
            ConversionsCount: 27,
            ValueSum: 27,
            ConversionRate: 0.9,
            PosteriorAlpha: 28,
            PosteriorBeta: 4,
            BayesianProbBeatBest: 0.92,
            ExpectedLoss: 0.01,
            FrequentistPValue: 0.042,
            CredibleIntervalLow: 0.75,
            CredibleIntervalHigh: 0.97,
            EvaluatedDenominator: 30,
          },
        ],
        FullCohortStats: [
          {
            VariantID: '44444444-4444-4444-8444-444444444444',
            VariantKey: 'control',
            AssignedCount: 160,
            ExposedCount: 155,
            ConversionsCount: 96,
            ValueSum: 96,
            ConversionRate: 0.62,
            PosteriorAlpha: 97,
            PosteriorBeta: 60,
            BayesianProbBeatBest: 0.2,
            ExpectedLoss: 0.05,
            FrequentistPValue: null,
            CredibleIntervalLow: 0.54,
            CredibleIntervalHigh: 0.69,
          },
          {
            VariantID: '55555555-5555-4555-8555-555555555555',
            VariantKey: 'challenger',
            AssignedCount: 40,
            ExposedCount: 38,
            ConversionsCount: 27,
            ValueSum: 27,
            ConversionRate: 0.71,
            PosteriorAlpha: 28,
            PosteriorBeta: 12,
            BayesianProbBeatBest: 0.8,
            ExpectedLoss: 0.02,
            FrequentistPValue: 0.29,
            CredibleIntervalLow: 0.56,
            CredibleIntervalHigh: 0.84,
          },
        ],
      },
    ],
    LosingRuns: [
      {
        ObservationID: '77777777-7777-4777-8777-777777777777',
        AgentRunID: null,
        PromptRunID: '88888888-8888-4888-8888-888888888888',
        VariantID: '55555555-5555-4555-8555-555555555555',
        VariantKey: 'challenger',
        GoalID: '66666666-6666-4666-8666-666666666666',
        Score: 0.22,
        Passed: false,
        Status: 'Completed',
        ErrorCode: null,
        CompletedAt: '2026-12-21T12:00:00Z',
        Summary: 'Scored 0.22 (did not meet pass threshold)',
      },
    ],
    LatestSnapshotAt: '2026-12-21T12:05:00Z',
    ...overrides,
  };
}

type RouteOpHandler = (
  operationKey: string,
  input: unknown,
  options?: RemoteOpInvokeOptions,
) => Promise<RemoteOpResult<CanaryReportDTO>>;

function createMockRemoteProvider(handler: RouteOpHandler): {
  routeOperation: ReturnType<typeof vi.fn<RouteOpHandler>>;
  mockProvider: Pick<IRemoteOperationProvider, 'RouteOperation'>;
} {
  const routeOperation = vi.fn<RouteOpHandler>(handler);
  const mockProvider: Pick<IRemoteOperationProvider, 'RouteOperation'> = {
    RouteOperation: async <TInput = unknown, TOutput = unknown>(
      operationKey: string,
      input: TInput,
      options?: RemoteOpInvokeOptions,
    ): Promise<RemoteOpResult<TOutput>> => {
      const result = await routeOperation(operationKey, input, options);
      return result as RemoteOpResult<TOutput>;
    },
  };
  return { routeOperation, mockProvider };
}

describe('CanaryHealthWidgetComponent (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
  });

  it('renders mj-loading while Loading is true (Wave 2 PR-6)', () => {
    const fixture = renderComponentFixture(CanaryHealthWidgetComponent, {
      inputs: { Loading: true },
    });
    expect(query(fixture, 'mj-loading')).not.toBeNull();
  });

  it('renders SRM banner, WorkQueue lag, and persists denominator policy via UserInfoEngine', () => {
    const fixture = renderComponentFixture(CanaryHealthWidgetComponent, {
      inputs: { Report: makeSampleReport() },
    });
    expect(text(fixture, '.chw-title')).toBe('Sage Prompt Canary');
    expect(query(fixture, '.chw-srm-banner')).not.toBeNull();
    expect(fixture.componentInstance.PendingLag).toBe(7);

    const emitted: CanaryPromoteRunEvent[] = [];
    fixture.componentInstance.PromoteRun.subscribe((ev) => emitted.push(ev));
    fixture.componentInstance.SetDenominatorPolicy('Full Cohort');
    expect(UserInfoEngine.Instance.SetSettingDebounced).toHaveBeenCalledWith(
      CANARY_PREFS_SETTING_KEY,
      expect.stringContaining('Full Cohort'),
    );

    fixture.componentInstance.PromoteFirstLoss();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].Origin).toBe('CanaryLoss');
    expect(emitted[0].RunEntity).toBe('MJ: AI Prompt Runs');
  });

  it('loads report once from ngOnInit using bound ProviderToUse when SplitTestId is set', async () => {
    const sample = makeSampleReport();
    const { routeOperation, mockProvider } = createMockRemoteProvider(async () => ({
      Success: true,
      ResultCode: 'OK',
      Output: sample,
    }));
    const fixture = renderComponentFixture(CanaryHealthWidgetComponent, {
      inputs: {
        SplitTestId: sample.SplitTestID,
        Provider: mockProvider as unknown as IMetadataProvider,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(routeOperation).toHaveBeenCalledTimes(1);
    expect(routeOperation).toHaveBeenCalledWith(
      'Testing.GetCanaryReport',
      { SplitTestID: sample.SplitTestID, DenominatorPolicy: 'Evaluated Only' },
      { provider: mockProvider },
    );
    expect(text(fixture, '.chw-title')).toBe('Sage Prompt Canary');
  });

  it('clears stale report on SplitTestId change and discards out-of-order responses', async () => {
    const reportA = makeSampleReport({
      SplitTestID: '11111111-1111-4111-8111-11111111111a',
      Name: 'Canary A',
      Slug: 'canary-a',
    });
    const reportB = makeSampleReport({
      SplitTestID: '11111111-1111-4111-8111-11111111111b',
      Name: 'Canary B',
      Slug: 'canary-b',
    });
    let resolveA!: (value: RemoteOpResult<CanaryReportDTO>) => void;
    let resolveB!: (value: RemoteOpResult<CanaryReportDTO>) => void;
    const { routeOperation, mockProvider } = createMockRemoteProvider((_op, input) => {
      const splitTestId =
        typeof input === 'object' && input !== null && 'SplitTestID' in input
          ? input.SplitTestID
          : undefined;
      if (splitTestId === reportA.SplitTestID) {
        return new Promise<RemoteOpResult<CanaryReportDTO>>((resolve) => {
          resolveA = resolve;
        });
      }
      return new Promise<RemoteOpResult<CanaryReportDTO>>((resolve) => {
        resolveB = resolve;
      });
    });
    const fixture = renderComponentFixture(CanaryHealthWidgetComponent, {
      inputs: {
        SplitTestId: reportA.SplitTestID,
        Provider: mockProvider as unknown as IMetadataProvider,
      },
    });
    expect(routeOperation).toHaveBeenCalledTimes(1);

    // Switch to B while A is still in flight
    fixture.componentInstance.SplitTestId = reportB.SplitTestID;
    fixture.detectChanges();
    expect(fixture.componentInstance.Report).toBeNull();
    expect(routeOperation).toHaveBeenCalledTimes(2);

    // Resolve B first, then stale A arrives later
    resolveB({ Success: true, ResultCode: 'OK', Output: reportB });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.componentInstance.Report?.SplitTestID).toBe(reportB.SplitTestID);
    expect(text(fixture, '.chw-title')).toBe('Canary B');

    resolveA({ Success: true, ResultCode: 'OK', Output: reportA });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.componentInstance.Report?.SplitTestID).toBe(reportB.SplitTestID);
    expect(text(fixture, '.chw-title')).toBe('Canary B');
  });

  it('renders Activate button for Draft canaries and emits Activate control action (PR-4)', () => {
    const draft = makeSampleReport({ Status: 'Draft' });
    const fixture = renderComponentFixture(CanaryHealthWidgetComponent, {
      inputs: { Report: draft },
    });
    const activateBtn = query(fixture, '[data-testid="canary-activate-btn"]') as HTMLButtonElement | null;
    expect(activateBtn).not.toBeNull();
    expect(query(fixture, '[data-testid="canary-pause-btn"]')).toBeNull();

    const actions: Array<{ SplitTestID: string; Action: string }> = [];
    fixture.componentInstance.KillSwitchRequested.subscribe((ev) => actions.push(ev));
    activateBtn!.click();
    expect(actions).toEqual([{ SplitTestID: draft.SplitTestID, Action: 'Activate' }]);
  });
});
