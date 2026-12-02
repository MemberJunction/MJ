import { describe, it, expect } from 'vitest';
import type { RubricVersionSnapshot } from '@memberjunction/rubrics-base';
import { LLMRubricEvaluator } from '../LLMRubricEvaluator.js';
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
});
