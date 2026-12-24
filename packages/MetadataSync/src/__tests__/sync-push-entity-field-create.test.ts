/**
 * Regression test for #4769: `mj sync push` must be able to create new `MJ: Entity Fields` rows
 * (including virtual view columns) from metadata JSON even though `spCreateEntityField` omits
 * schema-reflected columns (`EntityID`, `Sequence`, `Name`, `Type`, `Length`, `Precision`, `Scale`,
 * `AllowsNull`, `DefaultValue`, `AutoIncrement`, `IsVirtual`).
 *
 * Also verifies `MJ: Entity Relationships` continues to create via its normal `BaseEntity.Save()`
 * (`spCreateEntityRelationship`) path, and that `ValidationService` permits schema-reflected
 * columns on new `MJ: Entity Fields` records while continuing to warn on updates.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  CompositeKey,
  EntityInfo,
  LocalCacheManager,
  RunView,
  type BaseEntity,
  type ExecuteSQLOptions,
  type ILocalStorageProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { SyncEngine } from '../lib/sync-engine';

const ENTITY_FIELDS_NAME = 'MJ: Entity Fields';
const ENTITY_RELATIONSHIPS_NAME = 'MJ: Entity Relationships';
const ORDERS_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const DIMENSION_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const NEW_FIELD_ID = '33333333-3333-4333-8333-333333333333';
const NEW_REL_ID = '44444444-4444-4444-8444-444444444444';

const entityFieldInfo = new EntityInfo({
  ID: 'DF238F34-2837-EF11-86D4-6045BDEE16E6',
  Name: ENTITY_FIELDS_NAME,
  SchemaName: '__mj',
  BaseTable: 'EntityField',
  BaseView: 'vwEntityFields',
  Status: 'Active',
  AllowCreateAPI: true,
  AllowUpdateAPI: true,
  AllowCaching: true,
  TrustServerCacheCompletely: true,
  Fields: [
    { ID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-eid', Name: 'EntityID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-seq', Name: 'Sequence', Type: 'int', AllowsNull: false, AllowUpdateAPI: false, DefaultValue: '0', Status: 'Active' },
    { ID: 'f-name', Name: 'Name', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-type', Name: 'Type', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-len', Name: 'Length', Type: 'int', AllowsNull: true, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-prec', Name: 'Precision', Type: 'int', AllowsNull: true, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-scale', Name: 'Scale', Type: 'int', AllowsNull: true, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-null', Name: 'AllowsNull', Type: 'bit', AllowsNull: false, AllowUpdateAPI: false, DefaultValue: '1', Status: 'Active' },
    { ID: 'f-def', Name: 'DefaultValue', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'f-autoinc', Name: 'AutoIncrement', Type: 'bit', AllowsNull: false, AllowUpdateAPI: false, DefaultValue: '0', Status: 'Active' },
    { ID: 'f-virt', Name: 'IsVirtual', Type: 'bit', AllowsNull: false, AllowUpdateAPI: false, DefaultValue: '0', Status: 'Active' },
    { ID: 'f-pk', Name: 'IsPrimaryKey', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: '0', Status: 'Active' },
    { ID: 'f-uniq', Name: 'IsUnique', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: '0', Status: 'Active' },
    { ID: 'f-rel-id', Name: 'RelatedEntityID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'f-rel-fn', Name: 'RelatedEntityFieldName', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'f-allow-upd', Name: 'AllowUpdateAPI', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: '1', Status: 'Active' },
    { ID: 'f-disp', Name: 'DisplayName', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'f-desc', Name: 'Description', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'f-autodesc', Name: 'AutoUpdateDescription', Type: 'bit', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: '1', Status: 'Active' },
    { ID: 'f-cat', Name: 'Category', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'f-created', Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false, AllowUpdateAPI: false, Status: 'Active' },
  ],
});

const entityRelationshipInfo = new EntityInfo({
  ID: 'E0238F34-2837-EF11-86D4-6045BDEE16E6',
  Name: ENTITY_RELATIONSHIPS_NAME,
  SchemaName: '__mj',
  BaseTable: 'EntityRelationship',
  BaseView: 'vwEntityRelationships',
  Status: 'Active',
  AllowCreateAPI: true,
  AllowUpdateAPI: true,
  AllowCaching: true,
  TrustServerCacheCompletely: true,
  Fields: [
    { ID: 'r-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, Status: 'Active' },
    { ID: 'r-eid', Name: 'EntityID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'r-reid', Name: 'RelatedEntityID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'r-join', Name: 'RelatedEntityJoinField', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, Status: 'Active' },
    { ID: 'r-seq', Name: 'Sequence', Type: 'int', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: '0', Status: 'Active' },
  ],
});

interface RecordedExecuteSQL {
  sql: string;
  parameters: unknown[] | undefined;
  options: ExecuteSQLOptions | undefined;
}

function isNamedParam(item: unknown): item is { Name: string; Value: unknown } {
  return (
    typeof item === 'object' &&
    item !== null &&
    'Name' in item &&
    typeof (item as { Name: unknown }).Name === 'string' &&
    'Value' in item
  );
}

function paramsToRecord(parameters: unknown[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(parameters)) {
    return out;
  }
  for (const item of parameters) {
    if (isNamedParam(item)) {
      out[item.Name] = item.Value;
    }
  }
  return out;
}

interface RecordedSave {
  entityName: string;
  isNew: boolean;
  values: Record<string, unknown>;
}

interface FakeField {
  Name: string;
  Value: unknown;
  OldValue: unknown;
  Dirty: boolean;
  IsPrimaryKey: boolean;
  EntityFieldInfo: EntityInfo['Fields'][number];
}

class FakeEntity {
  public readonly EntityInfo: EntityInfo;
  public readonly Fields: FakeField[];
  public readonly PrimaryKeys: EntityInfo['PrimaryKeys'];
  public NewRecordFlag = true;
  public SkipEmbeddings = false;
  public LatestResult: { CompleteMessage: string; Message: string; Errors: Array<{ message: string }> } | undefined;
  private readonly saveLog: RecordedSave[];
  private readonly onInsertRow: (row: Record<string, unknown>) => void;
  private readonly lookupRow?: (id: string) => Record<string, unknown> | undefined;
  private readonly fieldMap = new Map<string, FakeField>();

  constructor(
    info: EntityInfo,
    initialValues: Record<string, unknown>,
    isNew: boolean,
    saveLog: RecordedSave[],
    onInsertRow: (row: Record<string, unknown>) => void,
    lookupRow?: (id: string) => Record<string, unknown> | undefined
  ) {
    this.EntityInfo = info;
    this.PrimaryKeys = info.PrimaryKeys;
    this.NewRecordFlag = isNew;
    this.saveLog = saveLog;
    this.onInsertRow = onInsertRow;
    this.lookupRow = lookupRow;
    this.Fields = info.Fields.map((fi) => {
      const hasInitial = Object.prototype.hasOwnProperty.call(initialValues, fi.Name);
      const value = hasInitial ? initialValues[fi.Name] : defaultValueFor(fi);
      const field: FakeField = {
        Name: fi.Name,
        Value: value,
        OldValue: value,
        Dirty: false,
        IsPrimaryKey: fi.IsPrimaryKey,
        EntityFieldInfo: fi,
      };
      this.fieldMap.set(fi.Name.toLowerCase(), field);
      return field;
    });
  }

  public get NewRecord(): boolean {
    return this.NewRecordFlag;
  }

  public get Dirty(): boolean {
    return this.Fields.some((f) => f.Dirty);
  }

  public get IsSaved(): boolean {
    return !this.NewRecordFlag && !this.Dirty;
  }

  public ResetNewRecord(): void {
    this.NewRecordFlag = true;
    for (const f of this.Fields) {
      const def = defaultValueFor(f.EntityFieldInfo);
      f.Value = def;
      f.OldValue = def;
      f.Dirty = false;
    }
  }

  public GetFieldByName(name: string): FakeField | null {
    return this.fieldMap.get(name.toLowerCase()) ?? null;
  }

  public Get(name: string): unknown {
    return this.GetFieldByName(name)?.Value;
  }

  public Set(name: string, value: unknown): void {
    const field = this.GetFieldByName(name);
    if (!field) {
      return;
    }
    // Mirror MJEntityFieldEntityExtended.Set(): updating Description on an existing row flips AutoUpdateDescription to false.
    if (
      this.EntityInfo.Name === ENTITY_FIELDS_NAME &&
      name.toLowerCase() === 'description' &&
      !this.NewRecordFlag
    ) {
      const autoDesc = this.GetFieldByName('AutoUpdateDescription');
      if (value !== field.Value && autoDesc && autoDesc.Value !== false) {
        autoDesc.Value = false;
        autoDesc.Dirty = true;
      }
    }
    if (!Object.is(field.Value, value)) {
      field.Value = value;
      field.Dirty = true;
    }
  }

  public BindProvider(): void {}

  public async InnerLoad(key: CompositeKey): Promise<boolean> {
    const id = String(key.GetValueByFieldName('ID') ?? '').toLowerCase();
    const row = this.lookupRow?.(id);
    if (!row) {
      return false;
    }
    this.NewRecordFlag = false;
    for (const f of this.Fields) {
      const hasCol = Object.prototype.hasOwnProperty.call(row, f.Name);
      const value = hasCol ? row[f.Name] : defaultValueFor(f.EntityFieldInfo);
      f.Value = value;
      f.OldValue = value;
      f.Dirty = false;
    }
    return true;
  }

  public GetAll(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of this.Fields) {
      out[f.Name] = f.Value;
    }
    return out;
  }

  public GetChangesSinceLastSave(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of this.Fields) {
      if (f.Dirty) {
        out[f.Name] = f.Value;
      }
    }
    return out;
  }

  public async Save(): Promise<boolean> {
    // Mirror spCreateEntityField: schema-reflected columns are NOT parameters on CREATE,
    // so calling Save() on a brand-new MJ: Entity Fields row fails with NULL EntityID.
    if (this.EntityInfo.Name === ENTITY_FIELDS_NAME && this.NewRecordFlag) {
      this.LatestResult = {
        CompleteMessage: "Cannot insert the value NULL into column 'EntityID', table '__mj.EntityField'; column does not allow nulls. INSERT fails.",
        Message: "Cannot insert the value NULL into column 'EntityID'",
        Errors: [{ message: 'spCreateEntityField does not accept EntityID, Name, Sequence, Type, or IsVirtual.' }],
      };
      return false;
    }
    const values = this.GetAll();
    this.saveLog.push({
      entityName: this.EntityInfo.Name,
      isNew: this.NewRecordFlag,
      values,
    });
    this.onInsertRow(values);
    this.NewRecordFlag = false;
    for (const f of this.Fields) {
      f.OldValue = f.Value;
      f.Dirty = false;
    }
    return true;
  }
}

function defaultValueFor(fi: EntityInfo['Fields'][number]): unknown {
  if (fi.DefaultValue === '0') return 0;
  if (fi.DefaultValue === '1') return true;
  return null;
}

class InMemoryCacheStorage implements ILocalStorageProvider {
  public readonly SharesReferences = false;
  private readonly store = new Map<string, Map<string, string>>();

  private bucket(category?: string): Map<string, string> {
    const name = category || 'Default';
    let map = this.store.get(name);
    if (!map) {
      map = new Map<string, string>();
      this.store.set(name, map);
    }
    return map;
  }

  public async GetItem<T = unknown>(key: string, category?: string): Promise<T | null> {
    return (this.bucket(category).get(key) as T | undefined) ?? null;
  }

  public async GetItems<T = unknown>(keys: string[], category?: string): Promise<Map<string, T | null>> {
    const out = new Map<string, T | null>();
    for (const key of new Set(keys)) {
      const raw = await this.GetItem(key, category);
      out.set(key, raw as unknown as T | null);
    }
    return out;
  }

  public async SetItem<T = unknown>(key: string, value: T, category?: string): Promise<void> {
    this.bucket(category).set(key, value as string);
  }

  public async Remove(key: string, category?: string): Promise<void> {
    this.bucket(category).delete(key);
  }

  public async ClearCategory(category: string): Promise<void> {
    this.store.get(category)?.clear();
  }

  public async GetKeys(category?: string): Promise<string[]> {
    return Array.from(this.bucket(category).keys());
  }

  public async HasItem(key: string, category?: string): Promise<boolean> {
    return this.bucket(category).has(key);
  }
}

class FakeHostProvider {
  public PlatformKey: 'sqlserver' | 'postgresql' = 'sqlserver';
  public TransactionDepth = 0;
  public TrustLocalCacheCompletely = true;
  public readonly executeSqlCalls: RecordedExecuteSQL[] = [];
  public readonly saveLog: RecordedSave[] = [];
  public readonly runViewCalls: Array<{ params: RunViewParams; cacheHit: boolean }> = [];
  public readonly dbRows = new Map<string, Record<string, unknown>>();

  public QuoteIdentifier(name: string): string {
    return this.PlatformKey === 'postgresql' ? `"${name}"` : `[${name}]`;
  }

  public async BeginTransaction(): Promise<void> {}
  public async CommitTransaction(): Promise<void> {}
  public async RollbackTransaction(): Promise<void> {}
  public IsMetadataDatasetMember(): boolean { return false; }
  public async RefreshWithinTransaction(): Promise<boolean> { return true; }
  public async Refresh(): Promise<boolean> { return true; }

  public EntityByName(name: string): EntityInfo | null {
    const lower = name.trim().toLowerCase();
    if (lower === ENTITY_FIELDS_NAME.toLowerCase()) return entityFieldInfo;
    if (lower === ENTITY_RELATIONSHIPS_NAME.toLowerCase()) return entityRelationshipInfo;
    return null;
  }

  public async GetEntityObject(name: string): Promise<BaseEntity> {
    const info = this.EntityByName(name);
    if (!info) {
      throw new Error(`Unknown entity: ${name}`);
    }
    const entity = new FakeEntity(
      info,
      {},
      true,
      this.saveLog,
      (row) => {
        const id = String(row.ID ?? '');
        if (id) {
          this.dbRows.set(`${info.Name}:${id.toLowerCase()}`, { ...row });
        }
      },
      (id) => this.dbRows.get(`${info.Name}:${id}`)
    );
    // BaseEntity.NewRecord is a method on real entities; expose it here too.
    const wrapper = entity as unknown as BaseEntity & { NewRecord: () => void };
    Object.defineProperty(wrapper, 'NewRecord', {
      value: () => entity.ResetNewRecord(),
      configurable: true,
    });
    return wrapper;
  }

  public async RunView<T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> {
    const info = this.EntityByName(params.EntityName);
    const cache = LocalCacheManager.Instance;
    const canCache = Boolean(
      this.TrustLocalCacheCompletely &&
      !params.BypassCache &&
      info?.AllowCaching &&
      cache.IsInitialized
    );
    const fingerprint = canCache ? cache.GenerateRunViewFingerprint(params) : '';
    if (canCache) {
      const cached = await cache.GetRunViewResult(fingerprint);
      if (cached) {
        this.runViewCalls.push({ params, cacheHit: true });
        return {
          Success: true,
          Results: cached.results as T[],
          RowCount: cached.results.length,
          TotalRowCount: cached.results.length,
          ExecutionTime: 0,
          ErrorMessage: '',
          UserViewRunID: '',
        };
      }
    }

    this.runViewCalls.push({ params, cacheHit: false });
    const extraFilter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
    const idMatch = /ID\s*=\s*'([^']+)'/i.exec(extraFilter);
    const row = idMatch
      ? this.dbRows.get(`${params.EntityName}:${idMatch[1].toLowerCase()}`)
      : undefined;
    const rows = row ? [row] : [];

    if (canCache) {
      await cache.SetRunViewResult(fingerprint, params, rows, '', undefined, rows.length, this as unknown as FakeHostProvider & import('@memberjunction/core').IMetadataProvider);
    }

    return {
      Success: true,
      Results: rows as T[],
      RowCount: rows.length,
      TotalRowCount: rows.length,
      ExecutionTime: 0,
      ErrorMessage: '',
      UserViewRunID: '',
    };
  }

  public async RunViews<T = Record<string, unknown>>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
    return Promise.all(params.map((p) => this.RunView<T>(p)));
  }

  public async ExecuteSQL(
    sql: string,
    parameters?: unknown[],
    options?: ExecuteSQLOptions
  ): Promise<unknown[]> {
    // Ignore catalog queries from NaturalKeyPreflight.
    if (options?.ignoreLogging && options.isMutation === false) {
      return [];
    }
    this.executeSqlCalls.push({ sql, parameters, options });

    // Persist the inserted EntityField row so the follow-up reload reads real DB defaults.
    if (sql.includes('INSERT INTO') && sql.includes('EntityField')) {
      const row: Record<string, unknown> = {
        Sequence: 50,
        AllowsNull: true,
        AutoIncrement: false,
        IsVirtual: false,
        IsPrimaryKey: false,
        IsUnique: false,
        AllowUpdateAPI: true,
        AutoUpdateDescription: true,
        DisplayName: null,
        Description: null,
        Category: null,
        RelatedEntityID: null,
        RelatedEntityFieldName: null,
      };
      if (Array.isArray(parameters) && parameters.length > 0 && isNamedParam(parameters[0])) {
        Object.assign(row, paramsToRecord(parameters));
      } else if (Array.isArray(parameters)) {
        const colMatch = sql.match(/\(([^)]+)\)\s*VALUES/i);
        const cols = colMatch
          ? colMatch[1].split(',').map((c) => c.trim().replace(/^["[]|["\]]$/g, ''))
          : [];
        let paramIdx = 0;
        const valMatch = sql.match(/VALUES\s*\((.+)\)$/i);
        if (valMatch) {
          // Align positional parameters with columns, skipping the computed Sequence subquery.
          const hasSeqSubquery = sql.includes('COALESCE(MAX(');
          for (const col of cols) {
            if (col === 'Sequence' && hasSeqSubquery) {
              continue;
            }
            row[col] = parameters[paramIdx++];
          }
        }
      }
      const id = String(row.ID ?? '');
      this.dbRows.set(`${ENTITY_FIELDS_NAME}:${id.toLowerCase()}`, row);
    }
    return [];
  }
}

let host = new FakeHostProvider();

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  class MockMetadata {
    public static get Provider(): FakeHostProvider {
      return host;
    }
    public EntityByName(name: string): EntityInfo | null {
      return host.EntityByName(name);
    }
    public async GetEntityObject(name: string): Promise<BaseEntity> {
      return host.GetEntityObject(name);
    }
  }
  return { ...actual, Metadata: MockMetadata };
});

vi.mock('../lib/provider-utils', async () => {
  const actual = await vi.importActual<typeof import('../lib/provider-utils')>('../lib/provider-utils');
  return { ...actual, getDataProvider: () => host };
});

vi.mock('../lib/sync-metadata-engine', () => ({
  SyncMetadataEngine: class {
    initializeEngine(): void {}
    getCachedFile(): undefined { return undefined; }
    cacheFile(): void {}
    invalidateCachedFile(): void {}
    setEntityDirs(): void {}
    async Config(): Promise<void> {}
    drainWarnings(): string[] { return []; }
    getDelegationSummary(): never[] { return []; }
    removeEntityFromCache(): void {}
    addEntityToCache(): void {}
    isEntityPreloaded(): boolean { return false; }
  },
}));

vi.mock('../lib/entity-subclass-guard', () => ({
  DescribeMissingEntitySubclass: () => undefined,
  describeMissingEntitySubclass: () => undefined,
}));

import { PushService } from '../services/PushService';
import { ValidationService } from '../services/ValidationService';

function makeSyncEngine(): SyncEngine {
  const stub = {
    ResolvedEnvVariables: new Set<string>(),
    WarningSink: undefined,
    setMetadataEngine: vi.fn(),
    getProvider: () => host,
    getEntityInfo: (name: string) => host.EntityByName(name),
    calculateChecksum: () => 'checksum-1',
    calculateChecksumWithFileContent: async () => 'checksum-1',
    buildDefaults: async () => ({}),
    processFieldValue: async (value: unknown) => value,
    loadEntity: async (entityName: string, pk: Record<string, unknown>) => {
      const id = String(pk.ID ?? '').toLowerCase();
      const row = host.dbRows.get(`${entityName}:${id}`);
      const info = host.EntityByName(entityName);
      if (!row || !info) {
        return null;
      }
      const existing = new FakeEntity(info, row, false, host.saveLog, (updated) => {
        host.dbRows.set(`${entityName}:${id}`, { ...updated });
      });
      return existing as unknown as BaseEntity;
    },
  };
  return stub as unknown as SyncEngine;
}

async function writeEntityFixture(
  root: string,
  folderName: string,
  entityName: string,
  records: Array<Record<string, unknown>>
): Promise<string> {
  await fs.writeJson(path.join(root, '.mj-sync.json'), {
    version: '1.0.0',
    push: { autoCreateMissingRecords: true, writeSyncMetadata: false },
  });
  const dir = path.join(root, folderName);
  await fs.ensureDir(dir);
  await fs.writeJson(path.join(dir, '.mj-sync.json'), {
    entity: entityName,
    filePattern: '**/.*.json',
    push: { autoCreateMissingRecords: true, writeSyncMetadata: false },
  });
  await fs.writeJson(path.join(dir, '.records.json'), records);
  return dir;
}

describe('mj sync push creating MJ: Entity Fields and MJ: Entity Relationships (#4769)', () => {
  let root: string;
  let previousRunViewProvider: IRunViewProvider | undefined;

  beforeEach(async () => {
    const store = GetGlobalObjectStore() as Record<string, unknown>;
    delete store['___SINGLETON__LocalCacheManager'];
    previousRunViewProvider = RunView.Provider;
    host = new FakeHostProvider();
    RunView.Provider = host as unknown as IRunViewProvider;
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-sync-ef-create-'));
  });

  afterEach(async () => {
    RunView.Provider = previousRunViewProvider as IRunViewProvider;
    const store = GetGlobalObjectStore() as Record<string, unknown>;
    delete store['___SINGLETON__LocalCacheManager'];
    await fs.remove(root);
  });

  it('creates a virtual MJ: Entity Fields row on SQL Server with apply-time Sequence and updates business columns', async () => {
    await writeEntityFixture(root, 'entity-fields', ENTITY_FIELDS_NAME, [
      {
        primaryKey: { ID: NEW_FIELD_ID },
        fields: {
          EntityID: ORDERS_ENTITY_ID,
          Name: 'Dimension',
          Type: 'nvarchar',
          Length: 200,
          AllowsNull: true,
          IsVirtual: true,
          DisplayName: 'Dimension Name',
          Description: "Joined dimension label from O'Brien lookup",
          AutoUpdateDescription: true,
          Category: 'Dimensions',
        },
      },
    ]);

    const service = new PushService(makeSyncEngine(), { ID: 'user-1' } as UserInfo);
    const result = await service.push({ dir: root, noValidate: true }, {});

    expect(result.errors).toBe(0);
    expect(result.created).toBe(1);

    // Step 1: direct parameterized INSERT for schema-reflected columns omitted by spCreateEntityField.
    expect(host.executeSqlCalls).toHaveLength(1);
    const insertCall = host.executeSqlCalls[0];
    expect(insertCall.sql).toContain('INSERT INTO [__mj].[EntityField]');
    expect(insertCall.sql).toContain('COALESCE(MAX([Sequence]), 0) + 1');
    expect(insertCall.options?.isMutation).toBe(true);
    expect(insertCall.options?.literalSQL).toContain('IF NOT EXISTS');
    expect(insertCall.options?.literalSQL).toContain("N'Dimension'");

    const params = paramsToRecord(insertCall.parameters);
    expect(params.ID).toBe(NEW_FIELD_ID);
    expect(params.EntityID).toBe(ORDERS_ENTITY_ID);
    expect(params.Name).toBe('Dimension');
    expect(params.Type).toBe('nvarchar');
    expect(params.Length).toBe(200);
    expect(params.AllowsNull).toBe(true);
    expect(params.IsVirtual).toBe(true);
    // Virtual fields MUST default AllowUpdateAPI to false so they are not misclassified as IS-A inherited fields.
    expect(params.AllowUpdateAPI).toBe(false);

    // Step 2: business-level columns saved through normal spUpdateEntityField on the reloaded row.
    expect(host.saveLog).toHaveLength(1);
    expect(host.saveLog[0].entityName).toBe(ENTITY_FIELDS_NAME);
    expect(host.saveLog[0].isNew).toBe(false);
    expect(host.saveLog[0].values.DisplayName).toBe('Dimension Name');
    expect(host.saveLog[0].values.Description).toBe("Joined dimension label from O'Brien lookup");
    expect(host.saveLog[0].values.Category).toBe('Dimensions');
    // Explicit AutoUpdateDescription: true must survive MJEntityFieldEntityExtended.Set('Description', ...).
    expect(host.saveLog[0].values.AutoUpdateDescription).toBe(true);
  });

  it('creates a virtual MJ: Entity Fields row on PostgreSQL with quoted identifiers and positional parameters', async () => {
    host.PlatformKey = 'postgresql';
    await writeEntityFixture(root, 'entity-fields', ENTITY_FIELDS_NAME, [
      {
        primaryKey: { ID: NEW_FIELD_ID },
        fields: {
          EntityID: ORDERS_ENTITY_ID,
          Name: 'DimensionValue',
          Type: 'varchar',
          Length: 255,
          AllowsNull: true,
          IsVirtual: true,
          RelatedEntityID: DIMENSION_ENTITY_ID,
          RelatedEntityFieldName: 'Name',
        },
      },
    ]);

    const service = new PushService(makeSyncEngine(), { ID: 'user-1' } as UserInfo);
    const result = await service.push({ dir: root, noValidate: true }, {});

    expect(result.errors).toBe(0);
    expect(result.created).toBe(1);
    expect(host.executeSqlCalls).toHaveLength(1);

    const insertCall = host.executeSqlCalls[0];
    expect(insertCall.sql).toContain('INSERT INTO "__mj"."EntityField"');
    expect(insertCall.sql).toContain('COALESCE(MAX("Sequence"), 0) + 1');
    expect(insertCall.sql).toContain('$1');
    expect(Array.isArray(insertCall.parameters)).toBe(true);
    expect(insertCall.options?.literalSQL).toContain('DO $$');
    expect(insertCall.options?.literalSQL).toContain('IF NOT EXISTS');
    expect(insertCall.options?.literalSQL).toContain('FALSE');

    const persisted = host.dbRows.get(`${ENTITY_FIELDS_NAME}:${NEW_FIELD_ID.toLowerCase()}`);
    expect(persisted?.Name).toBe('DimensionValue');
    expect(persisted?.IsVirtual).toBe(true);
    expect(persisted?.AllowUpdateAPI).toBe(false);
    expect(persisted?.RelatedEntityID).toBe(DIMENSION_ENTITY_ID);
    expect(persisted?.RelatedEntityFieldName).toBe('Name');

    // No business-level fields changed -> skip redundant spUpdateEntityField call.
    expect(host.saveLog).toHaveLength(0);
  });

  it('respects explicit Sequence and explicit AllowUpdateAPI on MJ: Entity Fields create', async () => {
    await writeEntityFixture(root, 'entity-fields', ENTITY_FIELDS_NAME, [
      {
        primaryKey: { ID: NEW_FIELD_ID },
        fields: {
          EntityID: ORDERS_ENTITY_ID,
          Sequence: 42,
          Name: 'InheritedName',
          Type: 'nvarchar',
          IsVirtual: true,
          AllowUpdateAPI: true,
        },
      },
    ]);

    const service = new PushService(makeSyncEngine(), { ID: 'user-1' } as UserInfo);
    const result = await service.push({ dir: root, noValidate: true }, {});

    expect(result.errors).toBe(0);
    expect(host.executeSqlCalls).toHaveLength(1);
    const insertCall = host.executeSqlCalls[0];
    expect(insertCall.sql).not.toContain('COALESCE(MAX(');
    const params = paramsToRecord(insertCall.parameters);
    expect(params.Sequence).toBe(42);
    expect(params.AllowUpdateAPI).toBe(true);
  });

  it('fails clearly when a required schema column is missing on MJ: Entity Fields create', async () => {
    await writeEntityFixture(root, 'entity-fields', ENTITY_FIELDS_NAME, [
      {
        primaryKey: { ID: NEW_FIELD_ID },
        fields: {
          EntityID: ORDERS_ENTITY_ID,
          Name: 'Dimension',
          // Missing required Type column
        },
      },
    ]);

    const service = new PushService(makeSyncEngine(), { ID: 'user-1' } as UserInfo);
    await expect(service.push({ dir: root, noValidate: true }, {})).rejects.toThrow(/missing required field.*Type/i);
    expect(host.executeSqlCalls).toHaveLength(0);
  });

  it('continues creating MJ: Entity Relationships rows through BaseEntity.Save() (spCreateEntityRelationship)', async () => {
    await writeEntityFixture(root, 'entity-relationships', ENTITY_RELATIONSHIPS_NAME, [
      {
        primaryKey: { ID: NEW_REL_ID },
        fields: {
          EntityID: DIMENSION_ENTITY_ID,
          RelatedEntityID: ORDERS_ENTITY_ID,
          RelatedEntityJoinField: 'DimensionID',
          Sequence: 10,
        },
      },
    ]);

    const service = new PushService(makeSyncEngine(), { ID: 'user-1' } as UserInfo);
    const result = await service.push({ dir: root, noValidate: true }, {});

    expect(result.errors).toBe(0);
    expect(result.created).toBe(1);
    expect(host.executeSqlCalls).toHaveLength(0);
    expect(host.saveLog).toHaveLength(1);
    expect(host.saveLog[0].entityName).toBe(ENTITY_RELATIONSHIPS_NAME);
    expect(host.saveLog[0].isNew).toBe(true);
    expect(host.saveLog[0].values.RelatedEntityJoinField).toBe('DimensionID');
  });

  it('ValidationService suppresses read-only warnings for schema columns on new MJ: Entity Fields records only', async () => {
    const dir = await writeEntityFixture(root, 'entity-fields', ENTITY_FIELDS_NAME, [
      {
        fields: {
          EntityID: ORDERS_ENTITY_ID,
          Name: 'Dimension',
          Type: 'nvarchar',
          IsVirtual: true,
          AllowsNull: true,
        },
      },
    ]);

    const newResult = await new ValidationService({ verbose: false }).validateDirectory(dir);
    const newReadOnlyWarnings = newResult.warnings.filter((w) => w.message.includes('is read-only: push ignores it'));
    expect(newReadOnlyWarnings).toHaveLength(0);
    const newReadOnlyErrors = newResult.errors.filter((e) => e.message.includes('is a read-only or system field'));
    expect(newReadOnlyErrors).toHaveLength(0);

    // Updating an existing row still warns on schema-reflected read-only columns.
    await fs.writeJson(path.join(dir, '.records.json'), [
      {
        primaryKey: { ID: NEW_FIELD_ID },
        fields: {
          Name: 'Dimension',
          Type: 'nvarchar',
        },
      },
    ]);
    const existingResult = await new ValidationService({ verbose: false }).validateDirectory(dir);
    const existingReadOnlyWarnings = existingResult.warnings.filter((w) => w.message.includes('is read-only: push ignores it'));
    expect(existingReadOnlyWarnings.length).toBeGreaterThanOrEqual(2);
  });

  it('reloads via InnerLoad and invalidates LocalCacheManager when RunView caching serves the empty existence check', async () => {
    // Mirrors production CLI/server startup: LocalCacheManager is initialized,
    // TrustLocalCacheCompletely is true, and MJ: Entity Fields has AllowCaching=1.
    await LocalCacheManager.Instance.Initialize(new InMemoryCacheStorage(), { enabled: true });
    const invalidateSpy = vi.spyOn(LocalCacheManager.Instance, 'InvalidateEntityCaches');

    await writeEntityFixture(root, 'entity-fields', ENTITY_FIELDS_NAME, [
      {
        primaryKey: { ID: NEW_FIELD_ID },
        fields: {
          EntityID: ORDERS_ENTITY_ID,
          Name: 'Dimension',
          Type: 'nvarchar',
          Length: 200,
          AllowsNull: true,
          IsVirtual: true,
          DisplayName: 'Dimension Name',
          Category: 'Dimensions',
        },
      },
    ]);

    // Use the REAL SyncEngine load path (LoadEntity -> loadFromDatabase -> RunView),
    // NOT a stubbed loadEntity that reads directly from host.dbRows.
    const realSyncEngine = new SyncEngine({ ID: 'user-1' } as UserInfo);
    const service = new PushService(realSyncEngine, { ID: 'user-1' } as UserInfo);
    const result = await service.push({ dir: root, noValidate: true }, {});

    expect(result.errors).toBe(0);
    expect(result.created).toBe(1);
    expect(host.executeSqlCalls).toHaveLength(1);
    expect(invalidateSpy).toHaveBeenCalledWith(ENTITY_FIELDS_NAME, host);

    // Existence check in processRecord ran through RunView and missed (caching the empty result).
    expect(host.runViewCalls).toHaveLength(1);
    expect(host.runViewCalls[0].cacheHit).toBe(false);
    expect(host.runViewCalls[0].params.EntityName).toBe(ENTITY_FIELDS_NAME);

    // Business columns were saved on the row reloaded via InnerLoad.
    expect(host.saveLog).toHaveLength(1);
    expect(host.saveLog[0].entityName).toBe(ENTITY_FIELDS_NAME);
    expect(host.saveLog[0].isNew).toBe(false);
    expect(host.saveLog[0].values.DisplayName).toBe('Dimension Name');
    expect(host.saveLog[0].values.Category).toBe('Dimensions');

    // Follow-up cached SyncEngine.LoadEntity must NOT receive the stale empty result.
    const reloaded = await realSyncEngine.LoadEntity(ENTITY_FIELDS_NAME, { ID: NEW_FIELD_ID });
    expect(reloaded).not.toBeNull();
    expect(reloaded?.Get('Name')).toBe('Dimension');
    expect(reloaded?.Get('DisplayName')).toBe('Dimension Name');
    expect(host.runViewCalls).toHaveLength(2);
    expect(host.runViewCalls[1].cacheHit).toBe(false);
  });
});
