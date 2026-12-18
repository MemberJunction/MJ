import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '@oclif/core';
import type { UserInfo } from '@memberjunction/core';

const mockCheckGrants = vi.fn();
const mockReconcileAll = vi.fn();
const mockReconcileRLSEnforcement = vi.fn();
const mockCheckDBLoginRLSExemption = vi.fn();
const mockCheckLiveTemplates = vi.fn();
const mockVerifyLiveAnchorCutover = vi.fn();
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
  MjCoreSchema: () => '__mj',
  outputDir: () => null,
  configInfo: mockConfigInfo,
  ReconcileRLSEnforcement: (...args: unknown[]) => mockReconcileRLSEnforcement(...args),
  CheckDBLoginRLSExemption: (...args: unknown[]) => mockCheckDBLoginRLSExemption(...args),
  CheckLivePolymorphicAttachmentTemplates: (...args: unknown[]) => mockCheckLiveTemplates(...args),
  VerifyLiveAnchorCutover: (...args: unknown[]) => mockVerifyLiveAnchorCutover(...args),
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

  it('runs --check-rls-templates read-only, logs verification counts, and fails non-zero on drifted templates', async () => {
    mockCheckLiveTemplates.mockResolvedValueOnce({
      Healthy: true,
      CheckedCount: 3,
      PassedCount: 3,
      Drifted: [],
    });

    const healthy = createCommandWithMockIo(['--check-rls-templates']);
    await healthy.cmd.run();
    expect(mockCheckLiveTemplates).toHaveBeenCalledTimes(1);
    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(healthy.logs[0]).toContain('healthy=true, checked=3, passed=3, drifted=0');
    expect(mockDispose).toHaveBeenCalledTimes(1);
    expect(mockClosePGConnection).toHaveBeenCalledTimes(1);
    expect(mockPoolEnd).not.toHaveBeenCalled();

    mockCheckLiveTemplates.mockResolvedValueOnce({
      Healthy: false,
      CheckedCount: 2,
      PassedCount: 1,
      Drifted: [
        {
          FilterID: 'ffffffff-1111-4111-8111-111111111101',
          FilterName: 'Activities Polymorphic Access',
          ExpectedHash: 'aaaa',
          ActualHash: 'bbbb',
          Reasons: ['SQL Server FilterText differs from canonical output.'],
        },
      ],
    });

    const drifted = createCommandWithMockIo(['--check-rls-templates']);
    await expect(drifted.cmd.run()).rejects.toThrow(/RLS template verification failed/);
    expect(drifted.warns[0]).toContain('Activities Polymorphic Access');
  });

  it('runs --verify-anchor-cutover read-only and exits non-zero when LegacyRowFilter entities block cutover', async () => {
    mockVerifyLiveAnchorCutover.mockResolvedValueOnce({
      CanCutover: true,
      LegacyRowFilterEntities: [],
      UncoveredTemplates: [],
      TemplateCheck: { Healthy: true, CheckedCount: 4, PassedCount: 4, Drifted: [] },
      Errors: [],
    });

    const clean = createCommandWithMockIo(['--verify-anchor-cutover']);
    await clean.cmd.run();
    expect(mockVerifyLiveAnchorCutover).toHaveBeenCalledTimes(1);
    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(clean.logs[0]).toContain('canCutover=true, legacyRowFilterEntities=0');

    mockVerifyLiveAnchorCutover.mockResolvedValueOnce({
      CanCutover: false,
      LegacyRowFilterEntities: [
        { EntityID: 'e-leg', EntityName: 'Legacy Invoices', SchemaName: 'billing', BaseTable: 'Invoice' },
      ],
      UncoveredTemplates: [
        {
          FilterID: 'f-1',
          FilterName: 'Conversations Access',
          AnchorEntityID: 'c-1',
          MissingLegacyEntityNames: ['Legacy Invoices'],
        },
      ],
      TemplateCheck: { Healthy: true, CheckedCount: 4, PassedCount: 4, Drifted: [] },
      Errors: ["Template filter 'Conversations Access' blocks anchor cutover while uncovered LegacyRowFilter entity(ies) exist: Legacy Invoices."],
    });

    const blocked = createCommandWithMockIo(['--verify-anchor-cutover']);
    await expect(blocked.cmd.run()).rejects.toThrow(/Anchor cutover verification failed/);
  });
});

function rlsResult(): Record<string, unknown> {
  return {
    Success: true,
    PoliciesApplied: [],
    PoliciesSkippedUnchanged: [],
    PoliciesDropped: [],
    FailedApplyEntities: [],
    Warnings: [],
  };
}

describe('mj rls reconcile policy compile', () => {
  beforeEach(() => {
    // clearAllMocks keeps queued one-shot values; a mode-'off' case never consumes its exemption answer.
    mockCheckDBLoginRLSExemption.mockReset();
    mockReconcileRLSEnforcement.mockReset();
  });

  it.each([
    { name: 'configured mode', argv: [] as string[], configured: 'sensitive' as const, mode: 'sensitive', drops: true },
    { name: '--mode off as an explicit recovery', argv: ['--mode', 'off'], configured: 'sensitive' as const, mode: 'off', drops: true },
    { name: "configured 'off' with no --mode", argv: [] as string[], configured: 'off' as const, mode: 'off', drops: false },
  ])('$name: compiles in mode $mode with AllowDropPolicies=$drops', async ({ argv, configured, mode, drops }) => {
    mockConfigInfo.rlsEnforcement = { mode: configured, bypassRoleName: 'mj_rls_bypass' };
    mockCheckDBLoginRLSExemption.mockResolvedValueOnce({ IsLoginExempt: true });
    mockReconcileRLSEnforcement.mockResolvedValueOnce(rlsResult());

    const { cmd } = createCommandWithMockIo(argv);
    await cmd.run();

    const [, , config, , , options] = mockReconcileRLSEnforcement.mock.calls[0];
    expect(config).toMatchObject({ mode, bypassRoleName: 'mj_rls_bypass', classifyFilters: true });
    expect(options).toEqual({ AllowDropPolicies: drops });
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });

  it('refuses to compile for a login that is not exempt from the policies, and compiles nothing', async () => {
    mockConfigInfo.rlsEnforcement = { mode: 'sensitive', bypassRoleName: 'mj_rls_bypass' };
    mockCheckDBLoginRLSExemption.mockResolvedValueOnce({ IsLoginExempt: false, ErrorMessage: 'login codegen is not in mj_rls_bypass' });

    const { cmd } = createCommandWithMockIo([]);

    await expect(cmd.run()).rejects.toThrow(/login codegen is not in mj_rls_bypass/);
    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
