import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
    BROWSER_EXTENSION_WORLD,
    countSeededBrowserExtensionWorldRecords,
} from '../world/browser-extension-world.mjs';
import { EntityUserPermissionInfo, RunView, UserInfo } from '../../MJCore/dist/index.js';
import {
    ELEMENTATPOINTPROBE,
    INTERACTIVITYPROBE,
    MapRawToInteractiveElement,
    ReresolveTarget,
    ShouldAcceptHeal,
    TraceTarget,
} from '../../AI/ComputerUse/dist/browser-probe/index.js';
import {
    BrandProfileSchema,
    BrowserContextEngine,
    ControlModeCascade,
    ExtensionSessionHandoffCoordinator,
    LocalBrowserChannel,
    MJMetadataPersistenceAdapter,
    MJRunViewBatchAdapter,
    REDACTED_SENTINEL,
    SensitivePageGuard,
    SupportPermissionLadder,
    ValidateBrandProfileSchema,
} from '../../BrowserExtension/Core/dist/index.js';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function escapeSql(val) {
    return String(val).replace(/'/g, "''");
}

function sqlLit(val) {
    if (val === null || val === undefined) return 'NULL';
    return `'${escapeSql(val)}'`;
}

function createDbClientFromConfig(cfg) {
    const platform = (cfg.Platform ?? 'sqlserver').trim().toLowerCase();
    const host = cfg.Host ?? 'localhost';
    const port = Number(cfg.Port ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = cfg.Database ?? '';
    const user = cfg.User ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = cfg.Password ?? '';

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

function buildContextFixtures() {
    const acmeSnapshot = {
        Url: 'https://portal.acme-robotics.com/platform/robotics-overview',
        Title: 'Acme Robotics Corp - Autonomous Logistics Platform',
        Hostname: 'portal.acme-robotics.com',
        ViewportWidth: 1440,
        ViewportHeight: 900,
        InteractiveElements: [],
        VisibleTextExcerpt: 'Acme Robotics Corp autonomous logistics and fleet telemetry platform.',
        OpenGraph: {
            'og:site_name': 'Acme Robotics Corp (BX Seed)',
            'og:description': 'Enriched live site description for Acme Robotics Corp (BX Seed).',
        },
        SchemaOrgEntities: [],
        MetaTags: {},
        CapturedSignals: {},
        IsAuthOrMfaScreen: false,
        ActiveBackend: 'content-script',
        CapturedAtIso: new Date().toISOString(),
    };

    const dbRules = [
        {
            Name: 'DB Company Website -> MJ: Companies',
            UrlPattern: '*://*.acme-robotics.com/*',
            Signals: [{ Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'MJ: Companies',
            LookupFilterTemplate: "Website LIKE '%{{HostnameRoot}}%'",
            CustomExtractorClass: 'StandardPageExtractor',
            AllowCreateIfUnmatched: false,
            Priority: 10,
        },
        {
            Name: 'DB Active Portal User -> MJ: Users',
            UrlPattern: '*://portal.acme-robotics.com/*',
            Signals: [{ Source: 'FullUrl', Normalize: 'Trim' }],
            TargetEntityName: 'MJ: Users',
            LookupFilterTemplate: "Email = 'bx.jane.doe@example.com'",
            CustomExtractorClass: 'StandardPageExtractor',
            AllowCreateIfUnmatched: false,
            Priority: 20,
        },
    ];

    const dbFacets = [
        {
            AnchorEntityName: 'MJ: Companies',
            FacetEntityName: 'MJ: Conversations',
            ForeignKeyField: 'LinkedRecordID',
            MaxRecords: 5,
            CardTemplate: {
                HeaderTitle: 'Linked Company Conversations',
                Icon: 'fa-solid fa-comments',
                TitleField: 'Name',
                SubtitleField: 'Status',
                SummaryFields: ['Name'],
            },
        },
        {
            AnchorEntityName: 'MJ: Companies',
            FacetEntityName: 'MJ: Record Artifacts',
            ForeignKeyField: 'RecordID',
            MaxRecords: 5,
            CardTemplate: {
                HeaderTitle: 'Linked Company Artifacts',
                Icon: 'fa-solid fa-file-lines',
                TitleField: 'ContextDescription',
                SubtitleField: 'Role',
                SummaryFields: ['ContextDescription'],
            },
        },
        {
            AnchorEntityName: 'MJ: Users',
            FacetEntityName: 'MJ: User Settings',
            ForeignKeyField: 'UserID',
            MaxRecords: 5,
            CardTemplate: {
                HeaderTitle: 'Domain Policy Preferences',
                Icon: 'fa-solid fa-sliders',
                TitleField: 'Setting',
                SubtitleField: 'Value',
                SummaryFields: ['Setting'],
            },
        },
        {
            AnchorEntityName: 'MJ: Users',
            FacetEntityName: 'MJ: User Roles',
            ForeignKeyField: 'UserID',
            MaxRecords: 5,
            CardTemplate: {
                HeaderTitle: 'Assigned Security Roles',
                Icon: 'fa-solid fa-shield',
                TitleField: 'RoleID',
                SummaryFields: ['RoleID'],
            },
        },
        {
            AnchorEntityName: 'MJ: Users',
            FacetEntityName: 'MJ: Tasks',
            ForeignKeyField: 'UserID',
            MaxRecords: 5,
            CardTemplate: {
                HeaderTitle: 'Assigned User Tasks',
                Icon: 'fa-solid fa-list-check',
                TitleField: 'Name',
                SubtitleField: 'Status',
                SummaryFields: ['Name', 'Status'],
            },
        },
    ];

    return { acmeSnapshot, dbRules, dbFacets };
}

function createSimulatorAdapters(db, p, companyPerm) {
    const extractQuotedValue = (filter, regex) => {
        const match = typeof filter === 'string' ? filter.match(regex) : null;
        return match ? match[1] : '';
    };
    const dbRunViewsBatches = [];
    const viewRunner = {
        RunViews: async (params) => {
            dbRunViewsBatches.push(params.length);
            const results = [];
            for (const req of params) {
                if (req.EntityName === 'MJ: Companies') {
                    if (!companyPerm.CanRead) {
                        results.push({
                            Success: false,
                            TotalRowCount: 0,
                            Results: [],
                            ErrorMessage: 'Read permission denied for MJ: Companies',
                        });
                        continue;
                    }
                    const likeVal = extractQuotedValue(req.ExtraFilter, /Website\s+LIKE\s+'%([^%']+)%'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ` +
                            `${col(p, 'Description')} AS "Description", ${col(p, 'Website')} AS "Website" ` +
                            `FROM ${tbl(p, 'Company')} WHERE ${col(p, 'Website')} LIKE ${sqlLit(`%${likeVal}%`)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                if (req.EntityName === 'MJ: Users') {
                    const emailVal = extractQuotedValue(req.ExtraFilter, /Email\s*=\s*'([^']+)'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ` +
                            `${col(p, 'FirstName')} AS "FirstName", ${col(p, 'LastName')} AS "LastName", ` +
                            `${col(p, 'Email')} AS "Email" ` +
                            `FROM ${tbl(p, 'User')} WHERE ${col(p, 'Email')} = ${sqlLit(emailVal)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                if (req.EntityName === 'MJ: User Settings') {
                    const userIdVal = extractQuotedValue(req.ExtraFilter, /UserID\s*=\s*'([^']+)'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'UserID')} AS "UserID", ` +
                            `${col(p, 'Setting')} AS "Setting", ${col(p, 'Value')} AS "Value" ` +
                            `FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'UserID')} = ${sqlLit(userIdVal)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                if (req.EntityName === 'MJ: User Roles') {
                    const userIdVal = extractQuotedValue(req.ExtraFilter, /UserID\s*=\s*'([^']+)'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'UserID')} AS "UserID", ${col(p, 'RoleID')} AS "RoleID" ` +
                            `FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} = ${sqlLit(userIdVal)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                if (req.EntityName === 'MJ: Tasks') {
                    const userIdVal = extractQuotedValue(req.ExtraFilter, /UserID\s*=\s*'([^']+)'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'UserID')} AS "UserID", ` +
                            `${col(p, 'Name')} AS "Name", ${col(p, 'Status')} AS "Status" ` +
                            `FROM ${tbl(p, 'Task')} WHERE ${col(p, 'UserID')} = ${sqlLit(userIdVal)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                if (req.EntityName === 'MJ: Conversations') {
                    const recIdVal = extractQuotedValue(req.ExtraFilter, /LinkedRecordID\s*=\s*'([^']+)'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ` +
                            `${col(p, 'Status')} AS "Status", ${col(p, 'LinkedRecordID')} AS "LinkedRecordID" ` +
                            `FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'LinkedRecordID')} = ${sqlLit(recIdVal)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                if (req.EntityName === 'MJ: Record Artifacts') {
                    const recIdVal = extractQuotedValue(req.ExtraFilter, /RecordID\s*=\s*'([^']+)'/i);
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'RecordID')} AS "RecordID", ` +
                            `${col(p, 'ContextDescription')} AS "ContextDescription", ${col(p, 'Role')} AS "Role" ` +
                            `FROM ${tbl(p, 'RecordArtifact')} WHERE ${col(p, 'RecordID')} = ${sqlLit(recIdVal)}`
                    );
                    results.push({ Success: true, TotalRowCount: rows.length, Results: rows });
                    continue;
                }
                results.push({ Success: true, TotalRowCount: 0, Results: [] });
            }
            return results;
        },
    };
    const persistenceAdapter = {
        CreateRecord: async () => ({
            Success: false,
            ErrorMessage: 'Unexpected record creation during seeded integration verification',
        }),
        UpdateRecord: async (entityName, recordId, fields) => {
            if (entityName !== 'MJ: Companies' || !companyPerm.CanUpdate) {
                return {
                    Success: false,
                    ErrorMessage: `Update permission denied on ${entityName}`,
                };
            }
            if (typeof fields.Description === 'string') {
                await db.query(
                    `UPDATE ${tbl(p, 'Company')} SET ${col(p, 'Description')} = ${sqlLit(fields.Description)} ` +
                        `WHERE ${col(p, 'ID')} = ${sqlLit(recordId)}`
                );
            }
            return { Success: true };
        },
    };
    return { viewRunner, persistenceAdapter, dbRunViewsBatches };
}

async function startEphemeralGraphQLServer(provider, userByEmail) {
    require('../../MJServer/node_modules/reflect-metadata');
    const { graphql } = require('../../MJServer/node_modules/graphql');
    const { buildSchema } = require('../../MJServer/node_modules/type-graphql');
    const { PubSub } = require('../../MJServer/node_modules/graphql-subscriptions');

    await import('../../MJServer/dist/index.js');
    const { RunViewResolver } = await import('../../MJServer/dist/generic/RunViewResolver.js');
    const { MJCompanyResolver } = await import('../../MJServer/dist/generated/graphql-schemas/__mj.js');

    const schema = await buildSchema({
        resolvers: [RunViewResolver, MJCompanyResolver],
        pubSub: new PubSub(),
        validate: false,
    });

    const server = http.createServer(async (req, res) => {
        if (req.method !== 'POST') {
            res.writeHead(405);
            res.end();
            return;
        }
        let bodyText = '';
        for await (const chunk of req) {
            bodyText += chunk;
        }
        try {
            const { query, variables } = JSON.parse(bodyText);
            const email = String(req.headers['x-mj-test-user-email'] ?? '').toLowerCase();
            const userRecord = userByEmail.get(email);
            if (!userRecord) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ errors: [{ message: `Unknown test principal: ${email}` }] }));
                return;
            }
            const contextValue = {
                dataSource: null,
                dataSources: [],
                providers: [{ provider, type: 'Read-Write' }],
                userPayload: {
                    userRecord,
                    email: userRecord.Email,
                    sessionId: `bx-it-${userRecord.ID}`,
                    isSystemUser: false,
                },
            };
            const result = await graphql({
                schema,
                source: query,
                variableValues: variables,
                contextValue,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
        } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: err instanceof Error ? err.message : String(err) }] }));
        }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind ephemeral GraphQL test server port');
    }
    return {
        url: `http://127.0.0.1:${addr.port}/graphql`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
}

async function execGraphQL(url, userEmail, query, variables) {
    const resp = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-mj-test-user-email': userEmail,
        },
        body: JSON.stringify({ query, variables }),
    });
    assert.equal(resp.ok, true, `GraphQL HTTP request failed with status ${resp.status}`);
    return await resp.json();
}

export async function runBrowserExtensionContextCheck(dbOverride = null) {
    const isSimulator = Boolean(dbOverride);
    let bootCtx = null;
    let db = dbOverride;
    let gqlServer = null;

    if (!isSimulator) {
        const { BootstrapIntegrationServer } = await import('../../TestingFramework/testing-integration/dist/bootstrap.js');
        bootCtx = await BootstrapIntegrationServer();
        db = createDbClientFromConfig(bootCtx.Db);
    }

    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const originalRules = [...BrowserContextEngine.Instance.GetContextRules()];
    const originalFacets = [...BrowserContextEngine.Instance.GetEntityFacets()];

    const cleanup = async () => {
        const raIds = BROWSER_EXTENSION_WORLD.recordArtifacts.map((r) => sqlLit(r.ID)).join(',');
        const artIds = BROWSER_EXTENSION_WORLD.artifacts.map((a) => sqlLit(a.ID)).join(',');
        const convIds = BROWSER_EXTENSION_WORLD.conversations.map((c) => sqlLit(c.ID)).join(',');
        const taskIds = BROWSER_EXTENSION_WORLD.tasks.map((t) => sqlLit(t.ID)).join(',');
        const settingIds = BROWSER_EXTENSION_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = BROWSER_EXTENSION_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = BROWSER_EXTENSION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const companyIds = BROWSER_EXTENSION_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'RecordChange')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'AuditLog')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'RecordArtifact')} WHERE ${col(p, 'ID')} IN (${raIds}) OR ${col(p, 'ArtifactID')} IN (${artIds})`,
            `DELETE FROM ${tbl(p, 'Artifact')} WHERE ${col(p, 'ID')} IN (${artIds})`,
            `DELETE FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'ID')} IN (${convIds})`,
            `DELETE FROM ${tbl(p, 'Task')} WHERE ${col(p, 'ID')} IN (${taskIds})`,
            `DELETE FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'ID')} IN (${settingIds})`,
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

        // 1. Verify required core entities exist in DB metadata
        const requiredEntityNames = [
            'MJ: Companies',
            'MJ: AI Agent Channels',
            'MJ: User Settings',
            'MJ: Users',
            'MJ: User Roles',
            'MJ: Tasks',
            'MJ: Conversations',
            'MJ: Record Artifacts',
        ];
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN (${requiredEntityNames.map(sqlLit).join(',')})`
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        for (const reqName of requiredEntityNames) {
            assert.ok(entityByName.has(reqName), `${reqName} entity must exist in DB metadata`);
        }
        const companiesEntityId = entityByName.get('MJ: Companies').ID;
        recordAssertion('core-entity-metadata-verified');

        // 2. Verify metadata/ai-agent-channels/.ai-agent-channels.json keeps LocalBrowser + ArtifactWorkspace + Cards
        const channelsJsonPath = path.join(REPO_ROOT, 'metadata', 'ai-agent-channels', '.ai-agent-channels.json');
        const channelsMeta = JSON.parse(fs.readFileSync(channelsJsonPath, 'utf8'));
        const channelByName = new Map(channelsMeta.map((entry) => [entry.fields.Name, entry.fields]));
        for (const expected of BROWSER_EXTENSION_WORLD.expectedChannels) {
            assert.ok(channelByName.has(expected.Name), `Channel '${expected.Name}' must exist in metadata`);
            assert.equal(channelByName.get(expected.Name).ClientPluginClass, expected.ClientPluginClass);
        }
        recordAssertion('merged-ai-agent-channels-metadata-verified');

        // Look up required FK lookup rows (TaskType, ArtifactType)
        const taskTypeRows = await db.query(
            p === 'postgresql'
                ? `SELECT "ID" FROM __mj."TaskType" LIMIT 1`
                : `SELECT TOP 1 [ID] FROM [__mj].[TaskType]`
        );
        assert.ok(taskTypeRows.length > 0, 'At least one TaskType row must exist in DB');
        const taskTypeId = taskTypeRows[0].ID;

        const artTypeRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ArtifactType')} WHERE ${col(p, 'Name')} = 'Markdown Document'`
        );
        const fallbackArtTypeRows =
            artTypeRows.length > 0
                ? artTypeRows
                : await db.query(
                      p === 'postgresql'
                          ? `SELECT "ID" FROM __mj."ArtifactType" LIMIT 1`
                          : `SELECT TOP 1 [ID] FROM [__mj].[ArtifactType]`
                  );
        assert.ok(fallbackArtTypeRows.length > 0, 'At least one ArtifactType row must exist in DB');
        const artifactTypeId = fallbackArtTypeRows[0].ID;

        // 3. Seed realistic multi-entity world (companies inserted in reverse order to prove deterministic selection!)
        for (const c of [...BROWSER_EXTENSION_WORLD.companies].reverse()) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of BROWSER_EXTENSION_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(companiesEntityId)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`
            );
            for (const facetEntityName of r.FacetEntities) {
                const facetEntId = entityByName.get(facetEntityName).ID;
                await db.query(
                    `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                        `VALUES (${sqlLit(facetEntId)}, ${sqlLit(r.ID)}, ${boolLit(p, true)}, ${boolLit(p, false)}, ${boolLit(p, false)}, ${boolLit(p, false)})`
                );
            }
        }

        for (const u of BROWSER_EXTENSION_WORLD.users) {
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

        for (const s of BROWSER_EXTENSION_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        for (const t of BROWSER_EXTENSION_WORLD.tasks) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Task')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'TypeID')}, ${col(p, 'UserID')}, ${col(p, 'Status')}, ${col(p, 'PercentComplete')}) ` +
                    `VALUES (${sqlLit(t.ID)}, ${sqlLit(t.Name)}, ${sqlLit(t.Description)}, ${sqlLit(taskTypeId)}, ${sqlLit(t.UserID)}, ${sqlLit(t.Status)}, ${t.PercentComplete})`
            );
        }

        for (const conv of BROWSER_EXTENSION_WORLD.conversations) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Conversation')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'LinkedEntityID')}, ${col(p, 'LinkedRecordID')}, ${col(p, 'ApplicationScope')}) ` +
                    `VALUES (${sqlLit(conv.ID)}, ${sqlLit(conv.UserID)}, ${sqlLit(conv.Name)}, ${sqlLit(conv.Description)}, ${sqlLit(companiesEntityId)}, ${sqlLit(conv.CompanyID)}, 'Global')`
            );
        }

        for (const art of BROWSER_EXTENSION_WORLD.artifacts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Artifact')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'TypeID')}, ${col(p, 'UserID')}) ` +
                    `VALUES (${sqlLit(art.ID)}, ${sqlLit(art.Name)}, ${sqlLit(art.Description)}, ${sqlLit(artifactTypeId)}, ${sqlLit(art.UserID)})`
            );
        }

        for (const ra of BROWSER_EXTENSION_WORLD.recordArtifacts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'RecordArtifact')} (${col(p, 'ID')}, ${col(p, 'EntityID')}, ${col(p, 'RecordID')}, ${col(p, 'ArtifactID')}, ${col(p, 'Sequence')}, ${col(p, 'ContextDescription')}, ${col(p, 'LinkedByUserID')}) ` +
                    `VALUES (${sqlLit(ra.ID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(ra.RecordID)}, ${sqlLit(ra.ArtifactID)}, ${ra.Sequence}, ${sqlLit(ra.ContextDescription)}, ${sqlLit(ra.LinkedByUserID)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededBrowserExtensionWorldRecords()}-records`);

        const { acmeSnapshot, dbRules, dbFacets } = buildContextFixtures();
        const engine = BrowserContextEngine.Instance;

        if (!isSimulator) {
            // 4 & 5 (Production Provider): Refresh live provider metadata & UserCache, then run real
            // MJRunViewBatchAdapter + MJMetadataPersistenceAdapter across PowerUser, Reader, and NoAccess
            const { UserCache } = await import('../../GenericDatabaseProvider/dist/index.js');
            const provider = bootCtx.Provider;
            await provider.Refresh();
            await UserCache.Instance.Refresh(provider);

            const powerUser = UserCache.Instance.Users.find(
                (u) => u.Email?.toLowerCase() === BROWSER_EXTENSION_WORLD.users[0].Email.toLowerCase()
            );
            const readerUser = UserCache.Instance.Users.find(
                (u) => u.Email?.toLowerCase() === BROWSER_EXTENSION_WORLD.users[1].Email.toLowerCase()
            );
            const noAccessUser = UserCache.Instance.Users.find(
                (u) => u.Email?.toLowerCase() === BROWSER_EXTENSION_WORLD.users[2].Email.toLowerCase()
            );
            assert.ok(powerUser && powerUser.UserRoles.length > 0, 'PowerUser must load from UserCache with UserRoles');
            assert.ok(readerUser && readerUser.UserRoles.length > 0, 'Reader must load from UserCache with UserRoles');
            assert.ok(noAccessUser && noAccessUser.UserRoles.length > 0, 'NoAccess must load from UserCache with UserRoles');

            const companiesEntityInfo = provider.EntityByName('MJ: Companies');
            assert.ok(companiesEntityInfo, 'MJ: Companies EntityInfo must exist on production provider');
            assert.equal(companiesEntityInfo.GetUserPermisions(powerUser).CanRead, true);
            assert.equal(companiesEntityInfo.GetUserPermisions(powerUser).CanUpdate, true);
            assert.equal(companiesEntityInfo.GetUserPermisions(readerUser).CanRead, true);
            assert.equal(companiesEntityInfo.GetUserPermisions(readerUser).CanUpdate, false);
            assert.equal(companiesEntityInfo.GetUserPermisions(noAccessUser).CanRead, false);
            recordAssertion('entity-permission-boundary-verified');

            // 5a. Fail-closed NoAccess boundary via real MJRunViewBatchAdapter -> SQLServer/PG provider
            engine.Configure({
                ContextRules: dbRules,
                EntityFacets: dbFacets,
                ViewRunner: new MJRunViewBatchAdapter(provider, noAccessUser),
                PersistenceAdapter: new MJMetadataPersistenceAdapter(provider, noAccessUser),
            });
            const noAccessBraided = await engine.ResolveBraidedContext(acmeSnapshot);
            assert.equal(
                noAccessBraided.Matches.some((m) => m.Anchor.EntityName === 'MJ: Companies'),
                false,
                'NoAccess principal must be denied MJ: Companies rows by real production provider'
            );

            // 5b. Reader reads MJ: Companies via real provider, but BaseEntity.Save() rejects update
            engine.Configure({
                ViewRunner: new MJRunViewBatchAdapter(provider, readerUser),
                PersistenceAdapter: new MJMetadataPersistenceAdapter(provider, readerUser),
            });
            const readerBraided = await engine.ResolveBraidedContext(acmeSnapshot);
            assert.equal(
                readerBraided.Matches.filter((m) => m.Anchor.EntityName === 'MJ: Companies').length,
                1,
                'Reader must read exactly 1 deterministic Company match'
            );
            const readerDeniedWrite = await engine.ApplyCaptureOrEnrichment({
                EntityName: 'MJ: Companies',
                RecordID: BROWSER_EXTENSION_WORLD.companies[0].ID,
                Diffs: [
                    {
                        FieldName: 'Description',
                        FieldLabel: 'Description',
                        CurrentEntityValue: BROWSER_EXTENSION_WORLD.companies[0].Description,
                        ExtractedPageValue: 'Unauthorized overwrite attempt by Reader',
                        Status: 'update',
                        SelectedForApply: true,
                    },
                ],
            });
            assert.equal(readerDeniedWrite.Success, false, 'Real provider BaseEntity.Save must deny Reader UPDATE');

            // 5c. PowerUser resolves deterministic Acme anchor + all 5 seeded cross-app facets & persists Description via BaseEntity.Save()
            engine.Configure({
                ViewRunner: new MJRunViewBatchAdapter(provider, powerUser),
                PersistenceAdapter: new MJMetadataPersistenceAdapter(provider, powerUser),
            });
            const braided = await engine.ResolveBraidedContext(acmeSnapshot);
            const companyMatches = braided.Matches.filter((m) => m.Anchor.EntityName === 'MJ: Companies');
            const userMatches = braided.Matches.filter((m) => m.Anchor.EntityName === 'MJ: Users');
            assert.equal(companyMatches.length, 1, 'Distinct domain filter must match exactly 1 Company regardless of row order');
            const companyMatch = companyMatches[0];
            assert.equal(
                companyMatch.Anchor.RecordID.toLowerCase(),
                BROWSER_EXTENSION_WORLD.companies[0].ID.toLowerCase()
            );
            assert.equal(companyMatch.Anchor.RecordDisplayName, 'Acme Robotics Corp (BX Seed)');
            assert.equal(userMatches.length, 1);
            const userMatch = userMatches[0];
            assert.equal(userMatch.Anchor.RecordDisplayName, 'Jane Doe (BX PowerUser)');

            assert.ok(
                companyMatch.Facets.some((f) => f.HeaderTitle === 'Linked Company Conversations' && f.Items.length === 2),
                'Seeded MJ: Conversations facet must resolve 2 rows from DB'
            );
            assert.ok(
                companyMatch.Facets.some((f) => f.HeaderTitle === 'Linked Company Artifacts' && f.Items.length === 1),
                'Seeded MJ: Record Artifacts facet must resolve 1 row from DB'
            );
            assert.ok(
                userMatch.Facets.some((f) => f.HeaderTitle === 'Domain Policy Preferences' && f.Items.length === 1),
                'Seeded MJ: User Settings facet must resolve 1 row from DB'
            );
            assert.ok(
                userMatch.Facets.some((f) => f.HeaderTitle === 'Assigned Security Roles' && f.Items.length === 1),
                'Seeded MJ: User Roles facet must resolve 1 row from DB'
            );
            assert.ok(
                userMatch.Facets.some((f) => f.HeaderTitle === 'Assigned User Tasks' && f.Items.length === 2),
                'Seeded MJ: Tasks facet must resolve 2 rows from DB'
            );

            const descDiff = companyMatch.FieldDiffs.find((d) => d.FieldName === 'Description');
            assert.ok(descDiff && descDiff.Status === 'update', 'Expected Description diff against seeded DB row');
            const enrichRes = await engine.ApplyCaptureOrEnrichment({
                EntityName: 'MJ: Companies',
                RecordID: companyMatch.Anchor.RecordID,
                Diffs: [descDiff],
            });
            assert.equal(enrichRes.Success, true, 'PowerUser must persist Company enrichment via real BaseEntity.Save()');

            const verifyRv = new RunView(provider);
            const verifyRes = await verifyRv.RunView(
                {
                    EntityName: 'MJ: Companies',
                    ExtraFilter: `ID = '${BROWSER_EXTENSION_WORLD.companies[0].ID}'`,
                    ResultType: 'simple',
                },
                powerUser
            );
            assert.equal(verifyRes.Success, true);
            assert.equal(
                verifyRes.Results[0]?.Description,
                'Enriched live site description for Acme Robotics Corp (BX Seed).'
            );
            recordAssertion('context-engine-2stage-braiding-verified');

            // 5d. Real MJServer GraphQL HTTP path (RunViewResolver + MJCompanyResolver)
            const userByEmail = new Map([
                [powerUser.Email.toLowerCase(), powerUser],
                [readerUser.Email.toLowerCase(), readerUser],
                [noAccessUser.Email.toLowerCase(), noAccessUser],
            ]);
            gqlServer = await startEphemeralGraphQLServer(provider, userByEmail);

            const runViewsGql = `
                query RunViewsQuery($input: [RunViewGenericInput!]!) {
                    RunViews(input: $input) {
                        Success
                        ErrorMessage
                        TotalRowCount
                        Results {
                            Data
                        }
                    }
                }
            `;
            const noAccessGql = await execGraphQL(gqlServer.url, noAccessUser.Email, runViewsGql, {
                input: [
                    {
                        EntityName: 'MJ: Companies',
                        ExtraFilter: "Website LIKE '%acme-robotics.com%'",
                        ResultType: 'simple',
                    },
                ],
            });
            assert.equal(
                noAccessGql.data?.RunViews?.[0]?.Success,
                false,
                'GraphQL RunViews must deny MJ: Companies for NoAccess user'
            );

            const powerReadGql = await execGraphQL(gqlServer.url, powerUser.Email, runViewsGql, {
                input: [
                    {
                        EntityName: 'MJ: Companies',
                        ExtraFilter: "Website LIKE '%acme-robotics.com%'",
                        ResultType: 'simple',
                    },
                ],
            });
            assert.equal(powerReadGql.data?.RunViews?.[0]?.Success, true);
            assert.equal(powerReadGql.data?.RunViews?.[0]?.Results?.length, 1);

            const updateCompanyMutation = `
                mutation UpdateMJCompany($input: UpdateMJCompanyInput!) {
                    UpdateMJCompany(input: $input) {
                        ID
                        Description
                    }
                }
            `;
            const readerMutGql = await execGraphQL(gqlServer.url, readerUser.Email, updateCompanyMutation, {
                input: {
                    ID: BROWSER_EXTENSION_WORLD.companies[0].ID,
                    Description: 'Unauthorized GraphQL mutation by Reader',
                },
            });
            assert.ok(
                Array.isArray(readerMutGql.errors) && readerMutGql.errors.length > 0,
                'GraphQL UpdateMJCompany must reject Reader without CanUpdate permission'
            );

            const gqlUpdatedDesc = 'GraphQL-persisted description for Acme Robotics Corp (BX Seed).';
            const powerMutGql = await execGraphQL(gqlServer.url, powerUser.Email, updateCompanyMutation, {
                input: {
                    ID: BROWSER_EXTENSION_WORLD.companies[0].ID,
                    Description: gqlUpdatedDesc,
                },
            });
            assert.equal(powerMutGql.errors, undefined, `PowerUser GraphQL update failed: ${JSON.stringify(powerMutGql.errors)}`);
            assert.equal(powerMutGql.data?.UpdateMJCompany?.Description, gqlUpdatedDesc);
            recordAssertion('graphql-resolvers-auth-and-persistence-verified');
        } else {
            // Simulator unit-test path (retains createInMemoryBrowserExtensionWorldDb coverage without DB server)
            const permRows = await db.query(
                `SELECT ep.${col(p, 'EntityID')} AS "EntityID", ep.${col(p, 'RoleID')} AS "RoleID", ` +
                    `ep.${col(p, 'CanRead')} AS "CanRead", ep.${col(p, 'CanCreate')} AS "CanCreate", ` +
                    `ep.${col(p, 'CanUpdate')} AS "CanUpdate", ep.${col(p, 'CanDelete')} AS "CanDelete" ` +
                    `FROM ${tbl(p, 'EntityPermission')} ep ` +
                    `WHERE ep.${col(p, 'EntityID')} = ${sqlLit(companiesEntityId)} AND ep.${col(p, 'RoleID')} IN (${BROWSER_EXTENSION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',')})`
            );
            const permsByRole = new Map(permRows.map((r) => [String(r.RoleID).toUpperCase(), r]));
            const toPerm = (roleIdx) => {
                const row = permsByRole.get(BROWSER_EXTENSION_WORLD.roles[roleIdx].ID.toUpperCase());
                const info = new EntityUserPermissionInfo();
                info.EntityID = companiesEntityId;
                info.CanRead = Boolean(row?.CanRead);
                info.CanCreate = Boolean(row?.CanCreate);
                info.CanUpdate = Boolean(row?.CanUpdate);
                info.CanDelete = Boolean(row?.CanDelete);
                return info;
            };
            const powerPerm = toPerm(0);
            const readerPerm = toPerm(1);
            const noAccessPerm = toPerm(2);
            assert.equal(powerPerm.CanRead, true);
            assert.equal(powerPerm.CanUpdate, true);
            assert.equal(readerPerm.CanRead, true);
            assert.equal(readerPerm.CanUpdate, false);
            assert.equal(noAccessPerm.CanRead, false);
            recordAssertion('entity-permission-boundary-verified');

            const noAccessAdapters = createSimulatorAdapters(db, p, noAccessPerm);
            engine.Configure({
                ContextRules: dbRules,
                EntityFacets: dbFacets,
                ViewRunner: noAccessAdapters.viewRunner,
                PersistenceAdapter: noAccessAdapters.persistenceAdapter,
            });
            const noAccessBraided = await engine.ResolveBraidedContext(acmeSnapshot);
            assert.equal(noAccessBraided.Matches.some((m) => m.Anchor.EntityName === 'MJ: Companies'), false);

            const readerAdapters = createSimulatorAdapters(db, p, readerPerm);
            engine.Configure({
                ViewRunner: readerAdapters.viewRunner,
                PersistenceAdapter: readerAdapters.persistenceAdapter,
            });
            const readerDeniedWrite = await engine.ApplyCaptureOrEnrichment({
                EntityName: 'MJ: Companies',
                RecordID: BROWSER_EXTENSION_WORLD.companies[0].ID,
                Diffs: [
                    {
                        FieldName: 'Description',
                        FieldLabel: 'Description',
                        CurrentEntityValue: BROWSER_EXTENSION_WORLD.companies[0].Description,
                        ExtractedPageValue: 'Unauthorized overwrite attempt',
                        Status: 'update',
                        SelectedForApply: true,
                    },
                ],
            });
            assert.equal(readerDeniedWrite.Success, false);

            const powerAdapters = createSimulatorAdapters(db, p, powerPerm);
            engine.Configure({
                ViewRunner: powerAdapters.viewRunner,
                PersistenceAdapter: powerAdapters.persistenceAdapter,
            });
            const braided = await engine.ResolveBraidedContext(acmeSnapshot);
            assert.equal(powerAdapters.dbRunViewsBatches.length, 2);
            const companyMatches = braided.Matches.filter((m) => m.Anchor.EntityName === 'MJ: Companies');
            assert.equal(companyMatches.length, 1);
            const companyMatch = companyMatches[0];
            assert.equal(companyMatch.Anchor.RecordDisplayName, 'Acme Robotics Corp (BX Seed)');
            const userMatch = braided.Matches.find((m) => m.Anchor.EntityName === 'MJ: Users');
            assert.ok(userMatch);
            assert.equal(userMatch.Anchor.RecordDisplayName, 'Jane Doe (BX PowerUser)');
            assert.ok(companyMatch.Facets.some((f) => f.HeaderTitle === 'Linked Company Conversations' && f.Items.length === 2));
            assert.ok(companyMatch.Facets.some((f) => f.HeaderTitle === 'Linked Company Artifacts' && f.Items.length === 1));
            assert.ok(userMatch.Facets.some((f) => f.HeaderTitle === 'Domain Policy Preferences' && f.Items.length === 1));
            assert.ok(userMatch.Facets.some((f) => f.HeaderTitle === 'Assigned Security Roles' && f.Items.length === 1));
            assert.ok(userMatch.Facets.some((f) => f.HeaderTitle === 'Assigned User Tasks' && f.Items.length === 2));

            const descDiff = companyMatch.FieldDiffs.find((d) => d.FieldName === 'Description');
            assert.ok(descDiff && descDiff.Status === 'update');
            const enrichRes = await engine.ApplyCaptureOrEnrichment({
                EntityName: 'MJ: Companies',
                RecordID: companyMatch.Anchor.RecordID,
                Diffs: [descDiff],
            });
            assert.equal(enrichRes.Success, true);
            recordAssertion('context-engine-2stage-braiding-verified');
        }

        // 6. Verify ControlModeCascade enterprise ceiling, SensitivePageGuard, and Handoff Coordinator
        const cascade = new ControlModeCascade();
        const clamped = cascade.Resolve({
            BrandDefaultBackend: 'debugger-cdp',
            UserRuntimeOverride: 'debugger-cdp',
            AgentAllowDebuggerCDP: false,
        });
        assert.equal(clamped.ActiveBackend, 'content-script');

        const guard = new SensitivePageGuard();
        assert.equal(guard.IsDomainBlocked('https://my.1password.com/vault'), true);
        assert.equal(
            guard.SanitizeFieldValue({ TagName: 'input', InputType: 'password', Value: 'secret-123' }),
            REDACTED_SENTINEL
        );

        ExtensionSessionHandoffCoordinator.Instance.Reset();
        ExtensionSessionHandoffCoordinator.Instance.Configure({
            ExtensionVersion: '6.3.0-edge.4',
            BrandSlug: 'mj-copilot',
        });
        const ack = await ExtensionSessionHandoffCoordinator.Instance.HandleExternalHandoffRequest({
            SessionID: 'sess-bx-world-1',
            ConversationID: 'conv-bx-world-1',
            AgentID: 'agent-sage',
            HostOrigin: 'https://central.example.com',
            Topology: 'topology-a-shared-daemon',
            RunPrivacyMode: 'EphemeralPayload',
        });
        assert.equal(ack.Accepted, true);
        assert.equal(ack.ZeroBlipGuaranteed, true);
        assert.equal(ack.RunPrivacyMode, 'EphemeralPayload');
        recordAssertion('security-ceiling-and-handoff-verified');

        // 6b. Multi-tenant MDM policy precedence, SupportPermissionLadder mutating-verb block, zero-DOM PreActSupervisorHook, and BrandProfileSchema
        assert.ok(BrandProfileSchema.PrivacyPolicyURL.Name === 'PrivacyPolicyURL');
        for (const bp of BROWSER_EXTENSION_WORLD.whiteLabelBrandProfiles) {
            const validated = ValidateBrandProfileSchema(bp);
            assert.equal(validated.BrandSlug, bp.BrandSlug, `White-label BrandProfile ${bp.BrandSlug} must validate`);
        }

        const acmePolicy = BROWSER_EXTENSION_WORLD.enterpriseManagedPolicies[0];
        const mdmResolved = cascade.Resolve({
            BrandDefaultBackend: 'debugger-cdp',
            UserRuntimeOverride: 'debugger-cdp',
            UserRequestedExposure: 'pixels',
            UserRequestedSupportPermission: 'ActSupervised',
            RequestedServerUrl: 'https://untrusted.example.com/graphql',
            BrandDefaultServerUrl: BROWSER_EXTENSION_WORLD.whiteLabelBrandProfiles[0].DefaultServerUrl,
            ManagedPolicy: acmePolicy,
        });
        assert.equal(mdmResolved.ManagedPolicyActive, true);
        assert.equal(mdmResolved.EffectiveSupportPermission, 'CoBrowseHighlight');
        assert.equal(mdmResolved.EffectiveExposure, 'state');
        assert.equal(mdmResolved.EffectiveServerUrl, acmePolicy.LockedServerUrl);
        assert.equal(mdmResolved.ServerUrlAllowed, false);
        assert.equal(mdmResolved.TenantOrganizationID, 'org-acme-001');

        const supervisedContexts = [];
        const channel = new LocalBrowserChannel();
        channel.SetManagedPolicy(acmePolicy);
        channel.SetRunPrivacyMode('EphemeralPayload');
        channel.SetAdapter({
            BackendMode: 'content-script',
            Navigate: async (url) => ({ Success: true, Data: { Url: url }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            GetPageState: async () => ({
                Success: true,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                Data: {
                    Url: 'https://acme-robotics.com/orders',
                    Title: 'Acme Robotics Orders <div>raw-html</div>',
                    Hostname: 'acme-robotics.com',
                    ViewportWidth: 1280,
                    ViewportHeight: 720,
                    InteractiveElements: [],
                    VisibleTextExcerpt: 'SENSITIVE DOM CONTENT SHOULD NOT LEAK',
                    OpenGraph: {},
                    SchemaOrgEntities: [],
                    MetaTags: {},
                    CapturedSignals: {},
                    IsAuthOrMfaScreen: false,
                    ActiveBackend: 'content-script',
                    CapturedAtIso: new Date().toISOString(),
                },
            }),
            ClickElement: async () => ({ Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            FillInput: async () => ({ Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            Scroll: async () => ({ Success: true, Data: { ScrollX: 0, ScrollY: 0 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            HighlightElement: async () => ({ Success: true, Data: { HighlightId: 'h1' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            ClearHighlights: async () => ({ Success: true, Data: { ClearedCount: 1 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            WaitForUserAction: async () => ({ Success: true, Data: { Completed: true, TriggeredBy: 'user' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            CaptureScreenshot: async () => ({ Success: true, Data: { Base64Jpeg: 'SECRET_PIXEL_BYTES' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            DetachDebugger: async () => {},
        });
        channel.SetPreActSupervisorHook((ctx) => {
            supervisedContexts.push(ctx);
            return { Allow: true };
        });

        const highlightRes = await channel.ApplyVerb(
            'HighlightElement',
            { selector: '#approve-btn', label: 'Review Order' },
            'agent'
        );
        assert.equal(highlightRes.Success, true);
        assert.equal(supervisedContexts.length, 1);
        const supSerialized = JSON.stringify(supervisedContexts[0]);
        assert.equal(supSerialized.includes('SENSITIVE DOM CONTENT'), false);
        assert.equal(supSerialized.includes('SECRET_PIXEL_BYTES'), false);
        assert.equal(supervisedContexts[0].Policy.RunPrivacyMode, 'EphemeralPayload');
        assert.equal(supervisedContexts[0].Policy.TenantOrganizationID, 'org-acme-001');

        const refusedClick = await channel.ApplyVerb(
            'ClickElement',
            { selector: '#approve-btn', approvedByUser: true },
            'user'
        );
        assert.equal(refusedClick.Success, false);
        assert.equal(refusedClick.ErrorCode, 'support_permission_mutating_blocked');
        assert.equal(SupportPermissionLadder.EvaluateVerb('FillInput', 'SeeOnly', { ApprovedByUser: true }).Allowed, false);

        const craftedCascade = cascade.Resolve({
            UserRequestedSupportPermission: 'crafted-bypass',
            ManagedPolicy: { LockedSupportPermissionCeiling: 'Disabled' },
        });
        assert.equal(craftedCascade.EffectiveSupportPermission, 'Disabled');
        const malformedMdm = cascade.Resolve({
            UserRequestedSupportPermission: 'ActSupervised',
            UserRequestedExposure: 'pixels',
            ManagedPolicy: {
                LockedSupportPermissionCeiling: 'DISABLED',
                LockedExposureCeiling: 'NONE',
            },
        });
        assert.equal(malformedMdm.EffectiveSupportPermission, 'Disabled');
        assert.equal(malformedMdm.EffectiveExposure, 'none');

        const approvalChannel = new LocalBrowserChannel();
        approvalChannel.SetSupportPermissionPolicy({
            UserRequestedLevel: 'ActWithApproval',
            OrgCeilingLevel: 'ActWithApproval',
        });
        let agentClickExecuted = false;
        approvalChannel.SetAdapter({
            BackendMode: 'content-script',
            Navigate: async (url) => ({ Success: true, Data: { Url: url }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            GetPageState: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            ClickElement: async () => {
                agentClickExecuted = true;
                return { Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false };
            },
            FillInput: async () => ({ Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            Scroll: async () => ({ Success: true, Data: { ScrollX: 0, ScrollY: 0 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            HighlightElement: async () => ({ Success: true, Data: { HighlightId: 'h1' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            ClearHighlights: async () => ({ Success: true, Data: { ClearedCount: 1 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            WaitForUserAction: async () => ({ Success: true, Data: { Completed: true, TriggeredBy: 'user' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            CaptureScreenshot: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false }),
            DetachDebugger: async () => {},
        });
        const selfApprovalRaw = await approvalChannel.ApplyAgentTool(
            'ClickElement',
            JSON.stringify({ selector: '#confirm', approvedByUser: true })
        );
        assert.equal(JSON.parse(selfApprovalRaw).success, false);
        assert.equal(agentClickExecuted, false);
        recordAssertion('mdm-ladder-supervisor-and-brand-schema-verified');

        // 7. Verify Playwright-free @memberjunction/computer-use/browser-probe exports after merge
        assert.equal(typeof INTERACTIVITYPROBE, 'function');
        assert.equal(typeof ELEMENTATPOINTPROBE, 'function');
        const el = MapRawToInteractiveElement(
            {
                role: 'treeitem',
                name: 'Accounts',
                xpath: '/html/body[1]/nav[1]/div[2]',
                scope: 'navigation:Data Explorer',
                value: null,
                x: 12,
                y: 48,
                width: 140,
                height: 28,
                scrollable: false,
                disabled: false,
            },
            0
        );
        const target = new TraceTarget();
        target.Role = 'treeitem';
        target.Name = 'Accounts';
        target.Scope = 'navigation:Data Explorer';
        const heal = ReresolveTarget(target, [el]);
        assert.equal(ShouldAcceptHeal(heal.confidence), true);
        recordAssertion('computer-use-browser-probe-parity-verified');

        return {
            check: 'browser-extension-context',
            platform: p,
            mode: isSimulator ? 'simulator' : 'production-provider-and-graphql',
            passed: true,
            seedRunTag: BROWSER_EXTENSION_WORLD.seedRunTag,
            seededRecordCount: countSeededBrowserExtensionWorldRecords(),
            assertionsCount: assertions.length,
            assertions,
        };
    } finally {
        BrowserContextEngine.Instance.Configure({
            ContextRules: originalRules,
            EntityFacets: originalFacets,
            ViewRunner: new MJRunViewBatchAdapter(),
            PersistenceAdapter: new MJMetadataPersistenceAdapter(),
        });
        if (gqlServer) {
            await gqlServer.close();
        }
        await cleanup();
        if (!isSimulator && db) {
            await db.close();
        }
        if (bootCtx) {
            await bootCtx.ClosePool();
        }
    }
}
