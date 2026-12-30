import { describe, expect, it, vi } from 'vitest';
import type { RunView, UserInfo } from '@memberjunction/core';
import { LoadLibraryFirstPage } from '../library-workspace-data';

describe('Library System Only exclusion for automated Record Digest artifacts', () => {
    it('strictly excludes Visibility = System Only from all Library MJ: Artifacts queries so Record Digests never flood Library', async () => {
        const capturedFilters: string[] = [];
        const mockRv = {
            RunViews: vi.fn(async (queries: Array<{ EntityName: string; ExtraFilter?: string }>) => {
                for (const q of queries) {
                    if (q.EntityName === 'MJ: Artifacts' && q.ExtraFilter) {
                        capturedFilters.push(q.ExtraFilter);
                    }
                }
                return queries.map(() => ({ Success: true, Results: [] }));
            }),
        } as unknown as RunView;

        const mockUser = { ID: '11111111-1111-4111-8111-111111111101', Name: 'Test User' } as UserInfo;
        await LoadLibraryFirstPage(mockRv, mockUser, '22222222-2222-4222-8222-222222222201', 25);

        expect(capturedFilters.length).toBeGreaterThan(0);
        for (const filter of capturedFilters) {
            expect(filter).toContain("Visibility <> 'System Only'");
        }
    });
});
