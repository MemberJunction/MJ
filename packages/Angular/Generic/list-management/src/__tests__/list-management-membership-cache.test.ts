import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { RunViewParams } from '@memberjunction/core';
import type { MJListEntity } from '@memberjunction/core-entities';

const runViewMock = vi.fn();
const runViewsMock = vi.fn();
const listsMock = vi.fn();
const firstList = 'AB100000-0000-4000-8000-000000000001';
const secondList = 'AB100000-0000-4000-8000-000000000002';
const fakeLists = [firstList, secondList].map(ID => ({ ID, EntityID: 'e1', UserID: 'u1' } as MJListEntity));

vi.mock('@memberjunction/core', () => ({
  Metadata: { Provider: { CurrentUser: { ID: 'u1' } } },
  RunView: { FromMetadataProvider: () => ({ RunView: (p: RunViewParams) => p.EntityName === 'MJ: Lists' ? listsMock(p) : runViewMock(p),
    RunViews: (p: RunViewParams[]) => runViewsMock(p) }) },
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
    listsMock.mockReset().mockResolvedValue({ Success: true, Results: fakeLists });
    runViewMock.mockResolvedValue({ Success: true, Results: [{ ListID: firstList, RecordID: 'r1' }] });
    runViewsMock.mockImplementation((params: RunViewParams[]) => Promise.all(params.map(p => runViewMock(p))));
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
    expect(runViewMock.mock.calls[0][0].ExtraFilter).toContain("RecordID IN ('a,b','c''d')");
  });

  it('does not send any record IDs for an entity without lists', async () => {
    listsMock.mockResolvedValue({ Success: true, Results: [] });
    const result = await new ListManagementService().GetRecordMembership('e1', ['42']);
    expect(result.size).toBe(0);
    expect(runViewMock).not.toHaveBeenCalled();
    expect(runViewsMock).not.toHaveBeenCalled();
  });

  it('scopes codes to this user and entity and rejects unrelated or differently cased keys', async () => {
    runViewMock.mockResolvedValue({ Success: true, Results: [
      { ListID: firstList, RecordID: 'Code|A' }, { ListID: 'foreign', RecordID: 'Code|A' },
      { ListID: secondList, RecordID: 'Code|a' },
    ] });
    const result = await new ListManagementService().GetRecordMembership('e1', ['Code|A']);
    expect([...result]).toEqual([[firstList, ['Code|A']]]);
    expect(listsMock.mock.calls[0][0].ExtraFilter).toContain("EntityID = 'e1' AND UserID = 'u1'");
    expect(runViewMock.mock.calls[0][0]).toMatchObject({
      ExtraFilter: expect.stringContaining(`ListID IN ('${firstList}','${secondList}')`),
      IgnoreMaxRows: true, SkipTotalRowCount: true, Fields: ['ListID', 'RecordID'],
    });
  });

  it('rejects a failed chunk without caching a partial or empty membership', async () => {
    const service = new ListManagementService();
    const selected = Array.from({ length: 501 }, (_, i) => 'r'+i);
    runViewMock.mockResolvedValueOnce({ Success: true, Results: [{ ListID: firstList, RecordID: 'r1' }] })
      .mockResolvedValueOnce({ Success: false, ErrorMessage: 'second read failed' });
    await expect(service.GetRecordMembership('e1', selected)).rejects.toThrow('second read failed');
    expect((await service.GetRecordMembership('e1', selected)).get(firstList)).toEqual(['r1']);
    expect(runViewMock).toHaveBeenCalledTimes(4);
    expect(runViewsMock.mock.calls[0][0]).toHaveLength(2);
  });

  it('retries a failed cacheable read even when the failure returned no rows', async () => {
    const service = new ListManagementService();
    runViewMock.mockResolvedValueOnce({ Success: false, ErrorMessage: 'no access' });
    await expect(service.GetRecordMembership('e1', ['r1'])).rejects.toThrow('no access');
    expect((await service.GetRecordMembership('e1', ['r1'])).get(firstList)).toEqual(['r1']);
    expect(runViewMock).toHaveBeenCalledTimes(2);
  });

  it('reads only nonempty list IDs for a large selection against small lists', async () => {
    const service = new ListManagementService();
    const selected = Array.from({ length: 100_000 }, (_, i) => 'r'+i);
    runViewsMock.mockResolvedValueOnce([{ Success: true, TotalRowCount: 2 }, { Success: true, TotalRowCount: 0 }]);
    runViewMock.mockResolvedValue({ Success: true, Results: [
      { ListID: firstList, RecordID: 'r99' }, { ListID: firstList, RecordID: 'unselected' },
    ] });
    const models = await service.BuildListViewModels(fakeLists, selected);
    expect(models.map(row => row.membershipCount)).toEqual([1, 0]);
    expect(runViewsMock).toHaveBeenCalledTimes(2);
    expect(runViewMock).toHaveBeenCalledTimes(1);
    expect(runViewMock.mock.calls[0][0].ExtraFilter).toBe("ListID IN ('" + firstList + "')");
  });

  it('bounds both the SQL key lists and the number of filters per GraphQL call', async () => {
    const service = new ListManagementService();
    const selected = Array.from({ length: 8_000 }, (_, i) => 'r'+i);
    runViewsMock.mockResolvedValueOnce([{ Success: true, TotalRowCount: 50_000 }, { Success: true, TotalRowCount: 0 }]);
    const models = await service.BuildListViewModels(fakeLists, selected);
    expect(models[0].membershipCount).toBe(1);
    expect(runViewsMock.mock.calls.map(([group]) => group.length)).toEqual([2, 8, 8]);
    for (const [params] of runViewMock.mock.calls) {
      expect(params.ExtraFilter.split('RecordID IN (')[1].split(',')).toHaveLength(500);
      expect(params.IgnoreMaxRows && params.SkipTotalRowCount).toBe(true);
    }
  });

  it('does not reuse list or membership results across providers or user changes', async () => {
    const service = new ListManagementService();
    await service.GetRecordMembership('e1', ['r1']);
    const user = { ID: 'u1' };
    const other = { CurrentUser: user } as ListManagementService['Provider'];
    service.Provider = other;
    await service.GetRecordMembership('e1', ['r1']);
    user.ID = 'u2';
    listsMock.mockResolvedValue({ Success: true, Results: [] });
    expect((await service.GetRecordMembership('e1', ['r1'])).size).toBe(0);
    expect(listsMock).toHaveBeenCalledTimes(3);
    expect(runViewMock).toHaveBeenCalledTimes(2);
  });

  it('serves repeat lookups for the same record set from cache', async () => {
    const service = new ListManagementService();
    await service.GetRecordMembership('e1', ['a', 'b']);
    await service.GetRecordMembership('e1', ['b', 'a']);
    expect(runViewMock).toHaveBeenCalledTimes(1);
  });
});
