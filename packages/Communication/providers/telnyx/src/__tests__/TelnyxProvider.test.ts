/**
 * TelnyxProvider: outbound send (E.164, MMS, DryRun, Retry-After, redaction), reply/forward, GetMessages,
 * subscriptions, and inbound ParseNotification with real Ed25519 signatures. `fetch` is injected; nothing leaves
 * the process.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { ProcessedMessage, WebhookNotificationInput } from '@memberjunction/communication-types';

const { logError, logStatus } = vi.hoisted(() => ({ logError: vi.fn(), logStatus: vi.fn() }));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, LogError: logError, LogStatus: logStatus };
});

vi.mock('../config', () => ({
  TELNYX_API_KEY: '',
  TELNYX_PHONE_NUMBER: '',
  TELNYX_MESSAGING_PROFILE_ID: '',
  TELNYX_PUBLIC_KEY: '',
  TELNYX_DEFAULT_COUNTRY_CODE: '',
  TELNYX_API_BASE_URL: 'https://api.telnyx.test/v2',
  TELNYX_WEBHOOK_TOLERANCE_SECONDS: 300,
}));

import { TelnyxProvider, type TelnyxCredentials } from '../TelnyxProvider';
import type { TelnyxInboundNotificationData } from '../TelnyxTypes';

const API_KEY = 'KEY0123456789SECRETVALUE';
const PROFILE_ID = '40017a3e-1d2b-4c5d-8e9f-0a1b2c3d4e5f';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');

const creds = (over: Partial<TelnyxCredentials> = {}): TelnyxCredentials => ({
  apiKey: API_KEY,
  phoneNumber: '+18005550100',
  publicKey: PUBLIC_KEY,
  defaultCountryCode: '1',
  disableEnvironmentFallback: true,
  ...over,
});

function jsonResponse(status: number, body: object | null, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function message(over: Partial<ProcessedMessage> = {}): ProcessedMessage {
  return { To: '(415) 555-0199', From: '', ProcessedBody: 'Hello there', ContextData: {}, ...over } as ProcessedMessage;
}

/** Every argument ever handed to the logger, flattened to text. */
function everythingLogged(): string {
  return [...logError.mock.calls, ...logStatus.mock.calls].map((c) => c.map((a: unknown) => (a instanceof Error ? a.message : String(a))).join(' ')).join('\n');
}

describe('TelnyxProvider', () => {
  let provider: TelnyxProvider;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new TelnyxProvider();
    fetchMock = vi.fn<typeof fetch>();
    sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    provider.RetryOptions = { FetchImpl: fetchMock, Sleep: sleep, Now: () => Date.parse('2026-12-30T12:00:00Z') };
  });

  const requestOf = (call = 0) => {
    const [url, init] = fetchMock.mock.calls[call];
    return { url: String(url), init: init as RequestInit, body: init?.body ? JSON.parse(String(init.body)) : undefined };
  };

  describe('capabilities', () => {
    it('declares inline, non-expiring, managed subscriptions and the operations it implements', () => {
      expect(provider.GetSubscriptionCapabilities()).toEqual({
        MaxLifetimeMinutes: undefined,
        SupportedChangeTypes: ['created'],
        RequiresEndpointValidation: false,
        SupportsSubscriptionManagement: true,
        DeliversPayloadInline: true,
      });
      expect(provider.getSupportedOperations()).toEqual(
        expect.arrayContaining(['SendSingleMessage', 'ReplyToMessage', 'ForwardMessage', 'CreateSubscription', 'DeleteSubscription', 'ParseNotification']),
      );
      expect(provider.getSupportedOperations()).not.toContain('RenewSubscription');
    });
  });

  describe('SendSingleMessage', () => {
    it('posts an E.164-normalized SMS with Bearer auth and returns the Telnyx message id', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: 'msg-out-1' } }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result).toMatchObject({ Success: true, ProviderMessageID: 'msg-out-1' });
      const req = requestOf();
      expect(req.url).toBe('https://api.telnyx.test/v2/messages');
      expect(req.init.method).toBe('POST');
      expect((req.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`);
      expect(req.body).toEqual({ to: '+14155550199', from: '+18005550100', text: 'Hello there' });
    });

    it('sends MMS with media_urls and type MMS, ignoring non-http media entries', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: 'mms-1' } }));
      await provider.SendSingleMessage(message({ ContextData: { mediaUrls: ['https://cdn.example.com/a.png', 'javascript:alert(1)', 42] } }), creds());
      expect(requestOf().body).toMatchObject({ media_urls: ['https://cdn.example.com/a.png'], type: 'MMS' });
    });

    it('includes the messaging profile and may omit From when only a profile is configured', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: 'm' } }));
      await provider.SendSingleMessage(message({ To: '+442071838750' }), creds({ phoneNumber: '', messagingProfileId: PROFILE_ID }));
      expect(requestOf().body).toEqual({ to: '+442071838750', text: 'Hello there', messaging_profile_id: PROFILE_ID });
    });

    it('rejects a recipient that cannot be made E.164 without calling Telnyx, masking the number', async () => {
      const result = await provider.SendSingleMessage(message({ To: '555-0199' }), creds({ defaultCountryCode: '' }));
      expect(result.Success).toBe(false);
      expect(result.Error).toContain('not a valid E.164');
      expect(result.Error).not.toContain('555-0199');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fails without a sender or messaging profile', async () => {
      const result = await provider.SendSingleMessage(message(), creds({ phoneNumber: '' }));
      expect(result.Error).toContain('sender not configured');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fails clearly when the API key is missing and fallback is disabled', async () => {
      const result = await provider.SendSingleMessage(message(), creds({ apiKey: '' }));
      expect(result.Success).toBe(false);
      expect(result.Error).toContain('apiKey');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DryRun runs validation but never calls Telnyx', async () => {
      const result = await provider.SendSingleMessage(message({ DryRun: true }), creds());
      expect(result).toMatchObject({ Success: true, DryRun: true });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('honors Retry-After on 429 and retries', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(429, { errors: [{ code: '10011', title: 'Too many requests' }] }, { 'retry-after': '2' }))
        .mockResolvedValueOnce(jsonResponse(200, { data: { id: 'after-retry' } }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result).toMatchObject({ Success: true, ProviderMessageID: 'after-retry' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledWith(2000);
    });

    it('honors an HTTP-date Retry-After', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(503, null, { 'retry-after': 'Wed, 30 Dec 2026 12:00:05 GMT' }))
        .mockResolvedValueOnce(jsonResponse(200, { data: { id: 'ok' } }));
      await provider.SendSingleMessage(message(), creds());
      expect(sleep).toHaveBeenCalledWith(5000);
    });

    it('does not wait out an excessive Retry-After and reports the throttle', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(429, { errors: [{ title: 'Too many requests' }] }, { 'retry-after': '3600' }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result.Success).toBe(false);
      expect(result.Error).toContain('HTTP 429');
      expect(result.Error).toContain('Retry-After 3600');
      expect(sleep).not.toHaveBeenCalled();
    });

    it('never retries a 5xx without a throttle signal (an SMS must not be sent twice)', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(500, { errors: [{ title: 'Internal error' }] }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result.Success).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('stops after the attempt budget', async () => {
      fetchMock.mockResolvedValue(jsonResponse(429, null, { 'retry-after': '1' }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result.Success).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('redacts the API key from error text and from every log line', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(401, { errors: [{ title: 'Authentication failed', detail: `The key ${API_KEY} is invalid` }] }));
      const rejected = await provider.SendSingleMessage(message(), creds());
      expect(rejected.Error).toContain('[REDACTED]');
      expect(rejected.Error).not.toContain(API_KEY);

      fetchMock.mockRejectedValueOnce(new Error(`connect ECONNREFUSED Authorization: Bearer ${API_KEY}`));
      const thrown = await provider.SendSingleMessage(message(), creds());
      expect(thrown.Error).not.toContain(API_KEY);
      expect(everythingLogged()).not.toContain(API_KEY);
      expect(everythingLogged()).not.toContain('4155550199');
    });
  });

  describe('ReplyToMessage / ForwardMessage', () => {
    const inbound = { data: { id: 'msg-in', direction: 'inbound', from: { phone_number: '+14155550199' }, to: [{ phone_number: '+18005550111' }], text: 'Original', media: [{ url: 'https://media.example/x.jpg' }] } };

    it('replies to the sender from the number that received the original', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, inbound)).mockResolvedValueOnce(jsonResponse(200, { data: { id: 'reply-1' } }));
      const result = await provider.ReplyToMessage({ MessageID: 'msg-in', Message: message({ To: '' }) }, creds());
      expect(result.Success).toBe(true);
      expect(requestOf(0).url).toBe('https://api.telnyx.test/v2/messages/msg-in');
      expect(requestOf(1).body).toMatchObject({ to: '+14155550199', from: '+18005550111', text: 'Hello there' });
    });

    it('forwards text and media to each recipient', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, inbound)).mockResolvedValue(jsonResponse(200, { data: { id: 'fwd' } }));
      const result = await provider.ForwardMessage({ MessageID: 'msg-in', Message: 'FYI', ToRecipients: ['+14155550101', '+14155550102'] }, creds());
      expect(result.Success).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(requestOf(1).body.text).toBe('FYI\n\nForwarded message:\nFrom: +14155550199\nOriginal');
      expect(requestOf(2).body.media_urls).toEqual(['https://media.example/x.jpg']);
    });

    it('reports a missing original', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(404, { errors: [{ title: 'Resource not found' }] }));
      const result = await provider.ReplyToMessage({ MessageID: 'nope', Message: message() }, creds());
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('HTTP 404');
    });
  });

  describe('GetMessages', () => {
    it('explains that Telnyx cannot list messages', async () => {
      const result = await provider.GetMessages({ NumMessages: 10 }, creds());
      expect(result.Success).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('re-fetches messages by id', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: 'a', direction: 'inbound', from: { phone_number: '+1' }, to: [{ phone_number: '+2' }], text: 'x' } }));
      const result = await provider.GetMessages({ NumMessages: 1, ContextData: { MessageIDs: ['a'] } }, creds());
      expect(result.Success).toBe(true);
      expect(result.Messages[0]).toMatchObject({ ExternalSystemRecordID: 'a', Body: 'x', Direction: 'Inbound' });
    });
  });

  describe('subscriptions', () => {
    it('requires an https NotificationUrl', async () => {
      const result = await provider.CreateSubscription({ Identifier: PROFILE_ID, NotificationUrl: 'http://x', ChangeTypes: ['created'], ClientState: 's' }, creds());
      expect(result.Success).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('points a messaging profile webhook at MJ', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: PROFILE_ID, webhook_url: 'https://mj.example/hook' } }));
      const result = await provider.CreateSubscription({ Identifier: PROFILE_ID, NotificationUrl: 'https://mj.example/hook', ChangeTypes: ['created'], ClientState: 's' }, creds());
      expect(result).toMatchObject({ Success: true, SubscriptionID: PROFILE_ID, ExpiresAt: undefined });
      expect(requestOf().init.method).toBe('PATCH');
      expect(requestOf().url).toBe(`https://api.telnyx.test/v2/messaging_profiles/${PROFILE_ID}`);
      expect(requestOf().body).toEqual({ webhook_url: 'https://mj.example/hook', webhook_api_version: '2' });
    });

    it('resolves an E.164 number to its messaging profile first', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(200, { data: [{ id: 'pn', phone_number: '+18005550100', messaging_profile_id: PROFILE_ID }] }))
        .mockResolvedValueOnce(jsonResponse(200, { data: { id: PROFILE_ID } }));
      const result = await provider.CreateSubscription({ Identifier: '+1 (800) 555-0100', NotificationUrl: 'https://mj.example/hook', ChangeTypes: ['created'], ClientState: 's' }, creds());
      expect(result.SubscriptionID).toBe(PROFILE_ID);
      expect(requestOf(0).url).toContain('filter[phone_number]=%2B18005550100');
    });

    it('falls back to the configured profile and errors when there is none', async () => {
      const none = await provider.CreateSubscription({ NotificationUrl: 'https://mj.example/hook', ChangeTypes: ['created'], ClientState: 's' }, creds());
      expect(none.Success).toBe(false);
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: PROFILE_ID } }));
      const configured = await provider.CreateSubscription({ NotificationUrl: 'https://mj.example/hook', ChangeTypes: ['created'], ClientState: 's' }, creds({ messagingProfileId: PROFILE_ID }));
      expect(configured.SubscriptionID).toBe(PROFILE_ID);
    });

    it('reports an unknown number', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: [] }));
      const result = await provider.CreateSubscription({ Identifier: '+18005550100', NotificationUrl: 'https://mj.example/hook', ChangeTypes: ['created'], ClientState: 's' }, creds());
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('No phone number');
    });

    it.each(['555-0199', 'not-a-number', '12345', 'abc/../../x'])('rejects a malformed Identifier %j instead of treating it as a profile id', async (identifier) => {
      const result = await provider.CreateSubscription({ Identifier: identifier, NotificationUrl: 'https://mj.example/hook', ChangeTypes: ['created'], ClientState: 's' }, creds({ defaultCountryCode: '' }));
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/neither a messaging profile ID nor an E\.164 number/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DeleteSubscription clears the webhook and treats 404 as success', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: PROFILE_ID } }));
      expect((await provider.DeleteSubscription({ SubscriptionID: PROFILE_ID }, creds())).Success).toBe(true);
      expect(requestOf().body).toEqual({ webhook_url: null });
      fetchMock.mockResolvedValueOnce(jsonResponse(404, { errors: [{ title: 'Not found' }] }));
      expect((await provider.DeleteSubscription({ SubscriptionID: PROFILE_ID }, creds())).Success).toBe(true);
      fetchMock.mockResolvedValueOnce(jsonResponse(403, { errors: [{ title: 'Forbidden' }] }));
      expect((await provider.DeleteSubscription({ SubscriptionID: PROFILE_ID }, creds())).Success).toBe(false);
    });
  });

  describe('ParseNotification', () => {
    const nowSeconds = () => String(Math.floor(Date.now() / 1000));

    function webhook(payload: object, eventType = 'message.received', timestamp = nowSeconds(), signWith = privateKey): WebhookNotificationInput {
      const rawBody = JSON.stringify({ data: { record_type: 'event', id: 'evt-1', event_type: eventType, occurred_at: '2026-12-30T12:00:00Z', payload }, meta: { attempt: 1 } });
      const signature = sign(null, Buffer.from(`${timestamp}|${rawBody}`), signWith).toString('base64');
      return { RawBody: rawBody, Headers: { 'telnyx-signature-ed25519': signature, 'telnyx-timestamp': timestamp, 'content-type': 'application/json' }, QueryParams: {} };
    }

    const sms = { id: 'msg-in-1', direction: 'inbound', type: 'SMS', messaging_profile_id: PROFILE_ID, from: { phone_number: '+14155550199' }, to: [{ phone_number: '+18005550100' }], text: 'Wake up, agent', received_at: '2026-12-30T12:00:00Z' };

    it('returns an inline, signature-verified inbound SMS', async () => {
      const result = await provider.ParseNotification(webhook(sms), creds());
      expect(result).toMatchObject({ Success: true, SignatureValid: true, SuggestedResponseStatus: 200 });
      const [n] = result.Notifications;
      expect(n).toMatchObject({ Kind: 'message', ChangeType: 'created', MessageIDs: ['msg-in-1'], Identifier: '+18005550100' });
      expect(n.Message).toMatchObject({ From: '+14155550199', To: '+18005550100', Body: 'Wake up, agent', Direction: 'Inbound' });
      expect(n.Message?.ReceivedAt?.toISOString()).toBe('2026-12-30T12:00:00.000Z');
    });

    it('extracts MMS media', async () => {
      const mms = { ...sms, type: 'MMS', text: '', media: [{ url: 'https://media.telnyx.example/1.jpg', content_type: 'image/jpeg', size: 1024 }, { url: '' }] };
      const data = (await provider.ParseNotification(webhook(mms), creds())).Notifications[0].RawData as TelnyxInboundNotificationData;
      expect(data.MessageType).toBe('MMS');
      expect(data.Media).toEqual([{ Url: 'https://media.telnyx.example/1.jpg', ContentType: 'image/jpeg', SizeBytes: 1024 }]);
    });

    it('flags (but still returns) a webhook signed by another key', async () => {
      const other = generateKeyPairSync('ed25519').privateKey;
      const result = await provider.ParseNotification(webhook(sms, 'message.received', nowSeconds(), other), creds());
      expect(result.SignatureValid).toBe(false);
      expect(result.Notifications).toHaveLength(1);
    });

    it('rejects a replayed (stale) webhook', async () => {
      const stale = String(Math.floor(Date.now() / 1000) - 3600);
      expect((await provider.ParseNotification(webhook(sms, 'message.received', stale), creds())).SignatureValid).toBe(false);
    });

    it('fails closed when no public key is configured', async () => {
      expect((await provider.ParseNotification(webhook(sms), creds({ publicKey: '' }))).SignatureValid).toBe(false);
    });

    it('acknowledges non-inbound events without notifications', async () => {
      const result = await provider.ParseNotification(webhook({ ...sms, direction: 'outbound' }, 'message.finalized'), creds());
      expect(result).toMatchObject({ Success: true, SignatureValid: true, Notifications: [] });
    });

    it('falls back to the configured tolerance for a non-finite per-credential tolerance (replays stay rejected)', async () => {
      const stale = String(Math.floor(Date.now() / 1000) - 3600);
      for (const tolerance of [Number.POSITIVE_INFINITY, Number.NaN, -5]) {
        expect((await provider.ParseNotification(webhook(sms, 'message.received', stale), creds({ webhookToleranceSeconds: tolerance }))).SignatureValid).toBe(false);
      }
    });

    it.each([
      ['to is a string', { to: 'x' }],
      ['to holds null / non-objects', { to: [null, 5, 'x', { phone_number: 7 }, { phone_number: '+18005550100' }] }],
      ['media is a string', { media: 'x' }],
      ['media holds null / non-objects', { media: [null, 1, 'x', { url: 5 }, { url: 'https://m.example/1.jpg', content_type: 7, size: '9' }] }],
      ['from is not an object', { from: 'x', text: 42, id: 99, received_at: {} }],
    ])('never throws on hostile pre-auth JSON (%s)', async (_label, hostile) => {
      const result = await provider.ParseNotification(webhook({ ...sms, ...hostile }), creds());
      expect(result.Success).toBe(true);
      expect(result.Notifications).toHaveLength(1);
      const [n] = result.Notifications;
      expect(typeof n.Message?.From).toBe('string');
      expect(typeof n.Message?.Body).toBe('string');
      for (const r of n.Message?.ToRecipients ?? []) expect(typeof r).toBe('string');
      for (const m of (n.RawData as TelnyxInboundNotificationData).Media) {
        expect(typeof m.Url).toBe('string');
        expect(m.ContentType === null || typeof m.ContentType === 'string').toBe(true);
        expect(m.SizeBytes === null || typeof m.SizeBytes === 'number').toBe(true);
      }
    });

    it.each(['null', '"x"', '5', '[1,2]'])('acknowledges (without notifications or throwing) a non-object payload %s', async (payload) => {
      const timestamp = nowSeconds();
      const rawBody = `{"data":{"event_type":"message.received","payload":${payload}}}`;
      const signature = sign(null, Buffer.from(`${timestamp}|${rawBody}`), privateKey).toString('base64');
      const result = await provider.ParseNotification({ RawBody: rawBody, Headers: { 'telnyx-signature-ed25519': signature, 'telnyx-timestamp': timestamp }, QueryParams: {} }, creds());
      expect(result).toMatchObject({ Success: true, Notifications: [] });
    });

    it.each(['', 'not json', '[]', '{"meta":{}}'])('returns 400 for a malformed body %j', async (raw) => {
      const result = await provider.ParseNotification({ RawBody: raw, Headers: {}, QueryParams: {} }, creds());
      expect(result).toMatchObject({ Success: false, SuggestedResponseStatus: 400, Notifications: [] });
    });
  });
});
