/**
 * Unit tests for dual-module-load idempotency and core-override security invariants
 * in {@link CanonMemberAdapterRegistry}.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseCanonMemberAdapter,
    CanonMemberAdapterRegistry,
    CORE_CANON_MEMBER_ADAPTERS,
    LoadCoreCanonMemberAdapters,
    QueryCanonMemberAdapter,
    type CanonMemberEvaluation,
    type CanonMemberRecord,
} from '../graph';
import { MarkCoreCanonMemberAdapter } from '../graph/canon-members/CanonMemberAdapterRegistry';

class DifferentNamedAdapter extends BaseCanonMemberAdapter {
    public override get EntityName(): string {
        return 'MJ: Queries';
    }
    public override async Evaluate(_record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        return { State: 'Approved', IsFingerprinted: false };
    }
}

function makeNamedAdapterClass(name: string, bodyReturnState: 'Approved' | 'Rejected'): new () => BaseCanonMemberAdapter {
    const holder = {
        [name]: class extends BaseCanonMemberAdapter {
            public override get EntityName(): string {
                return 'MJ: Queries';
            }
            public override async Evaluate(_record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
                return { State: bodyReturnState, IsFingerprinted: false };
            }
        },
    };
    return holder[name];
}

describe('CanonMemberAdapterRegistry dual-module-load idempotency & security', () => {
    beforeEach(() => {
        LoadCoreCanonMemberAdapters();
    });

    it('treats a dual-loaded branded copy of the same core adapter as an idempotent no-op and preserves the originally locked class', () => {
        const DualLoadedQueryAdapter = makeNamedAdapterClass('QueryCanonMemberAdapter', 'Rejected');
        MarkCoreCanonMemberAdapter(DualLoadedQueryAdapter, 'MJ: Queries');

        expect(() =>
            CanonMemberAdapterRegistry.Instance.LockCoreAdapters([
                { EntityName: 'MJ: Queries', AdapterClass: DualLoadedQueryAdapter },
            ]),
        ).not.toThrow();

        // Must preserve the originally locked QueryCanonMemberAdapter, never swap to the second copy.
        const resolved = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Queries');
        expect(resolved).toBeInstanceOf(QueryCanonMemberAdapter);
        expect(resolved).not.toBeInstanceOf(DualLoadedQueryAdapter);
    });

    it('does not flag a dual-loaded branded copy in ClassFactory as a core override violation', () => {
        const DualLoadedQueryAdapter = makeNamedAdapterClass('QueryCanonMemberAdapter', 'Rejected');
        MarkCoreCanonMemberAdapter(DualLoadedQueryAdapter, 'MJ: Queries');

        const realGetAll = MJGlobal.Instance.ClassFactory.GetAllRegistrations.bind(MJGlobal.Instance.ClassFactory);
        const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((base) => {
            const regs = realGetAll(base);
            if (base === BaseCanonMemberAdapter) {
                return [
                    ...regs,
                    {
                        BaseClass: BaseCanonMemberAdapter,
                        SubClass: DualLoadedQueryAdapter,
                        Key: 'MJ: Queries',
                        Priority: 0,
                        RootClass: BaseCanonMemberAdapter,
                    },
                ];
            }
            return regs;
        });

        try {
            expect(CanonMemberAdapterRegistry.Instance.GetCoreOverrideViolations()).toEqual([]);
            expect(() => CanonMemberAdapterRegistry.Instance.AssertNoCoreOverrides()).not.toThrow();
        } finally {
            spy.mockRestore();
        }
    });

    it('still throws when LockCoreAdapters receives a different-named adapter class for a locked core entity', () => {
        expect(() =>
            CanonMemberAdapterRegistry.Instance.LockCoreAdapters([
                { EntityName: 'MJ: Queries', AdapterClass: DifferentNamedAdapter },
            ]),
        ).toThrow(/cannot replace locked core adapter for 'MJ: Queries'/i);
    });

    it('rejects an unbranded spoofed adapter that merely shares the core class name', () => {
        const SpoofedQueryAdapter = makeNamedAdapterClass('QueryCanonMemberAdapter', 'Approved');
        expect(SpoofedQueryAdapter.name).toBe('QueryCanonMemberAdapter');

        expect(() =>
            CanonMemberAdapterRegistry.Instance.LockCoreAdapters([
                { EntityName: 'MJ: Queries', AdapterClass: SpoofedQueryAdapter },
            ]),
        ).toThrow(/cannot replace locked core adapter for 'MJ: Queries'/i);

        // Even if injected into ClassFactory directly, GetCoreOverrideViolations & AssertNoCoreOverrides must catch it.
        const realGetAll = MJGlobal.Instance.ClassFactory.GetAllRegistrations.bind(MJGlobal.Instance.ClassFactory);
        const getAllSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((base) => {
            const regs = realGetAll(base);
            if (base === BaseCanonMemberAdapter) {
                return [
                    ...regs,
                    {
                        BaseClass: BaseCanonMemberAdapter,
                        SubClass: SpoofedQueryAdapter,
                        Key: 'MJ: Queries',
                        Priority: 50,
                        RootClass: BaseCanonMemberAdapter,
                    },
                ];
            }
            return regs;
        });
        const getRegSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration').mockReturnValue({
            BaseClass: BaseCanonMemberAdapter,
            SubClass: SpoofedQueryAdapter,
            Key: 'MJ: Queries',
            Priority: 50,
            RootClass: BaseCanonMemberAdapter,
        });

        try {
            const violations = CanonMemberAdapterRegistry.Instance.GetCoreOverrideViolations();
            expect(violations).toHaveLength(1);
            expect(violations[0]).toMatchObject({
                EntityName: 'MJ: Queries',
                CoreClassName: 'QueryCanonMemberAdapter',
                RegisteredClassName: 'QueryCanonMemberAdapter',
                Priority: 50,
            });
            expect(() => CanonMemberAdapterRegistry.Instance.AssertNoCoreOverrides()).toThrow(/unauthorized override/i);

            // GetAdapter must still return the locked core adapter, never the spoofed class.
            const resolved = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Queries');
            expect(resolved).toBeInstanceOf(QueryCanonMemberAdapter);
            expect(resolved).not.toBeInstanceOf(SpoofedQueryAdapter);
        } finally {
            getRegSpy.mockRestore();
            getAllSpy.mockRestore();
        }
    });

    it('rejects a subclass of a locked core adapter even if it reuses the exact same class name', () => {
        const holder = {
            QueryCanonMemberAdapter: class extends QueryCanonMemberAdapter {},
        };
        const SubclassSameName = holder.QueryCanonMemberAdapter;
        MarkCoreCanonMemberAdapter(SubclassSameName, 'MJ: Queries');

        expect(() =>
            CanonMemberAdapterRegistry.Instance.LockCoreAdapters([
                { EntityName: 'MJ: Queries', AdapterClass: SubclassSameName },
            ]),
        ).toThrow(/cannot replace locked core adapter for 'MJ: Queries'/i);
    });

    it('re-locking CORE_CANON_MEMBER_ADAPTERS repeatedly is always idempotent', () => {
        expect(() => CanonMemberAdapterRegistry.Instance.LockCoreAdapters(CORE_CANON_MEMBER_ADAPTERS)).not.toThrow();
        expect(CanonMemberAdapterRegistry.Instance.GetCoreEntityNames()).toHaveLength(CORE_CANON_MEMBER_ADAPTERS.length);
    });
});
