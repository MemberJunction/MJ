import { describe, expect, it, vi } from 'vitest';
import { RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RunViewDataAccess } from '../data-access';

describe('RunViewDataAccess unbounded server read scope', () => {
  it('runs fetchRows and CountRows inside ServerOperationScopeManager.RunWithUnboundedRead', async () => {
    const observed: boolean[] = [];
    const rvStub = {
      RunView: vi.fn(async () => {
        observed.push(ServerOperationScopeManager.Instance.IsUnboundedServerRead());
        return { Success: true, Results: [{ ID: '1' }], TotalRowCount: 15_000 };
      }),
    };
    const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvStub as unknown as RunView);
    try {
      const access = new RunViewDataAccess({ ID: 'user-1' } as UserInfo, {} as IMetadataProvider);
      expect(ServerOperationScopeManager.Instance.IsUnboundedServerRead()).toBe(false);

      const rows = await access.fetchRows({ EntityName: 'Orders' });
      expect(rows.Success).toBe(true);
      expect(rows.TotalRowCount).toBe(15_000);

      const count = await access.CountRows({ EntityName: 'Orders' });
      expect(count.Success).toBe(true);
      expect(count.Count).toBe(15_000);

      expect(observed).toEqual([true, true]);
      expect(ServerOperationScopeManager.Instance.IsUnboundedServerRead()).toBe(false);
    } finally {
      fromProviderSpy.mockRestore();
    }
  });
});
