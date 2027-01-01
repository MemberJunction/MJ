import http from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';

/**
 * "Global" carrier verification keys, set as environment variables BEFORE the Telnyx / SignalWire providers load their
 * config, so the env-fallback isolation tests can prove a per-credential route never authenticates against them.
 * The Telnyx value is the Ed25519 public key for the fixed, test-only seed `GLOBAL_TELNYX_SEED_BYTE` (asserted below).
 */
const { GLOBAL_TELNYX_PUBLIC_KEY, GLOBAL_SIGNALWIRE_SIGNING_KEY } = vi.hoisted(() => {
    const keys = {
        GLOBAL_TELNYX_PUBLIC_KEY: '6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=',
        GLOBAL_SIGNALWIRE_SIGNING_KEY: 'PSK-global-env-signing-key-test-only',
    };
    process.env.TELNYX_PUBLIC_KEY = keys.GLOBAL_TELNYX_PUBLIC_KEY;
    process.env.SIGNALWIRE_SIGNING_KEY = keys.GLOBAL_SIGNALWIRE_SIGNING_KEY;
    return keys;
});
import type { BaseCommunicationProvider, ParseNotificationResult } from '@memberjunction/communication-types';
import type { CommsInboundWorkPayload } from '@memberjunction/communication-engine';
import crypto from 'node:crypto';
import { PostmarkProvider } from '@memberjunction/communication-postmark';
import { SendGridProvider } from '@memberjunction/communication-sendgrid';
import { TelnyxProvider } from '@memberjunction/communication-telnyx';
import { SignalWireProvider } from '@memberjunction/communication-signalwire';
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
    fn: (baseUrl: string) => Promise<void>,
    resolveRequestUrl?: () => string
): Promise<void> {
    const app = express();
    app.use(
        '/comms/inbound',
        CreateCommsInboundHandler({
            ResolveIngressContext: resolveCtx,
            EnqueueInbound: enqueue,
            ...(resolveRequestUrl ? { ResolveRequestUrl: resolveRequestUrl } : {}),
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

    it.each(['telnyx', 'signalwire'])('BYO carrier %s: fails closed on a bad signature and files a subscription-less inbound as SMS', async (carrier) => {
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
                            MessageIDs: ['msg-1'],
                            Identifier: '+15550001111',
                            Message: { From: '+15559998888', To: '+15550001111', Body: 'Wake up' },
                        },
                    ],
                }),
                CredentialID: credentialId,
                Credentials: {},
                Subscriptions: [],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                const request = () =>
                    fetch(`${baseUrl}/comms/inbound/${carrier}/${CRED_ID}`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: '{"data":{"event_type":"message.received"}}',
                    });
                expect((await request()).status).toBe(401);
                expect(enqueued).toHaveLength(0);

                signatureValid = true;
                expect((await request()).status).toBe(202);
                expect(enqueued).toHaveLength(1);
                expect(enqueued[0].Channel).toBe('SMS');
                expect(enqueued[0].ProviderKey).toBe(carrier);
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

    it('returns 401 BEFORE buffering or calling ParseNotification on unauthenticated 25 MiB SendGrid multipart requests', async () => {
        const secret = 'sg-preauth-secret-123';
        const parseSpy = vi.fn(async () => ({
            Success: true,
            Notifications: [],
            SuggestedResponseStatus: 200,
        }));
        const enqueued: CommsInboundWorkPayload[] = [];

        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                ProviderInstance: { ParseNotification: parseSpy } as unknown as BaseCommunicationProvider,
                CredentialID: credentialId,
                Credentials: { inboundSharedSecret: secret },
                Subscriptions: [],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                // Send an unauthenticated 6 MiB multipart body (larger than the 5 MiB default cap)
                // — MUST be rejected with 401 pre-parse BEFORE ParseNotification is invoked!
                const bigBody = Buffer.alloc(6 * 1024 * 1024, 0x41);
                const resp = await fetch(`${baseUrl}/comms/inbound/sendgrid/${CRED_ID}`, {
                    method: 'POST',
                    headers: { 'content-type': 'multipart/form-data; boundary=UnauthBound' },
                    body: bigBody,
                });
                expect(resp.status).toBe(401);
                expect(parseSpy).not.toHaveBeenCalled();
                expect(enqueued).toHaveLength(0);
            }
        );
    });

    it('persists binary PDF/PNG attachments byte-for-byte via FileStorage, blocks executables, neutralizes HTML/SVG MIME, and strips raw binary from WorkQueue', async () => {
        const secret = 'sg-binary-secret-456';
        const boundary = 'LiveSendGridBoundary';
        const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x00, 0xff, 0xfe, 0x80, 0x99]);
        const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
        const exeBytes = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);

        const multipartBody = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="from"\r\n\r\nalex@icf-demo.org\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="to"\r\n\r\nassistant@agents.icf-demo.org\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="envelope"\r\n\r\n{"from":"alex@icf-demo.org","to":["assistant@agents.icf-demo.org"]}\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="subject"\r\n\r\nAttachments check\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\nPlease inspect these files.\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="headers"\r\n\r\nMessage-ID: <att-check-1@icf-demo.org>\r\n\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attachment1"; filename="../docs/report.pdf"\r\nContent-Type: application/pdf\r\n\r\n`, 'utf8'),
            pdfBytes,
            Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="attachment2"; filename="diagram.svg"\r\nContent-Type: image/svg+xml\r\n\r\n`, 'utf8'),
            svgBytes,
            Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="attachment3"; filename="installer.exe"\r\nContent-Type: application/x-msdownload\r\n\r\n`, 'utf8'),
            exeBytes,
            Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
        ]);

        const storedUploads: Array<{ FileName: string; ContentType: string; Bytes: Buffer; Sha256Hex: string }> = [];
        const enqueued: CommsInboundWorkPayload[] = [];
        const realSendGrid = new SendGridProvider();

        const app = express();
        app.use(
            '/comms/inbound',
            CreateCommsInboundHandler({
                ResolveIngressContext: async (providerKey, credentialId) => ({
                    ProviderKey: providerKey,
                    CommunicationProviderID: PROVIDER_ID,
                    ProviderInstance: realSendGrid,
                    CredentialID: credentialId,
                    Credentials: { inboundSharedSecret: secret },
                    Subscriptions: [
                        {
                            ID: SUB_ID,
                            BaseMessageTypeID: EMAIL_TYPE_ID,
                            ClientStateHash: ComputeClientStateHash(secret),
                            AddressOrMailbox: 'agents.icf-demo.org',
                            Status: 'Active',
                        },
                    ],
                }),
                EnqueueInbound: async (items) => {
                    enqueued.push(...items);
                },
                PersistInboundAttachment: async (att, ctx) => {
                    storedUploads.push({
                        FileName: ctx.SafeFileName,
                        ContentType: ctx.SafeContentType,
                        Bytes: Buffer.from(att.ContentBytes),
                        Sha256Hex: ctx.Sha256Hex,
                    });
                    return { FileID: `file-${storedUploads.length}` };
                },
            })
        );

        const server = http.createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        try {
            const basic = Buffer.from(`mj:${secret}`).toString('base64');
            const resp = await fetch(`http://127.0.0.1:${port}/comms/inbound/sendgrid/${CRED_ID}`, {
                method: 'POST',
                headers: {
                    authorization: `Basic ${basic}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                body: multipartBody,
            });
            expect(resp.status).toBe(200);
            expect(enqueued).toHaveLength(1);

            // Binary PDF round-tripped byte-for-byte with matching SHA-256; path traversal stripped
            expect(storedUploads).toHaveLength(2); // .exe blocked and never uploaded!
            expect(storedUploads[0].FileName).toBe('_docs_report.pdf');
            expect(storedUploads[0].ContentType).toBe('application/pdf');
            expect(storedUploads[0].Bytes.equals(pdfBytes)).toBe(true);
            expect(storedUploads[0].Sha256Hex).toBe(crypto.createHash('sha256').update(pdfBytes).digest('hex'));

            // Active SVG downgraded to application/octet-stream
            expect(storedUploads[1].FileName).toBe('diagram.svg');
            expect(storedUploads[1].ContentType).toBe('application/octet-stream');
            expect(storedUploads[1].Bytes.equals(svgBytes)).toBe(true);

            // WorkQueue payload contains ONLY opaque StoredAttachments refs and zero BinaryAttachments
            const queuedNotification = enqueued[0].Notification;
            expect(queuedNotification.BinaryAttachments).toBeUndefined();
            expect(queuedNotification.StoredAttachments).toHaveLength(3);
            expect(queuedNotification.StoredAttachments![0].FileID).toBe('file-1');
            expect(queuedNotification.StoredAttachments![1].FileID).toBe('file-2');
            expect(queuedNotification.StoredAttachments![1].ContentType).toBe('application/octet-stream');
            expect(queuedNotification.StoredAttachments![2].FileID).toBeNull();
            expect(queuedNotification.StoredAttachments![2].Blocked).toBe(true);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it('keeps non-multipart routes (e.g. Twilio) capped at 5 MiB while allowing >5 MiB authenticated SendGrid multipart', async () => {
        const secret = 'sg-limit-secret-789';
        const enqueued: CommsInboundWorkPayload[] = [];
        const realSendGrid = new SendGridProvider();

        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                ProviderInstance:
                    providerKey === 'sendgrid'
                        ? realSendGrid
                        : makeFakeProvider({ Success: true, SignatureValid: true, Notifications: [], SuggestedResponseStatus: 202 }),
                CredentialID: credentialId,
                Credentials: { inboundSharedSecret: secret, authToken: 'twilio-tok' },
                Subscriptions: [],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            async (baseUrl) => {
                // Twilio >5 MiB rejected with 413 Payload Too Large
                const sixMbForm = Buffer.alloc(6 * 1024 * 1024, 0x61);
                const twilioRes = await fetch(`${baseUrl}/comms/inbound/twilio/${CRED_ID}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/x-www-form-urlencoded' },
                    body: sixMbForm,
                });
                expect(twilioRes.status).toBe(413);

                // Authenticated SendGrid multipart >5 MiB accepted
                const boundary = 'LargeBound';
                const bigText = 'x'.repeat(6 * 1024 * 1024);
                const largeMultipart =
                    `--${boundary}\r\nContent-Disposition: form-data; name="from"\r\n\r\nalex@icf-demo.org\r\n` +
                    `--${boundary}\r\nContent-Disposition: form-data; name="to"\r\n\r\nassistant@agents.icf-demo.org\r\n` +
                    `--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\n${bigText}\r\n` +
                    `--${boundary}--\r\n`;
                const basic = Buffer.from(`mj:${secret}`).toString('base64');
                const sgRes = await fetch(`${baseUrl}/comms/inbound/sendgrid/${CRED_ID}`, {
                    method: 'POST',
                    headers: {
                        authorization: `Basic ${basic}`,
                        'content-type': `multipart/form-data; boundary=${boundary}`,
                    },
                    body: largeMultipart,
                });
                expect(sgRes.status).toBe(200);
                expect(enqueued).toHaveLength(1);
            }
        );
    });

    it('fails closed with 503 (zero WorkQueue enqueue) when binary attachment persistence fails', async () => {
        const secret = 'sg-storage-fail-secret';
        const boundary = 'StorageFailBoundary';
        const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe]);
        const multipartBody = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="from"\r\n\r\nalex@icf-demo.org\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="to"\r\n\r\nassistant@agents.icf-demo.org\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\nAttachment must not be lost\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attachment1"; filename="contract.pdf"\r\nContent-Type: application/pdf\r\n\r\n`, 'utf8'),
            pdfBytes,
            Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
        ]);

        const enqueued: CommsInboundWorkPayload[] = [];
        const app = express();
        app.use(
            '/comms/inbound',
            CreateCommsInboundHandler({
                ResolveIngressContext: async (providerKey, credentialId) => ({
                    ProviderKey: providerKey,
                    CommunicationProviderID: PROVIDER_ID,
                    ProviderInstance: new SendGridProvider(),
                    CredentialID: credentialId,
                    Credentials: { inboundSharedSecret: secret },
                    Subscriptions: [],
                }),
                EnqueueInbound: async (items) => {
                    enqueued.push(...items);
                },
                PersistInboundAttachment: async () => ({
                    FileID: null,
                    ErrorMessage: 'Simulated blob storage outage',
                }),
            })
        );

        const server = http.createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        try {
            const basic = Buffer.from(`mj:${secret}`).toString('base64');
            const resp = await fetch(`http://127.0.0.1:${port}/comms/inbound/sendgrid/${CRED_ID}`, {
                method: 'POST',
                headers: {
                    authorization: `Basic ${basic}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                body: multipartBody,
            });
            expect(resp.status).toBe(503);
            expect(enqueued).toHaveLength(0);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

/** Ed25519 key pair from a fixed 32-byte seed (PKCS#8 DER prefix + seed), so a test-only key is reproducible. */
function ed25519FromSeed(seedByte: number): { privateKey: crypto.KeyObject; publicKeyBase64: string } {
    const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seedByte)]);
    const privateKey = crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    return { privateKey, publicKeyBase64: spki.subarray(spki.length - 32).toString('base64') };
}

describe('CommsInboundHandler — real BYO carrier providers (Telnyx, SignalWire)', () => {
    const GLOBAL_TELNYX_SEED_BYTE = 7;
    const globalTelnyx = ed25519FromSeed(GLOBAL_TELNYX_SEED_BYTE);
    const tenantTelnyx = ed25519FromSeed(9);
    const SHARED_SECRET = 'tenant-shared-webhook-secret-77';
    const SIGNALWIRE_URL = 'https://mj.example.com/comms/inbound/signalwire/' + CRED_ID;
    const TENANT_SIGNALWIRE_KEY = 'PSK-tenant-signing-key-test-only';

    function smsSubscription(): ResolvedInboundIngressContext['Subscriptions'][number] {
        return { ID: SUB_ID, BaseMessageTypeID: SMS_TYPE_ID, ClientStateHash: ComputeClientStateHash(SHARED_SECRET), AddressOrMailbox: '+18005550100', Status: 'Active' };
    }

    function telnyxRequest(signWith: crypto.KeyObject, timestamp = String(Math.floor(Date.now() / 1000)), extraHeaders: Record<string, string> = {}): RequestInit {
        const body = JSON.stringify({
            data: { event_type: 'message.received', id: 'evt-1', payload: { id: 'tx-msg-1', from: { phone_number: '+14155550199' }, to: [{ phone_number: '+18005550100' }], text: 'hi' } },
        });
        const signature = crypto.sign(null, Buffer.from(`${timestamp}|${body}`), signWith).toString('base64');
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'telnyx-signature-ed25519': signature, 'telnyx-timestamp': timestamp, ...extraHeaders },
            body,
        };
    }

    function signalWireRequest(params: Record<string, string>, signingKey: string, extraHeaders: Record<string, string> = {}): RequestInit {
        const body = new URLSearchParams(params).toString();
        const data = SIGNALWIRE_URL + Object.keys(params).sort().map((k) => `${k}${params[k]}`).join('');
        const signature = crypto.createHmac('sha1', signingKey).update(data).digest('base64');
        return { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-signalwire-signature': signature, ...extraHeaders }, body };
    }

    const inboundSignalWire = { MessageSid: 'SM-sw-1', From: '+14155550199', To: '+18005550100', Body: 'hi', NumMedia: '0', SmsStatus: 'received' };

    async function runAgainst(
        provider: BaseCommunicationProvider,
        credentials: Record<string, unknown> | null,
        fn: (baseUrl: string, enqueued: CommsInboundWorkPayload[]) => Promise<void>
    ): Promise<void> {
        const enqueued: CommsInboundWorkPayload[] = [];
        await withApp(
            async (providerKey, credentialId) => ({
                ProviderKey: providerKey,
                CommunicationProviderID: PROVIDER_ID,
                ProviderInstance: provider,
                CredentialID: credentialId,
                Credentials: credentials,
                Subscriptions: [smsSubscription()],
            }),
            async (items) => {
                enqueued.push(...items);
            },
            (baseUrl) => fn(baseUrl, enqueued),
            () => SIGNALWIRE_URL
        );
    }

    it('test fixture: the env-var Telnyx key is the public half of the fixed test seed', () => {
        expect(globalTelnyx.publicKeyBase64).toBe(GLOBAL_TELNYX_PUBLIC_KEY);
    });

    it('telnyx: a per-credential route never authenticates with the global TELNYX_PUBLIC_KEY (env fallback disabled)', async () => {
        const telnyx = new TelnyxProvider();
        const parseSpy = vi.spyOn(telnyx, 'ParseNotification');
        for (const credentials of [{}, null]) {
            await runAgainst(telnyx, credentials, async (baseUrl, enqueued) => {
                const resp = await fetch(`${baseUrl}/comms/inbound/telnyx/${CRED_ID}`, telnyxRequest(globalTelnyx.privateKey));
                expect(resp.status).toBe(401);
                expect(enqueued).toHaveLength(0);
            });
        }
        expect(parseSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ disableEnvironmentFallback: true }));
    });

    it('telnyx: accepts a genuine signature from the credential key, and refuses shared-secret fallback on a forged or replayed one', async () => {
        await runAgainst(new TelnyxProvider(), { publicKey: tenantTelnyx.publicKeyBase64 }, async (baseUrl, enqueued) => {
            const secretHeaders = { 'x-mj-webhook-secret': SHARED_SECRET, authorization: `Bearer ${SHARED_SECRET}` };
            const forged = await fetch(`${baseUrl}/comms/inbound/telnyx/${CRED_ID}`, telnyxRequest(globalTelnyx.privateKey, undefined, secretHeaders));
            expect(forged.status).toBe(401);
            const replayed = await fetch(
                `${baseUrl}/comms/inbound/telnyx/${CRED_ID}`,
                telnyxRequest(tenantTelnyx.privateKey, String(Math.floor(Date.now() / 1000) - 3600), secretHeaders)
            );
            expect(replayed.status).toBe(401);
            expect(enqueued).toHaveLength(0);

            const genuine = await fetch(`${baseUrl}/comms/inbound/telnyx/${CRED_ID}`, telnyxRequest(tenantTelnyx.privateKey));
            expect(genuine.status).toBe(200);
            expect(enqueued).toHaveLength(1);
            expect(enqueued[0].ProviderKey).toBe('telnyx');
            expect(enqueued[0].Channel).toBe('SMS');
        });
    });

    it('telnyx: hostile pre-auth JSON shapes are rejected cleanly (401), never a 500', async () => {
        await runAgainst(new TelnyxProvider(), { publicKey: tenantTelnyx.publicKeyBase64 }, async (baseUrl) => {
            for (const payload of ['{"to":"x"}', '{"media":[null]}', '{"to":[null],"from":5}', 'null']) {
                const resp = await fetch(`${baseUrl}/comms/inbound/telnyx/${CRED_ID}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: `{"data":{"event_type":"message.received","payload":${payload}}}`,
                });
                expect(resp.status).toBe(401);
            }
        });
    });

    it('signalwire: a per-credential route never authenticates with the global SIGNALWIRE_SIGNING_KEY (env fallback disabled)', async () => {
        const signalWire = new SignalWireProvider();
        const parseSpy = vi.spyOn(signalWire, 'ParseNotification');
        for (const credentials of [{}, null]) {
            await runAgainst(signalWire, credentials, async (baseUrl, enqueued) => {
                const resp = await fetch(`${baseUrl}/comms/inbound/signalwire/${CRED_ID}`, signalWireRequest(inboundSignalWire, GLOBAL_SIGNALWIRE_SIGNING_KEY));
                expect(resp.status).toBe(401);
                expect(enqueued).toHaveLength(0);
            });
        }
        expect(parseSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ disableEnvironmentFallback: true }));
    });

    it('signalwire: accepts a genuine signature from the credential key, and refuses shared-secret fallback on a forged one', async () => {
        await runAgainst(new SignalWireProvider(), { signingKey: TENANT_SIGNALWIRE_KEY }, async (baseUrl, enqueued) => {
            const forged = await fetch(
                `${baseUrl}/comms/inbound/signalwire/${CRED_ID}`,
                signalWireRequest(inboundSignalWire, 'not-the-key', { 'x-mj-webhook-secret': SHARED_SECRET, authorization: `Basic ${Buffer.from(`mj:${SHARED_SECRET}`).toString('base64')}` })
            );
            expect(forged.status).toBe(401);
            expect(enqueued).toHaveLength(0);

            const genuine = await fetch(`${baseUrl}/comms/inbound/signalwire/${CRED_ID}`, signalWireRequest(inboundSignalWire, TENANT_SIGNALWIRE_KEY));
            expect(genuine.status).toBe(200);
            expect(enqueued).toHaveLength(1);
            expect(enqueued[0].ProviderKey).toBe('signalwire');
        });
    });

    it('signalwire: an unauthenticated NumMedia=9007199254740991 request is rejected promptly (no event-loop DoS)', async () => {
        await runAgainst(new SignalWireProvider(), { signingKey: TENANT_SIGNALWIRE_KEY }, async (baseUrl) => {
            const started = Date.now();
            const resp = await fetch(`${baseUrl}/comms/inbound/signalwire/${CRED_ID}`, {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: 'NumMedia=9007199254740991',
            });
            expect(resp.status).toBe(401);
            expect(Date.now() - started).toBeLessThan(2000);
        });
    });
});
