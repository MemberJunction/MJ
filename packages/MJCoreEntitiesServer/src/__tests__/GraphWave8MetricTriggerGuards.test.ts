/**
 * @fileoverview Unit tests for Wave 8 Slice 8.2 Metric Trigger server guards
 * (Decisions A55, A60, A61, S10, S13/S19, and #7191 ADV-4).
 */

import { describe, expect, it, vi } from 'vitest';
import {
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    EvaluateD61ProposalPolicy,
    GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
    GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    TAXONOMY_IMPORT_SAMPLER_STRATEGY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import {
    ValidateCreateServerOnlyProposalFields,
    ValidateUpdateServerOnlyProposalFields,
} from '../custom/canonProposalServerGuards';
import {
    GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE,
    GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR,
    GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR,
    GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR,
    GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR,
    LoadReadableGraphIdsForTriggerRead,
    MJGraphMetricTriggerEntityServer,
    MJGraphMetricTriggerEventEntityServer,
} from '../custom/GraphMetricTriggerGuards.server';

const TRIGGER_ID = '11111111-1111-4111-8111-111111111111';
const GRAPH_A = '22222222-2222-4222-8222-222222222222';
const GRAPH_B = '33333333-3333-4333-8333-333333333333';
const CONCEPT_A = '44444444-4444-4444-8444-444444444444';
const CONCEPT_B = '55555555-5555-4555-8555-555555555555';

describe('GraphWave8MetricTriggerGuards (A55, A60, A61, S13/S19)', () => {
    it('exports expected Wave 8 trigger operation keys and refusal messages', () => {
        expect(GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION).toBe('Canon.MetricTrigger.WriteEvent');
        expect(GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION).toBe('Graph.AcknowledgeMetricTriggerEvent');
        expect(GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE).toContain('A55');
        expect(GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR).toContain('A61');
        expect(GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR).toContain('S13/S19');
    });

    it('refuses client CRUD Save and Delete on MJGraphMetricTriggerEventEntityServer outside server scope (A55)', async () => {
        const entity = Object.create(MJGraphMetricTriggerEventEntityServer.prototype) as MJGraphMetricTriggerEventEntityServer;
        Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
        Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
        Object.defineProperty(entity, 'ContextCurrentUser', {
            value: { ID: 'u-ui-1', Type: 'User', UserRoles: [] } as unknown as UserInfo,
            writable: true,
        });

        expect(await entity.Save()).toBe(false);
        expect(entity.ResultHistory[0]?.Message).toContain('A55');
        expect(await entity.Delete()).toBe(false);
        expect(entity.ResultHistory[1]?.Message).toContain('A55');
    });

    it('enforces S13/S19 Status = Resolved for Recovered and Error trigger events', async () => {
        const sysUser = { ID: 'u-sys', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-trig' }),
            RunView: async (_params: RunViewParams) => ({
                Success: true,
                Results: [{ ID: TRIGGER_ID, GraphID: GRAPH_A }],
            }),
        } as unknown as IMetadataProvider;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        try {
            const entity = Object.create(MJGraphMetricTriggerEventEntityServer.prototype) as MJGraphMetricTriggerEventEntityServer;
            Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(entity, 'ContextCurrentUser', { value: sysUser, writable: true });
            Object.defineProperty(entity, 'ProviderToUse', { value: mockProvider, writable: true });
            Object.defineProperty(entity, 'ID', { get: () => 'ev-1' });
            Object.defineProperty(entity, 'MetricTriggerID', { get: () => TRIGGER_ID });
            Object.defineProperty(entity, 'EventType', { get: () => 'Recovered' });
            Object.defineProperty(entity, 'Status', { get: () => 'Open' });
            Object.defineProperty(entity, 'ValidateAsync', {
                value: MJGraphMetricTriggerEventEntityServer.prototype.ValidateAsync,
            });
            vi.spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEventEntityServer.prototype), 'ValidateAsync').mockResolvedValue({
                Success: true,
                Errors: [],
            });

            const val = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
                    allowedEntities: [GRAPH_METRIC_TRIGGER_EVENTS_ENTITY],
                    source: 'ServerEngine',
                    userId: sysUser.ID,
                },
                async () => entity.ValidateAsync(),
            );
            expect(val.Success).toBe(false);
            expect(val.Errors[0]?.Message).toContain('S13/S19');
        } finally {
            sysSpy.mockRestore();
        }
    });

    it('refuses cross-graph re-parenting on trigger update even when caller holds Approve on target graph (ADV-2 / A61)', async () => {
        const caller = { ID: '66666666-6666-4666-8666-666666666666', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const sysUser = { ID: '77777777-7777-4777-8777-777777777777', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-1' }),
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: [{ ID: CONCEPT_B, GraphID: GRAPH_B, ConceptType: 'Metric' }] };
                }
                if (params.EntityName === 'MJ: Graph Metric Triggers') {
                    return { Success: true, Results: [{ ID: TRIGGER_ID, GraphID: GRAPH_A, GraphConceptID: CONCEPT_A }] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(
            async (_u, gid) => gid === GRAPH_B,
        );
        const superValSpy = vi.spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEntityServer.prototype), 'ValidateAsync').mockImplementation(async () => ({
            Success: true,
            Errors: [],
        }));

        try {
            const trigger = Object.create(MJGraphMetricTriggerEntityServer.prototype) as MJGraphMetricTriggerEntityServer;
            Object.defineProperty(trigger, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(trigger, 'ID', { get: () => TRIGGER_ID });
            Object.defineProperty(trigger, 'GraphConceptID', { get: () => CONCEPT_B });
            let graphIdVal = GRAPH_B;
            Object.defineProperty(trigger, 'GraphID', {
                get: () => graphIdVal,
                set: (v: string) => { graphIdVal = v; },
            });
            Object.defineProperty(trigger, 'RunAsUserID', { get: () => caller.ID });
            Object.defineProperty(trigger, 'ContextCurrentUser', { value: caller, writable: true });
            Object.defineProperty(trigger, 'ProviderToUse', { value: mockProvider, writable: true });
            Object.defineProperty(trigger, 'GetFieldByName', { value: () => undefined });

            const val = await trigger.ValidateAsync();
            expect(val.Success).toBe(false);
            expect(val.Errors[0]?.Message).toBe(GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR);
        } finally {
            sysSpy.mockRestore();
            cfgSpy.mockRestore();
            approveSpy.mockRestore();
            superValSpy.mockRestore();
        }
    });

    it('delegates trigger read security hook to GraphEngine so Administrator-role non-Owner users see graphs (ADV-7)', async () => {
        const adminNonOwner = {
            ID: '88888888-8888-4888-8888-888888888888',
            Type: 'User',
            UserRoles: [{ Role: 'Administrator', RoleID: 'role-admin' }],
        } as unknown as UserInfo;
        const mockProvider = { ProviderType: 'Database', EntityByName: () => undefined } as unknown as IMetadataProvider;
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const graphsSpy = vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
            { ID: GRAPH_A },
            { ID: GRAPH_B },
        ] as unknown as typeof GraphEngine.Instance.Graphs);
        const filterSpy = vi.spyOn(GraphEngine.Instance, 'FilterReadableGraphs').mockResolvedValue([
            { ID: GRAPH_A },
            { ID: GRAPH_B },
        ] as unknown as Awaited<ReturnType<typeof GraphEngine.Instance.FilterReadableGraphs>>);

        try {
            const readable = await LoadReadableGraphIdsForTriggerRead(adminNonOwner, mockProvider);
            expect(readable).not.toBeNull();
            expect(readable?.Has(GRAPH_A)).toBe(true);
            expect(readable?.Has(GRAPH_B)).toBe(true);
        } finally {
            cfgSpy.mockRestore();
            graphsSpy.mockRestore();
            filterSpy.mockRestore();
        }
    });

    it('refuses client-forged SamplerStrategy=Taxonomy Import on create/update and preserves OrganizingPolicy/ProcessDocumentation D61 routes (ADV-13)', () => {
        const caller = { ID: '99999999-9999-4999-8999-999999999999', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const makeProposalStub = (strategy: string, dirty: boolean, oldValue?: string): MJAIAgentLearningCycleProposalEntity => {
            const samplerField = { Name: 'SamplerStrategy', Value: strategy, OldValue: oldValue ?? null, Dirty: dirty };
            const fields: Record<string, typeof samplerField> = {
                SamplerStrategy: samplerField,
            };
            return {
                ID: 'p-adv13',
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: strategy,
                ContextCurrentUser: caller,
                Fields: [samplerField],
                GetFieldByName: (name: string) => fields[name],
            } as unknown as MJAIAgentLearningCycleProposalEntity;
        };

        // 1. Direct client create outside GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION is refused
        const createErrors = ValidateCreateServerOnlyProposalFields(
            makeProposalStub(TAXONOMY_IMPORT_SAMPLER_STRATEGY, true),
            null,
        );
        expect(createErrors.some((e) => e.Source === 'SamplerStrategy' && e.Message.includes('ADV-13'))).toBe(true);

        // 2. Server-authorized create inside GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION is allowed
        const allowedCreateErrors = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: caller.ID,
            },
            () => ValidateCreateServerOnlyProposalFields(makeProposalStub(TAXONOMY_IMPORT_SAMPLER_STRATEGY, true), null),
        );
        expect(allowedCreateErrors.some((e) => e.Source === 'SamplerStrategy')).toBe(false);

        // 3. Direct client update flipping SamplerStrategy to OR away from 'Taxonomy Import' is refused
        const updateToResult = ValidateUpdateServerOnlyProposalFields(
            makeProposalStub(TAXONOMY_IMPORT_SAMPLER_STRATEGY, true, 'Agent Extraction'),
            false,
            null,
        );
        expect(updateToResult.Errors.some((e) => e.Source === 'SamplerStrategy' && e.Message.includes('ADV-13'))).toBe(true);

        const updateAwayResult = ValidateUpdateServerOnlyProposalFields(
            makeProposalStub('Agent Extraction', true, TAXONOMY_IMPORT_SAMPLER_STRATEGY),
            false,
            null,
        );
        expect(updateAwayResult.Errors.some((e) => e.Source === 'SamplerStrategy' && e.Message.includes('ADV-13'))).toBe(true);

        // 4. D61 policy NEVER downgrades OrganizingPolicy (Named Owner) or ProcessDocumentation (Provisional),
        // and only lifts backing for source-less EmployeeStatement Taxonomy Import proposals
        const orgPolicy = EvaluateD61ProposalPolicy({
            SourceKind: 'OrganizingPolicy',
            HasDocumentSource: true,
            DistinctUserCount: 1,
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
        });
        expect(orgPolicy.DefaultPromotionRoute).toBe('Named Owner');

        const procDoc = EvaluateD61ProposalPolicy({
            SourceKind: 'ProcessDocumentation',
            HasDocumentSource: true,
            DistinctUserCount: 1,
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
        });
        expect(procDoc.DefaultPromotionRoute).toBe('Provisional');

        const empImport = EvaluateD61ProposalPolicy({
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 1,
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
        });
        expect(empImport.EligibleForApprovalOffering).toBe(true);
        expect(empImport.DefaultPromotionRoute).toBe('Provisional');

        // 5. Corroborated (>= 2 distinct users) Taxonomy Import lifts the unbacked Provisional cap back to Human
        const corroboratedImport = EvaluateD61ProposalPolicy({
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 2,
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
        });
        expect(corroboratedImport.EligibleForApprovalOffering).toBe(true);
        expect(corroboratedImport.DefaultPromotionRoute).toBe('Human');
    });

    it('refuses triggers on non-Metric concepts on both create and update (including SkipAsyncValidation bypass) and allows Metric concepts via ConceptTypeID fallback', async () => {
        const ownerActor = { ID: 'a1111111-1111-4111-8111-111111111111', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const sysUser = { ID: 'a2222222-2222-4222-8222-222222222222', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const METRIC_TYPE_ID = 'b1111111-1111-4111-8111-111111111111';
        const TERM_TYPE_ID = 'b2222222-2222-4222-8222-222222222222';
        const CONCEPT_TERM = 'c1111111-1111-4111-8111-111111111111';
        const CONCEPT_METRIC = 'c2222222-2222-4222-8222-222222222222';
        let existingIsActive: boolean | undefined = true;
        let existingThreshold = 5;

        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-1' }),
            RunView: async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Graph Concepts') {
                    if (filter.includes(CONCEPT_TERM)) {
                        return { Success: true, Results: [{ ID: CONCEPT_TERM, GraphID: GRAPH_A, ConceptTypeID: TERM_TYPE_ID, ConceptType: 'Term' }] };
                    }
                    // Omit ConceptType string to also exercise the ConceptTypeID -> MJ: Graph Concept Types lookup fallback.
                    return { Success: true, Results: [{ ID: CONCEPT_METRIC, GraphID: GRAPH_A, ConceptTypeID: METRIC_TYPE_ID, ConceptType: null }] };
                }
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return {
                        Success: true,
                        Results: [{ ID: METRIC_TYPE_ID, Name: 'Metric' }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Metric Triggers') {
                    if (filter.toLowerCase().includes('graphconceptid')) {
                        return { Success: true, Results: [] };
                    }
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: TRIGGER_ID,
                                GraphID: GRAPH_A,
                                GraphConceptID: CONCEPT_TERM,
                                QueryID: null,
                                RunAsUserID: ownerActor.ID,
                                Name: 'Test Trigger',
                                Description: null,
                                ValueFieldName: 'churn_pct',
                                ComparisonOperator: 'Greater Than',
                                ThresholdValue: existingThreshold,
                                UpperThresholdValue: null,
                                Severity: 'Warning',
                                CooldownMinutes: 10,
                                IsActive: existingIsActive,
                                ActionID: null,
                                NotifyUserID: null,
                                NotifyRoleID: null,
                                QueryParameters: null,
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const ctSpy = vi.spyOn(GraphEngine.Instance, 'ConceptTypes', 'get').mockReturnValue([] as unknown as typeof GraphEngine.Instance.ConceptTypes);
        const superValSpy = vi.spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEntityServer.prototype), 'ValidateAsync').mockImplementation(async () => ({
            Success: true,
            Errors: [],
        }));

        const buildTriggerStub = (
            conceptId: string,
            isSaved: boolean,
            overrides?: { readonly IsActive?: boolean; readonly ThresholdValue?: number },
        ): MJGraphMetricTriggerEntityServer => {
            const trigger = Object.create(MJGraphMetricTriggerEntityServer.prototype) as MJGraphMetricTriggerEntityServer;
            Object.defineProperty(trigger, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(trigger, 'IsSaved', { value: isSaved, writable: true });
            Object.defineProperty(trigger, 'ID', { get: () => TRIGGER_ID });
            Object.defineProperty(trigger, 'Name', { get: () => 'Test Trigger' });
            Object.defineProperty(trigger, 'Description', { get: () => null });
            Object.defineProperty(trigger, 'QueryID', { get: () => null });
            Object.defineProperty(trigger, 'GraphConceptID', { get: () => conceptId });
            let graphIdVal = GRAPH_A;
            Object.defineProperty(trigger, 'GraphID', {
                get: () => graphIdVal,
                set: (v: string) => { graphIdVal = v; },
            });
            Object.defineProperty(trigger, 'RunAsUserID', { get: () => ownerActor.ID });
            Object.defineProperty(trigger, 'ValueFieldName', { get: () => 'churn_pct' });
            Object.defineProperty(trigger, 'ComparisonOperator', { get: () => 'Greater Than' });
            Object.defineProperty(trigger, 'ThresholdValue', { get: () => overrides?.ThresholdValue ?? 5 });
            Object.defineProperty(trigger, 'UpperThresholdValue', { get: () => null });
            Object.defineProperty(trigger, 'Severity', { get: () => 'Warning' });
            Object.defineProperty(trigger, 'CooldownMinutes', { get: () => 10 });
            Object.defineProperty(trigger, 'IsActive', { get: () => overrides?.IsActive ?? true });
            Object.defineProperty(trigger, 'ActionID', { get: () => null });
            Object.defineProperty(trigger, 'NotifyUserID', { get: () => null });
            Object.defineProperty(trigger, 'NotifyRoleID', { get: () => null });
            Object.defineProperty(trigger, 'QueryParameters', { get: () => null });
            Object.defineProperty(trigger, 'ContextCurrentUser', { value: ownerActor, writable: true });
            Object.defineProperty(trigger, 'ProviderToUse', { value: mockProvider, writable: true });
            Object.defineProperty(trigger, 'GetFieldByName', { value: () => undefined });
            return trigger;
        };

        try {
            // 1. Create on Term -> refused by ValidateAsync and by Save({ SkipAsyncValidation: true })
            const createTerm = buildTriggerStub(CONCEPT_TERM, false);
            const createTermVal = await createTerm.ValidateAsync();
            expect(createTermVal.Success).toBe(false);
            expect(createTermVal.Errors[0]?.Message).toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);
            expect(await createTerm.Save({ SkipAsyncValidation: true })).toBe(false);
            expect(createTerm.ResultHistory[0]?.Message).toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);

            // 2. Update existing active trigger on Term (editing threshold) -> refused
            const updateTerm = buildTriggerStub(CONCEPT_TERM, true, { ThresholdValue: 12, IsActive: true });
            const updateTermVal = await updateTerm.ValidateAsync();
            expect(updateTermVal.Success).toBe(false);
            expect(updateTermVal.Errors[0]?.Message).toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);
            expect(await updateTerm.Save({ SkipAsyncValidation: true })).toBe(false);
            expect(updateTerm.ResultHistory[0]?.Message).toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);

            // 2b. Combined deactivation + threshold change on Term -> STILL refused
            const mixedDeactivate = buildTriggerStub(CONCEPT_TERM, true, { IsActive: false, ThresholdValue: 99 });
            const mixedVal = await mixedDeactivate.ValidateAsync();
            expect(mixedVal.Success).toBe(false);
            expect(mixedVal.Errors[0]?.Message).toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);

            // 2c. Pure deactivation (IsActive = false, no other changes) on legacy/retyped Term trigger -> ALLOWED
            const pureDeactivate = buildTriggerStub(CONCEPT_TERM, true, { IsActive: false, ThresholdValue: 5 });
            const pureDeactivateVal = await pureDeactivate.ValidateAsync();
            expect(pureDeactivateVal.Errors).toEqual([]);
            expect(pureDeactivateVal.Success).toBe(true);

            // 2d. Re-activating a deactivated non-Metric trigger -> refused
            existingIsActive = false;
            const reactivate = buildTriggerStub(CONCEPT_TERM, true, { IsActive: true, ThresholdValue: 5 });
            const reactivateVal = await reactivate.ValidateAsync();
            expect(reactivateVal.Success).toBe(false);
            expect(reactivateVal.Errors[0]?.Message).toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);
            existingIsActive = true;

            // 3. Create on Metric -> allowed, and logs if GraphEngine.Config fails before RunView fallback
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            cfgSpy.mockRejectedValueOnce(new Error('simulated GraphEngine outage'));
            const createMetric = buildTriggerStub(CONCEPT_METRIC, false);
            const createMetricVal = await createMetric.ValidateAsync();
            expect(createMetricVal.Errors).toEqual([]);
            expect(createMetricVal.Success).toBe(true);
            expect(errSpy).toHaveBeenCalled();
            errSpy.mockRestore();
        } finally {
            sysSpy.mockRestore();
            cfgSpy.mockRestore();
            ctSpy.mockRestore();
            superValSpy.mockRestore();
        }
    });

    it('closes SkipAsyncValidation and ReplayOnly bypasses against cross-graph re-parenting, non-Approver mutations, S10 RunAsUserID escalation, ADV-4 collisions, and failed DB lookups (Nit 9 / Blocker 1 / Should-Fix 5)', async () => {
        const ownerActor = { ID: 'd1111111-1111-4111-8111-111111111111', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const approverActor = { ID: 'd2222222-2222-4222-8222-222222222222', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const unprivilegedActor = { ID: 'd3333333-3333-4333-8333-333333333333', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const sysUser = { ID: 'd4444444-4444-4444-8444-444444444444', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

        let failTriggerScopeLookup = false;
        let failDuplicateLookup = false;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-1' }),
            RunView: async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '').toLowerCase();
                if (params.EntityName === 'MJ: Graph Concepts') {
                    if (filter.includes(CONCEPT_B)) {
                        return { Success: true, Results: [{ ID: CONCEPT_B, GraphID: GRAPH_B, ConceptType: 'Metric' }] };
                    }
                    return { Success: true, Results: [{ ID: CONCEPT_A, GraphID: GRAPH_A, ConceptType: 'Metric' }] };
                }
                if (params.EntityName === 'MJ: Graph Metric Triggers') {
                    if (filter.includes('graphconceptid')) {
                        if (failDuplicateLookup) {
                            return { Success: false, ErrorMessage: 'simulated dup query failure', Results: [] };
                        }
                        return { Success: true, Results: [{ ID: 'e1111111-1111-4111-8111-111111111111', Name: 'Existing Trigger' }] };
                    }
                    if (failTriggerScopeLookup) {
                        return { Success: false, ErrorMessage: 'simulated scope query failure', Results: [] };
                    }
                    return { Success: true, Results: [{ ID: TRIGGER_ID, GraphID: GRAPH_A, GraphConceptID: CONCEPT_A }] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(
            async (user, gid) => user?.ID === approverActor.ID && (gid === GRAPH_A || gid === GRAPH_B),
        );
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEntityServer.prototype), 'Save')
            .mockResolvedValue(true);

        const buildStub = (opts: {
            readonly actor: UserInfo;
            readonly isSaved: boolean;
            readonly conceptId?: string;
            readonly graphId?: string;
            readonly runAsUserId?: string;
            readonly name?: string;
        }): MJGraphMetricTriggerEntityServer => {
            const trigger = Object.create(MJGraphMetricTriggerEntityServer.prototype) as MJGraphMetricTriggerEntityServer;
            Object.defineProperty(trigger, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(trigger, 'IsSaved', { value: opts.isSaved, writable: true });
            Object.defineProperty(trigger, 'ID', { get: () => TRIGGER_ID });
            Object.defineProperty(trigger, 'Name', { get: () => opts.name ?? 'Unique Trigger' });
            Object.defineProperty(trigger, 'GraphConceptID', { get: () => opts.conceptId ?? CONCEPT_A });
            let graphIdVal = opts.graphId ?? GRAPH_A;
            Object.defineProperty(trigger, 'GraphID', {
                get: () => graphIdVal,
                set: (v: string) => { graphIdVal = v; },
            });
            Object.defineProperty(trigger, 'RunAsUserID', { get: () => opts.runAsUserId ?? opts.actor.ID });
            Object.defineProperty(trigger, 'ComparisonOperator', { get: () => 'Greater Than' });
            Object.defineProperty(trigger, 'ThresholdValue', { get: () => 5 });
            Object.defineProperty(trigger, 'UpperThresholdValue', { get: () => null });
            Object.defineProperty(trigger, 'CooldownMinutes', { get: () => 10 });
            Object.defineProperty(trigger, 'ContextCurrentUser', { value: opts.actor, writable: true });
            Object.defineProperty(trigger, 'ProviderToUse', { value: mockProvider, writable: true });
            Object.defineProperty(trigger, 'GetFieldByName', { value: () => undefined });
            return trigger;
        };

        try {
            for (const saveOpts of [{ SkipAsyncValidation: true }, { ReplayOnly: true }] as const) {
                // 1. Cross-graph re-parenting on update even by an approver on both graphs -> refused
                const reparent = buildStub({ actor: approverActor, isSaved: true, conceptId: CONCEPT_B, graphId: GRAPH_B });
                expect(await reparent.Save(saveOpts)).toBe(false);
                expect(reparent.ResultHistory[0]?.Message).toBe(GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR);

                // 2. Non-Approver mutation on create and update -> refused
                const unauthCreate = buildStub({ actor: unprivilegedActor, isSaved: false });
                expect(await unauthCreate.Save(saveOpts)).toBe(false);
                expect(unauthCreate.ResultHistory[0]?.Message).toContain('Access denied');

                const unauthUpdate = buildStub({ actor: unprivilegedActor, isSaved: true });
                expect(await unauthUpdate.Save(saveOpts)).toBe(false);
                expect(unauthUpdate.ResultHistory[0]?.Message).toContain('Access denied');

                // 3. S10: Non-Owner setting RunAsUserID to another user -> refused
                const escalateRunAs = buildStub({
                    actor: approverActor,
                    isSaved: false,
                    runAsUserId: ownerActor.ID,
                });
                expect(await escalateRunAs.Save(saveOpts)).toBe(false);
                expect(escalateRunAs.ResultHistory[0]?.Message).toContain('S10');

                // 4. ADV-4: Case-insensitive duplicate name collision -> refused
                const dupName = buildStub({ actor: approverActor, isSaved: false, name: 'existing trigger' });
                expect(await dupName.Save(saveOpts)).toBe(false);
                expect(dupName.ResultHistory[0]?.Message).toContain('already exists');
            }

            // 5. Should-Fix 5: DB read failures fail closed rather than skipping immutability or uniqueness
            failTriggerScopeLookup = true;
            const failedScope = buildStub({ actor: ownerActor, isSaved: true });
            expect(await failedScope.Save({ SkipAsyncValidation: true })).toBe(false);
            expect(failedScope.ResultHistory[0]?.Message).toContain('fail-closed');
            failTriggerScopeLookup = false;

            failDuplicateLookup = true;
            const failedDup = buildStub({ actor: ownerActor, isSaved: false });
            expect(await failedDup.Save({ ReplayOnly: true })).toBe(false);
            expect(failedDup.ResultHistory[0]?.Message).toContain('fail-closed');
            failDuplicateLookup = false;

            expect(superSaveSpy).not.toHaveBeenCalled();
        } finally {
            sysSpy.mockRestore();
            cfgSpy.mockRestore();
            approveSpy.mockRestore();
            superSaveSpy.mockRestore();
        }
    });

    it('rejects TransactionVariable Use bindings on trigger fields and checks Approve before IsMetric on create', async () => {
        const approverActor = { ID: 'f1111111-1111-4111-8111-111111111111', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const unprivilegedActor = { ID: 'f2222222-2222-4222-8222-222222222222', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const sysUser = { ID: 'f3333333-3333-4333-8333-333333333333', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const CONCEPT_TERM = 'f4444444-4444-4444-8444-444444444444';

        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-1' }),
            RunView: async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '').toLowerCase();
                if (params.EntityName === 'MJ: Graph Concepts') {
                    if (filter.includes(CONCEPT_TERM)) {
                        return { Success: true, Results: [{ ID: CONCEPT_TERM, GraphID: GRAPH_A, ConceptType: 'Term' }] };
                    }
                    return { Success: true, Results: [{ ID: CONCEPT_A, GraphID: GRAPH_A, ConceptType: 'Metric' }] };
                }
                if (params.EntityName === 'MJ: Graph Metric Triggers') {
                    if (filter.includes('graphconceptid')) {
                        return { Success: true, Results: [] };
                    }
                    return { Success: true, Results: [{ ID: TRIGGER_ID, GraphID: GRAPH_A, GraphConceptID: CONCEPT_A }] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(
            async (user, gid) => user?.ID === approverActor.ID && gid === GRAPH_A,
        );
        const superValSpy = vi
            .spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEntityServer.prototype), 'ValidateAsync')
            .mockImplementation(async () => ({ Success: true, Errors: [] }));
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJGraphMetricTriggerEntityServer.prototype), 'Save')
            .mockResolvedValue(true);

        const buildTxStub = (
            actor: UserInfo,
            isSaved: boolean,
            boundFields: ReadonlyArray<{ readonly FieldName: string; readonly Type: 'Define' | 'Use' }>,
            conceptId: string = CONCEPT_A,
        ): MJGraphMetricTriggerEntityServer => {
            const trigger = Object.create(MJGraphMetricTriggerEntityServer.prototype) as MJGraphMetricTriggerEntityServer;
            Object.defineProperty(trigger, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(trigger, 'IsSaved', { value: isSaved, writable: true });
            Object.defineProperty(trigger, 'ID', { get: () => TRIGGER_ID });
            Object.defineProperty(trigger, 'Name', { get: () => 'Tx Trigger' });
            Object.defineProperty(trigger, 'GraphConceptID', { get: () => conceptId });
            let graphIdVal = GRAPH_A;
            Object.defineProperty(trigger, 'GraphID', {
                get: () => graphIdVal,
                set: (v: string) => { graphIdVal = v; },
            });
            Object.defineProperty(trigger, 'RunAsUserID', { get: () => actor.ID });
            Object.defineProperty(trigger, 'ComparisonOperator', { get: () => 'Greater Than' });
            Object.defineProperty(trigger, 'ThresholdValue', { get: () => 5 });
            Object.defineProperty(trigger, 'UpperThresholdValue', { get: () => null });
            Object.defineProperty(trigger, 'CooldownMinutes', { get: () => 10 });
            Object.defineProperty(trigger, 'ContextCurrentUser', { value: actor, writable: true });
            Object.defineProperty(trigger, 'ProviderToUse', { value: mockProvider, writable: true });
            Object.defineProperty(trigger, 'GetFieldByName', { value: () => undefined });
            Object.defineProperty(trigger, 'TransactionGroup', {
                value: {
                    Variables: boundFields.map((b) => ({
                        EntityObject: trigger,
                        FieldName: b.FieldName,
                        Type: b.Type,
                    })),
                },
                writable: true,
            });
            return trigger;
        };

        try {
            for (const fieldName of ['GraphConceptID', 'GraphID', 'RunAsUserID', 'Name', 'ActionID'] as const) {
                for (const isSaved of [false, true] as const) {
                    const viaValidate = buildTxStub(approverActor, isSaved, [{ FieldName: fieldName, Type: 'Use' }]);
                    const valRes = await viaValidate.ValidateAsync();
                    expect(valRes.Success).toBe(false);
                    expect(valRes.Errors[0]?.Source).toBe(fieldName);
                    expect(valRes.Errors[0]?.Message).toContain('transaction variables');

                    const viaSkipSave = buildTxStub(approverActor, isSaved, [{ FieldName: fieldName, Type: 'Use' }]);
                    expect(await viaSkipSave.Save({ SkipAsyncValidation: true })).toBe(false);
                    expect(viaSkipSave.ResultHistory[0]?.Message).toContain('transaction variables');
                }
            }

            // A 'Define' variable (reading out this trigger's ID/fields) is still permitted.
            const defineOnly = buildTxStub(approverActor, false, [{ FieldName: 'ID', Type: 'Define' }]);
            const defineVal = await defineOnly.ValidateAsync();
            expect(defineVal.Errors).toEqual([]);
            expect(defineVal.Success).toBe(true);

            // Non-approver probing a non-Metric concept receives Access denied BEFORE Metric-type check.
            const probeNonMetric = buildTxStub(unprivilegedActor, false, [], CONCEPT_TERM);
            const probeVal = await probeNonMetric.ValidateAsync();
            expect(probeVal.Success).toBe(false);
            expect(probeVal.Errors[0]?.Source).toBe('GraphID');
            expect(probeVal.Errors[0]?.Message).toContain('Access denied');
            expect(probeVal.Errors[0]?.Message).not.toBe(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR);

            expect(superSaveSpy).not.toHaveBeenCalled();
        } finally {
            sysSpy.mockRestore();
            cfgSpy.mockRestore();
            approveSpy.mockRestore();
            superValSpy.mockRestore();
            superSaveSpy.mockRestore();
        }
    });
});
