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
export { EntityDocumentVectorSource } from './adapters/EntityDocumentVectorSource';
export {
  BaseClusterAlgorithm,
  IClusterAlgorithmDriver,
  ClusterDriverCapabilities,
  ClusterDriverContext,
  VectorClusterResult,
  VectorClusterMetadata,
} from './drivers/BaseClusterAlgorithm';
export { InProcessClusterDriver, IN_PROCESS_CLUSTER_DRIVER_KEY, LoadInProcessClusterDriver } from './drivers/InProcessClusterDriver';
export * from './canon/CanonReviewRequestClusterer';
export * from './canon/CanonStewardGovernance';
export * from './canon/CanonNearDuplicateConceptFinder';

import { LoadInProcessClusterDriver } from './drivers/InProcessClusterDriver';

/**
 * Ensures built-in clustering algorithm drivers (including {@link InProcessClusterDriver})
 * are loaded and registered with `MJGlobal.Instance.ClassFactory`.
 */
export function EnsureClusterDriversRegistered(): void {
  LoadInProcessClusterDriver();
}

EnsureClusterDriversRegistered();
