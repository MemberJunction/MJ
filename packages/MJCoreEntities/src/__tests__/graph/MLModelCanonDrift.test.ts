import { describe, expect, it } from 'vitest';
import { EvaluateMLModelCanonDrift } from '../../graph/MLModelCanonDrift';

describe('EvaluateMLModelCanonDrift (Step 4E — MJ Canon <-> Predictive Studio semantic drift)', () => {
    it('flags DefinitionDrifted and computes cutover date when an upstream Canon concept changes or is superseded after TrainedAt', () => {
        const evaluations = EvaluateMLModelCanonDrift(
            [
                {
                    ModelID: 'm-churn-v2',
                    ModelName: 'Member Churn Risk',
                    ModelVersion: 2,
                    PipelineID: 'pipe-1',
                    TrainedAt: '2026-06-01T00:00:00Z',
                    ConceptID: 'c-active-member',
                    ConceptName: 'Active Member',
                    LinkKind: 'DependsOn',
                },
                {
                    ModelID: 'm-donor-v1',
                    ModelName: 'Major Gift Propensity',
                    ModelVersion: 1,
                    PipelineID: 'pipe-2',
                    TrainedAt: '2026-10-01T00:00:00Z',
                    ConceptID: 'c-active-donor',
                    ConceptName: 'Active Donor',
                    LinkKind: 'Predicts',
                },
            ],
            [
                {
                    ConceptID: 'c-active-member',
                    ConceptName: 'Active Member',
                    EffectiveFrom: '2026-09-15T00:00:00Z',
                    SupersededAt: '2026-09-15T00:00:00Z',
                    SupersededByConceptID: 'c-active-member-v2',
                    SupersededByConceptName: 'Active Member (FY27 Rule)',
                    Status: 'Superseded',
                },
                {
                    ConceptID: 'c-active-donor',
                    ConceptName: 'Active Donor',
                    EffectiveFrom: '2026-01-01T00:00:00Z',
                    Status: 'Approved',
                },
            ],
        );

        expect(evaluations).toHaveLength(2);
        expect(evaluations[0].ModelID).toBe('m-churn-v2');
        expect(evaluations[0].DefinitionDrifted).toBe(true);
        expect(evaluations[0].RecommendedAction).toBe('retrain-challenger-at-cutover');
        expect(evaluations[0].CutoverDate).toBe('2026-09-15T00:00:00.000Z');
        expect(evaluations[0].DriftedConcepts[0].SupersededByConceptName).toBe('Active Member (FY27 Rule)');

        expect(evaluations[1].ModelID).toBe('m-donor-v1');
        expect(evaluations[1].DefinitionDrifted).toBe(false);
        expect(evaluations[1].RecommendedAction).toBe('none');
    });
});
