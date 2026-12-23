import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponentFixture, text, query } from '@memberjunction/ng-test-utils';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { AICanaryPanelComponent } from './ai-canary-panel.component';
import {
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

describe('AICanaryPanelComponent (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
  });

  it('renders mj-loading while Loading is true (Wave 2 PR-6)', () => {
    const fixture = renderComponentFixture(AICanaryPanelComponent, {
      inputs: { Loading: true },
    });
    expect(query(fixture, 'mj-loading')).not.toBeNull();
  });

  it('renders variant telemetry cards, SRM banner, and losing-run promotion hook', () => {
    const fixture = renderComponentFixture(AICanaryPanelComponent, {
      inputs: { Report: makeSampleReport() },
    });
    expect(text(fixture, '.cp-title')).toContain('Sage Prompt Canary');
    expect(query(fixture, '.cp-srm-alert')).not.toBeNull();
    expect(fixture.componentInstance.FormatLift()).toBe('+10.0pp');

    fixture.componentInstance.SetDenominatorPolicy('Full Cohort');
    fixture.detectChanges();
    expect(fixture.componentInstance.FormatLift()).toBe('+9.0pp');

    const promoted: CanaryPromoteRunEvent[] = [];
    fixture.componentInstance.PromoteRunToTest.subscribe((ev) => promoted.push(ev));
    fixture.componentInstance.EmitPromote(makeSampleReport().LosingRuns[0]);
    expect(promoted).toHaveLength(1);
    expect(promoted[0].ObservationID).toBe('77777777-7777-4777-8777-777777777777');
    expect(promoted[0].Origin).toBe('CanaryLoss');
  });

  it('labels full cohort toggle accurately as All Exposed (PR-13)', () => {
    const fixture = renderComponentFixture(AICanaryPanelComponent, {
      inputs: { Report: makeSampleReport() },
    });
    expect(text(fixture, '.cp-policy-toggle')).toContain('Evaluated (WorkQueue Scored)');
    expect(text(fixture, '.cp-policy-toggle')).not.toContain('EvaluatedDenominator');
    expect(text(fixture, '.cp-policy-toggle')).toContain('All Exposed');
    expect(text(fixture, '.cp-policy-toggle')).not.toContain('All Assigned');
    const subtitle = text(fixture, '.cp-subtitle');
    expect(subtitle).toContain('Linked Suite Run');
    expect(subtitle).not.toContain('33333333-3333-4333-8333-333333333333');
    expect(query(fixture, '.cp-elig-ref')?.getAttribute('title')).toContain('33333333-3333-4333-8333-333333333333');
  });

  it('updates variant evaluated count and coverage when switching to a secondary goal (PR-6)', () => {
    const report = makeSampleReport();
    report.Goals.push({
      GoalID: '99999999-9999-4999-8999-999999999999',
      GoalName: 'Secondary Rubric',
      GoalRole: 'Secondary',
      Direction: 'Maximize',
      IsAIManaged: true,
      EvaluatedStats: [
        {
          VariantID: '44444444-4444-4444-8444-444444444444',
          VariantKey: 'control',
          AssignedCount: 160,
          ExposedCount: 155,
          ConversionsCount: 20,
          ValueSum: 20,
          ConversionRate: 0.5,
          PosteriorAlpha: 21,
          PosteriorBeta: 21,
          BayesianProbBeatBest: 0.4,
          ExpectedLoss: 0.04,
          FrequentistPValue: null,
          CredibleIntervalLow: 0.35,
          CredibleIntervalHigh: 0.65,
          EvaluatedDenominator: 40,
        },
        {
          VariantID: '55555555-5555-4555-8555-555555555555',
          VariantKey: 'challenger',
          AssignedCount: 40,
          ExposedCount: 38,
          ConversionsCount: 8,
          ValueSum: 8,
          ConversionRate: 0.8,
          PosteriorAlpha: 9,
          PosteriorBeta: 3,
          BayesianProbBeatBest: 0.6,
          ExpectedLoss: 0.02,
          FrequentistPValue: 0.12,
          CredibleIntervalLow: 0.5,
          CredibleIntervalHigh: 0.95,
          EvaluatedDenominator: 10,
        },
      ],
      FullCohortStats: [],
    });

    const fixture = renderComponentFixture(AICanaryPanelComponent, {
      inputs: { Report: report },
    });
    expect(text(fixture, '.cp-variant-grid')).toContain('160 / 120');
    expect(text(fixture, '.cp-variant-grid')).toContain('75%');

    fixture.componentInstance.SelectGoal('99999999-9999-4999-8999-999999999999');
    fixture.detectChanges();
    expect(text(fixture, '.cp-variant-grid')).toContain('160 / 40');
    expect(text(fixture, '.cp-variant-grid')).toContain('25%');
    expect(text(fixture, '.cp-variant-grid')).toContain('40 / 10');
    expect(text(fixture, '.cp-variant-grid')).not.toContain('160 / 120');
  });

  it('displays an em-dash instead of 100% when AssignedCount is 0', () => {
    const report = makeSampleReport();
    report.Variants[0].AssignedCount = 0;
    report.Variants[0].EvaluatedDenominator = 0;
    report.Goals[0].EvaluatedStats[0].AssignedCount = 0;
    report.Goals[0].EvaluatedStats[0].EvaluatedDenominator = 0;

    const fixture = renderComponentFixture(AICanaryPanelComponent, {
      inputs: { Report: report },
    });
    expect(fixture.componentInstance.FormatCoverage(report.Variants[0])).toBe('—');
    expect(text(fixture, '.cp-variant-grid')).toContain('0 / 0');
    expect(text(fixture, '.cp-variant-grid')).toContain('(—)');
  });
});
