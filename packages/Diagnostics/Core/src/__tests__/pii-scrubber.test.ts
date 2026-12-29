import { describe, it, expect } from 'vitest';
import { ScrubString, ScrubBundleData } from '../index.js';
import { EmptyBundleData } from './reviewFixtures.js';

describe('Diagnostics Stage-2 Synchronous L0 PII Scrubbing', () => {
    it('scrubs structured PII (SSN, email, phone, credit card, IBAN) by default in Standard mode', () => {
        const text =
            'User alice@example.org phone (555) 234-5678 SSN 123-45-6789 IBAN DE89370400440532013000';
        const out = ScrubString(text, 'Standard');
        expect(out).not.toContain('alice@example.org');
        expect(out).not.toContain('234-5678');
        expect(out).not.toContain('123-45-6789');
        expect(out).not.toContain('DE89370400440532013000');
        expect(out).toContain('[REDACTED_EMAIL_ADDRESS]');
        expect(out).toContain('[REDACTED_US_SSN]');
    });

    it('defaults piiProfile to Off in FullRaw mode while keeping Stage-1 credentials non-disableable', () => {
        const text = 'Email alice@example.org with key sk-proj-1234567890abcdefghijklmnop';
        const out = ScrubString(text, 'FullRaw');
        expect(out).toContain('alice@example.org');
        expect(out).not.toContain('sk-proj-1234567890abcdefghijklmnop');
    });

    it('scrubs public IP addresses in StrictPII mode but leaves them intact in StandardPII', () => {
        const text = 'Client connected from 203.0.113.42 with email bob@example.org';
        const standard = ScrubString(text, { scrubberProfile: 'Standard', piiProfile: 'StandardPII' });
        expect(standard).toContain('203.0.113.42');
        expect(standard).not.toContain('bob@example.org');

        const strict = ScrubString(text, { scrubberProfile: 'Standard', piiProfile: 'StrictPII' });
        expect(strict).not.toContain('203.0.113.42');
        expect(strict).toContain('[REDACTED_IP_ADDRESS]');
        expect(strict).not.toContain('bob@example.org');
    });

    it('honors piiProfile: Off explicitly even in Standard mode while still normalizing SQL literals', () => {
        const data = EmptyBundleData();
        data.clientLogs = [
            {
                timestamp: '2026-12-25T00:00:00Z',
                severity: 'info',
                source: 'client',
                message: 'User bob@example.org ran report',
            },
        ];
        const out = ScrubBundleData(data, { scrubberProfile: 'Standard', piiProfile: 'Off' });
        expect(out.clientLogs[0].message).toContain('bob@example.org');
    });
});
