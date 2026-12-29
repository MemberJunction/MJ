import { describe, expect, it } from 'vitest';
import { CreateDefaultRedactionProfile, PIIScrubber } from '../replay/pii-scrubber';

function buildFakeJwt(): string {
    const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
    const payload = Buffer.from('{"sub":"1234567890"}').toString('base64url');
    return `${header}.${payload}.signaturepart12345`;
}

function buildFakeApiKey(): string {
    return ['sk', 'testvalue0123456789abcdefghij'].join('-');
}

/**
 * Limit for scanning one adversarial input of up to 400 KB. The linear scanners take about 20 ms and the
 * quadratic patterns they replaced take many seconds, so this catches the regression without depending on
 * how busy the CI machine is.
 */
const MAX_LINEAR_SCAN_MS = 1000;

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

    it('redacts credit card numbers followed by MM/YY expiry across 135/135 PAN x format x expiry combinations (MR-1)', () => {
        const panGroups: string[][] = [
            ['4111', '1111', '1111', '1111'], // Visa
            ['4012', '8888', '8888', '1881'], // Visa
            ['5555', '5555', '5555', '4444'], // Mastercard
            ['3782', '822463', '10005'],      // Amex (15-digit)
            ['6011', '1111', '1111', '1117'], // Discover
        ];
        const expiries = ['01/25', '03/26', '06/26', '09/27', '12/27', '04/28', '08/29', '11/30', '12/31'];
        const formatters: Array<(groups: string[]) => string> = [
            (groups) => groups.join(' '),
            (groups) => groups.join('-'),
            (groups) => groups.join(''),
        ];

        let checked = 0;
        for (const groups of panGroups) {
            const rawDigits = groups.join('');
            for (const format of formatters) {
                const formatted = format(groups);
                for (const expiry of expiries) {
                    const raw = `${formatted} ${expiry}`;
                    const scrubber = new PIIScrubber();
                    expect(scrubber.VerifyClean(raw), `expected VerifyClean=false for ${raw}`).toBe(false);

                    const result = scrubber.ScrubValue(raw);
                    const output = String(result.Value);
                    expect(result.VerifiedClean, `expected VerifiedClean=true for ${raw}`).toBe(true);
                    expect(result.Hits.CreditCards, `expected card hit for ${raw}`).toBeGreaterThanOrEqual(1);
                    expect(output.replace(/\D/g, ''), `digits leaked for ${raw}`).not.toContain(rawDigits);
                    expect(output).toContain(expiry);
                    checked++;
                }
            }
        }
        expect(checked).toBe(135);
    });

    it('redacts cards followed by CVV or preceded by digits or dates while keeping surrounding text (MR-1)', () => {
        const visaGroups = ['4111', '1111', '1111', '1111'];
        const amexGroups = ['3782', '822463', '10005'];
        const cases: Array<{ raw: string; digits: string; preserved: string[] }> = [
            { raw: `${visaGroups.join(' ')} 123`, digits: visaGroups.join(''), preserved: [] },
            { raw: `${visaGroups.join('-')} 123`, digits: visaGroups.join(''), preserved: [] },
            { raw: `${visaGroups.join('')} 123`, digits: visaGroups.join(''), preserved: [] },
            { raw: `1 ${visaGroups.join(' ')}`, digits: visaGroups.join(''), preserved: ['1 '] },
            { raw: `1 ${visaGroups.join('-')}`, digits: visaGroups.join(''), preserved: ['1 '] },
            { raw: `1 ${visaGroups.join('')}`, digits: visaGroups.join(''), preserved: ['1 '] },
            { raw: `123 ${visaGroups.join(' ')} 12/27`, digits: visaGroups.join(''), preserved: ['123 ', ' 12/27'] },
            { raw: `2026-12-22 ${visaGroups.join('-')}`, digits: visaGroups.join(''), preserved: ['2026-12-22 '] },
            { raw: `1766400000000 ${visaGroups.join(' ')}`, digits: visaGroups.join(''), preserved: ['1766400000000 '] },
            { raw: `${amexGroups.join('')} 12/27`, digits: amexGroups.join(''), preserved: [' 12/27'] },
            { raw: `${amexGroups.join(' ')} 1234`, digits: amexGroups.join(''), preserved: [] },
        ];

        for (const testCase of cases) {
            const scrubber = new PIIScrubber();
            expect(scrubber.VerifyClean(testCase.raw), `expected VerifyClean=false for ${testCase.raw}`).toBe(false);
            const result = scrubber.ScrubValue(testCase.raw);
            const output = String(result.Value);
            expect(result.VerifiedClean, `expected VerifiedClean=true for ${testCase.raw}`).toBe(true);
            expect(result.Hits.CreditCards).toBe(1);
            expect(output.replace(/\D/g, '')).not.toContain(testCase.digits);
            expect(output).toContain('__CARD_1__');
            for (const kept of testCase.preserved) {
                expect(output).toContain(kept);
            }
        }
    });

    it('processes 100 KB adversarial inputs in linear time without ReDoS backtracking (MR-2)', () => {
        const inputs: Array<{ label: string; value: string }> = [
            { label: '100KB alphanumeric A', value: 'A'.repeat(100_000) },
            { label: '100KB hex', value: 'abcdef0123456789'.repeat(6_250) },
            { label: '100KB dotted', value: 'a.'.repeat(50_000) },
            { label: '100KB zero-padded base64 data URI', value: `data:image/png;base64,${'0'.repeat(50_000)}${'A'.repeat(50_000)}` },
            { label: '100KB spaced digits', value: '1 '.repeat(50_000) },
        ];

        for (const sample of inputs) {
            const scrubber = new PIIScrubber();
            const start = performance.now();
            const result = scrubber.ScrubValue(sample.value);
            const elapsedMs = performance.now() - start;

            expect(result.VerifiedClean, `${sample.label} should verify clean`).toBe(true);
            expect(elapsedMs, `${sample.label} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(MAX_LINEAR_SCAN_MS);
        }

        // Prefixed inline secret names and emails still match without the backtracking prefix
        const scrubber = new PIIScrubber();
        const raw = 'db_password: hunter2; bob@x.com';
        expect(scrubber.VerifyClean(raw)).toBe(false);
        const result = scrubber.ScrubValue(raw);
        expect(result.VerifiedClean).toBe(true);
        expect(result.Value).toBe('db_password: __SECRET_1__; __EMAIL_1__');
    });

    it('redacts secrets in JSON fragments, escaped JSON fragments, and http/https userinfo URLs inside prose (MR-3)', () => {
        const bareTokenProse = 'Tool returned: {"token":"abc123secret"} ok';
        const escapedJsonProse = 'Error: {\\"password\\":\\"hunter2\\",\\"client_secret\\":\\"zzz999\\"}';
        const escapedTokenProse = 'Error: {\\"token\\":\\"tok987secret\\"}';
        const httpsUserinfo = 'GET https://bob:hunter2@host/x failed';
        const httpUserinfo = 'GET http://alice:s3cr3t@example.com:8080/api failed';

        const samples: Array<{ raw: string; leaked: string[] }> = [
            { raw: bareTokenProse, leaked: ['abc123secret'] },
            { raw: escapedJsonProse, leaked: ['hunter2', 'zzz999'] },
            { raw: escapedTokenProse, leaked: ['tok987secret'] },
            { raw: httpsUserinfo, leaked: ['bob:hunter2', 'hunter2'] },
            { raw: httpUserinfo, leaked: ['alice:s3cr3t', 's3cr3t'] },
        ];

        for (const sample of samples) {
            const scrubber = new PIIScrubber();
            expect(scrubber.VerifyClean(sample.raw), `expected VerifyClean=false for ${sample.raw}`).toBe(false);
            const result = scrubber.ScrubValue(sample.raw);
            const output = String(result.Value);
            expect(result.VerifiedClean, `expected VerifiedClean=true for ${sample.raw}`).toBe(true);
            for (const secret of sample.leaked) {
                expect(output, `expected ${secret} removed from ${output}`).not.toContain(secret);
            }
        }

        // Preserve escaped quotes in escaped JSON fragments
        const escapedResult = new PIIScrubber().ScrubValue(escapedJsonProse);
        expect(escapedResult.Value).toBe('Error: {\\"password\\":\\"__SECRET_1__\\",\\"client_secret\\":\\"__SECRET_2__\\"}');

        // Ensure benign lookalikes are not over-redacted
        const benign = [
            'https://example.com:8080/foo@bar',
            'Tool returned: {"next_token":"cursor123"} ok',
            'Tool returned: {"tokenCount":42} ok',
        ];
        for (const raw of benign) {
            const scrubber = new PIIScrubber();
            const result = scrubber.ScrubValue(raw);
            expect(result.VerifiedClean).toBe(true);
            expect(result.Value).toBe(raw);
        }
    });

    it('redacts AWS_SECRET_ACCESS_KEY, Azure AccountKey/SharedAccessKey, and SQL Pwd= inline and in JSON fragments', () => {
        const awsSecret = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
        const azureAccountKey = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';
        const azureSasKey = 'abc123def456ghi789=';
        const sqlPwd = 'MySqlSecretPass!1';

        const samples: Array<{ raw: string; leaked: string[]; preserved?: string[] }> = [
            { raw: `AWS_SECRET_ACCESS_KEY=${awsSecret}`, leaked: [awsSecret], preserved: ['AWS_SECRET_ACCESS_KEY='] },
            { raw: `export aws_secret_access_key="${awsSecret}"`, leaked: [awsSecret], preserved: ['aws_secret_access_key='] },
            { raw: `Tool returned: {"AWS_SECRET_ACCESS_KEY":"${awsSecret}"} ok`, leaked: [awsSecret] },
            { raw: `Error: {\\"AWS_SECRET_ACCESS_KEY\\":\\"${awsSecret}\\"}`, leaked: [awsSecret] },
            {
                raw: `DefaultEndpointsProtocol=https;AccountName=myacct;AccountKey=${azureAccountKey};EndpointSuffix=core.windows.net`,
                leaked: [azureAccountKey],
                preserved: ['AccountName=myacct', 'EndpointSuffix=core.windows.net'],
            },
            {
                raw: `Endpoint=sb://myns.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=${azureSasKey}`,
                leaked: [azureSasKey],
                preserved: ['SharedAccessKeyName=RootManageSharedAccessKey'],
            },
            { raw: `Tool returned: {"AccountKey":"${azureAccountKey}","SharedAccessKey":"${azureSasKey}"} ok`, leaked: [azureAccountKey, azureSasKey] },
            {
                raw: `Server=tcp:myserver.database.windows.net,1433;Database=mydb;User Id=admin;Pwd=${sqlPwd};Encrypt=true;`,
                leaked: [sqlPwd],
                preserved: ['Database=mydb', 'User Id=admin', 'Encrypt=true'],
            },
            { raw: 'pwd=shortpass; ok', leaked: ['shortpass'] },
            { raw: `Tool returned: {"Pwd":"${sqlPwd}"} ok`, leaked: [sqlPwd] },
        ];

        for (const sample of samples) {
            const scrubber = new PIIScrubber();
            expect(scrubber.VerifyClean(sample.raw), `expected VerifyClean=false for ${sample.raw}`).toBe(false);
            const result = scrubber.ScrubValue(sample.raw);
            const output = String(result.Value);
            expect(result.VerifiedClean, `expected VerifiedClean=true for ${sample.raw}`).toBe(true);
            expect(result.Hits.SecretFields, `expected secret hit for ${sample.raw}`).toBeGreaterThanOrEqual(1);
            for (const secret of sample.leaked) {
                expect(output, `expected ${secret} removed from ${output}`).not.toContain(secret);
            }
            for (const keep of sample.preserved ?? []) {
                expect(output, `expected ${keep} preserved in ${output}`).toContain(keep);
            }
        }
    });

    it('keeps strict default redaction active for an unknown RedactionProfileId', () => {
        const profile = CreateDefaultRedactionProfile('unknown-profile-v99');
        const scrubber = new PIIScrubber(profile);
        expect(scrubber.ProfileId).toBe('unknown-profile-v99');

        const raw = 'email=ops@example.com; Pwd=secret-value; 4111 1111 1111 1111 12/27';
        expect(scrubber.VerifyClean(raw)).toBe(false);
        const result = scrubber.ScrubValue(raw);
        expect(result.VerifiedClean).toBe(true);
        const output = String(result.Value);
        expect(output).not.toContain('ops@example.com');
        expect(output).not.toContain('secret-value');
        expect(output.replace(/\D/g, '')).not.toContain('4111111111111111');
    });

    it('scans 400 KB adversarial JWT-like strings in linear O(n) time', () => {
        const adversarial: Array<{ label: string; value: string }> = [
            { label: '400KB eyJ- repeat', value: 'eyJ-'.repeat(100_000) },
            { label: '400KB -eyJaaaaaaaa repeat', value: '-eyJaaaaaaaa'.repeat(33_333) },
            { label: '400KB eyJ.eyJ.x repeat', value: 'eyJaaaaaaaa.eyJaaaaaaaa.x'.repeat(16_000) },
            { label: '400KB eyJ followed by a', value: `eyJ${'a'.repeat(400_000)}` },
        ];

        for (const sample of adversarial) {
            const scrubber = new PIIScrubber();
            const start = performance.now();
            const result = scrubber.ScrubValue(sample.value);
            const elapsedMs = performance.now() - start;

            expect(result.VerifiedClean, `${sample.label} should verify clean`).toBe(true);
            expect(elapsedMs, `${sample.label} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(MAX_LINEAR_SCAN_MS);
        }

        // Valid JWTs (including after '-') are still caught and redacted; short non-JWTs remain intact
        const jwt = buildFakeJwt();
        const raw = `hdr=${jwt}; dashed=foo-${jwt}; short=eyJ123.eyJ456.sig`;
        const scrubber = new PIIScrubber();
        expect(scrubber.VerifyClean(raw)).toBe(false);
        const result = scrubber.ScrubValue(raw);
        expect(result.VerifiedClean).toBe(true);
        expect(result.Hits.Tokens).toBe(2);
        const out = String(result.Value);
        expect(out).not.toContain(jwt);
        expect(out).toContain('foo-__TOKEN_1__');
        expect(out).toContain('short=eyJ123.eyJ456.sig');
    });

    it('redacts passwords and auth headers/values across common log formats (MR-2)', () => {
        const samples: Array<{ raw: string; leaked: string[]; preserved?: string[] }> = [
            { raw: 'Authorization: Token opaque-token-value-99', leaked: ['opaque-token-value-99'] },
            { raw: 'Authorization: "opaque-quoted-auth-77"', leaked: ['opaque-quoted-auth-77'] },
            { raw: 'Tool returned: {"Authorization":"json-auth-header-55"} ok', leaked: ['json-auth-header-55'] },
            { raw: 'Error: {\\"Authorization\\":\\"escaped-auth-header-44\\"}', leaked: ['escaped-auth-header-44'] },
            { raw: 'Tool returned: {"x-api-key":"json-x-api-key-33"} ok', leaked: ['json-x-api-key-33'] },
            { raw: 'Error: {\\"x-api-key\\":\\"escaped-x-api-key-22\\"}', leaked: ['escaped-x-api-key-22'] },
            { raw: 'x-api-key=log-kv-key-11; status=200', leaked: ['log-kv-key-11'], preserved: ['status=200'] },
            { raw: 'authorization=log-auth-kv-12; next=ok', leaked: ['log-auth-kv-12'], preserved: ['next=ok'] },
            { raw: 'cookie=sid=abc123session; path=/', leaked: ['abc123session'] },
            { raw: 'Set-Cookie: sid=xyz789session; HttpOnly; Secure', leaked: ['xyz789session'] },
            { raw: 'GET https://api.example.com/hook?pwd=qpass1&cookie=qcook2&authorization=qauth3', leaked: ['qpass1', 'qcook2', 'qauth3'] },
            { raw: 'db_password: "my secret pass 1" auth_header=hdrtok99 passphrase=\'correct horse\'', leaked: ['my secret pass 1', 'hdrtok99', 'correct horse'] },
        ];

        for (const sample of samples) {
            const scrubber = new PIIScrubber();
            expect(scrubber.VerifyClean(sample.raw), `expected VerifyClean=false for ${sample.raw}`).toBe(false);
            const result = scrubber.ScrubValue(sample.raw);
            const output = String(result.Value);
            expect(result.VerifiedClean, `expected VerifiedClean=true for ${sample.raw}`).toBe(true);
            for (const secret of sample.leaked) {
                expect(output, `expected ${secret} removed from ${output}`).not.toContain(secret);
            }
            for (const kept of sample.preserved ?? []) {
                expect(output, `expected ${kept} preserved in ${output}`).toContain(kept);
            }
        }

        // Benign/already-redacted strings remain untouched
        const benign = [
            'Authorization: __SECRET_1__',
            'x-api-key: __SECRET_1__',
            'cookie: ""',
            'Tool returned: {"tokenCount":42} ok',
        ];
        for (const raw of benign) {
            const scrubber = new PIIScrubber();
            const result = scrubber.ScrubValue(raw);
            expect(result.VerifiedClean).toBe(true);
            expect(result.Value).toBe(raw);
        }
    });
});
