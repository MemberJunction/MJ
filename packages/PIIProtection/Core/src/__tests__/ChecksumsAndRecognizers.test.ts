import { describe, it, expect } from 'vitest';
import {
    PIIProtectionEngine,
    ResolveSpanConflicts,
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

        // Negative context (`order`, `invoice`, `ticket`, `zip`, `commit`, `build`, `port`) penalizes formatted SSN when no positive cue
        const negContext = engine.DetectSync('Invoice order ticket 123-45-6789 build port');
        expect(negContext.HasPII).toBe(false);

        // Context-gated passport and driver license do not fire without context
        expect(engine.DetectSync('Code A12345678 and batch D9876543').HasPII).toBe(false);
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
});
