import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Transform } from 'node:stream';
import { CompositeKey, WellKnownUserSource } from '@memberjunction/core';
import type { EntityInfo, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import type { PageRecordsParams } from '@memberjunction/ai-vectors';

/** What the next PageRecordsByEntityID call answers: rows, or an error to throw. */
const pages = vi.hoisted((): Array<Record<string, unknown>[] | Error> => []);
const runViews = vi.hoisted(() => vi.fn());
const runView = vi.hoisted(() => vi.fn());

/* ------------------------------------------------------------------ */
/*  Hoisted mocks — same shape as entityVectorSyncExistenceRead.test.ts */
/* ------------------------------------------------------------------ */

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  class MockBaseSingleton<T> {
    private static _instances = new Map<string, unknown>();
    static getInstance<U>(): U {
      const key = this.name;
      if (!MockBaseSingleton._instances.has(key)) {
        MockBaseSingleton._instances.set(key, new (this as unknown as new () => U)());
      }
      return MockBaseSingleton._instances.get(key) as U;
    }
  }

  return {
    ...actual,
    RegisterClass: () => (_target: unknown) => {},
    RequiresSubclass: () => (_target: unknown) => {},
    OptionalKeyedSpecialization: () => (_target: unknown) => {},
    MJGlobal: { Instance: { ClassFactory: { GetRegistration: vi.fn(), CreateInstance: vi.fn() } } },
    BaseSingleton: MockBaseSingleton,
  };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    LogStatusEx: vi.fn(),
    Metadata: class { Entities = []; },
    RunView: class {},
    ValidationResult: class { Errors: unknown[] = []; get Success() { return this.Errors.length === 0; } },
  };
});

vi.mock('@memberjunction/core-entities', () => ({}));
vi.mock('@memberjunction/ai', () => ({}));
vi.mock('@memberjunction/ai-prompts', () => ({
  AIEmbeddingRunner: class {
    async RunEmbedding() {
      return { Success: true, Vectors: [] };
    }
  },
}));
vi.mock('@memberjunction/ai-vectordb', () => ({
  VectorDBBase: class { constructor(_k: string) {} },
}));
vi.mock('@memberjunction/ai-vectors', () => ({
  VectorBase: class {
    CurrentUser: unknown;
    Provider: unknown = undefined;
    get RunView() { return { RunViews: runViews, RunView: runView }; }
    /** Tests set this to stand in for the metadata provider `super.Metadata` returns. */
    TestMetadata: unknown = {};
    get Metadata() { return this.TestMetadata; }
    protected CanUseKeysetPagination(): boolean {
      return false;
    }
    protected async PageRecordsByEntityID<T>(_params: PageRecordsParams): Promise<T[]> {
      const next = pages.shift() ?? [];
      if (next instanceof Error) throw next;
      return next as T[];
    }
  },
}));
vi.mock('@memberjunction/aiengine', () => ({
  AIEngine: { Instance: { Config: vi.fn(), GetProviderIndexName: () => 'members-index' } },
}));
vi.mock('@memberjunction/templates', () => ({
  TemplateEngineServer: {
    Instance: { Config: vi.fn(), Templates: [{ ID: 'T1', Content: [{ TemplateText: '{{ Name }}' }] }], SetupNunjucks: vi.fn() },
  },
}));
vi.mock('@memberjunction/templates-base-types', () => ({}));

import type { MJEntityDocumentEntity, MJTemplateEntityExtended, MJVectorIndexEntity } from '@memberjunction/core-entities';
import { EntityVectorSyncer, ShouldPruneAfterRun } from '../models/entityVectorSync';
import { PagedRecords } from '../models/PagedRecords';
import type { EmbeddingData, TemplateParamData, VectorizeEntityParams, VectorizeEntityResponse } from '../generic/vectorSync.types';
import type { RecordDocumentVectorTarget } from '../models/entityRecordDocumentPruner';

const USER = { ID: 'u1' } as UserInfo;
const SYSTEM_USER = { ID: 'sys-1', Email: 'system@mj.local' } as UserInfo;
const ENTITY = {
  ID: 'E1',
  Name: 'Members',
  FirstPrimaryKey: { Name: 'ID' },
  PrimaryKeys: [{ Name: 'ID' }],
} as unknown as EntityInfo;
const MD = { ConfigData: { MJCoreSchemaName: '__mj' } } as unknown as IMetadataProvider;
const DOC = { ID: 'D1', EntityID: 'E1', Name: 'Members search', Configuration: null } as unknown as MJEntityDocumentEntity;

type PagingState = { SeenRecordIDs: Set<string>; Completed: boolean };

interface DataPagingSeam {
  startDataPaging(
    dataStream: PagedRecords, params: VectorizeEntityParams, md: IMetadataProvider, entity: EntityInfo,
    template: MJTemplateEntityExtended, vectorIndexEntity: MJVectorIndexEntity, entityDocument: MJEntityDocumentEntity,
    pageSize: number, runContext?: unknown, pagingState?: PagingState
  ): void;
}

class TestableSyncer extends EntityVectorSyncer {
  /** Keyset paging for the cursor-halt tests; offset paging otherwise. */
  public Keyset = false;
  protected override CanUseKeysetPagination(): boolean {
    return this.Keyset;
  }
  public async page(pageSize: number): Promise<PagingState> {
    const state: PagingState = { SeenRecordIDs: new Set(), Completed: false };
    const stream = new PagedRecords();
    const ended = new Promise<void>((resolve) => stream.on('end', () => resolve()));
    stream.resume();
    (this as unknown as DataPagingSeam).startDataPaging(
      stream, { entityID: 'E1' } as VectorizeEntityParams, MD, ENTITY,
      { Content: [{ TemplateText: 't' }] } as unknown as MJTemplateEntityExtended,
      { ID: 'VI1' } as MJVectorIndexEntity, DOC, pageSize, undefined, state
    );
    await ended;
    return state;
  }
  protected override async GetRelatedTemplateDataForBatch(): Promise<TemplateParamData[]> {
    return [];
  }
  protected override async GetTemplateData(_e: EntityInfo, record: Record<string, unknown>): Promise<Record<string, unknown>> {
    return { ...record };
  }
  public Upsert(batch: EmbeddingData[]): Promise<void> {
    return this.UpsertEntityRecordDocumentBatch(batch, USER);
  }
  public Prune(seen: Set<string>, target: RecordDocumentVectorTarget): Promise<number> {
    return this.PruneOrphanedRecordDocuments(DOC, seen, target, USER);
  }
}

describe('ShouldPruneAfterRun', () => {
  it('prunes after a completed whole-document run', () => {
    expect(ShouldPruneAfterRun({}, { Completed: true }, undefined)).toBe(true);
    expect(ShouldPruneAfterRun({}, { Completed: true }, true)).toBe(true);
  });

  it('does not prune a list run, a filtered subset run (extraFilter), an offset run, a run whose paging stopped early, or when opted out', () => {
    expect(ShouldPruneAfterRun({ listID: 'L1' }, { Completed: true }, undefined)).toBe(false);
    expect(ShouldPruneAfterRun({ extraFilter: "ID IN ('r1')" }, { Completed: true }, undefined)).toBe(false);
    expect(ShouldPruneAfterRun({ StartingOffset: 2 }, { Completed: true }, undefined)).toBe(false);
    expect(ShouldPruneAfterRun({}, { Completed: false }, undefined)).toBe(false);
    expect(ShouldPruneAfterRun({}, { Completed: true }, false)).toBe(false);
  });
});

describe('the paging loop records what a run saw', () => {
  beforeEach(() => { pages.length = 0; });

  it('collects every paged RecordID and marks a run that reached the last page complete', async () => {
    pages.push([{ ID: 'r1' }, { ID: 'r2' }], [{ ID: 'r3' }]);
    const state = await new TestableSyncer().page(2);
    expect([...state.SeenRecordIDs].sort()).toEqual(['r1', 'r2', 'r3']);
    expect(state.Completed).toBe(true);
  });

  it('leaves a run whose keyset cursor met a null key incomplete', async () => {
    pages.push([{ ID: 'r1' }, { ID: null }], [{ ID: 'r3' }]);
    const syncer = new TestableSyncer();
    syncer.Keyset = true;
    const state = await syncer.page(2);
    expect(state.Completed).toBe(false);
    expect(state.SeenRecordIDs.has('r3')).toBe(false);
  });

  it('leaves a run whose keyset cursor did not advance incomplete', async () => {
    pages.push([{ ID: 'r1' }, { ID: 'r2' }], [{ ID: 'r1' }, { ID: 'r2' }], [{ ID: 'r3' }]);
    const syncer = new TestableSyncer();
    syncer.Keyset = true;
    const state = await syncer.page(2);
    expect(state.Completed).toBe(false);
    expect(state.SeenRecordIDs.has('r3')).toBe(false);
  });

  it('leaves a run whose paging failed incomplete, so it does not prune', async () => {
    pages.push([{ ID: 'r1' }, { ID: 'r2' }], new Error('database went away'));
    const state = await new TestableSyncer().page(2);
    expect(state.SeenRecordIDs.size).toBe(2);
    expect(state.Completed).toBe(false);
  });
});

describe('PruneOrphanedRecordDocuments', () => {
  beforeEach(() => {
    runView.mockReset();
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u === SYSTEM_USER);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the whole document past the cache, confirms unseen records as the system user, and removes confirmed orphans', async () => {
    runView.mockImplementation(async (params: RunViewParams) => {
      if (params.EntityName === 'Members') {
        return { Success: true, Results: [] };
      }
      return {
        Success: true,
        Results: [
          { ID: 'a', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date() },
          { ID: 'b', RecordID: 'gone', VectorID: 'v2', __mj_UpdatedAt: new Date() },
        ],
      };
    });
    const deleted: string[] = [];
    const syncer = new TestableSyncer();
    const erd = { Name: 'MJ: Entity Record Documents', GetUserPermisions: () => ({ CanDelete: true }), GetEffectiveRowFilterWhereClause: () => '' };
    syncer.Provider = {
      Entities: [ENTITY, erd],
      EntityByName: (name: string) => name.trim().toLowerCase() === erd.Name.toLowerCase() ? erd : undefined,
      GetEntityObject: async () => {
        let id = '';
        return { Load: async (k: string) => { id = k; return true; }, Delete: async () => { deleted.push(id); return true; } };
      },
    } as unknown as IMetadataProvider;
    const vectorDB = { IsReadOnly: false, DeleteRecords: vi.fn(async () => ({ success: true, message: '', data: null })) };

    const pruned = await syncer.Prune(new Set(['r1']), { VectorDB: vectorDB as unknown as RecordDocumentVectorTarget['VectorDB'] });

    const erdCallParams = runView.mock.calls[0][0] as RunViewParams;
    expect(erdCallParams.IgnoreMaxRows).toBe(true);
    expect(erdCallParams.BypassCache).toBe(true);
    expect(erdCallParams.ExtraFilter).toBe("EntityDocumentID='D1'");

    const confirmCall = runView.mock.calls[1];
    expect(confirmCall[0]).toMatchObject({
      EntityName: 'Members',
      ExtraFilter: "ID IN ('gone')",
      Fields: ['ID'],
      IgnoreMaxRows: true,
      BypassCache: true,
    });
    expect(confirmCall[1]).toBe(SYSTEM_USER);

    expect(pruned).toBe(1);
    expect(deleted).toEqual(['b']);
    expect(vectorDB.DeleteRecords.mock.calls[0][0]).toEqual([{ id: 'v2', values: [] }]);
  });

  it('keeps unseen records that still exist when confirmed as the system user (PreRunView narrowing)', async () => {
    runView.mockImplementation(async (params: RunViewParams) => {
      if (params.EntityName === 'Members') {
        return { Success: true, Results: [{ ID: 'other-tenant' }] };
      }
      return {
        Success: true,
        Results: [
          { ID: 'a', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date() },
          { ID: 'b', RecordID: 'other-tenant', VectorID: 'v-other', __mj_UpdatedAt: new Date() },
          { ID: 'c', RecordID: 'gone', VectorID: 'v-gone', __mj_UpdatedAt: new Date() },
        ],
      };
    });
    const deleted: string[] = [];
    const syncer = new TestableSyncer();
    const erd = { Name: 'MJ: Entity Record Documents', GetUserPermisions: () => ({ CanDelete: true }), GetEffectiveRowFilterWhereClause: () => '' };
    syncer.Provider = {
      Entities: [ENTITY, erd],
      EntityByName: (name: string) => name.trim().toLowerCase() === erd.Name.toLowerCase() ? erd : undefined,
      GetEntityObject: async () => {
        let id = '';
        return { Load: async (k: string) => { id = k; return true; }, Delete: async () => { deleted.push(id); return true; } };
      },
    } as unknown as IMetadataProvider;
    const vectorDB = { IsReadOnly: false, DeleteRecords: vi.fn(async () => ({ success: true, message: '', data: null })) };

    const pruned = await syncer.Prune(new Set(['r1']), { VectorDB: vectorDB as unknown as RecordDocumentVectorTarget['VectorDB'] });

    expect(pruned).toBe(1);
    expect(deleted).toEqual(['c']);
    expect(vectorDB.DeleteRecords.mock.calls[0][0]).toEqual([{ id: 'v-gone', values: [] }]);
  });

  it('fails closed and keeps unseen records when the system user is unavailable or the confirm read fails', async () => {
    const deleted: string[] = [];
    const syncer = new TestableSyncer();
    const erd = { Name: 'MJ: Entity Record Documents', GetUserPermisions: () => ({ CanDelete: true }), GetEffectiveRowFilterWhereClause: () => '' };
    syncer.Provider = {
      Entities: [ENTITY, erd],
      EntityByName: (name: string) => name.trim().toLowerCase() === erd.Name.toLowerCase() ? erd : undefined,
      GetEntityObject: async () => {
        let id = '';
        return { Load: async (k: string) => { id = k; return true; }, Delete: async () => { deleted.push(id); return true; } };
      },
    } as unknown as IMetadataProvider;
    const vectorDB = { IsReadOnly: false, DeleteRecords: vi.fn(async () => ({ success: true, message: '', data: null })) };

    // Case 1: system user unavailable
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
    runView.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'a', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date() },
        { ID: 'b', RecordID: 'gone', VectorID: 'v2', __mj_UpdatedAt: new Date() },
      ],
    });
    const prunedNoSys = await syncer.Prune(new Set(['r1']), { VectorDB: vectorDB as unknown as RecordDocumentVectorTarget['VectorDB'] });
    expect(prunedNoSys).toBe(0);
    expect(deleted).toEqual([]);
    expect(vectorDB.DeleteRecords).not.toHaveBeenCalled();

    // Case 2: confirm read returns Success: false
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    runView.mockImplementation(async (params: RunViewParams) => {
      if (params.EntityName === 'Members') {
        return { Success: false, ErrorMessage: 'timeout', Results: [] };
      }
      return {
        Success: true,
        Results: [
          { ID: 'a', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date() },
          { ID: 'b', RecordID: 'gone', VectorID: 'v2', __mj_UpdatedAt: new Date() },
        ],
      };
    });
    const prunedFailedConfirm = await syncer.Prune(new Set(['r1']), { VectorDB: vectorDB as unknown as RecordDocumentVectorTarget['VectorDB'] });
    expect(prunedFailedConfirm).toBe(0);
    expect(deleted).toEqual([]);
    expect(vectorDB.DeleteRecords).not.toHaveBeenCalled();
  });

  it('confirms composite-key unseen records using their multi-column WHERE clause', async () => {
    const compositeEntity = {
      ID: 'E-COMP',
      Name: 'OrderLines',
      FirstPrimaryKey: { Name: 'OrderID' },
      PrimaryKeys: [{ Name: 'OrderID' }, { Name: 'LineNo' }],
    } as unknown as EntityInfo;
    const compositeDoc = { ID: 'D-COMP', EntityID: 'E-COMP', Name: 'OrderLines search', Configuration: null } as unknown as MJEntityDocumentEntity;
    runView.mockImplementation(async (params: RunViewParams) => {
      if (params.EntityName === 'OrderLines') {
        return { Success: true, Results: [{ OrderID: '10', LineNo: '2' }] };
      }
      return {
        Success: true,
        Results: [
          { ID: 'a', RecordID: 'OrderID|10||LineNo|1', VectorID: 'v1', __mj_UpdatedAt: new Date() },
          { ID: 'b', RecordID: 'OrderID|10||LineNo|2', VectorID: 'v2', __mj_UpdatedAt: new Date() },
          { ID: 'c', RecordID: 'OrderID|10||LineNo|3', VectorID: 'v3', __mj_UpdatedAt: new Date() },
        ],
      };
    });
    const deleted: string[] = [];
    const syncer = new TestableSyncer();
    const erd = { Name: 'MJ: Entity Record Documents', GetUserPermisions: () => ({ CanDelete: true }), GetEffectiveRowFilterWhereClause: () => '' };
    syncer.Provider = {
      Entities: [compositeEntity, erd],
      EntityByName: (name: string) => name.trim().toLowerCase() === erd.Name.toLowerCase() ? erd : undefined,
      GetEntityObject: async () => {
        let id = '';
        return { Load: async (k: string) => { id = k; return true; }, Delete: async () => { deleted.push(id); return true; } };
      },
    } as unknown as IMetadataProvider;
    const vectorDB = { IsReadOnly: false, DeleteRecords: vi.fn(async () => ({ success: true, message: '', data: null })) };

    const pruned = await (syncer as unknown as {
      PruneOrphanedRecordDocuments(d: MJEntityDocumentEntity, s: Set<string>, t: RecordDocumentVectorTarget, u: UserInfo): Promise<number>;
    }).PruneOrphanedRecordDocuments(
      compositeDoc,
      new Set(['OrderID|10||LineNo|1']),
      { VectorDB: vectorDB as unknown as RecordDocumentVectorTarget['VectorDB'] },
      USER,
    );

    const confirmCall = runView.mock.calls.find(([p]) => (p as RunViewParams).EntityName === 'OrderLines');
    expect(confirmCall).toBeDefined();
    expect((confirmCall![0] as RunViewParams).ExtraFilter).toBe("(OrderID='10' AND LineNo='2') OR (OrderID='10' AND LineNo='3')");
    expect((confirmCall![0] as RunViewParams).Fields).toEqual(['OrderID', 'LineNo']);
    expect(confirmCall![1]).toBe(SYSTEM_USER);
    expect(pruned).toBe(1);
    expect(deleted).toEqual(['c']);
    expect(vectorDB.DeleteRecords.mock.calls[0][0]).toEqual([{ id: 'v3', values: [] }]);
  });

  it('removes nothing and does not throw when the read fails', async () => {
    runView.mockResolvedValue({ Success: false, ErrorMessage: 'boom', Results: [] });
    await expect(new TestableSyncer().Prune(new Set(), { VectorDB: null })).resolves.toBe(0);
  });
});

describe('UpsertEntityRecordDocumentBatch with duplicate rows for one record', () => {
  it('keeps the newest row for the save and removes the others', async () => {
    const older = { ID: 'old', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date('2026-01-01') };
    const newer = { ID: 'new', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date('2026-02-01') };
    runViews.mockResolvedValueOnce([{ Success: true, Results: [older, newer] }]);
    const deleted: string[] = [];
    const syncer = new TestableSyncer();
    const erd = { Name: 'MJ: Entity Record Documents', GetUserPermisions: () => ({ CanDelete: true }), GetEffectiveRowFilterWhereClause: () => '' };
    const md = {
      Entities: [erd],
      EntityByName: (name: string) => name.trim().toLowerCase() === erd.Name.toLowerCase() ? erd : undefined,
      GetEntityObject: async () => {
        let id = '';
        return { Load: async (k: string) => { id = k; return true; }, Delete: async () => { deleted.push(id); return true; } };
      },
    };
    (syncer as unknown as { TestMetadata: unknown }).TestMetadata = md;
    const save = vi.fn(async () => undefined);
    (syncer as unknown as { saveEntityRecordDocument: typeof save }).saveEntityRecordDocument = save;

    await syncer.Upsert([{ __mj_recordID: 'r1', EntityDocument: { EntityID: 'E1', ID: 'D1' } } as unknown as EmbeddingData]);

    expect(deleted).toEqual(['old']);
    expect((save.mock.calls[0] as unknown[])[1]).toBe(newer);
  });

  it('keeps the duplicates when the user cannot delete Entity Record Documents', async () => {
    const older = { ID: 'old', RecordID: 'r1', VectorID: 'v1', __mj_UpdatedAt: new Date('2026-01-01') };
    const newer = { ID: 'new', RecordID: 'r1', VectorID: 'v2', __mj_UpdatedAt: new Date('2026-02-01') };
    runViews.mockResolvedValueOnce([{ Success: true, Results: [older, newer] }]);
    const deleted: string[] = [];
    const syncer = new TestableSyncer();
    const erd = { Name: 'MJ: Entity Record Documents', GetUserPermisions: () => ({ CanDelete: false }), GetEffectiveRowFilterWhereClause: () => '' };
    const md = {
      Entities: [erd],
      EntityByName: (name: string) => name.trim().toLowerCase() === erd.Name.toLowerCase() ? erd : undefined,
      GetEntityObject: async () => ({ Load: async () => true, Delete: async () => { deleted.push('x'); return true; } }),
    };
    (syncer as unknown as { TestMetadata: unknown }).TestMetadata = md;
    const save = vi.fn(async () => undefined);
    (syncer as unknown as { saveEntityRecordDocument: typeof save }).saveEntityRecordDocument = save;

    await syncer.Upsert([{ __mj_recordID: 'r1', EntityDocument: { EntityID: 'E1', ID: 'D1' } } as unknown as EmbeddingData]);

    expect(deleted).toEqual([]);
    expect((save.mock.calls[0] as unknown[])[1]).toBe(newer);
  });
});

describe('one run per entity document per process', () => {
  it('a second run of the same document waits for the first', async () => {
    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const syncer = new TestableSyncer();
    let calls = 0;
    (syncer as unknown as { vectorizeEntityRun: () => Promise<VectorizeEntityResponse> }).vectorizeEntityRun = async () => {
      const n = ++calls;
      order.push(`start ${n}`);
      if (n === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
      order.push(`end ${n}`);
      return { success: true, status: 'Complete', errorMessage: '' };
    };

    const first = syncer.VectorizeEntity({ entityID: 'E1', entityDocumentID: 'DOC-X' }, USER);
    const second = syncer.VectorizeEntity({ entityID: 'E1', entityDocumentID: 'doc-x' }, USER);
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['start 1']);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('runs of different documents do not wait for each other', async () => {
    const syncer = new TestableSyncer();
    let running = 0;
    let maxRunning = 0;
    (syncer as unknown as { vectorizeEntityRun: () => Promise<VectorizeEntityResponse> }).vectorizeEntityRun = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return { success: true, status: 'Complete', errorMessage: '' };
    };
    await Promise.all([
      syncer.VectorizeEntity({ entityID: 'E1', entityDocumentID: 'A' }, USER),
      syncer.VectorizeEntity({ entityID: 'E1', entityDocumentID: 'B' }, USER),
    ]);
    expect(maxRunning).toBe(2);
  });
});

describe('VectorizeRecords partial-subset runs never prune', () => {
  it('passes extraFilter to VectorizeEntity so ShouldPruneAfterRun returns false', async () => {
    const syncer = new EntityVectorSyncer();
    const capturedParams: VectorizeEntityParams[] = [];
    vi.spyOn(syncer, 'VectorizeEntity').mockImplementation(async (params) => {
      capturedParams.push(params);
      return { success: true, status: 'Complete', errorMessage: '' };
    });

    await syncer.VectorizeRecords(
      'E1',
      [CompositeKey.FromKeyValuePair('ID', 'r1'), CompositeKey.FromKeyValuePair('ID', 'r2')],
      USER,
      'D1',
    );

    expect(capturedParams).toHaveLength(1);
    expect(capturedParams[0].extraFilter).toBeTruthy();
    expect(ShouldPruneAfterRun(capturedParams[0], { Completed: true }, true)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/*  The orphan prune through VectorizeEntity                           */
/* ------------------------------------------------------------------ */

type Permissions = { canDelete: boolean; sourceReadFilter?: string; erdDeleteFilter?: string };

type RunFixtureOptions = {
  /** Override `params.entityID` passed to `VectorizeEntity` (defaults to `'E1'`, matching the document). */
  requestEntityID?: string;
  /** Optional `EntityDocument.Configuration` JSON string (e.g. `recordFilter.extraFilter`). */
  docConfiguration?: string | null;
  /** Rows returned when the system-user confirm read queries `'Members'`. Defaults to `[]`. */
  confirmPresentRows?: Record<string, unknown>[];
  /** Override stored ERD rows returned for `'MJ: Entity Record Documents'`. */
  storedRows?: Array<{ ID: string; RecordID: string; VectorID: string | null; __mj_UpdatedAt: Date }>;
  /** Override the caller passed to `VectorizeEntity` (defaults to `USER`). */
  callerUser?: UserInfo;
};

/** A pass-through stage standing in for render/embed and the vector upsert. */
function passThrough(): Transform {
  return new Transform({ objectMode: true, transform(chunk, _e, cb) { cb(null, chunk); } });
}

/**
 * A syncer whose run pages `r1` and `r2`, with stored Entity Record Documents for `r1` and the
 * orphan `gone`. Everything outside the paging loop, the permission checks and the prune is stubbed.
 */
function runFixture(
  perms: Permissions,
  onPage?: (syncer: EntityVectorSyncer, pageIndex: number) => void,
  options?: RunFixtureOptions,
) {
  pages.length = 0;
  pages.push([{ ID: 'r1' }, { ID: 'r2' }], []);
  runView.mockReset();
  runView.mockImplementation(async (params: RunViewParams, contextUser?: UserInfo) => {
    if (params.EntityName === 'Members') {
      // Confirm read runs as SYSTEM_USER with IgnoreMaxRows: true; paging runs with MaxRows.
      if (contextUser === SYSTEM_USER && params.IgnoreMaxRows) {
        return { Success: true, Results: options?.confirmPresentRows ?? [] };
      }
      const next = pages.shift() ?? [];
      if (next instanceof Error) throw next;
      return { Success: true, Results: next };
    }
    if (params.EntityName === 'OtherEntity') {
      return { Success: true, Results: [] };
    }
    return {
      Success: true,
      Results: options?.storedRows ?? [
        { ID: 'erd-r1', RecordID: 'r1', VectorID: 'v-r1', __mj_UpdatedAt: new Date() },
        { ID: 'erd-gone', RecordID: 'gone', VectorID: 'v-gone', __mj_UpdatedAt: new Date() },
      ],
    };
  });

  const source = {
    ID: 'E1', Name: 'Members', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }],
    GetEffectiveRowFilterWhereClause: vi.fn(() => perms.sourceReadFilter ?? ''),
  };
  const otherEntity = {
    ID: 'E2', Name: 'OtherEntity', FirstPrimaryKey: { Name: 'ID' }, PrimaryKeys: [{ Name: 'ID' }],
    GetEffectiveRowFilterWhereClause: vi.fn(() => ''),
  };
  const erd = {
    Name: 'MJ: Entity Record Documents',
    GetUserPermisions: () => ({ CanDelete: perms.canDelete }),
    GetEffectiveRowFilterWhereClause: vi.fn(() => perms.erdDeleteFilter ?? ''),
  };
  const deleted: string[] = [];
  const entities = [source, otherEntity, erd];
  const provider = {
    Entities: entities,
    EntityByName: (name: string) => entities.find(e => e.Name.toLowerCase() === name.trim().toLowerCase()),
    ConfigData: { MJCoreSchemaName: '__mj' },
    GetEntityObject: async () => {
      let id = '';
      return { Load: async (k: string) => { id = k; return true; }, Delete: async () => { deleted.push(id); return true; } };
    },
  };
  const vectorDB = { IsReadOnly: false, DeleteRecords: vi.fn(async () => ({ success: true, message: '', data: null })) };
  const upsertTargets: unknown[] = [];

  class RunSyncer extends TestableSyncer {
    private pageIndex = 0;
    protected override async GetRelatedTemplateDataForBatch(): Promise<TemplateParamData[]> {
      onPage?.(this, this.pageIndex++);
      return [];
    }
    protected override async UpsertEntityRecordDocumentBatch(_b: EmbeddingData[], _u: UserInfo, target?: RecordDocumentVectorTarget): Promise<void> {
      upsertTargets.push(target);
    }
  }
  const syncer = new RunSyncer();
  syncer.Provider = provider as unknown as IMetadataProvider;
  Object.assign(syncer as unknown as Record<string, unknown>, {
    GetEntityDocument: async () => ({
      ID: 'D1',
      Name: 'Members search',
      EntityID: 'E1',
      TemplateID: 'T1',
      Configuration: options?.docConfiguration ?? null,
    }),
    getVectorIndexForEntityDocument: () => ({ ID: 'VI1', Name: 'Members', ProviderConfig: null }),
    GetVectorDatabaseAndEmbeddingClassByEntityDocumentID: async () => ({ vectorDB, embeddingRunner: {}, aiModelID: 'm1', embeddingModelAPIName: 'embed' }),
    ResolveIndexDimensions: async () => null,
    ValidateTemplateContextParamAlignment: () => true,
    createVectorCreator: passThrough,
    createVectorUpserter: passThrough,
  });
  const caller = options?.callerUser ?? USER;
  const run = (): Promise<VectorizeEntityResponse> =>
    syncer.VectorizeEntity({ entityID: options?.requestEntityID ?? 'E1', entityDocumentID: 'D1', listBatchCount: 2 }, caller);
  return { syncer, run, deleted, vectorDB, upsertTargets, source, otherEntity, erd };
}

describe('VectorizeEntity runs the prune permission check', () => {
  beforeEach(() => {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u === SYSTEM_USER);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a user who may delete and reads the whole entity prunes the orphan and its vector', async () => {
    const { run, deleted, vectorDB } = runFixture({ canDelete: true });
    const response = await run();
    expect(response.prunedRecords).toBe(1);
    expect(response.pruneSkippedReason).toBeUndefined();
    expect(deleted).toEqual(['erd-gone']);
    expect(vectorDB.DeleteRecords).toHaveBeenCalledWith([{ id: 'v-gone', values: [] }], 'members-index', undefined);
  });

  it('rejects a mismatched entityID before paging or pruning', async () => {
    const { run, deleted, vectorDB } = runFixture({ canDelete: true }, undefined, { requestEntityID: 'E2' });
    await expect(run()).rejects.toThrow(/Entity ID mismatch/i);
    expect(deleted).toEqual([]);
    expect(vectorDB.DeleteRecords).not.toHaveBeenCalled();
    expect(runView).not.toHaveBeenCalled();
  });

  it('confirms unseen records as the system user with the document filter so PreRunView-hidden records are kept', async () => {
    const docConfiguration = JSON.stringify({ recordFilter: { extraFilter: "Status='Active'" } });
    const { run, deleted, vectorDB } = runFixture({ canDelete: true }, undefined, {
      docConfiguration,
      confirmPresentRows: [{ ID: 'other-tenant' }],
      storedRows: [
        { ID: 'erd-r1', RecordID: 'r1', VectorID: 'v-r1', __mj_UpdatedAt: new Date() },
        { ID: 'erd-other-tenant', RecordID: 'other-tenant', VectorID: 'v-other', __mj_UpdatedAt: new Date() },
        { ID: 'erd-gone', RecordID: 'gone', VectorID: 'v-gone', __mj_UpdatedAt: new Date() },
      ],
    });

    const response = await run();

    const confirmCall = runView.mock.calls.find(
      ([p, u]) => (p as RunViewParams).EntityName === 'Members' && u === SYSTEM_USER && (p as RunViewParams).IgnoreMaxRows === true
    );
    expect(confirmCall).toBeDefined();
    expect((confirmCall![0] as RunViewParams).ExtraFilter).toBe("(ID IN ('other-tenant','gone')) AND (Status='Active')");
    expect(response.prunedRecords).toBe(1);
    expect(deleted).toEqual(['erd-gone']);
    expect(vectorDB.DeleteRecords).toHaveBeenCalledWith([{ id: 'v-gone', values: [] }], 'members-index', undefined);
  });

  it('skips the confirm read when the run itself executed as the system user', async () => {
    const { run, deleted } = runFixture({ canDelete: true }, undefined, { callerUser: SYSTEM_USER });
    const response = await run();
    expect(response.prunedRecords).toBe(1);
    expect(deleted).toEqual(['erd-gone']);
    const confirmCalls = runView.mock.calls.filter(
      ([p]) => (p as RunViewParams).EntityName === 'Members' && (p as RunViewParams).IgnoreMaxRows === true
    );
    expect(confirmCalls).toHaveLength(0);
  });

  it('a user without Delete on Entity Record Documents removes nothing and the response says why', async () => {
    const { run, deleted, vectorDB } = runFixture({ canDelete: false });
    const response = await run();
    expect(response.prunedRecords).toBe(0);
    expect(response.pruneSkippedReason).toMatch(/cannot delete/);
    expect(deleted).toEqual([]);
    expect(vectorDB.DeleteRecords).not.toHaveBeenCalled();
    expect(runView.mock.calls.some(([p]) => (p as RunViewParams).EntityName === 'MJ: Entity Record Documents')).toBe(false);
  });

  it('a user whose reads of the source entity are row-filtered removes nothing', async () => {
    const { run, deleted, vectorDB, source } = runFixture({ canDelete: true, sourceReadFilter: "(OwnerID='u1')" });
    const response = await run();
    expect(source.GetEffectiveRowFilterWhereClause).toHaveBeenCalledWith(USER, 'Read', '');
    expect(response.pruneSkippedReason).toMatch(/row-filtered/);
    expect(deleted).toEqual([]);
    expect(vectorDB.DeleteRecords).not.toHaveBeenCalled();
  });

  it('a user whose deletes of Entity Record Documents are row-filtered removes nothing', async () => {
    const { run, deleted, vectorDB } = runFixture({ canDelete: true, erdDeleteFilter: "(CreatedByUserID='u1')" });
    const response = await run();
    expect(response.pruneSkippedReason).toMatch(/row-filtered/);
    expect(deleted).toEqual([]);
    expect(vectorDB.DeleteRecords).not.toHaveBeenCalled();
  });

  it('reads every page as the run\'s own user even when another run replaces CurrentUser on the syncer', async () => {
    const other = { ID: 'u2' } as UserInfo;
    const { run, deleted } = runFixture({ canDelete: true }, (syncer, pageIndex) => {
      // Another run on the same syncer replaces CurrentUser after the first page.
      if (pageIndex === 0) syncer.CurrentUser = other;
    });
    const response = await run();
    const pageCalls = runView.mock.calls.filter(
      ([p]) => (p as RunViewParams).EntityName === 'Members' && !(p as RunViewParams).IgnoreMaxRows
    );
    expect(pageCalls.length).toBeGreaterThanOrEqual(2);
    for (const [, contextUser] of pageCalls) {
      expect(contextUser).toBe(USER);
    }
    expect(response.prunedRecords).toBe(1);
    expect(response.pruneSkippedReason).toBeUndefined();
    expect(deleted).toEqual(['erd-gone']);
  });

  it('removes through the run\'s own vector target even when another run replaces the syncer\'s', async () => {
    const otherDB = { IsReadOnly: false, DeleteRecords: vi.fn(async () => ({ success: true, message: '', data: null })) };
    const { run, vectorDB, upsertTargets } = runFixture({ canDelete: true }, (syncer) => {
      (syncer as unknown as { _vectorTarget: RecordDocumentVectorTarget })._vectorTarget = { VectorDB: otherDB as unknown as RecordDocumentVectorTarget['VectorDB'] };
    });
    await run();
    expect(vectorDB.DeleteRecords).toHaveBeenCalledTimes(1);
    expect(otherDB.DeleteRecords).not.toHaveBeenCalled();
    expect((upsertTargets[0] as RecordDocumentVectorTarget).VectorDB).toBe(vectorDB);
  });
});
