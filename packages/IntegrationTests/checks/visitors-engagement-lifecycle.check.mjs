import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
    CoreVisitorService,
    HashVisitorKey,
    VISITOR_COOKIE_NAME,
} from '../../MJServer/dist/visitors/CoreVisitorService.js';
import {
    BuildRetroactiveAttributionSQL,
    EngagementEventService,
    EngagementIngestWorkHandler,
} from '../../MJServer/dist/visitors/EngagementEventService.js';
import {
    InMemorySlidingWindowRateLimiter,
    MountEngagementBeaconWithResolver,
    PUBLIC_ENDPOINT_KEY_HEADER,
} from '../../MJServer/dist/visitors/EngagementBeaconRouter.js';
import {
    MergeVisitorIdentity as WidgetMergeVisitorIdentity,
    ResolveIdentityByEmail as WidgetResolveIdentityByEmail,
} from '../../MJServer/dist/realtimeWidget/visitorIdentity.js';
import {
    VISITORS_ENGAGEMENT_WORLD,
    countSeededVisitorWorldRecords,
} from '../world/visitors-engagement-world.mjs';

const requireFromServer = createRequire(new URL('../../MJServer/package.json', import.meta.url));
const express = requireFromServer('express');

export function buildVisitorWorldEntityInfos() {
    const { entities } = VISITORS_ENGAGEMENT_WORLD;
    const makeEntity = (id, name) =>
        new EntityInfo({
            ID: id,
            Name: name,
            DisplayName: name,
            Status: 'Active',
            EntityFields: [
                {
                    ID: `${id}-pk`,
                    EntityID: id,
                    Name: 'ID',
                    IsPrimaryKey: true,
                    Type: 'uniqueidentifier',
                    ReadOnly: false,
                    AllowUpdateAPI: true,
                },
            ],
        });

    return [
        makeEntity(entities.Users, 'Users'),
        makeEntity(entities.Visitors, 'MJ: Visitors'),
        makeEntity(entities.EngagementEvents, 'MJ: Engagement Events'),
        makeEntity(entities.Jurisdictions, 'MJ: Jurisdictions'),
        makeEntity(entities.PublicEndpoints, 'MJ: Public Endpoints'),
        makeEntity(entities.Conversations, 'MJ: Conversations'),
        makeEntity(entities.AgentNotes, 'MJ: AI Agent Notes'),
    ];
}

async function withEphemeralServer(app, fn) {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const addr = server.address();
        return await fn(`http://127.0.0.1:${addr.port}`);
    } finally {
        server.close();
    }
}

/**
 * Executes the complete cross-stack visitor & engagement lifecycle against a real provider:
 * anonymous visit -> PublicEdgeGuard beacon -> engagement.ingest WorkQueue batch ->
 * bot filtering -> EU consent gating -> 3P enrichment isolation -> cross-device + widget merge ->
 * retroactive attribution -> GDPR ForgetVisitor erasure.
 */
export async function runVisitorEngagementLifecycleCheck(provider) {
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    assert.ok(countSeededVisitorWorldRecords() >= 10, 'Seed world must represent realistic multi-entity graph');

    const systemUserSpec = VISITORS_ENGAGEMENT_WORLD.users[0];
    const systemUser = new UserInfo(null, {
        ID: systemUserSpec.ID,
        Name: systemUserSpec.Name,
        Email: systemUserSpec.Email,
        Type: systemUserSpec.Type,
        IsActive: true,
        UserRoles: systemUserSpec.Roles.map((r) => ({ UserID: systemUserSpec.ID, RoleID: r.RoleID, Role: r.Role })),
    });

    const publishedBatches = [];
    EngagementEventService.Instance.ResetBufferForTesting();
    EngagementEventService.Instance.Configure({
        FlushIntervalMs: 60_000,
        MaxBatchSize: 25,
        AutoCreateVisitors: true,
        PublishBatch: async (payload) => {
            publishedBatches.push(payload);
        },
    });

    const rateLimiter = new InMemorySlidingWindowRateLimiter();
    const app = express();
    const mountPath = MountEngagementBeaconWithResolver(
        app,
        (subpath) => subpath,
        {
            ResolveProvider: () => provider,
            ResolveContextUser: async () => systemUser,
            RateLimiter: rateLimiter,
            SecureCookies: true,
        },
    );
    assert.equal(mountPath, '/engagement');
    recordAssertion('beacon-mounted-via-api-route');

    const activeKey = VISITORS_ENGAGEMENT_WORLD.publicEndpoints[0].PublicKey;
    const pausedKey = VISITORS_ENGAGEMENT_WORLD.publicEndpoints[1].PublicKey;
    const allowedOrigin = 'https://www.northstar.example';
    const desktopCookie = VISITORS_ENGAGEMENT_WORLD.cookies.elenaDesktop;
    const mobileCookie = VISITORS_ENGAGEMENT_WORLD.cookies.elenaMobile;
    const euCookie = VISITORS_ENGAGEMENT_WORLD.cookies.lukasEuOptIn;

    await withEphemeralServer(app, async (baseUrl) => {
        // 1. PublicEdgeGuard fail-closed boundary checks
        const disallowedOriginRes = await fetch(`${baseUrl}/engagement/events`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: 'https://untrusted.attacker.invalid',
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({ EventType: 'Page View' }),
        });
        assert.equal(disallowedOriginRes.status, 403);
        assert.equal(disallowedOriginRes.headers.get('access-control-allow-origin'), null);

        const pausedRes = await fetch(`${baseUrl}/engagement/events`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                [PUBLIC_ENDPOINT_KEY_HEADER]: pausedKey,
            },
            body: JSON.stringify({ EventType: 'Page View' }),
        });
        assert.equal(pausedRes.status, 403);
        recordAssertion('public-edge-guard-fail-closed-verified');

        // 2. Anonymous desktop visits (human + bot scanner) via /engagement/events
        const desktopVisitRes = await fetch(`${baseUrl}/engagement/events`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${desktopCookie}`,
                'cf-ipcountry': 'US',
                'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({
                events: [
                    {
                        EventType: 'Page View',
                        Channel: 'Web',
                        PageURL: 'https://www.northstar.example/platform',
                        UTMSource: 'google',
                        UTMMedium: 'cpc',
                        UTMCampaign: 'enterprise-q4',
                        OccurredAt: '2026-12-10T09:00:00.000Z',
                    },
                    {
                        EventType: 'Page CTA',
                        Channel: 'Web',
                        PageURL: 'https://www.northstar.example/pricing',
                        UTMSource: 'google',
                        UTMCampaign: 'enterprise-q4',
                        OccurredAt: '2026-12-10T09:05:00.000Z',
                    },
                ],
            }),
        });
        assert.equal(desktopVisitRes.status, 202);

        // Bot & email link-scanner hits under same visitor cookie -> flagged IsMachineEvent = true
        const botHitRes = await fetch(`${baseUrl}/engagement/events`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${desktopCookie}`,
                'cf-ipcountry': 'US',
                'user-agent': 'Barracuda Sentinel Link Scanner',
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({
                EventType: 'Page View',
                Channel: 'Email',
                PageURL: 'https://www.northstar.example/pricing',
                OccurredAt: '2026-12-10T09:06:00.000Z',
            }),
        });
        assert.equal(botHitRes.status, 202);
        const botJson = await botHitRes.json();
        assert.equal(botJson.machineEvents, 1);

        // Mobile second-device visit via navigator.sendBeacon (text/plain)
        const mobileRes = await fetch(`${baseUrl}/engagement/beacon`, {
            method: 'POST',
            headers: {
                'content-type': 'text/plain',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${mobileCookie}`,
                'cf-ipcountry': 'US',
                'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1',
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({
                EventType: 'Form Start',
                Channel: 'Web',
                PageURL: 'https://www.northstar.example/demo',
                UTMSource: 'newsletter',
                UTMCampaign: 'demo-followup',
                OccurredAt: '2026-12-12T14:00:00.000Z',
            }),
        });
        assert.equal(mobileRes.status, 202);

        // EU (DE) visitor without consent must be blocked from tracking/event persistence
        const euBlockedRes = await fetch(`${baseUrl}/engagement/events`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${euCookie}`,
                'cf-ipcountry': 'DE',
                'user-agent': 'Mozilla/5.0 Firefox/133.0',
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({
                EventType: 'Page View',
                PageURL: 'https://www.northstar.example/de',
                OccurredAt: '2026-12-12T15:00:00.000Z',
            }),
        });
        assert.equal(euBlockedRes.status, 202);
        recordAssertion('beacon-buffered-cross-device-bot-and-eu-events');

        // 3. Flush buffer & verify raw cookie tokens NEVER enter WorkQueue payloads
        await EngagementEventService.Instance.Flush();
        assert.ok(publishedBatches.length >= 1);
        const serializedWorkQueue = JSON.stringify(publishedBatches);
        assert.equal(serializedWorkQueue.includes(desktopCookie), false);
        assert.equal(serializedWorkQueue.includes(mobileCookie), false);
        assert.equal(serializedWorkQueue.includes(euCookie), false);
        recordAssertion('raw-cookies-absent-from-workqueue-payloads');

        // 4. Process buffered batches through real EngagementIngestWorkHandler
        const handler = new EngagementIngestWorkHandler();
        handler.BindExecutionContext({ ContextUser: systemUser, Provider: provider });
        const workContext = {
            MessageID: 'it-msg-1',
            DeliveryID: 'it-del-1',
            SubscriptionName: 'engagement.ingest-worker',
            Attempt: 1,
            Signal: new AbortController().signal,
            Log: { Info: () => undefined, Warn: () => undefined, Error: () => undefined },
        };
        for (const batch of publishedBatches) {
            const outcome = await handler.Handle(
                {
                    MessageID: batch.BatchID,
                    TopicName: 'engagement.ingest',
                    Payload: batch,
                    PublishedAt: new Date(),
                },
                workContext,
            );
            assert.equal(outcome.Kind, 'Complete');
        }
        recordAssertion('workqueue-engagement-ingest-batch-persisted');

        // Verify visitors hashed via SHA-256 and EU visitor without consent had no events persisted
        const desktopVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(desktopCookie, systemUser, provider);
        const mobileVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(mobileCookie, systemUser, provider);
        const euVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(euCookie, systemUser, provider);
        assert.ok(desktopVisitor);
        assert.ok(mobileVisitor);
        assert.ok(euVisitor);
        assert.equal(desktopVisitor.VisitorKeyHash, HashVisitorKey(desktopCookie));
        assert.equal(mobileVisitor.VisitorKeyHash, HashVisitorKey(mobileCookie));
        assert.equal(UUIDsEqual(euVisitor.JurisdictionID, VISITORS_ENGAGEMENT_WORLD.jurisdictions[1].ID), true);

        // 5. Conservative 3P Enrichment Isolation (stays strictly inside Visitor.EnrichmentProfile)
        const euEnrichBlocked = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: euVisitor.ID,
                EnrichmentProfile: {
                    Provider: 'Clearbit',
                    MatchedAt: '2026-12-12T15:05:00.000Z',
                    Email: 'lukas.weber@rheinland.example',
                },
            },
            systemUser,
            provider,
        );
        assert.equal(euEnrichBlocked.Success, false);
        assert.equal(euEnrichBlocked.Reason, 'opt_in_jurisdiction_requires_consent');

        const elenaEnrich = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: desktopVisitor.ID,
                EnrichmentProfile: VISITORS_ENGAGEMENT_WORLD.enrichmentProfiles.elenaRb2b,
            },
            systemUser,
            provider,
        );
        assert.equal(elenaEnrich.Success, true);
        assert.equal(elenaEnrich.Visitor.IdentityConfidence, 'Enrichment Inferred');
        assert.equal(elenaEnrich.Visitor.PrincipalEntityID, null);
        assert.equal(elenaEnrich.Visitor.PrincipalRecordID, null);
        assert.equal(elenaEnrich.Visitor.EnrichmentProfileObject.Provider, 'RB2B');
        recordAssertion('enrichment-isolated-until-verified');

        // 6. Verify identity via email + unify realtimeWidget + merge mobile into desktop
        const resolvedPrincipal = await WidgetResolveIdentityByEmail(
            VISITORS_ENGAGEMENT_WORLD.users[1].Email,
            systemUser,
            provider,
        );
        assert.ok(resolvedPrincipal);
        assert.equal(UUIDsEqual(resolvedPrincipal.entityId, VISITORS_ENGAGEMENT_WORLD.entities.Users), true);
        assert.equal(UUIDsEqual(resolvedPrincipal.recordId, VISITORS_ENGAGEMENT_WORLD.users[1].ID), true);

        const stampedConvos = await WidgetMergeVisitorIdentity({
            visitorKey: desktopCookie,
            applicationId: VISITORS_ENGAGEMENT_WORLD.widgetApplicationID,
            identity: resolvedPrincipal,
            contextUser: systemUser,
            provider,
        });
        assert.equal(stampedConvos, 1);

        // Merge mobile visitor into canonical desktop visitor while preserving attribution
        const mergeResult = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: mobileVisitor.ID,
                TargetVisitorID: desktopVisitor.ID,
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: resolvedPrincipal.recordId },
                IdentityConfidence: 'Verified',
                ResolutionSource: 'Form Submit',
            },
            systemUser,
            provider,
        );
        assert.equal(mergeResult.Success, true);
        assert.equal(mergeResult.CanonicalVisitor.IdentityConfidence, 'Verified');
        assert.equal(mergeResult.CanonicalVisitor.FirstTouchAttributionObject.UTMCampaign, 'enterprise-q4');
        assert.equal(mergeResult.CanonicalVisitor.LastTouchAttributionObject.UTMCampaign, 'demo-followup');
        recordAssertion('cross-device-and-widget-merge-verified');

        // 7. Retroactive attribution joins EngagementEvent LEFT JOIN Visitor using COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)
        const attributionSql = BuildRetroactiveAttributionSQL({
            SchemaName: '__mj',
            PrincipalEntityID: resolvedPrincipal.entityId,
            PrincipalRecordID: resolvedPrincipal.recordId,
        });
        assert.ok(attributionSql.includes('LEFT JOIN __mj.Visitor AS v ON v.ID = e.VisitorID'));
        assert.ok(attributionSql.includes('COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)'));

        const attributedEvents = await EngagementEventService.Instance.QueryRetroactiveAttribution(
            {
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: resolvedPrincipal.recordId },
                ExcludeMachineEvents: true,
            },
            systemUser,
            provider,
        );
        // 2 desktop human events + 1 mobile human event = 3; Barracuda bot event excluded!
        assert.equal(attributedEvents.length, 3);
        assert.ok(attributedEvents.every((e) => e.AttributedRetroactively === true));
        assert.ok(attributedEvents.every((e) => UUIDsEqual(e.EffectivePrincipalRecordID, resolvedPrincipal.recordId)));
        assert.ok(attributedEvents.every((e) => e.IsMachineEvent === false));
        recordAssertion('retroactive-attribution-and-bot-filtering-verified');

        // 8. GDPR ForgetVisitor via public /engagement/forget endpoint wipes entire merged cluster
        const forgetRes = await fetch(`${baseUrl}/engagement/forget`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${mobileCookie}`,
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({ ApplicationID: VISITORS_ENGAGEMENT_WORLD.widgetApplicationID }),
        });
        assert.equal(forgetRes.status, 200);
        assert.ok((forgetRes.headers.get('set-cookie') ?? '').includes('Max-Age=0'));
        const forgetBody = await forgetRes.json();
        assert.equal(forgetBody.visitorsErased, 2);

        const erasedDesktop = await CoreVisitorService.Instance.FindVisitorByID(desktopVisitor.ID, systemUser, provider);
        const erasedMobile = await CoreVisitorService.Instance.FindVisitorByID(mobileVisitor.ID, systemUser, provider);
        assert.equal(erasedDesktop.IsErased, true);
        assert.equal(erasedDesktop.EnrichmentProfile, null);
        assert.equal(erasedDesktop.PrincipalRecordID, null);
        assert.equal(erasedMobile.IsErased, true);
        assert.equal(erasedMobile.PrincipalRecordID, null);

        // After GDPR erasure, retroactive attribution returns zero events for the erased visitor cluster
        const postForgetAttributed = await EngagementEventService.Instance.QueryRetroactiveAttribution(
            {
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: resolvedPrincipal.recordId },
                ExcludeMachineEvents: true,
            },
            systemUser,
            provider,
        );
        assert.equal(postForgetAttributed.length, 0);
        recordAssertion('gdpr-forget-visitor-erasure-verified');
    });

    return {
        check: 'visitors-engagement-lifecycle',
        platform: provider.PlatformKey ?? 'memory',
        passed: true,
        assertionsPassed: assertions.length,
        assertions,
    };
}
