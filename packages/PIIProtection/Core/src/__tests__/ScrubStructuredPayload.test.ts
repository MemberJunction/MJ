import { describe, it, expect, vi } from 'vitest';
import {
    AnchorVerbatimSpans,
    MatchesPathGlob,
    PIIProtectionEngine,
    SplitIdentifierToContextWords,
    type IPIIDecisionModel,
} from '../index.js';

describe('ScrubStructuredPayload', () => {
    it('splits camelCase and snake_case identifiers into context words and matches path globs', () => {
        expect(SplitIdentifierToContextWords('patientSocialSecurityNo')).toEqual([
            'patient',
            'social',
            'security',
            'no',
        ]);
        expect(SplitIdentifierToContextWords('user_email_address')).toEqual(['user', 'email', 'address']);
        expect(SplitIdentifierToContextWords('SSNNumber')).toEqual(['ssn', 'number']);

        expect(MatchesPathGlob('user.ID', '*.ID')).toBe(true);
        expect(MatchesPathGlob('items[0].id', 'items[].id')).toBe(true);
        expect(MatchesPathGlob('items[12].id', 'items[].id')).toBe(true);
        expect(MatchesPathGlob('metadata.traceId', 'metadata.traceId')).toBe(true);
        expect(MatchesPathGlob('a.b.c.secret', '**.secret')).toBe(true);
        expect(MatchesPathGlob('metadata.nested.id', 'metadata.*')).toBe(false);
    });

    it('uses field-name hints, AllowPaths, ForceRedactPaths, SkipUUIDValues, and clones immutably', async () => {
        const engine = new PIIProtectionEngine();
        const uuid = '550e8400-e29b-41d4-a716-446655440000';
        const original = {
            ID: uuid,
            metadata: {
                traceId: '123-45-6789', // Allowed by AllowPaths
            },
            applicant: {
                // Bare 9-digit SSN boosted by camelCase field name (`social`, `security`)!
                patientSocialSecurityNo: '123456789',
                secretNotes: 'Force redact this arbitrary string',
                email: 'jane@example.org',
            },
            items: [
                { id: '123-45-6789', contactPhone: '(555) 234-5678' },
            ],
            createdAt: new Date('2026-12-25T00:00:00Z'),
            active: true,
            count: 42,
        };

        const result = await engine.ScrubStructured(original, {
            Mode: 'redact',
            AllowPaths: ['metadata.traceId', 'items[].id'],
            ForceRedactPaths: ['applicant.secretNotes'],
            SkipUUIDValues: true,
        });

        // Original object is untouched (immutable clone)
        expect(original.applicant.email).toBe('jane@example.org');
        expect(original.applicant.patientSocialSecurityNo).toBe('123456789');

        expect(result.ScrubbedData.ID).toBe(uuid);
        expect(result.ScrubbedData.metadata.traceId).toBe('123-45-6789');
        expect(result.ScrubbedData.items[0].id).toBe('123-45-6789');
        expect(result.ScrubbedData.applicant.patientSocialSecurityNo).toBe('[REDACTED_US_SSN]');
        expect(result.ScrubbedData.applicant.secretNotes).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(result.ScrubbedData.applicant.email).toBe('[REDACTED_EMAIL_ADDRESS]');
        expect(result.ScrubbedData.items[0].contactPhone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(result.ScrubbedData.createdAt).toBeInstanceOf(Date);
        expect(result.ScrubbedData.active).toBe(true);
        expect(result.ScrubbedData.count).toBe(42);
        expect(result.RedactionCount).toBe(4);
        expect(result.TouchedPaths).toContain('applicant.patientSocialSecurityNo');
        expect(result.TouchedPaths).toContain('applicant.secretNotes');
    });

    it('handles circular references and MaxDepth safely without throwing', async () => {
        const engine = new PIIProtectionEngine();
        const cyclic: Record<string, unknown> = { email: 'alice@example.org' };
        cyclic.self = cyclic;

        const res = await engine.ScrubStructured(cyclic);
        expect(res.ScrubbedData.email).toBe('[REDACTED_EMAIL_ADDRESS]');
        expect(res.ScrubbedData.self).toBe('[Circular]');

        const deep = { a: { b: { c: { d: { email: 'deep@example.org' } } } } };
        const depthRes = await engine.ScrubStructured(deep, { MaxDepth: 2 });
        expect(depthRes.ScrubbedData.a.b).toBe('[MaxDepthExceeded]');
    });

    it('amortizes Stage-2 ExtractSpans into a SINGLE batched call for multi-field payloads', async () => {
        const extractSpy = vi.fn(async (req: { Texts: readonly string[] }) =>
            req.Texts.map((t) =>
                AnchorVerbatimSpans(t, [
                    { EntityType: 'PERSON', Value: 'Jane Doe', Score: 0.95 },
                    { EntityType: 'PERSON', Value: 'Bob Lee', Score: 0.92 },
                ])
            )
        );
        const mockModel: IPIIDecisionModel = {
            Name: 'BatchCheckMock',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: extractSpy,
        };

        const engine = new PIIProtectionEngine({ Stage2Model: mockModel });
        const payload = {
            primaryContact: 'Jane Doe',
            secondaryContact: 'Bob Lee',
            notes: 'Met Jane Doe at summit; email jane@example.org',
            nested: {
                owner: 'Jane Doe',
                backup: 'Bob Lee',
                phone: '555-234-5678',
            },
        };

        const result = await engine.ScrubStructured(payload, {
            Profile: 'EnterpriseNER',
            Mode: 'pseudonymize',
        });

        // CRITICAL: ExtractSpans called EXACTLY ONCE for all 6 string fields!
        expect(extractSpy).toHaveBeenCalledTimes(1);
        expect(extractSpy.mock.calls[0][0].Texts).toHaveLength(6);
        expect(result.Stage2Used).toBe(true);
        expect(result.Vault).toBeDefined();

        // Coreference preserved across all fields in the payload
        expect(result.ScrubbedData.primaryContact).toBe('[[PII:PERSON_1]]');
        expect(result.ScrubbedData.nested.owner).toBe('[[PII:PERSON_1]]');
        expect(result.ScrubbedData.secondaryContact).toBe('[[PII:PERSON_2]]');
        expect(result.ScrubbedData.nested.backup).toBe('[[PII:PERSON_2]]');
    });
});
