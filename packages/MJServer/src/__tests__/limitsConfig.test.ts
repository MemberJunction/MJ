import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CODE_FALLBACK_LIMITS,
  DEFAULT_MJ_LIMITS_CONFIG,
  LimitsConfigResolver,
} from '@memberjunction/core';

const { mockConfigRef } = vi.hoisted(() => ({
  mockConfigRef: {
    current: {
      dbUsername: 'test-user',
      dbPassword: 'test-password',
      dbDatabase: 'test-db',
    } as {
      dbUsername: string;
      dbPassword: string;
      dbDatabase: string;
      limits?: object;
    },
  },
}));

vi.mock('cosmiconfig', () => ({
  cosmiconfigSync: () => ({
    search: () => ({
      filepath: '/test/mj.config.cjs',
      isEmpty: false,
      config: mockConfigRef.current,
    }),
  }),
}));

import { LimitsConfigSchema, LoadConfig } from '../config.js';

describe('MJServer mj.config.cjs limits schema & LimitsConfigResolver wiring', () => {
  beforeEach(() => {
    LimitsConfigResolver.Instance.ClearMjConfigLimits();
    mockConfigRef.current = {
      dbUsername: 'test-user',
      dbPassword: 'test-password',
      dbDatabase: 'test-db',
    };
  });

  it('registers read and vector ceilings and rejects invalid limits', () => {
    mockConfigRef.current.limits = { resourceGuards: {
      maxViewRows: 8, MaxQueryRows: 9, maxResultBytes: 1024, maxBatchItems: 3, MaxBatchBytes: 2048, maxVectorBatchSize: 5,
    } };
    LoadConfig();
    expect(LimitsConfigResolver.Resolve().Limits.ResourceGuards).toMatchObject({
      MaxViewRows: 8, MaxQueryRows: 9, MaxResultBytes: 1024, MaxBatchItems: 3, MaxBatchBytes: 2048, MaxVectorBatchSize: 5,
    });
    expect(LimitsConfigSchema.safeParse({ resourceGuards: { maxViewRows: 0 } }).success).toBe(true);
    expect(LimitsConfigSchema.safeParse({ resourceGuards: { maxViewRows: -1 } }).success).toBe(false);
  });

  it('falls back to DEFAULT_MJ_LIMITS_CONFIG when mj.config.cjs omits limits', () => {
    const loaded = LoadConfig();
    expect(loaded.limits).toBeUndefined();

    const resolved = LimitsConfigResolver.Resolve();
    expect(resolved.Limits).toEqual(DEFAULT_MJ_LIMITS_CONFIG);
    expect(resolved.Limits).toEqual(CODE_FALLBACK_LIMITS);
    expect(resolved.Provenance.AgentChannelConsecutiveTurns.SourceTier).toBe('CodeFallback');
  });

  it('parses limits from mj.config.cjs and registers Tier 2 (MjConfig) overrides on LimitsConfigResolver', () => {
    mockConfigRef.current = {
      dbUsername: 'test-user',
      dbPassword: 'test-password',
      dbDatabase: 'test-db',
      limits: {
        agentChannelConsecutiveTurns: 450,
        briefingContributorTimeoutMs: 7500,
        budgets: {
          perRun: {
            maxCostUsd: 18.5,
            maxWallClockMs: 1_800_000,
          },
          perUserPerDay: {
            dayBoundaryTimezone: 'America/New_York',
          },
        },
        progressDetector: {
          fastJudgeTimeoutMs: 160,
          fastJudgeFailureFallback: 'PauseForHuman',
        },
        tuning: {
          queryApprovalRecordingWaitMs: 2500,
        },
      },
    };

    const loaded = LoadConfig();
    expect(loaded.limits).toBeDefined();

    const resolved = LimitsConfigResolver.Resolve();
    expect(resolved.Limits.AgentChannelConsecutiveTurns).toBe(450);
    expect(resolved.Provenance.AgentChannelConsecutiveTurns.SourceTier).toBe('MjConfig');
    expect(resolved.Limits.BriefingContributorTimeoutMs).toBe(7500);
    expect(resolved.Limits.Budgets.PerRun.MaxCostUsd).toBe(18.5);
    expect(resolved.Limits.Budgets.PerRun.MaxWallClockMs).toBe(1_800_000);
    expect(resolved.Limits.Budgets.PerUserPerDay.DayBoundaryTimezone).toBe('America/New_York');
    expect(resolved.Limits.ProgressDetector.FastJudgeTimeoutMs).toBe(160);
    expect(resolved.Limits.ProgressDetector.FastJudgeFailureFallback).toBe('PauseForHuman');
    expect(resolved.Limits.Tuning.QueryApprovalRecordingWaitMs).toBe(2500);
    expect(resolved.Provenance['Tuning.QueryApprovalRecordingWaitMs'].SourceTier).toBe('MjConfig');
    // Unspecified keys inherit DEFAULT_MJ_LIMITS_CONFIG
    expect(resolved.Limits.ForEachMaxIterations).toBe(DEFAULT_MJ_LIMITS_CONFIG.ForEachMaxIterations);
    expect(resolved.Provenance.ForEachMaxIterations.SourceTier).toBe('CodeFallback');
  });

  it('validates LimitsConfigSchema for both camelCase and PascalCase keys', () => {
    const parsed = LimitsConfigSchema.safeParse({
      AgentAbsoluteIterations: 50_000,
      Budgets: { PerRun: { MaxTokens: 120_000 } },
      Tuning: { QueryApprovalRecordingWaitMs: 2500 },
    });
    expect(parsed.success).toBe(true);
    expect(LimitsConfigSchema.safeParse({ tuning: { queryApprovalRecordingWaitMs: 0 } }).success).toBe(false);
  });
});
