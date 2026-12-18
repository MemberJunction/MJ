import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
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

describe('MJJurisdictionMemberEntityServer.ValidateAsync', () => {
    const existingEdges: JurisdictionMemberEdge[] = [
        { ID: 'e1', GroupJurisdictionID: 'jur-eea', MemberJurisdictionID: 'jur-eu' },
        { ID: 'e2', GroupJurisdictionID: 'jur-eu', MemberJurisdictionID: 'jur-de' },
    ];

    function makeEntity(fields: {
        GroupJurisdictionID?: string;
        MemberJurisdictionID?: string;
        ID?: string;
        IsSaved?: boolean;
        DirtyFields?: string[];
        ProviderToUse?: IMetadataProvider | null;
    }): MJJurisdictionMemberEntityServer {
        const entity = Object.create(MJJurisdictionMemberEntityServer.prototype) as MJJurisdictionMemberEntityServer;
        const dirty = new Set(fields.DirtyFields ?? []);
        Object.defineProperties(entity, {
            GroupJurisdictionID: { value: fields.GroupJurisdictionID ?? '', configurable: true },
            MemberJurisdictionID: { value: fields.MemberJurisdictionID ?? '', configurable: true },
            ID: { value: fields.ID ?? 'edge-new', configurable: true },
            IsSaved: { value: fields.IsSaved ?? false, configurable: true },
            GetFieldByName: { value: (name: string) => ({ Dirty: dirty.has(name) }), configurable: true },
            ProviderToUse: {
                value: fields.ProviderToUse === undefined
                    ? ({ ProviderType: 'Database', CurrentUser: { ID: 'u-1' } as UserInfo } as unknown as IMetadataProvider)
                    : fields.ProviderToUse,
                configurable: true,
            },
            ContextCurrentUser: { value: { ID: 'u-1' } as UserInfo, configurable: true },
        });
        return entity;
    }

    function mockEdges(result: { Success: boolean; Results: JurisdictionMemberEdge[]; ErrorMessage?: string }) {
        return vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue(result as never);
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('opts in to async validation so Save() runs the invariant', () => {
        expect(makeEntity({}).DefaultSkipAsyncValidation).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(MJJurisdictionMemberEntityServer.prototype, 'Save')).toBe(false);
    });

    it('rejects missing IDs and self-membership without touching the database', async () => {
        const runViewSpy = mockEdges({ Success: true, Results: [] });

        const missing = await makeEntity({ GroupJurisdictionID: '', MemberJurisdictionID: 'jur-a' }).ValidateAsync();
        expect(missing.Success).toBe(false);
        expect(missing.Errors[0]?.Message).toContain('required');

        const selfLoop = await makeEntity({ GroupJurisdictionID: 'JUR-A', MemberJurisdictionID: 'jur-a' }).ValidateAsync();
        expect(selfLoop.Success).toBe(false);
        expect(selfLoop.Errors[0]?.Message).toContain('member of itself');
        expect(selfLoop.Errors[0]?.Source).toBe('MemberJurisdictionID');

        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('fails closed when the metadata provider is unavailable or the edges cannot be read', async () => {
        const noProvider = await makeEntity({
            GroupJurisdictionID: 'jur-a',
            MemberJurisdictionID: 'jur-b',
            ProviderToUse: null,
        }).ValidateAsync();
        expect(noProvider.Success).toBe(false);
        expect(noProvider.Errors[0]?.Message).toContain('no metadata provider');

        mockEdges({ Success: false, ErrorMessage: 'DB offline', Results: [] });
        const onDbErr = await makeEntity({ GroupJurisdictionID: 'jur-a', MemberJurisdictionID: 'jur-b' }).ValidateAsync();
        expect(onDbErr.Success).toBe(false);
        expect(onDbErr.Errors[0]?.Message).toContain('DB offline');
    });

    it('rejects duplicate edges and multi-hop cycles, and allows valid edges', async () => {
        const runViewSpy = mockEdges({ Success: true, Results: existingEdges });

        const dup = await makeEntity({ GroupJurisdictionID: 'jur-eea', MemberJurisdictionID: 'jur-eu' }).ValidateAsync();
        expect(dup.Success).toBe(false);
        expect(dup.Errors[0]?.Message).toContain('already exists');

        const cycle = await makeEntity({ GroupJurisdictionID: 'jur-de', MemberJurisdictionID: 'jur-eea' }).ValidateAsync();
        expect(cycle.Success).toBe(false);
        expect(cycle.Errors[0]?.Message).toContain('cycle');

        const valid = await makeEntity({ GroupJurisdictionID: 'jur-eu', MemberJurisdictionID: 'jur-fr' }).ValidateAsync();
        expect(valid.Success).toBe(true);
        expect(valid.Errors).toHaveLength(0);

        expect(runViewSpy).toHaveBeenCalledTimes(3);
        expect(runViewSpy.mock.calls[0][0]).toMatchObject({ EntityName: 'MJ: Jurisdiction Members', BypassCache: true });
    });

    it('fast path: a saved row with neither jurisdiction column dirty never queries', async () => {
        const runViewSpy = mockEdges({ Success: true, Results: existingEdges });
        // Would be a duplicate of e1 if it were checked; the fast path must not even look.
        const untouched = makeEntity({
            ID: 'e9',
            IsSaved: true,
            GroupJurisdictionID: 'jur-eea',
            MemberJurisdictionID: 'jur-eu',
            DirtyFields: ['Comments'],
        });
        const result = await untouched.ValidateAsync();
        expect(result.Success).toBe(true);
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('a saved row is re-validated when either jurisdiction column is dirty, ignoring its own edge', async () => {
        const runViewSpy = mockEdges({ Success: true, Results: existingEdges });

        // e2 re-pointed so it closes a cycle: EEA -> EU and now EU -> EEA.
        const cycle = await makeEntity({
            ID: 'e2',
            IsSaved: true,
            GroupJurisdictionID: 'jur-eu',
            MemberJurisdictionID: 'jur-eea',
            DirtyFields: ['MemberJurisdictionID'],
        }).ValidateAsync();
        expect(cycle.Success).toBe(false);
        expect(cycle.Errors[0]?.Message).toContain('cycle');

        // e1 saved with its group column dirty but unchanged in value: not a duplicate of itself.
        const sameEdge = await makeEntity({
            ID: 'E1',
            IsSaved: true,
            GroupJurisdictionID: 'jur-eea',
            MemberJurisdictionID: 'jur-eu',
            DirtyFields: ['GroupJurisdictionID'],
        }).ValidateAsync();
        expect(sameEdge.Success).toBe(true);

        expect(runViewSpy).toHaveBeenCalledTimes(2);
    });
});
