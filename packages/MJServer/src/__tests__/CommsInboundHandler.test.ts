import http from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { BaseCommunicationProvider, ParseNotificationResult } from '@memberjunction/communication-types';
import type { CommsInboundWorkPayload } from '@memberjunction/communication-engine';
import { PostmarkProvider } from '@memberjunction/communication-postmark';
import {
    ComputeClientStateHash,
    CreateCommsInboundHandler,
    type ResolvedInboundIngressContext,
} from '../rest/CommsInboundHandler.js';

const CRED_ID = '11111111-1111-4111-8111-111111111111';
const PROVIDER_ID = '22222222-2222-4222-8222-222222222222';
const SUB_ID = '33333333-3333-4333-8333-333333333333';
const SMS_TYPE_ID = 'FBA5CCEC-6A37-EF11-86D4-000D3A4E707E';
const EMAIL_TYPE_ID = 'F9A5CCEC-6A37-EF11-86D4-000D3A4E707E';

async function withApp(
    resolveCtx: (providerKey: string, credentialId: string) => Promise<ResolvedInboundIngressContext | null>,
    enqueue: (items: CommsInboundWorkPayload[]) => Promise<void>,
    fn: (baseUrl: string) => Promise<void>
): Promise<void> {
    const app = express();
    app.use(
        '/comms/inbound',
        CreateCommsInboundHandler({
            ResolveIngressContext: resolveCtx,
            EnqueueInbound: enqueue,
        })
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

function makeFakeProvider(result: ParseNotificationResult): BaseCommunicationProvider {
    return {
        ParseNotification: vi.fn(async () => result),
    } as unknown as BaseCommunicationProvider;
}

describe('CommsInboundHandler (/comms/inbound/:providerKey/:credentialId)', () => {
    it('refuses Twilio POST when SignatureValid is false (401) and accepts valid signature (202)', async () => {
        const enqueued: CommsInboundWorkPayload[] = [];
        let signatureValid = false;

        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                ProviderInstance: makeFakeProvider({
                    Success: true,
                    SignatureValid: signatureValid,
                    Notifications: [
                        {
                            Kind: 'message',
                            ChangeType: 'created',
                            MessageIDs: ['SM123'],
                            Identifier: '+15550001111',
                            Message: { From: '+15559998888', To: '+15550001111', Body: 'Hello Pepper' },
                        },
                    ],
                }),
                CredentialID: credentialId,
                Credentials: { authToken: 'secret' },
                Subscriptions: [
                    {
                        ID: SUB_ID,
                        BaseMessageTypeID: SMS_TYPE_ID,
                        ClientStateHash: null,
                        AddressOrMailbox: '+15550001111',
                        Status: 'Active',
                    },
                ],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                const bad = await fetch(`${baseUrl}/comms/inbound/twilio/${CRED_ID}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/x-www-form-urlencoded' },
                    body: 'From=%2B15559998888&To=%2B15550001111&Body=Hello',
                });
                expect(bad.status).toBe(401);
                expect(enqueued).toHaveLength(0);

                signatureValid = true;
                const good = await fetch(`${baseUrl}/comms/inbound/twilio/${CRED_ID}`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/x-www-form-urlencoded',
                        'x-twilio-signature': 'valid-sig',
                    },
                    body: 'From=%2B15559998888&To=%2B15550001111&Body=Hello',
                });
                expect(good.status).toBe(202);
                expect(enqueued).toHaveLength(1);
                expect(enqueued[0].Channel).toBe('SMS');
                expect(enqueued[0].ProviderKey).toBe('twilio');
            }
        );
    });

    it('does NOT force disableEnvironmentFallback on Twilio so TWILIO_PHONE_NUMBER env fallback still works', async () => {
        const parseSpy = vi.fn(async () => ({
            Success: true,
            SignatureValid: true,
            Notifications: [],
        }));
        const fakeTwilio = { ParseNotification: parseSpy } as unknown as BaseCommunicationProvider;

        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                ProviderInstance: fakeTwilio,
                CredentialID: credentialId,
                Credentials: { authToken: 'secret' },
                Subscriptions: [],
            }),
            async () => {},
            async (baseUrl) => {
                const resp = await fetch(`${baseUrl}/comms/inbound/twilio/${CRED_ID}`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/x-www-form-urlencoded',
                        'x-twilio-signature': 'valid-sig',
                    },
                    body: 'From=%2B15559998888&To=%2B15550001111&Body=Hello',
                });
                expect(resp.status).toBe(202);
                expect(parseSpy).toHaveBeenCalledWith(
                    expect.anything(),
                    { authToken: 'secret' }
                );
            }
        );
    });

    it('enforces shared secret on SendGrid Inbound Parse and ClientStateHash on Microsoft Graph & Gmail', async () => {
        const enqueued: CommsInboundWorkPayload[] = [];
        const secret = 'super-secret-webhook-token-42';
        const secretHash = ComputeClientStateHash(secret);

        await withApp(
            async (providerKey, credentialId) => {
                if (providerKey === 'sendgrid') {
                    return {
                        ProviderKey: 'sendgrid',
                        CommunicationProviderID: PROVIDER_ID,
                        ProviderInstance: makeFakeProvider({
                            Success: true,
                            SignatureValid: undefined,
                            Notifications: [
                                {
                                    Kind: 'message',
                                    ChangeType: 'created',
                                    MessageIDs: ['sg-1'],
                                    Message: { From: 'alice@co.com', To: 'pepper@co.com', Subject: 'Hi', Body: 'Test' },
                                },
                            ],
                        }),
                        CredentialID: credentialId,
                        Credentials: null,
                        Subscriptions: [
                            {
                                ID: SUB_ID,
                                BaseMessageTypeID: EMAIL_TYPE_ID,
                                ClientStateHash: secretHash,
                                AddressOrMailbox: 'pepper@co.com',
                                Status: 'Active',
                            },
                        ],
                    };
                }
                if (providerKey === 'msgraph') {
                    return {
                        ProviderKey: 'msgraph',
                        CommunicationProviderID: PROVIDER_ID,
                        ProviderInstance: {
                            ParseNotification: vi.fn(async (input) => {
                                if (input.QueryParams?.['validationToken']) {
                                    return {
                                        Success: true,
                                        Handshake: {
                                            ResponseStatus: 200,
                                            ResponseBody: input.QueryParams['validationToken'],
                                            ResponseContentType: 'text/plain',
                                        },
                                        Notifications: [],
                                    };
                                }
                                const parsed = JSON.parse(input.RawBody);
                                return {
                                    Success: true,
                                    Notifications: [
                                        {
                                            Kind: 'message',
                                            ChangeType: 'created',
                                            MessageIDs: ['graph-msg-1'],
                                            ClientState: parsed.clientState,
                                        },
                                    ],
                                };
                            }),
                        } as unknown as BaseCommunicationProvider,
                        CredentialID: credentialId,
                        Credentials: null,
                        Subscriptions: [
                            {
                                ID: SUB_ID,
                                BaseMessageTypeID: EMAIL_TYPE_ID,
                                ClientStateHash: secretHash,
                                AddressOrMailbox: 'pepper@co.com',
                                Status: 'Active',
                            },
                        ],
                    };
                }
                return {
                    ProviderKey: 'gmail',
                    CommunicationProviderID: PROVIDER_ID,
                    ProviderInstance: makeFakeProvider({
                        Success: true,
                        Notifications: [{ Kind: 'message', ChangeType: 'created', MessageIDs: ['gmail-1'] }],
                    }),
                    CredentialID: credentialId,
                    Credentials: { pubsubVerificationToken: secret },
                    Subscriptions: [],
                };
            },
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                // SendGrid missing secret -> 401
                const sgBad = await fetch(`${baseUrl}/comms/inbound/sendgrid/${CRED_ID}`, {
                    method: 'POST',
                    body: 'raw-multipart',
                });
                expect(sgBad.status).toBe(401);

                // SendGrid valid Basic auth -> 202
                const basic = Buffer.from(`mj:${secret}`).toString('base64');
                const sgGood = await fetch(`${baseUrl}/comms/inbound/sendgrid/${CRED_ID}`, {
                    method: 'POST',
                    headers: { authorization: `Basic ${basic}` },
                    body: 'raw-multipart',
                });
                expect(sgGood.status).toBe(202);

                // MS Graph validation handshake -> 200 text/plain
                const graphHandshake = await fetch(
                    `${baseUrl}/comms/inbound/msgraph/${CRED_ID}?validationToken=hello-graph`,
                    { method: 'POST' }
                );
                expect(graphHandshake.status).toBe(200);
                expect(await graphHandshake.text()).toBe('hello-graph');

                // MS Graph wrong clientState -> 401
                const graphBad = await fetch(`${baseUrl}/comms/inbound/msgraph/${CRED_ID}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ clientState: 'wrong-state' }),
                });
                expect(graphBad.status).toBe(401);

                // MS Graph matching clientState -> 202
                const graphGood = await fetch(`${baseUrl}/comms/inbound/msgraph/${CRED_ID}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ clientState: secret }),
                });
                expect(graphGood.status).toBe(202);

                // Gmail missing Bearer -> 401; valid Bearer -> 202
                const gmailBad = await fetch(`${baseUrl}/comms/inbound/gmail/${CRED_ID}`, {
                    method: 'POST',
                    body: '{}',
                });
                expect(gmailBad.status).toBe(401);

                const gmailGood = await fetch(`${baseUrl}/comms/inbound/gmail/${CRED_ID}`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${secret}` },
                    body: '{}',
                });
                expect(gmailGood.status).toBe(202);

                expect(enqueued).toHaveLength(3);
            }
        );
    });

    it('restricts pre-auth handshakes to documented validation-token providers and enforces safe text/plain headers and token bounds', async () => {
        const enqueued: CommsInboundWorkPayload[] = [];
        await withApp(
            async (providerKey, credentialId) => {
                if (providerKey === 'twilio') {
                    return {
                        ProviderKey: 'twilio',
                        CommunicationProviderID: PROVIDER_ID,
                        ProviderInstance: makeFakeProvider({
                            Success: true,
                            SignatureValid: false,
                            Handshake: {
                                ResponseStatus: 200,
                                ResponseBody: 'unexpected-handshake',
                                ResponseContentType: 'text/plain',
                            },
                            Notifications: [],
                        }),
                        CredentialID: credentialId,
                        Credentials: { authToken: 'twilio-secret' },
                        Subscriptions: [],
                    };
                }
                return {
                    ProviderKey: 'msgraph',
                    CommunicationProviderID: PROVIDER_ID,
                    ProviderInstance: {
                        ParseNotification: vi.fn(async (input) => ({
                            Success: true,
                            Handshake: {
                                ResponseStatus: 200,
                                ResponseBody: input.QueryParams?.['validationToken'] ?? '',
                                ResponseContentType: 'text/html',
                            },
                            Notifications: [],
                        })),
                    } as unknown as BaseCommunicationProvider,
                    CredentialID: credentialId,
                    Credentials: null,
                    Subscriptions: [],
                };
            },
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                // Non-handshake provider (Twilio) returning Handshake without valid signature -> 401
                const twilioHandshake = await fetch(`${baseUrl}/comms/inbound/twilio/${CRED_ID}`, {
                    method: 'POST',
                    body: '',
                });
                expect(twilioHandshake.status).toBe(401);

                // MSGraph handshake forces text/plain + no-store even if provider suggested text/html
                const graphHandshake = await fetch(
                    `${baseUrl}/comms/inbound/msgraph/${CRED_ID}?validationToken=safe-token-123`,
                    { method: 'POST' }
                );
                expect(graphHandshake.status).toBe(200);
                expect(graphHandshake.headers.get('content-type')).toMatch(/^text\/plain/i);
                expect(graphHandshake.headers.get('cache-control')).toContain('no-store');
                expect(await graphHandshake.text()).toBe('safe-token-123');

                // Oversized MSGraph validationToken -> 400
                const oversized = 'a'.repeat(3000);
                const graphOversized = await fetch(
                    `${baseUrl}/comms/inbound/msgraph/${CRED_ID}?validationToken=${oversized}`,
                    { method: 'POST' }
                );
                expect(graphOversized.status).toBe(400);

                expect(enqueued).toHaveLength(0);
            }
        );
    });

    it('rejects Postmark inbound when the provider reports no signature verdict (SignatureValid undefined) and no presented secret matches', async () => {
        const enqueued: CommsInboundWorkPayload[] = [];
        let credentials: Record<string, string> | null = { webhookSecret: 'configured-secret-1' };

        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                // Only an explicit `SignatureValid: true` may authenticate; `undefined` must not.
                ProviderInstance: makeFakeProvider({
                    Success: true,
                    SignatureValid: undefined,
                    SuggestedResponseStatus: 200,
                    Notifications: [
                        {
                            Kind: 'message',
                            ChangeType: 'created',
                            MessageIDs: ['pm-undef-1'],
                            Identifier: 'support@example.com',
                            Message: { From: 'customer@example.com', To: 'support@example.com', Body: 'Hi' },
                        },
                    ],
                }),
                CredentialID: credentialId,
                Credentials: credentials,
                Subscriptions: [],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                const post = (headers: Record<string, string>): Promise<Response> =>
                    fetch(`${baseUrl}/comms/inbound/postmark/${CRED_ID}`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', ...headers },
                        body: '{}',
                    });

                // A secret is configured but none is presented.
                expect((await post({})).status).toBe(401);
                // A secret is configured and a different one is presented.
                expect(
                    (await post({ authorization: `Basic ${Buffer.from('postmark:wrong').toString('base64')}` })).status
                ).toBe(401);

                // No secret is configured anywhere: still fail closed.
                credentials = null;
                expect((await post({})).status).toBe(401);

                expect(enqueued).toHaveLength(0);
            }
        );
    });

    it('exercises real PostmarkProvider with CommsInboundHandler: accepts subscription ClientStateHash when credential holds a different secret and disables env fallback', async () => {
        const enqueued: CommsInboundWorkPayload[] = [];
        const subSecret = 'subscription-only-secret-99';
        const subSecretHash = ComputeClientStateHash(subSecret);
        const credSecret = 'credential-different-secret-42';
        const realPostmark = new PostmarkProvider();
        const parseSpy = vi.spyOn(realPostmark, 'ParseNotification');

        const inboundPayload = JSON.stringify({
            From: 'customer@example.com',
            To: 'support@example.com',
            OriginalRecipient: 'support@example.com',
            Subject: 'Postmark Real Provider Test',
            MessageID: 'pm-real-1',
            TextBody: 'Hello via real PostmarkProvider',
            Headers: [
                {
                    Name: 'Authentication-Results',
                    Value: 'mx.postmarkapp.com; dmarc=pass header.from=example.com',
                },
            ],
        });

        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                ProviderInstance: realPostmark,
                CredentialID: credentialId,
                Credentials: { webhookSecret: credSecret },
                Subscriptions: [
                    {
                        ID: SUB_ID,
                        BaseMessageTypeID: EMAIL_TYPE_ID,
                        ClientStateHash: subSecretHash,
                        AddressOrMailbox: 'support@example.com',
                        Status: 'Active',
                    },
                ],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                // 1. Wrong secret -> 401
                const unauth = await fetch(`${baseUrl}/comms/inbound/postmark/${CRED_ID}`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        authorization: `Basic ${Buffer.from('postmark:wrong-secret').toString('base64')}`,
                    },
                    body: inboundPayload,
                });
                expect(unauth.status).toBe(401);
                expect(enqueued).toHaveLength(0);
                // Verify CommsInboundHandler forced disableEnvironmentFallback: true
                expect(parseSpy).toHaveBeenCalledWith(
                    expect.anything(),
                    expect.objectContaining({ disableEnvironmentFallback: true })
                );

                // 2. Subscription's ClientStateHash secret succeeds even though credential holds a different webhookSecret
                //    and returns Postmark's SuggestedResponseStatus (200, not 202)
                const subAuthed = await fetch(`${baseUrl}/comms/inbound/postmark/${CRED_ID}`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        authorization: `Basic ${Buffer.from(`postmark:${subSecret}`).toString('base64')}`,
                    },
                    body: inboundPayload,
                });
                expect(subAuthed.status).toBe(200);
                expect(enqueued).toHaveLength(1);
                expect(enqueued[0].Channel).toBe('Email');
                expect(enqueued[0].ProviderKey).toBe('postmark');
                expect((enqueued[0].Notification.RawData as Record<string, unknown>)['Authentication-Results']).toBeUndefined();
            }
        );
    });
});
