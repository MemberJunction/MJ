import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockConfigRef, mockEngine } = vi.hoisted(() => ({
    mockConfigRef: {
        current: {
            dbUsername: 'test-user',
            dbPassword: 'test-password',
            dbDatabase: 'test-db',
        } as Record<string, unknown>,
    },
    mockEngine: {
        Config: vi.fn().mockResolvedValue(true),
        StartPolling: vi.fn().mockResolvedValue(undefined),
        StopPolling: vi.fn().mockResolvedValue(undefined),
        ScheduledJobs: [],
        ActivePollingInterval: null as number | null,
        MaxConcurrentJobs: 5,
        LeaseTimeoutMs: 600_000,
        WorkGateRefreshMs: 3_600_000,
        MissingDriverGraceMs: 21_600_000,
        JobReconcileIntervalMs: 300_000,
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

vi.mock('@memberjunction/scheduling-engine', () => ({
    SchedulingEngine: {
        get Instance() {
            return mockEngine;
        },
    },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Users: [{ ID: 'sys-1', Email: 'system@memberjunction.org', Name: 'System' }],
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn(),
        LogError: vi.fn(),
    };
});

import { ScheduledJobsService } from '../services/ScheduledJobsService.js';
import { LoadConfig } from '../config.js';

describe('ScheduledJobsService & scheduledJobs.jobReconcileIntervalMs config', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockEngine.JobReconcileIntervalMs = 300_000;
        mockConfigRef.current = {
            dbUsername: 'test-user',
            dbPassword: 'test-password',
            dbDatabase: 'test-db',
        };
    });

    it('exposes jobReconcileIntervalMs on scheduledJobs config with 5-minute default, allows 0, and rejects negatives', () => {
        const defaultParsed = LoadConfig();
        expect(defaultParsed.scheduledJobs.jobReconcileIntervalMs).toBe(300_000);

        mockConfigRef.current = {
            ...mockConfigRef.current,
            scheduledJobs: { jobReconcileIntervalMs: 30_000 },
        };
        expect(LoadConfig().scheduledJobs.jobReconcileIntervalMs).toBe(30_000);

        mockConfigRef.current = {
            ...mockConfigRef.current,
            scheduledJobs: { jobReconcileIntervalMs: 0 },
        };
        expect(LoadConfig().scheduledJobs.jobReconcileIntervalMs).toBe(0);

        mockConfigRef.current = {
            ...mockConfigRef.current,
            scheduledJobs: { jobReconcileIntervalMs: -1 },
        };
        expect(() => LoadConfig()).toThrow();
    });

    it('applies scheduledJobs.jobReconcileIntervalMs to SchedulingEngine on Start()', async () => {
        const service = new ScheduledJobsService({
            enabled: true,
            systemUserEmail: 'system@memberjunction.org',
            maxConcurrentJobs: 5,
            defaultLockTimeout: 600_000,
            staleLockCleanupInterval: 300_000,
            routineIndexRefreshMinutes: 60,
            missingDriverGraceMinutes: 360,
            jobReconcileIntervalMs: 45_000,
        });

        await service.Initialize();
        await service.Start();

        expect(mockEngine.JobReconcileIntervalMs).toBe(45_000);
        expect(mockEngine.StartPolling).toHaveBeenCalledTimes(1);
    });
});
