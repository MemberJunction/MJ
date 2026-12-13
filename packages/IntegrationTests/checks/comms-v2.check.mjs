import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { COMMS_V2_WORLD } from '../world/comms-v2-world.mjs';
import { UserInfo } from '../../MJCore/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import {
    BaseCommunicationConsentBridge,
    Message,
} from '../../Communication/base-types/dist/index.js';
import {
    CommunicationEngine,
    CommunicationSendService,
    SendToAudience,
    SuppressionListService,
} from '../../Communication/engine/dist/index.js';
import { CreateCommsWebhookRouter } from '../../MJServer/dist/comms/CommsWebhookRouter.js';

const serverRequire = createRequire(new URL('../../MJServer/package.json', import.meta.url));
const express = serverRequire('express');

const bridgeState = {
    NotifiedA: [],
    NotifiedB: [],
    ExternalOptOutContacts: new Set(['contact-carol']),
    ConsentAt: new Date('2026-08-01T12:00:00Z'),
    Reset() {
        this.NotifiedA = [];
        this.NotifiedB = [];
        this.ExternalOptOutContacts = new Set(['contact-carol']);
        this.ConsentAt = new Date('2026-08-01T12:00:00Z');
    },
};

class IntegrationBridgeA extends BaseCommunicationConsentBridge {
    BridgeKey = 'IntegrationBridgeA';
    AppliesToEntity(entityID) {
        return String(entityID).toLowerCase() === COMMS_V2_WORLD.entities.Contacts.toLowerCase();
    }
    async EvaluateExternalConsent(ctx) {
        if (bridgeState.ExternalOptOutContacts.has(ctx.Principal.RecordID)) {
            return {
                HasExternalRecord: true,
                State: 'Opted Out',
                ConsentAt: bridgeState.ConsentAt,
                Reason: 'ExternalOptOut',
                Detail: 'IntegrationBridgeA opt-out',
            };
        }
        return { HasExternalRecord: false };
    }
    async OnConsentChanged(notification) {
        bridgeState.NotifiedA.push(notification);
    }
}

class IntegrationBridgeB extends BaseCommunicationConsentBridge {
    BridgeKey = 'IntegrationBridgeB';
    AppliesToEntity(entityID) {
        return String(entityID).toLowerCase() === COMMS_V2_WORLD.entities.Contacts.toLowerCase();
    }
    async EvaluateExternalConsent() {
        return { HasExternalRecord: false };
    }
    async OnConsentChanged(notification) {
        bridgeState.NotifiedB.push(notification);
    }
}
MJGlobal.Instance.ClassFactory.Register(BaseCommunicationConsentBridge, IntegrationBridgeA, 'IntegrationBridgeA');
MJGlobal.Instance.ClassFactory.Register(BaseCommunicationConsentBridge, IntegrationBridgeB, 'IntegrationBridgeB');

/**
 * Cross-stack verification runner exercising Comms V2 bug fixes, SendToAudience holdouts & correlation,
 * SuppressionListService non-destructive sync, Agent Endpoint opt-out inheritance & dual-format payload,
 * ConsentBridge dynamic ClassFactory discovery & OriginBridgeKey loop prevention, and pluggable webhook ingress
 * across both SQL Server and PostgreSQL provider dialects.
 */
export async function runCommsV2CrossStackCheck(provider, fakeSendProvider, executedSqlQueries) {
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);
    bridgeState.Reset();

    const callerSpec = COMMS_V2_WORLD.users[0];
    const callerUser = new UserInfo(null, {
        ID: callerSpec.ID,
        Name: callerSpec.Name,
        Email: callerSpec.Email,
        Type: callerSpec.Type,
        IsActive: true,
        UserRoles: [{ UserID: callerSpec.ID, RoleID: COMMS_V2_WORLD.roles[0].ID, Role: COMMS_V2_WORLD.roles[0].Name }],
    });

    const sendService = new CommunicationSendService();

    // 1. Dual-DBMS portable UTC deferral sweep check (SQL Server & PostgreSQL, no GETUTCDATE / NOW)
    const fixedNow = new Date('2026-09-10T12:00:00.000Z');
    const sweepRes = await sendService.ProcessDueScheduledLogs(
        callerUser,
        () => fakeSendProvider.AsProvider(),
        50,
        fixedNow,
    );
    assert.equal(sweepRes.Sent, 1, `Expected Sent=1, got ${JSON.stringify(sweepRes)}; sqlCalls=${executedSqlQueries.length}; providers=${CommunicationEngine.Instance.Providers.length}`);
    const sweepSqlCall = executedSqlQueries.find((q) => q.description === 'CommunicationSendService.claimDueDeferredLogs');
    assert.ok(sweepSqlCall, 'Expected claimDueDeferredLogs ExecuteSQL call');
    assert.equal(/\bGETUTCDATE\s*\(/i.test(sweepSqlCall.sql), false, `Found forbidden GETUTCDATE() in ${provider.PlatformKey} SQL`);
    assert.equal(/\bNOW\s*\(/i.test(sweepSqlCall.sql), false, `Found forbidden NOW() in ${provider.PlatformKey} SQL`);
    assert.ok(
        sweepSqlCall.params.some((p) => p instanceof Date && p.getTime() === fixedNow.getTime()),
        'Expected bound UTC Date parameter matching fixedNow',
    );
    recordAssertion(`dual-dbms-portable-deferral-sweep:${provider.PlatformKey}`);

    // 2. Pluggable webhook ingestion router (/comms/webhooks/:provider)
    const webhookPublished = [];
    const app = express();
    app.use(
        '/comms/webhooks',
        CreateCommsWebhookRouter({
            PublishActivity: async (payload) => webhookPublished.push(payload),
            ResolveProviderHandler: async (slug) =>
                slug === 'twilio'
                    ? {
                          ProviderKey: 'twilio',
                          VerifyAndPublish: async (_req, ctx) => {
                              await ctx.PublishActivity({
                                  Source: 'provider-webhook',
                                  ProviderKey: 'twilio',
                                  CredentialID: ctx.CredentialID,
                                  OccurredAt: new Date().toISOString(),
                                  RawBody: ctx.RawBodyText,
                                  Headers: ctx.Headers,
                                  SignatureVerifiedAtIngress: true,
                              });
                              return { Status: 202, Body: { accepted: true, provider: 'twilio' } };
                          },
                      }
                    : null,
        }),
    );
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const { port } = server.address();
        const res = await fetch(`http://127.0.0.1:${port}/comms/webhooks/twilio/cred-it-1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'MessageSid=SM999&MessageStatus=delivered',
        });
        assert.equal(res.status, 202);
        assert.equal(webhookPublished.length, 1);
        assert.equal(webhookPublished[0].ProviderKey, 'twilio');
    } finally {
        server.close();
    }
    recordAssertion('pluggable-webhook-router-ingestion');

    // 3. Non-destructive SuppressionListService.SyncList delta sync
    const firstSync = await SuppressionListService.SyncList({
        SuppressionListID: COMMS_V2_WORLD.suppressionLists[0].ID,
        ContextUser: callerUser,
        Provider: provider,
        Now: fixedNow,
    });
    assert.equal(firstSync.AddedCount, 1);
    // Simulate removal from list without disturbing manual Admin Block, User Unsubscribe, or Hard Bounce
    await provider.MarkListDetailDisabled(COMMS_V2_WORLD.lists[2].ID, 'contact-eve');
    const secondSync = await SuppressionListService.SyncList({
        SuppressionListID: COMMS_V2_WORLD.suppressionLists[0].ID,
        ContextUser: callerUser,
        Provider: provider,
        Now: new Date('2026-09-10T12:15:00Z'),
    });
    assert.equal(secondSync.RevokedCount, 1, `Expected RevokedCount=1, got ${JSON.stringify(secondSync)}`);
    const suppsView = await provider.RunView({ EntityName: 'MJ: Communication Suppressions', ResultType: 'simple' }, callerUser);
    assert.equal(
        suppsView.Results.find((s) => s.Reason === 'Hard Bounce')?.Status,
        'Active',
    );
    assert.equal(
        suppsView.Results.find((s) => s.Reason === 'User Unsubscribe')?.Status,
        'Active',
    );
    assert.equal(
        suppsView.Results.find((s) => s.Reason === 'Admin Block' && !s.CommunicationSuppressionListID)?.Status,
        'Active',
    );
    recordAssertion('suppression-list-non-destructive-sync');

    // 4. SendToAudience holdout exclusion, PreviewOnly, & PerRecipientCorrelation
    const previewRes = await SendToAudience({
        Source: { kind: 'list', listId: COMMS_V2_WORLD.lists[0].ID },
        ExcludeSources: [{ kind: 'list', listId: COMMS_V2_WORLD.lists[1].ID }],
        RecipientField: 'Email',
        ProviderName: 'IntegrationMockESP',
        ProviderMessageTypeName: 'SingleEmail',
        Message: new Message({ Subject: 'Q4 Briefing', Body: 'Hello' }),
        PerRecipientCorrelation: (_row, id) => ({ SplitCell: id === 'contact-alice' ? 'A' : 'B' }),
        PreviewOnly: true,
        ContextUser: callerUser,
        Provider: provider,
    });
    assert.equal(previewRes.PreviewOnly, true);
    assert.equal(previewRes.ExcludedCount, 1, `Expected ExcludedCount=1, got ${JSON.stringify(previewRes)}`);
    assert.equal(previewRes.WillReceiveCount, 2);

    const audienceSendRes = await SendToAudience({
        Source: { kind: 'list', listId: COMMS_V2_WORLD.lists[0].ID },
        ExcludeSources: [{ kind: 'list', listId: COMMS_V2_WORLD.lists[1].ID }],
        RecipientField: 'Email',
        ProviderName: 'IntegrationMockESP',
        ProviderMessageTypeName: 'SingleEmail',
        Message: new Message({ Subject: 'Q4 Briefing', Body: 'Hello' }),
        Envelope: {
            SenderID: COMMS_V2_WORLD.senders[0].ID,
            ChannelID: COMMS_V2_WORLD.channels[0].ID,
            MessageClass: 'Operational',
            CorrelationData: { Launch: 'Q4' },
        },
        PerRecipientCorrelation: (_row, id) => ({ SplitCell: id === 'contact-alice' ? 'A' : 'B' }),
        ContextUser: callerUser,
        Provider: provider,
    });
    assert.equal(audienceSendRes.ExcludedCount, 1);
    assert.equal(audienceSendRes.ComplianceSendResult?.QueuedCount, 2, `Expected QueuedCount=2, got ${JSON.stringify(audienceSendRes)}`);
    const logsView = await provider.RunView({ EntityName: 'MJ: Communication Logs', ResultType: 'simple' }, callerUser);
    const aliceLog = logsView.Results.find((l) => l.RecipientAddress === 'alice.mercer@example.org');
    assert.deepEqual(JSON.parse(aliceLog.CorrelationData), { Launch: 'Q4', SplitCell: 'A' });
    recordAssertion('send-to-audience-holdouts-and-correlation');

    // 5. EndpointKind = 'Agent' owner opt-out inheritance + dual-format payload dispatch
    const agentBlockedRes = await sendService.Send(
        {
            Envelope: {
                SenderID: COMMS_V2_WORLD.senders[0].ID,
                ChannelID: COMMS_V2_WORLD.channels[0].ID,
                MessageClass: 'Marketing',
                PreferenceID: COMMS_V2_WORLD.preferences[0].ID,
            },
            Payload: { Subject: 'Agent Promo', Body: 'Update', HTMLBody: '<p>Update</p>' },
            Recipients: [{ Endpoint: { CommunicationEndpointID: 'ep-agent-alice' } }],
        },
        callerUser,
        () => fakeSendProvider.AsProvider(),
    );
    assert.equal(agentBlockedRes.BlockedCount, 1);
    assert.equal(agentBlockedRes.Outcomes[0].Reason, 'OptedOut');

    const agentAllowedRes = await sendService.Send(
        {
            Envelope: {
                SenderID: COMMS_V2_WORLD.senders[0].ID,
                ChannelID: COMMS_V2_WORLD.channels[0].ID,
                MessageClass: 'Operational',
            },
            Payload: { Subject: 'Agent Dispatch', Body: 'Ops text', HTMLBody: '<p>Ops HTML</p>' },
            Recipients: [{ Endpoint: { CommunicationEndpointID: 'ep-agent-bob' } }],
        },
        callerUser,
        () => fakeSendProvider.AsProvider(),
    );
    assert.equal(agentAllowedRes.QueuedCount, 1);
    const lastDelivered = fakeSendProvider.Delivered[fakeSendProvider.Delivered.length - 1];
    assert.equal(lastDelivered.Headers['X-MJ-Endpoint-Kind'], 'Agent');
    assert.equal(lastDelivered.Headers['X-MJ-Agent-Protocol'], 'A2A');
    assert.ok(lastDelivered.ProcessedHTMLBody.includes('application/ld+json'));
    recordAssertion('agent-endpoint-inheritance-and-dual-format');

    // 6. ConsentBridge ClassFactory discovery, OriginBridgeKey loop prevention & DoubleOptIn
    const syncBridgeRes = await CommunicationEngine.Instance.SyncExternalConsent({
        Principal: { EntityID: COMMS_V2_WORLD.entities.Contacts, RecordID: 'contact-carol' },
        CommunicationPreferenceID: COMMS_V2_WORLD.preferences[0].ID,
        ChannelID: COMMS_V2_WORLD.channels[0].ID,
        Direction: 'Inbound',
        ContextUser: callerUser,
        Provider: provider,
    });
    assert.equal(syncBridgeRes.AppliedExternalChanges, 1);
    assert.equal(bridgeState.NotifiedA.length, 0, 'OriginBridgeKey must prevent echo back to IntegrationBridgeA');
    assert.equal(bridgeState.NotifiedB.length, 1, 'Peer IntegrationBridgeB must receive propagated consent change');

    const doubleOptIn = await CommunicationEngine.Instance.InitiateDoubleOptIn({
        EntityID: COMMS_V2_WORLD.entities.Contacts,
        RecordID: 'contact-bob',
        CommunicationPreferenceID: COMMS_V2_WORLD.preferences[0].ID,
        Source: 'Signup Form',
        ContextUser: callerUser,
        Provider: provider,
    });
    assert.equal(doubleOptIn.Success, true);
    assert.ok(doubleOptIn.ConfirmationToken.length > 20);
    recordAssertion('consent-bridge-loop-prevention-and-double-opt-in');

    // 7. BulkImportConsent + RecordPublicConsent chronological integrity
    const bulkRes = await CommunicationEngine.Instance.BulkImportConsent({
        ContextUser: callerUser,
        Provider: provider,
        Items: [
            {
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'contact-dave',
                CommunicationPreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                State: 'Opted Out',
                ConsentAt: new Date('2026-06-01T00:00:00Z'),
            },
            {
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'contact-dave',
                CommunicationPreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                State: 'Opted In',
                ConsentAt: new Date('2026-01-01T00:00:00Z'),
            },
        ],
    });
    assert.equal(bulkRes.AuditEntriesWritten, 2);
    recordAssertion('bulk-import-chronological-audit');

    return {
        passed: true,
        platform: provider.PlatformKey,
        assertionsPassed: assertions.length,
        assertions,
    };
}
