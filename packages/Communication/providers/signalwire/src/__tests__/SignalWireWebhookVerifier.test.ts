import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { FormSignatureData, IsJsonContentType, SafeEqual, UrlVariants, VerifySignalWireWebhookSignature } from '../SignalWireWebhookVerifier';

const KEY = 'PSK_test_signing_key_value';
const URL_PUBLIC = 'https://mj.example.com/webhooks/sms/signalwire?tenant=a';
const FORM = 'To=%2B18005550100&From=%2B14155550199&Body=Hello+world&MessageSid=abc&NumMedia=0&SmsStatus=received';

/** The spec, spelled out independently of the implementation: url + each name+value sorted by name, HMAC-SHA1, base64. */
function expectedFormSignature(key: string, url: string): string {
  const data = url + 'BodyHello world' + 'From+14155550199' + 'MessageSidabc' + 'NumMedia0' + 'SmsStatusreceived' + 'To+18005550100';
  return createHmac('sha1', key).update(data).digest('base64');
}

const formHeaders = (signature: string) => ({ 'content-type': 'application/x-www-form-urlencoded', 'x-signalwire-signature': signature });

describe('VerifySignalWireWebhookSignature', () => {
  it('accepts a genuine form-encoded (Compatibility) signature', () => {
    const result = VerifySignalWireWebhookSignature({ RawBody: FORM, Headers: formHeaders(expectedFormSignature(KEY, URL_PUBLIC)), RequestUrl: URL_PUBLIC, SigningKey: KEY });
    expect(result).toEqual({ Valid: true, Scheme: 'form-sha1' });
  });

  it('accepts the Twilio-named header on Compatibility deliveries', () => {
    const headers = { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': expectedFormSignature(KEY, URL_PUBLIC) };
    expect(VerifySignalWireWebhookSignature({ RawBody: FORM, Headers: headers, RequestUrl: URL_PUBLIC, SigningKey: KEY }).Valid).toBe(true);
  });

  it('is independent of parameter order in the body', () => {
    const reordered = 'SmsStatus=received&NumMedia=0&MessageSid=abc&Body=Hello+world&From=%2B14155550199&To=%2B18005550100';
    expect(VerifySignalWireWebhookSignature({ RawBody: reordered, Headers: formHeaders(expectedFormSignature(KEY, URL_PUBLIC)), RequestUrl: URL_PUBLIC, SigningKey: KEY }).Valid).toBe(true);
  });

  it('rejects a tampered parameter', () => {
    const tampered = FORM.replace('Hello+world', 'Wire+money');
    expect(VerifySignalWireWebhookSignature({ RawBody: tampered, Headers: formHeaders(expectedFormSignature(KEY, URL_PUBLIC)), RequestUrl: URL_PUBLIC, SigningKey: KEY }))
      .toEqual({ Valid: false, Reason: 'signature-mismatch' });
  });

  it('rejects the wrong URL scheme (http vs https) and a wrong host', () => {
    const sig = expectedFormSignature(KEY, URL_PUBLIC);
    expect(VerifySignalWireWebhookSignature({ RawBody: FORM, Headers: formHeaders(sig), RequestUrl: URL_PUBLIC.replace('https', 'http'), SigningKey: KEY }).Valid).toBe(false);
    expect(VerifySignalWireWebhookSignature({ RawBody: FORM, Headers: formHeaders(sig), RequestUrl: URL_PUBLIC.replace('mj.example.com', 'internal:4000'), SigningKey: KEY }).Valid).toBe(false);
  });

  it('accepts the signature when the URL differs only by the default port', () => {
    const sig = expectedFormSignature(KEY, URL_PUBLIC);
    const withPort = URL_PUBLIC.replace('mj.example.com', 'mj.example.com:443');
    expect(VerifySignalWireWebhookSignature({ RawBody: FORM, Headers: formHeaders(sig), RequestUrl: withPort, SigningKey: KEY }).Valid).toBe(true);
  });

  it('rejects a signature made with another key', () => {
    expect(VerifySignalWireWebhookSignature({ RawBody: FORM, Headers: formHeaders(expectedFormSignature('other-key', URL_PUBLIC)), RequestUrl: URL_PUBLIC, SigningKey: KEY }).Valid).toBe(false);
  });

  it('verifies JSON bodies with hex HMAC-SHA1 and HMAC-SHA256', () => {
    const body = JSON.stringify({ event: 'messaging.receive', params: { body: 'hi' } });
    const sha1 = createHmac('sha1', KEY).update(URL_PUBLIC + body).digest('hex');
    const sha256 = createHmac('sha256', KEY).update(URL_PUBLIC + body).digest('hex');
    const json = { 'content-type': 'application/json; charset=utf-8' };
    expect(VerifySignalWireWebhookSignature({ RawBody: body, Headers: { ...json, 'x-signalwire-signature': sha1 }, RequestUrl: URL_PUBLIC, SigningKey: KEY }).Scheme).toBe('json-sha1');
    expect(VerifySignalWireWebhookSignature({ RawBody: body, Headers: { ...json, 'x-signalwire-sha256-signature': sha256 }, RequestUrl: URL_PUBLIC, SigningKey: KEY }).Scheme).toBe('json-sha256');
    expect(VerifySignalWireWebhookSignature({ RawBody: body + ' ', Headers: { ...json, 'x-signalwire-signature': sha1 }, RequestUrl: URL_PUBLIC, SigningKey: KEY }).Valid).toBe(false);
  });

  it.each([
    [{ SigningKey: '' }, 'missing-signing-key'],
    [{ Headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 'missing-signature'],
    [{ RequestUrl: '' }, 'missing-url'],
  ] as const)('fails closed on %o', (over, reason) => {
    const base = { RawBody: FORM, Headers: formHeaders(expectedFormSignature(KEY, URL_PUBLIC)), RequestUrl: URL_PUBLIC, SigningKey: KEY };
    expect(VerifySignalWireWebhookSignature({ ...base, ...over })).toEqual({ Valid: false, Reason: reason });
  });
});

describe('helpers', () => {
  it('FormSignatureData sorts by name, then value for repeated names', () => {
    expect(FormSignatureData('b=2&a=1&MediaUrl=z&MediaUrl=y')).toBe('MediaUrlyMediaUrlza1b2');
  });

  it('UrlVariants adds or removes only the default port', () => {
    expect(UrlVariants('https://h.example/x')).toEqual(['https://h.example/x', 'https://h.example:443/x']);
    expect(UrlVariants('https://h.example:443/x')).toEqual(['https://h.example:443/x', 'https://h.example/x']);
    expect(UrlVariants('https://h.example:8443/x')).toEqual(['https://h.example:8443/x']);
    expect(UrlVariants('http://h.example/x')).toEqual(['http://h.example/x', 'http://h.example:80/x']);
    expect(UrlVariants('not a url')).toEqual(['not a url']);
  });

  it('UrlVariants only rewrites the URL authority, never the path, query or userinfo, and keeps host casing', () => {
    expect(UrlVariants('https://H.Example.COM/x')).toEqual(['https://H.Example.COM/x', 'https://H.Example.COM:443/x']);
    expect(UrlVariants('https://h.example/cb?next=https://h.example:443/y')).toEqual([
      'https://h.example/cb?next=https://h.example:443/y',
      'https://h.example:443/cb?next=https://h.example:443/y',
    ]);
    expect(UrlVariants('https://h.example:443@h.example/x')).toEqual(['https://h.example:443@h.example/x', 'https://h.example:443@h.example:443/x']);
    expect(UrlVariants('https://h.example:443/p/h.example:443')).toEqual(['https://h.example:443/p/h.example:443', 'https://h.example/p/h.example:443']);
    expect(UrlVariants('https://h.example?x=1')).toEqual(['https://h.example?x=1', 'https://h.example:443?x=1']);
    expect(UrlVariants('https://[::1]/x')).toEqual(['https://[::1]/x', 'https://[::1]:443/x']);
  });

  it('SafeEqual compares in constant time and handles length mismatch', () => {
    expect(SafeEqual('abc', 'abc')).toBe(true);
    expect(SafeEqual('abc', 'abd')).toBe(false);
    expect(SafeEqual('abc', 'abcd')).toBe(false);
  });

  it('IsJsonContentType', () => {
    expect(IsJsonContentType('application/json')).toBe(true);
    expect(IsJsonContentType('application/vnd.api+json; charset=utf-8')).toBe(true);
    expect(IsJsonContentType('application/x-www-form-urlencoded')).toBe(false);
    expect(IsJsonContentType(undefined)).toBe(false);
  });
});
