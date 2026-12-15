/**
 * Regression & unit tests for pluggable CommsWebhookRouter mounted strictly via ApiRoute() (REQ-2.2.1 Bug 4).
 */
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';

const mockConfig = vi.hoisted(() => ({
    configInfo: {
        graphqlRootPath: '/',
        apiBasePath: '/',
        publicUrl: '',
        baseUrl: 'http://localhost',
        graphqlPort: 4000,
    } as Record<string, unknown>,
}));
vi.mock('../../config.js', () => mockConfig);

import {
    CommsWebhookRouter,
    CreateCommsWebhookRouter,
    MountCommsWebhookRouter,
    type CommsWebhookProviderAdapter,
} from '../../comms/CommsWebhookRouter.js';
import type { CommsActivityWorkPayload } from '../../rest/CommsWebhookHandler.js';

async function withMountedApp(
    mountFn: (app: express.Application) => void,
    fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
    const app = express();
    mountFn(app);
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        server.close();
    }
}

describe('CommsWebhookRouter (/comms/webhooks/:provider via ApiRoute)', () => {
    let publicKeyPem: string;
    let privateKeyPem: string;
    let published: CommsActivityWorkPayload[];

    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/';
        published = [];
        const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
        privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    });

    function signSendGridBody(rawBody: string, tsSec: number): { signature: string; timestamp: string } {
        const timestamp = String(tsSec);
        const signer = crypto.createSign('SHA256');
        signer.update(timestamp);
        signer.update(rawBody);
        signer.end();
        return { signature: signer.sign(privateKeyPem, 'base64'), timestamp };
    }

    it('mounts strictly via ApiRoute() and respects MJAPI_BASE_PATH=/api', async () => {
        mockConfig.configInfo.apiBasePath = '/api';
        const nowSec = 1_700_000_000;
        const rawBody = JSON.stringify([{ event: 'delivered', email: 'a@example.test', sg_event_id: 'sg-1' }]);
        const { signature, timestamp } = signSendGridBody(rawBody, nowSec);

        await withMountedApp(
            (app) => {
                MountCommsWebhookRouter(app, {
                    ResolveWebhookKey: async () => publicKeyPem,
                    PublishActivity: async (payload) => { published.push(payload); },
                    NowSeconds: () => nowSec,
                });
            },
            async (baseUrl) => {
                const wrongRoot = await fetch(`${baseUrl}/comms/webhooks/sendgrid`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-twilio-email-event-webhook-signature': signature,
                        'x-twilio-email-event-webhook-timestamp': timestamp,
                    },
                    body: rawBody,
                });
                expect(wrongRoot.status).toBe(404);

                const prefixed = await fetch(`${baseUrl}/api/comms/webhooks/sendgrid`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-twilio-email-event-webhook-signature': signature,
                        'x-twilio-email-event-webhook-timestamp': timestamp,
                    },
                    body: rawBody,
                });
                expect(prefixed.status).toBe(202);
                expect(published).toHaveLength(1);
                expect(published[0].Source).toBe('sendgrid-webhook');
            },
        );
    });

    it('dispatches custom pluggable provider adapters at POST /comms/webhooks/:provider/:credentialId', async () => {
        const customAdapter: CommsWebhookProviderAdapter = {
            ProviderKey: 'postmark',
            HandleWebhook: async (ctx) => {
                if (ctx.Headers['x-postmark-token'] !== 'valid-secret') {
                    return { Status: 401, Body: { error: 'Invalid Postmark token' } };
                }
                await ctx.PublishActivity({
                    Source: 'provider-webhook',
                    ProviderKey: 'postmark',
                    OccurredAt: new Date(ctx.NowSeconds() * 1000).toISOString(),
                    ...(ctx.CredentialID ? { CredentialID: ctx.CredentialID } : {}),
                    RawBody: ctx.RawBody.toString('utf8'),
                    SignatureVerifiedAtIngress: true,
                    Headers: ctx.Headers,
                });
                return { Status: 202, Body: { accepted: true, provider: 'postmark' } };
            },
        };

        await withMountedApp(
            (app) => {
                const router = new CommsWebhookRouter({
                    PublishActivity: async (payload) => { published.push(payload); },
                    Providers: [customAdapter],
                });
                router.Mount(app);
            },
            async (baseUrl) => {
                const unauthorized = await fetch(`${baseUrl}/comms/webhooks/postmark/cred-pm-1`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ RecordType: 'Bounce', Email: 'bounced@example.test' }),
                });
                expect(unauthorized.status).toBe(401);

                const ok = await fetch(`${baseUrl}/comms/webhooks/postmark/cred-pm-1`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-postmark-token': 'valid-secret',
                    },
                    body: JSON.stringify({ RecordType: 'Bounce', Email: 'bounced@example.test' }),
                });
                expect(ok.status).toBe(202);
                expect(published).toHaveLength(1);
                expect(published[0]).toMatchObject({
                    Source: 'provider-webhook',
                    ProviderKey: 'postmark',
                    CredentialID: 'cred-pm-1',
                    SignatureVerifiedAtIngress: true,
                });
            },
        );
    });

    it('returns 404 for unknown providers and 400 for invalid provider keys', async () => {
        await withMountedApp(
            (app) => {
                app.use('/comms/webhooks', CreateCommsWebhookRouter({
                    PublishActivity: async (payload) => { published.push(payload); },
                    ResolveDynamicProvider: async () => null,
                }));
            },
            async (baseUrl) => {
                const unknown = await fetch(`${baseUrl}/comms/webhooks/nonexistent-provider`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify([]),
                });
                expect(unknown.status).toBe(404);

                const badSlug = await fetch(`${baseUrl}/comms/webhooks/bad!provider`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify([]),
                });
                expect(badSlug.status).toBe(400);
            },
        );
    });

    it('enforces fail-closed SignatureValid and supports handshake + activity publishing for dynamic BaseCommunicationProvider webhooks', async () => {
        const fakeProvider = {
            ParseNotification: async (req: { RawBody: string; Headers: Record<string, string> }) => {
                if (req.Headers['x-handshake'] === 'true') {
                    return {
                        Success: true,
                        SignatureValid: true,
                        Handshake: {
                            ResponseStatus: 200,
                            ResponseBody: 'challenge-ok',
                            ResponseContentType: 'text/plain',
                        },
                    };
                }
                if (req.Headers['x-sig'] !== 'valid-hmac') {
                    return {
                        Success: true,
                        SignatureValid: false,
                        ErrorMessage: 'Invalid HMAC signature',
                    };
                }
                return {
                    Success: true,
                    SignatureValid: true,
                    Notifications: [
                        {
                            Kind: 'activity' as const,
                            ActivityEvents: [
                                {
                                    CommunicationProviderID: '',
                                    NormalizedAddress: 'user@example.test',
                                    EventType: 'Unsubscribed' as const,
                                    OccurredAt: new Date('2026-12-01T00:00:00Z'),
                                    IsMachineEvent: false,
                                },
                            ],
                        },
                    ],
                };
            },
        };

        await withMountedApp(
            (app) => {
                MountCommsWebhookRouter(app, {
                    PublishActivity: async (payload) => { published.push(payload); },
                    ResolveDynamicProvider: async (key) =>
                        key === 'twilio'
                            ? {
                                  CommunicationProviderID: 'prov-twilio-1',
                                  ProviderInstance: fakeProvider as never,
                              }
                            : null,
                });
            },
            async (baseUrl) => {
                const handshake = await fetch(`${baseUrl}/comms/webhooks/twilio`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-handshake': 'true' },
                    body: JSON.stringify({ challenge: 'abc' }),
                });
                expect(handshake.status).toBe(200);
                expect(await handshake.text()).toBe('challenge-ok');

                const badSig = await fetch(`${baseUrl}/comms/webhooks/twilio`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-sig': 'tampered' },
                    body: JSON.stringify({ event: 'unsub' }),
                });
                expect(badSig.status).toBe(401);
                expect(published).toHaveLength(0);

                const valid = await fetch(`${baseUrl}/comms/webhooks/twilio/cred-tw-1`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-sig': 'valid-hmac' },
                    body: JSON.stringify({ event: 'unsub' }),
                });
                expect(valid.status).toBe(202);
                expect(published).toHaveLength(1);
                expect(published[0]).toMatchObject({
                    Source: 'provider-webhook',
                    ProviderKey: 'twilio',
                    CredentialID: 'cred-tw-1',
                    SignatureVerifiedAtIngress: true,
                });
                const events = JSON.parse(String(published[0].RawBody)) as Array<{ CommunicationProviderID: string; EventType: string }>;
                expect(events[0].CommunicationProviderID).toBe('prov-twilio-1');
                expect(events[0].EventType).toBe('Unsubscribed');
            },
        );
    });

    it('fails closed with 401 when dynamic ParseNotification throws and returns 500 when a custom adapter throws', async () => {
        const throwingAdapter: CommsWebhookProviderAdapter = {
            ProviderKey: 'broken-adapter',
            HandleWebhook: async () => {
                throw new Error('Unexpected adapter failure');
            },
        };
        const throwingProvider = {
            ParseNotification: async () => {
                throw new Error('Malformed signature payload');
            },
        };

        await withMountedApp(
            (app) => {
                MountCommsWebhookRouter(app, {
                    PublishActivity: async (payload) => { published.push(payload); },
                    Providers: [throwingAdapter],
                    ResolveDynamicProvider: async (key) =>
                        key === 'throwing-provider'
                            ? {
                                  CommunicationProviderID: 'prov-throw-1',
                                  ProviderInstance: throwingProvider as never,
                              }
                            : null,
                });
            },
            async (baseUrl) => {
                const parseErrRes = await fetch(`${baseUrl}/comms/webhooks/throwing-provider`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ event: 'bounce' }),
                });
                expect(parseErrRes.status).toBe(401);
                expect(published).toHaveLength(0);

                const adapterErrRes = await fetch(`${baseUrl}/comms/webhooks/broken-adapter`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ event: 'bounce' }),
                });
                expect(adapterErrRes.status).toBe(500);
                expect(published).toHaveLength(0);
            },
        );
    });

    describe('dynamic provider credential binding and ID-based lookup', () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('rejects a credentialId belonging to another provider before CredentialEngine.GetCredential is called and resolves matching credentials strictly by ID', async () => {
            const TWILIO_PROV_ID = '11111111-1111-4111-8111-111111111111';
            const OPENAI_CRED_ID = '22222222-2222-4222-8222-222222222222';
            const TWILIO_CRED_ID = '33333333-3333-4333-8333-333333333333';
            const MISSING_CRED_ID = '44444444-4444-4444-8444-444444444444';
            const systemUser = { ID: 'sys-1', Name: 'System', Email: 'sys@example.test', UserRoles: [] };

            const parseSpy = vi.fn(async (_req: unknown, creds?: { authToken?: string; disableEnvironmentFallback?: boolean }) => ({
                Success: true,
                SignatureValid: creds?.authToken === 'twilio-secret-token' && creds?.disableEnvironmentFallback === true,
                Notifications: [
                    {
                        Kind: 'activity' as const,
                        ActivityEvents: [
                            {
                                CommunicationProviderID: '',
                                NormalizedAddress: 'sms@example.test',
                                EventType: 'Delivered' as const,
                                OccurredAt: new Date('2026-12-01T00:00:00Z'),
                                IsMachineEvent: false,
                            },
                        ],
                    },
                ],
            }));

            vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([
                { ID: TWILIO_PROV_ID, Name: 'Twilio', DefaultCredentialID: null },
            ] as never);
            vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({
                ParseNotification: parseSpy,
            } as never);
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser as never);
            vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(CredentialEngine.Instance, 'GetCredentialById').mockImplementation((id: string) => {
                if (id === OPENAI_CRED_ID) {
                    return {
                        ID: OPENAI_CRED_ID,
                        Name: 'Production OpenAI',
                        CredentialTypeID: 'ct-openai',
                        CredentialType: 'OpenAI API Key',
                    } as never;
                }
                if (id === TWILIO_CRED_ID) {
                    return {
                        ID: TWILIO_CRED_ID,
                        Name: 'Renamed Account Secret',
                        CredentialTypeID: 'ct-twilio',
                        CredentialType: 'Twilio API',
                    } as never;
                }
                return undefined;
            });
            const getCredentialSpy = vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockResolvedValue({
                values: { authToken: 'twilio-secret-token' },
            } as never);

            await withMountedApp(
                (app) => {
                    MountCommsWebhookRouter(app, {
                        PublishActivity: async (payload) => { published.push(payload); },
                    });
                },
                async (baseUrl) => {
                    // Credential belonging to another provider (OpenAI) MUST be rejected before GetCredential is called
                    const crossProvider = await fetch(`${baseUrl}/comms/webhooks/twilio/${OPENAI_CRED_ID}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ event: 'delivered' }),
                    });
                    expect(crossProvider.status).toBe(401);
                    expect(getCredentialSpy).not.toHaveBeenCalled();
                    expect(parseSpy).not.toHaveBeenCalled();

                    // Unknown credential ID returns 404 before GetCredential is called
                    const unknownCred = await fetch(`${baseUrl}/comms/webhooks/twilio/${MISSING_CRED_ID}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ event: 'delivered' }),
                    });
                    expect(unknownCred.status).toBe(404);
                    expect(getCredentialSpy).not.toHaveBeenCalled();

                    // Matching Twilio credential resolves strictly by credentialId (not by Name) and succeeds
                    const validCred = await fetch(`${baseUrl}/comms/webhooks/twilio/${TWILIO_CRED_ID}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ event: 'delivered' }),
                    });
                    expect(validCred.status).toBe(202);
                    expect(getCredentialSpy).toHaveBeenCalledTimes(1);
                    expect(getCredentialSpy).toHaveBeenCalledWith('', {
                        credentialId: TWILIO_CRED_ID,
                        contextUser: systemUser,
                        subsystem: 'CommsWebhook',
                    });
                    expect(published).toHaveLength(1);
                },
            );
        });
    });

    it('falls back to req.rawBody Buffer when an upstream JSON body parser already parsed req.body', async () => {
        const nowSec = 1_700_000_000;
        const rawBody = JSON.stringify([{ event: 'delivered', email: 'rawbody@example.test', sg_event_id: 'sg-raw-1' }]);
        const { signature, timestamp } = signSendGridBody(rawBody, nowSec);

        await withMountedApp(
            (app) => {
                // Simulate a host app that mounts express.json() globally with a verify hook storing req.rawBody
                app.use(
                    express.json({
                        verify: (req, _res, buf) => {
                            (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
                        },
                    }),
                );
                MountCommsWebhookRouter(app, {
                    ResolveWebhookKey: async () => publicKeyPem,
                    PublishActivity: async (payload) => { published.push(payload); },
                    NowSeconds: () => nowSec,
                });
            },
            async (baseUrl) => {
                const res = await fetch(`${baseUrl}/comms/webhooks/sendgrid`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-twilio-email-event-webhook-signature': signature,
                        'x-twilio-email-event-webhook-timestamp': timestamp,
                    },
                    body: rawBody,
                });
                expect(res.status).toBe(202);
                expect(published).toHaveLength(1);
                expect(published[0].Source).toBe('sendgrid-webhook');
            },
        );
    });

    describe('CommsWebhookRouter handshake security & nosniff', () => {
        it('rejects forged dynamic webhook handshakes when SignatureValid is false and enforces X-Content-Type-Options: nosniff without reflecting HTML', async () => {
            await withMountedApp(
                (app) => {
                    app.use(
                        '/comms/webhooks',
                        CreateCommsWebhookRouter({
                            PublishActivity: async () => undefined,
                            ResolveDynamicProvider: async (key) =>
                                key === 'signed-vendor'
                                    ? {
                                          CommunicationProviderID: 'prov-1',
                                          ProviderInstance: {
                                              ParseNotification: async () => ({
                                                  Success: true,
                                                  SignatureValid: false,
                                                  ErrorMessage: 'Invalid signature on handshake challenge',
                                                  Handshake: {
                                                      ResponseStatus: 200,
                                                      ResponseBody: '<script>alert(1)</script>',
                                                      ResponseContentType: 'text/html',
                                                  },
                                                  Notifications: [],
                                                  SuggestedResponseStatus: 200,
                                              }),
                                          } as never,
                                      }
                                    : null,
                        }),
                    );
                },
                async (baseUrl) => {
                    const res = await fetch(`${baseUrl}/comms/webhooks/signed-vendor`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ challenge: 'forged' }),
                    });
                    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
                    expect(res.status).toBe(401);
                    expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
                },
            );
        });

        it('rejects failed parses with Handshake, gates pre-auth handshakes on RequiresEndpointValidation + empty Notifications, bounds ResponseBody, forces text/plain without HTML, and strips prototype keys', async () => {
            let capturedHeaders: Record<string, string> | undefined;
            let capturedQuery: Record<string, string> | undefined;

            await withMountedApp(
                (app) => {
                    app.use(
                        '/comms/webhooks',
                        CreateCommsWebhookRouter({
                            PublishActivity: async () => undefined,
                            ResolveDynamicProvider: async (key) => {
                                if (key === 'failed-parse') {
                                    return {
                                        CommunicationProviderID: 'prov-fail',
                                        ProviderInstance: {
                                            GetSubscriptionCapabilities: () => ({ RequiresEndpointValidation: true }),
                                            ParseNotification: async () => ({
                                                Success: false,
                                                SignatureValid: true,
                                                ErrorMessage: 'Malformed payload',
                                                Handshake: {
                                                    ResponseStatus: 200,
                                                    ResponseBody: 'should-not-echo',
                                                    ResponseContentType: 'text/plain',
                                                },
                                                Notifications: [],
                                                SuggestedResponseStatus: 400,
                                            }),
                                        } as never,
                                    };
                                }
                                if (key === 'no-preauth-cap') {
                                    return {
                                        CommunicationProviderID: 'prov-nocap',
                                        ProviderInstance: {
                                            GetSubscriptionCapabilities: () => ({ RequiresEndpointValidation: false }),
                                            ParseNotification: async () => ({
                                                Success: true,
                                                SignatureValid: undefined,
                                                Handshake: {
                                                    ResponseStatus: 200,
                                                    ResponseBody: 'unauth-challenge',
                                                    ResponseContentType: 'text/plain',
                                                },
                                                Notifications: [],
                                                SuggestedResponseStatus: 200,
                                            }),
                                        } as never,
                                    };
                                }
                                if (key === 'graph-preauth') {
                                    return {
                                        CommunicationProviderID: 'prov-graph',
                                        ProviderInstance: {
                                            GetSubscriptionCapabilities: () => ({ RequiresEndpointValidation: true }),
                                            ParseNotification: async (input: {
                                                Headers: Record<string, string>;
                                                QueryParams: Record<string, string>;
                                            }) => {
                                                capturedHeaders = input.Headers;
                                                capturedQuery = input.QueryParams;
                                                if (input.QueryParams['mode'] === 'with-notifications') {
                                                    return {
                                                        Success: true,
                                                        SignatureValid: undefined,
                                                        Handshake: {
                                                            ResponseStatus: 200,
                                                            ResponseBody: 'tok-123',
                                                            ResponseContentType: 'text/plain',
                                                        },
                                                        Notifications: [{ Kind: 'activity' as const, MessageIDs: [], ActivityEvents: [] }],
                                                        SuggestedResponseStatus: 200,
                                                    };
                                                }
                                                if (input.QueryParams['mode'] === 'oversized') {
                                                    return {
                                                        Success: true,
                                                        SignatureValid: undefined,
                                                        Handshake: {
                                                            ResponseStatus: 200,
                                                            ResponseBody: 'x'.repeat(5000),
                                                            ResponseContentType: 'text/plain',
                                                        },
                                                        Notifications: [],
                                                        SuggestedResponseStatus: 200,
                                                    };
                                                }
                                                return {
                                                    Success: true,
                                                    SignatureValid: undefined,
                                                    Handshake: {
                                                        ResponseStatus: 200,
                                                        ResponseBody: 'valid-token-abc',
                                                        ResponseContentType: 'text/html',
                                                    },
                                                    Notifications: [],
                                                    SuggestedResponseStatus: 200,
                                                };
                                            },
                                        } as never,
                                    };
                                }
                                return null;
                            },
                        }),
                    );
                },
                async (baseUrl) => {
                    const failedParse = await fetch(`${baseUrl}/comms/webhooks/failed-parse`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: '{}',
                    });
                    expect(failedParse.status).toBe(401);
                    expect(failedParse.headers.get('x-content-type-options')).toBe('nosniff');

                    const noCap = await fetch(`${baseUrl}/comms/webhooks/no-preauth-cap`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: '{}',
                    });
                    expect(noCap.status).toBe(401);

                    const withNotifications = await fetch(`${baseUrl}/comms/webhooks/graph-preauth?mode=with-notifications`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: '{}',
                    });
                    expect(withNotifications.status).toBe(401);

                    const oversized = await fetch(`${baseUrl}/comms/webhooks/graph-preauth?mode=oversized`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: '{}',
                    });
                    expect(oversized.status).toBe(400);

                    const validPreAuth = await fetch(
                        `${baseUrl}/comms/webhooks/graph-preauth?validationToken=abc&__proto__=evil&constructor=evil&prototype=evil`,
                        {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                constructor: 'evil-hdr',
                                prototype: 'evil-hdr',
                            },
                            body: '{}',
                        },
                    );
                    expect(validPreAuth.status).toBe(200);
                    expect(validPreAuth.headers.get('x-content-type-options')).toBe('nosniff');
                    expect(validPreAuth.headers.get('content-type')).toContain('text/plain');
                    expect(validPreAuth.headers.get('content-type')).not.toContain('text/html');
                    expect(await validPreAuth.text()).toBe('valid-token-abc');
                    expect(Object.prototype.hasOwnProperty.call(capturedQuery ?? {}, '__proto__')).toBe(false);
                    expect(Object.prototype.hasOwnProperty.call(capturedQuery ?? {}, 'constructor')).toBe(false);
                    expect(Object.prototype.hasOwnProperty.call(capturedQuery ?? {}, 'prototype')).toBe(false);
                    expect(Object.prototype.hasOwnProperty.call(capturedHeaders ?? {}, 'constructor')).toBe(false);
                    expect(Object.prototype.hasOwnProperty.call(capturedHeaders ?? {}, 'prototype')).toBe(false);
                },
            );
        });
    });

    describe('CommsWebhookRouter RequestUrl propagation for URL-signed dynamic providers', () => {
        it('populates WebhookNotificationInput.RequestUrl and Method so URL-bound HMAC signatures (Twilio X-Twilio-Signature) verify cleanly', async () => {
            const authToken = 'twilio-webhook-secret';
            const computeTwilioSig = (url: string, params: Record<string, string>): string => {
                const data = Object.keys(params)
                    .sort()
                    .reduce((acc, key) => acc + key + params[key], url);
                return crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
            };

            await withMountedApp(
                (app) => {
                    app.use(
                        '/comms/webhooks',
                        CreateCommsWebhookRouter({
                            PublishActivity: async () => undefined,
                            ResolveDynamicProvider: async (key) =>
                                key === 'twilio'
                                    ? {
                                          CommunicationProviderID: 'prov-twilio-1',
                                          ProviderInstance: {
                                              ParseNotification: async (input: {
                                                  RawBody: string;
                                                  Headers: Record<string, string>;
                                                  RequestUrl?: string;
                                                  Method?: string;
                                              }) => {
                                                  const params = Object.fromEntries(new URLSearchParams(input.RawBody));
                                                  const expected = computeTwilioSig(input.RequestUrl ?? '', params);
                                                  const valid =
                                                      Boolean(input.RequestUrl) &&
                                                      input.Method === 'POST' &&
                                                      input.Headers['x-twilio-signature'] === expected;
                                                  return {
                                                      Success: true,
                                                      SignatureValid: valid,
                                                      Notifications: [{ Kind: 'activity' as const, MessageIDs: [], ActivityEvents: [] }],
                                                      SuggestedResponseStatus: 200,
                                                  };
                                              },
                                          } as never,
                                      }
                                    : null,
                        }),
                    );
                },
                async (baseUrl) => {
                    const url = `${baseUrl}/comms/webhooks/twilio/cred-tw-1`;
                    const formParams = { MessageSid: 'SM12345', MessageStatus: 'delivered' };
                    const body = new URLSearchParams(formParams).toString();
                    const sig = computeTwilioSig(url, formParams);

                    const res = await fetch(url, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/x-www-form-urlencoded',
                            'X-Twilio-Signature': sig,
                        },
                        body,
                    });
                    expect(res.status).toBe(202);
                },
            );
        });

        it('reconstructs proxy-aware RequestUrl from X-Forwarded-Proto/Host and honors custom ResolveRequestUrl option', async () => {
            const seenUrls: string[] = [];

            await withMountedApp(
                (app) => {
                    app.use(
                        '/comms/webhooks',
                        CreateCommsWebhookRouter({
                            PublishActivity: async () => undefined,
                            ResolveDynamicProvider: async (key) =>
                                key === 'proxy-provider'
                                    ? {
                                          CommunicationProviderID: 'prov-proxy-1',
                                          ProviderInstance: {
                                              ParseNotification: async (input: { RequestUrl?: string; Method?: string }) => {
                                                  seenUrls.push(`${input.Method ?? ''} ${input.RequestUrl ?? ''}`);
                                                  return {
                                                      Success: true,
                                                      SignatureValid: true,
                                                      Notifications: [],
                                                      SuggestedResponseStatus: 200,
                                                  };
                                              },
                                          } as never,
                                      }
                                    : null,
                        }),
                    );
                    app.use(
                        '/custom/webhooks',
                        CreateCommsWebhookRouter({
                            PublishActivity: async () => undefined,
                            ResolveRequestUrl: (req) => `https://override.example.test${req.originalUrl}`,
                            ResolveDynamicProvider: async (key) =>
                                key === 'proxy-provider'
                                    ? {
                                          CommunicationProviderID: 'prov-proxy-2',
                                          ProviderInstance: {
                                              ParseNotification: async (input: { RequestUrl?: string; Method?: string }) => {
                                                  seenUrls.push(`${input.Method ?? ''} ${input.RequestUrl ?? ''}`);
                                                  return {
                                                      Success: true,
                                                      SignatureValid: true,
                                                      Notifications: [],
                                                      SuggestedResponseStatus: 200,
                                                  };
                                              },
                                          } as never,
                                      }
                                    : null,
                        }),
                    );
                },
                async (baseUrl) => {
                    const proxyRes = await fetch(`${baseUrl}/comms/webhooks/proxy-provider?foo=bar`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-Forwarded-Proto': 'https, http',
                            'X-Forwarded-Host': 'public.example.test, internal.local',
                        },
                        body: '{}',
                    });
                    expect(proxyRes.status).toBe(202);

                    const customRes = await fetch(`${baseUrl}/custom/webhooks/proxy-provider/cred-9`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: '{}',
                    });
                    expect(customRes.status).toBe(202);

                    expect(seenUrls).toEqual([
                        'POST https://public.example.test/comms/webhooks/proxy-provider?foo=bar',
                        'POST https://override.example.test/custom/webhooks/proxy-provider/cred-9',
                    ]);
                },
            );
        });
    });
});
