import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { VerifyTelnyxWebhookSignature, type TelnyxSignatureInput } from '../TelnyxWebhookVerifier';

const NOW = 1_767_000_000;
const TOLERANCE = 300;
const BODY = JSON.stringify({ data: { event_type: 'message.received', id: 'evt-1', payload: { id: 'msg-1', text: 'hi' } } });

function keyPair(): { privateKey: KeyObject; rawPublicKeyBase64: string; pem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return {
    privateKey,
    rawPublicKeyBase64: spki.subarray(spki.length - 32).toString('base64'),
    pem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
  };
}

function signBody(privateKey: KeyObject, timestamp: string, body: string | Buffer): string {
  const payload = Buffer.concat([Buffer.from(`${timestamp}|`), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
  return sign(null, payload, privateKey).toString('base64');
}

function input(over: Partial<TelnyxSignatureInput>): TelnyxSignatureInput {
  return { RawBody: BODY, Signature: '', Timestamp: String(NOW), PublicKey: '', ToleranceSeconds: TOLERANCE, NowSeconds: NOW, ...over };
}

describe('VerifyTelnyxWebhookSignature', () => {
  const keys = keyPair();
  const goodSig = signBody(keys.privateKey, String(NOW), BODY);

  it('accepts a genuine signature with the raw base64 public key Telnyx shows', () => {
    expect(VerifyTelnyxWebhookSignature(input({ Signature: goodSig, PublicKey: keys.rawPublicKeyBase64 }))).toEqual({ Valid: true });
  });

  it('accepts a PEM public key', () => {
    expect(VerifyTelnyxWebhookSignature(input({ Signature: goodSig, PublicKey: keys.pem })).Valid).toBe(true);
  });

  it('verifies against the raw body bytes when the transport kept them', () => {
    const bytes = Buffer.from('{"data":{"payload":{"text":"café"}}}', 'utf8');
    const sig = signBody(keys.privateKey, String(NOW), bytes);
    expect(VerifyTelnyxWebhookSignature(input({ RawBody: 'ignored', RawBodyBuffer: new Uint8Array(bytes), Signature: sig, PublicKey: keys.rawPublicKeyBase64 })).Valid).toBe(true);
  });

  it('rejects a tampered body', () => {
    const result = VerifyTelnyxWebhookSignature(input({ RawBody: BODY.replace('hi', 'pay me'), Signature: goodSig, PublicKey: keys.rawPublicKeyBase64 }));
    expect(result).toEqual({ Valid: false, Reason: 'signature-mismatch' });
  });

  it('rejects a tampered timestamp (the timestamp is part of the signed payload)', () => {
    const result = VerifyTelnyxWebhookSignature(input({ Timestamp: String(NOW + 1), Signature: goodSig, PublicKey: keys.rawPublicKeyBase64 }));
    expect(result.Reason).toBe('signature-mismatch');
  });

  it('rejects a signature made by a different key', () => {
    const other = keyPair();
    const result = VerifyTelnyxWebhookSignature(input({ Signature: signBody(other.privateKey, String(NOW), BODY), PublicKey: keys.rawPublicKeyBase64 }));
    expect(result.Reason).toBe('signature-mismatch');
  });

  it('rejects a stale timestamp even when the signature is genuine (replay)', () => {
    const old = String(NOW - TOLERANCE - 1);
    const result = VerifyTelnyxWebhookSignature(input({ Timestamp: old, Signature: signBody(keys.privateKey, old, BODY), PublicKey: keys.rawPublicKeyBase64 }));
    expect(result).toEqual({ Valid: false, Reason: 'stale-timestamp' });
  });

  it('rejects a timestamp too far in the future', () => {
    const future = String(NOW + TOLERANCE + 1);
    const result = VerifyTelnyxWebhookSignature(input({ Timestamp: future, Signature: signBody(keys.privateKey, future, BODY), PublicKey: keys.rawPublicKeyBase64 }));
    expect(result.Reason).toBe('stale-timestamp');
  });

  it('accepts a timestamp exactly at the edge of the window', () => {
    const edge = String(NOW - TOLERANCE);
    expect(VerifyTelnyxWebhookSignature(input({ Timestamp: edge, Signature: signBody(keys.privateKey, edge, BODY), PublicKey: keys.rawPublicKeyBase64 })).Valid).toBe(true);
  });

  it.each([
    [{ PublicKey: '' }, 'missing-public-key'],
    [{ PublicKey: 'not-a-key' }, 'invalid-public-key'],
    [{ Signature: '' }, 'missing-signature'],
    [{ Signature: '!!!not base64!!!' }, 'invalid-signature-encoding'],
    [{ Signature: Buffer.from('short').toString('base64') }, 'invalid-signature-encoding'],
    [{ Timestamp: '' }, 'missing-timestamp'],
    [{ Timestamp: '12abc' }, 'invalid-timestamp'],
  ] as const)('fails closed on %o (%s)', (over, reason) => {
    const base = { Signature: goodSig, PublicKey: keys.rawPublicKeyBase64 };
    expect(VerifyTelnyxWebhookSignature(input({ ...base, ...over }))).toEqual({ Valid: false, Reason: reason });
  });

  it.each([
    [{ ToleranceSeconds: Number.NaN }],
    [{ ToleranceSeconds: Number.POSITIVE_INFINITY }],
    [{ ToleranceSeconds: -1 }],
    [{ NowSeconds: Number.NaN }],
    [{ NowSeconds: Number.POSITIVE_INFINITY }],
  ] as const)('fails closed (no replay window bypass) on non-finite or negative clock settings %o', (over) => {
    const ancient = '1000';
    const base = { Timestamp: ancient, Signature: signBody(keys.privateKey, ancient, BODY), PublicKey: keys.rawPublicKeyBase64 };
    expect(VerifyTelnyxWebhookSignature(input({ ...base, ...over }))).toEqual({ Valid: false, Reason: 'invalid-tolerance' });
  });

  it('fails closed on a timestamp too large to compare exactly', () => {
    const huge = '9'.repeat(400);
    const result = VerifyTelnyxWebhookSignature(input({ Timestamp: huge, Signature: signBody(keys.privateKey, huge, BODY), PublicKey: keys.rawPublicKeyBase64 }));
    expect(result.Valid).toBe(false);
  });

  it('rejects a non-Ed25519 public key', () => {
    const { publicKey } = generateKeyPairSync('x25519');
    const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    expect(VerifyTelnyxWebhookSignature(input({ Signature: goodSig, PublicKey: der })).Reason).toBe('invalid-public-key');
  });
});
