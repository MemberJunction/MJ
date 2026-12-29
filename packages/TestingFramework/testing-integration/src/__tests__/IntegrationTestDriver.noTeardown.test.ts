import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockServerClaimed, mockActiveBootstrap, mockActiveClientBootstrap } = vi.hoisted(() => ({
    mockServerClaimed: vi.fn(() => false),
    mockActiveBootstrap: vi.fn(() => null),
    mockActiveClientBootstrap: vi.fn(() => null),
}));

vi.mock('../bootstrap', () => ({
    getActiveIntegrationStorage: () => ({ SetCount: (_category: string) => 0, ResetCounts: () => { /* no-op */ } }),
    getActiveIntegrationBootstrap: () => mockActiveBootstrap(),
    getActiveIntegrationClientBootstrap: () => mockActiveClientBootstrap(),
    BootstrapIntegrationServer: async () => { throw new Error('unit test must not self-bootstrap'); },
    get bootstrapIntegrationServer() { return this.BootstrapIntegrationServer; },
    bootstrapIntegrationClient: async () => { throw new Error('unit test must not self-bootstrap'); },
    serverProcessAlreadyClaimed: () => mockServerClaimed(),
}));

import { IntegrationTestDriver, ResolveNoTeardown } from '../IntegrationTestDriver';
import { IntegrationCheckRegistry } from '../check-registry';
import type { DriverExecutionContext, IOracle } from '@memberjunction/testing-engine';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';

function makeContext(config: Record<string, unknown>): DriverExecutionContext {
    const test = { Configuration: JSON.stringify(config) } as Partial<MJTestEntity> as MJTestEntity;
    const testRun = { ID: 'run-notd-1' } as Partial<MJTestRunEntity> as MJTestRunEntity;
    const contextUser = { ID: 'user-notd-1' } as Partial<UserInfo> as UserInfo;
    return { test, testRun, contextUser, options: {}, oracleRegistry: new Map<string, IOracle>() };
}

describe('IntegrationTestDriver noTeardown mode', () => {
    const savedNoTeardown = process.env.MJ_IT_NO_TEARDOWN;
    const savedCert = process.env.MJ_ESTATE_CERTIFICATION;
    const setupSpy = vi.fn(async () => { /* no-op */ });
    const teardownSpy = vi.fn(async () => { /* no-op */ });
    const splitSetupSpy = vi.fn(async () => { /* no-op */ });
    const splitDataTeardownSpy = vi.fn(async () => { /* no-op */ });
    const optInSetupSpy = vi.fn(async () => { /* no-op */ });
    const optInTeardownSpy = vi.fn(async () => { /* no-op */ });
    const observedPreserveData: Array<boolean | undefined> = [];
    const combinedObservedPreserveData: Array<boolean | undefined> = [];
    const splitResourceTeardownSpy = vi.fn(async (ctx: { PreserveData?: boolean }) => {
        observedPreserveData.push(ctx.PreserveData);
    });

    beforeEach(() => {
        delete process.env.MJ_IT_NO_TEARDOWN;
        delete process.env.MJ_ESTATE_CERTIFICATION;
        setupSpy.mockClear();
        teardownSpy.mockClear();
        splitSetupSpy.mockClear();
        splitDataTeardownSpy.mockClear();
        splitResourceTeardownSpy.mockClear();
        optInSetupSpy.mockClear();
        optInTeardownSpy.mockClear();
        observedPreserveData.length = 0;
        combinedObservedPreserveData.length = 0;

        const reg = IntegrationCheckRegistry.Instance;
        if (!reg.Get('unitnotd.A')) {
            reg.Register({
                Id: 'unitnotd.A',
                Name: 'noTeardown combined-only check A',
                Fn: async (ctx) => { combinedObservedPreserveData.push(ctx.PreserveData); },
            });
            reg.RegisterLifecycle('unitnotd', {
                Setup: setupSpy,
                Teardown: teardownSpy,
            });
        }
        if (!reg.Get('unitnotdoptin.A')) {
            reg.Register({
                Id: 'unitnotdoptin.A',
                Name: 'noTeardown explicit opt-in check A',
                Fn: async (ctx) => { observedPreserveData.push(ctx.PreserveData); },
            });
            reg.RegisterLifecycle('unitnotdoptin', {
                Setup: optInSetupSpy,
                Teardown: optInTeardownSpy,
                SupportsPreserveData: true,
            });
        }
        if (!reg.Get('unitnotdsplit.A')) {
            reg.Register({
                Id: 'unitnotdsplit.A',
                Name: 'noTeardown split check A',
                Fn: async (ctx) => { observedPreserveData.push(ctx.PreserveData); },
            });
            reg.RegisterLifecycle('unitnotdsplit', {
                Setup: splitSetupSpy,
                ResourceTeardown: splitResourceTeardownSpy,
                Teardown: splitDataTeardownSpy,
            });
        }
    });

    afterEach(() => {
        if (savedNoTeardown === undefined) {
            delete process.env.MJ_IT_NO_TEARDOWN;
        } else {
            process.env.MJ_IT_NO_TEARDOWN = savedNoTeardown;
        }
        if (savedCert === undefined) {
            delete process.env.MJ_ESTATE_CERTIFICATION;
        } else {
            process.env.MJ_ESTATE_CERTIFICATION = savedCert;
        }
    });

    it('ResolveNoTeardown defaults false and honors config and env precedence', () => {
        expect(ResolveNoTeardown(undefined, {}).NoTeardown).toBe(false);
        expect(ResolveNoTeardown({ noTeardown: true }, {}).NoTeardown).toBe(true);
        expect(ResolveNoTeardown({ noTeardown: false }, { MJ_ESTATE_CERTIFICATION: '1' }).NoTeardown).toBe(false);
        expect(ResolveNoTeardown(undefined, { MJ_IT_NO_TEARDOWN: '1' })).toEqual({
            NoTeardown: true,
            Reason: 'MJ_IT_NO_TEARDOWN=1',
        });
        expect(ResolveNoTeardown(undefined, { MJ_ESTATE_CERTIFICATION: '1' })).toEqual({
            NoTeardown: true,
            Reason: 'MJ_ESTATE_CERTIFICATION=1',
        });
    });

    it('tears down normally by default', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({ checks: [{ type: 'unitnotd' }] }));
        expect(result.status).toBe('Passed');
        expect(setupSpy).toHaveBeenCalledTimes(1);
        expect(teardownSpy).toHaveBeenCalledTimes(1);
        expect(result.actualOutput).toBeUndefined();
        expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.teardownSkipped).toBeUndefined();
    });

    it('fail-safe: still runs combined Teardown in noTeardown mode when bundle lacks ResourceTeardown and SupportsPreserveData', async () => {
        for (const runConfig of [
            { env: {}, config: { checks: [{ type: 'unitnotd' }], noTeardown: true } },
            { env: { MJ_ESTATE_CERTIFICATION: '1' }, config: { checks: [{ type: 'unitnotd' }] } },
            { env: { MJ_IT_NO_TEARDOWN: '1' }, config: { checks: [{ type: 'unitnotd' }] } },
        ]) {
            delete process.env.MJ_ESTATE_CERTIFICATION;
            delete process.env.MJ_IT_NO_TEARDOWN;
            Object.assign(process.env, runConfig.env);
            setupSpy.mockClear();
            teardownSpy.mockClear();
            combinedObservedPreserveData.length = 0;

            const result = await new IntegrationTestDriver().Execute(makeContext(runConfig.config));
            expect(result.status).toBe('Passed');
            expect(setupSpy).toHaveBeenCalledTimes(1);
            expect(teardownSpy).toHaveBeenCalledTimes(1);
            expect(combinedObservedPreserveData).toEqual([false]);
            expect(result.actualOutput).toBeUndefined();
            expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.teardownSkipped).toBeUndefined();
        }
    });

    it('skips BundleLifecycle.Teardown when bundle explicitly sets SupportsPreserveData: true', async () => {
        const result = await new IntegrationTestDriver().Execute(makeContext({
            checks: [{ type: 'unitnotdoptin' }],
            noTeardown: true,
        }));
        expect(result.status).toBe('Passed');
        expect(optInSetupSpy).toHaveBeenCalledTimes(1);
        expect(optInTeardownSpy).not.toHaveBeenCalled();
        expect(observedPreserveData).toEqual([true]);
        expect(result.actualOutput).toEqual({
            teardownSkipped: true,
            teardownSkippedReason: 'Configuration.noTeardown=true',
            teardownSkippedBundles: ['unitnotdoptin'],
        });
        expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.teardownSkipped).toBe(true);
        expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.teardownSkippedReason).toBe('Configuration.noTeardown=true');
        expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.resourceTeardownRan).toBeUndefined();
    });

    it('defaults noTeardown=true when MJ_ESTATE_CERTIFICATION=1 for opt-in bundles', async () => {
        process.env.MJ_ESTATE_CERTIFICATION = '1';
        const result = await new IntegrationTestDriver().Execute(makeContext({
            checks: [{ type: 'unitnotdoptin' }],
        }));
        expect(result.status).toBe('Passed');
        expect(optInSetupSpy).toHaveBeenCalledTimes(1);
        expect(optInTeardownSpy).not.toHaveBeenCalled();
        expect(result.actualOutput).toEqual({
            teardownSkipped: true,
            teardownSkippedReason: 'MJ_ESTATE_CERTIFICATION=1',
            teardownSkippedBundles: ['unitnotdoptin'],
        });
    });

    it('defaults noTeardown=true when MJ_IT_NO_TEARDOWN=1 for opt-in bundles', async () => {
        process.env.MJ_IT_NO_TEARDOWN = '1';
        const result = await new IntegrationTestDriver().Execute(makeContext({
            checks: [{ type: 'unitnotdoptin' }],
        }));
        expect(result.status).toBe('Passed');
        expect(optInTeardownSpy).not.toHaveBeenCalled();
        expect((result.actualOutput as Record<string, unknown>)?.teardownSkippedReason).toBe('MJ_IT_NO_TEARDOWN=1');
    });

    it('always runs ResourceTeardown while skipping data Teardown in noTeardown mode', async () => {
        process.env.MJ_ESTATE_CERTIFICATION = '1';
        const result = await new IntegrationTestDriver().Execute(makeContext({
            checks: [{ type: 'unitnotdsplit' }],
        }));
        expect(result.status).toBe('Passed');
        expect(splitSetupSpy).toHaveBeenCalledTimes(1);
        expect(splitResourceTeardownSpy).toHaveBeenCalledTimes(1);
        expect(splitDataTeardownSpy).not.toHaveBeenCalled();
        expect(observedPreserveData).toEqual([true, true]);
        expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.teardownSkipped).toBe(true);
        expect((result.oracleResults[0].details as Record<string, unknown> | undefined)?.resourceTeardownRan).toBe(true);

        // Default run executes both ResourceTeardown and Teardown with PreserveData=false
        delete process.env.MJ_ESTATE_CERTIFICATION;
        splitResourceTeardownSpy.mockClear();
        splitDataTeardownSpy.mockClear();
        observedPreserveData.length = 0;

        const normal = await new IntegrationTestDriver().Execute(makeContext({
            checks: [{ type: 'unitnotdsplit' }],
        }));
        expect(normal.status).toBe('Passed');
        expect(splitResourceTeardownSpy).toHaveBeenCalledTimes(1);
        expect(splitDataTeardownSpy).toHaveBeenCalledTimes(1);
        expect(observedPreserveData).toEqual([false, false]);
    });

    it('forces full cleanup (PreserveData=false and runs Teardown) when Setup throws partway in noTeardown mode', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        const observedInResourceTeardown: Array<boolean | undefined> = [];
        const observedInDataTeardown: Array<boolean | undefined> = [];
        const failingSplitTeardown = vi.fn(async (ctx: { PreserveData?: boolean }) => {
            observedInDataTeardown.push(ctx.PreserveData);
        });
        const failingSplitResourceTeardown = vi.fn(async (ctx: { PreserveData?: boolean }) => {
            observedInResourceTeardown.push(ctx.PreserveData);
        });

        if (!reg.Get('unitnotdfailsetup.A')) {
            reg.Register({
                Id: 'unitnotdfailsetup.A',
                Name: 'never reached when Setup throws',
                Fn: async () => { /* no-op */ },
            });
            reg.RegisterLifecycle('unitnotdfailsetup', {
                Setup: async () => { throw new Error('boom mid-setup'); },
                ResourceTeardown: failingSplitResourceTeardown,
                Teardown: failingSplitTeardown,
            });
        }

        process.env.MJ_ESTATE_CERTIFICATION = '1';
        const result = await new IntegrationTestDriver().Execute(makeContext({
            checks: [{ type: 'unitnotdfailsetup' }],
        }));

        expect(result.status).toBe('Failed');
        expect(result.oracleResults.some((o) => o.oracleType === 'unitnotdfailsetup.fixtures' && !o.passed)).toBe(true);
        expect(failingSplitResourceTeardown).toHaveBeenCalledTimes(1);
        expect(failingSplitTeardown).toHaveBeenCalledTimes(1);
        expect(observedInResourceTeardown).toEqual([false]);
        expect(observedInDataTeardown).toEqual([false]);
        expect(result.actualOutput).toBeUndefined();
    });
});
