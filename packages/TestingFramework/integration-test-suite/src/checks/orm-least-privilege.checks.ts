/**
 * ORM saves under a least-privilege SQL Server login (IT232, server transport, mutating).
 *
 * MJ grants its data roles SELECT on views and EXECUTE on procs, never anything on base tables, and
 * production APIs connect with a login in one of those roles rather than as db_owner. Every other
 * integration bundle connects as the admin login, so a provider statement that reads a base table
 * passes everywhere in CI and fails in production with "SELECT permission was denied". The
 * concurrency check's locked read did exactly that: every checked update from the browser failed.
 *
 * Setup creates a throwaway login in `cdp_UI` (the role a browser-facing API uses) and a provider on
 * it. The checks save through that provider. SQL Server only: PostgreSQL installs grant the API role
 * SELECT on all tables, so the base-table read is legal there.
 */
import { randomBytes } from 'node:crypto';
import sql from 'mssql';
import { EntitySaveOptions } from '@memberjunction/core';
import type { UserInfo } from '@memberjunction/core';
import { MJUserSettingEntity } from '@memberjunction/core-entities';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { MUTATION_TIER_OFF_REASON, MutationTierOn } from './fixture-gates';

const BUNDLE = 'orm-least-privilege';
const ENTITY = 'MJ: User Settings';
/** The role a browser-facing MJAPI login belongs to; created by MJ's baseline migration. */
const API_ROLE = 'cdp_UI';
const NOT_SQL_SERVER_REASON = 'the provider is not SQL Server; PostgreSQL grants the API role SELECT on base tables';

interface LeastPrivilegeFixture {
    /** Cleans up: cdp_UI has no EXECUTE on spDeleteUserSetting, so the test login cannot delete its row. */
    Admin: SQLServerDataProvider;
    AdminPool: sql.ConnectionPool;
    LoginName: string;
    Pool: sql.ConnectionPool;
    Provider: SQLServerDataProvider;
    User: UserInfo;
    RecordID?: string;
}

let fixture: LeastPrivilegeFixture | undefined;
/** Set by Setup when the fixture was deliberately not created; every check then skips with it. */
let skipReason: string | undefined;

function fx(): LeastPrivilegeFixture {
    if (skipReason) {
        SkipCheck(skipReason);
    }
    Assert(fixture != null, `${BUNDLE} fixture missing (bundle Setup did not run)`);
    return fixture!;
}

async function createLeastPrivilegeLogin(adminPool: sql.ConnectionPool, loginName: string, password: string): Promise<void> {
    await adminPool.request().query(`CREATE LOGIN [${loginName}] WITH PASSWORD = N'${password}', CHECK_POLICY = OFF`);
    await adminPool.request().query(`CREATE USER [${loginName}] FOR LOGIN [${loginName}]`);
    await adminPool.request().query(`ALTER ROLE [${API_ROLE}] ADD MEMBER [${loginName}]`);
}

async function dropLeastPrivilegeLogin(adminPool: sql.ConnectionPool, loginName: string): Promise<void> {
    await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${loginName}') DROP USER [${loginName}]`);
    await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${loginName}') DROP LOGIN [${loginName}]`);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext) => {
        if (!MutationTierOn(ctx)) {
            skipReason = MUTATION_TIER_OFF_REASON;
            return;
        }
        if (!(ctx.Provider instanceof SQLServerDataProvider)) {
            skipReason = NOT_SQL_SERVER_REASON;
            return;
        }
        const admin = ctx.Provider;
        const adminPool = admin.ConfigData.ConnectionPool;
        const schema = admin.ConfigData.MJCoreSchemaName || '__mj';
        const loginName = `mj_it232_api_${randomBytes(4).toString('hex')}`;
        // Hex plus fixed classes: meets any password policy and needs no SQL escaping.
        const password = `It232#${randomBytes(8).toString('hex')}!`;
        await createLeastPrivilegeLogin(adminPool, loginName, password);
        try {
            const adminConfig = (adminPool as sql.ConnectionPool & { config: sql.config }).config;
            const pool = await new sql.ConnectionPool({ ...adminConfig, user: loginName, password }).connect();
            const provider = new SQLServerDataProvider();
            await provider.Config(new SQLServerProviderConfigData(pool, schema, 0, undefined, undefined, false), admin);
            fixture = { Admin: admin, AdminPool: adminPool, LoginName: loginName, Pool: pool, Provider: provider, User: ctx.User };
        } catch (e) {
            await dropLeastPrivilegeLogin(adminPool, loginName);
            throw e;
        }
    },
    Teardown: async () => {
        const f = fixture;
        fixture = undefined;
        skipReason = undefined;
        if (!f) {
            return;
        }
        try {
            if (f.RecordID) {
                const row = await f.Admin.GetEntityObject<MJUserSettingEntity>(ENTITY, f.User);
                if ((await row.Load(f.RecordID)) && !(await row.Delete())) {
                    console.warn(`${BUNDLE} teardown: delete of ${ENTITY} ${f.RecordID} failed: ${row.LatestResult?.CompleteMessage ?? ''}`);
                }
            }
        } finally {
            await f.Pool.close().catch(() => undefined);
            await dropLeastPrivilegeLogin(f.AdminPool, f.LoginName).catch(() => undefined);
        }
    }
});

/** Creates the row the update checks edit, through the least-privilege provider. */
async function checkLp1CreateSucceeds(): Promise<void> {
    const f = fx();
    const row = await f.Provider.GetEntityObject<MJUserSettingEntity>(ENTITY, f.User);
    row.NewRecord();
    row.UserID = f.User.ID;
    row.Setting = `it232-${Date.now()}`;
    row.Value = 'v0';
    Assert(await row.Save(), `LP1: create under ${API_ROLE} failed: ${row.LatestResult?.CompleteMessage ?? ''}`);
    f.RecordID = row.ID;
}

/** The regression: the concurrency check's locked read must use an object the API role can read. */
async function checkLp2EnforcedUpdateSucceeds(): Promise<void> {
    const f = fx();
    Assert(f.RecordID != null, 'LP2: LP1 did not create the row');
    const row = await f.Provider.GetEntityObject<MJUserSettingEntity>(ENTITY, f.User);
    Assert(await row.Load(f.RecordID!), `LP2: load of ${f.RecordID} failed`);
    row.Value = 'v1';
    const options = new EntitySaveOptions();
    options.ConcurrencyCheck = 'enforce';
    const saved = await row.Save(options);
    Assert(saved, `LP2: enforced update under ${API_ROLE} failed: ${row.LatestResult?.CompleteMessage ?? ''}`);
    const reread = await f.Provider.GetEntityObject<MJUserSettingEntity>(ENTITY, f.User);
    Assert(await reread.Load(f.RecordID!), `LP2: reload of ${f.RecordID} failed`);
    AssertEqual(reread.Value, 'v1', 'LP2: the stored value after the enforced update');
}

export const OrmLeastPrivilegeChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.LP1`,
        Name: `LP1: a login in ${API_ROLE} (views and procs only) can create a record through the ORM`,
        RequiresMutation: true,
        Fn: async () => checkLp1CreateSucceeds()
    },
    {
        Id: `${BUNDLE}.LP2`,
        Name: `LP2: a login in ${API_ROLE} can save an update with ConcurrencyCheck 'enforce' (the locked read never touches a base table)`,
        RequiresMutation: true,
        Fn: async () => checkLp2EnforcedUpdateSucceeds()
    }
];

for (const check of OrmLeastPrivilegeChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
