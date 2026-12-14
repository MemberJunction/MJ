import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { COMMS_V2_WORLD, countSeededCommsV2WorldRecords } from '../world/comms-v2-world.mjs';

const require = createRequire(import.meta.url);
const express = require('../../MJServer/node_modules/express');
import { EntityInfo, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { MJGlobal, RegisterClass, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
    BaseCommunicationConsentBridge,
    CommunicationEngineBase,
} from '../../Communication/base-types/dist/index.js';
import {
    BulkImportConsent,
    CommsActivityWorker,
    CommunicationEngine,
    CommunicationSendService,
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
};

class IntegrationMockConsentBridgeA extends BaseCommunicationConsentBridge {
    get BridgeKey() {
        return 'integration-mock-bridge-a';
    }
    AppliesToEntity(entityID) {
        return UUIDsEqual(entityID, COMMS_V2_WORLD.entities.Contacts);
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
        return UUIDsEqual(entityID, COMMS_V2_WORLD.entities.Contacts);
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
