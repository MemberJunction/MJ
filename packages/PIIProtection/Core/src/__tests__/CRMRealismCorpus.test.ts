import { describe, it, expect } from 'vitest';
import { PIIProtectionEngine } from '../index.js';

describe('CRM & MemberJunction Realism Corpus', () => {
    const engine = new PIIProtectionEngine({
        AllowList: ['Canopy', 'Betty', 'More Cheese', 'Alexandria', 'MemberJunction'],
    });

    it('achieves 0% UUID corruption and high precision across realistic MJ/CRM payloads', () => {
        const entityId = 'A1B2C3D4-E5F6-4789-ABCD-0123456789AB';
        const recordId = '550e8400-e29b-41d4-a716-446655440000';
        const userId = '9c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f';

        const crmNote = [
            `EntityID=${entityId} RecordID=${recordId} UserID=${userId}`,
            'Release v6.3.0-edge.7 deployed on 2026-12-25 (build 1.2.3.4, localhost 127.0.0.1)',
            'Invoice #442910384 for conference venues Canopy, Betty, More Cheese in Alexandria.',
            'Use Bearer authentication for the API; the standard bearer Jonathan spoke at the keynote.',
            'Metadata ref: @lookup:MJ: Action Categories.Name=Security and CSS @media (min-width: 600px).',
            'Member contact: member.support@association.org | Phone: (703) 555-0199 | SSN: 123-45-6789.',
            'Key leak in ticket: ghp_1234567890abcdefghij1234567890abcd',
        ].join('\n');

        const result = engine.RedactSync(crmNote);

        // 0% UUID corruption
        expect(result.RedactedText).toContain(entityId);
        expect(result.RedactedText).toContain(recordId);
        expect(result.RedactedText).toContain(userId);

        // 0% false positives on semver, dates, invoices, venues, @lookup, @media, loopback IP
        expect(result.RedactedText).toContain('v6.3.0-edge.7');
        expect(result.RedactedText).toContain('2026-12-25');
        expect(result.RedactedText).toContain('Invoice #442910384');
        expect(result.RedactedText).toContain('Canopy, Betty, More Cheese in Alexandria');
        expect(result.RedactedText).toContain('Use Bearer authentication for the API; the standard bearer Jonathan spoke');
        expect(result.RedactedText).toContain('@lookup:MJ: Action Categories.Name=Security');
        expect(result.RedactedText).toContain('@media');
        expect(result.RedactedText).toContain('127.0.0.1');

        // 100% recall on real structured PII & credentials
        expect(result.RedactedText).not.toContain('member.support@association.org');
        expect(result.RedactedText).not.toContain('(703) 555-0199');
        expect(result.RedactedText).not.toContain('123-45-6789');
        expect(result.RedactedText).not.toContain('ghp_1234567890abcdefghij1234567890abcd');
        expect(result.RedactionCount).toBe(4);
        expect(result.EntityCounts).toEqual({
            EMAIL_ADDRESS: 1,
            PHONE_NUMBER: 1,
            US_SSN: 1,
            API_KEY: 1,
        });

        // Strict idempotency
        const secondPass = engine.RedactSync(result.RedactedText);
        expect(secondPass.RedactedText).toBe(result.RedactedText);
        expect(secondPass.RedactionCount).toBe(0);
    });

    it('redacts employee emails whose local part or domain contains an allow-listed brand or venue name (Repair F-2)', () => {
        const res = engine.RedactSync(
            'Venue Canopy and Betty hosted; write betty@aha.org, ops@canopy.com, or support@memberjunction.com',
            { AllowList: ['AHA'] }
        );
        expect(res.RedactedText).toBe(
            'Venue Canopy and Betty hosted; write [REDACTED_EMAIL_ADDRESS], [REDACTED_EMAIL_ADDRESS], or [REDACTED_EMAIL_ADDRESS]'
        );
        expect(res.RedactionCount).toBe(3);
    });
});
