import { describe, expect, it } from 'vitest';
import {
    AttachServerSecurityPredicate,
    EntityFieldInfo,
    EntityInfo,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { AutoParameterizeLiteralUUIDs } from '../uuidFilterParameterizer.js';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';
import { NamedQueryParameter, TypedQueryParameter } from '../typedQueryParameter.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

function makeField(
    name: string,
    type: string,
    options?: { isVirtual?: boolean; isComputed?: boolean; isPrimaryKey?: boolean }
): EntityFieldInfo {
    return new EntityFieldInfo({
        ID: `f-${name}`,
        EntityID: 'e-1',
        Sequence: 1,
        Name: name,
        Type: type,
        Length: type === 'uniqueidentifier' ? 16 : 255,
        Precision: 0,
        Scale: 0,
        AllowsNull: !options?.isPrimaryKey,
        DefaultValue: null,
        AutoIncrement: false,
        IsVirtual: Boolean(options?.isVirtual),
        IsComputed: Boolean(options?.isComputed),
        IsPrimaryKey: Boolean(options?.isPrimaryKey),
        IsUnique: Boolean(options?.isPrimaryKey),
        AllowUpdateAPI: true,
        Status: 'Active',
    });
}

const ROLE_UI = '44444444-4444-4444-8444-444444444444';

function makeEntity(init: {
    id: string;
    name: string;
    schemaName?: string;
    baseTable: string;
    baseView: string;
    fields: EntityFieldInfo[];
}): EntityInfo {
    return new EntityInfo({
        ID: init.id,
        Name: init.name,
        CodeName: init.baseTable,
        SchemaName: init.schemaName ?? '__mj',
        BaseTable: init.baseTable,
        BaseView: init.baseView,
        BaseViewGenerated: true,
        VirtualEntity: false,
        DeleteType: 'Hard',
        Status: 'Active',
        EntityFields: init.fields,
        EntityPermissions: [
            { EntityID: init.id, RoleID: ROLE_UI, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
        ],
    });
}

const conversationEntity = makeEntity({
    id: 'e-conv',
    name: 'MJ: Conversations',
    baseTable: 'Conversation',
    baseView: 'vwConversations',
    fields: [
        makeField('ID', 'uniqueidentifier', { isPrimaryKey: true }),
        makeField('UserID', 'uniqueidentifier'),
        makeField('LinkedRecordID', 'nvarchar'),
        makeField('VirtualOwnerID', 'uniqueidentifier', { isVirtual: true }),
    ],
});

const conversationDetailEntity = makeEntity({
    id: 'e-cd',
    name: 'MJ: Conversation Details',
    baseTable: 'ConversationDetail',
    baseView: 'vwConversationDetails',
    fields: [
        makeField('ID', 'uniqueidentifier', { isPrimaryKey: true }),
        makeField('ConversationID', 'uniqueidentifier'),
        makeField('ArtifactID', 'uniqueidentifier'),
        makeField('ExternalKey', 'nvarchar'),
    ],
});

const detailArtifactEntity = makeEntity({
    id: 'e-cda',
    name: 'MJ: Conversation Detail Artifacts',
    baseTable: 'ConversationDetailArtifact',
    baseView: 'vwConversationDetailArtifacts',
    fields: [
        makeField('ID', 'uniqueidentifier', { isPrimaryKey: true }),
        makeField('ConversationDetailID', 'uniqueidentifier'),
        makeField('ArtifactVersionID', 'uniqueidentifier'),
    ],
});

const allEntities = [conversationEntity, conversationDetailEntity, detailArtifactEntity];

class TestUUIDProvider extends GenericDatabaseProvider {
    public CapturedCalls: Array<{ sql: string; params: unknown }> = [];
    private _dialect = new SQLServerDialect();
    private _entities: EntityInfo[] = allEntities;

    public override get PlatformKey(): 'sqlserver' {
        return 'sqlserver';
    }
    public override get Dialect(): SQLServerDialect {
        return this._dialect;
    }
    public override get Entities(): EntityInfo[] {
        return this._entities;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this._entities.find(e => e.Name.toLowerCase() === name.toLowerCase());
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schema: string, view: string): string {
        return `[${schema}].[${view}]`;
    }
    public override async ExecuteSQL<T = Record<string, unknown>>(
        sql: string,
        params?: unknown
    ): Promise<Array<T>> {
        this.CapturedCalls.push({ sql, params });
        if (sql.includes('TotalRowCount') || sql.includes('COUNT(*)')) {
            return [{ TotalRowCount: 0 }] as unknown as Array<T>;
        }
        return [];
    }
}

describe('AutoParameterizeLiteralUUIDs', () => {
    const ssDialect = new SQLServerDialect();
    const pgDialect = new PostgreSQLDialect();

    describe('SQL Server dialect', () => {
        it('rewrites single-UUID IN and NOT IN to scalar = / <> @mj_pN uniqueidentifier parameters', () => {
            const res = AutoParameterizeLiteralUUIDs(
                [`ConversationDetailID IN ('${UUID_1}') AND ArtifactVersionID NOT IN ('${UUID_3}')`],
                detailArtifactEntity,
                allEntities,
                ssDialect,
                0
            );

            expect(res.RewroteAny).toBe(true);
            expect(res.Clauses[0]).toBe('ConversationDetailID = @mj_p0 AND ArtifactVersionID <> @mj_p1');
            expect(res.Parameters).toHaveLength(2);
            expect(res.Parameters[0]).toBeInstanceOf(TypedQueryParameter);
            expect((res.Parameters[0] as TypedQueryParameter).Name).toBe('mj_p0');
            expect((res.Parameters[0] as TypedQueryParameter).SQLType).toBe('uniqueidentifier');
            expect((res.Parameters[0] as TypedQueryParameter).Value).toBe(UUID_1);
            expect((res.Parameters[1] as TypedQueryParameter).Name).toBe('mj_p1');
            expect((res.Parameters[1] as TypedQueryParameter).SQLType).toBe('uniqueidentifier');
            expect((res.Parameters[1] as TypedQueryParameter).Value).toBe(UUID_3);
        });

        it('rewrites 2..32 distinct UUID IN / NOT IN lists into power-of-2 padded scalar IN lists while deduplicating case-insensitively', () => {
            const upper1 = UUID_1.toUpperCase();
            const res2 = AutoParameterizeLiteralUUIDs(
                [`ConversationDetailID IN ('${UUID_1}', '${upper1}', '${UUID_2}')`],
                detailArtifactEntity,
                allEntities,
                ssDialect,
                0
            );
            expect(res2.RewroteAny).toBe(true);
            expect(res2.Clauses[0]).toBe('ConversationDetailID IN (@mj_p0, @mj_p1)');
            expect(res2.Parameters).toHaveLength(2);
            expect(res2.Parameters.map(p => (p as TypedQueryParameter).SQLType)).toEqual([
                'uniqueidentifier',
                'uniqueidentifier',
            ]);
            expect(res2.Parameters.map(p => p.Value)).toEqual([UUID_1, UUID_2]);

            // 3 distinct UUIDs pad to bucket 4 by repeating the final distinct UUID
            const res3 = AutoParameterizeLiteralUUIDs(
                [`ConversationDetailID IN ('${UUID_1}', '${UUID_2}', '${UUID_3}')`],
                detailArtifactEntity,
                allEntities,
                ssDialect,
                0
            );
            expect(res3.Clauses[0]).toBe('ConversationDetailID IN (@mj_p0, @mj_p1, @mj_p2, @mj_p3)');
            expect(res3.Parameters.map(p => p.Value)).toEqual([UUID_1, UUID_2, UUID_3, UUID_3]);

            // 5 distinct UUIDs pad to bucket 8 for NOT IN too
            const u4 = 'aaaaaaaa-1111-4111-8111-111111111114';
            const u5 = 'bbbbbbbb-1111-4111-8111-111111111115';
            const res5NotIn = AutoParameterizeLiteralUUIDs(
                [`ArtifactVersionID NOT IN ('${UUID_1}', '${UUID_2}', '${UUID_3}', '${u4}', '${u5}')`],
                detailArtifactEntity,
                allEntities,
                ssDialect,
                0
            );
            expect(res5NotIn.Clauses[0]).toBe(
                'ArtifactVersionID NOT IN (@mj_p0, @mj_p1, @mj_p2, @mj_p3, @mj_p4, @mj_p5, @mj_p6, @mj_p7)'
            );
            expect(res5NotIn.Parameters).toHaveLength(8);
            expect(res5NotIn.Parameters.slice(5).map(p => p.Value)).toEqual([u5, u5, u5]);
        });

        it('falls back to OPENJSON(@mj_pN) AS [__mj_oj] when > 32 distinct UUIDs appear in IN / NOT IN', () => {
            const uuids33 = Array.from(
                { length: 33 },
                (_, i) => `'66666666-6666-4666-8666-${(i + 1).toString(16).padStart(12, '0')}'`
            );
            const res = AutoParameterizeLiteralUUIDs(
                [`ConversationDetailID IN (${uuids33.join(', ')})`],
                detailArtifactEntity,
                allEntities,
                ssDialect,
                0
            );

            expect(res.RewroteAny).toBe(true);
            expect(res.Clauses[0]).toBe(
                'ConversationDetailID IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@mj_p0) AS [__mj_oj])'
            );
            expect(res.Parameters).toHaveLength(1);
            expect((res.Parameters[0] as TypedQueryParameter).SQLType).toBe('nvarchar(max)');
            expect(JSON.parse(String(res.Parameters[0].Value))).toHaveLength(33);
        });

        it('rewrites forward, reversed, and explicit CAST/CONVERT UUID comparisons to @mj_pN uniqueidentifier parameters', () => {
            const res = AutoParameterizeLiteralUUIDs(
                [
                    `[ConversationID] = N'${UUID_1}' AND '${UUID_2}' <> ID ` +
                    `AND ArtifactID = CAST('${UUID_3}' AS UNIQUEIDENTIFIER) ` +
                    `AND CONVERT(UNIQUEIDENTIFIER, '${UUID_1}') != ConversationID`,
                ],
                conversationDetailEntity,
                allEntities,
                ssDialect,
                2
            );

            expect(res.RewroteAny).toBe(true);
            expect(res.Clauses[0]).toBe(
                '[ConversationID] = @mj_p2 AND @mj_p3 <> ID AND ArtifactID = @mj_p4 AND @mj_p5 != ConversationID'
            );
            expect(res.Parameters).toHaveLength(4);
            for (let idx = 0; idx < 4; idx++) {
                const p = res.Parameters[idx] as TypedQueryParameter;
                expect(p).toBeInstanceOf(TypedQueryParameter);
                expect(p.SQLType).toBe('uniqueidentifier');
                expect(p.Name).toBe(`mj_p${idx + 2}`);
            }
            expect(res.Parameters.map(p => p.Value)).toEqual([UUID_1, UUID_2, UUID_3, UUID_1]);
        });
    });

    describe('PostgreSQL dialect', () => {
        it('rewrites IN to = ANY($N::uuid[]), NOT IN to NOT (col = ANY($N::uuid[])), and equality to $N', () => {
            const res = AutoParameterizeLiteralUUIDs(
                [`"ConversationDetailID" IN ('${UUID_1}', '${UUID_2}') AND "ArtifactVersionID" NOT IN ('${UUID_3}') AND "ID" = '${UUID_1}'`],
                detailArtifactEntity,
                allEntities,
                pgDialect,
                0
            );

            expect(res.RewroteAny).toBe(true);
            expect(res.Clauses[0]).toBe(
                '"ConversationDetailID" = ANY($1::uuid[]) AND NOT ("ArtifactVersionID" = ANY($2::uuid[])) AND "ID" = $3'
            );
            expect(res.Parameters).toHaveLength(3);
            expect(res.Parameters[0]).toBeInstanceOf(TypedQueryParameter);
            expect((res.Parameters[0] as TypedQueryParameter).SQLType).toBe('uuid[]');
            expect((res.Parameters[0] as TypedQueryParameter).Value).toBe(`{${UUID_1},${UUID_2}}`);
            expect(res.Parameters[1]).toBeInstanceOf(TypedQueryParameter);
            expect((res.Parameters[1] as TypedQueryParameter).Value).toBe(`{${UUID_3}}`);
            expect(res.Parameters[2]).toBeInstanceOf(NamedQueryParameter);
            expect((res.Parameters[2] as NamedQueryParameter).Value).toBe(UUID_1);
        });
    });

    describe('Alias resolution and safety guards', () => {
        it('resolves FROM and JOIN table aliases (e.g. cd.ConversationID) against allEntities', () => {
            const clause =
                `ID IN (SELECT cd.ID FROM [__mj].[vwConversationDetails] AS cd ` +
                `INNER JOIN [__mj].[Conversation] c ON c.ID = cd.ConversationID ` +
                `WHERE cd.ConversationID = '${UUID_1}' AND c.UserID IN ('${UUID_2}'))`;

            const res = AutoParameterizeLiteralUUIDs([clause], conversationDetailEntity, allEntities, ssDialect, 0);

            expect(res.RewroteAny).toBe(true);
            expect(res.Clauses[0]).toContain('WHERE cd.ConversationID = @mj_p0');
            expect(res.Clauses[0]).toContain('c.UserID = @mj_p1');
            expect(res.Parameters).toHaveLength(2);
            expect((res.Parameters[1] as TypedQueryParameter).SQLType).toBe('uniqueidentifier');
            expect(res.Parameters[1].Value).toBe(UUID_2);
        });

        it('leaves NVARCHAR columns (e.g. LinkedRecordID), virtual non-computed columns, and unknown aliases untouched', () => {
            const clause =
                `LinkedRecordID = '${UUID_1}' AND LinkedRecordID IN ('${UUID_1}', '${UUID_2}') ` +
                `AND VirtualOwnerID = '${UUID_3}' AND unknownAlias.ID = '${UUID_1}'`;

            const res = AutoParameterizeLiteralUUIDs([clause], conversationEntity, allEntities, ssDialect, 0);

            expect(res.RewroteAny).toBe(false);
            expect(res.Clauses[0]).toBe(clause);
            expect(res.Parameters).toHaveLength(0);
        });

        it('leaves string concatenations, non-UUID casts, comments/strings, and mixed IN lists untouched', () => {
            const clause =
                `ID IN ('${UUID_1}', 'not-a-uuid') AND ID = '${UUID_2}'::text AND ID = '${UUID_3}' + '' ` +
                `AND 'abc' + '${UUID_1}' = ID AND CAST('${UUID_2}' AS NVARCHAR(50)) = ID ` +
                `AND ID = CAST('${UUID_3}' AS UNIQUEIDENTIFIER) + '' ` +
                `-- ID = '${UUID_1}'`;

            const res = AutoParameterizeLiteralUUIDs([clause], conversationEntity, allEntities, pgDialect, 0);

            expect(res.RewroteAny).toBe(false);
            expect(res.Clauses[0]).toBe(clause);
            expect(res.Parameters).toHaveLength(0);
        });
    });

    describe('GenericDatabaseProvider integration', () => {
        it('parameterizes ExtraFilter UUIDs while leaving ServerSecurityPredicates untouched', async () => {
            const provider = new TestUUIDProvider();
            const user = new UserInfo(undefined, {
                ID: UUID_1,
                Name: 'Alice',
                Email: 'alice@example.com',
                Type: 'User',
                UserRoles: [{ UserID: UUID_1, RoleID: ROLE_UI, Role: 'UI' }],
            });
            const params: RunViewParams = AttachServerSecurityPredicate(
                {
                    EntityName: 'MJ: Conversation Detail Artifacts',
                    ExtraFilter: `ConversationDetailID IN ('${UUID_1}', '${UUID_2}')`,
                    ResultType: 'simple',
                },
                `ID = '${UUID_3}'`
            );

            const res = await provider.RunView(params, user);
            expect(res.Success).toBe(true);

            expect(provider.CapturedCalls.length).toBeGreaterThanOrEqual(1);
            const dataCall = provider.CapturedCalls[0];
            // Caller ExtraFilter is parameterized via scalar IN (@mj_p0, @mj_p1)
            expect(dataCall.sql).toContain('ConversationDetailID IN (@mj_p0, @mj_p1)');
            // ServerSecurityPredicate remains untouched verbatim
            expect(dataCall.sql).toContain(`ID = '${UUID_3}'`);
            const boundParams = dataCall.params as TypedQueryParameter[];
            expect(Array.isArray(boundParams)).toBe(true);
            expect(boundParams).toHaveLength(2);
            expect(boundParams[0].Name).toBe('mj_p0');
            expect(boundParams[0].Value).toBe(UUID_1);
            expect(boundParams[1].Name).toBe('mj_p1');
            expect(boundParams[1].Value).toBe(UUID_2);
        });

        it('CanCountFromBaseTable accepts scalar =, padded IN (@mj_p0..), and OPENJSON predicates on physical columns', () => {
            const provider = new TestUUIDProvider();

            expect(
                provider.CanCountFromBaseTable(
                    conversationDetailEntity,
                    '([ConversationID] = @mj_p0)'
                )
            ).toBe(true);

            expect(
                provider.CanCountFromBaseTable(
                    detailArtifactEntity,
                    '(ConversationDetailID IN (@mj_p0, @mj_p1))'
                )
            ).toBe(true);

            expect(
                provider.CanCountFromBaseTable(
                    detailArtifactEntity,
                    '(ConversationDetailID IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@mj_p0) AS [__mj_oj]))'
                )
            ).toBe(true);
        });
        it('reuses cached relation lookup map for identical allEntities references and invalidates when allEntities grows', () => {
            const sqlServer = new SQLServerDialect();
            const growingEntities = [conversationEntity, conversationDetailEntity];

            const first = AutoParameterizeLiteralUUIDs(
                [`ID = '${UUID_1}' AND UserID = '${UUID_2}'`],
                conversationEntity,
                growingEntities,
                sqlServer,
            );
            const second = AutoParameterizeLiteralUUIDs(
                [`ID = '${UUID_1}' AND UserID = '${UUID_2}'`],
                conversationEntity,
                growingEntities,
                sqlServer,
            );
            expect(second.Clauses).toEqual(first.Clauses);
            expect(second.Parameters.map((p) => p.Value)).toEqual([UUID_1, UUID_2]);

            // Growing the array invalidates the length-checked cache cleanly
            growingEntities.push(detailArtifactEntity);
            const third = AutoParameterizeLiteralUUIDs(
                [`EXISTS (SELECT 1 FROM [__mj].[vwConversationDetailArtifacts] a WHERE a.ConversationDetailID = '${UUID_3}')`],
                conversationDetailEntity,
                growingEntities,
                sqlServer,
            );
            expect(third.RewroteAny).toBe(true);
            expect(third.Parameters).toHaveLength(1);
            expect(third.Parameters[0].Value).toBe(UUID_3);
        });
    });
});
