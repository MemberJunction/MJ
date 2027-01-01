import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Message, ProcessedMessage } from '@memberjunction/communication-types';

function createProcessedMessage(init: {
  To: string;
  Subject?: string;
  Body?: string;
  ContextData?: Record<string, unknown>;
}): ProcessedMessage {
  const m = new Message();
  m.To = init.To;
  m.Subject = init.Subject ?? '';
  m.Body = init.Body ?? '';
  m.ContextData = init.ContextData;
  return Object.assign(m, {
    ProcessedSubject: init.Subject ?? '',
    ProcessedBody: init.Body ?? '',
    ProcessedHTMLBody: '',
  }) as unknown as ProcessedMessage;
}
import {
  IsWebPushSubscriptionExpiredError,
  WEB_PUSH_ERROR_SUBSCRIPTION_EXPIRED,
  WebPushProvider,
  type WebPushCredentials,
} from '../WebPushProvider';
import {
  AssertPublicResolvedPushHost,
  DecodeBase64Url,
  EncodeBase64Url,
  ValidateWebPushEndpointUrl,
} from '../vapid';

function generateP256KeyPair() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    ecdh,
    publicKey: EncodeBase64Url(ecdh.getPublicKey()),
    privateKey: EncodeBase64Url(ecdh.getPrivateKey()),
  };
}

function decryptAes128GcmPayload(
  encrypted: Uint8Array,
  subscriberEcdh: ReturnType<typeof createECDH>,
  authSecret: Buffer,
): string {
  const buf = Buffer.from(encrypted);
  const salt = buf.subarray(0, 16);
  const idLen = buf[20];
  const asPublic = buf.subarray(21, 21 + idLen);
  const ciphertextWithTag = buf.subarray(21 + idLen);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);

  const ecdhSecret = subscriberEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), subscriberEcdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // Strip trailing 0x02 delimiter
  expect(decrypted[decrypted.length - 1]).toBe(0x02);
  return decrypted.subarray(0, decrypted.length - 1).toString('utf8');
}

describe('WebPushProvider (RFC 8291 + RFC 8292)', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let provider: WebPushProvider;

  beforeEach(() => {
    provider = new WebPushProvider();
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('encrypts payload with aes128gcm and signs a valid ES256 VAPID JWT that verifies round-trip', async () => {
    const vapid = generateP256KeyPair();
    const subscriber = generateP256KeyPair();
    const authSecret = randomBytes(16);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/example-subscription-token-123';

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 201 }));

    const msg = createProcessedMessage({
      To: endpoint,
      Subject: 'Agent Approval Needed',
      Body: 'Review Q4 budget proposal',
      ContextData: {
        webPushSubscription: JSON.stringify({
          endpoint,
          keys: {
            p256dh: subscriber.publicKey,
            auth: EncodeBase64Url(authSecret),
          },
        }),
        pushPriority: 'high',
        pushData: {
          notificationId: '11111111-1111-4111-8111-111111111111',
          inboxUrl: 'https://app.example.com/app/inbox?notification=11111111-1111-4111-8111-111111111111',
        },
      },
    });

    const creds: WebPushCredentials = {
      subject: 'mailto:alerts@memberjunction.com',
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      ttlSeconds: 3600,
      disableEnvironmentFallback: true,
      skipDnsVerification: true,
    };

    const res = await provider.SendSingleMessage(msg, creds);
    expect(res.Success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(endpoint);
    expect(init.redirect).toBe('manual');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers['Urgency']).toBe('high');
    expect(headers['TTL']).toBe('3600');

    // Verify ES256 VAPID JWT signature against VAPID public key
    const authMatch = /^vapid t=([^,]+), k=(.+)$/.exec(headers['Authorization']);
    expect(authMatch).not.toBeNull();
    const jwt = authMatch![1];
    expect(authMatch![2]).toBe(vapid.publicKey);
    const [hdrB64, payB64, sigB64] = jwt.split('.');
    const vapidPubBytes = DecodeBase64Url(vapid.publicKey);
    const pubKeyObj = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: EncodeBase64Url(vapidPubBytes.subarray(1, 33)),
        y: EncodeBase64Url(vapidPubBytes.subarray(33, 65)),
      },
      format: 'jwk',
    });
    const verified = verify(
      'sha256',
      Buffer.from(`${hdrB64}.${payB64}`, 'utf8'),
      { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
      DecodeBase64Url(sigB64),
    );
    expect(verified).toBe(true);
    const jwtPayload = JSON.parse(DecodeBase64Url(payB64).toString('utf8')) as { aud: string; sub: string };
    expect(jwtPayload.aud).toBe('https://fcm.googleapis.com');
    expect(jwtPayload.sub).toBe('mailto:alerts@memberjunction.com');

    // Decrypt aes128gcm ciphertext with subscriber private key + auth secret
    const decrypted = decryptAes128GcmPayload(init.body as Uint8Array, subscriber.ecdh, authSecret);
    const parsedPayload = JSON.parse(decrypted) as Record<string, unknown>;
    expect(parsedPayload.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(parsedPayload.title).toBe('Agent Approval Needed');
    expect(parsedPayload.body).toBe('Review Q4 budget proposal');
    expect(parsedPayload.tag).toBe('mj-notif:11111111-1111-4111-8111-111111111111');
    expect(parsedPayload.url).toBe('https://app.example.com/app/inbox?notification=11111111-1111-4111-8111-111111111111');
  });

  it('classifies HTTP 404 and 410 Gone as WebPushSubscriptionExpired for automatic device deactivation', async () => {
    const vapid = generateP256KeyPair();
    const subscriber = generateP256KeyPair();
    const endpoint = 'https://updates.push.services.mozilla.com/wpush/v2/expired-sub';
    const creds: WebPushCredentials = {
      subject: 'mailto:alerts@memberjunction.com',
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      disableEnvironmentFallback: true,
      skipDnsVerification: true,
    };

    for (const status of [404, 410]) {
      fetchMock.mockResolvedValueOnce(new Response('Gone', { status }));
      const msg = createProcessedMessage({
        To: endpoint,
        Subject: 'Test',
        Body: 'Body',
        ContextData: {
          webPushSubscription: { endpoint, keys: { p256dh: subscriber.publicKey, auth: EncodeBase64Url(randomBytes(16)) } },
        },
      });
      const res = await provider.SendSingleMessage(msg, creds);
      expect(res.Success).toBe(false);
      expect(res.Error).toContain(WEB_PUSH_ERROR_SUBSCRIPTION_EXPIRED);
      expect(IsWebPushSubscriptionExpiredError(res.Error)).toBe(true);
    }
  });

  it('fails closed when VAPID credentials are missing or endpoint violates SSRF rules', async () => {
    const msg = createProcessedMessage({
      To: 'https://fcm.googleapis.com/fcm/send/abc',
      Subject: 'Test',
      Body: 'Body',
    });

    const missingCredsRes = await provider.SendSingleMessage(msg, { disableEnvironmentFallback: true });
    expect(missingCredsRes.Success).toBe(false);
    expect(missingCredsRes.Error).toMatch(/VAPID credentials/i);
    expect(fetchMock).not.toHaveBeenCalled();

    expect(() => ValidateWebPushEndpointUrl('http://fcm.googleapis.com/send')).toThrow(/https/i);
    expect(() => ValidateWebPushEndpointUrl('https://127.0.0.1/push')).toThrow(/not permitted/i);
    expect(() => ValidateWebPushEndpointUrl('https://169.254.169.254/latest/meta-data')).toThrow(/not permitted/i);
    expect(() => ValidateWebPushEndpointUrl('https://localhost/push')).toThrow(/not permitted/i);
    expect(() => ValidateWebPushEndpointUrl('https://evil.example.com/push')).toThrow(/allowed push service domain/i);
    expect(() => ValidateWebPushEndpointUrl('https://[::ffff:127.0.0.1]/push')).toThrow(/not permitted/i);
    expect(() => ValidateWebPushEndpointUrl('https://[64:ff9b::1]/push')).toThrow(/not permitted/i);
  });

  it('rejects 3xx redirect responses and non-public DNS resolutions (Opus P1-2 SSRF defense)', async () => {
    const vapid = generateP256KeyPair();
    const subscriber = generateP256KeyPair();
    const endpoint = 'https://fcm.googleapis.com/fcm/send/redirect-target';

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { Location: 'http://169.254.169.254/latest/meta-data' } }),
    );

    const msg = createProcessedMessage({
      To: endpoint,
      Subject: 'Test',
      Body: 'Body',
      ContextData: {
        webPushSubscription: { endpoint, keys: { p256dh: subscriber.publicKey, auth: EncodeBase64Url(randomBytes(16)) } },
      },
    });

    const res = await provider.SendSingleMessage(msg, {
      subject: 'mailto:alerts@memberjunction.com',
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      disableEnvironmentFallback: true,
      skipDnsVerification: true,
    });
    expect(res.Success).toBe(false);
    expect(res.Error).toMatch(/disallowed redirect/i);

    await expect(
      AssertPublicResolvedPushHost('fcm.googleapis.com', (async () => [
        { address: '10.0.0.1', family: 4 },
      ]) as unknown as Parameters<typeof AssertPublicResolvedPushHost>[1]),
    ).rejects.toThrow(/non-public IPv4/i);

    await expect(
      AssertPublicResolvedPushHost('fcm.googleapis.com', (async () => [
        { address: '::ffff:127.0.0.1', family: 6 },
      ]) as unknown as Parameters<typeof AssertPublicResolvedPushHost>[1]),
    ).rejects.toThrow(/non-public IPv6/i);

    await expect(
      AssertPublicResolvedPushHost('fcm.googleapis.com', (async () => [
        { address: '142.250.80.46', family: 4 },
      ]) as unknown as Parameters<typeof AssertPublicResolvedPushHost>[1]),
    ).resolves.toBeUndefined();
  });

  it('compacts oversized titles, bodies, and resourceConfiguration so encrypted payloads stay under 3993 bytes', async () => {
    const vapid = generateP256KeyPair();
    const subscriber = generateP256KeyPair();
    const authSecret = randomBytes(16);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/oversized-payload';

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 201 }));

    const msg = createProcessedMessage({
      To: endpoint,
      Subject: 'T'.repeat(500),
      Body: 'B'.repeat(5000),
      ContextData: {
        webPushSubscription: { endpoint, keys: { p256dh: subscriber.publicKey, auth: EncodeBase64Url(authSecret) } },
        pushData: {
          notificationId: '11111111-1111-4111-8111-111111111111',
          inboxUrl: '/app/inbox?notification=11111111-1111-4111-8111-111111111111',
          resourceConfiguration: { hugeBlob: 'X'.repeat(8000) },
        },
      },
    });

    const res = await provider.SendSingleMessage(msg, {
      subject: 'mailto:alerts@memberjunction.com',
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      disableEnvironmentFallback: true,
      skipDnsVerification: true,
    });
    expect(res.Success).toBe(true);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const decrypted = decryptAes128GcmPayload(init.body as Uint8Array, subscriber.ecdh, authSecret);
    const parsed = JSON.parse(decrypted) as { title: string; body: string; data: Record<string, unknown> };
    expect(parsed.title.length).toBeLessThanOrEqual(200);
    expect(parsed.body.length).toBeLessThanOrEqual(1200);
    expect(parsed.data).not.toHaveProperty('resourceConfiguration');
  });
});
