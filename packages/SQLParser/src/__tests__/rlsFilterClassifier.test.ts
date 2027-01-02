import { describe, expect, it } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls, FindForbiddenRLSObjectReferences } from '../callerSqlFunctions.js';
import {
    ClassifyRowLevelSecurityFilter,
    ClassifyRowLevelSecurityFilterForPlatform,
    MostRestrictiveRLSLayer,
    RewriteFilterForNativeEnforcement,
    RewriteOuterQualifiedColumnsForRelation,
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
        expect(textRewritePG.SQL).toBe(`"LinkedEntityRecordID" = NULLIF(current_setting('mj.user_id', true), '')`);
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
        expect(FindForbiddenFunctionCalls(`SELECT * FROM [__mj].[fn_mj_rls_user_effective_principals]('00000000-0000-0000-0000-000000000000')`, tsql)).toEqual(['fn_mj_rls_user_effective_principals']);
        expect(FindForbiddenFunctionCalls(`SELECT * FROM "__mj"."fn_mj_rls_user_effective_principals"('00000000-0000-0000-0000-000000000000')`, pg)).toEqual(['fn_mj_rls_user_effective_principals']);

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

    it('Slice 0 Spike: accepts {{IsAnonymous}} token and classifies Example A (Deal) and Example B (Activity + ActivityLink) as Native / Native', () => {
        const userEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Users',
            SchemaName: '__mj',
            BaseTable: 'User',
            BaseView: 'vwUsers',
            BaseTableColumns: ['ID', 'Name', 'Email'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', name: 'text', email: 'text' },
        };
        const entityEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Entities',
            SchemaName: '__mj',
            BaseTable: 'Entity',
            BaseView: 'vwEntities',
            BaseTableColumns: ['ID', 'Name', 'RecordAccessModel', 'HasContainmentClosure'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', name: 'text', recordaccessmodel: 'text', hascontainmentclosure: 'boolean' },
        };
        const entityPermEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Entity Permissions',
            SchemaName: '__mj',
            BaseTable: 'EntityPermission',
            BaseView: 'vwEntityPermissions',
            BaseTableColumns: ['ID', 'EntityID', 'RoleID', 'CanRead', 'Type'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', entityid: 'uuid', roleid: 'uuid', canread: 'boolean', type: 'text' },
        };
        const userRoleEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: User Roles',
            SchemaName: '__mj',
            BaseTable: 'UserRole',
            BaseView: 'vwUserRoles',
            BaseTableColumns: ['ID', 'UserID', 'RoleID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', userid: 'uuid', roleid: 'uuid' },
        };
        const ragEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            BaseTableColumns: [
                'ID', 'EntityID', 'RecordUUID', 'RecordKey', 'PrincipalType', 'PrincipalID',
                'CanRead', 'CanUpdate', 'CanDelete', 'CanShare', 'MaxVisibilityTier',
                'InheritUpHierarchy', 'PropagatesToLinked', 'ExpiresAt',
            ],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                entityid: 'uuid',
                recorduuid: 'uuid',
                recordkey: 'text',
                principaltype: 'text',
                principalid: 'uuid',
                canread: 'boolean',
                maxvisibilitytier: 'numeric',
                inherituphierarchy: 'boolean',
                propagatestolinked: 'boolean',
                expiresat: 'datetime',
            },
        };
        const rhcEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Record Hierarchy Closures',
            SchemaName: '__mj',
            BaseTable: 'RecordHierarchyClosure',
            BaseView: 'vwRecordHierarchyClosures',
            BaseTableColumns: ['ID', 'EntityID', 'AncestorUUID', 'DescendantUUID', 'Depth', 'InheritanceScope'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                entityid: 'uuid',
                ancestoruuid: 'uuid',
                descendantuuid: 'uuid',
                depth: 'numeric',
                inheritancescope: 'text',
            },
        };
        const dealEntity: RLSFilterEntitySchema = {
            EntityName: 'Deals',
            SchemaName: '__mj_BizAppsSales',
            BaseTable: 'Deal',
            BaseView: 'vwDeals',
            BaseTableColumns: ['ID', 'CompanyID', 'OwnerEmployeeID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', companyid: 'uuid', owneremployeeid: 'uuid' },
        };
        const activityEntity: RLSFilterEntitySchema = {
            EntityName: 'Activities',
            SchemaName: '__mj_BizAppsCommon',
            BaseTable: 'Activity',
            BaseView: 'vwActivities',
            BaseTableColumns: ['ID', 'LoggedByUserID', 'Visibility'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', loggedbyuserid: 'uuid', visibility: 'text' },
        };
        const activityLinkEntity: RLSFilterEntitySchema = {
            EntityName: 'Activity Links',
            SchemaName: '__mj_BizAppsCommon',
            BaseTable: 'ActivityLink',
            BaseView: 'vwActivityLinks',
            BaseTableColumns: ['ID', 'ActivityID', 'EntityID', 'RecordID', 'RecordUUID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', activityid: 'uuid', entityid: 'uuid', recordid: 'text', recorduuid: 'uuid' },
        };

        const slice0Catalog: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [
                userEntity, entityEntity, entityPermEntity, userRoleEntity,
                ragEntity, rhcEntity, dealEntity, activityEntity, activityLinkEntity,
            ],
            SchemaBoundViews: [
                {
                    SchemaName: '__mj',
                    ViewName: 'vwUserEffectivePrincipals',
                    ColumnTypes: {
                        userid: 'uuid',
                        principaltype: 'text',
                        principalid: 'uuid',
                        maxvisibilitytier: 'numeric',
                        viahierarchy: 'boolean',
                    },
                },
            ],
        };

        // 1. Standalone {{IsAnonymous}} token checks (valid vs invalid shapes)
        const validAnon = ClassifyRowLevelSecurityFilter({
            FilterText: `LoggedByUserID = '{{UserID}}' AND '{{IsAnonymous}}' <> '1'`,
            Entity: activityEntity,
            Catalog: slice0Catalog,
        });
        expect(validAnon.Platforms.sqlserver.Layer).toBe('Native');
        expect(validAnon.Platforms.postgresql.Layer).toBe('Native');

        const validAnonReversed = ClassifyRowLevelSecurityFilter({
            FilterText: `LoggedByUserID = '{{UserID}}' AND '1' != '{{IsAnonymous}}'`,
            Entity: activityEntity,
            Catalog: slice0Catalog,
        });
        expect(validAnonReversed.Platforms.sqlserver.Layer).toBe('Native');
        expect(validAnonReversed.Platforms.postgresql.Layer).toBe('Native');

        const rewrittenAnonPG = RewriteFilterForNativeEnforcement(
            `LoggedByUserID = '{{UserID}}' AND '0' = '{{IsAnonymous}}'`,
            'postgresql',
            activityEntity,
            slice0Catalog
        );
        expect(rewrittenAnonPG.SQL).toContain("NULLIF(current_setting('mj.is_anonymous', true), '')");

        const invalidAnonLiteral = ClassifyRowLevelSecurityFilter({
            FilterText: `LoggedByUserID = '{{UserID}}' AND '{{IsAnonymous}}' <> 'abc'`,
            Entity: activityEntity,
            Catalog: slice0Catalog,
        });
        expect(invalidAnonLiteral.Platforms.sqlserver.Layer).toBe('Application');
        expect(invalidAnonLiteral.Platforms.postgresql.Layer).toBe('Application');

        // Compound expressions adjacent to '0'/'1' must fall back to Application (not Native):
        for (const compoundAnonFilter of [
            `LoggedByUserID = '{{UserID}}' AND '{{IsAnonymous}}' <> '1'::int`,
            `LoggedByUserID = '{{UserID}}' AND '{{IsAnonymous}}' <> '1' || '0'`,
            `LoggedByUserID = '{{UserID}}' AND '0' || '1' <> '{{IsAnonymous}}'`,
            `LoggedByUserID = '{{UserID}}' AND '{{IsAnonymous}}' <> '1' + '0'`,
            `LoggedByUserID = '{{UserID}}' AND '1'::int <> '{{IsAnonymous}}'`,
        ]) {
            const compoundRes = ClassifyRowLevelSecurityFilter({
                FilterText: compoundAnonFilter,
                Entity: activityEntity,
                Catalog: slice0Catalog,
            });
            expect(compoundRes.Platforms.sqlserver.Layer, compoundAnonFilter).toBe('Application');
            expect(compoundRes.Platforms.postgresql.Layer, compoundAnonFilter).toBe('Application');
        }

        // Valid parenthesized / clause-bounded LHS and RHS shapes stay Native / Native:
        for (const validBoundedFilter of [
            `(LoggedByUserID = '{{UserID}}' AND ('{{IsAnonymous}}' <> '1'))`,
            `(LoggedByUserID = '{{UserID}}' AND ('0' = '{{IsAnonymous}}' OR LoggedByUserID IS NOT NULL))`,
        ]) {
            const boundedRes = ClassifyRowLevelSecurityFilter({
                FilterText: validBoundedFilter,
                Entity: activityEntity,
                Catalog: slice0Catalog,
            });
            expect(boundedRes.Platforms.sqlserver.Layer, validBoundedFilter).toBe('Native');
            expect(boundedRes.Platforms.postgresql.Layer, validBoundedFilter).toBe('Native');
        }

        // 2. Canonical Example A (Deal) — dual-dialect Native / Native
        const exampleASS = `(
            EXISTS (
                SELECT 1
                FROM [__mj].[RecordAccessGrant] AS [rag]
                INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep]
                    ON [uep].[PrincipalType] = [rag].[PrincipalType]
                   AND [uep].[PrincipalID] = [rag].[PrincipalID]
                WHERE [rag].[EntityID] = '11111111-1111-4111-8111-111111111111'
                  AND [rag].[RecordUUID] = [ID]
                  AND [uep].[UserID] = '{{UserID}}'
                  AND [rag].[CanRead] = 1
                  AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                  AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                  AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
            )
            OR EXISTS (
                SELECT 1
                FROM [__mj].[RecordAccessGrant] AS [rag_b]
                WHERE [rag_b].[EntityID] = '11111111-1111-4111-8111-111111111111'
                  AND [rag_b].[RecordUUID] = [ID]
                  AND [rag_b].[CanRead] = 1
                  AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE())
                  AND (
                      [rag_b].[PrincipalType] = N'Public'
                      OR (
                          [rag_b].[PrincipalType] = N'Everyone'
                          AND EXISTS (
                              SELECT 1
                              FROM [__mj].[User] AS [eu]
                              WHERE [eu].[ID] = '{{UserID}}'
                                AND [eu].[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                                AND '{{IsAnonymous}}' <> '1'
                          )
                      )
                  )
            )
        )`;
        const exampleAPG = `(
            EXISTS (
                SELECT 1
                FROM "__mj"."RecordAccessGrant" AS rag
                INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
                    ON uep."PrincipalType" = rag."PrincipalType"
                   AND uep."PrincipalID" = rag."PrincipalID"
                WHERE rag."EntityID" = '11111111-1111-4111-8111-111111111111'
                  AND rag."RecordUUID" = "ID"
                  AND uep."UserID" = '{{UserID}}'
                  AND rag."CanRead" = TRUE
                  AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
                  AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
                  AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
            )
            OR EXISTS (
                SELECT 1
                FROM "__mj"."RecordAccessGrant" AS rag_b
                WHERE rag_b."EntityID" = '11111111-1111-4111-8111-111111111111'
                  AND rag_b."RecordUUID" = "ID"
                  AND rag_b."CanRead" = TRUE
                  AND (rag_b."ExpiresAt" IS NULL OR rag_b."ExpiresAt" > NOW())
                  AND (
                      rag_b."PrincipalType" = 'Public'
                      OR (
                          rag_b."PrincipalType" = 'Everyone'
                          AND EXISTS (
                              SELECT 1
                              FROM "__mj"."User" AS eu
                              WHERE eu."ID" = '{{UserID}}'
                                AND eu."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                                AND '{{IsAnonymous}}' <> '1'
                          )
                      )
                  )
            )
        )`;
        const resA = ClassifyRowLevelSecurityFilter({
            FilterText: exampleASS,
            PlatformFilterText: { postgresql: exampleAPG },
            Entity: dealEntity,
            Catalog: slice0Catalog,
        });
        expect(resA.Platforms.sqlserver.Reasons).toEqual([]);
        expect(resA.Platforms.postgresql.Reasons).toEqual([]);
        expect(resA.Platforms.sqlserver.Layer).toBe('Native');
        expect(resA.Platforms.postgresql.Layer).toBe('Native');

        // 3. Canonical Example B (Activity + ActivityLink + Containment + Broadcast + Catalog) — dual-dialect Native / Native
        const exampleBSS = `(
            [LoggedByUserID] = '{{UserID}}'
            OR EXISTS (
                SELECT 1
                FROM [__mj].[RecordAccessGrant] AS [rag]
                INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep]
                    ON [uep].[PrincipalType] = [rag].[PrincipalType]
                   AND [uep].[PrincipalID] = [rag].[PrincipalID]
                WHERE [rag].[EntityID] = '22222222-2222-4222-8222-222222222222'
                  AND [rag].[RecordUUID] = [ID]
                  AND [uep].[UserID] = '{{UserID}}'
                  AND [rag].[CanRead] = 1
                  AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                  AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                  AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
            )
            OR (
                [Visibility] = N'Internal'
                AND EXISTS (
                    SELECT 1
                    FROM [__mj_BizAppsCommon].[ActivityLink] AS [al]
                    INNER JOIN [__mj].[Entity] AS [te]
                        ON [te].[ID] = [al].[EntityID]
                    WHERE [al].[ActivityID] = [ID]
                      AND [al].[EntityID] IS NOT NULL
                      AND (
                          (
                              [te].[RecordAccessModel] = N'RecordGrant'
                              AND (
                                  EXISTS (
                                      SELECT 1
                                      FROM [__mj].[RecordAccessGrant] AS [rag]
                                      INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep]
                                          ON [uep].[PrincipalType] = [rag].[PrincipalType]
                                         AND [uep].[PrincipalID] = [rag].[PrincipalID]
                                      WHERE [rag].[EntityID] = [al].[EntityID]
                                        AND (
                                            ([al].[RecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [al].[RecordUUID])
                                            OR ([al].[RecordUUID] IS NULL AND [rag].[RecordKey] = LOWER([al].[RecordID]))
                                        )
                                        AND [rag].[PropagatesToLinked] = 1
                                        AND [rag].[CanRead] = 1
                                        AND [uep].[UserID] = '{{UserID}}'
                                        AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                                        AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                                        AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
                                  )
                                  OR (
                                      [te].[HasContainmentClosure] = 1
                                      AND [al].[RecordUUID] IS NOT NULL
                                      AND EXISTS (
                                          SELECT 1
                                          FROM [__mj].[RecordHierarchyClosure] AS [rhc_p]
                                          INNER JOIN [__mj].[RecordAccessGrant] AS [rag]
                                              ON [rag].[EntityID] = [rhc_p].[EntityID]
                                             AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID]
                                          INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep]
                                              ON [uep].[PrincipalType] = [rag].[PrincipalType]
                                             AND [uep].[PrincipalID] = [rag].[PrincipalID]
                                          WHERE [rhc_p].[EntityID] = [al].[EntityID]
                                            AND [rhc_p].[InheritanceScope] = N'Containment'
                                            AND [rhc_p].[DescendantUUID] = [al].[RecordUUID]
                                            AND [rhc_p].[Depth] > 0
                                            AND [rag].[PropagatesToLinked] = 1
                                            AND [rag].[CanRead] = 1
                                            AND [uep].[UserID] = '{{UserID}}'
                                            AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                                            AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                                            AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
                                      )
                                  )
                                  OR EXISTS (
                                      SELECT 1
                                      FROM [__mj].[RecordAccessGrant] AS [rag_b]
                                      WHERE [rag_b].[EntityID] = [al].[EntityID]
                                        AND (
                                            ([al].[RecordUUID] IS NOT NULL AND [rag_b].[RecordUUID] = [al].[RecordUUID])
                                            OR ([al].[RecordUUID] IS NULL AND [rag_b].[RecordKey] = LOWER([al].[RecordID]))
                                        )
                                        AND [rag_b].[PropagatesToLinked] = 1
                                        AND [rag_b].[CanRead] = 1
                                        AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE())
                                        AND (
                                            [rag_b].[PrincipalType] = N'Public'
                                            OR (
                                                [rag_b].[PrincipalType] = N'Everyone'
                                                AND EXISTS (
                                                    SELECT 1 FROM [__mj].[User] AS [eu]
                                                    WHERE [eu].[ID] = '{{UserID}}'
                                                      AND [eu].[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                                                      AND '{{IsAnonymous}}' <> '1'
                                                )
                                            )
                                        )
                                  )
                              )
                          )
                          OR (
                              [te].[RecordAccessModel] = N'Catalog'
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM [__mj_BizAppsCommon].[ActivityLink] AS [al_scoped]
                                  INNER JOIN [__mj].[Entity] AS [te_scoped]
                                      ON [te_scoped].[ID] = [al_scoped].[EntityID]
                                  WHERE [al_scoped].[ActivityID] = [ID]
                                    AND [te_scoped].[RecordAccessModel] <> N'Catalog'
                              )
                              AND EXISTS (
                                  SELECT 1
                                  FROM [__mj].[EntityPermission] AS [ep]
                                  INNER JOIN [__mj].[UserRole] AS [ur]
                                      ON [ur].[RoleID] = [ep].[RoleID]
                                  WHERE [ep].[EntityID] = [al].[EntityID]
                                    AND [ur].[UserID] = '{{UserID}}'
                                    AND [ep].[CanRead] = 1
                                    AND ([ep].[Type] IS NULL OR [ep].[Type] <> N'Deny')
                              )
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM [__mj].[EntityPermission] AS [epd]
                                  INNER JOIN [__mj].[UserRole] AS [urd]
                                      ON [urd].[RoleID] = [epd].[RoleID]
                                  WHERE [epd].[EntityID] = [al].[EntityID]
                                    AND [urd].[UserID] = '{{UserID}}'
                                    AND [epd].[CanRead] = 1
                                    AND [epd].[Type] = N'Deny'
                              )
                          )
                      )
                )
            )
        )`;
        const exampleBPG = `(
            "LoggedByUserID" = '{{UserID}}'
            OR EXISTS (
                SELECT 1
                FROM "__mj"."RecordAccessGrant" AS rag
                INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
                    ON uep."PrincipalType" = rag."PrincipalType"
                   AND uep."PrincipalID" = rag."PrincipalID"
                WHERE rag."EntityID" = '22222222-2222-4222-8222-222222222222'
                  AND rag."RecordUUID" = "ID"
                  AND uep."UserID" = '{{UserID}}'
                  AND rag."CanRead" = TRUE
                  AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
                  AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
                  AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
            )
            OR (
                "Visibility" = 'Internal'
                AND EXISTS (
                    SELECT 1
                    FROM "__mj_BizAppsCommon"."ActivityLink" AS al
                    INNER JOIN "__mj"."Entity" AS te
                        ON te."ID" = al."EntityID"
                    WHERE al."ActivityID" = "ID"
                      AND al."EntityID" IS NOT NULL
                      AND (
                          (
                              te."RecordAccessModel" = 'RecordGrant'
                              AND (
                                  EXISTS (
                                      SELECT 1
                                      FROM "__mj"."RecordAccessGrant" AS rag
                                      INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
                                          ON uep."PrincipalType" = rag."PrincipalType"
                                         AND uep."PrincipalID" = rag."PrincipalID"
                                      WHERE rag."EntityID" = al."EntityID"
                                        AND (
                                            (al."RecordUUID" IS NOT NULL AND rag."RecordUUID" = al."RecordUUID")
                                            OR (al."RecordUUID" IS NULL AND rag."RecordKey" = LOWER(al."RecordID"))
                                        )
                                        AND rag."PropagatesToLinked" = TRUE
                                        AND rag."CanRead" = TRUE
                                        AND uep."UserID" = '{{UserID}}'
                                        AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
                                        AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
                                        AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
                                  )
                                  OR (
                                      te."HasContainmentClosure" = TRUE
                                      AND al."RecordUUID" IS NOT NULL
                                      AND EXISTS (
                                          SELECT 1
                                          FROM "__mj"."RecordHierarchyClosure" AS rhc_p
                                          INNER JOIN "__mj"."RecordAccessGrant" AS rag
                                              ON rag."EntityID" = rhc_p."EntityID"
                                             AND rag."RecordUUID" = rhc_p."AncestorUUID"
                                          INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
                                              ON uep."PrincipalType" = rag."PrincipalType"
                                             AND uep."PrincipalID" = rag."PrincipalID"
                                          WHERE rhc_p."EntityID" = al."EntityID"
                                            AND rhc_p."InheritanceScope" = 'Containment'
                                            AND rhc_p."DescendantUUID" = al."RecordUUID"
                                            AND rhc_p."Depth" > 0
                                            AND rag."PropagatesToLinked" = TRUE
                                            AND rag."CanRead" = TRUE
                                            AND uep."UserID" = '{{UserID}}'
                                            AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
                                            AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
                                            AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
                                      )
                                  )
                                  OR EXISTS (
                                      SELECT 1
                                      FROM "__mj"."RecordAccessGrant" AS rag_b
                                      WHERE rag_b."EntityID" = al."EntityID"
                                        AND (
                                            (al."RecordUUID" IS NOT NULL AND rag_b."RecordUUID" = al."RecordUUID")
                                            OR (al."RecordUUID" IS NULL AND rag_b."RecordKey" = LOWER(al."RecordID"))
                                        )
                                        AND rag_b."PropagatesToLinked" = TRUE
                                        AND rag_b."CanRead" = TRUE
                                        AND (rag_b."ExpiresAt" IS NULL OR rag_b."ExpiresAt" > NOW())
                                        AND (
                                            rag_b."PrincipalType" = 'Public'
                                            OR (
                                                rag_b."PrincipalType" = 'Everyone'
                                                AND EXISTS (
                                                    SELECT 1 FROM "__mj"."User" AS eu
                                                    WHERE eu."ID" = '{{UserID}}'
                                                      AND eu."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
                                                      AND '{{IsAnonymous}}' <> '1'
                                                )
                                            )
                                        )
                                  )
                              )
                          )
                          OR (
                              te."RecordAccessModel" = 'Catalog'
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM "__mj_BizAppsCommon"."ActivityLink" AS al_scoped
                                  INNER JOIN "__mj"."Entity" AS te_scoped
                                      ON te_scoped."ID" = al_scoped."EntityID"
                                  WHERE al_scoped."ActivityID" = "ID"
                                    AND te_scoped."RecordAccessModel" <> 'Catalog'
                              )
                              AND EXISTS (
                                  SELECT 1
                                  FROM "__mj"."EntityPermission" AS ep
                                  INNER JOIN "__mj"."UserRole" AS ur
                                      ON ur."RoleID" = ep."RoleID"
                                  WHERE ep."EntityID" = al."EntityID"
                                    AND ur."UserID" = '{{UserID}}'
                                    AND ep."CanRead" = TRUE
                                    AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')
                              )
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM "__mj"."EntityPermission" AS epd
                                  INNER JOIN "__mj"."UserRole" AS urd
                                      ON urd."RoleID" = epd."RoleID"
                                  WHERE epd."EntityID" = al."EntityID"
                                    AND urd."UserID" = '{{UserID}}'
                                    AND epd."CanRead" = TRUE
                                    AND epd."Type" = 'Deny'
                              )
                          )
                      )
                )
            )
        )`;
        const resB = ClassifyRowLevelSecurityFilter({
            FilterText: exampleBSS,
            PlatformFilterText: { postgresql: exampleBPG },
            Entity: activityEntity,
            Catalog: slice0Catalog,
        });
        expect(resB.Platforms.sqlserver.Reasons).toEqual([]);
        expect(resB.Platforms.postgresql.Reasons).toEqual([]);
        expect(resB.Platforms.sqlserver.Layer).toBe('Native');
        expect(resB.Platforms.postgresql.Layer).toBe('Native');

        // 4. Standalone Task Containment ParentInherit — dual-dialect Native / Native
        const taskEntity: RLSFilterEntitySchema = {
            EntityName: 'Tasks',
            SchemaName: '__mj',
            BaseTable: 'Task',
            BaseView: 'vwTasks',
            BaseTableColumns: ['ID', 'ParentID', 'Title', 'Visibility'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', parentid: 'uuid', title: 'text', visibility: 'text' },
        };
        const taskCatalog: RLSFilterCatalog = {
            ...slice0Catalog,
            Entities: [...slice0Catalog.Entities, taskEntity],
        };
        const taskContainmentSS = `(
            EXISTS (
                SELECT 1
                FROM [__mj].[RecordHierarchyClosure] AS [rhc_p]
                INNER JOIN [__mj].[RecordAccessGrant] AS [rag]
                    ON [rag].[EntityID] = [rhc_p].[EntityID]
                   AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID]
                INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep]
                    ON [uep].[PrincipalType] = [rag].[PrincipalType]
                   AND [uep].[PrincipalID] = [rag].[PrincipalID]
                WHERE [rhc_p].[EntityID] = '33333333-3333-4333-8333-333333333333'
                  AND [rhc_p].[InheritanceScope] = N'Containment'
                  AND [rhc_p].[DescendantUUID] = [ID]
                  AND [uep].[UserID] = '{{UserID}}'
                  AND [rag].[CanRead] = 1
                  AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier]
                  AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0)
                  AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())
            )
        )`;
        const taskContainmentPG = `(
            EXISTS (
                SELECT 1
                FROM "__mj"."RecordHierarchyClosure" AS rhc_p
                INNER JOIN "__mj"."RecordAccessGrant" AS rag
                    ON rag."EntityID" = rhc_p."EntityID"
                   AND rag."RecordUUID" = rhc_p."AncestorUUID"
                INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep
                    ON uep."PrincipalType" = rag."PrincipalType"
                   AND uep."PrincipalID" = rag."PrincipalID"
                WHERE rhc_p."EntityID" = '33333333-3333-4333-8333-333333333333'
                  AND rhc_p."InheritanceScope" = 'Containment'
                  AND rhc_p."DescendantUUID" = "ID"
                  AND uep."UserID" = '{{UserID}}'
                  AND rag."CanRead" = TRUE
                  AND uep."MaxVisibilityTier" <= rag."MaxVisibilityTier"
                  AND (rag."InheritUpHierarchy" = TRUE OR uep."ViaHierarchy" = FALSE)
                  AND (rag."ExpiresAt" IS NULL OR rag."ExpiresAt" > NOW())
            )
        )`;
        const resTask = ClassifyRowLevelSecurityFilter({
            FilterText: taskContainmentSS,
            PlatformFilterText: { postgresql: taskContainmentPG },
            Entity: taskEntity,
            Catalog: taskCatalog,
        });
        expect(resTask.Platforms.sqlserver.Reasons).toEqual([]);
        expect(resTask.Platforms.postgresql.Reasons).toEqual([]);
        expect(resTask.Platforms.sqlserver.Layer).toBe('Native');
        expect(resTask.Platforms.postgresql.Layer).toBe('Native');
    });

    it('resolves outer correlated columns and rejects outer view-only columns inside multi-source subqueries joining SchemaBoundViews', () => {
        const ragEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            BaseTableColumns: ['ID', 'EntityID', 'RecordUUID', 'PrincipalType', 'PrincipalID', 'CanRead'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', entityid: 'uuid', recorduuid: 'uuid', principaltype: 'text', principalid: 'uuid', canread: 'boolean' },
        };
        const dealScheduleEntity: RLSFilterEntitySchema = {
            EntityName: 'Deal Payment Schedules',
            SchemaName: 'sales',
            BaseTable: 'DealPaymentSchedule',
            BaseView: 'vwDealPaymentSchedules',
            BaseTableColumns: ['ID', 'DealID', 'Amount'],
            ViewOnlyColumns: ['DealName'],
            ColumnTypes: { id: 'uuid', dealid: 'uuid', amount: 'numeric', dealname: 'text' },
        };
        const sbvCatalog: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [ragEntity, dealScheduleEntity],
            SchemaBoundViews: [
                {
                    SchemaName: '__mj',
                    ViewName: 'vwUserEffectivePrincipals',
                    ColumnTypes: {
                        userid: 'uuid',
                        principaltype: 'text',
                        principalid: 'uuid',
                    },
                },
            ],
        };

        const nativeCorrelated = ClassifyRowLevelSecurityFilter({
            FilterText: `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[RecordUUID] = [DealID] AND [uep].[UserID] = '{{UserID}}' AND [rag].[CanRead] = 1)`,
            PlatformFilterText: {
                postgresql: `EXISTS (SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep ON uep."PrincipalType" = rag."PrincipalType" AND uep."PrincipalID" = rag."PrincipalID" WHERE rag."RecordUUID" = "DealID" AND uep."UserID" = '{{UserID}}' AND rag."CanRead" = TRUE)`,
            },
            Entity: dealScheduleEntity,
            Catalog: sbvCatalog,
        });
        expect(nativeCorrelated.Platforms.sqlserver.Layer).toBe('Native');
        expect(nativeCorrelated.Platforms.postgresql.Layer).toBe('Native');
        expect(nativeCorrelated.Platforms.sqlserver.BaseTableColumnsUsed).toEqual(['DealID']);

        const rewrittenTVF = RewriteFilterForNativeEnforcement(
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[RecordUUID] = [DealID] AND [uep].[UserID] = '{{UserID}}' AND [rag].[CanRead] = 1)`,
            'sqlserver',
            dealScheduleEntity,
            sbvCatalog,
            { OuterColumnReplacements: { dealid: '@DealID' } }
        );
        expect(rewrittenTVF.SQL).toContain('= @DealID');

        const viewOnlyCorrelated = ClassifyRowLevelSecurityFilter({
            FilterText: `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[vwUserEffectivePrincipals] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[PrincipalType] = [DealName] AND [uep].[UserID] = '{{UserID}}')`,
            PlatformFilterText: {
                postgresql: `EXISTS (SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag INNER JOIN "__mj"."vwUserEffectivePrincipals" AS uep ON uep."PrincipalType" = rag."PrincipalType" AND uep."PrincipalID" = rag."PrincipalID" WHERE rag."PrincipalType" = "DealName" AND uep."UserID" = '{{UserID}}')`,
            },
            Entity: dealScheduleEntity,
            Catalog: sbvCatalog,
        });
        expect(viewOnlyCorrelated.Platforms.sqlserver.Layer).toBe('View');
        expect(viewOnlyCorrelated.Platforms.postgresql.Layer).toBe('View');
    });

    it('resolves BaseTable-qualified self-anchored columns (RecordArtifact.RecordUUID) and canonical key expressions as Native / Native', () => {
        const ragEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            BaseTableColumns: ['ID', 'EntityID', 'RecordUUID', 'RecordKey', 'PrincipalType', 'PrincipalID', 'CanRead'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                entityid: 'uuid',
                recorduuid: 'uuid',
                recordkey: 'text',
                principaltype: 'text',
                principalid: 'uuid',
                canread: 'boolean',
            },
        };
        const recordArtifactEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Record Artifacts',
            SchemaName: '__mj',
            BaseTable: 'RecordArtifact',
            BaseView: 'vwRecordArtifacts',
            BaseTableColumns: ['ID', 'EntityID', 'RecordID', 'RecordUUID'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                entityid: 'uuid',
                recordid: 'text',
                recorduuid: 'uuid',
            },
        };
        const cat: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [ragEntity, recordArtifactEntity],
        };

        const ssFilter =
            `EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = [RecordArtifact].[EntityID] AND (` +
            `([RecordArtifact].[RecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [RecordArtifact].[RecordUUID]) OR ` +
            `([RecordArtifact].[RecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN LEN(TRIM(N' ' + NCHAR(9) FROM CONVERT(NVARCHAR(MAX), [RecordArtifact].[RecordID]))) > 350 AND PATINDEX(N'%[' + NCHAR(128) + N'-' + NCHAR(65535) + N']%', LOWER(CONVERT(NVARCHAR(MAX), [RecordArtifact].[RecordID])) COLLATE Latin1_General_100_BIN2) = 0 THEN N'sha256:' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES('SHA2_256', CONVERT(VARCHAR(MAX), LOWER(CONVERT(NVARCHAR(MAX), [RecordArtifact].[RecordID])))), 2)) ELSE LOWER(CONVERT(NVARCHAR(350), [RecordArtifact].[RecordID])) END))` +
            `) AND [rag].[CanRead] = 1)`;
        const pgFilter =
            `EXISTS (SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag WHERE rag."EntityID" = "RecordArtifact"."EntityID" AND (` +
            `("RecordArtifact"."RecordUUID" IS NOT NULL AND rag."RecordUUID" = "RecordArtifact"."RecordUUID") OR ` +
            `("RecordArtifact"."RecordUUID" IS NULL AND rag."RecordKey" = (CASE WHEN octet_length(convert_to(lower(btrim(("RecordArtifact"."RecordID")::text, E' \\t\\r\\n\\f\\v\\u00a0')), 'UTF8')) <= 350 THEN lower(btrim(("RecordArtifact"."RecordID")::text, E' \\t\\r\\n\\f\\v\\u00a0')) ELSE 'sha256:' || encode(sha256(convert_to(lower(btrim(("RecordArtifact"."RecordID")::text, E' \\t\\r\\n\\f\\v\\u00a0')), 'UTF8')), 'hex') END))` +
            `) AND rag."CanRead" = TRUE)`;

        const classified = ClassifyRowLevelSecurityFilter({
            FilterText: ssFilter,
            PlatformFilterText: { postgresql: pgFilter },
            Entity: recordArtifactEntity,
            Catalog: cat,
        });
        expect(classified.Platforms.sqlserver.Layer).toBe('Native');
        expect(classified.Platforms.postgresql.Layer).toBe('Native');
        expect(classified.Platforms.sqlserver.BaseTableColumnsUsed).toContain('RecordUUID');
        expect(classified.Platforms.postgresql.BaseTableColumnsUsed).toContain('RecordUUID');

        const ssTvf = RewriteFilterForNativeEnforcement(ssFilter, 'sqlserver', recordArtifactEntity, cat, {
            OuterColumnReplacements: {
                entityid: '@EntityID',
                recorduuid: '@RecordUUID',
                recordid: '@RecordID',
            },
        });
        expect(ssTvf.SQL).toContain('[rag].[RecordUUID] = @RecordUUID');
        expect(ssTvf.SQL).toContain('[rag].[EntityID] = @EntityID');

        const viewWrapperRewrite = RewriteFilterForNativeEnforcement(pgFilter, 'postgresql', recordArtifactEntity, cat, {
            PreserveViews: true,
            OuterColumnReplacements: {
                entityid: '"__mj_rls_outer__"."EntityID"',
                recorduuid: '"__mj_rls_outer__"."RecordUUID"',
                recordid: '"__mj_rls_outer__"."RecordID"',
            },
        });
        expect(viewWrapperRewrite.SQL).toContain('rag."RecordUUID" = "__mj_rls_outer__"."RecordUUID"');
    });

    it('resolves ParentChain-qualified self-anchored columns (Conversation.LinkedRecordUUID on Comment & 2-hop FieldSuggestion) as Native / Native', () => {
        const ragEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Record Access Grants',
            SchemaName: '__mj',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
            BaseTableColumns: ['ID', 'EntityID', 'RecordUUID', 'RecordKey', 'PrincipalType', 'PrincipalID', 'CanRead'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                entityid: 'uuid',
                recorduuid: 'uuid',
                recordkey: 'text',
                principaltype: 'text',
                principalid: 'uuid',
                canread: 'boolean',
            },
        };
        const entityMetaTable: RLSFilterEntitySchema = {
            EntityName: 'MJ: Entities',
            SchemaName: '__mj',
            BaseTable: 'Entity',
            BaseView: 'vwEntities',
            BaseTableColumns: ['ID', 'Name', 'RecordAccessModel'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', name: 'text', recordaccessmodel: 'text' },
        };
        const conversationParent = {
            EntityName: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            JoinColumn: 'ID',
            BaseTableColumns: ['ID', 'UserID', 'AnchorType', 'LinkedEntityID', 'LinkedRecordID', 'LinkedRecordUUID'],
            ColumnTypes: {
                id: 'uuid',
                userid: 'uuid',
                anchortype: 'text',
                linkedentityid: 'uuid',
                linkedrecordid: 'text',
                linkedrecorduuid: 'uuid',
            } as const,
        };
        const commentParent = {
            EntityName: 'MJ: Comments',
            SchemaName: '__mj',
            BaseTable: 'Comment',
            JoinColumn: 'ID',
            BaseTableColumns: ['ID', 'CommentTypeID'],
            ColumnTypes: { id: 'uuid', commenttypeid: 'uuid' } as const,
        };
        const commentEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Comments',
            SchemaName: '__mj',
            BaseTable: 'Comment',
            BaseView: 'vwComments',
            BaseTableColumns: ['ID', 'CommentTypeID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', commenttypeid: 'uuid' },
            ParentChain: [conversationParent],
        };
        const fieldSuggestionEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Field Suggestions',
            SchemaName: '__mj',
            BaseTable: 'FieldSuggestion',
            BaseView: 'vwFieldSuggestions',
            BaseTableColumns: ['ID', 'SuggestedValue'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', suggestedvalue: 'text' },
            ParentChain: [commentParent, conversationParent],
        };
        const cat: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [ragEntity, entityMetaTable, commentEntity, fieldSuggestionEntity],
        };

        const ssFilter =
            `EXISTS (SELECT 1 FROM [__mj].[Entity] AS [te] WHERE [te].[ID] = [Conversation].[LinkedEntityID] AND [te].[RecordAccessModel] = N'RecordGrant' AND EXISTS (` +
            `SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = [te].[ID] AND [rag].[RecordUUID] = [Conversation].[LinkedRecordUUID] AND [rag].[CanRead] = 1))`;
        const pgFilter =
            `EXISTS (SELECT 1 FROM "__mj"."Entity" AS te WHERE te."ID" = "Conversation"."LinkedEntityID" AND te."RecordAccessModel" = 'RecordGrant' AND EXISTS (` +
            `SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag WHERE rag."EntityID" = te."ID" AND rag."RecordUUID" = "Conversation"."LinkedRecordUUID" AND rag."CanRead" = TRUE))`;

        for (const targetEntity of [commentEntity, fieldSuggestionEntity]) {
            const res = ClassifyRowLevelSecurityFilter({
                FilterText: ssFilter,
                PlatformFilterText: { postgresql: pgFilter },
                Entity: targetEntity,
                Catalog: cat,
            });
            expect(res.Platforms.sqlserver.Layer).toBe('Native');
            expect(res.Platforms.postgresql.Layer).toBe('Native');
            expect(res.Platforms.sqlserver.RequiredParentJoins).toContain('__mj.Conversation');
            expect(res.Platforms.postgresql.RequiredParentJoins).toContain('__mj.Conversation');

            const ssTvf = RewriteFilterForNativeEnforcement(ssFilter, 'sqlserver', targetEntity, cat, {
                OuterColumnReplacements: {
                    linkedentityid: '[_isa_0].[LinkedEntityID]',
                    linkedrecorduuid: '[_isa_0].[LinkedRecordUUID]',
                },
            });
            expect(ssTvf.SQL).toContain('[_isa_0].[LinkedEntityID]');
            expect(ssTvf.SQL).toContain('[_isa_0].[LinkedRecordUUID]');

            const pgHelper = RewriteFilterForNativeEnforcement(pgFilter, 'postgresql', targetEntity, cat, {
                OuterColumnReplacements: {
                    linkedentityid: '_isa_0."LinkedEntityID"',
                    linkedrecorduuid: '_isa_0."LinkedRecordUUID"',
                },
            });
            expect(pgHelper.SQL).toContain('_isa_0."LinkedEntityID"');
            expect(pgHelper.SQL).toContain('_isa_0."LinkedRecordUUID"');
        }

        // Shadowing safety: if an inner subquery explicitly joins Conversation itself, [Conversation].[LinkedRecordUUID] binds to inner Conversation, not parent chain
        const shadowedFilter = `EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [Conversation] WHERE [Conversation].[LinkedRecordUUID] = [ID])`;
        const shadowedCat: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [
                commentEntity,
                {
                    EntityName: 'MJ: Conversations',
                    SchemaName: '__mj',
                    BaseTable: 'Conversation',
                    BaseView: 'vwConversations',
                    BaseTableColumns: conversationParent.BaseTableColumns,
                    ViewOnlyColumns: [],
                    ColumnTypes: conversationParent.ColumnTypes,
                },
            ],
        };
        const shadowed = ClassifyRowLevelSecurityFilterForPlatform(shadowedFilter, 'sqlserver', commentEntity, shadowedCat);
        expect(shadowed.RequiredParentJoins).not.toContain('__mj.Conversation');
    });

    it('preserves stamped tokens while qualifying outer columns inside multi-source subqueries when PreserveTokens is true', () => {
        const ratingEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Conversation Detail Ratings',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetailRating',
            BaseView: 'vwConversationDetailRatings',
            BaseTableColumns: ['ID', 'ConversationDetailID', 'UserID', 'Rating'],
            ViewOnlyColumns: [],
            ColumnTypes: {
                id: 'uuid',
                conversationdetailid: 'uuid',
                userid: 'uuid',
                rating: 'numeric',
            },
        };
        const cat: RLSFilterCatalog = {
            DefaultSchema: '__mj',
            Entities: [CONVERSATION_ENTITY, CONVERSATION_DETAIL_ENTITY, ratingEntity],
        };
        const ssFilter =
            `EXISTS (SELECT 1 FROM [__mj].[ConversationDetail] [cd] ` +
            `INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] ` +
            `WHERE [cd].[ID] = [ConversationDetailID] AND [c].[__mj_DeletedAt] IS NULL ` +
            `AND ([c].[UserID] = '{{SupportScopeUserID}}' OR [c].[ID] = '{{SupportScopeConversationID}}'))`;
        const pgFilter =
            `EXISTS (SELECT 1 FROM "__mj"."ConversationDetail" cd ` +
            `INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" ` +
            `WHERE cd."ID" = "ConversationDetailID" AND c."__mj_DeletedAt" IS NULL ` +
            `AND (c."UserID" = '{{SupportScopeUserID}}' OR c."ID" = '{{SupportScopeConversationID}}'))`;

        const ssRewritten = RewriteFilterForNativeEnforcement(ssFilter, 'sqlserver', ratingEntity, cat, {
            OuterColumnReplacements: {
                conversationdetailid: '[lt_0_0].[ConversationDetailID]',
                userid: '[lt_0_0].[UserID]',
                id: '[lt_0_0].[ID]',
            },
            PreserveTokens: true,
        });
        expect(ssRewritten.SQL).toContain('[cd].[ID] = [lt_0_0].[ConversationDetailID]');
        expect(ssRewritten.SQL).toContain("'{{SupportScopeUserID}}'");
        expect(ssRewritten.SQL).toContain("'{{SupportScopeConversationID}}'");
        expect(ssRewritten.SQL).not.toContain('SESSION_CONTEXT');

        const pgRewritten = RewriteFilterForNativeEnforcement(pgFilter, 'postgresql', ratingEntity, cat, {
            OuterColumnReplacements: {
                conversationdetailid: 'lt_0_0."ConversationDetailID"',
                userid: 'lt_0_0."UserID"',
                id: 'lt_0_0."ID"',
            },
            PreserveTokens: true,
        });
        expect(pgRewritten.SQL).toContain('cd."ID" = lt_0_0."ConversationDetailID"');
        expect(pgRewritten.SQL).toContain("'{{SupportScopeUserID}}'");
        expect(pgRewritten.SQL).toContain("'{{SupportScopeConversationID}}'");
        expect(pgRewritten.SQL).not.toContain('current_setting');
    });

    it('RewriteOuterQualifiedColumnsForRelation retargets outer self/parent qualifiers across BaseView and newrow while preserving anti-shadowing', () => {
        const conversationParent = {
            EntityName: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            JoinColumn: 'ID',
            BaseTableColumns: ['ID', 'UserID', 'LinkedEntityID', 'LinkedRecordUUID'],
            ColumnTypes: { id: 'uuid', userid: 'uuid', linkedentityid: 'uuid', linkedrecorduuid: 'uuid' } as const,
        };
        const fieldSuggestionEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: Field Suggestions',
            SchemaName: '__mj',
            BaseTable: 'FieldSuggestion',
            BaseView: 'vwFieldSuggestions',
            BaseTableColumns: ['ID', 'CommentID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', commentid: 'uuid' },
            ParentChain: [
                {
                    EntityName: 'MJ: Comments',
                    SchemaName: '__mj',
                    BaseTable: 'Comment',
                    JoinColumn: 'ID',
                    BaseTableColumns: ['ID', 'CommentTypeID'],
                    ColumnTypes: { id: 'uuid', commenttypeid: 'uuid' } as const,
                },
                conversationParent,
            ],
        };

        const ssClause =
            `([UserID] = @p0 OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] ` +
            `WHERE [rag].[EntityID] = [__mj].[Conversation].[LinkedEntityID] AND [rag].[RecordUUID] = [Conversation].[LinkedRecordUUID]) ` +
            `OR EXISTS (SELECT 1 FROM [__mj].[Conversation] WHERE [Conversation].[UserID] = @p0))`;
        const viewSqlSS = RewriteOuterQualifiedColumnsForRelation(ssClause, 'sqlserver', fieldSuggestionEntity, {
            TargetRelationName: 'vwFieldSuggestions',
        });
        expect(viewSqlSS).toContain('[vwFieldSuggestions].[LinkedEntityID]');
        expect(viewSqlSS).toContain('[vwFieldSuggestions].[LinkedRecordUUID]');
        expect(viewSqlSS).toContain('[UserID] = @p0');
        expect(viewSqlSS).toContain('FROM [__mj].[Conversation] WHERE [Conversation].[UserID] = @p0');
        expect(viewSqlSS).not.toContain('= [LinkedRecordUUID]');

        const newrowSqlSS = RewriteOuterQualifiedColumnsForRelation(viewSqlSS, 'sqlserver', fieldSuggestionEntity, {
            TargetRelationName: 'newrow',
        });
        expect(newrowSqlSS).toContain('[newrow].[LinkedEntityID]');
        expect(newrowSqlSS).toContain('[newrow].[LinkedRecordUUID]');

        const pgClause =
            `("UserID" = $1 OR EXISTS (SELECT 1 FROM "__mj"."RecordAccessGrant" AS rag ` +
            `WHERE rag."EntityID" = "Conversation"."LinkedEntityID" AND rag."RecordUUID" = "Conversation"."LinkedRecordUUID"))`;
        const viewSqlPG = RewriteOuterQualifiedColumnsForRelation(pgClause, 'postgresql', fieldSuggestionEntity, {
            TargetRelationName: 'vwFieldSuggestions',
        });
        expect(viewSqlPG).toContain('"vwFieldSuggestions"."LinkedEntityID"');
        expect(viewSqlPG).toContain('"vwFieldSuggestions"."LinkedRecordUUID"');
        expect(viewSqlPG).toContain('"UserID" = $1');
    });

    it('Pillar 4: orders RequiredIndexes columns by selectivity instead of alphabetically (projected join keys and FK/UUIDs before flags)', () => {
        const promptRunEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: AI Prompt Runs',
            SchemaName: '__mj',
            BaseTable: 'AIPromptRun',
            BaseView: 'vwAIPromptRuns',
            BaseTableColumns: ['ID', 'UserID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', userid: 'uuid' },
        };
        const agentRunStepEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: AI Agent Run Steps',
            SchemaName: '__mj',
            BaseTable: 'AIAgentRunStep',
            BaseView: 'vwAIAgentRunSteps',
            BaseTableColumns: ['ID', 'AgentRunID', 'StepType', 'TargetLogID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', agentrunid: 'uuid', steptype: 'text', targetlogid: 'uuid' },
        };
        const agentRunEntity: RLSFilterEntitySchema = {
            EntityName: 'MJ: AI Agent Runs',
            SchemaName: '__mj',
            BaseTable: 'AIAgentRun',
            BaseView: 'vwAIAgentRuns',
            BaseTableColumns: ['ID', 'UserID'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', userid: 'uuid' },
        };
        const cat = { Entities: [promptRunEntity, agentRunStepEntity, agentRunEntity] };
        const analysis = ClassifyRowLevelSecurityFilter({
            FilterText:
                `[ID] IN (SELECT [ars].[TargetLogID] FROM [__mj].[AIAgentRunStep] AS [ars] ` +
                `INNER JOIN [__mj].[AIAgentRun] AS [ar] ON [ar].[ID] = [ars].[AgentRunID] ` +
                `WHERE [ars].[StepType] = N'Prompt' AND [ars].[TargetLogID] IS NOT NULL AND [ar].[UserID] = '{{UserID}}')`,
            Entity: promptRunEntity,
            Catalog: cat,
        });
        expect(analysis.Platforms.sqlserver.Layer).toBe('Native');
        const stepIdx = analysis.Platforms.sqlserver.RequiredIndexes.find(
            (i) => i.TableName.toLowerCase() === 'aiagentrunstep'
        );
        expect(stepIdx).toBeDefined();
        // TargetLogID (projected IN semi-join key) MUST lead StepType and AgentRunID — never alphabetical AgentRunID first!
        expect(stepIdx!.Columns[0]).toBe('TargetLogID');
    });
});
