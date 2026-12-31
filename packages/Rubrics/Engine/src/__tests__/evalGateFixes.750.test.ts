import { describe, it, expect } from 'vitest';
import type { RubricVersionSnapshot } from '@memberjunction/rubrics-base';
import { LLMRubricEvaluator } from '../LLMRubricEvaluator.js';
import { RubricEngine } from '../RubricEngine.js';
import { BuildSubjectMessage, RUBRIC_SUBJECT_BUDGET } from '../promptData.js';
import type { RubricEvaluatorContext } from '../evaluatorServices.js';

const VERSION: RubricVersionSnapshot = {
    id: 'ver-1',
    rubricId: 'rub-1',
    versionNumber: 1,
    status: 'Published',
    notApplicablePolicy: 'Reweight',
    passThreshold: 0.6,
    bands: [],
    scales: [
        {
            id: 'scale-1',
            name: '1-5',
            scaleType: 'Levels',
            higherIsBetter: true,
            levels: [
                { id: 'lvl-1', label: 'Poor', normalizedValue: 0, sequence: 1 },
                { id: 'lvl-5', label: 'Excellent', normalizedValue: 1, sequence: 2 },
            ],
        },
    ],
    nodes: [
        {
            id: 'node-1',
            key: 'accuracy',
            name: 'Accuracy',
            nodeType: 'Criterion',
            sequence: 1,
            weight: 1,
            scaleId: 'scale-1',
            isGate: false,
            evidenceRequired: true,
            rationaleRequired: true,
        },
    ],
};

describe('#750 Rubrics Engine fixes (Red-first on next)', () => {
    it('G-B: BuildSubjectMessage honors a custom SubjectBudget above default 24k', () => {
        const longText = 'A'.repeat(30_000);
        const defaultMsg = BuildSubjectMessage({ text: longText });
        expect(defaultMsg.length).toBeLessThan(RUBRIC_SUBJECT_BUDGET + 400);
        expect(defaultMsg).toContain('[truncated to the prompt budget]');

        const expandedMsg = BuildSubjectMessage({ text: longText }, 48_000);
        expect(expandedMsg).toContain(longText);
        expect(expandedMsg).not.toContain('[truncated to the prompt budget]');
    });

    it('G-C2: matches evidence quotes from content.data JSON (not only content.text)', async () => {
        const evaluator = new LLMRubricEvaluator({
            async run() {
                return JSON.stringify({
                    decisions: [
                        {
                            key: 'accuracy',
                            level: 'Excellent',
                            rationale: 'Matches expected revenue figure.',
                            evidence: [{ quote: '"headlineRevenue":123456' }],
                        },
                    ],
                });
            },
        });

        const result = await evaluator.EvaluateContent(VERSION, {
            text: 'Summary text without the JSON figure.',
            data: { expectedOutput: { headlineRevenue: 123456 } },
        });

        expect(result.droppedQuotes).toBe(0);
        expect(result.result.outcome).toBe('Passed');
    });

    it('G-B & G-I: EvaluateRubric passes Settings.SubjectBudget to BuildSubjectMessage and sums prompt CostUSD into metadata', async () => {
        const seenSubjects: string[] = [];
        const longText = 'X'.repeat(30_000);
        const context: RubricEvaluatorContext = {
            Version: VERSION,
            Content: { text: longText },
            Subject: { entityName: 'MJ: Test Runs', recordId: 'tr-1' },
            Settings: { SubjectBudget: 48_000 },
            Services: {
                Prompts: {
                    async RenderCriteria({ Items }) {
                        return Items.map(i => i.Criterion.Name);
                    },
                    async Run(req) {
                        seenSubjects.push(req.Subject);
                        return {
                            Text: JSON.stringify({
                                decisions: [
                                    {
                                        key: 'accuracy',
                                        level: 'Excellent',
                                        rationale: 'All good.',
                                        evidence: [{ quote: 'XXXXX' }],
                                    },
                                ],
                            }),
                            PromptRunID: 'pr-1',
                            Cost: 0.042,
                        };
                    },
                },
            },
        };

        const evaluator = new LLMRubricEvaluator();
        const run = await evaluator.EvaluateRubric(context);

        expect(seenSubjects).toHaveLength(1);
        expect(seenSubjects[0]).toContain(longText);
        expect(run.metadata?.CostUSD).toBeCloseTo(0.042, 6);
    });

    it('G-I: EvaluateRecord surfaces judge CostUSD from done.output.metadata when store.createDraft returns only { id, status } and ignores negative costs', async () => {
        const makeRecords = () => ({
            async rows(entityName: string) {
                if (entityName === 'MJ: Entities') {
                    return [{ ID: 'ent-1', Name: 'MJ: Test Runs' }];
                }
                if (entityName === 'MJ: Rubrics') {
                    return [{ ID: 'rub-1', Name: 'Gate Rubric', Status: 'Active' }];
                }
                if (entityName === 'MJ: Rubric Versions') {
                    return [{ ID: 'ver-1', RubricID: 'rub-1', Status: 'Published', MajorVersion: 1, MinorVersion: 0, PatchVersion: 0, NotApplicablePolicy: 'Reweight', PassThreshold: 0.6 }];
                }
                if (entityName === 'MJ: Rubric Criteria') {
                    return [{ ID: 'node-1', RubricVersionID: 'ver-1', Key: 'accuracy', Name: 'Accuracy', NodeType: 'Criterion', ScaleID: 'scale-1', Weight: 1, IsAdvisory: false, IsGate: false, Sequence: 1, EvidenceRequired: false }];
                }
                if (entityName === 'MJ: Rubric Scales') {
                    return [{ ID: 'scale-1', Name: '1-5', ScaleType: 'Levels', HigherIsBetter: true }];
                }
                if (entityName === 'MJ: Rubric Scale Levels') {
                    return [{ ID: 'lvl-5', ScaleID: 'scale-1', Label: 'Excellent', Value: 5, NormalizedValue: 1, Sequence: 1 }];
                }
                return [];
            },
            async createDraft() {
                // Production ProviderEvaluationStore returns only { id, status: 'Draft' }
                return { id: 'eval-draft', status: 'Draft' as const };
            },
        });
        const store = {
            async createDraft() {
                // Production ProviderEvaluationStore returns only { id, status: 'Draft' }
                return { id: 'eval-draft', status: 'Draft' as const };
            },
            async saveAnswers() { /* no-op */ },
            async submit() { /* no-op */ },
            async fail(id: string, message: string) { return { id, status: 'Failed' as const, errorMessage: message }; },
        };

        const engine = new RubricEngine(store as never, makeRecords() as never, {
            Prompts: {
                async RenderCriteria({ Items }) { return Items.map(i => i.Criterion.Name); },
                async Run() {
                    return {
                        Text: JSON.stringify({ decisions: [{ key: 'accuracy', level: 'Excellent', rationale: 'Good.', evidence: [] }] }),
                        PromptRunID: 'pr-1',
                        Cost: 0.042,
                    };
                },
            },
        });

        const res = await engine.EvaluateRecord({
            rubricId: 'rub-1',
            subjectEntityName: 'MJ: Test Runs',
            subjectRecordId: 'tr-1',
            content: { text: 'Subject body.' },
        });
        expect(res.costUSD).toBeCloseTo(0.042, 6);

        // Negative prompt cost is ignored (consistent with AgentEvalDriver cost accumulators)
        const negEngine = new RubricEngine(store as never, makeRecords() as never, {
            Prompts: {
                async RenderCriteria({ Items }) { return Items.map(i => i.Criterion.Name); },
                async Run() {
                    return {
                        Text: JSON.stringify({ decisions: [{ key: 'accuracy', level: 'Excellent', rationale: 'Good.', evidence: [] }] }),
                        PromptRunID: 'pr-2',
                        Cost: -0.05,
                    };
                },
            },
        });
        const negRes = await negEngine.EvaluateRecord({
            rubricId: 'rub-1',
            subjectEntityName: 'MJ: Test Runs',
            subjectRecordId: 'tr-2',
            content: { text: 'Subject body.' },
        });
        expect(negRes.costUSD).toBeUndefined();
    });
});
