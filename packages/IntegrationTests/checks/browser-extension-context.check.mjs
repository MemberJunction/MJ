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

        // 5. Verify BrowserContextEngine 2-stage batched RunViews braiding against seeded People + Facets
        const runViewsBatches = [];
        const engine = BrowserContextEngine.Instance;
        engine.Configure({
            ViewRunner: {
                RunViews: async (params) => {
                    runViewsBatches.push(params.length);
                    return params.map((req) => {
                        if (req.EntityName === 'People') {
                            return { Success: true, TotalRowCount: 1, Results: [BROWSER_EXTENSION_WORLD.people[0]] };
                        }
                        if (req.EntityName === 'Job Applications') {
                            return { Success: true, TotalRowCount: 1, Results: BROWSER_EXTENSION_WORLD.facets.jobApplications };
                        }
                        if (req.EntityName === 'Assessments') {
                            return { Success: true, TotalRowCount: 1, Results: BROWSER_EXTENSION_WORLD.facets.assessments };
                        }
                        if (req.EntityName === 'Memberships') {
                            return { Success: true, TotalRowCount: 1, Results: BROWSER_EXTENSION_WORLD.facets.memberships };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                },
            },
            PersistenceAdapter: {
                CreateRecord: async () => ({ Success: true, RecordID: 'new-bx-record' }),
                UpdateRecord: async () => ({ Success: true }),
            },
        });

        const braided = await engine.ResolveBraidedContext({
            Url: 'https://www.linkedin.com/in/Jane-Doe-BX-Seed/?trk=nav',
            Title: 'Jane Doe - SVP of Platform Engineering - Acme Robotics Corp | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1440,
            ViewportHeight: 900,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Jane Doe SVP of Platform Engineering at Acme Robotics Corp',
            OpenGraph: { 'og:title': 'Jane Doe - SVP of Platform Engineering - Acme Robotics Corp | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { location: 'Chicago, IL' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });
        assert.equal(runViewsBatches.length, 2, 'Context braiding must batch into exactly 2 RunViews calls');
        assert.equal(braided.Matches.length, 1);
        assert.equal(braided.Matches[0].Anchor.RecordDisplayName, 'Jane Doe');
        assert.ok(braided.Matches[0].Facets.some((f) => f.HeaderTitle === 'ATS Job Applications'));
        assert.ok(braided.Matches[0].Facets.some((f) => f.HeaderTitle === 'Caliber Assessments'));
        assert.ok(braided.Matches[0].Facets.some((f) => f.HeaderTitle === 'Association Memberships'));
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
        await cleanup();
        if (!dbOverride) {
            await db.close();
        }
    }
}
