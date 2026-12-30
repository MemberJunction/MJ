import { describe, it, expect } from 'vitest';
import { ValidationResult } from '@memberjunction/core';
import { MJRubricCriterionExampleEntityServer } from '../custom/MJRubricCriterionExampleEntityServer.server.js';

const CRITERION_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';
const SCALE_ID = '33333333-3333-4333-8333-333333333333';
const LEVEL_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_LEVEL_ID = '55555555-5555-4555-8555-555555555555';

function makeExample(
    fields: {
        RubricCriterionID?: string | null;
        ScaleLevelID?: string | null;
        NumericValue?: number | null;
    },
    providerData: {
        versionStatus: string;
        scaleType: 'Levels' | 'Numeric';
        minValue?: number;
        maxValue?: number;
        levelIds?: string[];
    },
): MJRubricCriterionExampleEntityServer {
    const inst = Object.create(MJRubricCriterionExampleEntityServer.prototype) as MJRubricCriterionExampleEntityServer &
        Record<string, unknown>;
    Object.defineProperty(inst, 'RubricCriterionID', { get: () => fields.RubricCriterionID ?? null, configurable: true });
    Object.defineProperty(inst, 'ScaleLevelID', { get: () => fields.ScaleLevelID ?? null, configurable: true });
    Object.defineProperty(inst, 'NumericValue', { get: () => fields.NumericValue ?? null, configurable: true });
    Object.defineProperty(inst, 'ContextCurrentUser', { get: () => ({ ID: 'u1' }), configurable: true });
    Object.defineProperty(inst, 'ProviderToUse', {
        get: () => ({
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Rubric Criteria') {
                    return { Success: true, Results: [{ ID: CRITERION_ID, RubricVersionID: VERSION_ID, ScaleID: SCALE_ID }] };
                }
                if (params.EntityName === 'MJ: Rubric Versions') {
                    return { Success: true, Results: [{ ID: VERSION_ID, Status: providerData.versionStatus }] };
                }
                if (params.EntityName === 'MJ: Rubric Scales') {
                    return {
                        Success: true,
                        Results: [{ ID: SCALE_ID, ScaleType: providerData.scaleType, MinValue: providerData.minValue ?? 0, MaxValue: providerData.maxValue ?? 10 }],
                    };
                }
                if (params.EntityName === 'MJ: Rubric Scale Levels') {
                    return { Success: true, Results: (providerData.levelIds ?? [LEVEL_ID]).map((ID) => ({ ID })) };
                }
                return { Success: true, Results: [] };
            },
        }),
        configurable: true,
    });
    Object.setPrototypeOf(
        Object.getPrototypeOf(inst),
        Object.assign(Object.create(Object.getPrototypeOf(Object.getPrototypeOf(inst))), {
            ValidateAsync: async () => {
                const vr = new ValidationResult();
                vr.Success = true;
                return vr;
            },
        }),
    );
    return inst;
}

describe('MJRubricCriterionExampleEntityServer', () => {
    it('accepts a valid Levels example on a Draft rubric version', async () => {
        const ex = makeExample(
            { RubricCriterionID: CRITERION_ID, ScaleLevelID: LEVEL_ID, NumericValue: null },
            { versionStatus: 'Draft', scaleType: 'Levels', levelIds: [LEVEL_ID] },
        );
        const res = await ex.ValidateAsync();
        expect(res.Success).toBe(true);
    });

    it('rejects specifying both ScaleLevelID and NumericValue, or neither', async () => {
        const both = makeExample(
            { RubricCriterionID: CRITERION_ID, ScaleLevelID: LEVEL_ID, NumericValue: 4 },
            { versionStatus: 'Draft', scaleType: 'Levels' },
        );
        expect((await both.ValidateAsync()).Success).toBe(false);

        const neither = makeExample(
            { RubricCriterionID: CRITERION_ID, ScaleLevelID: null, NumericValue: null },
            { versionStatus: 'Draft', scaleType: 'Levels' },
        );
        expect((await neither.ValidateAsync()).Success).toBe(false);
    });

    it('rejects modifying graded examples on a Published rubric version', async () => {
        const ex = makeExample(
            { RubricCriterionID: CRITERION_ID, ScaleLevelID: LEVEL_ID, NumericValue: null },
            { versionStatus: 'Published', scaleType: 'Levels', levelIds: [LEVEL_ID] },
        );
        const res = await ex.ValidateAsync();
        expect(res.Success).toBe(false);
        expect(res.Errors.map((e) => e.Message).join(' ')).toContain('published');
    });

    it('rejects ScaleLevelID not belonging to the criterion scale and out-of-bounds NumericValue', async () => {
        const wrongLevel = makeExample(
            { RubricCriterionID: CRITERION_ID, ScaleLevelID: OTHER_LEVEL_ID, NumericValue: null },
            { versionStatus: 'Draft', scaleType: 'Levels', levelIds: [LEVEL_ID] },
        );
        expect((await wrongLevel.ValidateAsync()).Success).toBe(false);

        const outOfBounds = makeExample(
            { RubricCriterionID: CRITERION_ID, ScaleLevelID: null, NumericValue: 99 },
            { versionStatus: 'Draft', scaleType: 'Numeric', minValue: 0, maxValue: 10 },
        );
        expect((await outOfBounds.ValidateAsync()).Success).toBe(false);
    });
});
