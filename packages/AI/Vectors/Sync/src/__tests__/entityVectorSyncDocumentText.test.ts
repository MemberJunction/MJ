/**
 * `renderAndEmbedBatch` must carry each record's RENDERED text on `EmbeddingData.TemplateContent`.
 *
 * That field becomes `EntityRecordDocument.DocumentText`, the audit trail for "what text actually got
 * embedded for record X". The bug this pins: the batch carried the raw Nunjucks template instead, so
 * every row held the same `Name: {{ (org_name or '') | lower | trim }}` boilerplate (7,095 identical
 * rows for one entity on a production tenant) and the question could not be asked at all.
 *
 * Two records with different field values must therefore produce different `TemplateContent`, and
 * each must equal the text handed to the embedding model for that record.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/* ------------------------------------------------------------------ */
/*  Hoisted mocks — same shape as entityDocumentConfig.test.ts         */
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
    MJGlobal: { Instance: { ClassFactory: { GetRegistration: vi.fn() } } },
    BaseSingleton: MockBaseSingleton,
  };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: class { Entities = []; },
    RunView: class {},
    ValidationResult: class { Errors: unknown[] = []; get Success() { return this.Errors.length === 0; } },
  };
});

vi.mock('@memberjunction/core-entities', () => ({}));
vi.mock('@memberjunction/ai', () => ({}));
// renderAndEmbedBatch embeds through the runner it is handed; the real module is never loaded.
vi.mock('@memberjunction/ai-prompts', () => ({
  EmbeddingCarrierPrompts: { VectorSync: 'Vector Sync Embedding', DuplicateDetection: 'Duplicate Detection Embedding', VectorSearch: 'Vector Search Embedding' },
  AIEmbeddingRunner: class {},
}));
vi.mock('@memberjunction/ai-vectordb', () => ({
  VectorDBBase: class { constructor(_k: string) {} },
}));
vi.mock('@memberjunction/ai-vectors', () => ({
  VectorBase: class { CurrentUser: unknown; },
}));
vi.mock('@memberjunction/aiengine', () => ({
  AIEngine: { Instance: { Config: vi.fn() } },
}));

/** Renders "Name: <org_name>" from the record, standing in for Nunjucks. */
const renderTemplateMock = vi.fn(async (_template: unknown, _content: unknown, data: Record<string, unknown>, ..._rest: unknown[]) => ({
  Success: true,
  Output: `Name: ${String(data['org_name'] ?? '').toLowerCase().trim()}`,
  Message: '',
}));
vi.mock('@memberjunction/templates', () => ({
  TemplateEngineServer: {
    Instance: {
      Config: vi.fn(),
      Templates: [],
      SetupNunjucks: vi.fn(),
      RenderTemplate: (...args: [unknown, unknown, Record<string, unknown>, boolean, boolean, unknown?]) => renderTemplateMock(...args),
    },
  },
}));
vi.mock('@memberjunction/templates-base-types', () => ({}));
// Only referenced by the vectorization entry points, never by renderAndEmbedBatch.
vi.mock('@memberjunction/entity-documents', () => ({
  EntityDocumentCache: class { static get Instance() { return {}; } },
}));

import { EntityVectorSyncer } from '../models/entityVectorSync';
import type { EmbeddingData } from '../generic/vectorSync.types';
import type { EmbeddingRunParams, EmbeddingRunResult } from '@memberjunction/ai-prompts';

/* ------------------------------------------------------------------ */
/*  Fixtures                                                           */
/* ------------------------------------------------------------------ */

const RAW_TEMPLATE = "Name: {{ (org_name or '') | lower | trim }}";
const templateContent = { TemplateText: RAW_TEMPLATE };
const template = { ID: 'T1' };

/** Embedding runner double: records every text it is asked to embed and returns one vector per text. */
const runEmbeddingMock = vi.fn(async (params: EmbeddingRunParams): Promise<EmbeddingRunResult> => ({
  Success: true,
  Vectors: params.Texts.map((text, i) => [i, text.length]),
  PromptRunID: null,
  TokensUsed: 0,
  Cost: 0,
  ExecutionTimeMs: 0,
  ErrorMessage: null,
}));
const embeddingRunner = { RunEmbedding: (params: EmbeddingRunParams) => runEmbeddingMock(params) };

const batch: Record<string, unknown>[] = [
  { __mj_recordID: 'R1', __mj_compositeKey: 'ID|R1', org_name: 'Acme Corp', VectorID: '', VectorIndexID: 'VI1' },
  { __mj_recordID: 'R2', __mj_compositeKey: 'ID|R2', org_name: 'Globex', VectorID: '', VectorIndexID: 'VI1' },
];

class TestableSyncer extends EntityVectorSyncer {
  public testRenderAndEmbedBatch(rows: Record<string, unknown>[]): Promise<EmbeddingData[]> {
    return (this as unknown as Record<string, CallableFunction>)['renderAndEmbedBatch'](
      rows, template, templateContent, embeddingRunner, 'model-1', 'text-embedding-3-small', 0
    ) as Promise<EmbeddingData[]>;
  }
}

describe('renderAndEmbedBatch → EmbeddingData.TemplateContent (DocumentText)', () => {
  let result: EmbeddingData[];

  beforeEach(async () => {
    renderTemplateMock.mockClear();
    runEmbeddingMock.mockClear();
    result = await new TestableSyncer().testRenderAndEmbedBatch(batch);
  });

  it('carries a different rendered text for two records with different field values', () => {
    expect(result).toHaveLength(2);
    expect(result[0].TemplateContent).toBe('Name: acme corp');
    expect(result[1].TemplateContent).toBe('Name: globex');
    expect(result[0].TemplateContent).not.toBe(result[1].TemplateContent);
  });

  it('never carries the raw template', () => {
    for (const row of result) {
      expect(row.TemplateContent).not.toBe(RAW_TEMPLATE);
      expect(row.TemplateContent).not.toContain('{{');
    }
  });

  it('carries exactly the text that was embedded for that record', () => {
    expect(runEmbeddingMock).toHaveBeenCalledTimes(1);
    const embedded = runEmbeddingMock.mock.calls[0][0].Texts;
    expect(result.map(r => r.TemplateContent)).toEqual(embedded);
    expect(result.map(r => r.__mj_recordID)).toEqual(['R1', 'R2']);
  });
});

describe('renderAndEmbedBatch renders as the syncing user', () => {
  it('passes the syncer\'s user to every render, never relying on whoever configured the shared engine', async () => {
    renderTemplateMock.mockClear();
    const syncer = new TestableSyncer();
    const user = { ID: 'sync-user' };
    (syncer as unknown as { CurrentUser: unknown }).CurrentUser = user;

    await syncer.testRenderAndEmbedBatch(batch);

    expect(renderTemplateMock).toHaveBeenCalledTimes(2);
    for (const call of renderTemplateMock.mock.calls) {
      expect((call as unknown[])[5]).toEqual({ ContextUser: user });
    }
  });

  it('skips records whose rendered template produces empty or whitespace-only text', async () => {
    renderTemplateMock.mockClear();
    runEmbeddingMock.mockClear();
    renderTemplateMock
      .mockResolvedValueOnce({ Success: true, Output: '', Message: '' })
      .mockResolvedValueOnce({ Success: true, Output: '   \n\t ', Message: '' })
      .mockResolvedValueOnce({ Success: true, Output: 'Valid Document Text', Message: '' });

    const mixedBatch: Record<string, unknown>[] = [
      { __mj_recordID: 'R-EMPTY', __mj_compositeKey: 'ID|R-EMPTY', VectorID: '', VectorIndexID: 'VI1' },
      { __mj_recordID: 'R-WS', __mj_compositeKey: 'ID|R-WS', VectorID: '', VectorIndexID: 'VI1' },
      { __mj_recordID: 'R-VALID', __mj_compositeKey: 'ID|R-VALID', VectorID: '', VectorIndexID: 'VI1' },
    ];

    const out = await new TestableSyncer().testRenderAndEmbedBatch(mixedBatch);

    expect(out).toHaveLength(1);
    expect(out[0].__mj_recordID).toBe('R-VALID');
    expect(out[0].TemplateContent).toBe('Valid Document Text');
    expect(runEmbeddingMock).toHaveBeenCalledTimes(1);
    expect(runEmbeddingMock.mock.calls[0][0].Texts).toEqual(['Valid Document Text']);
  });
});
