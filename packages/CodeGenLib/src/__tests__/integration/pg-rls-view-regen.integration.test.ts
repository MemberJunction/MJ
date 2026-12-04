/**
 * PostgreSQL RLS view regeneration & live catalog integrity integration tests.
 *
 * Verifies against a live PostgreSQL instance (gated by `MJ_TEST_PG_URL`):
 * 1. Regenerating a base view AFTER enabling Native PostgreSQL RLS — via BOTH
 *    `PostgreSQLCodeGenProvider.generateBaseView` (`DO $vw_regen$`) AND `ExecuteWithFallback`
 *    (happy-path `CREATE OR REPLACE VIEW` and 42P16 `DROP CASCADE` fallback) — preserves
 *    `security_invoker = true, security_barrier = true` on the base view (and dependent views),
 *    so an unstamped non-bypass reader still sees 0 rows even though the view is owned by an
 *    admin/superuser login.
 * 2. Out-of-band tampering (`ALTER VIEW ... RESET (security_invoker)`, `DISABLE ROW LEVEL SECURITY`,
 *    `NO FORCE ROW LEVEL SECURITY`, `ALTER POLICY ... USING (true)`, `DROP POLICY`) is detected by
 *    `PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner` as live integrity drift,
 *    and `ReconcileRLSEnforcement` refuses to skip on matching rule-hash and restores full protection.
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
const describeIfPG = PG_URL ? describe : describe.skip;

const SCHEMA = '_mj_rls_view_regen_test';
const READER_ROLE = '_mj_rls_view_regen_reader';
const ENTITY_ID = '90000001-0000-4000-8000-000000000001';
const ROLE_UI_ID = '90000002-0000-4000-8000-000000000002';
const FILTER_ID = '90000003-0000-4000-8000-000000000003';
const USER_A_ID = '90000004-0000-4000-8000-000000000004';
const ROW_A_ID = '90000005-0000-4000-8000-000000000005';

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
    let ownFilter: RowLevelSecurityFilterInfo;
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
            CREATE VIEW ${SCHEMA}."vwSecretNotes" AS
            SELECT s."ID", s."UserID", s."Body" FROM ${SCHEMA}."SecretNote" AS s
        `);
        await client.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${READER_ROLE}`);
        await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${READER_ROLE}`);

        ownFilter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Own Secret Notes',
            FilterText: `"UserID" = '{{UserID}}'`,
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

        mockProvider = {
            PlatformKey: 'postgresql',
            Entities: [testEntity],
            RowLevelSecurityFilters: [ownFilter],
        } as unknown as IMetadataProvider;

        // Enable Native RLS via the real driver
        const driver = new PostgreSQLRLSEnforcementDriver();
        const catalog = BuildRLSFilterCatalogFromMetadata([testEntity]);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            testEntity,
            testEntity.Permissions,
            new Map([[FILTER_ID, ownFilter]]),
            catalog,
            { Mode: 'off', EntityOverrides: { [testEntity.Name]: 'on' } },
            undefined,
            [testEntity]
        );
        expect(plan.Enabled).toBe(true);
        expect(plan.EffectiveLayer).toBe('Native');
        await client.query(plan.EnforcementDDL);
    }, 30_000);

    afterAll(async () => {
        if (client) {
            await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
            await client.query(`DROP ROLE IF EXISTS ${READER_ROLE}`);
            await client.end();
        }
    });

    async function countRowsAsNonBypassReader(stampedUserId: string | null): Promise<number> {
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
            const res = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM ${SCHEMA}."vwSecretNotes"`);
            return Number(res.rows[0]?.cnt ?? 0);
        } finally {
            await client.query('ROLLBACK');
        }
    }

    async function readViewReloptions(): Promise<string[]> {
        const res = await client.query<{ reloptions: string[] | null }>(
            `SELECT c.reloptions
             FROM pg_catalog.pg_class c
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relname = 'vwSecretNotes'`,
            [SCHEMA]
        );
        return res.rows[0]?.reloptions ?? [];
    }

    it('preserves security_invoker/security_barrier and 0-row unstamped reads after generateBaseView (DO block) and ExecuteWithFallback (happy + 42P16)', async () => {
        // Baseline check before regen
        expect(await countRowsAsNonBypassReader(null)).toBe(0);
        expect(await countRowsAsNonBypassReader(USER_A_ID)).toBe(1);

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
        expect(await readViewReloptions()).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countRowsAsNonBypassReader(null)).toBe(0);
        expect(await countRowsAsNonBypassReader(USER_A_ID)).toBe(1);

        // 2. Live CodeGen ExecuteWithFallback happy path (plain CREATE OR REPLACE VIEW)
        await ExecuteWithFallback({
            Client: client,
            schema: SCHEMA,
            ViewName: 'vwSecretNotes',
            CreateOrReplaceSQL: generatedViewSQL,
            BaseTableQualified: `"${SCHEMA}"."SecretNote"`,
        });
        expect(await readViewReloptions()).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countRowsAsNonBypassReader(null)).toBe(0);
        expect(await countRowsAsNonBypassReader(USER_A_ID)).toBe(1);

        // 3. Live CodeGen ExecuteWithFallback 42P16 path (reordered columns force DROP CASCADE + recreate)
        const reorderedViewSQL = `CREATE OR REPLACE VIEW "${SCHEMA}"."vwSecretNotes" AS SELECT s."Body", s."ID", s."UserID" FROM "${SCHEMA}"."SecretNote" AS s`;
        await ExecuteWithFallback({
            Client: client,
            schema: SCHEMA,
            ViewName: 'vwSecretNotes',
            CreateOrReplaceSQL: reorderedViewSQL,
            BaseTableQualified: `"${SCHEMA}"."SecretNote"`,
        });
        expect(await readViewReloptions()).toEqual(
            expect.arrayContaining(['security_invoker=true', 'security_barrier=true'])
        );
        expect(await countRowsAsNonBypassReader(null)).toBe(0);
        expect(await countRowsAsNonBypassReader(USER_A_ID)).toBe(1);
    });

    it('detects stripped view options, DISABLE RLS, NO FORCE RLS, and ALTER POLICY tampering in live introspection and restores via ReconcileRLSEnforcement', async () => {
        const tableKey = `${SCHEMA}.secretnote`;
        const conn = makePgClientConn(client);
        const queryRunner = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
            const res = await client.query(sql);
            return (res.rows ?? []) as T[];
        };

        // Clean state: 0 violations; ReconcileRLSEnforcement skips unchanged
        const cleanState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        expect(cleanState.IntegrityViolationsByTable?.get(tableKey) ?? []).toEqual([]);

        // Tamper 1: strip security_invoker via raw ALTER VIEW RESET
        await client.query(`ALTER VIEW "${SCHEMA}"."vwSecretNotes" RESET (security_invoker, security_barrier)`);
        // Confirm tampering would leak rows through admin-owned view
        expect(await countRowsAsNonBypassReader(null)).toBe(1);

        const strippedState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        expect(
            (strippedState.IntegrityViolationsByTable?.get(tableKey) ?? []).some(v => v.includes('security_invoker=true'))
        ).toBe(true);

        // Reconcile must NOT skip even though policy comment hash still matches!
        const rec1 = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', entityOverrides: { [testEntity.Name]: 'on' }, classifyFilters: false },
            null,
            conn
        );
        expect(rec1.Success).toBe(true);
        expect(rec1.PoliciesApplied).toContain(testEntity.Name);
        expect(rec1.PoliciesSkippedUnchanged).not.toContain(testEntity.Name);
        expect(await countRowsAsNonBypassReader(null)).toBe(0);

        // Tamper 2: DISABLE RLS + NO FORCE RLS + ALTER POLICY ... USING (true) while leaving COMMENT ON POLICY intact
        await client.query(`ALTER TABLE "${SCHEMA}"."SecretNote" DISABLE ROW LEVEL SECURITY`);
        await client.query(`ALTER TABLE "${SCHEMA}"."SecretNote" NO FORCE ROW LEVEL SECURITY`);
        await client.query(`ALTER POLICY "pol_rls_secretnote_select" ON "${SCHEMA}"."SecretNote" USING (true)`);

        const tamperedState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner);
        const violations = tamperedState.IntegrityViolationsByTable?.get(tableKey) ?? [];
        expect(violations.some(v => v.includes('relrowsecurity = false'))).toBe(true);
        expect(violations.some(v => v.includes('relforcerowsecurity = false'))).toBe(true);
        expect(violations.some(v => v.includes('expression drifted from compiled digest'))).toBe(true);

        // Reconcile restores full protection
        const rec2 = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', entityOverrides: { [testEntity.Name]: 'on' }, classifyFilters: false },
            null,
            conn
        );
        expect(rec2.Success).toBe(true);
        expect(rec2.PoliciesApplied).toContain(testEntity.Name);
        expect(await countRowsAsNonBypassReader(null)).toBe(0);
        expect(await countRowsAsNonBypassReader(USER_A_ID)).toBe(1);
    });
});
