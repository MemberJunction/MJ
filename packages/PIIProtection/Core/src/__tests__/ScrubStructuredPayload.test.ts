import { describe, it, expect, vi } from 'vitest';
import {
    AnchorVerbatimSpans,
    ApplyPreparedStructuredScrub,
    MatchesPathGlob,
    PIIRedactionOperatorRegistry,
    PIIProtectionEngine,
    PrepareStructuredScrub,
    SplitIdentifierToContextWords,
    type IPIIDecisionModel,
} from '../index.js';

describe('ScrubStructuredPayload', () => {
    it('keeps projected scalar hints aligned across skipped, repeated, numeric and key tokens', async () => {
        const values = ['', '123456789', '123456789', 12345678, 'label'];
        const contexts = new WeakMap([[values, [
            { FieldName: 'skip', ContextWords: [] },
            { FieldName: 'orderNumber', ContextWords: [] },
            { FieldName: 'value', ContextWords: ['ssn'] },
            { FieldName: 'SSNs', ContextWords: [] },
            { FieldName: 'phones', ContextWords: [], IsKey: true }
        ]]]);
        const plan = PrepareStructuredScrub({ values }, { EnableStage2: 'Always' }, '', contexts);
        expect(plan.BatchOptions.slice(0, 4)).toMatchObject([
            { FieldHint: 'orderNumber', ContextWords: ['order', 'number'] },
            { FieldHint: 'value', ContextWords: ['value', 'ssn'] },
            { FieldHint: 'SSNs', ContextWords: ['ssn', 'ssns'] },
            { FieldHint: 'phones', ContextWords: ['phone', 'phones'], EnableStage2: 'Off' }
        ]);
        const engine = new PIIProtectionEngine();
        const detections = await engine.DetectBatch(plan.BatchTexts, plan.BatchOptions);
        const result = ApplyPreparedStructuredScrub(plan, detections, engine.GetOperatorRegistry());
        expect(result.ScrubbedData.values).toEqual(['', '123456789', '[REDACTED_US_SSN]', '[REDACTED_US_SSN]', 'label']);
    });

    describe('semantic scalar leaves', () => {
        const birthDate = new Date('1958-03-14');
        const model: IPIIDecisionModel = {
            Name: 'Clinical identifiers',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: async ({ Texts }) => Texts.map(text => AnchorVerbatimSpans(text, [
                // A model may return just the calendar date from the ISO timestamp.
                { EntityType: 'DATE_TIME', Value: '1958-03-14', Score: 0.99 },
                { EntityType: 'MRN', Value: '482913', Score: 0.99 },
                { EntityType: 'HEALTH_PLAN_ID', Value: '6205', Score: 0.99 },
                { EntityType: 'FINANCIAL_ACCOUNT', Value: '8142', Score: 0.99 },
            ], { RequireWordBoundaries: false })),
        };
        const record = { DateOfBirth: birthDate, MRN: 482913, HealthPlanID: 6205, FinancialAccount: 8142 };

        it('redacts accepted dates and short identifiers, preserving rejected scalars by identity', async () => {
            const engine = new PIIProtectionEngine({ Stage2Model: model });
            const unmatched = new Date('2001-02-03');
            const invalid = new Date(NaN);
            const result = await engine.ScrubStructured({ ...record, dates: [unmatched, invalid], PatientMRN: 123 }, {
                Profile: 'HIPAA_SafeHarbor',
            });
            expect(result.ScrubbedData).toMatchObject({
                DateOfBirth: '[REDACTED_DATE_TIME]', MRN: '[REDACTED_MRN]',
                HealthPlanID: '[REDACTED_HEALTH_PLAN_ID]', FinancialAccount: '[REDACTED_FINANCIAL_ACCOUNT]',
                PatientMRN: 123,
            });
            expect(result.ScrubbedData.dates[0]).toBe(unmatched);
            expect(result.ScrubbedData.dates[1]).toBe(invalid);
            expect(result.RedactionCount).toBe(4);
            expect(result.TouchedPaths).toEqual(Object.keys(record));
            expect(record.DateOfBirth).toBe(birthDate);
        });

        it('rehydrates whole ISO timestamps and decimal identifiers from a shared vault', async () => {
            const engine = new PIIProtectionEngine({ Stage2Model: model, DefaultProfile: 'HIPAA_SafeHarbor' });
            const result = await engine.ScrubStructured(record, { Mode: 'pseudonymize' });
            expect(Object.values(result.ScrubbedData)).toEqual([
                '[[PII:DATE_TIME_1]]', '[[PII:MRN_1]]', '[[PII:HEALTH_PLAN_ID_1]]', '[[PII:FINANCIAL_ACCOUNT_1]]',
            ]);
            expect(engine.Rehydrate(Object.values(result.ScrubbedData).join(' '), result.Vault!).Text)
                .toBe('1958-03-14T00:00:00.000Z 482913 6205 8142');
        });

        it('prepares only requested semantic types with field context, including root columns and arrays', () => {
            const date = PrepareStructuredScrub(birthDate, { EntityTypes: ['DATE_TIME'] }, 'BirthDate');
            expect(date.RootScalarKind).toBe('date');
            expect(date.BatchTexts).toEqual([birthDate.toISOString()]);
            expect(date.BatchOptions[0]).toMatchObject({ FieldHint: 'BirthDate', ContextWords: ['birth', 'date'] });
            const mrn = PrepareStructuredScrub(482913, { Profile: 'HIPAA_SafeHarbor' }, 'PatientMRN');
            expect(mrn.RootScalarKind).toBe('numeric');
            expect(mrn.BatchTexts).toEqual(['482913']);
            expect(mrn.BatchOptions[0]).toMatchObject({ FieldHint: 'PatientMRN', ContextWords: ['patient', 'mrn'] });
            const ids = PrepareStructuredScrub([0, 482913n, -1, 2.5, Infinity], { EntityTypes: ['MRN'] }, 'MedicalRecordNumber');
            expect(ids.BatchTexts).toEqual(['0', '482913']);
            expect(ids.RootScalarKind).toBeUndefined();
            expect(PrepareStructuredScrub(8142, { EntityTypes: ['FINANCIAL_ACCOUNT'] }, 'AccountNumber').BatchTexts).toEqual(['8142']);
            expect(PrepareStructuredScrub(6205, { EntityTypes: ['HEALTH_PLAN_ID'], ContextWords: ['member'] }).BatchTexts).toEqual(['6205']);
            expect(PrepareStructuredScrub(482913, { EntityTypes: ['MRN'], FieldHint: 'MRN' }).BatchTexts).toEqual(['482913']);
        });

        it('keeps StructuredPII, explicit exclusions, invalid dates, numeric opt-outs and metrics out of the model', async () => {
            const engine = new PIIProtectionEngine();
            const result = await engine.ScrubStructured(record, { Profile: 'StructuredPII' });
            expect(result.ScrubbedData).toEqual(record);
            expect(result.RedactionCount).toBe(0);
            expect(PrepareStructuredScrub(birthDate).BatchTexts).toEqual([]);
            expect(PrepareStructuredScrub(482913, {}, 'MRN').BatchTexts).toEqual([]);
            const hipaa = { Profile: 'HIPAA_SafeHarbor' } as const;
            expect(PrepareStructuredScrub(new Date(NaN), hipaa).BatchTexts).toEqual([]);
            expect(PrepareStructuredScrub(birthDate, { ...hipaa, EntityTypes: ['MRN'] }).BatchTexts).toEqual([]);
            expect(PrepareStructuredScrub(482913, { ...hipaa, EntityTypes: ['FINANCIAL_ACCOUNT'] }, 'MRN').BatchTexts).toEqual([]);
            expect(PrepareStructuredScrub(482913, { ...hipaa, ScanNumericLeaves: false }, 'MRN').BatchTexts).toEqual([]);
            expect(PrepareStructuredScrub(482913, { ...hipaa, UseFieldNameContextHints: false }, 'MRN').BatchTexts).toEqual([]);
            for (const field of ['age', 'count', 'page', 'limit', 'status', 'displayOrder', 'sortOrder', 'version', 'total',
                'memberCount', 'patientAge', 'accountTotal', 'recordLimit', 'claimStatus', 'planVersion']) {
                expect(PrepareStructuredScrub(482913, { ...hipaa, ContextWords: ['patient'] }, field).BatchTexts, field).toEqual([]);
            }
        });
    });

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
        expect(depthRes.Truncated).toBe(true);
        expect(depthRes.TruncatedPaths).toEqual(['a.b']);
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

    it('detects and redacts numeric bare ITIN leaves using field-name context while leaving negative-context numbers numeric (F-5)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            itin: 912701234,
            taxpayerId: 912881234n,
            orderNumber: 912701234,
        };
        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData.itin).toBe('[REDACTED_US_ITIN]');
        expect(res.ScrubbedData.taxpayerId).toBe('[REDACTED_US_ITIN]');
        expect(res.ScrubbedData.orderNumber).toBe(912701234);
        expect(typeof res.ScrubbedData.orderNumber).toBe('number');
        expect(res.RedactionCount).toBe(2);
    });

    it('handles invalid Date(NaN) safely under ForceRedactPaths for both top-level and nested subtrees (F-7)', async () => {
        const engine = new PIIProtectionEngine();

        // 1. Top-level invalid Date leaf under ForceRedactPaths
        const topLevelPayload = { dob: new Date(NaN), note: 'ok' };
        const topRedact = await engine.ScrubStructured(topLevelPayload, {
            Mode: 'redact',
            ForceRedactPaths: ['dob'],
        });
        expect(topRedact.ScrubbedData.dob).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(topRedact.ScrubbedData.note).toBe('ok');
        expect(topRedact.RedactionCount).toBe(1);

        const topPseudo = await engine.ScrubStructured(topLevelPayload, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['dob'],
        });
        expect(topPseudo.ScrubbedData.dob).toBe('[[PII:CUSTOM_FORCED_REDACTION_1]]');
        expect(engine.Rehydrate(String(topPseudo.ScrubbedData.dob), topPseudo.Vault!).Text).toBe('Invalid Date');

        // 2. Nested invalid Date inside a forced object/array subtree
        const nestedPayload = {
            applicant: {
                name: 'Jane',
                dob: new Date(NaN),
                history: [new Date('not-a-date'), new Date('2026-12-25T00:00:00.000Z')],
            },
        };
        const nestedRedact = await engine.ScrubStructured(nestedPayload, {
            Mode: 'redact',
            ForceRedactPaths: ['applicant'],
        });
        expect(nestedRedact.ScrubbedData.applicant).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(nestedRedact.RedactionCount).toBe(1);

        const nestedPseudo = await engine.ScrubStructured(nestedPayload, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['applicant'],
        });
        expect(engine.Rehydrate(String(nestedPseudo.ScrubbedData.applicant), nestedPseudo.Vault!).Text).toBe(
            '{"name":"Jane","dob":"Invalid Date","history":["Invalid Date","2026-12-25T00:00:00.000Z"]}'
        );
    });

    it('redacts formatted phones and ITINs even when field names contain negative context words like invoice/order/ticket/port/issue (F-1)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            invoiceTo: '555-234-5678',
            orderPhone: '(555) 234-5678',
            ticketCallback: '+442079460958',
            portContact: '555-234-5678',
            issueReporterPhone: '555-234-5678',
            invoiceTaxId: '912-70-1234',
            orderNumber: '123456789', // Bare 9-digit number under 'order' remains unredacted
        };

        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData.invoiceTo).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.orderPhone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.ticketCallback).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.portContact).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.issueReporterPhone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.invoiceTaxId).toBe('[REDACTED_US_ITIN]');
        expect(res.ScrubbedData.orderNumber).toBe('123456789');
        expect(res.RedactionCount).toBe(6);
    });

    it('preserves own __proto__ keys as data properties without polluting output prototypes across normal, AllowPaths, and ForceRedactPaths cloning (F-6)', async () => {
        const engine = new PIIProtectionEngine();

        // 1. Standard rebuildClonedValue path
        const parsed = JSON.parse('{"__proto__":{"isAdmin":true,"email":"jane@example.org"},"a":1}') as Record<
            string,
            unknown
        >;
        const res = await engine.ScrubStructured(parsed);
        expect(Object.getPrototypeOf(res.ScrubbedData)).toBe(Object.prototype);
        expect('isAdmin' in res.ScrubbedData).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(res.ScrubbedData, '__proto__')).toBe(true);
        expect(Object.keys(res.ScrubbedData)).toEqual(['__proto__', 'a']);
        const ownProto = Object.getOwnPropertyDescriptor(res.ScrubbedData, '__proto__')?.value as Record<
            string,
            unknown
        >;
        expect(ownProto).toEqual({ isAdmin: true, email: '[REDACTED_EMAIL_ADDRESS]' });

        // 2. AllowPaths cloneUntouchedValue path
        const allowedInput = JSON.parse('{"wrapped":{"__proto__":{"isAdmin":true},"x":1}}') as {
            wrapped: Record<string, unknown>;
        };
        const allowedRes = await engine.ScrubStructured(allowedInput, { AllowPaths: ['wrapped'] });
        expect(Object.getPrototypeOf(allowedRes.ScrubbedData.wrapped)).toBe(Object.prototype);
        expect('isAdmin' in allowedRes.ScrubbedData.wrapped).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(allowedRes.ScrubbedData.wrapped, '__proto__')).toBe(true);
        expect(Object.keys(allowedRes.ScrubbedData.wrapped)).toEqual(['__proto__', 'x']);

        // 3. ForceRedactPaths serializeForcedValue path
        const forcedInput = JSON.parse('{"wrapped":{"__proto__":{"isAdmin":true},"a":1}}') as {
            wrapped: Record<string, unknown>;
        };
        const forcedRes = await engine.ScrubStructured(forcedInput, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['wrapped'],
        });
        expect(typeof forcedRes.ScrubbedData.wrapped).toBe('string');
        const restored = engine.Rehydrate(String(forcedRes.ScrubbedData.wrapped), forcedRes.Vault!).Text;
        expect(restored).toBe('{"__proto__":{"isAdmin":true},"a":1}');
    });

    it('keeps reversible ForceRedactPaths tokens idempotent across multi-pass scrubbing with a shared vault while still redacting foreign tokens (F-8)', async () => {
        const engine = new PIIProtectionEngine();

        // Pass 1 vaults 'abc' under the shared vault
        const pass1 = await engine.ScrubStructured(
            { n: 'abc' },
            { Mode: 'pseudonymize', ForceRedactPaths: ['n'] }
        );
        expect(pass1.ScrubbedData.n).toBe('[[PII:CUSTOM_FORCED_REDACTION_1]]');
        expect(pass1.RedactionCount).toBe(1);
        expect(pass1.Vault).toBeDefined();

        // Pass 2 with the SAME vault returns the owned token unchanged so rehydration restores 'abc'
        const pass2 = await engine.ScrubStructured(pass1.ScrubbedData, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['n'],
            Vault: pass1.Vault,
        });
        expect(pass2.ScrubbedData.n).toBe('[[PII:CUSTOM_FORCED_REDACTION_1]]');
        expect(pass2.RedactionCount).toBe(0);
        expect(pass2.TouchedPaths).toEqual([]);
        expect(pass1.Vault!.Size).toBe(1);
        expect(engine.Rehydrate(pass2.ScrubbedData.n, pass1.Vault!).Text).toBe('abc');

        // A token NOT owned by the active vault (fresh vault) is NOT skipped
        const foreignPass = await engine.ScrubStructured(pass1.ScrubbedData, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['n'],
        });
        expect(foreignPass.ScrubbedData.n).toBe('[[PII:CUSTOM_FORCED_REDACTION_2]]');
        expect(foreignPass.RedactionCount).toBe(1);

        // Partial text containing an owned token is NOT skipped
        const mixedPass = await engine.ScrubStructured(
            { n: `prefix ${pass1.ScrubbedData.n}` },
            { Mode: 'pseudonymize', ForceRedactPaths: ['n'], Vault: pass1.Vault }
        );
        expect(mixedPass.ScrubbedData.n).toBe('[[PII:CUSTOM_FORCED_REDACTION_2]]');
        expect(mixedPass.RedactionCount).toBe(1);

        // Irreversible mode still overwrites the owned token
        const irreversiblePass = await engine.ScrubStructured(pass1.ScrubbedData, {
            Mode: 'redact',
            ForceRedactPaths: ['n'],
            Vault: pass1.Vault,
        });
        expect(irreversiblePass.ScrubbedData.n).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(irreversiblePass.RedactionCount).toBe(1);
    });

    it('bounds densely cross-referenced object graphs in linear time across all traversal passes and enforces fail-safe MaxNodes (Cycle 2 F-4)', async () => {
        const engine = new PIIProtectionEngine();

        const buildDenseClique = (n: number): Record<string, unknown>[] => {
            const nodes: Record<string, unknown>[] = [];
            for (let i = 0; i < n; i++) {
                nodes.push({
                    id: i,
                    email: `user${i}@example.org`,
                    secret: `top-secret-${i}`,
                    existingToken: i === 0 ? '[[PII:EMAIL_ADDRESS_1]]' : 'ok',
                });
            }
            for (let i = 0; i < n; i++) {
                for (let j = 0; j < n; j++) {
                    nodes[i][`ref${j}`] = nodes[j];
                }
            }
            return nodes;
        };

        const buildBinaryDiamondDag = (levels: number): Record<string, unknown> => {
            let current: Record<string, unknown> = { email: 'leaf@example.org', secret: 'deep-secret' };
            for (let i = 0; i < levels; i++) {
                current = { left: current, right: current };
            }
            return current;
        };

        // 1. Dense K_20 clique in normal redact mode (would take 20! steps without memoization)
        const clique20 = buildDenseClique(20);
        const t0 = performance.now();
        const redactRes = await engine.ScrubStructured(clique20[0]);
        const redactElapsedMs = performance.now() - t0;
        expect(redactElapsedMs).toBeLessThan(250);
        expect(redactRes.RedactionCount).toBe(20);
        expect(redactRes.ScrubbedData.email).toBe('[REDACTED_EMAIL_ADDRESS]');
        expect(redactRes.ScrubbedData.ref0).toBe('[Circular]');
        for (let i = 1; i < 20; i++) {
            const peer = redactRes.ScrubbedData[`ref${i}`] as Record<string, unknown>;
            expect(peer.email).toBe('[REDACTED_EMAIL_ADDRESS]');
        }
        // Original objects remain completely untouched
        expect(clique20[0].email).toBe('user0@example.org');
        expect(clique20[19].email).toBe('user19@example.org');

        // 2. Dense K_20 clique in pseudonymize mode (exercises reserveTokensInStructuredValue BFS)
        const t1 = performance.now();
        const pseudoRes = await engine.ScrubStructured(clique20[0], { Mode: 'pseudonymize' });
        expect(performance.now() - t1).toBeLessThan(250);
        expect(pseudoRes.RedactionCount).toBe(20);
        // Existing [[PII:EMAIL_ADDRESS_1]] was reserved so newly minted tokens start at _2
        expect(pseudoRes.ScrubbedData.email).toBe('[[PII:EMAIL_ADDRESS_2]]');
        expect(pseudoRes.ScrubbedData.existingToken).toBe('[[PII:EMAIL_ADDRESS_1]]');

        // 3. Dense K_20 clique under AllowPaths (exercises cloneUntouchedValue memoization)
        const t2 = performance.now();
        const allowRes = await engine.ScrubStructured(
            { allowedGraph: clique20[0], liveEmail: 'live@example.org' },
            { AllowPaths: ['allowedGraph'] }
        );
        expect(performance.now() - t2).toBeLessThan(250);
        expect((allowRes.ScrubbedData.allowedGraph as Record<string, unknown>).email).toBe('user0@example.org');
        expect(allowRes.ScrubbedData.liveEmail).toBe('[REDACTED_EMAIL_ADDRESS]');

        // 4. Dense K_20 clique AND 23-level binary diamond DAG under ForceRedactPaths (exercises serializeForcedValue)
        const diamond23 = buildBinaryDiamondDag(23);
        const t3 = performance.now();
        const forcedRes = await engine.ScrubStructured(
            { graph: clique20[0], dag: diamond23 },
            { Mode: 'pseudonymize', ForceRedactPaths: ['graph', 'dag'] }
        );
        expect(performance.now() - t3).toBeLessThan(2000);
        expect(forcedRes.ScrubbedData.graph).toBe('[[PII:CUSTOM_FORCED_REDACTION_1]]');
        expect(forcedRes.ScrubbedData.dag).toBe('[[PII:CUSTOM_FORCED_REDACTION_2]]');
        expect(forcedRes.Truncated).toBe(true);
        expect(forcedRes.TruncatedPaths).toContain('graph');
        expect(forcedRes.TruncatedPaths).toContain('dag');
        const restoredDag = engine.Rehydrate(String(forcedRes.ScrubbedData.dag), forcedRes.Vault!).Text;
        expect(restoredDag).toContain('[SharedReference]');

        // 5. Dense K_15 clique WITH path-sensitive '**' ForceRedactPaths fails safely under BOTH explicit MaxNodes and defaults
        const clique15 = buildDenseClique(15);
        const t4 = performance.now();
        const wildcardRes = await engine.ScrubStructured(clique15[0], {
            ForceRedactPaths: ['**.secret'],
            MaxNodes: 150,
        });
        expect(performance.now() - t4).toBeLessThan(2000);
        expect(wildcardRes.Truncated).toBe(true);
        expect(wildcardRes.TruncatedPaths.length).toBeGreaterThan(0);
        const serializedWildcard = JSON.stringify(wildcardRes.ScrubbedData);
        expect(serializedWildcard).toContain('[MaxNodesExceeded]');
        expect(serializedWildcard).not.toContain('@example.org');
        expect(serializedWildcard).not.toContain('top-secret-');

        const t4Default = performance.now();
        const wildcardDefaultRes = await engine.ScrubStructured(clique15[0], {
            ForceRedactPaths: ['**.secret'],
        });
        expect(performance.now() - t4Default).toBeLessThan(2000);
        expect(wildcardDefaultRes.Truncated).toBe(true);
        expect(wildcardDefaultRes.TruncatedPaths.length).toBeGreaterThan(0);
        const serializedWildcardDefault = JSON.stringify(wildcardDefaultRes.ScrubbedData);
        expect(serializedWildcardDefault).toContain('[MaxNodesExceeded]');
        expect(serializedWildcardDefault).not.toContain('@example.org');
        expect(serializedWildcardDefault).not.toContain('top-secret-');

        // 6. Tight MaxNodes on a plain tree never leaks unscrubbed PII from truncated subtrees and signals Truncated
        const tree = {
            a: { email: 'a@example.org' },
            b: { email: 'b@example.org' },
            c: { email: 'c@example.org' },
            d: { email: 'd@example.org' },
        };
        const tightRes = await engine.ScrubStructured(tree, { MaxNodes: 3 });
        expect(tightRes.ScrubbedData.a).toEqual({ email: '[REDACTED_EMAIL_ADDRESS]' });
        expect(tightRes.ScrubbedData.b).toEqual({ email: '[REDACTED_EMAIL_ADDRESS]' });
        expect(tightRes.ScrubbedData.c).toBe('[MaxNodesExceeded]');
        expect(tightRes.ScrubbedData.d).toBe('[MaxNodesExceeded]');
        expect(tightRes.Truncated).toBe(true);
        expect(tightRes.TruncatedPaths).toEqual(['c', 'd']);
        expect(JSON.stringify(tightRes.ScrubbedData)).not.toContain('@example.org');

        // 7. Shared arrays preserve per-field context hints; shared objects respect AllowPaths & shallow vs deep MaxDepth
        const sharedArr = ['123456789'];
        const arrayHintRes = await engine.ScrubStructured({ ssn: sharedArr, orderNumber: sharedArr });
        expect(arrayHintRes.ScrubbedData.ssn).toEqual(['[REDACTED_US_SSN]']);
        expect(arrayHintRes.ScrubbedData.orderNumber).toEqual(['123456789']);

        const sharedObj = { email: 'shared@example.org', phone: '703-555-0199' };
        const pathSplitRes = await engine.ScrubStructured(
            { normal: sharedObj, allowed: sharedObj },
            { AllowPaths: ['allowed.email'] }
        );
        expect(pathSplitRes.ScrubbedData.normal).toEqual({
            email: '[REDACTED_EMAIL_ADDRESS]',
            phone: '[REDACTED_PHONE_NUMBER]',
        });
        expect(pathSplitRes.ScrubbedData.allowed).toEqual({
            email: 'shared@example.org',
            phone: '[REDACTED_PHONE_NUMBER]',
        });

        const sharedDeep = { email: 'alice@example.org', child: { ssn: '123-45-6789' } };
        const depthMemoRes = await engine.ScrubStructured(
            { deep: { a: { b: sharedDeep } }, shallow: sharedDeep },
            { MaxDepth: 4 }
        );
        expect(depthMemoRes.ScrubbedData.deep.a.b).toEqual({
            email: '[REDACTED_EMAIL_ADDRESS]',
            child: '[MaxDepthExceeded]',
        });
        expect(depthMemoRes.ScrubbedData.shallow).toEqual({
            email: '[REDACTED_EMAIL_ADDRESS]',
            child: { ssn: '[REDACTED_US_SSN]' },
        });
        expect(depthMemoRes.Truncated).toBe(true);
        expect(depthMemoRes.TruncatedPaths).toContain('deep.a.b.child');
    });

    it('never truncates ordinary 12,000-row acyclic trees by default, honors MaxNodes: Infinity, and reports Truncated/TruncatedPaths accurately (Cycle 3 F-1)', async () => {
        const engine = new PIIProtectionEngine();
        const largePayload = {
            rows: Array.from({ length: 12_000 }, (_, i) => ({ id: i, name: `row${i}` })),
        };

        // 1. Default options round-trip all 12,000 rows deep-equal with Truncated=false
        const defaultRes = await engine.ScrubStructured(largePayload);
        expect(defaultRes.Truncated).toBe(false);
        expect(defaultRes.TruncatedPaths).toEqual([]);
        expect(defaultRes.RedactionCount).toBe(0);
        expect(defaultRes.ScrubbedData).toEqual(largePayload);

        // 2. MaxNodes: Infinity explicitly honors unlimited traversal (both total nodes and repeat expansions)
        const infRes = await engine.ScrubStructured(largePayload, { MaxNodes: Number.POSITIVE_INFINITY });
        expect(infRes.Truncated).toBe(false);
        expect(infRes.TruncatedPaths).toEqual([]);
        expect(infRes.ScrubbedData).toEqual(largePayload);

        const sharedMeta = { region: 'US' };
        const manySharedPayload = {
            items: Array.from({ length: 2_500 }, () => sharedMeta),
        };
        const infSharedForced = await engine.ScrubStructured(manySharedPayload, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['items'],
            MaxNodes: Number.POSITIVE_INFINITY,
        });
        expect(infSharedForced.Truncated).toBe(false);
        expect(infSharedForced.TruncatedPaths).toEqual([]);
        const parsedInfShared = JSON.parse(
            engine.Rehydrate(String(infSharedForced.ScrubbedData.items), infSharedForced.Vault!).Text
        ) as Array<{ region: string }>;
        expect(parsedInfShared).toHaveLength(2_500);
        expect(parsedInfShared[2_499]).toEqual({ region: 'US' });

        // 3. Explicit finite MaxNodes sets Truncated=true and records TruncatedPaths
        const cappedRes = await engine.ScrubStructured(
            { rows: Array.from({ length: 10 }, (_, i) => ({ id: i, name: `row${i}` })) },
            { MaxNodes: 5 }
        );
        expect(cappedRes.Truncated).toBe(true);
        expect(cappedRes.TruncatedPaths).toEqual([
            'rows[3]',
            'rows[4]',
            'rows[5]',
            'rows[6]',
            'rows[7]',
            'rows[8]',
            'rows[9]',
        ]);

        // 4. Memoized reuse of a MaxDepth-truncated subtree still reports both truncated branches
        const sharedLeaf = { deeper: { value: 'x' } };
        const dualDepthRes = await engine.ScrubStructured(
            { first: { a: sharedLeaf }, second: { a: sharedLeaf } },
            { MaxDepth: 3 }
        );
        expect(dualDepthRes.Truncated).toBe(true);
        expect(dualDepthRes.TruncatedPaths).toContain('first.a.deeper');
        expect(dualDepthRes.TruncatedPaths).toContain('second.a');
    });

    it('preserves full reversible ForceRedactPaths fidelity for repeated shared references and large arrays while signaling lossy truncation (Cycle 3 F-4)', async () => {
        const engine = new PIIProtectionEngine();

        // 1. Exact F-4 repro: shared object referenced 3+ times serializes completely without [SharedReference]
        const addr = { street: '1 Main', city: 'Reston' };
        const multiRefPayload = {
            secret: { ship: addr, bill: addr, home: addr, work: addr },
        };
        const multiRefRes = await engine.ScrubStructured(multiRefPayload, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['secret'],
        });
        expect(multiRefRes.Truncated).toBe(false);
        expect(multiRefRes.TruncatedPaths).toEqual([]);
        const restoredMultiRef = JSON.parse(
            engine.Rehydrate(String(multiRefRes.ScrubbedData.secret), multiRefRes.Vault!).Text
        );
        expect(restoredMultiRef).toEqual({
            ship: { street: '1 Main', city: 'Reston' },
            bill: { street: '1 Main', city: 'Reston' },
            home: { street: '1 Main', city: 'Reston' },
            work: { street: '1 Main', city: 'Reston' },
        });

        // 2. Forced 12,000-row array under defaults rehydrates deep-equal with zero marker strings
        const forcedRowsPayload = {
            rows: Array.from({ length: 12_000 }, (_, i) => ({ id: i, label: `row${i}` })),
        };
        const forcedRowsRes = await engine.ScrubStructured(forcedRowsPayload, {
            Mode: 'pseudonymize',
            ForceRedactPaths: ['rows'],
        });
        expect(forcedRowsRes.Truncated).toBe(false);
        expect(forcedRowsRes.TruncatedPaths).toEqual([]);
        const restoredRows = JSON.parse(
            engine.Rehydrate(String(forcedRowsRes.ScrubbedData.rows), forcedRowsRes.Vault!).Text
        );
        expect(restoredRows).toEqual(forcedRowsPayload.rows);

        // 3. Reversible forced serialization that hits explicit MaxNodes or a cycle signals Truncated=true + path
        const cappedForcedRes = await engine.ScrubStructured(
            { secret: Array.from({ length: 20 }, (_, i) => ({ id: i })) },
            { Mode: 'pseudonymize', ForceRedactPaths: ['secret'], MaxNodes: 5 }
        );
        expect(cappedForcedRes.Truncated).toBe(true);
        expect(cappedForcedRes.TruncatedPaths).toEqual(['secret']);
        expect(engine.Rehydrate(String(cappedForcedRes.ScrubbedData.secret), cappedForcedRes.Vault!).Text).toContain(
            '[MaxNodesExceeded]'
        );

        const cyclicSecret: Record<string, unknown> = { key: 'val' };
        cyclicSecret.self = cyclicSecret;
        const cyclicForcedRes = await engine.ScrubStructured(
            { secret: cyclicSecret },
            { Mode: 'pseudonymize', ForceRedactPaths: ['secret'] }
        );
        expect(cyclicForcedRes.Truncated).toBe(true);
        expect(cyclicForcedRes.TruncatedPaths).toEqual(['secret']);
    });

    it('detects numeric SSN and ABA routing leaves that lost leading zeros while keeping unrelated numeric IDs untouched (Cycle 3 F-3)', async () => {
        const engine = new PIIProtectionEngine();

        const payload = {
            ssn: 12345678, // 012-34-5678 (lost 1 leading zero)
            twoZeroSsn: 1234567, // 001-23-4567 (lost 2 leading zeros)
            patientSocialSecurityNo: 12345678n, // BigInt lost leading zero
            routingNumber: 21000021, // ABA 021000021 (lost 1 leading zero)
            abaRouting: 21000021n, // BigInt ABA lost leading zero
            ssnList: [12345678], // Array inherits field-name context
            invalidGroupSsn: 12006789, // 012-00-6789 -> invalid SSA group 00 -> stays numeric
            invalidRoutingNumber: 21000022, // 021000022 -> invalid ABA checksum -> stays numeric
            orderId: 12345678, // Negative/non-ID field -> stays numeric
            invoiceNumber: 21000021, // Negative field -> stays numeric
            recordCode: 12345678, // Unrelated field -> stays numeric
        };

        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData.ssn).toBe('[REDACTED_US_SSN]');
        expect(res.ScrubbedData.twoZeroSsn).toBe('[REDACTED_US_SSN]');
        expect(res.ScrubbedData.patientSocialSecurityNo).toBe('[REDACTED_US_SSN]');
        expect(res.ScrubbedData.routingNumber).toBe('[REDACTED_US_ABA_ROUTING]');
        expect(res.ScrubbedData.abaRouting).toBe('[REDACTED_US_ABA_ROUTING]');
        expect(res.ScrubbedData.ssnList).toEqual(['[REDACTED_US_SSN]']);

        expect(res.ScrubbedData.invalidGroupSsn).toBe(12006789);
        expect(typeof res.ScrubbedData.invalidGroupSsn).toBe('number');
        expect(res.ScrubbedData.invalidRoutingNumber).toBe(21000022);
        expect(typeof res.ScrubbedData.invalidRoutingNumber).toBe('number');
        expect(res.ScrubbedData.orderId).toBe(12345678);
        expect(typeof res.ScrubbedData.orderId).toBe('number');
        expect(res.ScrubbedData.invoiceNumber).toBe(21000021);
        expect(typeof res.ScrubbedData.invoiceNumber).toBe('number');
        expect(res.ScrubbedData.recordCode).toBe(12345678);
        expect(typeof res.ScrubbedData.recordCode).toBe('number');
        expect(res.RedactionCount).toBe(6);

        // Pseudonymization coreferences padded numeric SSN with formatted string SSN
        const corefRes = await engine.ScrubStructured(
            { ssn: 12345678, formattedSsn: '012-34-5678' },
            { Mode: 'pseudonymize' }
        );
        expect(corefRes.ScrubbedData.ssn).toBe('[[PII:US_SSN_1]]');
        expect(corefRes.ScrubbedData.formattedSsn).toBe('[[PII:US_SSN_1]]');
    });

    it('detects bare 10/11-digit phone numbers in string and numeric structured fields including numbered columns like Phone1 (Cycle 3 F-5)', async () => {
        const engine = new PIIProtectionEngine();
        expect(SplitIdentifierToContextWords('Phone1')).toEqual(['phone', 'phone1']);

        const payload = {
            phone: '7035550199',
            Phone1: 7035550199,
            mobilePhone: 17035550199,
            cellPhone2: 7035550199n,
            orderId: 7035550199,
            Order1: 7035550199,
            invoiceNumber: '17035550199',
            referenceCode: 7035550199,
        };

        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData.phone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.Phone1).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.mobilePhone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.cellPhone2).toBe('[REDACTED_PHONE_NUMBER]');

        expect(res.ScrubbedData.orderId).toBe(7035550199);
        expect(typeof res.ScrubbedData.orderId).toBe('number');
        expect(res.ScrubbedData.Order1).toBe(7035550199);
        expect(typeof res.ScrubbedData.Order1).toBe('number');
        expect(res.ScrubbedData.invoiceNumber).toBe('17035550199');
        expect(res.ScrubbedData.referenceCode).toBe(7035550199);
        expect(typeof res.ScrubbedData.referenceCode).toBe('number');
        expect(res.RedactionCount).toBe(4);
    });

    it('scrubs glued-extension and +1( phone forms in structured payloads while preserving semver/IPv4/UUID (Cycle 4 F-1)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            officePhone: '703-555-0199x12',
            parenExt: '(703) 555-0199x5',
            extWord: '703-555-0199ext5',
            e164Ext: '+17035550199x2',
            noSepCc: '+1(703)555-0199',
            noSepCcExt: '+1(703)555-0199x42',
            barePhoneExt: '7035550199x12',
            notes: 'Reach support at Phone: 703-555-0199x12 or +1(703)555-0199',
            version: 'v1.703.555.0199',
            recordId: '123e4567-e89b-12d3-a456-426614174000',
        };

        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData).toEqual({
            officePhone: '[REDACTED_PHONE_NUMBER]',
            parenExt: '[REDACTED_PHONE_NUMBER]',
            extWord: '[REDACTED_PHONE_NUMBER]',
            e164Ext: '[REDACTED_PHONE_NUMBER]',
            noSepCc: '[REDACTED_PHONE_NUMBER]',
            noSepCcExt: '[REDACTED_PHONE_NUMBER]',
            barePhoneExt: '[REDACTED_PHONE_NUMBER]',
            notes: 'Reach support at Phone: [REDACTED_PHONE_NUMBER] or [REDACTED_PHONE_NUMBER]',
            version: 'v1.703.555.0199',
            recordId: '123e4567-e89b-12d3-a456-426614174000',
        });
        expect(res.RedactionCount).toBe(9);
    });

    it('preserves numeric CRM contact/call/cell IDs and counts while redacting phone, homePhone, and cell_phone (Cycle 4 F-2)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            contactId: 7035550199,
            hs_contact_id: 9876543210,
            callId: 9876543210,
            cellCount: 2345678901,
            phoneId: 7035550199,
            phoneId1: 7035550199,
            phoneCount: 2345678901,
            cellCount2: 2345678901,
            syncMessage: 'HubSpot contact 7035550199 synced',
            phone: 7035550199,
            homePhone: 7035550199,
            cell_phone: '7035550199',
            contactNumber: 7035550199,
            fax: 7035550199,
            sms: 7035550199,
        };

        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData.contactId).toBe(7035550199);
        expect(typeof res.ScrubbedData.contactId).toBe('number');
        expect(res.ScrubbedData.hs_contact_id).toBe(9876543210);
        expect(typeof res.ScrubbedData.hs_contact_id).toBe('number');
        expect(res.ScrubbedData.callId).toBe(9876543210);
        expect(typeof res.ScrubbedData.callId).toBe('number');
        expect(res.ScrubbedData.cellCount).toBe(2345678901);
        expect(typeof res.ScrubbedData.cellCount).toBe('number');
        expect(res.ScrubbedData.phoneId).toBe(7035550199);
        expect(typeof res.ScrubbedData.phoneId).toBe('number');
        expect(res.ScrubbedData.phoneId1).toBe(7035550199);
        expect(typeof res.ScrubbedData.phoneId1).toBe('number');
        expect(res.ScrubbedData.phoneCount).toBe(2345678901);
        expect(typeof res.ScrubbedData.phoneCount).toBe('number');
        expect(res.ScrubbedData.cellCount2).toBe(2345678901);
        expect(typeof res.ScrubbedData.cellCount2).toBe('number');
        expect(res.ScrubbedData.syncMessage).toBe('HubSpot contact 7035550199 synced');

        expect(res.ScrubbedData.phone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.homePhone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.cell_phone).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.contactNumber).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.fax).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.ScrubbedData.sms).toBe('[REDACTED_PHONE_NUMBER]');
        expect(res.RedactionCount).toBe(6);
    });

    it('detects bare 9-digit EINs in string and numeric structured fields including lost leading zeros while rejecting negatives (Cycle 4 F-3)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            ein: 123456789,
            fein: '123456789',
            employerIdentificationNumber: 123456789,
            einLeadingZero: 12345678, // 01-2345678 (lost leading zero)
            feinBigInt: 123456789n,
            taxId: 123456789,
            invalidPrefixEin: 73456789, // 07-3456789 -> invalid IRS campus prefix 07 -> stays numeric
            orderId: 123456789,
            invoiceNumber: 123456789,
            referenceId: 123456789,
            einCount: 123456789,
        };

        const res = await engine.ScrubStructured(payload);
        expect(res.ScrubbedData.ein).toBe('[REDACTED_US_EIN]');
        expect(res.ScrubbedData.fein).toBe('[REDACTED_US_EIN]');
        expect(res.ScrubbedData.employerIdentificationNumber).toBe('[REDACTED_US_EIN]');
        expect(res.ScrubbedData.einLeadingZero).toBe('[REDACTED_US_EIN]');
        expect(res.ScrubbedData.feinBigInt).toBe('[REDACTED_US_EIN]');
        expect(res.ScrubbedData.taxId).toBe('[REDACTED_US_EIN]');

        expect(res.ScrubbedData.invalidPrefixEin).toBe(73456789);
        expect(typeof res.ScrubbedData.invalidPrefixEin).toBe('number');
        expect(res.ScrubbedData.orderId).toBe(123456789);
        expect(typeof res.ScrubbedData.orderId).toBe('number');
        expect(res.ScrubbedData.invoiceNumber).toBe(123456789);
        expect(typeof res.ScrubbedData.invoiceNumber).toBe('number');
        expect(res.ScrubbedData.referenceId).toBe(123456789);
        expect(typeof res.ScrubbedData.referenceId).toBe('number');
        expect(res.ScrubbedData.einCount).toBe(123456789);
        expect(typeof res.ScrubbedData.einCount).toBe('number');
        expect(res.RedactionCount).toBe(6);

        // Pseudonymization coreferences numeric bare EIN with formatted NN-NNNNNNN string EIN
        const corefRes = await engine.ScrubStructured(
            { ein: 123456789, formattedEin: '12-3456789' },
            { Mode: 'pseudonymize' }
        );
        expect(corefRes.ScrubbedData.ein).toBe('[[PII:US_EIN_1]]');
        expect(corefRes.ScrubbedData.formattedEin).toBe('[[PII:US_EIN_1]]');
    });

    it('preserves plural acronyms and emits singular stems for plural field-name context hints across string and numeric arrays (F-3)', async () => {
        const engine = new PIIProtectionEngine();

        expect(SplitIdentifierToContextWords('SSNs')).toEqual(['ssn', 'ssns']);
        expect(SplitIdentifierToContextWords('EINs')).toEqual(['ein', 'eins']);
        expect(SplitIdentifierToContextWords('NPIs')).toEqual(['npi', 'npis']);
        expect(SplitIdentifierToContextWords('PatientSSNs')).toEqual(['patient', 'ssn', 'ssns']);
        expect(SplitIdentifierToContextWords('phones')).toEqual(['phone', 'phones']);
        expect(SplitIdentifierToContextWords('Phones1')).toEqual(['phone', 'phones', 'phones1']);
        expect(SplitIdentifierToContextWords('faxes')).toEqual(['fax', 'faxes']);
        expect(SplitIdentifierToContextWords('addresses')).toEqual(['address', 'addresses']);
        expect(SplitIdentifierToContextWords('SSNStatus')).toEqual(['ssn', 'status']);
        expect(SplitIdentifierToContextWords('EINUser')).toEqual(['ein', 'user']);

        // Exact F-3 string-array and numeric-array cases
        const ssnsStr = await engine.ScrubStructured({ ssns: ['123456789'] });
        expect(ssnsStr.ScrubbedData.ssns).toEqual(['[REDACTED_US_SSN]']);

        const patientSsnsStr = await engine.ScrubStructured({ PatientSSNs: ['123456789'] });
        expect(patientSsnsStr.ScrubbedData.PatientSSNs).toEqual(['[REDACTED_US_SSN]']);

        const einsNum = await engine.ScrubStructured({ EINs: [123456789] });
        expect(einsNum.ScrubbedData.EINs).toEqual(['[REDACTED_US_EIN]']);

        const phonesStr = await engine.ScrubStructured({ phones: ['7035550199'] });
        expect(phonesStr.ScrubbedData.phones).toEqual(['[REDACTED_PHONE_NUMBER]']);

        // Combined string-array and numeric-array coverage including leading-zero numeric padding and NPIs
        const combined = await engine.ScrubStructured({
            ssns: [123456789, 12345678],
            PatientSSNs: [123456789],
            EINs: ['123456789', 12345678],
            NPIs: ['1234567893', 1234567893],
            phones: [7035550199, 17035550199],
            phoneIds: [7035550199],
            contactIds: [7035550199],
            callIds: [9876543210],
            einCounts: [123456789],
            phoneCounts: [7035550199],
            orders: ['123456789', 123456789],
        });

        expect(combined.ScrubbedData.ssns).toEqual(['[REDACTED_US_SSN]', '[REDACTED_US_SSN]']);
        expect(combined.ScrubbedData.PatientSSNs).toEqual(['[REDACTED_US_SSN]']);
        expect(combined.ScrubbedData.EINs).toEqual(['[REDACTED_US_EIN]', '[REDACTED_US_EIN]']);
        expect(combined.ScrubbedData.NPIs).toEqual(['[REDACTED_US_NPI]', '[REDACTED_US_NPI]']);
        expect(combined.ScrubbedData.phones).toEqual(['[REDACTED_PHONE_NUMBER]', '[REDACTED_PHONE_NUMBER]']);

        // Pluralized CRM foreign-key IDs, counts, and negative-context arrays remain untouched
        expect(combined.ScrubbedData.phoneIds).toEqual([7035550199]);
        expect(combined.ScrubbedData.contactIds).toEqual([7035550199]);
        expect(combined.ScrubbedData.callIds).toEqual([9876543210]);
        expect(combined.ScrubbedData.einCounts).toEqual([123456789]);
        expect(combined.ScrubbedData.phoneCounts).toEqual([7035550199]);
        expect(combined.ScrubbedData.orders).toEqual(['123456789', 123456789]);
        expect(combined.RedactionCount).toBe(9);
    });

    it('redacts PII and credentials inside serialized JSON string leaves without breaking JSON.parse (Repair F-1)', async () => {
        const engine = new PIIProtectionEngine();
        const payload = {
            toolArgs: JSON.stringify({
                msg: 'Card\n4111111111111111\nkey\nAKIAIOSFODNN7EXAMPLE\nemail\njane@example.com\nssn\n123-45-6789\nphone\n703-555-0199',
            }),
        };

        const scrubbed = await engine.ScrubStructured(payload);
        expect(scrubbed.RedactionCount).toBe(5);
        expect(scrubbed.ScrubbedData.toolArgs).not.toContain('4111111111111111');
        expect(scrubbed.ScrubbedData.toolArgs).not.toContain('AKIAIOSFODNN7EXAMPLE');
        expect(scrubbed.ScrubbedData.toolArgs).not.toContain('jane@example.com');
        expect(scrubbed.ScrubbedData.toolArgs).not.toContain('123-45-6789');
        expect(scrubbed.ScrubbedData.toolArgs).not.toContain('703-555-0199');

        const parsed = JSON.parse(scrubbed.ScrubbedData.toolArgs) as { msg: string };
        expect(parsed.msg).toBe(
            'Card\n[REDACTED_CREDIT_CARD]\nkey\n[REDACTED_API_KEY]\nemail\n[REDACTED_EMAIL_ADDRESS]\nssn\n[REDACTED_US_SSN]\nphone\n[REDACTED_PHONE_NUMBER]'
        );

        // Reversible pseudonymization round-trip preserves valid JSON and exact original string leaf
        const pseudo = await engine.ScrubStructured(payload, { Mode: 'pseudonymize' });
        expect(() => JSON.parse(pseudo.ScrubbedData.toolArgs)).not.toThrow();
        expect(engine.Rehydrate(pseudo.ScrubbedData.toolArgs, pseudo.Vault!).Text).toBe(payload.toolArgs);
    });

    it('redacts trailing short-label PII inside 1- and 2-level serialized JSON string leaves', async () => {
        const engine = new PIIProtectionEngine();

        const singleNote = await engine.ScrubStructured({
            body: JSON.stringify({ note: 'D1234567 DL\nissued CA' }),
        });
        expect(singleNote.RedactionCount).toBe(1);
        expect(JSON.parse(singleNote.ScrubbedData.body)).toEqual({
            note: '[REDACTED_US_DRIVER_LICENSE] DL\nissued CA',
        });

        const level1Payload = {
            dlNext: JSON.stringify({ note: 'D1234567 DL\nnext' }),
            dlComma: JSON.stringify({ note: 'D1234567,DL\n' }),
            einW9: JSON.stringify({ note: '12-3456789 W9\n' }),
        };
        const level1Res = await engine.ScrubStructured(level1Payload);
        expect(level1Res.RedactionCount).toBe(3);
        expect(JSON.parse(level1Res.ScrubbedData.dlNext)).toEqual({ note: '[REDACTED_US_DRIVER_LICENSE] DL\nnext' });
        expect(JSON.parse(level1Res.ScrubbedData.dlComma)).toEqual({ note: '[REDACTED_US_DRIVER_LICENSE],DL\n' });
        expect(JSON.parse(level1Res.ScrubbedData.einW9)).toEqual({ note: '[REDACTED_US_EIN] W9\n' });

        const level2Payload = {
            dlNext: JSON.stringify({ nested: level1Payload.dlNext }),
            dlComma: JSON.stringify({ nested: level1Payload.dlComma }),
            einW9: JSON.stringify({ nested: level1Payload.einW9 }),
        };
        const level2Res = await engine.ScrubStructured(level2Payload);
        expect(level2Res.RedactionCount).toBe(3);
        expect(JSON.parse((JSON.parse(level2Res.ScrubbedData.dlNext) as { nested: string }).nested)).toEqual({
            note: '[REDACTED_US_DRIVER_LICENSE] DL\nnext',
        });
        expect(JSON.parse((JSON.parse(level2Res.ScrubbedData.dlComma) as { nested: string }).nested)).toEqual({
            note: '[REDACTED_US_DRIVER_LICENSE],DL\n',
        });
        expect(JSON.parse((JSON.parse(level2Res.ScrubbedData.einW9) as { nested: string }).nested)).toEqual({
            note: '[REDACTED_US_EIN] W9\n',
        });
    });

    it('scrubs PII-bearing object keys with collision-safe names, reversible vault tokens, scrubbed TouchedPaths, and original-path Allow/Force matching (Cycle 2 F-1)', async () => {
        const engine = new PIIProtectionEngine();

        // 1. Multiple PII keys colliding under irreversible redact mode get collision-safe names
        const contactsPayload = {
            contacts: {
                'alice@example.com': 'VIP',
                'bob@example.org': 'Lead',
            },
        };
        const contactsRes = await engine.ScrubStructured(contactsPayload, { Mode: 'redact' });
        expect(contactsRes.RedactionCount).toBe(2);
        expect(contactsRes.EntityCounts.EMAIL_ADDRESS).toBe(2);
        expect(contactsRes.ScrubbedData).toEqual({
            contacts: {
                '[REDACTED_EMAIL_ADDRESS]': 'VIP',
                '[REDACTED_EMAIL_ADDRESS]_2': 'Lead',
            },
        });
        expect(contactsRes.TouchedPaths).toEqual([
            'contacts.[REDACTED_EMAIL_ADDRESS]',
            'contacts.[REDACTED_EMAIL_ADDRESS]_2',
        ]);
        expect(JSON.stringify(contactsRes.ScrubbedData)).not.toContain('alice@example.com');
        expect(JSON.stringify(contactsRes.ScrubbedData)).not.toContain('bob@example.org');
        expect(JSON.stringify(contactsRes.TouchedPaths)).not.toContain('alice@example.com');
        expect(JSON.stringify(contactsRes.TouchedPaths)).not.toContain('bob@example.org');

        // 2. Collision with an already-existing literal placeholder sibling key preserves both entries
        const literalCollision = await engine.ScrubStructured(
            {
                'alice@example.com': 'VIP',
                '[REDACTED_EMAIL_ADDRESS]': 'existing',
            },
            { Mode: 'redact' }
        );
        expect(literalCollision.ScrubbedData).toEqual({
            '[REDACTED_EMAIL_ADDRESS]_2': 'VIP',
            '[REDACTED_EMAIL_ADDRESS]': 'existing',
        });
        expect(literalCollision.RedactionCount).toBe(1);

        // 3. PII key containing nested PII value builds TouchedPaths purely from scrubbed keys
        const nestedRes = await engine.ScrubStructured(
            { 'alice@example.com': { ssn: '536-90-4399' } },
            { Mode: 'redact' }
        );
        expect(nestedRes.RedactionCount).toBe(2);
        expect(nestedRes.EntityCounts).toEqual({ EMAIL_ADDRESS: 1, US_SSN: 1 });
        expect(nestedRes.ScrubbedData).toEqual({
            '[REDACTED_EMAIL_ADDRESS]': { ssn: '[REDACTED_US_SSN]' },
        });
        expect(nestedRes.TouchedPaths).toEqual([
            '[REDACTED_EMAIL_ADDRESS]',
            '[REDACTED_EMAIL_ADDRESS].ssn',
        ]);
        expect(JSON.stringify(nestedRes.TouchedPaths)).not.toContain('alice@example.com');
        expect(JSON.stringify(nestedRes.TouchedPaths)).not.toContain('536-90-4399');

        // 4. Reversible pseudonymize mode vaults keys, coreferences with values, and reserves existing token keys
        const pseudoRes = await engine.ScrubStructured(
            {
                '[[PII:EMAIL_ADDRESS_1]]': 'already-token',
                'alice@example.com': { primaryEmail: 'alice@example.com', ssn: '536-90-4399' },
                'bob@example.org': 'Lead',
            },
            { Mode: 'pseudonymize' }
        );
        expect(pseudoRes.Vault).toBeDefined();
        expect(pseudoRes.RedactionCount).toBe(4);
        const scrubbedKeys = Object.keys(pseudoRes.ScrubbedData as Record<string, unknown>);
        expect(scrubbedKeys).toEqual([
            '[[PII:EMAIL_ADDRESS_1]]',
            '[[PII:EMAIL_ADDRESS_2]]',
            '[[PII:EMAIL_ADDRESS_3]]',
        ]);
        const aliceEntry = (pseudoRes.ScrubbedData as Record<string, Record<string, string>>)['[[PII:EMAIL_ADDRESS_2]]'];
        expect(aliceEntry.primaryEmail).toBe('[[PII:EMAIL_ADDRESS_2]]');
        expect(aliceEntry.ssn).toBe('[[PII:US_SSN_1]]');
        expect(engine.Rehydrate('[[PII:EMAIL_ADDRESS_2]]', pseudoRes.Vault!).Text).toBe('alice@example.com');
        expect(engine.Rehydrate('[[PII:EMAIL_ADDRESS_3]]', pseudoRes.Vault!).Text).toBe('bob@example.org');
        expect(JSON.stringify(pseudoRes.TouchedPaths)).not.toContain('alice@example.com');
        expect(JSON.stringify(pseudoRes.TouchedPaths)).not.toContain('bob@example.org');

        // 5. AllowPaths and ForceRedactPaths still match on ORIGINAL paths while reporting scrubbed paths
        const pathMatchRes = await engine.ScrubStructured(
            {
                'alice@example.com': {
                    keep: 'bob@example.org',
                    secret: 'raw-note',
                },
                allowedMap: {
                    'keep@example.org': 'allowed-val',
                },
            },
            {
                AllowPaths: ['alice@example.com.keep', 'allowedMap.*'],
                ForceRedactPaths: ['alice@example.com.secret'],
            }
        );
        expect(pathMatchRes.ScrubbedData).toEqual({
            '[REDACTED_EMAIL_ADDRESS]': {
                keep: 'bob@example.org',
                secret: '[REDACTED_CUSTOM:FORCED_REDACTION]',
            },
            allowedMap: {
                'keep@example.org': 'allowed-val',
            },
        });
        expect(pathMatchRes.TouchedPaths).toEqual([
            '[REDACTED_EMAIL_ADDRESS]',
            '[REDACTED_EMAIL_ADDRESS].secret',
        ]);

        // 6. UUID object keys remain untouched when SkipUUIDValues is true
        const uuidKey = '550e8400-e29b-41d4-a716-446655440000';
        const uuidRes = await engine.ScrubStructured({ [uuidKey]: 'ok' }, { SkipUUIDValues: true });
        expect(uuidRes.ScrubbedData).toEqual({ [uuidKey]: 'ok' });
        expect(uuidRes.RedactionCount).toBe(0);

        // 7. Stage-2 NER keys (person names) are scrubbed in the same batched pass
        const stage2Model: IPIIDecisionModel = {
            Name: 'KeyNerMock',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: async (req) =>
                req.Texts.map((t) =>
                    AnchorVerbatimSpans(t, [{ EntityType: 'PERSON', Value: 'Jane Doe', Score: 0.94 }])
                ),
        };
        const nerEngine = new PIIProtectionEngine({ Stage2Model: stage2Model });
        const nerRes = await nerEngine.ScrubStructured(
            { contacts: { 'Jane Doe': 'VIP' } },
            { Profile: 'EnterpriseNER', Mode: 'redact' }
        );
        expect(nerRes.ScrubbedData).toEqual({ contacts: { '[REDACTED_PERSON]': 'VIP' } });
        expect(nerRes.TouchedPaths).toEqual(['contacts.[REDACTED_PERSON]']);
        expect(nerRes.RedactionCount).toBe(1);
    });

    it('supports two-pass PrepareStructuredScrub + ApplyPreparedStructuredScrub with rootFieldName context for primitives, numeric IDs, arrays, and nested objects', async () => {
        const engine = new PIIProtectionEngine();
        const registry = PIIRedactionOperatorRegistry.CreateDefault();

        const planSsnStr = PrepareStructuredScrub('123456789', { ContextWords: ['custom'] }, 'SSN');
        const planPhone = PrepareStructuredScrub('4155552671', {}, 'MemberPhone');
        const planTaxId = PrepareStructuredScrub('12-3456789', {}, 'TaxID');
        const planNumSsn = PrepareStructuredScrub(1234567, {}, 'SSN');
        const planBigIntSsn = PrepareStructuredScrub(123456789n, {}, 'SSN');
        const planArrSsn = PrepareStructuredScrub(['123456789', 1234567], {}, 'SSN');
        const planMeta = PrepareStructuredScrub(
            { e: 'bob@acme.com', SSN: 123456789, 'jane@acme.com': 'val' },
            {},
            'Meta'
        );

        expect(planSsnStr.BatchOptions[0].FieldHint).toBe('SSN');
        expect(planSsnStr.BatchOptions[0].ContextWords).toEqual(['custom', 'ssn']);
        expect(planPhone.BatchOptions[0].FieldHint).toBe('MemberPhone');
        expect(planPhone.BatchOptions[0].ContextWords).toEqual(['member', 'phone']);
        expect(planTaxId.BatchOptions[0].FieldHint).toBe('TaxID');
        expect(planTaxId.BatchOptions[0].ContextWords).toEqual(['tax', 'id']);
        expect(planNumSsn.BatchTexts).toEqual(['001234567']);
        expect(planBigIntSsn.BatchTexts).toEqual(['123456789']);
        expect(planArrSsn.BatchTexts).toEqual(['123456789', '001234567']);

        const plans = [planSsnStr, planPhone, planTaxId, planNumSsn, planBigIntSsn, planArrSsn, planMeta];
        const allTexts = plans.flatMap((p) => p.BatchTexts);
        const allOpts = plans.flatMap((p) => p.BatchOptions);
        const batchResults = await engine.DetectBatch(allTexts, allOpts);

        let offset = 0;
        const sliceFor = <T>(p: { BatchTexts: readonly string[] } & T) => {
            const slice = batchResults.slice(offset, offset + p.BatchTexts.length);
            offset += p.BatchTexts.length;
            return slice;
        };

        expect(ApplyPreparedStructuredScrub(planSsnStr, sliceFor(planSsnStr), registry, { Mode: 'redact' }).ScrubbedData).toBe('[REDACTED_US_SSN]');
        expect(ApplyPreparedStructuredScrub(planPhone, sliceFor(planPhone), registry, { Mode: 'redact' }).ScrubbedData).toBe('[REDACTED_PHONE_NUMBER]');
        expect(ApplyPreparedStructuredScrub(planTaxId, sliceFor(planTaxId), registry, { Mode: 'redact' }).ScrubbedData).toBe('[REDACTED_US_EIN]');
        expect(ApplyPreparedStructuredScrub(planNumSsn, sliceFor(planNumSsn), registry, { Mode: 'redact' }).ScrubbedData).toBe('[REDACTED_US_SSN]');
        expect(ApplyPreparedStructuredScrub(planBigIntSsn, sliceFor(planBigIntSsn), registry, { Mode: 'redact' }).ScrubbedData).toBe('[REDACTED_US_SSN]');
        expect(ApplyPreparedStructuredScrub(planArrSsn, sliceFor(planArrSsn), registry, { Mode: 'redact' }).ScrubbedData).toEqual([
            '[REDACTED_US_SSN]',
            '[REDACTED_US_SSN]',
        ]);
        expect(ApplyPreparedStructuredScrub(planMeta, sliceFor(planMeta), registry, { Mode: 'redact' }).ScrubbedData).toEqual({
            e: '[REDACTED_EMAIL_ADDRESS]',
            SSN: '[REDACTED_US_SSN]',
            '[REDACTED_EMAIL_ADDRESS]': 'val',
        });
    });
});
