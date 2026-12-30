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
    RLS_EXPR_MD5_MARKER_PREFIX,
    RLS_RULE_HASH_MARKER_PREFIX,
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

    it('lets custom non-cdp_* write roles execute SECURITY INVOKER CRUD routines on owner-rights views while denying direct table SELECT * (Finding 1425)', async () => {
        const customWriterRole = '_mj_f1425_custom_writer';
        const customReaderRole = '_mj_f1425_custom_reader';
        const softTable = 'OwnerSoftItem';
        const hardTable = 'OwnerHardItem';
        const provider = new PostgreSQLCodeGenProvider();

        const runAsRole = async (roleName: string, sql: string): Promise<{ code: string | null; rows: Record<string, unknown>[] }> => {
            await client.query('BEGIN');
            try {
                await client.query(`SET LOCAL ROLE "${roleName}"`);
                const res = await client.query(sql);
                await client.query('COMMIT');
                return { code: null, rows: (res.rows ?? []) as Record<string, unknown>[] };
            } catch (err) {
                await client.query('ROLLBACK');
                const pgErr = err as { code?: string };
                return { code: pgErr.code ?? 'ERR', rows: [] };
            }
        };

        try {
            await client.query(`
                DO $$
                BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${customWriterRole}') THEN
                        CREATE ROLE "${customWriterRole}" NOLOGIN NOBYPASSRLS NOSUPERUSER;
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${customReaderRole}') THEN
                        CREATE ROLE "${customReaderRole}" NOLOGIN NOBYPASSRLS NOSUPERUSER;
                    END IF;
                END $$;
            `);
            await client.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO "${customWriterRole}", "${customReaderRole}"`);

            await client.query(`
                CREATE TABLE ${SCHEMA}."${softTable}" (
                    "ID" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    "Name" VARCHAR(255) NOT NULL,
                    "ReadOnlySecret" VARCHAR(255) NOT NULL DEFAULT 'hidden-audit',
                    "__mj_CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    "__mj_UpdatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    "__mj_DeletedAt" TIMESTAMPTZ NULL
                );
                CREATE TABLE ${SCHEMA}."${hardTable}" (
                    "ID" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    "Name" VARCHAR(255) NOT NULL,
                    "ReadOnlySecret" VARCHAR(255) NOT NULL DEFAULT 'hidden-audit',
                    "__mj_CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    "__mj_UpdatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            `);

            // Seed one already-soft-deleted row to prove direct table SELECT * cannot leak it.
            await client.query(`
                INSERT INTO ${SCHEMA}."${softTable}" ("Name", "ReadOnlySecret", "__mj_DeletedAt")
                VALUES ('Deleted Row', 'must-stay-hidden', NOW())
            `);

            const makeEntity = (tableName: string, viewName: string, deleteType: 'Hard' | 'Soft'): EntityInfo =>
                new EntityInfo({
                    ID: deleteType === 'Soft' ? '90000010-0000-4000-8000-000000000001' : '90000010-0000-4000-8000-000000000002',
                    Name: tableName,
                    SchemaName: SCHEMA,
                    BaseTable: tableName,
                    BaseTableCodeName: tableName,
                    BaseView: viewName,
                    IncludeInAPI: true,
                    AllowCreateAPI: true,
                    AllowUpdateAPI: true,
                    AllowDeleteAPI: true,
                    CascadeDeletes: false,
                    DeleteType: deleteType,
                    spCreate: '',
                    spUpdate: '',
                    spDelete: '',
                    EntityFields: [
                        { ID: 'p1', Name: 'ID', CodeName: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: true, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'gen_random_uuid()' },
                        { ID: 'p2', Name: 'Name', CodeName: 'Name', IsPrimaryKey: false, Type: 'varchar', Length: 255, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                        { ID: 'p3', Name: 'ReadOnlySecret', CodeName: 'ReadOnlySecret', IsPrimaryKey: false, Type: 'varchar', Length: 255, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: "'hidden-audit'" },
                        { ID: 'p4', Name: '__mj_CreatedAt', CodeName: '__mj_CreatedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'NOW()' },
                        { ID: 'p5', Name: '__mj_UpdatedAt', CodeName: '__mj_UpdatedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'NOW()' },
                        ...(deleteType === 'Soft'
                            ? [{ ID: 'p6', Name: '__mj_DeletedAt', CodeName: '__mj_DeletedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: true, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' }]
                            : []),
                    ],
                    EntityPermissions: [
                        { RoleSQLName: customWriterRole, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true, Type: 'Allow' },
                        { RoleSQLName: customReaderRole, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false, Type: 'Allow' },
                    ],
                });

            const softEntity = makeEntity(softTable, 'vwOwnerSoftItems', 'Soft');
            const hardEntity = makeEntity(hardTable, 'vwOwnerHardItems', 'Hard');

            // Apply generated owner-rights views + view permissions + CRUD sprocs (then re-apply view
            // permissions AFTER CRUD to prove standalone view-perm regen preserves CRUD column SELECT).
            for (const ent of [softEntity, hardEntity]) {
                const viewSql = provider.generateBaseView({
                    entity: ent,
                    relatedFieldsSelect: '',
                    relatedFieldsJoins: '',
                    parentFieldsSelect: '',
                    parentJoins: '',
                    rootFieldsSelect: '',
                    rootJoins: '',
                });
                await client.query(viewSql);
                await client.query(provider.generateViewPermissions(ent));
                await client.query(provider.generateCRUDCreate(ent));
                await client.query(provider.generateCRUDUpdate(ent));
                await client.query(provider.generateCRUDDelete(ent, ''));
                // Simulate a standalone view-permission refresh after CRUD generation:
                await client.query(provider.generateViewPermissions(ent));
            }

            // 1. Direct table SELECT * and non-updatable column SELECT MUST fail with 42501 for both custom roles,
            // and read-only custom role cannot read ANY column from the base table directly.
            for (const role of [customWriterRole, customReaderRole]) {
                expect((await runAsRole(role, `SELECT * FROM ${SCHEMA}."${softTable}"`)).code).toBe('42501');
                expect((await runAsRole(role, `SELECT "ReadOnlySecret" FROM ${SCHEMA}."${softTable}"`)).code).toBe('42501');
                expect((await runAsRole(role, `SELECT * FROM ${SCHEMA}."${hardTable}"`)).code).toBe('42501');
            }
            expect((await runAsRole(customReaderRole, `SELECT "Name" FROM ${SCHEMA}."${softTable}"`)).code).toBe('42501');

            // 2. Owner-rights view SELECT succeeds for both custom roles and hides the soft-deleted row.
            const readerSoftView = await runAsRole(customReaderRole, `SELECT * FROM ${SCHEMA}."vwOwnerSoftItems"`);
            expect(readerSoftView.code).toBeNull();
            expect(readerSoftView.rows.length).toBe(0);

            // 3. Soft-delete entity: custom_writer executes spCreate, spUpdate, and spDelete cleanly!
            const softCreated = await runAsRole(
                customWriterRole,
                `SELECT * FROM ${SCHEMA}."spCreate${softTable}"(p_id => NULL::uuid, p_name => 'Alpha'::varchar)`
            );
            expect(softCreated.code).toBeNull();
            expect(softCreated.rows.length).toBe(1);
            const softId = String(softCreated.rows[0].ID);

            const softUpdated = await runAsRole(
                customWriterRole,
                `SELECT * FROM ${SCHEMA}."spUpdate${softTable}"(p_id => '${softId}'::uuid, p_name => 'Alpha-2'::varchar)`
            );
            expect(softUpdated.code).toBeNull();
            expect(softUpdated.rows[0].Name).toBe('Alpha-2');

            const softDeleted = await runAsRole(
                customWriterRole,
                `SELECT * FROM ${SCHEMA}."spDelete${softTable}"(p_id => '${softId}'::uuid)`
            );
            expect(softDeleted.code).toBeNull();
            expect(softDeleted.rows[0].ID).toBe(softId);

            // Soft-deleted row is now invisible through the owner-rights view.
            const afterSoftDelete = await runAsRole(customWriterRole, `SELECT * FROM ${SCHEMA}."vwOwnerSoftItems"`);
            expect(afterSoftDelete.code).toBeNull();
            expect(afterSoftDelete.rows.length).toBe(0);

            // 4. Hard-delete entity: custom_writer executes spCreate, spUpdate, and spDelete cleanly!
            const hardCreated = await runAsRole(
                customWriterRole,
                `SELECT * FROM ${SCHEMA}."spCreate${hardTable}"(p_id => NULL::uuid, p_name => 'Beta'::varchar)`
            );
            expect(hardCreated.code).toBeNull();
            const hardId = String(hardCreated.rows[0].ID);

            const hardUpdated = await runAsRole(
                customWriterRole,
                `SELECT * FROM ${SCHEMA}."spUpdate${hardTable}"(p_id => '${hardId}'::uuid, p_name => 'Beta-2'::varchar)`
            );
            expect(hardUpdated.code).toBeNull();
            expect(hardUpdated.rows[0].Name).toBe('Beta-2');

            const hardDeleted = await runAsRole(
                customWriterRole,
                `SELECT * FROM ${SCHEMA}."spDelete${hardTable}"(p_id => '${hardId}'::uuid)`
            );
            expect(hardDeleted.code).toBeNull();
            expect(hardDeleted.rows[0].ID).toBe(hardId);

            // 5. Read-only custom role is denied EXECUTE on CRUD routines.
            expect(
                (await runAsRole(customReaderRole, `SELECT * FROM ${SCHEMA}."spDelete${hardTable}"(p_id => '${hardId}'::uuid)`)).code
            ).toBe('42501');
        } finally {
            await client.query(`DROP FUNCTION IF EXISTS ${SCHEMA}."spDelete${softTable}"(UUID)`).catch(() => undefined);
            await client.query(`DROP FUNCTION IF EXISTS ${SCHEMA}."spDelete${hardTable}"(UUID)`).catch(() => undefined);
            await client.query(`DROP TABLE IF EXISTS ${SCHEMA}."${softTable}" CASCADE`).catch(() => undefined);
            await client.query(`DROP TABLE IF EXISTS ${SCHEMA}."${hardTable}" CASCADE`).catch(() => undefined);
            await client.query(`DROP OWNED BY "${customWriterRole}", "${customReaderRole}"`).catch(() => undefined);
            await client.query(`DROP ROLE IF EXISTS "${customWriterRole}"`).catch(() => undefined);
            await client.query(`DROP ROLE IF EXISTS "${customReaderRole}"`).catch(() => undefined);
        }
    });

    it('preserves exact ACLs, owners, and owner-safe matview refresh across DO $vw_regen$ 42P16 CASCADE and refuses non-inheriting members before DROP', async () => {
        const aclSchema = '_mj_vw_regen_acl_test';
        const pctSchema = '_mj_pct%s_test';
        const migRole = '_mj_vwr_mig';
        const ownerRole = '_mj_vwr_owner';
        const noInheritRole = '_mj_vwr_noinherit';
        const readerRole = '_mj_vwr_reader';
        const defPrivRole = '_mj_vwr_defpriv';
        const provider = new PostgreSQLCodeGenProvider();

        interface CatalogAclSnapshot {
            owner: string;
            acl: string[];
        }

        const readRelationSnapshot = async (schemaName: string, relName: string): Promise<CatalogAclSnapshot & { oid: string; relispopulated: boolean }> => {
            const meta = await client.query<{ oid: string; owner: string; relispopulated: boolean }>(
                `SELECT c.oid::text AS oid, pg_catalog.pg_get_userbyid(c.relowner) AS owner, c.relispopulated
                 FROM pg_catalog.pg_class c
                 JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1 AND c.relname = $2`,
                [schemaName, relName]
            );
            const acl = await client.query<{ entry: string }>(
                `SELECT (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(g.grantee) END)
                        || ':' || g.privilege_type || ':' || g.is_grantable::text AS entry
                 FROM pg_catalog.pg_class c
                 JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
                 WHERE n.nspname = $1 AND c.relname = $2 AND g.grantee <> c.relowner
                 ORDER BY 1`,
                [schemaName, relName]
            );
            return {
                oid: meta.rows[0]?.oid ?? '',
                owner: meta.rows[0]?.owner ?? '',
                relispopulated: Boolean(meta.rows[0]?.relispopulated),
                acl: acl.rows.map((r) => r.entry),
            };
        };

        const readRoutineSnapshot = async (schemaName: string, procName: string): Promise<CatalogAclSnapshot> => {
            const meta = await client.query<{ owner: string }>(
                `SELECT pg_catalog.pg_get_userbyid(p.proowner) AS owner
                 FROM pg_catalog.pg_proc p
                 JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = $1 AND p.proname = $2`,
                [schemaName, procName]
            );
            const acl = await client.query<{ entry: string }>(
                `SELECT (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(g.grantee) END)
                        || ':' || g.privilege_type || ':' || g.is_grantable::text AS entry
                 FROM pg_catalog.pg_proc p
                 JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                 CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) g
                 WHERE n.nspname = $1 AND p.proname = $2 AND g.grantee <> p.proowner
                 ORDER BY 1`,
                [schemaName, procName]
            );
            return {
                owner: meta.rows[0]?.owner ?? '',
                acl: acl.rows.map((r) => r.entry),
            };
        };

        const makeWidgetEntity = (schemaName: string, viewName: string): EntityInfo =>
            new EntityInfo({
                ID: '90000020-0000-4000-8000-000000000001',
                Name: 'RegenWidgets',
                SchemaName: schemaName,
                BaseTable: 'Widget',
                BaseTableCodeName: 'Widget',
                BaseView: viewName,
                BaseViewGenerated: true,
                DeleteType: 'Hard',
                EntityFields: [
                    { ID: 'rw1', Name: 'ID', Type: 'uniqueidentifier', Length: 16, IsPrimaryKey: true, AllowsNull: false, IsVirtual: false, AllowUpdateAPI: false, AutoIncrement: false, Sequence: 1 },
                    { ID: 'rw2', Name: 'Name', Type: 'nvarchar', Length: 100, IsPrimaryKey: false, AllowsNull: false, IsVirtual: false, AllowUpdateAPI: true, AutoIncrement: false, Sequence: 2 },
                ],
            });

        const buildRegenSQL = (schemaName: string, viewName: string): string =>
            provider.generateBaseView({
                entity: makeWidgetEntity(schemaName, viewName),
                relatedFieldsSelect: '',
                relatedFieldsJoins: '',
                parentFieldsSelect: '',
                parentJoins: '',
                rootFieldsSelect: '',
                rootJoins: '',
            });

        const runAsRole = async (roleName: string, sql: string): Promise<string | null> => {
            await client.query('BEGIN');
            try {
                await client.query(`SET LOCAL ROLE "${roleName}"`);
                await client.query(sql);
                await client.query('COMMIT');
                return null;
            } catch (err) {
                await client.query('ROLLBACK');
                return err instanceof Error ? err.message : String(err);
            }
        };

        try {
            await client.query(`DROP SCHEMA IF EXISTS "${aclSchema}" CASCADE`);
            await client.query(`DROP SCHEMA IF EXISTS "${pctSchema}" CASCADE`);
            for (const role of [migRole, ownerRole, noInheritRole, readerRole, defPrivRole]) {
                await client.query(`
                    DO $$
                    BEGIN
                        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
                            CREATE ROLE "${role}" NOLOGIN ${role === noInheritRole ? 'NOINHERIT ' : ''}NOSUPERUSER NOBYPASSRLS;
                        END IF;
                    END $$;
                `);
            }
            // migRole inherits ownerRole (USAGE + SET); noInheritRole is a MEMBER without USAGE (NOINHERIT).
            await client.query(`GRANT "${ownerRole}" TO "${migRole}"`);
            await client.query(`GRANT "${ownerRole}" TO "${noInheritRole}"`);

            await client.query(`CREATE SCHEMA "${aclSchema}" AUTHORIZATION "${ownerRole}"`);
            await client.query(`GRANT ALL ON SCHEMA "${aclSchema}" TO "${migRole}", "${noInheritRole}"`);
            await client.query(`GRANT USAGE ON SCHEMA "${aclSchema}" TO "${readerRole}", "${defPrivRole}"`);

            await client.query(`
                CREATE TABLE "${aclSchema}"."Widget" (
                    "ID" UUID PRIMARY KEY,
                    "Name" TEXT NOT NULL
                );
                ALTER TABLE "${aclSchema}"."Widget" OWNER TO "${ownerRole}";
                INSERT INTO "${aclSchema}"."Widget" ("ID", "Name")
                VALUES ('90000021-0000-4000-8000-000000000001', 'Alpha');
            `);

            // Create initial target view with an extra literal column so generateBaseView hits 42P16.
            await client.query(`
                CREATE VIEW "${aclSchema}"."vwWidgets" AS
                SELECT w."ID", w."Name", 'legacy'::text AS "OldCol" FROM "${aclSchema}"."Widget" AS w;
                ALTER VIEW "${aclSchema}"."vwWidgets" OWNER TO "${ownerRole}";
            `);

            // Create default-ACL (proacl IS NULL) routine BEFORE enabling default privileges.
            await client.query(`
                CREATE FUNCTION "${aclSchema}"."fnDefaultAcl"()
                RETURNS SETOF "${aclSchema}"."vwWidgets"
                LANGUAGE sql AS $$ SELECT * FROM "${aclSchema}"."vwWidgets"; $$;
                ALTER FUNCTION "${aclSchema}"."fnDefaultAcl"() OWNER TO "${ownerRole}";
            `);

            // Enable ALTER DEFAULT PRIVILEGES for migRole (mimicking MJ schema defaults).
            await client.query(`
                ALTER DEFAULT PRIVILEGES FOR ROLE "${migRole}" IN SCHEMA "${aclSchema}"
                    GRANT SELECT ON TABLES TO "${defPrivRole}";
                ALTER DEFAULT PRIVILEGES FOR ROLE "${migRole}" IN SCHEMA "${aclSchema}"
                    GRANT EXECUTE ON FUNCTIONS TO "${defPrivRole}";
            `);

            // Dependent view with WITH GRANT OPTION and no defPrivRole access.
            await client.query(`
                CREATE VIEW "${aclSchema}"."vwWidgetChild" AS
                SELECT "ID", "Name" FROM "${aclSchema}"."vwWidgets";
                ALTER VIEW "${aclSchema}"."vwWidgetChild" OWNER TO "${ownerRole}";
                COMMENT ON VIEW "${aclSchema}"."vwWidgetChild" IS 'The child''s';
                REVOKE ALL ON TABLE "${aclSchema}"."vwWidgets" FROM PUBLIC, "${defPrivRole}";
                GRANT SELECT ON TABLE "${aclSchema}"."vwWidgets" TO "${readerRole}" WITH GRANT OPTION;
                COMMENT ON VIEW "${aclSchema}"."vwWidgets" IS 'The target''s';
                REVOKE ALL ON TABLE "${aclSchema}"."vwWidgetChild" FROM PUBLIC, "${defPrivRole}";
                GRANT SELECT ON TABLE "${aclSchema}"."vwWidgetChild" TO "${readerRole}" WITH GRANT OPTION;
            `);

            // Populated matview owned by ownerRole recording current_user at population time.
            await client.query(`
                CREATE MATERIALIZED VIEW "${aclSchema}"."mvWidgetSnap" AS
                SELECT "ID", current_user::text AS "BuiltAs" FROM "${aclSchema}"."vwWidgets" WITH NO DATA;
                ALTER MATERIALIZED VIEW "${aclSchema}"."mvWidgetSnap" OWNER TO "${ownerRole}";
                REFRESH MATERIALIZED VIEW "${aclSchema}"."mvWidgetSnap";
                REVOKE ALL ON TABLE "${aclSchema}"."mvWidgetSnap" FROM PUBLIC, "${defPrivRole}";
                GRANT SELECT ON TABLE "${aclSchema}"."mvWidgetSnap" TO "${readerRole}";
            `);

            // Restricted function with a DEFAULT parameter (tests pg_get_function_identity_arguments vs pg_get_function_arguments).
            await client.query(`
                CREATE FUNCTION "${aclSchema}"."fnRestricted"(p_id UUID DEFAULT NULL)
                RETURNS SETOF "${aclSchema}"."vwWidgets"
                LANGUAGE sql AS $$ SELECT * FROM "${aclSchema}"."vwWidgets" WHERE p_id IS NULL OR "ID" = p_id; $$;
                ALTER FUNCTION "${aclSchema}"."fnRestricted"(UUID) OWNER TO "${ownerRole}";
                REVOKE ALL ON FUNCTION "${aclSchema}"."fnRestricted"(UUID) FROM PUBLIC, "${defPrivRole}";
                GRANT EXECUTE ON FUNCTION "${aclSchema}"."fnRestricted"(UUID) TO "${readerRole}" WITH GRANT OPTION;
            `);

            // Dependent SQL-standard procedure (prokind = 'p', OUT parameter) tracked via pg_depend.
            await client.query(`
                CREATE PROCEDURE "${aclSchema}"."prWidgetProc"(IN p_id UUID, OUT p_cnt INT)
                LANGUAGE sql
                BEGIN ATOMIC
                    SELECT COUNT(*)::int FROM "${aclSchema}"."vwWidgets" WHERE "ID" = p_id;
                END;
                ALTER PROCEDURE "${aclSchema}"."prWidgetProc"(UUID, INT) OWNER TO "${ownerRole}";
                REVOKE ALL ON PROCEDURE "${aclSchema}"."prWidgetProc"(UUID, INT) FROM PUBLIC, "${defPrivRole}";
                GRANT EXECUTE ON PROCEDURE "${aclSchema}"."prWidgetProc"(UUID, INT) TO "${readerRole}";
            `);

            const regenSQL = buildRegenSQL(aclSchema, 'vwWidgets');

            // 1. Non-inheriting member (MEMBER without USAGE) owns target view, while dependents are owned by ownerRole:
            //    must refuse BEFORE DROP CASCADE and leave every OID, owner, and ACL intact.
            await client.query(`ALTER VIEW "${aclSchema}"."vwWidgets" OWNER TO "${noInheritRole}"`);
            const oidBeforeRefusal = (await readRelationSnapshot(aclSchema, 'vwWidgets')).oid;
            const refusalErr = await runAsRole(noInheritRole, regenSQL);
            expect(refusalErr).toMatch(/refusing 42P16 CASCADE/i);
            expect(refusalErr).toContain('vwWidgetChild');
            expect(refusalErr).toContain('fnRestricted');
            expect(refusalErr).toContain('prWidgetProc');
            expect((await readRelationSnapshot(aclSchema, 'vwWidgets')).oid).toBe(oidBeforeRefusal);

            // Restore target view owner to ownerRole for the full inheriting-member 42P16 pass.
            await client.query(`ALTER VIEW "${aclSchema}"."vwWidgets" OWNER TO "${ownerRole}"`);
            const beforeTarget = await readRelationSnapshot(aclSchema, 'vwWidgets');
            const beforeChild = await readRelationSnapshot(aclSchema, 'vwWidgetChild');
            const beforeMatview = await readRelationSnapshot(aclSchema, 'mvWidgetSnap');
            const beforeRestricted = await readRoutineSnapshot(aclSchema, 'fnRestricted');
            const beforeDefaultAcl = await readRoutineSnapshot(aclSchema, 'fnDefaultAcl');
            const beforeProc = await readRoutineSnapshot(aclSchema, 'prWidgetProc');

            expect(beforeDefaultAcl.acl).toEqual(['PUBLIC:EXECUTE:false']);
            expect(beforeChild.acl).toEqual([`${readerRole}:SELECT:true`]);
            expect(beforeRestricted.acl).toEqual([`${readerRole}:EXECUTE:true`]);
            expect(beforeProc.acl).toEqual([`${readerRole}:EXECUTE:false`]);

            // 2. Inheriting member runs DO $vw_regen$: triggers 42P16 CASCADE and restores exact ACLs & owners.
            const migErr = await runAsRole(migRole, regenSQL);
            expect(migErr).toBeNull();

            const afterTarget = await readRelationSnapshot(aclSchema, 'vwWidgets');
            const afterChild = await readRelationSnapshot(aclSchema, 'vwWidgetChild');
            const afterMatview = await readRelationSnapshot(aclSchema, 'mvWidgetSnap');
            const afterRestricted = await readRoutineSnapshot(aclSchema, 'fnRestricted');
            const afterDefaultAcl = await readRoutineSnapshot(aclSchema, 'fnDefaultAcl');
            const afterProc = await readRoutineSnapshot(aclSchema, 'prWidgetProc');

            // Confirm 42P16 drop-and-recreate path actually executed.
            expect(afterTarget.oid).not.toBe(beforeTarget.oid);
            expect(afterTarget.owner).toBe(ownerRole);
            expect(beforeTarget.acl).toEqual([`${readerRole}:SELECT:true`]);
            expect(afterTarget.acl).toEqual(beforeTarget.acl);
            const comments = await client.query<{ c: string }>(
                `SELECT obj_description(to_regclass(x), 'pg_class') AS c FROM unnest(ARRAY['"${aclSchema}"."vwWidgets"', '"${aclSchema}"."vwWidgetChild"']) WITH ORDINALITY AS t(x, i) ORDER BY i`
            );
            expect(comments.rows.map((r) => r.c)).toEqual(["The target's", "The child's"]);

            expect(afterChild.owner).toBe(beforeChild.owner);
            expect(afterChild.acl).toEqual(beforeChild.acl);

            expect(afterMatview.owner).toBe(beforeMatview.owner);
            expect(afterMatview.acl).toEqual(beforeMatview.acl);
            expect(afterMatview.relispopulated).toBe(true);
            const mvRow = await client.query<{ BuiltAs: string }>(`SELECT "BuiltAs" FROM "${aclSchema}"."mvWidgetSnap"`);
            expect(mvRow.rows[0]?.BuiltAs).toBe(ownerRole);

            expect(afterRestricted.owner).toBe(beforeRestricted.owner);
            expect(afterRestricted.acl).toEqual(beforeRestricted.acl);

            expect(afterDefaultAcl.owner).toBe(beforeDefaultAcl.owner);
            expect(afterDefaultAcl.acl).toEqual(beforeDefaultAcl.acl);

            expect(afterProc.owner).toBe(beforeProc.owner);
            expect(afterProc.acl).toEqual(beforeProc.acl);

            // 3. Schema and view names containing '%' compile and execute cleanly through 42P16.
            await client.query(`CREATE SCHEMA "${pctSchema}"`);
            await client.query(`CREATE TABLE "${pctSchema}"."Widget" ("ID" UUID PRIMARY KEY, "Name" TEXT NOT NULL)`);
            await client.query(`CREATE VIEW "${pctSchema}"."vwWidget%1" AS SELECT w."ID", w."Name", 'x'::text AS "OldCol" FROM "${pctSchema}"."Widget" AS w`);
            const pctSQL = buildRegenSQL(pctSchema, 'vwWidget%1');
            await expect(client.query(pctSQL)).resolves.toBeDefined();
        } finally {
            await client.query(`DROP SCHEMA IF EXISTS "${aclSchema}" CASCADE`).catch(() => undefined);
            await client.query(`DROP SCHEMA IF EXISTS "${pctSchema}" CASCADE`).catch(() => undefined);
            await client.query(`
                ALTER DEFAULT PRIVILEGES FOR ROLE "${migRole}" IN SCHEMA public
                    REVOKE ALL ON TABLES FROM "${defPrivRole}"
            `).catch(() => undefined);
            for (const role of [noInheritRole, migRole, ownerRole, readerRole, defPrivRole]) {
                await client.query(`DROP OWNED BY "${role}"`).catch(() => undefined);
                await client.query(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined);
            }
        }
    });

    describe('policy digests and the session search_path', () => {
        const selfRefKey = `${SCHEMA}.selfrefitem`;

        async function applySelfRefPolicies(): Promise<void> {
            const plan = GenerateEntityRLSEnforcementPlan(
                new PostgreSQLRLSEnforcementDriver(),
                selfRefEntity,
                selfRefEntity.Permissions,
                new Map([[SELFREF_FILTER_ID, selfRefFilter]]),
                BuildRLSFilterCatalogFromMetadata([testEntity, selfRefEntity]),
                { Mode: 'off', EntityOverrides: { [selfRefEntity.Name]: 'on' } },
                undefined,
                [testEntity, selfRefEntity]
            );
            await client.query(plan.EnforcementDDL);
        }

        async function readSelfRefViolations(): Promise<readonly string[]> {
            const state = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
                async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => (await client.query(sql)).rows as T[]
            );
            return (state.IntegrityViolationsByTable?.get(selfRefKey) ?? []).filter((v) => v.includes('digest'));
        }

        async function currentSearchPath(): Promise<string> {
            return (await client.query<{ search_path: string }>('SHOW search_path')).rows[0].search_path;
        }

        it('accepts policies that were stamped while the policy schema was in search_path', async () => {
            try {
                await client.query(`SET search_path TO ${SCHEMA}, public`);
                await applySelfRefPolicies();
                expect(await currentSearchPath()).toBe(`${SCHEMA}, public`);
                await client.query('RESET search_path');

                expect(await readSelfRefViolations()).toEqual([]);
            } finally {
                await client.query('RESET search_path');
                await applySelfRefPolicies();
            }
        });

        it('accepts policies that are read while the policy schema is in search_path, and keeps that search_path', async () => {
            try {
                await client.query('BEGIN');
                await client.query(`SET LOCAL search_path TO ${SCHEMA}, public`);

                expect(await readSelfRefViolations()).toEqual([]);
                expect(await currentSearchPath()).toBe(`${SCHEMA}, public`);
            } finally {
                await client.query('ROLLBACK');
            }
        });
    });

    it('matches exact "| PassThrough (" policy segments and literal "_Unfiltered" view suffixes during DO $vw_regen$ and ExecuteWithFallback', async () => {
        const markerSchema = '_mj_rls_marker_test';
        const provider = new PostgreSQLCodeGenProvider();

        const readRelopts = async (viewName: string): Promise<string[]> => {
            const res = await client.query<{ reloptions: string[] | null }>(
                `SELECT c.reloptions
                 FROM pg_catalog.pg_class c
                 JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1 AND c.relname = $2`,
                [markerSchema, viewName]
            );
            return res.rows[0]?.reloptions ?? [];
        };

        const makeMarkerEntity = (tableName: string, viewName: string): EntityInfo =>
            new EntityInfo({
                ID: '90000030-0000-4000-8000-000000000001',
                Name: tableName,
                SchemaName: markerSchema,
                BaseTable: tableName,
                BaseTableCodeName: tableName,
                BaseView: viewName,
                BaseViewGenerated: true,
                DeleteType: 'Hard',
                EntityFields: [
                    { ID: 'm1', Name: 'ID', Type: 'uniqueidentifier', Length: 16, IsPrimaryKey: true, AllowsNull: false, IsVirtual: false, AllowUpdateAPI: false, AutoIncrement: false, Sequence: 1 },
                    { ID: 'm2', Name: 'Title', Type: 'nvarchar', Length: 100, IsPrimaryKey: false, AllowsNull: false, IsVirtual: false, AllowUpdateAPI: true, AutoIncrement: false, Sequence: 2 },
                ],
            });

        try {
            await client.query(`DROP SCHEMA IF EXISTS "${markerSchema}" CASCADE`);
            await client.query(`CREATE SCHEMA "${markerSchema}"`);

            // Table 1: SELECT policy with "PassThrough" inside the Filtered segment
            await client.query(`
                CREATE TABLE "${markerSchema}"."FilteredNote" ("ID" UUID PRIMARY KEY, "Title" TEXT NOT NULL);
                ALTER TABLE "${markerSchema}"."FilteredNote" ENABLE ROW LEVEL SECURITY;
                CREATE POLICY "pol_rls_filterednote_select" ON "${markerSchema}"."FilteredNote" FOR SELECT USING (false);
                COMMENT ON POLICY "pol_rls_filterednote_select" ON "${markerSchema}"."FilteredNote"
                    IS '${RLS_RULE_HASH_MARKER_PREFIX} abc | ${RLS_EXPR_MD5_MARKER_PREFIX} def | Filtered=[e0: UI: PassThrough Access]';
                -- Target view with extra column to exercise 42P16
                CREATE VIEW "${markerSchema}"."vwFilteredNotes" AS
                    SELECT f."ID", f."Title", 'old'::text AS "OldCol" FROM "${markerSchema}"."FilteredNote" AS f;
                -- Dependent view without leading underscore
                CREATE VIEW "${markerSchema}"."vwFilteredNotesAlphaunfiltered" AS
                    SELECT "ID", "Title" FROM "${markerSchema}"."vwFilteredNotes";
                -- Literal "_Unfiltered" dependent view
                CREATE VIEW "${markerSchema}"."vwFilteredNotes_Unfiltered" AS
                    SELECT "ID", "Title" FROM "${markerSchema}"."vwFilteredNotes";
            `);

            // Table 2: "| PassThrough (Read)" SELECT policy
            await client.query(`
                CREATE TABLE "${markerSchema}"."PassThroughNote" ("ID" UUID PRIMARY KEY, "Title" TEXT NOT NULL);
                ALTER TABLE "${markerSchema}"."PassThroughNote" ENABLE ROW LEVEL SECURITY;
                CREATE POLICY "pol_rls_passthroughnote_select" ON "${markerSchema}"."PassThroughNote" FOR SELECT USING (true);
                COMMENT ON POLICY "pol_rls_passthroughnote_select" ON "${markerSchema}"."PassThroughNote"
                    IS '${RLS_RULE_HASH_MARKER_PREFIX} abc | ${RLS_EXPR_MD5_MARKER_PREFIX} def | PassThrough (Read)';
                CREATE VIEW "${markerSchema}"."vwPassThroughNotes" AS
                    SELECT p."ID", p."Title" FROM "${markerSchema}"."PassThroughNote" AS p;
            `);

            // 1. DO $vw_regen$ 42P16 path on FilteredNote: sets reloptions on target + Alphaunfiltered, skips _Unfiltered
            const filteredSQL = provider.generateBaseView({
                entity: makeMarkerEntity('FilteredNote', 'vwFilteredNotes'),
                relatedFieldsSelect: '', relatedFieldsJoins: '', parentFieldsSelect: '', parentJoins: '', rootFieldsSelect: '', rootJoins: '',
            });
            await client.query(filteredSQL);
            expect(await readRelopts('vwFilteredNotes')).toEqual(
                expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
            );
            expect(await readRelopts('vwFilteredNotesAlphaunfiltered')).toEqual(
                expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
            );
            expect(await readRelopts('vwFilteredNotes_Unfiltered')).toEqual([]);

            // 2. ExecuteWithFallback on FilteredNote after stripping reloptions: re-asserts because comment is NOT "| PassThrough ("
            await client.query(`ALTER VIEW "${markerSchema}"."vwFilteredNotes" RESET (security_invoker, security_barrier)`);
            await ExecuteWithFallback({
                Client: client,
                schema: markerSchema,
                ViewName: 'vwFilteredNotes',
                CreateOrReplaceSQL: `CREATE OR REPLACE VIEW "${markerSchema}"."vwFilteredNotes" AS SELECT f."ID", f."Title" FROM "${markerSchema}"."FilteredNote" AS f`,
                BaseTableQualified: `"${markerSchema}"."FilteredNote"`,
            });
            expect(await readRelopts('vwFilteredNotes')).toEqual(
                expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
            );

            // 3. DO $vw_regen$ and ExecuteWithFallback on PassThroughNote: leave reloptions empty because comment IS "| PassThrough ("
            const passThroughSQL = provider.generateBaseView({
                entity: makeMarkerEntity('PassThroughNote', 'vwPassThroughNotes'),
                relatedFieldsSelect: '', relatedFieldsJoins: '', parentFieldsSelect: '', parentJoins: '', rootFieldsSelect: '', rootJoins: '',
            });
            await client.query(passThroughSQL);
            expect(await readRelopts('vwPassThroughNotes')).toEqual([]);

            await ExecuteWithFallback({
                Client: client,
                schema: markerSchema,
                ViewName: 'vwPassThroughNotes',
                CreateOrReplaceSQL: `CREATE OR REPLACE VIEW "${markerSchema}"."vwPassThroughNotes" AS SELECT p."ID", p."Title" FROM "${markerSchema}"."PassThroughNote" AS p`,
                BaseTableQualified: `"${markerSchema}"."PassThroughNote"`,
            });
            expect(await readRelopts('vwPassThroughNotes')).toEqual([]);
        } finally {
            await client.query(`DROP SCHEMA IF EXISTS "${markerSchema}" CASCADE`).catch(() => undefined);
        }
    });
});
