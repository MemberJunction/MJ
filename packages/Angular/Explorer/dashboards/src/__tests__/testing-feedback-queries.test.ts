import { describe, it, expect, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';

interface ViewParams {
    EntityName: string;
    ExtraFilter?: string;
}

const viewCalls = vi.hoisted(() => [] as ViewParams[]);

vi.mock('@angular/core', () => ({
    Injectable: () => () => undefined,
}));

vi.mock('@memberjunction/core', () => {
    const run = async (params: ViewParams) => {
        viewCalls.push(params);
        return { Success: true, Results: [] };
    };
    return {
        RunView: {
            FromMetadataProvider: () => ({
                RunView: run,
                RunViews: (list: ViewParams[]) => Promise.all(list.map(run)),
            }),
        },
        Metadata: { Provider: null },
    };
});

vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/testing-engine-base', () => ({
    TestEngineBase: { Instance: {} },
}));

import type { IMetadataProvider } from '@memberjunction/core';
import { TestingInstrumentationService } from '../Testing/services/testing-instrumentation.service';

const FEEDBACK_FIELDS = [
    'ID',
    'TestRunID',
    'ReviewerUserID',
    'Rating',
    'IsCorrect',
    'CorrectionSummary',
    'Comments',
    'ReviewedAt',
    '__mj_CreatedAt',
    '__mj_UpdatedAt',
];

/** Returns the field names that a filter compares, e.g. "A >= 'x' AND B <= 'y'" gives ["A", "B"]. */
function filterFields(filter: string): string[] {
    return [...filter.matchAll(/(\w+)\s*(?:>=|<=|=|>|<)/g)].map(m => m[1]);
}

describe('TestingInstrumentationService feedback queries', () => {
    it('filters Test Run Feedbacks only on fields that the entity has', async () => {
        const service = new TestingInstrumentationService();
        service.Provider = {} as unknown as IMetadataProvider;

        await firstValueFrom(service.pendingFeedback$);
        await firstValueFrom(service.feedbackStats$);
        await firstValueFrom(service.testRunsWithFeedback$);

        const feedbackFilters = viewCalls
            .filter(c => c.EntityName === 'MJ: Test Run Feedbacks')
            .map(c => c.ExtraFilter ?? '');

        expect(feedbackFilters).toHaveLength(3);
        for (const filter of feedbackFilters) {
            for (const field of filterFields(filter)) {
                expect(FEEDBACK_FIELDS).toContain(field);
            }
        }
    });
});
