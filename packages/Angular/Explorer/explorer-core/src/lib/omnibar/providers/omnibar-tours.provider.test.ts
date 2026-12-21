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
            TriggerChar: '?',
        });
        expect(results.map((r) => r.id)).toEqual(['tour:core.welcome']);
    });
});
