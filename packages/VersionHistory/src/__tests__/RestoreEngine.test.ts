/**
 * Unit tests for RestoreEngine: handling of the encrypted-field placeholder in label snapshots
 * and recording of per-item warnings in the restore audit record.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockRunView, mockLoadEntityById, mockLoadSnapshot } = vi.hoisted(() => ({
  mockRunView: vi.fn(),
  mockLoadEntityById: vi.fn(),
  mockLoadSnapshot: vi.fn(),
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
    CompositeKey: { FromURLSegment: vi.fn() },
    BaseEntity: class {},
    EntityInfo: class {},
    UserInfo: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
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
  LoadRecordChangeSnapshot: (...args: unknown[]) => mockLoadSnapshot(...args),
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
  // Token is NOT marked Encrypt: encryption was turned off after the label was made.
  Fields: [fieldInfo('ID', { IsPrimaryKey: true }), fieldInfo('Name'), fieldInfo('Token'), fieldInfo('Secret', { Encrypt: true })],
};

const CONTEXT_USER = { ID: 'user-1' } as UserInfo;

function buildProvider(record: FakeRecord, audit: FakeAudit): IMetadataProvider {
  const provider = {
    EntityByID: () => ENTITY_INFO,
    EntityByName: () => ENTITY_INFO,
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
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RestoreEngine — encrypted-field placeholder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it('writes a value in its stored encrypted form back unchanged', async () => {
    const stored = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$ct$tag`;
    const record = new FakeRecord({ ID: 'rec-1', Name: 'Current', Secret: 'other' });
    const audit = new FakeAudit();
    setUpLabel(audit, { ID: 'rec-1', Name: 'Current', Secret: stored });

    const result = await new RestoreEngine().RestoreToLabel(
      'label-1', { CreatePreRestoreLabel: false }, CONTEXT_USER, buildProvider(record, audit),
    );

    expect(record.Get('Secret')).toBe(stored);
    expect(result.Details[0].FieldsNotRestored).toBeUndefined();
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
