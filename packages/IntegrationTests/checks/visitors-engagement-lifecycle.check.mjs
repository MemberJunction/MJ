import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { EntityInfo, RunView, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import '../../MJCoreEntities/dist/index.js';
import { EscapeSQLString, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
    CoreVisitorService,
    HashVisitorKey,
    VISITOR_COOKIE_NAME,
} from '../../MJServer/dist/visitors/CoreVisitorService.js';
import {
    BuildRetroactiveAttributionSQL,
    EngagementEventService,
    EngagementIngestWorkHandler,
    SanitizePageURL,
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

const require = createRequire(import.meta.url);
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
        makeEntity(entities.Users, 'MJ: Users'),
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

    let providerResolveCalls = 0;
    const rateLimiter = new InMemorySlidingWindowRateLimiter();
    const app = express();
    const mountPath = MountEngagementBeaconWithResolver(
        app,
        (subpath) => subpath,
        {
            ResolveProvider: () => {
                providerResolveCalls++;
                return provider;
            },
            ResolveContextUser: async () => systemUser,
            RateLimiter: rateLimiter,
            SecureCookies: true,
            TrustProxyHeaders: true,
            TrustCloudflareHeaders: true,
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

        // 1b. Boundary validation on /engagement/consent and /engagement/forget (invalid UUIDs and non-boolean ConsentCategories)
        const badConsentJurRes = await fetch(`${baseUrl}/engagement/consent`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${desktopCookie}`,
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({ TrackingConsentState: 'Denied', JurisdictionID: 'not-a-uuid' }),
        });
        assert.equal(badConsentJurRes.status, 400);
        assert.equal((await badConsentJurRes.json()).errorCode, 'invalid_jurisdiction_id');

        const badConsentCatRes = await fetch(`${baseUrl}/engagement/consent`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({
                TrackingConsentState: 'Granted',
                ConsentCategories: { analytics: 'false', enrichment: 'false' },
            }),
        });
        assert.equal(badConsentCatRes.status, 400);
        assert.equal(badConsentCatRes.headers.get('set-cookie'), null);
        assert.equal((await badConsentCatRes.json()).errorCode, 'invalid_consent_categories');

        const badForgetAppRes = await fetch(`${baseUrl}/engagement/forget`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${desktopCookie}`,
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({ ApplicationID: 'not-a-uuid' }),
        });
        assert.equal(badForgetAppRes.status, 400);
        assert.equal((await badForgetAppRes.json()).errorCode, 'invalid_application_id');
        recordAssertion('consent-and-forget-boundary-validation-verified');

        // 2. Anonymous desktop visits (human + bot scanner) via /engagement/events (endpoint cache is warm -> 0 extra ResolveProvider calls)
        const resolvesBeforeWarmBeacons = providerResolveCalls;
        const baseNowMs = Date.now();
        const desktopFirstIso = new Date(baseNowMs - 4 * 60 * 60 * 1000).toISOString();
        const desktopSecondIso = new Date(baseNowMs - 3 * 60 * 60 * 1000).toISOString();
        const botHitIso = new Date(baseNowMs - 2 * 60 * 60 * 1000).toISOString();
        const mobileHitIso = new Date(baseNowMs - 1 * 60 * 60 * 1000).toISOString();
        const euHitIso = new Date(baseNowMs - 30 * 60 * 1000).toISOString();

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
                        PageURL: 'https://www.northstar.example/platform?email=elena.rostova@northstar.example&utm_source=google',
                        UTMSource: 'google',
                        UTMMedium: 'cpc',
                        UTMCampaign: 'enterprise-q4',
                        SessionID: 'sess-elena-desktop-1',
                        ClickID: 'gclid-elena-1',
                        Properties: { email: 'elena.rostova@northstar.example' },
                        OccurredAt: desktopFirstIso,
                    },
                    {
                        EventType: 'Page CTA',
                        Channel: 'Web',
                        PageURL: 'https://www.northstar.example/pricing?plan=enterprise',
                        UTMSource: 'google',
                        UTMCampaign: 'enterprise-q4',
                        SessionID: 'sess-elena-desktop-1',
                        OccurredAt: desktopSecondIso,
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
                OccurredAt: botHitIso,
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
                PageURL: 'https://www.northstar.example/demo?ref=mobile-email',
                UTMSource: 'newsletter',
                UTMCampaign: 'demo-followup',
                SessionID: 'sess-elena-mobile-1',
                ClickID: 'fbclid-elena-2',
                OccurredAt: mobileHitIso,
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
                OccurredAt: euHitIso,
            }),
        });
        assert.equal(euBlockedRes.status, 202);
        recordAssertion('beacon-buffered-cross-device-bot-and-eu-events');

        // 3. Flush buffer & verify raw cookie tokens NEVER enter WorkQueue payloads
        assert.equal(
            providerResolveCalls,
            resolvesBeforeWarmBeacons,
            'Warm-cache /engagement/events and /engagement/beacon requests must not eagerly resolve providers',
        );
        recordAssertion('beacon-lazy-provider-allocation-verified');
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

        // Verify visitors hashed via SHA-256 and unconsented EU (DE) visitor created NO Visitor row or events
        const desktopVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(desktopCookie, systemUser, provider);
        const mobileVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(mobileCookie, systemUser, provider);
        const euVisitorBeforeConsent = await CoreVisitorService.Instance.FindVisitorByRawKey(euCookie, systemUser, provider);
        assert.ok(desktopVisitor);
        assert.ok(mobileVisitor);
        assert.equal(euVisitorBeforeConsent, null, 'Unconsented DE visitor must not have a Visitor row created by beacon worker');
        assert.equal(desktopVisitor.VisitorKeyHash, HashVisitorKey(desktopCookie));
        assert.equal(mobileVisitor.VisitorKeyHash, HashVisitorKey(mobileCookie));

        // Explicit /consent endpoint creates the DE Visitor row; edge 'DE' takes precedence over body 'US'
        const euConsentRes = await fetch(`${baseUrl}/engagement/consent`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: allowedOrigin,
                cookie: `${VISITOR_COOKIE_NAME}=${euCookie}`,
                'cf-ipcountry': 'DE',
                [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
            },
            body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionCode: 'US' }),
        });
        assert.equal(euConsentRes.status, 200);
        const euConsentJson = await euConsentRes.json();
        assert.equal(euConsentJson.trackingAllowed, false);
        assert.equal(euConsentJson.enrichmentAllowed, false);
        const euVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(euCookie, systemUser, provider);
        assert.ok(euVisitor, '/consent endpoint must create DE visitor row when consent state is recorded');
        assert.equal(UUIDsEqual(euVisitor.JurisdictionID, VISITORS_ENGAGEMENT_WORLD.jurisdictions[1].ID), true);

        // 5. Conservative 3P Enrichment Isolation (stays strictly inside Visitor.EnrichmentProfile)
        const euEnrichBlocked = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: euVisitor.ID,
                EnrichmentProfile: {
                    Provider: 'AcmeEnrichment',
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
                EnrichmentProfile: VISITORS_ENGAGEMENT_WORLD.enrichmentProfiles.elenaIntentProfile,
            },
            systemUser,
            provider,
        );
        assert.equal(elenaEnrich.Success, true);
        assert.equal(elenaEnrich.Visitor.IdentityConfidence, 'Enrichment Inferred');
        assert.equal(elenaEnrich.Visitor.PrincipalEntityID, null);
        assert.equal(elenaEnrich.Visitor.PrincipalRecordID, null);
        assert.equal(elenaEnrich.Visitor.EnrichmentProfileObject.Provider, 'NorthstarIntent');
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
        const pgAttributionSql = BuildRetroactiveAttributionSQL({
            SchemaName: '__mj',
            Platform: 'postgresql',
            PrincipalEntityID: resolvedPrincipal.entityId,
            PrincipalRecordID: resolvedPrincipal.recordId,
        });
        assert.ok(pgAttributionSql.includes('LEFT JOIN "__mj"."Visitor" AS v ON v."ID" = e."VisitorID"'));
        assert.ok(pgAttributionSql.includes('e."IsMachineEvent" = FALSE'));
        assert.ok(pgAttributionSql.includes('COALESCE(v."IsErased", FALSE) = FALSE'));
        assert.ok(
            pgAttributionSql.includes(
                `LOWER(COALESCE(e."PrincipalRecordID", v."PrincipalRecordID")) = '${resolvedPrincipal.recordId.toLowerCase()}'`,
            ),
        );

        const attributedEvents = await EngagementEventService.Instance.QueryRetroactiveAttribution(
            {
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: resolvedPrincipal.recordId.toUpperCase() },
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
        assert.equal(forgetBody.eventsAnonymized, 4);

        const erasedDesktop = await CoreVisitorService.Instance.FindVisitorByID(desktopVisitor.ID, systemUser, provider);
        const erasedMobile = await CoreVisitorService.Instance.FindVisitorByID(mobileVisitor.ID, systemUser, provider);
        assert.equal(erasedDesktop.IsErased, true);
        assert.equal(erasedDesktop.EnrichmentProfile, null);
        assert.equal(erasedDesktop.PrincipalRecordID, null);
        assert.equal(erasedMobile.IsErased, true);
        assert.equal(erasedMobile.PrincipalRecordID, null);

        // Verify EngagementEvent PII columns were nulled and PageURL query strings stripped
        const verifyRv = RunView.FromMetadataProvider(provider);
        const anonymizedEventsRes = await verifyRv.RunView(
            {
                EntityName: 'MJ: Engagement Events',
                ExtraFilter: `VisitorID IN ('${EscapeSQLString(desktopVisitor.ID)}', '${EscapeSQLString(mobileVisitor.ID)}')`,
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(anonymizedEventsRes.Success, true);
        assert.equal(anonymizedEventsRes.Results.length, 4);
        for (const evRow of anonymizedEventsRes.Results) {
            assert.equal(evRow.PrincipalEntityID, null);
            assert.equal(evRow.PrincipalRecordID, null);
            assert.equal(evRow.Properties, null);
            assert.equal(evRow.SessionID, null);
            assert.equal(evRow.ClickID, null);
            assert.equal(String(evRow.PageURL ?? '').includes('?'), false);
            assert.equal(String(evRow.PageURL ?? '').includes('#'), false);
        }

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

        // 9. Post-erasure isolation (widget link, PromoteVerifiedIdentity, RecordSelfAssertedIdentity) & idempotent tombstone race
        const postForgetWidget = await CoreVisitorService.Instance.MergeWidgetVisitorIdentity(
            {
                RawVisitorKey: desktopCookie,
                ApplicationID: VISITORS_ENGAGEMENT_WORLD.widgetApplicationID,
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: resolvedPrincipal.recordId },
            },
            systemUser,
            provider,
        );
        assert.equal(postForgetWidget.StampedConversations, 0);
        assert.equal(postForgetWidget.CanonicalVisitorID, null);

        const postForgetPromote = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: desktopVisitor.ID,
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: resolvedPrincipal.recordId },
                ResolutionSource: 'Login',
            },
            systemUser,
            provider,
        );
        assert.equal(postForgetPromote.Success, false);
        assert.equal(postForgetPromote.Reason, 'visitor_erased');

        const postForgetSelfAsserted = await CoreVisitorService.Instance.RecordSelfAssertedIdentity(
            { VisitorID: desktopVisitor.ID, ResolutionSource: 'Form Submit' },
            systemUser,
            provider,
        );
        assert.equal(postForgetSelfAsserted, null);

        const duplicateTombstoneCookie = `dup-tombstone-${randomUUID()}`;
        const [dupForget1, dupForget2] = await Promise.all([
            fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: allowedOrigin,
                    cookie: `${VISITOR_COOKIE_NAME}=${duplicateTombstoneCookie}`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({}),
            }),
            fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: allowedOrigin,
                    cookie: `${VISITOR_COOKIE_NAME}=${duplicateTombstoneCookie}`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({}),
            }),
        ]);
        assert.equal(dupForget1.status, 200);
        assert.equal(dupForget2.status, 200);
        const tombstoneVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(
            duplicateTombstoneCookie,
            systemUser,
            provider,
            { BypassCache: true },
        );
        assert.ok(tombstoneVisitor);
        assert.equal(tombstoneVisitor.IsErased, true);
        recordAssertion('post-erasure-isolation-and-tombstone-idempotency-verified');

        // 10. Anonymous merge before PromoteVerifiedIdentity propagates canonical UUID PrincipalRecordID to merged children,
        //     and SanitizePageURL rejects protocol-relative credentials while stripping #fragment secrets.
        assert.equal(SanitizePageURL('/magic-link/redeem#access_token=SECRET'), '/magic-link/redeem');
        assert.equal(SanitizePageURL('//admin:hunter2@evil.example/path#secret'), null);

        const anonChild = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: `anon-child-${randomUUID()}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            systemUser,
            provider,
        );
        const anonRoot = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: `anon-root-${randomUUID()}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            systemUser,
            provider,
        );
        const anonMerge = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: anonChild.Visitor.ID, TargetVisitorID: anonRoot.Visitor.ID },
            systemUser,
            provider,
        );
        assert.equal(anonMerge.Success, true);

        const upperPrincipalId = randomUUID().toUpperCase();
        const promotedAnon = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: anonRoot.Visitor.ID,
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: upperPrincipalId },
                ResolutionSource: 'Login',
            },
            systemUser,
            provider,
        );
        assert.equal(promotedAnon.Success, true);
        const repromotedOppositeCase = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: anonRoot.Visitor.ID,
                Principal: { EntityID: resolvedPrincipal.entityId, RecordID: upperPrincipalId.toLowerCase() },
                ResolutionSource: 'Login',
            },
            systemUser,
            provider,
        );
        assert.equal(repromotedOppositeCase.Success, true);
        const stampedChild = await CoreVisitorService.Instance.FindVisitorByID(
            anonChild.Visitor.ID,
            systemUser,
            provider,
            { BypassCache: true },
        );
        assert.equal(stampedChild?.PrincipalRecordID, upperPrincipalId.toLowerCase());
        recordAssertion('cross-dialect-uuid-descendant-propagation-and-url-hardening-verified');
    });

    return {
        check: 'visitors-engagement-lifecycle',
        platform: provider.PlatformKey ?? 'memory',
        passed: true,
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
    const provider = new SQLServerDataProvider();
    await provider.Config(cfg);
    return {
        platform: 'sqlserver',
        provider,
        async close() {
            await pool.close();
        },
    };
}

async function ensureActiveJurisdiction(provider, systemUser, code, name, trackCleanup) {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView(
        {
            EntityName: 'MJ: Jurisdictions',
            ExtraFilter: `Code = '${EscapeSQLString(code)}' AND Status = 'Active'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (existing.Success && existing.Results?.length > 0) {
        return existing.Results[0];
    }
    const jur = await provider.GetEntityObject('MJ: Jurisdictions', systemUser);
    jur.NewRecord();
    jur.Code = code;
    jur.Name = name;
    jur.Type = 'Country';
    jur.Status = 'Active';
    assert.equal(await jur.Save(), true, `Failed seeding Jurisdiction ${code}: ${jur.LatestResult?.CompleteMessage}`);
    trackCleanup('MJ: Jurisdictions', jur.ID);
    return jur;
}

/**
 * Exercises the SQL-level OPENJSON (SQL Server) / jsonb_typeof (PostgreSQL) fail-closed
 * conditional UPDATE guard by mutating `Visitor.Configuration` directly in SQL between
 * `RecordEnrichment`'s initial read and its conditional `UPDATE`, asserting 0 rows updated
 * and `Success === false` with `Reason === 'enrichment_opt_out'`.
 */
export async function verifySqlLevelEnrichmentConsentRace(provider, visitorsEntity, visitorId, systemUser) {
    const isPgSql =
        provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
    const visitorsSchema = visitorsEntity.SchemaName ?? provider.ConfigData?.MJCoreSchemaName ?? '__mj';
    const visitorsTableRef = provider.QuoteSchemaAndView(
        visitorsSchema,
        visitorsEntity.BaseTable ?? 'Visitor',
    );
    const qCol = (col) => provider.QuoteIdentifier(col);
    const pIdx = (idx) => provider.BuildParameterPlaceholder(idx);
    let raceInjected = false;
    let observedUpdatedCount = -1;
    let observedConditionalSql = '';

    const sqlRaceProvider = new Proxy(provider, {
        get(target, prop) {
            if (prop === 'ExecuteSQL') {
                return async (query, params, options, user) => {
                    if (!raceInjected && typeof query === 'string' && query.includes('EnrichmentProfile')) {
                        raceInjected = true;
                        observedConditionalSql = query;
                        const mutateSql = `UPDATE ${visitorsTableRef} SET ${qCol('Configuration')} = ${pIdx(0)} WHERE ${qCol('ID')} = ${pIdx(1)}`;
                        await target.ExecuteSQL(
                            mutateSql,
                            [
                                JSON.stringify({ ConsentCategories: { enrichment: null } }),
                                visitorId,
                            ],
                            { isMutation: true },
                            systemUser,
                        );
                        const rows = await target.ExecuteSQL(query, params, options, user);
                        observedUpdatedCount = Number(rows?.[0]?.UpdatedCount ?? -1);
                        return rows;
                    }
                    return target.ExecuteSQL(query, params, options, user);
                };
            }
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });

    const sqlRaceEnrich = await CoreVisitorService.Instance.RecordEnrichment(
        {
            VisitorID: visitorId,
            EnrichmentProfile: {
                Provider: 'Clearbit',
                MatchedAt: '2026-12-12T15:12:00.000Z',
                CompanyName: 'Race Blocked Co',
            },
        },
        systemUser,
        sqlRaceProvider,
    );
    assert.equal(raceInjected, true, 'Expected SQL-level race proxy to intercept conditional enrichment UPDATE');
    assert.equal(
        observedUpdatedCount,
        0,
        'Conditional SQL UPDATE must match 0 rows when ConsentCategories.enrichment is non-boolean',
    );
    assert.equal(
        isPgSql
            ? observedConditionalSql.includes('jsonb_typeof')
            : observedConditionalSql.includes('OPENJSON'),
        true,
        'Conditional SQL UPDATE must enforce dialect-native JSON type checks (OPENJSON / jsonb_typeof)',
    );
    assert.equal(sqlRaceEnrich.Success, false);
    assert.equal(sqlRaceEnrich.Reason, 'enrichment_opt_out');
    const reloadedSqlRace = await CoreVisitorService.Instance.FindVisitorByID(
        visitorId,
        systemUser,
        provider,
        { BypassCache: true },
    );
    assert.equal(reloadedSqlRace?.EnrichmentProfile, null);
    return {
        raceInjected,
        observedUpdatedCount,
        observedConditionalSql,
        result: sqlRaceEnrich,
    };
}

/**
 * Live SQL Server / PostgreSQL dual-database integration check exercising the complete
 * anonymous visitor -> PublicEdgeGuard beacon -> engagement.ingest WorkQueue batch ->
 * bot filtering -> EU opt-in consent gating -> 3P enrichment isolation -> cross-device merge ->
 * retroactive attribution -> GDPR ForgetVisitor erasure lifecycle against real database tables.
 */
export async function runVisitorEngagementLifecycleDbCheck(providerOverride = null) {
    const conn = providerOverride
        ? { platform: providerOverride.PlatformKey ?? 'custom', provider: providerOverride, close: async () => {} }
        : await createRealPlatformProvider();
    const { provider, platform } = conn;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);
    const createdRecords = [];
    const createdVisitorIds = [];

    const trackCleanup = (entityName, id) => {
        if (id) createdRecords.push({ entityName, id });
    };

    try {
        SetProvider(provider);
        if (!providerOverride) {
            await UserCache.Instance.Refresh(provider);
        }

        const systemUser =
            UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
            UserCache.Instance?.Users?.find((u) => u.IsActive) ??
            provider.CurrentUser;
        assert.ok(systemUser, 'Active Owner/System User must exist for live DB integration check');
        assert.ok(systemUser.Email, 'Context user must have an Email for default MJ: Users resolution');

        const visitorsEntity = provider.EntityByName('MJ: Visitors');
        const usersEntity = provider.EntityByName('MJ: Users');
        assert.ok(visitorsEntity, 'MJ: Visitors entity metadata must be loaded');
        assert.ok(usersEntity, 'MJ: Users entity metadata must be loaded');

        const tag = randomUUID().slice(0, 8);
        const allowedOrigin = `https://visitors-${tag}.northstar.example`;
        const activeKey = `pk_live_it_vis_${tag}`;
        const pausedKey = `pk_live_it_vis_paused_${tag}`;

        const usJur = await ensureActiveJurisdiction(provider, systemUser, 'US', 'United States', trackCleanup);
        const deJur = await ensureActiveJurisdiction(provider, systemUser, 'DE', 'Germany', trackCleanup);
        assert.ok(usJur?.ID && deJur?.ID);

        // Seed throwaway Active and Paused MJ: Public Endpoints rows in the real database
        const activeEp = await provider.GetEntityObject('MJ: Public Endpoints', systemUser);
        activeEp.NewRecord();
        activeEp.PublicKey = activeKey;
        activeEp.Slug = `it-vis-active-${tag}`;
        activeEp.ResourceType = 'Page';
        activeEp.ResourceEntityID = visitorsEntity.ID;
        activeEp.ResourceRecordID = randomUUID();
        activeEp.Status = 'Active';
        activeEp.AllowAnyOrigin = false;
        activeEp.AllowedOrigins = JSON.stringify([allowedOrigin]);
        activeEp.AllowedFrameDomains = JSON.stringify([allowedOrigin]);
        activeEp.RequireTurnstile = false;
        activeEp.Configuration = JSON.stringify({
            MaxBodyBytes: 32768,
            RateLimit: { WindowMs: 60000, MaxRequests: 50 },
            Honeypot: { Enabled: true, FieldName: '_mj_hp' },
        });
        assert.equal(await activeEp.Save(), true, `Failed saving active PublicEndpoint: ${activeEp.LatestResult?.CompleteMessage}`);
        trackCleanup('MJ: Public Endpoints', activeEp.ID);

        const pausedEp = await provider.GetEntityObject('MJ: Public Endpoints', systemUser);
        pausedEp.NewRecord();
        pausedEp.PublicKey = pausedKey;
        pausedEp.Slug = `it-vis-paused-${tag}`;
        pausedEp.ResourceType = 'Page';
        pausedEp.ResourceEntityID = visitorsEntity.ID;
        pausedEp.ResourceRecordID = randomUUID();
        pausedEp.Status = 'Paused';
        pausedEp.AllowAnyOrigin = false;
        pausedEp.AllowedOrigins = JSON.stringify([allowedOrigin]);
        pausedEp.RequireTurnstile = false;
        assert.equal(await pausedEp.Save(), true, `Failed saving paused PublicEndpoint: ${pausedEp.LatestResult?.CompleteMessage}`);
        trackCleanup('MJ: Public Endpoints', pausedEp.ID);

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

        let dbProviderResolveCalls = 0;
        const rateLimiter = new InMemorySlidingWindowRateLimiter();
        const app = express();
        const mountPath = MountEngagementBeaconWithResolver(
            app,
            (subpath) => subpath,
            {
                ResolveProvider: () => {
                    dbProviderResolveCalls++;
                    return provider;
                },
                ResolveContextUser: async () => systemUser,
                RateLimiter: rateLimiter,
                SecureCookies: true,
                TrustProxyHeaders: true,
                TrustCloudflareHeaders: true,
            },
        );
        assert.equal(mountPath, '/engagement');
        recordAssertion('db-beacon-mounted-via-api-route');

        const desktopCookie = `mj_vid_db_desktop_${tag}`;
        const mobileCookie = `mj_vid_db_mobile_${tag}`;
        const euCookie = `mj_vid_db_eu_${tag}`;

        await withEphemeralServer(app, async (baseUrl) => {
            // 1. PublicEdgeGuard fail-closed boundary checks backed by live MJ: Public Endpoints rows
            const badOriginRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://untrusted.attacker.invalid',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            assert.equal(badOriginRes.status, 403);
            assert.equal(badOriginRes.headers.get('access-control-allow-origin'), null);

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
            recordAssertion('db-public-edge-guard-fail-closed');

            const dbBadJurRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: allowedOrigin,
                    cookie: `${VISITOR_COOKIE_NAME}=${desktopCookie}`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Denied', JurisdictionID: 'not-a-uuid' }),
            });
            assert.equal(dbBadJurRes.status, 400);
            assert.equal((await dbBadJurRes.json()).errorCode, 'invalid_jurisdiction_id');

            const dbBadCatRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: allowedOrigin,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: { analytics: 'false' },
                }),
            });
            assert.equal(dbBadCatRes.status, 400);
            assert.equal(dbBadCatRes.headers.get('set-cookie'), null);
            assert.equal((await dbBadCatRes.json()).errorCode, 'invalid_consent_categories');

            const dbBadAppRes = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: allowedOrigin,
                    cookie: `${VISITOR_COOKIE_NAME}=${desktopCookie}`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({ ApplicationID: 'not-a-uuid' }),
            });
            assert.equal(dbBadAppRes.status, 400);
            assert.equal((await dbBadAppRes.json()).errorCode, 'invalid_application_id');
            recordAssertion('db-consent-and-forget-boundary-validation');

            // 2. Desktop (2 human + 1 Barracuda link-scanner), Mobile (sendBeacon text/plain), EU DE (unconsented)
            const dbResolvesBeforeWarmBeacons = dbProviderResolveCalls;
            const dbNowMs = Date.now();
            const dbDesktopFirstIso = new Date(dbNowMs - 4 * 60 * 60 * 1000).toISOString();
            const dbDesktopSecondIso = new Date(dbNowMs - 3 * 60 * 60 * 1000).toISOString();
            const dbBotIso = new Date(dbNowMs - 2 * 60 * 60 * 1000).toISOString();
            const dbMobileIso = new Date(dbNowMs - 1 * 60 * 60 * 1000).toISOString();
            const dbEuIso = new Date(dbNowMs - 30 * 60 * 1000).toISOString();

            const desktopRes = await fetch(`${baseUrl}/engagement/events`, {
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
                            PageURL: `https://www.northstar.example/platform-${tag}?email=pii-${tag}@example.org`,
                            UTMSource: 'google',
                            UTMMedium: 'cpc',
                            UTMCampaign: `q4-${tag}`,
                            SessionID: `sess-db-${tag}`,
                            ClickID: `gclid-db-${tag}`,
                            Properties: { email: `pii-${tag}@example.org` },
                            OccurredAt: dbDesktopFirstIso,
                        },
                        {
                            EventType: 'Page CTA',
                            Channel: 'Web',
                            PageURL: `https://www.northstar.example/pricing-${tag}?plan=pro`,
                            UTMSource: 'google',
                            UTMCampaign: `q4-${tag}`,
                            SessionID: `sess-db-${tag}`,
                            OccurredAt: dbDesktopSecondIso,
                        },
                    ],
                }),
            });
            assert.equal(desktopRes.status, 202);

            const botRes = await fetch(`${baseUrl}/engagement/events`, {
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
                    PageURL: `https://www.northstar.example/pricing-${tag}`,
                    OccurredAt: dbBotIso,
                }),
            });
            assert.equal(botRes.status, 202);
            const botJson = await botRes.json();
            assert.equal(botJson.machineEvents, 1);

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
                    PageURL: `https://www.northstar.example/demo-${tag}?ref=mobile`,
                    UTMSource: 'newsletter',
                    UTMCampaign: `followup-${tag}`,
                    SessionID: `sess-mob-${tag}`,
                    ClickID: `fbclid-mob-${tag}`,
                    OccurredAt: dbMobileIso,
                }),
            });
            assert.equal(mobileRes.status, 202);

            const euRes = await fetch(`${baseUrl}/engagement/events`, {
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
                    PageURL: `https://www.northstar.example/de-${tag}`,
                    OccurredAt: dbEuIso,
                }),
            });
            assert.equal(euRes.status, 202);

            // 3. Flush buffer & prove raw cookies NEVER enter WorkQueue payloads
            assert.equal(
                dbProviderResolveCalls,
                dbResolvesBeforeWarmBeacons,
                'Warm-cache DB beacon /events and /beacon requests must not eagerly resolve providers',
            );
            recordAssertion('db-beacon-lazy-provider-allocation');
            await EngagementEventService.Instance.Flush();
            assert.ok(publishedBatches.length >= 1);
            const serialized = JSON.stringify(publishedBatches);
            assert.equal(serialized.includes(desktopCookie), false);
            assert.equal(serialized.includes(mobileCookie), false);
            assert.equal(serialized.includes(euCookie), false);
            recordAssertion('db-raw-cookies-absent-from-workqueue');

            // 4. Persist through EngagementIngestWorkHandler against live DB
            const handler = new EngagementIngestWorkHandler();
            handler.BindExecutionContext({ ContextUser: systemUser, Provider: provider });
            const workCtx = {
                MessageID: `it-db-msg-${tag}`,
                DeliveryID: `it-db-del-${tag}`,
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
                    workCtx,
                );
                assert.equal(outcome.Kind, 'Complete');
            }
            recordAssertion('db-workqueue-ingest-persisted');

            const desktopVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(desktopCookie, systemUser, provider);
            const mobileVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(mobileCookie, systemUser, provider);
            const euVisitorBeforeConsent = await CoreVisitorService.Instance.FindVisitorByRawKey(euCookie, systemUser, provider);
            assert.ok(desktopVisitor && mobileVisitor);
            assert.equal(euVisitorBeforeConsent, null, 'Unconsented DE visitor must not have a Visitor row created in DB');
            createdVisitorIds.push(desktopVisitor.ID, mobileVisitor.ID);
            assert.equal(desktopVisitor.VisitorKeyHash, HashVisitorKey(desktopCookie));
            assert.equal(mobileVisitor.VisitorKeyHash, HashVisitorKey(mobileCookie));

            // Explicit /consent endpoint creates the DE Visitor row; edge 'DE' takes precedence over body 'US'
            const euConsentRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: allowedOrigin,
                    cookie: `${VISITOR_COOKIE_NAME}=${euCookie}`,
                    'cf-ipcountry': 'DE',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionCode: 'US' }),
            });
            assert.equal(euConsentRes.status, 200);
            const euConsentJson = await euConsentRes.json();
            assert.equal(euConsentJson.trackingAllowed, false);
            assert.equal(euConsentJson.enrichmentAllowed, false);
            const euVisitor = await CoreVisitorService.Instance.FindVisitorByRawKey(euCookie, systemUser, provider);
            assert.ok(euVisitor, '/consent endpoint must create DE visitor row when consent state is recorded');
            createdVisitorIds.push(euVisitor.ID);
            assert.equal(UUIDsEqual(euVisitor.JurisdictionID, deJur.ID), true);

            // 5. EU consent gate + isolated 3P enrichment inside Visitor.EnrichmentProfile
            const euBlocked = await CoreVisitorService.Instance.RecordEnrichment(
                {
                    VisitorID: euVisitor.ID,
                    EnrichmentProfile: {
                        Provider: 'AcmeEnrichment',
                        MatchedAt: '2026-12-12T15:05:00.000Z',
                        Email: `eu-${tag}@example.org`,
                    },
                },
                systemUser,
                provider,
            );
            assert.equal(euBlocked.Success, false);
            assert.equal(euBlocked.Reason, 'opt_in_jurisdiction_requires_consent');

            const enriched = await CoreVisitorService.Instance.RecordEnrichment(
                {
                    VisitorID: desktopVisitor.ID,
                    EnrichmentProfile: VISITORS_ENGAGEMENT_WORLD.enrichmentProfiles.elenaIntentProfile,
                },
                systemUser,
                provider,
            );
            assert.equal(enriched.Success, true, enriched.Reason);
            assert.equal(enriched.Visitor.IdentityConfidence, 'Enrichment Inferred');
            assert.equal(enriched.Visitor.PrincipalEntityID, null);
            assert.equal(enriched.Visitor.PrincipalRecordID, null);
            assert.equal(enriched.Visitor.EnrichmentProfileObject?.Provider, 'NorthstarIntent');
            recordAssertion('db-enrichment-isolated-and-eu-gated');

            // 6. Default MJ: Users email resolution + cross-device merge inside real DB transaction
            const resolvedPrincipal = await WidgetResolveIdentityByEmail(systemUser.Email, systemUser, provider);
            assert.ok(resolvedPrincipal, 'Default MJ: Users email resolution must find active systemUser');
            assert.equal(UUIDsEqual(resolvedPrincipal.entityId, usersEntity.ID), true);
            assert.equal(UUIDsEqual(resolvedPrincipal.recordId, systemUser.ID), true);

            const syntheticPrincipal = {
                EntityID: usersEntity.ID,
                RecordID: `it-principal-${tag}`,
            };
            const merged = await CoreVisitorService.Instance.MergeVisitorIdentity(
                {
                    SourceVisitorID: mobileVisitor.ID,
                    TargetVisitorID: desktopVisitor.ID,
                    Principal: syntheticPrincipal,
                    IdentityConfidence: 'Verified',
                    ResolutionSource: 'Form Submit',
                },
                systemUser,
                provider,
            );
            assert.equal(merged.Success, true, merged.Reason);
            assert.equal(merged.CanonicalVisitor.IdentityConfidence, 'Verified');
            assert.equal(merged.CanonicalVisitor.FirstTouchAttributionObject?.UTMCampaign, `q4-${tag}`);
            assert.equal(merged.CanonicalVisitor.LastTouchAttributionObject?.UTMCampaign, `followup-${tag}`);
            recordAssertion('db-merge-and-default-user-resolution');

            // 7. Retroactive attribution against real DB rows (3 human events, bot excluded)
            const attributed = await EngagementEventService.Instance.QueryRetroactiveAttribution(
                {
                    Principal: syntheticPrincipal,
                    ExcludeMachineEvents: true,
                },
                systemUser,
                provider,
            );
            assert.equal(attributed.length, 3);
            assert.ok(attributed.every((e) => e.AttributedRetroactively === true));
            assert.ok(attributed.every((e) => e.IsMachineEvent === false));
            recordAssertion('db-retroactive-attribution-and-bot-filtering');

            // 8. Warm RunView cache on MJ: Visitors & MJ: Engagement Events, then run GDPR ForgetVisitor via HTTP /engagement/forget
            //    Also verify that a live sibling ProviderBase instance sees RunView dedup mutation version bumps via MJGlobal remote-invalidate fan-out.
            const siblingObserver =
                typeof provider.CreateIndependentInstance === 'function'
                    ? await provider.CreateIndependentInstance()
                    : null;
            const siblingVisitorsVersionBefore =
                siblingObserver && typeof siblingObserver.GetEntityMutationVersion === 'function'
                    ? siblingObserver.GetEntityMutationVersion('MJ: Visitors')
                    : null;
            const siblingEventsVersionBefore =
                siblingObserver && typeof siblingObserver.GetEntityMutationVersion === 'function'
                    ? siblingObserver.GetEntityMutationVersion('MJ: Engagement Events')
                    : null;
            try {
                const dbVerifyRv = RunView.FromMetadataProvider(provider);
                const preForgetEvents = await dbVerifyRv.RunView(
                    {
                        EntityName: 'MJ: Engagement Events',
                        ExtraFilter: `VisitorID IN ('${EscapeSQLString(desktopVisitor.ID)}', '${EscapeSQLString(mobileVisitor.ID)}')`,
                        ResultType: 'simple',
                    },
                    systemUser,
                );
                assert.equal(preForgetEvents.Success, true);
                assert.equal(preForgetEvents.Results.length, 4);

                const forgetRes = await fetch(`${baseUrl}/engagement/forget`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        origin: allowedOrigin,
                        cookie: `${VISITOR_COOKIE_NAME}=${mobileCookie}`,
                        [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                    },
                    body: JSON.stringify({}),
                });
                assert.equal(forgetRes.status, 200);
                assert.ok((forgetRes.headers.get('set-cookie') ?? '').includes('Max-Age=0'));
                const forgetJson = await forgetRes.json();
                assert.equal(forgetJson.visitorsErased, 2);
                assert.equal(forgetJson.eventsAnonymized, 4);

                if (siblingObserver && siblingVisitorsVersionBefore !== null && siblingEventsVersionBefore !== null) {
                    assert.ok(
                        siblingObserver.GetEntityMutationVersion('MJ: Visitors') > siblingVisitorsVersionBefore,
                        'Sibling ProviderBase must observe MJ: Visitors dedup invalidation after /engagement/forget',
                    );
                    assert.ok(
                        siblingObserver.GetEntityMutationVersion('MJ: Engagement Events') > siblingEventsVersionBefore,
                        'Sibling ProviderBase must observe MJ: Engagement Events dedup invalidation after /engagement/forget',
                    );
                }

                const erasedDesktop = await CoreVisitorService.Instance.FindVisitorByID(desktopVisitor.ID, systemUser, provider);
                const erasedMobile = await CoreVisitorService.Instance.FindVisitorByID(mobileVisitor.ID, systemUser, provider);
                assert.equal(erasedDesktop.IsErased, true);
                assert.equal(erasedDesktop.EnrichmentProfile, null);
                assert.equal(erasedDesktop.PrincipalRecordID, null);
                assert.equal(erasedMobile.IsErased, true);
                assert.equal(erasedMobile.PrincipalRecordID, null);

                const dbAnonEvents = await dbVerifyRv.RunView(
                    {
                        EntityName: 'MJ: Engagement Events',
                        ExtraFilter: `VisitorID IN ('${EscapeSQLString(desktopVisitor.ID)}', '${EscapeSQLString(mobileVisitor.ID)}')`,
                        ResultType: 'simple',
                    },
                    systemUser,
                );
                assert.equal(dbAnonEvents.Success, true);
                assert.equal(dbAnonEvents.Results.length, 4);
                for (const evRow of dbAnonEvents.Results) {
                    assert.equal(evRow.PrincipalEntityID, null);
                    assert.equal(evRow.PrincipalRecordID, null);
                    assert.equal(evRow.Properties, null);
                    assert.equal(evRow.SessionID, null);
                    assert.equal(evRow.ClickID, null);
                    assert.equal(String(evRow.PageURL ?? '').includes('?'), false);
                    assert.equal(String(evRow.PageURL ?? '').includes('#'), false);
                }
            } finally {
                if (siblingObserver) {
                    if (typeof siblingObserver.ReleaseIndependentInstance === 'function') {
                        await siblingObserver.ReleaseIndependentInstance();
                    }
                    if (typeof siblingObserver.DetachInvalidationListeners === 'function') {
                        siblingObserver.DetachInvalidationListeners();
                    }
                }
            }

            // 9. Shared-provider transaction isolation: a concurrent ForgetVisitor outside an overlapping outer transaction
            //    must commit on its own CreateIndependentInstance() and survive the outer transaction's rollback.
            const txIsoCookie = `db-tx-iso-${tag}`;
            const txIsoCreated = await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: txIsoCookie, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                systemUser,
                provider,
            );
            createdVisitorIds.push(txIsoCreated.Visitor.ID);
            const runOutsideOuterTx = AsyncLocalStorage.snapshot();
            const outerTx = await provider.BeginEntityTransaction();
            try {
                const isolatedForget = await runOutsideOuterTx(() =>
                    CoreVisitorService.Instance.ForgetVisitor(
                        { VisitorID: txIsoCreated.Visitor.ID },
                        systemUser,
                        provider,
                    ),
                );
                assert.equal(isolatedForget.Success, true);
                assert.equal(isolatedForget.VisitorsErased, 1);
            } finally {
                await outerTx.Rollback();
            }
            const afterOuterRollback = await CoreVisitorService.Instance.FindVisitorByID(
                txIsoCreated.Visitor.ID,
                systemUser,
                provider,
                { BypassCache: true },
            );
            assert.equal(afterOuterRollback?.IsErased, true);
            recordAssertion('db-shared-provider-tx-isolation');

            const postForgetAttributed = await EngagementEventService.Instance.QueryRetroactiveAttribution(
                {
                    Principal: syntheticPrincipal,
                    ExcludeMachineEvents: true,
                },
                systemUser,
                provider,
            );
            assert.equal(postForgetAttributed.length, 0);

            const postForgetPromote = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
                {
                    VisitorID: desktopVisitor.ID,
                    Principal: syntheticPrincipal,
                    ResolutionSource: 'Login',
                },
                systemUser,
                provider,
            );
            assert.equal(postForgetPromote.Success, false);
            assert.equal(postForgetPromote.Reason, 'visitor_erased');

            const postForgetSelf = await CoreVisitorService.Instance.RecordSelfAssertedIdentity(
                { VisitorID: desktopVisitor.ID, ResolutionSource: 'Form Submit' },
                systemUser,
                provider,
            );
            assert.equal(postForgetSelf, null);

            const dupTombstoneCookie = `db-dup-tombstone-${tag}`;
            const [dupForget1, dupForget2] = await Promise.all([
                fetch(`${baseUrl}/engagement/forget`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        origin: allowedOrigin,
                        cookie: `${VISITOR_COOKIE_NAME}=${dupTombstoneCookie}`,
                        [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                    },
                    body: JSON.stringify({}),
                }),
                fetch(`${baseUrl}/engagement/forget`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        origin: allowedOrigin,
                        cookie: `${VISITOR_COOKIE_NAME}=${dupTombstoneCookie}`,
                        [PUBLIC_ENDPOINT_KEY_HEADER]: activeKey,
                    },
                    body: JSON.stringify({}),
                }),
            ]);
            assert.equal(dupForget1.status, 200);
            assert.equal(dupForget2.status, 200);
            const dupTombstoneRow = await CoreVisitorService.Instance.FindVisitorByRawKey(
                dupTombstoneCookie,
                systemUser,
                provider,
                { BypassCache: true },
            );
            assert.ok(dupTombstoneRow);
            assert.equal(dupTombstoneRow.IsErased, true);
            createdVisitorIds.push(dupTombstoneRow.ID);
            recordAssertion('db-gdpr-forget-visitor-erasure');

            // 10. Real-DB cross-dialect UUID PrincipalRecordID parity, anonymous merge-before-promote descendant
            //     propagation, and fail-closed SQL ConsentCategories predicate enforcement (OPENJSON / jsonb_typeof).
            const dbChild = await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: `db-child-adv-${tag}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                systemUser,
                provider,
            );
            const dbRoot = await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: `db-root-adv-${tag}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                systemUser,
                provider,
            );
            createdVisitorIds.push(dbChild.Visitor.ID, dbRoot.Visitor.ID);

            const dbAnonMerge = await CoreVisitorService.Instance.MergeVisitorIdentity(
                { SourceVisitorID: dbChild.Visitor.ID, TargetVisitorID: dbRoot.Visitor.ID },
                systemUser,
                provider,
            );
            assert.equal(dbAnonMerge.Success, true, dbAnonMerge.Reason);

            const dbUpperPrincipalUuid = randomUUID().toUpperCase();
            const dbLowerPrincipalUuid = dbUpperPrincipalUuid.toLowerCase();
            const dbPromote = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
                {
                    VisitorID: dbRoot.Visitor.ID,
                    Principal: { EntityID: usersEntity.ID, RecordID: dbUpperPrincipalUuid },
                    ResolutionSource: 'Login',
                },
                systemUser,
                provider,
            );
            assert.equal(dbPromote.Success, true, dbPromote.Reason);
            const dbRepromote = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
                {
                    VisitorID: dbRoot.Visitor.ID,
                    Principal: { EntityID: usersEntity.ID, RecordID: dbLowerPrincipalUuid },
                    ResolutionSource: 'Login',
                },
                systemUser,
                provider,
            );
            assert.equal(dbRepromote.Success, true, dbRepromote.Reason);
            const dbChildAfterPromote = await CoreVisitorService.Instance.FindVisitorByID(
                dbChild.Visitor.ID,
                systemUser,
                provider,
                { BypassCache: true },
            );
            assert.equal(dbChildAfterPromote?.PrincipalRecordID, dbLowerPrincipalUuid);

            // Exercise non-NULL Configuration conditional SQL predicates on real SQL Server (OPENJSON) & PostgreSQL (jsonb_typeof)
            const dbAllowedConsent = await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: `db-allowed-cc-${tag}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                systemUser,
                provider,
            );
            createdVisitorIds.push(dbAllowedConsent.Visitor.ID);
            dbAllowedConsent.Visitor.Configuration = JSON.stringify({
                ConsentCategories: { enrichment: true, analytics: true },
            });
            assert.equal(await dbAllowedConsent.Visitor.Save(), true);
            const allowedEnrich = await CoreVisitorService.Instance.RecordEnrichment(
                {
                    VisitorID: dbAllowedConsent.Visitor.ID,
                    EnrichmentProfile: {
                        Provider: 'Clearbit',
                        MatchedAt: '2026-12-12T15:10:00.000Z',
                        CompanyName: 'Allowed Co',
                    },
                },
                systemUser,
                provider,
            );
            assert.equal(allowedEnrich.Success, true, allowedEnrich.Reason);

            // Fail-closed ConsentCategories check (application-layer evaluation)
            const dbMalformedConsent = await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: `db-malformed-cc-${tag}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                systemUser,
                provider,
            );
            createdVisitorIds.push(dbMalformedConsent.Visitor.ID);
            dbMalformedConsent.Visitor.Configuration = JSON.stringify({
                ConsentCategories: { enrichment: null },
            });
            assert.equal(await dbMalformedConsent.Visitor.Save(), true);
            const malformedEnrich = await CoreVisitorService.Instance.RecordEnrichment(
                {
                    VisitorID: dbMalformedConsent.Visitor.ID,
                    EnrichmentProfile: {
                        Provider: 'Clearbit',
                        MatchedAt: '2026-12-12T15:11:00.000Z',
                        CompanyName: 'Must Not Persist',
                    },
                },
                systemUser,
                provider,
            );
            assert.equal(malformedEnrich.Success, false);
            assert.equal(malformedEnrich.Reason, 'category_denied');
            const reloadedMalformed = await CoreVisitorService.Instance.FindVisitorByID(
                dbMalformedConsent.Visitor.ID,
                systemUser,
                provider,
                { BypassCache: true },
            );
            assert.equal(reloadedMalformed?.EnrichmentProfile, null);

            // SQL-level OPENJSON (SQL Server) / jsonb_typeof (PostgreSQL) fail-closed rejection when Configuration
            // is mutated directly in SQL between the initial read and the conditional UPDATE.
            if (
                typeof provider.ExecuteSQL === 'function' &&
                typeof provider.QuoteSchemaAndView === 'function' &&
                typeof provider.QuoteIdentifier === 'function' &&
                typeof provider.BuildParameterPlaceholder === 'function'
            ) {
                const dbSqlRaceConsent = await CoreVisitorService.Instance.GetOrCreateVisitor(
                    { RawVisitorKey: `db-sql-race-cc-${tag}`, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                    systemUser,
                    provider,
                );
                createdVisitorIds.push(dbSqlRaceConsent.Visitor.ID);
                dbSqlRaceConsent.Visitor.Configuration = JSON.stringify({
                    ConsentCategories: { enrichment: true, analytics: true },
                });
                assert.equal(await dbSqlRaceConsent.Visitor.Save(), true);
                await verifySqlLevelEnrichmentConsentRace(
                    provider,
                    visitorsEntity,
                    dbSqlRaceConsent.Visitor.ID,
                    systemUser,
                );
            }
            recordAssertion('db-uuid-parity-descendant-propagation-and-fail-closed-sql-consent');
        });

        return {
            check: 'visitors-engagement-lifecycle',
            platform,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        try {
            const cleanupUser =
                UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
                UserCache.Instance?.Users?.find((u) => u.IsActive) ??
                provider.CurrentUser;
            const rv = RunView.FromMetadataProvider(provider);

            if (createdVisitorIds.length > 0) {
                const inList = createdVisitorIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                const eventsRes = await rv.RunView(
                    {
                        EntityName: 'MJ: Engagement Events',
                        ExtraFilter: `VisitorID IN (${inList})`,
                        ResultType: 'entity_object',
                    },
                    cleanupUser,
                );
                if (eventsRes.Success && eventsRes.Results) {
                    for (const ev of eventsRes.Results) {
                        await ev.Delete();
                    }
                }

                // Clear self-FK MergedIntoVisitorID before deleting Visitor rows
                for (const vid of createdVisitorIds) {
                    const v = await provider.GetEntityObject('MJ: Visitors', cleanupUser);
                    if (await v.Load(vid) && v.MergedIntoVisitorID) {
                        v.MergedIntoVisitorID = null;
                        await v.Save();
                    }
                }
                for (const vid of createdVisitorIds) {
                    const v = await provider.GetEntityObject('MJ: Visitors', cleanupUser);
                    if (await v.Load(vid)) {
                        await v.Delete();
                    }
                }
            }

            for (let i = createdRecords.length - 1; i >= 0; i--) {
                const rec = createdRecords[i];
                const ent = await provider.GetEntityObject(rec.entityName, cleanupUser);
                if (await ent.Load(rec.id)) {
                    await ent.Delete();
                }
            }
        } catch {
            // best-effort test cleanup
        }
        await conn.close();
    }
}
