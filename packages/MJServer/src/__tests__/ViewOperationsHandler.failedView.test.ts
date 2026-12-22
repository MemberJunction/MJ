import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRunViewFn, mockRunViewsFn, mockLogError } = vi.hoisted(() => ({
    mockRunViewFn: vi.fn(),
    mockRunViewsFn: vi.fn(),
    mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        public get Entities() {
            return [{ Name: 'Customers', GetUserPermisions: () => ({ CanRead: true }) }];
        }
    }
    class MockRunView {
        public RunView(params: unknown, contextUser?: unknown): Promise<unknown> {
            return mockRunViewFn(params, contextUser);
        }
        public RunViews(params: unknown, contextUser?: unknown): Promise<unknown> {
            return mockRunViewsFn(params, contextUser);
        }
    }
    return { ...actual, Metadata: MockMetadata, RunView: MockRunView, LogError: mockLogError };
});

import type { UserInfo } from '@memberjunction/core';
import { ViewOperationsHandler } from '../rest/ViewOperationsHandler.js';
import { VIEW_QUERY_FAILED_MESSAGE } from '../generic/viewQueryFailure.js';

function makeUser(): UserInfo {
    return { ID: 'user-1', Name: 'Reader' } as unknown as UserInfo;
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('ViewOperationsHandler — failed view query message', () => {
    it('returns the fixed message for a failed view and logs the provider message', async () => {
        mockRunViewFn.mockResolvedValue({ Success: false, Results: [], ErrorMessage: 'provider detail 7f3a' });

        const outcome = await ViewOperationsHandler.runView({ EntityName: 'Customers' }, { ID: 'user-1', Name: 'Reader' } as unknown as UserInfo);

        expect(outcome.result?.ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
        expect(mockLogError.mock.calls.some((call) => String(call[0]).includes('provider detail 7f3a'))).toBe(true);
    });

    it('returns the fixed message when the view throws and logs the provider message', async () => {
        mockRunViewFn.mockRejectedValue(new Error('provider detail 7f3a'));

        const outcome = await ViewOperationsHandler.runView({ EntityName: 'Customers' }, { ID: 'user-1', Name: 'Reader' } as unknown as UserInfo);

        expect(outcome.result?.ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
        expect(JSON.stringify(outcome)).not.toContain('provider detail 7f3a');
        expect(mockLogError.mock.calls.some((call) => String(call[0]).includes('provider detail 7f3a'))).toBe(true);
    });
});

describe('ViewOperationsHandler — failed view queries return the fixed message', () => {
    const DETAIL = 'provider detail 7f3a';
    const logged = () => mockLogError.mock.calls.some((call) => String(call[0]).includes(DETAIL));

    it('RunViews, when the batch throws', async () => {
        mockRunViewsFn.mockRejectedValue(new Error(DETAIL));

        const outcome = await ViewOperationsHandler.runViews([{ EntityName: 'Customers' }], makeUser());

        expect(outcome.results?.[0].ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
        expect(JSON.stringify(outcome)).not.toContain(DETAIL);
        expect(logged()).toBe(true);
    });

    it('ListEntities, when the view throws', async () => {
        mockRunViewFn.mockRejectedValue(new Error(DETAIL));

        const result = await ViewOperationsHandler.listEntities({ EntityName: 'Customers' }, makeUser());

        expect(result.ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
        expect(logged()).toBe(true);
    });

    it('RunView, when the saved-view lookup throws', async () => {
        mockRunViewFn.mockRejectedValue(new Error(DETAIL));

        const outcome = await ViewOperationsHandler.runView({ EntityName: 'Customers', ViewName: 'Mine' }, makeUser());

        expect(outcome.success).toBe(false);
        expect(JSON.stringify(outcome)).not.toContain(DETAIL);
        expect(logged()).toBe(true);
    });

    it.each(['returned', 'thrown'] as const)('GetEntityViews, when the views query is %s as a failure', async (mode) => {
        if (mode === 'thrown') mockRunViewFn.mockRejectedValue(new Error(DETAIL));
        else mockRunViewFn.mockResolvedValue({ Success: false, Results: [], ErrorMessage: DETAIL });

        const outcome = await ViewOperationsHandler.getEntityViews('Customers', makeUser());

        expect(outcome).toEqual({ success: false, error: VIEW_QUERY_FAILED_MESSAGE });
        expect(logged()).toBe(true);
    });
});
