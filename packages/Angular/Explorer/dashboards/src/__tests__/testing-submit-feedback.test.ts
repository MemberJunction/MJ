import { describe, it, expect, vi } from 'vitest';

vi.mock('@angular/core', () => ({
    Injectable: () => () => undefined,
}));

vi.mock('@memberjunction/core', () => ({
    RunView: { FromMetadataProvider: () => ({ RunView: vi.fn(), RunViews: vi.fn() }) },
    Metadata: { Provider: null },
}));

vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/testing-engine-base', () => ({
    TestEngineBase: { Instance: {} },
}));

import type { IMetadataProvider } from '@memberjunction/core';
import { TestingInstrumentationService } from '../Testing/services/testing-instrumentation.service';

interface FeedbackRecord {
    TestRunID?: string;
    ReviewerUserID?: string;
    Rating?: number;
    IsCorrect?: boolean;
    Comments?: string;
    Save: () => Promise<boolean>;
}

describe('TestingInstrumentationService.SubmitFeedback', () => {
    it('sets the current user as the reviewer before the save', async () => {
        let reviewerAtSave: string | undefined;
        const record: FeedbackRecord = {
            Save: async () => {
                reviewerAtSave = record.ReviewerUserID;
                return true;
            },
        };
        const provider = {
            CurrentUser: { ID: 'user-1' },
            GetEntityObject: async () => record,
        } as unknown as IMetadataProvider;

        const service = new TestingInstrumentationService();
        service.Provider = provider;

        const saved = await service.SubmitFeedback('run-1', 8, true, 'looks right');

        expect(saved).toBe(true);
        expect(reviewerAtSave).toBe('user-1');
    });
});
