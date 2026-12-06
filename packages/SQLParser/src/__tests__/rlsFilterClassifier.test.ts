import { describe, expect, it } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls, FindForbiddenRLSObjectReferences } from '../callerSqlFunctions.js';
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
    ColumnTypes: {
        id: 'uuid',
        userid: 'uuid',
        externalid: 'text',
        name: 'text',
        status: 'text',
        type: 'text',
        user: 'text',
        environment: 'text',
    },
};

const CONVERSATION_DETAIL_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Conversation Details',
    SchemaName: '__mj',
    BaseTable: 'ConversationDetail',
    BaseView: 'vwConversationDetails',
    BaseTableColumns: ['ID', 'ConversationID', 'UserID', 'Message', 'Role'],
    ViewOnlyColumns: ['Conversation', 'User'],
    ColumnTypes: {
        id: 'uuid',
        conversationid: 'uuid',
        userid: 'uuid',
        message: 'text',
        role: 'text',
    },
};

const GRAPH_PERMISSION_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Graph Permissions',
    SchemaName: '__mj',
    BaseTable: 'GraphPermission',
    BaseView: 'vwGraphPermissions',
    BaseTableColumns: ['ID', 'GraphID', 'UserID', 'RoleID', 'PermissionLevel'],
    ViewOnlyColumns: ['Graph', 'User', 'Role'],
    ColumnTypes: {
        id: 'uuid',
        graphid: 'uuid',
        userid: 'uuid',
        roleid: 'uuid',
        permissionlevel: 'text',
    },
};

const CHILD_ISA_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'Meetings',
    SchemaName: 'tasks',
    BaseTable: 'Meeting',
    BaseView: 'vwMeetings',
    BaseTableColumns: ['ID', 'TranscriptID', 'Location'],
    ViewOnlyColumns: ['OrganizerName'],
    ColumnTypes: {
        id: 'uuid',
        transcriptid: 'uuid',
        location: 'text',
    },
    ParentChain: [
        {
            EntityName: 'Activities',
            SchemaName: 'common',
            BaseTable: 'Activity',
            JoinColumn: 'ID',
            BaseTableColumns: ['ID', 'OwnerUserID', 'Visibility', 'Title'],
            ColumnTypes: {
                id: 'uuid',
                owneruserid: 'uuid',
                visibility: 'text',
                title: 'text',
            },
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
            FilterText: "UserID = '{{UserID}}' AND ID IN (SELECT AccountID FROM vwAccountCompanyIntegrations WHERE IsActive = 1)",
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

    // --- B4 regression suite ---

    it('B4.1: scans {{UserID}} inside PostgreSQL ARRAY[...] syntax instead of treating [ as an identifier quote', () => {
        const pgClass = ClassifyRowLevelSecurityFilterForPlatform(
            `UserID = ANY(ARRAY['{{UserID}}']::uuid[])`,
            'postgresql',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(pgClass.Tokens).toEqual(['UserID']);
        expect(pgClass.Layer).toBe('Native');

        const pgRewrite = RewriteFilterForNativeEnforcement(
            `UserID = ANY(ARRAY['{{UserID}}']::uuid[])`,
            'postgresql',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(pgRewrite.ReplacedTokens).toEqual(['UserID']);
        expect(pgRewrite.SQL).not.toContain('{{UserID}}');
        expect(pgRewrite.SQL).toContain("current_setting('mj.user_id', true)");
    });

    it('B4.2: never classifies scalar UDF calls (e.g. dbo.fnCanSee) as Native', () => {
        const ss = ClassifyRowLevelSecurityFilterForPlatform(
            `dbo.fnCanSee(ID, '{{UserID}}') = 1`,
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(ss.Layer).not.toBe('Native');
        expect(ss.ReferencedObjects.some(o => o.Kind === 'Function' && o.Name === 'fnCanSee')).toBe(true);

        const pg = ClassifyRowLevelSecurityFilterForPlatform(
            `public.fn_can_see("ID", '{{UserID}}') = true`,
            'postgresql',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(pg.Layer).not.toBe('Native');
    });

    it('B4.3: never classifies unknown objects outside the catalog (e.g. ActiveMembers) as Native', () => {
        const ss = ClassifyRowLevelSecurityFilterForPlatform(
            `ID IN (SELECT MemberID FROM ActiveMembers)`,
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(ss.Layer).not.toBe('Native');
        expect(ss.Reasons.some(r => r.includes('ActiveMembers') && r.includes('not in the entity catalog'))).toBe(true);

        const pg = ClassifyRowLevelSecurityFilterForPlatform(
            `"ID" IN (SELECT "MemberID" FROM "ActiveMembers")`,
            'postgresql',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(pg.Layer).not.toBe('Native');
    });

    it('B4.4: does not fall back to unqualified view names when an explicit schema misses the catalog (crm.vwUsers)', () => {
        const usersEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Users',
            SchemaName: '__mj',
            BaseTable: 'User',
            BaseView: 'vwUsers',
            BaseTableColumns: ['ID', 'Email'],
            ViewOnlyColumns: [],
        };
        const catalogWithUsers: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [...TEST_CATALOG.Entities, usersEntity],
        };
        const ss = ClassifyRowLevelSecurityFilterForPlatform(
            `UserID IN (SELECT ID FROM crm.vwUsers)`,
            'sqlserver',
            CONVERSATION_ENTITY,
            catalogWithUsers
        );
        expect(ss.Layer).not.toBe('Native');
        expect(ss.RewritableViews).toHaveLength(0);

        const rewritten = RewriteFilterForNativeEnforcement(
            `UserID IN (SELECT ID FROM crm.vwUsers)`,
            'sqlserver',
            CONVERSATION_ENTITY,
            catalogWithUsers
        );
        expect(rewritten.SQL).toContain('crm.vwUsers');
        expect(rewritten.SQL).not.toContain('[__mj].[User]');
    });

    it('B4.5: catches unqualified view-only columns inside multi-source subqueries in both directions', () => {
        // Direction 1: inner multi-source subquery reads unqualified view-only column `Conversation` from vwConversationDetails
        const innerViewOnly = ClassifyRowLevelSecurityFilterForPlatform(
            `EXISTS (SELECT 1 FROM __mj.vwConversationDetails d JOIN __mj.GraphPermission gp ON gp.UserID = d.UserID WHERE Conversation = 'x')`,
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(innerViewOnly.Layer).not.toBe('Native');

        // Direction 2: multi-source subquery reads unqualified view-only column `Environment` from outer Conversation entity
        const outerViewOnly = ClassifyRowLevelSecurityFilterForPlatform(
            `EXISTS (SELECT 1 FROM __mj.ConversationDetail d JOIN __mj.GraphPermission gp ON gp.UserID = d.UserID WHERE Environment = 'prod')`,
            'sqlserver',
            CONVERSATION_ENTITY,
            TEST_CATALOG
        );
        expect(outerViewOnly.Layer).not.toBe('Native');
    });

    it('B4.6: respects column types for text=UserID comparisons and rejects IN (\'{{RoleIDs}}\')', () => {
        const textOwnerEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Linked Records',
            SchemaName: '__mj',
            BaseTable: 'LinkedRecord',
            BaseView: 'vwLinkedRecords',
            BaseTableColumns: ['ID', 'LinkedEntityRecordID', 'RoleID', 'Score'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                linkedentityrecordid: 'text',
                roleid: 'uuid',
                score: 'numeric',
            },
        };
        const textCatalog: RLSFilterCatalog = { DefaultSchema: '__mj', Entities: [textOwnerEntity] };

        const textRewritePG = RewriteFilterForNativeEnforcement(
            `LinkedEntityRecordID = '{{UserID}}'`,
            'postgresql',
            textOwnerEntity,
            textCatalog
        );
        expect(textRewritePG.SQL).toBe(`LinkedEntityRecordID = NULLIF(current_setting('mj.user_id', true), '')`);
        expect(textRewritePG.SQL).not.toContain('::uuid');

        const textRewriteSS = RewriteFilterForNativeEnforcement(
            `LinkedEntityRecordID = '{{UserID}}'`,
            'sqlserver',
            textOwnerEntity,
            textCatalog
        );
        expect(textRewriteSS.SQL).toBe(`LinkedEntityRecordID = NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'')`);
        expect(textRewriteSS.SQL).not.toContain('UNIQUEIDENTIFIER');

        const csvIn = ClassifyRowLevelSecurityFilterForPlatform(
            `RoleID IN ('{{RoleIDs}}')`,
            'sqlserver',
            textOwnerEntity,
            textCatalog
        );
        expect(csvIn.Layer).toBe('Application');
        expect(csvIn.Reasons.some(r => r.includes('comma-separated'))).toBe(true);

        const numericMismatch = ClassifyRowLevelSecurityFilterForPlatform(
            `Score = '{{UserID}}'`,
            'postgresql',
            textOwnerEntity,
            textCatalog
        );
        expect(numericMismatch.Layer).toBe('Application');
    });

    it('B4 unbound: never classifies unbound filters as Native and marks them IsUnverified', () => {
        const unbound = ClassifyRowLevelSecurityFilter({
            FilterText: `Name LIKE 'A%'`,
            Entity: null,
            Catalog: TEST_CATALOG,
        });
        expect(unbound.Platforms.sqlserver.Layer).toBe('Application');
        expect(unbound.Platforms.sqlserver.IsUnverified).toBe(true);
        expect(unbound.Platforms.postgresql.Layer).toBe('Application');
        expect(unbound.Platforms.postgresql.IsUnverified).toBe(true);
    });

    it('B2 schema-bound helper view: allows verified SchemaBoundViews (e.g. vwUserHeldAuthorizations) as Native', () => {
        const catalogWithBoundView: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [CONVERSATION_ENTITY],
            SchemaBoundViews: [{ SchemaName: '__mj', ViewName: 'vwUserHeldAuthorizations', ColumnTypes: { userid: 'uuid', authorizationid: 'uuid' } }],
        };
        const res = ClassifyRowLevelSecurityFilter({
            FilterText: `UserID IN (SELECT a.UserID FROM __mj.vwUserHeldAuthorizations a WHERE a.UserID = '{{UserID}}')`,
            Entity: CONVERSATION_ENTITY,
            Catalog: catalogWithBoundView,
        });
        expect(res.Platforms.sqlserver.Layer).toBe('Native');
        expect(res.Platforms.postgresql.Layer).toBe('Native');
    });

    it('B4.6 strict column-type pairing: handles LOWER(text), multi-element IN, uuid=text ScopeResourceID, RoleID={{RoleIDs}}, and untyped columns', () => {
        const typedEntity: RLSFilterEntitySchema = {
            EntityName: 'Typed Entity',
            SchemaName: '__mj',
            BaseTable: 'TypedEntity',
            BaseView: 'vwTypedEntities',
            BaseTableColumns: ['ID', 'LinkedEntityRecordID', 'ResourceID', 'RoleID', 'UnknownCol'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                linkedentityrecordid: 'text',
                resourceid: 'uuid',
                roleid: 'uuid',
                // UnknownCol deliberately has no type entry
            },
        };
        const cat: RLSFilterCatalog = { DefaultSchema: '__mj', Entities: [typedEntity] };

        // LOWER(LinkedEntityRecordID) = '{{UserID}}' -> text expression (no ::uuid cast on PG!)
        const lowerRes = ClassifyRowLevelSecurityFilter({
            FilterText: `LOWER(LinkedEntityRecordID) = '{{UserID}}'`,
            Entity: typedEntity,
            Catalog: cat,
        });
        expect(lowerRes.Platforms.postgresql.Layer).toBe('Native');
        const lowerPgRewrite = RewriteFilterForNativeEnforcement(`LOWER(LinkedEntityRecordID) = '{{UserID}}'`, 'postgresql', typedEntity, cat);
        expect(lowerPgRewrite.SQL).not.toContain('::uuid');

        // X IN ('a', '{{UserID}}') on text column -> text expression; on untyped column -> Application
        const inTextRewrite = RewriteFilterForNativeEnforcement(`LinkedEntityRecordID IN ('a', '{{UserID}}')`, 'postgresql', typedEntity, cat);
        expect(inTextRewrite.SQL).not.toContain('::uuid');
        const inUntyped = ClassifyRowLevelSecurityFilter({
            FilterText: `UnknownCol IN ('a', '{{UserID}}')`,
            Entity: typedEntity,
            Catalog: cat,
        });
        expect(inUntyped.Platforms.sqlserver.Layer).toBe('Application');
        expect(inUntyped.Platforms.postgresql.Layer).toBe('Application');

        // ResourceID = '{{ScopeResourceID}}' on uuid column (PG uuid = text mismatch) -> Application
        const uuidVsTextToken = ClassifyRowLevelSecurityFilter({
            FilterText: `ResourceID = '{{ScopeResourceID}}'`,
            Entity: typedEntity,
            Catalog: cat,
        });
        expect(uuidVsTextToken.Platforms.sqlserver.Layer).toBe('Application');
        expect(uuidVsTextToken.Platforms.postgresql.Layer).toBe('Application');

        // RoleID = '{{RoleIDs}}' (CSV token outside split TVF) -> Application
        const csvScalar = ClassifyRowLevelSecurityFilter({
            FilterText: `RoleID = '{{RoleIDs}}'`,
            Entity: typedEntity,
            Catalog: cat,
        });
        expect(csvScalar.Platforms.sqlserver.Layer).toBe('Application');
        expect(csvScalar.Platforms.postgresql.Layer).toBe('Application');

        // Untyped column `UnknownCol = '{{UserID}}'` -> NEVER assumed uuid -> Application
        const untypedEq = ClassifyRowLevelSecurityFilter({
            FilterText: `UnknownCol = '{{UserID}}'`,
            Entity: typedEntity,
            Catalog: cat,
        });
        expect(untypedEq.Platforms.sqlserver.Layer).toBe('Application');
        expect(untypedEq.Platforms.postgresql.Layer).toBe('Application');
    });

    it('B4.3 unqualified tables: schema-qualifies same-schema tables for SCHEMABINDING and refuses cross-schema unqualified names', () => {
        const crossSchemaPerson: RLSFilterEntitySchema = {
            EntityName: 'BizApps Common: People',
            SchemaName: '__mj_BizAppsCommon',
            BaseTable: 'Person',
            BaseView: 'vwPeople',
            BaseTableColumns: ['ID', 'LinkedUserID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', linkeduserid: 'uuid' },
        };
        const cat: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [CONVERSATION_ENTITY, CONVERSATION_DETAIL_ENTITY, crossSchemaPerson],
        };

        // Same-schema unqualified table `ConversationDetail` stays Native AND is schema-qualified by the rewriter:
        const sameSchema = ClassifyRowLevelSecurityFilter({
            FilterText: `ID IN (SELECT ConversationID FROM ConversationDetail WHERE UserID = '{{UserID}}')`,
            Entity: CONVERSATION_ENTITY,
            Catalog: cat,
        });
        expect(sameSchema.Platforms.sqlserver.Layer).toBe('Native');
        const rewrittenTsql = RewriteFilterForNativeEnforcement(
            `ID IN (SELECT ConversationID FROM ConversationDetail WHERE UserID = '{{UserID}}')`,
            'sqlserver',
            CONVERSATION_ENTITY,
            cat
        );
        expect(rewrittenTsql.SQL).toContain('[__mj].[ConversationDetail]');
        const rewrittenPg = RewriteFilterForNativeEnforcement(
            `ID IN (SELECT "ConversationID" FROM "ConversationDetail" WHERE "UserID" = '{{UserID}}')`,
            'postgresql',
            CONVERSATION_ENTITY,
            cat
        );
        expect(rewrittenPg.SQL).toContain('"__mj"."ConversationDetail"');

        // Cross-schema unqualified `Person` (lives in `__mj_BizAppsCommon`, target entity is in `__mj`) is NOT Native!
        const crossSchema = ClassifyRowLevelSecurityFilter({
            FilterText: `UserID IN (SELECT LinkedUserID FROM Person WHERE LinkedUserID = '{{UserID}}')`,
            Entity: CONVERSATION_ENTITY,
            Catalog: cat,
        });
        expect(crossSchema.Platforms.sqlserver.Layer).not.toBe('Native');
        expect(crossSchema.Platforms.postgresql.Layer).not.toBe('Native');
    });

    it("N2: rejects escaped-quote literal suffix ({{UserEmail}}''s) and bare unquoted tokens as Application", () => {
        const escapedQuoteSuffix = ClassifyRowLevelSecurityFilter({
            FilterText: `Name = '{{UserEmail}}''s'`,
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
        });
        expect(escapedQuoteSuffix.Platforms.sqlserver.Layer).toBe('Application');
        expect(escapedQuoteSuffix.Platforms.postgresql.Layer).toBe('Application');

        const bareToken = ClassifyRowLevelSecurityFilter({
            FilterText: `UserID = {{UserID}}`,
            Entity: CONVERSATION_ENTITY,
            Catalog: TEST_CATALOG,
        });
        expect(bareToken.Platforms.sqlserver.Layer).toBe('Application');
        expect(bareToken.Platforms.postgresql.Layer).toBe('Application');
    });

    it('B2 token edge cases: refuses (NOLOCK), comma after ON/WITH/USING, PG TABLE, MERGE USING, trailing-space delimited names, and unterminated literals/comments', () => {
        const tsql = new SQLServerDialect();
        const pg = new PostgreSQLDialect();
        const protectedTables = new Set(['__mj.conversation', 'conversation']);

        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.Conversation (NOLOCK)`, tsql, protectedTables)).toEqual(['__mj.Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.vwUsers a JOIN __mj.vwRoles b ON a.ID = b.ID, Conversation c`, tsql, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.vwUsers WITH (NOLOCK), Conversation`, tsql, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM "__mj"."vwUsers" JOIN "__mj"."vwRoles" USING ("ID"), "Conversation"`, pg, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`TABLE "Conversation"`, pg, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`MERGE INTO __mj.vwUsers USING Conversation ON 1=0 WHEN MATCHED THEN DELETE`, tsql, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [__mj].[Conversation ]`, tsql, protectedTables)).toEqual(['__mj.Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [__mj].[vwConversations_Unfiltered ]`, tsql, protectedTables)).toEqual(['__mj.vwConversations_Unfiltered']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.vwUsers WHERE Name = 'unterminated`, tsql, protectedTables)).toEqual(['<unterminated SQL literal or comment>']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.vwUsers /* unterminated`, tsql, protectedTables)).toEqual(['<unterminated SQL literal or comment>']);
    });

    it('VirtualEntity: classifies view-backed virtual entity as View (never Native) and emits no table indexes on the view', () => {
        const virtualEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Latest Feature Values',
            SchemaName: '__mj',
            BaseTable: 'vwLatestFeatureValues',
            BaseView: 'vwLatestFeatureValues',
            BaseTableColumns: ['ID', 'MLModelScoringBindingID', 'Source'],
            ViewOnlyColumns: [],
            IsVirtualEntity: true,
        };
        const catalogWithVirtual: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [CONVERSATION_ENTITY, virtualEntity],
            SchemaBoundViews: [{ SchemaName: '__mj', ViewName: 'vwUserHeldAuthorizations', ColumnTypes: { userid: 'uuid', authorizationid: 'uuid' } }],
        };
        const res = ClassifyRowLevelSecurityFilter({
            FilterText: `Source <> 'ML' OR EXISTS (SELECT 1 FROM __mj.vwUserHeldAuthorizations a WHERE a.UserID = '{{UserID}}')`,
            Entity: virtualEntity,
            Catalog: catalogWithVirtual,
        });
        expect(res.Platforms.sqlserver.Layer).toBe('View');
        expect(res.Platforms.postgresql.Layer).toBe('View');
        expect(res.Platforms.sqlserver.Reasons.some(r => r.includes('virtual view-backed entity'))).toBe(true);
        expect(res.Platforms.sqlserver.RequiredIndexes).toEqual([]);
        expect(res.Platforms.postgresql.RequiredIndexes).toEqual([]);
    });

    it('B2/S1 caller-SQL screens refuse fn_rls_*, *_Unfiltered views, and protected base tables across PG/T-SQL edge forms without 3-part column false positives', () => {
        const tsql = new SQLServerDialect();
        const pg = new PostgreSQLDialect();
        const protectedTables = new Set(['__mj.conversation', 'conversation', '__mj.comment', 'comment']);

        expect(FindForbiddenFunctionCalls(`SELECT __mj.fn_rls_conversation_read(ID)`, tsql)).toEqual(['fn_rls_conversation_read']);
        expect(FindForbiddenFunctionCalls(`SELECT "__mj"."fn_rls_conversation_select_check"('00000000-0000-0000-0000-000000000000')`, pg)).toEqual(['fn_rls_conversation_select_check']);

        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [__mj].[vwConversations_Unfiltered]`, tsql)).toEqual(['__mj.vwConversations_Unfiltered']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM "__mj"."vwConversations_Unfiltered"`, pg)).toEqual(['__mj.vwConversations_Unfiltered']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [__mj].[Conversation]`, tsql, protectedTables)).toEqual(['__mj.Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM "__mj"."Conversation"`, pg, protectedTables)).toEqual(['__mj.Conversation']);
        // PG FROM ONLY, parenthesized joins, and T-SQL 3/4-part & omitted-schema names:
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM ONLY "Conversation"`, pg, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM ("Conversation" c JOIN "__mj"."vwUsers" u ON c."ID" = u."ID")`, pg, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [MJ]..[Conversation]`, tsql, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM ..[Conversation]`, tsql, protectedTables)).toEqual(['Conversation']);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [srv].[MJ].[__mj].[Conversation]`, tsql, protectedTables)).toEqual(['__mj.Conversation']);
        // Safe queries against entity base views (including columns sharing a table name, even 3-part schema.view.Column):
        expect(FindForbiddenRLSObjectReferences(`SELECT ID, Conversation FROM [__mj].[vwConversations]`, tsql, protectedTables)).toEqual([]);
        expect(FindForbiddenRLSObjectReferences(`SELECT [__mj].[vwComments].[Comment] FROM [__mj].[vwComments]`, tsql, protectedTables)).toEqual([]);
    });

    it('B2.2 expression FROM forms: allows IS [NOT] DISTINCT FROM, EXTRACT(... FROM ...), TRIM(... FROM ...), and SUBSTRING(... FROM ...) on columns sharing protected table names while still refusing nested subqueries', () => {
        const tsql = new SQLServerDialect();
        const pg = new PostgreSQLDialect();
        const protectedTables = new Set([
            'user', 'role', 'task', 'list', 'action', 'query', 'conversation',
            '__mj.user', '__mj.role', '__mj.task', '__mj.list', '__mj.action', '__mj.query', '__mj.conversation',
        ]);

        for (const dialect of [tsql, pg]) {
            expect(FindForbiddenRLSObjectReferences(`SELECT ID FROM __mj.vwUsers WHERE x IS DISTINCT FROM Role`, dialect, protectedTables)).toEqual([]);
            expect(FindForbiddenRLSObjectReferences(`SELECT ID FROM __mj.vwUsers WHERE x IS NOT DISTINCT FROM Role`, dialect, protectedTables)).toEqual([]);
            expect(FindForbiddenRLSObjectReferences(`SELECT EXTRACT(YEAR FROM Role), EXTRACT(DAY FROM Action) FROM __mj.vwUsers`, dialect, protectedTables)).toEqual([]);
            expect(FindForbiddenRLSObjectReferences(`SELECT TRIM(BOTH ' ' FROM Task), TRIM(LEADING 'x' FROM List), TRIM(' ' FROM Query) FROM __mj.vwUsers`, dialect, protectedTables)).toEqual([]);
            expect(FindForbiddenRLSObjectReferences(`SELECT SUBSTRING(Action FROM 1 FOR 3), SUBSTRING(Role FROM Query) FROM __mj.vwUsers`, dialect, protectedTables)).toEqual([]);

            // Negative controls: subqueries inside those expressions targeting a protected base table are STILL refused!
            expect(FindForbiddenRLSObjectReferences(`SELECT ID FROM __mj.vwUsers WHERE x IS DISTINCT FROM (SELECT Name FROM __mj.Conversation)`, dialect, protectedTables)).toEqual(['__mj.Conversation']);
            expect(FindForbiddenRLSObjectReferences(`SELECT EXTRACT(YEAR FROM (SELECT CreatedAt FROM __mj.Conversation)) FROM __mj.vwUsers`, dialect, protectedTables)).toEqual(['__mj.Conversation']);
            expect(FindForbiddenRLSObjectReferences(`SELECT TRIM(BOTH ' ' FROM (SELECT Name FROM __mj.Conversation)) FROM __mj.vwUsers`, dialect, protectedTables)).toEqual(['__mj.Conversation']);
            expect(FindForbiddenRLSObjectReferences(`SELECT SUBSTRING(Name FROM (SELECT 1 FROM __mj.Conversation)) FROM __mj.vwUsers`, dialect, protectedTables)).toEqual(['__mj.Conversation']);
        }
    });
});
