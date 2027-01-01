import { describe, it, expect, vi, beforeEach } from 'vitest';

const runViewCalls: Array<{ EntityName: string; ExtraFilter?: string }> = [];

vi.mock('@memberjunction/core', () => {
    class MockRunView {
        static FromMetadataProvider() {
            return new MockRunView();
        }
        async RunView(params: { EntityName: string; ExtraFilter?: string }) {
            runViewCalls.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter });
            return { Success: true, Results: [] };
        }
    }
    return {
        Metadata: class {},
        RunView: MockRunView,
        LogError: vi.fn(),
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    ResourcePermissionEngine: { Instance: { ResourceTypes: [] } },
    ResourceTypeEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            ByName: vi.fn(() => ({ ID: 'rt-lists' })),
        },
    },
}));

import { ListSharingService } from '../lib/services/list-sharing.service';

describe('ListSharingService filter escaping', () => {
    let service: ListSharingService;

    beforeEach(() => {
        runViewCalls.length = 0;
        service = new ListSharingService();
    });

    it('escapes apostrophes in user and role search terms', async () => {
        await service.SearchUsers("O'Connor");
        await service.SearchRoles("Manager's Role");

        expect(runViewCalls[0]?.ExtraFilter).toContain("O''Connor");
        expect(runViewCalls[1]?.ExtraFilter).toContain("Manager''s Role");
    });

    it('escapes apostrophes in CanUserShareList lookup filters', async () => {
        await service.CanUserShareList("list'1", "user'1");

        expect(runViewCalls[0]?.ExtraFilter).toContain("list''1");
        expect(runViewCalls[0]?.ExtraFilter).toContain("user''1");
    });
});
