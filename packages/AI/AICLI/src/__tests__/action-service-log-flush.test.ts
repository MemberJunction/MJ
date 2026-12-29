import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRunAction = vi.fn();
const mockConfig = vi.fn(async () => undefined);
const mockRunView = vi.fn();

vi.mock('../lib/mj-provider', () => ({
  InitializeMJProvider: vi.fn(async () => ({})),
}));

vi.mock('../lib/execution-logger', () => ({
  ExecutionLogger: class MockExecutionLogger {
    logStep = vi.fn();
    logError = vi.fn();
    finalize = vi.fn();
    getExecutionId = vi.fn(() => 'exec-1');
    getLogFilePath = vi.fn(() => '/tmp/exec-1.log');
  },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
  UserCache: {
    Instance: {
      UserByName: vi.fn(() => ({ ID: 'sys-1', Name: 'System' })),
      Users: [{ ID: 'sys-1', Name: 'System' }],
    },
  },
}));

vi.mock('@memberjunction/actions', () => ({
  ActionEngineServer: {
    Instance: {
      Config: (...args: unknown[]) => mockConfig(...args),
      RunAction: (...args: unknown[]) => mockRunAction(...args),
    },
  },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    RunView: class MockRunView {
      RunView = (...args: unknown[]) => mockRunView(...args);
    },
  };
});

import { ActionService } from '../services/ActionService';

describe('ActionService.ExecuteAction log persistence flush', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRunView.mockImplementation(async (params: { EntityName: string }) => {
      if (params.EntityName === 'MJ: Actions') {
        return {
          Success: true,
          Results: [{ ID: 'act-1', Name: 'Calculate Expression' }],
        };
      }
      return { Success: true, Results: [] };
    });
  });

  it('awaits executionResult.LogEntryPersisted before returning so CLI teardown does not race background log writes', async () => {
    let persisted = false;
    const logEntryPersisted = new Promise<void>((resolve) => {
      setTimeout(() => {
        persisted = true;
        resolve();
      }, 25);
    });

    mockRunAction.mockResolvedValue({
      Success: true,
      Message: '2+2 = 4',
      Params: [],
      LogEntryPersisted: logEntryPersisted,
    });

    const service = new ActionService();
    const res = await service.ExecuteAction('Calculate Expression', {
      parameters: { Expression: '2+2' },
    });

    expect(res.success).toBe(true);
    expect(persisted).toBe(true);
  });
});
