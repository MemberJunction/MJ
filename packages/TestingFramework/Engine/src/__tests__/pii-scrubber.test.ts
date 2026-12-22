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

    it('redacts secrets in MJ ActionParam Name/Value arrays and compound keys (F1)', () => {
        const scrubber = new PIIScrubber();
        const rawOpaqueApiKey = 'opaque-vendor-credential-9911';
        const rawWebhookSecret = 'whsec_testsecret1234567890';
        const rawBasicToken = Buffer.from('svc_user:svc_pass_1234').toString('base64');
        const rawBearerPadded = 'Bearer YWJjZGVmZ2hpag==';
        const rawDbUrl = ['postgres', '://admin:superpass123@db.internal:5432/app'].join('');
        const rawSmtpPassword = 'smtp-plaintext-password-88';
        const payload = {
            actionName: 'Send Webhook',
            params: [
                { Name: 'APIKey', Value: rawOpaqueApiKey, Type: 'Input' },
                { Name: 'Password', Value: 'hunter2-action-pass', Type: 'Input' },
                { name: 'Authorization', value: `Basic ${rawBasicToken}` },
                { headerName: 'X-Webhook-Secret', headerValue: 'plain-webhook-header-value' },
                { Name: 'Headers', Value: JSON.stringify({ 'X-API-Key': 'nested-header-key-value' }) },
                { Name: 'Url', Value: 'https://api.example.com/hook?api_key=query-secret-abc&ok=1' },
                { Name: 'Count', Value: 42, Type: 'Input' },
            ],
            webhookSecret: 'plain-compound-secret-value',
            stripeApiKey: 'plain-stripe-opaque-value',
            smtpPassword: rawSmtpPassword,
            tokenCount: 150,
            totalTokensUsed: 1200,
            maxTokens: 4096,
            hasApiKey: true,
            logLine: `Failed: ${rawBearerPadded} dbPassword=inline-db-pass db=${rawDbUrl} hook=${rawWebhookSecret}`,
            errorHeader: 'X-API-Key: opaque-log-header-secret',
        };

        expect(scrubber.VerifyClean(payload)).toBe(false);
        expect(scrubber.VerifyClean({ params: [{ Name: 'APIKey', Value: rawOpaqueApiKey }] })).toBe(false);
        expect(scrubber.VerifyClean({ webhookSecret: 'plain-compound-secret-value' })).toBe(false);
        expect(scrubber.VerifyClean({ logLine: 'X-API-Key: opaque-log-header-secret' })).toBe(false);

        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);
        const value = result.Value as Record<string, unknown>;

        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain(rawOpaqueApiKey);
        expect(serialized).not.toContain('hunter2-action-pass');
        expect(serialized).not.toContain(rawBasicToken);
        expect(serialized).not.toContain('plain-webhook-header-value');
        expect(serialized).not.toContain('nested-header-key-value');
        expect(serialized).not.toContain('query-secret-abc');
        expect(serialized).not.toContain('plain-compound-secret-value');
        expect(serialized).not.toContain('plain-stripe-opaque-value');
        expect(serialized).not.toContain(rawSmtpPassword);
        expect(serialized).not.toContain('inline-db-pass');
        expect(serialized).not.toContain('superpass123');
        expect(serialized).not.toContain(rawWebhookSecret);
        expect(serialized).not.toContain('YWJjZGVmZ2hpag==');
        expect(serialized).not.toContain('opaque-log-header-secret');

        // Non-secret AI metrics and metadata stay intact
        expect(value.tokenCount).toBe(150);
        expect(value.totalTokensUsed).toBe(1200);
        expect(value.maxTokens).toBe(4096);
        expect(value.hasApiKey).toBe(true);
        expect(value.actionName).toBe('Send Webhook');
        expect(serialized).toContain('"Count"');
        expect(serialized).toContain('42');
    });

    it('redacts padded bearer tokens, Basic auth, PEM keys, and modern vendor prefixes (F1)', () => {
        const scrubber = new PIIScrubber();
        const fakePem = ['-----BEGIN', 'PRIVATE KEY-----\nMIIE...\n-----END', 'PRIVATE KEY-----'].join(' ');
        const fakeGh = ['ghp', '1234567890abcdefghij123456'].join('_');
        const fakeSlack = ['xoxb', '123456789012', '1234567890123', 'abcdefghijklmnop'].join('-');
        const fakeStripe = ['sk', 'live', '51234567890abcdef'].join('_');
        const payload = {
            pem: fakePem,
            gh: fakeGh,
            slack: fakeSlack,
            stripe: fakeStripe,
        };

        expect(scrubber.VerifyClean(payload)).toBe(false);
        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);
        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain('BEGIN');
        expect(serialized).not.toContain(fakeGh);
        expect(serialized).not.toContain(fakeSlack);
        expect(serialized).not.toContain(fakeStripe);
    });

    it('redacts password hashes, salts, and webhook signature headers (F1)', () => {
        const scrubber = new PIIScrubber();
        const payload = {
            passwordHash: ['$2b', '10', 'abcdef123456'].join('$'),
            passwordSalt: 'random-salt-value-99',
            sigHeader: 'X-Hub-Signature-256: sha256=deadbeefcafebabe',
        };
        expect(scrubber.VerifyClean(payload)).toBe(false);
        const result = scrubber.ScrubValue(payload);
        const serialized = JSON.stringify(result.Value);
        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain('abcdef123456');
        expect(serialized).not.toContain('random-salt-value-99');
        expect(serialized).not.toContain('deadbeefcafebabe');
    });

    it('does not redact 13-digit epoch millisecond timestamps as credit cards (F6)', () => {
        const scrubber = new PIIScrubber();
        // Find real millisecond timestamps that happen to pass the raw Luhn check
        const luhnTimestamps: number[] = [];
        const base = 1766400000000;
        for (let offset = 0; offset < 50 && luhnTimestamps.length < 5; offset++) {
            const candidate = base + offset;
            const digits = String(candidate);
            let sum = 0;
            let dbl = false;
            for (let i = digits.length - 1; i >= 0; i--) {
                let d = Number(digits[i]);
                if (dbl) {
                    d *= 2;
                    if (d > 9) d -= 9;
                }
                sum += d;
                dbl = !dbl;
            }
            if (sum % 10 === 0) {
                luhnTimestamps.push(candidate);
            }
        }
        expect(luhnTimestamps.length).toBeGreaterThanOrEqual(3);

        const payload = {
            timestamps: luhnTimestamps,
            timestampStrings: luhnTimestamps.map(String),
        };
        const result = scrubber.ScrubValue(payload);
        expect(result.VerifiedClean).toBe(true);
        expect(result.Hits.CreditCards).toBe(0);
        expect(result.Value).toEqual(payload);
    });

    it('preserves original object key order so default exact-match JSON comparison succeeds (F2)', () => {
        const scrubber = new PIIScrubber();
        const input = {
            status: 'ok',
            count: 3,
            name: 'alpha',
            nested: {
                zeta: true,
                alpha: 'value',
            },
            blob: JSON.stringify({
                zebra: 'last',
                aardvark: 'first',
                contact: 'ops@example.com',
            }),
        };

        const result = scrubber.ScrubValue(input);
        const value = result.Value as Record<string, unknown>;
        expect(result.VerifiedClean).toBe(true);
        expect(Object.keys(value)).toEqual(['status', 'count', 'name', 'nested', 'blob']);
        expect(Object.keys(value.nested as Record<string, unknown>)).toEqual(['zeta', 'alpha']);
        const parsedBlob = JSON.parse(String(value.blob)) as Record<string, unknown>;
        expect(Object.keys(parsedBlob)).toEqual(['zebra', 'aardvark', 'contact']);
        expect(parsedBlob.contact).toBe('__EMAIL_1__');

        // Plain objects with no PII serialize identically to the original
        const cleanInput = { status: 'ok', count: 3, name: 'alpha' };
        expect(JSON.stringify(scrubber.ScrubValue(cleanInput).Value)).toBe(JSON.stringify(cleanInput));
    });

    it('redacts E.164 phone numbers and fails VerifyClean when unredacted (F3)', () => {
        const scrubber = new PIIScrubber();
        const usE164 = '+14155551234';
        const ukE164 = '+447911123456';
        const frE164 = '+33142685300';
        const deE164 = '+4915112345678';
        const shortIntl = '+6831234';

        expect(scrubber.VerifyClean({ phone: usE164 })).toBe(false);
        expect(scrubber.VerifyClean({ note: `Dial tel:${ukE164} now.` })).toBe(false);
        expect(scrubber.VerifyClean({ note: `FR ${frE164}, DE ${deE164}, NU ${shortIntl}.` })).toBe(false);

        const payload = {
            us: usE164,
            uk: `tel:${ukE164}`,
            note: `Reach ${frE164} or ${deE164} or ${shortIntl}.`,
            safeOffset: '2026-12-22T08:49:32+00:00',
            safeDelta: '+100',
            safeDecimal: '+12345678.90',
            safeLabel: 'abc+19995550000',
            safeEpoch: 1766400000000,
        };

        const result = scrubber.ScrubValue(payload);
        const value = result.Value as Record<string, unknown>;
        const serialized = JSON.stringify(result.Value);

        expect(result.VerifiedClean).toBe(true);
        expect(serialized).not.toContain(usE164);
        expect(serialized).not.toContain(ukE164);
        expect(serialized).not.toContain(frE164);
        expect(serialized).not.toContain(deE164);
        expect(serialized).not.toContain(shortIntl);
        expect(result.Hits.Phones).toBe(5);
        expect(result.Hits.CreditCards).toBe(0);
        expect(value.note).not.toContain('+__CARD_');

        // Non-phone values remain intact
        expect(value.safeOffset).toBe('2026-12-22T08:49:32+00:00');
        expect(value.safeDelta).toBe('+100');
        expect(value.safeDecimal).toBe('+12345678.90');
        expect(value.safeLabel).toBe('abc+19995550000');
        expect(value.safeEpoch).toBe(1766400000000);
    });
});
