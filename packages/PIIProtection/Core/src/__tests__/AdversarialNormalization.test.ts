import { describe, it, expect } from 'vitest';
import { NormalizeWithOffsetMap, PIIProtectionEngine } from '../index.js';

describe('OffsetMappedNormalizer & Adversarial Evasion Matrix', () => {
    const engine = new PIIProtectionEngine();

    it('uses O(1) identity fast path when no normalizable characters exist', () => {
        const plain = 'Hello world! Email jane@example.org 😀';
        const mapping = NormalizeWithOffsetMap(plain);
        expect(mapping.IsIdentity).toBe(true);
        expect(mapping.OriginalIndexMap).toBeNull();
        expect(mapping.NormalizedText).toBe(plain);
        expect(mapping.MapRangeToOriginal(6, 11)).toEqual({ Start: 6, End: 11 });
    });

    it('normalizes CRLF, CR, full-width digits, Unicode dashes, BOM, ZWSP, and soft-hyphens with exact Uint32Array map', () => {
        const raw = '\uFEFFLine1\r\n１２３\u2013４５\u2212６７８９\u200B\rEnd\u00AD!';
        const mapping = NormalizeWithOffsetMap(raw);

        expect(mapping.IsIdentity).toBe(false);
        expect(mapping.OriginalIndexMap).toBeInstanceOf(Uint32Array);
        expect(mapping.OriginalIndexMap?.length).toBe(mapping.NormalizedText.length + 1);
        expect(mapping.NormalizedText).toBe('Line1\n123-45-6789\nEnd!');

        const ssnNormStart = mapping.NormalizedText.indexOf('123-45-6789');
        const origRange = mapping.MapRangeToOriginal(ssnNormStart, ssnNormStart + 11);
        expect(raw.slice(origRange.Start, origRange.End)).toBe('１２３\u2013４５\u2212６７８９');
    });

    it('detects and redacts obfuscated SSNs across full-width digits, Unicode dashes, ZWSP, BOM, and soft-hyphens', () => {
        const cases = [
            'SSN: １２３－４５－６７８９',
            'SSN: 123\u201045\u20146789',
            'SSN: 123\u201145\u22126789',
            'SSN: 123\u200B-45-\u200C67\u200D89',
            '\uFEFFSSN: 123\u00AD-45-\u00AD6789',
            'SSN: 123-45-\r\n6789',
        ];

        for (const text of cases) {
            const res = engine.RedactSync(text);
            expect(res.RedactionCount).toBe(1);
            expect(res.RedactedText).toContain('[REDACTED_US_SSN]');
            expect(res.RedactedText).not.toContain('6789');
            expect(res.RedactedText).not.toContain('６７８９');
        }
    });

    it('preserves astral surrogate-pair emojis before and after PII across CRLF and ZWSP obfuscation', () => {
        const input = '😀🏥\r\nContact: jane\u200B.doe@example.org\r\nCard: 4111-1111-\r\n1111-1111\r\nSSN: １２３\u2013４５\u2013６７８９ 🎉👨‍👩‍👧‍👦';
        const res = engine.RedactSync(input);

        expect(res.RedactionCount).toBe(3);
        expect(res.RedactedText.startsWith('😀🏥\r\nContact: [REDACTED_EMAIL_ADDRESS]\r\n')).toBe(true);
        expect(res.RedactedText).toContain('Card: [REDACTED_CREDIT_CARD]');
        expect(res.RedactedText.endsWith('SSN: [REDACTED_US_SSN] 🎉👨‍👩‍👧‍👦')).toBe(true);
        // Verify no broken lone UTF-16 surrogates exist
        expect(res.RedactedText.isWellFormed ? res.RedactedText.isWellFormed() : true).toBe(true);
    });

    it('handles mixed CRLF + LF + CR line endings around phones and emails without off-by-one drift', () => {
        const input = 'Header\r\nEmail: alice@example.com\nPhone: (555) 234-\r\n5678\rTail: 123-45-6789\r\nDone';
        const res = engine.RedactSync(input);

        expect(res.RedactedText).toBe(
            'Header\r\nEmail: [REDACTED_EMAIL_ADDRESS]\nPhone: [REDACTED_PHONE_NUMBER]\rTail: [REDACTED_US_SSN]\r\nDone'
        );
    });

    it('detects SSNs, emails, phones, and cards adjacent to em dashes, en dashes, and label hyphens (F-7)', () => {
        // SSNs with em dash, en dash, and label hyphen
        expect(engine.RedactSync('SSN 123-45-6789—Jane').RedactedText).toBe('SSN [REDACTED_US_SSN]—Jane');
        expect(engine.RedactSync('SSN—123-45-6789').RedactedText).toBe('SSN—[REDACTED_US_SSN]');
        expect(engine.RedactSync('SSN-123-45-6789').RedactedText).toBe('SSN-[REDACTED_US_SSN]');
        expect(engine.RedactSync('SSN–123-45-6789–end').RedactedText).toBe('SSN–[REDACTED_US_SSN]–end');

        // Longer hyphenated numeric IDs are still rejected
        expect(engine.DetectSync('ID 123-45-6789-01 and 01-123-45-6789').HasPII).toBe(false);

        // Emails with em/en dashes before and after
        expect(engine.RedactSync('Email jane@example.com—thanks').RedactedText).toBe(
            'Email [REDACTED_EMAIL_ADDRESS]—thanks'
        );
        expect(engine.RedactSync('Email—jane@example.com').RedactedText).toBe('Email—[REDACTED_EMAIL_ADDRESS]');
        expect(engine.RedactSync('Email–jane@example.com–thanks').RedactedText).toBe(
            'Email–[REDACTED_EMAIL_ADDRESS]–thanks'
        );

        // Phones with em/en dashes before and after
        expect(engine.RedactSync('Phone—703-555-0199—home').RedactedText).toBe(
            'Phone—[REDACTED_PHONE_NUMBER]—home'
        );
        expect(engine.RedactSync('Phone–+442071838750–home').RedactedText).toBe(
            'Phone–[REDACTED_PHONE_NUMBER]–home'
        );

        // Credit cards with em/en dashes before and after
        expect(engine.RedactSync('Card—4111-1111-1111-1111—Visa').RedactedText).toBe(
            'Card—[REDACTED_CREDIT_CARD]—Visa'
        );
        expect(engine.RedactSync('Card–4111 1111 1111 1111–Visa').RedactedText).toBe(
            'Card–[REDACTED_CREDIT_CARD]–Visa'
        );
    });

    it('detects payment cards with en/em/minus dashes between digit groups and two cards joined by an em dash (F-1)', () => {
        // Cards using U+2013 (en dash), U+2014 (em dash), and U+2212 (minus sign) between groups
        const unicodeDashCards = [
            'Card 4111\u20131111\u20131111\u20131111',
            'Card 4111\u20141111\u20141111\u20141111',
            'Card 4111\u22121111\u22121111\u22121111',
        ];
        for (const text of unicodeDashCards) {
            const res = engine.RedactSync(text);
            expect(res.RedactedText, `Failed card dash variant: ${JSON.stringify(text)}`).toBe(
                'Card [REDACTED_CREDIT_CARD]'
            );
            expect(res.RedactionCount).toBe(1);
        }

        expect(engine.RedactSync('Card—4111\u20141111\u20141111\u20141111—Visa').RedactedText).toBe(
            'Card—[REDACTED_CREDIT_CARD]—Visa'
        );

        // Two cards joined directly by an em dash or en dash (hyphenated, spaced, and bare)
        const joinedCases: Array<{ Input: string; Expected: string }> = [
            {
                Input: '4111-1111-1111-1111\u20145500-0000-0000-0004',
                Expected: '[REDACTED_CREDIT_CARD]\u2014[REDACTED_CREDIT_CARD]',
            },
            {
                Input: '4111 1111 1111 1111\u20145500 0000 0000 0004',
                Expected: '[REDACTED_CREDIT_CARD]\u2014[REDACTED_CREDIT_CARD]',
            },
            {
                Input: '4111111111111111\u20145500000000000004',
                Expected: '[REDACTED_CREDIT_CARD]\u2014[REDACTED_CREDIT_CARD]',
            },
            {
                Input: '4111-1111-1111-1111\u20135500-0000-0000-0004',
                Expected: '[REDACTED_CREDIT_CARD]\u2013[REDACTED_CREDIT_CARD]',
            },
        ];
        for (const tc of joinedCases) {
            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Failed joined cards: ${JSON.stringify(tc.Input)}`).toBe(tc.Expected);
            expect(res.RedactionCount).toBe(2);
        }

        // Invalid Luhn with Unicode dashes stays rejected
        expect(engine.DetectSync('Ref 4111\u20131111\u20131111\u20131112').HasPII).toBe(false);
    });

    it('preserves exact allow-list immunity offsets after length-expanding Unicode chars like İ (F-11)', () => {
        const input = 'İİİİ contact safe@corp.example and jane@example.org today';
        const res = engine.RedactSync(input, { AllowList: ['safe@corp.example'] });
        expect(res.RedactedText).toBe('İİİİ contact safe@corp.example and [REDACTED_EMAIL_ADDRESS] today');
        expect(res.RedactionCount).toBe(1);
    });

    it('treats stripped zero-width characters directly before and after numeric identifiers as clean boundaries (F-8)', () => {
        const cases: Array<{ Input: string; Expected: string }> = [
            // Exact F-8 repro
            { Input: 'SSN\u200B123-45-6789', Expected: 'SSN\u200B[REDACTED_US_SSN]' },
            { Input: '123-45-6789\u200Bverified', Expected: '[REDACTED_US_SSN]\u200Bverified' },
            { Input: 'SSN\u200B123456789\u200Bdone', Expected: 'SSN\u200B[REDACTED_US_SSN]\u200Bdone' },
            { Input: 'ITIN\u200B912-75-1234\u200Btax', Expected: 'ITIN\u200B[REDACTED_US_ITIN]\u200Btax' },
            { Input: 'EIN\u200B12-3456789\u200Bcorp', Expected: 'EIN\u200B[REDACTED_US_EIN]\u200Bcorp' },
            {
                Input: 'Card\u200B4111-1111-1111-1111\u200BVisa',
                Expected: 'Card\u200B[REDACTED_CREDIT_CARD]\u200BVisa',
            },
            {
                Input: 'Ref123\u200B4111-1111-1111-1111',
                Expected: 'Ref123\u200B[REDACTED_CREDIT_CARD]',
            },
            {
                Input: 'IBAN\u200BDE89 3704 0044 0532 0130 00\u200Bend',
                Expected: 'IBAN\u200B[REDACTED_IBAN_CODE]\u200Bend',
            },
            { Input: 'NPI\u200B1234567893\u200Bmd', Expected: 'NPI\u200B[REDACTED_US_NPI]\u200Bmd' },
            { Input: 'ABA\u200B021000021\u200Bbank', Expected: 'ABA\u200B[REDACTED_US_ABA_ROUTING]\u200Bbank' },
            { Input: 'Phone\u200B703-555-0199\u200Bcall', Expected: 'Phone\u200B[REDACTED_PHONE_NUMBER]\u200Bcall' },
            { Input: 'Tel\u200B+14155552671\u200Bext', Expected: 'Tel\u200B[REDACTED_PHONE_NUMBER]\u200Bext' },
            { Input: 'IP\u200B203.0.113.42\u200Bhost', Expected: 'IP\u200B[REDACTED_IP_ADDRESS]\u200Bhost' },
            {
                Input: 'HostA\u200B2001:db8::8a2e:370:7334\u200Bok',
                Expected: 'HostA\u200B[REDACTED_IP_ADDRESS]\u200Bok',
            },
            {
                Input: 'PASSPORT\u200B123456789\u200Bend',
                Expected: 'PASSPORT\u200B[REDACTED_US_PASSPORT]\u200Bend',
            },
            {
                Input: 'Passport\u200BA12345678\u200Bend',
                Expected: 'Passport\u200B[REDACTED_US_PASSPORT]\u200Bend',
            },
            {
                Input: 'DL\u200BD9876543\u200Bdmv',
                Expected: 'DL\u200B[REDACTED_US_DRIVER_LICENSE]\u200Bdmv',
            },
            {
                Input: 'DL\u200B12345678\u200Bdmv',
                Expected: 'DL\u200B[REDACTED_US_DRIVER_LICENSE]\u200Bdmv',
            },
            // ZWNJ and BOM variants
            { Input: 'SSN\u200C123-45-6789\uFEFFend', Expected: 'SSN\u200C[REDACTED_US_SSN]\uFEFFend' },
        ];

        for (const tc of cases) {
            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Failed zero-width boundary case: ${JSON.stringify(tc.Input)}`).toBe(tc.Expected);
        }
    });

    it('detects emails followed by zero-width characters and digits/cards in a single idempotent pass while supporting interior ZWSP (F-5)', () => {
        const cases: Array<{ Input: string; Expected: string; ExpectedCount: number }> = [
            {
                Input: 'jane@x.com\u200b2024',
                Expected: '[REDACTED_EMAIL_ADDRESS]\u200b2024',
                ExpectedCount: 1,
            },
            {
                Input: 'jane@x.com\u200b4111 1111 1111 1111',
                Expected: '[REDACTED_EMAIL_ADDRESS]\u200b[REDACTED_CREDIT_CARD]',
                ExpectedCount: 2,
            },
            {
                Input: 'jane@x.com\u200b123-45-6789',
                Expected: '[REDACTED_EMAIL_ADDRESS]\u200b[REDACTED_US_SSN]',
                ExpectedCount: 2,
            },
            {
                Input: 'jane@x.co\u200bm',
                Expected: '[REDACTED_EMAIL_ADDRESS]',
                ExpectedCount: 1,
            },
            {
                Input: 'ja\u200bne@ex\u200bample.co\u200bm\u200b2024',
                Expected: '[REDACTED_EMAIL_ADDRESS]\u200b2024',
                ExpectedCount: 1,
            },
            {
                Input: 'jane@a.sub\u200b1.example.com',
                Expected: '[REDACTED_EMAIL_ADDRESS]',
                ExpectedCount: 1,
            },
            {
                Input: `jane@x.com\u200b${'1'.repeat(80)}`,
                Expected: `[REDACTED_EMAIL_ADDRESS]\u200b${'1'.repeat(80)}`,
                ExpectedCount: 1,
            },
            {
                Input: 'josé@münchen.de\u200b2024',
                Expected: '[REDACTED_EMAIL_ADDRESS]\u200b2024',
                ExpectedCount: 1,
            },
        ];

        for (const tc of cases) {
            const pass1 = engine.RedactSync(tc.Input);
            expect(pass1.RedactedText, `Single-pass failed for ${JSON.stringify(tc.Input)}`).toBe(tc.Expected);
            expect(pass1.RedactionCount).toBe(tc.ExpectedCount);

            // Strict idempotency on second pass
            const pass2 = engine.RedactSync(pass1.RedactedText);
            expect(pass2.RedactedText).toBe(pass1.RedactedText);
            expect(pass2.RedactionCount).toBe(0);
        }
    });

    it('normalizes NBSP (U+00A0), figure space (U+2007), and narrow no-break space (U+202F) with exact offset round-trips (Cycle 2 F-3)', () => {
        const raw = '😀\r\nCard:\u00a04111\u00a01111\u20071111\u202f1111\r\nSSN:\u202f123\u00a045\u20076789\u00a0🎉';
        const mapping = NormalizeWithOffsetMap(raw);

        expect(mapping.IsIdentity).toBe(false);
        expect(mapping.OriginalIndexMap).toBeInstanceOf(Uint32Array);
        expect(mapping.OriginalIndexMap?.length).toBe(mapping.NormalizedText.length + 1);
        expect(mapping.NormalizedText).toBe('😀\nCard: 4111 1111 1111 1111\nSSN: 123 45 6789 🎉');

        const cardNormStart = mapping.NormalizedText.indexOf('4111 1111 1111 1111');
        const cardOrigRange = mapping.MapRangeToOriginal(cardNormStart, cardNormStart + 19);
        expect(raw.slice(cardOrigRange.Start, cardOrigRange.End)).toBe('4111\u00a01111\u20071111\u202f1111');

        const ssnNormStart = mapping.NormalizedText.indexOf('123 45 6789');
        const ssnOrigRange = mapping.MapRangeToOriginal(ssnNormStart, ssnNormStart + 11);
        expect(raw.slice(ssnOrigRange.Start, ssnOrigRange.End)).toBe('123\u00a045\u20076789');

        // Exact redaction preserves surrounding non-breaking spaces, CRLF, and astral emojis
        const redacted = engine.RedactSync(raw);
        expect(redacted.RedactionCount).toBe(2);
        expect(redacted.RedactedText).toBe(
            '😀\r\nCard:\u00a0[REDACTED_CREDIT_CARD]\r\nSSN:\u202f[REDACTED_US_SSN]\u00a0🎉'
        );

        // Pseudonymize + rehydrate restores original NBSP/figure/narrow spaces byte-for-byte
        const pseudo = engine.RedactSync(raw, { Mode: 'pseudonymize' });
        expect(engine.Rehydrate(pseudo.RedactedText, pseudo.Vault!).Text).toBe(raw);

        // Direct identifier repros across U+00A0, U+2007, and U+202F
        const cases: Array<{ Input: string; Expected: string }> = [
            { Input: '4111\u00a01111\u00a01111\u00a01111', Expected: '[REDACTED_CREDIT_CARD]' },
            { Input: '4111\u20071111\u20071111\u20071111', Expected: '[REDACTED_CREDIT_CARD]' },
            { Input: '4111\u202f1111\u202f1111\u202f1111', Expected: '[REDACTED_CREDIT_CARD]' },
            { Input: 'SSN 123\u00a045\u00a06789', Expected: 'SSN [REDACTED_US_SSN]' },
            { Input: 'SSN\u00a0123\u200745\u202f6789', Expected: 'SSN\u00a0[REDACTED_US_SSN]' },
            { Input: 'SSN\u00a0123456789', Expected: 'SSN\u00a0[REDACTED_US_SSN]' },
            { Input: 'DE89\u00a03704\u00a00044\u00a00532\u00a00130\u00a000', Expected: '[REDACTED_IBAN_CODE]' },
            { Input: 'Phone (703)\u00a0555\u202f0199', Expected: 'Phone [REDACTED_PHONE_NUMBER]' },
        ];
        for (const tc of cases) {
            expect(engine.RedactSync(tc.Input).RedactedText, `Failed NBSP case: ${JSON.stringify(tc.Input)}`).toBe(
                tc.Expected
            );
        }
    });

    it('retries credit cards after zero-width boundaries following leading 2-6 digits while still joining interior ZWSP-obfuscated cards (F-4)', () => {
        const cases: Array<{ Input: string; Expected: string; Count: number }> = [
            // Exact F-4 repro: preceding digit starting with 5 + ZWSP + valid Visa PAN
            {
                Input: 'Order 5512\u200b4111111111111111 paid',
                Expected: 'Order 5512\u200b[REDACTED_CREDIT_CARD] paid',
                Count: 1,
            },
            {
                Input: 'Order 5512\u200b4111 1111 1111 1111 paid',
                Expected: 'Order 5512\u200b[REDACTED_CREDIT_CARD] paid',
                Count: 1,
            },
            {
                Input: 'Order 5512\u200b4111-1111-1111-1111 paid',
                Expected: 'Order 5512\u200b[REDACTED_CREDIT_CARD] paid',
                Count: 1,
            },
            {
                Input: 'Order 55\u200b12\u200b4111111111111111 paid',
                Expected: 'Order 55\u200b12\u200b[REDACTED_CREDIT_CARD] paid',
                Count: 1,
            },
            // Interior zero-width obfuscation inside a card continues to join digits and redact cleanly
            {
                Input: 'Card 4111\u200b1111\u200b1111\u200b1111 paid',
                Expected: 'Card [REDACTED_CREDIT_CARD] paid',
                Count: 1,
            },
            {
                Input: 'Order 5512\u200b4111\u200b1111\u200b1111\u200b1111 paid',
                Expected: 'Order 5512\u200b[REDACTED_CREDIT_CARD] paid',
                Count: 1,
            },
            // Two valid PANs separated directly by ZWSP both redact cleanly
            {
                Input: '4111111111111111\u200b5500000000000004',
                Expected: '[REDACTED_CREDIT_CARD]\u200b[REDACTED_CREDIT_CARD]',
                Count: 2,
            },
        ];

        for (const tc of cases) {
            const res = engine.RedactSync(tc.Input);
            expect(res.RedactedText, `Failed F-4 card case: ${JSON.stringify(tc.Input)}`).toBe(tc.Expected);
            expect(res.RedactionCount).toBe(tc.Count);
        }

        // Pseudonymization + rehydration round-trip preserves exact original ZWSP boundaries
        const raw = 'Order 5512\u200b4111111111111111 paid';
        const pseudo = engine.RedactSync(raw, { Mode: 'pseudonymize' });
        expect(pseudo.RedactedText).toBe('Order 5512\u200b[[PII:CREDIT_CARD_1]] paid');
        expect(engine.Rehydrate(pseudo.RedactedText, pseudo.Vault!).Text).toBe(raw);
    });
});
