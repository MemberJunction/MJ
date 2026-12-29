/**
 * A push over folders where a later one sets a field again through `overrides` (tours saved as Draft,
 * then set to Active). Pushing the same files twice must write nothing the second time (#8322), and a
 * changed child must still be saved while its parent is Draft.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { EntityInfo, type BaseEntity, type UserInfo } from '@memberjunction/core';

const TOUR = 'Test: Tours';
const STEP = 'Test: Tour Steps';

function entityInfo(name: string, table: string, fields: string[]): EntityInfo {
  return new EntityInfo({
    ID: `id-${table}`, Name: name, BaseTable: table, BaseView: `vw${table}`, SchemaName: 'dbo', Status: 'Active',
    Fields: ['ID', ...fields].map((field) => ({ ID: `${table}-${field}`, Name: field, Type: 'nvarchar', IsPrimaryKey: field === 'ID', AllowsNull: field !== 'ID', AllowUpdateAPI: true, Status: 'Active' })),
  });
}
const infos = [entityInfo(TOUR, 'Tour', ['Name', 'Status']), entityInfo(STEP, 'TourStep', ['TourID', 'Title'])];

type Row = Record<string, unknown>;
/** The database: rows by entity and ID, and every write in order. */
const rows = new Map<string, Row>();
let writes: string[] = [];
const errors: string[] = [];

/** One loaded row, with BaseEntity's dirty tracking. */
class RowEntity {
  SkipEmbeddings = false;
  LatestResult = null;
  private original: Row;
  constructor(readonly EntityInfo: EntityInfo, private data: Row, private saved: boolean) {
    this.original = saved ? { ...data } : {};
  }
  get PrimaryKeys() { return [{ Name: 'ID' }]; }
  get PrimaryKey() { return { KeyValuePairs: [{ FieldName: 'ID', Value: this.data.ID }] }; }
  get IsSaved(): boolean { return this.saved; }
  get Dirty(): boolean { return Object.keys(this.GetChangesSinceLastSave()).length > 0; }
  Get(name: string): unknown { return this.data[name]; }
  Set(name: string, value: unknown): void { this.data[name] = value; }
  GetAll(): Row { return { ...this.data }; }
  NewRecord(): void { this.data = {}; }
  BindProvider(): void {}
  GetFieldByName(name: string) {
    return { Name: name, OldValue: this.original[name], IsUniqueIdentifier: false, EntityFieldInfo: { Type: 'nvarchar', CodeName: name } };
  }
  GetChangesSinceLastSave(): Row {
    return Object.fromEntries(Object.entries(this.data).filter(([name, value]) => this.original[name] !== value));
  }
  async Save(): Promise<boolean> {
    writes.push(`${this.EntityInfo.Name} ${String(this.data.ID)} ${JSON.stringify(this.GetChangesSinceLastSave())}`);
    rows.set(`${this.EntityInfo.Name}|${String(this.data.ID)}`, { ...this.data });
    this.original = { ...this.data };
    this.saved = true;
    return true;
  }
}

const host = {
  TransactionDepth: 0,
  PlatformKey: 'sqlserver',
  Entities: infos,
  async BeginTransaction() { this.TransactionDepth++; },
  async CommitTransaction() { this.TransactionDepth--; },
  async RollbackTransaction() { this.TransactionDepth--; },
  IsMetadataDatasetMember: () => false,
  RefreshWithinTransaction: async () => true,
  Refresh: async () => true,
  EntityByName: (name: string) => infos.find((info) => info.Name === name) ?? null,
  GetEntityObject: async (name: string) => new RowEntity(infos.find((info) => info.Name === name)!, {}, false),
};

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  class MockMetadata {
    static get Provider() { return host; }
    get Entities() { return infos; }
    EntityByName(name: string) { return host.EntityByName(name); }
    GetEntityObject(name: string) { return host.GetEntityObject(name); }
  }
  return { ...actual, Metadata: MockMetadata };
});
vi.mock('../lib/provider-utils', async () => {
  const actual = await vi.importActual<typeof import('../lib/provider-utils')>('../lib/provider-utils');
  return { ...actual, getDataProvider: () => host };
});
vi.mock('../lib/entity-subclass-guard', () => ({ DescribeMissingEntitySubclass: () => undefined, describeMissingEntitySubclass: () => undefined }));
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
  },
}));

import { PushService, type PushResult } from '../services/PushService';
import { SyncEngine } from '../lib/sync-engine';

describe('push with a later folder that sets fields again', () => {
  let root: string;
  let stepTitle: string;

  beforeEach(async () => {
    rows.clear();
    writes = [];
    stepTitle = 'Welcome';
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-push-later-'));
    await fs.outputJson(path.join(root, '.mj-sync.json'), { version: '1.0.0', push: { autoCreateMissingRecords: true }, directoryOrder: ['tours', 'publish'] });
    await fs.outputJson(path.join(root, 'tours', '.mj-sync.json'), { entity: TOUR, filePattern: '*.json' });
    await writePublish();
  });

  afterEach(async () => {
    expect(errors.splice(0)).toEqual([]);
    vi.restoreAllMocks();
    await fs.remove(root);
  });

  async function writePublish(overrides: unknown = [{ folder: 'tours', fields: ['Status'] }]): Promise<void> {
    await fs.outputJson(path.join(root, 'publish', '.mj-sync.json'), { entity: TOUR, filePattern: '*.json', overrides });
    await fs.outputJson(path.join(root, 'publish', 'publish.json'), [{ primaryKey: { ID: 't-1' }, fields: { Status: 'Active' } }]);
  }

  async function push(options: { dir?: string; dryRun?: boolean } = {}): Promise<PushResult> {
    // Push writes sync data back, so each run starts from the same file
    await fs.outputJson(path.join(root, 'tours', 'tours.json'), [{
      primaryKey: { ID: 't-1' },
      fields: { Name: 'Intro', Status: 'Draft' },
      relatedEntities: { [STEP]: [{ primaryKey: { ID: 's-1' }, fields: { TourID: '@parent:ID', Title: stepTitle } }] },
    }]);
    writes = [];
    const engine = new SyncEngine({} as UserInfo);
    vi.spyOn(engine, 'getEntityInfo').mockImplementation((name) => host.EntityByName(name));
    vi.spyOn(engine, 'getProvider').mockReturnValue(host as unknown as ReturnType<SyncEngine['getProvider']>);
    vi.spyOn(engine, 'loadEntity').mockImplementation(async (name, key) => {
      const row = rows.get(`${name}|${String(key.ID)}`);
      return row ? (new RowEntity(host.EntityByName(name)!, { ...row }, true) as unknown as BaseEntity) : null;
    });
    return new PushService(engine, {} as UserInfo).Push({ dir: root, ...options }, { onError: (message) => errors.push(message) });
  }

  const tourStatus = (): unknown => rows.get(`${TOUR}|t-1`)?.Status;

  it('writes nothing when the same files are pushed again', async () => {
    await push();
    expect(tourStatus()).toBe('Active');

    const second = await push();

    expect(writes).toEqual([]);
    expect(second).toMatchObject({ created: 0, updated: 0, errors: 0, changeLog: [] });
    expect(tourStatus()).toBe('Active');
  });

  it('saves a changed child while its parent is Draft, then sets the parent to Active again', async () => {
    await push();
    stepTitle = 'Hello';

    const second = await push();

    expect(writes).toEqual([
      `${TOUR} t-1 {"Status":"Draft"}`,
      `${STEP} s-1 {"Title":"Hello"}`,
      `${TOUR} t-1 {"Status":"Active"}`,
    ]);
    expect(second).toMatchObject({ updated: 3, unchanged: 0, errors: 0 });
    expect(second.changeLog).toHaveLength(3);
  });

  it('writes nothing in a dry run, and reports the same changes a push would make to the first folder', async () => {
    await push();
    stepTitle = 'Hello';

    const dryRun = await push({ dryRun: true });

    expect(writes).toEqual([]);
    expect(dryRun.changeLog.map((change) => change.entityName)).toEqual([TOUR, STEP]);
    expect(tourStatus()).toBe('Active');
  });

  it('sets the first folder\'s value when that folder is pushed alone', async () => {
    await push();

    await push({ dir: path.join(root, 'tours') });

    expect(tourStatus()).toBe('Draft');
  });

  it('sets the first folder\'s value when the row does not hold the later one', async () => {
    await push();
    rows.get(`${TOUR}|t-1`)!.Status = 'Archived';

    await push();

    expect(writes).toEqual([`${TOUR} t-1 {"Status":"Draft"}`, `${TOUR} t-1 {"Status":"Active"}`]);
  });

  it('ignores a malformed overrides entry', async () => {
    await writePublish({ folder: 'tours' });

    expect((await push()).errors).toBe(0);
    expect(tourStatus()).toBe('Active');
  });
});
