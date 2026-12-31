/**
 * Regression test for #6480:
 * Concurrent `EntityVectorSyncer.VectorizeEntity` runs on a single syncer instance
 * (as `VectorizeEntityAction` executes via `Promise.all`) must isolate per-run error
 * lists (render / embed / upsert) and the invocation's `ContextUser`.
 *
 * Uses only the public `EntityVectorSyncer` API so the same test reproduces the bug
 * (RED) on unpatched base and passes (GREEN) with per-run context isolation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { EmbeddingRunParams, EmbeddingRunResult } from '@memberjunction/ai-prompts';
import type { BaseResponse, VectorRecord } from '@memberjunction/ai-vectordb';
import type { PageRecordsParams } from '@memberjunction/ai-vectors';
import type { VectorizeProgressUpdate } from '../generic/vectorSync.types';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeEntityDoc {
  ID: string;
  Name: string;
  EntityID: string;
  Entity: string;
  TemplateID: string;
  VectorIndexID: string;
  VectorDatabaseID: string;
  AIModelID: string;
  Configuration: string | null;
}

interface FakeVectorIndex {
  ID: string;
  Name: string;
  ExternalID: string;
  Dimensions: number;
  EmbeddingModelID: string;
  ProviderConfig: string | null;
}

interface FakeTemplate {
  ID: string;
  Name: string;
  Content: { ID: string; TemplateText: string }[];
  Params: { Name: string; Type: string; Entity?: string; LinkedParameterField?: string; ExtraFilter?: string | null }[];
}

interface FakeVectorDB {
  ManagesIndexes: boolean;
  IsReadOnly: boolean;
  SupportsColocatedQuery: boolean;
  RequiresAPIKey: boolean;
  TryWireColocatedHost: (provider: unknown) => void;
  BuildProviderDirectives: () => Record<string, unknown>;
  CreateRecords: (records: VectorRecord[], indexName: string) => Promise<BaseResponse>;
}

const IDS = vi.hoisted(() => ({
  entityA: '11111111-1111-1111-1111-111111111111',
  entityB: '22222222-2222-2222-2222-222222222222',
  docA: '33333333-3333-3333-3333-333333333333',
  docB: '44444444-4444-4444-4444-444444444444',
  templateA: '55555555-5555-5555-5555-555555555555',
  templateB: '66666666-6666-6666-6666-666666666666',
  indexA: '77777777-7777-7777-7777-777777777777',
  indexB: '88888888-8888-8888-8888-888888888888',
  modelA: '99999999-9999-9999-9999-999999999999',
  modelB: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  vectorDb: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
}));

const harness = vi.hoisted(() => ({
  docs: new Map<string, FakeEntityDoc>(),
  indexes: new Map<string, FakeVectorIndex>(),
  templates: [] as FakeTemplate[],
  vectorDatabases: [{ ID: IDS.vectorDb, Name: 'Test DB', ClassKey: 'TestDB', CredentialID: null }],
  models: [
    { ID: IDS.modelA, Name: 'Model A', AIModelType: 'Embeddings', DriverClass: 'MockEmbed', APIName: 'model-a', IsActive: true, PowerRank: 1 },
    { ID: IDS.modelB, Name: 'Model B', AIModelType: 'Embeddings', DriverClass: 'MockEmbed', APIName: 'model-b', IsActive: true, PowerRank: 1 },
  ],
  vectorDBFactory: vi.fn<() => FakeVectorDB>(),
  runView: vi.fn<(params: Record<string, unknown>, contextUser?: UserInfo) => Promise<{ Success: boolean; Results: Record<string, unknown>[]; ErrorMessage?: string }>>(),
  runViews: vi.fn<(params: Record<string, unknown>[], contextUser?: UserInfo) => Promise<{ Success: boolean; Results: Record<string, unknown>[]; ErrorMessage?: string }[]>>(),
  renderTemplate: vi.fn<(template: FakeTemplate, content: unknown, data: Record<string, unknown>, suppress: boolean, validate: boolean, options?: { ContextUser?: UserInfo }) => Promise<{ Success: boolean; Output: string; Message: string }>>(),
  runEmbedding: vi.fn<(params: EmbeddingRunParams) => Promise<EmbeddingRunResult>>(),
  erdSave: vi.fn<(entity: { EntityDocumentID: string; ContextCurrentUser?: UserInfo }) => Promise<boolean>>(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return {
    ...actual,
    RegisterClass: () => () => undefined,
    MJGlobal: {
      Instance: {
        ClassFactory: {
          CreateInstance: () => harness.vectorDBFactory(),
        },
      },
    },
  };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    LogStatusEx: vi.fn(),
    GetIndexRestrictedFieldNames: () => new Set<string>(),
    Metadata: class { Entities = []; },
    RunView: class {
      static FromMetadataProvider() {
        return {
          RunView: (params: Record<string, unknown>, contextUser?: UserInfo) => harness.runView(params, contextUser),
          RunViews: (params: Record<string, unknown>[], contextUser?: UserInfo) => harness.runViews(params, contextUser),
        };
      }
      RunView(params: Record<string, unknown>, contextUser?: UserInfo) {
        return harness.runView(params, contextUser);
      }
      RunViews(params: Record<string, unknown>[], contextUser?: UserInfo) {
        return harness.runViews(params, contextUser);
      }
    },
  };
});

vi.mock('@memberjunction/core-entities', () => ({
  KnowledgeHubMetadataEngine: {
    Instance: { Config: vi.fn(), EntityDocuments: [] },
  },
}));

vi.mock('@memberjunction/credentials', () => ({
  CredentialEngine: {
    Instance: { Config: vi.fn(), getCredentialById: vi.fn(), getCredential: vi.fn() },
  },
}));

vi.mock('@memberjunction/ai', () => ({
  BaseEmbeddings: class {},
  GetAIAPIKey: () => 'test-key',
}));

vi.mock('@memberjunction/ai-prompts', () => ({
  EmbeddingCarrierPrompts: {
    VectorSync: 'Vector Sync Embedding',
    DuplicateDetection: 'Duplicate Detection Embedding',
    VectorSearch: 'Vector Search Embedding',
  },
  AIEmbeddingRunner: class {
    RunEmbedding(params: EmbeddingRunParams): Promise<EmbeddingRunResult> {
      return harness.runEmbedding(params);
    }
  },
}));

vi.mock('@memberjunction/ai-vectordb', () => ({
  VectorDBBase: class {},
}));

vi.mock('@memberjunction/ai-vectors', () => ({
  VectorBase: class {
    private _currentUser!: UserInfo;
    private _provider: IMetadataProvider | null = null;
    private _runView = {
      RunView: (params: Record<string, unknown>, contextUser?: UserInfo) => harness.runView(params, contextUser),
      RunViews: (params: Record<string, unknown>[], contextUser?: UserInfo) => harness.runViews(params, contextUser),
    };

    constructor(provider?: IMetadataProvider | null) {
      this._provider = provider ?? null;
      if (provider?.CurrentUser) {
        this._currentUser = provider.CurrentUser;
      }
    }

    public get CurrentUser(): UserInfo { return this._currentUser; }
    public set CurrentUser(user: UserInfo) { this._currentUser = user; }
    public get Provider(): IMetadataProvider { return this._provider!; }
    public get Metadata(): IMetadataProvider { return this._provider!; }
    public get RunView() { return this._runView; }

    protected GetVectorDatabase(id?: string) {
      const found = harness.vectorDatabases.find(vd => vd.ID.toLowerCase() === (id ?? '').toLowerCase());
      return found ?? harness.vectorDatabases[0];
    }

    protected GetAIModel(id?: string) {
      const found = harness.models.find(m => m.ID.toLowerCase() === (id ?? '').toLowerCase());
      return found ?? harness.models[0];
    }

    protected CanUseKeysetPagination(): boolean {
      return false;
    }

    protected async PageRecordsByEntityID<T>(params: PageRecordsParams): Promise<T[]> {
      const entity = this.Metadata.Entities.find(e => e.ID.toLowerCase() === String(params.EntityID).toLowerCase());
      if (!entity) {
        throw new Error(`Entity with ID ${params.EntityID} not found.`);
      }
      const res = await this._runView.RunView({
        EntityName: entity.Name,
        ResultType: params.ResultType,
        MaxRows: params.PageSize,
        StartRow: Math.max(0, (params.PageNumber - 1) * params.PageSize),
        ExtraFilter: params.Filter,
      }, this.CurrentUser);
      if (!res.Success) {
        throw new Error(res.ErrorMessage);
      }
      return res.Results as T[];
    }

    protected async SaveEntity(entity: { ContextCurrentUser?: UserInfo; Save: () => Promise<boolean> }): Promise<boolean> {
      entity.ContextCurrentUser = this.CurrentUser;
      return entity.Save();
    }
  },
}));

vi.mock('@memberjunction/aiengine', () => ({
  AIEngine: {
    Instance: {
      Config: vi.fn(),
      GetVectorIndexByID: (id: string) => harness.indexes.get(id),
      GetProviderIndexName: (index: FakeVectorIndex) => index.ExternalID || index.Name,
      VectorDatabases: harness.vectorDatabases,
      Models: harness.models,
    },
  },
}));

vi.mock('@memberjunction/templates', () => ({
  TemplateEngineServer: {
    Instance: {
      Config: vi.fn(),
      SetupNunjucks: vi.fn(),
      get Templates() { return harness.templates; },
      RenderTemplate: (template: FakeTemplate, content: unknown, data: Record<string, unknown>, suppress: boolean, validate: boolean, options?: { ContextUser?: UserInfo }) =>
        harness.renderTemplate(template, content, data, suppress, validate, options),
    },
  },
}));

vi.mock('@memberjunction/templates-base-types', () => ({}));

vi.mock('@memberjunction/entity-documents', () => ({
  EntityDocumentCache: {
    Instance: {
      Refresh: vi.fn(async () => undefined),
      GetDocument: (id: string) => harness.docs.get(id) ?? null,
      GetDocumentByName: vi.fn(() => null),
    },
  },
}));

import { EntityVectorSyncer } from '../models/entityVectorSync';

function buildProvider(defaultUser: UserInfo): IMetadataProvider {
  const pkA = { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', NeedsQuotes: true, MaxLength: 36 };
  const pkB = { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', NeedsQuotes: true, MaxLength: 36 };
  const entities = [
    { ID: IDS.entityA, Name: 'Accounts', PrimaryKeys: [pkA], FirstPrimaryKey: pkA, Fields: [pkA] },
    { ID: IDS.entityB, Name: 'Contacts', PrimaryKeys: [pkB], FirstPrimaryKey: pkB, Fields: [pkB] },
  ];

  return {
    CurrentUser: defaultUser,
    ConfigData: { MJCoreSchemaName: '__mj' },
    Entities: entities,
    EntityByName: () => undefined,
    GetEntityObject: async () => {
      const entity = {
        EntityID: '',
        RecordID: '',
        DocumentText: null as string | null,
        VectorID: null as string | null,
        VectorJSON: '',
        VectorBinary: '',
        VectorIndexID: '',
        EntityRecordUpdatedAt: new Date(),
        EntityDocumentID: '',
        ContextCurrentUser: undefined as UserInfo | undefined,
        LatestResult: { CompleteMessage: '' },
        NewRecord() {},
        async Save() {
          return harness.erdSave(entity);
        },
      };
      return entity;
    },
  } as unknown as IMetadataProvider;
}

function makeFakeVectorDB(createRecords: (records: VectorRecord[], indexName: string) => Promise<BaseResponse>): FakeVectorDB {
  return {
    ManagesIndexes: false,
    IsReadOnly: false,
    SupportsColocatedQuery: false,
    RequiresAPIKey: false,
    TryWireColocatedHost: () => undefined,
    BuildProviderDirectives: () => ({}),
    CreateRecords: createRecords,
  };
}

describe('EntityVectorSyncer concurrent run isolation (#6480)', () => {
  const defaultUser = new UserInfo(undefined, { ID: 'default-user', Name: 'Default User' });
  const userA = new UserInfo(undefined, { ID: 'user-a', Name: 'User A' });
  const userB = new UserInfo(undefined, { ID: 'user-b', Name: 'User B' });

  beforeEach(() => {
    vi.clearAllMocks();
    harness.docs.clear();
    harness.indexes.clear();

    harness.docs.set(IDS.docA, {
      ID: IDS.docA,
      Name: 'Accounts Search',
      EntityID: IDS.entityA,
      Entity: 'Accounts',
      TemplateID: IDS.templateA,
      VectorIndexID: IDS.indexA,
      VectorDatabaseID: IDS.vectorDb,
      AIModelID: IDS.modelA,
      Configuration: null,
    });
    harness.docs.set(IDS.docB, {
      ID: IDS.docB,
      Name: 'Contacts Search',
      EntityID: IDS.entityB,
      Entity: 'Contacts',
      TemplateID: IDS.templateB,
      VectorIndexID: IDS.indexB,
      VectorDatabaseID: IDS.vectorDb,
      AIModelID: IDS.modelB,
      Configuration: null,
    });

    harness.indexes.set(IDS.indexA, {
      ID: IDS.indexA,
      Name: 'Accounts Index',
      ExternalID: 'accounts-index',
      Dimensions: 2,
      EmbeddingModelID: IDS.modelA,
      ProviderConfig: null,
    });
    harness.indexes.set(IDS.indexB, {
      ID: IDS.indexB,
      Name: 'Contacts Index',
      ExternalID: 'contacts-index',
      Dimensions: 2,
      EmbeddingModelID: IDS.modelB,
      ProviderConfig: null,
    });

    harness.templates = [
      { ID: IDS.templateA, Name: 'Accounts Template', Content: [{ ID: 'tc-a', TemplateText: '{{ID}}' }], Params: [{ Name: 'Record', Type: 'Record' }] },
      { ID: IDS.templateB, Name: 'Contacts Template', Content: [{ ID: 'tc-b', TemplateText: '{{ID}}' }], Params: [{ Name: 'Record', Type: 'Record' }] },
    ];

    harness.runView.mockImplementation(async (params) => {
      if (params['EntityName'] === 'Accounts') {
        return { Success: true, Results: [{ ID: 'acc-1' }] };
      }
      if (params['EntityName'] === 'Contacts') {
        return { Success: true, Results: [{ ID: 'con-1' }] };
      }
      return { Success: true, Results: [] };
    });
    harness.runViews.mockImplementation(async (requests) => requests.map(() => ({ Success: true, Results: [] })));
    harness.erdSave.mockResolvedValue(true);
    harness.vectorDBFactory.mockImplementation(() => makeFakeVectorDB(async () => ({ success: true, message: '' })));
    harness.renderTemplate.mockImplementation(async (_template, _content, data) => ({
      Success: true,
      Output: String(data['ID']),
      Message: '',
    }));
  });

  it('does not leak an embedding error from one concurrent document run into another', async () => {
    const docAEmbedded = createDeferred<void>();
    const docBEmbedded = createDeferred<void>();

    harness.runEmbedding.mockImplementation(async (params) => {
      if (params.ModelID === IDS.modelA) {
        docAEmbedded.resolve();
        // Wait for Doc B to enter embedding so both runs overlap in flight.
        await docBEmbedded.promise;
        return {
          Success: false,
          Vectors: [],
          PromptRunID: null,
          TokensUsed: 0,
          Cost: 0,
          ExecutionTimeMs: 0,
          ErrorMessage: 'Model A failed',
        };
      }
      // Wait for Doc A to enter embedding before Doc B finishes.
      await docAEmbedded.promise;
      docBEmbedded.resolve();
      return {
        Success: true,
        Vectors: params.Texts.map(() => [0.1, 0.2]),
        PromptRunID: null,
        TokensUsed: 1,
        Cost: 0,
        ExecutionTimeMs: 0,
        ErrorMessage: null,
      };
    });

    const syncer = new EntityVectorSyncer(buildProvider(defaultUser));
    const progressA: VectorizeProgressUpdate[] = [];
    const progressB: VectorizeProgressUpdate[] = [];

    const [resultA, resultB] = await Promise.all([
      syncer.VectorizeEntity(
        { entityID: IDS.entityA, entityDocumentID: IDS.docA, OnProgress: (u) => progressA.push(u) },
        userA
      ),
      syncer.VectorizeEntity(
        { entityID: IDS.entityB, entityDocumentID: IDS.docB, OnProgress: (u) => progressB.push(u) },
        userB
      ),
    ]);

    expect(resultA.success).toBe(false);
    expect(resultA.errorCount).toBe(1);
    expect(resultA.errorMessage).toContain('embedding generation');
    expect(progressA[progressA.length - 1]?.Errors).toEqual([
      expect.objectContaining({ RecordID: 'acc-1' }),
    ]);

    expect(resultB.success).toBe(true);
    expect(resultB.errorCount).toBe(0);
    expect(resultB.errorMessage).toBe('');
    expect(progressB[progressB.length - 1]?.Errors).toBeUndefined();
  });

  it('keeps render errors and upsert errors isolated per concurrent document run', async () => {
    const docARendered = createDeferred<void>();
    const docBUpserting = createDeferred<void>();

    harness.renderTemplate.mockImplementation(async (template, _content, data) => {
      if (template.ID === IDS.templateA) {
        docARendered.resolve();
        await docBUpserting.promise;
        return { Success: false, Output: '', Message: 'Template A render failure' };
      }
      return { Success: true, Output: String(data['ID']), Message: '' };
    });

    harness.runEmbedding.mockImplementation(async (params) => ({
      Success: true,
      Vectors: params.Texts.map(() => [0.3, 0.4]),
      PromptRunID: null,
      TokensUsed: 1,
      Cost: 0,
      ExecutionTimeMs: 0,
      ErrorMessage: null,
    }));

    harness.vectorDBFactory.mockImplementation(() => makeFakeVectorDB(async (_records, indexName) => {
      if (indexName === 'contacts-index') {
        await docARendered.promise;
        docBUpserting.resolve();
        return { success: false, message: 'Contacts upsert failure' };
      }
      return { success: true, message: '' };
    }));

    const syncer = new EntityVectorSyncer(buildProvider(defaultUser));
    const progressA: VectorizeProgressUpdate[] = [];
    const progressB: VectorizeProgressUpdate[] = [];

    const [resultA, resultB] = await Promise.all([
      syncer.VectorizeEntity(
        { entityID: IDS.entityA, entityDocumentID: IDS.docA, OnProgress: (u) => progressA.push(u) },
        userA
      ),
      syncer.VectorizeEntity(
        { entityID: IDS.entityB, entityDocumentID: IDS.docB, OnProgress: (u) => progressB.push(u) },
        userB
      ),
    ]);

    expect(resultA.success).toBe(false);
    expect(resultA.errorCount).toBe(1);
    expect(resultA.errorMessage).toContain('template rendering');
    expect(resultA.errorMessage).not.toContain('vector upsert');
    expect(progressA[progressA.length - 1]?.Errors).toEqual([
      { RecordID: 'acc-1', Message: 'Template A render failure' },
    ]);

    expect(resultB.success).toBe(false);
    expect(resultB.errorCount).toBe(1);
    expect(resultB.errorMessage).toContain('vector upsert');
    expect(resultB.errorMessage).not.toContain('template rendering');
    expect(progressB[progressB.length - 1]?.Errors).toEqual([
      { RecordID: 'con-1', Message: 'Vector upsert failed: Contacts upsert failure' },
    ]);
  });

  it('keeps ContextUser isolated across overlapping runs for paging, rendering, embedding, and ERD saves', async () => {
    const docAPage1Done = createDeferred<void>();
    const docBPage1Done = createDeferred<void>();

    const pageUsers = new Map<string, string[]>();
    const renderUsers = new Map<string, string[]>();
    const embedUsers = new Map<string, string[]>();
    const erdReadUsers = new Map<string, string[]>();
    const erdSaveUsers = new Map<string, string[]>();

    const pushUser = (map: Map<string, string[]>, key: string, user?: UserInfo): void => {
      const list = map.get(key) ?? [];
      list.push(user?.ID ?? 'undefined');
      map.set(key, list);
    };

    const pageCalls = new Map<string, number>();

    harness.runView.mockImplementation(async (params, contextUser) => {
      const entityName = String(params['EntityName']);
      const callIndex = pageCalls.get(entityName) ?? 0;
      pageCalls.set(entityName, callIndex + 1);
      pushUser(pageUsers, entityName, contextUser);

      if (entityName === 'Accounts') {
        if (callIndex === 0) {
          docAPage1Done.resolve();
          // Pause before Accounts page 2 so Contacts starts and runs concurrently.
          await docBPage1Done.promise;
          return { Success: true, Results: [{ ID: 'acc-1' }] };
        }
        return { Success: true, Results: [] };
      }

      if (entityName === 'Contacts') {
        if (callIndex === 0) {
          await docAPage1Done.promise;
          docBPage1Done.resolve();
          return { Success: true, Results: [{ ID: 'con-1' }] };
        }
        return { Success: true, Results: [] };
      }

      return { Success: true, Results: [] };
    });

    harness.renderTemplate.mockImplementation(async (template, _content, data, _s, _v, options) => {
      pushUser(renderUsers, template.ID, options?.ContextUser);
      return { Success: true, Output: String(data['ID']), Message: '' };
    });

    harness.runEmbedding.mockImplementation(async (params) => {
      pushUser(embedUsers, params.ModelID ?? 'unknown', params.ContextUser);
      return {
        Success: true,
        Vectors: params.Texts.map(() => [0.5, 0.6]),
        PromptRunID: null,
        TokensUsed: 1,
        Cost: 0,
        ExecutionTimeMs: 0,
        ErrorMessage: null,
      };
    });

    harness.runViews.mockImplementation(async (requests, contextUser) => {
      for (const req of requests) {
        const filter = String(req['ExtraFilter'] ?? '');
        const key = filter.includes(IDS.docA) ? IDS.docA : filter.includes(IDS.docB) ? IDS.docB : 'other';
        pushUser(erdReadUsers, key, contextUser);
      }
      return requests.map(() => ({ Success: true, Results: [] }));
    });

    harness.erdSave.mockImplementation(async (entity) => {
      pushUser(erdSaveUsers, entity.EntityDocumentID, entity.ContextCurrentUser);
      return true;
    });

    const syncer = new EntityVectorSyncer(buildProvider(defaultUser));

    const [resultA, resultB] = await Promise.all([
      syncer.VectorizeEntity({ entityID: IDS.entityA, entityDocumentID: IDS.docA, listBatchCount: 1 }, userA),
      syncer.VectorizeEntity({ entityID: IDS.entityB, entityDocumentID: IDS.docB, listBatchCount: 1 }, userB),
    ]);

    expect(resultA.success).toBe(true);
    expect(resultB.success).toBe(true);

    // Every downstream call for Doc A must run as userA, never userB (and vice versa).
    expect(pageUsers.get('Accounts')).toEqual(['user-a', 'user-a']);
    expect(pageUsers.get('Contacts')).toEqual(['user-b', 'user-b']);
    expect(renderUsers.get(IDS.templateA)).toEqual(['user-a']);
    expect(renderUsers.get(IDS.templateB)).toEqual(['user-b']);
    expect(embedUsers.get(IDS.modelA)).toEqual(['user-a']);
    expect(embedUsers.get(IDS.modelB)).toEqual(['user-b']);
    expect(erdReadUsers.get(IDS.docA)).toEqual(['user-a']);
    expect(erdReadUsers.get(IDS.docB)).toEqual(['user-b']);
    expect(erdSaveUsers.get(IDS.docA)).toEqual(['user-a']);
    expect(erdSaveUsers.get(IDS.docB)).toEqual(['user-b']);
    // The syncer's own CurrentUser must not have been overwritten by either run.
    expect(syncer.CurrentUser.ID).toBe('default-user');
  });
});
