import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';

const { mockCheckGrants, mockState, mockLogError, mockLogWarning } = vi.hoisted(() => ({
  mockCheckGrants: vi.fn(),
  mockState: {
    LastDriftReport: null as null | {
      Healthy: boolean;
      TotalMissing: number;
      TotalOrphaned: number;
      TotalStale: number;
      Sources: Array<{ HasDrift: boolean }>;
      Errors: string[];
      ProbeStatus?: 'checked' | 'not_checked';
    },
  },
  mockLogError: vi.fn(),
  mockLogWarning: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    LogError: (...args: unknown[]) => mockLogError(...args),
    LogWarning: (...args: unknown[]) => mockLogWarning(...args),
  };
});

vi.mock('@memberjunction/core-entities-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core-entities-server')>();
  return {
    ...actual,
    RecordAccessEngine: {
      Instance: {
        CheckGrants: (...args: unknown[]) => mockCheckGrants(...args),
        get LastDriftReport() {
          return mockState.LastDriftReport;
        },
      },
    },
  };
});

import type { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import {
  HasObservedGrantDrift,
  ProbeRecordAccessGrantDriftAtStartup,
  ResetStartupGrantDriftProbeStateForTesting,
} from '../rlsGrantDriftProbe.js';
import {
  BuildHealthcheckPayload,
  BuildHealthcheckRLSEnforcementStatus,
  GetRecordAccessGrantDriftState,
  HasRecordAccessGrantDrift,
} from '../eventLoopStallMonitor.js';

const SYS_USER = { ID: 'sys-1', Name: 'System', Email: 'sys@example.com' } as unknown as UserInfo;

function makeMockProvider(hasGrantEntity = true): GenericDatabaseProvider {
  return {
    EntityByName: (name: string) =>
      hasGrantEntity && name === 'MJ: Record Access Grants'
        ? ({ ID: 'ent-rag', Name: 'MJ: Record Access Grants' } as EntityInfo)
        : undefined,
  } as unknown as GenericDatabaseProvider;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockState.LastDriftReport = null;
  ResetStartupGrantDriftProbeStateForTesting();
});

describe('ProbeRecordAccessGrantDriftAtStartup', () => {
  it('skips silently when RecordAccessGrant entity metadata does not exist yet', async () => {
    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(false), SYS_USER);
    expect(res).toBeNull();
    expect(mockCheckGrants).not.toHaveBeenCalled();
    expect(GetRecordAccessGrantDriftState()).toEqual({ DriftDetected: false, ProbeStatus: null });
  });

  it('requests PreferPrivilegedDriftHelper and logs an actionable error when startup drift probe finds drifted grants without aborting boot', async () => {
    const drifted = {
      Healthy: false,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [],
      TotalMissing: 3,
      TotalOrphaned: 1,
      TotalStale: 0,
      Errors: [],
      ProbeStatus: 'checked' as const,
    };
    mockState.LastDriftReport = drifted;
    mockCheckGrants.mockResolvedValueOnce(drifted);

    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(res).toEqual(drifted);
    expect(mockCheckGrants).toHaveBeenCalledTimes(1);
    expect(mockCheckGrants).toHaveBeenCalledWith(
      SYS_USER,
      { PreferPrivilegedDriftHelper: true },
      expect.anything()
    );
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('mj rls reconcile --rebuild-grants'));
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('`mj rls reconcile`'));
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: true,
      ProbeStatus: 'drift_detected',
    });
  });

  it('logs one concise warning and exposes not_checked on /healthcheck state when probe cannot read RLS tables', async () => {
    const notChecked = {
      Healthy: false,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [],
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Errors: [
        'RecordAccess grant drift probe not checked: drift-check helper is not installed. Run `mj rls reconcile`.',
      ],
      ProbeStatus: 'not_checked' as const,
    };
    mockState.LastDriftReport = notChecked;
    mockCheckGrants.mockResolvedValueOnce(notChecked);

    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(res).toEqual(notChecked);
    expect(HasRecordAccessGrantDrift()).toBe(false);
    expect(HasObservedGrantDrift(res)).toBe(false);
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: false,
      ProbeStatus: 'not_checked',
    });
    expect(mockLogWarning).toHaveBeenCalledTimes(1);
    expect(mockLogWarning).toHaveBeenCalledWith(expect.stringContaining('mj rls reconcile'));
    expect(mockLogError).not.toHaveBeenCalled();
  });

  it('logs query errors concisely without misreporting 0/0/0 grant drift and surfaces not_checked instead of clean', async () => {
    const erroredOnly = {
      Healthy: false,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [{ HasDrift: false }],
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Errors: ['permission denied for table AccessControlRule', 'permission denied for table UserConnectedAccount'],
      ProbeStatus: 'not_checked' as const,
    };
    mockState.LastDriftReport = erroredOnly;
    mockCheckGrants.mockResolvedValueOnce(erroredOnly);

    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(res).toEqual(erroredOnly);
    expect(HasRecordAccessGrantDrift()).toBe(false);
    expect(HasObservedGrantDrift(res)).toBe(false);
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: false,
      ProbeStatus: 'not_checked',
    });
    expect(mockLogError).toHaveBeenCalledTimes(1);
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('query error(s)'));
    expect(mockLogError).not.toHaveBeenCalledWith(expect.stringContaining('missing=0, orphaned=0, stale=0'));
  });

  it('enforces bounded timeout cleanly, returns null, and surfaces not_checked when CheckGrants stalls', async () => {
    mockCheckGrants.mockReturnValueOnce(new Promise(() => undefined));
    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER, { TimeoutMs: 20 });
    expect(res).toBeNull();
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('Timed out after 20ms'));
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: false,
      ProbeStatus: 'not_checked',
    });
  });

  it('surfaces not_checked when a subsequent probe throws even if an earlier LastDriftReport was clean', async () => {
    const clean = {
      Healthy: true,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [{ HasDrift: false }],
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Errors: [],
      ProbeStatus: 'checked' as const,
    };
    mockState.LastDriftReport = clean;
    mockCheckGrants.mockResolvedValueOnce(clean);
    await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: false,
      ProbeStatus: 'clean',
    });

    // Subsequent probe fails while LastDriftReport still holds the prior clean snapshot
    mockCheckGrants.mockRejectedValueOnce(new Error('connection lost'));
    const failedRes = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(failedRes).toBeNull();
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: false,
      ProbeStatus: 'not_checked',
    });
  });

  it('distinguishes clean, not_checked, and drift_detected on BuildHealthcheckPayload', () => {
    expect(HasRecordAccessGrantDrift()).toBe(false);
    mockState.LastDriftReport = {
      Healthy: false,
      TotalMissing: 1,
      TotalOrphaned: 0,
      TotalStale: 0,
      Sources: [],
      Errors: [],
      ProbeStatus: 'checked',
    };
    expect(HasRecordAccessGrantDrift()).toBe(true);
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: true,
      ProbeStatus: 'drift_detected',
    });

    mockState.LastDriftReport = {
      Healthy: true,
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Sources: [],
      Errors: [],
      ProbeStatus: 'checked',
    };
    expect(HasRecordAccessGrantDrift()).toBe(false);
    expect(GetRecordAccessGrantDriftState()).toEqual({
      DriftDetected: false,
      ProbeStatus: 'clean',
    });

    expect(BuildHealthcheckPayload(null, null)).toEqual({ status: 'ok' });
    expect(
      BuildHealthcheckPayload(null, {
        status: 'degraded',
        mode: 'sensitive',
        grantDriftProbeStatus: 'not_checked',
      })
    ).toEqual({
      status: 'degraded',
      rlsEnforcement: {
        status: 'degraded',
        mode: 'sensitive',
        grantDriftProbeStatus: 'not_checked',
      },
    });
    expect(
      BuildHealthcheckPayload(null, { status: 'degraded', mode: 'off', grantDriftDetected: true })
    ).toEqual({
      status: 'degraded',
      rlsEnforcement: { status: 'degraded', mode: 'off', grantDriftDetected: true },
    });

    // BuildHealthcheckRLSEnforcementStatus end-to-end state combinations:
    // 1. Healthy RLS + clean probe -> null (payload stays { status: 'ok' })
    expect(
      BuildHealthcheckRLSEnforcementStatus({
        ReportStatus: 'healthy',
        ReportMode: 'sensitive',
        RolloutMode: 'sensitive',
        RuntimeDriftCount: 0,
        GrantDriftState: { DriftDetected: false, ProbeStatus: 'clean' },
      })
    ).toBeNull();

    // 2. Healthy RLS + not_checked probe -> degraded with grantDriftProbeStatus: 'not_checked' (never masked as ok!)
    expect(
      BuildHealthcheckRLSEnforcementStatus({
        ReportStatus: 'healthy',
        ReportMode: 'sensitive',
        RolloutMode: 'sensitive',
        RuntimeDriftCount: 0,
        GrantDriftState: { DriftDetected: false, ProbeStatus: 'not_checked' },
      })
    ).toEqual({
      status: 'degraded',
      mode: 'sensitive',
      grantDriftProbeStatus: 'not_checked',
    });

    // 3. Healthy RLS + real drift -> degraded with grantDriftDetected: true and grantDriftProbeStatus: 'drift_detected'
    expect(
      BuildHealthcheckRLSEnforcementStatus({
        ReportStatus: 'healthy',
        ReportMode: 'sensitive',
        RolloutMode: 'sensitive',
        RuntimeDriftCount: 0,
        GrantDriftState: { DriftDetected: true, ProbeStatus: 'drift_detected' },
      })
    ).toEqual({
      status: 'degraded',
      mode: 'sensitive',
      grantDriftDetected: true,
      grantDriftProbeStatus: 'drift_detected',
    });

    // 4. Misconfigured RLS + clean probe -> misconfigured with grantDriftProbeStatus: 'clean'
    expect(
      BuildHealthcheckRLSEnforcementStatus({
        ReportStatus: 'misconfigured',
        ReportMode: 'sensitive',
        RolloutMode: 'sensitive',
        RuntimeDriftCount: 0,
        GrantDriftState: { DriftDetected: false, ProbeStatus: 'clean' },
      })
    ).toEqual({
      status: 'misconfigured',
      mode: 'sensitive',
      grantDriftProbeStatus: 'clean',
    });
  });
});
