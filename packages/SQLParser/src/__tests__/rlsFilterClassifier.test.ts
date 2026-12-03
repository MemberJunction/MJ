import { describe, expect, it } from 'vitest';
import {
    ClassifyRowLevelSecurityFilter,
    ClassifyRowLevelSecurityFilterForPlatform,
    MostRestrictiveRLSLayer,
    RewriteFilterForNativeEnforcement,
    RLS_FILTER_CLASSIFIER_VERSION,
    type RLSFilterCatalog,
    type RLSFilterEntitySchema,
} from '../rlsFilterClassifier.js';

const CONVERSATION_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Conversations',
    SchemaName: '__mj',
    BaseTable: 'Conversation',
    BaseView: 'vwConversations',
    BaseTableColumns: ['ID', 'UserID', 'ExternalID', 'Name', 'Status', 'Type'],
    ViewOnlyColumns: ['User', 'Environment'],
};

const CONVERSATION_DETAIL_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Conversation Details',
    SchemaName: '__mj',
    BaseTable: 'ConversationDetail',
    BaseView: 'vwConversationDetails',
    BaseTableColumns: ['ID', 'ConversationID', 'UserID', 'Message', 'Role'],
    ViewOnlyColumns: ['Conversation', 'User'],
};

const GRAPH_PERMISSION_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Graph Permissions',
    SchemaName: '__mj',
    BaseTable: 'GraphPermission',
    BaseView: 'vwGraphPermissions',
    BaseTableColumns: ['ID', 'GraphID', 'UserID', 'RoleID', 'PermissionLevel'],
    ViewOnlyColumns: ['Graph', 'User', 'Role'],
};

const CHILD_ISA_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'Meetings',
    SchemaName: 'tasks',
    BaseTable: 'Meeting',
    BaseView: 'vwMeetings',
    BaseTableColumns: ['ID', 'TranscriptID', 'Location'],
    ViewOnlyColumns: ['OrganizerName'],
    ParentChain: [
        {
            EntityName: 'Activities',
            SchemaName: 'common',
            BaseTable: 'Activity',
            JoinColumn: 'ID',
            BaseTableColumns: ['ID', 'OwnerUserID', 'Visibility', 'Title'],
        },
    ],
};

const TEST_CATALOG: RLSFilterCatalog = {
    DefaultSchema: '__mj',
    Entities: [CONVERSATION_ENTITY, CONVERSATION_DETAIL_ENTITY, GRAPH_PERMISSION_ENTITY, CHILD_ISA_ENTITY],
};

describe('RLS Deterministic SQL Filter Classifier', () => {
    it('classifies direct base-table column + stamped token filter as Native on both platforms', () => {
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: "UserID = '{{UserID}}'",
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
            AnalyzedAt: '2026-12-03T00:00:00.000Z',
        });

        expect(analysis.ClassifierVersion).toBe(RLS_FILTER_CLASSIFIER_VERSION);
        expect(analysis.AnalyzedAt).toBe('2026-12-03T00:00:00.000Z');
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.sqlserver.Tokens).toEqual(['UserID']);
        expect(analysis.Platforms.sqlserver.BaseTableColumnsUsed).toEqual(['UserID']);
        expect(analysis.Platforms.sqlserver.RequiredIndexes).toEqual([
            {
                SchemaName: '__mj',
                TableName: 'Conversation',
                Columns: ['UserID'],
                Reason: "Filtered by RLS predicate on 'MJ: Conversations'",
            },
        ]);
    });

    it('rewrites eligible vw* base-view subquery references to base tables and keeps Native', () => {
        const filterText = "ConversationID IN (SELECT ID FROM __mj.vwConversations WHERE ExternalID = '{{ScopeResourceID}}')";
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: filterText,
            Entity: CONVERSATION_DETAIL_ENTITY,
            Catalog: TEST_CATALOG,
        });

        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.sqlserver.RewritableViews).toEqual([
            {
                FromSchema: '__mj',
                FromName: 'vwConversations',
                ToSchema: '__mj',
                ToTable: 'Conversation',
                EntityName: 'MJ: Conversations',
            },
        ]);
        expect(analysis.Platforms.sqlserver.RequiredIndexes.map(i => `${i.SchemaName}.${i.TableName}:${i.Columns.join(',')}`)).toEqual([
            '__mj.Conversation:ExternalID',
            '__mj.ConversationDetail:ConversationID',
        ]);

        const rewrittenSS = RewriteFilterForNativeEnforcement(filterText, 'sqlserver', CONVERSATION_DETAIL_ENTITY, TEST_CATALOG);
        expect(rewrittenSS.SQL).toContain('[__mj].[Conversation]');
        expect(rewrittenSS.SQL).not.toContain('vwConversations');
        expect(rewrittenSS.SQL).toContain("SESSION_CONTEXT(N'mj.scope_resource_id')");

        const rewrittenPG = RewriteFilterForNativeEnforcement(filterText, 'postgresql', CONVERSATION_DETAIL_ENTITY, TEST_CATALOG);
        expect(rewrittenPG.SQL).toContain('"__mj"."Conversation"');
        expect(rewrittenPG.SQL).toContain("NULLIF(current_setting('mj.scope_resource_id', true), '')");
    });

    it('classifies view-only target column as View on both platforms', () => {
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: "User = '{{UserEmail}}'",
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
        });

        expect(analysis.Platforms.sqlserver.Layer).toBe('View');
        expect(analysis.Platforms.postgresql.Layer).toBe('View');
        expect(analysis.Platforms.sqlserver.Reasons.some(r => r.includes('view-only/virtual field'))).toBe(true);
    });

    it('classifies view-only column read inside a subquery vw* as View', () => {
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: "ConversationID IN (SELECT c.ID FROM __mj.vwConversations c WHERE c.User = '{{UserEmail}}')",
            Entity: CONVERSATION_DETAIL_ENTITY,
            Catalog: TEST_CATALOG,
        });

        expect(analysis.Platforms.sqlserver.Layer).toBe('View');
        expect(analysis.Platforms.postgresql.Layer).toBe('View');
        expect(analysis.Platforms.sqlserver.Reasons.some(r => r.includes('view-only column(s) [User]'))).toBe(true);
    });

    it('classifies unknown vw* view not in entity catalog as View', () => {
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: "ID IN (SELECT AccountID FROM vwAccountCompanyIntegrations WHERE Email = '{{UserEmail}}')",
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
        });

        expect(analysis.Platforms.sqlserver.Layer).toBe('View');
        expect(analysis.Platforms.postgresql.Layer).toBe('View');
        expect(analysis.Platforms.sqlserver.Reasons.some(r => r.includes('vwAccountCompanyIntegrations'))).toBe(true);
    });

    it('classifies self-referencing filter as View on SQL Server and Native with SECURITY DEFINER helper on PostgreSQL', () => {
        const filterText =
            "UserID = '{{UserID}}' OR GraphID NOT IN (SELECT d.GraphID FROM __mj.GraphPermission d WHERE d.UserID = '{{UserID}}' AND d.PermissionLevel = 'None')";
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: filterText,
            Entity: GRAPH_PERMISSION_ENTITY,
            Catalog: TEST_CATALOG,
        });

        expect(analysis.Platforms.sqlserver.Layer).toBe('View');
        expect(analysis.Platforms.sqlserver.RequiresSelfReferenceHelper).toBe(false);
        expect(analysis.Platforms.sqlserver.Reasons.some(r => r.includes('33503'))).toBe(true);

        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.RequiresSelfReferenceHelper).toBe(true);
        expect(analysis.Platforms.postgresql.Reasons.some(r => r.includes('SECURITY DEFINER'))).toBe(true);
    });

    it('classifies IS-A parent table column as Native and records RequiredParentJoins', () => {
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText: "OwnerUserID = '{{UserID}}'",
            Entity: CHILD_ISA_ENTITY,
            Catalog: TEST_CATALOG,
        });

        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        expect(analysis.Platforms.postgresql.Layer).toBe('Native');
        expect(analysis.Platforms.sqlserver.RequiredParentJoins).toEqual(['common.Activity']);
        expect(analysis.Platforms.sqlserver.RequiredIndexes).toEqual([
            {
                SchemaName: 'common',
                TableName: 'Activity',
                Columns: ['OwnerUserID'],
                Reason: "IS-A parent column filtered by RLS predicate on 'Meetings'",
            },
        ]);
    });

    it('classifies unmapped token (e.g. ActingCompanyIDs), forbidden function, and syntax errors as Application', () => {
        const unmapped = ClassifyRowLevelSecurityFilter({
            FilterText: 'ID IN ({{ActingCompanyIDs}})',
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
        });
        expect(unmapped.Platforms.sqlserver.Layer).toBe('Application');
        expect(unmapped.Platforms.postgresql.Layer).toBe('Application');

        const forbidden = ClassifyRowLevelSecurityFilterForPlatform(
            "UserID = '{{UserID}}' AND set_config('mj.user_id', 'x', true) = 'x'",
            'postgresql',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(forbidden.Layer).toBe('Application');
        expect(forbidden.Reasons.some(r => r.includes('forbidden'))).toBe(true);

        const broken = ClassifyRowLevelSecurityFilterForPlatform(
            'UserID = ((SELECT FROM WHERE',
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(broken.Layer).toBe('Application');

        const unknownCol = ClassifyRowLevelSecurityFilterForPlatform(
            "NonExistentColumn = '{{UserID}}'",
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(unknownCol.Layer).toBe('Application');
    });

    it('supports OuterColumnReplacements when rewriting for SQL Server inline TVF parameters', () => {
        const rewritten = RewriteFilterForNativeEnforcement(
            "UserID = '{{UserID}}' AND ExternalID = '{{ScopeResourceID}}'",
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG,
            {
                OuterColumnReplacements: {
                    userid: '@UserID',
                    externalid: '@ExternalID',
                },
            }
        );

        expect(rewritten.SQL).toBe(
            "@UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND @ExternalID = NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.scope_resource_id')), N'')"
        );
        expect(rewritten.ReplacedTokens).toEqual(['UserID', 'ScopeResourceID']);
        expect(rewritten.UnmappedTokens).toEqual([]);
    });

    it('ranks Application > View > Native in MostRestrictiveRLSLayer', () => {
        expect(MostRestrictiveRLSLayer('Native', 'Native')).toBe('Native');
        expect(MostRestrictiveRLSLayer('Native', 'View')).toBe('View');
        expect(MostRestrictiveRLSLayer('View', 'Application')).toBe('Application');
        expect(MostRestrictiveRLSLayer('Application', 'Native')).toBe('Application');
    });

    it('detects embedded tokens inside larger string literals and elevates to Application', () => {
        const embedded = ClassifyRowLevelSecurityFilter({
            FilterText: "Name LIKE '%{{UserEmail}}%'",
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
        });
        expect(embedded.Platforms.sqlserver.Layer).toBe('Application');
        expect(embedded.Platforms.sqlserver.Tokens).toContain('UserEmail');
        expect(embedded.Platforms.sqlserver.Reasons.some(r => r.includes('embedded inside a larger string literal'))).toBe(true);
    });

    it('resolves BaseTable-qualified outer columns and outer-only columns inside single-source correlated subqueries', () => {
        const qualified = ClassifyRowLevelSecurityFilterForPlatform(
            "[Conversation].[UserID] = '{{UserID}}'",
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(qualified.Layer).toBe('Native');
        expect(qualified.BaseTableColumnsUsed).toContain('UserID');

        const correlated = ClassifyRowLevelSecurityFilterForPlatform(
            "EXISTS (SELECT 1 FROM __mj.ConversationDetail d WHERE d.ConversationID = ID AND d.Message = ExternalID)",
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(correlated.Layer).toBe('Native');
        expect(correlated.BaseTableColumnsUsed).toEqual(expect.arrayContaining(['ExternalID']));
    });

    it('guards PostgreSQL UUID session casts with a regex CASE to return NULL instead of throwing 22P02', () => {
        const pg = RewriteFilterForNativeEnforcement("UserID = '{{UserID}}'", 'postgresql', CONVERSATION_ENTITY, TEST_CATALOG);
        expect(pg.SQL).toContain('CASE WHEN');
        expect(pg.SQL).toContain('::uuid ELSE NULL END');
    });
});
