/**
 * `mj sync push` runs the RLS bypass-login preflight against the login the push writes with
 * (MetadataSync's `dbUsername`), not the CodeGen login (#7509). The plugin base, both
 * configurations and the guard's database check are stand-ins each test controls.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Result = { success: boolean; command: string; durationSeconds: number; data?: Record<string, unknown> };
type GuardResult = { HasActivePolicies: boolean; IsLoginExempt: boolean; ErrorMessage?: string };

const state = vi.hoisted(() => ({
  flags: {} as Record<string, unknown>,
  pluginRuns: 0,
  /** What MetadataSync's LoadMJConfig() returns: the configuration the push itself connects with. */
  syncConfig: { dbUsername: 'MJ_Connect', dbPassword: 'connect-secret' } as { dbUsername?: string; dbPassword?: string } | null,
  /** When set, GetValidatedConfig() throws this, as it does for an incomplete CLI configuration. */
  cliConfigError: null as Error | null,
  guardResult: { HasActivePolicies: true, IsLoginExempt: true } as { HasActivePolicies: boolean; IsLoginExempt: boolean; ErrorMessage?: string },
  /** When set, the guard's database check rejects with this. */
  guardError: null as Error | null,
}));

const CLI_CONFIG = { dbHost: 'db.example.test', dbDatabase: 'MJ_Test', codeGenLogin: 'MJ_CodeGen', codeGenPassword: 'codegen-secret' };

const checkExemption = vi.fn(async (): Promise<GuardResult> => {
  if (state.guardError) throw state.guardError;
  return state.guardResult;
});

vi.mock('../lib/rls-login-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/rls-login-guard.js')>();
  return { ...actual, CheckCLILoginRLSExemption: (...args: unknown[]) => checkExemption(...(args as [])) };
});

vi.mock('../config.js', () => ({
  GetValidatedConfig: () => {
    if (state.cliConfigError) throw state.cliConfigError;
    return CLI_CONFIG;
  },
}));

vi.mock('../lib/shared-cache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/shared-cache.js')>();
  return { ...actual, ClearSharedCacheAfterWrite: async () => undefined };
});

vi.mock('@memberjunction/metadata-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/metadata-sync')>();
  return { ...actual, LoadMJConfig: () => state.syncConfig, GetDataProvider: () => null };
});

vi.mock('@memberjunction/metadata-sync/plugins', () => ({
  SyncPushPlugin: class FakePlugin {
    static flags = {};
    static Usage = { domain: 'sync', command: 'push', summary: 's', flags: [] };
    protected Host = { Log: () => undefined };
    protected GetFlags<T>(): T {
      return state.flags as T;
    }
    protected async Execute(): Promise<Result> {
      state.pluginRuns++;
      // A push that wrote nothing, so the shared-cache clear stays out of these tests.
      return { success: true, command: 'sync:push', durationSeconds: 0, data: { created: 0, updated: 0, deleted: 0 } };
    }
  },
}));

import SyncPush from '../commands/sync/push';

function runPush(): Promise<Result> {
  return (new SyncPush() as unknown as { Execute(): Promise<Result> }).Execute();
}

describe('mj sync push RLS login preflight', () => {
  beforeEach(() => {
    checkExemption.mockClear();
    state.flags = {};
    state.pluginRuns = 0;
    state.syncConfig = { dbUsername: 'MJ_Connect', dbPassword: 'connect-secret' };
    state.cliConfigError = null;
    state.guardResult = { HasActivePolicies: true, IsLoginExempt: true };
    state.guardError = null;
  });

  it('checks the login MetadataSync connects with, not the CodeGen login', async () => {
    await runPush();

    expect(checkExemption).toHaveBeenCalledTimes(1);
    expect(checkExemption).toHaveBeenCalledWith(CLI_CONFIG, undefined, { User: 'MJ_Connect', Password: 'connect-secret' });
    expect(state.pluginRuns).toBe(1);
  });

  it('refuses before the push runs when that login is not exempt', async () => {
    state.guardResult = {
      HasActivePolicies: true,
      IsLoginExempt: false,
      ErrorMessage: "Database login 'MJ_Connect' is NOT exempt from Row-Level Security while 57 MJ RLS polic(ies) are active.",
    };

    await expect(runPush()).rejects.toThrow("Database login 'MJ_Connect' is NOT exempt from Row-Level Security");
    expect(state.pluginRuns).toBe(0);
  });

  it('refuses with its own message when the guard reports no detail', async () => {
    state.guardResult = { HasActivePolicies: true, IsLoginExempt: false };

    await expect(runPush()).rejects.toThrow('not exempt from active Row-Level Security policies');
    expect(state.pluginRuns).toBe(0);
  });

  it('runs the push when the login is not exempt but no policies are active', async () => {
    state.guardResult = { HasActivePolicies: false, IsLoginExempt: false };

    await runPush();

    expect(state.pluginRuns).toBe(1);
  });

  it('leaves a failed guard connection to the push’s own bootstrap', async () => {
    state.guardError = new Error("Login failed for user 'MJ_Connect'.");

    await runPush();

    expect(checkExemption).toHaveBeenCalledTimes(1);
    expect(state.pluginRuns).toBe(1);
  });

  it.each([
    ['MetadataSync found no configuration', null],
    ['MetadataSync has no username configured', { dbPassword: 'x' }],
  ])('does not fall back to the CodeGen login when %s', async (_label, syncConfig) => {
    state.syncConfig = syncConfig;

    await runPush();

    // No check at all, rather than a check of a login the push will not use.
    expect(checkExemption).not.toHaveBeenCalled();
    expect(state.pluginRuns).toBe(1);
  });

  it('leaves an invalid CLI configuration to the push’s own bootstrap', async () => {
    state.cliConfigError = new Error('Missing required config: codeGenLogin');

    await runPush();

    expect(checkExemption).not.toHaveBeenCalled();
    expect(state.pluginRuns).toBe(1);
  });

  it('skips the preflight on a dry run, which writes nothing', async () => {
    state.flags = { 'dry-run': true };

    await runPush();

    expect(checkExemption).not.toHaveBeenCalled();
    expect(state.pluginRuns).toBe(1);
  });
});
