/** `mj rls check` runs MJAPI's startup RLS check as the MJAPI login, and exits non-zero when MJAPI would refuse to start. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RLSEnforcementHealthReport } from '@memberjunction/generic-database-provider';

const mockVerify = vi.fn();
const mockEnsureProvider = vi.fn();
const mockClose = vi.fn(async () => undefined);
const raw = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock('../config.js', () => ({ GetRawConfig: () => raw }));
vi.mock('../utils/open-app-context.js', () => ({
  EnsureProviderInitialized: (...args: unknown[]) => mockEnsureProvider(...args),
  CloseConnectionPool: () => mockClose(),
}));

import RLSCheck from '../commands/rls/check.js';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function report(overrides: Partial<RLSEnforcementHealthReport> = {}): RLSEnforcementHealthReport {
  return {
    Status: 'healthy', Mode: 'sensitive', ActivePolicyCount: 284, MissingEntities: [], UnexpectedPolicyTables: [],
    DriftedEntities: [], LoginName: 'mj_api_svc', LoginExempt: false, UnstampedProbeRan: true, UnstampedProbePassed: true,
    UnstampedProbeStatus: 'passed', Errors: [], Warnings: [], ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  raw.config = {};
  mockVerify.mockResolvedValue(report());
  mockEnsureProvider.mockResolvedValue({ EnableRLSSessionStamping: true, VerifyRLSEnforcementRuntimeHealth: mockVerify });
});

describe('mj rls check', () => {
  it('passes a healthy database, connected with the runtime login', async () => {
    await RLSCheck.run([], packageRoot);

    expect(mockEnsureProvider).toHaveBeenCalledWith({ CredentialMode: 'runtime' });
    expect(mockVerify).toHaveBeenCalledWith('mj_rls_bypass');
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('fails with the MJAPI startup error when enforcement is misconfigured', async () => {
    mockVerify.mockResolvedValue(report({ Status: 'misconfigured', Errors: ['MJ: Files has no policy'], FixHint: 'Run mj rls reconcile' }));

    await expect(RLSCheck.run([], packageRoot)).rejects.toThrow(/MJAPI startup refused.*MJ: Files has no policy.*mj rls reconcile/s);
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('uses the configured bypass role and strictStartupCheck', async () => {
    raw.config = { rlsEnforcement: { mode: 'all', bypassRoleName: 'custom_bypass', strictStartupCheck: false } };
    mockVerify.mockResolvedValue(report({ Status: 'misconfigured', Errors: ['MJ: Files has no policy'] }));

    await expect(RLSCheck.run([], packageRoot)).resolves.toBeUndefined();
    expect(mockVerify).toHaveBeenCalledWith('custom_bypass');
  });
});
