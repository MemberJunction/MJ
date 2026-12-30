import { describe, it, expect } from 'vitest';
import {
    RubricVersionDiff,
    Sha256Hex,
    SnapshotFromRows,
    type RubricVersionSnapshot,
} from '../index.js';

function baseSnapshot(withExamples: boolean): RubricVersionSnapshot {
    return SnapshotFromRows({
        version: {
            ID: '11111111-1111-1111-1111-111111111111',
            MajorVersion: 1,
            MinorVersion: 0,
            PatchVersion: 0,
            NotApplicablePolicy: 'ExcludeAndRedistribute',
            ScoreDisplayMin: 1,
            ScoreDisplayMax: 5,
        },
        rubricId: '22222222-2222-2222-2222-222222222222',
        criteria: [
            {
                ID: '33333333-3333-3333-3333-333333333333',
                Key: 'problem-strength',
                Name: 'Problem Strength',
                NodeType: 'Criterion',
                ScaleID: '44444444-4444-4444-4444-444444444444',
                Weight: 1,
                Sequence: 1,
            },
        ],
        anchors: [],
        examples: withExamples
            ? [
                {
                    ID: 'ex-2',
                    RubricCriterionID: '33333333-3333-3333-3333-333333333333',
                    ScaleLevelID: '55555555-5555-5555-5555-555555555552',
                    NumericValue: null,
                    SampleAnswer: 'Long generic statement about digital transformation across departments with zero numbers.',
                    Rationale: 'High word count with zero specific evidence.',
                    Sequence: 2,
                },
                {
                    ID: 'ex-1',
                    RubricCriterionID: '33333333-3333-3333-3333-333333333333',
                    ScaleLevelID: '55555555-5555-5555-5555-555555555555',
                    NumericValue: null,
                    SampleAnswer: 'Renewal questions split across 4 Outlook aliases; 11% miss our 24h SLA.',
                    Rationale: 'Concrete channels and quantified member impact despite brevity.',
                    Sequence: 1,
                },
            ]
            : [],
        bands: [],
        scales: [
            {
                ID: '44444444-4444-4444-4444-444444444444',
                ScaleType: 'Levels',
                HigherIsBetter: true,
            },
        ],
        levels: [
            { ID: '55555555-5555-5555-5555-555555555552', ScaleID: '44444444-4444-4444-4444-444444444444', Label: '2 - Weak', Value: 2, NormalizedValue: 0.25, Sequence: 2 },
            { ID: '55555555-5555-5555-5555-555555555555', ScaleID: '44444444-4444-4444-4444-444444444444', Label: '5 - Strong', Value: 5, NormalizedValue: 1, Sequence: 5 },
        ],
    });
}

describe('Rubric Criterion Graded Examples (Base)', () => {
    it('loads and sorts graded examples by Sequence and preserves historical ContentHash when empty', async () => {
        const emptyA = baseSnapshot(false);
        const emptyB: RubricVersionSnapshot = {
            ...emptyA,
            nodes: emptyA.nodes.map(n => ({ ...n, examples: undefined })),
        };
        expect(emptyA.nodes[0].examples).toBeUndefined();
        expect(await Sha256Hex(RubricVersionDiff.ContentCanonical(emptyA))).toBe(
            await Sha256Hex(RubricVersionDiff.ContentCanonical(emptyB)),
        );

        const populated = baseSnapshot(true);
        expect(populated.nodes[0].examples?.map(e => e.sequence)).toEqual([1, 2]);
        expect(populated.nodes[0].examples?.[0].sampleAnswer).toContain('4 Outlook aliases');
    });

    it('classifies example-only edits as Patch while keeping ScoringHash unchanged', async () => {
        const base = baseSnapshot(false);
        const draft = baseSnapshot(true);
        const diff = RubricVersionDiff.Diff(base, draft);
        expect(diff.computedBump).toBe('Patch');
        expect(diff.appliedBump).toBe('Patch');
        expect(diff.nextVersion).toEqual({ major: 1, minor: 0, patch: 1 });
        expect(diff.changes.some(c => c.property === 'Examples' && c.bump === 'Patch')).toBe(true);

        // ScoringHash is identical (scores stay comparable across Patch bumps)
        expect(await Sha256Hex(RubricVersionDiff.ScoringCanonical(base))).toBe(
            await Sha256Hex(RubricVersionDiff.ScoringCanonical(draft)),
        );
        // ContentHash changes to reflect new graded examples
        expect(await Sha256Hex(RubricVersionDiff.ContentCanonical(base))).not.toBe(
            await Sha256Hex(RubricVersionDiff.ContentCanonical(draft)),
        );
    });
});
