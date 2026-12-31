import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { COMMS_V2_WORLD, countSeededCommsV2WorldRecords } from '../world/comms-v2-world.mjs';

const require = createRequire(import.meta.url);
const express = require('../../MJServer/node_modules/express');
import { EntityInfo, RunView, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData, setupSQLServerClient } from '../../SQLServerDataProvider/dist/index.js';
import '../../ServerBootstrapLite/dist/index.js';
import { EscapeSQLString, MJGlobal, NormalizeUUID, RegisterClass, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
    BaseCommunicationConsentBridge,
    CommunicationEngineBase,
} from '../../Communication/base-types/dist/index.js';
import {
    BulkImportConsent,
    CommsActivityWorker,
    CommunicationEngine,
    CommunicationSendService,
    ComputeEndpointHash,
    InitiateDoubleOptIn,
    RecordPublicConsent,
    SendToAudience,
    SuppressionListService,
    SyncExternalConsent,
} from '../../Communication/engine/dist/index.js';
import { CreateCommsWebhookRouter } from '../../MJServer/dist/comms/CommsWebhookRouterCore.js';

export const INTEGRATION_BRIDGE_STATE = {
    externalDecisions: new Map(),
    bridgeAEvents: [],
    bridgeBEvents: [],
    extraEntityIDs: new Set(),
};

function matchesIntegrationBridgeEntity(entityID) {
    if (UUIDsEqual(entityID, COMMS_V2_WORLD.entities.Contacts)) return true;
    for (const extra of INTEGRATION_BRIDGE_STATE.extraEntityIDs) {
        if (UUIDsEqual(entityID, extra)) return true;
    }
    return false;
}

class IntegrationMockConsentBridgeA extends BaseCommunicationConsentBridge {
    get BridgeKey() {
        return 'integration-mock-bridge-a';
    }
    AppliesToEntity(entityID) {
        return matchesIntegrationBridgeEntity(entityID);
    }
    async EvaluateExternalConsent(ctx) {
        return INTEGRATION_BRIDGE_STATE.externalDecisions.get(ctx.Principal.RecordID) ?? { State: 'Unknown' };
    }
    async OnConsentChanged(event) {
        INTEGRATION_BRIDGE_STATE.bridgeAEvents.push(event);
    }
}
RegisterClass(BaseCommunicationConsentBridge, 'integration-mock-bridge-a')(IntegrationMockConsentBridgeA);

class IntegrationMockConsentBridgeB extends BaseCommunicationConsentBridge {
    get BridgeKey() {
        return 'integration-mock-bridge-b';
    }
    AppliesToEntity(entityID) {
        return matchesIntegrationBridgeEntity(entityID);
    }
    async EvaluateExternalConsent() {
        return { State: 'Unknown' };
    }
    async OnConsentChanged(event) {
        INTEGRATION_BRIDGE_STATE.bridgeBEvents.push(event);
    }
}
RegisterClass(BaseCommunicationConsentBridge, 'integration-mock-bridge-b')(IntegrationMockConsentBridgeB);

const ADMIN_ROLE_ID = '99990000-0000-4000-8000-000000000001';

export function buildCommsV2EntityInfos() {
    const makeEntity = (id, name) =>
        new EntityInfo({
            ID: id,
            Name: name,
            DisplayName: name,
            Status: 'Active',
            EntityFields: [
                { ID: `${id}-pk`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                {
                    EntityID: id,
                    RoleID: ADMIN_ROLE_ID,
                    Role: 'Administrator',
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: true,
                },
            ],
        });

    return [
        makeEntity(COMMS_V2_WORLD.entities.Contacts, 'Contacts'),
        makeEntity(COMMS_V2_WORLD.entities.Lists, 'MJ: Lists'),
        makeEntity(COMMS_V2_WORLD.entities.ListDetails, 'MJ: List Details'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationSenders, 'MJ: Communication Senders'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationEndpoints, 'MJ: Communication Endpoints'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationSuppressions, 'MJ: Communication Suppressions'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationSuppressionLists, 'MJ: Communication Suppression Lists'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationPreferences, 'MJ: Communication Preferences'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationPrincipalPreferences, 'MJ: Communication Principal Preferences'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationConsentAuditLogs, 'MJ: Communication Consent Audit Logs'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationLogs, 'MJ: Communication Logs'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationRuns, 'MJ: Communication Runs'),
        makeEntity(COMMS_V2_WORLD.entities.CommunicationActivities, 'MJ: Communication Activities'),
    ];
}

/**
 * Cross-stack integration check verifying Communications V2 and generic ConsentBridge
 * capabilities across both supported DBMS platforms (`sqlserver` and `postgresql`):
 * 1. Portable UTC deferral sweep (zero GETUTCDATE()) + per-recipient CorrelationData persistence
 * 2. Pluggable /comms/webhooks/:provider router (SendGrid ECDSA + custom adapter + fail-closed 401/404)
 * 3. SendToAudience holdout exclusion, PerRecipientCorrelation, and PreviewOnly estimation
 * 4. SuppressionListService.SyncList non-destructive delta sync
 * 5. BulkImportConsent, RecordPublicConsent, InitiateDoubleOptIn & Agent Endpoint inheritance/dual-format
 * 6. Dynamic ClassFactory BaseCommunicationConsentBridge with OriginBridgeKey loop prevention & recency
 */
export async function runCommsV2ConsentBridgeCheck(provider, options = {}) {
    INTEGRATION_BRIDGE_STATE.externalDecisions.clear();
    INTEGRATION_BRIDGE_STATE.bridgeAEvents.length = 0;
    INTEGRATION_BRIDGE_STATE.bridgeBEvents.length = 0;

    const assertions = [];
    const record = (name) => assertions.push(name);
    const platform = provider.PlatformKey ?? 'sqlserver';

    const adminSpec = COMMS_V2_WORLD.users[0];
    const adminUser = new UserInfo(null, {
        ID: adminSpec.ID,
        Name: adminSpec.Name,
        Email: adminSpec.Email,
        Type: adminSpec.Type,
        IsActive: true,
        UserRoles: [{ UserID: adminSpec.ID, RoleID: ADMIN_ROLE_ID, Role: 'Administrator' }],
    });

    SetProvider(provider);
    const engineBase = CommunicationEngineBase.Instance;
    Object.defineProperty(engineBase, 'ProviderToUse', { get: () => provider, configurable: true });
    Object.defineProperty(engineBase, 'ContextUser', { get: () => adminUser, configurable: true });
    engineBase['_loaded'] = true;
    engineBase['_baseMessageTypes'] = [
        { ID: COMMS_V2_WORLD.channels.Email, Name: 'Email', Type: 'Email' },
    ];
    engineBase['_providers'] = [
        {
            ID: COMMS_V2_WORLD.providers.PrimaryEmail,
            Name: 'IntegrationEmailProvider',
            Status: 'Active',
            SupportsSending: true,
            RequireVerifiedDomain: false,
            DeliveryGuarantee: 'At Most Once',
            MessageTypes: [
                {
                    ID: COMMS_V2_WORLD.providers.PrimaryEmailMessageType,
                    Name: 'Email',
                    CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail,
                    CommunicationBaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                },
            ],
        },
    ];
    engineBase['_principals'] = [];
    engineBase['_senderTypes'] = [];
    engineBase['_jurisdictions'] = [];
    engineBase['_jurisdictionMembers'] = [];
    engineBase['_complianceRegimes'] = [];
    engineBase['_complianceRuleTypes'] = [];
    engineBase['_complianceRegimeRules'] = [];
    engineBase['_complianceRegimeJurisdictions'] = [];
    engineBase['_suppressionPolicies'] = [];
    engineBase['_entityCommunicationMessageTypes'] = [];
    engineBase['_entityCommunicationFields'] = [];

    const deliveredMessages = [];
    const mockSendingProvider = {
        SendSingleMessage: async (msg) => {
            deliveredMessages.push(msg);
            return { Success: true, Error: '', Message: msg, ProviderMessageID: `msg-${deliveredMessages.length}` };
        },
    };

    const sendService = new CommunicationSendService();
    sendService.Configure({
        BaseTrackingURL: 'https://track.meridian.example',
        TrackingHMACSecret: 'integration-hmac-secret',
    });

    // 1. Per-recipient CorrelationData + portable UTC deferral sweep (zero GETUTCDATE())
    const dueTime = new Date(Date.now() - 5_000);
    const futureTime = new Date(Date.now() + 3_600_000);
    const deferredSend = await sendService.Send(
        {
            Envelope: {
                SenderID: COMMS_V2_WORLD.senders[0].ID,
                ProviderID: COMMS_V2_WORLD.providers.PrimaryEmail,
                ChannelID: COMMS_V2_WORLD.channels.Email,
                MessageClass: 'Operational',
                ScheduledAt: futureTime,
                CorrelationData: { CampaignID: 'camp-int-1' },
            },
            Payload: { Subject: 'Deferred Notice', Body: 'Scheduled message' },
            Recipients: [
                {
                    Endpoint: { Address: 'marcus.chen@globex.example' },
                    CorrelationData: { SplitTestArmID: 'arm-treatment' },
                },
            ],
        },
        adminUser,
        () => mockSendingProvider,
    );
    assert.equal(deferredSend.Success, true, `Deferred send failed: ${deferredSend.ErrorMessage ?? 'unknown'}`);
    assert.equal(deferredSend.DeferredCount, 1, `Expected DeferredCount=1, got: ${JSON.stringify(deferredSend)}`);

    const pendingLog = provider.Tables['MJ: Communication Logs'].find(
        (l) => l.RecipientAddress === 'marcus.chen@globex.example',
    );
    assert.ok(pendingLog, 'Deferred log should be persisted');
    assert.deepEqual(JSON.parse(pendingLog.CorrelationData), {
        CampaignID: 'camp-int-1',
        SplitTestArmID: 'arm-treatment',
    });
    pendingLog.ScheduledAt = dueTime;

    const sweep = await sendService.ProcessDueScheduledLogs(adminUser, () => mockSendingProvider, 25);
    assert.equal(sweep.Processed, 1);
    assert.equal(sweep.Sent, 1);
    const claimCall = provider.RecordedSql.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
    assert.ok(claimCall, `Expected claimDueDeferredLogs SQL call on ${platform}`);
    assert.equal(claimCall.sql.toUpperCase().includes('GETUTCDATE'), false, 'Deferral sweep SQL must not use GETUTCDATE()');
    assert.ok(claimCall.params.length >= 2, 'Deferral sweep must pass portable UTC timestamp parameter');
    record(`portable-utc-deferral-sweep-and-correlation-${platform}`);

    // 2. Pluggable /comms/webhooks/:provider router (SendGrid ECDSA + custom adapter)
    const publishedWebhooks = [];
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const nowSec = Math.floor(Date.now() / 1000);
    const sgBody = JSON.stringify([{ event: 'delivered', email: 'elena.rodriguez@acme.example', sg_event_id: 'sg-int-1' }]);
    const signer = crypto.createSign('SHA256');
    signer.update(String(nowSec));
    signer.update(sgBody);
    signer.end();
    const sig = signer.sign(privPem, 'base64');

    const app = express();
    app.use(
        '/api/comms/webhooks',
        CreateCommsWebhookRouter({
            ResolveWebhookKey: async () => pubPem,
            PublishActivity: async (payload) => { publishedWebhooks.push(payload); },
            NowSeconds: () => nowSec,
            Providers: [
                {
                    ProviderKey: 'postmark',
                    HandleWebhook: async (ctx) => {
                        if (ctx.Headers['x-pm-secret'] !== 'ok') {
                            return { Status: 401, Body: { error: 'Unauthorized' } };
                        }
                        await ctx.PublishActivity({
                            Source: 'provider-webhook',
                            ProviderKey: 'postmark',
                            OccurredAt: new Date(ctx.NowSeconds() * 1000).toISOString(),
                            RawBody: ctx.RawBody.toString('utf8'),
                            SignatureVerifiedAtIngress: true,
                        });
                        return { Status: 202, Body: { accepted: true } };
                    },
                },
            ],
            ResolveDynamicProvider: async () => null,
        }),
    );
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const { port } = server.address();
        const sgRes = await fetch(`http://127.0.0.1:${port}/api/comms/webhooks/sendgrid`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-twilio-email-event-webhook-signature': sig,
                'x-twilio-email-event-webhook-timestamp': String(nowSec),
            },
            body: sgBody,
        });
        assert.equal(sgRes.status, 202);

        const pmRes = await fetch(`http://127.0.0.1:${port}/api/comms/webhooks/postmark`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-pm-secret': 'ok' },
            body: JSON.stringify([{ EventType: 'Unsubscribed' }]),
        });
        assert.equal(pmRes.status, 202);

        const unknownRes = await fetch(`http://127.0.0.1:${port}/api/comms/webhooks/unknown-vendor`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify([]),
        });
        assert.equal(unknownRes.status, 404);
    } finally {
        server.close();
    }
    assert.equal(publishedWebhooks.length, 2);
    record('pluggable-webhook-router-sendgrid-and-custom');

    // 3. SendToAudience with ExcludeSources (holdouts), PerRecipientCorrelation, and PreviewOnly
    const preview = await SendToAudience({
        Source: { kind: 'list', listId: COMMS_V2_WORLD.lists.AudienceListID },
        ExcludeSources: [{ kind: 'list', listId: COMMS_V2_WORLD.lists.HoldoutListID }],
        RecipientField: 'Email',
        FullNameField: 'FullName',
        AdditionalFields: ['Segment'],
        PerRecipientCorrelation: (row, id) => ({ SplitTestArmID: id === 'c-101' ? 'arm-a' : 'arm-b', Segment: row.Segment }),
        PreviewOnly: true,
        ContextUser: adminUser,
        Provider: provider,
    });
    assert.equal(preview.PreviewOnly, true);
    assert.equal(preview.TotalAudienceSize, 4);
    assert.equal(preview.ExcludedCount, 1);
    assert.equal(preview.WillReceiveCount, 3);
    assert.equal(
        preview.PreviewRecipients.find((r) => r.RecordID === 'c-101')?.CorrelationData?.SplitTestArmID,
        'arm-a',
    );
    record('send-to-audience-holdout-exclusion-and-preview');

    // 4. SuppressionListService.SyncList non-destructive delta sync
    const sync1 = await SuppressionListService.SyncList(
        COMMS_V2_WORLD.lists.ManagedSuppressionListID,
        adminUser,
        { Provider: provider, Now: new Date('2026-12-10T00:00:00Z') },
    );
    assert.equal(sync1.Success, true);
    assert.equal(sync1.AddedCount, 1);
    assert.equal(sync1.RevokedCount, 1);

    const protectedManual = provider.Tables['MJ: Communication Suppressions'].find((r) => r.ID === 'supp-manual-admin');
    const protectedUnsub = provider.Tables['MJ: Communication Suppressions'].find((r) => r.ID === 'supp-user-unsub');
    const protectedBounce = provider.Tables['MJ: Communication Suppressions'].find((r) => r.ID === 'supp-hard-bounce');
    const protectedOtherList = provider.Tables['MJ: Communication Suppressions'].find((r) => r.ID === 'supp-other-list');
    const revokedOwned = provider.Tables['MJ: Communication Suppressions'].find((r) => r.ID === 'supp-owned-removed');
    assert.equal(protectedManual.Status, 'Active');
    assert.equal(protectedUnsub.Status, 'Active');
    assert.equal(protectedBounce.Status, 'Active');
    assert.equal(protectedOtherList.Status, 'Active');
    assert.equal(revokedOwned.Status, 'Revoked');
    record('suppression-list-non-destructive-delta-sync');

    // 5. InitiateDoubleOptIn, BulkImportConsent, RecordPublicConsent & Agent Endpoint inheritance + dual-format
    const doi = await InitiateDoubleOptIn(
        {
            Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'c-doi' },
            PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
            SenderID: COMMS_V2_WORLD.senders[0].ID,
            ConfirmationBaseURL: 'https://api.meridian.example',
            Provider: provider,
        },
        adminUser,
    );
    assert.equal(doi.Success, true);
    assert.equal(doi.State, 'Pending');
    assert.ok(doi.ConfirmationToken);

    const bulkRes = await BulkImportConsent(
        {
            Items: [
                {
                    Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'c-105' },
                    PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                    SenderID: COMMS_V2_WORLD.senders[0].ID,
                    State: 'Opted Out',
                    ConsentAt: new Date('2026-10-02T00:00:00Z'),
                    ConsentSource: 'Import',
                },
                {
                    Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'c-105' },
                    PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                    SenderID: COMMS_V2_WORLD.senders[0].ID,
                    State: 'Opted In',
                    ConsentAt: new Date('2026-10-01T00:00:00Z'),
                    ConsentSource: 'Import',
                },
            ],
            Provider: provider,
        },
        adminUser,
    );
    assert.equal(bulkRes.Success, true);
    assert.equal(bulkRes.AuditEntriesCreated, 2);

    // Agent endpoint whose owner (c-105) opted out is blocked
    const agentBlocked = await sendService.EvaluateEligibility(
        {
            Envelope: {
                SenderID: COMMS_V2_WORLD.senders[0].ID,
                ChannelID: COMMS_V2_WORLD.channels.Email,
                PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                MessageClass: 'Marketing',
            },
            Recipients: [{ Endpoint: { CommunicationEndpointID: 'ep-agent-blocked' } }],
        },
        adminUser,
    );
    assert.equal(agentBlocked.Blocked.length, 1);
    assert.equal(agentBlocked.Blocked[0].Reason, 'OptedOut');

    // Agent endpoint whose owner (c-106) opted in receives dual-format HTML + JSON-LD + headers
    await RecordPublicConsent(
        {
            Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'c-106' },
            PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
            SenderID: COMMS_V2_WORLD.senders[0].ID,
            State: 'Opted In',
            Provider: provider,
        },
        adminUser,
    );
    const deliveredBefore = deliveredMessages.length;
    const agentSend = await sendService.Send(
        {
            Envelope: {
                SenderID: COMMS_V2_WORLD.senders[0].ID,
                ProviderID: COMMS_V2_WORLD.providers.PrimaryEmail,
                ChannelID: COMMS_V2_WORLD.channels.Email,
                PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                MessageClass: 'Marketing',
            },
            Payload: {
                Subject: 'Partner Offer',
                Body: 'Human text',
                HTMLBody: '<html><body><p>Human HTML</p></body></html>',
                AgentPayload: { Action: 'review-offer', Data: { SKU: 'PRO-2026' } },
            },
            Recipients: [{ Endpoint: { CommunicationEndpointID: 'ep-agent-allowed' } }],
        },
        adminUser,
        () => mockSendingProvider,
    );
    assert.equal(agentSend.QueuedCount, 1);
    const agentMsg = deliveredMessages[deliveredBefore];
    assert.equal(agentMsg.Headers['X-MJ-Endpoint-Kind'], 'Agent');
    assert.equal(agentMsg.Headers['X-MJ-Agent-Protocol'], 'A2A');
    assert.ok(agentMsg.ProcessedHTMLBody.includes('application/ld+json'));
    assert.ok(agentMsg.ProcessedHTMLBody.includes('"SKU":"PRO-2026"'));
    record('consent-apis-and-agent-endpoint-inheritance-dual-format');

    // 6. Dynamic ClassFactory ConsentBridge with OriginBridgeKey loop prevention & webhook fan-out
    INTEGRATION_BRIDGE_STATE.bridgeAEvents.length = 0;
    INTEGRATION_BRIDGE_STATE.bridgeBEvents.length = 0;
    const bridgeSync = await SyncExternalConsent(
        {
            Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'c-101' },
            PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
            SenderID: COMMS_V2_WORLD.senders[0].ID,
            State: 'Opted Out',
            ConsentAt: new Date('2026-12-11T00:00:00Z'),
            Source: 'API',
            OriginBridgeKey: 'integration-mock-bridge-a',
        },
        adminUser,
        { Provider: provider },
    );
    assert.equal(bridgeSync.Success, true);
    assert.equal(bridgeSync.Applied, true);
    assert.equal(bridgeSync.SkippedOriginBridgeKey, 'integration-mock-bridge-a');
    assert.equal(INTEGRATION_BRIDGE_STATE.bridgeAEvents.length, 0, 'OriginBridgeKey must never be re-notified');
    assert.equal(INTEGRATION_BRIDGE_STATE.bridgeBEvents.length, 1, 'Peer bridge must be notified');

    const worker = new CommsActivityWorker();
    const activityRes = await worker.ProcessActivityBatch(
        [
            {
                CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail,
                CommunicationEndpointID: 'ep-human-c101',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                NormalizedAddress: 'elena.rodriguez@acme.example',
                Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'c-101' },
                EventType: 'Unsubscribed',
                OccurredAt: new Date('2026-12-12T00:00:00Z'),
                Source: 'Provider Webhook',
                ProviderEventID: `evt-webhook-unsub-${platform}`,
                IsMachineEvent: false,
            },
        ],
        adminUser,
    );
    assert.equal(activityRes.ErrorCount, 0);
    assert.equal(INTEGRATION_BRIDGE_STATE.bridgeAEvents.length, 1);
    assert.equal(INTEGRATION_BRIDGE_STATE.bridgeBEvents.length, 2);
    record('consent-bridge-classfactory-loop-prevention-and-webhook-fanout');

    assert.ok(MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCommunicationConsentBridge).length >= 2);
    assert.equal(options.expectNoErrors !== false, true);

    return {
        check: 'comms-v2-consent-bridge',
        platform,
        passed: true,
        seedRecordCount: countSeededCommsV2WorldRecords(),
        assertionsPassed: assertions.length,
        assertions,
    };
}

async function createRealPlatformProvider() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const isPg = platform === 'postgresql';
    const host = (isPg ? process.env.PG_HOST ?? process.env.PGHOST ?? process.env.DB_HOST : process.env.DB_HOST ?? process.env.PG_HOST) ?? 'localhost';
    const port = Number(
        (isPg ? process.env.PG_PORT ?? process.env.PGPORT ?? process.env.DB_PORT : process.env.DB_PORT ?? process.env.PG_PORT) ??
            (isPg ? 5432 : 1433),
    );
    const database = (isPg ? process.env.PG_DATABASE ?? process.env.PGDATABASE ?? process.env.DB_DATABASE : process.env.DB_DATABASE ?? process.env.PG_DATABASE) ?? '';
    const user = (isPg ? process.env.PG_USERNAME ?? process.env.PG_USER ?? process.env.PGUSER ?? process.env.DB_USERNAME : process.env.DB_USERNAME ?? process.env.PG_USERNAME) ?? (isPg ? 'mj_admin' : 'sa');
    const password = (isPg ? process.env.PG_PASSWORD ?? process.env.PGPASSWORD ?? process.env.DB_PASSWORD : process.env.DB_PASSWORD ?? process.env.PG_PASSWORD) ?? '';
    const coreSchema = process.env.MJ_CORE_SCHEMA ?? '__mj';

    if (platform === 'postgresql') {
        const cfg = new PostgreSQLProviderConfigData(
            { Host: host, Port: port, Database: database, User: user, Password: password },
            coreSchema,
            30,
            undefined,
            undefined,
            false,
        );
        cfg.RLSEnforcementRolloutConfig = { Mode: 'sensitive' };
        const provider = new PostgreSQLDataProvider();
        const configured = await provider.Config(cfg);
        assert.equal(configured, true, 'PostgreSQLDataProvider.Config must succeed');
        return {
            platform,
            provider,
            async close() {
                if (typeof provider.Dispose === 'function') {
                    await provider.Dispose();
                } else if (typeof provider.Close === 'function') {
                    await provider.Close();
                } else if (provider.Pool && typeof provider.Pool.end === 'function') {
                    await provider.Pool.end();
                }
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const pool = await new mssql.ConnectionPool({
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

/**
 * Real SQL Server / PostgreSQL dual-DBMS integration check verifying all Communications V2
 * fixes, SendToAudience holdouts/preview, non-destructive SuppressionListService.SyncList,
 * Consent APIs, Agent Endpoint inheritance + dual-format dispatch, and dynamic ClassFactory
 * BaseCommunicationConsentBridge loop prevention against a live database.
 */
export async function runCommsV2ConsentBridgeDbCheck(providerOverride = null) {
    INTEGRATION_BRIDGE_STATE.externalDecisions.clear();
    INTEGRATION_BRIDGE_STATE.bridgeAEvents.length = 0;
    INTEGRATION_BRIDGE_STATE.bridgeBEvents.length = 0;
    INTEGRATION_BRIDGE_STATE.extraEntityIDs.clear();

    const conn = providerOverride
        ? { platform: providerOverride.PlatformKey ?? 'custom', provider: providerOverride, close: async () => {} }
        : await createRealPlatformProvider();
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
    let createdPrefId = null;
    let createdManagedSuppListId = null;

    try {
        SetProvider(provider);
        if (!providerOverride) {
            await UserCache.Instance.Refresh(provider);
        }

        const systemUser =
            UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
            UserCache.Instance?.Users?.find((u) => u.IsActive) ??
            provider.CurrentUser;
        assert.ok(systemUser, 'Active Owner/System user is required for live DB integration check');

        if (Object.prototype.hasOwnProperty.call(CommunicationEngineBase.Instance, 'ProviderToUse')) {
            delete CommunicationEngineBase.Instance.ProviderToUse;
        }
        if (Object.prototype.hasOwnProperty.call(CommunicationEngineBase.Instance, 'ContextUser')) {
            delete CommunicationEngineBase.Instance.ContextUser;
        }
        await CommunicationEngine.Instance.Config(true, systemUser, provider);
        const rv = RunView.FromMetadataProvider(provider);

        const usersEntity = provider.EntityByName('MJ: Users');
        assert.ok(usersEntity, 'MJ: Users entity metadata must be loaded');
        INTEGRATION_BRIDGE_STATE.extraEntityIDs.add(usersEntity.ID);

        const [senderRes, channelRes, provRes, usersRes] = await rv.RunViews(
            [
                { EntityName: 'MJ: Communication Senders', ExtraFilter: "Name='Default Organization'", MaxRows: 1, ResultType: 'entity_object' },
                { EntityName: 'MJ: Communication Base Message Types', ExtraFilter: "Type='Email'", MaxRows: 1, ResultType: 'entity_object' },
                { EntityName: 'MJ: Communication Providers', ExtraFilter: "Name='SendGrid'", MaxRows: 1, ResultType: 'entity_object' },
                { EntityName: 'MJ: Users', ExtraFilter: "Email IS NOT NULL AND Email <> ''", MaxRows: 2, ResultType: 'simple' },
            ],
            systemUser,
        );
        assert.equal(senderRes.Success && senderRes.Results.length > 0, true, 'Default Organization sender must exist');
        assert.equal(channelRes.Success && channelRes.Results.length > 0, true, 'Email base message type must exist');
        assert.equal(provRes.Success && provRes.Results.length > 0, true, 'SendGrid provider must exist');
        assert.equal(usersRes.Success && usersRes.Results.length >= 2, true, 'At least 2 users with emails must exist');

        const sender = senderRes.Results[0];
        const channel = channelRes.Results[0];
        const commProvider = provRes.Results[0];
        const [userA, userB] = usersRes.Results;
        const tag = randomUUID().slice(0, 8);

        const deliveredMessages = [];
        const mockSendingProvider = {
            SendSingleMessage: async (msg) => {
                deliveredMessages.push(msg);
                return { Success: true, Error: '', Message: msg, ProviderMessageID: `db-msg-${tag}-${deliveredMessages.length}` };
            },
        };

        const sendService = new CommunicationSendService();
        sendService.Configure({
            BaseTrackingURL: 'https://track.meridian.example',
            TrackingHMACSecret: `db-hmac-${tag}`,
        });

        // 1. Live DB per-recipient CorrelationData + portable UTC deferral sweep SQL
        const deferredAddr = `mj-it-comms-v2-def-${tag}@example.invalid`;
        const deferredEndpoint = await provider.GetEntityObject('MJ: Communication Endpoints', systemUser);
        deferredEndpoint.NewRecord();
        deferredEndpoint.BaseMessageTypeID = channel.ID;
        deferredEndpoint.NormalizedValue = deferredAddr;
        deferredEndpoint.ValueHash = ComputeEndpointHash(deferredAddr);
        deferredEndpoint.Domain = 'example.invalid';
        deferredEndpoint.Status = 'Active';
        assert.equal(await deferredEndpoint.Save(), true, deferredEndpoint.LatestResult?.CompleteMessage);
        track('MJ: Communication Endpoints', deferredEndpoint.ID);

        const scheduledAt = new Date(Date.now() + 600_000);
        const deferredSend = await sendService.Send(
            {
                Envelope: {
                    SenderID: sender.ID,
                    ProviderID: commProvider.ID,
                    ChannelID: channel.ID,
                    MessageClass: 'Operational',
                    ScheduledAt: scheduledAt,
                    CorrelationData: { IntegrationTag: tag, Batch: 'live-db' },
                },
                Payload: { Subject: `Deferred ${tag}`, Body: `Deferred body ${tag}` },
                Recipients: [
                    {
                        Endpoint: { CommunicationEndpointID: deferredEndpoint.ID },
                        CorrelationData: { SplitTestArmID: `arm-${tag}` },
                    },
                ],
            },
            systemUser,
            () => mockSendingProvider,
        );
        assert.equal(deferredSend.Success, true, deferredSend.ErrorMessage);
        assert.equal(
            deferredSend.DeferredCount,
            1,
            `Expected DeferredCount=1, got Queued=${deferredSend.QueuedCount} Deferred=${deferredSend.DeferredCount} Blocked=${deferredSend.BlockedCount} Outcomes=${JSON.stringify(
                (deferredSend.Outcomes ?? []).map((o) => ({ Status: o.Status, Reason: o.Reason, Detail: o.Detail })),
            )}`,
        );
        if (deferredSend.CommunicationRunID) {
            track('MJ: Communication Runs', deferredSend.CommunicationRunID);
        }

        const logLookup = await rv.RunView(
            {
                EntityName: 'MJ: Communication Logs',
                ExtraFilter: `RecipientAddress='${EscapeSQLString(deferredAddr)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(logLookup.Success && logLookup.Results.length === 1, true, 'Deferred log must exist in live DB');
        const deferredLogRow = logLookup.Results[0];
        track('MJ: Communication Logs', deferredLogRow.ID);
        if (deferredLogRow.CommunicationEndpointID) {
            track('MJ: Communication Endpoints', deferredLogRow.CommunicationEndpointID);
        }
        assert.deepEqual(JSON.parse(deferredLogRow.CorrelationData), {
            IntegrationTag: tag,
            Batch: 'live-db',
            SplitTestArmID: `arm-${tag}`,
        });

        // Sweep with explicit future UTC cutoff so our portable UTC parameter SQL executes cleanly on real DBMS
        const sweep = await sendService.ProcessDueScheduledLogs(
            systemUser,
            () => mockSendingProvider,
            25,
            new Date(scheduledAt.getTime() + 60_000),
        );
        assert.ok(sweep.Processed >= 1 && sweep.Sent >= 1, `Expected scheduled log to be claimed and sent on ${platform}: ${JSON.stringify(sweep)}`);
        const afterSweepLookup = await rv.RunView(
            {
                EntityName: 'MJ: Communication Logs',
                ExtraFilter: `ID='${EscapeSQLString(deferredLogRow.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(afterSweepLookup.Results[0]?.Status, 'Complete');
        record(`live-db-correlation-and-portable-deferral-sweep-${platform}`);

        // 1b. Live DB atomic stale-log reclaim (tryAtomicClaimLog) using DB clock SQL on SQL Server & PostgreSQL
        if (typeof provider.ExecuteSQL === 'function') {
            const staleAddr = `mj-it-comms-v2-stale-${tag}@example.invalid`;
            const staleEp = await provider.GetEntityObject('MJ: Communication Endpoints', systemUser);
            staleEp.NewRecord();
            staleEp.BaseMessageTypeID = channel.ID;
            staleEp.NormalizedValue = staleAddr;
            staleEp.ValueHash = ComputeEndpointHash(staleAddr);
            staleEp.Domain = 'example.invalid';
            staleEp.Status = 'Active';
            assert.equal(await staleEp.Save(), true, staleEp.LatestResult?.CompleteMessage);
            track('MJ: Communication Endpoints', staleEp.ID);

            const staleRun = await provider.GetEntityObject('MJ: Communication Runs', systemUser);
            staleRun.NewRecord();
            staleRun.Direction = 'Sending';
            staleRun.Status = 'In-Progress';
            staleRun.StartedAt = new Date();
            staleRun.UserID = systemUser.ID;
            assert.equal(await staleRun.Save(), true, staleRun.LatestResult?.CompleteMessage);
            track('MJ: Communication Runs', staleRun.ID);

            const pmtRes = await rv.RunView(
                {
                    EntityName: 'MJ: Communication Provider Message Types',
                    ExtraFilter: `CommunicationProviderID='${EscapeSQLString(commProvider.ID)}' AND CommunicationBaseMessageTypeID='${EscapeSQLString(channel.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                systemUser,
            );
            const pmtId = pmtRes.Results[0]?.ID ?? null;
            if (pmtId) {
                const staleLog = await provider.GetEntityObject('MJ: Communication Logs', systemUser);
                staleLog.NewRecord();
                staleLog.CommunicationRunID = staleRun.ID;
                staleLog.CommunicationProviderID = commProvider.ID;
                staleLog.CommunicationProviderMessageTypeID = pmtId;
                staleLog.CommunicationSenderID = sender.ID;
                staleLog.CommunicationEndpointID = staleEp.ID;
                staleLog.RecipientAddress = staleAddr;
                staleLog.MessageClass = 'Operational';
                staleLog.Direction = 'Sending';
                staleLog.Status = 'In-Progress';
                staleLog.ProviderMessageID = null;
                staleLog.MessageDate = new Date(Date.now() - 30 * 60_000);
                staleLog.IsDryRun = false;
                assert.equal(await staleLog.Save(), true, staleLog.LatestResult?.CompleteMessage);
                track('MJ: Communication Logs', staleLog.ID);

                // Backdate __mj_UpdatedAt directly so the DB-clock stale reclaim predicate (>15m) triggers cleanly
                const schema = (process.env.MJ_CORE_SCHEMA ?? '__mj').trim() || '__mj';
                if (platform === 'postgresql') {
                    await provider.ExecuteSQL(
                        `UPDATE "${schema}"."CommunicationLog" SET "__mj_UpdatedAt" = CURRENT_TIMESTAMP - INTERVAL '30 minutes' WHERE "ID" = $1`,
                        [staleLog.ID],
                        { isMutation: true, description: 'comms-v2-consent-bridge: backdate stale log on PG' },
                        systemUser,
                    );
                } else {
                    await provider.ExecuteSQL(
                        `UPDATE [${schema}].[CommunicationLog] SET __mj_UpdatedAt = DATEADD(MINUTE, -30, SYSDATETIMEOFFSET()) WHERE ID = @p0`,
                        [staleLog.ID],
                        { isMutation: true, description: 'comms-v2-consent-bridge: backdate stale log on SQL Server' },
                        systemUser,
                    );
                }

                const beforeStaleDeliveries = deliveredMessages.length;
                const reclaimSend = await sendService.Send(
                    {
                        Envelope: {
                            SenderID: sender.ID,
                            ProviderID: commProvider.ID,
                            ChannelID: channel.ID,
                            MessageClass: 'Operational',
                            DeliveryGuarantee: 'At Least Once',
                        },
                        Payload: { Subject: `Reclaimed ${tag}`, Body: `Reclaimed body ${tag}` },
                        Recipients: [{ Endpoint: { CommunicationEndpointID: staleEp.ID } }],
                        CommunicationRunID: staleRun.ID,
                    },
                    systemUser,
                    () => mockSendingProvider,
                );
                assert.equal(reclaimSend.Success, true, reclaimSend.ErrorMessage);
                assert.equal(reclaimSend.QueuedCount, 1, `Expected stale In-Progress log to be atomically reclaimed on ${platform}`);
                assert.equal(deliveredMessages.length, beforeStaleDeliveries + 1);
                record(`live-db-atomic-stale-claim-${platform}`);
            }
        }

        // 2. Live DB InitiateDoubleOptIn, BulkImportConsent, RecordPublicConsent & SyncExternalConsent loop prevention
        const pref = await provider.GetEntityObject('MJ: Communication Preferences', systemUser);
        pref.NewRecord();
        pref.Name = `IT CommsV2 Pref ${tag}`;
        pref.Description = '(mj-integration-test — safe to delete)';
        pref.MessageClass = 'Marketing';
        pref.DefaultState = 'Opted Out';
        pref.Status = 'Active';
        pref.CommunicationSenderID = null;
        assert.equal(await pref.Save(), true, pref.LatestResult?.CompleteMessage);
        createdPrefId = pref.ID;
        track('MJ: Communication Preferences', pref.ID);

        const doiPrincipalId = randomUUID();
        const doi = await InitiateDoubleOptIn(
            {
                Principal: { EntityID: usersEntity.ID, RecordID: doiPrincipalId },
                PreferenceID: pref.ID,
                SenderID: sender.ID,
                ConfirmationBaseURL: 'https://api.meridian.example',
                Provider: provider,
            },
            systemUser,
        );
        assert.equal(doi.Success, true, doi.ErrorMessage);
        assert.equal(doi.State, 'Pending');
        assert.ok(doi.ConfirmationToken);
        track('MJ: Communication Principal Preferences', doi.PrincipalPreferenceID);

        const bulkPrincipalId = randomUUID();
        const t1 = new Date('2026-09-01T10:00:00Z');
        const t2 = new Date('2026-09-02T10:00:00Z');
        const bulk = await BulkImportConsent(
            {
                Items: [
                    {
                        Principal: { EntityID: usersEntity.ID, RecordID: bulkPrincipalId },
                        PreferenceID: pref.ID,
                        SenderID: sender.ID,
                        State: 'Opted Out',
                        ConsentAt: t2,
                        ConsentSource: 'Import',
                    },
                    {
                        Principal: { EntityID: usersEntity.ID, RecordID: bulkPrincipalId },
                        PreferenceID: pref.ID,
                        SenderID: sender.ID,
                        State: 'Opted In',
                        ConsentAt: t1,
                        ConsentSource: 'Import',
                    },
                ],
                Provider: provider,
            },
            systemUser,
        );
        assert.equal(bulk.Success, true, JSON.stringify(bulk.Errors));
        assert.equal(bulk.AuditEntriesCreated, 2);

        const syncPrincipalId = randomUUID();
        INTEGRATION_BRIDGE_STATE.bridgeAEvents.length = 0;
        INTEGRATION_BRIDGE_STATE.bridgeBEvents.length = 0;
        const syncRes = await SyncExternalConsent(
            {
                Principal: { EntityID: usersEntity.ID, RecordID: syncPrincipalId },
                PreferenceID: pref.ID,
                SenderID: sender.ID,
                State: 'Opted Out',
                ConsentAt: new Date('2026-12-10T00:00:00Z'),
                Source: 'API',
                OriginBridgeKey: 'integration-mock-bridge-a',
            },
            systemUser,
            { Provider: provider },
        );
        assert.equal(syncRes.Success, true, syncRes.ErrorMessage);
        assert.equal(syncRes.Applied, true);
        assert.equal(syncRes.SkippedOriginBridgeKey, 'integration-mock-bridge-a');
        assert.equal(INTEGRATION_BRIDGE_STATE.bridgeAEvents.length, 0, 'OriginBridgeKey must not be echoed');
        assert.equal(INTEGRATION_BRIDGE_STATE.bridgeBEvents.length, 1, 'Peer bridge must be notified');
        track('MJ: Communication Principal Preferences', syncRes.PrincipalPreferenceID);

        const staleSync = await SyncExternalConsent(
            {
                Principal: { EntityID: usersEntity.ID, RecordID: syncPrincipalId },
                PreferenceID: pref.ID,
                SenderID: sender.ID,
                State: 'Opted In',
                ConsentAt: new Date('2026-12-09T00:00:00Z'),
                Source: 'API',
                OriginBridgeKey: 'integration-mock-bridge-b',
            },
            systemUser,
            { Provider: provider },
        );
        assert.equal(staleSync.Success, true);
        assert.equal(staleSync.Applied, false);
        assert.equal(staleSync.Reason, 'StaleTimestamp');
        record(`live-db-consent-apis-and-bridge-loop-prevention-${platform}`);

        // 3. Live DB SuppressionListService.SyncList non-destructive delta sync
        const suppSourceList = await provider.GetEntityObject('MJ: Lists', systemUser);
        suppSourceList.NewRecord();
        suppSourceList.Name = `IT Supp Source ${tag}`;
        suppSourceList.Description = '(mj-integration-test — safe to delete)';
        suppSourceList.EntityID = usersEntity.ID;
        suppSourceList.UserID = systemUser.ID;
        assert.equal(await suppSourceList.Save(), true, suppSourceList.LatestResult?.CompleteMessage);
        track('MJ: Lists', suppSourceList.ID);

        const memberA = randomUUID();
        const memberB = randomUUID();
        const ldA = await provider.GetEntityObject('MJ: List Details', systemUser);
        ldA.NewRecord();
        ldA.ListID = suppSourceList.ID;
        ldA.RecordID = memberA;
        ldA.Status = 'Active';
        assert.equal(await ldA.Save(), true, ldA.LatestResult?.CompleteMessage);
        track('MJ: List Details', ldA.ID);

        const ldB = await provider.GetEntityObject('MJ: List Details', systemUser);
        ldB.NewRecord();
        ldB.ListID = suppSourceList.ID;
        ldB.RecordID = memberB;
        ldB.Status = 'Active';
        assert.equal(await ldB.Save(), true, ldB.LatestResult?.CompleteMessage);
        track('MJ: List Details', ldB.ID);

        const managedSuppList = await provider.GetEntityObject('MJ: Communication Suppression Lists', systemUser);
        managedSuppList.NewRecord();
        managedSuppList.Name = `IT Managed Supp ${tag}`;
        managedSuppList.ListID = suppSourceList.ID;
        managedSuppList.Reason = 'Admin Block';
        managedSuppList.CommunicationSenderID = sender.ID;
        managedSuppList.BaseMessageTypeID = channel.ID;
        managedSuppList.AutoSync = true;
        managedSuppList.Status = 'Active';
        assert.equal(await managedSuppList.Save(), true, managedSuppList.LatestResult?.CompleteMessage);
        createdManagedSuppListId = managedSuppList.ID;
        track('MJ: Communication Suppression Lists', managedSuppList.ID);

        const manualBlock = await provider.GetEntityObject('MJ: Communication Suppressions', systemUser);
        manualBlock.NewRecord();
        manualBlock.EntityID = usersEntity.ID;
        manualBlock.RecordID = memberA;
        manualBlock.CommunicationSenderID = sender.ID;
        manualBlock.BaseMessageTypeID = channel.ID;
        manualBlock.Reason = 'Admin Block';
        manualBlock.Source = 'Admin';
        manualBlock.Status = 'Active';
        manualBlock.EffectiveAt = new Date();
        manualBlock.CommunicationSuppressionListID = null;
        assert.equal(await manualBlock.Save(), true, manualBlock.LatestResult?.CompleteMessage);
        track('MJ: Communication Suppressions', manualBlock.ID);

        const syncAdd = await SuppressionListService.SyncList(managedSuppList.ID, systemUser, { Provider: provider });
        assert.equal(syncAdd.Success, true, JSON.stringify(syncAdd.Errors));
        assert.equal(syncAdd.AddedCount, 2);
        assert.equal(syncAdd.RevokedCount, 0);

        ldA.Status = 'Disabled';
        assert.equal(await ldA.Save(), true, ldA.LatestResult?.CompleteMessage);

        const syncRevoke = await SuppressionListService.SyncList(managedSuppList.ID, systemUser, { Provider: provider });
        assert.equal(syncRevoke.Success, true, JSON.stringify(syncRevoke.Errors));
        assert.equal(syncRevoke.RevokedCount, 1);

        const manualCheck = await rv.RunView(
            {
                EntityName: 'MJ: Communication Suppressions',
                ExtraFilter: `ID='${EscapeSQLString(manualBlock.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        assert.equal(manualCheck.Results[0]?.Status, 'Active', 'Manual Admin Block must remain untouched');
        record(`live-db-non-destructive-suppression-sync-${platform}`);

        // 4. Live DB SendToAudience with ExcludeSources, PerRecipientCorrelation, and PreviewOnly
        const audienceList = await provider.GetEntityObject('MJ: Lists', systemUser);
        audienceList.NewRecord();
        audienceList.Name = `IT Audience ${tag}`;
        audienceList.EntityID = usersEntity.ID;
        audienceList.UserID = systemUser.ID;
        assert.equal(await audienceList.Save(), true, audienceList.LatestResult?.CompleteMessage);
        track('MJ: Lists', audienceList.ID);

        const holdoutList = await provider.GetEntityObject('MJ: Lists', systemUser);
        holdoutList.NewRecord();
        holdoutList.Name = `IT Holdout ${tag}`;
        holdoutList.EntityID = usersEntity.ID;
        holdoutList.UserID = systemUser.ID;
        assert.equal(await holdoutList.Save(), true, holdoutList.LatestResult?.CompleteMessage);
        track('MJ: Lists', holdoutList.ID);

        for (const [listId, recId] of [
            [audienceList.ID, userA.ID],
            [audienceList.ID, userB.ID],
            [holdoutList.ID, userB.ID],
        ]) {
            const ld = await provider.GetEntityObject('MJ: List Details', systemUser);
            ld.NewRecord();
            ld.ListID = listId;
            ld.RecordID = recId;
            ld.Status = 'Active';
            assert.equal(await ld.Save(), true, ld.LatestResult?.CompleteMessage);
            track('MJ: List Details', ld.ID);
        }

        const audiencePreview = await SendToAudience({
            Source: { kind: 'list', listId: audienceList.ID },
            ExcludeSources: [{ kind: 'list', listId: holdoutList.ID }],
            RecipientField: 'Email',
            PerRecipientCorrelation: (_row, recId) => ({ LiveDbArm: `arm-${recId.slice(0, 8)}` }),
            PreviewOnly: true,
            ContextUser: systemUser,
            Provider: provider,
        });
        assert.equal(audiencePreview.PreviewOnly, true);
        assert.equal(audiencePreview.TotalAudienceSize, 2);
        assert.equal(audiencePreview.ExcludedCount, 1);
        assert.equal(audiencePreview.WillReceiveCount, 1);
        assert.equal(audiencePreview.Results.length, 0);
        assert.equal(audiencePreview.PreviewRecipients[0]?.RecordID, NormalizeUUID(userA.ID));
        assert.equal(audiencePreview.PreviewRecipients[0]?.CorrelationData?.LiveDbArm, `arm-${NormalizeUUID(userA.ID).slice(0, 8)}`);
        record(`live-db-send-to-audience-holdout-and-preview-${platform}`);

        // 5. Live DB Agent Endpoint opt-out inheritance + dual-format payload dispatch
        const agentOwnerId = randomUUID();
        const agentAddr = `mj-it-agent-${tag}@example.invalid`;
        const agentEndpoint = await provider.GetEntityObject('MJ: Communication Endpoints', systemUser);
        agentEndpoint.NewRecord();
        agentEndpoint.BaseMessageTypeID = channel.ID;
        agentEndpoint.NormalizedValue = agentAddr;
        agentEndpoint.ValueHash = ComputeEndpointHash(agentAddr);
        agentEndpoint.Domain = 'example.invalid';
        agentEndpoint.Status = 'Active';
        agentEndpoint.EndpointKind = 'Agent';
        agentEndpoint.AgentProtocol = 'A2A';
        agentEndpoint.OwnerPrincipalEntityID = usersEntity.ID;
        agentEndpoint.OwnerPrincipalRecordID = agentOwnerId;
        agentEndpoint.AgentMetadataJSON = JSON.stringify({ PreferDualFormat: true });
        assert.equal(await agentEndpoint.Save(), true, agentEndpoint.LatestResult?.CompleteMessage);
        track('MJ: Communication Endpoints', agentEndpoint.ID);

        const ownerOptOut = await RecordPublicConsent(
            {
                Principal: { EntityID: usersEntity.ID, RecordID: agentOwnerId },
                PreferenceID: pref.ID,
                SenderID: sender.ID,
                State: 'Opted Out',
                ConsentAt: new Date('2026-12-10T01:00:00Z'),
                Provider: provider,
            },
            systemUser,
        );
        assert.equal(ownerOptOut.Success, true, ownerOptOut.ErrorMessage);
        track('MJ: Communication Principal Preferences', ownerOptOut.PrincipalPreferenceID);

        const agentBlocked = await sendService.EvaluateEligibility(
            {
                Envelope: {
                    SenderID: sender.ID,
                    ChannelID: channel.ID,
                    PreferenceID: pref.ID,
                    MessageClass: 'Marketing',
                },
                Recipients: [{ Endpoint: { CommunicationEndpointID: agentEndpoint.ID } }],
            },
            systemUser,
        );
        assert.equal(agentBlocked.Blocked.length, 1);
        assert.equal(agentBlocked.Blocked[0].Reason, 'OptedOut');

        const ownerOptIn = await RecordPublicConsent(
            {
                Principal: { EntityID: usersEntity.ID, RecordID: agentOwnerId },
                PreferenceID: pref.ID,
                SenderID: sender.ID,
                State: 'Opted In',
                ConsentAt: new Date('2026-12-10T02:00:00Z'),
                Provider: provider,
            },
            systemUser,
        );
        assert.equal(ownerOptIn.Success, true, ownerOptIn.ErrorMessage);

        const beforeAgentCount = deliveredMessages.length;
        const agentSend = await sendService.Send(
            {
                Envelope: {
                    SenderID: sender.ID,
                    ProviderID: commProvider.ID,
                    ChannelID: channel.ID,
                    PreferenceID: pref.ID,
                    MessageClass: 'Marketing',
                },
                Payload: {
                    Subject: `Agent Offer ${tag}`,
                    Body: 'Human fallback',
                    HTMLBody: '<html><body><p>Human HTML</p></body></html>',
                    AgentPayload: { Action: 'review-live', Data: { Tag: tag } },
                },
                Recipients: [{ Endpoint: { CommunicationEndpointID: agentEndpoint.ID } }],
            },
            systemUser,
            () => mockSendingProvider,
        );
        assert.equal(agentSend.Success, true, agentSend.ErrorMessage);
        assert.equal(agentSend.QueuedCount, 1);
        if (agentSend.CommunicationRunID) {
            const agentLogs = await rv.RunView(
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `CommunicationRunID='${EscapeSQLString(agentSend.CommunicationRunID)}'`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                    BypassCache: true,
                },
                systemUser,
            );
            for (const row of agentLogs.Results ?? []) {
                track('MJ: Communication Logs', row.ID);
            }
            track('MJ: Communication Runs', agentSend.CommunicationRunID);
        }
        const agentMsg = deliveredMessages[beforeAgentCount];
        assert.equal(agentMsg.Headers['X-MJ-Endpoint-Kind'], 'Agent');
        assert.equal(agentMsg.Headers['X-MJ-Agent-Protocol'], 'A2A');
        assert.ok(agentMsg.ProcessedHTMLBody.includes('application/ld+json'));
        assert.ok(agentMsg.ProcessedHTMLBody.includes(tag));
        record(`live-db-agent-endpoint-inheritance-and-dual-format-${platform}`);

        return {
            check: 'comms-v2-consent-bridge-db',
            platform,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        INTEGRATION_BRIDGE_STATE.extraEntityIDs.clear();
        try {
            const cleanupUser =
                UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
                UserCache.Instance?.Users?.find((u) => u.IsActive) ??
                provider.CurrentUser;
            const cleanupRv = RunView.FromMetadataProvider(provider);

            // Discover any child PrincipalPreferences and list-owned Suppressions created by service calls
            const principalPrefIds = new Set(
                createdRecords
                    .filter((r) => r.entityName === 'MJ: Communication Principal Preferences')
                    .map((r) => r.id),
            );
            if (createdPrefId) {
                const prefRows = await cleanupRv.RunView(
                    {
                        EntityName: 'MJ: Communication Principal Preferences',
                        ExtraFilter: `CommunicationPreferenceID='${EscapeSQLString(createdPrefId)}'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    cleanupUser,
                );
                for (const row of prefRows.Results ?? []) {
                    if (row.ID) {
                        principalPrefIds.add(String(row.ID));
                        track('MJ: Communication Principal Preferences', row.ID);
                    }
                }
            }

            const suppressionIds = new Set(
                createdRecords
                    .filter((r) => r.entityName === 'MJ: Communication Suppressions')
                    .map((r) => r.id),
            );
            if (createdManagedSuppListId) {
                const suppRows = await cleanupRv.RunView(
                    {
                        EntityName: 'MJ: Communication Suppressions',
                        ExtraFilter: `CommunicationSuppressionListID='${EscapeSQLString(createdManagedSuppListId)}'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    cleanupUser,
                );
                for (const row of suppRows.Results ?? []) {
                    if (row.ID) {
                        suppressionIds.add(String(row.ID));
                        track('MJ: Communication Suppressions', row.ID);
                    }
                }
            }

            // Erase append-only CommunicationConsentAuditLog rows via the sanctioned erase session key
            if (!providerOverride && typeof provider.ExecuteSQL === 'function' && (principalPrefIds.size > 0 || suppressionIds.size > 0)) {
                const schema = (process.env.MJ_CORE_SCHEMA ?? '__mj').trim() || '__mj';
                const predicates = [];
                if (principalPrefIds.size > 0) {
                    const list = Array.from(principalPrefIds).map((id) => `'${EscapeSQLString(id)}'`).join(',');
                    predicates.push(platform === 'postgresql'
                        ? `"CommunicationPrincipalPreferenceID" IN (${list})`
                        : `CommunicationPrincipalPreferenceID IN (${list})`);
                }
                if (suppressionIds.size > 0) {
                    const list = Array.from(suppressionIds).map((id) => `'${EscapeSQLString(id)}'`).join(',');
                    predicates.push(platform === 'postgresql'
                        ? `"CommunicationSuppressionID" IN (${list})`
                        : `CommunicationSuppressionID IN (${list})`);
                }
                const whereSql = predicates.join(' OR ');
                try {
                    if (platform === 'postgresql') {
                        await provider.ExecuteSQL(
                            `DO $$
                             BEGIN
                               PERFORM set_config('mj.comms_audit_erase', '1', true);
                               DELETE FROM "${schema}"."CommunicationConsentAuditLog" WHERE ${whereSql};
                             END $$;`,
                            undefined,
                            { isMutation: true, description: 'comms-v2-consent-bridge: erase consent audit log fixtures on PG' },
                            cleanupUser,
                        );
                    } else {
                        await provider.ExecuteSQL(
                            `EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1;
                             BEGIN TRY
                               DELETE FROM [${schema}].[CommunicationConsentAuditLog] WHERE ${whereSql};
                             END TRY
                             BEGIN CATCH
                               EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
                               THROW;
                             END CATCH;
                             EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;`,
                            undefined,
                            { isMutation: true, description: 'comms-v2-consent-bridge: erase consent audit log fixtures on SQL Server' },
                            cleanupUser,
                        );
                    }
                } catch {
                    // best-effort audit cleanup
                }
            }

            // Delete in strict FK-safe child-before-parent order
            const deleteOrder = [
                'MJ: Communication Logs',
                'MJ: Communication Runs',
                'MJ: Communication Suppressions',
                'MJ: Communication Suppression Lists',
                'MJ: Communication Principal Preferences',
                'MJ: Communication Preferences',
                'MJ: Communication Endpoints',
                'MJ: List Details',
                'MJ: Lists',
            ];
            const orderRank = (name) => {
                const idx = deleteOrder.indexOf(name);
                return idx === -1 ? deleteOrder.length : idx;
            };
            const orderedRecords = [...createdRecords].sort((a, b) => orderRank(a.entityName) - orderRank(b.entityName));
            for (const rec of orderedRecords) {
                try {
                    const ent = await provider.GetEntityObject(rec.entityName, cleanupUser);
                    if (await ent.Load(rec.id)) {
                        await ent.Delete();
                    }
                } catch {
                    // best-effort cleanup
                }
            }
        } catch {
            // best-effort cleanup
        }
        await conn.close();
    }
}
