/**
 * Unit tests for LoadRecordChangeSnapshotForRestore: the snapshot a restore reads keeps encrypted
 * values in their stored form, and still leaves out the fields the caller may not read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTION_MARKER } from '@memberjunction/global';

const { mockRunView, mockHiddenFields } = vi.hoisted(() => ({
  mockRunView: vi.fn(),
  mockHiddenFields: vi.fn(),
}));

vi.mock('@memberjunction/core', () => {
  class FakeRunView {
    RunView = mockRunView;
  }
  return {
    Metadata: class {
      static Provider = null;
    },
    RunView: FakeRunView,
    BaseEntity: class {},
    EntityInfo: class {},
    UserInfo: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    GetAlwaysHiddenSnapshotFields: (...args: unknown[]) => mockHiddenFields(...args),
  };
});

vi.mock('@memberjunction/core-entities', () => ({}));

import { LoadRecordChangeSnapshotForRestore } from '../constants';
import type { EntityInfo, UserInfo } from '@memberjunction/core';

const ENTITY_ID = '6F1B6C6E-2B4B-4C3A-9D1E-1A2B3C4D5E6F';
const OTHER_ENTITY_ID = '0A0B0C0D-1111-2222-3333-444455556666';
const STORED_SECRET = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$ct$tag`;
const CONTEXT_USER = { ID: 'user-1' } as UserInfo;

function entityInfo(denied: string[]): EntityInfo {
  const info = {
    ID: ENTITY_ID,
    Name: 'Widgets',
    EffectiveReadFieldSecurityApplies: denied.length > 0,
    GetEffectiveDeniedReadFields: () => new Set(denied),
  };
  return info as unknown as EntityInfo;
}

function setUpRow(entityId: string, snapshot: Record<string, unknown>): void {
  mockRunView.mockResolvedValue({
    Success: true,
    Results: [{ EntityID: entityId, FullRecordJSON: JSON.stringify(snapshot) }],
  });
}

describe('LoadRecordChangeSnapshotForRestore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHiddenFields.mockReturnValue(new Set<string>());
  });

  it('reads the row as an entity object and keeps values in their stored encrypted form', async () => {
    setUpRow(ENTITY_ID, { ID: 'rec-1', Name: 'Labeled', Secret: STORED_SECRET });

    const snapshot = await LoadRecordChangeSnapshotForRestore('rc-1', entityInfo([]), CONTEXT_USER);

    expect(mockRunView.mock.calls[0][0].ResultType).toBe('entity_object');
    expect(snapshot).toEqual({ ID: 'rec-1', Name: 'Labeled', Secret: STORED_SECRET });
  });

  it('leaves out fields the caller may not read and fields never part of a snapshot', async () => {
    mockHiddenFields.mockReturnValue(new Set(['internalnote']));
    setUpRow(ENTITY_ID, { ID: 'rec-1', Name: 'Labeled', Salary: 100, InternalNote: 'x', Secret: STORED_SECRET });

    const snapshot = await LoadRecordChangeSnapshotForRestore('rc-1', entityInfo(['salary']), CONTEXT_USER);

    expect(snapshot).toEqual({ ID: 'rec-1', Name: 'Labeled', Secret: STORED_SECRET });
  });

  it('returns null when the record change belongs to a different entity', async () => {
    setUpRow(OTHER_ENTITY_ID, { ID: 'rec-1', Name: 'Labeled' });

    const snapshot = await LoadRecordChangeSnapshotForRestore('rc-1', entityInfo([]), CONTEXT_USER);

    expect(snapshot).toBeNull();
  });
});
