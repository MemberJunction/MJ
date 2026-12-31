import { describe, expect, it, vi } from 'vitest';
import { RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RunViewDataAccess } from '../data-access';
import { ProductionScoreRecordSetRunner } from '../../actions/score-record-set.runner';

describe('Predictive Studio unbounded server read scope', () => {
  it('runs RunViewDataAccess.fetchRows inside ServerOperationScopeManager.RunWithUnboundedRead', async () => {
    const observed: boolean[] = [];
    const rvStub = {
      RunView: vi.fn(async () => {
        observed.push(ServerOperationScopeManager.Instance.IsUnboundedServerRead());
        return { Success: true, Results: [{ ID: '1' }] };
      }),
    };
    const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvStub as unknown as RunView);
    try {
      const access = new RunViewDataAccess({ ID: 'user-1' } as UserInfo, {} as IMetadataProvider);
      expect(ServerOperationScopeManager.Instance.IsUnboundedServerRead()).toBe(false);

      const rows = await access.fetchRows({ EntityName: 'Orders' });
      expect(rows.Success).toBe(true);
      expect(rows.Rows).toEqual([{ ID: '1' }]);

      expect(observed).toEqual([true]);
      expect(ServerOperationScopeManager.Instance.IsUnboundedServerRead()).toBe(false);
    } finally {
      fromProviderSpy.mockRestore();
    }
  });

  it('runs ProductionScoreRecordSetRunner filter and view scope reads inside RunWithUnboundedRead', async () => {
    const observed: boolean[] = [];
    const rvStub = {
      RunView: vi.fn(async () => {
        observed.push(ServerOperationScopeManager.Instance.IsUnboundedServerRead());
        return { Success: true, Results: [] };
      }),
    };
    const providerStub = {
      EntityByName: () => ({ ID: 'entity-orders', Name: 'Orders' }),
    } as unknown as IMetadataProvider;
    const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvStub as unknown as RunView);
    try {
      const runner = new ProductionScoreRecordSetRunner();
      expect(ServerOperationScopeManager.Instance.IsUnboundedServerRead()).toBe(false);

      const filterResult = await runner.run({
        modelId: 'model-1',
        scope: { filter: { entityName: 'Orders', extraFilter: 'Total > 0' } },
        contextUser: { ID: 'user-1' } as UserInfo,
        provider: providerStub,
      });
      expect(filterResult.scoredCount).toBe(0);

      const viewResult = await runner.run({
        modelId: 'model-1',
        scope: { viewId: 'view-1' },
        contextUser: { ID: 'user-1' } as UserInfo,
        provider: providerStub,
      });
      expect(viewResult.scoredCount).toBe(0);

      expect(observed).toEqual([true, true]);
      expect(ServerOperationScopeManager.Instance.IsUnboundedServerRead()).toBe(false);
    } finally {
      fromProviderSpy.mockRestore();
    }
  });
});
