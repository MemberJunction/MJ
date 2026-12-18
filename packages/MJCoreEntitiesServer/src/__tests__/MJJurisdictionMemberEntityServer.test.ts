import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    MJJurisdictionMemberEntityServer,
    WouldJurisdictionMembershipCreateCycle,
    type JurisdictionMemberEdge,
} from '../custom/MJJurisdictionMemberEntityServer.server';

describe('WouldJurisdictionMembershipCreateCycle', () => {
    const edges: JurisdictionMemberEdge[] = [
        { ID: 'e1', GroupJurisdictionID: 'jur-eea', MemberJurisdictionID: 'jur-eu' },
        { ID: 'e2', GroupJurisdictionID: 'jur-eu', MemberJurisdictionID: 'jur-de' },
        { ID: 'e3', GroupJurisdictionID: 'jur-us', MemberJurisdictionID: 'jur-us-ca' },
    ];

    it('rejects self-membership (case-insensitive UUID match)', () => {
        expect(WouldJurisdictionMembershipCreateCycle('JUR-US', 'jur-us', edges)).toBe(true);
    });

    it('rejects direct reverse edge creating a 2-node cycle', () => {
        expect(WouldJurisdictionMembershipCreateCycle('jur-us-ca', 'jur-us', edges)).toBe(true);
    });

    it('rejects multi-hop cycle (DE -> EEA when EEA -> EU -> DE exists)', () => {
        expect(WouldJurisdictionMembershipCreateCycle('jur-de', 'jur-eea', edges)).toBe(true);
    });

    it('allows valid non-cyclic edges including diamond DAGs', () => {
        const withWestCoast: JurisdictionMemberEdge[] = [
            ...edges,
            { ID: 'e4', GroupJurisdictionID: 'jur-us', MemberJurisdictionID: 'jur-west' },
        ];
        // Diamond: US -> WestCoast -> US-CA alongside US -> US-CA is a valid DAG
        expect(WouldJurisdictionMembershipCreateCycle('jur-west', 'jur-us-ca', withWestCoast)).toBe(false);
        expect(WouldJurisdictionMembershipCreateCycle('jur-eu', 'jur-fr', edges)).toBe(false);
    });

    it('ignores the edge being updated when ignoreEdgeId is supplied', () => {
        // Reversing e3 alone when ignoring e3 does not form a cycle
        expect(WouldJurisdictionMembershipCreateCycle('jur-us-ca', 'jur-us', edges, 'e3')).toBe(false);
    });
});

describe('MJJurisdictionMemberEntityServer.Save', () => {
    function makeEntity(fields: {
        GroupJurisdictionID?: string;
        MemberJurisdictionID?: string;
        ID?: string;
        IsSaved?: boolean;
        ProviderToUse?: IMetadataProvider | null;
    }): MJJurisdictionMemberEntityServer {
        const entity = Object.create(MJJurisdictionMemberEntityServer.prototype) as MJJurisdictionMemberEntityServer;
        Object.defineProperties(entity, {
            GroupJurisdictionID: { value: fields.GroupJurisdictionID ?? '', configurable: true },
            MemberJurisdictionID: { value: fields.MemberJurisdictionID ?? '', configurable: true },
            ID: { value: fields.ID ?? 'edge-new', configurable: true },
            IsSaved: { value: fields.IsSaved ?? false, configurable: true },
            ProviderToUse: {
                value: fields.ProviderToUse === undefined
                    ? ({ ProviderType: 'Database', CurrentUser: { ID: 'u-1' } as UserInfo } as unknown as IMetadataProvider)
                    : fields.ProviderToUse,
                configurable: true,
            },
            ContextCurrentUser: { value: { ID: 'u-1' } as UserInfo, configurable: true },
            ResultHistory: { value: [], configurable: true },
        });
        return entity;
    }

    it('rejects missing IDs and self-membership', async () => {
        const missing = makeEntity({ GroupJurisdictionID: '', MemberJurisdictionID: 'jur-a' });
        expect(await missing.Save()).toBe(false);
        expect(missing.ResultHistory[0]?.Message).toContain('required');

        const selfLoop = makeEntity({ GroupJurisdictionID: 'JUR-A', MemberJurisdictionID: 'jur-a' });
        expect(await selfLoop.Save()).toBe(false);
        expect(selfLoop.ResultHistory[0]?.Message).toContain('member of itself');
    });

    it('fails closed when metadata provider is unavailable', async () => {
        const entity = makeEntity({
            GroupJurisdictionID: 'jur-a',
            MemberJurisdictionID: 'jur-b',
            ProviderToUse: null,
        });
        expect(await entity.Save()).toBe(false);
        expect(entity.ResultHistory[0]?.Message).toContain('no metadata provider');
    });

    it('rejects duplicate edges, cycles, and RunView failures, and allows valid edges', async () => {
        const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView');

        // RunView failure
        runViewSpy.mockResolvedValueOnce({ Success: false, ErrorMessage: 'DB offline', Results: [] } as never);
        const onDbErr = makeEntity({ GroupJurisdictionID: 'jur-a', MemberJurisdictionID: 'jur-b' });
        expect(await onDbErr.Save()).toBe(false);
        expect(onDbErr.ResultHistory[0]?.Message).toContain('DB offline');

        const existingEdges: JurisdictionMemberEdge[] = [
            { ID: 'e1', GroupJurisdictionID: 'jur-eea', MemberJurisdictionID: 'jur-eu' },
            { ID: 'e2', GroupJurisdictionID: 'jur-eu', MemberJurisdictionID: 'jur-de' },
        ];

        // Duplicate edge
        runViewSpy.mockResolvedValueOnce({ Success: true, Results: existingEdges } as never);
        const dup = makeEntity({ GroupJurisdictionID: 'jur-eea', MemberJurisdictionID: 'jur-eu' });
        expect(await dup.Save()).toBe(false);
        expect(dup.ResultHistory[0]?.Message).toContain('already exists');

        // Multi-hop cycle
        runViewSpy.mockResolvedValueOnce({ Success: true, Results: existingEdges } as never);
        const cycle = makeEntity({ GroupJurisdictionID: 'jur-de', MemberJurisdictionID: 'jur-eea' });
        expect(await cycle.Save()).toBe(false);
        expect(cycle.ResultHistory[0]?.Message).toContain('cycle');

        // Valid edge delegates to super.Save
        runViewSpy.mockResolvedValueOnce({ Success: true, Results: existingEdges } as never);
        const valid = makeEntity({ GroupJurisdictionID: 'jur-eu', MemberJurisdictionID: 'jur-fr' });
        expect(await valid.Save()).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(1);

        superSaveSpy.mockRestore();
        runViewSpy.mockRestore();
    });
});
