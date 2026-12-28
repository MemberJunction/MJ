import { describe, expect, it } from 'vitest';
import {
  InferModelVendorAndFamily,
  NormalizeLeaderboardEntryMetadata,
  ResolveBenchmarkConfigKind,
} from '../mj-bench-metadata';
import type { LeaderboardEntry } from '../mj-bench.types';

function makeBaseEntry(overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  return {
    rank: 1,
    benchmarkRunId: 'run-1',
    configSlug: 'standard',
    aiConfigurationName: 'Standard',
    mjVersion: '6.3.0',
    gitSha: 'abc1234',
    runDate: '2026-12-23T00:00:00Z',
    intelligenceIndex: 82,
    reliabilityPassK: 75,
    latencyP50Ms: 1200,
    latencyP95Ms: 2400,
    totalCostUsd: 0.42,
    valueScore: 70,
    paretoOptimal: true,
    paretoRank: 1,
    pillarScores: [],
    targetScores: [],
    ...overrides,
  };
}

describe('MJ Bench v1.1 metadata inference helpers', () => {
  it('infers Google/Gemini, Anthropic/Claude, OpenAI/GPT, and Open-Weight families from modelsUsed', () => {
    expect(InferModelVendorAndFamily(['gemini-2.5-pro'])).toEqual({
      Vendor: 'Google',
      ModelFamily: 'Gemini',
    });
    expect(InferModelVendorAndFamily(['claude-opus-4-6', 'claude-sonnet-4-6'])).toEqual({
      Vendor: 'Anthropic',
      ModelFamily: 'Claude',
    });
    expect(InferModelVendorAndFamily(['GPT 5.4'])).toEqual({
      Vendor: 'OpenAI',
      ModelFamily: 'GPT',
    });
    expect(InferModelVendorAndFamily(['Llama 4 Maverick'])).toEqual({
      Vendor: 'Open-Weight',
      ModelFamily: 'Llama',
    });
    expect(InferModelVendorAndFamily(['Qwen 3.6 Plus'])).toEqual({
      Vendor: 'Open-Weight',
      ModelFamily: 'Qwen',
    });
  });

  it('infers Multi-Vendor when observed models span multiple vendors or blended config names', () => {
    expect(InferModelVendorAndFamily(['gemini-2.5-pro', 'claude-sonnet-4-6'])).toEqual({
      Vendor: 'Multi-Vendor',
    });
    expect(InferModelVendorAndFamily([], 'Standard')).toEqual({
      Vendor: 'Multi-Vendor',
    });
  });

  it('resolves configKind with explicit > single-model > model-family > blended-config fallback', () => {
    expect(ResolveBenchmarkConfigKind('single-model')).toBe('single-model');
    expect(ResolveBenchmarkConfigKind(undefined, { IsSingleModelOverride: true })).toBe('single-model');
    expect(ResolveBenchmarkConfigKind(undefined, { ConfigSlug: 'model-gemini-2-5-pro' })).toBe('single-model');
    expect(ResolveBenchmarkConfigKind(undefined, { ConfigName: 'Family: Google Gemini' })).toBe('model-family');
    expect(ResolveBenchmarkConfigKind(undefined, { ConfigName: 'MJ Bench: Claude Frontier' })).toBe('model-family');
    expect(ResolveBenchmarkConfigKind(undefined, { ConfigName: 'Standard', ConfigSlug: 'standard' })).toBe('blended-config');
  });

  it('normalizes legacy leaderboard entries cleanly without clobbering explicit fields', () => {
    const legacy = NormalizeLeaderboardEntryMetadata(makeBaseEntry());
    expect(legacy.configKind).toBe('blended-config');
    expect(legacy.vendor).toBe('Multi-Vendor');

    const single = NormalizeLeaderboardEntryMetadata(
      makeBaseEntry({
        configSlug: 'model-gemini-2-5-pro',
        aiConfigurationName: 'Gemini 2.5 Pro',
      }),
      ['Gemini 2.5 Pro'],
    );
    expect(single.configKind).toBe('single-model');
    expect(single.vendor).toBe('Google');
    expect(single.modelFamily).toBe('Gemini');
    expect(single.modelsUsed).toEqual(['Gemini 2.5 Pro']);
  });
});
