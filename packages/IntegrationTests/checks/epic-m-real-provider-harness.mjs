import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const MJ_UI_ROLE_ID = 'e0afccec-6a37-ef11-86d4-000d3a4e707e';
export const MJ_SYSTEM_USER_ID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';
export const MJ_SYSTEM_ROLE_ID = 'd372ee5d-e56d-472c-b2e7-3d26b81548c1';

export function resolveRealPlatformConfig(options = {}) {
    const platform = (options.platform ?? process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const cfg = options.config ?? {};
    const coreSchema = cfg.coreSchema ?? process.env.MJ_CORE_SCHEMA ?? '__mj';

    if (platform === 'postgresql') {
        const database =
            cfg.database ??
            process.env.PG_DATABASE ??
            ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_DATABASE : undefined);
        const host =
            cfg.host ??
            process.env.PG_HOST ??
            ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_HOST : '127.0.0.1');
        const port = Number(
            cfg.port ??
                process.env.PG_PORT ??
                ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_PORT : 5432),
        );
        const user =
            cfg.user ??
            process.env.PG_USERNAME ??
            ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_USERNAME : 'postgres');
        const password =
            cfg.password ??
            process.env.PG_PASSWORD ??
            ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_PASSWORD : '') ??
            '';
        const seedUser = cfg.seedUser ?? process.env.PG_SEED_USERNAME ?? user;
        const seedPassword = cfg.seedPassword ?? process.env.PG_SEED_PASSWORD ?? password;
        if (!database) {
            throw new Error(
                'PostgreSQL integration check requires PG_DATABASE (or DB_DATABASE when DB_PLATFORM=postgresql).',
            );
        }
        return { platform: 'postgresql', host, port, database, user, password, seedUser, seedPassword, coreSchema };
    }

    const database = cfg.database ?? process.env.SQLSERVER_DATABASE ?? process.env.DB_DATABASE;
    const host = cfg.host ?? process.env.SQLSERVER_HOST ?? process.env.DB_HOST ?? '127.0.0.1';
    const port = Number(cfg.port ?? process.env.SQLSERVER_PORT ?? process.env.DB_PORT ?? 1433);
    const user = cfg.user ?? process.env.SQLSERVER_USERNAME ?? process.env.DB_USERNAME ?? 'sa';
    const password = cfg.password ?? process.env.SQLSERVER_PASSWORD ?? process.env.DB_PASSWORD ?? '';
    const seedUser = cfg.seedUser ?? process.env.SQLSERVER_SEED_USERNAME ?? user;
    const seedPassword = cfg.seedPassword ?? process.env.SQLSERVER_SEED_PASSWORD ?? password;
    if (!database || !password) {
        throw new Error('SQL Server integration check requires DB_DATABASE and DB_PASSWORD.');
    }
    return { platform: 'sqlserver', host, port, database, user, password, seedUser, seedPassword, coreSchema };
}

/**
 * Opens a real `PostgreSQLDataProvider` or `SQLServerDataProvider` with `EnableRLSSessionStamping = true`
 * and verifies that the code-under-test connection has NO superuser/sysadmin privilege and NO `mj_rls_bypass`
 * membership so native database RLS policies execute for real.
 *
 * Seeding/cleanup queries run through `seedQuery(...)`, using an optional dedicated seed login or
 * system session context (`mj.user_id` / `mj.role_ids`) inside a scoped transaction.
 */
export async function openEpicMRealProviderHarness(options = {}) {
    const cfg = resolveRealPlatformConfig(options);
    require('../../MJServer/node_modules/reflect-metadata');
    process.env.LIVEKIT_URL ??= 'wss://livekit.integration.test';
    process.env.LIVEKIT_API_KEY ??= 'lk_dev_key_12345';
    process.env.LIVEKIT_API_SECRET ??= 'lk_dev_secret_67890_abcdefghijklmnopqrstuvwxyz';

    await import('../../MJCoreEntities/dist/index.js');
    await import('../../MJCoreEntitiesServer/dist/index.js');
    const { Metadata, SetProductionStatus } = await import('../../MJCore/dist/index.js');
    SetProductionStatus(false);
    const previousMetadataProvider = Metadata.Provider;

    if (cfg.platform === 'postgresql') {
        const pg = require('../../PostgreSQLDataProvider/node_modules/pg');
        const { PostgreSQLDataProvider, PostgreSQLProviderConfigData } = await import(
            '../../PostgreSQLDataProvider/dist/index.js'
        );

        const appPool = new pg.Pool({
            host: cfg.host,
            port: cfg.port,
            database: cfg.database,
            user: cfg.user,
            password: cfg.password,
        });
        const seedPool =
            cfg.seedUser !== cfg.user
                ? new pg.Pool({
                      host: cfg.host,
                      port: cfg.port,
                      database: cfg.database,
                      user: cfg.seedUser,
                      password: cfg.seedPassword,
                  })
                : appPool;

        const roleRes = await appPool.query(`
            SELECT
                current_user AS rolname,
                r.rolsuper,
                r.rolbypassrls,
                CASE
                    WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mj_rls_bypass')
                    THEN pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')
                    ELSE FALSE
                END AS has_mj_rls_bypass
            FROM pg_roles r
            WHERE r.rolname = current_user
        `);
        const roleRow = roleRes.rows[0];
        assert.ok(roleRow, 'Failed to inspect PostgreSQL current_user role flags');
        assert.equal(roleRow.rolsuper, false, `PostgreSQL code-under-test role '${roleRow.rolname}' must NOT be superuser`);
        assert.equal(roleRow.rolbypassrls, false, `PostgreSQL code-under-test role '${roleRow.rolname}' must NOT have rolbypassrls`);
        assert.equal(
            roleRow.has_mj_rls_bypass,
            false,
            `PostgreSQL code-under-test role '${roleRow.rolname}' must NOT be a member of mj_rls_bypass`,
        );

        const provider = new PostgreSQLDataProvider();
        const ok = await provider.Config(
            new PostgreSQLProviderConfigData(
                {
                    Host: cfg.host,
                    Port: cfg.port,
                    Database: cfg.database,
                    User: cfg.user,
                    Password: cfg.password,
                    MJCoreSchemaName: cfg.coreSchema,
                },
                cfg.coreSchema,
                3600,
                undefined,
                undefined,
                true,
            ),
        );
        assert.equal(ok, true, `PostgreSQLDataProvider.Config failed for ${cfg.database}`);
        provider.EnableRLSSessionStamping = true;
        Metadata.Provider = provider;

        return {
            platform: 'postgresql',
            coreSchema: cfg.coreSchema,
            provider,
            roleVerification: {
                rolname: roleRow.rolname,
                rolsuper: roleRow.rolsuper,
                rolbypassrls: roleRow.rolbypassrls,
                has_mj_rls_bypass: roleRow.has_mj_rls_bypass,
            },
            async query(sqlText) {
                const client = await seedPool.connect();
                try {
                    await client.query('BEGIN');
                    await client.query(
                        `SELECT set_config('mj.user_id', $1, true), set_config('mj.role_ids', $2, true)`,
                        [MJ_SYSTEM_USER_ID, MJ_SYSTEM_ROLE_ID],
                    );
                    const res = await client.query(sqlText);
                    await client.query('COMMIT');
                    return res.rows ?? [];
                } catch (err) {
                    try {
                        await client.query('ROLLBACK');
                    } catch {
                        // ignore rollback error
                    }
                    throw err;
                } finally {
                    client.release();
                }
            },
            async close() {
                Metadata.Provider = previousMetadataProvider;
                await provider.Dispose?.();
                if (seedPool !== appPool) {
                    await seedPool.end();
                }
                await appPool.end();
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const { SQLServerDataProvider, SQLServerProviderConfigData } = await import(
        '../../SQLServerDataProvider/dist/index.js'
    );

    const appPool = await new mssql.ConnectionPool({
        server: cfg.host,
        port: cfg.port,
        database: cfg.database,
        user: cfg.user,
        password: cfg.password,
        options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    const seedPool =
        cfg.seedUser !== cfg.user
            ? await new mssql.ConnectionPool({
                  server: cfg.host,
                  port: cfg.port,
                  database: cfg.database,
                  user: cfg.seedUser,
                  password: cfg.seedPassword,
                  options: { encrypt: false, trustServerCertificate: true },
              }).connect()
            : appPool;

    const roleRes = await appPool.request().query(`
        SELECT
            SYSTEM_USER AS login_name,
            USER_NAME() AS db_user,
            ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) AS is_sysadmin,
            ISNULL(IS_MEMBER(N'mj_rls_bypass'), 0) AS is_rls_bypass
    `);
    const roleRow = roleRes.recordset[0];
    assert.ok(roleRow, 'Failed to inspect SQL Server login/role flags');
    assert.equal(roleRow.is_sysadmin, 0, `SQL Server code-under-test login '${roleRow.login_name}' must NOT be sysadmin`);
    assert.equal(
        roleRow.is_rls_bypass,
        0,
        `SQL Server code-under-test user '${roleRow.db_user}' must NOT be a member of mj_rls_bypass`,
    );

    const provider = new SQLServerDataProvider();
    const ok = await provider.Config(
        new SQLServerProviderConfigData(appPool, cfg.coreSchema, 3600, undefined, undefined, true),
    );
    assert.equal(ok, true, `SQLServerDataProvider.Config failed for ${cfg.database}`);
    provider.EnableRLSSessionStamping = true;
    Metadata.Provider = provider;

    return {
        platform: 'sqlserver',
        coreSchema: cfg.coreSchema,
        provider,
        roleVerification: {
            login_name: roleRow.login_name,
            db_user: roleRow.db_user,
            is_sysadmin: roleRow.is_sysadmin,
            is_rls_bypass: roleRow.is_rls_bypass,
        },
        async query(sqlText) {
            const tx = new mssql.Transaction(seedPool);
            await tx.begin();
            try {
                const setReq = new mssql.Request(tx);
                setReq.input('uid', mssql.NVarChar(100), MJ_SYSTEM_USER_ID);
                setReq.input('rids', mssql.NVarChar(200), MJ_SYSTEM_ROLE_ID);
                await setReq.query(`
                    EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
                    EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
                `);
                const res = await new mssql.Request(tx).query(sqlText);
                await new mssql.Request(tx).query(`
                    EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
                    EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
                `);
                await tx.commit();
                return res.recordset ?? [];
            } catch (err) {
                try {
                    await new mssql.Request(tx).query(`
                        EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
                        EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
                    `);
                } catch {
                    // ignore reset error
                }
                try {
                    await tx.rollback();
                } catch {
                    // ignore rollback error
                }
                throw err;
            }
        },
        async close() {
            Metadata.Provider = previousMetadataProvider;
            await provider.Dispose?.();
            if (seedPool !== appPool) {
                await seedPool.close();
            }
            await appPool.close();
        },
    };
}
