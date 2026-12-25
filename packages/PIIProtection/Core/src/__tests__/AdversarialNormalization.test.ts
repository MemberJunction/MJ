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

    it('preserves exact allow-list immunity offsets after length-expanding Unicode chars like İ (F-11)', () => {
        const input = 'İİİİ contact safe@corp.example and jane@example.org today';
        const res = engine.RedactSync(input, { AllowList: ['safe@corp.example'] });
        expect(res.RedactedText).toBe('İİİİ contact safe@corp.example and [REDACTED_EMAIL_ADDRESS] today');
        expect(res.RedactionCount).toBe(1);
    });
});
