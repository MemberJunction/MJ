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

    it('unconditionally redacts numeric, bigint, boolean, Date, and whole object/array ForceRedactPaths (F-6)', async () => {
        const extractSpy = vi.fn(async (req: { Texts: readonly string[] }) => req.Texts.map(() => []));
        const mockModel: IPIIDecisionModel = {
            Name: 'SkipForcedSubtreeMock',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: extractSpy,
        };
        const engine = new PIIProtectionEngine({ Stage2Model: mockModel });

        // 1. Numeric, bigint, boolean, Date, and null leaves under ForceRedactPaths
        const numericPayload = {
            applicant: {
                ssn: 123456789,
                accountBigInt: 9007199254740993n,
                flagged: true,
                birthDate: new Date('1988-04-12T00:00:00Z'),
                optionalEmpty: null as string | null,
            },
        };
        const numRes = await engine.ScrubStructured(numericPayload, {
            ForceRedactPaths: [
                'applicant.ssn',
                'applicant.accountBigInt',
                'applicant.flagged',
                'applicant.birthDate',
                'applicant.optionalEmpty',
            ],
        });
        expect(numRes.ScrubbedData.applicant.ssn).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(numRes.ScrubbedData.applicant.accountBigInt).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(numRes.ScrubbedData.applicant.flagged).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(numRes.ScrubbedData.applicant.birthDate).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(numRes.ScrubbedData.applicant.optionalEmpty).toBeNull();
        expect(numRes.RedactionCount).toBe(4);
        expect(numRes.TouchedPaths).toContain('applicant.ssn');

        // 2. Forcing an object path redacts the whole subtree AND skips its children in Pass 1
        const subtreePayload = {
            applicant: {
                name: 'Jane Doe',
                ssn: '123-45-6789',
                nested: { secret: 42n },
            },
            publicNote: 'General memo',
        };
        const subtreeRes = await engine.ScrubStructured(subtreePayload, {
            Profile: 'EnterpriseNER',
            ForceRedactPaths: ['applicant'],
        });
        expect(subtreeRes.ScrubbedData.applicant).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(subtreeRes.ScrubbedData.publicNote).toBe('General memo');
        expect(subtreeRes.RedactionCount).toBe(1);
        expect(subtreeRes.TouchedPaths).toEqual(['applicant']);
        // Pass 1 skipped the forced subtree — only `publicNote` was sent to ExtractSpans!
        expect(extractSpy).toHaveBeenCalledTimes(1);
        expect(extractSpy.mock.calls[0][0].Texts).toEqual(['General memo']);
    });

    it('prevents dotted-key and bracket-key path collisions between flat keys and nested paths (F-10)', async () => {
        const engine = new PIIProtectionEngine();

        const dottedCollision = {
            'a.b': 'mail jane@example.com',
            a: { b: 'harmless' },
        };
        const redactRes = await engine.ScrubStructured(dottedCollision, { Mode: 'redact' });
        expect(redactRes.ScrubbedData['a.b']).toBe('mail [REDACTED_EMAIL_ADDRESS]');
        expect(redactRes.ScrubbedData.a.b).toBe('harmless');
        expect(redactRes.RedactionCount).toBe(1);

        // In pseudonymize mode, colliding display paths receive distinct tokens and never overwrite each other
        const pseudoCollision = {
            'a.b': 'jane@example.com',
            a: { b: 'bob@example.com' },
        };
        const pseudoRes = await engine.ScrubStructured(pseudoCollision, { Mode: 'pseudonymize' });
        expect(pseudoRes.ScrubbedData['a.b']).toBe('[[PII:EMAIL_ADDRESS_1]]');
        expect(pseudoRes.ScrubbedData.a.b).toBe('[[PII:EMAIL_ADDRESS_2]]');
        expect(engine.Rehydrate(pseudoRes.ScrubbedData['a.b'], pseudoRes.Vault!).Text).toBe('jane@example.com');
        expect(engine.Rehydrate(pseudoRes.ScrubbedData.a.b, pseudoRes.Vault!).Text).toBe('bob@example.com');

        // Bracket-key collision (`'a[0]'` vs `a: ['harmless']`)
        const bracketCollision = {
            'a[0]': 'mail jane@example.com',
            a: ['harmless'],
        };
        const bracketRes = await engine.ScrubStructured(bracketCollision, { Mode: 'redact' });
        expect(bracketRes.ScrubbedData['a[0]']).toBe('mail [REDACTED_EMAIL_ADDRESS]');
        expect(bracketRes.ScrubbedData.a[0]).toBe('harmless');
    });

    it('enforces unconditional ForceRedactPaths over AllowPaths for same-path, wildcard, and allowed-parent cases (F-1)', async () => {
        const engine = new PIIProtectionEngine();

        // 1. Exact F-1 wildcard AllowPaths repro
        const wildcardRes = await engine.ScrubStructured(
            { applicant: { ssn: '123-45-6789', name: 'x', email: 'keep@example.org' } },
            { AllowPaths: ['applicant.*'], ForceRedactPaths: ['applicant.ssn'] }
        );
        expect(wildcardRes.ScrubbedData.applicant.ssn).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(wildcardRes.ScrubbedData.applicant.name).toBe('x');
        expect(wildcardRes.ScrubbedData.applicant.email).toBe('keep@example.org');
        expect(wildcardRes.RedactionCount).toBe(1);

        // 2. Exact F-1 allowed-parent repro (forced child inside allowed subtree)
        const parentRes = await engine.ScrubStructured(
            {
                applicant: {
                    ssn: '123-45-6789',
                    name: 'x',
                    email: 'allowed@example.org',
                    nested: { secret: 987654321, note: 'safe' },
                },
                items: [{ ssn: '123-45-6789', label: 'item-1' }],
            },
            {
                AllowPaths: ['applicant', 'items'],
                ForceRedactPaths: ['applicant.ssn', '**.secret', 'items[].ssn'],
            }
        );
        expect(parentRes.ScrubbedData.applicant.ssn).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(parentRes.ScrubbedData.applicant.email).toBe('allowed@example.org');
        expect(parentRes.ScrubbedData.applicant.nested.secret).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(parentRes.ScrubbedData.applicant.nested.note).toBe('safe');
        expect(parentRes.ScrubbedData.items[0].ssn).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(parentRes.ScrubbedData.items[0].label).toBe('item-1');
        expect(parentRes.RedactionCount).toBe(3);

        // 3. Identical path in both AllowPaths and ForceRedactPaths -> ForceRedactPaths wins
        const samePathRes = await engine.ScrubStructured(
            { applicant: { ssn: '123-45-6789' } },
            { AllowPaths: ['applicant.ssn'], ForceRedactPaths: ['applicant.ssn'] }
        );
        expect(samePathRes.ScrubbedData.applicant.ssn).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(samePathRes.RedactionCount).toBe(1);
    });

    it('reserves existing [[PII:...]] tokens across all leaves including allowed subtrees in ScrubStructured (F-5)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            first: 'bob@example.com',
            second: '[[PII:EMAIL_ADDRESS_1]]',
            allowed: { note: 'See [[PII:EMAIL_ADDRESS_2]]' },
        };
        const res = await engine.ScrubStructured(payload, {
            Mode: 'pseudonymize',
            AllowPaths: ['allowed'],
        });
        expect(res.ScrubbedData.first).toBe('[[PII:EMAIL_ADDRESS_3]]');
        expect(res.ScrubbedData.second).toBe('[[PII:EMAIL_ADDRESS_1]]');
        expect(res.ScrubbedData.allowed.note).toBe('See [[PII:EMAIL_ADDRESS_2]]');
        expect(engine.Rehydrate(res.ScrubbedData.first, res.Vault!).Text).toBe('bob@example.com');
    });

    it('scans integer number and bigint leaves for PII while preserving unmatched numeric types (F-11)', async () => {
        const engine = new PIIProtectionEngine();

        // Exact F-11 repro + bigint card + non-PII numeric fields
        const payload = {
            ssn: 123456789,
            card: 4111111111111111,
            discoverBigInt: 6011111111111117n,
            orderNumber: 123456789, // Negative context 'order' keeps this numeric!
            count: 42,
            price: 19.99,
            timestamp: 1735142400000,
        };
        const res = await engine.ScrubStructured(payload);

        expect(res.ScrubbedData.ssn).toBe('[REDACTED_US_SSN]');
        expect(res.ScrubbedData.card).toBe('[REDACTED_CREDIT_CARD]');
        expect(res.ScrubbedData.discoverBigInt).toBe('[REDACTED_CREDIT_CARD]');
        expect(res.ScrubbedData.orderNumber).toBe(123456789);
        expect(typeof res.ScrubbedData.orderNumber).toBe('number');
        expect(res.ScrubbedData.count).toBe(42);
        expect(res.ScrubbedData.price).toBe(19.99);
        expect(res.ScrubbedData.timestamp).toBe(1735142400000);
        expect(res.RedactionCount).toBe(3);

        // Opting out with ScanNumericLeaves: false preserves numeric leaves unchanged
        const optedOut = await engine.ScrubStructured({ ssn: 123456789, card: 4111111111111111 }, {
            ScanNumericLeaves: false,
        });
        expect(optedOut.ScrubbedData.ssn).toBe(123456789);
        expect(optedOut.ScrubbedData.card).toBe(4111111111111111);
        expect(optedOut.RedactionCount).toBe(0);
    });
});
