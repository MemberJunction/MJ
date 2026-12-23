import { describe, it, expect } from 'vitest';
import {
    LoadGetBenchmarkLeaderboardOperation,
    TestingGetBenchmarkLeaderboardOperation,
} from '../operations/GetBenchmarkLeaderboardOperation.js';
import {
    TESTING_GET_BENCHMARK_LEADERBOARD_KEY,
} from '@memberjunction/testing-engine-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

function makeProvider(canRead = true): IMetadataProvider {
    return {
        Entities: [
            {
                Name: 'MJ: Test Suite Runs',
                GetUserPermisions: () => ({ CanRead: canRead }),
            },
        ],
        RunView: async () => ({
            Success: true,
            Results: [
                {
                    ID: '11111111-1111-4111-8111-111111111111',
                    SuiteID: '22222222-2222-4222-8222-222222222222',
                    Suite: 'MJ Bench — Sage',
                    Status: 'Completed',
                    StartedAt: '2026-12-23T02:00:00Z',
                    PassedTests: 6,
                    FailedTests: 2,
                    TotalTests: 8,
                    TotalCostUSD: 0.42,
                    TotalDurationSeconds: 18,
                    GitCommit: '1741166',
                    AgentVersion: '1.0.10',
                    Tags: '["mj-bench","config:standard"]',
                },
            ],
        }),
    } as unknown as IMetadataProvider;
}

const mockUser = {
    ID: '33333333-3333-4333-8333-333333333333',
    IsMagicLinkAnonymous: false,
    MagicLinkScope: null,
} as unknown as UserInfo;

describe('TestingGetBenchmarkLeaderboardOperation', () => {
    it('registers under Testing.GetBenchmarkLeaderboard and loads repo MJ Bench artifacts automatically', async () => {
        LoadGetBenchmarkLeaderboardOperation();
        const op = new TestingGetBenchmarkLeaderboardOperation();
        expect(op.OperationKey).toBe(TESTING_GET_BENCHMARK_LEADERBOARD_KEY);

        const res = await op.ExecuteServer(
            {},
            { provider: makeProvider(true), user: mockUser, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(true);
        expect(res.Output!.Definitions.length).toBeGreaterThanOrEqual(1);
        expect(res.Output!.Definitions.some((d) => d.Id === 'mj-bench-v1.0')).toBe(true);
        expect(res.Output!.Leaderboard).not.toBeNull();
        expect(res.Output!.Leaderboard!.entries.length).toBeGreaterThanOrEqual(2);
        expect(res.Output!.Leaderboard!.entries[0].targetScores.length).toBeGreaterThan(0);
        expect(res.Output!.Source).toBe('artifact');
    });

    it('aggregates live database suite runs when BenchmarkId is live-suite-runs', async () => {
        const op = new TestingGetBenchmarkLeaderboardOperation();
        const res = await op.ExecuteServer(
            { BenchmarkId: 'live-suite-runs' },
            { provider: makeProvider(true), user: mockUser, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(true);
        expect(res.Output!.ActiveBenchmarkId).toBe('live-suite-runs');
        expect(res.Output!.Source).toBe('live-db');
        expect(res.Output!.Leaderboard?.entries.length).toBe(1);
        expect(res.Output!.Leaderboard?.entries[0].configSlug).toBe('standard');
        expect(res.Output!.Leaderboard?.entries[0].intelligenceIndex).toBe(75);
    });

    it('rejects magic-link users', async () => {
        const op = new TestingGetBenchmarkLeaderboardOperation();
        const magicUser = {
            ID: '44444444-4444-4444-8444-444444444444',
            IsMagicLinkAnonymous: true,
        } as unknown as UserInfo;
        const res = await op.ExecuteServer(
            {},
            { provider: makeProvider(true), user: magicUser, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/Magic-link/i);
    });
});
