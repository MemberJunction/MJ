/**
 * `mj sync push` gives newly added catalog agents and skills an Everyone grant, deciding what is
 * new from a snapshot taken before the push writes. The plugin base is replaced with a stand-in
 * that, like the real one, creates the database provider inside Execute() and calls the
 * OnBeforePush() hook just before writing, so a snapshot taken any earlier finds no provider.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Result = { success: boolean; command: string; durationSeconds: number; data?: Record<string, unknown>; warnings?: string[] };

const state = vi.hoisted(() => ({
  flags: {} as Record<string, unknown>,
  logged: [] as Array<[string, string | undefined]>,
  providerReady: false,
  provider: { Name: 'fake provider' },
  systemUser: { ID: 'fake-system-user' },
}));

const snapshotSpy = vi.hoisted(() => vi.fn());
const backfillSpy = vi.hoisted(() => vi.fn());

vi.mock('../lib/shared-cache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/shared-cache.js')>();
  return { ...actual, ClearSharedCacheAfterWrite: async () => null };
});

vi.mock('@memberjunction/metadata-sync/plugins', () => ({
  SyncPushPlugin: class FakePushPlugin {
    static flags = {};
    static Usage = { domain: 'x', command: 'x', summary: 's', flags: [] };
    protected Host = { Log: (m: string, level?: string) => state.logged.push([m, level]) };
    protected GetFlags<T>(): T {
      return state.flags as T;
    }
    protected async OnBeforePush(): Promise<void> {}
    protected async Execute(): Promise<Result> {
      state.providerReady = true; // the real plugin connects here
      await this.OnBeforePush();
      return { success: true, command: 'sync:push', durationSeconds: 0, data: { created: 1, updated: 0, deleted: 0 }, warnings: [] };
    }
  },
}));

vi.mock('@memberjunction/metadata-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/metadata-sync')>();
  return {
    ...actual,
    GetDataProvider: () => (state.providerReady ? state.provider : null),
    GetSystemUser: () => state.systemUser,
    LoadMJConfig: () => ({ dbHost: 'localhost', dbDatabase: 'MJ', dbUsername: 'MJ_CodeGen', dbPassword: 'pw' }),
  };
});

vi.mock('../lib/rls-login-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/rls-login-guard.js')>();
  return {
    ...actual,
    CheckSyncPushLoginRLSExemption: async () => ({ HasActivePolicies: false, ActivePolicyCount: 0, IsLoginExempt: true, CurrentLoginName: 'MJ_CodeGen', BypassRoleName: 'mj_rls_bypass' }),
  };
});

vi.mock('@memberjunction/core-entities-server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memberjunction/core-entities-server')>()),
  MetadataOverrideApplierService: { Instance: { ApplyPendingOverrides: async () => ({ MutatedEntityNames: [] }) } },
}));

vi.mock('@memberjunction/open-app-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/open-app-engine')>();
  return {
    ...actual,
    SnapshotExistingCatalogAgentsAndSkills: snapshotSpy,
    BackfillNewlyAddedCatalogAgentAndSkillPermissions: backfillSpy,
  };
});

import SyncPush from '../commands/sync/push';

function run(): Promise<Result> {
  return (new SyncPush() as unknown as { Execute(): Promise<Result> }).Execute();
}

const SNAPSHOT = { ExistingAgentIDs: new Set<string>(), ExistingSkillIDs: new Set<string>() };

describe('mj sync push catalog permission backfill', () => {
  beforeEach(async () => {
    state.flags = {};
    state.logged = [];
    state.providerReady = false;
    // The real functions by default; a test replaces one call with mockResolvedValueOnce.
    const actual = await vi.importActual<typeof import('@memberjunction/open-app-engine')>('@memberjunction/open-app-engine');
    snapshotSpy.mockReset().mockImplementation(actual.SnapshotExistingCatalogAgentsAndSkills);
    backfillSpy.mockReset().mockImplementation(actual.BackfillNewlyAddedCatalogAgentAndSkillPermissions);
  });

  it('takes the snapshot once the provider exists and hands it to the backfill', async () => {
    snapshotSpy.mockResolvedValueOnce(SNAPSHOT);
    backfillSpy.mockResolvedValueOnce({ BackfilledAgents: [], BackfilledSkills: [], Failures: [], Warnings: [] });

    await run();

    expect(snapshotSpy).toHaveBeenCalledWith(state.provider, state.systemUser);
    expect(backfillSpy).toHaveBeenCalledWith(state.provider, SNAPSHOT, state.systemUser, expect.any(Function));
  });

  it('reports a skipped backfill as a warning when the snapshot could not be read', async () => {
    snapshotSpy.mockResolvedValueOnce(null);

    const out = await run();

    expect(backfillSpy).toHaveBeenCalledWith(state.provider, null, state.systemUser, expect.any(Function));
    const skipped = (out.warnings ?? []).filter((w) => w.startsWith('Catalog permission backfill skipped'));
    expect(skipped).toHaveLength(1);
    expect(state.logged.some(([m, level]) => m === skipped[0] && level === 'warn')).toBe(true);
  });

  it('adds the warnings of grants that failed to save to the result', async () => {
    snapshotSpy.mockResolvedValueOnce(SNAPSHOT);
    backfillSpy.mockResolvedValueOnce({
      BackfilledAgents: [],
      BackfilledSkills: [],
      Failures: [{ EntityName: 'MJ: AI Agents', ID: 'a1', Name: 'New Agent', Message: 'refused' }],
      Warnings: ["Could not add an Everyone grant for newly added catalog AI Agent 'New Agent' (a1)"],
    });

    const out = await run();

    expect(out.warnings).toContain("Could not add an Everyone grant for newly added catalog AI Agent 'New Agent' (a1)");
  });

  it('takes no snapshot and runs no backfill on a dry run', async () => {
    state.flags = { 'dry-run': true };

    await run();

    expect(snapshotSpy).not.toHaveBeenCalled();
    expect(backfillSpy).not.toHaveBeenCalled();
  });
});
