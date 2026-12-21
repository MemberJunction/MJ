import { describe, it, expect } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
    ComputeQueryFingerprintAsync,
    QUERY_DEFINITION_FIELD_NAMES,
    QUERY_DEFINER_SECURITY_MODE_REFUSAL,
    QueryDefinitionRowsFromEngine,
    QueryEngine,
    type MJQueryEntityExtended,
} from '../index';
import { QueryCanonMemberAdapter } from '../graph/canon-members/CoreCanonMemberAdapters';

describe('Query SecurityMode approval fingerprint and definition signature', () => {
    const baseQuery = {
        SQL: 'SELECT COUNT(*) AS Total FROM __mj.vwUsers',
        UsesTemplate: false,
        ExternalDataSourceID: null,
    };
    const emptyRows = { SQLs: [], Parameters: [] };

    it('includes SecurityMode in QUERY_DEFINITION_FIELD_NAMES and exports refusal message', () => {
        expect(QUERY_DEFINITION_FIELD_NAMES).toContain('SecurityMode');
        expect(QUERY_DEFINER_SECURITY_MODE_REFUSAL).toContain('Queries: Approve');
    });

    it('keeps existing Invoker query fingerprints byte-for-byte identical when SecurityMode is omitted or Invoker', async () => {
        const fpOmitted = await ComputeQueryFingerprintAsync(baseQuery, emptyRows);
        const fpInvoker = await ComputeQueryFingerprintAsync({ ...baseQuery, SecurityMode: 'Invoker' }, emptyRows);
        const fpNull = await ComputeQueryFingerprintAsync({ ...baseQuery, SecurityMode: null }, emptyRows);

        expect(fpInvoker).toBe(fpOmitted);
        expect(fpNull).toBe(fpOmitted);
    });

    it('produces a distinct fingerprint when SecurityMode is Definer and binds role Permissions only for Definer mode', async () => {
        const fpInvokerNoPerms = await ComputeQueryFingerprintAsync({ ...baseQuery, SecurityMode: 'Invoker' }, emptyRows);
        const fpInvokerWithPerms = await ComputeQueryFingerprintAsync(
            { ...baseQuery, SecurityMode: 'Invoker' },
            { ...emptyRows, Permissions: [{ RoleID: 'R1111111-1111-1111-1111-111111111111' }] },
        );
        expect(fpInvokerWithPerms).toBe(fpInvokerNoPerms);

        const fpDefinerRoleA = await ComputeQueryFingerprintAsync(
            { ...baseQuery, SecurityMode: 'Definer' },
            { ...emptyRows, Permissions: [{ RoleID: 'R1111111-1111-1111-1111-111111111111' }] },
        );
        const fpDefinerRoleAB = await ComputeQueryFingerprintAsync(
            { ...baseQuery, SecurityMode: 'Definer' },
            {
                ...emptyRows,
                Permissions: [
                    { RoleID: 'R1111111-1111-1111-1111-111111111111' },
                    { RoleID: 'R2222222-2222-2222-2222-222222222222' },
                ],
            },
        );
        const fpDefinerRoleBA = await ComputeQueryFingerprintAsync(
            { ...baseQuery, SecurityMode: 'Definer' },
            {
                ...emptyRows,
                Permissions: [
                    { RoleID: 'R2222222-2222-2222-2222-222222222222' },
                    { RoleID: 'R1111111-1111-1111-1111-111111111111' },
                ],
            },
        );

        expect(fpDefinerRoleA).not.toBe(fpInvokerNoPerms);
        expect(fpDefinerRoleAB).not.toBe(fpDefinerRoleA);
        // Order-independent role sorting
        expect(fpDefinerRoleBA).toBe(fpDefinerRoleAB);
    });

    it('changes QueryEngine.GetDefinitionSignature hash when SecurityMode flips between Invoker and Definer', () => {
        const queryID = 'AAAAAAAA-0000-0000-0000-000000000099';
        const makeEngineWithMode = (mode: 'Invoker' | 'Definer' | undefined): QueryEngine => {
            delete GetGlobalObjectStore()['___SINGLETON__QueryEngine'];
            const engine = QueryEngine.Instance;
            const query = {
                ID: queryID,
                SQL: baseQuery.SQL,
                SQLDialectID: null,
                UsesTemplate: false,
                ExternalDataSourceID: null,
                IsMaterialized: false,
                CacheValidationSQL: null,
                SecurityMode: mode,
                __mj_UpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
                GetPlatformSQL: () => baseQuery.SQL,
            } as unknown as MJQueryEntityExtended;
            const mutable = engine as unknown as Record<string, unknown>;
            mutable['_queries'] = [query];
            mutable['_parameters'] = [];
            mutable['_fields'] = [];
            mutable['_querySQLs'] = [];
            mutable['_dependencies'] = [];
            mutable['_permissions'] = [];
            return engine;
        };

        const sigOmitted = makeEngineWithMode(undefined).GetDefinitionSignature(queryID, 'sqlserver');
        const sigInvoker = makeEngineWithMode('Invoker').GetDefinitionSignature(queryID, 'sqlserver');
        const sigDefiner = makeEngineWithMode('Definer').GetDefinitionSignature(queryID, 'sqlserver');

        expect(sigOmitted).toBeDefined();
        expect(sigInvoker?.Hash).toBe(sigOmitted?.Hash);
        expect(sigDefiner?.Hash).not.toBe(sigInvoker?.Hash);

        // Changing QueryPermissions changes signature for Definer, not Invoker
        const invokerEngine = makeEngineWithMode('Invoker');
        (invokerEngine as unknown as Record<string, unknown>)['_permissions'] = [{ QueryID: queryID, RoleID: 'R1111111-1111-1111-1111-111111111111' }];
        expect(invokerEngine.GetDefinitionSignature(queryID, 'sqlserver')?.Hash).toBe(sigInvoker?.Hash);

        const definerEngine = makeEngineWithMode('Definer');
        (definerEngine as unknown as Record<string, unknown>)['_permissions'] = [{ QueryID: queryID, RoleID: 'R1111111-1111-1111-1111-111111111111' }];
        expect(definerEngine.GetDefinitionSignature(queryID, 'sqlserver')?.Hash).not.toBe(sigDefiner?.Hash);

        // Toggling IsServerSet on a parameter changes the definition signature
        const paramEngineFalse = makeEngineWithMode('Invoker');
        (paramEngineFalse as unknown as Record<string, unknown>)['_parameters'] = [
            { QueryID: queryID, Name: 'TenantID', Type: 'string', IsRequired: true, ValidationFilters: null, IsServerSet: false },
        ];
        const paramEngineTrue = makeEngineWithMode('Invoker');
        (paramEngineTrue as unknown as Record<string, unknown>)['_parameters'] = [
            { QueryID: queryID, Name: 'TenantID', Type: 'string', IsRequired: true, ValidationFilters: null, IsServerSet: true },
        ];
        expect(paramEngineTrue.GetDefinitionSignature(queryID, 'sqlserver')?.Hash).not.toBe(
            paramEngineFalse.GetDefinitionSignature(queryID, 'sqlserver')?.Hash,
        );
    });

    it('QueryCanonMemberAdapter includes SecurityMode in RequiredFields and detects Invoker->Definer drift', async () => {
        const adapter = new QueryCanonMemberAdapter();
        expect(adapter.RequiredFields).toContain('SecurityMode');

        const invokerFp = await ComputeQueryFingerprintAsync({ ...baseQuery, SecurityMode: 'Invoker' }, emptyRows);
        const evaluation = await adapter.Evaluate(
            {
                ID: 'Q-1',
                Name: 'OrgSummary',
                Status: 'Approved',
                ApprovedFingerprint: invokerFp,
                ApprovedAt: new Date('2026-01-01T00:00:00.000Z'),
                ApprovedByUserID: 'U-1',
                SQL: baseQuery.SQL,
                UsesTemplate: false,
                ExternalDataSourceID: null,
                SecurityMode: 'Definer',
            },
            { QueryRows: emptyRows },
        );

        expect(evaluation.State).toBe('Stale');
    });

    it('QueryDefinitionRowsFromEngine returns permission rows filtered case-insensitively by QueryID', async () => {
        delete GetGlobalObjectStore()['___SINGLETON__QueryEngine'];
        const engine = QueryEngine.Instance;
        const targetId = 'AAAAAAAA-1111-2222-3333-444444444444';
        const otherId = 'BBBBBBBB-1111-2222-3333-444444444444';
        const roleA = 'R1111111-1111-1111-1111-111111111111';
        const roleB = 'R2222222-2222-2222-2222-222222222222';
        const mutable = engine as unknown as Record<string, unknown>;
        mutable['_querySQLs'] = [{ QueryID: targetId.toLowerCase(), SQLDialectID: 'D1', SQL: 'SELECT 1' }];
        mutable['_parameters'] = [{ QueryID: targetId, Name: 'OrgID', Type: 'string', IsRequired: true, IsServerSet: true, ValidationFilters: null }];
        mutable['_permissions'] = [
            { QueryID: targetId.toLowerCase(), RoleID: roleA },
            { QueryID: otherId, RoleID: roleB },
        ];

        const rows = QueryDefinitionRowsFromEngine(targetId);
        expect(rows.SQLs).toHaveLength(1);
        expect(rows.Parameters).toHaveLength(1);
        expect(rows.Permissions).toEqual([{ QueryID: targetId.toLowerCase(), RoleID: roleA }]);

        // Confirm returned Permissions actively feed ComputeQueryFingerprintAsync for Definer mode
        const fpWithPerms = await ComputeQueryFingerprintAsync({ ...baseQuery, SecurityMode: 'Definer' }, rows);
        const fpWithoutPerms = await ComputeQueryFingerprintAsync(
            { ...baseQuery, SecurityMode: 'Definer' },
            { SQLs: rows.SQLs, Parameters: rows.Parameters, Permissions: [] },
        );
        expect(fpWithPerms).not.toBe(fpWithoutPerms);
    });
});
