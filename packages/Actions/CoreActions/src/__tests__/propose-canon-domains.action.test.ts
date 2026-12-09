/**
 * ProposeCanonDomainsAction wraps CanonGraphEngine.ProposeDomainConcepts (read) and
 * SaveDomainProposals (write). The engine is stubbed; the writer is checked through what it is
 * asked to save, by spying on the engine-backed lookups it uses.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import {
    CanonGraphEngine,
    GraphEngine,
    type DomainProposal,
    type MJGraphAuthorityTierEntity,
    type MJGraphConceptTypeEntity,
    type MJGraphEdgeTypeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { ProposeCanonDomainsAction, type ProposeCanonDomainsActionResult } from '../custom/data/propose-canon-domains.action';

const caller = { ID: 'u-1', Name: 'User 1', UserRoles: [{ UserID: 'u-1', RoleID: 'r-1', Role: 'Curator' }] } as unknown as UserInfo;
const canon = { ID: 'g-canon', Name: 'MJ Canon', Status: 'Active' } as unknown as MJGraphEntity;
const proposal: DomainProposal = {
    Name: 'Deals domain',
    Description: 'Proposed by community detection',
    Cohesion: 0.8,
    Members: [
        { EntityID: 'e-1', EntityName: 'Sales: Deals', Confidence: 0.9 },
        { EntityID: 'e-2', EntityName: 'Sales: Deal Lines', Confidence: 1 },
        { EntityID: 'e-3', EntityName: 'Sales: Products', Confidence: 0.7 },
    ],
};

class TestableProposeCanonDomainsAction extends ProposeCanonDomainsAction {
    public async RunForTest(params: RunActionParams): Promise<ProposeCanonDomainsActionResult> {
        return this.InternalRunAction(params);
    }
}

/** A fake provider: entity lookups and entity objects that record their saves. */
function fakeProvider(saved: Array<Record<string, unknown>>, failOn?: string): RunActionParams['Provider'] {
    let seq = 0;
    return {
        EntityByName: (name: string) => ({ ID: `entity:${name}` }),
        EntityByID: (id: string) => ({ ID: id, Name: id }),
        RunView: async () => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        }),
        GetEntityObject: async (entityName: string) => {
            const row: Record<string, unknown> = { entityName };
            return Object.assign(row, {
                NewRecord: () => true,
                InnerLoad: async (key: { GetValueByIndex?: (idx: number) => unknown; KeyValuePairs?: Array<{ Value: unknown }> }) => {
                    const id = String(key.GetValueByIndex ? key.GetValueByIndex(0) : key.KeyValuePairs?.[0]?.Value ?? '');
                    const found = saved.find((s) => s['entityName'] === entityName && String(s['ID']) === id);
                    if (!found) {
                        return false;
                    }
                    Object.assign(row, found);
                    return true;
                },
                Save: async () => {
                    if (failOn && row['Name'] === failOn) {
                        return false;
                    }
                    row['ID'] = `id-${++seq}`;
                    saved.push({ ...row });
                    return true;
                },
                LatestResult: { CompleteMessage: 'permission denied' },
            });
        },
    } as unknown as RunActionParams['Provider'];
}

function run(params: Array<{ Name: string; Value: unknown }>, provider?: RunActionParams['Provider']): Promise<ProposeCanonDomainsActionResult> {
    return new TestableProposeCanonDomainsAction().RunForTest({
        ContextUser: caller,
        Provider: provider,
        Params: params.map((p) => ({ ...p, Type: 'Input' as const })),
    } as unknown as RunActionParams);
}

describe('ProposeCanonDomainsAction', () => {
    let proposeSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
            ID: 'u-sys',
            Name: 'System',
            Type: 'Owner',
            IsActive: true,
            UserRoles: [],
        } as unknown as UserInfo);
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((name: string) => (name.toLowerCase() === 'mj canon' ? canon : undefined));
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockImplementation(async (name: string) => (name.toLowerCase() === 'mj canon' ? canon : undefined));
        proposeSpy = vi.spyOn(CanonGraphEngine.Instance, 'ProposeDomainConcepts').mockResolvedValue([proposal]);
        vi.spyOn(GraphEngine.Instance, 'ConceptTypes', 'get').mockReturnValue([{ ID: 'ct-domain', Name: 'Domain' }] as unknown as MJGraphConceptTypeEntity[]);
        vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([{ ID: 'et-describes', Name: 'Describes', GraphID: null, DefaultWeight: 0.7 }] as unknown as MJGraphEdgeTypeEntity[]);
        vi.spyOn(GraphEngine.Instance, 'AuthorityTiers', 'get').mockReturnValue([{ ID: 'at-inferred', Name: 'Inferred' }] as unknown as MJGraphAuthorityTierEntity[]);
    });

    it('only returns proposals by default (dry run), passing the parsed options to the engine', async () => {
        const saved: Array<Record<string, unknown>> = [];
        const result = await run([{ Name: 'SchemaNames', Value: 'sales, support' }, { Name: 'MinClusterSize', Value: '4' }], fakeProvider(saved));
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(result.Message).toContain('Would propose 1 domain');
        expect(saved).toEqual([]);
        expect(proposeSpy.mock.calls[0][2]).toEqual({ SchemaNames: ['sales', 'support'], MinClusterSize: 4 });
    });

    it('writes a Proposed Domain concept, Inferred Proposed Describes edges, and linked ledger proposals when DryRun is false', async () => {
        const saved: Array<Record<string, unknown>> = [];
        const result = await run([{ Name: 'DryRun', Value: false }], fakeProvider(saved));
        expect(result.ConceptsCreated).toBe(1);
        expect(result.EdgesCreated).toBe(3);
        expect(result.ConceptProposalIDs).toHaveLength(1);
        expect(result.EdgeProposalIDs).toHaveLength(3);
        const concepts = saved.filter((r) => r['entityName'] === 'MJ: Graph Concepts');
        const edges = saved.filter((r) => r['entityName'] === 'MJ: Graph Edges');
        const ledgerProposals = saved.filter((r) => r['entityName'] === 'MJ: AI Agent Learning Cycle Proposals');
        const ledgerSources = saved.filter((r) => r['entityName'] === 'MJ: AI Agent Learning Cycle Proposal Sources');
        expect(concepts).toHaveLength(1);
        const conceptRow = concepts[0];
        expect(conceptRow).toMatchObject({
            entityName: 'MJ: Graph Concepts',
            Name: 'Deals domain',
            ConceptTypeID: 'ct-domain',
            AuthorityTierID: 'at-inferred',
            Status: 'Proposed',
            GraphID: 'g-canon',
        });
        expect(edges).toHaveLength(3);
        expect(edges[0]).toMatchObject({
            entityName: 'MJ: Graph Edges',
            EdgeTypeID: 'et-describes',
            SourceEntityID: 'entity:MJ: Entities',
            SourceRecordID: 'e-1',
            TargetEntityID: 'entity:MJ: Graph Concepts',
            TargetRecordID: conceptRow['ID'],
            Origin: 'Inferred',
            Status: 'Proposed',
            Confidence: 0.9,
            Weight: 0.7,
        });
        // 1 concept proposal + 3 edge proposals, each linked via AppliedGraphConceptID / AppliedGraphEdgeID
        expect(ledgerProposals).toHaveLength(4);
        expect(ledgerProposals[0]).toMatchObject({
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'DBAutoDoc',
            Status: 'Awaiting Approval',
            AppliedGraphConceptID: conceptRow['ID'],
        });
        expect(ledgerProposals.slice(1).map((p) => p['AppliedGraphEdgeID'])).toEqual(edges.map((e) => e['ID']));
        // 3 entity sources on the concept proposal + 2 sources per edge proposal (entity + concept) = 9
        expect(ledgerSources).toHaveLength(9);
    });

    it('surfaces a failed save with its message instead of reporting success', async () => {
        const result = await run([{ Name: 'DryRun', Value: false }], fakeProvider([], 'Deals domain'));
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('UNEXPECTED_ERROR');
        expect(result.ConceptsCreated).toBe(0);
        expect(result.EdgesCreated).toBe(0);
        expect(result.Message).toContain('permission denied');
    });

    it('reports partial ConceptsCreated and EdgesCreated counts when a later proposal in a batch fails', async () => {
        const secondProposal: DomainProposal = { ...proposal, Name: 'Orders domain' };
        proposeSpy.mockResolvedValue([proposal, secondProposal]);
        const saved: Array<Record<string, unknown>> = [];
        const params = [{ Name: 'DryRun', Value: false, Type: 'Input' as const }];
        const result = await new TestableProposeCanonDomainsAction().RunForTest({
            ContextUser: caller,
            Provider: fakeProvider(saved, 'Orders domain'),
            Params: params,
        } as unknown as RunActionParams);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('UNEXPECTED_ERROR');
        expect(result.ConceptsCreated).toBe(1);
        expect(result.EdgesCreated).toBe(3);
        expect(result.Message).toContain('1 concept and 3 edges saved before failure');
        expect(result.Message).toContain('permission denied');
        expect(params.find((p) => p.Name === 'ConceptsCreated')?.Value).toBe(1);
        expect(params.find((p) => p.Name === 'EdgesCreated')?.Value).toBe(3);
    });

    it('answers NO_PROPOSALS when there is nothing new, GRAPH_NOT_FOUND for an unknown graph, and fails closed visibly if system user is unavailable (Finding 655)', async () => {
        proposeSpy.mockResolvedValue([]);
        expect((await run([], fakeProvider([]))).ResultCode).toBe('NO_PROPOSALS');
        expect((await run([{ Name: 'GraphName', Value: 'Nope' }], fakeProvider([]))).ResultCode).toBe('GRAPH_NOT_FOUND');

        proposeSpy.mockResolvedValue([proposal]);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const failClosedSaved: Array<Record<string, unknown>> = [];
        const failClosed = await run([{ Name: 'DryRun', Value: false }], fakeProvider(failClosedSaved));
        expect(failClosed.Success).toBe(false);
        expect(failClosed.ResultCode).toBe('CONFIGURATION_ERROR');
        expect(failClosed.ConceptsCreated).toBe(0);
        expect(failClosed.EdgesCreated).toBe(0);
        expect(failClosedSaved).toHaveLength(0);
        expect(failClosed.Message).toMatch(/System user is unavailable/i);
        expect(failClosed.Message).toMatch(/Remedy:/i);
    });

    it('Finding 713: requires Use (Execute) permission on the target graph', async () => {
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser');
        await run([{ Name: 'DryRun', Value: true }], fakeProvider([]));
        expect(getGraphSpy).toHaveBeenLastCalledWith('MJ Canon', caller, undefined, expect.anything(), 'Execute');

        getGraphSpy.mockResolvedValueOnce(undefined);
        const deniedWrite = await run([{ Name: 'DryRun', Value: false }], fakeProvider([]));
        expect(getGraphSpy).toHaveBeenLastCalledWith('MJ Canon', caller, undefined, expect.anything(), 'Execute');
        expect(deniedWrite.Success).toBe(false);
        expect(deniedWrite.ResultCode).toBe('GRAPH_NOT_FOUND');
    });
});
