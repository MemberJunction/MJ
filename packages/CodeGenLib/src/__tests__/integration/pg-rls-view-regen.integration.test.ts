/**
 * PostgreSQL RLS view regeneration & live catalog integrity integration tests.
 *
 * Verifies against a live PostgreSQL instance (gated by `MJ_TEST_PG_URL`, wired into
 * `.github/workflows/integration.yml` `Integration (PostgreSQL, deterministic)`):
 * 1. Regenerating a base view AFTER enabling Native PostgreSQL RLS — via BOTH
 *    `PostgreSQLCodeGenProvider.generateBaseView` (`DO $vw_regen$`) AND `ExecuteWithFallback`
 *    (atomic happy-path `CREATE OR REPLACE VIEW` and 42P16 `DROP CASCADE` fallback) — preserves
 *    `security_invoker = true, security_barrier = true` on:
 *      - the target base view,
 *      - dependent views restored after a 42P16 `DROP VIEW ... CASCADE`, and
 *      - another entity's view that joins a protected table.
 * 2. Out-of-band tampering is detected by `PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner`
 *    and restored by `ReconcileRLSEnforcement` without skipping on matching rule hash:
 *      - `ALTER VIEW ... RESET (security_invoker, security_barrier)`
 *      - `DISABLE ROW LEVEL SECURITY` and `NO FORCE ROW LEVEL SECURITY`
 *      - `ALTER POLICY ... USING (true)`
 *      - `WITH CHECK`-only `ALTER POLICY ... WITH CHECK (true)`
 *      - replacing the body of a `SECURITY DEFINER` self-reference helper (`fn_rls_*_check`)
 *      - adding a foreign permissive policy on a protected table
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import {
    EntityInfo,
    EntityPermissionInfo,
    IMetadataProvider,
    RowLevelSecurityFilterInfo,
    UserInfo,
} from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    GenerateEntityRLSEnforcementPlan,
} from '@memberjunction/generic-database-provider';
import {
    PostgreSQLDataProvider,
    PostgreSQLRLSEnforcementDriver,
} from '@memberjunction/postgresql-dataprovider';
import { PostgreSQLCodeGenProvider } from '../../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { ExecuteWithFallback } from '../../Database/providers/postgresql/viewFallback';
import { ReconcileRLSEnforcement } from '../../Database/reconcileRLSEnforcement';
import type { BaseViewGenerationContext, CodeGenConnection } from '../../Database/codeGenDatabaseProvider';

const PG_URL = process.env.MJ_TEST_PG_URL;
const describeIfPG = describe.runIf(Boolean(PG_URL));

const SCHEMA = '_mj_rls_view_regen_test';
const READER_ROLE = '_mj_rls_view_regen_reader';
const ENTITY_ID = '90000001-0000-4000-8000-000000000001';
const SELFREF_ENTITY_ID = '90000001-0000-4000-8000-000000000011';
const ROLE_UI_ID = '90000002-0000-4000-8000-000000000002';
const FILTER_ID = '90000003-0000-4000-8000-000000000003';
const SELFREF_FILTER_ID = '90000003-0000-4000-8000-000000000013';
const USER_A_ID = '90000004-0000-4000-8000-000000000004';
const ROW_A_ID = '90000005-0000-4000-8000-000000000005';
const OTHER_ROW_ID = '90000006-0000-4000-8000-000000000006';
const GROUP_A_ID = '90000007-0000-4000-8000-000000000007';

function makePgClientConn(client: Client): CodeGenConnection {
    return {
        query: async (sql: string) => {
            const res = await client.query(sql);
            return { recordset: (res.rows ?? []) as Record<string, unknown>[] };
        },
        beginTransaction: async () => {
            await client.query('BEGIN');
            return {
                query: async (sql: string) => {
                    const res = await client.query(sql);
                    return { recordset: (res.rows ?? []) as Record<string, unknown>[] };
                },
                commit: async () => {
                    await client.query('COMMIT');
                },
                rollback: async () => {
                    await client.query('ROLLBACK');
                },
            };
        },
    } as unknown as CodeGenConnection;
}

describeIfPG('PostgreSQL RLS view regeneration & live integrity — integration', () => {
    let client: Client;
    let testEntity: EntityInfo;
    let selfRefEntity: EntityInfo;
    let ownFilter: RowLevelSecurityFilterInfo;
    let selfRefFilter: RowLevelSecurityFilterInfo;
    let mockProvider: IMetadataProvider;
    const mockUser = { ID: USER_A_ID, Email: 'test@example.com', Name: 'Test' } as unknown as UserInfo;

    beforeAll(async () => {
        client = new Client({ connectionString: PG_URL });
        await client.connect();

        await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${READER_ROLE}') THEN
                    CREATE ROLE ${READER_ROLE} NOLOGIN NOBYPASSRLS NOSUPERUSER;
                END IF;
            END $$;
        `);
        await client.query(`
            CREATE TABLE ${SCHEMA}."SecretNote" (
                "ID" UUID PRIMARY KEY,
                "UserID" UUID NOT NULL,
                "Body" TEXT NOT NULL
            )
        `);
        await client.query(
            `INSERT INTO ${SCHEMA}."SecretNote" ("ID", "UserID", "Body") VALUES ($1, $2, 'top secret')`,
            [ROW_A_ID, USER_A_ID]
        );
        await client.query(`
            CREATE TABLE ${SCHEMA}."OtherItem" (
                "ID" UUID PRIMARY KEY,
                "SecretNoteID" UUID NOT NULL REFERENCES ${SCHEMA}."SecretNote"("ID"),
                "Label" TEXT NOT NULL
            )
        `);
        await client.query(
            `INSERT INTO ${SCHEMA}."OtherItem" ("ID", "SecretNoteID", "Label") VALUES ($1, $2, 'linked label')`,
            [OTHER_ROW_ID, ROW_A_ID]
        );
        await client.query(`
            CREATE TABLE ${SCHEMA}."SelfRefItem" (
                "ID" UUID PRIMARY KEY,
                "GroupID" UUID NOT NULL,
                "UserID" UUID NOT NULL
            )
        `);
        await client.query(
            `INSERT INTO ${SCHEMA}."SelfRefItem" ("ID", "GroupID", "UserID") VALUES ($1, $2, $3)`,
            [ROW_A_ID, GROUP_A_ID, USER_A_ID]
        );

        await client.query(`
            CREATE VIEW ${SCHEMA}."vwSecretNotes" AS
            SELECT s."ID", s."UserID", s."Body" FROM ${SCHEMA}."SecretNote" AS s
        `);
        await client.query(`
            CREATE VIEW ${SCHEMA}."vwSecretNoteSummary" AS
            SELECT v."ID", v."Body" FROM ${SCHEMA}."vwSecretNotes" AS v
        `);
        await client.query(`
            CREATE VIEW ${SCHEMA}."vwOtherJoinSecret" AS
            SELECT o."ID", o."Label", s."Body"
            FROM ${SCHEMA}."OtherItem" AS o
            INNER JOIN ${SCHEMA}."SecretNote" AS s ON s."ID" = o."SecretNoteID"
        `);
        await client.query(`
            CREATE VIEW ${SCHEMA}."vwSelfRefItems" AS
            SELECT r."ID", r."GroupID", r."UserID" FROM ${SCHEMA}."SelfRefItem" AS r
        `);

        await client.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${READER_ROLE}`);
        await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${READER_ROLE}`);

        ownFilter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Own Secret Notes',
            FilterText: `"UserID" = '{{UserID}}'`,
        });
        selfRefFilter = new RowLevelSecurityFilterInfo({
            ID: SELFREF_FILTER_ID,
            Name: 'Self Ref Group Members',
            FilterText: `"UserID" = '{{UserID}}' OR "GroupID" IN (SELECT m."GroupID" FROM "${SCHEMA}"."SelfRefItem" m WHERE m."UserID" = '{{UserID}}')`,
        });

        testEntity = new EntityInfo({
            ID: ENTITY_ID,
            Name: 'MJ: Secret Notes Test',
            SchemaName: SCHEMA,
            BaseTable: 'SecretNote',
            BaseTableCodeName: 'SecretNote',
            BaseView: 'vwSecretNotes',
            BaseViewGenerated: true,
            DeleteType: 'Hard',
            EntityFields: [
                {
                    ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', Length: 16,
                    IsPrimaryKey: true, AllowsNull: false, IsVirtual: false,
                    AllowUpdateAPI: false, AutoIncrement: false, Sequence: 1,
                },
                {
                    ID: 'f2', Name: 'UserID', Type: 'uniqueidentifier', Length: 16,
                    IsPrimaryKey: false, AllowsNull: false, IsVirtual: false,
                    AllowUpdateAPI: true, AutoIncrement: false, Sequence: 2,
                },
                {
                    ID: 'f3', Name: 'Body', Type: 'nvarchar', Length: -1,
                    IsPrimaryKey: false, AllowsNull: false, IsVirtual: false,
                    AllowUpdateAPI: true, AutoIncrement: false, Sequence: 3,
                },
            ],
        });
        Object.defineProperty(testEntity, 'Permissions', {
            value: [
                new EntityPermissionInfo({
                    EntityID: ENTITY_ID,
                    RoleID: ROLE_UI_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                    CanCreate: true,
                    CreateRLSFilterID: FILTER_ID,
                    CanUpdate: true,
                    UpdateRLSFilterID: FILTER_ID,
                    CanDelete: true,
                    DeleteRLSFilterID: FILTER_ID,
                }),
            ],
            configurable: true,
        });

        selfRefEntity = new EntityInfo({
            ID: SELFREF_ENTITY_ID,
            Name: 'MJ: Self Ref Items Test',
            SchemaName: SCHEMA,
            BaseTable: 'SelfRefItem',
            BaseTableCodeName: 'SelfRefItem',
            BaseView: 'vwSelfRefItems',
            BaseViewGenerated: true,
            DeleteType: 'Hard',
            EntityFields: [
                {
                    ID: 'sf1', Name: 'ID', Type: 'uniqueidentifier', Length: 16,
                    IsPrimaryKey: true, AllowsNull: false, IsVirtual: false,
                    AllowUpdateAPI: false, AutoIncrement: false, Sequence: 1,
                },
                {
                    ID: 'sf2', Name: 'GroupID', Type: 'uniqueidentifier', Length: 16,
                    IsPrimaryKey: false, AllowsNull: false, IsVirtual: false,
                    AllowUpdateAPI: true, AutoIncrement: false, Sequence: 2,
                },
                {
                    ID: 'sf3', Name: 'UserID', Type: 'uniqueidentifier', Length: 16,
                    IsPrimaryKey: false, AllowsNull: false, IsVirtual: false,
                    AllowUpdateAPI: true, AutoIncrement: false, Sequence: 3,
                },
            ],
        });
        Object.defineProperty(selfRefEntity, 'Permissions', {
            value: [
                new EntityPermissionInfo({
                    EntityID: SELFREF_ENTITY_ID,
                    RoleID: ROLE_UI_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: SELFREF_FILTER_ID,
                    CanCreate: true,
                    CreateRLSFilterID: SELFREF_FILTER_ID,
                    CanUpdate: true,
                    UpdateRLSFilterID: SELFREF_FILTER_ID,
                    CanDelete: true,
                    DeleteRLSFilterID: SELFREF_FILTER_ID,
                }),
            ],
            configurable: true,
        });

        mockProvider = {
            PlatformKey: 'postgresql',
            Entities: [testEntity, selfRefEntity],
            RowLevelSecurityFilters: [ownFilter, selfRefFilter],
        } as unknown as IMetadataProvider;

        // Enable Native RLS on BOTH test entities via the real driver
        const driver = new PostgreSQLRLSEnforcementDriver();
        const catalog = BuildRLSFilterCatalogFromMetadata([testEntity, selfRefEntity]);
        const filterMap = new Map([
            [FILTER_ID, ownFilter],
            [SELFREF_FILTER_ID, selfRefFilter],
        ]);
        for (const ent of [testEntity, selfRefEntity]) {
            const plan = GenerateEntityRLSEnforcementPlan(
                driver,
                ent,
                ent.Permissions,
                filterMap,
                catalog,
                { Mode: 'off', EntityOverrides: { [ent.Name]: 'on' } },
                undefined,
                [testEntity, selfRefEntity]
            );
            expect(plan.Enabled).toBe(true);
            expect(plan.EffectiveLayer).toBe('Native');
            await client.query(plan.EnforcementDDL);
        }
        await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${SCHEMA} TO ${READER_ROLE}`);
    }, 30_000);

    afterAll(async () => {
        if (client) {
            await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
            await client.query(`DROP ROLE IF EXISTS ${READER_ROLE}`);
            await client.end();
        }
    });

    async function countViewRowsAsNonBypassReader(viewName: string, stampedUserId: string | null): Promise<number> {
        await client.query('BEGIN');
        try {
            await client.query(`SET LOCAL ROLE ${READER_ROLE}`);
            if (stampedUserId) {
                await client.query(`SELECT set_config('mj.user_id', $1, true), set_config('mj.role_ids', $2, true)`, [
                    stampedUserId.toLowerCase(),
                    ROLE_UI_ID.toLowerCase(),
                ]);
            } else {
                await client.query(`SELECT set_config('mj.user_id', '', true), set_config('mj.role_ids', '', true)`);
            }
            const res = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM ${SCHEMA}."${viewName}"`);
            return Number(res.rows[0]?.cnt ?? 0);
        } finally {
            await client.query('ROLLBACK');
        }
    }

    async function readViewReloptions(viewName: string): Promise<string[]> {
        const res = await client.query<{ reloptions: string[] | null }>(
            `SELECT c.reloptions
             FROM pg_catalog.pg_class c
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relname = $2`,
            [SCHEMA, viewName]
        );
        return res.rows[0]?.reloptions ?? [];
    }

    it('preserves security_invoker/security_barrier on target view, cascaded dependent view, and joining cross-entity view across DO regen, atomic happy path, and 42P16 CASCADE', async () => {
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', USER_A_ID)).toBe(1);
        expect(await countViewRowsAsNonBypassReader('vwSecretNoteSummary', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwOtherJoinSecret', null)).toBe(0);

        const pgCodeGen = new PostgreSQLCodeGenProvider();
        const context = {
            entity: testEntity,
            relatedFieldsSelect: '',
            relatedFieldsJoins: '',
            parentFieldsSelect: '',
            parentJoins: '',
            rootFieldsSelect: '',
            rootJoins: '',
        } as BaseViewGenerationContext;
        const generatedViewSQL = pgCodeGen.generateBaseView(context);

        // 1. Migration-style DO $vw_regen$ replay
        await client.query(generatedViewSQL);
        expect(await readViewReloptions('vwSecretNotes')).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', USER_A_ID)).toBe(1);

        // 2. Live CodeGen ExecuteWithFallback atomic happy path
        await ExecuteWithFallback({
            Client: client,
            schema: SCHEMA,
            ViewName: 'vwSecretNotes',
            CreateOrReplaceSQL: generatedViewSQL,
            BaseTableQualified: `"${SCHEMA}"."SecretNote"`,
        });
        expect(await readViewReloptions('vwSecretNotes')).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(0);

        // 3. Live CodeGen ExecuteWithFallback 42P16 CASCADE path — BOTH target AND cascaded dependent view keep options!
        const reorderedViewSQL = `CREATE OR REPLACE VIEW "${SCHEMA}"."vwSecretNotes" AS SELECT s."Body", s."ID", s."UserID" FROM "${SCHEMA}"."SecretNote" AS s`;
        await ExecuteWithFallback({
            Client: client,
            schema: SCHEMA,
            ViewName: 'vwSecretNotes',
            CreateOrReplaceSQL: reorderedViewSQL,
            BaseTableQualified: `"${SCHEMA}"."SecretNote"`,
        });
        // Re-grant SELECT on recreated dependent view so non-bypass reader can query it
        await client.query(`GRANT SELECT ON ${SCHEMA}."vwSecretNoteSummary" TO ${READER_ROLE}`);
        expect(await readViewReloptions('vwSecretNotes')).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await readViewReloptions('vwSecretNoteSummary')).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwSecretNoteSummary', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwSecretNoteSummary', USER_A_ID)).toBe(1);

        // 4. Another entity's view joining a protected table regenerated via ExecuteWithFallback retains security_invoker!
        const joiningViewSQL = `CREATE OR REPLACE VIEW "${SCHEMA}"."vwOtherJoinSecret" AS SELECT o."ID", o."Label", s."Body" FROM "${SCHEMA}"."OtherItem" AS o INNER JOIN "${SCHEMA}"."SecretNote" AS s ON s."ID" = o."SecretNoteID"`;
        await ExecuteWithFallback({
            Client: client,
            schema: SCHEMA,
            ViewName: 'vwOtherJoinSecret',
            CreateOrReplaceSQL: joiningViewSQL,
            BaseTableQualified: `"${SCHEMA}"."OtherItem"`,
        });
        expect(await readViewReloptions('vwOtherJoinSecret')).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countViewRowsAsNonBypassReader('vwOtherJoinSecret', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwOtherJoinSecret', USER_A_ID)).toBe(1);
    });

    it('detects stripped view options, DISABLE/NO FORCE RLS, USING and WITH CHECK tampering, helper body tampering, and foreign permissive policies, and restores via ReconcileRLSEnforcement', async () => {
        const noteTableKey = `${SCHEMA}.secretnote`;
        const selfRefTableKey = `${SCHEMA}.selfrefitem`;
        const conn = makePgClientConn(client);
        const queryRunner = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
            const res = await client.query(sql);
            return (res.rows ?? []) as T[];
        };
        const overrides = { [testEntity.Name]: 'on' as const, [selfRefEntity.Name]: 'on' as const };

        // Baseline clean state: 0 violations
        const cleanState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        expect(cleanState.IntegrityViolationsByTable?.get(noteTableKey) ?? []).toEqual([]);
        expect(cleanState.IntegrityViolationsByTable?.get(selfRefTableKey) ?? []).toEqual([]);

        // Tamper 1: strip security_invoker on vwSecretNotes
        await client.query(`ALTER VIEW "${SCHEMA}"."vwSecretNotes" RESET (security_invoker, security_barrier)`);
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(1);

        const strippedState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        expect(
            (strippedState.IntegrityViolationsByTable?.get(noteTableKey) ?? []).some(v => v.includes('security_invoker=true'))
        ).toBe(true);

        const rec1 = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', entityOverrides: overrides, classifyFilters: false },
            null,
            conn
        );
        expect(rec1.Success).toBe(true);
        expect(rec1.PoliciesApplied).toContain(testEntity.Name);
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(0);

        // Tamper 2: DISABLE RLS + NO FORCE RLS + ALTER POLICY USING (true) + WITH CHECK-only tampering
        await client.query(`ALTER TABLE "${SCHEMA}"."SecretNote" DISABLE ROW LEVEL SECURITY`);
        await client.query(`ALTER TABLE "${SCHEMA}"."SecretNote" NO FORCE ROW LEVEL SECURITY`);
        await client.query(`ALTER POLICY "pol_rls_secretnote_select" ON "${SCHEMA}"."SecretNote" USING (true)`);
        await client.query(`ALTER POLICY "pol_rls_secretnote_insert" ON "${SCHEMA}"."SecretNote" WITH CHECK (true)`);

        const tamperedState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        const noteViolations = tamperedState.IntegrityViolationsByTable?.get(noteTableKey) ?? [];
        expect(noteViolations.some(v => v.includes('relrowsecurity = false'))).toBe(true);
        expect(noteViolations.some(v => v.includes('relforcerowsecurity = false'))).toBe(true);
        expect(noteViolations.some(v => v.includes('pol_rls_secretnote_select') && v.includes('drifted'))).toBe(true);
        expect(noteViolations.some(v => v.includes('pol_rls_secretnote_insert') && v.includes('drifted'))).toBe(true);

        // Tamper 3: Replace SECURITY DEFINER helper body on SelfRefItem without touching policy comment
        await client.query(`
            CREATE OR REPLACE FUNCTION "${SCHEMA}"."fn_rls_selfrefitem_select_check"(p_groupid uuid, p_userid uuid)
            RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT TRUE; $$
        `);
        const helperTamperedState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        expect(
            (helperTamperedState.IntegrityViolationsByTable?.get(selfRefTableKey) ?? []).some(
                v => v.includes('pol_rls_selfrefitem_select') && v.includes('drifted')
            )
        ).toBe(true);

        // Tamper 4: Add a foreign permissive policy on SecretNote (OR-ed by PostgreSQL)
        await client.query(`CREATE POLICY "foreign_allow_all" ON "${SCHEMA}"."SecretNote" FOR SELECT USING (true)`);
        const foreignState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        expect(
            (foreignState.IntegrityViolationsByTable?.get(noteTableKey) ?? []).some(
                v => v.includes('foreign_allow_all')
            )
        ).toBe(true);
        // Clean up foreign policy before reconciling restore check
        await client.query(`DROP POLICY "foreign_allow_all" ON "${SCHEMA}"."SecretNote"`);

        // Reconcile restores BOTH tables + helper body cleanly
        const rec2 = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', entityOverrides: overrides, classifyFilters: false },
            null,
            conn
        );
        expect(rec2.Success).toBe(true);
        expect(rec2.PoliciesApplied).toEqual(expect.arrayContaining([testEntity.Name, selfRefEntity.Name]));
        await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${SCHEMA} TO ${READER_ROLE}`);
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwSecretNotes', USER_A_ID)).toBe(1);
        expect(await countViewRowsAsNonBypassReader('vwSelfRefItems', null)).toBe(0);
        expect(await countViewRowsAsNonBypassReader('vwSelfRefItems', USER_A_ID)).toBe(1);
    });
});
