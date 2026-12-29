import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IsColocatedVectorHost } from '@memberjunction/ai-vectordb';
import { CompositeKey, type IMetadataProvider } from '@memberjunction/core';
import type { PageRecordsParams } from '../generic/VectorCore.types';

const { mockRunView, mockRunViews, mockEntities, mockModels, mockVectorDBs, mockProvider } = vi.hoisted(() => {
  const mockRunView = vi.fn();
  const mockRunViews = vi.fn();
  const mockEntities = [
    { ID: 'entity-1', Name: 'MJTestEntity', FirstPrimaryKey: { Name: 'ID', NeedsQuotes: true } },
    { ID: 'entity-sized-pk', Name: 'MJSizedKey', FirstPrimaryKey: { Name: 'Code', Type: 'NVarChar(255)' }, PrimaryKeys: [{ Name: 'Code' }] },
    { ID: 'entity-scaled-pk', Name: 'MJScaledKey', FirstPrimaryKey: { Name: 'Amount', Type: ' decimal (10, 2) ' }, PrimaryKeys: [{ Name: 'Amount' }] },
    { ID: 'entity-xml-pk', Name: 'MJXmlKey', FirstPrimaryKey: { Name: 'Doc', Type: 'xml' }, PrimaryKeys: [{ Name: 'Doc' }] },
    { ID: 'entity-odd-pk', Name: 'MJOddKey', FirstPrimaryKey: { Name: 'Odd', Type: 'int(1)x)' }, PrimaryKeys: [{ Name: 'Odd' }] },
  ];
  const mockModels: Array<{ ID: string; AIModelType: string; DriverClass: string; Name?: string; PowerRank?: number | null; IsActive?: boolean }> = [
    { ID: 'model-1', AIModelType: 'Embeddings', DriverClass: 'TestDriver' },
    { ID: 'model-2', AIModelType: 'LLM', DriverClass: 'TestLLM' },
  ];
  const mockVectorDBs = [
    { ID: 'vdb-1', ClassKey: 'TestVectorDB' },
  ];
  const mockProvider = {
    Entities: mockEntities,
    CurrentUser: { ID: 'user-1', Email: 'test@test.com' },
    EntityByID: (id: string) => mockEntities.find(e => e.ID === id),
    ColocatedDialect: 'sqlserver',
    ColocatedSchema: '__mj',
    RunColocatedSQL: vi.fn(),
  };
  return { mockRunView, mockRunViews, mockEntities, mockModels, mockVectorDBs, mockProvider };
});

vi.mock('@memberjunction/core', () => {
  class MockMetadata {
    Entities = mockEntities;
    CurrentUser = { ID: 'user-1', Email: 'test@test.com' };
    EntityByID(id: string) { return mockEntities.find(e => e.ID === id); }
    static get Provider() { return mockProvider; }
  }
  class MockRunViewClass {
    RunView = mockRunView;
    RunViews = mockRunViews;
    static FromMetadataProvider = vi.fn().mockImplementation(() => new MockRunViewClass());
  }
  return {
    Metadata: MockMetadata,
    RunView: MockRunViewClass,
    CompositeKey: class {
      constructor(public KeyValuePairs: Array<{ FieldName: string; Value: string }>) {}
      Values() { return this.KeyValuePairs.map(p => p.Value).join(','); }
      ToString() { return this.KeyValuePairs.map(p => `${p.FieldName}=${p.Value}`).join(', '); }
    },
    UserInfo: vi.fn(),
    BaseEntity: vi.fn(),
    EntityInfo: vi.fn(),
    RunViewResult: vi.fn(),
    LogError: vi.fn(),
  };
});

vi.mock('@memberjunction/aiengine', () => ({
  AIEngine: {
    Instance: {
      Models: mockModels,
      VectorDatabases: mockVectorDBs,
    },
  },
}));

vi.mock('@memberjunction/core-entities', () => ({
  MJVectorDatabaseEntity: vi.fn(),
}));

vi.mock('@memberjunction/ai-core-plus', () => ({
  MJAIModelEntityExtended: vi.fn(),
}));

import { VectorBase } from '../models/VectorBase';

/**
 * Swap the engine's model list for the duration of `fn`, then restore it. The list is a shared
 * hoisted array, so restoring matters: a leaked mutation silently changes later cases.
 */
function withModels<T>(rows: Array<{ ID: string; AIModelType: string; DriverClass: string; Name?: string; PowerRank?: number | null; IsActive?: boolean }>, fn: () => T): T {
  const original = [...mockModels];
  mockModels.length = 0;
  rows.forEach(r => mockModels.push(r));
  try {
    return fn();
  } finally {
    mockModels.length = 0;
    original.forEach(m => mockModels.push(m));
  }
}

/** Exposes the protected keyset check. */
class KeysetProbe extends VectorBase {
  public Page(params: PageRecordsParams) {
    return this.PageRecordsByEntityID(params);
  }

  public CanSeek(entityID: string): boolean {
    return this.CanUseKeysetPagination(entityID);
  }
}

describe('VectorBase', () => {
  let vectorBase: VectorBase;

  beforeEach(() => {
    vi.clearAllMocks();
    vectorBase = new VectorBase();
  });

  describe('constructor', () => {
    it('should initialize with RunView and Metadata', () => {
      expect(vectorBase.Metadata).toBeDefined();
      expect(vectorBase.RunView).toBeDefined();
      expect(vectorBase.CurrentUser).toBeDefined();
    });
  });

  describe('CurrentUser', () => {
    it('should get current user', () => {
      const user = vectorBase.CurrentUser;
      expect(user).toBeDefined();
    });

    it('should set current user', () => {
      const newUser = { ID: 'user-2', Email: 'new@test.com' } as never;
      vectorBase.CurrentUser = newUser;
      expect(vectorBase.CurrentUser).toBe(newUser);
    });
  });

  describe('Provider and colocated host wiring', () => {
    it('should fall back to Metadata.Provider when no provider is supplied', () => {
      expect(vectorBase.Provider).toBe(mockProvider);
      expect(vectorBase.Metadata).toBe(mockProvider);
    });

    it('should satisfy IsColocatedVectorHost via Provider fallback to colocated host', () => {
      expect(IsColocatedVectorHost(vectorBase.Provider)).toBe(true);
      // Contrast with _metadata which is the helper wrapper and does NOT implement IColocatedVectorHost
      expect(IsColocatedVectorHost(vectorBase._metadata)).toBe(false);
    });

    it('should use explicit provider when supplied in constructor', () => {
      const explicitProvider = {
        Entities: mockEntities,
        CurrentUser: { ID: 'user-custom', Email: 'custom@test.com' },
        EntityByID: (id: string) => mockEntities.find(e => e.ID === id),
        ColocatedDialect: 'postgresql',
        ColocatedSchema: 'public',
        RunColocatedSQL: vi.fn(),
      } as IMetadataProvider;
      const customBase = new VectorBase(explicitProvider);
      expect(customBase.Provider).toBe(explicitProvider);
      expect(customBase.Metadata).toBe(explicitProvider);
      expect(IsColocatedVectorHost(customBase.Provider)).toBe(true);
    });
  });

  describe('BuildExtraFilter (protected)', () => {
    it('should build filter from composite keys', () => {
      const compositeKeys = [
        { KeyValuePairs: [{ FieldName: 'ID', Value: '123' }] },
        { KeyValuePairs: [{ FieldName: 'ID', Value: '456' }] },
      ];
      const filter = (vectorBase as unknown as { BuildExtraFilter: (keys: typeof compositeKeys) => string }).BuildExtraFilter(compositeKeys);
      expect(filter).toContain("ID = '123'");
      expect(filter).toContain("ID = '456'");
      expect(filter).toContain(' OR ');
    });

    it('should handle composite keys with multiple fields', () => {
      const compositeKeys = [
        {
          KeyValuePairs: [
            { FieldName: 'ID', Value: '1' },
            { FieldName: 'Type', Value: 'A' },
          ],
        },
      ];
      const filter = (vectorBase as unknown as { BuildExtraFilter: (keys: typeof compositeKeys) => string }).BuildExtraFilter(compositeKeys);
      expect(filter).toContain("ID = '1'");
      expect(filter).toContain("Type = 'A'");
      expect(filter).toContain(' AND ');
    });
  });

  describe('GetAIModel (protected)', () => {
    it('should return default embeddings model when no ID provided', () => {
      const model = (vectorBase as unknown as { GetAIModel: (id?: string) => { ID: string; AIModelType: string } }).GetAIModel();
      expect(model).toBeDefined();
      expect(model.AIModelType).toBe('Embeddings');
    });

    it('should return specific model when ID provided', () => {
      const model = (vectorBase as unknown as { GetAIModel: (id?: string) => { ID: string } }).GetAIModel('model-1');
      expect(model.ID).toBe('model-1');
    });

    it('should throw when no embeddings model found', () => {
      // Message deliberately changed from the old "No AI Model Entity found": that told you
      // neither which kind of model was missing nor what to do about it.
      withModels([{ ID: 'model-x', AIModelType: 'LLM', DriverClass: 'X' }], () => {
        expect(() =>
          (vectorBase as unknown as { GetAIModel: (id?: string) => unknown }).GetAIModel()
        ).toThrow(/No AI Model of type "Embeddings" is registered/);
      });
    });

    // ---------------------------------------------------------------------------------------
    // The no-id branch used to be `Models.find(m => m.AIModelType === "Embeddings")` over an
    // array `BaseAIEngine.Config` loads with no OrderBy and no IsActive filter. So the answer
    // was whatever the view happened to return first: a different model on a different
    // database, or after an unrelated insert, and possibly a deactivated one. Since the vector
    // width is a property of the model, an arbitrary answer means an index can end up holding
    // vectors of a width it never agreed to — and nothing in the failure names the culprit.
    // ---------------------------------------------------------------------------------------

    it('picks the same model regardless of the order the engine loaded them in', () => {
      const forward = [
        { ID: 'emb-a', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Alpha', PowerRank: 5, IsActive: true },
        { ID: 'emb-b', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Beta', PowerRank: 9, IsActive: true },
        { ID: 'emb-c', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Gamma', PowerRank: 9, IsActive: true },
      ];

      const pickFor = (rows: typeof forward) =>
        withModels(rows, () =>
          (vectorBase as unknown as { GetAIModel: (id?: string) => { ID: string } }).GetAIModel().ID
        );

      expect(pickFor(forward)).toBe('emb-b');              // highest rank, then name
      expect(pickFor([...forward].reverse())).toBe('emb-b');
      expect(pickFor([forward[2], forward[0], forward[1]])).toBe('emb-b');
    });

    it('prefers an active embeddings model over an inactive one that sorts first', () => {
      const id = withModels([
        { ID: 'emb-off', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Aardvark', PowerRank: 100, IsActive: false },
        { ID: 'emb-on', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Zebra', PowerRank: 1, IsActive: true },
      ], () => (vectorBase as unknown as { GetAIModel: (id?: string) => { ID: string } }).GetAIModel().ID);
      expect(id).toBe('emb-on');
    });

    it('still answers when every embeddings model is inactive', () => {
      // A soft misconfiguration must not become a hard stop on a path that has always tolerated it.
      const id = withModels([
        { ID: 'emb-off', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Only', PowerRank: 1, IsActive: false },
      ], () => (vectorBase as unknown as { GetAIModel: (id?: string) => { ID: string } }).GetAIModel().ID);
      expect(id).toBe('emb-off');
    });

    it('refuses a named model that is not an embeddings model, rather than substituting one', () => {
      // A viable substitute is deliberately present: silently swapping in some other embeddings
      // model is exactly how an index ends up holding vectors of a width nobody chose. The id
      // has to appear in the message, or the row that points at it cannot be found.
      withModels([
        { ID: 'emb-real', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Real', PowerRank: 9, IsActive: true },
        { ID: 'model-2', AIModelType: 'LLM', DriverClass: 'TestLLM' },
      ], () => {
        expect(() =>
          (vectorBase as unknown as { GetAIModel: (id?: string) => unknown }).GetAIModel('model-2')
        ).toThrow(/model-2/);
      });
    });

    it('refuses an id that matches nothing at all, even when other embeddings models exist', () => {
      withModels([
        { ID: 'emb-real', AIModelType: 'Embeddings', DriverClass: 'D', Name: 'Real', PowerRank: 9, IsActive: true },
      ], () => {
        expect(() =>
          (vectorBase as unknown as { GetAIModel: (id?: string) => unknown }).GetAIModel('DEAD0000-0000-0000-0000-000000000000')
        ).toThrow(/DEAD0000-0000-0000-0000-000000000000/);
      });
    });

    it('recognizes the type however it is cased or padded', () => {
      const id = withModels([
        { ID: 'emb-lc', AIModelType: ' embeddings ', DriverClass: 'D', Name: 'Lower', PowerRank: 1, IsActive: true },
      ], () => (vectorBase as unknown as { GetAIModel: (id?: string) => { ID: string } }).GetAIModel().ID);
      expect(id).toBe('emb-lc');
    });
  });

  describe('GetVectorDatabase (protected)', () => {
    it('should return default vector database when no ID provided', () => {
      const db = (vectorBase as unknown as { GetVectorDatabase: (id?: string) => { ID: string } }).GetVectorDatabase();
      expect(db).toBeDefined();
      expect(db.ID).toBe('vdb-1');
    });

    it('should return specific vector database when ID provided', () => {
      const db = (vectorBase as unknown as { GetVectorDatabase: (id?: string) => { ID: string } }).GetVectorDatabase('vdb-1');
      expect(db.ID).toBe('vdb-1');
    });

    it('should throw when no vector database found', () => {
      const origDBs = [...mockVectorDBs];
      mockVectorDBs.length = 0;

      expect(() =>
        (vectorBase as unknown as { GetVectorDatabase: (id?: string) => unknown }).GetVectorDatabase()
      ).toThrow('No Vector Database Entity found');

      origDBs.forEach(d => mockVectorDBs.push(d));
    });
  });

  describe('GetRecordsByEntityID (protected)', () => {
    it('should retrieve records by entity ID', async () => {
      const mockRecords = [{ ID: 'rec-1' }, { ID: 'rec-2' }];
      mockRunView.mockResolvedValue({
        Success: true,
        Results: mockRecords,
      });

      const records = await (vectorBase as unknown as { GetRecordsByEntityID: (entityID: string) => Promise<unknown[]> }).GetRecordsByEntityID('entity-1');
      expect(records).toEqual(mockRecords);
    });

    it('should throw when entity not found', async () => {
      await expect(
        (vectorBase as unknown as { GetRecordsByEntityID: (entityID: string) => Promise<unknown[]> }).GetRecordsByEntityID('non-existent')
      ).rejects.toThrow('Entity with ID non-existent not found');
    });

    it('should throw when RunView fails', async () => {
      mockRunView.mockResolvedValue({
        Success: false,
        ErrorMessage: 'Query failed',
      });

      await expect(
        (vectorBase as unknown as { GetRecordsByEntityID: (entityID: string) => Promise<unknown[]> }).GetRecordsByEntityID('entity-1')
      ).rejects.toThrow('Query failed');
    });
  });

  describe('RunViewForSingleValue (protected)', () => {
    it('should return single entity when found', async () => {
      const mockEntity = { ID: 'rec-1', Name: 'Test' };
      mockRunView.mockResolvedValue({
        Success: true,
        RowCount: 1,
        Results: [mockEntity],
      });

      const result = await (vectorBase as unknown as { RunViewForSingleValue: <T>(entityName: string, filter: string) => Promise<T | null> })
        .RunViewForSingleValue('MJTestEntity', "ID = '1'");
      expect(result).toBe(mockEntity);
    });

    it('should return null when no results', async () => {
      mockRunView.mockResolvedValue({
        Success: true,
        RowCount: 0,
        Results: [],
      });

      const result = await (vectorBase as unknown as { RunViewForSingleValue: <T>(entityName: string, filter: string) => Promise<T | null> })
        .RunViewForSingleValue('MJTestEntity', "ID = 'missing'");
      expect(result).toBeNull();
    });

    it('should return null on RunView failure', async () => {
      mockRunView.mockResolvedValue({
        Success: false,
        ErrorMessage: 'Failed',
      });

      const result = await (vectorBase as unknown as { RunViewForSingleValue: <T>(entityName: string, filter: string) => Promise<T | null> })
        .RunViewForSingleValue('MJTestEntity', "ID = '1'");
      expect(result).toBeNull();
    });
  });

  describe('SaveEntity (protected)', () => {
    it('should set ContextCurrentUser and save', async () => {
      const mockSave = vi.fn().mockResolvedValue(true);
      const mockEntity = {
        ContextCurrentUser: null as unknown,
        Save: mockSave,
      };

      const result = await (vectorBase as unknown as { SaveEntity: (entity: typeof mockEntity) => Promise<boolean> })
        .SaveEntity(mockEntity);
      expect(mockEntity.ContextCurrentUser).toBe(vectorBase.CurrentUser);
      expect(mockSave).toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  describe('PageRecordsByEntityID (protected)', () => {
    it('skips unused totals for offset and seek pages, leaving count requests intact', async () => {
      const probe = new KeysetProbe();
      const params: PageRecordsParams = { EntityID: 'entity-1', PageNumber: 2, PageSize: 10, ResultType: 'simple' };
      const afterKey = new CompositeKey([{ FieldName: 'ID', Value: 'last' }]);
      mockRunView.mockResolvedValue({ Success: true, Results: [] });

      await probe.Page(params);
      await probe.Page({ ...params, AfterKey: afterKey });
      await probe.Page({ ...params, ResultType: 'count_only' });

      expect(mockRunView.mock.calls[0][0]).toMatchObject({ StartRow: 10, SkipTotalRowCount: true });
      expect(mockRunView.mock.calls[1][0]).toMatchObject({ AfterKey: afterKey, OrderBy: 'ID', SkipTotalRowCount: true });
      expect(mockRunView.mock.calls[2][0].SkipTotalRowCount).not.toBe(true);
    });

    it('should page records correctly', async () => {
      const mockRecords = [{ ID: '1' }, { ID: '2' }];
      mockRunView.mockResolvedValue({
        Success: true,
        Results: mockRecords,
      });

      const result = await (vectorBase as unknown as {
        PageRecordsByEntityID: <T>(params: { EntityID: string; PageNumber: number; PageSize: number; ResultType: string }) => Promise<T[]>
      }).PageRecordsByEntityID({
        EntityID: 'entity-1',
        PageNumber: 1,
        PageSize: 10,
        ResultType: 'simple',
      });
      expect(result).toEqual(mockRecords);
    });

    it('should throw when entity not found', async () => {
      await expect(
        (vectorBase as unknown as {
          PageRecordsByEntityID: <T>(params: { EntityID: string; PageNumber: number; PageSize: number; ResultType: string }) => Promise<T[]>
        }).PageRecordsByEntityID({
          EntityID: 'non-existent',
          PageNumber: 1,
          PageSize: 10,
          ResultType: 'simple',
        })
      ).rejects.toThrow('Entity with ID non-existent not found');
    });
  });

  describe('CanUseKeysetPagination (protected)', () => {
    it('drops a size spec from the key type before the allowlist check', () => {
      const probe = new KeysetProbe();
      expect(probe.CanSeek('entity-sized-pk')).toBe(true);
      expect(probe.CanSeek('entity-scaled-pk')).toBe(true);
    });

    it('rejects a key type that is not orderable', () => {
      expect(new KeysetProbe().CanSeek('entity-xml-pk')).toBe(false);
    });

    it('keeps a type whose trailing parenthesis does not close a size spec', () => {
      expect(new KeysetProbe().CanSeek('entity-odd-pk')).toBe(false);
    });
  });
});
