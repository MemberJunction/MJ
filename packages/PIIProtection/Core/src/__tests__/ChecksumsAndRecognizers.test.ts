import { describe, it, expect } from 'vitest';
import {
    ApplyContextBoost,
    BuildImmunityMask,
    DEFAULT_CONTEXT_LOOKBEHIND_CHARS,
    ExtractContextWindow,
    GetOrBuildDigitRunIndex,
    ImmunityMask,
    IsSpanImmune,
    PIIProtectionEngine,
    ResolveSpanConflicts,
    USABARoutingRecognizer,
    USEINRecognizer,
    USITINRecognizer,
    USSSNRecognizer,
    ValidateCreditCard,
    ValidateCreditCardBin,
    ValidateIBAN,
    ValidateIPv4,
    ValidateIPv6,
    ValidateLuhn,
    ValidateUSABARouting,
    ValidateUSEIN,
    ValidateUSITIN,
    ValidateUSNPI,
    ValidateUSSSN,
    type IPIIRecognizer,
    type PIIRecognizerContext,
    type PIISpan,
} from '../index.js';

describe('Checksums', () => {
    it('validates Luhn and payment card BIN prefixes across card networks', () => {
        expect(ValidateLuhn('4111111111111111')).toBe(true);
        expect(ValidateLuhn('4111111111111112')).toBe(false);

        // Visa, MasterCard (51-55 & 2221-2720), Amex, Discover, JCB, Diners
        expect(ValidateCreditCard('4111-1111-1111-1111')).toBe(true);
        expect(ValidateCreditCard('5500 0000 0000 0004')).toBe(true);
        expect(ValidateCreditCard('2221000000000009')).toBe(true);
        expect(ValidateCreditCard('378282246310005')).toBe(true);
        expect(ValidateCreditCard('6011-1111-1111-1117')).toBe(true);
        expect(ValidateCreditCard('3528000000000007')).toBe(true);
        expect(ValidateCreditCard('30569309025904')).toBe(true);

        // Reject invalid BIN, invalid Luhn, and degenerate all-zero/sequential numbers
        expect(ValidateCreditCardBin('9999999999999999')).toBe(false);
        expect(ValidateCreditCard('4111-1111-1111-1112')).toBe(false);
        expect(ValidateCreditCard('0000-0000-0000-0000')).toBe(false);
    });

    it('validates CMS NPI using 80840-prefixed Luhn', () => {
        expect(ValidateUSNPI('1234567893')).toBe(true);
        expect(ValidateUSNPI('1234567890')).toBe(false);
        expect(ValidateUSNPI('3234567893')).toBe(false); // Must start with 1 or 2
    });

    it('validates IBAN ISO-7064 Mod-97-10 and ISO-3166 country lengths', () => {
        expect(ValidateIBAN('DE89 3704 0044 0532 0130 00')).toBe(true);
        expect(ValidateIBAN('GB82 WEST 1234 5698 7654 32')).toBe(true);
        expect(ValidateIBAN('FR14 2004 1010 0505 0001 3M02 606')).toBe(true);
        expect(ValidateIBAN('DE89 3704 0044 0532 0130 01')).toBe(false); // Bad mod-97
        expect(ValidateIBAN('DE89 3704 0044 0532 0130')).toBe(false); // Wrong length for DE
        expect(ValidateIBAN('ZZ89 3704 0044 0532 0130 00')).toBe(false); // Unknown country
    });

    it('validates US ABA routing numbers with Fed district prefix and weighted checksum', () => {
        expect(ValidateUSABARouting('021000021')).toBe(true); // JPMorgan Chase NY
        expect(ValidateUSABARouting('121000248')).toBe(true); // Wells Fargo CA
        expect(ValidateUSABARouting('021000022')).toBe(false); // Bad checksum
        expect(ValidateUSABARouting('151000021')).toBe(false); // Invalid Fed district 15
        expect(ValidateUSABARouting('000000000')).toBe(false);
    });

    it('validates SSA SSN, IRS ITIN, and IRS EIN rules', () => {
        expect(ValidateUSSSN('123-45-6789')).toBe(true);
        expect(ValidateUSSSN('000-45-6789')).toBe(false);
        expect(ValidateUSSSN('666-45-6789')).toBe(false);
        expect(ValidateUSSSN('900-45-6789')).toBe(false);
        expect(ValidateUSSSN('123-00-6789')).toBe(false);
        expect(ValidateUSSSN('123-45-0000')).toBe(false);

        expect(ValidateUSITIN('912-75-1234')).toBe(true);
        expect(ValidateUSITIN('912-69-1234')).toBe(false); // Invalid middle group
        expect(ValidateUSITIN('812-75-1234')).toBe(false); // Does not start with 9

        expect(ValidateUSEIN('12-3456789')).toBe(true);
        expect(ValidateUSEIN('07-3456789')).toBe(false); // Invalid IRS campus prefix
    });

    it('validates IPv4 and IPv6 addresses and classifies loopback/private ranges', () => {
        expect(ValidateIPv4('203.0.113.42')).toEqual({ Valid: true, IsLoopbackOrPrivate: false });
        expect(ValidateIPv4('127.0.0.1')).toEqual({ Valid: true, IsLoopbackOrPrivate: true });
        expect(ValidateIPv4('192.168.1.5')).toEqual({ Valid: true, IsLoopbackOrPrivate: true });
        expect(ValidateIPv4('10.0.0.1')).toEqual({ Valid: true, IsLoopbackOrPrivate: true });
        expect(ValidateIPv4('172.16.0.1')).toEqual({ Valid: true, IsLoopbackOrPrivate: true });
        expect(ValidateIPv4('999.0.0.1').Valid).toBe(false);
        expect(ValidateIPv4('01.2.3.4').Valid).toBe(false);

        expect(ValidateIPv6('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toEqual({
            Valid: true,
            IsLoopbackOrPrivate: false,
        });
        expect(ValidateIPv6('::1')).toEqual({ Valid: true, IsLoopbackOrPrivate: true });
        expect(ValidateIPv6('fe80::1')).toEqual({ Valid: true, IsLoopbackOrPrivate: true });
        expect(ValidateIPv6('2001::db8::1').Valid).toBe(false);
    });
});

describe('Built-in Stage-1 Recognizers, Context Boosting, Immunity & Arbitration', () => {
    const engine = new PIIProtectionEngine();

    it('detects all structured PII and credential types accurately', () => {
        const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
        const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestkeydata1234567890\n-----END RSA PRIVATE KEY-----';
        const sample = [
            'SSN: 123-45-6789',
            'ITIN: 912-75-1234',
            'Employer EIN: 12-3456789',
            'Card: 4111-1111-1111-1111',
            'IBAN: DE89 3704 0044 0532 0130 00',
            'Provider NPI: 1234567893',
            'ABA routing: 021000021',
            'Email: jane.doe@example.org',
            'Phone: (555) 234-5678 and +14155552671',
            'Client IP: 203.0.113.42 and 2001:db8::8a2e:370:7334',
            'Passport number: A12345678',
            'Driver license DL#: D9876543',
            'API key: sk-proj-abcdefghijklmno12345',
            `JWT: ${jwt}`,
            'Authorization: Bearer opaque_secret_token_987654',
            pem,
        ].join('\n');

        const res = engine.DetectSync(sample, { IncludeRawValue: true });
        const foundTypes = new Set(res.Spans.map((s) => s.EntityType));

        expect(foundTypes.has('US_SSN')).toBe(true);
        expect(foundTypes.has('US_ITIN')).toBe(true);
        expect(foundTypes.has('US_EIN')).toBe(true);
        expect(foundTypes.has('CREDIT_CARD')).toBe(true);
        expect(foundTypes.has('IBAN_CODE')).toBe(true);
        expect(foundTypes.has('US_NPI')).toBe(true);
        expect(foundTypes.has('US_ABA_ROUTING')).toBe(true);
        expect(foundTypes.has('EMAIL_ADDRESS')).toBe(true);
        expect(foundTypes.has('PHONE_NUMBER')).toBe(true);
        expect(foundTypes.has('IP_ADDRESS')).toBe(true);
        expect(foundTypes.has('US_PASSPORT')).toBe(true);
        expect(foundTypes.has('US_DRIVER_LICENSE')).toBe(true);
        expect(foundTypes.has('API_KEY')).toBe(true);
        expect(foundTypes.has('JWT')).toBe(true);
        expect(foundTypes.has('BEARER_TOKEN')).toBe(true);
        expect(foundTypes.has('PEM_PRIVATE_KEY')).toBe(true);
    });

    it('applies positive context boosting and negative context penalties', () => {
        // Bare 9-digit SSN without context stays below threshold (0.40 < 0.70)
        expect(engine.DetectSync('Reference 123456789 complete').HasPII).toBe(false);

        // Positive context boosts bare 9-digit SSN above threshold (0.85)
        const withContext = engine.DetectSync('Applicant social security number 123456789 on file');
        expect(withContext.HasPII).toBe(true);
        expect(withContext.Spans[0].EntityType).toBe('US_SSN');
        expect(withContext.Spans[0].Score).toBeGreaterThanOrEqual(0.85);

        // Formatted SSA-valid SSN stays detected in invoice/order/ticket contexts and above HighConfidenceFloor (F-9)
        for (const text of [
            'Invoice for Jane Doe, 123-45-6789',
            'Order 123-45-6789 confirmed',
            'Ticket 123-45-6789 closed',
        ]) {
            const formattedNeg = engine.DetectSync(text);
            expect(formattedNeg.HasPII).toBe(true);
            expect(formattedNeg.Spans[0].EntityType).toBe('US_SSN');
            expect(formattedNeg.Spans[0].Score).toBeGreaterThanOrEqual(0.85);
        }

        // Bare 9-digit candidates STILL receive the full negative penalty in invoice/order/ticket contexts
        for (const text of [
            'Invoice 123456789 total',
            'Order 123456789 confirmed',
            'Ticket 123456789 closed',
        ]) {
            const bareNeg = engine.DetectSync(text);
            expect(bareNeg.HasPII).toBe(false);
        }

        // Context-gated passport and driver license do not fire without context
        expect(engine.DetectSync('Code A12345678 and batch D9876543').HasPII).toBe(false);
    });

    it('detects NANP, E.164, IPv4, and IPv6 at the end of a sentence while rejecting numeric continuations (F-1)', () => {
        expect(engine.RedactSync('Call me at 703-555-0199.').RedactedText).toBe('Call me at [REDACTED_PHONE_NUMBER].');
        expect(engine.RedactSync('Call (703) 555-0199. Thanks!').RedactedText).toBe(
            'Call [REDACTED_PHONE_NUMBER]. Thanks!'
        );
        expect(engine.RedactSync('Phone +442071838750.').RedactedText).toBe('Phone [REDACTED_PHONE_NUMBER].');
        expect(engine.RedactSync('Client IP was 8.8.8.8.').RedactedText).toBe('Client IP was [REDACTED_IP_ADDRESS].');
        expect(engine.RedactSync('Client IP was 2001:db8::8a2e:370:7334.').RedactedText).toBe(
            'Client IP was [REDACTED_IP_ADDRESS].'
        );

        // Trailing dot followed by alphanumeric continues a version/compound token and must remain ignored
        expect(engine.DetectSync('Version 1.2.3.4.5 and code 703.555.0199.1').HasPII).toBe(false);
    });

    it('detects payment cards followed by expiry, CVV, adjacent cards, or preceded by non-card groups (F-2)', () => {
        const expiry = engine.RedactSync('Visa card 4111 1111 1111 1111 12/27');
        expect(expiry.RedactedText).toBe('Visa card [REDACTED_CREDIT_CARD] 12/27');
        expect(expiry.RedactionCount).toBe(1);

        const cvv = engine.RedactSync('card 4111111111111111 123');
        expect(cvv.RedactedText).toBe('card [REDACTED_CREDIT_CARD] 123');
        expect(cvv.RedactionCount).toBe(1);

        // Even when a trailing 3-digit CVV happens to make a 19-digit Luhn-valid prefix, stop at the 16-digit PAN
        const luhnCvv = engine.RedactSync('card 4111111111111111 128');
        expect(luhnCvv.RedactedText).toBe('card [REDACTED_CREDIT_CARD] 128');

        const adjacent = engine.RedactSync('cards 4111111111111111 5500000000000004');
        expect(adjacent.RedactedText).toBe('cards [REDACTED_CREDIT_CARD] [REDACTED_CREDIT_CARD]');
        expect(adjacent.RedactionCount).toBe(2);

        const adjacentSpaced = engine.RedactSync('cards 4111 1111 1111 1111 5500 0000 0000 0004');
        expect(adjacentSpaced.RedactedText).toBe('cards [REDACTED_CREDIT_CARD] [REDACTED_CREDIT_CARD]');
        expect(adjacentSpaced.RedactionCount).toBe(2);

        // Leading 4-digit non-card group causes run > 19 digits; resuming at the next group catches the card
        const preceded = engine.RedactSync('Ref 1234 4111 1111 1111 1111');
        expect(preceded.RedactedText).toBe('Ref 1234 [REDACTED_CREDIT_CARD]');
    });

    it('detects real emails whose domains start with CSS/metadata directive words while ignoring @directives (F-3)', () => {
        const realEmails = [
            'bob@mediacorp.com',
            'bob@pagerduty.com',
            'bob@important.com',
            'bob@layer3.com',
            'bob@supports.org',
            'bob@media.com',
            'bob@page.io',
        ];
        for (const email of realEmails) {
            const res = engine.RedactSync(`Contact ${email} today`);
            expect(res.RedactedText, `Failed to redact ${email}`).toBe('Contact [REDACTED_EMAIL_ADDRESS] today');
        }

        // Standalone CSS & MJ metadata directives remain unredacted
        expect(
            engine.DetectSync('@lookup:MJ: Entities.Name=Users @media (min-width: 1px) @import "a.css" @layer base').HasPII
        ).toBe(false);
    });

    it('is strictly idempotent across multi-value inputs, hash markers, and lowercase CUSTOM labels (F-12)', () => {
        for (const mode of ['redact', 'hash', 'pseudonymize'] as const) {
            const pass1 = engine.RedactSync('123-45-6789 and 234567891', { Mode: mode });
            expect(pass1.RedactionCount).toBe(1);
            expect(pass1.RedactedText).toContain('234567891');

            const pass2 = engine.RedactSync(pass1.RedactedText, { Mode: mode });
            expect(pass2.RedactedText).toBe(pass1.RedactedText);
            expect(pass2.RedactionCount).toBe(0);
        }

        // Lowercase CUSTOM marker label containing 'ssn' must not act as positive context for an adjacent bare number
        const customMarkerText = '[REDACTED_CUSTOM:patient_ssn_field] and 234567891';
        const customPass = engine.RedactSync(customMarkerText);
        expect(customPass.RedactedText).toBe(customMarkerText);
        expect(customPass.RedactionCount).toBe(0);
    });

    it('ignores @lookup/@media/@import, semver, ISO dates, and loopback IPs by default', () => {
        const text = [
            'CategoryID: @lookup:MJ: Action Categories.Name=Security',
            '@media (max-width: 768px) { @import "tokens.css"; }',
            'Release v1.2.3 and v1.2.3.4 on 2026-12-25',
            'Loopback 127.0.0.1 and private 192.168.0.10 and ::1',
        ].join('\n');

        expect(engine.DetectSync(text).HasPII).toBe(false);

        // Opting into loopback/private IP detection surfaces them
        const withPrivate = engine.DetectSync('Host 192.168.0.10 and 127.0.0.1', {
            IgnoreLoopbackAndPrivateIPs: false,
        });
        expect(withPrivate.Spans.map((s) => s.EntityType)).toEqual(['IP_ADDRESS', 'IP_ADDRESS']);
    });

    it('enforces UUID, placeholder, redaction-marker, and allow-list immunity with strict idempotency', () => {
        const uuid = '550e8400-e29b-41d4-a716-446655440000';
        const input = `Record ${uuid} email jane@example.org allow safe@corp.example and [[PII:PERSON_1]]`;
        const first = engine.RedactSync(input, {
            Mode: 'pseudonymize',
            AllowList: ['safe@corp.example'],
        });

        expect(first.RedactedText).toContain(uuid);
        expect(first.RedactedText).toContain('safe@corp.example');
        expect(first.RedactedText).toContain('[[PII:PERSON_1]]');
        expect(first.RedactedText).toContain('[[PII:EMAIL_ADDRESS_1]]');
        expect(first.RedactedText).not.toContain('jane@example.org');

        // Re-running redaction is strictly idempotent
        const second = engine.RedactSync(first.RedactedText, {
            Mode: 'redact',
            AllowList: ['safe@corp.example'],
        });
        expect(second.RedactedText).toBe(first.RedactedText);
        expect(second.RedactionCount).toBe(0);
    });

    it('resolves overlapping spans deterministically by priority, score, length, and merges identical-type adjacent spans', () => {
        const spans: PIISpan[] = [
            { Start: 0, End: 5, EntityType: 'PERSON', Score: 0.80, Priority: 60 },
            { Start: 5, End: 10, EntityType: 'PERSON', Score: 0.90, Priority: 60 }, // Adjacent same type -> merge
            { Start: 12, End: 25, EntityType: 'BEARER_TOKEN', Score: 0.96, Priority: 92 },
            { Start: 12, End: 25, EntityType: 'JWT', Score: 0.96, Priority: 95 }, // Higher priority wins
            { Start: 30, End: 35, EntityType: 'US_SSN', Score: 0.50, Priority: 75 }, // Below threshold
        ];

        const resolved = ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 });
        expect(resolved).toHaveLength(2);
        expect(resolved[0]).toMatchObject({ Start: 0, End: 10, EntityType: 'PERSON', Score: 0.90 });
        expect(resolved[1]).toMatchObject({ Start: 12, End: 25, EntityType: 'JWT' });
    });

    it('prevents overlapping output spans and never exposes covered text when spans cross or nest (F-4, F-8)', () => {
        // Crossing spans: every character in [0, 20) stays covered while preserving the higher-scoring LOCATION[8, 12)
        const reproSpans: PIISpan[] = [
            { Start: 0, End: 8, EntityType: 'PERSON', Score: 0.95, Priority: 60 },
            { Start: 8, End: 12, EntityType: 'LOCATION', Score: 0.90, Priority: 60 },
            { Start: 5, End: 20, EntityType: 'PERSON', Score: 0.80, Priority: 60 },
        ];
        const resolved = ResolveSpanConflicts(reproSpans, { ScoreThreshold: 0.70 });
        expect(resolved).toEqual([
            { Start: 0, End: 8, EntityType: 'PERSON', Score: 0.95, Priority: 60 },
            { Start: 8, End: 12, EntityType: 'LOCATION', Score: 0.90, Priority: 60 },
            { Start: 12, End: 20, EntityType: 'PERSON', Score: 0.80, Priority: 60 },
        ]);

        // Reverse rank: LOCATION[8,12) outranks both PERSON spans -> retains uncovered [12, 20) fragment (zero leak!)
        const reverseSpans: PIISpan[] = [
            { Start: 8, End: 12, EntityType: 'LOCATION', Score: 0.98, Priority: 60 },
            { Start: 0, End: 8, EntityType: 'PERSON', Score: 0.95, Priority: 60 },
            { Start: 5, End: 20, EntityType: 'PERSON', Score: 0.80, Priority: 60 },
        ];
        const resolvedReverse = ResolveSpanConflicts(reverseSpans, { ScoreThreshold: 0.70 });
        expect(resolvedReverse).toEqual([
            { Start: 0, End: 8, EntityType: 'PERSON', Score: 0.95, Priority: 60 },
            { Start: 8, End: 12, EntityType: 'LOCATION', Score: 0.98, Priority: 60 },
            { Start: 12, End: 20, EntityType: 'PERSON', Score: 0.80, Priority: 60 },
        ]);

        // End-to-end SD-JWT repro: JWT wins the core token while BEARER_TOKEN retains trailing disclosures (F-4)
        const sdJwt =
            'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345678~WyJzYWx0MSIsIm5hbWUiLCJKYW5lIl0~WyJzYWx0MiIsInNzbiIsIjEyMy00NS02Nzg5Il0~';
        const sdJwtRedacted = engine.RedactSync(sdJwt);
        expect(sdJwtRedacted.RedactedText).toBe('Authorization: Bearer [REDACTED_JWT][REDACTED_BEARER_TOKEN]');
        expect(sdJwtRedacted.RedactedText).not.toContain('WyJzYWx0');
        expect(sdJwtRedacted.RedactedText).not.toContain('~');
    });

    it('satisfies strict disjointness, exact union coverage, and priority-winner invariants across 400 randomized trials (F-4, F-8)', () => {
        const types = ['PERSON', 'LOCATION', 'ORGANIZATION', 'US_SSN', 'EMAIL_ADDRESS'] as const;
        let state = 0x12345678;
        const rand = (): number => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 4294967296;
        };

        for (let trial = 0; trial < 400; trial++) {
            const count = 3 + Math.floor(rand() * 25);
            const spans: PIISpan[] = [];
            for (let i = 0; i < count; i++) {
                const start = Math.floor(rand() * 40);
                const end = start + 1 + Math.floor(rand() * 18);
                spans.push({
                    Start: start,
                    End: end,
                    EntityType: types[Math.floor(rand() * types.length)],
                    Score: Number((0.65 + rand() * 0.35).toFixed(2)),
                    Priority: 50 + Math.floor(rand() * 4) * 10,
                });
            }

            const resolved = ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 });
            for (let i = 1; i < resolved.length; i++) {
                const prev = resolved[i - 1];
                const curr = resolved[i];
                expect(prev.End).toBeLessThanOrEqual(curr.Start);
                if (prev.End === curr.Start) {
                    expect(prev.EntityType).not.toBe(curr.EntityType);
                }
            }

            // Every character covered by an above-threshold span MUST be covered in the output (zero exposure!)
            const eligible = spans.filter((s) => s.End > s.Start && s.Score >= 0.70);
            for (let pos = 0; pos < 60; pos++) {
                const coveringEligible = eligible.some((s) => pos >= s.Start && pos < s.End);
                const coveringResolved = resolved.filter((s) => pos >= s.Start && pos < s.End);
                expect(coveringResolved.length).toBe(coveringEligible ? 1 : 0);
            }
        }
    });

    it('detects emails cleanly when adjacent punctuation, ellipses, hyphens, or numeric suffixes touch them (F-2)', () => {
        const cases: Array<{ Input: string; Expected: string }> = [
            {
                Input: 'mail jane.doe@example.com...thanks',
                Expected: 'mail [REDACTED_EMAIL_ADDRESS]...thanks',
            },
            {
                Input: 'mail jane.doe@example.com- thanks',
                Expected: 'mail [REDACTED_EMAIL_ADDRESS]- thanks',
            },
            {
                Input: 'jane.doe@example.com-2024',
                Expected: '[REDACTED_EMAIL_ADDRESS]-2024',
            },
            {
                Input: 'jane.doe@example.com--',
                Expected: '[REDACTED_EMAIL_ADDRESS]--',
            },
            {
                Input: 'file jane.doe@example.com.2024',
                Expected: 'file [REDACTED_EMAIL_ADDRESS].2024',
            },
            {
                Input: 'Email...jane.doe@example.com',
                Expected: 'Email...[REDACTED_EMAIL_ADDRESS]',
            },
            {
                Input: 'Ref jane.doe@example.co.uk-2024 and bob@sub-domain.example.org',
                Expected: 'Ref [REDACTED_EMAIL_ADDRESS]-2024 and [REDACTED_EMAIL_ADDRESS]',
            },
            {
                Input: 'Edge jane.doe@example.com-.foo and jane.doe@example.com.-foo',
                Expected: 'Edge [REDACTED_EMAIL_ADDRESS]-.foo and [REDACTED_EMAIL_ADDRESS].-foo',
            },
        ];

        for (const tc of cases) {
            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Input: ${tc.Input}`).toBe(tc.Expected);
        }
    });

    it('rejects forged redaction/hash/placeholder markers embedding raw PII while keeping valid markers immune (F-9)', () => {
        const bypassAttempts: Array<{ Input: string; Secret: string }> = [
            { Input: '[REDACTED_123-45-6789]', Secret: '123-45-6789' },
            { Input: '[HASH:4111111111111111]', Secret: '4111111111111111' },
            { Input: '[[PII:4111111111111111]]', Secret: '4111111111111111' },
            { Input: '[[PII:A_4111111111111111]]', Secret: '4111111111111111' },
            { Input: '[[PII:CARD_4111111111111111_1]]', Secret: '4111111111111111' },
            { Input: '[REDACTED_CUSTOM:ssn_123-45-6789]', Secret: '123-45-6789' },
            { Input: '[REDACTED_CUSTOM:DE89370400440532013000]', Secret: 'DE89370400440532013000' },
            { Input: '[HASH:US_SSN:4111111111111111]', Secret: '4111111111111111' },
            { Input: '[HASH:CUSTOM:card_4111111111111111:deadbeef1234]', Secret: '4111111111111111' },
            {
                Input: '[REDACTED_CUSTOM:ghp_1234567890abcdefghij1234567890abcd]',
                Secret: 'ghp_1234567890abcdefghij1234567890abcd',
            },
        ];

        for (const attempt of bypassAttempts) {
            const res = engine.RedactSync(attempt.Input);
            expect(res.RedactionCount, `Expected bypass blocked for ${attempt.Input}`).toBeGreaterThanOrEqual(1);
            expect(res.RedactedText, `Secret leaked in ${attempt.Input}`).not.toContain(attempt.Secret);
        }

        // Legitimate operator-emitted markers remain strictly immune
        const validMarkers =
            '[REDACTED_US_SSN] [REDACTED_CUSTOM:FORCED_REDACTION] [HASH:US_SSN:a1b2c3d4e5f6] [[PII:US_SSN_1]] [[PII:CUSTOM_PATIENT_CODE_1]]';
        const validRes = engine.RedactSync(validMarkers);
        expect(validRes.RedactionCount).toBe(0);
        expect(validRes.RedactedText).toBe(validMarkers);
    });

    it('auto-enables AdditionalRecognizers and RegisterRecognizer under built-in profiles without requiring Stage 2 (F-10)', async () => {
        const empRecognizer: IPIIRecognizer = {
            Name: 'CustomEmpRecognizer',
            EntityType: 'CUSTOM:EMP',
            Priority: 70,
            PositiveContextWords: [],
            NegativeContextWords: [],
            ContextBoostDelta: 0,
            NegativeContextPenalty: 0,
            Detect(text: string) {
                const regex = /\bEMP-\d{4}\b/g;
                const hits = [];
                let m = regex.exec(text);
                while (m !== null) {
                    hits.push({
                        Start: m.index,
                        End: m.index + m[0].length,
                        EntityType: this.EntityType,
                        BaseScore: 0.95,
                        Priority: this.Priority,
                        RecognizerName: this.Name,
                    });
                    m = regex.exec(text);
                }
                return hits;
            },
        };

        const badgeRecognizer: IPIIRecognizer = {
            Name: 'CustomBadgeRecognizer',
            EntityType: 'CUSTOM:BADGE',
            Priority: 70,
            PositiveContextWords: [],
            NegativeContextWords: [],
            ContextBoostDelta: 0,
            NegativeContextPenalty: 0,
            Detect(text: string) {
                const regex = /\bBDG-\d{5}\b/g;
                const hits = [];
                let m = regex.exec(text);
                while (m !== null) {
                    hits.push({
                        Start: m.index,
                        End: m.index + m[0].length,
                        EntityType: this.EntityType,
                        BaseScore: 0.95,
                        Priority: this.Priority,
                        RecognizerName: this.Name,
                    });
                    m = regex.exec(text);
                }
                return hits;
            },
        };

        const customEngine = new PIIProtectionEngine({ AdditionalRecognizers: [empRecognizer] });
        customEngine.RegisterRecognizer(badgeRecognizer);

        // Sync redaction works out of the box under default StructuredPII profile
        const syncRes = customEngine.RedactSync('id EMP-1234 badge BDG-54321');
        expect(syncRes.RedactedText).toBe('id [REDACTED_CUSTOM:EMP] badge [REDACTED_CUSTOM:BADGE]');
        expect(syncRes.RedactionCount).toBe(2);

        // Async Detect/Redact with NO Stage-2 model succeeds cleanly even under FailClosed (deterministic recognizer!)
        const asyncRes = await customEngine.Redact('id EMP-1234', { Stage2FailureMode: 'FailClosed' });
        expect(asyncRes.RedactedText).toBe('id [REDACTED_CUSTOM:EMP]');
        expect(asyncRes.Stage2Used).toBe(false);
        expect(asyncRes.Stage2Degraded).toBe(false);

        // Explicit EntityTypes still narrows detection and excludes custom recognizers not requested
        const narrowed = customEngine.DetectSync('id EMP-1234 SSN 123-45-6789', { EntityTypes: ['US_SSN'] });
        expect(narrowed.Spans.map((s) => s.EntityType)).toEqual(['US_SSN']);
    });

    it('keeps formatted phones and validated ITINs redacted near issue/order/ticket/invoice/port words while penalizing bare runs (F-1)', async () => {
        const formattedCases: Array<{ Input: string; Expected: string; EntityType: 'PHONE_NUMBER' | 'US_ITIN' }> = [
            {
                Input: 'I have an issue logging in, reach me at 555-234-5678',
                Expected: 'I have an issue logging in, reach me at [REDACTED_PHONE_NUMBER]',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Input: 'My order never arrived, reach me at 555-234-5678 please',
                Expected: 'My order never arrived, reach me at [REDACTED_PHONE_NUMBER] please',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Input: 'Ticket 4411: customer number is (555) 234-5678',
                Expected: 'Ticket 4411: customer number is [REDACTED_PHONE_NUMBER]',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Input: 'Order 12, WhatsApp +442079460958',
                Expected: 'Order 12, WhatsApp [REDACTED_PHONE_NUMBER]',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Input: 'Port 443 timeout, callback 555-234-5678',
                Expected: 'Port 443 timeout, callback [REDACTED_PHONE_NUMBER]',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Input: 'Invoice for John, 912-70-1234',
                Expected: 'Invoice for John, [REDACTED_US_ITIN]',
                EntityType: 'US_ITIN',
            },
            {
                Input: 'Issue 9, order 12, ticket 3, port 8080: 912-70-1234',
                Expected: 'Issue 9, order 12, ticket 3, port 8080: [REDACTED_US_ITIN]',
                EntityType: 'US_ITIN',
            },
        ];

        for (const tc of formattedCases) {
            const syncDetect = engine.DetectSync(tc.Input);
            expect(syncDetect.HasPII, `DetectSync missed: ${tc.Input}`).toBe(true);
            expect(syncDetect.Spans[0].EntityType).toBe(tc.EntityType);

            const hipaaSync = engine.RedactSync(tc.Input, { Profile: 'HIPAA_SafeHarbor' });
            expect(hipaaSync.RedactedText, `HIPAA RedactSync missed: ${tc.Input}`).toBe(tc.Expected);

            const asyncRedact = await engine.Redact(tc.Input);
            expect(asyncRedact.RedactedText, `Async Redact missed: ${tc.Input}`).toBe(tc.Expected);
            expect(asyncRedact.Stage2Degraded).toBe(false);
        }

        // Bare 9-digit numeric runs STILL receive the full negative penalty
        for (const bare of [
            'Issue 123456789 logged',
            'Order 123456789 shipped',
            'Ticket 123456789 closed',
            'Invoice 123456789 paid',
            'Port 123456789 listening',
        ]) {
            expect(engine.DetectSync(bare).HasPII, `Bare run should not match: ${bare}`).toBe(false);
        }
    });

    it('detects IPv6 addresses adjacent to leading and trailing delimiter colons (F-3)', () => {
        expect(engine.RedactSync('client 2001:4860:4860::8888: connection refused').RedactedText).toBe(
            'client [REDACTED_IP_ADDRESS]: connection refused'
        );
        expect(engine.RedactSync('ip:2001:4860:4860::8888').RedactedText).toBe('ip:[REDACTED_IP_ADDRESS]');
        expect(engine.RedactSync('ip:2001:4860:4860::8888: connection refused').RedactedText).toBe(
            'ip:[REDACTED_IP_ADDRESS]: connection refused'
        );
        // Full 39-char canonical IPv6 wrapped in delimiter colons (raw run length 41 -> trimmed 39)
        expect(engine.RedactSync('ip:2001:0db8:85a3:0000:0000:8a2e:0370:7334: ok').RedactedText).toBe(
            'ip:[REDACTED_IP_ADDRESS]: ok'
        );
        // Trailing `::` is preserved while leading delimiter `:` is trimmed
        expect(engine.RedactSync('ip:2001:db8::').RedactedText).toBe('ip:[REDACTED_IP_ADDRESS]');
        // Loopback with trailing colon when loopback detection is enabled
        expect(engine.RedactSync('::1: refused', { IgnoreLoopbackAndPrivateIPs: false }).RedactedText).toBe(
            '[REDACTED_IP_ADDRESS]: refused'
        );

        // Invalid triple colon and alphanumeric-attached forms stay unredacted
        expect(engine.DetectSync('bad 2001:4860:4860:::8888 host2001:4860:4860::8888: 2001:4860:4860::8888z').HasPII).toBe(
            false
        );
    });

    it('detects Unicode, combining-mark, IDN, and apostrophe/atext emails while trimming surrounding quotes (F-4)', () => {
        const cases: Array<{ Input: string; Expected: string; Raw: string }> = [
            { Input: 'josé@example.com', Expected: '[REDACTED_EMAIL_ADDRESS]', Raw: 'josé@example.com' },
            { Input: 'jane@münchen.de', Expected: '[REDACTED_EMAIL_ADDRESS]', Raw: 'jane@münchen.de' },
            { Input: 'josé.garcia@example.com', Expected: '[REDACTED_EMAIL_ADDRESS]', Raw: 'josé.garcia@example.com' },
            { Input: "o'brien@example.com", Expected: '[REDACTED_EMAIL_ADDRESS]', Raw: "o'brien@example.com" },
            {
                Input: 'jose\u0301.garcia@mu\u0308nchen.de',
                Expected: '[REDACTED_EMAIL_ADDRESS]',
                Raw: 'jose\u0301.garcia@mu\u0308nchen.de',
            },
            {
                Input: 'пользователь@пример.рф',
                Expected: '[REDACTED_EMAIL_ADDRESS]',
                Raw: 'пользователь@пример.рф',
            },
            { Input: '田中@例え.jp', Expected: '[REDACTED_EMAIL_ADDRESS]', Raw: '田中@例え.jp' },
            {
                Input: "Contact patrick.o'connor@münchen.de today",
                Expected: 'Contact [REDACTED_EMAIL_ADDRESS] today',
                Raw: "patrick.o'connor@münchen.de",
            },
            {
                Input: 'Reach r&d+alerts#1@example.com or a!b$c^d~e@example.org',
                Expected: 'Reach [REDACTED_EMAIL_ADDRESS] or [REDACTED_EMAIL_ADDRESS]',
                Raw: 'r&d+alerts#1@example.com',
            },
            { Input: "Contact 'a@b.com' please", Expected: "Contact '[REDACTED_EMAIL_ADDRESS]' please", Raw: 'a@b.com' },
            {
                Input: "Email 'o'brien@example.com' now",
                Expected: "Email '[REDACTED_EMAIL_ADDRESS]' now",
                Raw: "o'brien@example.com",
            },
            { Input: 'Use `a@b.com` here', Expected: 'Use `[REDACTED_EMAIL_ADDRESS]` here', Raw: 'a@b.com' },
            { Input: 'Bold **jane@example.com** text', Expected: 'Bold **[REDACTED_EMAIL_ADDRESS]** text', Raw: 'jane@example.com' },
            { Input: 'email=josé@münchen.de', Expected: 'email=[REDACTED_EMAIL_ADDRESS]', Raw: 'josé@münchen.de' },
            { Input: '😀josé@münchen.de', Expected: '😀[REDACTED_EMAIL_ADDRESS]', Raw: 'josé@münchen.de' },
        ];

        for (const tc of cases) {
            const detect = engine.DetectSync(tc.Input, { IncludeRawValue: true });
            expect(detect.HasPII, `Missed email in: ${tc.Input}`).toBe(true);
            expect(detect.Spans[0].RawValue, `Wrong raw slice for: ${tc.Input}`).toBe(tc.Raw);

            const redacted = engine.RedactSync(tc.Input);
            expect(redacted.RedactedText, `Wrong redaction for: ${tc.Input}`).toBe(tc.Expected);
        }

        // Pseudonymize vaults the complete apostrophe & Unicode addresses cleanly
        const pseudo = engine.RedactSync("Contact o'brien@example.com and josé.garcia@münchen.de", {
            Mode: 'pseudonymize',
        });
        expect(pseudo.RedactedText).toBe('Contact [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_2]]');
        expect(engine.Rehydrate(pseudo.RedactedText, pseudo.Vault!).Text).toBe(
            "Contact o'brien@example.com and josé.garcia@münchen.de"
        );
    });

    it('does not redact ordinary prose after bearer while still redacting structured tokens and Authorization headers (F-7)', async () => {
        const negativeProse = [
            'Use Bearer authentication for the API',
            'the standard bearer Jonathan spoke',
            'the standard bearer Jonathan.',
            'Use BEARER CREDENTIALS with oauth',
            'Authorization header uses Bearer authentication',
        ];

        for (const prose of negativeProse) {
            expect(engine.RedactSync(prose).RedactedText, `False positive on: ${prose}`).toBe(prose);
            expect(engine.RedactSync(prose, { Profile: 'CredentialsOnly' }).RedactedText).toBe(prose);
            expect(engine.RedactSync(prose, { Profile: 'HIPAA_SafeHarbor' }).RedactedText).toBe(prose);
            const asyncRes = await engine.Redact(prose, { Stage2FailureMode: 'FailClosed' });
            expect(asyncRes.RedactedText).toBe(prose);
            expect(asyncRes.Stage2Degraded).toBe(false);
        }

        const positiveCredentials: Array<{ Input: string; Expected: string }> = [
            {
                Input: 'Authorization: Bearer secretwordtoken',
                Expected: 'Authorization: Bearer [REDACTED_BEARER_TOKEN]',
            },
            {
                Input: 'Proxy-Authorization: Bearer secretwordtoken',
                Expected: 'Proxy-Authorization: Bearer [REDACTED_BEARER_TOKEN]',
            },
            {
                Input: '"Authorization": "Bearer secretwordtoken"',
                Expected: '"Authorization": "Bearer [REDACTED_BEARER_TOKEN]"',
            },
            {
                Input: 'Authorization=Bearer secretwordtoken',
                Expected: 'Authorization=Bearer [REDACTED_BEARER_TOKEN]',
            },
            {
                Input: 'Send Authorization: Bearer secretwordtoken.',
                Expected: 'Send Authorization: Bearer [REDACTED_BEARER_TOKEN].',
            },
            {
                Input: 'Use Bearer token123456 for API',
                Expected: 'Use Bearer [REDACTED_BEARER_TOKEN] for API',
            },
            {
                Input: 'Use Bearer opaque_secret_token for API',
                Expected: 'Use Bearer [REDACTED_BEARER_TOKEN] for API',
            },
            {
                Input: 'Use Bearer aBcDeFgHiJkLmN for API',
                Expected: 'Use Bearer [REDACTED_BEARER_TOKEN] for API',
            },
        ];

        for (const tc of positiveCredentials) {
            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Missed bearer token in: ${tc.Input}`).toBe(tc.Expected);
        }
    });

    it('matches context labels ending in # for single words, phrases, and ExtractContextWindow (F-2)', () => {
        const labeledCases: Array<{ Input: string; Expected: string; EntityType: string }> = [
            { Input: 'SSN# 123456789', Expected: 'SSN# [REDACTED_US_SSN]', EntityType: 'US_SSN' },
            { Input: 'SSN#123456789', Expected: 'SSN#[REDACTED_US_SSN]', EntityType: 'US_SSN' },
            { Input: 'SSN#: 123456789', Expected: 'SSN#: [REDACTED_US_SSN]', EntityType: 'US_SSN' },
            { Input: 'TIN# 123456789', Expected: 'TIN# [REDACTED_US_SSN]', EntityType: 'US_SSN' },
            { Input: 'TIN# 912701234', Expected: 'TIN# [REDACTED_US_ITIN]', EntityType: 'US_ITIN' },
            { Input: 'NPI# 1234567893', Expected: 'NPI# [REDACTED_US_NPI]', EntityType: 'US_NPI' },
            { Input: 'Routing# 021000021', Expected: 'Routing# [REDACTED_US_ABA_ROUTING]', EntityType: 'US_ABA_ROUTING' },
            { Input: 'ABA#: 021000021', Expected: 'ABA#: [REDACTED_US_ABA_ROUTING]', EntityType: 'US_ABA_ROUTING' },
            { Input: 'EIN# 12-3456789', Expected: 'EIN# [REDACTED_US_EIN]', EntityType: 'US_EIN' },
            { Input: 'License# D9876543', Expected: 'License# [REDACTED_US_DRIVER_LICENSE]', EntityType: 'US_DRIVER_LICENSE' },
            // Multi-word phrase tokens ending in '#'
            { Input: 'Social Security# 123456789', Expected: 'Social Security# [REDACTED_US_SSN]', EntityType: 'US_SSN' },
            { Input: 'Social# Security 123456789', Expected: 'Social# Security [REDACTED_US_SSN]', EntityType: 'US_SSN' },
            { Input: 'Tax ID# 12-3456789', Expected: 'Tax ID# [REDACTED_US_EIN]', EntityType: 'US_EIN' },
            { Input: 'Driver License# D9876543', Expected: 'Driver License# [REDACTED_US_DRIVER_LICENSE]', EntityType: 'US_DRIVER_LICENSE' },
            { Input: 'Routing Number# 021000021', Expected: 'Routing Number# [REDACTED_US_ABA_ROUTING]', EntityType: 'US_ABA_ROUTING' },
        ];

        for (const tc of labeledCases) {
            const detect = engine.DetectSync(tc.Input);
            expect(detect.HasPII, `Expected detection for ${tc.Input}`).toBe(true);
            expect(detect.Spans[0].EntityType, `Wrong type for ${tc.Input}`).toBe(tc.EntityType);

            const redacted = engine.RedactSync(tc.Input);
            expect(redacted.RedactedText, `Wrong redaction for ${tc.Input}`).toBe(tc.Expected);
        }

        // Negative context labels ending in '#' still suppress ambiguous bare runs
        expect(engine.DetectSync('Order# 123456789').HasPII).toBe(false);
        expect(engine.DetectSync('Invoice#: 123456789').HasPII).toBe(false);

        // ExtractContextWindow emits both raw '#' and stripped forms consistently
        const ssnWin = ExtractContextWindow('SSN#: 123456789', 6, 15);
        expect(ssnWin.Tokens.has('ssn#')).toBe(true);
        expect(ssnWin.Tokens.has('ssn')).toBe(true);
        expect(ssnWin.NormalizedWindow).toBe('ssn');

        const dlWin = ExtractContextWindow('Driver License#: D9876543', 17, 25);
        expect(dlWin.Tokens.has('license#')).toBe(true);
        expect(dlWin.Tokens.has('license')).toBe(true);
        expect(dlWin.NormalizedWindow).toBe('driver license');

        // DocumentContextIndex (>= 16 candidates) matches per-span behavior for '#'-suffixed labels including no-space 'SSN#123456789'
        const denseWithSpace = 'SSN# 123456789; '.repeat(20);
        expect(engine.DetectSync(denseWithSpace).Spans).toHaveLength(20);
        const denseNoSpace = 'SSN#123456789; '.repeat(20);
        expect(engine.DetectSync(denseNoSpace).Spans).toHaveLength(20);
    });

    it('detects context-gated bare 9-digit ITINs while rejecting bare runs without context or with invalid groups (F-5)', () => {
        const positiveCases = [
            { Input: 'ITIN: 912701234', Expected: 'ITIN: [REDACTED_US_ITIN]' },
            { Input: 'ITIN# 912701234', Expected: 'ITIN# [REDACTED_US_ITIN]' },
            { Input: 'Taxpayer 912701234 verified', Expected: 'Taxpayer [REDACTED_US_ITIN] verified' },
            { Input: 'IRS tax id 912881234', Expected: 'IRS tax id [REDACTED_US_ITIN]' },
        ];
        for (const tc of positiveCases) {
            const detect = engine.DetectSync(tc.Input);
            expect(detect.HasPII, `Missed bare ITIN in: ${tc.Input}`).toBe(true);
            expect(detect.Spans[0].EntityType).toBe('US_ITIN');
            expect(engine.RedactSync(tc.Input).RedactedText).toBe(tc.Expected);
        }

        // Bare 9-digit ITIN without positive context, with negative context, or with invalid middle group stays unredacted
        expect(engine.DetectSync('Reference 912701234 complete').HasPII).toBe(false);
        expect(engine.DetectSync('Order 912701234 shipped').HasPII).toBe(false);
        expect(engine.DetectSync('ITIN: 912691234').HasPII).toBe(false);
    });

    it('detects dotted NANP phone numbers with country code while keeping IPv4 and semver rejected (F-6)', () => {
        expect(engine.RedactSync('Call +1.703.555.0199 now').RedactedText).toBe(
            'Call [REDACTED_PHONE_NUMBER] now'
        );
        expect(engine.RedactSync('Call 1.703.555.0199 now').RedactedText).toBe(
            'Call [REDACTED_PHONE_NUMBER] now'
        );
        expect(engine.RedactSync('Phone +1.703.555.0199.').RedactedText).toBe(
            'Phone [REDACTED_PHONE_NUMBER].'
        );
        expect(engine.RedactSync('Phone 1.703.555.0199.').RedactedText).toBe(
            'Phone [REDACTED_PHONE_NUMBER].'
        );

        // Semver and numeric continuations stay rejected; valid IPv4 still classifies as IP_ADDRESS
        expect(engine.DetectSync('Release v1.703.555.0199 and 1.703.555.0199.1 and Version 1.2.3.4.5').HasPII).toBe(
            false
        );
        const ipRes = engine.DetectSync('Host 203.0.113.42');
        expect(ipRes.Spans.map((s) => s.EntityType)).toEqual(['IP_ADDRESS']);

        // Two emails separated by a hyphen are detected as two distinct emails (F-3)
        const hyphenEmails = engine.RedactSync('alice@example.com-bob@example.org');
        expect(hyphenEmails.RedactedText).toBe('[REDACTED_EMAIL_ADDRESS]-[REDACTED_EMAIL_ADDRESS]');
        expect(hyphenEmails.RedactionCount).toBe(2);
    });

    it('detects NANP phone numbers preceded by tokens ending in 1 while preserving semver/dotted negatives (Cycle 2 F-1)', async () => {
        const leakRepros: Array<{ Input: string; Expected: string; Raw: string }> = [
            {
                Input: 'Seen 12/21/2021 703-555-0199',
                Expected: 'Seen 12/21/2021 [REDACTED_PHONE_NUMBER]',
                Raw: '703-555-0199',
            },
            {
                Input: '12:01 703-555-0199',
                Expected: '12:01 [REDACTED_PHONE_NUMBER]',
                Raw: '703-555-0199',
            },
            {
                Input: 'Suite 301 703-555-0199',
                Expected: 'Suite 301 [REDACTED_PHONE_NUMBER]',
                Raw: '703-555-0199',
            },
            {
                Input: 'Apt 21 (703) 555-0199',
                Expected: 'Apt 21 [REDACTED_PHONE_NUMBER]',
                Raw: '(703) 555-0199',
            },
            {
                Input: '1001\t703-555-0199\tJane',
                Expected: '1001\t[REDACTED_PHONE_NUMBER]\tJane',
                Raw: '703-555-0199',
            },
            {
                Input: 'Suite 302 703-555-0199',
                Expected: 'Suite 302 [REDACTED_PHONE_NUMBER]',
                Raw: '703-555-0199',
            },
            {
                Input: '1002\t703-555-0199\tJane',
                Expected: '1002\t[REDACTED_PHONE_NUMBER]\tJane',
                Raw: '703-555-0199',
            },
            {
                Input: '12:01\u00a0703-555-0199',
                Expected: '12:01\u00a0[REDACTED_PHONE_NUMBER]',
                Raw: '703-555-0199',
            },
        ];

        for (const tc of leakRepros) {
            const det = engine.DetectSync(tc.Input, { IncludeRawValue: true });
            expect(det.HasPII, `Missed phone in: ${JSON.stringify(tc.Input)}`).toBe(true);
            expect(det.Spans[0].EntityType).toBe('PHONE_NUMBER');
            expect(det.Spans[0].RawValue).toBe(tc.Raw);
            expect(engine.RedactSync(tc.Input).RedactedText).toBe(tc.Expected);
        }

        // Sweep all 1,000 values N = 100..1099 (covering all 100 values ending in '1')
        for (let n = 100; n <= 1099; n++) {
            const input = `Ref ${n} 703-555-0199`;
            expect(engine.RedactSync(input).RedactedText, `Leaked for N=${n}`).toBe(
                `Ref ${n} [REDACTED_PHONE_NUMBER]`
            );
        }

        // Valid country-code prefixes remain intact
        expect(engine.RedactSync('Ref 2021 1-703-555-0199').RedactedText).toBe('Ref 2021 [REDACTED_PHONE_NUMBER]');
        expect(engine.RedactSync('1001\t+1 (703) 555-0199').RedactedText).toBe('1001\t[REDACTED_PHONE_NUMBER]');
        expect(engine.RedactSync('123-45-6781 703-555-0199').RedactedText).toBe(
            '[REDACTED_US_SSN] [REDACTED_PHONE_NUMBER]'
        );

        // Semver, dotted continuations, and hyphen-joined numeric IDs remain rejected
        for (const neg of ['v1.703.555.0199', '1.703.555.0199.1', '101.703.555.0199', '2021-703-555-0199', 'foo1-703-555-0199']) {
            expect(engine.DetectSync(neg).HasPII, `False positive on: ${neg}`).toBe(false);
        }

        // ScrubStructured with phone field hint also redacts cleanly
        const structured = await engine.ScrubStructured({
            phone: 'Suite 301 703-555-0199',
            tsvRow: '1001\t703-555-0199\tJane',
            aptPhone: 'Apt 21 (703) 555-0199',
        });
        expect(structured.ScrubbedData).toEqual({
            phone: 'Suite 301 [REDACTED_PHONE_NUMBER]',
            tsvRow: '1001\t[REDACTED_PHONE_NUMBER]\tJane',
            aptPhone: 'Apt 21 [REDACTED_PHONE_NUMBER]',
        });
    });

    it('detects adjacent payment cards joined directly by ASCII hyphen or U+2212 minus sign (Cycle 2 F-2)', () => {
        const joinedCases: Array<{ Input: string; Expected: string; Count: number }> = [
            {
                Input: '4111111111111111-5500000000000004',
                Expected: '[REDACTED_CREDIT_CARD]-[REDACTED_CREDIT_CARD]',
                Count: 2,
            },
            {
                Input: '4111-1111-1111-1111\u22125500-0000-0000-0004',
                Expected: '[REDACTED_CREDIT_CARD]\u2212[REDACTED_CREDIT_CARD]',
                Count: 2,
            },
            {
                Input: '4111-1111-1111-1111-5500-0000-0000-0004',
                Expected: '[REDACTED_CREDIT_CARD]-[REDACTED_CREDIT_CARD]',
                Count: 2,
            },
            {
                Input: '4111 1111 1111 1111-5500 0000 0000 0004',
                Expected: '[REDACTED_CREDIT_CARD]-[REDACTED_CREDIT_CARD]',
                Count: 2,
            },
            {
                Input: '4111111111111111\u22125500000000000004',
                Expected: '[REDACTED_CREDIT_CARD]\u2212[REDACTED_CREDIT_CARD]',
                Count: 2,
            },
            {
                Input: '4111-1111-1111-1111-5500-0000-0000-0004-6011-1111-1111-1117',
                Expected: '[REDACTED_CREDIT_CARD]-[REDACTED_CREDIT_CARD]-[REDACTED_CREDIT_CARD]',
                Count: 3,
            },
        ];

        for (const tc of joinedCases) {
            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Failed joined card case: ${JSON.stringify(tc.Input)}`).toBe(tc.Expected);
            expect(res.RedactionCount).toBe(tc.Count);
        }

        // Pseudonymize + rehydrate round-trip on ASCII hyphen joined cards
        const pseudo = engine.RedactSync('4111111111111111-5500000000000004', { Mode: 'pseudonymize' });
        expect(pseudo.RedactedText).toBe('[[PII:CREDIT_CARD_1]]-[[PII:CREDIT_CARD_2]]');
        expect(engine.Rehydrate(pseudo.RedactedText, pseudo.Vault!).Text).toBe(
            '4111111111111111-5500000000000004'
        );

        // Non-card numeric prefix with hyphen stays rejected, and invalid-Luhn second card stays unredacted
        expect(engine.DetectSync('999-4111-1111-1111-1111').HasPII).toBe(false);
        expect(engine.RedactSync('4111111111111111-5500000000000005').RedactedText).toBe(
            '[REDACTED_CREDIT_CARD]-5500000000000005'
        );
    });

    it('detects context-gated bare 10-digit and 11-digit NANP phone numbers while yielding to US_NPI and rejecting negatives (Cycle 3 F-5)', async () => {
        const positiveCases: Array<{ Input: string; Expected: string }> = [
            { Input: 'Phone: 7035550199', Expected: 'Phone: [REDACTED_PHONE_NUMBER]' },
            { Input: 'phone 17035550199', Expected: 'phone [REDACTED_PHONE_NUMBER]' },
            { Input: 'Phone# 7035550199', Expected: 'Phone# [REDACTED_PHONE_NUMBER]' },
            { Input: 'Mobile: 7035550199', Expected: 'Mobile: [REDACTED_PHONE_NUMBER]' },
            { Input: 'Callback 17035550199 today', Expected: 'Callback [REDACTED_PHONE_NUMBER] today' },
            { Input: 'Cell phone: 7035550199', Expected: 'Cell phone: [REDACTED_PHONE_NUMBER]' },
            { Input: 'Contact number: 7035550199', Expected: 'Contact number: [REDACTED_PHONE_NUMBER]' },
            { Input: 'Fax: 7035550199', Expected: 'Fax: [REDACTED_PHONE_NUMBER]' },
            { Input: 'SMS 7035550199', Expected: 'SMS [REDACTED_PHONE_NUMBER]' },
            { Input: 'Tel 2125550144 ext 4', Expected: 'Tel [REDACTED_PHONE_NUMBER] ext 4' },
        ];
        for (const tc of positiveCases) {
            const det = engine.DetectSync(tc.Input);
            expect(det.HasPII, `Missed bare phone in: ${tc.Input}`).toBe(true);
            expect(det.Spans[0].EntityType).toBe('PHONE_NUMBER');
            expect(engine.RedactSync(tc.Input).RedactedText).toBe(tc.Expected);
        }

        // Priority stays strictly below US_NPI (65): valid 10-digit NPI wins when clinical context is present
        const npiNum = '2234567891'; // Valid CMS NPI (starts with 2, passes 80840 Luhn) AND valid NANP shape
        expect(ValidateUSNPI(npiNum)).toBe(true);
        const npiOnly = engine.DetectSync(`Provider NPI: ${npiNum}`);
        expect(npiOnly.Spans).toHaveLength(1);
        expect(npiOnly.Spans[0].EntityType).toBe('US_NPI');

        const npiAndPhone = engine.DetectSync(`Provider phone NPI: ${npiNum}`);
        expect(npiAndPhone.Spans).toHaveLength(1);
        expect(npiAndPhone.Spans[0].EntityType).toBe('US_NPI');

        const phoneOnly = engine.DetectSync(`Phone: ${npiNum}`);
        expect(phoneOnly.Spans).toHaveLength(1);
        expect(phoneOnly.Spans[0].EntityType).toBe('PHONE_NUMBER');

        // Negative cases: CRM contact/call/cell IDs, no context, order/invoice/ticket context, invalid NPA/NXX, dotted
        const negativeCases = [
            'HubSpot contact 7035550199 synced',
            'Logged call 9876543210 completed',
            'Call ID 9876543210 recorded',
            'Cell count 2345678901 reached',
            'Reference 7035550199 logged',
            'Order 7035550199 confirmed',
            'Invoice 17035550199 paid',
            'Ticket 7035550199 closed',
            'Phone: 1035550199', // Invalid NPA starting with 1
            'Phone: 7031550199', // Invalid NXX starting with 1
            'Phone: 27035550199', // 11 digits not starting with 1
            'Phone: 7035550199.1', // Dotted continuation
            'Phone: 1.7035550199', // Preceding dot
        ];
        for (const neg of negativeCases) {
            expect(engine.DetectSync(neg).HasPII, `False positive on: ${neg}`).toBe(false);
        }

        // E.164 `+17035550199` emits a single E.164 span without creating a duplicate ambiguous bare candidate
        const e164Res = await engine.Redact('Number +17035550199', { Stage2FailureMode: 'FailClosed' });
        expect(e164Res.RedactedText).toBe('Number [REDACTED_PHONE_NUMBER]');
        expect(e164Res.Stage2Degraded).toBe(false);
    });

    it('detects phone numbers with glued x/ext extensions and +1( without separator while preserving negatives (Cycle 4 F-1)', async () => {
        const positiveCases: Array<{ Input: string; Expected: string; Raw: string }> = [
            { Input: 'Phone: 703-555-0199x12', Expected: 'Phone: [REDACTED_PHONE_NUMBER]', Raw: '703-555-0199x12' },
            { Input: '(703) 555-0199x5', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '(703) 555-0199x5' },
            { Input: '703-555-0199ext5', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '703-555-0199ext5' },
            { Input: '+17035550199x2', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '+17035550199x2' },
            { Input: '+1(703)555-0199', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '+1(703)555-0199' },
            { Input: '+1(703) 555-0199', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '+1(703) 555-0199' },
            { Input: '1(703)555-0199', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '1(703)555-0199' },
            { Input: 'tel:+1(703)555-0199x42', Expected: 'tel:[REDACTED_PHONE_NUMBER]', Raw: '+1(703)555-0199x42' },
            { Input: '703-555-0199ext.12', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '703-555-0199ext.12' },
            { Input: '703-555-0199X123456', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '703-555-0199X123456' },
            { Input: '703-555-0199EXT99', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '703-555-0199EXT99' },
            { Input: '+442079460958x42', Expected: '[REDACTED_PHONE_NUMBER]', Raw: '+442079460958x42' },
            { Input: 'Phone: 7035550199x12', Expected: 'Phone: [REDACTED_PHONE_NUMBER]', Raw: '7035550199x12' },
            { Input: 'Phone: 703-555-0199x12.', Expected: 'Phone: [REDACTED_PHONE_NUMBER].', Raw: '703-555-0199x12' },
        ];
        for (const tc of positiveCases) {
            const det = engine.DetectSync(tc.Input, { IncludeRawValue: true });
            expect(det.HasPII, `Missed phone form: ${tc.Input}`).toBe(true);
            expect(det.Spans).toHaveLength(1);
            expect(det.Spans[0].EntityType).toBe('PHONE_NUMBER');
            expect(det.Spans[0].RawValue).toBe(tc.Raw);
            expect(engine.RedactSync(tc.Input).RedactedText).toBe(tc.Expected);
        }

        // Pseudonymization + rehydration round-trip preserves exact glued extensions and +1( formatting
        const pseudo = engine.RedactSync('Direct +1(703)555-0199 and desk 703-555-0199x12', {
            Mode: 'pseudonymize',
        });
        expect(pseudo.RedactedText).toBe('Direct [[PII:PHONE_NUMBER_1]] and desk [[PII:PHONE_NUMBER_2]]');
        expect(engine.Rehydrate(pseudo.RedactedText, pseudo.Vault!).Text).toBe(
            'Direct +1(703)555-0199 and desk 703-555-0199x12'
        );

        // E.164 with glued extension stays single-span with zero ambiguous fallback under FailClosed
        const e164Ext = await engine.Redact('+17035550199x2', { Stage2FailureMode: 'FailClosed' });
        expect(e164Ext.RedactedText).toBe('[REDACTED_PHONE_NUMBER]');
        expect(e164Ext.Stage2Degraded).toBe(false);

        // Semver, IPv4, UUID, overlong/non-digit extensions, and alnum-glued left prefixes remain rejected
        const negatives = [
            'v1.703.555.0199',
            'v1.703.555.0199x2',
            '1.703.555.0199.1',
            '123e4567-e89b-12d3-a456-426614174000',
            '703-555-0199x1234567', // 7 extension digits (> 6)
            '703-555-0199x12a',
            '703-555-0199ext',
            '703-555-0199extra',
            '703-555-0199a5',
            'foo1(703)555-0199',
            '1001(703)555-0199',
        ];
        for (const neg of negatives) {
            expect(engine.DetectSync(neg).HasPII, `False positive on: ${neg}`).toBe(false);
        }
        expect(engine.DetectSync('Host 203.0.113.42').Spans.map((s) => s.EntityType)).toEqual(['IP_ADDRESS']);
    });

    it('detects context-gated bare 9-digit EINs while preserving SSN/ITIN/ABA precedence and rejecting negatives (Cycle 4 F-3)', () => {
        const positiveCases: Array<{ Input: string; Expected: string }> = [
            { Input: 'EIN: 123456789', Expected: 'EIN: [REDACTED_US_EIN]' },
            { Input: 'EIN# 123456789', Expected: 'EIN# [REDACTED_US_EIN]' },
            { Input: 'FEIN: 123456789', Expected: 'FEIN: [REDACTED_US_EIN]' },
            { Input: 'Employer Identification Number 123456789', Expected: 'Employer Identification Number [REDACTED_US_EIN]' },
            { Input: 'Federal tax ID: 123456789', Expected: 'Federal tax ID: [REDACTED_US_EIN]' },
            { Input: 'W-9 123456789', Expected: 'W-9 [REDACTED_US_EIN]' },
            { Input: 'IRS W9: 012345678', Expected: 'IRS W9: [REDACTED_US_EIN]' },
        ];
        for (const tc of positiveCases) {
            const det = engine.DetectSync(tc.Input);
            expect(det.HasPII, `Missed bare EIN in: ${tc.Input}`).toBe(true);
            expect(det.Spans).toHaveLength(1);
            expect(det.Spans[0].EntityType).toBe('US_EIN');
            expect(engine.RedactSync(tc.Input).RedactedText).toBe(tc.Expected);
        }

        // Priority precedence: SSN (45), ITIN (44), and ABA routing (64) retain priority over bare EIN (43)
        expect(engine.DetectSync('SSN: 123456789').Spans[0].EntityType).toBe('US_SSN');
        expect(engine.DetectSync('IRS tax id 912881234').Spans[0].EntityType).toBe('US_ITIN');
        expect(engine.DetectSync('Routing: 021000021').Spans[0].EntityType).toBe('US_ABA_ROUTING');

        // Pseudonymization coreferences bare EIN with formatted NN-NNNNNNN EIN
        const coref = engine.RedactSync('EIN: 123456789 matches FEIN 12-3456789', { Mode: 'pseudonymize' });
        expect(coref.RedactedText).toBe('EIN: [[PII:US_EIN_1]] matches FEIN [[PII:US_EIN_1]]');

        // Negatives: unlabelled, order/invoice/ticket, broad 'employer' ID, and invalid IRS campus prefix
        const negativeCases = [
            'Reference 123456789 logged',
            'Order 123456789 confirmed',
            'Invoice 123456789 paid',
            'Ticket 123456789 closed',
            'Employer 123456789 synced',
            'EIN: 073456789', // Invalid IRS campus prefix 07
            'EIN: 003456789', // Invalid IRS campus prefix 00
        ];
        for (const neg of negativeCases) {
            expect(engine.DetectSync(neg).HasPII, `False positive on: ${neg}`).toBe(false);
        }
    });

    it('ends ASCII TLDs cleanly before trailing non-Latin text containing digits while preserving pure IDN TLDs (F-2)', () => {
        const cases: Array<{ Input: string; Expected: string; ForbiddenSubstring: string }> = [
            {
                Input: 'メールjane@example.com電話03-1234-5678',
                Expected: '[REDACTED_EMAIL_ADDRESS]電話03-1234-5678',
                ForbiddenSubstring: 'jane@example.com',
            },
            {
                Input: '邮箱jane.doe@example.com电话13800138000',
                Expected: '[REDACTED_EMAIL_ADDRESS]电话13800138000',
                ForbiddenSubstring: 'jane.doe@example.com',
            },
            {
                Input: 'email jane@example.com2024年',
                Expected: 'email [REDACTED_EMAIL_ADDRESS]2024年',
                ForbiddenSubstring: 'jane@example.com',
            },
            {
                Input: 'メールjane@example.com電話',
                Expected: '[REDACTED_EMAIL_ADDRESS]電話',
                ForbiddenSubstring: 'jane@example.com',
            },
            {
                Input: `邮箱jane.doe@example.com电话13800138000${'中'.repeat(70)}`,
                Expected: `[REDACTED_EMAIL_ADDRESS]电话13800138000${'中'.repeat(70)}`,
                ForbiddenSubstring: 'jane.doe@example.com',
            },
        ];

        for (const tc of cases) {
            const det = engine.DetectSync(tc.Input);
            expect(det.HasPII, `Missed email in: ${tc.Input}`).toBe(true);
            expect(det.Spans[0].EntityType).toBe('EMAIL_ADDRESS');

            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Wrong redaction for: ${tc.Input}`).toBe(tc.Expected);
            expect(res.RedactedText).not.toContain(tc.ForbiddenSubstring);
        }

        // Pure IDN TLDs and mixed multi-label IDN domains remain fully detected
        const idnCases: Array<{ Input: string; Raw: string }> = [
            { Input: 'пользователь@пример.рф', Raw: 'пользователь@пример.рф' },
            { Input: 'Contact user@пример.рф now', Raw: 'user@пример.рф' },
            { Input: 'é@ü.рф', Raw: 'é@ü.рф' },
            { Input: 'Contact jane@sub.café.com now', Raw: 'jane@sub.café.com' },
        ];
        for (const idn of idnCases) {
            const det = engine.DetectSync(idn.Input, { IncludeRawValue: true });
            expect(det.HasPII, `Missed IDN email: ${idn.Input}`).toBe(true);
            expect(det.Spans[0].RawValue).toBe(idn.Raw);
        }

        // Pure ASCII numeric suffix without trailing non-ASCII text remains rejected
        expect(engine.DetectSync('ref foo@bar.baz2024').HasPII).toBe(false);
    });

    it('caches digit runs once per normalized document across SSN, ITIN, EIN, and ABA recognizers (F-1)', () => {
        const text = 'SSN 123456789 ITIN 912701234 EIN 123456789 ABA 021000021 NPI 1234567893 Phone 17035550199';
        const context: PIIRecognizerContext = {
            IgnoreLoopbackAndPrivateIPs: true,
            EnabledEntityTypes: new Set(['US_SSN', 'US_ITIN', 'US_EIN', 'US_ABA_ROUTING']),
        };
        expect(context.DigitRunIndex).toBeUndefined();

        const ssnCands = new USSSNRecognizer().Detect(text, context);
        const firstIndexRef = context.DigitRunIndex;
        expect(firstIndexRef).toBeDefined();
        expect(firstIndexRef!.Starts9).toHaveLength(4);
        expect(firstIndexRef!.Starts10).toHaveLength(1);
        expect(firstIndexRef!.Starts11).toHaveLength(1);
        expect(ssnCands.length).toBeGreaterThanOrEqual(2);

        const itinCands = new USITINRecognizer().Detect(text, context);
        const einCands = new USEINRecognizer().Detect(text, context);
        const abaCands = new USABARoutingRecognizer().Detect(text, context);
        expect(context.DigitRunIndex).toBe(firstIndexRef);
        expect(GetOrBuildDigitRunIndex(text, context)).toBe(firstIndexRef);
        expect(itinCands).toHaveLength(1);
        expect(einCands.length).toBeGreaterThanOrEqual(3);
        expect(abaCands).toHaveLength(1);

        // Reusing the same context object on a different document rebuilds the index safely
        const otherIndex = GetOrBuildDigitRunIndex('Only 123456789 here', context);
        expect(otherIndex).not.toBe(firstIndexRef);
        expect(otherIndex.Starts9).toEqual([5]);
    });

    it('redacts all PII and credential types after JSON escapes while keeping JSON.parse valid (Repair F-1)', () => {
        const jwt =
            'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
        const pem =
            '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestkeydata1234567890\n-----END RSA PRIVATE KEY-----';

        const jsonCases: Array<{
            Name: string;
            Serialized: string;
            ExpectedBody: string;
            Secret: string;
            EntityType: string;
        }> = [
            {
                Name: 'SSN after \\n',
                Serialized: JSON.stringify({ body: 'SSN:\n123-45-6789' }),
                ExpectedBody: 'SSN:\n[REDACTED_US_SSN]',
                Secret: '123-45-6789',
                EntityType: 'US_SSN',
            },
            {
                Name: 'Bare SSN with context after \\n',
                Serialized: JSON.stringify({ body: 'Header\nSSN:\n123456789' }),
                ExpectedBody: 'Header\nSSN:\n[REDACTED_US_SSN]',
                Secret: '123456789',
                EntityType: 'US_SSN',
            },
            {
                Name: 'ITIN after \\r',
                Serialized: JSON.stringify({ body: 'Tax\r912-75-1234' }),
                ExpectedBody: 'Tax\r[REDACTED_US_ITIN]',
                Secret: '912-75-1234',
                EntityType: 'US_ITIN',
            },
            {
                Name: 'EIN after \\t with context after \\n',
                Serialized: JSON.stringify({ body: 'Info\nEIN:\t12-3456789' }),
                ExpectedBody: 'Info\nEIN:\t[REDACTED_US_EIN]',
                Secret: '12-3456789',
                EntityType: 'US_EIN',
            },
            {
                Name: 'Credit card after \\n',
                Serialized: JSON.stringify({ body: 'Card\n4111111111111111' }),
                ExpectedBody: 'Card\n[REDACTED_CREDIT_CARD]',
                Secret: '4111111111111111',
                EntityType: 'CREDIT_CARD',
            },
            {
                Name: 'Credit card after \\u0020',
                Serialized: '{"body":"Card:\\u00204111111111111111"}',
                ExpectedBody: 'Card: [REDACTED_CREDIT_CARD]',
                Secret: '4111111111111111',
                EntityType: 'CREDIT_CARD',
            },
            {
                Name: 'IBAN after \\n',
                Serialized: JSON.stringify({ body: 'IBAN\nDE89 3704 0044 0532 0130 00' }),
                ExpectedBody: 'IBAN\n[REDACTED_IBAN_CODE]',
                Secret: 'DE89',
                EntityType: 'IBAN_CODE',
            },
            {
                Name: 'NPI after \\u0020 with context after \\n',
                Serialized: '{"body":"Info\\nNPI:\\u00201234567893"}',
                ExpectedBody: 'Info\nNPI: [REDACTED_US_NPI]',
                Secret: '1234567893',
                EntityType: 'US_NPI',
            },
            {
                Name: 'ABA routing after \\u0009 with context after \\n',
                Serialized: '{"body":"Bank\\nABA routing:\\u0009021000021"}',
                ExpectedBody: 'Bank\nABA routing:\t[REDACTED_US_ABA_ROUTING]',
                Secret: '021000021',
                EntityType: 'US_ABA_ROUTING',
            },
            {
                Name: 'Email after \\n (must not corrupt JSON escape)',
                Serialized: JSON.stringify({ body: 'Contact:\njane@example.com' }),
                ExpectedBody: 'Contact:\n[REDACTED_EMAIL_ADDRESS]',
                Secret: 'jane@example.com',
                EntityType: 'EMAIL_ADDRESS',
            },
            {
                Name: 'Email after \\t and \\r\\n',
                Serialized: JSON.stringify({ body: 'Contact:\r\njane.doe@example.com\tbob@example.org' }),
                ExpectedBody: 'Contact:\r\n[REDACTED_EMAIL_ADDRESS]\t[REDACTED_EMAIL_ADDRESS]',
                Secret: 'jane.doe@example.com',
                EntityType: 'EMAIL_ADDRESS',
            },
            {
                Name: 'Email after \\u000a and \\u0020',
                Serialized: '{"body":"Contact:\\u000ajane@example.com\\u0020bob@example.org"}',
                ExpectedBody: 'Contact:\n[REDACTED_EMAIL_ADDRESS] [REDACTED_EMAIL_ADDRESS]',
                Secret: 'jane@example.com',
                EntityType: 'EMAIL_ADDRESS',
            },
            {
                Name: 'Quoted apostrophe email after \\n',
                Serialized: JSON.stringify({ body: "Contact:\n'o'brien@example.com'" }),
                ExpectedBody: "Contact:\n'[REDACTED_EMAIL_ADDRESS]'",
                Secret: "o'brien@example.com",
                EntityType: 'EMAIL_ADDRESS',
            },
            {
                Name: 'NANP phone after \\n',
                Serialized: JSON.stringify({ body: 'Phone\n703-555-0199' }),
                ExpectedBody: 'Phone\n[REDACTED_PHONE_NUMBER]',
                Secret: '703-555-0199',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Name: 'E.164 phone after \\t',
                Serialized: JSON.stringify({ body: 'Phone\t+14155552671' }),
                ExpectedBody: 'Phone\t[REDACTED_PHONE_NUMBER]',
                Secret: '+14155552671',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Name: 'Phone with parens after \\u0021',
                Serialized: '{"body":"Phone\\u0021(703) 555-0199"}',
                ExpectedBody: 'Phone![REDACTED_PHONE_NUMBER]',
                Secret: '703',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Name: 'Bare phone after \\n',
                Serialized: JSON.stringify({ body: 'Info\nPhone:\n7035550199' }),
                ExpectedBody: 'Info\nPhone:\n[REDACTED_PHONE_NUMBER]',
                Secret: '7035550199',
                EntityType: 'PHONE_NUMBER',
            },
            {
                Name: 'IPv4 1-digit octet after \\u0020',
                Serialized: '{"body":"IP\\u00208.8.8.8"}',
                ExpectedBody: 'IP [REDACTED_IP_ADDRESS]',
                Secret: '8.8.8.8',
                EntityType: 'IP_ADDRESS',
            },
            {
                Name: 'IPv4 2-digit octet after \\u0020',
                Serialized: '{"body":"IP\\u002045.33.32.156"}',
                ExpectedBody: 'IP [REDACTED_IP_ADDRESS]',
                Secret: '45.33.32.156',
                EntityType: 'IP_ADDRESS',
            },
            {
                Name: 'IPv4 after \\n',
                Serialized: JSON.stringify({ body: 'IP\n203.0.113.42' }),
                ExpectedBody: 'IP\n[REDACTED_IP_ADDRESS]',
                Secret: '203.0.113.42',
                EntityType: 'IP_ADDRESS',
            },
            {
                Name: 'IPv6 after \\n, \\b, \\f, and \\u000a',
                Serialized: '{"body":"IP\\b2001:db8::8a2e:370:7334\\f2001:db8::1\\u000a2001:db8::2"}',
                ExpectedBody: 'IP\b[REDACTED_IP_ADDRESS]\f[REDACTED_IP_ADDRESS]\n[REDACTED_IP_ADDRESS]',
                Secret: '2001:db8',
                EntityType: 'IP_ADDRESS',
            },
            {
                Name: 'Passport after \\n and \\u000A',
                Serialized: '{"body":"Info\\nPassport:\\nA12345678\\u000A123456789"}',
                ExpectedBody: 'Info\nPassport:\n[REDACTED_US_PASSPORT]\n[REDACTED_US_PASSPORT]',
                Secret: 'A12345678',
                EntityType: 'US_PASSPORT',
            },
            {
                Name: 'Driver license after \\n and \\u000A',
                Serialized: '{"body":"Info\\nDL:\\nD9876543\\u000AD1234567"}',
                ExpectedBody: 'Info\nDL:\n[REDACTED_US_DRIVER_LICENSE]\n[REDACTED_US_DRIVER_LICENSE]',
                Secret: 'D9876543',
                EntityType: 'US_DRIVER_LICENSE',
            },
            {
                Name: 'AWS AKIA key after \\n',
                Serialized: JSON.stringify({ body: 'key\nAKIAIOSFODNN7EXAMPLE' }),
                ExpectedBody: 'key\n[REDACTED_API_KEY]',
                Secret: 'AKIAIOSFODNN7EXAMPLE',
                EntityType: 'API_KEY',
            },
            {
                Name: 'OpenAI sk-proj key after \\n and \\u0020',
                Serialized: '{"body":"key\\nsk-proj-abcdefghijklmno12345\\u0020mj_sk_abcdefghijklmno"}',
                ExpectedBody: 'key\n[REDACTED_API_KEY] [REDACTED_API_KEY]',
                Secret: 'sk-proj-',
                EntityType: 'API_KEY',
            },
            {
                Name: 'JWT after \\n and \\u000a',
                Serialized: `{"body":"jwt\\n${jwt}\\u000a${jwt}"}`,
                ExpectedBody: 'jwt\n[REDACTED_JWT]\n[REDACTED_JWT]',
                Secret: 'eyJhbGci',
                EntityType: 'JWT',
            },
            {
                Name: 'Bearer token after \\n',
                Serialized: JSON.stringify({ body: 'hdr\nBearer opaque_secret_token_987654' }),
                ExpectedBody: 'hdr\nBearer [REDACTED_BEARER_TOKEN]',
                Secret: 'opaque_secret_token_987654',
                EntityType: 'BEARER_TOKEN',
            },
            {
                Name: 'Authorization header Bearer after \\n and across \\n',
                Serialized: JSON.stringify({
                    body: 'line1\nAuthorization: Bearer secretwordtoken\nAuthorization:\nBearer anothersecretword',
                }),
                ExpectedBody:
                    'line1\nAuthorization: Bearer [REDACTED_BEARER_TOKEN]\nAuthorization:\nBearer [REDACTED_BEARER_TOKEN]',
                Secret: 'secretwordtoken',
                EntityType: 'BEARER_TOKEN',
            },
            {
                Name: 'Bearer token separated by JSON \\t escape',
                Serialized: JSON.stringify({ body: 'Bearer\topaque_secret_token_987654' }),
                ExpectedBody: 'Bearer\t[REDACTED_BEARER_TOKEN]',
                Secret: 'opaque_secret_token_987654',
                EntityType: 'BEARER_TOKEN',
            },
            {
                Name: 'PEM private key inside JSON',
                Serialized: JSON.stringify({ body: `key\n${pem}` }),
                ExpectedBody: 'key\n[REDACTED_PEM_PRIVATE_KEY]',
                Secret: 'MIIEpAIBAA',
                EntityType: 'PEM_PRIVATE_KEY',
            },
        ];

        for (const tc of jsonCases) {
            // Level 1: single JSON serialization
            const res = engine.RedactSync(tc.Serialized);
            expect(res.RedactionCount, `Expected redaction for ${tc.Name} (level 1)`).toBeGreaterThanOrEqual(1);
            expect(res.Spans.some((s) => s.EntityType === tc.EntityType), `Wrong type for ${tc.Name} (level 1)`).toBe(true);
            expect(res.RedactedText, `Secret leaked for ${tc.Name} (level 1)`).not.toContain(tc.Secret);
            const parsed = JSON.parse(res.RedactedText) as { body: string };
            expect(parsed.body, `Parsed JSON mismatch for ${tc.Name} (level 1)`).toBe(tc.ExpectedBody);

            // Level 2: doubly serialized JSON (e.g., tool-call arguments stored inside prompt-run Messages)
            const level2 = JSON.stringify({ nested: tc.Serialized });
            const res2 = engine.RedactSync(level2);
            expect(res2.RedactionCount, `Expected redaction for ${tc.Name} (level 2)`).toBeGreaterThanOrEqual(1);
            expect(res2.RedactedText, `Secret leaked for ${tc.Name} (level 2)`).not.toContain(tc.Secret);
            const parsed2Outer = JSON.parse(res2.RedactedText) as { nested: string };
            const parsed2Inner = JSON.parse(parsed2Outer.nested) as { body: string };
            expect(parsed2Inner.body, `Parsed JSON mismatch for ${tc.Name} (level 2)`).toBe(tc.ExpectedBody);

            // Level 3: triply serialized JSON
            const level3 = JSON.stringify({ outer: level2 });
            const res3 = engine.RedactSync(level3);
            expect(res3.RedactionCount, `Expected redaction for ${tc.Name} (level 3)`).toBeGreaterThanOrEqual(1);
            expect(res3.RedactedText, `Secret leaked for ${tc.Name} (level 3)`).not.toContain(tc.Secret);
            const parsed3Outer = JSON.parse(res3.RedactedText) as { outer: string };
            const parsed3Mid = JSON.parse(parsed3Outer.outer) as { nested: string };
            const parsed3Inner = JSON.parse(parsed3Mid.nested) as { body: string };
            expect(parsed3Inner.body, `Parsed JSON mismatch for ${tc.Name} (level 3)`).toBe(tc.ExpectedBody);
        }

        // Backslash-run boundary safety: treat 1+ backslashes before n/r/t/b/f/uXXXX as a separator (safe direction for nested JSON)
        const evenBackslashJson = JSON.stringify({ body: 'C:\\n123-45-6789 C:\\nAKIAIOSFODNN7EXAMPLE' });
        const evenRes = engine.RedactSync(evenBackslashJson);
        expect(evenRes.RedactionCount).toBe(2);
        expect(JSON.parse(evenRes.RedactedText)).toEqual({
            body: 'C:\\n[REDACTED_US_SSN] C:\\n[REDACTED_API_KEY]',
        });

        const oddBackslashJson = JSON.stringify({ body: 'C:\\\n123-45-6789\n' + 'D:\\' + '\nAKIAIOSFODNN7EXAMPLE' });
        const oddRes = engine.RedactSync(oddBackslashJson);
        expect(oddRes.RedactionCount).toBe(2);
        expect(JSON.parse(oddRes.RedactedText)).toEqual({
            body: 'C:\\\n[REDACTED_US_SSN]\nD:\\\n[REDACTED_API_KEY]',
        });

        // Non-email '@example.com' right after '\n' must NOT swallow 'n' or corrupt JSON
        const nonEmailJson = JSON.stringify({ body: 'foo\n@example.com' });
        const nonEmailRes = engine.RedactSync(nonEmailJson);
        expect(nonEmailRes.RedactionCount).toBe(0);
        expect(JSON.parse(nonEmailRes.RedactedText)).toEqual({ body: 'foo\n@example.com' });

        // Literal backslash path before email keeps valid JSON and leaves the escape boundary intact
        const pathEmailJson = JSON.stringify({ body: 'C:\\new@example.com' });
        const pathEmailRes = engine.RedactSync(pathEmailJson);
        expect(JSON.parse(pathEmailRes.RedactedText)).toEqual({ body: 'C:\\n[REDACTED_EMAIL_ADDRESS]' });

        // UUIDs directly after \n, \\n, \\\\n, \b, \f, \u000a, and \u0020 remain immune and uncorrupted
        const uuid = '550e8400-e29b-41d4-a716-446655440000';
        for (const esc of ['\\n', '\\\\n', '\\\\\\\\n', '\\b', '\\f', '\\u000a', '\\u0020']) {
            const uuidJson = `{"id":"ref${esc}${uuid}"}`;
            const uuidRes = engine.RedactSync(uuidJson);
            expect(uuidRes.RedactionCount, `UUID corrupted after ${esc}`).toBe(0);
            expect(uuidRes.RedactedText).toBe(uuidJson);
        }

        // Ordinary prose after Bearer inside JSON stays unredacted
        const proseJson = JSON.stringify({ body: 'Note:\nUse Bearer authentication for the API' });
        const proseRes = engine.RedactSync(proseJson);
        expect(proseRes.RedactionCount).toBe(0);
        expect(proseRes.RedactedText).toBe(proseJson);
    });

    it('redacts PII inside doubly and triply serialized JSON via ScrubStructured without breaking JSON.parse', async () => {
        const promptRunPayload = {
            Messages: JSON.stringify([
                {
                    role: 'tool',
                    content: JSON.stringify({
                        rows: 'name\tssn\nJane Doe\t123-45-6789\nCard\t4111111111111111\nAWS_KEY\tAKIAIOSFODNN7EXAMPLE\nContact:\njane.doe@example.com',
                    }),
                },
            ]),
        };

        const scrubbed = await engine.ScrubStructured(promptRunPayload);
        expect(scrubbed.RedactionCount).toBe(4);
        const rawMessages = (scrubbed.ScrubbedData as { Messages: string }).Messages;
        expect(rawMessages).not.toContain('123-45-6789');
        expect(rawMessages).not.toContain('4111111111111111');
        expect(rawMessages).not.toContain('AKIAIOSFODNN7EXAMPLE');
        expect(rawMessages).not.toContain('jane.doe@example.com');

        const messages = JSON.parse(rawMessages) as Array<{ role: string; content: string }>;
        const toolContent = JSON.parse(messages[0].content) as { rows: string };
        expect(toolContent.rows).toBe(
            'name\tssn\nJane Doe\t[REDACTED_US_SSN]\nCard\t[REDACTED_CREDIT_CARD]\nAWS_KEY\t[REDACTED_API_KEY]\nContact:\n[REDACTED_EMAIL_ADDRESS]'
        );

        // Level-3 nested structured payload also redacts and parses cleanly at every level
        const level3Payload = {
            AuditEnvelope: JSON.stringify({
                Messages: promptRunPayload.Messages,
            }),
        };
        const scrubbed3 = await engine.ScrubStructured(level3Payload);
        expect(scrubbed3.RedactionCount).toBe(4);
        const envObj = JSON.parse((scrubbed3.ScrubbedData as { AuditEnvelope: string }).AuditEnvelope) as {
            Messages: string;
        };
        const msgs3 = JSON.parse(envObj.Messages) as Array<{ content: string }>;
        const inner3 = JSON.parse(msgs3[0].content) as { rows: string };
        expect(inner3.rows).toBe(toolContent.rows);
    });

    it('boosts bare identifiers with plural context labels in free text on both short-text and DocumentContextIndex paths', () => {
        // Short-text window matcher path (< 16 candidates)
        const ssnRes = engine.RedactSync('SSNs: 123456789');
        expect(ssnRes.RedactedText).toBe('SSNs: [REDACTED_US_SSN]');
        expect(ssnRes.Spans[0]?.EntityType).toBe('US_SSN');

        const einRes = engine.RedactSync('EINs 123456789');
        expect(einRes.RedactedText).toBe('EINs [REDACTED_US_EIN]');
        expect(einRes.Spans[0]?.EntityType).toBe('US_EIN');

        const phoneRes = engine.RedactSync('phones: 7035550199');
        expect(phoneRes.RedactedText).toBe('phones: [REDACTED_PHONE_NUMBER]');
        expect(phoneRes.Spans[0]?.EntityType).toBe('PHONE_NUMBER');

        const itinRes = engine.RedactSync('ITINs: 912701234');
        expect(itinRes.RedactedText).toBe('ITINs: [REDACTED_US_ITIN]');
        expect(itinRes.Spans[0]?.EntityType).toBe('US_ITIN');

        const passportRes = engine.RedactSync('passports: A12345678');
        expect(passportRes.RedactedText).toBe('passports: [REDACTED_US_PASSPORT]');
        expect(passportRes.Spans[0]?.EntityType).toBe('US_PASSPORT');

        const licenseRes = engine.RedactSync('licenses: D9876543');
        expect(licenseRes.RedactedText).toBe('licenses: [REDACTED_US_DRIVER_LICENSE]');
        expect(licenseRes.Spans[0]?.EntityType).toBe('US_DRIVER_LICENSE');

        // DocumentContextIndex path (>= 16 candidates triggers single-pass index)
        const pad = ' ' + 'neutral '.repeat(16);
        const filler = Array.from({ length: 20 }, (_, i) => `item ${String(i + 1).padStart(2, '0')}: 123456789`).join(
            ' | '
        );
        const longDoc = [
            filler,
            'SSNs: 123456789',
            'EINs 123456789',
            'phones: 7035550199',
            'passports: A12345678',
            'licenses: D9876543',
        ].join(pad);
        const longRes = engine.RedactSync(longDoc);
        expect(longRes.RedactedText).toContain('SSNs: [REDACTED_US_SSN]');
        expect(longRes.RedactedText).toContain('EINs [REDACTED_US_EIN]');
        expect(longRes.RedactedText).toContain('phones: [REDACTED_PHONE_NUMBER]');
        expect(longRes.RedactedText).toContain('passports: [REDACTED_US_PASSPORT]');
        expect(longRes.RedactedText).toContain('licenses: [REDACTED_US_DRIVER_LICENSE]');
    });

    it('uses full-containment immunity for AllowList entries while keeping overlap-discard for structural markers (Repair F-2)', () => {
        // Exact F-2 repro: allow-listed brand/venue/first-name terms must NOT exempt containing email addresses
        const emailRes = engine.RedactSync('write betty@aha.org or ops@canopy.com', {
            AllowList: ['Betty', 'Canopy', 'AHA'],
        });
        expect(emailRes.RedactedText).toBe('write [REDACTED_EMAIL_ADDRESS] or [REDACTED_EMAIL_ADDRESS]');
        expect(emailRes.RedactionCount).toBe(2);

        // Allow-listing a partial numeric token does not exempt a containing SSN
        const ssnRes = engine.RedactSync('SSN 123-45-6789', { AllowList: ['123'] });
        expect(ssnRes.RedactedText).toBe('SSN [REDACTED_US_SSN]');

        // Full exact allow-listed email or SSN remains exempt
        const exactRes = engine.RedactSync('allow safe@corp.example and 123-45-6789 but redact jane@corp.example', {
            AllowList: ['safe@corp.example', '123-45-6789'],
        });
        expect(exactRes.RedactedText).toBe('allow safe@corp.example and 123-45-6789 but redact [REDACTED_EMAIL_ADDRESS]');
        expect(exactRes.RedactionCount).toBe(1);

        // Structural UUID / placeholder / redaction marker intervals keep overlap-discard even when an AllowList term overlaps them
        const uuid = '550e8400-e29b-41d4-a716-446655440000';
        const mixedIntervals = BuildImmunityMask(uuid, ['550e8400']);
        expect(mixedIntervals.some((iv) => iv.Kind === 'UUID')).toBe(true);
        expect(mixedIntervals.some((iv) => iv.Kind === 'AllowList')).toBe(true);
        expect(IsSpanImmune(mixedIntervals, 4, 20)).toBe(true); // Partially overlaps UUID -> immune

        const mask = new ImmunityMask('write betty@aha.org', ['Betty', 'AHA']);
        expect(mask.IsImmune(6, 11)).toBe(true); // Exact 'betty' covered by AllowList
        expect(mask.IsImmune(12, 15)).toBe(true); // Exact 'aha' covered by AllowList
        expect(mask.IsImmune(6, 19)).toBe(false); // Containing 'betty@aha.org' is NOT covered
    });

    it('preserves short trailing context labels followed by JSON escapes across 1- and 2-level JSON serialization and DocumentContextIndex parity', () => {
        const trailingLabelCases: Array<{
            Name: string;
            RawNote: string;
            ExpectedNote: string;
            EntityType: 'US_DRIVER_LICENSE' | 'US_EIN' | 'IP_ADDRESS';
            ExpectedScore: number;
            ExpectedToken: string;
        }> = [
            {
                Name: 'DL followed by \\nissued CA',
                RawNote: 'D1234567 DL\nissued CA',
                ExpectedNote: '[REDACTED_US_DRIVER_LICENSE] DL\nissued CA',
                EntityType: 'US_DRIVER_LICENSE',
                ExpectedScore: 0.82,
                ExpectedToken: 'dl',
            },
            {
                Name: 'DL followed by \\nnext',
                RawNote: 'D1234567 DL\nnext',
                ExpectedNote: '[REDACTED_US_DRIVER_LICENSE] DL\nnext',
                EntityType: 'US_DRIVER_LICENSE',
                ExpectedScore: 0.82,
                ExpectedToken: 'dl',
            },
            {
                Name: 'Comma-separated DL followed by \\n',
                RawNote: 'D1234567,DL\n',
                ExpectedNote: '[REDACTED_US_DRIVER_LICENSE],DL\n',
                EntityType: 'US_DRIVER_LICENSE',
                ExpectedScore: 0.82,
                ExpectedToken: 'dl',
            },
            {
                Name: 'EIN with trailing W9\\n',
                RawNote: '12-3456789 W9\n',
                ExpectedNote: '[REDACTED_US_EIN] W9\n',
                EntityType: 'US_EIN',
                ExpectedScore: 0.88,
                ExpectedToken: 'w9',
            },
            {
                Name: 'EIN with trailing W9\\nx',
                RawNote: '12-3456789 W9\nx',
                ExpectedNote: '[REDACTED_US_EIN] W9\nx',
                EntityType: 'US_EIN',
                ExpectedScore: 0.88,
                ExpectedToken: 'w9',
            },
            {
                Name: 'IPv4 with trailing ip\\nx',
                RawNote: '8.8.8.8 ip\nx',
                ExpectedNote: '[REDACTED_IP_ADDRESS] ip\nx',
                EntityType: 'IP_ADDRESS',
                ExpectedScore: 0.9,
                ExpectedToken: 'ip',
            },
        ];

        for (const tc of trailingLabelCases) {
            // Baseline parity with real newline
            const plainDetect = engine.DetectSync(tc.RawNote);
            expect(plainDetect.Spans, `${tc.Name} (plain)`).toHaveLength(1);
            expect(plainDetect.Spans[0].EntityType).toBe(tc.EntityType);
            expect(plainDetect.Spans[0].Score).toBe(tc.ExpectedScore);

            // Level 1 JSON serialization
            const level1 = JSON.stringify({ note: tc.RawNote });
            const det1 = engine.DetectSync(level1);
            expect(det1.Spans, `${tc.Name} (level 1 detect)`).toHaveLength(1);
            expect(det1.Spans[0].EntityType).toBe(tc.EntityType);
            expect(det1.Spans[0].Score).toBe(tc.ExpectedScore);

            const win1 = ExtractContextWindow(level1, det1.Spans[0].Start, det1.Spans[0].End);
            expect(win1.Tokens.has(tc.ExpectedToken), `${tc.Name} (ExtractContextWindow level 1)`).toBe(true);

            const red1 = engine.RedactSync(level1);
            expect(red1.RedactionCount).toBe(1);
            expect((JSON.parse(red1.RedactedText) as { note: string }).note).toBe(tc.ExpectedNote);

            // Level 2 JSON serialization
            const level2 = JSON.stringify({ nested: level1 });
            const det2 = engine.DetectSync(level2);
            expect(det2.Spans, `${tc.Name} (level 2 detect)`).toHaveLength(1);
            expect(det2.Spans[0].EntityType).toBe(tc.EntityType);
            expect(det2.Spans[0].Score).toBe(tc.ExpectedScore);

            const red2 = engine.RedactSync(level2);
            expect(red2.RedactionCount).toBe(1);
            const parsed2Outer = JSON.parse(red2.RedactedText) as { nested: string };
            const parsed2Inner = JSON.parse(parsed2Outer.nested) as { note: string };
            expect(parsed2Inner.note).toBe(tc.ExpectedNote);
        }

        // DocumentContextIndex parity (>= 16 candidates triggers single-pass document index)
        const pad = ' ' + 'neutral '.repeat(16);
        const filler = Array.from({ length: 20 }, (_, i) => `item ${String(i + 1).padStart(2, '0')}: D1234567`).join(' | ');
        const denseJson = JSON.stringify({
            body: [
                filler,
                'D1234567 DL\nnext',
                'D1234567,DL\n',
                '12-3456789 W9\nx',
                '8.8.8.8 ip\nx',
            ].join(pad),
        });
        const denseRed = engine.RedactSync(denseJson);
        const denseParsed = (JSON.parse(denseRed.RedactedText) as { body: string }).body;
        expect(denseParsed).toContain('[REDACTED_US_DRIVER_LICENSE] DL\nnext');
        expect(denseParsed).toContain('[REDACTED_US_DRIVER_LICENSE],DL\n');
        expect(denseParsed).toContain('[REDACTED_US_EIN] W9\nx');
        expect(denseParsed).toContain('[REDACTED_IP_ADDRESS] ip\nx');
    });

    it('skips only JSON escapes genuinely clipped at the lookbehind window boundary', () => {
        // 1-level JSON \n cut right between '\' and 'n' at `start - DEFAULT_CONTEXT_LOOKBEHIND_CHARS`
        const padAfterSsn = ' '.repeat(DEFAULT_CONTEXT_LOOKBEHIND_CHARS - 5); // 'n' (1) + 'SSN ' (4) + pad = 80
        const cutNewlineText = `abc\\nSSN ${padAfterSsn}123456789`;
        const ssnStart = cutNewlineText.indexOf('123456789');
        expect(ssnStart - DEFAULT_CONTEXT_LOOKBEHIND_CHARS).toBe(4); // Lands directly on 'n' of '\n'
        expect(cutNewlineText[3]).toBe('\\');
        expect(cutNewlineText[4]).toBe('n');

        const cutNewlineRes = engine.RedactSync(cutNewlineText);
        expect(cutNewlineRes.RedactionCount).toBe(1);
        expect(cutNewlineRes.Spans[0].EntityType).toBe('US_SSN');
        expect(cutNewlineRes.RedactedText).toBe(`abc\\nSSN ${padAfterSsn}[REDACTED_US_SSN]`);

        // Same clipped \n edge when an earlier synthetic marker forces the ExcludedIntervals slice path
        const withMarkerText = `[REDACTED_EMAIL_ADDRESS] ${cutNewlineText}`;
        const withMarkerRes = engine.RedactSync(withMarkerText);
        expect(withMarkerRes.RedactionCount).toBe(1);
        expect(withMarkerRes.Spans[0].EntityType).toBe('US_SSN');
        expect(withMarkerRes.RedactedText).toBe(`[REDACTED_EMAIL_ADDRESS] abc\\nSSN ${padAfterSsn}[REDACTED_US_SSN]`);

        // Direct ExtractContextWindow & ApplyContextBoost (ExcludedIntervals === undefined path)
        const directWin = ExtractContextWindow(cutNewlineText, ssnStart, ssnStart + 9);
        expect(directWin.Tokens.has('ssn')).toBe(true);
        expect(directWin.Tokens.has('nssn')).toBe(false);
        const directBoost = ApplyContextBoost(cutNewlineText, ssnStart, ssnStart + 9, 0.4, ['ssn'], [], 0.45, 0);
        expect(directBoost.FinalScore).toBe(0.85);

        // 2-level JSON \\n cut right between the second '\' and 'n'
        const cutDoubleNewlineText = `abc\\\\nSSN ${padAfterSsn}123456789`;
        const cutDoubleRes = engine.RedactSync(cutDoubleNewlineText);
        expect(cutDoubleRes.RedactionCount).toBe(1);
        expect(cutDoubleRes.Spans[0].EntityType).toBe('US_SSN');

        // \u0020 cut at every interior offset (1..5 chars past '\') at the lookbehind edge
        for (let cutOffset = 1; cutOffset <= 5; cutOffset++) {
            const padLen = DEFAULT_CONTEXT_LOOKBEHIND_CHARS - (6 - cutOffset) - 4; // tail + 'SSN ' + pad = 80
            const unicodeCutText = `abc\\u0020SSN ${' '.repeat(padLen)}123456789`;
            const idx = unicodeCutText.indexOf('123456789');
            expect(idx - DEFAULT_CONTEXT_LOOKBEHIND_CHARS).toBe(3 + cutOffset);

            const res = engine.RedactSync(unicodeCutText);
            expect(res.RedactionCount, `Expected SSN redaction for \\u0020 cutOffset=${cutOffset}`).toBe(1);
            expect(res.Spans[0].EntityType).toBe('US_SSN');
        }

        // Complete escape starting right at lookahead rangeStart ('\nDL') is handled by normal scanner without dropping 'DL'
        const immediateEscJson = JSON.stringify({ note: 'D1234567\nDL' });
        const immediateEscRes = engine.RedactSync(immediateEscJson);
        expect(immediateEscRes.RedactionCount).toBe(1);
        expect((JSON.parse(immediateEscRes.RedactedText) as { note: string }).note).toBe(
            '[REDACTED_US_DRIVER_LICENSE]\nDL'
        );
    });
});
