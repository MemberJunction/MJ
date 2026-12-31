/**
 * Unit tests for SnapshotBuilder: the snapshot a version label writes for a record with no change
 * history stores encrypted fields in their stored encrypted form, never the decrypted value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockRunView = vi.fn();
const mockEncrypt = vi.fn();
const savedChanges: FakeChange[] = [];

interface FakeChange {
  ID: string;
  FullRecordJSON: string;
  Save: () => Promise<boolean>;
}

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  class FakeRunView {
    RunView = mockRunView;
  }
  return {
    EncryptedFieldsIncludingInherited: actual.EncryptedFieldsIncludingInherited,
    MaskEncryptedFieldsInRecordSnapshot: actual.MaskEncryptedFieldsInRecordSnapshot,
    Metadata: class {
      static get Provider() {
        return fakeProvider;
      }
    },
    RunView: FakeRunView,
    CompositeKey: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
  };
});

vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/encryption', () => ({
  EncryptionEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      GetKeyMarker: () => ENCRYPTION_MARKER,
      IsEncrypted: (value: unknown, marker?: string) =>
        typeof value === 'string' && value.startsWith(marker ?? ENCRYPTION_MARKER),
      Encrypt: (plain: string, keyId: string) => mockEncrypt(plain, keyId),
    },
  },
}));

vi.mock('../DependencyGraphWalker', () => ({ DependencyGraphWalker: class {} }));

import { SnapshotBuilder } from '../SnapshotBuilder';
import type { CompositeKey, UserInfo } from '@memberjunction/core';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const KEY_ID = '11111111-1111-1111-1111-111111111111';

const ENTITY_INFO = {
  ID: 'entity-1',
  Name: 'Integrations',
  ParentChain: [],
  EncryptedFields: [{ Name: 'ApiKey', CodeName: 'ApiKey', Encrypt: true, EncryptionKeyID: KEY_ID }],
  Fields: [
    { Name: 'ID', Encrypt: false },
    { Name: 'Name', Encrypt: false },
    { Name: 'ApiKey', CodeName: 'ApiKey', Encrypt: true, EncryptionKeyID: KEY_ID },
  ],
};

const fakeProvider = {
  EntityByName: () => ENTITY_INFO,
  GetEntityObject: async (entityName: string) => {
    if (entityName === 'MJ: Record Changes') {
      const change: FakeChange = {
        ID: `rc-${savedChanges.length + 1}`,
        FullRecordJSON: '',
        Save: async () => {
          savedChanges.push(change);
          return true;
        },
      };
      return change;
    }
    return { Save: async () => true };
  },
};

const RECORD_KEY = {
  ToConcatenatedString: () => 'ID|rec-1',
  ToWhereClause: () => "[ID] = 'rec-1'",
} as unknown as CompositeKey;

const CONTEXT_USER = { ID: 'user-1' } as UserInfo;

function setCurrentRecord(row: Record<string, unknown>): void {
  mockRunView.mockImplementation(async (params: { EntityName: string }) =>
    params.EntityName === 'MJ: Record Changes'
      ? { Success: true, Results: [] }
      : { Success: true, Results: [row] },
  );
}

async function captureOne() {
  return new SnapshotBuilder().CaptureRecord('label-1', 'Integrations', RECORD_KEY, false, {}, CONTEXT_USER);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SnapshotBuilder — encrypted fields in label snapshots', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    savedChanges.length = 0;
  });

  it('stores an encrypted field in its stored encrypted form so the label can restore it', async () => {
    setCurrentRecord({ ID: 'rec-1', Name: 'Acme', ApiKey: 'decrypted-api-key' });
    mockEncrypt.mockResolvedValue(`${ENCRYPTION_MARKER}${KEY_ID}$AES-256-GCM$iv$ct$tag`);

    const result = await captureOne();

    expect(result.Success).toBe(true);
    expect(savedChanges).toHaveLength(1);
    const stored = JSON.parse(savedChanges[0].FullRecordJSON) as Record<string, unknown>;
    expect(stored['ApiKey']).toBe(`${ENCRYPTION_MARKER}${KEY_ID}$AES-256-GCM$iv$ct$tag`);
    expect(stored['ApiKey']).not.toBe(ENCRYPTED_SENTINEL);
    expect(savedChanges[0].FullRecordJSON).not.toContain('decrypted-api-key');
    expect(mockEncrypt).toHaveBeenCalledWith('decrypted-api-key', KEY_ID);
  });

  it('keeps a value that is already in its stored encrypted form', async () => {
    const already = `${ENCRYPTION_MARKER}${KEY_ID}$AES-256-GCM$iv$ct$tag`;
    setCurrentRecord({ ID: 'rec-1', Name: 'Acme', ApiKey: already });

    await captureOne();

    const stored = JSON.parse(savedChanges[0].FullRecordJSON) as Record<string, unknown>;
    expect(stored['ApiKey']).toBe(already);
    expect(mockEncrypt).not.toHaveBeenCalled();
  });

  it('fails the capture rather than store the decrypted value when encryption fails', async () => {
    setCurrentRecord({ ID: 'rec-1', Name: 'Acme', ApiKey: 'decrypted-api-key' });
    mockEncrypt.mockRejectedValue(new Error('key unavailable'));

    const result = await captureOne();

    expect(result.Success).toBe(false);
    expect(savedChanges).toHaveLength(0);
  });
});
