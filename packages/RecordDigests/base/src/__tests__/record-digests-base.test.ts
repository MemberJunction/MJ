import { describe, it, expect, beforeEach } from 'vitest';
import {
    CanonicalJSONStringify,
    ComputeCanonicalSourceHash,
    ComputeRecipeHash,
    ComputeEvidenceFingerprint,
    ComputeLastDayOfMonth,
    ComputeLineDiff,
    ComputeProfileHash,
    ComputeSpreadDistribution,
    ComputeSpreadSlot,
    RecordDigestSourceProviderRegistry,
    RenderCitedDigestMarkdown,
    ResolveSchedulePeriodInfo,
    SanitizeUntrustedEvidenceText,
    ValidateAndFilterClaims,
} from '../index.js';
import type { IRecordDigestSourceProvider, RecordDigestEvidenceItem } from '../types.js';

function makeEvidence(overrides: Partial<RecordDigestEvidenceItem> = {}): RecordDigestEvidenceItem {
    return {
        EvidenceID: 'ev-1',
        SourceKey: 'sales.open-deals',
        SourceKind: 'ForeignKey',
        OwnerApp: 'bizapps-sales',
        EvidenceLocator: 'Deal#2041',
        Title: 'Active Discovery Deal',
        ExcerptText: 'Estimated modernization budget $85k-$120k.',
        SourceDateISO: '2026-12-27T00:00:00Z',
        ObservedAtISO: '2026-12-29T08:14:00Z',
        TrustTier: 'High',
        IdentityStatus: 'Internal',
        ConfidenceScore: 0.96,
        AccessRuleLabel: 'Authorized Direct Read',
        ContentFingerprint: ComputeEvidenceFingerprint('Deal#2041', 'Estimated modernization budget $85k-$120k.'),
        ...overrides,
    };
}

describe('@memberjunction/record-digests-base', () => {
    beforeEach(() => {
        for (const p of RecordDigestSourceProviderRegistry.Instance.List()) {
            RecordDigestSourceProviderRegistry.Instance.Unregister(p.ProviderKey);
        }
    });

    it('sanitizes untrusted HTML/script payloads cleanly', () => {
        const clean = SanitizeUntrustedEvidenceText(
            '<script>alert(1)</script><p>Claire Dubois chaired <b>ICF Digital Taskforce</b>.</p><iframe src="evil"></iframe>',
        );
        expect(clean).toBe('Claire Dubois chaired ICF Digital Taskforce .');
        expect(clean).not.toContain('<script>');
        expect(clean).not.toContain('iframe');
    });

    it('rejects claims without valid evidence or referencing held/unconfirmed namesakes', () => {
        const approved = makeEvidence({ EvidenceID: 'ev-ok', IdentityStatus: 'Confirmed' });
        const held = makeEvidence({ EvidenceID: 'ev-held', IdentityStatus: 'Held', ConfidenceScore: 0.41 });
        const result = ValidateAndFilterClaims(
            {
                Title: 'Claire Dubois',
                Summary: 'CEO summary',
                Sections: [
                    {
                        Heading: 'Priorities',
                        Claims: [
                            { Text: 'Leads modernization initiative.', EvidenceIDs: ['ev-ok'] },
                            { Text: 'Invented unbacked claim.', EvidenceIDs: [] },
                            { Text: 'References non-existent evidence.', EvidenceIDs: ['ev-missing'] },
                            { Text: 'Uses held namesake evidence.', EvidenceIDs: ['ev-held'] },
                        ],
                    },
                ],
            },
            [approved, held],
        );

        expect(result.ValidSections).toHaveLength(1);
        expect(result.ValidSections[0].Claims).toHaveLength(1);
        expect(result.Citations).toHaveLength(1);
        expect(result.RejectedClaims).toHaveLength(3);

        const md = RenderCitedDigestMarkdown({
            Title: 'Prospect Briefing — Claire Dubois',
            Summary: 'Grounded summary.',
            AsOfAtISO: '2026-12-29T08:15:00Z',
            Validation: result,
            HeldCandidateCount: 1,
            SourceCount: 1,
            RecordsExamined: 5,
        });
        expect(md).toContain('[1]');
        expect(md).toContain('Identity Disambiguation Hold');
    });

    it('detects related-record changes in SourceHash even when root record is unchanged', () => {
        const root = { ID: 'p-1', Name: 'Claire Dubois' };
        const h1 = ComputeCanonicalSourceHash({
            RootRecordFields: root,
            Evidence: [makeEvidence()],
            RecipeHash: 'r1',
            PolicyHash: 'p1',
        });
        const h2 = ComputeCanonicalSourceHash({
            RootRecordFields: root,
            Evidence: [
                makeEvidence({
                    ExcerptText: 'Deal advanced to Proposal stage.',
                    ContentFingerprint: ComputeEvidenceFingerprint('Deal#2041', 'Deal advanced to Proposal stage.'),
                }),
            ],
            RecipeHash: 'r1',
            PolicyHash: 'p1',
        });
        expect(h1).not.toBe(h2);
    });

    it('separates ProfileHash across distinct audience/exclusion policies', () => {
        const p1 = ComputeProfileHash({ Purpose: 'Sales', ReaderRoleID: 'role-a' });
        const p2 = ComputeProfileHash({
            Purpose: 'Sales',
            ReaderRoleID: 'role-a',
            ExcludedSourceKeys: ['forms.direct-answers'],
        });
        expect(p1).not.toBe(p2);
    });

    it('computes list-edit-stable evenly-spread slots across 5,000 records and handles leap years', () => {
        expect(ComputeLastDayOfMonth(2024, 2)).toBe(29);
        expect(ComputeLastDayOfMonth(2026, 2)).toBe(28);
        expect(ComputeLastDayOfMonth(2026, 11)).toBe(30);
        expect(ComputeLastDayOfMonth(2026, 12)).toBe(31);

        const slotA = ComputeSpreadSlot('seed-icf', 'ent-people', 'person-42', 30);
        expect(slotA).toBeGreaterThanOrEqual(0);
        expect(slotA).toBeLessThan(30);
        expect(ComputeSpreadSlot('seed-icf', 'ent-people', 'person-42', 30)).toBe(slotA);

        const ids = Array.from({ length: 5000 }, (_, i) => `person-${i}`);
        const dist = ComputeSpreadDistribution('seed-icf', 'ent-people', ids, 30);
        expect(dist.reduce((a, b) => a + b, 0)).toBe(5000);
        expect(Math.min(...dist)).toBeGreaterThan(110);
        expect(Math.max(...dist)).toBeLessThan(230);

        const lastDay = ResolveSchedulePeriodInfo('LastDay', new Date('2026-02-28T12:00:00Z'), 'UTC');
        expect(lastDay.IsLastDayOfMonth).toBe(true);
        expect(lastDay.OccurrenceKey).toBe('LastDay:2026-02');
    });

    it('registers and resolves source providers cleanly without cross-package coupling', () => {
        const provider: IRecordDigestSourceProvider = {
            ProviderKey: 'forms.direct-answers',
            ProviderVersion: '1.0.0',
            SupportedKinds: ['Plugin'],
            ValidateConfiguration: () => ({ Valid: true, Errors: [] }),
            Collect: async () => ({ Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 }),
        };
        RecordDigestSourceProviderRegistry.Instance.Register(provider);
        expect(RecordDigestSourceProviderRegistry.Instance.Has('FORMS.DIRECT-ANSWERS')).toBe(true);
        expect(RecordDigestSourceProviderRegistry.Instance.Get('forms.direct-answers')?.ProviderVersion).toBe('1.0.0');
    });

    it('computes accurate line diffs between two digest versions', () => {
        const diff = ComputeLineDiff('Line A\nOld Priority\nLine C', 'Line A\nNew Priority\nLine C');
        expect(diff.AddedCount).toBe(1);
        expect(diff.RemovedCount).toBe(1);
        expect(diff.Lines.some((l) => l.Kind === 'removed' && l.Text === 'Old Priority')).toBe(true);
        expect(diff.Lines.some((l) => l.Kind === 'added' && l.Text === 'New Priority')).toBe(true);
    });

    it('projects only recipe fields in ComputeRecipeHash and handles Dates and circular references safely', () => {
        const circular: Record<string, unknown> = {
            SourceKey: 'icf.feed',
            OwnerApp: 'ICF',
            Kind: 'Plugin',
            Sequence: 1,
        };
        circular['self'] = circular;
        const h1 = ComputeRecipeHash({
            TypeKey: 'icf-exec',
            Revision: 1,
            Purpose: 'Executive brief',
            TargetWords: 400,
            Sources: [circular as never],
        });
        const h2 = ComputeRecipeHash({
            TypeKey: 'icf-exec',
            Revision: 1,
            Purpose: 'Executive brief',
            TargetWords: 400,
            Sources: [{ SourceKey: 'icf.feed', OwnerApp: 'ICF', Kind: 'Plugin', Sequence: 1 }],
        });
        expect(h1).toBe(h2);
        expect(CanonicalJSONStringify({ when: new Date('2026-04-01T00:00:00.000Z') })).toBe('{"when":"2026-04-01T00:00:00.000Z"}');
    });
});
