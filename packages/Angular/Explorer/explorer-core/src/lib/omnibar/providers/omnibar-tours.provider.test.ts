import { describe, expect, it, vi } from 'vitest';
import type { TourDefinition } from '@memberjunction/tours-runtime';

const mocks = vi.hoisted(() => ({
    isReady: true,
    query: vi.fn(),
}));

vi.mock('@memberjunction/ng-composer', () => ({
    ComposerTriggerProvider: class {
        public readonly Priority = 0;
        public readonly Placeholder = '';
        public GetSuggestions(): Promise<unknown[]> {
            return Promise.resolve([]);
        }
        public EmptyStateSuggestions(): Promise<unknown[]> {
            return Promise.resolve([]);
        }
    },
}));

vi.mock('../omnibar-semantic-index.service', () => ({
    OmnibarSemanticIndexService: {
        Instance: {
            get IsReady(): boolean {
                return mocks.isReady;
            },
            Query: mocks.query,
        },
    },
}));

import type { ExplorerTourHost } from '../../tours/explorer-tour-host.service';
import { OMNIBAR_NAV_KEY, type OmnibarContext } from '../omnibar-provider';
import { OmnibarToursProvider } from './omnibar-tours.provider';

describe('OmnibarToursProvider', () => {
    it('filters semantic search tour suggestions by user eligibility', async () => {
        const eligibleTour: TourDefinition = {
            TourKey: 'core.welcome',
            Name: 'Welcome to MemberJunction',
            Description: 'Quick orientation.',
            Status: 'Active',
            Steps: [],
        };

        mocks.query.mockResolvedValue({
            Suggestions: [
                {
                    type: 'tour',
                    id: 'tour:lists.create-refresh',
                    name: 'Create & Refresh Lists',
                    displayName: 'Create & Refresh Lists',
                    data: { [OMNIBAR_NAV_KEY]: { kind: 'tour', tourKey: 'lists.create-refresh' } },
                },
                {
                    type: 'tour',
                    id: 'tour:core.welcome',
                    name: 'Welcome to MemberJunction',
                    displayName: 'Welcome to MemberJunction',
                    data: { [OMNIBAR_NAV_KEY]: { kind: 'tour', tourKey: 'core.welcome' } },
                },
            ],
            ElapsedMs: 1,
        });

        const provider = new OmnibarToursProvider();
        const stubTourHost: Pick<ExplorerTourHost, 'GetEligibleTours' | 'GetLearningPathSummaries'> = {
            GetEligibleTours: vi.fn(async () => [{ Tour: eligibleTour }]),
            GetLearningPathSummaries: vi.fn(async () => []),
        };
        const context: OmnibarContext = {
            TourHost: stubTourHost as ExplorerTourHost,
        };
        provider.Attach(context);

        const results = await provider.GetSuggestions({
            Query: 'lists',
            MaxResults: 10,
            ContextUser: null,
            Provider: null,
        });
        expect(results.map((r) => r.id)).toEqual(['tour:core.welcome']);
    });

    it('uses a readable "Learning Path" type label on learning path suggestions', async () => {
        mocks.isReady = false;
        const provider = new OmnibarToursProvider();
        const stubTourHost: Pick<ExplorerTourHost, 'GetEligibleTours' | 'GetLearningPathSummaries'> = {
            GetEligibleTours: vi.fn(async () => []),
            GetLearningPathSummaries: vi.fn(async () => [
                {
                    Path: {
                        ID: 'lp-1',
                        PathKey: 'core.essentials',
                        Name: 'MJ Essentials',
                        Description: 'Core onboarding.',
                        Status: 'Active' as const,
                        Tours: [],
                    },
                    TotalCount: 6,
                    CompletedCount: 1,
                    RequiredTotalCount: 4,
                    RequiredCompletedCount: 1,
                    PercentComplete: 17,
                    NextTourKey: 'core.home',
                    NextTourName: 'Make Home Yours',
                    Tours: [],
                },
            ]),
        };
        provider.Attach({ TourHost: stubTourHost as ExplorerTourHost });

        const emptyState = await provider.EmptyStateSuggestions({
            Query: '',
            MaxResults: 10,
            ContextUser: null,
            Provider: null,
        });
        expect(emptyState).toHaveLength(1);
        expect(emptyState[0].type).toBe('Learning Path');

        const searched = await provider.GetSuggestions({
            Query: 'essentials',
            MaxResults: 10,
            ContextUser: null,
            Provider: null,
        });
        expect(searched).toHaveLength(1);
        expect(searched[0].type).toBe('Learning Path');
    });
});
