import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RunView, type EntityInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import type { MJEntityDocumentEntity } from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';
import {
  DEFAULT_CLUSTER_VIEW_CONFIG,
  ToClusterViewConfig,
} from '../lib/view-type/cluster-view.types';
import { EntityDocumentAvailabilityEngine } from '../lib/view-type/entity-document-availability.engine';

// NOTE: We intentionally do NOT import ClusterViewType / the renderer here — those pull the
// Angular component graph (ng-entity-viewer) which needs the JIT compiler in a unit-test env.
// The Cluster descriptor's IsAvailableFor simply delegates to the availability engine tested
// below, and the renderer/prop-sheet are exercised via the live Playwright pass.

// Minimal EntityInfo stand-in — only the fields the code under test reads.
function entity(id: string): EntityInfo {
  return { ID: id, Name: `Entity ${id}` } as unknown as EntityInfo;
}

/**
 * Seed the engine's vector-presence cache (the set of entity IDs that have populated vectors)
 * without hitting the database. Mirrors what `loadVectorPresence` produces.
 */
function seedEntitiesWithVectors(entityIds: string[]): void {
  (EntityDocumentAvailabilityEngine.Instance as unknown as { _entityIDsWithVectors: Set<string> })._entityIDsWithVectors =
    new Set(entityIds.map(id => NormalizeUUID(id)));
}

describe('toClusterViewConfig', () => {
  it('returns the full defaults for empty / null input', () => {
    expect(ToClusterViewConfig(null)).toEqual(DEFAULT_CLUSTER_VIEW_CONFIG);
    expect(ToClusterViewConfig(undefined)).toEqual(DEFAULT_CLUSTER_VIEW_CONFIG);
    expect(ToClusterViewConfig({})).toEqual(DEFAULT_CLUSTER_VIEW_CONFIG);
  });

  it('preserves valid provided values', () => {
    const cfg = ToClusterViewConfig({
      algorithm: 'dbscan',
      k: 8,
      dimensions: 3,
      colorBy: 'entity',
      maxRecords: 1000,
      nameClusters: false,
      showConvexHulls: false,
      showOutlierCallouts: false,
      showSemanticLabels: false,
    });
    expect(cfg).toEqual({
      algorithm: 'dbscan',
      k: 8,
      dimensions: 3,
      colorBy: 'entity',
      maxRecords: 1000,
      nameClusters: false,
      showConvexHulls: false,
      showOutlierCallouts: false,
      showSemanticLabels: false,
    });
  });

  it('coerces invalid enum-ish values to safe defaults', () => {
    const cfg = ToClusterViewConfig({ algorithm: 'bogus', dimensions: 5, colorBy: 'rainbow' });
    expect(cfg.algorithm).toBe('kmeans');
    expect(cfg.dimensions).toBe(2);
    expect(cfg.colorBy).toBe('cluster');
  });

  it('falls back to defaults for wrong-typed numerics/booleans', () => {
    const cfg = ToClusterViewConfig({ k: 'lots', maxRecords: null, nameClusters: 'yes' });
    expect(cfg.k).toBe(DEFAULT_CLUSTER_VIEW_CONFIG.k);
    expect(cfg.maxRecords).toBe(DEFAULT_CLUSTER_VIEW_CONFIG.maxRecords);
    expect(cfg.nameClusters).toBe(DEFAULT_CLUSTER_VIEW_CONFIG.nameClusters);
  });
});

describe('EntityDocumentAvailabilityEngine.HasVectorsForEntity', () => {
  beforeEach(() => seedEntitiesWithVectors([]));

  it('returns false when no entity is supplied', () => {
    expect(EntityDocumentAvailabilityEngine.Instance.HasVectorsForEntity(null)).toBe(false);
  });

  it('returns false when the entity has no populated vectors', () => {
    seedEntitiesWithVectors(['AAAAAAAA-0000-0000-0000-000000000001']);
    expect(EntityDocumentAvailabilityEngine.Instance.HasVectorsForEntity(entity('BBBBBBBB-0000-0000-0000-000000000002'))).toBe(false);
  });

  it('returns true when the entity has populated vectors', () => {
    const id = 'AAAAAAAA-0000-0000-0000-000000000001';
    seedEntitiesWithVectors([id]);
    expect(EntityDocumentAvailabilityEngine.Instance.HasVectorsForEntity(entity(id))).toBe(true);
  });

  it('matches UUIDs case-insensitively (SQL Server vs PostgreSQL casing)', () => {
    seedEntitiesWithVectors(['aaaaaaaa-0000-0000-0000-000000000001']);
    expect(EntityDocumentAvailabilityEngine.Instance.HasVectorsForEntity(entity('AAAAAAAA-0000-0000-0000-000000000001'))).toBe(true);
  });
});

describe('EntityDocumentAvailabilityEngine — documents whose vectors cannot be fetched', () => {
  const engine = EntityDocumentAvailabilityEngine.Instance;
  const internals = engine as unknown as { _entityDocuments: Partial<MJEntityDocumentEntity>[] };
  const provider = {} as IMetadataProvider;
  const canonOnly = entity('E-CANON-ONLY');
  const both = entity('E-BOTH');

  beforeEach(() => {
    internals._entityDocuments = [
      { ID: 'DOC-CANON-1', EntityID: canonOnly.ID, VectorIndexID: null, VectorDatabaseID: null },
      { ID: 'DOC-CANON-2', EntityID: both.ID, VectorIndexID: null, VectorDatabaseID: null },
      { ID: 'DOC-SEARCH', EntityID: both.ID, VectorIndexID: 'INDEX-1', VectorDatabaseID: 'DB-1' },
    ];
    vi.spyOn(engine as unknown as { Load: () => Promise<void> }, 'Load').mockResolvedValue(undefined);
    // Every probed document has stored vectors: Canon writes rows for its own documents too.
    const runViews = async (params: RunViewParams[]) => params.map(() => ({ Success: true, Results: [{ ID: 'ERD' }] }));
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as unknown as RunView);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    internals._entityDocuments = [];
  });

  it('does not report vectors for an entity whose only document names no vector store', async () => {
    await engine.Config(true, undefined, provider);
    expect(engine.HasVectorsForEntity(canonOnly)).toBe(false);
    expect(engine.HasVectorsForEntity(both)).toBe(true);
  });

  it('does not offer such a document as a source', () => {
    expect(engine.GetActiveEntityDocumentsForEntity(canonOnly)).toEqual([]);
    expect(engine.GetActiveEntityDocumentsForEntity(both).map(d => d.ID)).toEqual(['DOC-SEARCH']);
  });
});
