import { describe, it, expect } from 'vitest';
import { ServerOperationScopeManager, UserInfo, type ReadLimitPolicy } from '@memberjunction/core';
import { GetEnforcedReadLimits, GetOrCreateReadLimits, RunWithReadLimitsBudget, ReadLimits, ReadLimitError } from '../ReadLimits.js';
import { SystemUserID } from '../systemUser.js';

// Small fixtures exercise exact fits and overflow without allocating deployment-sized pages.
const policy: ReadLimitPolicy = {
    MaxViewRows: 4, MaxQueryRows: 3, MaxBatchItems: 2, MaxResultBytes: 6, MaxBatchBytes: 11, MaxVectorBatchSize: 1,
};

describe('ReadLimits', () => {
    it('shares items and bytes across awaits and isolates parallel requests', async () => {
        await Promise.all([1, 2].map(() => RunWithReadLimitsBudget(async () => {
            const first = GetOrCreateReadLimits();
            first.ChargeBatchItems(1);
            first.Charge(['é'], 1);
            await Promise.resolve();
            const second = GetOrCreateReadLimits();
            second.ChargeBatchItems(1);
            expect(() => second.ChargeBatchItems(1)).toThrow(ReadLimitError);
            expect(() => second.Charge(['é'], 1)).toThrow(ReadLimitError);
        }, policy)));
    });

    it('treats a configured 0 as no limit and never names 0 as the limit in a message', () => {
        expect(ReadLimits.EffectiveLimit(0)).toBe(Infinity);
        expect(ReadLimits.EffectiveLimit(25)).toBe(25);
        const unlimited = new ReadLimits({ ...policy, MaxViewRows: 0, MaxQueryRows: 0 });
        expect(unlimited.ViewRows({})).toBe(Infinity);
        expect(unlimited.QueryRows(undefined)).toBe(Infinity);
        // A malformed request is still refused; the message names the setting, not a 0 limit.
        expect(() => unlimited.ViewRows({ MaxRows: 1.5 })).toThrow(
            'Read limit exceeded: view result exceeded the configured-row limit (MaxViewRows). Request a smaller page.',
        );
        expect(new ReadLimitError('query_rows', 0).message).not.toMatch(/\b0-row\b/);
    });

    it('uses entityMax as default, enforces deployment MaxViewRows ceiling, and only allows a system caller to lift it', () => {
        const limits = new ReadLimits(policy);
        const params = { IgnoreMaxRows: true };
        expect(limits.ViewRows({}, undefined, 2)).toBe(2);
        expect(limits.ViewRows({ MaxRows: 1 }, undefined, 2)).toBe(1);
        expect(limits.ViewRows({ MaxRows: 3 }, undefined, 2)).toBe(3);
        expect(() => limits.ViewRows({ ...params, MaxRows: 5 }, undefined, 2)).toThrow(ReadLimitError);
        expect(() => limits.QueryRows(4)).toThrow(ReadLimitError);
        expect(() => limits.QueryRows(1.5)).toThrow(ReadLimitError);
        const user = new UserInfo();
        user.ID = SystemUserID.toUpperCase();
        expect(limits.QueryRows(undefined, user)).toBe(Infinity);
        expect(limits.QueryRows(5, user)).toBe(5);
        expect(limits.ViewRows(params, user, 2)).toBe(Infinity);
        expect(limits.ViewRows({ MaxRows: 100_000 }, user, 2)).toBe(100_000);
        expect(() => limits.ViewRows({ MaxRows: 100_000 }, undefined, 2)).toThrow(ReadLimitError);
    });

    it('skips the entity cap for complete reads and refuses deployment overflow', () => {
        const limits = new ReadLimits();
        const max = limits.ViewRows({ IgnoreMaxRows: true }, new UserInfo(), 2);
        expect(max).toBe(limits.Policy.MaxViewRows);
        const probe = ReadLimits.FetchRows(max);
        expect(probe).toBe(100_001);
        expect(() => limits.AssertRows(max, max)).not.toThrow();
        expect(() => limits.AssertRows(probe, max)).toThrow(ReadLimitError);
    });

    it('probes for overflow on unpaged reads while preserving explicit page sizes', () => {
        const limits = new ReadLimits(policy);
        expect(ReadLimits.FetchRows(limits.QueryRows())).toBe(4);
        expect(ReadLimits.FetchRows(limits.QueryRows(2), 2)).toBe(2);
        expect(() => limits.AssertRows(4, limits.QueryRows())).toThrow(ReadLimitError);
        expect(() => limits.AssertBatchSize(3)).toThrow(ReadLimitError);
    });

    it('counts UTF-8 and accumulates only admitted items across the batch', () => {
        const limits = new ReadLimits(policy);
        expect(() => limits.Charge(['€'], 1)).toThrow(ReadLimitError);
        limits.Charge(['é'], 1);
        expect(() => limits.Charge(['é'], 1)).toThrow(ReadLimitError);
        limits.Charge(['a'], 1);
    });

    it('allows trusted server code to opt into unbounded reads via ServerOperationScopeManager, masked by client boundaries', () => {
        const limits = new ReadLimits(policy);
        const endUser = new UserInfo();
        expect(limits.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(policy.MaxViewRows);
        ServerOperationScopeManager.Instance.RunWithUnboundedRead(() => {
            expect(limits.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(Infinity);
            expect(limits.ViewRows({ MaxRows: 50_000 }, endUser, 2)).toBe(50_000);
            expect(() => limits.ChargeBatchItems(policy.MaxBatchItems + 10)).not.toThrow();
            expect(() => limits.Charge(['€', '€', '€'], 50_000)).not.toThrow();
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => {
                expect(limits.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(policy.MaxViewRows);
                expect(() => limits.ChargeBatchItems(policy.MaxBatchItems + 1)).toThrow(ReadLimitError);
                expect(() => limits.Charge(['€'], 1)).toThrow(ReadLimitError);
            });
        });
        expect(limits.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(policy.MaxViewRows);
    });

    it('applies read limits only inside a client RunWithReadLimitsBudget while keeping standalone server reads unbounded', () => {
        const endUser = new UserInfo();
        const serverLimits = GetOrCreateReadLimits();
        expect(serverLimits.IsEnforced).toBe(false);
        expect(serverLimits.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(Infinity);
        expect(() => serverLimits.ChargeBatchItems(500)).not.toThrow();
        expect(() => serverLimits.Charge(['€'], 1)).not.toThrow();

        const enforced = GetEnforcedReadLimits();
        expect(enforced.IsEnforced).toBe(true);
        expect(enforced.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(enforced.Policy.MaxViewRows);

        RunWithReadLimitsBudget(() => {
            const clientLimits = GetOrCreateReadLimits();
            expect(clientLimits.IsEnforced).toBe(true);
            expect(clientLimits.ViewRows({ IgnoreMaxRows: true }, endUser, 2)).toBe(policy.MaxViewRows);
            expect(() => clientLimits.ChargeBatchItems(policy.MaxBatchItems + 1)).toThrow(ReadLimitError);
        }, policy);
    });

    it('names the specific limit kind in ReadLimitError messages and distinguishes saved vs ad-hoc query ceilings', () => {
        const limits = new ReadLimits(policy);
        expect(() => limits.ViewRows({ MaxRows: 5 })).toThrow(/MaxViewRows/);
        expect(() => limits.QueryRows(4, undefined, false)).toThrow(/MaxQueryRows/);
        expect(limits.QueryRows(4, undefined, true)).toBe(4);
        expect(() => limits.QueryRows(5, undefined, true)).toThrow(/MaxViewRows/);
        expect(() => limits.AssertBatchSize(3)).toThrow(/MaxBatchItems/);
        expect(() => limits.Charge(['€'], 1)).toThrow(/MaxResultBytes/);
        limits.Charge(['é'], 1);
        expect(() => limits.Charge(['é'], 1)).toThrow(/MaxBatchBytes/);
    });

    it('treats MaxViewRows: 0 as unbounded rows while Charge still enforces MaxResultBytes and MaxBatchBytes', () => {
        const zeroRowCap: ReadLimitPolicy = {
            ...policy,
            MaxViewRows: 0,
            MaxResultBytes: 6,
            MaxBatchBytes: 11,
        };
        const limits = new ReadLimits(zeroRowCap);
        const max = limits.ViewRows({ IgnoreMaxRows: true }, new UserInfo(), 2);
        expect(max).toBe(Infinity);
        expect(() => limits.Charge(['€'], max)).toThrow(/MaxResultBytes/);
        limits.Charge(['é'], max);
        expect(() => limits.Charge(['é'], max)).toThrow(/MaxBatchBytes/);
    });
});
