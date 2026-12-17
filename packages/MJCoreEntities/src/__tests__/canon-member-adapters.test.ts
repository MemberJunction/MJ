/**
 * Unit tests for Wave 1 Slice 1.1:
 * - BaseCanonMemberAdapter & CanonMemberAdapterRegistry (11 core adapters + override guard)
 * - Fingerprinted staleness detection across all 4 kinds (Queries, Components, User Views, Dashboards)
 * - Non-fingerprinted adapters across all 7 remaining F1 entity kinds
 * - D20 StaleMemberPolicy enforcement in ResolveStaleMemberPolicy, QueryMetadataEdgeProvider, and GraphEngine
 * - ApprovedSnapshot attachment + FLS/RLS/UserCanRun/access-policy non-widening
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EntityAlternateBaseViewInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
    ComputeComponentFingerprintAsync,
    ComputeDashboardFingerprintAsync,
    ComputeQueryFingerprintAsync,
    ComputeUserViewFingerprintAsync,
} from '../custom/approvals';
import type { MJGraphEntity } from '../generated/entity_subclasses';
import { CanonGraphEngine } from '../engines/CanonGraphEngine';
import { QueryEngine } from '../engines/QueryEngine';
import {
    ActionCanonMemberAdapter,
    AIAgentExampleCanonMemberAdapter,
    AIAgentNoteCanonMemberAdapter,
    AISkillCanonMemberAdapter,
    AlternateBaseViewCanonMemberAdapter,
    BaseCanonMemberAdapter,
    BaseGraphNodeAccessPolicy,
    CANON_STATES,
    CanonMemberAdapterRegistry,
    ComponentCanonMemberAdapter,
    CORE_CANON_MEMBER_ADAPTERS,
    DashboardCanonMemberAdapter,
    FormatStaleMemberWarning,
    GraphAccessPolicyRegistry,
    GraphConceptCanonMemberAdapter,
    GraphEdgeCanonMemberAdapter,
    GraphEngine,
    IsCanonStateAdmitted,
    IsGeneratedOrRuntimeAction,
    LoadCoreCanonMemberAdapters,
    LoadGraphEdgeProviders,
    NeutralGraphNodeLabel,
    QueryCanonMemberAdapter,
    QueryMetadataEdgeProvider,
    ResolveStaleMemberPolicy,
    UserViewCanonMemberAdapter,
    type CanonMemberEvaluation,
    type CanonMemberRecord,
    type GraphNodeAccessDecision,
    type GraphPolicyNode,
} from '../graph';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeFakeApprovedQuery,
    MakeFakeQueryDependencies,
    MakeFakeQueryEntities,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
    type FakeEntitySpec,
    type FakeRow,
} from './graph/graphTestFixtures';
import { Ctx } from './graph/providers/providerTestContext';

const CUSTOM_OPEN_APP_ENTITY = 'Custom: OpenApp Metrics';
const ID_USER_VIEW_META = '99999999-9999-4999-8999-999999999901';
const ID_RECORD_CHANGES_META = '99999999-9999-4999-8999-999999999902';
const ID_VIEW_AR = '99999999-9999-4999-8999-999999999911';
const ID_VIEW_HIDDEN = '99999999-9999-4999-8999-999999999912';

class FakeExternalOpenAppAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return CUSTOM_OPEN_APP_ENTITY;
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        const status = 'Status' in record && typeof record.Status === 'string' ? record.Status : '';
        return {
            State: status === 'Approved' ? 'Approved' : 'Draft',
            IsFingerprinted: false,
            ApprovedAt: null,
            ApprovedByUserID: null,
            ApprovedFingerprint: null,
        };
    }
}

class UnauthorizedCoreOverrideAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Queries';
    }

    public override async Evaluate(): Promise<CanonMemberEvaluation> {
        return { State: 'Approved', IsFingerprinted: false };
    }
}

function extendedSpecs(
    overrides?: Record<string, { ReadRoles?: 'all' | string[]; DeniedReadFieldsByRole?: Record<string, string[]> }>,
): FakeEntitySpec[] {
    return [
        ...StandardEntitySpecs(overrides),
        {
            ID: ID_USER_VIEW_META,
            Name: 'MJ: User Views',
            NameField: 'Name',
            Fields: [
                { ID: 'uv-f-id', Name: 'ID' },
                { ID: 'uv-f-name', Name: 'Name' },
                { ID: 'uv-f-status', Name: 'ApprovalStatus' },
                { ID: 'uv-f-fp', Name: 'ApprovedFingerprint' },
                { ID: 'uv-f-at', Name: 'ApprovedAt' },
                { ID: 'uv-f-by', Name: 'ApprovedByUserID' },
                { ID: 'uv-f-entity', Name: 'EntityID' },
                { ID: 'uv-f-where', Name: 'WhereClause' },
                { ID: 'uv-f-cwhere', Name: 'CustomWhereClause' },
                { ID: 'uv-f-swhere', Name: 'SmartFilterWhereClause' },
                { ID: 'uv-f-props', Name: 'Properties' },
                { ID: 'uv-f-ds', Name: 'DisplayState' },
            ],
            Rule: overrides?.['MJ: User Views'] ?? { ReadRoles: 'all' },
        },
        {
            ID: ID_RECORD_CHANGES_META,
            Name: 'MJ: Record Changes',
            Fields: [
                { ID: 'rc-f-id', Name: 'ID' },
                { ID: 'rc-f-eid', Name: 'EntityID' },
                { ID: 'rc-f-rid', Name: 'RecordID' },
                { ID: 'rc-f-json', Name: 'FullRecordJSON' },
                { ID: 'rc-f-status', Name: 'Status' },
                { ID: 'rc-f-at', Name: 'ChangedAt' },
            ],
            Rule: { ReadRoles: 'all' },
        },
    ];
}

const analyst = MakeUser('u-analyst', ['Analyst']);
const intern = MakeUser('u-intern', ['Intern']);
const sharedProvider = new FakeGraphProvider();

describe('Canon Member Adapters & D20 Stale Policy (Slice 1.1)', () => {
    beforeEach(() => {
        LoadCoreCanonMemberAdapters();
        LoadGraphEdgeProviders();
    });

    describe('AC-1.1-1: Registry retention & core override guards', () => {
        it('retains and registers all 11 F1 entity kinds with expected fingerprinting flags', () => {
            expect(CORE_CANON_MEMBER_ADAPTERS).toHaveLength(11);
            expect(CANON_STATES).toEqual(['Draft', 'Proposed', 'Approved', 'Stale', 'Deprecated', 'Rejected']);

            const expectedFingerprinted = new Set([
                'MJ: Queries',
                'MJ: Components',
                'MJ: User Views',
                'MJ: Dashboards',
            ]);
            const registeredCoreNames = CanonMemberAdapterRegistry.Instance.GetCoreEntityNames();
            expect(registeredCoreNames).toHaveLength(11);

            for (const entry of CORE_CANON_MEMBER_ADAPTERS) {
                expect(CanonMemberAdapterRegistry.Instance.IsCoreEntityKey(entry.EntityName)).toBe(true);
                expect(CanonMemberAdapterRegistry.Instance.IsCoreEntityKey(`  ${entry.EntityName.toLowerCase()}  `)).toBe(true);
                const resolved = CanonMemberAdapterRegistry.Instance.GetAdapter(entry.EntityName);
                expect(resolved).toBeInstanceOf(entry.AdapterClass);
                expect(resolved?.IsFingerprinted).toBe(expectedFingerprinted.has(entry.EntityName));
            }
            expect(CanonMemberAdapterRegistry.Instance.GetCoreOverrideViolations()).toEqual([]);
            expect(() => CanonMemberAdapterRegistry.Instance.AssertNoCoreOverrides()).not.toThrow();
        });

        it('rejects external adapters targeting any built-in core entity key while allowing custom Open App entities', async () => {
            expect(() => CanonMemberAdapterRegistry.Instance.RegisterExternalAdapter('MJ: Queries', UnauthorizedCoreOverrideAdapter)).toThrow(
                /cannot override core Canon member adapter/i,
            );
            expect(() => CanonMemberAdapterRegistry.Instance.RegisterExternalAdapter('  mj: user views ', UnauthorizedCoreOverrideAdapter)).toThrow(
                /cannot override core Canon member adapter/i,
            );
            expect(() => CanonMemberAdapterRegistry.Instance.RegisterExternalAdapter('', FakeExternalOpenAppAdapter)).toThrow(
                /entityName is required/i,
            );

            CanonMemberAdapterRegistry.Instance.RegisterExternalAdapter(CUSTOM_OPEN_APP_ENTITY, FakeExternalOpenAppAdapter);
            const custom = CanonMemberAdapterRegistry.Instance.GetAdapter(CUSTOM_OPEN_APP_ENTITY);
            expect(custom).toBeInstanceOf(FakeExternalOpenAppAdapter);
            expect((await custom!.Evaluate({ Status: 'Approved' })).State).toBe('Approved');
        });

        it('detects direct ClassFactory priority overrides of core entity keys', () => {
            const realGetAll = MJGlobal.Instance.ClassFactory.GetAllRegistrations.bind(MJGlobal.Instance.ClassFactory);
            const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((base) => {
                const regs = realGetAll(base);
                if (base === BaseCanonMemberAdapter) {
                    return [
                        ...regs,
                        {
                            BaseClass: BaseCanonMemberAdapter,
                            SubClass: UnauthorizedCoreOverrideAdapter,
                            Key: 'MJ: Queries',
                            Priority: 99,
                            RootClass: BaseCanonMemberAdapter,
                        },
                    ];
                }
                return regs;
            });

            try {
                const violations = CanonMemberAdapterRegistry.Instance.GetCoreOverrideViolations();
                expect(violations).toHaveLength(1);
                expect(violations[0]).toMatchObject({
                    EntityName: 'MJ: Queries',
                    CoreClassName: 'QueryCanonMemberAdapter',
                    RegisteredClassName: 'UnauthorizedCoreOverrideAdapter',
                    Priority: 99,
                });
                expect(() => CanonMemberAdapterRegistry.Instance.AssertNoCoreOverrides()).toThrow(/UnauthorizedCoreOverrideAdapter/);
            } finally {
                spy.mockRestore();
            }
        });
    });

    describe('AC-1.1-2: All 4 fingerprinted kinds detect Approved -> Stale -> Approved', () => {
        it('detects staleness and re-approval/restoration for MJ: Queries', async () => {
            const adapter = new QueryCanonMemberAdapter();
            const originalSql = 'SELECT COUNT(*) FROM vwInvoices WHERE Status = \'Open\'';
            const fp1 = await ComputeQueryFingerprintAsync(
                { SQL: originalSql, UsesTemplate: false, ExternalDataSourceID: null },
                { Parameters: [], SQLs: [] },
            );

            const approvedRow: FakeRow = {
                ID: IDS.QueryArAging,
                Name: 'AR Aging',
                Status: 'Approved',
                ApprovedFingerprint: fp1,
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                SQL: originalSql,
                UsesTemplate: false,
                ExternalDataSourceID: null,
            };
            const evalApproved = await adapter.Evaluate(approvedRow, { QueryRows: { Parameters: [], SQLs: [] } });
            expect(evalApproved.State).toBe('Approved');
            expect(evalApproved.IsFingerprinted).toBe(true);
            expect(evalApproved.StaleWarning).toBeUndefined();

            // Mutate SQL without re-approving
            const editedSql = 'SELECT SUM(Total) FROM vwInvoices WHERE Status = \'Open\'';
            const evalStale = await adapter.Evaluate({ ...approvedRow, SQL: editedSql }, { QueryRows: { Parameters: [], SQLs: [] } });
            expect(evalStale.State).toBe('Stale');
            expect(evalStale.StaleWarning).toContain('MJ: Queries');
            expect(evalStale.StaleWarning).toContain('AR Aging');

            // Restoration returns to Approved
            const evalRestored = await adapter.Evaluate(approvedRow, { QueryRows: { Parameters: [], SQLs: [] } });
            expect(evalRestored.State).toBe('Approved');

            // Re-approval with new fingerprint returns to Approved
            const fp2 = await ComputeQueryFingerprintAsync(
                { SQL: editedSql, UsesTemplate: false, ExternalDataSourceID: null },
                { Parameters: [], SQLs: [] },
            );
            const evalReapproved = await adapter.Evaluate(
                { ...approvedRow, SQL: editedSql, ApprovedFingerprint: fp2 },
                { QueryRows: { Parameters: [], SQLs: [] } },
            );
            expect(evalReapproved.State).toBe('Approved');
        });

        it('detects staleness and re-approval/restoration for MJ: Components', async () => {
            const adapter = new ComponentCanonMemberAdapter();
            const specV1 = JSON.stringify({ name: 'RevenueCard', version: '1.0.0', template: '<div>{{revenue}}</div>' });
            const specV2 = JSON.stringify({ name: 'RevenueCard', version: '1.0.0', template: '<div>{{netRevenue}}</div>' });
            const fp1 = await ComputeComponentFingerprintAsync({ Specification: specV1, Version: '1.0.0' });
            const fp2 = await ComputeComponentFingerprintAsync({ Specification: specV2, Version: '1.0.0' });

            const baseRow: FakeRow = {
                Name: 'RevenueCard',
                Title: 'Revenue Card',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: fp1,
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                Specification: specV1,
                Version: '1.0.0',
            };

            expect((await adapter.Evaluate(baseRow)).State).toBe('Approved');
            const stale = await adapter.Evaluate({ ...baseRow, Specification: specV2 });
            expect(stale.State).toBe('Stale');
            expect(stale.StaleWarning).toContain('Revenue Card');
            expect((await adapter.Evaluate({ ...baseRow, Specification: specV2, ApprovedFingerprint: fp2 })).State).toBe('Approved');
            expect((await adapter.Evaluate({ ...baseRow, Status: 'Deprecated' })).State).toBe('Deprecated');
            expect((await adapter.Evaluate({ ...baseRow, ApprovalStatus: 'Pending' })).State).toBe('Proposed');
        });

        it('detects staleness and re-approval/restoration for MJ: User Views (including DisplayState AlternateBaseView edits)', async () => {
            const adapter = new UserViewCanonMemberAdapter();
            const displayV1 = JSON.stringify({ AlternateBaseView: 'OpenInvoicesView' });
            const displayV2 = JSON.stringify({ AlternateBaseView: 'ClosedInvoicesView' });
            const fp1 = await ComputeUserViewFingerprintAsync({
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                AlternateBaseView: 'OpenInvoicesView',
            });
            const fp2 = await ComputeUserViewFingerprintAsync({
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                AlternateBaseView: 'ClosedInvoicesView',
            });

            const baseRow: FakeRow = {
                Name: 'Open Invoices',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: fp1,
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                DisplayState: displayV1,
            };

            expect((await adapter.Evaluate(baseRow)).State).toBe('Approved');
            const stale = await adapter.Evaluate({ ...baseRow, DisplayState: displayV2 });
            expect(stale.State).toBe('Stale');
            expect(stale.StaleWarning).toContain('Open Invoices');
            expect((await adapter.Evaluate({ ...baseRow, DisplayState: displayV2, ApprovedFingerprint: fp2 })).State).toBe('Approved');
            expect((await adapter.Evaluate(baseRow)).State).toBe('Approved');
            expect((await adapter.Evaluate({ ...baseRow, ApprovalStatus: 'Rejected' })).State).toBe('Rejected');
        });

        it('detects staleness and re-approval/restoration for MJ: Dashboards', async () => {
            const adapter = new DashboardCanonMemberAdapter();
            const uiV1 = JSON.stringify({ layout: 'grid', widgets: ['kpi-ar'] });
            const uiV2 = JSON.stringify({ layout: 'grid', widgets: ['kpi-ar', 'kpi-cash'] });
            const fp1 = await ComputeDashboardFingerprintAsync({
                Type: 'Config',
                UIConfigDetails: uiV1,
                Code: null,
                DriverClass: null,
            });
            const fp2 = await ComputeDashboardFingerprintAsync({
                Type: 'Config',
                UIConfigDetails: uiV2,
                Code: null,
                DriverClass: null,
            });

            const baseRow: FakeRow = {
                Name: 'Finance Overview',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: fp1,
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                Type: 'Config',
                UIConfigDetails: uiV1,
                Code: null,
                DriverClass: null,
            };

            expect((await adapter.Evaluate(baseRow)).State).toBe('Approved');
            const stale = await adapter.Evaluate({ ...baseRow, UIConfigDetails: uiV2 });
            expect(stale.State).toBe('Stale');
            expect(stale.StaleWarning).toContain('Finance Overview');
            expect((await adapter.Evaluate({ ...baseRow, UIConfigDetails: uiV2, ApprovedFingerprint: fp2 })).State).toBe('Approved');
            expect((await adapter.Evaluate({ ...baseRow, ApprovalStatus: null })).State).toBe('Draft');
        });

        it('maps all 7 non-fingerprinted core entities across their lifecycle states (including D53 action rule and D54 note rule)', async () => {
            // Decision D53: IsGeneratedOrRuntimeAction single test
            expect(IsGeneratedOrRuntimeAction({ Type: 'Custom', Code: null, RuntimeActionConfiguration: null })).toBe(false);
            expect(IsGeneratedOrRuntimeAction({ Type: 'Custom', Code: '   ', RuntimeActionConfiguration: '' })).toBe(false);
            expect(IsGeneratedOrRuntimeAction({ Type: 'Generated', Code: null, RuntimeActionConfiguration: null })).toBe(true);
            expect(IsGeneratedOrRuntimeAction({ Type: 'Runtime', Code: null, RuntimeActionConfiguration: null })).toBe(true);
            expect(IsGeneratedOrRuntimeAction({ Type: 'Custom', Code: 'return { Success: true };', RuntimeActionConfiguration: null })).toBe(true);
            expect(IsGeneratedOrRuntimeAction({ Type: 'Custom', Code: null, RuntimeActionConfiguration: '{"limits":{"maxMemoryMB":64}}' })).toBe(true);

            const actionAdapter = new ActionCanonMemberAdapter();
            // Hand-written Custom action with no stored code or runtime config is a member when Active
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending' })).State).toBe('Approved');
            // Generated action with pending code flipped to Type='Custom' is NOT a member (D53)
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: 'return 1;', RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending' })).State).toBe('Proposed');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: '{"limits":{}}', CodeApprovalStatus: 'Pending' })).State).toBe('Proposed');
            // Generated/Runtime actions require CodeApprovalStatus === 'Approved'
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Generated', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved' })).State).toBe('Approved');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Generated', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending' })).State).toBe('Proposed');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Runtime', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending' })).State).toBe('Proposed');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Runtime', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved' })).State).toBe('Approved');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: 'return 1;', RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved' })).State).toBe('Approved');
            // D53: a hand-written Custom action (no code, no runtime config) is a member when Active, whatever CodeApprovalStatus says
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Rejected' })).State).toBe('Approved');
            expect((await actionAdapter.Evaluate({ Status: 'Disabled', Type: 'Generated', Code: null, RuntimeActionConfiguration: null, CodeApprovalStatus: 'Approved' })).State).toBe('Deprecated');
            // Finding 52: a snapshot row from which FLS omitted a required key (absent, not null) fails closed
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', RuntimeActionConfiguration: null, CodeApprovalStatus: 'Pending' })).State).toBe('Proposed');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: null, CodeApprovalStatus: 'Pending' })).State).toBe('Proposed');
            expect((await actionAdapter.Evaluate({ Status: 'Active', Type: 'Custom', Code: null, RuntimeActionConfiguration: null })).State).toBe('Proposed');

            const skillAdapter = new AISkillCanonMemberAdapter();
            expect((await skillAdapter.Evaluate({ Status: 'Active' })).State).toBe('Approved');
            expect((await skillAdapter.Evaluate({ Status: 'Pending' })).State).toBe('Proposed');
            expect((await skillAdapter.Evaluate({ Status: 'Deprecated' })).State).toBe('Deprecated');

            const abvAdapter = new AlternateBaseViewCanonMemberAdapter();
            const abvInfo = new EntityAlternateBaseViewInfo({
                ID: IDS.InvoicesOpenAbv,
                EntityID: IDS.Invoices,
                Name: 'Open Invoices',
                ViewName: 'vwInvoicesOpen',
                Status: 'Active',
                ViewType: 'Semantic',
                Description: 'Open invoices view',
                IsDefault: false,
            });
            expect((await abvAdapter.Evaluate(abvInfo)).State).toBe('Approved');
            expect((await abvAdapter.Evaluate({ Status: 'Deprecated' })).State).toBe('Deprecated');
            expect((await abvAdapter.Evaluate({ Status: 'Disabled' })).State).toBe('Rejected');

            const conceptAdapter = new GraphConceptCanonMemberAdapter();
            expect((await conceptAdapter.Evaluate({ Status: 'Approved' })).State).toBe('Approved');
            expect((await conceptAdapter.Evaluate({ Status: 'Provisional' })).State).toBe('Proposed');
            expect((await conceptAdapter.Evaluate({ Status: 'Draft' })).State).toBe('Draft');

            const edgeAdapter = new GraphEdgeCanonMemberAdapter();
            expect((await edgeAdapter.Evaluate({ Status: 'Approved' })).State).toBe('Approved');
            expect((await edgeAdapter.Evaluate({ Status: 'Proposed' })).State).toBe('Proposed');
            expect((await edgeAdapter.Evaluate({ Status: 'Rejected' })).State).toBe('Rejected');

            // D54: AIAgentNoteCanonMemberAdapter requires Status='Active', IsCanonical=true, CanonApprovedByUserID, and CanonApprovedAt
            const noteAdapter = new AIAgentNoteCanonMemberAdapter();
            expect((await noteAdapter.Evaluate({
                Status: 'Active',
                IsCanonical: true,
                CanonApprovedByUserID: 'u-steward',
                CanonApprovedAt: '2026-11-29T00:00:00.000Z',
            })).State).toBe('Approved');
            expect((await noteAdapter.Evaluate({ Status: 'Active', IsCanonical: true, CanonApprovedByUserID: null, CanonApprovedAt: null })).State).toBe('Proposed');
            expect((await noteAdapter.Evaluate({ Status: 'Active', IsCanonical: false })).State).toBe('Draft');
            expect((await noteAdapter.Evaluate({ Status: 'Provisional', IsCanonical: true, CanonApprovedByUserID: 'u-steward', CanonApprovedAt: '2026-11-29T00:00:00.000Z' })).State).toBe('Proposed');
            expect((await noteAdapter.Evaluate({ Status: 'Pending', IsCanonical: true })).State).toBe('Proposed');
            expect((await noteAdapter.Evaluate({ Status: 'Archived', IsCanonical: true })).State).toBe('Deprecated');
            expect((await noteAdapter.Evaluate({ Status: 'Revoked', IsCanonical: true })).State).toBe('Rejected');
            // D54: an unflagged note is not a Canon member, whatever its status
            for (const status of ['Active', 'Pending', 'Provisional', 'Archived', 'Revoked']) {
                expect((await noteAdapter.Evaluate({ Status: status, IsCanonical: false })).State).toBe('Draft');
                expect((await noteAdapter.Evaluate({ Status: status })).State).toBe('Draft');
            }

            const exampleAdapter = new AIAgentExampleCanonMemberAdapter();
            expect((await exampleAdapter.Evaluate({ Status: 'Active' })).State).toBe('Approved');
            expect((await exampleAdapter.Evaluate({ Status: 'Pending' })).State).toBe('Proposed');
            expect((await exampleAdapter.Evaluate({ Status: 'Archived' })).State).toBe('Deprecated');
            expect((await exampleAdapter.Evaluate({ Status: 'Revoked' })).State).toBe('Rejected');
        });
    });

    describe('AC-1.1-3: D20 StaleMemberPolicy enforcement & security non-widening', () => {
        it('enforces D20 graph ceiling and admission semantics', () => {
            expect(ResolveStaleMemberPolicy(undefined, undefined)).toBe('Hide');
            expect(ResolveStaleMemberPolicy(null, 'Show With Warning')).toBe('Hide');
            expect(ResolveStaleMemberPolicy('Hide', 'Show With Warning')).toBe('Hide');
            expect(ResolveStaleMemberPolicy('Hide', 'Hide')).toBe('Hide');
            expect(ResolveStaleMemberPolicy('Show With Warning', undefined)).toBe('Show With Warning');
            expect(ResolveStaleMemberPolicy('Show With Warning', 'Show With Warning')).toBe('Show With Warning');
            expect(ResolveStaleMemberPolicy('Show With Warning', 'Hide')).toBe('Hide');

            expect(IsCanonStateAdmitted('Approved')).toBe(true);
            expect(IsCanonStateAdmitted('Proposed', { IncludeProposed: false })).toBe(false);
            expect(IsCanonStateAdmitted('Proposed', { IncludeProposed: true })).toBe(true);
            expect(IsCanonStateAdmitted('Stale', { StaleMemberPolicy: 'Hide' })).toBe(false);
            expect(IsCanonStateAdmitted('Stale', { StaleMemberPolicy: 'Show With Warning' })).toBe(true);
            expect(IsCanonStateAdmitted('Draft', { IncludeProposed: true, StaleMemberPolicy: 'Show With Warning' })).toBe(false);
            expect(IsCanonStateAdmitted('Deprecated', { IncludeProposed: true, StaleMemberPolicy: 'Show With Warning' })).toBe(false);
            expect(IsCanonStateAdmitted('Rejected', { IncludeProposed: true, StaleMemberPolicy: 'Show With Warning' })).toBe(false);
        });

        it('enforces D20 policy inside QueryMetadataEdgeProvider for Reads and Composes edges', async () => {
            const approvedQuery = await MakeFakeApprovedQuery({ ID: IDS.QueryBaseInvoices, Name: 'Base Invoices', SQL: 'SELECT 1' });
            const staleQuery = await MakeFakeApprovedQuery({ ID: IDS.QueryArAging, Name: 'AR Aging', SQL: 'SELECT 1' });
            staleQuery.SQL = 'SELECT 2'; // edited after approval without re-stamping ApprovedFingerprint

            const queries = [staleQuery, approvedQuery];
            vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
            vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id) => queries.find((q) => q.ID === id));
            const fakeQueryEntities = await MakeFakeQueryEntities([
                { ID: 'qe-1', QueryID: IDS.QueryArAging, EntityID: IDS.Invoices, AlternateBaseViewID: IDS.InvoicesOpenAbv },
            ]);
            const fakeQueryDeps = await MakeFakeQueryDependencies([
                { ID: 'qd-1', QueryID: IDS.QueryArAging, DependsOnQueryID: IDS.QueryBaseInvoices },
            ]);
            vi.spyOn(QueryEngine.Instance, 'QueryEntities', 'get').mockReturnValue(fakeQueryEntities);
            vi.spyOn(QueryEngine.Instance, 'QueryDependencies', 'get').mockReturnValue(fakeQueryDeps);

            const provider = new FakeGraphProvider();
            const edgeProvider = new QueryMetadataEdgeProvider();
            const makeCtx = (graphPolicy: 'Hide' | 'Show With Warning', callerPolicy: 'Hide' | 'Show With Warning') => {
                const baseCtx = Ctx(provider, { Include: ['Reads', 'Composes'] as Array<'Reads' | 'Composes'> });
                return {
                    ...baseCtx,
                    Graph: { ...baseCtx.Graph, StaleMemberPolicy: graphPolicy } as MJGraphEntity,
                    StaleMemberPolicy: callerPolicy,
                };
            };

            // Graph='Hide', caller='Show With Warning' => hidden
            const hiddenByGraph = await edgeProvider.GetEdges(
                { Nodes: [{ EntityName: 'MJ: Queries', RecordID: IDS.QueryArAging }], Direction: 'Out', StaleMemberPolicy: 'Show With Warning' },
                makeCtx('Hide', 'Show With Warning'),
            );
            expect(hiddenByGraph).toEqual([]);

            // Graph='Show With Warning', caller='Hide' => hidden
            const hiddenByCaller = await edgeProvider.GetEdges(
                { Nodes: [{ EntityName: 'MJ: Queries', RecordID: IDS.QueryArAging }], Direction: 'Out', StaleMemberPolicy: 'Hide' },
                makeCtx('Show With Warning', 'Hide'),
            );
            expect(hiddenByCaller).toEqual([]);

            // Effective='Show With Warning' => emitted
            const shown = await edgeProvider.GetEdges(
                { Nodes: [{ EntityName: 'MJ: Queries', RecordID: IDS.QueryArAging }], Direction: 'Out', StaleMemberPolicy: 'Show With Warning' },
                makeCtx('Show With Warning', 'Show With Warning'),
            );
            expect(shown.map((e) => e.TypeName).sort()).toEqual(['Composes', 'Reads']);
        });

        it('surfaces CanonState, StaleWarning, and FLS-projected ApprovedSnapshot under D20 and restores Approved upon re-approval', async () => {
            const approvedSql = 'SELECT ID FROM vwInvoices WHERE Balance > 0';
            const staleSql = 'SELECT ID, Total FROM vwInvoices WHERE Balance > 0';
            const query = await MakeFakeApprovedQuery({ ID: IDS.QueryArAging, Name: 'AR Aging', SQL: approvedSql });
            const restrictedQuery = await MakeFakeApprovedQuery({
                ID: IDS.QueryRestricted,
                Name: 'Restricted Query',
                SQL: approvedSql,
                CanRunFor: () => false,
            });
            // Mutate queries into Stale state
            query.SQL = staleSql;
            restrictedQuery.SQL = staleSql;

            const queries = [query, restrictedQuery];
            vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
            vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id) => queries.find((q) => q.ID === id));

            const uvFp1 = await ComputeUserViewFingerprintAsync({
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                AlternateBaseView: 'Open Invoices',
            });
            const uvSnapshotV1 = {
                ID: ID_VIEW_AR,
                Name: 'Open AR View',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: uvFp1,
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                DisplayState: JSON.stringify({ AlternateBaseView: 'Open Invoices' }),
            };
            const uvStaleRow: FakeRow = {
                ...uvSnapshotV1,
                WhereClause: 'Status = \'Edited\'',
            };
            const uvHiddenStaleRow: FakeRow = {
                ...uvSnapshotV1,
                ID: ID_VIEW_HIDDEN,
                Name: 'Hidden Stale View',
                WhereClause: 'Status = \'EditedHidden\'',
            };
            const qApprovedSnapshot = {
                ID: IDS.QueryArAging,
                Name: 'AR Aging',
                Status: 'Approved',
                ApprovedFingerprint: query.ApprovedFingerprint,
                SQL: approvedSql,
                UsesTemplate: false,
                ExternalDataSourceID: null,
            };

            const baseMeta = CanonMetadataRows();
            const graphHideId = String(baseMeta['MJ: Graphs'][0]['ID']);
            const graphWarnId = String(baseMeta['MJ: Graphs'][1]['ID']);
            const graphHide = { ...baseMeta['MJ: Graphs'][0], StaleMemberPolicy: 'Hide' };
            const graphWarn = { ...baseMeta['MJ: Graphs'][1], Name: 'Canon Warn', LoadMode: 'Preload', StaleMemberPolicy: 'Show With Warning' };

            const rows: Record<string, FakeRow[]> = {
                ...baseMeta,
                'MJ: Graphs': [graphHide, graphWarn],
                'MJ: User Views': [uvStaleRow, uvHiddenStaleRow],
                'MJ: Record Changes': [
                    // Newer stale snapshot MUST be skipped in favor of older approved snapshot
                    {
                        ID: 'rc-q-stale',
                        EntityID: IDS.QueryMeta,
                        RecordID: IDS.QueryArAging,
                        Status: 'Complete',
                        ChangedAt: '2026-11-10T10:00:00.000Z',
                        FullRecordJSON: JSON.stringify({ ...qApprovedSnapshot, SQL: staleSql }),
                    },
                    {
                        ID: 'rc-q-approved',
                        EntityID: IDS.QueryMeta,
                        RecordID: IDS.QueryArAging,
                        Status: 'Complete',
                        ChangedAt: '2026-11-01T10:00:00.000Z',
                        FullRecordJSON: JSON.stringify(qApprovedSnapshot),
                    },
                    {
                        ID: 'rc-uv-approved',
                        EntityID: ID_USER_VIEW_META,
                        RecordID: ID_VIEW_AR,
                        Status: 'Complete',
                        ChangedAt: '2026-11-01T10:00:00.000Z',
                        FullRecordJSON: JSON.stringify(uvSnapshotV1),
                    },
                ],
                'MJ: Graph Edges': [
                    StoredEdge(graphHideId, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 0.9),
                    StoredEdge(graphWarnId, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 0.9),
                    StoredEdge(graphWarnId, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryRestricted), NODE.Concept(IDS.ConceptOpenAr), 0.9),
                    StoredEdge(
                        graphWarnId,
                        IDS.EdgeTypeRelated,
                        'Related To',
                        NODE.Concept(IDS.ConceptOpenAr),
                        { EntityID: ID_USER_VIEW_META, EntityName: 'MJ: User Views', RecordID: ID_VIEW_AR },
                        0.8,
                    ),
                    StoredEdge(
                        graphWarnId,
                        IDS.EdgeTypeRelated,
                        'Related To',
                        NODE.Concept(IDS.ConceptOpenAr),
                        { EntityID: ID_USER_VIEW_META, EntityName: 'MJ: User Views', RecordID: ID_VIEW_HIDDEN },
                        0.8,
                    ),
                ],
            };

            const specs = extendedSpecs({
                'MJ: User Views': { ReadRoles: 'all', DeniedReadFieldsByRole: { Intern: ['WhereClause'] } },
            });
            sharedProvider.Reset(rows, specs);
            sharedProvider.HiddenFor[analyst.ID] = [`MJ: User Views|${ID_VIEW_HIDDEN}`];
            await GraphEngine.Instance.Config(true, analyst, sharedProvider);

            // 1. Graph='Hide' blocks caller='Show With Warning'
            const hiddenSub = await GraphEngine.Instance.Subgraph(
                'MJ Canon',
                [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }],
                { Depth: 1, StaleMemberPolicy: 'Show With Warning' },
                analyst,
                sharedProvider,
            );
            expect(hiddenSub.Nodes.some((n) => n.RecordID === IDS.QueryArAging)).toBe(false);

            // 2. Graph='Show With Warning' honors caller='Hide'
            const tightenedSub = await GraphEngine.Instance.Subgraph(
                'Canon Warn',
                [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }],
                { Depth: 1, StaleMemberPolicy: 'Hide' },
                analyst,
                sharedProvider,
            );
            expect(tightenedSub.Nodes.some((n) => n.RecordID === IDS.QueryArAging)).toBe(false);
            expect(tightenedSub.Nodes.some((n) => n.RecordID === ID_VIEW_AR)).toBe(false);

            // 3. Graph='Show With Warning' serves Stale nodes + warnings + approved snapshot, without widening RLS/UserCanRun
            const warnedSub = await GraphEngine.Instance.Subgraph(
                'Canon Warn',
                [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }],
                { Depth: 1 },
                analyst,
                sharedProvider,
            );
            const staleQueryNode = warnedSub.Nodes.find((n) => n.RecordID === IDS.QueryArAging);
            expect(staleQueryNode).toBeDefined();
            expect(staleQueryNode?.CanonState).toBe('Stale');
            expect(staleQueryNode?.StaleWarning).toBe(FormatStaleMemberWarning('MJ: Queries', 'AR Aging', new Date('2026-01-01T00:00:00.000Z')));
            expect(staleQueryNode?.ApprovedSnapshot?.['SQL']).toBe(approvedSql);

            const staleViewNode = warnedSub.Nodes.find((n) => n.RecordID === ID_VIEW_AR);
            expect(staleViewNode).toBeDefined();
            expect(staleViewNode?.CanonState).toBe('Stale');
            expect(staleViewNode?.ApprovedSnapshot?.['WhereClause']).toBe("Status = 'Open'");

            // Restricted query (UserCanRun=false) and RLS-hidden User View remain hidden
            expect(warnedSub.Nodes.some((n) => n.RecordID === IDS.QueryRestricted)).toBe(false);
            expect(warnedSub.Nodes.some((n) => n.RecordID === ID_VIEW_HIDDEN)).toBe(false);

            // 4. Multi-principal AudienceReaders FLS projection strips Intern's denied field ('WhereClause') from ApprovedSnapshot
            const flsSub = await GraphEngine.Instance.Subgraph(
                'Canon Warn',
                [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }],
                { Depth: 1, AudienceReaders: [intern] },
                analyst,
                sharedProvider,
            );
            const flsViewNode = flsSub.Nodes.find((n) => n.RecordID === ID_VIEW_AR);
            expect(flsViewNode?.CanonState).toBe('Stale');
            expect(flsViewNode?.ApprovedSnapshot).toBeDefined();
            expect(flsViewNode?.ApprovedSnapshot?.['WhereClause']).toBeUndefined();
            expect(flsViewNode?.ApprovedSnapshot?.['Name']).toBe('Open AR View');

            // 5. Access policy Redacted strips ApprovedSnapshot and sets neutral label
            class RedactingViewPolicy extends BaseGraphNodeAccessPolicy {
                public async FilterNodes(policyNodes: GraphPolicyNode[]): Promise<Map<string, GraphNodeAccessDecision>> {
                    return new Map(policyNodes.map((n) => [n.Key, 'Redacted' as const]));
                }
            }
            const realGetNodePolicy = GraphAccessPolicyRegistry.GetNodePolicy.bind(GraphAccessPolicyRegistry);
            const policySpy = vi
                .spyOn(GraphAccessPolicyRegistry, 'GetNodePolicy')
                .mockImplementation((entityName: string) => (entityName === 'MJ: User Views' ? new RedactingViewPolicy() : realGetNodePolicy(entityName)));
            try {
                const redactedMap = await GraphEngine.Instance.FilterNodesForUser(
                    [{ EntityName: 'MJ: User Views', RecordID: ID_VIEW_AR }],
                    analyst,
                    undefined,
                    { Graph: 'Canon Warn', Provider: sharedProvider },
                );
                const redactedViews = Array.from(redactedMap.values());
                expect(redactedViews).toHaveLength(1);
                expect(redactedViews[0].Label).toBe(NeutralGraphNodeLabel('MJ: User Views', ID_VIEW_AR));
                expect(redactedViews[0].ApprovedSnapshot).toBeUndefined();
            } finally {
                policySpy.mockRestore();
            }

            // 6. Re-approving query restores CanonState === 'Approved' even when graph ceiling is 'Hide'
            query.ApprovedFingerprint = await ComputeQueryFingerprintAsync(
                { SQL: staleSql, UsesTemplate: false, ExternalDataSourceID: null },
                { Parameters: [], SQLs: [] },
            );
            const reapprovedSub = await GraphEngine.Instance.Subgraph(
                'MJ Canon',
                [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }],
                { Depth: 1 },
                analyst,
                sharedProvider,
            );
            const approvedNode = reapprovedSub.Nodes.find((n) => n.RecordID === IDS.QueryArAging);
            expect(approvedNode).toBeDefined();
            expect(approvedNode?.CanonState).toBe('Approved');
            expect(approvedNode?.StaleWarning).toBeUndefined();
            expect(approvedNode?.ApprovedSnapshot).toBeUndefined();
        });

        it('removes every fingerprinted kind (Queries, Components, User Views, Dashboards) from CanonContext after edit and restores it only upon re-approval', async () => {
            const ID_COMP_META = '99999999-9999-4999-8999-999999999903';
            const ID_DASH_META = '99999999-9999-4999-8999-999999999904';
            const ID_COMP_REC = '99999999-9999-4999-8999-999999999921';
            const ID_DASH_REC = '99999999-9999-4999-8999-999999999931';

            const sqlV1 = 'SELECT ID FROM vwInvoices WHERE Status = \'Open\'';
            const sqlV2 = 'SELECT ID, Total FROM vwInvoices WHERE Status = \'Open\'';
            const specV1 = JSON.stringify({ name: 'ArCard', version: '1.0.0', template: '<div>v1</div>' });
            const specV2 = JSON.stringify({ name: 'ArCard', version: '1.0.0', template: '<div>v2</div>' });
            const uiV1 = JSON.stringify({ layout: 'grid', widgets: ['ar'] });
            const uiV2 = JSON.stringify({ layout: 'grid', widgets: ['ar', 'cash'] });

            const query = await MakeFakeApprovedQuery({ ID: IDS.QueryArAging, Name: 'AR Aging', SQL: sqlV1 });
            const queries = [query];
            vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
            vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id) => queries.find((q) => q.ID === id));

            const compFp1 = await ComputeComponentFingerprintAsync({ Specification: specV1, Version: '1.0.0' });
            const compFp2 = await ComputeComponentFingerprintAsync({ Specification: specV2, Version: '1.0.0' });
            const uvFp1 = await ComputeUserViewFingerprintAsync({
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                AlternateBaseView: null,
            });
            const uvFp2 = await ComputeUserViewFingerprintAsync({
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'PastDue\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                AlternateBaseView: null,
            });
            const dashFp1 = await ComputeDashboardFingerprintAsync({
                Type: 'Config',
                UIConfigDetails: uiV1,
                Code: null,
                DriverClass: null,
            });
            const dashFp2 = await ComputeDashboardFingerprintAsync({
                Type: 'Config',
                UIConfigDetails: uiV2,
                Code: null,
                DriverClass: null,
            });

            const compRow: FakeRow = {
                ID: ID_COMP_REC,
                Name: 'ArCard',
                Title: 'AR Card',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: compFp1,
                ApprovedAt: '2026-11-01T00:00:00.000Z',
                Specification: specV1,
                Version: '1.0.0',
            };
            const uvRow: FakeRow = {
                ID: ID_VIEW_AR,
                Name: 'Open AR View',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: uvFp1,
                ApprovedAt: '2026-11-01T00:00:00.000Z',
                EntityID: IDS.Invoices,
                WhereClause: 'Status = \'Open\'',
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                DisplayState: null,
            };
            const dashRow: FakeRow = {
                ID: ID_DASH_REC,
                Name: 'AR Dashboard',
                ApprovalStatus: 'Approved',
                ApprovedFingerprint: dashFp1,
                ApprovedAt: '2026-11-01T00:00:00.000Z',
                Type: 'Config',
                UIConfigDetails: uiV1,
                Code: null,
                DriverClass: null,
            };

            const baseMeta = CanonMetadataRows();
            const graphHideId = String(baseMeta['MJ: Graphs'][0]['ID']);
            const graphHide = { ...baseMeta['MJ: Graphs'][0], StaleMemberPolicy: 'Hide' };
            const rows: Record<string, FakeRow[]> = {
                ...baseMeta,
                'MJ: Graphs': [graphHide],
                'MJ: Components': [compRow],
                'MJ: User Views': [uvRow],
                'MJ: Dashboards': [dashRow],
                'MJ: Graph Edges': [
                    StoredEdge(graphHideId, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 0.9),
                    StoredEdge(graphHideId, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), { EntityID: ID_COMP_META, EntityName: 'MJ: Components', RecordID: ID_COMP_REC }, 0.8),
                    StoredEdge(graphHideId, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), { EntityID: ID_USER_VIEW_META, EntityName: 'MJ: User Views', RecordID: ID_VIEW_AR }, 0.8),
                    StoredEdge(graphHideId, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), { EntityID: ID_DASH_META, EntityName: 'MJ: Dashboards', RecordID: ID_DASH_REC }, 0.8),
                ],
            };
            const specs: FakeEntitySpec[] = [
                ...extendedSpecs(),
                {
                    ID: ID_COMP_META,
                    Name: 'MJ: Components',
                    NameField: 'Name',
                    Fields: [
                        { ID: 'c-id', Name: 'ID' },
                        { ID: 'c-name', Name: 'Name' },
                        { ID: 'c-title', Name: 'Title' },
                        { ID: 'c-status', Name: 'Status' },
                        { ID: 'c-app', Name: 'ApprovalStatus' },
                        { ID: 'c-fp', Name: 'ApprovedFingerprint' },
                        { ID: 'c-at', Name: 'ApprovedAt' },
                        { ID: 'c-by', Name: 'ApprovedByUserID' },
                        { ID: 'c-spec', Name: 'Specification' },
                        { ID: 'c-ver', Name: 'Version' },
                    ],
                    Rule: { ReadRoles: 'all' },
                },
                {
                    ID: ID_DASH_META,
                    Name: 'MJ: Dashboards',
                    NameField: 'Name',
                    Fields: [
                        { ID: 'd-id', Name: 'ID' },
                        { ID: 'd-name', Name: 'Name' },
                        { ID: 'd-app', Name: 'ApprovalStatus' },
                        { ID: 'd-fp', Name: 'ApprovedFingerprint' },
                        { ID: 'd-at', Name: 'ApprovedAt' },
                        { ID: 'd-by', Name: 'ApprovedByUserID' },
                        { ID: 'd-type', Name: 'Type' },
                        { ID: 'd-ui', Name: 'UIConfigDetails' },
                        { ID: 'd-code', Name: 'Code' },
                        { ID: 'd-driver', Name: 'DriverClass' },
                    ],
                    Rule: { ReadRoles: 'all' },
                },
            ];
            sharedProvider.Reset(rows, specs);
            await GraphEngine.Instance.Config(true, analyst, sharedProvider);

            const allFourIds = [IDS.QueryArAging, ID_COMP_REC, ID_VIEW_AR, ID_DASH_REC];

            // 1. Before edit: all 4 fingerprinted kinds appear in CanonContext as Approved
            const initialCtx = await CanonGraphEngine.Instance.CanonContext('Open AR', { GraphName: 'MJ Canon', Depth: 1 }, analyst, sharedProvider);
            for (const id of allFourIds) {
                const node = initialCtx.Nodes.find((n) => n.RecordID === id);
                expect(node, `Expected ${id} in initial CanonContext`).toBeDefined();
                expect(node?.CanonState).toBe('Approved');
            }

            // 2. Unratified definition edits on all 4 kinds: all 4 leave CanonContext (even if caller requests Show With Warning)
            query.SQL = sqlV2;
            compRow['Specification'] = specV2;
            uvRow['WhereClause'] = 'Status = \'PastDue\'';
            dashRow['UIConfigDetails'] = uiV2;

            const staleCtx = await CanonGraphEngine.Instance.CanonContext(
                'Open AR',
                { GraphName: 'MJ Canon', Depth: 1, StaleMemberPolicy: 'Show With Warning' },
                analyst,
                sharedProvider,
            );
            for (const id of allFourIds) {
                expect(staleCtx.Nodes.some((n) => n.RecordID === id), `Expected stale ${id} to leave CanonContext`).toBe(false);
            }

            // 3. Re-approve all 4 kinds with updated fingerprints: all 4 return to CanonContext as Approved
            query.ApprovedFingerprint = await ComputeQueryFingerprintAsync(
                { SQL: sqlV2, UsesTemplate: false, ExternalDataSourceID: null },
                { Parameters: [], SQLs: [] },
            );
            compRow['ApprovedFingerprint'] = compFp2;
            uvRow['ApprovedFingerprint'] = uvFp2;
            dashRow['ApprovedFingerprint'] = dashFp2;

            const reapprovedCtx = await CanonGraphEngine.Instance.CanonContext('Open AR', { GraphName: 'MJ Canon', Depth: 1 }, analyst, sharedProvider);
            for (const id of allFourIds) {
                const node = reapprovedCtx.Nodes.find((n) => n.RecordID === id);
                expect(node, `Expected re-approved ${id} to return to CanonContext`).toBeDefined();
                expect(node?.CanonState).toBe('Approved');
            }
        });
    });
});
