import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityDocumentVectorSource } from '../adapters/EntityDocumentVectorSource';
import { RunView, UserInfo, IMetadataProvider } from '@memberjunction/core';
import type { MJEntityDocumentEntity } from '@memberjunction/core-entities';

describe('EntityDocumentVectorSource — caller values in filters', () => {
    const mockUser = { ID: 'user-1' } as unknown as UserInfo;
    const DOC = '11111111-2222-3333-4444-555555555555';
    const marker = "' OR '1'='1";
    const notAUuid = `${DOC}${marker}`;
    const callerFilter = 'EXISTS(SELECT 1 FROM __mj.SomeTable)';

    function okResult(results: Partial<MJEntityDocumentEntity>[] = []) {
        return { Success: true, Results: results as MJEntityDocumentEntity[], RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 1, ErrorMessage: '' };
    }

    function captureFilters(): string[] {
        const filters: string[] = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            filters.push(String(params.ExtraFilter ?? ''));
            return okResult();
        });
        return filters;
    }

    /** A data provider whose client clause screen refuses every clause. */
    class RefusingProvider {
        public readonly screened: Array<{ clause: string; user?: UserInfo }> = [];
        public EntityByName(name: string) {
            return { Name: name };
        }
        public ScreenClientClause(clause: string, _label: string, user?: UserInfo): void {
            this.screened.push({ clause, user });
            throw new Error('clause refused');
        }
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not put an Entity Document ID list entry that is not a UUID into a filter', async () => {
        const filters = captureFilters();

        await new EntityDocumentVectorSource(mockUser).FetchVectors({ EntityDocumentIDs: [DOC, notAUuid] }).catch(() => undefined);

        expect(filters.filter((f) => f.includes(marker))).toEqual([]);
    });

    it('does not put a single Entity Document ID that is not a UUID into a filter', async () => {
        const filters = captureFilters();

        await new EntityDocumentVectorSource(mockUser).FetchVectors({ EntityDocumentID: notAUuid }).catch(() => undefined);

        expect(filters.filter((f) => f.includes(marker))).toEqual([]);
    });

    it('does not put an Entity ID that is not a UUID into a filter', async () => {
        const filters = captureFilters();

        await new EntityDocumentVectorSource(mockUser).FetchVectors({ EntityID: notAUuid }).catch(() => undefined);

        expect(filters.filter((f) => f.includes(marker))).toEqual([]);
    });

    it('does not pass the data provider error text to the caller when documents cannot be validated', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'provider-detail-marker',
        });

        const error = await new EntityDocumentVectorSource(mockUser)
            .FetchVectors({ EntityDocumentIDs: [DOC, '11111111-2222-3333-4444-666666666666'] })
            .then(() => null, (e: Error) => e);

        expect(error).not.toBeNull();
        expect(error?.message).not.toContain('provider-detail-marker');
    });

    it('does not run a caller Filter that the client clause screen refuses for the caller', async () => {
        const filters = captureFilters();
        const provider = new RefusingProvider();

        await new EntityDocumentVectorSource(mockUser, provider as unknown as IMetadataProvider)
            .FetchVectors({ EntityDocumentID: DOC, Filter: callerFilter })
            .catch(() => undefined);

        expect(filters.filter((f) => f.includes(callerFilter))).toEqual([]);
        expect(provider.screened).toEqual([{ clause: callerFilter, user: mockUser }]);
    });

    it('does not run a caller Filter when the data provider cannot screen it', async () => {
        const filters = captureFilters();
        const provider = { EntityByName: (name: string) => ({ Name: name }) };

        await new EntityDocumentVectorSource(mockUser, provider as unknown as IMetadataProvider)
            .FetchVectors({ EntityDocumentID: DOC, Filter: callerFilter })
            .catch(() => undefined);

        expect(filters.filter((f) => f.includes(callerFilter))).toEqual([]);
    });
});
