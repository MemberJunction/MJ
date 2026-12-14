import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockConfig = vi.hoisted(() => ({
    configInfo: {
        graphqlRootPath: '/',
        apiBasePath: '/',
        publicUrl: '',
        baseUrl: 'http://127.0.0.1',
        graphqlPort: 4000,
    },
}));
vi.mock('../../config.js', () => mockConfig);

import { ApiRoute } from '../../apiRoot.js';
import { MountCommsWebhookRouter } from '../../coreRoutes.js';
import { CreateCommsWebhookRouter } from '../../comms/CommsWebhookRouter.js';
import type { CommsActivityWorkPayload } from '../../rest/CommsWebhookHandler.js';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import {
    BaseCommunicationProvider,
    MJCommunicationProviderEntityExtended,
    type ParseNotificationResult,
    type WebhookNotificationInput,
} from '@memberjunction/communication-types';

/**
 * Tests for REQ-2.2.1 Bug 4:
 * Pluggable `/comms/webhooks/:provider` router mounted strictly via `ApiRoute()`.
 */
describe('CommsWebhookRouter (pluggable /comms/webhooks/:provider via ApiRoute)', () => {
    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/';
    });

    it('routes /comms/webhooks/:provider and /comms/webhooks/:provider/:credentialId to registered provider handlers', async () => {
        const published: CommsActivityWorkPayload[] = [];
        const app = express();
        const router = CreateCommsWebhookRouter({
            PublishActivity: async (payload) => {
                published.push(payload);
            },
            ResolveProviderHandler: async (providerSlug) => {
                if (providerSlug === 'twilio') {
                    return {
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
                            return { Status: 202, Body: { accepted: true, provider: 'twilio', credentialId: ctx.CredentialID ?? null } };
                        },
                    };
                }
                return null;
            },
        });

        app.use(ApiRoute('/comms/webhooks'), router);

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            const baseUrl = `http://127.0.0.1:${port}/comms/webhooks`;

            const twilioRes = await fetch(`${baseUrl}/twilio/cred-42`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'MessageSid=SM123&MessageStatus=delivered',
            });
            const twilioBody = await twilioRes.json();

            expect(twilioRes.status).toBe(202);
            expect(twilioBody).toEqual({ accepted: true, provider: 'twilio', credentialId: 'cred-42' });
            expect(published).toHaveLength(1);
            expect(published[0]).toMatchObject({
                Source: 'provider-webhook',
                ProviderKey: 'twilio',
                CredentialID: 'cred-42',
                SignatureVerifiedAtIngress: true,
            });

            const unknownRes = await fetch(`${baseUrl}/nonexistent-provider`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '[]',
            });
            expect(unknownRes.status).toBe(404);
        } finally {
            server.close();
        }
    });

    it('respects MJAPI_BASE_PATH via ApiRoute() when mounted via MountCommsWebhookRouter and verifies SendGrid natively', async () => {
        mockConfig.configInfo.apiBasePath = '/api';
        const published: CommsActivityWorkPayload[] = [];
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
        const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

        const fixedNow = 1_700_000_000;
        const body = JSON.stringify([{ event: 'delivered', email: 'alice@example.com', timestamp: fixedNow }]);
        const timestamp = String(fixedNow);
        const signer = crypto.createSign('SHA256');
        signer.update(Buffer.from(timestamp, 'utf8'));
        signer.update(Buffer.from(body, 'utf8'));
        const signature = signer.sign(privateKeyPem).toString('base64');

        const app = express();
        MountCommsWebhookRouter(app, {
            ResolveWebhookKey: async () => publicKeyPem,
            PublishActivity: async (payload) => {
                published.push(payload);
            },
            NowSeconds: () => fixedNow,
        });

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;

            // Unprefixed path must 404 when MJAPI_BASE_PATH=/api
            const rootRes = await fetch(`http://127.0.0.1:${port}/comms/webhooks/sendgrid`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
            });
            expect(rootRes.status).toBe(404);

            // ApiRoute('/comms/webhooks') prefix /api/comms/webhooks/sendgrid verifies and accepts
            const prefixedRes = await fetch(`http://127.0.0.1:${port}/api/comms/webhooks/sendgrid/cred-sg`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-twilio-email-event-webhook-signature': signature,
                    'x-twilio-email-event-webhook-timestamp': timestamp,
                },
                body,
            });
            expect(prefixedRes.status).toBe(202);
            expect(published).toHaveLength(1);
            expect(published[0]).toMatchObject({
                Source: 'sendgrid-webhook',
                CredentialID: 'cred-sg',
            });
        } finally {
            server.close();
        }
    });

    it('rejects with 401 and publishes nothing when ParseNotification returns SignatureValid: false (even if Success is true)', async () => {
        class InvalidSigProvider extends BaseCommunicationProvider {
            public override async SendSingleMessage() {
                return { Success: true, Error: '', Message: null as never };
            }
            public override async GetMessages() {
                return { Success: true, Messages: [] };
            }
            public override async ForwardMessage() {
                return { Success: false };
            }
            public override async ReplyToMessage() {
                return { Success: false };
            }
            public override async ParseNotification(_input: WebhookNotificationInput): Promise<ParseNotificationResult> {
                return {
                    Success: true,
                    SignatureValid: false,
                    Notifications: [],
                    SuggestedResponseStatus: 200,
                };
            }
        }

        const published: CommsActivityWorkPayload[] = [];
        const providerMeta = Object.create(MJCommunicationProviderEntityExtended.prototype) as MJCommunicationProviderEntityExtended;
        Object.defineProperty(providerMeta, 'Name', { value: 'Twilio', configurable: true });
        const loadedSpy = vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const providersSpy = vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([providerMeta]);
        const getProviderSpy = vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(new InvalidSigProvider());

        const app = express();
        app.use(
            ApiRoute('/comms/webhooks'),
            CreateCommsWebhookRouter({
                PublishActivity: async (payload) => {
                    published.push(payload);
                },
            }),
        );

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;

            const res = await fetch(`http://127.0.0.1:${port}/comms/webhooks/twilio`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'MessageSid=SM123&Body=forged',
            });
            expect(res.status).toBe(401);
            expect(published).toHaveLength(0);
        } finally {
            server.close();
            getProviderSpy.mockRestore();
            providersSpy.mockRestore();
            loadedSpy.mockRestore();
        }
    });
});
