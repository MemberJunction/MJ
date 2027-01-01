import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WellKnownUserSource, type EntityInfo, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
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
import { GraphEngine } from '../../../graph/GraphEngine';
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
const SYSTEM_USER = { ID: '20000000-0000-4000-8000-000000000000', Name: 'MJ System', Type: 'Owner' } as UserInfo;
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
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
        LoadCoreCanonMemberAdapters();
        GraphEngine.Instance.InvalidateComponentReadIndex();
        GraphEngine.Instance.InvalidateFlowAgentTypeCache();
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
            if (params.EntityName === 'MJ: AI Skill Permissions') {
                return ok([
                    { ID: 'sp-active', SkillID: activeSkillId, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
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
                    { ID: activeFlowAgentId, Name: 'Order Fulfillment Flow', TypeID: flowTypeId, Status: 'Active', IsRestricted: false, OwnerUserID: null, BaseAgentID: null },
                    { ID: loopAgentId, Name: 'General Chat Loop', TypeID: loopTypeId, Status: 'Active', IsRestricted: false, OwnerUserID: null, BaseAgentID: null },
                    { ID: disabledFlowId, Name: 'Retired Flow', TypeID: flowTypeId, Status: 'Disabled', IsRestricted: false, OwnerUserID: null, BaseAgentID: null },
                ]);
            }
            if (params.EntityName === 'MJ: AI Agent Permissions') {
                return ok([
                    { ID: 'ap-active', AgentID: activeFlowAgentId, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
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

    it('Finding 230: ComponentMetadataEdgeProvider reaches components past the 200th row and refreshes on index invalidation', async () => {
        const targetCompId = '30000000-0000-4000-8000-000000000215';
        const compRows: Array<Record<string, unknown>> = [];
        for (let i = 1; i <= 215; i++) {
            const hex = String(i).padStart(12, '0');
            const id = `30000000-0000-4000-8000-${hex}`;
            const spec = i === 215 ? JSON.stringify({ dataRequirements: { entities: [{ name: 'Orders' }] } }) : JSON.stringify({ dataRequirements: { entities: [] } });
            compRows.push({
                ID: id,
                Name: `Comp_${i}`,
                Title: `Comp ${i}`,
                Namespace: 'Scale',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: null,
                ApprovedAt: new Date('2026-01-01T00:00:00Z'),
                ApprovedByUserID: TEST_USER.ID,
                Specification: spec,
                Version: '1.0.0',
            });
        }

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: Components') {
                // Respect StartRow/MaxRows paging and [ID] IN (...) filters
                const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                let rows = compRows;
                if (filter.includes('[ID] IN')) {
                    const wanted = new Set(Array.from(filter.matchAll(/'([^']+)'/g)).map((m) => m[1].toLowerCase()));
                    rows = compRows.filter((r) => wanted.has(String(r.ID).toLowerCase()));
                } else {
                    const start = params.StartRow ?? 0;
                    const max = params.MaxRows ?? 200;
                    rows = compRows.slice(start, start + max);
                }
                return ok(rows);
            }
            return ok([]);
        });

        const edgeProvider = new ComponentMetadataEdgeProvider();
        const ctx: GraphProviderContext = { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider };
        const edges = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            ctx,
        );
        expect(edges.map((e) => e.Source.RecordID)).toEqual([targetCompId]);

        // After changing spec and invalidating the read index, new entity reference is picked up
        compRows[214] = { ...compRows[214], Specification: JSON.stringify({ dataRequirements: { entities: [] } }) };
        GraphEngine.Instance.InvalidateComponentReadIndex();
        const afterInvalidate = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            ctx,
        );
        expect(afterInvalidate).toHaveLength(0);
    });

    it('Finding 231: FlowAgentEdgeProvider hides IsRestricted, ACL-denied, and other-user derived agents; AISkillMetadataEdgeProvider hides ACL-denied skills', async () => {
        const flowTypeId = '60000000-0000-4000-8000-000000000001';
        const openAgentId = '60000000-0000-4000-8000-000000000030';
        const restrictedAgentId = '60000000-0000-4000-8000-000000000031';
        const aclDeniedAgentId = '60000000-0000-4000-8000-000000000032';
        const derivedOtherOwnerId = '60000000-0000-4000-8000-000000000033';
        const openSkillId = '50000000-0000-4000-8000-000000000030';
        const aclDeniedSkillId = '50000000-0000-4000-8000-000000000031';
        const actionId = '60000000-0000-4000-8000-000000000040';
        const otherUserId = '20000000-0000-4000-8000-000000000099';

        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: AI Agent Types') {
                return ok([{ ID: flowTypeId, Name: 'Flow', DriverClass: 'FlowAgentType' }]);
            }
            if (params.EntityName === 'MJ: AI Agent Steps') {
                return ok([
                    { ID: 'st-open', AgentID: openAgentId, Name: 'Open', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                    { ID: 'st-res', AgentID: restrictedAgentId, Name: 'Restricted', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                    { ID: 'st-acl', AgentID: aclDeniedAgentId, Name: 'ACL Denied', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                    { ID: 'st-der', AgentID: derivedOtherOwnerId, Name: 'Derived', StepType: 'Action', ActionID: actionId, SubAgentID: null, Status: 'Active' },
                ]);
            }
            if (params.EntityName === 'MJ: AI Agents') {
                return ok([
                    { ID: openAgentId, Name: 'Open Flow', TypeID: flowTypeId, Status: 'Active', IsRestricted: false, OwnerUserID: null, BaseAgentID: null },
                    { ID: restrictedAgentId, Name: 'Secret Restricted Flow', TypeID: flowTypeId, Status: 'Active', IsRestricted: true, OwnerUserID: TEST_USER.ID, BaseAgentID: null },
                    { ID: aclDeniedAgentId, Name: 'Executive Only Flow', TypeID: flowTypeId, Status: 'Active', IsRestricted: false, OwnerUserID: otherUserId, BaseAgentID: null },
                    { ID: derivedOtherOwnerId, Name: 'Personal Derived Flow', TypeID: flowTypeId, Status: 'Active', IsRestricted: false, OwnerUserID: otherUserId, BaseAgentID: openAgentId },
                ]);
            }
            if (params.EntityName === 'MJ: AI Agent Permissions') {
                return ok([
                    { ID: 'ap-open', AgentID: openAgentId, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
                    { ID: 'ap-1', AgentID: aclDeniedAgentId, Type: 'User', UserID: otherUserId, RoleID: null, CanView: true, CanRun: false, CanEdit: false, CanDelete: false },
                ]);
            }
            if (params.EntityName === 'MJ: AI Skill Actions') {
                return ok([
                    { ID: 'sa-open', SkillID: openSkillId, ActionID: actionId, Role: 'Primary', ExposeToModel: true },
                    { ID: 'sa-denied', SkillID: aclDeniedSkillId, ActionID: actionId, Role: 'Primary', ExposeToModel: true },
                ]);
            }
            if (params.EntityName === 'MJ: AI Skills') {
                return ok([
                    { ID: openSkillId, Name: 'Open Skill', Status: 'Active', CreatedByUserID: null, CanonApprovedAt: null, CanonApprovedByUserID: null },
                    { ID: aclDeniedSkillId, Name: 'Private Exec Skill', Status: 'Active', CreatedByUserID: otherUserId, CanonApprovedAt: null, CanonApprovedByUserID: null },
                ]);
            }
            if (params.EntityName === 'MJ: AI Skill Permissions') {
                return ok([
                    { ID: 'sp-open', SkillID: openSkillId, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
                    { ID: 'sp-1', SkillID: aclDeniedSkillId, Type: 'User', UserID: otherUserId, RoleID: null, CanView: true, CanRun: false, CanEdit: false, CanDelete: false },
                ]);
            }
            if (params.EntityName === 'MJ: Actions') {
                return ok([
                    { ID: actionId, Name: 'Approve Order', Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved', CodeApprovedAt: null, CodeApprovedByUserID: null },
                ]);
            }
            return ok([]);
        });

        const flowProvider = new FlowAgentEdgeProvider();
        const flowEdges = await flowProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Actions', RecordID: actionId }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );
        expect(flowEdges.map((e) => e.Source.RecordID)).toEqual([openAgentId]);
        expect(JSON.stringify(flowEdges)).not.toContain('Secret Restricted Flow');
        expect(JSON.stringify(flowEdges)).not.toContain('Executive Only Flow');
        expect(JSON.stringify(flowEdges)).not.toContain('Personal Derived Flow');

        const skillProvider = new AISkillMetadataEdgeProvider();
        const skillEdges = await skillProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Actions', RecordID: actionId }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );
        expect(skillEdges.map((e) => e.Source.RecordID)).toEqual([openSkillId]);
        expect(JSON.stringify(skillEdges)).not.toContain('Private Exec Skill');
    });

    it('Finding 234: TagEdgeProvider inward expansion from a tag emits Canon member entities only and excludes non-member business records', async () => {
        const tagId = '70000000-0000-4000-8000-000000000020';
        const conceptId = '70000000-0000-4000-8000-000000000021';
        const orderRecordId = '70000000-0000-4000-8000-000000000022';

        const capturedFilters: string[] = [];
        const provider = makeProvider((params) => {
            if (params.EntityName === 'MJ: Tagged Items') {
                capturedFilters.push(typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');
                return ok([
                    { ID: 'ti-concept', TagID: tagId, EntityID: ENT_IDS.Concepts, RecordID: conceptId, Weight: 0.9, Entity: 'MJ: Graph Concepts' },
                    { ID: 'ti-order', TagID: tagId, EntityID: ENT_IDS.Orders, RecordID: orderRecordId, Weight: 0.9, Entity: 'Orders' },
                ]);
            }
            if (params.EntityName === 'MJ: Tags') {
                return ok([{ ID: tagId, Name: 'priority', DisplayName: 'Priority', Status: 'Active' }]);
            }
            return ok([]);
        });

        const tagProvider = new TagEdgeProvider();
        const inwardEdges = await tagProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Tags', RecordID: tagId }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: provider },
        );
        expect(inwardEdges).toHaveLength(1);
        expect(inwardEdges[0].Source.EntityName).toBe('MJ: Graph Concepts');
        expect(inwardEdges[0].Source.RecordID).toBe(conceptId);
        // SQL filter must scope EntityID to registered Canon member entities
        expect(capturedFilters[0]).toContain('[EntityID] IN');
        expect(capturedFilters[0]).not.toContain(ENT_IDS.Orders);
    });

    it('Finding 235 & 238: failed RunView logs via LogError and FlowAgentEdgeProvider caches MJ: AI Agent Types across hops', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const failingProvider = makeProvider(() => ({
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: 'simulated DB error',
            UserViewRunID: '',
        }));
        const actionProvider = new ActionMetadataEdgeProvider();
        const failedEdges = await actionProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: failingProvider },
        );
        expect(failedEdges).toEqual([]);
        expect(errSpy).toHaveBeenCalled();

        // Finding 238: FlowAgentType IDs queried once per provider across repeated hops
        let typeQueries = 0;
        const flowTypeId = '60000000-0000-4000-8000-000000000001';
        const cachingProvider = makeProvider((params) => {
            if (params.EntityName === 'MJ: AI Agent Types') {
                typeQueries++;
                return ok([{ ID: flowTypeId, Name: 'Flow', DriverClass: 'FlowAgentType' }]);
            }
            return ok([]);
        });
        const flowProvider = new FlowAgentEdgeProvider();
        const ctx: GraphProviderContext = { Graph: TEST_GRAPH, Config: {}, User: TEST_USER, Provider: cachingProvider };
        await flowProvider.GetEdges({ Nodes: [{ EntityName: 'MJ: Actions', RecordID: 'a-1' }], Direction: 'In' }, ctx);
        await flowProvider.GetEdges({ Nodes: [{ EntityName: 'MJ: Actions', RecordID: 'a-2' }], Direction: 'In' }, ctx);
        expect(typeQueries).toBe(1);
    });

    it('Finding 305: shares ComponentReadIndex and FlowAgentType cache across per-request providers as system user, backs off on failure, and enforces Specification FLS', async () => {
        const compId = '30000000-0000-4000-8000-000000000501';
        const flowTypeId = '60000000-0000-4000-8000-000000000501';
        const spec = JSON.stringify({ dataRequirements: { entities: [{ name: 'Orders' }] } });
        const callerA = { ID: '20000000-0000-4000-8000-0000000000a1', Name: 'Caller A' } as UserInfo;
        const callerB = { ID: '20000000-0000-4000-8000-0000000000b2', Name: 'Caller B' } as UserInfo;
        const flsDeniedReader = { ID: '20000000-0000-4000-8000-0000000000c3', Name: 'NoSpec Reader' } as UserInfo;

        const indexBuildUsers: Array<string | undefined> = [];
        const flowTypeBuildUsers: Array<string | undefined> = [];

        const makePerRequestProvider = (connString: string): GraphDataProvider => {
            const entities = makeEntities().map((e) =>
                e.Name === 'MJ: Components'
                    ? ({
                          ...e,
                          IsFieldReadableByUser: (field: string, u: UserInfo) =>
                              !(field.toLowerCase() === 'specification' && u.ID === flsDeniedReader.ID),
                      } as unknown as EntityInfo)
                    : e,
            );
            return {
                InstanceConnectionString: connString,
                Entities: entities,
                EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
                EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
                RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => {
                    if (params.EntityName === 'MJ: Components') {
                        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                        if (!filter.includes('[ID] IN')) {
                            indexBuildUsers.push(user?.ID);
                            return ok([{ ID: compId, Specification: spec }]);
                        }
                        // Reader load: FLS omits Specification for flsDeniedReader
                        return ok([
                            {
                                ID: compId,
                                Name: 'OrdersWidget',
                                Title: 'Orders Widget',
                                Namespace: 'Sales',
                                Status: 'Published',
                                ApprovalStatus: 'Approved',
                                ApprovedFingerprint: null,
                                ApprovedAt: new Date('2026-01-01T00:00:00Z'),
                                ApprovedByUserID: SYSTEM_USER.ID,
                                ...(user?.ID === flsDeniedReader.ID ? {} : { Specification: spec }),
                                Version: '1.0.0',
                            },
                        ]);
                    }
                    if (params.EntityName === 'MJ: AI Agent Types') {
                        flowTypeBuildUsers.push(user?.ID);
                        return ok([{ ID: flowTypeId, Name: 'Flow', DriverClass: 'FlowAgentType' }]);
                    }
                    return ok([]);
                }),
                RunViews: vi.fn(async () => []),
                RunQuery: vi.fn(async () => ({ Success: true, Results: [] })),
            } as unknown as GraphDataProvider;
        };

        // Two distinct per-request provider objects sharing the same InstanceConnectionString
        const reqProvider1 = makePerRequestProvider('mssql://prod-db:1433/mj');
        const reqProvider2 = makePerRequestProvider('mssql://prod-db:1433/mj');
        const reqProvider3 = makePerRequestProvider('mssql://prod-db:1433/mj');

        const compProvider = new ComponentMetadataEdgeProvider();
        const edgesA = await compProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: callerA, Provider: reqProvider1 },
        );
        const edgesB = await compProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: callerB, Provider: reqProvider2 },
        );
        expect(edgesA).toHaveLength(1);
        expect(edgesB).toHaveLength(1);
        // Index built ONCE across both per-request providers, strictly as SYSTEM_USER (never callerA)
        expect(indexBuildUsers).toEqual([SYSTEM_USER.ID]);

        // Reader denied Specification via FLS receives ZERO Reads edges (never leaks cached spec!)
        const edgesDenied = await compProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ENT_IDS.Orders }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: flsDeniedReader, Provider: reqProvider3 },
        );
        expect(edgesDenied).toHaveLength(0);
        expect(indexBuildUsers).toEqual([SYSTEM_USER.ID]);

        // FlowAgentType cache also shared across per-request providers and built ONCE as SYSTEM_USER
        const flowProvider = new FlowAgentEdgeProvider();
        await flowProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Actions', RecordID: 'a-1' }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: callerA, Provider: reqProvider1 },
        );
        await flowProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Actions', RecordID: 'a-2' }], Direction: 'In' },
            { Graph: TEST_GRAPH, Config: {}, User: callerB, Provider: reqProvider2 },
        );
        expect(flowTypeBuildUsers).toEqual([SYSTEM_USER.ID]);

        // Failure cooldown: failed build is NOT retried on every hop until invalidated
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        let failingAttempts = 0;
        const failingConnProvider = {
            ...makeProvider(() => {
                failingAttempts++;
                return {
                    Success: false,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: 'transient db outage',
                    UserViewRunID: '',
                };
            }),
            InstanceConnectionString: 'mssql://failing-db:1433/mj',
        } as GraphDataProvider;

        expect(await GraphEngine.Instance.GetComponentReadIndex(failingConnProvider, callerA)).toBeNull();
        expect(await GraphEngine.Instance.GetComponentReadIndex(failingConnProvider, callerB)).toBeNull();
        expect(failingAttempts).toBe(1);

        GraphEngine.Instance.InvalidateComponentReadIndex();
        expect(await GraphEngine.Instance.GetComponentReadIndex(failingConnProvider, callerA)).toBeNull();
        expect(failingAttempts).toBe(2);
        errSpy.mockRestore();
    });
});
