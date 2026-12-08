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
import { ProbeRecordAccessGrantDriftAtStartup } from '../rlsGrantDriftProbe.js';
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

  it('includes grantDriftDetected on BuildHealthcheckPayload only when degraded', () => {
    expect(HasRecordAccessGrantDrift()).toBe(false);
    mockState.LastDriftReport = { Healthy: false, TotalMissing: 1, TotalOrphaned: 0, TotalStale: 0 };
    expect(HasRecordAccessGrantDrift()).toBe(true);
    mockState.LastDriftReport = { Healthy: true, TotalMissing: 0, TotalOrphaned: 0, TotalStale: 0 };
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
