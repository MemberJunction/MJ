import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import nunjucks from 'nunjucks';
import { describe, it, expect, vi } from 'vitest';
import type { RubricVersionSnapshot } from '@memberjunction/rubrics-base';
import { BuildCriterionPromptData, BuildRubricVersionPromptData } from '../promptData.js';
import { RubricEngine, type RubricEvaluationStore } from '../RubricEngine.js';

const criterionTemplatePath = resolve(
    process.cwd(),
    '../../../metadata/prompts/templates/rubrics/rubric-criterion.template.md',
);

const sampleVersion: RubricVersionSnapshot = {
    id: '11111111-1111-1111-1111-111111111111',
    rubricId: '22222222-2222-2222-2222-222222222222',
    majorVersion: 1,
    minorVersion: 0,
    patchVersion: 1,
    notApplicablePolicy: 'ExcludeAndRedistribute',
    scoreDisplayMin: 1,
    scoreDisplayMax: 5,
    nodes: [
        {
            id: '33333333-3333-3333-3333-333333333333',
            key: 'problem-strength',
            name: 'Problem Strength',
            nodeType: 'Criterion',
            scaleId: '44444444-4444-4444-4444-444444444444',
            weight: 1,
            isAdvisory: false,
            isGate: false,
            evidenceRequired: false,
            rationaleRequired: false,
            sequence: 1,
            examples: [
                {
                    scaleLevelId: '55555555-5555-5555-5555-555555555555',
                    sampleAnswer: 'Renewal questions split across 4 Outlook aliases; 11% miss 24h SLA.',
                    rationale: 'Short & strong: concrete channels and quantified member impact.',
                    sequence: 1,
                },
                {
                    scaleLevelId: '55555555-5555-5555-5555-555555555552',
                    sampleAnswer: 'In today\'s rapidly evolving association landscape, digital transformation is certainly vital.',
                    rationale: 'Long & weak: high word count with zero organizational evidence.',
                    sequence: 2,
                },
            ],
        },
    ],
    scales: [
        {
            id: '44444444-4444-4444-4444-444444444444',
            scaleType: 'Levels',
            higherIsBetter: true,
            levels: [
                { id: '55555555-5555-5555-5555-555555555552', label: '2 - Weak', value: 2, normalizedValue: 0.25, sequence: 1 },
                { id: '55555555-5555-5555-5555-555555555555', label: '5 - Strong', value: 5, normalizedValue: 1, sequence: 2 },
            ],
        },
    ],
    bands: [],
};

describe('Rubrics Engine — Graded Examples Rendering & Automated Supersession', () => {
    it('renders graded anti-verbosity examples into rubric-criterion.template.md', () => {
        const template = readFileSync(criterionTemplatePath, 'utf8');
        const criterionData = BuildCriterionPromptData(sampleVersion, sampleVersion.nodes[0]);
        expect(criterionData.Examples).toHaveLength(2);
        expect(criterionData.Examples[0].Label).toBe('5 - Strong');
        expect(criterionData.Examples[1].Label).toBe('2 - Weak');

        const rendered = nunjucks.renderString(template, {
            Rubric: BuildRubricVersionPromptData(sampleVersion),
            Criterion: criterionData,
        });
        expect(rendered).toContain('Graded examples (judge quality and evidence, never answer length):');
        expect(rendered).toContain('**5 - Strong**');
        expect(rendered).toContain('Renewal questions split across 4 Outlook aliases');
        expect(rendered).toContain('**2 - Weak**');
        expect(rendered).toContain('Long & weak: high word count with zero organizational evidence.');
    });

    it('forwards supersedesEvaluationId to RubricEvaluationStore.createDraft on automated evaluations', async () => {
        const createDraftSpy = vi.fn<RubricEvaluationStore['createDraft']>().mockResolvedValue({
            id: 'ev-rev-2',
            status: 'Draft',
        });
        const submitSpy = vi.fn<RubricEvaluationStore['submit']>().mockResolvedValue({
            normalizedScore: 0.9,
            completeness: 1,
            outcome: 'Scored',
            passed: null,
            gateFailed: false,
            passThresholdApplied: null,
            bandId: null,
            confidence: 0.95,
            scoredCriteriaCount: 1,
            applicableCriteriaCount: 1,
            totalCriteriaCount: 1,
            nodes: [
                {
                    id: sampleVersion.nodes[0].id,
                    key: sampleVersion.nodes[0].key,
                    normalizedScore: 0.9,
                    effectiveWeight: 1,
                    overallContribution: 0.9,
                    gateFailed: false,
                    isNotApplicable: false,
                    isAdvisory: false,
                },
            ],
            scoringEngineVersion: '1.0',
        });

        const store: RubricEvaluationStore = {
            createDraft: createDraftSpy,
            submit: submitSpy,
            fail: vi.fn(),
        };

        const engine = new RubricEngine(store);
        const result = await engine.Evaluate({
            version: {
                ...sampleVersion,
                nodes: [
                    {
                        ...sampleVersion.nodes[0],
                        evaluatorConfig: {
                            Deterministic: {
                                Field: 'score',
                                LevelMap: { high: '55555555-5555-5555-5555-555555555555' },
                            },
                        },
                    },
                ],
            },
            subject: { entityName: 'MJ_BizApps_Forms: Form Response Answers', recordId: 'ans-1', entityId: 'ent-1' },
            content: { text: 'high', data: { score: 'high' } },
            evaluator: 'Deterministic',
            supersedesEvaluationId: 'ev-rev-1',
        });

        expect(result.evaluation.status).toBe('Submitted');
        expect(createDraftSpy).toHaveBeenCalledTimes(1);
        expect(createDraftSpy.mock.calls[0][0].supersedesEvaluationId).toBe('ev-rev-1');
    });
});
