/**
 * Unit tests for RestoreEngine: handling of the encrypted-field placeholder in label snapshots
 * and recording of per-item warnings in the restore audit record.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockRunView, mockLoadEntityById, mockLoadSnapshot, mockLoadProjectedSnapshot, decryptable } = vi.hoisted(() => ({
  mockRunView: vi.fn(),
  mockLoadEntityById: vi.fn(),
  mockLoadSnapshot: vi.fn(),
  mockLoadProjectedSnapshot: vi.fn(),
  /** Stored encrypted values the fake engine can decrypt, mapped to their original values. */
  decryptable: new Map<string, string>(),
}));

vi.mock('@memberjunction/encryption', () => {
  const engine = {
    Config: vi.fn().mockResolvedValue(undefined),
    IsEncrypted: (value: string) => value.startsWith('$ENC$'),
    EncryptionKeys: [{ Marker: '$CUSTOM$' }],
    // Mirrors EncryptionEngine.Decrypt: values not in a stored encrypted form pass through.
    Decrypt: vi.fn(async (value: string) => {
      if (!value.startsWith('$ENC$') && !value.startsWith('$CUSTOM$')) return value;
      const original = decryptable.get(value);
      if (original === undefined) throw new Error('authentication tag mismatch');
      return original;
    }),
  };
  return { EncryptionEngine: { Instance: engine } };
});

interface FakeEntityForEncryption {
  Fields: Array<{ Name: string; Encrypt: boolean }>;
  ParentChain?: FakeEntityForEncryption[];
}

vi.mock('@memberjunction/core', () => {
  class FakeRunView {
    RunView = mockRunView;
  }
  return {
    Metadata: class {
      static Provider = null;
    },
    RunView: FakeRunView,
    CompositeKey: { FromURLSegment: vi.fn() },
    BaseEntity: class {},
    EntityInfo: class {},
    UserInfo: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    // Mirrors the real helper: own encrypted fields plus those inherited through ParentChain.
    EncryptedFieldsIncludingInherited: (entity: FakeEntityForEncryption) =>
      [entity, ...(entity.ParentChain ?? [])].flatMap(e => e.Fields.filter(f => f.Encrypt)),
  };
});

vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/record-graph', () => ({
  SortByEntityDependencyOrder: <T>(items: T[]) => items,
}));

vi.mock('../constants', () => ({
  ENTITY_VERSION_LABEL_ITEMS: 'MJ: Version Label Items',
  ENTITY_VERSION_LABEL_RESTORES: 'MJ: Version Label Restores',
  ENTITY_VERSION_LABELS: 'MJ: Version Labels',
  SqlEquals: (field: string, value: string) => `${field}='${value}'`,
  SqlNotIn: () => '',
  LoadRecordChangeSnapshot: (...args: unknown[]) => mockLoadProjectedSnapshot(...args),
  LoadRecordChangeSnapshotForRestore: (...args: unknown[]) => mockLoadSnapshot(...args),
  LoadEntityById: (...args: unknown[]) => mockLoadEntityById(...args),
  BuildPrimaryKeyForLoad: (_info: object, id: string) => ({ ID: id }),
}));

vi.mock('../LabelManager', () => ({
  LabelManager: class {
    MarkLabelRestored = vi.fn().mockResolvedValue(undefined);
    CreateLabel = vi.fn();
  },
}));

vi.mock('../SnapshotBuilder', () => ({
  SnapshotBuilder: class {
    CaptureRecord = vi.fn();
  },
}));

import { RestoreEngine } from '../RestoreEngine';
import { EncryptionEngine } from '@memberjunction/encryption';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface FakeFieldInfo {
  Name: string;
  ReadOnly: boolean;
  IsPrimaryKey: boolean;
  Encrypt: boolean;
}

function fieldInfo(name: string, opts: Partial<FakeFieldInfo> = {}): FakeFieldInfo {
  return { Name: name, ReadOnly: false, IsPrimaryKey: false, Encrypt: false, ...opts };
}

/** A minimal stand-in for a loaded entity record. */
class FakeRecord {
  public IsSaved = true;
  public SaveCalls = 0;
  constructor(private values: Record<string, unknown>) {}
  Get(name: string): unknown {
    return this.values[name];
  }
  Set(name: string, value: unknown): void {
    this.values[name] = value;
  }
  async InnerLoad(): Promise<boolean> {
    return true;
  }
  async Save(): Promise<boolean> {
    this.SaveCalls++;
    return true;
  }
}

/** A minimal stand-in for the restore audit record. */
class FakeAudit {
  ID = 'audit-1';
  Status = 'In Progress';
  ErrorLog: string | null = null;
  EndedAt: Date | null = null;
  VersionLabelID = '';
  UserID = '';
  TotalItems = 0;
  CompletedItems = 0;
  FailedItems = 0;
  PreRestoreLabelID: string | null = null;
  async Save(): Promise<boolean> {
    return true;
  }
}

const ENTITY_INFO = {
  ID: 'entity-1',
  Name: 'Widgets',
  // Token is NOT marked Encrypt (for example, encryption was turned off after the label was made).
  Fields: [fieldInfo('ID', { IsPrimaryKey: true }), fieldInfo('Name'), fieldInfo('Token'), fieldInfo('Secret', { Encrypt: true })],
};

const CONTEXT_USER = { ID: 'user-1' } as UserInfo;

function buildProvider(record: FakeRecord, audit: FakeAudit, entityInfo: object = ENTITY_INFO): IMetadataProvider {
  const provider = {
    EntityByID: () => entityInfo,
    EntityByName: () => entityInfo,
    GetEntityObject: async (entityName: string) => (entityName === 'MJ: Version Label Restores' ? audit : record),
  };
  return provider as unknown as IMetadataProvider;
}

function setUpLabel(audit: FakeAudit, snapshot: Record<string, unknown>): void {
  mockRunView.mockResolvedValue({
    Success: true,
    Results: [{ EntityID: 'entity-1', RecordID: 'rec-1', RecordChangeID: 'rc-1' }],
  });
  mockLoadEntityById.mockImplementation(async (entityName: string) =>
    entityName === 'MJ: Version Labels' ? { ID: 'label-1', Name: 'Label', Scope: 'Record' } : audit,
  );
  mockLoadSnapshot.mockResolvedValue(snapshot);
  mockLoadProjectedSnapshot.mockResolvedValue(snapshot);
}

const STORED_TOKEN = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$token-ct$tag`;
const STORED_SECRET = `$CUSTOM$key-2$AES-256-GCM$iv$secret-ct$tag`;
const UNREADABLE = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$other-ct$tag`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RestoreEngine — encrypted-field placeholder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    decryptable.clear();
    decryptable.set(STORED_TOKEN, 'labeled-token');
    decryptable.set(STORED_SECRET, 'labeled-secret');
  });

  it('does not write the placeholder over the current value when the field is no longer marked Encrypt', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Token: 'current-token', Secret: 'current-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Labeled', Token: ENCRYPTED_SENTINEL, Secret: ENCRYPTED_SENTINEL });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.Get('Token')).toBe('current-token');
    expect(record.Get('Secret')).toBe('current-secret');
    expect(record.Get('Name')).toBe('Labeled');
    expect(result.Details[0].FieldsNotRestored).toEqual(['Token', 'Secret']);
  });

  it('reports placeholder fields in a dry run whatever their current Encrypt setting is', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Token: 'current-token' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Labeled', Token: ENCRYPTED_SENTINEL });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { DryRun: true }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(result.Details[0].FieldsNotRestored).toEqual(['Token']);
    expect(result.Details[0].Warning).toContain('Token');
  });

  it('leaves a field that is no longer marked Encrypt unchanged and reports it when its snapshot value is in stored encrypted form', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Token: 'current-token', Secret: 'other' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Current', Token: STORED_TOKEN, Secret: STORED_SECRET });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.Get('Token')).toBe('current-token');
    expect(record.Get('Secret')).toBe('labeled-secret');
    expect(result.Details[0].FieldsNotRestored).toEqual(['Token']);
    expect(result.Details[0].Warning).toContain('Token');
    expect(audit.ErrorLog).toContain('Token');
  });

  it('never decrypts encrypted-form text in a field that is not marked Encrypt', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Token: 'current-token' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: STORED_SECRET, Token: STORED_TOKEN });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.Get('Name')).toBe('Current');
    expect(record.Get('Token')).toBe('current-token');
    expect(EncryptionEngine.Instance.Decrypt).not.toHaveBeenCalled();
    expect(result.Details[0].FieldsNotRestored).toEqual(['Name', 'Token']);
  });

  it('reports encrypted-form text in a field that is not marked Encrypt in a dry run', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: STORED_TOKEN });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { DryRun: true }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(EncryptionEngine.Instance.Decrypt).not.toHaveBeenCalled();
    expect(result.Details[0].FieldsNotRestored).toEqual(['Name']);
  });

  it('decrypts a field marked Encrypt on an IS-A parent entity', async () => {
    const child = {
      ID: 'entity-1',
      Name: 'Widgets',
      Fields: [fieldInfo('ID', { IsPrimaryKey: true }), fieldInfo('Name'), fieldInfo('Secret')],
      ParentChain: [{ Name: 'Parts', Fields: [fieldInfo('Secret', { Encrypt: true })] }],
    };
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'current-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Current', Secret: STORED_SECRET });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit, child),
    );

    expect(record.Get('Secret')).toBe('labeled-secret');
    expect(result.Details[0].FieldsNotRestored).toBeUndefined();
  });

  it('leaves an encrypted field unchanged and reports it when its stored encrypted form cannot be decrypted', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'current-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Labeled', Secret: UNREADABLE });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.Get('Secret')).toBe('current-secret');
    expect(record.Get('Name')).toBe('Labeled');
    expect(result.Details[0].FieldsNotRestored).toEqual(['Secret']);
    expect(audit.ErrorLog).toContain('Secret');
  });

  it('reports a value that cannot be decrypted in a dry run', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'current-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Labeled', Secret: UNREADABLE });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { DryRun: true }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(result.Details[0].FieldsNotRestored).toEqual(['Secret']);
  });

  it('does not save a record whose current values already match the decrypted snapshot', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'labeled-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Current', Secret: STORED_SECRET });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.SaveCalls).toBe(0);
    expect(result.Details[0].Status).toBe('Skipped');
  });

  it('reads the snapshot in its stored form rather than the caller-facing view of it', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'current-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Current', Secret: STORED_SECRET });
    mockLoadProjectedSnapshot.mockResolvedValue({ ID: 'rec-1', Name: 'Current', Secret: ENCRYPTED_SENTINEL });

    await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.Get('Secret')).toBe('labeled-secret');
  });

  it('records skipped encrypted fields in the restore audit record', async () => {
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'current-secret' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Labeled', Secret: ENCRYPTED_SENTINEL });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(result.Details[0].Warning).toBeDefined();
    expect(audit.ErrorLog).not.toBeNull();
    expect(audit.ErrorLog).toContain('Widgets/rec-1');
    expect(audit.ErrorLog).toContain('Secret');
  });
});
