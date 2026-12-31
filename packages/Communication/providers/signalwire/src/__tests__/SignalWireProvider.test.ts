/**
 * SignalWireProvider: outbound send (E.164, MMS, DryRun, Retry-After, redaction), list/reply/forward, subscriptions,
 * and inbound ParseNotification with real HMAC signatures. `fetch` is injected; nothing leaves the process.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import type { ProcessedMessage, WebhookNotificationInput } from '@memberjunction/communication-types';

const { logError, logStatus } = vi.hoisted(() => ({ logError: vi.fn(), logStatus: vi.fn() }));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, LogError: logError, LogStatus: logStatus };
});

vi.mock('../config', () => ({
  SIGNALWIRE_PROJECT_ID: '',
  SIGNALWIRE_API_TOKEN: '',
  SIGNALWIRE_SPACE_URL: '',
  SIGNALWIRE_PHONE_NUMBER: '',
  SIGNALWIRE_SIGNING_KEY: '',
  SIGNALWIRE_DEFAULT_COUNTRY_CODE: '',
}));

import { MAX_SIGNALWIRE_MEDIA_ITEMS, NormalizeSpaceHost, SignalWireProvider, type SignalWireCredentials } from '../SignalWireProvider';
import type { SignalWireInboundNotificationData } from '../SignalWireTypes';

const PROJECT = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'PTsecretapitoken0123456789';
const SIGNING_KEY = 'PSKsigningkey0123456789';
const NUMBER_SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const API = `https://example.signalwire.com/api/laml/2010-04-01/Accounts/${PROJECT}`;
const BASIC = Buffer.from(`${PROJECT}:${TOKEN}`).toString('base64');

const creds = (over: Partial<SignalWireCredentials> = {}): SignalWireCredentials => ({
  projectId: PROJECT,
  apiToken: TOKEN,
  spaceUrl: 'https://example.signalwire.com/',
  phoneNumber: '+18005550100',
  signingKey: SIGNING_KEY,
  defaultCountryCode: '1',
  disableEnvironmentFallback: true,
  ...over,
});

function jsonResponse(status: number, body: object | null, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function message(over: Partial<ProcessedMessage> = {}): ProcessedMessage {
  return { To: '415.555.0199', From: '', ProcessedBody: 'Hello there', ContextData: {}, ...over } as ProcessedMessage;
}

function everythingLogged(): string {
  return [...logError.mock.calls, ...logStatus.mock.calls].map((c) => c.map((a: unknown) => String(a)).join(' ')).join('\n');
}

describe('NormalizeSpaceHost', () => {
  it.each([
    ['example.signalwire.com', 'example.signalwire.com'],
    ['https://Example.SignalWire.com/', 'example.signalwire.com'],
    ['https://example.signalwire.com/api/laml', 'example.signalwire.com'],
    ['evil.example.com', ''],
    ['signalwire.com.evil.example', ''],
    ['.signalwire.com', ''],
    ['', ''],
  ])('%j → %j', (input, expected) => {
    expect(NormalizeSpaceHost(input)).toBe(expected);
  });
});

describe('SignalWireProvider', () => {
  let provider: SignalWireProvider;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new SignalWireProvider();
    fetchMock = vi.fn<typeof fetch>();
    sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    provider.RetryOptions = { FetchImpl: fetchMock, Sleep: sleep };
  });

  const requestOf = (call = 0) => {
    const [url, init] = fetchMock.mock.calls[call];
    return { url: String(url), init: init as RequestInit, form: new URLSearchParams(String(init?.body ?? '')) };
  };

  it('declares inline, non-expiring, managed subscriptions', () => {
    expect(provider.GetSubscriptionCapabilities()).toMatchObject({ DeliversPayloadInline: true, SupportsSubscriptionManagement: true, MaxLifetimeMinutes: undefined });
    expect(provider.getSupportedOperations()).toEqual(expect.arrayContaining(['SendSingleMessage', 'GetMessages', 'ParseNotification', 'CreateSubscription', 'DeleteSubscription']));
  });

  describe('SendSingleMessage', () => {
    it('posts form-encoded To/From/Body with Basic auth to the space Compatibility API', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(201, { sid: 'SM-1', status: 'queued' }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result).toMatchObject({ Success: true, ProviderMessageID: 'SM-1' });
      const req = requestOf();
      expect(req.url).toBe(`${API}/Messages.json`);
      expect((req.init.headers as Record<string, string>).Authorization).toBe(`Basic ${BASIC}`);
      expect(Object.fromEntries(req.form)).toEqual({ To: '+14155550199', From: '+18005550100', Body: 'Hello there' });
    });

    it('sends each MMS media URL as a repeated MediaUrl', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(201, { sid: 'MM-1' }));
      await provider.SendSingleMessage(message({ ProcessedBody: '', ContextData: { mediaUrls: ['https://a.example/1.png', 'https://a.example/2.png', 'ftp://nope'] } }), creds());
      expect(requestOf().form.getAll('MediaUrl')).toEqual(['https://a.example/1.png', 'https://a.example/2.png']);
      expect(requestOf().form.has('Body')).toBe(false);
    });

    it('refuses a Space URL outside signalwire.com so credentials never go elsewhere', async () => {
      const result = await provider.SendSingleMessage(message(), creds({ spaceUrl: 'https://attacker.example' }));
      expect(result.Success).toBe(false);
      expect(result.Error).toContain('spaceUrl');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects a non-E.164 recipient without calling SignalWire', async () => {
      const result = await provider.SendSingleMessage(message({ To: '5550199' }), creds({ defaultCountryCode: '' }));
      expect(result.Error).toContain('not a valid E.164');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DryRun never calls SignalWire', async () => {
      expect(await provider.SendSingleMessage(message({ DryRun: true }), creds())).toMatchObject({ Success: true, DryRun: true });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('honors Retry-After on 429', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(429, { code: 20429, message: 'Too Many Requests' }, { 'retry-after': '1' }))
        .mockResolvedValueOnce(jsonResponse(201, { sid: 'SM-2' }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result.ProviderMessageID).toBe('SM-2');
      expect(sleep).toHaveBeenCalledWith(1000);
    });

    it('does not retry a 500', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(500, { message: 'boom' }));
      expect((await provider.SendSingleMessage(message(), creds())).Success).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('redacts the token, signing key and Basic credential from errors and logs', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(401, { code: 20003, message: `Authenticate failed for ${TOKEN} / ${BASIC}` }));
      const result = await provider.SendSingleMessage(message(), creds());
      expect(result.Error).toContain('HTTP 401');
      expect(result.Error).not.toContain(TOKEN);
      expect(result.Error).not.toContain(BASIC);
      fetchMock.mockRejectedValueOnce(new Error(`socket hang up (Authorization: Basic ${BASIC}; key ${SIGNING_KEY})`));
      const thrown = await provider.SendSingleMessage(message(), creds());
      expect(thrown.Error).not.toContain(BASIC);
      expect(thrown.Error).not.toContain(SIGNING_KEY);
      const logged = everythingLogged();
      for (const secret of [TOKEN, BASIC, SIGNING_KEY, '4155550199']) {
        expect(logged).not.toContain(secret);
      }
    });
  });

  describe('GetMessages / ReplyToMessage / ForwardMessage', () => {
    it('lists messages filtered by recipient', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ sid: 'SM-a', from: '+14155550199', to: '+18005550100', body: 'hi', direction: 'inbound', date_sent: 'Wed, 30 Dec 2026 12:00:00 +0000' }] }));
      const result = await provider.GetMessages({ NumMessages: 5, Identifier: '(800) 555-0100' }, creds());
      expect(requestOf().url).toBe(`${API}/Messages.json?To=%2B18005550100&PageSize=5`);
      expect(result.Messages[0]).toMatchObject({ ExternalSystemRecordID: 'SM-a', Body: 'hi', Direction: 'Inbound' });
      expect(result.Messages[0].SentAt?.toISOString()).toBe('2026-12-30T12:00:00.000Z');
    });

    it('replies to the sender from the number that received the original', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(200, { sid: 'SM-in', from: '+14155550199', to: '+18005550111', direction: 'inbound', body: 'q' }))
        .mockResolvedValueOnce(jsonResponse(201, { sid: 'SM-reply' }));
      const result = await provider.ReplyToMessage({ MessageID: 'SM-in', Message: message({ To: '' }) }, creds());
      expect(result.Success).toBe(true);
      expect(requestOf(0).url).toBe(`${API}/Messages/SM-in.json`);
      expect(Object.fromEntries(requestOf(1).form)).toMatchObject({ To: '+14155550199', From: '+18005550111' });
    });

    it('replies to the recipient of an outbound original', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(200, { sid: 'SM-out', from: '+18005550100', to: '+14155550123', direction: 'outbound-api' }))
        .mockResolvedValueOnce(jsonResponse(201, { sid: 'SM-reply' }));
      await provider.ReplyToMessage({ MessageID: 'SM-out', Message: message({ To: '' }) }, creds());
      expect(requestOf(1).form.get('To')).toBe('+14155550123');
    });

    it('forwards to every recipient', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { sid: 'SM-in', from: '+14155550199', body: 'orig' })).mockResolvedValue(jsonResponse(201, { sid: 'fwd' }));
      const result = await provider.ForwardMessage({ MessageID: 'SM-in', ToRecipients: ['+14155550101', '+14155550102'] }, creds());
      expect(result.Success).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(requestOf(2).form.get('Body')).toBe('Forwarded message:\nFrom: +14155550199\norig');
    });
  });

  describe('subscriptions', () => {
    const sub = (Identifier: string, NotificationUrl = 'https://mj.example/hook') => ({ Identifier, NotificationUrl, ChangeTypes: ['created' as const], ClientState: 's' });

    it('looks the number up and points its SmsUrl at MJ', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(200, { incoming_phone_numbers: [{ sid: NUMBER_SID, phone_number: '+18005550100' }] }))
        .mockResolvedValueOnce(jsonResponse(200, { sid: NUMBER_SID, sms_url: 'https://mj.example/hook' }));
      const result = await provider.CreateSubscription(sub('+18005550100'), creds());
      expect(result).toMatchObject({ Success: true, SubscriptionID: NUMBER_SID, ExpiresAt: undefined });
      expect(requestOf(0).url).toBe(`${API}/IncomingPhoneNumbers.json?PhoneNumber=%2B18005550100`);
      expect(requestOf(1).url).toBe(`${API}/IncomingPhoneNumbers/${NUMBER_SID}.json`);
      expect(Object.fromEntries(requestOf(1).form)).toEqual({ SmsUrl: 'https://mj.example/hook', SmsMethod: 'POST' });
    });

    it('uses a SID verbatim', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { sid: NUMBER_SID }));
      await provider.CreateSubscription(sub(NUMBER_SID), creds());
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('validates inputs before any call', async () => {
      expect((await provider.CreateSubscription(sub(''), creds())).Success).toBe(false);
      expect((await provider.CreateSubscription(sub('+18005550100', 'http://insecure'), creds())).Success).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reports an unknown number', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { incoming_phone_numbers: [] }));
      expect((await provider.CreateSubscription(sub('+18005550100'), creds())).ErrorMessage).toContain('No phone number');
    });

    it('DeleteSubscription clears SmsUrl and is idempotent on 404', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { sid: NUMBER_SID }));
      expect((await provider.DeleteSubscription({ SubscriptionID: NUMBER_SID }, creds())).Success).toBe(true);
      expect(requestOf().form.get('SmsUrl')).toBe('');
      fetchMock.mockResolvedValueOnce(jsonResponse(404, { code: 20404, message: 'Not found' }));
      expect((await provider.DeleteSubscription({ SubscriptionID: NUMBER_SID }, creds())).Success).toBe(true);
      fetchMock.mockResolvedValueOnce(jsonResponse(401, { message: 'no' }));
      expect((await provider.DeleteSubscription({ SubscriptionID: NUMBER_SID }, creds())).Success).toBe(false);
    });
  });

  describe('ParseNotification', () => {
    const URL_PUBLIC = 'https://mj.example.com/webhooks/sms/signalwire';

    function signed(params: Record<string, string>, key = SIGNING_KEY, url = URL_PUBLIC): WebhookNotificationInput {
      const rawBody = new URLSearchParams(params).toString();
      const data = url + Object.keys(params).sort().map((k) => `${k}${params[k]}`).join('');
      const signature = createHmac('sha1', key).update(data).digest('base64');
      return { RawBody: rawBody, Headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-signalwire-signature': signature }, QueryParams: {}, RequestUrl: url };
    }

    const inboundSms = { MessageSid: 'SM-in-1', AccountSid: PROJECT, From: '+14155550199', To: '+18005550100', Body: 'Wake up, agent', NumMedia: '0', SmsStatus: 'received' };

    it('returns an inline, signature-verified inbound SMS', async () => {
      const result = await provider.ParseNotification(signed(inboundSms), creds());
      expect(result).toMatchObject({ Success: true, SignatureValid: true, SuggestedResponseStatus: 200 });
      expect(result.Notifications[0]).toMatchObject({ Kind: 'message', ChangeType: 'created', MessageIDs: ['SM-in-1'], Identifier: '+18005550100' });
      expect(result.Notifications[0].Message).toMatchObject({ From: '+14155550199', Body: 'Wake up, agent', Direction: 'Inbound' });
    });

    it('extracts MMS media', async () => {
      const mms = { ...inboundSms, Body: '', NumMedia: '2', MediaUrl0: 'https://files.example/0.jpg', MediaContentType0: 'image/jpeg', MediaUrl1: 'https://files.example/1.gif', MediaContentType1: 'image/gif' };
      const data = (await provider.ParseNotification(signed(mms), creds())).Notifications[0].RawData as SignalWireInboundNotificationData;
      expect(data.Media).toEqual([
        { Url: 'https://files.example/0.jpg', ContentType: 'image/jpeg' },
        { Url: 'https://files.example/1.gif', ContentType: 'image/gif' },
      ]);
    });

    it('caps a hostile NumMedia pre-auth instead of looping on it (no event-loop DoS)', async () => {
      const started = Date.now();
      for (const numMedia of ['9007199254740991', '1000000000', '1e9', 'Infinity']) {
        const forged = await provider.ParseNotification(signed({ ...inboundSms, NumMedia: numMedia, MediaUrl0: 'https://files.example/0.jpg' }, 'wrong-key'), creds());
        expect(forged.SignatureValid).toBe(false);
        expect((forged.Notifications[0].RawData as SignalWireInboundNotificationData).Media.length).toBeLessThanOrEqual(MAX_SIGNALWIRE_MEDIA_ITEMS);
      }
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it.each(['-5', 'NaN', 'abc', '', '2.5', ' 3'])('treats a non-integer or negative NumMedia %j as no media', async (numMedia) => {
      const data = (await provider.ParseNotification(signed({ ...inboundSms, NumMedia: numMedia, MediaUrl0: 'https://files.example/0.jpg' }), creds())).Notifications[0]
        .RawData as SignalWireInboundNotificationData;
      expect(data.Media).toEqual([]);
    });

    it('reads at most MAX_SIGNALWIRE_MEDIA_ITEMS media even when more are declared and present', async () => {
      const params: Record<string, string> = { ...inboundSms, NumMedia: '25' };
      for (let i = 0; i < 25; i++) params[`MediaUrl${i}`] = `https://files.example/${i}.jpg`;
      const data = (await provider.ParseNotification(signed(params), creds())).Notifications[0].RawData as SignalWireInboundNotificationData;
      expect(data.Media).toHaveLength(MAX_SIGNALWIRE_MEDIA_ITEMS);
    });

    it('flags (but still returns) a forged or tampered webhook', async () => {
      const forged = await provider.ParseNotification(signed(inboundSms, 'wrong-key'), creds());
      expect(forged.SignatureValid).toBe(false);
      expect(forged.Notifications).toHaveLength(1);
      const tampered = signed(inboundSms);
      tampered.RawBody = tampered.RawBody.replace('Wake', 'Fake');
      expect((await provider.ParseNotification(tampered, creds())).SignatureValid).toBe(false);
    });

    it('rejects a signature computed for the internal (non-public) URL', async () => {
      const input = signed(inboundSms, SIGNING_KEY, 'http://localhost:4000/webhooks/sms/signalwire');
      input.RequestUrl = URL_PUBLIC;
      expect((await provider.ParseNotification(input, creds())).SignatureValid).toBe(false);
    });

    it('fails closed without a signing key', async () => {
      expect((await provider.ParseNotification(signed(inboundSms), creds({ signingKey: '' }))).SignatureValid).toBe(false);
    });

    it('acknowledges status callbacks without notifications', async () => {
      const result = await provider.ParseNotification(signed({ MessageSid: 'SM-out', MessageStatus: 'delivered', SmsStatus: 'delivered', To: '+14155550199', From: '+18005550100' }), creds());
      expect(result).toMatchObject({ Success: true, SignatureValid: true, Notifications: [] });
    });

    it.each([
      ['', 'application/x-www-form-urlencoded'],
      ['{"a":1}', 'application/json'],
      ['{"a":1}', 'application/x-www-form-urlencoded'],
    ])('returns 400 for body %j (%s)', async (raw, contentType) => {
      const result = await provider.ParseNotification({ RawBody: raw, Headers: { 'content-type': contentType }, QueryParams: {} }, creds());
      expect(result).toMatchObject({ Success: false, SuggestedResponseStatus: 400, Notifications: [] });
    });
  });
});
