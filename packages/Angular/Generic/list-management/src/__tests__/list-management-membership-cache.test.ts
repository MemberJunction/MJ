import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { MJListEntity } from '@memberjunction/core-entities';

const runViewMock = vi.fn();
const runViewsMock = vi.fn();

vi.mock('@memberjunction/core', () => ({
  Metadata: { Provider: {} },
  RunView: { FromMetadataProvider: () => ({ RunView: runViewMock, RunViews: runViewsMock }) },
}));
vi.mock('@memberjunction/core-entities', () => ({}));
vi.mock('@angular/core', () => ({ Injectable: () => (c: unknown) => c }));
vi.mock('@memberjunction/graphql-dataprovider', () => ({
  GraphQLDataProvider: class {},
  GraphQLListsClient: class {},
}));

import { ListManagementService } from '../lib/services/list-management.service';

type MembershipCacheView = { membershipCache: { Size: number; MaxSize: number } };

describe('ListManagementService membership cache', () => {
  beforeEach(() => {
    runViewMock.mockReset();
    runViewsMock.mockReset();
    runViewMock.mockResolvedValue({ Success: true, Results: [{ ListID: 'l1', RecordID: 'r1' }] });
  });

  it('is bounded: browsing many distinct record sets never exceeds the max size', async () => {
    const service = new ListManagementService();
    const cache = (service as unknown as MembershipCacheView).membershipCache;

    for (let i = 0; i < cache.MaxSize + 25; i++) {
      await service.GetRecordMembership('e1', [`record-${i}`]);
    }
    expect(cache.Size).toBe(cache.MaxSize);
  });

  it('groups UUID variants in first-seen order while keeping record keys case-sensitive', async () => {
    const service = new ListManagementService();
    const first = 'AB100000-0000-4000-8000-000000000001';
    const second = 'AB100000-0000-4000-8000-000000000002';
    const a = 'org|PartA';
    const b = 'org|parta';
    const selected = [b, a];
    runViewMock.mockResolvedValue({ Success: true, Results: [
      { ListID: first, RecordID: b },
      { ListID: second, RecordID: a },
      { ListID: first.toLowerCase(), RecordID: a },
      { ListID: first, RecordID: b }
    ] });
    const membership = await service.GetRecordMembership('e1', selected);
    expect([...membership]).toEqual([[first, [b, a]], [second, [a]]]);
    expect(selected).toEqual([b, a]);
    expect(await service.GetRecordMembership('e1', [a, b])).toBe(membership);
    expect(runViewMock).toHaveBeenCalledTimes(1);

    const lists = [first.toLowerCase(), second, 'AB100000-0000-4000-8000-000000000003']
      .map(ID => ({ ID, __mj_UpdatedAt: new Date() } as MJListEntity));
    runViewsMock.mockResolvedValue([9, 4, 0].map(TotalRowCount => ({ Success: true, TotalRowCount })));
    const models = await service.BuildListViewModels(lists, selected, membership);
    expect(models).toMatchObject([
      { itemCount: 9, membershipCount: 2, isFullMember: true },
      { itemCount: 4, membershipCount: 1, isPartialMember: true },
      { itemCount: 0, membershipCount: 0, isNotMember: true }
    ]);
  });

  it('keeps opaque keys distinct when they contain delimiters and quotes', async () => {
    const service = new ListManagementService();
    runViewMock.mockResolvedValue({ Success: true, Results: [] });
    expect((await service.GetRecordMembership('e1', [])).size).toBe(0);
    expect((await service.GetRecordMembership('e1', ['a,b', "c'd"])).size).toBe(0);
    await service.GetRecordMembership('e1', ['a', "b,c'd"]);
    expect(runViewMock).toHaveBeenCalledTimes(2);
    expect(runViewMock.mock.calls[0][0].ExtraFilter).toBe("RecordID IN ('a,b','c''d')");
  });

  it('serves repeat lookups for the same record set from cache', async () => {
    const service = new ListManagementService();
    await service.GetRecordMembership('e1', ['a', 'b']);
    await service.GetRecordMembership('e1', ['b', 'a']);
    expect(runViewMock).toHaveBeenCalledTimes(1);
  });
});
