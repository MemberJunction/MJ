import { describe, it, expect } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import {
    BuildRLSViewGraph,
    ContainsSessionOrVolatileFunction,
    MatchPostgreSQLHierarchyFunction,
    ToSnakeCaseIdentifier,
} from '../rlsViewGraph';

function makeEntity(schema: string, baseTable: string, baseView: string, name: string): EntityInfo {
    return new EntityInfo({
        ID: `id-${name}`,
        Name: name,
        SchemaName: schema,
        BaseTable: baseTable,
        BaseView: baseView,
    });
}

describe('RLSViewGraph', () => {
    const entities = [
        makeEntity('__mj', 'Task', 'vwTasks', 'MJ: Tasks'),
        makeEntity('__mj', 'AIAgent', 'vwAIAgents', 'MJ: AI Agents'),
        makeEntity('__mj', 'AIAgentCategory', 'vwAIAgentCategories', 'MJ: AI Agent Categories'),
        makeEntity('__mj', 'Project', 'vwProjects', 'MJ: Projects'),
        makeEntity('__mj', 'APIKey', 'vwAPIKeys', 'MJ: API Keys'),
        makeEntity('__mj', 'APIKeyScope', 'vwAPIKeyScopes', 'MJ: API Key Scopes'),
    ];

    it('resolves transitive view -> view -> table and inline TVF dependencies on SQL Server', () => {
        const graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: 'v:3|vm:2026-12-29|p:1|pm:2026-12-29',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwAIUsageFacts', SrcType: 'V', RefSchema: '__mj', RefObject: 'vwAIAgentRuns', RefType: 'V' },
                    { SrcSchema: '__mj', SrcObject: 'vwAIAgentRuns', SrcType: 'V', RefSchema: '__mj', RefObject: 'AIAgentRun', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwTasks', SrcType: 'V', RefSchema: '__mj', RefObject: 'Task', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwTasks', SrcType: 'V', RefSchema: '__mj', RefObject: 'Project', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwTasks', SrcType: 'V', RefSchema: '__mj', RefObject: 'fnTaskParentID_GetHierarchyMeta', RefType: 'IF' },
                    { SrcSchema: '__mj', SrcObject: 'fnTaskParentID_GetHierarchyMeta', SrcType: 'IF', RefSchema: '__mj', RefObject: 'Task', RefType: 'U' },
                ],
                Policies: [
                    { TableSchema: '__mj', TableName: 'Project', PolicyName: 'sp_rls_Project', IsMJPolicy: true },
                ],
                Annotations: [],
            },
            entities
        );

        const usageRes = graph.ResolveReachable(['__mj.vwAIUsageFacts']);
        expect(usageRes.HasUnresolvable).toBe(false);
        expect(usageRes.ReachableTables.has('__mj.aiagentrun')).toBe(true);

        const taskRes = graph.ResolveReachable(['__mj.vwTasks']);
        expect(taskRes.HasUnresolvable).toBe(false);
        expect(taskRes.ReachableTables.has('__mj.task')).toBe(true);
        expect(taskRes.ReachableTables.has('__mj.project')).toBe(true);
        expect(taskRes.HasCustomPolicy).toBe(false);
    });

    it('special-cases PostgreSQL hierarchy functions and marks unknown user functions unresolvable', () => {
        expect(ToSnakeCaseIdentifier('AIAgentCategory')).toBe('ai_agent_category');
        expect(ToSnakeCaseIdentifier('APIScope')).toBe('api_scope');
        expect(ToSnakeCaseIdentifier('Task')).toBe('task');
        expect(ToSnakeCaseIdentifier('HTMLParser2Value')).toBe('html_parser2_value');
        expect(ToSnakeCaseIdentifier('A'.repeat(20_000))).toBe('a'.repeat(20_000));
        expect(MatchPostgreSQLHierarchyFunction('__mj', 'fn_ai_agent_category_parent_id_get_hierarchy_meta', entities)).toBe('__mj.aiagentcategory');
        expect(MatchPostgreSQLHierarchyFunction('__mj', 'fn_task_parent_id_get_hierarchy_meta', entities)).toBe('__mj.task');
        expect(MatchPostgreSQLHierarchyFunction('__mj', 'fn_custom_secret_lookup', entities)).toBeNull();

        const graph = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'v:2|p:0',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwTasks', SrcType: 'v', RefSchema: '__mj', RefObject: 'Task', RefType: 'r' },
                    { SrcSchema: '__mj', SrcObject: 'vwTasks', SrcType: 'v', RefSchema: '__mj', RefObject: 'fn_task_parent_id_get_hierarchy_meta', RefType: 'f' },
                    { SrcSchema: '__mj', SrcObject: 'vwOpaque', SrcType: 'v', RefSchema: '__mj', RefObject: 'fn_custom_secret_lookup', RefType: 'f' },
                ],
                Policies: [],
                Annotations: [],
            },
            entities
        );

        const taskRes = graph.ResolveReachable(['__mj.vwTasks']);
        expect(taskRes.HasUnresolvable).toBe(false);
        expect(taskRes.ReachableTables.has('__mj.task')).toBe(true);

        const opaqueRes = graph.ResolveReachable(['__mj.vwOpaque']);
        expect(opaqueRes.HasUnresolvable).toBe(true);
        expect(opaqueRes.UnresolvableNodes).toContain('__mj.vwopaque');
    });

    it('marks non-MJ policies, broken views, unknown roots, and non-wrapper session-context views as fail-closed', () => {
        const graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: 'v:4|p:2',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwBroken', SrcType: 'V', IsUnresolvable: true },
                    { SrcSchema: '__mj', SrcObject: 'vwCustomSession', SrcType: 'V', RefSchema: '__mj', RefObject: 'Task', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwAgentChannelParticipants', SrcType: 'V', RefSchema: '__mj', RefObject: 'AgentChannelParticipant', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwWithCustomPolicy', SrcType: 'V', RefSchema: 'dbo', RefObject: 'SecretTable', RefType: 'U' },
                ],
                Policies: [
                    { TableSchema: 'dbo', TableName: 'SecretTable', PolicyName: 'custom_tenant_policy', IsMJPolicy: false },
                ],
                Annotations: [
                    { SchemaName: '__mj', ObjectName: 'vwCustomSession', IsRLSWrapper: false, HasSessionOrVolatileFn: true },
                    { SchemaName: '__mj', ObjectName: 'vwAgentChannelParticipants', IsRLSWrapper: true, HasSessionOrVolatileFn: true },
                ],
            },
            entities
        );

        expect(graph.ResolveReachable(['__mj.vwBroken']).HasUnresolvable).toBe(true);
        expect(graph.ResolveReachable(['__mj.vwCustomSession']).UsesSessionOrVolatileFunction).toBe(true);

        // MJ's own RLS wrapper view is tracked in ReachableRLSWrapperViews, NOT flagged as custom session-context
        const wrapperRes = graph.ResolveReachable(['__mj.vwAgentChannelParticipants']);
        expect(wrapperRes.UsesSessionOrVolatileFunction).toBe(false);
        expect(wrapperRes.ReachableRLSWrapperViews.has('__mj.vwagentchannelparticipants')).toBe(true);

        expect(graph.ResolveReachable(['__mj.vwWithCustomPolicy']).HasCustomPolicy).toBe(true);

        // Unknown root not in KnownObjects and not in knownBaseTables fails closed
        const knownTables = new Set(['__mj.task']);
        expect(graph.ResolveReachable(['custom.vwUnknown'], knownTables).HasUnresolvable).toBe(true);
        expect(graph.ResolveReachable(['__mj.task'], knownTables).HasUnresolvable).toBe(false);

        const diag = graph.GetDiagnostics();
        expect(diag.Platform).toBe('sqlserver');
        expect(diag.UnresolvableObjects).toContain('__mj.vwbroken');
        expect(diag.TablesWithCustomPolicy).toContain('dbo.secrettable');
        expect(diag.RLSWrapperViews).toContain('__mj.vwagentchannelparticipants');
    });

    it('detects session-context and time/role-volatile functions in SQL while ignoring literals and comments', () => {
        expect(ContainsSessionOrVolatileFunction("SELECT * FROM t WHERE UserID = SESSION_CONTEXT(N'mj.user_id')")).toBe(true);
        expect(ContainsSessionOrVolatileFunction("SELECT current_setting('mj.user_id', true)")).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= GETDATE()')).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= SYSUTCDATETIME()')).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= NOW()')).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= CURRENT_TIMESTAMP')).toBe(true);
        expect(ContainsSessionOrVolatileFunction("SELECT * FROM t WHERE IS_MEMBER('db_owner') = 1")).toBe(true);
        expect(ContainsSessionOrVolatileFunction("SELECT * FROM t WHERE pg_has_role('admin', 'MEMBER')")).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= SYSDATETIMEOFFSET()')).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= SYSDATETIME()')).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CreatedAt >= CURRENT_DATE')).toBe(true);
        expect(ContainsSessionOrVolatileFunction('SELECT * FROM t WHERE CONTEXT_INFO() IS NOT NULL')).toBe(true);

        // String literals and comments must not false-positive
        expect(ContainsSessionOrVolatileFunction("SELECT 'GETDATE() NOW() SESSION_CONTEXT()' AS Label -- current_timestamp")).toBe(false);
        expect(ContainsSessionOrVolatileFunction("SELECT ID FROM __mj.vwTasks WHERE Status = 'Active'")).toBe(false);
    });

    it('fails closed on blank RefType for non-empty RefObject and on objects in schemas without VIEW DEFINITION', () => {
        const graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: 'v:2|p:0',
                ReadableSchemas: ['__mj'],
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwBlankRefType', SrcType: 'V', RefSchema: '__mj', RefObject: 'HiddenObj', RefType: null },
                    { SrcSchema: '__mj', SrcObject: 'vwCrossSchema', SrcType: 'V', RefSchema: 'finance', RefObject: 'Ledger', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwSafe', SrcType: 'V', RefSchema: '__mj', RefObject: 'Task', RefType: 'U' },
                ],
                Policies: [],
                Annotations: [],
            },
            entities
        );

        const blankTypeRes = graph.ResolveReachable(['__mj.vwBlankRefType']);
        expect(blankTypeRes.HasUnresolvable).toBe(true);
        expect(blankTypeRes.UnresolvableNodes).toContain('__mj.vwblankreftype');

        const knownTables = new Set(['__mj.task', 'finance.ledger']);
        const crossSchemaRes = graph.ResolveReachable(['__mj.vwCrossSchema'], knownTables);
        expect(crossSchemaRes.HasUnresolvable).toBe(true);
        expect(crossSchemaRes.UnresolvableNodes).toContain('finance.ledger');

        const safeRes = graph.ResolveReachable(['__mj.vwSafe'], knownTables);
        expect(safeRes.HasUnresolvable).toBe(false);
        expect(safeRes.ReachableTables.has('__mj.task')).toBe(true);
    });
});
