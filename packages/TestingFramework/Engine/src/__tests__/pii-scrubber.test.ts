import { describe, expect, it } from 'vitest';
import { PIIScrubber } from '../replay/pii-scrubber';

function buildFakeJwt(): string {
    const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
    const payload = Buffer.from('{"sub":"1234567890"}').toString('base64url');
    return `${header}.${payload}.signaturepart12345`;
}

function buildFakeApiKey(): string {
    return ['sk', 'testvalue0123456789abcdefghij'].join('-');
}

describe('PIIScrubber', () => {
    it('deterministically maps identical emails to identical placeholders', () => {
        const scrubber = new PIIScrubber();
        const result = scrubber.ScrubValue({
            sender: 'alice@example.com',
            replyTo: 'alice@example.com',
            cc: 'bob@example.com',
        });

        expect(result.VerifiedClean).toBe(true);
        // Keys are scrubbed in sorted order ('cc', 'replyTo', 'sender') for canonical determinism.
        expect(result.Value).toEqual({
            cc: '__EMAIL_1__',
            replyTo: '__EMAIL_2__',
            sender: '__EMAIL_2__',
        });
        expect(result.Hits.Emails).toBe(3);
        expect(result.Hits.Total).toBe(3);
    });

    it('scrubs SSNs, bearer tokens, JWTs, API keys, phones, and sensitive keys', () => {
        const scrubber = new PIIScrubber();
        const fakeJwt = buildFakeJwt();
        const fakeKey = buildFakeApiKey();
        const payload = {
            note: `Contact 555-234-5678 or SSN 123-45-6789 with Bearer tok_abcdefghij and ${fakeJwt} and ${fakeKey}`,
            authorization: 'Bearer secret-header-value-9999',
            nested: {
                password: 'super-secret-password',
                safe: 'hello world',
            },
        };

        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);

        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain('123-45-6789');
        expect(serialized).not.toContain('555-234-5678');
        expect(serialized).not.toContain('tok_abcdefghij');
        expect(serialized).not.toContain(fakeJwt);
        expect(serialized).not.toContain(fakeKey);
        expect(serialized).not.toContain('super-secret-password');
        expect(serialized).not.toContain('secret-header-value-9999');
        expect(serialized).toContain('hello world');
        expect(result.Hits.Ssns).toBe(1);
        expect(result.Hits.Phones).toBe(1);
        expect(result.Hits.ApiKeys).toBe(1);
        expect(result.Hits.SecretFields).toBe(2);
    });

    it('handles circular object references without throwing', () => {
        const scrubber = new PIIScrubber();
        const cyclic: Record<string, unknown> = { email: 'cyc@example.com' };
        cyclic['self'] = cyclic;

        const result = scrubber.ScrubValue(cyclic);
        expect(result.VerifiedClean).toBe(true);
        expect(result.Value).toEqual({
            email: '__EMAIL_1__',
            self: '[TRUNCATED_CYCLE]',
        });
    });

    it('VerifyClean returns false when unredacted PII or raw secret fields remain', () => {
        const scrubber = new PIIScrubber();
        expect(scrubber.VerifyClean({ note: 'leak@example.com' })).toBe(false);
        expect(scrubber.VerifyClean({ apiKey: 'plain-raw-value' })).toBe(false);
        expect(scrubber.VerifyClean({ apiKey: '__SECRET_1__', note: '__EMAIL_1__' })).toBe(true);
    });

    it('scrubs and verifies secrets inside stringified JSON and nested JSON strings', () => {
        const scrubber = new PIIScrubber();
        const payload = {
            blob: JSON.stringify({
                apiKey: 'plain-json-secret',
                nested: JSON.stringify({
                    password: 'nested-password-value',
                    contact: 'inside@example.com',
                }),
                ok: true,
            }),
        };

        expect(scrubber.VerifyClean(payload)).toBe(false);

        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);
        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain('plain-json-secret');
        expect(serialized).not.toContain('nested-password-value');
        expect(serialized).not.toContain('inside@example.com');
        expect(result.Hits.SecretFields).toBe(2);
        expect(result.Hits.Emails).toBe(1);
    });

    it('scrubs and verifies PII contained in object keys', () => {
        const scrubber = new PIIScrubber();
        const payload = {
            'alice@example.com': 'customer record',
            '123-45-6789': 'ssn key record',
        };

        expect(scrubber.VerifyClean(payload)).toBe(false);

        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);
        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain('alice@example.com');
        expect(serialized).not.toContain('123-45-6789');
        expect(result.Hits.Emails).toBe(1);
        expect(result.Hits.Ssns).toBe(1);
        expect(result.Value).toEqual({
            __SSN_1__: 'ssn key record',
            __EMAIL_1__: 'customer record',
        });
    });

    it('redacts MemberJunction mj_sk_* API keys and fails VerifyClean when unredacted', () => {
        const scrubber = new PIIScrubber();
        const hexKey = ['mj', 'sk', 'a1b2c3d4'.repeat(8)].join('_');
        const shortKey = ['mj', 'sk', 'user_key_123'].join('_');
        const payload = {
            header: `X-API-Key: ${hexKey}`,
            nested: JSON.stringify({ fallback: shortKey }),
            [shortKey]: 'keyed-by-mj-api-key',
        };

        expect(scrubber.VerifyClean(payload)).toBe(false);
        expect(scrubber.VerifyClean({ note: hexKey })).toBe(false);

        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);
        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain(hexKey);
        expect(serialized).not.toContain(shortKey);
        expect(result.Hits.ApiKeys).toBe(3);
    });

    it('scrubs and verifies sensitive numeric JSON values identically whether raw or stringified', () => {
        const scrubber = new PIIScrubber();
        const testCardNumber = Number(['4111', '1111', '1111', '1111'].join(''));
        const payload = {
            rawCard: testCardNumber,
            count: 42,
            cost: 0.0125,
            blob: JSON.stringify({
                nestedCard: testCardNumber,
                email: 'payer@example.com',
                items: 3,
            }),
        };

        expect(scrubber.VerifyClean({ rawCard: testCardNumber })).toBe(false);
        expect(scrubber.VerifyClean({ blob: JSON.stringify({ nestedCard: testCardNumber }) })).toBe(false);

        const result = scrubber.ScrubValue(payload);
        const value = result.Value as Record<string, unknown>;
        const serialized = JSON.stringify(result.Value);

        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain(String(testCardNumber));
        expect(value.count).toBe(42);
        expect(value.cost).toBe(0.0125);
        expect(value.rawCard).toBe('__CARD_1__');

        const parsedBlob = JSON.parse(String(value.blob)) as Record<string, unknown>;
        expect(parsedBlob.nestedCard).toBe('__CARD_1__');
        expect(parsedBlob.email).toBe('__EMAIL_1__');
        expect(parsedBlob.items).toBe(3);
        expect(result.Hits.CreditCards).toBe(2);
        expect(result.Hits.Emails).toBe(1);
    });
});
