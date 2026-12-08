import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';

const { mockCheckGrants, mockState, mockLogError } = vi.hoisted(() => ({
  mockCheckGrants: vi.fn(),
  mockState: {
    LastDriftReport: null as null | {
      Healthy: boolean;
      TotalMissing: number;
      TotalOrphaned: number;
      TotalStale: number;
      Sources: Array<{ HasDrift: boolean }>;
      Errors: string[];
    },
  },
  mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    LogError: (...args: unknown[]) => mockLogError(...args),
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
import { HasObservedGrantDrift, ProbeRecordAccessGrantDriftAtStartup } from '../rlsGrantDriftProbe.js';
import { BuildHealthcheckPayload, HasRecordAccessGrantDrift } from '../eventLoopStallMonitor.js';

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
});

describe('ProbeRecordAccessGrantDriftAtStartup', () => {
  it('skips silently when RecordAccessGrant entity metadata does not exist yet', async () => {
    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(false), SYS_USER);
    expect(res).toBeNull();
    expect(mockCheckGrants).not.toHaveBeenCalled();
  });

  it('logs an actionable error when startup drift probe finds drifted grants without aborting boot', async () => {
    const drifted = {
      Healthy: false,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [],
      TotalMissing: 3,
      TotalOrphaned: 1,
      TotalStale: 0,
      Errors: [],
    };
    mockCheckGrants.mockResolvedValueOnce(drifted);

    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(res).toEqual(drifted);
    expect(mockCheckGrants).toHaveBeenCalledTimes(1);
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('mj rls reconcile --rebuild-grants'));
  });

  it('logs query errors separately without misreporting 0/0/0 grant drift on /healthcheck', async () => {
    const erroredOnly = {
      Healthy: false,
      CheckedAt: new Date(),
      EntityFilter: null,
      Sources: [{ HasDrift: false }],
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Errors: ['permission denied for table AccessControlRule'],
    };
    mockState.LastDriftReport = erroredOnly;
    mockCheckGrants.mockResolvedValueOnce(erroredOnly);

    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER);
    expect(res).toEqual(erroredOnly);
    expect(HasRecordAccessGrantDrift()).toBe(false);
    expect(HasObservedGrantDrift(res)).toBe(false);
    expect(mockLogError).toHaveBeenCalledTimes(1);
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('query error(s)'));
    expect(mockLogError).not.toHaveBeenCalledWith(expect.stringContaining('missing=0, orphaned=0, stale=0'));
  });

  it('enforces bounded timeout cleanly and returns null when CheckGrants stalls', async () => {
    mockCheckGrants.mockReturnValueOnce(new Promise(() => undefined));
    const res = await ProbeRecordAccessGrantDriftAtStartup(makeMockProvider(true), SYS_USER, { TimeoutMs: 20 });
    expect(res).toBeNull();
    expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('Timed out after 20ms'));
  });

  it('includes grantDriftDetected on BuildHealthcheckPayload only when real grant drift is observed', () => {
    expect(HasRecordAccessGrantDrift()).toBe(false);
    mockState.LastDriftReport = {
      Healthy: false,
      TotalMissing: 1,
      TotalOrphaned: 0,
      TotalStale: 0,
      Sources: [],
      Errors: [],
    };
    expect(HasRecordAccessGrantDrift()).toBe(true);
    mockState.LastDriftReport = {
      Healthy: true,
      TotalMissing: 0,
      TotalOrphaned: 0,
      TotalStale: 0,
      Sources: [],
      Errors: [],
    };
    expect(HasRecordAccessGrantDrift()).toBe(false);

    expect(BuildHealthcheckPayload(null, null)).toEqual({ status: 'ok' });
    expect(
      BuildHealthcheckPayload(null, { status: 'degraded', mode: 'off', grantDriftDetected: true })
    ).toEqual({
      status: 'degraded',
      rlsEnforcement: { status: 'degraded', mode: 'off', grantDriftDetected: true },
    });
  });
});
