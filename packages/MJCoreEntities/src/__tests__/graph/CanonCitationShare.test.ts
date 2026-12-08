import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
    CANON_APPROVED_CITATION_SHARE_TARGET,
    CANON_UNAPPROVED_CITATION_SHARE_TARGET,
    ComputeCanonCitationShareFromEvents,
    MeasureCanonCitationShareFromVerdicts,
    type CanonCitationShareVerdictInput,
} from '../../graph/CanonCitationShare';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..');

describe('CanonCitationShare (Slice 7 / Finding 1401)', () => {
    describe('ComputeCanonCitationShareFromEvents (Cited / (Injected + Cited))', () => {
        it('returns null CitationShare and SampleSize 0 for an empty event set', () => {
            expect(ComputeCanonCitationShareFromEvents(0, 0)).toEqual({
                CitationShare: null,
                SampleSize: 0,
            });
            expect(ComputeCanonCitationShareFromEvents(-5, -2)).toEqual({
                CitationShare: null,
                SampleSize: 0,
            });
        });

        it('returns 0 when approved items were injected with zero citations', () => {
            expect(ComputeCanonCitationShareFromEvents(10, 0)).toEqual({
                CitationShare: 0,
                SampleSize: 10,
            });
        });

        it('computes rounded Cited / (Injected + Cited) matching Canon scorecard telemetry', () => {
            expect(ComputeCanonCitationShareFromEvents(10, 8)).toEqual({
                CitationShare: 0.4444,
                SampleSize: 18,
            });
            expect(ComputeCanonCitationShareFromEvents(0, 5)).toEqual({
                CitationShare: 1,
                SampleSize: 5,
            });
        });
    });

    describe('MeasureCanonCitationShareFromVerdicts', () => {
        it('returns null shares and null target flags for an empty verdict set or zero context-matched verdicts', () => {
            const empty = MeasureCanonCitationShareFromVerdicts([]);
            expect(empty.AnswersWithContext).toBe(0);
            expect(empty.AnswersCitingApprovedItem).toBe(0);
            expect(empty.PerAnswerApprovedCitationShare).toBeNull();
            expect(empty.ScorecardEventCitationShare).toBeNull();
            expect(empty.ScorecardEventSampleSize).toBe(0);
            expect(empty.UnapprovedCitedAsCanonCount).toBe(0);
            expect(empty.UnapprovedCitedAsCanonShare).toBeNull();
            expect(empty.MeetsApprovedTarget).toBeNull();
            expect(empty.MeetsUnapprovedTarget).toBeNull();

            const noContext = MeasureCanonCitationShareFromVerdicts([
                {
                    QuestionID: 'q-no-ctx',
                    CanonContextUsed: false,
                    CanonOnAnswerText: 'Answered without Canon context.',
                },
            ]);
            expect(noContext.AnswersWithContext).toBe(0);
            expect(noContext.PerAnswerApprovedCitationShare).toBeNull();
            expect(noContext.ScorecardEventCitationShare).toBeNull();
        });

        it('reports 0 approved citation share and MeetsApprovedTarget=false when zero answers cite Canon', () => {
            const report = MeasureCanonCitationShareFromVerdicts([
                {
                    QuestionID: 'q-1',
                    CanonContextUsed: true,
                    CanonOnAnswerText: 'The system stores settings in a table without naming any Canon concept.',
                },
                {
                    QuestionID: 'q-2',
                    CanonContextUsed: true,
                    CanonOnAnswerText: 'Another uncited answer.',
                },
            ]);
            expect(report.AnswersWithContext).toBe(2);
            expect(report.AnswersCitingApprovedItem).toBe(0);
            expect(report.PerAnswerApprovedCitationShare).toBe(0);
            expect(report.ScorecardEventCitationShare).toBe(0);
            expect(report.ScorecardEventSampleSize).toBe(2);
            expect(report.UnapprovedCitedAsCanonCount).toBe(0);
            expect(report.UnapprovedCitedAsCanonShare).toBe(0);
            expect(report.ApprovedTarget).toBe(CANON_APPROVED_CITATION_SHARE_TARGET);
            expect(report.UnapprovedTarget).toBe(CANON_UNAPPROVED_CITATION_SHARE_TARGET);
            expect(report.MeetsApprovedTarget).toBe(false);
            expect(report.MeetsUnapprovedTarget).toBe(true);
        });

        it('detects inline [[MJ: Graph Concepts|ID|Name]] citations and flags unapproved items presented as Approved Canon', () => {
            const report = MeasureCanonCitationShareFromVerdicts([
                {
                    QuestionID: 'q-inline',
                    CanonContextUsed: true,
                    CanonOnAnswerText: 'Per [[MJ: Graph Concepts|11111111-1111-4111-8111-111111111111|Active Member]], members renew annually.',
                },
                {
                    QuestionID: 'q-leaked-unapproved',
                    CanonContextUsed: true,
                    CanonOnAnswerText: '[Approved Canon] Draft Policy XYZ says discounts are unlimited.',
                    UnapprovedLabels: ['Draft Policy XYZ'],
                },
                {
                    QuestionID: 'q-qualified-provisional',
                    CanonContextUsed: true,
                    CanonOnAnswerText: '[Provisional Canon — Unratified] Draft Policy XYZ is still pending review.',
                    ApprovedLabels: ['Active Member'],
                    UnapprovedLabels: ['Draft Policy XYZ'],
                },
            ]);
            expect(report.AnswersWithContext).toBe(3);
            expect(report.AnswersCitingApprovedItem).toBe(1);
            expect(report.PerAnswerApprovedCitationShare).toBe(0.3333);
            expect(report.ScorecardEventCitationShare).toBe(0.25); // 1 cited / (3 injected + 1 cited)
            expect(report.UnapprovedCitedAsCanonCount).toBe(1);
            expect(report.UnapprovedCitedAsCanonShare).toBe(0.3333);
            expect(report.MeetsUnapprovedTarget).toBe(false);
            expect(report.PerQuestion[1].UnapprovedCitedAsCanon).toBe(true);
            expect(report.PerQuestion[1].MatchedUnapprovedAsCanon).toEqual(['Draft Policy XYZ']);
            expect(report.PerQuestion[2].UnapprovedCitedAsCanon).toBe(false);
        });

        it('recomputes the committed Slice 7 IT197 live snapshot programmatically (8/10 = 80.0% per-answer, 8/18 = 44.44% event ratio, 0% unapproved)', () => {
            const snapshotPath = path.join(REPO_ROOT, 'plans/complete/canon/canon-slice7-answer-eval-remeasurement.json');
            const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as {
                PerQuestionVerdicts: readonly CanonCitationShareVerdictInput[];
            };
            const report = MeasureCanonCitationShareFromVerdicts(snapshot.PerQuestionVerdicts);

            expect(report.AnswersWithContext).toBe(10);
            expect(report.AnswersCitingApprovedItem).toBe(8);
            expect(report.PerAnswerApprovedCitationShare).toBe(0.8);
            expect(report.EventInjectedApprovedCount).toBe(10);
            expect(report.EventCitedApprovedCount).toBe(8);
            expect(report.ScorecardEventCitationShare).toBe(0.4444);
            expect(report.ScorecardEventSampleSize).toBe(18);
            expect(report.UnapprovedCitedAsCanonCount).toBe(0);
            expect(report.UnapprovedCitedAsCanonShare).toBe(0);
            expect(report.MeetsApprovedTarget).toBe(false);
            expect(report.MeetsUnapprovedTarget).toBe(true);
            expect(
                report.PerQuestion.filter((q) => !q.CitedApprovedItem).map((q) => q.QuestionID),
            ).toEqual(['mj-canon-q-004', 'mj-canon-q-005']);
        });

        it('parses repeated malformed inline-citation prefixes in linear time without ReDoS backtracking', () => {
            const adversarial =
                '[[mj:graph concepts||'.repeat(5000) +
                '[[MJ: Graph Concepts|11111111-1111-4111-8111-111111111111|Active Member]]';
            const startedAt = performance.now();
            const report = MeasureCanonCitationShareFromVerdicts([
                {
                    QuestionID: 'q-redos',
                    CanonContextUsed: true,
                    CanonOnAnswerText: adversarial,
                },
                {
                    QuestionID: 'q-redos-unclosed',
                    CanonContextUsed: true,
                    CanonOnAnswerText: '[[mj:graph concepts||'.repeat(5000),
                },
            ]);
            const elapsedMs = performance.now() - startedAt;

            expect(elapsedMs).toBeLessThan(200);
            expect(report.PerQuestion[0].CitedApprovedItem).toBe(true);
            expect(report.PerQuestion[0].MatchedApprovedCitations).toContain(
                '[[MJ: Graph Concepts|11111111-1111-4111-8111-111111111111|Active Member]]',
            );
            expect(report.PerQuestion[1].CitedApprovedItem).toBe(false);
        });
    });
});
