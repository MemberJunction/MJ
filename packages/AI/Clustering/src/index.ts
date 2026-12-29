/**
 * @module @memberjunction/clustering-engine
 * @description Framework-agnostic clustering + dimensionality-reduction engine
 * with persistence to the MJ Cluster Analysis entities.
 */

export * from './types';
export { DimensionalityReducer, ProjectionDimensions, ProjectedCoord } from './DimensionalityReducer';
export { ClusterNamer, CLUSTER_NAMING_PROMPT_NAME } from './ClusterNamer';
export { ClusteringEngine, PersistedProjectedPoints } from './ClusteringEngine';
export { InMemoryVectorSource } from './adapters/InMemoryVectorSource';
export {
  EntityDocumentVectorSource,
  DEFAULT_VECTOR_STREAM_PAGE_SIZE,
  MAX_VECTOR_STREAM_PAGE_SIZE,
} from './adapters/EntityDocumentVectorSource';
export {
  VectorNormL2,
  NormalizeVectorL2,
  NormalizeBatchL2,
  NormalizeCentroidsL2,
  CosineSimilarity,
  SquaredL2Distance,
  DEFAULT_UNIT_NORM_TOLERANCE,
} from './utils/VectorNormalization';
export {
  SeededReservoirSampler,
  BoundedClusterTopMSelector,
  ComputeVectorCentroidDistance,
  SelectStratifiedUmapSample,
  RepresentativeCandidate,
} from './utils/StreamingSampling';
export {
  BaseClusterAlgorithm,
  IClusterAlgorithmDriver,
  ClusterDriverCapabilities,
  ClusterDriverContext,
  VectorClusterResult,
  VectorClusterMetadata,
} from './drivers/BaseClusterAlgorithm';
export { InProcessClusterDriver, IN_PROCESS_CLUSTER_DRIVER_KEY, LoadInProcessClusterDriver } from './drivers/InProcessClusterDriver';
export {
  RemoteEMeansClusterDriver,
  RemoteEMeansError,
  RemoteEMeansErrorCode,
  REMOTE_EMEANS_CLUSTER_DRIVER_KEY,
  MJ_EMEANS_SERVICE_URL_ENV,
  MJ_EMEANS_API_KEY_ENV,
  MJ_EMEANS_ALLOWED_HOSTS_ENV,
  DEFAULT_EMEANS_TIMEOUT_MS,
  DEFAULT_EMEANS_BATCH_SIZE,
  DEFAULT_EMEANS_MAX_RETRIES,
  DEFAULT_EMEANS_EPOCHS,
  LoadRemoteEMeansClusterDriver,
} from './drivers/RemoteEMeansClusterDriver';
export * from './canon/CanonReviewRequestClusterer';
export * from './canon/CanonStewardGovernance';
export * from './canon/CanonNearDuplicateConceptFinder';

import { LoadInProcessClusterDriver } from './drivers/InProcessClusterDriver';
import { LoadRemoteEMeansClusterDriver } from './drivers/RemoteEMeansClusterDriver';

/**
 * Ensures built-in clustering algorithm drivers (including {@link InProcessClusterDriver}
 * and {@link RemoteEMeansClusterDriver}) are loaded and registered with `MJGlobal.Instance.ClassFactory`.
 */
export function EnsureClusterDriversRegistered(): void {
  LoadInProcessClusterDriver();
  LoadRemoteEMeansClusterDriver();
}

EnsureClusterDriversRegistered();
