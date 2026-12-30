import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, SetUnboundedServerReadRunner, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RunViewDataAccess } from '../feature-assembly/data-access';

describe('RunViewDataAccess trusted server read scope', () => {
  afterEach(() => {
    SetUnboundedServerReadRunner(null);
    vi.restoreAllMocks();
  });

  it('runs fetchRows inside the unbounded server read scope', async () => {
    let inScope = false;
    // The stub's RunView records the flag synchronously, before its first await.
    SetUnboundedServerReadRunner(<T>(work: () => T): T => {
      inScope = true;
      try {
        return work();
      } finally {
        inScope = false;
      }
    });
    const observed: boolean[] = [];
    const rvStub = {
      RunView: vi.fn(async () => {
        observed.push(inScope);
        return { Success: true, Results: [{ ID: '1' }] };
      }),
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvStub as unknown as RunView);

    const access = new RunViewDataAccess({ ID: 'user-1' } as UserInfo, {} as IMetadataProvider);
    const rows = await access.fetchRows({ EntityName: 'Orders' });

    expect(rows.Success).toBe(true);
    expect(observed).toEqual([true]);
    expect(inScope).toBe(false);
  });
});
