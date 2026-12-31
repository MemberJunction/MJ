import { describe, it, expect, vi } from 'vitest';
import {
  FetchWithRetryAfter,
  IsSmsCarrierProviderKey,
  IsValidE164,
  MaskPhoneNumber,
  NormalizeE164,
  ParseRetryAfterMs,
  ReadMediaUrls,
  RedactSecrets,
  REDACTED_MARKER,
} from '../MessagingTransportUtils';

describe('IsValidE164', () => {
  it.each(['+14155550199', '+442071838750', '+8613800138000'])('accepts %s', (n) => expect(IsValidE164(n)).toBe(true));
  it.each(['14155550199', '+04155550199', '+141555', '+1234567890123456', '', null, undefined, '+1 415 555 0199'])('rejects %j', (n) => expect(IsValidE164(n)).toBe(false));
});

describe('NormalizeE164', () => {
  it.each([
    ['+1 (415) 555-0199', undefined, '+14155550199'],
    ['0044 20 7183 8750', undefined, '+442071838750'],
    ['(415) 555-0199', '1', '+14155550199'],
    ['1-415-555-0199', '1', '+14155550199'],
    ['415.555.0199', '+1', '+14155550199'],
    ['20 7183 8750', '44', '+442071838750'],
  ])('%j (cc %j) → %j', (input, cc, expected) => expect(NormalizeE164(input, cc)).toBe(expected));

  it.each([
    ['(415) 555-0199', undefined],
    ['(415) 555-0199', 'abc'],
    ['call me', '1'],
    ['', '1'],
    ['+1', undefined],
    [null, '1'],
  ])('returns null for %j (cc %j)', (input, cc) => expect(NormalizeE164(input, cc)).toBeNull());
});

describe('MaskPhoneNumber', () => {
  it('keeps only the last four characters', () => {
    expect(MaskPhoneNumber('+14155550199')).toBe('********0199');
    expect(MaskPhoneNumber('123')).toBe('***');
    expect(MaskPhoneNumber(undefined)).toBe('');
  });
});

describe('RedactSecrets', () => {
  it('replaces every occurrence, longest secret first, and ignores trivial values', () => {
    const text = 'token=abcd1234 again abcd1234 and abcd1234XYZ; a=b';
    expect(RedactSecrets(text, ['abcd1234', 'abcd1234XYZ', 'b', '', null, undefined])).toBe(
      `token=${REDACTED_MARKER} again ${REDACTED_MARKER} and ${REDACTED_MARKER}; a=b`,
    );
  });
});

describe('ParseRetryAfterMs', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  it('parses delta-seconds and HTTP-dates', () => {
    expect(ParseRetryAfterMs('3', now)).toBe(3000);
    expect(ParseRetryAfterMs('Wed, 30 Dec 2026 12:00:10 GMT', now)).toBe(10_000);
    expect(ParseRetryAfterMs('Wed, 30 Dec 2026 11:59:00 GMT', now)).toBe(0);
  });
  it.each(['', null, undefined, 'soon', '-1'])('returns null for %j', (v) => expect(ParseRetryAfterMs(v, now)).toBeNull());
});

describe('FetchWithRetryAfter', () => {
  const ok = () => new Response('{}', { status: 200 });
  const throttled = (retryAfter?: string, status = 429) => new Response('{}', { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} });

  it('returns immediately on success', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
    const sleep = vi.fn().mockResolvedValue(undefined);
    expect((await FetchWithRetryAfter('https://x', { method: 'POST' }, { FetchImpl: fetchImpl, Sleep: sleep })).status).toBe(200);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('waits Retry-After on 429/503, uses the fallback delay when absent, and gives up after the budget', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(throttled('2')).mockResolvedValueOnce(throttled(undefined, 503)).mockResolvedValueOnce(ok());
    const sleep = vi.fn().mockResolvedValue(undefined);
    const res = await FetchWithRetryAfter('https://x', { method: 'POST' }, { FetchImpl: fetchImpl, Sleep: sleep, DefaultRetryDelayMs: 750 });
    expect(res.status).toBe(200);
    expect(sleep.mock.calls).toEqual([[2000], [750]]);

    const always = vi.fn<typeof fetch>().mockImplementation(async () => throttled('0'));
    expect((await FetchWithRetryAfter('https://x', {}, { FetchImpl: always, Sleep: sleep, MaxAttempts: 2 })).status).toBe(429);
    expect(always).toHaveBeenCalledTimes(2);
  });

  it('returns a throttle whose Retry-After exceeds the ceiling without waiting', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(throttled('120'));
    const sleep = vi.fn();
    expect((await FetchWithRetryAfter('https://x', {}, { FetchImpl: fetchImpl, Sleep: sleep, MaxRetryDelayMs: 1000 })).status).toBe(429);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('never retries other failures or network errors', async () => {
    const fivehundred = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 }));
    expect((await FetchWithRetryAfter('https://x', {}, { FetchImpl: fivehundred })).status).toBe(500);
    expect(fivehundred).toHaveBeenCalledTimes(1);
    const network = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNRESET'));
    await expect(FetchWithRetryAfter('https://x', {}, { FetchImpl: network })).rejects.toThrow('ECONNRESET');
    expect(network).toHaveBeenCalledTimes(1);
  });
});

describe('ReadMediaUrls', () => {
  it('keeps trimmed http(s) strings only', () => {
    expect(ReadMediaUrls({ mediaUrls: [' https://a/1.png ', 'http://b/2', 'data:x', 3, null] })).toEqual(['https://a/1.png', 'http://b/2']);
    expect(ReadMediaUrls({ mediaUrls: 'https://a' })).toEqual([]);
    expect(ReadMediaUrls(undefined)).toEqual([]);
  });
});

describe('IsSmsCarrierProviderKey', () => {
  it.each(['twilio', 'Telnyx', ' signalwire ', 'VONAGE'])('recognizes %j', (k) => expect(IsSmsCarrierProviderKey(k)).toBe(true));
  it.each(['sendgrid', 'msgraph', '', null, undefined])('rejects %j', (k) => expect(IsSmsCarrierProviderKey(k)).toBe(false));
});
