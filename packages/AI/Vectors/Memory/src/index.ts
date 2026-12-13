/**
 * @module @memberjunction/ai-vectors-memory
 * @description In-memory vector similarity search service for MemberJunction
 */

export {
  SimpleVectorService,
  SimpleVectorServiceOptions,
  VectorEntry,
  VectorInputEntry,
  VectorValues,
  VectorSearchResult,
  ClusterResult,
  ClusterMetadata,
  ClusteringRunOptions,
  SilhouetteScoreResult,
  ClampSilhouetteSampleSize,
  DEFAULT_SILHOUETTE_SAMPLE_SIZE,
  MIN_SILHOUETTE_SAMPLE_SIZE,
  MAX_SILHOUETTE_SAMPLE_SIZE,
} from './models/SimpleVectorService';

export { CreateSeededRandom, RandomGenerator } from './models/SeededRandom';

export * from './models/VectorKernels';
export * from './models/VectorStore';
export * from './models/VectorAccelerator';
export * from './models/StoredVector';
export * from './models/MetadataFilterEvaluator';

export { SimpleVectorDatabase, LoadSimpleVectorDatabase } from './models/SimpleVectorDatabase';
export { SimpleVectorServiceProvider, SimpleVectorIndexCache, LoadSimpleVectorServiceProvider } from './models/SimpleVectorServiceProvider';