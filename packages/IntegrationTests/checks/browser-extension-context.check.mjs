import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
    BROWSER_EXTENSION_WORLD,
    countSeededBrowserExtensionWorldRecords,
} from '../world/browser-extension-world.mjs';
import { EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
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

export async function runBrowserExtensionContextCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const originalRules = [...BrowserContextEngine.Instance.GetContextRules()];
    const originalFacets = [...BrowserContextEngine.Instance.GetEntityFacets()];

    const cleanup = async () => {
        const settingIds = BROWSER_EXTENSION_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = BROWSER_EXTENSION_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = BROWSER_EXTENSION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const companyIds = BROWSER_EXTENSION_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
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
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Companies', 'MJ: AI Agent Channels', 'MJ: User Settings')`
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: Companies'), 'MJ: Companies entity must exist');
        assert.ok(entityByName.has('MJ: AI Agent Channels'), 'MJ: AI Agent Channels entity must exist');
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

        // 3. Seed realistic multi-entity world (companies, roles, entity permissions, users, user settings)
        for (const c of BROWSER_EXTENSION_WORLD.companies) {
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
        recordAssertion('multi-entity-world-seeded');

        // 4. Verify EntityUserPermissionInfo boundary across PowerUser, Reader, and NoAccess roles
        const permRows = await db.query(
            `SELECT ep.${col(p, 'EntityID')} AS "EntityID", ep.${col(p, 'RoleID')} AS "RoleID", ` +
                `ep.${col(p, 'CanRead')} AS "CanRead", ep.${col(p, 'CanCreate')} AS "CanCreate", ` +
                `ep.${col(p, 'CanUpdate')} AS "CanUpdate", ep.${col(p, 'CanDelete')} AS "CanDelete" ` +
                `FROM ${tbl(p, 'EntityPermission')} ep ` +
                `WHERE ep.${col(p, 'EntityID')} = ${sqlLit(companiesEntityId)} AND ep.${col(p, 'RoleID')} IN (${BROWSER_EXTENSION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',')})`
        );
        const permsByRole = new Map(permRows.map((r) => [String(r.RoleID).toUpperCase(), r]));
        const powerRolePerm = permsByRole.get(BROWSER_EXTENSION_WORLD.roles[0].ID.toUpperCase());
        const powerPerm = new EntityUserPermissionInfo();
        powerPerm.EntityID = companiesEntityId;
        powerPerm.CanRead = Boolean(powerRolePerm?.CanRead);
        powerPerm.CanCreate = Boolean(powerRolePerm?.CanCreate);
        powerPerm.CanUpdate = Boolean(powerRolePerm?.CanUpdate);
        powerPerm.CanDelete = Boolean(powerRolePerm?.CanDelete);

        const noAccessRolePerm = permsByRole.get(BROWSER_EXTENSION_WORLD.roles[2].ID.toUpperCase());
        const noAccessPerm = new EntityUserPermissionInfo();
        noAccessPerm.EntityID = companiesEntityId;
        noAccessPerm.CanRead = Boolean(noAccessRolePerm?.CanRead);
        noAccessPerm.CanCreate = false;
        noAccessPerm.CanUpdate = false;
        noAccessPerm.CanDelete = false;
        assert.equal(powerPerm.CanRead, true);
        assert.equal(powerPerm.CanUpdate, true);
        assert.equal(noAccessPerm.CanRead, false, 'NoAccess role must remain fail-closed');
        recordAssertion('entity-permission-boundary-verified');

        // 5. Verify BrowserContextEngine 2-stage batched RunViews braiding & DB-backed persistence
        //    against real seeded DB tables (Company, User, UserSetting, UserRole) & permissions
        const dbRunViewsBatches = [];
        const extractQuotedValue = (filter, regex) => {
            const match = typeof filter === 'string' ? filter.match(regex) : null;
            return match ? match[1] : '';
        };
        const createDbBackedViewRunner = (companyPerm) => ({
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
                    results.push({ Success: true, TotalRowCount: 0, Results: [] });
                }
                return results;
            },
        });
        const createDbBackedPersistenceAdapter = (companyPerm) => ({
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
        });

        const acmeSnapshot = {
            Url: 'https://acme-robotics.example.com/platform/robotics-overview',
            Title: 'Acme Robotics Corp - Autonomous Logistics Platform',
            Hostname: 'acme-robotics.example.com',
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

        const engine = BrowserContextEngine.Instance;
        const dbRules = [
            {
                Name: 'DB Company Website -> MJ: Companies',
                UrlPattern: '*://*.example.com/*',
                Signals: [{ Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
                TargetEntityName: 'MJ: Companies',
                LookupFilterTemplate: "Website LIKE '%{{HostnameRoot}}%'",
                CustomExtractorClass: 'StandardPageExtractor',
                AllowCreateIfUnmatched: false,
                Priority: 10,
            },
            {
                Name: 'DB Active Portal User -> MJ: Users',
                UrlPattern: '*://acme-robotics.example.com/*',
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
        ];

        // 5a. Fail-closed NoAccess boundary against real DB queries
        engine.Configure({
            ContextRules: dbRules,
            EntityFacets: dbFacets,
            ViewRunner: createDbBackedViewRunner(noAccessPerm),
            PersistenceAdapter: createDbBackedPersistenceAdapter(noAccessPerm),
        });
        const noAccessBraided = await engine.ResolveBraidedContext(acmeSnapshot);
        assert.equal(
            noAccessBraided.Matches.some((m) => m.Anchor.EntityName === 'MJ: Companies'),
            false,
            'NoAccess principal must not receive MJ: Companies rows from DB'
        );

        // 5b. Reader role reads MJ: Companies from DB, but write enrichment must be rejected
        const readerRolePerm = permsByRole.get(BROWSER_EXTENSION_WORLD.roles[1].ID.toUpperCase());
        const readerPerm = new EntityUserPermissionInfo();
        readerPerm.EntityID = companiesEntityId;
        readerPerm.CanRead = Boolean(readerRolePerm?.CanRead);
        readerPerm.CanCreate = Boolean(readerRolePerm?.CanCreate);
        readerPerm.CanUpdate = Boolean(readerRolePerm?.CanUpdate);
        readerPerm.CanDelete = Boolean(readerRolePerm?.CanDelete);
        assert.equal(readerPerm.CanRead, true);
        assert.equal(readerPerm.CanUpdate, false);

        engine.Configure({
            ViewRunner: createDbBackedViewRunner(readerPerm),
            PersistenceAdapter: createDbBackedPersistenceAdapter(readerPerm),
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
        assert.equal(readerDeniedWrite.Success, false, 'Read-only principal must be denied Company UPDATE');

        // 5c. PowerUser runs 2-stage batched braiding against real DB tables & persists Description enrichment
        dbRunViewsBatches.length = 0;
        engine.Configure({
            ViewRunner: createDbBackedViewRunner(powerPerm),
            PersistenceAdapter: createDbBackedPersistenceAdapter(powerPerm),
        });
        const braided = await engine.ResolveBraidedContext(acmeSnapshot);
        assert.equal(dbRunViewsBatches.length, 2, 'DB context braiding must batch into exactly 2 RunViews calls');
        const companyMatch = braided.Matches.find((m) => m.Anchor.EntityName === 'MJ: Companies');
        const userMatch = braided.Matches.find((m) => m.Anchor.EntityName === 'MJ: Users');
        assert.ok(companyMatch, 'MJ: Companies match must come from seeded DB row');
        assert.equal(companyMatch.Anchor.RecordDisplayName, 'Acme Robotics Corp (BX Seed)');
        assert.ok(userMatch, 'MJ: Users match must come from seeded DB row');
        assert.equal(userMatch.Anchor.RecordDisplayName, 'Jane Doe (BX PowerUser)');
        assert.ok(
            userMatch.Facets.some((f) => f.HeaderTitle === 'Domain Policy Preferences' && f.Items.length === 1),
            'Seeded UserSetting facet must resolve from DB'
        );
        assert.ok(
            userMatch.Facets.some((f) => f.HeaderTitle === 'Assigned Security Roles' && f.Items.length === 1),
            'Seeded UserRole facet must resolve from DB'
        );

        const descDiff = companyMatch.FieldDiffs.find((d) => d.FieldName === 'Description');
        assert.ok(descDiff && descDiff.Status === 'update', 'Expected Description diff against seeded DB row');
        const enrichRes = await engine.ApplyCaptureOrEnrichment({
            EntityName: 'MJ: Companies',
            RecordID: companyMatch.Anchor.RecordID,
            Diffs: [descDiff],
        });
        assert.equal(enrichRes.Success, true, 'PowerUser must persist Company enrichment to DB');

        const updatedRows = await db.query(
            `SELECT ${col(p, 'Description')} AS "Description" FROM ${tbl(p, 'Company')} ` +
                `WHERE ${col(p, 'ID')} = ${sqlLit(companyMatch.Anchor.RecordID)}`
        );
        assert.equal(
            updatedRows[0]?.Description,
            'Enriched live site description for Acme Robotics Corp (BX Seed).',
            'Company Description update must persist in DB'
        );
        recordAssertion('context-engine-2stage-braiding-verified');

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

        // SupportPermissionLadder + LocalBrowserChannel.ApplyVerb deterministic mutating-verb block & zero-DOM PreActSupervisorHook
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
                    Url: 'https://acme-robotics.example.com/orders',
                    Title: 'Acme Robotics Orders <div>raw-html</div>',
                    Hostname: 'acme-robotics.example.com',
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

        // Under CoBrowseHighlight ceiling, HighlightElement passes supervisor (zero DOM/pixel), while ClickElement is refused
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

        // Fail-closed MDM ceilings & rejection of untrusted agent self-approval in ActWithApproval mode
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
        });
        await cleanup();
        if (!dbOverride) {
            await db.close();
        }
    }
}
