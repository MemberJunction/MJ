import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { EntityInfo, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
    ComputeComponentFingerprintAsync,
    ComputeQueryFingerprintAsync,
} from '../../../custom/approvals';
import { QueryEngine } from '../../../engines/QueryEngine';
import type { MJGraphEntity } from '../../../generated/entity_subclasses';
import {
    type GraphDataProvider,
    type GraphProviderContext,
} from '../../../graph/BaseGraphEdgeProvider';
import { CanonMemberAdapterRegistry } from '../../../graph/canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from '../../../graph/canon-members/CoreCanonMemberAdapters';
import { ComponentMetadataEdgeProvider } from '../../../graph/providers/ComponentMetadataEdgeProvider';
import { ActionMetadataEdgeProvider } from '../../../graph/providers/ActionMetadataEdgeProvider';
import { AISkillMetadataEdgeProvider } from '../../../graph/providers/AISkillMetadataEdgeProvider';
import { FlowAgentEdgeProvider } from '../../../graph/providers/FlowAgentEdgeProvider';
import { TagEdgeProvider } from '../../../graph/providers/TagEdgeProvider';

const ENT_IDS = {
    Components: '10000000-0000-4000-8000-000000000001',
    Entities: '10000000-0000-4000-8000-000000000002',
    Queries: '10000000-0000-4000-8000-000000000003',
    Actions: '10000000-0000-4000-8000-000000000004',
    Skills: '10000000-0000-4000-8000-000000000005',
    Agents: '10000000-0000-4000-8000-000000000006',
    Tags: '10000000-0000-4000-8000-000000000007',
    Concepts: '10000000-0000-4000-8000-000000000008',
    Orders: '10000000-0000-4000-8000-000000000099',
};

const TEST_USER = { ID: '20000000-0000-4000-8000-000000000001', Name: 'Test User' } as UserInfo;
const TEST_GRAPH = {
    ID: '5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44',
    Name: 'MJ Canon',
    StaleMemberPolicy: 'Hide',
} as MJGraphEntity;

function makeEntities(): EntityInfo[] {
    return [
        { ID: ENT_IDS.Components, Name: 'MJ: Components' },
        { ID: ENT_IDS.Entities, Name: 'MJ: Entities' },
        { ID: ENT_IDS.Queries, Name: 'MJ: Queries' },
        { ID: ENT_IDS.Actions, Name: 'MJ: Actions' },
        { ID: ENT_IDS.Skills, Name: 'MJ: AI Skills' },
        { ID: ENT_IDS.Agents, Name: 'MJ: AI Agents' },
        { ID: ENT_IDS.Tags, Name: 'MJ: Tags' },
        { ID: ENT_IDS.Concepts, Name: 'MJ: Graph Concepts' },
        { ID: ENT_IDS.Orders, Name: 'Orders' },
    ] as EntityInfo[];
}

function makeProvider(runViewHandler: (params: RunViewParams) => RunViewResult): GraphDataProvider {
    const entities = makeEntities();
    return {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
        RunView: vi.fn(async (params: RunViewParams) => runViewHandler(params)),
        RunViews: vi.fn(async (list: RunViewParams[]) => list.map((p) => runViewHandler(p))),
        RunQuery: vi.fn(async () => ({ Success: true, Results: [] })),
    } as unknown as GraphDataProvider;
}

function ok(results: unknown[]): RunViewResult {
    return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 1, ErrorMessage: '' };
}

describe('Canon Wave 2 Slice 2.1 — U2 Derived Edge Providers & D22 Tags', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        LoadCoreCanonMemberAdapters();
    });

    it('ComponentMetadataEdgeProvider projects Reads (Entity & approved Query) and Composes, hiding stale/unapproved components (D20/D55)', async () => {
        const specApproved = JSON.stringify({
            dataRequirements: {
                entities: [{ name: 'Orders' }],
                queries: [{ name: 'ActiveOrdersQuery' }],
            },
        });
        const approvedFp = await ComputeComponentFingerprintAsync({ Specification: specApproved, Version: '1.0.0' });
        const compApprovedId = '30000000-0000-4000-8000-000000000001';
        const compDepId = '30000000-0000-4000-8000-000000000002';
        const compStaleId = '30000000-0000-4000-8000-000000000003';
        const compNoFpId = '30000000-0000-4000-8000-000000000004';
        const queryId = '30000000-0000-4000-8000-000000000010';

        const queryFp = await ComputeQueryFingerprintAsync(
            { SQL: 'SELECT 1', UsesTemplate: false, ExternalDataSourceID: null },
            { SQLs: [], Parameters: [] },
        );
        vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue([
            {
                ID: queryId,
                Name: 'ActiveOrdersQuery',
                CategoryPath: 'Sales',
                Status: 'Approved',
                SQL: 'SELECT 1',
                UsesTemplate: false,
                ExternalDataSourceID: null,
                ApprovedFingerprint: queryFp,
                ApprovedAt: new Date('2026-01-01T00:00:00Z'),
                ApprovedByUserID: TEST_USER.ID,
                UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
            },
        ] as unknown as typeof QueryEngine.Instance.Queries);

        const compRows = [
            {
                ID: compApprovedId, Name: 'OrderDashboard', Title: 'Order Dashboard', Namespace: 'Sales',
                Status: 'Published', ApprovalStatus: 'Approved', ApprovedFingerprint: approvedFp,
                ApprovedAt: new Date('2026-01-01T00:00:00Z'), ApprovedByUserID: TEST_USER.ID,
                Specification: specApproved, Version: '1.0.0',
            },
            {
                ID: compDepId, Name: 'OrderCard', Title: 'Order Card', Namespace: 'Sales',
                Status: 'Published', ApprovalStatus: 'Approved', ApprovedFingerprint: null, // D55 unrecorded fp -> admitted!
                ApprovedAt: new Date('2026-01-01T00:00:00Z'), ApprovedByUserID: TEST_USER.ID,
                Specification: JSON.stringify({ dataRequirements: { entities: [] } }), Version: '1.0.0',
            },
            {
                ID: compStaleId, Name: 'StaleOrderChart', Title: 'Stale Chart', Namespace: 'Sales',
                Status: 'Published', ApprovalStatus: 'Approved', ApprovedFingerprint: 'deadbeef-mismatch',
                ApprovedAt: new Date('2026-01-01T00:00:00Z'), ApprovedByUserID: TEST_USER.ID,
                Specification: specApproved, Version: '1.0.0',
            },
            {
                ID: compNoFpId, Name: 'LegacyApprovedComp', Title: 'Legacy Comp', Namespace: 'Sales',
                Status: 'Published', ApprovalStatus: 'Approved', ApprovedFingerprint: null,
                ApprovedAt: new Date('2026-01-01T00:00:00Z'), ApprovedByUserID: TEST_USER.ID,
                Specification: JSON.stringify({ entityName: 'Orders' }), Version: '1.0.0',
            },
        ];

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: Components') return ok(compRows);
            if (params.EntityName === 'MJ: Component Dependencies') {
                return ok([{ ComponentID: compApprovedId, DependencyComponentID: compDepId }]);
            }
            return ok([]);
        });

        const edgeProvider = new ComponentMetadataEdgeProvider();
        const ctx: GraphProviderContext = { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider };

        // Inbound from Orders entity reaches OrderDashboard + LegacyApprovedComp, EXCLUDES StaleOrderChart (D20 Hide)
        const fromEntity = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            ctx,
        );
        expect(fromEntity.map((e) => e.Source.RecordID).sort()).toEqual([compApprovedId, compNoFpId].sort());
        expect(fromEntity.every((e) => e.TypeName === 'Reads' && e.Origin === 'Derived')).toBe(true);

        // Outbound from OrderDashboard reaches Orders (Reads), ActiveOrdersQuery (Reads), and OrderCard (Composes)
        const fromComp = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Components', RecordID: compApprovedId }], Direction: 'Out' },
            ctx,
        );
        expect(fromComp.some((e) => e.TypeName === 'Reads' && e.Target.EntityName === 'MJ: Entities' && e.Target.RecordID === ENT_IDS.Orders)).toBe(true);
        expect(fromComp.some((e) => e.TypeName === 'Reads' && e.Target.EntityName === 'MJ: Queries' && e.Target.RecordID === queryId)).toBe(true);
        expect(fromComp.some((e) => e.TypeName === 'Composes' && e.Target.EntityName === 'MJ: Components' && e.Target.RecordID === compDepId)).toBe(true);
    });

    it('ActionMetadataEdgeProvider enforces D53: admits Active hand-written Custom & approved Generated actions, drops unapproved code-bearing actions even if Type=Custom', async () => {
        const customActionId = '40000000-0000-4000-8000-000000000001';
        const approvedGenId = '40000000-0000-4000-8000-000000000002';
        const unapprovedSpoofedCustomId = '40000000-0000-4000-8000-000000000003';
        const disabledActionId = '40000000-0000-4000-8000-000000000004';

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: Entity Actions') {
                return ok([
                    { ID: 'ea-1', EntityID: ENT_IDS.Orders, ActionID: customActionId, Status: 'Active', Sequence: 1 },
                    { ID: 'ea-2', EntityID: ENT_IDS.Orders, ActionID: approvedGenId, Status: 'Active', Sequence: 2 },
                    { ID: 'ea-3', EntityID: ENT_IDS.Orders, ActionID: unapprovedSpoofedCustomId, Status: 'Active', Sequence: 3 },
                    { ID: 'ea-4', EntityID: ENT_IDS.Orders, ActionID: disabledActionId, Status: 'Active', Sequence: 4 },
                ]);
            }
            if (params.EntityName === 'MJ: Actions') {
                return ok([
                    { ID: customActionId, Name: 'Approve Order', Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending', CodeApprovedAt: null, CodeApprovedByUserID: null, ParentID: null, CompensationActionID: null },
                    { ID: approvedGenId, Name: 'Sync Order ERP', Status: 'Active', Type: 'Generated', Code: 'return true;', RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved', CodeApprovedAt: new Date(), CodeApprovedByUserID: TEST_USER.ID, ParentID: null, CompensationActionID: null },
                    // D53 bypass attempt: Type='Custom' but carries generated Code with CodeApprovalStatus='Pending'
                    { ID: unapprovedSpoofedCustomId, Name: 'Sneaky Code Action', Status: 'Active', Type: 'Custom', Code: 'eval(1)', RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending', CodeApprovedAt: null, CodeApprovedByUserID: null, ParentID: null, CompensationActionID: null },
                    { ID: disabledActionId, Name: 'Disabled Action', Status: 'Disabled', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved', CodeApprovedAt: null, CodeApprovedByUserID: null, ParentID: null, CompensationActionID: null },
                ]);
            }
            return ok([]);
        });

        const edgeProvider = new ActionMetadataEdgeProvider();
        const edges = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );

        expect(edges.map((e) => e.Source.RecordID).sort()).toEqual([customActionId, approvedGenId].sort());
        expect(edges.every((e) => e.TypeName === 'DependsOn' && e.InverseTypeName === 'RequiredBy' && e.Origin === 'Derived')).toBe(true);
    });

    it('AISkillMetadataEdgeProvider emits edges for Active skills with approved actions and excludes Deprecated/Pending skills by default', async () => {
        const activeSkillId = '50000000-0000-4000-8000-000000000001';
        const pendingSkillId = '50000000-0000-4000-8000-000000000002';
        const approvedActionId = '50000000-0000-4000-8000-000000000010';
        const unapprovedActionId = '50000000-0000-4000-8000-000000000011';

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: AI Skill Actions') {
                return ok([
                    { ID: 'sa-1', SkillID: activeSkillId, ActionID: approvedActionId, Role: 'Primary', ExposeToModel: true },
                    { ID: 'sa-2', SkillID: pendingSkillId, ActionID: approvedActionId, Role: 'Primary', ExposeToModel: true },
                    { ID: 'sa-3', SkillID: activeSkillId, ActionID: unapprovedActionId, Role: 'Helper', ExposeToModel: true },
                ]);
            }
            if (params.EntityName === 'MJ: AI Skills') {
                return ok([
                    { ID: activeSkillId, Name: 'Order Triage Skill', Status: 'Active', CanonApprovedAt: null, CanonApprovedByUserID: null },
                    { ID: pendingSkillId, Name: 'Draft Skill', Status: 'Pending', CanonApprovedAt: null, CanonApprovedByUserID: null },
                ]);
            }
            if (params.EntityName === 'MJ: Actions') {
                return ok([
                    { ID: approvedActionId, Name: 'Approve Order', Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved', CodeApprovedAt: null, CodeApprovedByUserID: null },
                    { ID: unapprovedActionId, Name: 'Unapproved Gen', Status: 'Active', Type: 'Generated', Code: 'x()', RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending', CodeApprovedAt: null, CodeApprovedByUserID: null },
                ]);
            }
            return ok([]);
        });

        const edgeProvider = new AISkillMetadataEdgeProvider();
        const edges = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Actions', RecordID: approvedActionId }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );
        expect(edges).toHaveLength(1);
        expect(edges[0].Source.RecordID).toBe(activeSkillId);
        expect(edges[0].Target.RecordID).toBe(approvedActionId);
        expect(edges[0].TypeName).toBe('DependsOn');
        expect(edges[0].Origin).toBe('Derived');
    });

    it('FlowAgentEdgeProvider projects Composes only for Active FlowAgentType agents and excludes Loop or Disabled agents', async () => {
        const flowTypeId = '60000000-0000-4000-8000-000000000001';
        const loopTypeId = '60000000-0000-4000-8000-000000000002';
        const activeFlowAgentId = '60000000-0000-4000-8000-000000000010';
        const loopAgentId = '60000000-0000-4000-8000-000000000011';
        const disabledFlowId = '60000000-0000-4000-8000-000000000012';
        const actionId = '60000000-0000-4000-8000-000000000020';

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: AI Agent Types') {
                return ok([{ ID: flowTypeId, Name: 'Flow', DriverClass: 'FlowAgentType' }]);
            }
            if (params.EntityName === 'MJ: AI Agent Steps') {
                return ok([
                    { ID: 'st-1', AgentID: activeFlowAgentId, Name: 'Run Approval', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                    { ID: 'st-2', AgentID: loopAgentId, Name: 'Loop Step', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                    { ID: 'st-3', AgentID: disabledFlowId, Name: 'Old Step', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                ]);
            }
            if (params.EntityName === 'MJ: AI Agents') {
                return ok([
                    { ID: activeFlowAgentId, Name: 'Order Fulfillment Flow', TypeID: flowTypeId, Status: 'Active' },
                    { ID: loopAgentId, Name: 'General Chat Loop', TypeID: loopTypeId, Status: 'Active' },
                    { ID: disabledFlowId, Name: 'Retired Flow', TypeID: flowTypeId, Status: 'Disabled' },
                ]);
            }
            if (params.EntityName === 'MJ: Actions') {
                return ok([
                    { ID: actionId, Name: 'Approve Order', Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved', CodeApprovedAt: null, CodeApprovedByUserID: null },
                ]);
            }
            return ok([]);
        });

        const edgeProvider = new FlowAgentEdgeProvider();
        const edges = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Actions', RecordID: actionId }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );

        expect(edges).toHaveLength(1);
        expect(edges[0].Source.RecordID).toBe(activeFlowAgentId);
        expect(edges[0].Target.RecordID).toBe(actionId);
        expect(edges[0].TypeName).toBe('Composes');
        expect(edges[0].InverseTypeName).toBe('Composed Into');
        expect(edges[0].Origin).toBe('Derived');
    });

    it('TagEdgeProvider emits derived Tagged edges for Active tags only and never registers MJ: Tags as a Canon member (D22)', async () => {
        const conceptId = '70000000-0000-4000-8000-000000000001';
        const activeTagId = '70000000-0000-4000-8000-000000000010';
        const deprecatedTagId = '70000000-0000-4000-8000-000000000011';

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: Tagged Items') {
                return ok([
                    { ID: 'ti-1', TagID: activeTagId, EntityID: ENT_IDS.Concepts, RecordID: conceptId, Weight: 0.9, Entity: 'MJ: Graph Concepts' },
                    { ID: 'ti-2', TagID: deprecatedTagId, EntityID: ENT_IDS.Concepts, RecordID: conceptId, Weight: 0.8, Entity: 'MJ: Graph Concepts' },
                ]);
            }
            if (params.EntityName === 'MJ: Tags') {
                return ok([
                    { ID: activeTagId, Name: 'finance', DisplayName: 'Finance', Status: 'Active' },
                    { ID: deprecatedTagId, Name: 'legacy', DisplayName: 'Legacy', Status: 'Deprecated' },
                ]);
            }
            return ok([]);
        });

        // D22: tags are NEVER Canon members
        expect(CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Tags')).toBeNull();

        const edgeProvider = new TagEdgeProvider();
        const edges = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Graph Concepts', RecordID: conceptId }], Direction: 'Out' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );

        expect(edges).toHaveLength(1);
        expect(edges[0].TypeName).toBe('Tagged');
        expect(edges[0].InverseTypeName).toBe('Tags');
        expect(edges[0].Origin).toBe('Derived');
        expect(edges[0].Source.RecordID).toBe(conceptId);
        expect(edges[0].Target.EntityName).toBe('MJ: Tags');
        expect(edges[0].Target.RecordID).toBe(activeTagId);
        expect(edges[0].Weight).toBe(0.9);
    });
});
