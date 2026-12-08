import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '@oclif/core';
import type { UserInfo } from '@memberjunction/core';

const mockCheckGrants = vi.fn();
const mockReconcileAll = vi.fn();
const mockReconcileRLSEnforcement = vi.fn();
const mockCheckDBLoginRLSExemption = vi.fn();
const mockDispose = vi.fn(async () => undefined);
const mockPoolEnd = vi.fn(async () => undefined);
const mockClosePGConnection = vi.fn(async () => undefined);

const mockConfigInfo = vi.hoisted(() => ({
  rlsEnforcement: { mode: 'off' as 'off' | 'sensitive' | 'all', bypassRoleName: 'mj_rls_bypass' },
}));

vi.mock('@memberjunction/codegen-lib', () => ({
  InitializeConfig: vi.fn(),
  ClosePGConnection: (...args: unknown[]) => mockClosePGConnection(...args),
  DbPlatform: () => 'postgresql',
  outputDir: () => null,
  configInfo: mockConfigInfo,
  ReconcileRLSEnforcement: (...args: unknown[]) => mockReconcileRLSEnforcement(...args),
  CheckDBLoginRLSExemption: (...args: unknown[]) => mockCheckDBLoginRLSExemption(...args),
  RunCodeGenBase: class {
    async SetupDataSource() {
      return {
        provider: { Dispose: mockDispose },
        currentUser: { ID: 'sys-1', Name: 'System', Email: 'sys@example.com' } as unknown as UserInfo,
        connection: { Pool: { end: mockPoolEnd } },
      };
    }
  },
}));

vi.mock('@memberjunction/core-entities-server', () => ({
  RecordAccessEngine: {
    Instance: {
      CheckGrants: (...args: unknown[]) => mockCheckGrants(...args),
      ReconcileAll: (...args: unknown[]) => mockReconcileAll(...args),
    },
  },
}));

import RLSReconcile from '../commands/rls/reconcile.js';

function createCommandWithMockIo(argv: string[]): {
  cmd: RLSReconcile;
  logs: string[];
  warns: string[];
} {
  const config = new Config({ root: process.cwd() });
  vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });
  const cmd = new RLSReconcile(argv, config);
  const logs: string[] = [];
  const warns: string[] = [];
  cmd.log = ((msg?: string) => {
    if (msg) logs.push(msg);
  }) as RLSReconcile['log'];
  cmd.warn = ((input: string | Error) => {
    warns.push(input instanceof Error ? input.message : input);
    return input;
  }) as RLSReconcile['warn'];
  cmd.error = ((input: string | Error) => {
    throw new Error(input instanceof Error ? input.message : input);
  }) as RLSReconcile['error'];
  return { cmd, logs, warns };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockConfigInfo.rlsEnforcement = { mode: 'off', bypassRoleName: 'mj_rls_bypass' };
});

describe('mj rls reconcile --check-grants / --rebuild-grants / --commit-model', () => {
  it('refuses --commit-model without --rebuild-grants', async () => {
    const { cmd } = createCommandWithMockIo(['--commit-model']);
    await expect(cmd.run()).rejects.toThrow(/--commit-model requires --rebuild-grants/);
  });

  it('refuses --entity without --check-grants or --rebuild-grants', async () => {
    const { cmd } = createCommandWithMockIo(['--entity', 'MJ: Collections']);
    await expect(cmd.run()).rejects.toThrow(/--entity requires --check-grants or --rebuild-grants/);
  });

  it('runs --check-grants read-only without running policy DDL and exits non-zero when drift exists', async () => {
    mockCheckGrants.mockResolvedValueOnce({
      Healthy: true,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [],
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Errors: [],
    });

    const healthyRun = createCommandWithMockIo(['--check-grants']);
    await healthyRun.cmd.run();
    expect(mockCheckGrants).toHaveBeenCalledTimes(1);
    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(mockReconcileAll).not.toHaveBeenCalled();
    expect(mockDispose).toHaveBeenCalledTimes(1);
    expect(mockClosePGConnection).toHaveBeenCalledTimes(1);
    expect(mockPoolEnd).not.toHaveBeenCalled();

    mockCheckGrants.mockResolvedValueOnce({
      Healthy: false,
      CheckedAt: new Date(),
      EntityFilter: 'MJ: Collections',
      Sources: [
        {
          SourceName: 'CollectionPermission',
          TargetEntityName: 'MJ: Collections',
          ExpectedCount: 4,
          ActualCount: 3,
          MissingCount: 1,
          OrphanedCount: 0,
          StaleCount: 0,
          ExpectedChecksum: '10',
          ActualChecksum: '9',
          HasDrift: true,
        },
      ],
      TotalMissing: 1,
      TotalOrphaned: 0,
      TotalStale: 0,
      Errors: [],
    });

    const driftedRun = createCommandWithMockIo(['--check-grants', '--entity', 'MJ: Collections']);
    await expect(driftedRun.cmd.run()).rejects.toThrow(/RecordAccess grant drift detected/);
    expect(driftedRun.warns[0]).toContain('Drift in CollectionPermission');
  });

  it('runs --rebuild-grants with --entity and --commit-model cleanly', async () => {
    mockReconcileAll.mockResolvedValueOnce({
      Success: true,
      EntityFilter: 'MJ: Collections',
      CoreResults: [{ EntityName: 'MJ: Collections', RecordsScanned: 2, GrantsUpserted: 2, GrantsDeleted: 0 }],
      ProjectorResults: [],
      ModelCommittedEntities: ['MJ: Collections'],
      DriftAfter: null,
      Errors: [],
      Warnings: [],
    });

    const { cmd, logs } = createCommandWithMockIo(['--rebuild-grants', '--entity', 'MJ: Collections', '--commit-model']);
    await cmd.run();
    expect(mockReconcileAll).toHaveBeenCalledWith(
      expect.objectContaining({ ID: 'sys-1' }),
      { EntityName: 'MJ: Collections', CommitModel: true },
      expect.anything()
    );
    expect(logs[0]).toContain('committedModels=[MJ: Collections]');
  });
});
