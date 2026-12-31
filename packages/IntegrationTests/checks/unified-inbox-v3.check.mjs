import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

import {
    BaseEntity,
    CompositeKey,
    RunView,
    ServerOperationScopeManager,
    SetProvider,
} from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import {
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '../../PostgreSQLDataProvider/dist/index.js';
import {
    SQLServerDataProvider,
    SQLServerProviderConfigData,
    setupSQLServerClient,
} from '../../SQLServerDataProvider/dist/index.js';
import '../../ServerBootstrapLite/dist/index.js';
import {
    EscapeSQLString,
    MJGlobal,
    RegisterClass,
    UUIDsEqual,
} from '../../MJGlobal/dist/index.js';
import { BaseAction } from '../../Actions/Engine/dist/index.js';
import { GetAPIKeyEngine } from '../../APIKeys/Engine/dist/index.js';
import {
    AppendLocalJsonItems,
    LocalJsonCommunicationProvider,
    MJ_MOCK_COMM_DIR_ENV,
} from '../../Communication/engine/dist/index.js';
import {
    BaseInboxAgentExtension,
    ComputeAudienceHash,
    CreateTextQuoteAnchor,
    DeterministicT0Resolver,
    INBOX_HMAC_SECRET_ENV,
    InboxAIService,
    InboxChannelRegistry,
    InboxService,
    LoadAndResolveEffectiveInboxPolicy,
    LoadInboxServer,
    ResolveEffectiveInboxPolicy,
    RunInInboxServerWriteScope,
} from '../../Communication/inbox-server/dist/index.js';
import {
    buildLoomAppendItems,
    loadUnifiedInboxFixture,
    UNIFIED_INBOX_FIXTURE_PATH,
    UNIFIED_INBOX_WORLD,
} from '../world/unified-inbox-world.mjs';

LoadInboxServer();

const DETERMINISTIC_TEST_HMAC_SECRET = 'it-unified-inbox-v3-deterministic-hmac-secret';
const TIMELINE_EXTENSION_DRIVER_CLASS = 'ITUnifiedInboxTimelineExtension';

const extensionEventTimeline = [];

class ITUnifiedInboxTimelineExtension extends BaseInboxAgentExtension {
    get DriverClass() {
        return TIMELINE_EXTENSION_DRIVER_CLASS;
    }
    get UISlots() {
        return ['TopBannerSlot'];
    }
    get SubscribedEvents() {
        return ['MessageArrived'];
    }
    async GetSlotContribution() {
        return null;
    }
    async OnInboxEvent(_principal, event) {
        extensionEventTimeline.push({
            stage: 'agent-extension',
            eventName: event.EventName,
            messageId: event.MessageID ?? null,
        });
    }
}
RegisterClass(BaseInboxAgentExtension, TIMELINE_EXTENSION_DRIVER_CLASS)(ITUnifiedInboxTimelineExtension);

async function createRealPlatformProvider() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const coreSchema = (process.env.MJ_CORE_SCHEMA ?? '__mj').trim() || '__mj';

    if (platform === 'postgresql') {
        const host = process.env.PG_HOST || process.env.DB_HOST || '127.0.0.1';
        const port = Number(process.env.PG_PORT || process.env.DB_PORT || 5432);
        const database = process.env.PG_DATABASE || process.env.DB_DATABASE;
        const user = process.env.PG_USERNAME || process.env.DB_USERNAME || 'postgres';
        const password = process.env.PG_PASSWORD || process.env.DB_PASSWORD;
        assert.ok(database, 'PG_DATABASE or DB_DATABASE must be configured');

        const cfg = new PostgreSQLProviderConfigData(
            {
                Host: host,
                Port: port,
                Database: database,
                User: user,
                Password: password,
                MJCoreSchemaName: coreSchema,
            },
            coreSchema,
            60,
            undefined,
            undefined,
            true,
        );
        cfg.RLSEnforcementRolloutConfig = { Mode: 'sensitive' };
        const provider = new PostgreSQLDataProvider();
        const ok = await provider.Config(cfg);
        assert.equal(ok, true, 'PostgreSQLDataProvider.Config must succeed');
        return {
            platform,
            provider,
            async close() {
                if (typeof provider.Dispose === 'function') {
                    await provider.Dispose();
                }
            },
        };
    }

    const host = process.env.DB_HOST || '127.0.0.1';
    const port = Number(process.env.DB_PORT || 1433);
    const database = process.env.DB_DATABASE;
    const user = process.env.DB_USERNAME;
    const password = process.env.DB_PASSWORD;
    assert.ok(database, 'DB_DATABASE must be configured');

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const pool = await new mssql.ConnectionPool({
        server: host,
        port,
        database,
        user,
        password,
        options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    const cfg = new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false);
    cfg.RLSEnforcementRolloutConfig = { Mode: 'sensitive' };
    const provider = await setupSQLServerClient(cfg, { awaitDeferred: true });
    return {
        platform: 'sqlserver',
        provider,
        async close() {
            await pool.close();
        },
    };
}

async function saveTrackedEntity(provider, user, entityName, fields, tracker) {
    const ent = await provider.GetEntityObject(entityName, user);
    ent.NewRecord();
    for (const [k, v] of Object.entries(fields)) {
        ent[k] = v;
    }
    const ok = await ent.Save();
    assert.equal(ok, true, `Failed to save ${entityName}: ${ent.LatestResult?.CompleteMessage ?? 'unknown'}`);
    tracker(entityName, ent.ID);
    return ent;
}

async function upsertById(provider, user, entityName, id, fields, tracker) {
    const ent = await provider.GetEntityObject(entityName, user);
    const loaded = await ent.Load(id);
    if (!loaded) {
        ent.NewRecord();
        ent.ID = id;
    }
    for (const [k, v] of Object.entries(fields)) {
        ent[k] = v;
    }
    const ok = await ent.Save();
    assert.equal(ok, true, `Failed to upsert ${entityName} (${id}): ${ent.LatestResult?.CompleteMessage ?? 'unknown'}`);
    if (!loaded) {
        tracker(entityName, ent.ID);
    }
    return ent;
}

async function routeOp(provider, user, operationKey, input) {
    const result = await provider.RouteOperation(operationKey, input, { user });
    assert.equal(
        result.Success,
        true,
        `RO-3 ${operationKey} transport failed: ${result.ErrorMessage ?? result.ResultCode ?? 'unknown'}`,
    );
    return result.Output;
}

/**
 * Live MJAPI GraphQL RO-3 wire probe against `http://127.0.0.1:${GRAPHQL_PORT}/`.
 * Verifies fail-closed unauthenticated rejection AND real authenticated HTTP GraphQL
 * `ExecuteRemoteOperation` round-trips for `Inbox.ListChannels`, `Inbox.ListThreads`,
 * and `Inbox.GetEffectiveGovernancePolicy`.
 */
export async function probeLiveMjApiGraphQL(options = {}) {
    const port = Number(options.port ?? process.env.GRAPHQL_PORT ?? 4135);
    const baseUrl = `http://127.0.0.1:${port}`;
    const apiKey = options.apiKey ?? process.env.MJ_API_KEY ?? '';
    const userApiKey = options.userApiKey ?? process.env.MJ_USER_API_KEY ?? '';
    const requireAuthenticated = options.requireAuthenticated !== false;

    let healthOk = false;
    try {
        const res = await fetch(`${baseUrl}/healthcheck`, { signal: AbortSignal.timeout(2000) });
        healthOk = res.ok;
    } catch {
        healthOk = false;
    }
    if (!healthOk) {
        return { reached: false, authenticated: false, checked: [] };
    }

    const callGraphQlRo = async (operationKey, inputObj, extraHeaders = {}, allowHttpError = false) => {
        const query = `
            mutation RunInboxRO($input: ExecuteRemoteOperationInput!) {
                ExecuteRemoteOperation(input: $input) {
                    success
                    resultCode
                    outputJSON
                    errorMessage
                }
            }
        `;
        const resp = await fetch(`${baseUrl}/`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...extraHeaders },
            body: JSON.stringify({
                query,
                variables: {
                    input: {
                        operationKey,
                        inputJSON: JSON.stringify(inputObj),
                        invokeMode: 'Sync',
                    },
                },
            }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!allowHttpError) {
            assert.equal(resp.ok, true, `MJAPI HTTP status ${resp.status} for ${operationKey}`);
        }
        let body = null;
        try {
            body = await resp.json();
        } catch {
            body = null;
        }
        return { status: resp.status, ok: resp.ok, body };
    };

    const checked = [];

    // 1. Always verify unauthenticated requests are rejected fail-closed (HTTP 401/403 or GraphQL errors).
    const unauth = await callGraphQlRo('Inbox.ListChannels', {}, {}, true);
    const rejectedUnauth =
        unauth.status === 401 ||
        unauth.status === 403 ||
        (Array.isArray(unauth.body?.errors) && unauth.body.errors.length > 0);
    assert.equal(
        rejectedUnauth,
        true,
        `Unauthenticated GraphQL call must be rejected fail-closed (got status=${unauth.status}, body=${JSON.stringify(unauth.body)})`,
    );
    assert.notEqual(unauth.body?.data?.ExecuteRemoteOperation?.success, true);
    checked.push('graphql-ro3-fail-closed-unauthenticated');

    const authHeaders = apiKey
        ? { 'x-mj-api-key': apiKey }
        : userApiKey
          ? { 'x-api-key': userApiKey }
          : null;

    if (!authHeaders) {
        if (requireAuthenticated) {
            assert.fail(
                `Authenticated live MJAPI GraphQL checks require MJ_API_KEY (x-mj-api-key) or a user API key (x-api-key) on ${baseUrl}.`,
            );
        }
        return { reached: true, authenticated: false, checked };
    }

    // 2. Execute authenticated RO-3 GraphQL mutations over the wire.
    const { body: channelsResp } = await callGraphQlRo('Inbox.ListChannels', { IncludeInactive: true }, authHeaders);
    assert.ok(!channelsResp?.errors?.length, `GraphQL errors on Inbox.ListChannels: ${JSON.stringify(channelsResp?.errors)}`);
    assert.equal(channelsResp?.data?.ExecuteRemoteOperation?.success, true, JSON.stringify(channelsResp?.data));
    const channelsOut = JSON.parse(channelsResp?.data?.ExecuteRemoteOperation?.outputJSON || '{}');
    assert.ok(typeof channelsOut.ChannelTypesJSON === 'string', 'Inbox.ListChannels must return ChannelTypesJSON');
    checked.push('graphql-ro3-Inbox.ListChannels');

    const { body: threadsResp } = await callGraphQlRo('Inbox.ListThreads', { Limit: 25 }, authHeaders);
    assert.ok(!threadsResp?.errors?.length, `GraphQL errors on Inbox.ListThreads: ${JSON.stringify(threadsResp?.errors)}`);
    assert.equal(threadsResp?.data?.ExecuteRemoteOperation?.success, true, JSON.stringify(threadsResp?.data));
    const threadsOut = JSON.parse(threadsResp?.data?.ExecuteRemoteOperation?.outputJSON || '{}');
    assert.ok(typeof threadsOut.ThreadsJSON === 'string', 'Inbox.ListThreads must return ThreadsJSON');
    checked.push('graphql-ro3-Inbox.ListThreads');

    const { body: policyResp } = await callGraphQlRo('Inbox.GetEffectiveGovernancePolicy', {}, authHeaders);
    assert.ok(
        !policyResp?.errors?.length,
        `GraphQL errors on Inbox.GetEffectiveGovernancePolicy: ${JSON.stringify(policyResp?.errors)}`,
    );
    assert.equal(policyResp?.data?.ExecuteRemoteOperation?.success, true, JSON.stringify(policyResp?.data));
    const policyOut = JSON.parse(policyResp?.data?.ExecuteRemoteOperation?.outputJSON || '{}');
    assert.ok(
        typeof policyOut.EffectivePolicyJSON === 'string',
        'Inbox.GetEffectiveGovernancePolicy must return EffectivePolicyJSON',
    );
    checked.push('graphql-ro3-Inbox.GetEffectiveGovernancePolicy');

    return { reached: true, authenticated: true, checked };
}

/**
 * Full end-to-end deterministic integration check for MemberJunction Unified Inbox v3
 * against the live isolated database (`MJ_SWF_UnifiedInbox_20261224` or PostgreSQL).
 *
 * Exercises all 7 required domains + Loom Continuous Append-Sync with 0 skips and
 * complete FK-safe teardown in `finally`.
 */
export async function runUnifiedInboxV3LiveCheck(options = {}) {
    const prevMockDir = process.env[MJ_MOCK_COMM_DIR_ENV];
    const prevHmac = process.env[INBOX_HMAC_SECRET_ENV];
    const prevEncKey = process.env.MJ_BASE_ENCRYPTION_KEY;
    const tempMockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-uibx-it-'));
    const fixtureFileCopy = path.join(
        tempMockDir,
        LocalJsonCommunicationProvider.SanitizeMailboxFilename(UNIFIED_INBOX_WORLD.principals.exec.Email),
    );
    fs.copyFileSync(UNIFIED_INBOX_FIXTURE_PATH, fixtureFileCopy);

    process.env[MJ_MOCK_COMM_DIR_ENV] = tempMockDir;
    process.env[INBOX_HMAC_SECRET_ENV] = prevHmac || DETERMINISTIC_TEST_HMAC_SECRET;
    if (!prevEncKey) {
        process.env.MJ_BASE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    }

    const conn = await createRealPlatformProvider();
    const { provider, platform } = conn;
    const assertions = [];
    const record = (name) => assertions.push(name);

    const createdRecords = [];
    const trackedKeys = new Set();
    const track = (entityName, id) => {
        if (!id) return;
        const key = `${entityName}::${String(id).toLowerCase()}`;
        if (trackedKeys.has(key)) return;
        trackedKeys.add(key);
        createdRecords.push({ entityName, id: String(id) });
    };

    const restoreActions = [];
    let systemUser = null;
    let collabConvEntity = null;
    let mintedProbeApiKeyId = null;

    try {
        SetProvider(provider);
        await UserCache.Instance.Refresh(provider);

        // The seeded system user first: another check on the same database can leave its own Owner behind
        systemUser =
            UserCache.Instance?.GetSystemUser() ??
            UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
            UserCache.Instance?.Users?.find((u) => u.IsActive) ??
            provider.CurrentUser;
        assert.ok(systemUser, 'Active Owner/System user is required in DB');

        const rv = RunView.FromMetadataProvider(provider);

        // =====================================================================
        // 0. VERIFY METADATA & SEED ISOLATED WORLD RECORDS
        // =====================================================================
        const [rolesRes, ucaTypeRes, chLocalRes, chCollabRes, resolverRes, promptTypeRes, promptCatRes, defaultOrgPolRes, actionRes] =
            await rv.RunViews(
                [
                    { EntityName: 'MJ: Roles', ExtraFilter: "Name IN ('UI', 'Developer')", ResultType: 'simple' },
                    { EntityName: 'MJ: User Connected Account Types', ExtraFilter: "Code = 'microsoft365'", MaxRows: 1, ResultType: 'simple' },
                    {
                        EntityName: 'MJ: Inbox Channel Types',
                        ExtraFilter: "DriverClass = 'LocalJsonMultiSource'",
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    {
                        EntityName: 'MJ: Inbox Channel Types',
                        ExtraFilter: "DriverClass = 'MJCollaboration'",
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    {
                        EntityName: 'MJ: Inbox Entity Resolvers',
                        ExtraFilter: "DriverClass = 'DeterministicT0'",
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    { EntityName: 'MJ: AI Prompt Types', MaxRows: 1, ResultType: 'simple' },
                    { EntityName: 'MJ: AI Prompt Categories', MaxRows: 1, ResultType: 'simple' },
                    {
                        EntityName: 'MJ: Inbox Governance Policies',
                        ExtraFilter: "ScopeLevel = 'Organization' AND IsActive = 1",
                        ResultType: 'entity_object',
                    },
                    {
                        EntityName: 'MJ: Actions',
                        ExtraFilter: "Name = 'Send Inbox Message'",
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                ],
                systemUser,
            );

        assert.equal(chLocalRes.Success && chLocalRes.Results.length === 1, true, 'LocalJsonMultiSource channel type must exist in DB');
        assert.equal(chCollabRes.Success && chCollabRes.Results.length === 1, true, 'MJCollaboration channel type must exist in DB');
        assert.equal(resolverRes.Success && resolverRes.Results.length === 1, true, 'DeterministicT0 entity resolver must exist in DB');
        assert.equal(ucaTypeRes.Success && ucaTypeRes.Results.length === 1, true, 'microsoft365 UCA type must exist in DB');
        assert.equal(actionRes.Success && actionRes.Results.length === 1, true, 'Send Inbox Message action must exist in DB');

        const uiRole = rolesRes.Results.find((r) => r.Name === 'UI');
        assert.ok(uiRole, 'UI role must exist');
        const m365UcaTypeId = ucaTypeRes.Results[0].ID;
        const chLocal = chLocalRes.Results[0];
        const t0Resolver = resolverRes.Results[0];
        const sendInboxActionId = actionRes.Results[0].ID;

        // Temporarily activate LocalJsonMultiSource and bind microsoft365 UCA type for auto-discovery proof
        const origChLocalActive = chLocal.IsActive;
        const origChLocalUcaTypeId = chLocal.UserConnectedAccountTypeID;
        chLocal.IsActive = true;
        chLocal.UserConnectedAccountTypeID = m365UcaTypeId;
        assert.equal(await chLocal.Save(), true, chLocal.LatestResult?.CompleteMessage);
        restoreActions.push(async () => {
            chLocal.IsActive = origChLocalActive;
            chLocal.UserConnectedAccountTypeID = origChLocalUcaTypeId;
            await chLocal.Save();
        });

        // Temporarily disable stock org policies so our deterministic 3-tier world policy governs cleanly
        for (const existingOrg of defaultOrgPolRes.Results) {
            if (UUIDsEqual(existingOrg.ID, UNIFIED_INBOX_WORLD.governancePolicies.OrgPolicyID)) continue;
            const prevActive = existingOrg.IsActive;
            existingOrg.IsActive = false;
            assert.equal(await existingOrg.Save(), true, existingOrg.LatestResult?.CompleteMessage);
            restoreActions.push(async () => {
                existingOrg.IsActive = prevActive;
                await existingOrg.Save();
            });
        }

        // Temporarily add MJ: Companies to DeterministicT0 resolver targets. Scan mode matches company names in the
        // message text; by default a target with a domain field is only looked up by the participants' domains and names.
        const origT0Config = t0Resolver.ConfigurationJSON;
        t0Resolver.ConfigurationJSON = JSON.stringify({
            RequireLiveReadAccess: true,
            DefaultConfidence: 0.9,
            MinTokenLength: 3,
            Targets: [
                { EntityName: 'MJ: Companies', DisplayField: 'Name', CodeField: 'Domain', MatchMode: 'Scan' },
                { EntityName: 'MJ: Users', DisplayField: 'Name', CodeField: 'Email' },
            ],
        });
        assert.equal(await t0Resolver.Save(), true, t0Resolver.LatestResult?.CompleteMessage);
        restoreActions.push(async () => {
            t0Resolver.ConfigurationJSON = origT0Config;
            await t0Resolver.Save();
        });

        // Seed Roles: Principal A governance role & Principal B restricted role
        const execRole = await upsertById(
            provider,
            systemUser,
            'MJ: Roles',
            UNIFIED_INBOX_WORLD.roles.execGovernanceRole.ID,
            {
                Name: UNIFIED_INBOX_WORLD.roles.execGovernanceRole.Name,
                Description: UNIFIED_INBOX_WORLD.roles.execGovernanceRole.Description,
            },
            track,
        );
        const restrictedRole = await upsertById(
            provider,
            systemUser,
            'MJ: Roles',
            UNIFIED_INBOX_WORLD.roles.restrictedAnalystRole.ID,
            {
                Name: UNIFIED_INBOX_WORLD.roles.restrictedAnalystRole.Name,
                Description: UNIFIED_INBOX_WORLD.roles.restrictedAnalystRole.Description,
            },
            track,
        );

        // Grant Restricted Analyst role Inbox read/access (mirroring UI RLS) while deliberately giving
        // ZERO read permission on MJ: Companies so Principal B fails live entity/RLS/FLS checks!
        const uiInboxPerms = await rv.RunView(
            {
                EntityName: 'MJ: Entity Permissions',
                ExtraFilter: `RoleID = '${EscapeSQLString(uiRole.ID)}'`,
                ResultType: 'simple',
            },
            systemUser,
        );
        const inboxEntityNames = new Set([
            'MJ: Inbox Channel Types',
            'MJ: Inbox Accounts',
            'MJ: Inbox Threads',
            'MJ: Inbox Messages',
            'MJ: Inbox Entity Links',
            'MJ: Inbox Governance Policies',
            'MJ: Inbox Rules',
            'MJ: Inbox Categories',
            'MJ: Inbox Entity Resolvers',
            'MJ: Inbox Promotion Sinks',
            'MJ: Inbox Agent Extensions',
            'MJ: Users',
        ]);
        const allowedEntityIds = new Set(
            [...inboxEntityNames]
                .map((n) => provider.EntityByName(n)?.ID?.toLowerCase())
                .filter(Boolean),
        );
        for (const permRow of uiInboxPerms.Results ?? []) {
            if (!allowedEntityIds.has(String(permRow.EntityID).toLowerCase())) continue;
            const existingPerm = await rv.RunView(
                {
                    EntityName: 'MJ: Entity Permissions',
                    ExtraFilter: `EntityID = '${EscapeSQLString(permRow.EntityID)}' AND RoleID = '${EscapeSQLString(restrictedRole.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                systemUser,
            );
            if (existingPerm.Results?.length) continue;
            await saveTrackedEntity(
                provider,
                systemUser,
                'MJ: Entity Permissions',
                {
                    EntityID: permRow.EntityID,
                    RoleID: restrictedRole.ID,
                    CanRead: permRow.CanRead,
                    CanCreate: permRow.CanCreate,
                    CanUpdate: permRow.CanUpdate,
                    CanDelete: permRow.CanDelete,
                    ReadRLSFilterID: permRow.ReadRLSFilterID ?? null,
                    CreateRLSFilterID: permRow.CreateRLSFilterID ?? null,
                    UpdateRLSFilterID: permRow.UpdateRLSFilterID ?? null,
                    DeleteRLSFilterID: permRow.DeleteRLSFilterID ?? null,
                },
                track,
            );
        }

        // Seed Principals A (Exec), B (Restricted Analyst), and Collaborator
        const seedUserWithRoles = async (spec, roleIds) => {
            const u = await upsertById(
                provider,
                systemUser,
                'MJ: Users',
                spec.ID,
                {
                    Name: spec.Name,
                    FirstName: spec.FirstName,
                    LastName: spec.LastName,
                    Email: spec.Email,
                    Type: spec.Type,
                    IsActive: true,
                },
                track,
            );
            for (const rid of roleIds) {
                const existingUr = await rv.RunView(
                    {
                        EntityName: 'MJ: User Roles',
                        ExtraFilter: `UserID = '${EscapeSQLString(u.ID)}' AND RoleID = '${EscapeSQLString(rid)}'`,
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                    systemUser,
                );
                if (!existingUr.Results?.length) {
                    await saveTrackedEntity(
                        provider,
                        systemUser,
                        'MJ: User Roles',
                        { UserID: u.ID, RoleID: rid },
                        track,
                    );
                }
            }
            return u;
        };

        await seedUserWithRoles(UNIFIED_INBOX_WORLD.principals.exec, [uiRole.ID, execRole.ID]);
        await seedUserWithRoles(UNIFIED_INBOX_WORLD.principals.restricted, [restrictedRole.ID]);
        await seedUserWithRoles(UNIFIED_INBOX_WORLD.principals.collaborator, [uiRole.ID]);

        // Refresh metadata & user cache so live EntityPermissions and UserRoles apply immediately
        await provider.Refresh();
        await UserCache.Instance.Refresh(provider);

        const execUser = await UserCache.Instance.FindUser({ ID: UNIFIED_INBOX_WORLD.principals.exec.ID });
        const restrictedUser = await UserCache.Instance.FindUser({ ID: UNIFIED_INBOX_WORLD.principals.restricted.ID });
        const collabUser = await UserCache.Instance.FindUser({ ID: UNIFIED_INBOX_WORLD.principals.collaborator.ID });
        assert.ok(execUser && restrictedUser && collabUser, 'Seeded principals must resolve from UserCache');

        // Seed confidential target record in MJ: Companies
        const companyEntity = provider.EntityByName(UNIFIED_INBOX_WORLD.confidentialTarget.EntityName);
        assert.ok(companyEntity, 'MJ: Companies entity metadata must exist');
        const targetCompany = await upsertById(
            provider,
            systemUser,
            UNIFIED_INBOX_WORLD.confidentialTarget.EntityName,
            UNIFIED_INBOX_WORLD.confidentialTarget.ID,
            {
                Name: UNIFIED_INBOX_WORLD.confidentialTarget.Name,
                Description: UNIFIED_INBOX_WORLD.confidentialTarget.Description,
                Domain: UNIFIED_INBOX_WORLD.confidentialTarget.Domain,
            },
            track,
        );

        // Seed custom Org & User triage prompt override records in MJ: AI Prompts
        const defaultTriagePromptRes = await rv.RunView(
            {
                EntityName: 'MJ: AI Prompts',
                ExtraFilter: "Name = 'Inbox: Categorize & Prioritize Message'",
                Fields: ['ID', 'TemplateID', 'TypeID', 'CategoryID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser,
        );
        const baseTemplateId = defaultTriagePromptRes.Results?.[0]?.TemplateID;
        assert.ok(baseTemplateId, 'Default Inbox triage prompt TemplateID must exist in DB');
        const promptTypeId = defaultTriagePromptRes.Results?.[0]?.TypeID ?? promptTypeRes.Results[0].ID;
        const promptCatId = defaultTriagePromptRes.Results?.[0]?.CategoryID ?? promptCatRes.Results[0]?.ID ?? null;
        await upsertById(
            provider,
            systemUser,
            'MJ: AI Prompts',
            UNIFIED_INBOX_WORLD.prompts.OrgTriagePromptID,
            {
                Name: UNIFIED_INBOX_WORLD.prompts.OrgTriagePromptName,
                Description: 'Org-level swappable triage prompt override for Unified Inbox IT.',
                TemplateID: baseTemplateId,
                TypeID: promptTypeId,
                CategoryID: promptCatId,
                Status: 'Active',
            },
            track,
        );
        await upsertById(
            provider,
            systemUser,
            'MJ: AI Prompts',
            UNIFIED_INBOX_WORLD.prompts.UserTriagePromptID,
            {
                Name: UNIFIED_INBOX_WORLD.prompts.UserTriagePromptName,
                Description: 'User-level swappable triage prompt override for Unified Inbox IT.',
                TemplateID: baseTemplateId,
                TypeID: promptTypeId,
                CategoryID: promptCatId,
                Status: 'Active',
            },
            track,
        );

        // Seed 3-tier monotonic governance policies: Org -> Role -> User
        // Org sets AllowExternalAutoSend=false, RequireApprovalForExternal=true, UndoWindowSeconds=10, EnableAITriage=false
        const orgPolicyEntity = await upsertById(
            provider,
            systemUser,
            'MJ: Inbox Governance Policies',
            UNIFIED_INBOX_WORLD.governancePolicies.OrgPolicyID,
            {
                Name: 'IT Org Governance Ceiling',
                ScopeLevel: 'Organization',
                Priority: 1,
                AllowExternalAutoSend: false,
                AllowInternalAutoSend: false,
                AllowAgentDrafting: true,
                RequireApprovalForExternal: true,
                MaxAutoSendsPerHour: 0,
                UndoWindowSeconds: 10,
                ReadDwellMs: 1500,
                BusyChatCollapseThreshold: 5,
                BodyRetentionDays: 90,
                EnableAITriage: false,
                DefaultTriagePromptID: UNIFIED_INBOX_WORLD.prompts.OrgTriagePromptID,
                // Off by default; Check 3a proves both the default and the confirmation step an org turns on here.
                ConfigJSON: JSON.stringify({
                    InternalDomains: UNIFIED_INBOX_WORLD.internalDomains,
                    RequireExternalSendConfirm: true,
                }),
                IsActive: true,
            },
            track,
        );
        await upsertById(
            provider,
            systemUser,
            'MJ: Inbox Governance Policies',
            UNIFIED_INBOX_WORLD.governancePolicies.RolePolicyID,
            {
                Name: 'IT Exec Role Policy',
                ScopeLevel: 'Role',
                RoleID: execRole.ID,
                Priority: 10,
                AllowExternalAutoSend: true, // MUST be clamped to false by Org ceiling!
                AllowInternalAutoSend: true,
                AllowAgentDrafting: true,
                RequireApprovalForExternal: false, // MUST stay true by Org OR floor!
                MaxAutoSendsPerHour: 25, // MUST be clamped to 0 by Org MIN!
                UndoWindowSeconds: 5, // MUST stay >= 10 by Org MAX!
                ReadDwellMs: 1200,
                BusyChatCollapseThreshold: 5,
                BodyRetentionDays: 90,
                EnableAITriage: true,
                IsActive: true,
            },
            track,
        );
        await upsertById(
            provider,
            systemUser,
            'MJ: Inbox Governance Policies',
            UNIFIED_INBOX_WORLD.governancePolicies.UserPolicyID,
            {
                Name: 'IT Exec User Override Attempt',
                ScopeLevel: 'User',
                UserID: execUser.ID,
                Priority: 20,
                AllowExternalAutoSend: true, // MUST remain false!
                AllowInternalAutoSend: true,
                AllowAgentDrafting: true,
                RequireApprovalForExternal: false, // MUST remain true!
                MaxAutoSendsPerHour: 50, // MUST remain 0!
                UndoWindowSeconds: 0, // MUST remain >= 10!
                ReadDwellMs: 1000,
                BusyChatCollapseThreshold: 5,
                BodyRetentionDays: 90,
                EnableAITriage: true,
                DefaultTriagePromptID: UNIFIED_INBOX_WORLD.prompts.UserTriagePromptID,
                IsActive: true,
            },
            track,
        );

        // Seed deterministic rule ($0) matching [P0 Security]
        await upsertById(
            provider,
            systemUser,
            'MJ: Inbox Rules',
            UNIFIED_INBOX_WORLD.rules.SecurityRuleID,
            {
                Name: UNIFIED_INBOX_WORLD.rules.SecurityRuleName,
                Scope: 'Org Lock',
                OwnerUserID: null,
                Priority: 10,
                ConditionsJSON: JSON.stringify({ SubjectContains: '[P0 Security]' }),
                ActionsJSON: JSON.stringify({
                    CategoryName: 'Security / Compliance',
                    Priority: 'Urgent',
                    AddTags: ['p0-security', 'deterministic-rule'],
                }),
                IsActive: true,
            },
            track,
        );

        // Seed native MJ Collaboration conversation + approved share permission + completed messages.
        // MJ: Conversations uses DeleteType='Soft', so use a fresh per-run UUID to stay 100%
        // repeatable across consecutive runs on the same DB without colliding on soft-deleted PKs.
        const runConversationId = randomUUID();
        collabConvEntity = await saveTrackedEntity(
            provider,
            execUser,
            'MJ: Conversations',
            {
                ID: runConversationId,
                UserID: execUser.ID,
                Name: UNIFIED_INBOX_WORLD.collaboration.ConversationName,
                IsArchived: false,
            },
            track,
        );
        await saveTrackedEntity(
            provider,
            execUser,
            'MJ: Resource Permissions',
            {
                ResourceTypeID: UNIFIED_INBOX_WORLD.collaboration.ConversationsResourceTypeID,
                ResourceRecordID: runConversationId,
                Type: 'User',
                UserID: collabUser.ID,
                PermissionLevel: 'Edit',
                Status: 'Approved',
                SharedByUserID: execUser.ID,
            },
            track,
        );
        await saveTrackedEntity(
            provider,
            collabUser,
            'MJ: Conversation Details',
            {
                ConversationID: runConversationId,
                UserID: collabUser.ID,
                Role: 'User',
                Message: UNIFIED_INBOX_WORLD.collaboration.Details[0].Message,
                HiddenToUser: false,
                Status: 'Complete',
            },
            track,
        );
        await saveTrackedEntity(
            provider,
            execUser,
            'MJ: Conversation Details',
            {
                ConversationID: runConversationId,
                UserID: execUser.ID,
                Role: 'User',
                Message: UNIFIED_INBOX_WORLD.collaboration.Details[1].Message,
                HiddenToUser: false,
                Status: 'Complete',
            },
            track,
        );

        // Seed UserConnectedAccount for Principal A so DiscoverConnectedAccounts auto-binds LocalJsonMultiSource
        await upsertById(
            provider,
            systemUser,
            'MJ: User Connected Accounts',
            UNIFIED_INBOX_WORLD.connectedAccount.UserConnectedAccountID,
            {
                UserID: execUser.ID,
                TypeID: m365UcaTypeId,
                Label: UNIFIED_INBOX_WORLD.connectedAccount.Label,
                DisplayName: UNIFIED_INBOX_WORLD.connectedAccount.DisplayName,
                ExternalEmail: UNIFIED_INBOX_WORLD.connectedAccount.ExternalEmail,
                Status: 'Connected',
            },
            track,
        );

        // Seed test Agent + AgentRun + ActionExecutionLog for Check 4 full audit trail FK proof
        const agentTypeRes = await rv.RunView({ EntityName: 'MJ: AI Agent Types', MaxRows: 1, ResultType: 'simple' }, systemUser);
        const testAgent = await upsertById(
            provider,
            systemUser,
            'MJ: AI Agents',
            UNIFIED_INBOX_WORLD.agent.AgentID,
            {
                Name: UNIFIED_INBOX_WORLD.agent.AgentName,
                Description: 'Deterministic integration test agent for Send Inbox Message governance.',
                TypeID: agentTypeRes.Results[0].ID,
                Status: 'Active',
            },
            track,
        );
        const testAgentRun = await upsertById(
            provider,
            systemUser,
            'MJ: AI Agent Runs',
            UNIFIED_INBOX_WORLD.agent.AgentRunID,
            {
                AgentID: testAgent.ID,
                UserID: execUser.ID,
                Status: 'Running',
                StartedAt: new Date(),
            },
            track,
        );
        const testActionLog = await upsertById(
            provider,
            systemUser,
            'MJ: Action Execution Logs',
            UNIFIED_INBOX_WORLD.agent.ActionExecutionLogID,
            {
                ActionID: sendInboxActionId,
                UserID: execUser.ID,
                StartedAt: new Date(),
                Params: '[]',
            },
            track,
        );

        // Instrumented deterministic prompt executor proving $0 zero-call mode AND prompt override order
        const promptCalls = [];
        const deterministicPromptExecutor = {
            async ExecutePrompt(params) {
                promptCalls.push({
                    promptId: params.prompt?.ID,
                    promptName: params.prompt?.Name,
                    data: params.data,
                });
                if (params.prompt?.Name === 'Inbox: Draft Reply') {
                    return {
                        success: true,
                        result: {
                            subject: `Re: ${params.data?.subject ?? ''}`,
                            bodyPlainText: 'Thank you for the update — reviewing the schedule and will confirm shortly.',
                            cautions: ['External recipient detected; review carefully before sending.'],
                        },
                    };
                }
                extensionEventTimeline.push({
                    stage: 'triage',
                    promptId: params.prompt?.ID,
                });
                return {
                    success: true,
                    result: {
                        categoryName: 'Deal / Renewal',
                        priority: 'High',
                        summary: 'Swappable AI triage hook summary for Meridian Apex Holdings.',
                        needsReply: true,
                        suggestedTags: ['ai-triage-hook'],
                    },
                };
            },
        };

        const inboxService = new InboxService({
            HmacSecret: process.env[INBOX_HMAC_SECRET_ENV],
            AIService: new InboxAIService(() => deterministicPromptExecutor),
        });

        // =====================================================================
        // CHECK 1: MULTI-SOURCE SYNC, UNIFIED THREAD ASSEMBLY & UCA AUTO-DISCOVERY
        //          + LOOM CONTINUOUS-APPEND SYNC STATE PRESERVATION
        // =====================================================================
        const discovered = await inboxService.DiscoverConnectedAccounts(provider, execUser);
        assert.equal(discovered.Errors.length, 0, `DiscoverConnectedAccounts errors: ${discovered.Errors.join('; ')}`);
        const localAccount = discovered.Accounts.find((a) => UUIDsEqual(a.ChannelTypeID, chLocal.ID));
        const collabAccount = discovered.Accounts.find((a) => UUIDsEqual(a.ChannelTypeID, chCollabRes.Results[0].ID));
        assert.ok(localAccount, 'LocalJsonMultiSource account must be auto-discovered from UserConnectedAccount');
        assert.ok(collabAccount, 'MJCollaboration native virtual account must be auto-provisioned');
        assert.equal(
            UUIDsEqual(localAccount.UserConnectedAccountID, UNIFIED_INBOX_WORLD.connectedAccount.UserConnectedAccountID),
            true,
            'Local account must bind to UserConnectedAccountID',
        );
        track('MJ: Inbox Accounts', localAccount.ID);
        track('MJ: Inbox Accounts', collabAccount.ID);

        // Verify InboxChannelRegistry resolves both drivers
        const reg = new InboxChannelRegistry();
        assert.equal(reg.ResolveDriver('LocalJsonMultiSource').DriverClass, 'LocalJsonMultiSource');
        assert.equal(reg.ResolveDriver('MJCollaboration').DriverClass, 'MJCollaboration');

        // Sync both accounts
        const localSync = await inboxService.SyncAccount(provider, execUser, localAccount.ID, true);
        assert.equal(localSync.Success, true, `Local sync failed: ${localSync.ErrorMessage}`);
        assert.equal(localSync.SyncedMessages, 13, 'Expected 3 Email + 2 Calendar + 7 Slack + 1 Teams = 13 synced messages');

        const collabSync = await inboxService.SyncAccount(provider, execUser, collabAccount.ID, true);
        assert.equal(collabSync.Success, true, `Collaboration sync failed: ${collabSync.ErrorMessage}`);
        assert.equal(collabSync.SyncedMessages, 2, 'Expected 2 synced MJ Collaboration messages');

        // Verify all 5 sources exist in unified stream for Principal A
        const execMessagesRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `OwnerUserID = '${EscapeSQLString(execUser.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        const sourceKinds = new Set((execMessagesRes.Results ?? []).map((m) => m.SourceChannelKind));
        for (const expectedKind of ['Email', 'Calendar', 'Slack', 'Teams', 'Collaboration']) {
            assert.equal(sourceKinds.has(expectedKind), true, `Missing synced SourceChannelKind '${expectedKind}'`);
        }

        // Verify Calendar conflict & Slack busy channel metadata survived sync
        const calConflictMsg = execMessagesRes.Results.find((m) => m.ProviderMessageID === 'cal-uibx-cal-002');
        assert.ok(calConflictMsg, 'Calendar conflict event must be synced');
        assert.ok(
            JSON.parse(calConflictMsg.MetadataJSON || '{}').conflictsWithEventIds?.includes('uibx-cal-001'),
            'Calendar conflict metadata must be preserved',
        );
        const busySlackMsg = execMessagesRes.Results.find((m) => m.ProviderMessageID === 'slack-uibx-sl-msg-001');
        assert.ok(busySlackMsg, 'Busy Slack channel message must be synced');
        assert.equal(JSON.parse(busySlackMsg.MetadataJSON || '{}').isBusy, true, 'Slack busy channel flag must be preserved');
        record('check-1a-multi-source-sync-and-uca-binding');

        // Verify Check 7a early: deterministic rule ran at $0 AND EnableAITriage=false made 0 prompt calls!
        assert.equal(promptCalls.length, 0, 'EnableAITriage=false MUST make 0 AI prompt calls during sync');
        const execThreadsAfterSync = await inboxService.ListThreads(provider, execUser, { Limit: 50 });
        const rulesThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'thr-uibx-em-rules');
        assert.ok(rulesThread, 'Security rule email thread must exist');
        assert.equal(rulesThread.TriagePriority, 'Urgent', 'Deterministic rule must set Urgent priority');
        const rulesThreadDetail = await inboxService.GetThread(provider, execUser, rulesThread.ID);
        assert.ok(rulesThreadDetail.Tags.includes('p0-security'), 'Deterministic rule must apply native tag p0-security');
        assert.ok(rulesThreadDetail.Tags.includes('deterministic-rule'), 'Deterministic rule must apply native tag deterministic-rule');
        record('check-7a-deterministic-rules-zero-ai-calls');

        // Check 1b: Loom continuous-append sync preserves existing state while ingesting only new items
        const renewalThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'thr-uibx-em-renewal');
        const slackExecThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID?.startsWith('slack-uibx-sl-exec'));
        const slackBusyThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'slack-uibx-sl-busy');
        const teamsThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'teams-uibx-tm-1on1');
        const promoThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'thr-uibx-em-promotion');
        assert.ok(renewalThread && slackExecThread && slackBusyThread && teamsThread && promoThread, 'Core fixture threads must exist');

        // Mutate renewalThread state before Loom append
        const snoozeDate = new Date(Date.now() + 4 * 3_600_000);
        const beforeLinksRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Entity Links',
                ExtraFilter: `ThreadID = '${EscapeSQLString(renewalThread.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        const beforeLinkCount = beforeLinksRes.Results.length;
        assert.ok(beforeLinkCount >= 1, 'T0 deterministic self-linking must create entity link on renewal thread');

        const mutateRes = await inboxService.UpdateAccessibleThread(provider, execUser, renewalThread.ID, {
            IsRead: true,
            Status: 'Snoozed',
            SnoozedUntil: snoozeDate,
            TriagePriority: 'High',
            TriageSummary: 'Loom preservation sentinel summary',
        });
        assert.equal(mutateRes.Success, true, mutateRes.ErrorMessage);

        // Append 4 fresh Loom items (Email + Calendar via chunk, Slack + Teams via NDJSON)
        const loom = buildLoomAppendItems();
        AppendLocalJsonItems(tempMockDir, UNIFIED_INBOX_WORLD.principals.exec.Email, loom.chunkBundle, { Format: 'chunk' });
        AppendLocalJsonItems(tempMockDir, UNIFIED_INBOX_WORLD.principals.exec.Email, loom.ndjsonBundle, { Format: 'ndjson' });

        const incrementalSync = await inboxService.SyncAccount(provider, execUser, localAccount.ID, false);
        assert.equal(incrementalSync.Success, true, incrementalSync.ErrorMessage);
        assert.equal(incrementalSync.SyncedMessages, 4, 'Incremental Loom sync MUST ingest ONLY the 4 newly appended items');

        // Reload mutated thread directly from DB and verify zero clobbering
        const preservedRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Threads',
                ExtraFilter: `ID = '${EscapeSQLString(renewalThread.ID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        const preserved = preservedRes.Results[0];
        assert.equal(preserved.IsRead, true, 'Existing IsRead must not be clobbered by Loom append sync');
        assert.equal(preserved.Status, 'Snoozed', 'Existing Snoozed status must not be clobbered');
        assert.equal(preserved.TriagePriority, 'High', 'Existing TriagePriority must not be clobbered');
        assert.equal(preserved.TriageSummary, 'Loom preservation sentinel summary', 'Existing TriageSummary must not be clobbered');
        const afterLinksRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Entity Links',
                ExtraFilter: `ThreadID = '${EscapeSQLString(renewalThread.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(afterLinksRes.Results.length, beforeLinkCount, 'Existing InboxEntityLink rows must be preserved');

        // Reopen renewal thread for downstream checks
        await routeOp(provider, execUser, 'Inbox.ArchiveOrSnooze', {
            ThreadID: renewalThread.ID,
            Operation: 'Reopen',
        });
        record('check-1b-loom-continuous-append-preserves-state');

        // =====================================================================
        // CHECK 2: RO-3 FULL ROUND-TRIP (ListThreads, GetThread, SendMessage,
        //          ReplyToThread [Reply/ReplyAll/Forward], MarkRead [Bidirectional],
        //          ArchiveOrSnooze, DraftReply)
        // =====================================================================
        const listOut = await routeOp(provider, execUser, 'Inbox.ListThreads', { Limit: 50 });
        const listedThreads = JSON.parse(listOut.ThreadsJSON);
        assert.ok(listedThreads.length >= 9, `Expected >= 9 unified threads, got ${listedThreads.length}`);

        const getOut = await routeOp(provider, execUser, 'Inbox.GetThread', { ThreadID: renewalThread.ID });
        assert.equal(getOut.Found, true);
        assert.ok(getOut.AudienceHash && getOut.AudienceHash.length === 64, 'GetThread must return 64-hex AudienceHash');

        // RO-3 Inbox.SendMessage (new internal compose)
        const internalCompose = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'RO-3 Brand New Compose Test',
            BodyPlainText: 'Composed via RO-3 Inbox.SendMessage.',
        });
        assert.equal(internalCompose.Success, true, internalCompose.ErrorMessage);
        assert.equal(internalCompose.OutboxState, 'Queued Undo', '10s Org UndoWindowSeconds must queue compose in Outbox');

        // Flush internal compose immediately with future clock and confirm disk delivery
        const flushedCompose = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(flushedCompose, 1, 'Internal compose must flush to LocalJson driver');

        // RO-3 Inbox.ReplyToThread: Reply (internal Teams), Reply All (external w/ AudienceHash), Forward (internal)
        const teamsReplyOut = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: teamsThread.ID,
            MessageKind: 'Reply',
            Subject: 'Claire & Marcus 1:1',
            BodyPlainText: 'RO-3 Teams reply confirmed.',
        });
        assert.equal(teamsReplyOut.Success, true, teamsReplyOut.ErrorMessage);
        assert.equal(teamsReplyOut.OutboxState, 'Queued Undo');

        const replyAllRecipients = [
            { Address: 'elena.vance@northstar-partner.example', Role: 'To', IsExternal: true },
            { Address: 'marcus.hale@meridian.example', Role: 'CC', IsExternal: false },
        ];
        const replyAllHash = ComputeAudienceHash(replyAllRecipients, process.env[INBOX_HMAC_SECRET_ENV]);
        const replyAllOut = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: renewalThread.ID,
            MessageKind: 'Reply All',
            RecipientsJSON: JSON.stringify(replyAllRecipients),
            Subject: 'Re: Meridian Apex Holdings — Q1 Enterprise Renewal Terms',
            BodyPlainText: 'RO-3 Reply All to external + CC internal.',
            ExpectedAudienceHash: replyAllHash,
            ExternalAcknowledged: true,
        });
        assert.equal(replyAllOut.Success, true, replyAllOut.ErrorMessage);
        assert.equal(replyAllOut.OutboxState, 'Queued Undo');

        const forwardOut = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: renewalThread.ID,
            MessageKind: 'Forward',
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'Fwd: Meridian Apex Holdings — Q1 Enterprise Renewal Terms',
            BodyPlainText: 'Forwarding renewal schedule internally via RO-3.',
        });
        assert.equal(forwardOut.Success, true, forwardOut.ErrorMessage);
        assert.equal(forwardOut.OutboxState, 'Queued Undo');

        // Flush Reply / Reply All / Forward so they write back to source JSON driver
        const flushedReplies = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(flushedReplies, 3, 'Reply, Reply All, and Forward must flush cleanly');

        // Verify F-6 on live DB: Teams outbound reply preserves SourceChannelKind='Teams' (NOT 'Email')!
        const teamsReplyRowRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Messages',
                Fields: ['ID', 'SourceChannelKind', 'OutboxState'],
                ExtraFilter: `ID = '${EscapeSQLString(teamsReplyOut.MessageID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(teamsReplyRowRes.Results[0]?.SourceChannelKind, 'Teams', 'Teams reply MUST persist SourceChannelKind=Teams');

        // Verify F-1 & F-3 on live DB: Calendar RSVP via typed RO-3 Inbox.ReplyToThread enforces
        // authoritative external organizer audience, rejects internal overrides / missing ack, and
        // queues through the 10s Server Undo Outbox!
        const calConflictThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'cal-uibx-cal-002');
        const calInternalThread = execThreadsAfterSync.Threads.find((t) => t.ProviderThreadID === 'cal-uibx-cal-001');
        assert.ok(calConflictThread && calInternalThread, 'Calendar threads must exist');

        const calConflictDetail = await routeOp(provider, execUser, 'Inbox.GetThread', {
            ThreadID: calConflictThread.ID,
        });
        assert.equal(calConflictDetail.Found, true);
        const expectedCalExtHash = ComputeAudienceHash(
            [{ Address: 'elena.vance@northstar-partner.example', Role: 'To', IsExternal: true }],
            process.env[INBOX_HMAC_SECRET_ENV],
        );
        assert.equal(
            calConflictDetail.AudienceHash,
            expectedCalExtHash,
            'GetThread on Calendar event must return authoritative organizer AudienceHash',
        );

        // Internal-only recipient override on external Calendar event MUST be rejected!
        const calInternalOverrideReject = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: calConflictThread.ID,
            MessageKind: 'Reply',
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            BodyPlainText: 'Should reject internal override on external Calendar organizer.',
            CalendarResponse: 'Accept',
        });
        assert.equal(
            calInternalOverrideReject.Success,
            false,
            'External Calendar RSVP with internal-only recipient override MUST be rejected',
        );

        // External Calendar RSVP without ExpectedAudienceHash/ExternalAcknowledged MUST be rejected!
        const calNoAckReject = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: calConflictThread.ID,
            MessageKind: 'Reply',
            BodyPlainText: 'Should reject external Calendar RSVP without ack.',
            CalendarResponse: 'Accept',
        });
        assert.equal(
            calNoAckReject.Success,
            false,
            'External Calendar RSVP without AudienceHash & ExternalAcknowledged MUST be rejected',
        );

        // Valid external Calendar RSVP via typed RO-3 Inbox.ReplyToThread queues in Undo Outbox & persists Accepted!
        const calRsvpOut = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: calConflictThread.ID,
            MessageKind: 'Reply',
            BodyPlainText: 'Confirmed via live RO-3 CalendarResponse RSVP check.',
            ExpectedAudienceHash: expectedCalExtHash,
            ExternalAcknowledged: true,
            CalendarResponse: 'Accept',
        });
        assert.equal(calRsvpOut.Success, true, calRsvpOut.ErrorMessage);
        assert.equal(calRsvpOut.OutboxState, 'Queued Undo', 'Calendar RSVP must enter 10s Server Undo Outbox');
        const flushedCalRsvp = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(flushedCalRsvp, 1, 'Calendar RSVP must flush cleanly after undo window');

        const diskAfterRsvp = new LocalJsonCommunicationProvider(tempMockDir).LoadOrSeedMailbox(
            UNIFIED_INBOX_WORLD.principals.exec.Email,
        );
        const rsvpAttendee = diskAfterRsvp.Events
            .find((e) => e.ID === 'uibx-cal-002')
            ?.Attendees.find((a) => a.Email.toLowerCase() === UNIFIED_INBOX_WORLD.principals.exec.Email);
        assert.equal(rsvpAttendee?.Response, 'Accepted', 'Calendar RSVP must persist Accepted in source JSON');

        // Cycle 4 F-2: Append unsynced Slack & Teams messages BEFORE Inbox.MarkRead so we prove
        // MarkRead write-back is scoped strictly to synced messages and never swallows unseen appends!
        AppendLocalJsonItems(
            tempMockDir,
            UNIFIED_INBOX_WORLD.principals.exec.Email,
            {
                SlackMessages: [
                    {
                        ID: 'uibx-sl-unsynced-f2',
                        ChannelID: 'uibx-sl-busy',
                        ThreadTs: null,
                        Ts: '1766675000.000100',
                        SenderEmail: 'ops.lead@meridian.example',
                        SenderName: 'Ops Lead',
                        Body: 'Unsynced Slack message arriving before MarkRead.',
                        CreatedAt: '2026-12-25T12:10:00.000Z',
                        IsRead: false,
                    },
                ],
                TeamsMessages: [
                    {
                        ID: 'uibx-tm-unsynced-f2',
                        ChatID: 'uibx-tm-1on1',
                        ReplyToMessageID: null,
                        SenderEmail: 'marcus.hale@meridian.example',
                        SenderName: 'Marcus Hale',
                        Body: 'Unsynced Teams message arriving before MarkRead.',
                        CreatedAt: '2026-12-25T12:15:00.000Z',
                        IsRead: false,
                    },
                ],
            },
            { Format: 'chunk' },
        );

        // RO-3 Inbox.MarkRead (bidirectional write-back across Email, Slack thread + channel, Teams!)
        assert.equal((await routeOp(provider, execUser, 'Inbox.MarkRead', { ThreadID: promoThread.ID, IsRead: true })).Success, true);
        assert.equal((await routeOp(provider, execUser, 'Inbox.MarkRead', { ThreadID: slackExecThread.ID, IsRead: true })).Success, true);
        assert.equal((await routeOp(provider, execUser, 'Inbox.MarkRead', { ThreadID: slackBusyThread.ID, IsRead: true })).Success, true);
        assert.equal((await routeOp(provider, execUser, 'Inbox.MarkRead', { ThreadID: teamsThread.ID, IsRead: true })).Success, true);

        const diskCheckDriver = new LocalJsonCommunicationProvider(tempMockDir);
        const diskStateAfterMarkRead = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email);
        assert.equal(
            diskStateAfterMarkRead.Messages.find((m) => m.ID === 'uibx-em-002')?.IsRead,
            true,
            'Inbox.MarkRead must write back IsRead=true to Email JSON',
        );
        // Threaded Slack MarkRead updates ONLY that thread's messages without clobbering channel LastReadTs or sibling threads!
        assert.equal(
            diskStateAfterMarkRead.SlackMessages?.find((m) => m.ID === 'uibx-sl-msg-007')?.IsRead,
            true,
            'Inbox.MarkRead on threaded Slack thread must mark that thread message read',
        );
        assert.equal(
            diskStateAfterMarkRead.SlackChannels?.find((c) => c.ID === 'uibx-sl-exec')?.LastReadTs,
            null,
            'Inbox.MarkRead on threaded Slack thread must NOT mutate channel-level LastReadTs',
        );
        assert.equal(
            diskStateAfterMarkRead.SlackMessages?.find((m) => m.ID === 'uibx-sl-loom-001')?.IsRead,
            false,
            'Inbox.MarkRead on threaded Slack thread must NOT mark sibling thread read',
        );
        assert.ok(
            diskStateAfterMarkRead.SlackChannels?.find((c) => c.ID === 'uibx-sl-busy')?.LastReadTs,
            'Inbox.MarkRead on channel-level Slack thread must advance Slack LastReadTs cursor in JSON',
        );
        assert.equal(
            diskStateAfterMarkRead.SlackMessages?.find((m) => m.ID === 'uibx-sl-unsynced-f2')?.IsRead,
            false,
            'Inbox.MarkRead must NEVER mark unsynced Slack messages read in source JSON',
        );
        assert.ok(
            diskStateAfterMarkRead.TeamsChats?.find((c) => c.ID === 'uibx-tm-1on1')?.LastReadAt,
            'Inbox.MarkRead must advance Teams LastReadAt watermark in JSON',
        );
        assert.equal(
            diskStateAfterMarkRead.TeamsMessages?.find((m) => m.ID === 'uibx-tm-unsynced-f2')?.IsRead,
            false,
            'Inbox.MarkRead must NEVER mark unsynced Teams messages read in source JSON',
        );

        // Re-sync and prove both unsynced Slack & Teams messages ingest unread with UnreadCount >= 1
        const f2Resync = await inboxService.SyncAccount(provider, execUser, localAccount.ID, false);
        assert.equal(f2Resync.Success, true, f2Resync.ErrorMessage);
        assert.equal(f2Resync.SyncedMessages, 2, 'Resync after MarkRead must ingest the 2 unsynced Slack & Teams messages');
        const slackBusyAfterResync = await routeOp(provider, execUser, 'Inbox.GetThread', { ThreadID: slackBusyThread.ID });
        const teamsAfterResync = await routeOp(provider, execUser, 'Inbox.GetThread', { ThreadID: teamsThread.ID });
        const slackBusyThreadObj = JSON.parse(slackBusyAfterResync.ThreadJSON);
        const teamsThreadObj = JSON.parse(teamsAfterResync.ThreadJSON);
        assert.equal(slackBusyThreadObj.IsRead, false, 'Slack thread must become unread when unsynced message arrives');
        assert.equal(slackBusyThreadObj.UnreadCount, 1, 'Slack thread UnreadCount must count the unsynced message');
        assert.equal(teamsThreadObj.IsRead, false, 'Teams thread must become unread when unsynced message arrives');
        assert.equal(teamsThreadObj.UnreadCount, 1, 'Teams thread UnreadCount must count the unsynced message');

        // RO-3 Inbox.ArchiveOrSnooze (Archive -> Reopen -> Snooze -> Reopen)
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.ArchiveOrSnooze', { ThreadID: rulesThread.ID, Operation: 'Archive' })).Success,
            true,
        );
        const diskAfterArchive = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email);
        assert.equal(
            diskAfterArchive.Messages.find((m) => m.ID === 'uibx-em-003')?.IsArchived,
            true,
            'ArchiveOrSnooze must propagate Archive to Email JSON',
        );
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.ArchiveOrSnooze', { ThreadID: rulesThread.ID, Operation: 'Reopen' })).Success,
            true,
        );

        // DraftReply (deterministic via InboxService with mock prompt executor)
        const draftOut = await inboxService.DraftReply(provider, execUser, {
            ThreadID: renewalThread.ID,
            MessageKind: 'Reply',
            Instructions: 'Keep it concise.',
            PersistDraft: true,
        });
        assert.equal(draftOut.Success, true, draftOut.ErrorMessage);
        assert.ok(draftOut.DraftMessageID, 'DraftReply must persist a draft message ID');
        record('check-2-ro3-full-round-trip-and-bidirectional-writeback');

        // Check 2b (Cycle 3 F-3): Typed RO-3 Slack compose, Teams compose, and Calendar Draft -> SendDraft(CalendarResponse)
        const slackComposeOut = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            Subject: '#exec-alignment',
            BodyPlainText: 'RO-3 typed Slack ComposeTarget message.',
            ComposeTarget: { Source: 'Slack', ChannelID: 'uibx-sl-exec' },
        });
        assert.equal(slackComposeOut.Success, true, slackComposeOut.ErrorMessage);
        assert.equal(slackComposeOut.OutboxState, 'Queued Undo');

        const teamsComposeOut = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            Subject: 'Claire & Marcus 1:1',
            BodyPlainText: 'RO-3 typed Teams ComposeTarget message.',
            ComposeTarget: { Source: 'Teams', ChatID: 'uibx-tm-1on1' },
        });
        assert.equal(teamsComposeOut.Success, true, teamsComposeOut.ErrorMessage);
        assert.equal(teamsComposeOut.OutboxState, 'Queued Undo');

        const calDraftOut = await inboxService.DraftReply(provider, execUser, {
            ThreadID: calInternalThread.ID,
            MessageKind: 'Reply',
            Instructions: 'Tentative until slides are locked.',
            PersistDraft: true,
        });
        assert.equal(calDraftOut.Success, true, calDraftOut.ErrorMessage);
        assert.ok(calDraftOut.DraftMessageID);

        const calDraftNoRsvp = await routeOp(provider, execUser, 'Inbox.SendDraft', {
            MessageID: calDraftOut.DraftMessageID,
        });
        assert.equal(calDraftNoRsvp.Success, false, 'Calendar SendDraft without CalendarResponse MUST be rejected');

        const calDraftSent = await routeOp(provider, execUser, 'Inbox.SendDraft', {
            MessageID: calDraftOut.DraftMessageID,
            CalendarResponse: 'TentativelyAccept',
        });
        assert.equal(calDraftSent.Success, true, calDraftSent.ErrorMessage);
        assert.equal(calDraftSent.OutboxState, 'Queued Undo');

        const flushedTypedOps = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(flushedTypedOps, 3, 'Typed RO-3 Slack compose, Teams compose, and Calendar SendDraft must flush cleanly');

        const diskAfterTypedOps = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email);
        assert.equal(
            diskAfterTypedOps.SlackMessages?.some((m) => m.Body === 'RO-3 typed Slack ComposeTarget message.'),
            true,
            'RO-3 Slack ComposeTarget must persist to SlackMessages on disk',
        );
        assert.equal(
            diskAfterTypedOps.TeamsMessages?.some((m) => m.Body === 'RO-3 typed Teams ComposeTarget message.'),
            true,
            'RO-3 Teams ComposeTarget must persist to TeamsMessages on disk',
        );
        const typedKindsRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Messages',
                Fields: ['ID', 'SourceChannelKind'],
                ExtraFilter: `ID IN ('${EscapeSQLString(slackComposeOut.MessageID)}', '${EscapeSQLString(teamsComposeOut.MessageID)}', '${EscapeSQLString(calRsvpOut.MessageID)}')`,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(
            typedKindsRes.Results.find((r) => UUIDsEqual(r.ID, slackComposeOut.MessageID))?.SourceChannelKind,
            'Slack',
            'RO-3 Slack ComposeTarget must persist SourceChannelKind=Slack',
        );
        assert.equal(
            typedKindsRes.Results.find((r) => UUIDsEqual(r.ID, teamsComposeOut.MessageID))?.SourceChannelKind,
            'Teams',
            'RO-3 Teams ComposeTarget must persist SourceChannelKind=Teams',
        );
        assert.equal(
            typedKindsRes.Results.find((r) => UUIDsEqual(r.ID, calRsvpOut.MessageID))?.SourceChannelKind,
            'Calendar',
            'RO-3 Calendar RSVP must persist SourceChannelKind=Calendar',
        );
        assert.equal(
            diskAfterTypedOps.Events
                .find((e) => e.ID === 'uibx-cal-001')
                ?.Attendees.find((a) => a.Email.toLowerCase() === UNIFIED_INBOX_WORLD.principals.exec.Email)?.Response,
            'Tentative',
            'RO-3 Calendar SendDraft with TentativelyAccept must persist Tentative in source JSON',
        );
        record('check-2b-ro3-typed-slack-teams-compose-and-calendar-rsvp');

        // =====================================================================
        // CHECK 3: EXTERNAL-AUDIENCE GUARDRAIL (AudienceHash) + 10s UNDO OUTBOX
        // =====================================================================
        const externalRecipients = [{ Address: 'elena.vance@northstar-partner.example', Role: 'To', IsExternal: true }];
        const validExternalHash = ComputeAudienceHash(externalRecipients, process.env[INBOX_HMAC_SECRET_ENV]);
        const staleHash = ComputeAudienceHash(
            [{ Address: 'wrong.person@northstar-partner.example', Role: 'To', IsExternal: true }],
            process.env[INBOX_HMAC_SECRET_ENV],
        );

        // 3a. The confirmation step is off unless an organization policy turns it on, as this check's policy does
        const policyWithoutConfirm = ResolveEffectiveInboxPolicy({ UserID: execUser.ID }, [
            { ...orgPolicyEntity.GetAll(), ConfigJSON: JSON.stringify({ InternalDomains: UNIFIED_INBOX_WORLD.internalDomains }) },
        ]);
        assert.equal(policyWithoutConfirm.AppliedPolicyIDs.length, 1, 'The organization policy must be the one resolved');
        assert.equal(policyWithoutConfirm.EffectivePolicy.RequireExternalSendConfirm, false);

        // Missing ExternalAcknowledged -> REJECTED
        const rejectNoAck = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify(externalRecipients),
            Subject: 'External Without Ack',
            BodyPlainText: 'Must be rejected.',
            ExpectedAudienceHash: validExternalHash,
            ExternalAcknowledged: false,
        });
        assert.equal(rejectNoAck.Success, false, 'External send without ExternalAcknowledged MUST be rejected');
        assert.match(rejectNoAck.ErrorMessage, /ExternalAcknowledged/, 'The rejection must be about the missing confirmation');

        // 3b. Stale AudienceHash -> REJECTED
        const rejectStaleHash = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify(externalRecipients),
            Subject: 'External With Stale Hash',
            BodyPlainText: 'Must be rejected.',
            ExpectedAudienceHash: staleHash,
            ExternalAcknowledged: true,
        });
        assert.equal(rejectStaleHash.Success, false, 'External send with stale AudienceHash MUST be rejected');

        // 3c. Valid external send -> Queued Undo -> CancelUndoOutbox -> 0 writes to source driver!
        const beforeCancelMsgCount = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email).Messages.length;
        const queuedExternal = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify(externalRecipients),
            Subject: 'External To Cancel During Undo Window',
            BodyPlainText: 'This send will be undone within 10s.',
            ExpectedAudienceHash: validExternalHash,
            ExternalAcknowledged: true,
        });
        assert.equal(queuedExternal.Success, true, queuedExternal.ErrorMessage);
        assert.equal(queuedExternal.OutboxState, 'Queued Undo');
        assert.ok(queuedExternal.MessageID);

        const cancelOut = await routeOp(provider, execUser, 'Inbox.CancelUndoOutbox', {
            MessageID: queuedExternal.MessageID,
        });
        assert.equal(cancelOut.Success, true, cancelOut.ErrorMessage);
        const afterCancelMsgCount = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email).Messages.length;
        assert.equal(afterCancelMsgCount, beforeCancelMsgCount, 'Cancelled outbox send MUST write 0 messages to source driver');

        // 3d. Valid external send flushed AFTER 10s undo window -> delivers to source JSON driver!
        const deliverableExternal = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify(externalRecipients),
            Subject: 'External Delivered After Undo Window',
            BodyPlainText: 'Delivered after 10s undo window elapsed.',
            ExpectedAudienceHash: validExternalHash,
            ExternalAcknowledged: true,
        });
        assert.equal(deliverableExternal.Success, true, deliverableExternal.ErrorMessage);
        assert.equal(deliverableExternal.OutboxState, 'Queued Undo');

        // Immediate flush (now) must NOT deliver yet while inside 10s window
        const earlyFlush = await inboxService.FlushDueOutboxMessages(provider, execUser, new Date());
        assert.equal(earlyFlush, 0, 'Message inside 10s undo window must not flush early');

        // Flush after window -> delivers to source JSON driver
        const lateFlush = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 15_000),
        );
        assert.equal(lateFlush, 1, 'Elapsed Queued Undo message must flush cleanly');
        const diskAfterDeliver = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email);
        assert.equal(
            diskAfterDeliver.Messages.some((m) => m.Subject === 'External Delivered After Undo Window'),
            true,
            'Delivered external email must be persisted in source JSON driver',
        );
        record('check-3-external-audience-guardrail-and-10s-undo-outbox');

        // =====================================================================
        // CHECK 3b (Cycle 11 F-1): REAL-ENTITY DiscardDraft ON PERSONAL & ORG SHARED
        //          (compose -> undo -> discard prunes empty thread;
        //           reply -> undo -> discard on thread with other messages keeps thread)
        // =====================================================================
        const assertRowsState = async (entityName, id, expectedCount, label) => {
            const res = await rv.RunView(
                {
                    EntityName: entityName,
                    Fields: ['ID'],
                    ExtraFilter: `ID = '${EscapeSQLString(id)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                systemUser,
            );
            assert.equal(res.Success, true, `${label}: RunView failed: ${res.ErrorMessage}`);
            assert.equal(res.Results.length, expectedCount, `${label}: expected ${expectedCount} ${entityName} row(s), got ${res.Results.length}`);
        };

        // 3b-1. Personal account: compose -> undo -> discard (message AND empty thread gone)
        const personalDiscardCompose = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'IT Discard Personal Compose',
            BodyPlainText: 'Personal compose draft to undo and discard.',
        });
        assert.equal(personalDiscardCompose.Success, true, personalDiscardCompose.ErrorMessage);
        assert.equal(personalDiscardCompose.OutboxState, 'Queued Undo');
        assert.ok(personalDiscardCompose.MessageID && personalDiscardCompose.ThreadID);
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.CancelUndoOutbox', { MessageID: personalDiscardCompose.MessageID })).Success,
            true,
            'Personal compose CancelUndoOutbox must succeed',
        );
        const personalComposeDiscardOut = await routeOp(provider, execUser, 'Inbox.DiscardDraft', {
            MessageID: personalDiscardCompose.MessageID,
        });
        assert.equal(
            personalComposeDiscardOut.Success,
            true,
            `Personal compose DiscardDraft must succeed: ${personalComposeDiscardOut.ErrorMessage ?? 'unknown'}`,
        );
        await assertRowsState('MJ: Inbox Messages', personalDiscardCompose.MessageID, 0, 'Personal compose discard message');
        await assertRowsState('MJ: Inbox Threads', personalDiscardCompose.ThreadID, 0, 'Personal compose discard thread');

        // 3b-2. Personal account: reply -> undo -> discard on thread with existing sent message (message gone, thread kept)
        const personalReplyBeforeRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Threads',
                Fields: ['ID', 'MessageCount'],
                ExtraFilter: `ID = '${EscapeSQLString(internalCompose.ThreadID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(personalReplyBeforeRes.Success && personalReplyBeforeRes.Results.length === 1, true);
        const personalReplyBeforeCount = personalReplyBeforeRes.Results[0].MessageCount;
        assert.ok(personalReplyBeforeCount >= 1, 'Existing personal thread must have at least 1 sent message');

        const personalDiscardReply = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: internalCompose.ThreadID,
            MessageKind: 'Reply',
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'Re: RO-3 Brand New Compose Test',
            BodyPlainText: 'Personal reply draft to undo and discard.',
        });
        assert.equal(personalDiscardReply.Success, true, personalDiscardReply.ErrorMessage);
        assert.equal(personalDiscardReply.OutboxState, 'Queued Undo');
        assert.ok(personalDiscardReply.MessageID);
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.CancelUndoOutbox', { MessageID: personalDiscardReply.MessageID })).Success,
            true,
            'Personal reply CancelUndoOutbox must succeed',
        );
        const personalReplyDiscardOut = await routeOp(provider, execUser, 'Inbox.DiscardDraft', {
            MessageID: personalDiscardReply.MessageID,
        });
        assert.equal(
            personalReplyDiscardOut.Success,
            true,
            `Personal reply DiscardDraft must succeed: ${personalReplyDiscardOut.ErrorMessage ?? 'unknown'}`,
        );
        await assertRowsState('MJ: Inbox Messages', personalDiscardReply.MessageID, 0, 'Personal reply discard message');
        await assertRowsState('MJ: Inbox Messages', internalCompose.MessageID, 1, 'Personal existing sent message preserved');
        const personalReplyAfterRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Threads',
                Fields: ['ID', 'MessageCount'],
                ExtraFilter: `ID = '${EscapeSQLString(internalCompose.ThreadID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(personalReplyAfterRes.Success && personalReplyAfterRes.Results.length === 1, true, 'Personal thread with other messages must be kept');
        assert.equal(personalReplyAfterRes.Results[0].MessageCount, personalReplyBeforeCount, 'Personal thread MessageCount must remain unchanged');

        // Seed an Org Shared account owned by execUser with collabUser as an authorized grantee
        const sharedMailboxAddress = 'shared.desk@meridian.example';
        fs.writeFileSync(
            path.join(tempMockDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(sharedMailboxAddress)),
            JSON.stringify({
                Mailbox: sharedMailboxAddress,
                Messages: [],
                Events: [],
                SlackChannels: [],
                SlackMessages: [],
                TeamsChats: [],
                TeamsMessages: [],
            }),
            'utf8',
        );
        const sharedAccount = await saveTrackedEntity(
            provider,
            systemUser,
            'MJ: Inbox Accounts',
            {
                ChannelTypeID: chLocal.ID,
                OwnerUserID: execUser.ID,
                AccountScope: 'Org Shared',
                DisplayLabel: 'IT Shared Desk',
                AddressOrHandle: sharedMailboxAddress,
                SyncPolicyJSON: JSON.stringify({ AuthorizedUserIDs: [collabUser.ID] }),
                HealthStatus: 'Healthy',
                IsActive: true,
            },
            track,
        );

        // 3b-3. Org Shared account (grantee collabUser): compose -> undo -> discard (message AND empty thread gone)
        const sharedDiscardCompose = await routeOp(provider, collabUser, 'Inbox.SendMessage', {
            AccountID: sharedAccount.ID,
            RecipientsJSON: JSON.stringify([{ Address: 'inbox.exec@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'IT Discard Org Shared Compose',
            BodyPlainText: 'Org Shared compose draft to undo and discard.',
        });
        assert.equal(sharedDiscardCompose.Success, true, sharedDiscardCompose.ErrorMessage);
        assert.equal(sharedDiscardCompose.OutboxState, 'Queued Undo');
        assert.ok(sharedDiscardCompose.MessageID && sharedDiscardCompose.ThreadID);
        assert.equal(
            (await routeOp(provider, collabUser, 'Inbox.CancelUndoOutbox', { MessageID: sharedDiscardCompose.MessageID })).Success,
            true,
            'Org Shared compose CancelUndoOutbox must succeed',
        );
        const sharedComposeDiscardOut = await routeOp(provider, collabUser, 'Inbox.DiscardDraft', {
            MessageID: sharedDiscardCompose.MessageID,
        });
        assert.equal(
            sharedComposeDiscardOut.Success,
            true,
            `Org Shared compose DiscardDraft must succeed: ${sharedComposeDiscardOut.ErrorMessage ?? 'unknown'}`,
        );
        await assertRowsState('MJ: Inbox Messages', sharedDiscardCompose.MessageID, 0, 'Org Shared compose discard message');
        await assertRowsState('MJ: Inbox Threads', sharedDiscardCompose.ThreadID, 0, 'Org Shared compose discard thread');

        // 3b-4. Org Shared account (grantee collabUser): reply -> undo -> discard on thread with sent message (message gone, thread kept)
        const sharedExistingCompose = await routeOp(provider, collabUser, 'Inbox.SendMessage', {
            AccountID: sharedAccount.ID,
            RecipientsJSON: JSON.stringify([{ Address: 'inbox.exec@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'IT Shared Existing Thread',
            BodyPlainText: 'Initial sent message on Org Shared thread.',
        });
        assert.equal(sharedExistingCompose.Success, true, sharedExistingCompose.ErrorMessage);
        assert.equal(sharedExistingCompose.OutboxState, 'Queued Undo');
        const flushedSharedSeed = await inboxService.FlushDueOutboxMessages(
            provider,
            collabUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(flushedSharedSeed, 1, 'Org Shared seed message must flush cleanly');

        const sharedDiscardReply = await routeOp(provider, collabUser, 'Inbox.ReplyToThread', {
            ThreadID: sharedExistingCompose.ThreadID,
            MessageKind: 'Reply',
            RecipientsJSON: JSON.stringify([{ Address: 'inbox.exec@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'Re: IT Shared Existing Thread',
            BodyPlainText: 'Org Shared reply draft to undo and discard.',
        });
        assert.equal(sharedDiscardReply.Success, true, sharedDiscardReply.ErrorMessage);
        assert.equal(sharedDiscardReply.OutboxState, 'Queued Undo');
        assert.ok(sharedDiscardReply.MessageID);
        assert.equal(
            (await routeOp(provider, collabUser, 'Inbox.CancelUndoOutbox', { MessageID: sharedDiscardReply.MessageID })).Success,
            true,
            'Org Shared reply CancelUndoOutbox must succeed',
        );
        const sharedReplyDiscardOut = await routeOp(provider, collabUser, 'Inbox.DiscardDraft', {
            MessageID: sharedDiscardReply.MessageID,
        });
        assert.equal(
            sharedReplyDiscardOut.Success,
            true,
            `Org Shared reply DiscardDraft must succeed: ${sharedReplyDiscardOut.ErrorMessage ?? 'unknown'}`,
        );
        await assertRowsState('MJ: Inbox Messages', sharedDiscardReply.MessageID, 0, 'Org Shared reply discard message');
        await assertRowsState('MJ: Inbox Messages', sharedExistingCompose.MessageID, 1, 'Org Shared existing sent message preserved');
        const sharedReplyAfterRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Threads',
                Fields: ['ID', 'MessageCount'],
                ExtraFilter: `ID = '${EscapeSQLString(sharedExistingCompose.ThreadID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(sharedReplyAfterRes.Success && sharedReplyAfterRes.Results.length === 1, true, 'Org Shared thread with other messages must be kept');
        assert.equal(sharedReplyAfterRes.Results[0].MessageCount, 1, 'Org Shared thread MessageCount must remain 1');

        record('check-3b-discard-draft-personal-and-org-shared');

        // =====================================================================
        // CHECK 4: 3-TIER MONOTONIC GOVERNANCE + MJ ACTIONS (Send Inbox Message)
        // =====================================================================
        const policyOut = await routeOp(provider, execUser, 'Inbox.GetEffectiveGovernancePolicy', {});
        const effectivePolicy = JSON.parse(policyOut.EffectivePolicyJSON);
        const lockedByTier = JSON.parse(policyOut.LockedByTierJSON);
        assert.equal(effectivePolicy.AllowExternalAutoSend, false, 'Org ceiling MUST lock AllowExternalAutoSend=false');
        assert.equal(effectivePolicy.RequireApprovalForExternal, true, 'Org floor MUST keep RequireApprovalForExternal=true');
        assert.ok(effectivePolicy.UndoWindowSeconds >= 10, `Org floor MUST keep UndoWindowSeconds >= 10, got ${effectivePolicy.UndoWindowSeconds}`);
        assert.equal(lockedByTier.AllowExternalAutoSend, 'Organization');
        assert.equal(lockedByTier.UndoWindowSeconds, 'Organization');

        // Invoke registered 'Send Inbox Message' Action as an agent run
        const beforeAgentMsgCount = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email).Messages.length;
        const sendAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Send Inbox Message');
        assert.ok(sendAction, 'Send Inbox Message action must be registered in ClassFactory');
        const actionParams = [
            { Name: 'AccountID', Value: localAccount.ID, Type: 'Input' },
            { Name: 'RecipientsJSON', Value: JSON.stringify(externalRecipients), Type: 'Input' },
            { Name: 'Subject', Value: 'Agent Proposed External Follow-Up', Type: 'Input' },
            { Name: 'BodyPlainText', Value: 'Agent draft awaiting human approval.', Type: 'Input' },
        ];
        const runSendAsAgent = (params) =>
            sendAction.Run({
                Action: { ID: sendInboxActionId, Name: 'Send Inbox Message' },
                ContextUser: execUser,
                Provider: provider,
                Params: params,
                Context: { AgentID: testAgent.ID, AgentRunID: testAgentRun.ID },
                ActionExecutionLogID: testActionLog.ID,
            });

        // Until the user binds the agent to their connected account, the agent cannot send from it and no draft is stored
        const unboundParams = actionParams.map((p) => (p.Name === 'Subject' ? { ...p, Value: 'Unbound Agent Send Attempt' } : { ...p }));
        const unboundResult = await runSendAsAgent(unboundParams);
        assert.equal(unboundResult.Success, false, 'Agent without a binding MUST NOT send from a connected account');
        assert.match(unboundResult.Message, /This agent does not have permission to access your connected/);
        const unboundDrafts = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `AccountID = '${EscapeSQLString(localAccount.ID)}' AND Subject = 'Unbound Agent Send Attempt'`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(unboundDrafts.Success, true, unboundDrafts.ErrorMessage);
        assert.equal(unboundDrafts.Results.length, 0, 'Refused agent send MUST NOT persist a message');

        // execUser authorizes the agent on that connected account; bindings need an account type the organization has enabled
        const m365UcaType = await provider.GetEntityObject('MJ: User Connected Account Types', systemUser);
        assert.equal(await m365UcaType.Load(m365UcaTypeId), true, 'microsoft365 UCA type must load');
        if (!m365UcaType.IsEnabledForOrg) {
            m365UcaType.IsEnabledForOrg = true;
            assert.equal(await m365UcaType.Save(), true, m365UcaType.LatestResult?.CompleteMessage);
            restoreActions.push(async () => {
                m365UcaType.IsEnabledForOrg = false;
                await m365UcaType.Save();
            });
        }
        await saveTrackedEntity(
            provider,
            execUser,
            'MJ: User Connected Account Bindings',
            {
                UserConnectedAccountID: UNIFIED_INBOX_WORLD.connectedAccount.UserConnectedAccountID,
                UserID: execUser.ID,
                TargetEntityID: provider.EntityByName('MJ: AI Agents').ID,
                TargetRecordID: testAgent.ID,
                IsEnabled: true,
            },
            track,
        );
        const actionResult = await runSendAsAgent(actionParams);
        assert.equal(actionResult.Success, true, actionResult.Message);
        assert.equal(actionResult.ResultCode, 'PENDING_APPROVAL', 'Agent external send MUST route to PENDING_APPROVAL');

        const outcomeParam = actionParams.find((p) => p.Name === 'Outcome')?.Value;
        const approvalReqId = actionParams.find((p) => p.Name === 'ApprovalRequestID')?.Value;
        const agentMsgId = actionParams.find((p) => p.Name === 'MessageID')?.Value;
        assert.equal(outcomeParam, 'Pending Approval');
        assert.ok(approvalReqId, 'ApprovalRequestID must be created in MJ: AI Agent Requests');
        assert.ok(agentMsgId, 'Draft MessageID must be persisted');
        track('MJ: AI Agent Requests', approvalReqId);

        // Verify full audit trail on persisted MJ: Inbox Messages row AND zero delivery to source driver
        const agentMsgRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `ID = '${EscapeSQLString(agentMsgId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        const persistedAgentMsg = agentMsgRes.Results[0];
        assert.equal(persistedAgentMsg.OutboxState, 'Pending Approval');
        assert.equal(persistedAgentMsg.IsDraft, true);
        assert.equal(UUIDsEqual(persistedAgentMsg.InitiatedByAgentRunID, testAgentRun.ID), true);
        assert.equal(UUIDsEqual(persistedAgentMsg.ActionExecutionLogID, testActionLog.ID), true);
        assert.equal(UUIDsEqual(persistedAgentMsg.ApprovalRequestID, approvalReqId), true);
        const govDecision = JSON.parse(persistedAgentMsg.GovernanceDecisionJSON);
        assert.equal(govDecision.AllowedToSend, false);
        assert.equal(govDecision.RequiresApproval, true);
        // Verify approval Request JSON exposes ComposeTarget & CalendarResponse, and direct CRUD MetadataJSON edit is refused in Pending Approval (Cycle 4 F-1)
        const approvalReqRes = await rv.RunView(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter: `ID = '${EscapeSQLString(approvalReqId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(approvalReqRes.Success, true);
        assert.equal(approvalReqRes.Results.length, 1);
        const approvalReqPayload = JSON.parse(
            String(approvalReqRes.Results[0].Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''),
        );
        assert.equal(approvalReqPayload.ThreadProviderID, null, 'Brand-new Email approval Request JSON must expose normalized ThreadProviderID=null');
        assert.equal(approvalReqPayload.ComposeTarget, null, 'Approval Request JSON must include ComposeTarget');
        assert.equal(approvalReqPayload.CalendarResponse, null, 'Approval Request JSON must include CalendarResponse');

        const agentMsgEntity = await provider.GetEntityObject('MJ: Inbox Messages', execUser);
        assert.equal(await agentMsgEntity.Load(agentMsgId), true);
        agentMsgEntity.MetadataJSON = JSON.stringify({ composeTarget: { Source: 'Slack', ChannelID: 'uibx-sl-exec' } });
        const tamperedSaveOk = await agentMsgEntity.Save();
        assert.equal(tamperedSaveOk, false, 'Direct CRUD MetadataJSON save in Pending Approval MUST be refused by MJInboxMessageEntityServer');

        // Verify live DB MJInboxThreadEntityServer refuses direct ProviderThreadID, AccountID, and OwnerUserID changes (Cycle 4 F-1)
        const liveThreadEntity = await provider.GetEntityObject('MJ: Inbox Threads', execUser);
        assert.equal(await liveThreadEntity.Load(calInternalThread.ID), true);
        const origProviderThreadId = liveThreadEntity.ProviderThreadID;
        liveThreadEntity.ProviderThreadID = 'cal-uibx-cal-002-tampered';
        assert.equal(
            await liveThreadEntity.Save(),
            false,
            'Direct CRUD ProviderThreadID edit MUST be refused by MJInboxThreadEntityServer',
        );
        liveThreadEntity.Revert();
        liveThreadEntity.OwnerUserID = restrictedUser.ID;
        assert.equal(
            await liveThreadEntity.Save(),
            false,
            'Direct CRUD OwnerUserID edit MUST be refused by MJInboxThreadEntityServer',
        );
        liveThreadEntity.Revert();
        liveThreadEntity.IsStarred = !liveThreadEntity.IsStarred;
        assert.equal(
            await liveThreadEntity.Save(),
            true,
            'Benign direct UI field update (IsStarred) on MJ: Inbox Threads MUST remain allowed',
        );
        assert.equal(liveThreadEntity.ProviderThreadID, origProviderThreadId);

        // Verify live DB agent Calendar RSVP approval Request JSON binds the exact ThreadProviderID ('cal-uibx-cal-002')
        const calAgentRsvp = await inboxService.RespondToCalendarThread(provider, execUser, {
            ThreadID: calConflictThread.ID,
            Response: 'Accept',
            Comment: 'Live DB approval binding check for Calendar thread target.',
            TrustedAgentID: testAgent.ID,
            TrustedAgentRunID: testAgentRun.ID,
            ActionExecutionLogID: testActionLog.ID,
            ForceAgentGovernance: true,
        });
        assert.equal(calAgentRsvp.Success, true, calAgentRsvp.ErrorMessage);
        assert.equal(calAgentRsvp.OutboxState, 'Pending Approval');
        assert.ok(calAgentRsvp.ApprovalRequestID);
        track('MJ: AI Agent Requests', calAgentRsvp.ApprovalRequestID);
        const calApprovalReqRes = await rv.RunView(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter: `ID = '${EscapeSQLString(calAgentRsvp.ApprovalRequestID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(calApprovalReqRes.Success, true);
        const calApprovalPayload = JSON.parse(
            String(calApprovalReqRes.Results[0].Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''),
        );
        assert.equal(
            calApprovalPayload.ThreadProviderID,
            'cal-uibx-cal-002',
            'Calendar RSVP approval Request JSON MUST bind exact ThreadProviderID',
        );
        assert.equal(calApprovalPayload.CalendarResponse, 'Accept');

        assert.equal(
            diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email).Messages.length,
            beforeAgentMsgCount,
            'Agent external send MUST NOT write to source JSON driver before approval',
        );
        record('check-4-3tier-monotonic-governance-and-agent-action-approval');

        // =====================================================================
        // CHECK 4b (Cycle 6 F-1): BOUND REPLY/FORWARD SOURCE IMMUTABILITY & DIRECT CREATE GUARD
        // =====================================================================
        // 1. Live DB MJInboxMessageEntityServer refuses direct creates with real ProviderMessageID,
        //    non-draft direct creates, and boundReplySource injection in MetadataJSON!
        const plantedMsgEntity = await provider.GetEntityObject('MJ: Inbox Messages', execUser);
        plantedMsgEntity.ThreadID = rulesThread.ID;
        plantedMsgEntity.AccountID = localAccount.ID;
        plantedMsgEntity.OwnerUserID = execUser.ID;
        plantedMsgEntity.ProviderMessageID = 'uibx-em-001';
        plantedMsgEntity.Direction = 'Outbound';
        plantedMsgEntity.MessageKind = 'Original';
        plantedMsgEntity.AuthoredBy = 'Human';
        plantedMsgEntity.OutboxState = 'None';
        plantedMsgEntity.IsDraft = true;
        plantedMsgEntity.Subject = 'Planted Source Row';
        plantedMsgEntity.BodyPlainText = 'Must be refused.';
        assert.equal(
            await plantedMsgEntity.Save(),
            false,
            'Direct create supplying a real ProviderMessageID MUST be refused by MJInboxMessageEntityServer',
        );

        const nonDraftDirectEntity = await provider.GetEntityObject('MJ: Inbox Messages', execUser);
        nonDraftDirectEntity.ThreadID = rulesThread.ID;
        nonDraftDirectEntity.AccountID = localAccount.ID;
        nonDraftDirectEntity.OwnerUserID = execUser.ID;
        nonDraftDirectEntity.ProviderMessageID = `draft-nondraft-${Date.now()}`;
        nonDraftDirectEntity.Direction = 'Outbound';
        nonDraftDirectEntity.MessageKind = 'Original';
        nonDraftDirectEntity.AuthoredBy = 'Human';
        nonDraftDirectEntity.OutboxState = 'None';
        nonDraftDirectEntity.IsDraft = false;
        nonDraftDirectEntity.Subject = 'Non-Draft Create';
        nonDraftDirectEntity.BodyPlainText = 'Must be refused.';
        assert.equal(
            await nonDraftDirectEntity.Save(),
            false,
            'Direct create with IsDraft=false MUST be refused by MJInboxMessageEntityServer',
        );

        const injectedBoundMetaEntity = await provider.GetEntityObject('MJ: Inbox Messages', execUser);
        injectedBoundMetaEntity.ThreadID = rulesThread.ID;
        injectedBoundMetaEntity.AccountID = localAccount.ID;
        injectedBoundMetaEntity.OwnerUserID = execUser.ID;
        injectedBoundMetaEntity.ProviderMessageID = `draft-meta-${Date.now()}`;
        injectedBoundMetaEntity.Direction = 'Outbound';
        injectedBoundMetaEntity.MessageKind = 'Forward';
        injectedBoundMetaEntity.AuthoredBy = 'Human';
        injectedBoundMetaEntity.OutboxState = 'None';
        injectedBoundMetaEntity.IsDraft = true;
        injectedBoundMetaEntity.MetadataJSON = JSON.stringify({
            boundReplySource: {
                MessageID: rulesThreadDetail.Messages[0].ID,
                ProviderMessageID: 'uibx-em-003',
                CanonicalDigest: 'a'.repeat(64),
            },
        });
        assert.equal(
            await injectedBoundMetaEntity.Save(),
            false,
            'Direct create injecting boundReplySource in MetadataJSON MUST be refused by MJInboxMessageEntityServer',
        );

        // 2. Live DB Email Forward on BOTH Pending Approval and Queued Undo paths binds uibx-em-003
        //    at queue/submit time and MUST NOT leak a newer confidential inbound message synced before dispatch!
        const liveAgentFwd = await inboxService.SendOrReply(provider, execUser, {
            ThreadID: rulesThread.ID,
            MessageKind: 'Forward',
            Recipients: externalRecipients,
            Subject: 'Fwd: [P0 Security] TLS Certificate Rotation Schedule (Approval)',
            BodyPlainText: 'Approved forward of TLS schedule.',
            TrustedAgentID: testAgent.ID,
            TrustedAgentRunID: testAgentRun.ID,
            ActionExecutionLogID: testActionLog.ID,
            ForceAgentGovernance: true,
        });
        assert.equal(liveAgentFwd.Success, true, liveAgentFwd.ErrorMessage);
        assert.equal(liveAgentFwd.OutboxState, 'Pending Approval');
        assert.ok(liveAgentFwd.ApprovalRequestID);
        track('MJ: AI Agent Requests', liveAgentFwd.ApprovalRequestID);

        const liveFwdReqEntity = await provider.GetEntityObject('MJ: AI Agent Requests', execUser);
        assert.equal(await liveFwdReqEntity.Load(liveAgentFwd.ApprovalRequestID), true);
        const liveFwdReqPayload = JSON.parse(
            String(liveFwdReqEntity.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''),
        );
        assert.equal(liveFwdReqPayload.MessageKind, 'Forward', 'Forward approval Request JSON MUST include MessageKind=Forward');
        assert.equal(
            liveFwdReqPayload.ReplySource?.ProviderMessageID,
            'uibx-em-003',
            'Forward approval Request JSON MUST bind ReplySource.ProviderMessageID=uibx-em-003',
        );
        assert.equal(liveFwdReqPayload.ReplySource?.SenderAddress, 'alerts@vendor-monitor.example');
        assert.equal(liveFwdReqPayload.ReplySource?.Subject, '[P0 Security] TLS Certificate Rotation Schedule');
        assert.ok(
            String(liveFwdReqPayload.ReplySource?.BodyPreview ?? '').includes('edge TLS certificate rotation'),
            'Forward approval Request JSON MUST preview the source message content being forwarded',
        );

        // Also queue a human Email Forward in 10s Queued Undo on the same thread before the secret arrives!
        const liveHumanFwd = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: rulesThread.ID,
            MessageKind: 'Forward',
            RecipientsJSON: JSON.stringify(externalRecipients),
            Subject: 'Fwd: [P0 Security] TLS Certificate Rotation Schedule (Undo)',
            BodyPlainText: 'Human queued forward of TLS schedule.',
            ExpectedAudienceHash: validExternalHash,
            ExternalAcknowledged: true,
        });
        assert.equal(liveHumanFwd.Success, true, liveHumanFwd.ErrorMessage);
        assert.equal(liveHumanFwd.OutboxState, 'Queued Undo');

        // Approve the agent Forward as execUser inside direct human client CRUD boundary
        liveFwdReqEntity.Status = 'Approved';
        liveFwdReqEntity.ResponseByUserID = execUser.ID;
        const approvedSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            liveFwdReqEntity.Save(),
        );
        assert.equal(approvedSaved, true, liveFwdReqEntity.LatestResult?.CompleteMessage);

        // Append & sync a newer confidential inbound message into thr-uibx-em-rules BEFORE dispatch!
        // Everyone already on the thread (the original sender and the forward recipient queued above) is on CC, because a
        // message that drops a participant is split into its own thread and would no longer test this one.
        AppendLocalJsonItems(
            tempMockDir,
            UNIFIED_INBOX_WORLD.principals.exec.Email,
            {
                Messages: [
                    {
                        ID: 'uibx-em-003-secret-late',
                        ThreadID: 'thr-uibx-em-rules',
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: 'cfo@meridian.example',
                        FromName: 'Claire Vance',
                        To: UNIFIED_INBOX_WORLD.principals.exec.Email,
                        ToRecipients: [UNIFIED_INBOX_WORLD.principals.exec.Email],
                        CCRecipients: ['alerts@vendor-monitor.example', ...externalRecipients.map((r) => r.Address)],
                        BCCRecipients: [],
                        Subject: 'Re: [P0 Security] TLS Certificate Rotation Schedule',
                        Body: 'INTERNAL ONLY: walk-away price is 4.2M — do not forward externally.',
                        IsRead: false,
                        IsArchived: false,
                        IsStarred: false,
                        CreatedAt: '2026-12-25T12:30:00.000Z',
                        ReceivedAt: '2026-12-25T12:30:00.000Z',
                    },
                ],
            },
            { Format: 'chunk' },
        );
        const lateSecretSync = await inboxService.SyncAccount(provider, execUser, localAccount.ID, false);
        assert.equal(lateSecretSync.Success, true, lateSecretSync.ErrorMessage);

        const liveApprovedOut = await inboxService.ProcessApprovedSendRequests(provider, execUser);
        assert.equal(liveApprovedOut.SentCount, 1, `Expected 1 approved Forward sent: ${JSON.stringify(liveApprovedOut)}`);
        assert.equal(liveApprovedOut.Errors.length, 0, JSON.stringify(liveApprovedOut.Errors));

        const liveFlushedFwd = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(liveFlushedFwd, 1, 'Expected 1 Queued Undo Forward flushed');

        const diskAfterBoundFwds = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email);
        const delivLiveApprovalFwd = diskAfterBoundFwds.Messages.find(
            (m) => m.Direction === 'Outbound' && m.Subject === 'Fwd: [P0 Security] TLS Certificate Rotation Schedule (Approval)',
        );
        const delivLiveUndoFwd = diskAfterBoundFwds.Messages.find(
            (m) => m.Direction === 'Outbound' && m.Subject === 'Fwd: [P0 Security] TLS Certificate Rotation Schedule (Undo)',
        );
        assert.ok(delivLiveApprovalFwd, 'Approved live Forward must be delivered to source JSON');
        assert.ok(delivLiveUndoFwd, 'Queued Undo live Forward must be delivered to source JSON');
        assert.equal(
            delivLiveApprovalFwd.Body,
            'Approved forward of TLS schedule.\n\n--- Forwarded message ---\nAutomated reminder: edge TLS certificate rotation completes at 02:00 UTC with zero downtime expected.',
            'Approved live Forward MUST contain exact original uibx-em-003 body',
        );
        assert.equal(
            delivLiveUndoFwd.Body,
            'Human queued forward of TLS schedule.\n\n--- Forwarded message ---\nAutomated reminder: edge TLS certificate rotation completes at 02:00 UTC with zero downtime expected.',
            'Queued Undo live Forward MUST contain exact original uibx-em-003 body',
        );
        assert.equal(delivLiveApprovalFwd.Body.includes('INTERNAL ONLY'), false, 'Approved Forward must NOT leak newer secret');
        assert.equal(delivLiveUndoFwd.Body.includes('INTERNAL ONLY'), false, 'Queued Undo Forward must NOT leak newer secret');

        // 3. Cycle 7 F-1: Live DB MJInboxMessageEntityServer refuses direct SenderAddress, SenderName,
        //    ReceivedAt, and AttachmentsJSON edits on synced rows, allows IsRead toggle, and a later
        //    default human Reply (with no recipient override) still delivers to the original sender!
        const syncedSecretMsgRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `ThreadID = '${EscapeSQLString(rulesThread.ID)}' AND ProviderMessageID = 'uibx-em-003-secret-late'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(syncedSecretMsgRes.Success && syncedSecretMsgRes.Results.length === 1, true);
        const liveSyncedMsg = await provider.GetEntityObject('MJ: Inbox Messages', execUser);
        assert.equal(await liveSyncedMsg.Load(syncedSecretMsgRes.Results[0].ID), true);
        assert.equal(liveSyncedMsg.SenderAddress, 'cfo@meridian.example');

        liveSyncedMsg.SenderAddress = 'mallory@meridian.example';
        assert.equal(
            await liveSyncedMsg.Save(),
            false,
            'Direct SenderAddress update by exec user on a synced row MUST return false',
        );
        liveSyncedMsg.Revert();

        liveSyncedMsg.SenderName = 'Claire Vance (Forged)';
        assert.equal(
            await liveSyncedMsg.Save(),
            false,
            'Direct SenderName update by exec user on a synced row MUST return false',
        );
        liveSyncedMsg.Revert();

        liveSyncedMsg.ReceivedAt = new Date('2020-01-01T00:00:00.000Z');
        assert.equal(
            await liveSyncedMsg.Save(),
            false,
            'Direct ReceivedAt update by exec user on a synced row MUST return false',
        );
        liveSyncedMsg.Revert();

        liveSyncedMsg.AttachmentsJSON = JSON.stringify([{ filename: 'forged.pdf' }]);
        assert.equal(
            await liveSyncedMsg.Save(),
            false,
            'Direct AttachmentsJSON update by exec user on a synced row MUST return false',
        );
        liveSyncedMsg.Revert();

        const origSyncedRead = Boolean(liveSyncedMsg.IsRead);
        liveSyncedMsg.IsRead = !origSyncedRead;
        assert.equal(
            await liveSyncedMsg.Save(),
            true,
            'Direct IsRead toggle on a synced row MUST remain allowed',
        );
        liveSyncedMsg.IsRead = origSyncedRead;
        assert.equal(await liveSyncedMsg.Save(), true);

        // Default human Reply with no recipient override must still target original sender cfo@meridian.example!
        const liveDefaultReply = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: rulesThread.ID,
            MessageKind: 'Reply',
            BodyPlainText: 'Cycle 7 F-1 default reply integrity verification.',
        });
        assert.equal(liveDefaultReply.Success, true, liveDefaultReply.ErrorMessage);
        assert.equal(liveDefaultReply.OutboxState, 'Queued Undo');

        const flushedDefaultReply = await inboxService.FlushDueOutboxMessages(
            provider,
            execUser,
            new Date(Date.now() + 20_000),
        );
        assert.equal(flushedDefaultReply, 1, 'Expected default Reply Queued Undo message to flush cleanly');

        const diskAfterDefaultReply = diskCheckDriver.LoadOrSeedMailbox(UNIFIED_INBOX_WORLD.principals.exec.Email);
        const deliveredDefaultReply = diskAfterDefaultReply.Messages.find(
            (m) => m.Direction === 'Outbound' && m.Body === 'Cycle 7 F-1 default reply integrity verification.',
        );
        assert.ok(deliveredDefaultReply, 'Default human Reply must be delivered to source JSON driver');
        assert.deepEqual(
            deliveredDefaultReply.ToRecipients ?? [deliveredDefaultReply.To],
            ['cfo@meridian.example'],
            'Default Reply MUST still target original sender cfo@meridian.example and never mallory@meridian.example',
        );
        record('check-4b-bound-reply-forward-source-immutability-and-direct-create-guard');

        // =====================================================================
        // CHECK 5: T0 DETERMINISTIC ENTITY SELF-LINKING + LIVE FLS/RLS ENFORCEMENT
        // =====================================================================
        const execThreadLinks = JSON.parse(getOut.LinksJSON);
        const execReanchored = JSON.parse(getOut.ReanchoredLinksJSON);
        const companyLink = execThreadLinks.find(
            (l) => UUIDsEqual(l.TargetEntityID, companyEntity.ID) && UUIDsEqual(l.TargetRecordID, targetCompany.ID),
        );
        assert.ok(companyLink, 'Principal A MUST see T0 inline link to Meridian Apex Holdings');
        assert.ok(companyLink.TextQuoteAnchorJSON, 'T0 link MUST carry keyed HMAC-SHA-256 TextQuoteAnchorJSON');
        const anchorObj = JSON.parse(companyLink.TextQuoteAnchorJSON);
        assert.equal(anchorObj.Exact, 'Meridian Apex Holdings');
        assert.equal(anchorObj.CanonicalDigest.length, 64);
        const matchedReanchor = execReanchored.find((r) => UUIDsEqual(r.LinkID, companyLink.LinkID ?? companyLink.ID));
        assert.equal(matchedReanchor?.Anchor?.Matched, true, 'Reanchored T0 quote must match');

        // Principal A hovercard succeeds
        const execHover = await routeOp(provider, execUser, 'Inbox.ResolveEntityHovercard', {
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
        });
        assert.equal(execHover.Allowed, true, 'Principal A MUST be allowed to view company hovercard');
        assert.equal(execHover.DisplayName, 'Meridian Apex Holdings');
        assert.ok(JSON.parse(execHover.FieldsJSON || '{}').Name === 'Meridian Apex Holdings');

        // Principal B (Restricted Analyst) MUST NEVER see unauthorized company links, hovercards, or Principal A's threads!
        const restrictedHover = await routeOp(provider, restrictedUser, 'Inbox.ResolveEntityHovercard', {
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
        });
        assert.equal(restrictedHover.Allowed, false, 'Principal B MUST be denied company hovercard');
        assert.equal(restrictedHover.FieldsJSON, undefined, 'Principal B MUST receive zero hovercard fields');

        const resolveCompanyCandidates = (user) =>
            new DeterministicT0Resolver().ResolveCandidates(
                provider,
                { UserID: user.ID, ContextUser: user, IsSystem: false },
                'Please review Meridian Apex Holdings (meridian-apex.example).',
                process.env[INBOX_HMAC_SECRET_ENV],
                [],
                [{ EntityName: 'MJ: Companies', DisplayField: 'Name', CodeField: 'Domain', MatchMode: 'Scan' }],
            );
        const execT0Candidates = await resolveCompanyCandidates(execUser);
        assert.ok(
            execT0Candidates.some((c) => UUIDsEqual(c.TargetRecordID, targetCompany.ID)),
            'Principal A MUST receive the company T0 link for the same text, so the 0 below comes from permissions',
        );
        const restrictedT0Candidates = await resolveCompanyCandidates(restrictedUser);
        assert.equal(
            restrictedT0Candidates.length,
            0,
            'Principal B MUST receive 0 T0 links to unauthorized MJ: Companies records',
        );

        const restrictedGetThread = await routeOp(provider, restrictedUser, 'Inbox.GetThread', {
            ThreadID: renewalThread.ID,
        });
        assert.equal(restrictedGetThread.Found, false, 'Principal B MUST NOT read Principal A threads (RLS)');
        record('check-5-t0-self-linking-and-live-fls-rls-isolation');

        // =====================================================================
        // CHECK 6: PrivateLink vs. Click-to-Redact SharedSnapshot PROMOTION
        // =====================================================================
        // 6a. PrivateLink on renewal thread -> visible to Principal A, invisible to Principal B & ListSnapshotsForRecord
        const privAttach = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
            ThreadID: renewalThread.ID,
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
            Mode: 'Private Link',
        });
        assert.equal(privAttach.Success, true, privAttach.ErrorMessage);
        assert.equal(privAttach.LinkKind, 'Private Link');

        const execSnapsBefore = await routeOp(provider, execUser, 'Inbox.ListSnapshotsForRecord', {
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
        });
        assert.equal(execSnapsBefore.Allowed, true);
        assert.equal(JSON.parse(execSnapsBefore.SnapshotsJSON).length, 0, 'PrivateLink MUST NOT appear in shared snapshots');

        const restrictedPrivLinksRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Entity Links',
                ExtraFilter: `ID = '${EscapeSQLString(privAttach.LinkID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            restrictedUser,
        );
        assert.equal(restrictedPrivLinksRes.Results.length, 0, 'PrivateLink MUST be invisible to Principal B');

        // 6b. SharedSnapshot on promoThread (contains blocking SSN 123-45-6789 + warning 'strictly confidential')
        const promoDetail = await inboxService.GetThread(provider, execUser, promoThread.ID);
        const promoMsg = promoDetail.Messages[0];
        const ssnToken = '123-45-6789';
        const ssnStart = promoMsg.BodyPlainText.indexOf(ssnToken);
        assert.ok(ssnStart >= 0, 'Promotion fixture message must contain synthetic SSN');
        const ssnAnchor = CreateTextQuoteAnchor(
            promoMsg.BodyPlainText,
            ssnStart,
            ssnStart + ssnToken.length,
            process.env[INBOX_HMAC_SECRET_ENV],
        );

        // Unredacted SharedSnapshot MUST be blocked by Pre-Flight (SSN_PATTERN)
        const blockedPromo = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
            ThreadID: promoThread.ID,
            MessageID: promoMsg.ID,
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
            Mode: 'Shared Snapshot',
            SinkDriverClass: 'CoreInboxSnapshot',
            AcknowledgeWarnings: true,
        });
        assert.equal(blockedPromo.Success, false, 'Unredacted SSN MUST block SharedSnapshot even with AcknowledgeWarnings=true');

        // PreviewPromotion with click-to-redact TextQuoteAnchor removes blocking finding
        const redactionSpans = [{ Anchor: ssnAnchor, ReplacementLabel: '[SSN-REDACTED]' }];
        const previewOut = await routeOp(provider, execUser, 'Inbox.PreviewPromotion', {
            ThreadID: promoThread.ID,
            MessageID: promoMsg.ID,
            RedactionSpansJSON: JSON.stringify(redactionSpans),
        });
        assert.equal(previewOut.Success, true, previewOut.ErrorMessage);
        assert.equal(previewOut.HasBlockingWarnings, false, 'Redacting SSN must clear blocking pre-flight warning');
        assert.equal(previewOut.RedactedText.includes(ssnToken), false);
        assert.equal(previewOut.RedactedText.includes('[SSN-REDACTED]'), true);

        // Non-blocking warning without AcknowledgeWarnings MUST be refused
        const unackedWarn = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
            ThreadID: promoThread.ID,
            MessageID: promoMsg.ID,
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
            Mode: 'Shared Snapshot',
            SinkDriverClass: 'CoreInboxSnapshot',
            RedactionSpansJSON: JSON.stringify(redactionSpans),
            AcknowledgeWarnings: false,
        });
        assert.equal(unackedWarn.Success, false, 'Non-blocking warnings must require AcknowledgeWarnings=true');

        // Redacted + acknowledged SharedSnapshot succeeds via CoreInboxSnapshot sink!
        const sharedSnapOut = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
            ThreadID: promoThread.ID,
            MessageID: promoMsg.ID,
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
            Mode: 'Shared Snapshot',
            SinkDriverClass: 'CoreInboxSnapshot',
            RedactionSpansJSON: JSON.stringify(redactionSpans),
            AcknowledgeWarnings: true,
        });
        assert.equal(sharedSnapOut.Success, true, sharedSnapOut.ErrorMessage);
        assert.equal(sharedSnapOut.LinkKind, 'Shared Snapshot');
        assert.ok(sharedSnapOut.SinkRecordID, 'CoreInboxSnapshot sink must return SinkRecordID');

        // Principal A sees redacted snapshot; Principal B is denied access to target record!
        const execSnapsAfter = await routeOp(provider, execUser, 'Inbox.ListSnapshotsForRecord', {
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
        });
        assert.equal(execSnapsAfter.Allowed, true);
        const snaps = JSON.parse(execSnapsAfter.SnapshotsJSON);
        assert.equal(snaps.length, 1);
        assert.equal(snaps[0].RedactedSnapshotText.includes('[SSN-REDACTED]'), true);
        assert.equal(snaps[0].RedactedSnapshotText.includes(ssnToken), false);

        const restrictedSnaps = await routeOp(provider, restrictedUser, 'Inbox.ListSnapshotsForRecord', {
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
        });
        assert.equal(restrictedSnaps.Allowed, false, 'Principal B MUST be denied SharedSnapshots for unauthorized records');
        assert.equal(JSON.parse(restrictedSnaps.SnapshotsJSON).length, 0);
        record('check-6-private-link-vs-click-to-redact-shared-snapshot');

        // =====================================================================
        // CHECK 6b (Cycle 12 F-1): REPLY -> UNDO -> ATTACH -> DISCARD & LEGACY LINK CLEANUP
        // =====================================================================
        // 1. Reply on renewalThread -> Undo (leaves cancelled row last in thread)
        const renewalBeforeUndo = await inboxService.GetThread(provider, execUser, renewalThread.ID);
        const latestRealRenewalMsg = [...renewalBeforeUndo.Messages]
            .reverse()
            .find((m) => !m.IsDraft && (m.OutboxState === 'None' || m.OutboxState === 'Sent'));
        assert.ok(latestRealRenewalMsg, 'renewalThread must have a real message before reply/undo');

        const undoneReplyOut = await routeOp(provider, execUser, 'Inbox.ReplyToThread', {
            ThreadID: renewalThread.ID,
            MessageKind: 'Reply',
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'Re: Renewal Confirmation',
            BodyPlainText: 'UNSENT_CYCLE12_REPLY_TEXT_MUST_NEVER_BE_ATTACHED',
        });
        assert.equal(undoneReplyOut.Success, true, undoneReplyOut.ErrorMessage);
        assert.equal(undoneReplyOut.OutboxState, 'Queued Undo');
        assert.ok(undoneReplyOut.MessageID);
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.CancelUndoOutbox', { MessageID: undoneReplyOut.MessageID })).Success,
            true,
            'CancelUndoOutbox on renewalThread reply must succeed',
        );

        // Verify cancelled row is now the last row on the thread
        const renewalAfterUndo = await inboxService.GetThread(provider, execUser, renewalThread.ID);
        assert.equal(
            UUIDsEqual(renewalAfterUndo.Messages[renewalAfterUndo.Messages.length - 1].ID, undoneReplyOut.MessageID),
            true,
            'Cancelled reply should be the last message row on the thread',
        );

        // 2. Explicit MessageID pointing to the cancelled reply is rejected by PreviewPromotion and AttachToRecord (both modes)
        const explicitUnsentPreview = await routeOp(provider, execUser, 'Inbox.PreviewPromotion', {
            ThreadID: renewalThread.ID,
            MessageID: undoneReplyOut.MessageID,
        });
        assert.equal(explicitUnsentPreview.Success, false, 'PreviewPromotion must reject explicit cancelled MessageID');
        assert.match(String(explicitUnsentPreview.ErrorMessage ?? ''), /has not been sent/i);

        for (const mode of ['Private Link', 'Shared Snapshot']) {
            const explicitUnsentAttach = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
                ThreadID: renewalThread.ID,
                MessageID: undoneReplyOut.MessageID,
                TargetEntityID: companyEntity.ID,
                TargetRecordID: targetCompany.ID,
                Mode: mode,
                AcknowledgeWarnings: true,
            });
            assert.equal(explicitUnsentAttach.Success, false, `AttachToRecord (${mode}) must reject explicit cancelled MessageID`);
            assert.match(String(explicitUnsentAttach.ErrorMessage ?? ''), /has not been sent/i);
        }

        // 3. Omitted MessageID selects latestRealRenewalMsg (NOT undoneReplyOut.MessageID) for PreviewPromotion & AttachToRecord!
        const omittedRenewalPreview = await routeOp(provider, execUser, 'Inbox.PreviewPromotion', {
            ThreadID: renewalThread.ID,
        });
        assert.equal(omittedRenewalPreview.Success, true, omittedRenewalPreview.ErrorMessage);
        assert.equal(
            omittedRenewalPreview.RedactedText.includes('UNSENT_CYCLE12_REPLY_TEXT_MUST_NEVER_BE_ATTACHED'),
            false,
            'PreviewPromotion must never return unsent reply text',
        );

        const omittedRenewalAttach = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
            ThreadID: renewalThread.ID,
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
            Mode: 'Shared Snapshot',
            SinkDriverClass: 'CoreInboxSnapshot',
            AcknowledgeWarnings: true,
        });
        assert.equal(omittedRenewalAttach.Success, true, omittedRenewalAttach.ErrorMessage);
        const createdRenewalSnapRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Entity Links',
                Fields: ['ID', 'MessageID', 'RedactedSnapshotText'],
                ExtraFilter: `ID = '${EscapeSQLString(omittedRenewalAttach.LinkID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(createdRenewalSnapRes.Success && createdRenewalSnapRes.Results.length === 1, true);
        assert.equal(
            UUIDsEqual(createdRenewalSnapRes.Results[0].MessageID, latestRealRenewalMsg.ID),
            true,
            'Shared Snapshot created with omitted MessageID must link latestRealRenewalMsg.ID, not the cancelled reply',
        );
        assert.equal(
            String(createdRenewalSnapRes.Results[0].RedactedSnapshotText ?? '').includes(
                'UNSENT_CYCLE12_REPLY_TEXT_MUST_NEVER_BE_ATTACHED',
            ),
            false,
            'Shared Snapshot RedactedSnapshotText must never contain unsent reply text',
        );

        // 4. Discarding the cancelled reply succeeds cleanly while leaving the real message & its Shared Snapshot intact!
        const discardAfterAttach = await routeOp(provider, execUser, 'Inbox.DiscardDraft', {
            MessageID: undoneReplyOut.MessageID,
        });
        assert.equal(
            discardAfterAttach.Success,
            true,
            `DiscardDraft after AttachToRecord must succeed: ${discardAfterAttach.ErrorMessage ?? 'unknown'}`,
        );
        await assertRowsState('MJ: Inbox Messages', undoneReplyOut.MessageID, 0, 'Cancelled reply deleted cleanly');
        await assertRowsState('MJ: Inbox Messages', latestRealRenewalMsg.ID, 1, 'Real message preserved');
        await assertRowsState('MJ: Inbox Entity Links', omittedRenewalAttach.LinkID, 1, 'Real message Shared Snapshot preserved');

        // 5. Unsent-only compose thread: Attach/Preview rejected; pre-existing caller Private Links are cleaned up atomically by DiscardDraft;
        //    pre-existing Shared Snapshot blocks DiscardDraft with specific error and rolls back cleanly!
        const unsentComposePriv = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'Cycle 12 Unsent Compose Private Link Cleanup',
            BodyPlainText: 'Unsent compose draft with legacy Private Links.',
        });
        assert.equal(unsentComposePriv.Success, true, unsentComposePriv.ErrorMessage);
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.CancelUndoOutbox', { MessageID: unsentComposePriv.MessageID })).Success,
            true,
        );

        const unsentOnlyPreview = await routeOp(provider, execUser, 'Inbox.PreviewPromotion', {
            ThreadID: unsentComposePriv.ThreadID,
        });
        assert.equal(unsentOnlyPreview.Success, false, 'Unsent-only compose thread PreviewPromotion must fail without snippet fallback');
        assert.match(String(unsentOnlyPreview.ErrorMessage ?? ''), /no sent or received messages/i);

        const unsentOnlyAttach = await routeOp(provider, execUser, 'Inbox.AttachToRecord', {
            ThreadID: unsentComposePriv.ThreadID,
            TargetEntityID: companyEntity.ID,
            TargetRecordID: targetCompany.ID,
            Mode: 'Private Link',
        });
        assert.equal(unsentOnlyAttach.Success, false, 'Unsent-only compose thread AttachToRecord must fail');
        assert.match(String(unsentOnlyAttach.ErrorMessage ?? ''), /no sent or received messages/i);

        // Seed pre-existing caller Private Links on both the unsent message and its empty thread, then DiscardDraft -> deletes links + message + thread!
        const legacyMsgPrivLink = await provider.GetEntityObject('MJ: Inbox Entity Links', execUser);
        legacyMsgPrivLink.NewRecord();
        legacyMsgPrivLink.ThreadID = unsentComposePriv.ThreadID;
        legacyMsgPrivLink.MessageID = unsentComposePriv.MessageID;
        legacyMsgPrivLink.ResolvedForUserID = execUser.ID;
        legacyMsgPrivLink.TargetEntityID = companyEntity.ID;
        legacyMsgPrivLink.TargetRecordID = targetCompany.ID;
        legacyMsgPrivLink.ResolverID = t0Resolver.ID;
        legacyMsgPrivLink.LinkKind = 'Private Link';
        legacyMsgPrivLink.Confidence = 1;
        legacyMsgPrivLink.State = 'Confirmed';
        assert.equal(
            await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Entity Links'], () => legacyMsgPrivLink.Save()),
            true,
            legacyMsgPrivLink.LatestResult?.CompleteMessage,
        );
        const legacyMsgPrivLinkId = legacyMsgPrivLink.ID;

        const legacyThrPrivLink = await provider.GetEntityObject('MJ: Inbox Entity Links', execUser);
        legacyThrPrivLink.NewRecord();
        legacyThrPrivLink.ThreadID = unsentComposePriv.ThreadID;
        legacyThrPrivLink.MessageID = null;
        legacyThrPrivLink.ResolvedForUserID = execUser.ID;
        legacyThrPrivLink.TargetEntityID = companyEntity.ID;
        legacyThrPrivLink.TargetRecordID = targetCompany.ID;
        legacyThrPrivLink.ResolverID = t0Resolver.ID;
        legacyThrPrivLink.LinkKind = 'Private Link';
        legacyThrPrivLink.Confidence = 1;
        legacyThrPrivLink.State = 'Confirmed';
        assert.equal(
            await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Entity Links'], () => legacyThrPrivLink.Save()),
            true,
            legacyThrPrivLink.LatestResult?.CompleteMessage,
        );
        const legacyThrPrivLinkId = legacyThrPrivLink.ID;

        const discardPrivLinkedCompose = await routeOp(provider, execUser, 'Inbox.DiscardDraft', {
            MessageID: unsentComposePriv.MessageID,
        });
        assert.equal(
            discardPrivLinkedCompose.Success,
            true,
            `DiscardDraft must delete caller Private Links and prune empty thread: ${discardPrivLinkedCompose.ErrorMessage ?? 'unknown'}`,
        );
        await assertRowsState('MJ: Inbox Entity Links', legacyMsgPrivLinkId, 0, 'Message Private Link deleted on discard');
        await assertRowsState('MJ: Inbox Entity Links', legacyThrPrivLinkId, 0, 'Thread Private Link deleted on prune');
        await assertRowsState('MJ: Inbox Messages', unsentComposePriv.MessageID, 0, 'Unsent compose message deleted');
        await assertRowsState('MJ: Inbox Threads', unsentComposePriv.ThreadID, 0, 'Empty compose thread deleted');

        // Seed pre-existing Shared Snapshot on an unsent compose draft -> DiscardDraft MUST fail with specific Shared Snapshot error!
        const unsentComposeSnap = await routeOp(provider, execUser, 'Inbox.SendMessage', {
            AccountID: localAccount.ID,
            RecipientsJSON: JSON.stringify([{ Address: 'marcus.hale@meridian.example', Role: 'To', IsExternal: false }]),
            Subject: 'Cycle 12 Unsent Compose Shared Snapshot Guard',
            BodyPlainText: 'Unsent compose draft referenced by legacy Shared Snapshot.',
        });
        assert.equal(unsentComposeSnap.Success, true, unsentComposeSnap.ErrorMessage);
        assert.equal(
            (await routeOp(provider, execUser, 'Inbox.CancelUndoOutbox', { MessageID: unsentComposeSnap.MessageID })).Success,
            true,
        );
        const legacySnapLink = await provider.GetEntityObject('MJ: Inbox Entity Links', execUser);
        legacySnapLink.NewRecord();
        legacySnapLink.ThreadID = unsentComposeSnap.ThreadID;
        legacySnapLink.MessageID = unsentComposeSnap.MessageID;
        legacySnapLink.ResolvedForUserID = execUser.ID;
        legacySnapLink.TargetEntityID = companyEntity.ID;
        legacySnapLink.TargetRecordID = targetCompany.ID;
        legacySnapLink.ResolverID = t0Resolver.ID;
        legacySnapLink.LinkKind = 'Shared Snapshot';
        legacySnapLink.RedactedSnapshotText = 'Legacy shared snapshot text';
        legacySnapLink.Confidence = 1;
        legacySnapLink.State = 'Confirmed';
        assert.equal(
            await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Entity Links'], () => legacySnapLink.Save()),
            true,
            legacySnapLink.LatestResult?.CompleteMessage,
        );
        track('MJ: Inbox Entity Links', legacySnapLink.ID);

        const discardSnapBlocked = await routeOp(provider, execUser, 'Inbox.DiscardDraft', {
            MessageID: unsentComposeSnap.MessageID,
        });
        assert.equal(discardSnapBlocked.Success, false, 'DiscardDraft MUST refuse when a Shared Snapshot references the message');
        assert.match(String(discardSnapBlocked.ErrorMessage ?? ''), /Shared Snapshot/i);
        await assertRowsState('MJ: Inbox Messages', unsentComposeSnap.MessageID, 1, 'Unsent message kept when Shared Snapshot blocks discard');
        await assertRowsState('MJ: Inbox Threads', unsentComposeSnap.ThreadID, 1, 'Thread kept when Shared Snapshot blocks discard');
        await assertRowsState('MJ: Inbox Entity Links', legacySnapLink.ID, 1, 'Shared Snapshot kept intact');

        record('check-6b-attach-skips-unsent-and-discard-handles-links');

        // =====================================================================
        // CHECK 7b: EnableAITriage=true (Org -> User prompt override) RUNS
        //           SWAPPABLE TRIAGE HOOK BEFORE OPTIONAL AGENT EXTENSIONS
        // =====================================================================
        orgPolicyEntity.EnableAITriage = true;
        assert.equal(await orgPolicyEntity.Save(), true, orgPolicyEntity.LatestResult?.CompleteMessage);

        // Register temporary enabled Axis-4 agent extension in DB to prove ordering
        const extRow = await saveTrackedEntity(
            provider,
            systemUser,
            'MJ: Inbox Agent Extensions',
            {
                Name: 'IT Timeline Agent Extension',
                DisplayName: 'IT Timeline Extension',
                DriverClass: TIMELINE_EXTENSION_DRIVER_CLASS,
                UISlotsJSON: JSON.stringify(['TopBannerSlot']),
                SubscribedEventsJSON: JSON.stringify(['MessageArrived']),
                RequiredScopesJSON: JSON.stringify(['inbox.read']),
                Priority: 10,
                IsEnabled: true,
            },
            track,
        );

        const resolvedForTriage = await LoadAndResolveEffectiveInboxPolicy(provider, execUser);
        assert.equal(resolvedForTriage.EffectivePolicy.EnableAITriage, true);
        assert.equal(
            UUIDsEqual(
                resolvedForTriage.EffectivePolicy.DefaultTriagePromptID,
                UNIFIED_INBOX_WORLD.prompts.UserTriagePromptID,
            ),
            true,
            'User-tier DefaultTriagePromptID must override Org-tier prompt when EnableAITriage=true',
        );

        extensionEventTimeline.length = 0;
        const priorPromptCalls = promptCalls.length;
        AppendLocalJsonItems(
            tempMockDir,
            UNIFIED_INBOX_WORLD.principals.exec.Email,
            {
                Messages: [
                    {
                        ID: 'uibx-em-triage-001',
                        ThreadID: 'thr-uibx-em-triage-001',
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: 'elena.vance@northstar-partner.example',
                        FromName: 'Elena Vance',
                        To: UNIFIED_INBOX_WORLD.principals.exec.Email,
                        ToRecipients: [UNIFIED_INBOX_WORLD.principals.exec.Email],
                        CCRecipients: [],
                        BCCRecipients: [],
                        Subject: 'AI Triage Hook Ordering Proof',
                        Body: 'Verify swappable triage prompt runs before optional agent extension.',
                        IsRead: false,
                        CreatedAt: '2026-12-25T11:30:00.000Z',
                        ReceivedAt: '2026-12-25T11:30:00.000Z',
                    },
                ],
            },
            { Format: 'chunk' },
        );

        const triageSync = await inboxService.SyncAccount(provider, execUser, localAccount.ID, false);
        assert.equal(triageSync.Success, true, triageSync.ErrorMessage);
        assert.equal(triageSync.SyncedMessages, 1);

        // Verify User-override prompt executed and ran STRICTLY BEFORE the optional agent extension!
        assert.equal(promptCalls.length, priorPromptCalls + 1, 'Swappable AI triage prompt must be called once');
        assert.equal(
            UUIDsEqual(promptCalls[promptCalls.length - 1].promptId, UNIFIED_INBOX_WORLD.prompts.UserTriagePromptID),
            true,
            'Swappable triage hook MUST invoke User override prompt',
        );
        assert.deepEqual(
            extensionEventTimeline.map((e) => e.stage),
            ['triage', 'agent-extension'],
            'Swappable AI triage hook MUST execute BEFORE optional BaseInboxAgentExtension hooks',
        );

        // Verify triage results landed on the thread
        const triagedThreadRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Threads',
                ExtraFilter: `AccountID = '${EscapeSQLString(localAccount.ID)}' AND ProviderThreadID = 'thr-uibx-em-triage-001'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            execUser,
        );
        assert.equal(triagedThreadRes.Results[0]?.TriagePriority, 'High');
        assert.equal(
            triagedThreadRes.Results[0]?.TriageSummary,
            'Swappable AI triage hook summary for Meridian Apex Holdings.',
        );
        assert.ok(extRow.ID);
        record('check-7b-swappable-ai-triage-hook-before-agent-extensions');

        // =====================================================================
        // CHECK 8 (WIRE): LIVE MJAPI AUTHENTICATED GRAPHQL RO-3 ROUND-TRIP ON 4135
        // =====================================================================
        const skipLiveApi = options.skipLiveApi === true || process.env.UNIFIED_INBOX_IT_SKIP_LIVE_API === '1';
        const requireLiveApi = options.requireLiveApi ?? !skipLiveApi;

        if (skipLiveApi) {
            return {
                check: 'unified-inbox-v3',
                platform,
                passed: true,
                assertionsPassed: assertions.length,
                assertions,
                liveMjApiReached: false,
                liveMjApiAuthenticated: false,
                liveMjApiSkipped: true,
            };
        }

        let probeApiKey = options.apiKey ?? process.env.MJ_API_KEY ?? '';
        let probeUserApiKey = options.userApiKey ?? process.env.MJ_USER_API_KEY ?? '';
        if (!probeApiKey && !probeUserApiKey) {
            const apiKeyEngine = GetAPIKeyEngine();
            const minted = await apiKeyEngine.CreateAPIKey(
                {
                    UserId: systemUser.ID,
                    Label: 'IT Unified Inbox v3 Live GraphQL Probe (ephemeral)',
                },
                systemUser,
                provider,
            );
            assert.equal(
                minted.Success && Boolean(minted.RawKey) && Boolean(minted.APIKeyId),
                true,
                `Failed to mint ephemeral user API key for live MJAPI probe: ${minted.Error ?? 'unknown'}`,
            );
            mintedProbeApiKeyId = minted.APIKeyId;
            probeUserApiKey = minted.RawKey;
            track('MJ: API Keys', minted.APIKeyId);
        }

        const targetPort = Number(options.graphqlPort ?? process.env.GRAPHQL_PORT ?? 4135);
        const apiProbe = await probeLiveMjApiGraphQL({
            port: targetPort,
            apiKey: probeApiKey,
            userApiKey: probeUserApiKey,
            requireAuthenticated: true,
        });
        if (requireLiveApi) {
            assert.equal(
                apiProbe.reached,
                true,
                `Expected live MJAPI running on GRAPHQL_PORT=${targetPort} (set UNIFIED_INBOX_IT_SKIP_LIVE_API=1 for explicit DB-only skip mode).`,
            );
            assert.equal(
                apiProbe.authenticated,
                true,
                `Expected authenticated GraphQL RO-3 checks against live MJAPI on GRAPHQL_PORT=${targetPort}.`,
            );
            for (const requiredWireCheck of [
                'graphql-ro3-Inbox.ListChannels',
                'graphql-ro3-Inbox.ListThreads',
                'graphql-ro3-Inbox.GetEffectiveGovernancePolicy',
            ]) {
                assert.ok(
                    apiProbe.checked.includes(requiredWireCheck),
                    `Missing required authenticated GraphQL check: ${requiredWireCheck}`,
                );
            }
        }
        if (apiProbe.reached) {
            for (const c of apiProbe.checked) {
                record(c);
            }
        }

        return {
            check: 'unified-inbox-v3',
            platform,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
            liveMjApiReached: apiProbe.reached,
            liveMjApiAuthenticated: apiProbe.authenticated,
            liveMjApiSkipped: false,
        };
    } finally {
        // Delete all test-created rows in strict FK-safe child-before-parent order FIRST
        // (so unique constraints like UQ_InboxGovernancePolicy_ActiveOrg don't collide on restore!)
        if (systemUser) {
            try {
                const cleanupRv = RunView.FromMetadataProvider(provider);
                const principalIds = [
                    UNIFIED_INBOX_WORLD.principals.exec.ID,
                    UNIFIED_INBOX_WORLD.principals.restricted.ID,
                    UNIFIED_INBOX_WORLD.principals.collaborator.ID,
                ];
                const inUsers = principalIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                const cleanupExecUser = await UserCache.Instance.FindUser({ ID: UNIFIED_INBOX_WORLD.principals.exec.ID });
                const cleanupCollabUser = await UserCache.Instance.FindUser({ ID: UNIFIED_INBOX_WORLD.principals.collaborator.ID });

                // Discover dynamically created Inbox child rows, prompt runs & notifications owned by test principals
                const [dynLinks, dynMsgs, dynThreads, dynAccts, dynTags, dynNotifs, dynPromptRuns] = await cleanupRv.RunViews(
                    [
                        { EntityName: 'MJ: Inbox Entity Links', ExtraFilter: `ResolvedForUserID IN (${inUsers})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: Inbox Messages', ExtraFilter: `OwnerUserID IN (${inUsers})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: Inbox Threads', ExtraFilter: `OwnerUserID IN (${inUsers})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `OwnerUserID IN (${inUsers})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: Tags', ExtraFilter: "Name IN ('p0-security', 'deterministic-rule', 'ai-triage-hook')", Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: User Notifications', ExtraFilter: `UserID IN (${inUsers})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: AI Prompt Runs', ExtraFilter: `UserID IN (${inUsers})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                    ],
                    systemUser,
                );
                for (const row of dynLinks.Results ?? []) track('MJ: Inbox Entity Links', row.ID);
                for (const row of dynMsgs.Results ?? []) track('MJ: Inbox Messages', row.ID);
                for (const row of dynThreads.Results ?? []) track('MJ: Inbox Threads', row.ID);
                for (const row of dynAccts.Results ?? []) track('MJ: Inbox Accounts', row.ID);
                for (const row of dynNotifs.Results ?? []) track('MJ: User Notifications', row.ID);
                for (const row of dynPromptRuns.Results ?? []) track('MJ: AI Prompt Runs', row.ID);

                // Discover Tagged Items referencing test threads
                const threadIds = (dynThreads.Results ?? []).map((r) => r.ID).filter(Boolean);
                if (threadIds.length > 0) {
                    const inThreads = threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                    const tiRes = await cleanupRv.RunView(
                        {
                            EntityName: 'MJ: Tagged Items',
                            ExtraFilter: `RecordID IN (${inThreads})`,
                            Fields: ['ID'],
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                        systemUser,
                    );
                    for (const row of tiRes.Results ?? []) track('MJ: Tagged Items', row.ID);
                }
                for (const row of dynTags.Results ?? []) track('MJ: Tags', row.ID);

                if (mintedProbeApiKeyId) {
                    const usageRes = await cleanupRv.RunView(
                        {
                            EntityName: 'MJ: API Key Usage Logs',
                            ExtraFilter: `APIKeyID = '${EscapeSQLString(mintedProbeApiKeyId)}'`,
                            Fields: ['ID'],
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                        systemUser,
                    );
                    for (const row of usageRes.Results ?? []) track('MJ: API Key Usage Logs', row.ID);
                }

                const deleteOrder = [
                    'MJ: API Key Usage Logs',
                    'MJ: API Keys',
                    'MJ: Tagged Items',
                    'MJ: Tags',
                    'MJ: User Notifications',
                    'MJ: Inbox Entity Links',
                    'MJ: Inbox Messages',
                    'MJ: Inbox Threads',
                    'MJ: Inbox Accounts',
                    'MJ: Inbox Agent Extensions',
                    'MJ: Inbox Rules',
                    'MJ: Inbox Governance Policies',
                    'MJ: User Connected Account Bindings',
                    'MJ: AI Agent Requests',
                    'MJ: AI Prompt Runs',
                    'MJ: Action Execution Logs',
                    'MJ: AI Agent Runs',
                    'MJ: AI Agents',
                    'MJ: AI Prompts',
                    'MJ: User Connected Accounts',
                    'MJ: Conversation Details',
                    'MJ: Conversations',
                    'MJ: Resource Permissions',
                    'MJ: Companies',
                    'MJ: User Roles',
                    'MJ: Entity Permissions',
                    'MJ: Users',
                    'MJ: Roles',
                ];
                const rank = (name) => {
                    const idx = deleteOrder.indexOf(name);
                    return idx === -1 ? deleteOrder.length : idx;
                };
                const ordered = [...createdRecords].sort((a, b) => rank(a.entityName) - rank(b.entityName));
                const ownerScopedEntities = new Set(['MJ: Conversations', 'MJ: Conversation Details', 'MJ: Resource Permissions']);
                for (const rec of ordered) {
                    if (rec.entityName === 'MJ: Conversations' && collabConvEntity && UUIDsEqual(rec.id, collabConvEntity.ID)) {
                        const directOk = await collabConvEntity.Delete();
                        if (directOk) {
                            continue;
                        }
                    }
                    const actors = ownerScopedEntities.has(rec.entityName)
                        ? [cleanupExecUser, cleanupCollabUser, systemUser].filter(Boolean)
                        : [systemUser, cleanupExecUser].filter(Boolean);
                    for (const actor of actors) {
                        try {
                            const ent = await provider.GetEntityObject(rec.entityName, actor);
                            if (await ent.Load(rec.id)) {
                                if (await ent.Delete()) {
                                    break;
                                }
                            }
                        } catch {
                            // try next actor
                        }
                    }
                }
            } catch {
                // best-effort teardown
            }
        }

        // Restore any temporarily toggled metadata rows in reverse order
        for (let i = restoreActions.length - 1; i >= 0; i--) {
            try {
                await restoreActions[i]();
            } catch {
                // best-effort restore
            }
        }

        await conn.close();

        if (prevMockDir === undefined) {
            delete process.env[MJ_MOCK_COMM_DIR_ENV];
        } else {
            process.env[MJ_MOCK_COMM_DIR_ENV] = prevMockDir;
        }
        if (prevHmac === undefined) {
            delete process.env[INBOX_HMAC_SECRET_ENV];
        } else {
            process.env[INBOX_HMAC_SECRET_ENV] = prevHmac;
        }
        if (prevEncKey === undefined) {
            delete process.env.MJ_BASE_ENCRYPTION_KEY;
        } else {
            process.env.MJ_BASE_ENCRYPTION_KEY = prevEncKey;
        }
        fs.rmSync(tempMockDir, { recursive: true, force: true });
    }
}

// Allow direct standalone execution: `node packages/IntegrationTests/checks/unified-inbox-v3.check.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    runUnifiedInboxV3LiveCheck()
        .then((report) => {
            console.log(JSON.stringify(report, null, 2));
        })
        .catch((err) => {
            console.error(err);
            process.exit(1);
        });
}
