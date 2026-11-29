import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { S1_LIBS_WORLD, countSeededS1LibsWorldRecords } from '../world/s1-libs-component-world.mjs';
import { EntityUserPermissionInfo, RunView, UserInfo } from '../../MJCore/dist/index.js';
import { ComponentMetadataEngine } from '../../MJCoreEntities/dist/index.js';
import {
    BuildLibraryAssetManifest,
    ComputeSriDigest,
    GetCoreRuntimeLibrariesForHost,
    GetMultiAssetLibrarySpec,
    IsPublicCdnUrl,
    ResolveLibraryManifest,
    ValidatePinnedLibraryVersion,
    VerifyLibraryAssetIntegrity,
} from '../../React/runtime/dist/index.js';

const require = createRequire(import.meta.url);

function escapeSql(val) {
    return String(val).replace(/'/g, "''");
}

function sqlLit(val) {
    if (val === null || val === undefined) return 'NULL';
    return `'${escapeSql(val)}'`;
}

function createDbClient() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const host = process.env.DB_HOST ?? 'localhost';
    const port = Number(process.env.DB_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
    const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';

    if (platform === 'postgresql') {
        const pg = require('../../PostgreSQLDataProvider/node_modules/pg');
        const pool = new pg.Pool({ host, port, database, user, password });
        return {
            platform: 'postgresql',
            async query(sqlText) {
                const res = await pool.query(sqlText);
                return res.rows ?? [];
            },
            async close() {
                await pool.end();
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    let poolPromise = null;
    const getPool = async () => {
        if (!poolPromise) {
            poolPromise = new mssql.ConnectionPool({
                server: host,
                port,
                database,
                user,
                password,
                options: {
                    encrypt: false,
                    trustServerCertificate: true,
                },
            }).connect();
        }
        return poolPromise;
    };
    return {
        platform: 'sqlserver',
        async query(sqlText) {
            const pool = await getPool();
            const res = await pool.request().query(sqlText);
            return res.recordset ?? [];
        },
        async close() {
            if (poolPromise) {
                const pool = await poolPromise;
                await pool.close();
            }
        },
    };
}

function tbl(platform, name) {
    return platform === 'postgresql' ? `__mj."${name}"` : `[__mj].[${name}]`;
}

function col(platform, name) {
    return platform === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function boolLit(platform, val) {
    if (platform === 'postgresql') return val ? 'TRUE' : 'FALSE';
    return val ? '1' : '0';
}

export async function runS1LibsComponentResolutionCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const compIds = S1_LIBS_WORLD.components.map((c) => sqlLit(c.ID)).join(',');
        const libIds = S1_LIBS_WORLD.componentLibraries.map((l) => sqlLit(l.ID)).join(',');
        const regIds = S1_LIBS_WORLD.registries.map((r) => sqlLit(r.ID)).join(',');
        const userIds = S1_LIBS_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = S1_LIBS_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const companyIds = S1_LIBS_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'Component')} WHERE ${col(p, 'ID')} IN (${compIds})`,
            `DELETE FROM ${tbl(p, 'ComponentLibrary')} WHERE ${col(p, 'ID')} IN (${libIds})`,
            `DELETE FROM ${tbl(p, 'ComponentRegistry')} WHERE ${col(p, 'ID')} IN (${regIds})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'RoleID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${companyIds})`,
        ];
        for (const s of stmts) {
            try {
                await db.query(s);
            } catch {
                // ignore best-effort cleanup errors
            }
        }
    };

    try {
        await cleanup();

        // 1. Verify MJ: Components entity metadata exists
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'BaseTable')} AS "BaseTable", ${col(p, 'BaseView')} AS "BaseView" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Components', 'MJ: Component Libraries', 'MJ: Component Registries')`
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: Components'), 'MJ: Components entity must exist in metadata');
        const componentsEntityId = entityByName.get('MJ: Components').ID;
        recordAssertion('component-entity-metadata-verified');

        // 2. Seed realistic multi-entity world (companies, roles, permissions, users, registries, libraries, components)
        for (const c of S1_LIBS_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of S1_LIBS_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(componentsEntityId)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`
            );
        }

        for (const u of S1_LIBS_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            if (u.RoleID) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                        `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
                );
            }
        }

        for (const reg of S1_LIBS_WORLD.registries) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ComponentRegistry')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'URI')}, ${col(p, 'Type')}, ${col(p, 'APIVersion')}, ${col(p, 'Status')}) ` +
                    `VALUES (${sqlLit(reg.ID)}, ${sqlLit(reg.Name)}, ${sqlLit(reg.Description)}, ${sqlLit(reg.URI)}, ${sqlLit(reg.Type)}, ${sqlLit(reg.APIVersion)}, ${sqlLit(reg.Status)})`
            );
        }

        for (const lib of S1_LIBS_WORLD.componentLibraries) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ComponentLibrary')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'DisplayName')}, ${col(p, 'Version')}, ${col(p, 'GlobalVariable')}, ${col(p, 'Category')}, ${col(p, 'CDNUrl')}, ${col(p, 'CDNCssUrl')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(lib.ID)}, ${sqlLit(lib.Name)}, ${sqlLit(lib.DisplayName)}, ${sqlLit(lib.Version)}, ${sqlLit(lib.GlobalVariable)}, ${sqlLit(lib.Category)}, ${sqlLit(lib.CDNUrl)}, ${sqlLit(lib.CDNCssUrl)}, ${sqlLit(lib.Description)})`
            );
        }

        for (const comp of S1_LIBS_WORLD.components) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Component')} (${col(p, 'ID')}, ${col(p, 'Namespace')}, ${col(p, 'Name')}, ${col(p, 'Version')}, ${col(p, 'VersionSequence')}, ${col(p, 'Title')}, ${col(p, 'Description')}, ${col(p, 'Type')}, ${col(p, 'Status')}, ${col(p, 'SourceRegistryID')}, ${col(p, 'Specification')}, ${col(p, 'ApprovalStatus')}, ${col(p, 'ApprovedByUserID')}) ` +
                    `VALUES (${sqlLit(comp.ID)}, ${sqlLit(comp.Namespace)}, ${sqlLit(comp.Name)}, ${sqlLit(comp.Version)}, ${comp.VersionSequence}, ${sqlLit(comp.Title)}, ${sqlLit(comp.Description)}, ${sqlLit(comp.Type)}, ${sqlLit(comp.Status)}, ${sqlLit(comp.SourceRegistryID)}, ${sqlLit(comp.Specification)}, ${sqlLit(comp.ApprovalStatus)}, ${sqlLit(comp.ApprovedByUserID)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededS1LibsWorldRecords()}-records`);

        // 3. Wire live provider backed by real DB queries + EntityPermission RLS boundary
        const permRows = await db.query(
            `SELECT ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} = ${sqlLit(componentsEntityId)}`
        );
        const permByRoleId = new Map(permRows.map((r) => [String(r.RoleID).toLowerCase(), r]));

        const componentsEntityInfo = {
            ID: componentsEntityId,
            Name: 'MJ: Components',
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
            FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
            GetUserPermisions(user) {
                const info = new EntityUserPermissionInfo();
                const roles = user?.UserRoles ?? [];
                for (const ur of roles) {
                    const pr = permByRoleId.get(String(ur.RoleID).toLowerCase());
                    if (pr) {
                        info.CanRead = info.CanRead || Boolean(pr.CanRead);
                        info.CanUpdate = info.CanUpdate || Boolean(pr.CanUpdate);
                    }
                }
                return info;
            },
        };

        const entities = [componentsEntityInfo];
        const liveProvider = {
            ProviderType: 'Network',
            Entities: entities,
            EntityByID: (id) => entities.find((e) => e.ID.toLowerCase() === String(id).toLowerCase()),
            EntityByName: (name) => entities.find((e) => e.Name.toLowerCase() === String(name).toLowerCase()),
            async RunView(params, contextUser) {
                if (params.EntityName === 'MJ: Components') {
                    // Enforce entity-level read permission when a contextUser is supplied
                    if (contextUser && !componentsEntityInfo.GetUserPermisions(contextUser).CanRead) {
                        return {
                            Success: false,
                            Results: [],
                            RowCount: 0,
                            TotalRowCount: 0,
                            ExecutionTime: 1,
                            ErrorMessage: 'User does not have read permission on MJ: Components',
                        };
                    }
                    const rawFilter =
                        typeof params.ExtraFilter === 'string'
                            ? params.ExtraFilter
                            : p === 'sqlserver'
                              ? params.ExtraFilter.sqlserver
                              : params.ExtraFilter.default;
                    const translatedFilter = rawFilter
                        .replace(/\bN'/g, "'")
                        .replace(/\b(ID|Name|Namespace|SourceRegistry|Version|VersionSequence|ApprovalStatus)\b/g, (m) =>
                            col(p, m)
                        );
                    const orderClause = params.OrderBy
                        ? ` ORDER BY ${params.OrderBy.replace(/\bVersionSequence\b/g, col(p, 'VersionSequence'))}`
                        : '';
                    const limitClause = params.MaxRows && p === 'postgresql' ? ` LIMIT ${params.MaxRows}` : '';
                    const topClause = params.MaxRows && p === 'sqlserver' ? `TOP (${params.MaxRows}) ` : '';
                    const sql =
                        `SELECT ${topClause}${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'Namespace')} AS "Namespace", ` +
                        `${col(p, 'Version')} AS "Version", ${col(p, 'VersionSequence')} AS "VersionSequence", ` +
                        `${col(p, 'ApprovalStatus')} AS "ApprovalStatus", ${col(p, 'SourceRegistry')} AS "SourceRegistry", ` +
                        `${col(p, 'Specification')} AS "Specification" ` +
                        `FROM ${tbl(p, 'vwComponents')} WHERE ${translatedFilter}${orderClause}${limitClause}`;
                    const rows = await db.query(sql);
                    return {
                        Success: true,
                        Results: rows,
                        RowCount: rows.length,
                        TotalRowCount: rows.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
        };

        const origFromProvider = RunView.FromMetadataProvider;
        RunView.FromMetadataProvider = (provider) => ({
            RunView: (params, ctxUser) => provider.RunView(params, ctxUser),
        });

        try {
            const makeUserInfo = (seedUser) =>
                new UserInfo(null, {
                    ID: seedUser.ID,
                    Name: seedUser.Name,
                    Email: seedUser.Email,
                    IsActive: true,
                    Type: 'User',
                    UserRoles: seedUser.RoleID ? [{ RoleID: seedUser.RoleID, Role: '' }] : [],
                });

            const viewer = makeUserInfo(S1_LIBS_WORLD.users[2]);
            const restricted = makeUserInfo(S1_LIBS_WORLD.users[3]);

            // 4. Functional Check: FindComponent with Approved + orderByLatestVersion skips Pending v3 and Rejected v4
            const latestApproved = await ComponentMetadataEngine.Instance.FindComponent('S1L Treasury Liquidity Matrix', {
                namespace: 'dashboards/finance',
                approvalStatus: 'Approved',
                orderByLatestVersion: true,
                provider: liveProvider,
                contextUser: viewer,
            });
            assert.ok(latestApproved, 'Latest approved component must be found');
            assert.equal(latestApproved.Version, '2.0.0', 'Must resolve highest VersionSequence Approved version (v2.0.0)');
            assert.equal(latestApproved.ApprovalStatus, 'Approved');
            recordAssertion('find-component-latest-approved-version-sequence');

            // 5. Functional Check: FindComponent exact version match
            const exactV1 = await ComponentMetadataEngine.Instance.FindComponent('S1L Treasury Liquidity Matrix', {
                namespace: 'dashboards/finance',
                version: '1.0.0',
                approvalStatus: 'Approved',
                provider: liveProvider,
                contextUser: viewer,
            });
            assert.ok(exactV1, 'Exact version 1.0.0 must be resolved');
            assert.equal(exactV1.Version, '1.0.0');
            recordAssertion('find-component-exact-version');

            // 6. Functional Check: Pending / Rejected filtering & registry disambiguation
            const rejectedV4 = await ComponentMetadataEngine.Instance.FindComponent('S1L Treasury Liquidity Matrix', {
                namespace: 'dashboards/finance',
                registry: 'S1L Partner Sandbox Registry',
                approvalStatus: 'Rejected',
                provider: liveProvider,
                contextUser: viewer,
            });
            assert.ok(rejectedV4, 'Rejected component in partner registry must resolve when explicitly queried');
            assert.equal(rejectedV4.Version, '4.0.0-alpha');
            recordAssertion('find-component-registry-and-status-disambiguation');

            // 7. Adversarial Check: Restricted user with CanRead=false fails closed
            const deniedResult = await ComponentMetadataEngine.Instance.FindComponent('S1L Treasury Liquidity Matrix', {
                namespace: 'dashboards/finance',
                approvalStatus: 'Approved',
                provider: liveProvider,
                contextUser: restricted,
            });
            assert.equal(deniedResult, undefined, 'Restricted user without MJ: Components read access must fail closed');
            recordAssertion('adversarial-rls-restricted-user-denied');

            // 8. Cross-Stack Check: React 19 Host Asset Resolution (P7) + Gate G10 SRI Verification
            const reactPayload = 'window.React = { version: "19.1.0" };';
            const reactDomPayload = 'window.ReactDOM = { createRoot: function() {} };';
            const babelPayload = 'window.Babel = { transform: function() {} };';

            const hostLibs = GetCoreRuntimeLibrariesForHost({
                reactVersion: '19',
                assetBaseUrl: 'app://mj-libs',
                integrityByLibraryId: {
                    react: await ComputeSriDigest(reactPayload, 'sha384'),
                    'react-dom': await ComputeSriDigest(reactDomPayload, 'sha384'),
                    'babel-standalone': await ComputeSriDigest(babelPayload, 'sha384'),
                },
            });
            assert.equal(hostLibs.length, 3);
            for (const lib of hostLibs) {
                assert.equal(IsPublicCdnUrl(lib.cdnUrl), false, `Host asset URL must not reference public CDN: ${lib.cdnUrl}`);
                assert.equal(lib.cdnUrl.startsWith('app://mj-libs/'), true);
                assert.deepEqual(lib.fallbackCdnUrls, []);
            }
            const reactIntegrityCheck = await VerifyLibraryAssetIntegrity(reactPayload, hostLibs[0].integrity);
            assert.equal(reactIntegrityCheck.verified, true);
            const tamperedCheck = await VerifyLibraryAssetIntegrity(`${reactPayload}/*tampered*/`, hostLibs[0].integrity);
            assert.equal(tamperedCheck.verified, false);
            recordAssertion('cross-stack-react19-host-asset-and-g10-sri');

            // 9. Cross-Stack Check: Multi-asset manifest resolution for the resolved component's libraries
            const parsedSpec = JSON.parse(latestApproved.Specification);
            for (const libName of parsedSpec.libraries) {
                const multiSpec = GetMultiAssetLibrarySpec(libName);
                assert.ok(multiSpec, `Multi-asset descriptor must exist for ${libName}`);
                ValidatePinnedLibraryVersion(multiSpec.version, multiSpec.name);
                const sriMap = {};
                for (const asset of [...multiSpec.scripts, ...multiSpec.styles, ...multiSpec.workers, ...multiSpec.assets]) {
                    sriMap[asset.relativePath] = await ComputeSriDigest(`payload:${asset.relativePath}`, 'sha384');
                }
                const manifest = BuildLibraryAssetManifest(multiSpec, sriMap);
                const resolved = ResolveLibraryManifest(manifest, {
                    assetBaseUrl: 'https://assets.vanguard-fin.example.internal/mj-libs',
                });
                assert.ok(resolved.allAssets.length >= 2);
                for (const asset of resolved.allAssets) {
                    assert.equal(IsPublicCdnUrl(asset.url), false);
                }
            }
            recordAssertion('cross-stack-multi-asset-manifest-resolution');
        } finally {
            RunView.FromMetadataProvider = origFromProvider;
        }

        return {
            check: 's1-libs-component-resolution',
            platform: p,
            passed: true,
            seedRecordCount: countSeededS1LibsWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
