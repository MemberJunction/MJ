import { CachedClusterLabelEntry, ClusterLabelCache } from '@memberjunction/viewing-core';
import { ClusterAlgorithm, ClusterPoint } from '../clustering.types';

/**
 * Configuration for the Cluster **view type** (the entity-viewer plug-in), persisted per
 * `UserView` in `DisplayState.viewTypeConfigs` keyed by the Cluster `MJ: View Types` row ID.
 *
 * This is the plug-in-owned config shape referenced opaquely by the host as
 * `Record<string, unknown>`; the Cluster renderer + prop-sheet interpret it with this type.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ClusterViewConfig {
  /** Clustering algorithm. */
  algorithm: ClusterAlgorithm;
  /** Number of clusters for K-Means (ignored for DBSCAN). */
  k: number;
  /** Projected layout dimensionality: 2 (SVG) or 3 (rotatable). */
  dimensions: 2 | 3;
  /** Legend mode: color by assigned cluster (default) or by source entity. */
  colorBy: 'cluster' | 'entity';
  /** Maximum records to fetch for clustering. */
  maxRecords: number;
  /** Whether to name clusters with an LLM (server-side). */
  nameClusters: boolean;
  /** Whether to draw translucent dashed 2D convex hull polygons around clusters. */
  showConvexHulls: boolean;
  /** Whether to draw 2-sigma outlier callout rings around distant cluster points. */
  showOutlierCallouts: boolean;
  /** Whether to render floating semantic cluster name badges above each hull. */
  showSemanticLabels: boolean;
  /** Optional persisted semantic cluster labels keyed by deterministic membership fingerprint. */
  cachedLabels?: ClusterLabelCache;
}

/** Sensible defaults for a fresh Cluster view. */
export const DEFAULT_CLUSTER_VIEW_CONFIG: ClusterViewConfig = {
  algorithm: 'kmeans',
  k: 5,
  dimensions: 2,
  colorBy: 'cluster',
  maxRecords: 500,
  nameClusters: true,
  showConvexHulls: true,
  showOutlierCallouts: true,
  showSemanticLabels: true,
};

/** FNV-1a 64-bit offset basis and prime for deterministic cluster membership fingerprints. */
const FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

/**
 * Computes a fast, deterministic FNV-1a 64-bit hex fingerprint for a clustering result.
 * Independent of input point ordering because `ClusterId:VectorKey` pairs are sorted first.
 */
export function ComputeClusterMembershipFingerprint(
  algorithm: ClusterAlgorithm,
  k: number,
  entityDocumentId: string,
  points: readonly Pick<ClusterPoint, 'ClusterId' | 'VectorKey'>[]
): string {
  const normalizedDocId = (entityDocumentId ?? '').trim().toLowerCase();
  const pairs = points
    .map((p) => `${p.ClusterId}:${p.VectorKey}`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = `${algorithm}|${k}|${normalizedDocId}|${pairs.join('|')}`;

  let hash = FNV1A_64_OFFSET_BASIS;
  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i);
    hash ^= BigInt(code & 0xff);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
    if (code > 0xff) {
      hash ^= BigInt((code >> 8) & 0xff);
      hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
    }
  }
  const hex = hash.toString(16).padStart(16, '0');
  return `v1:${algorithm}:${k}:${hex}`;
}

/**
 * Safely parses and validates an opaque `cachedLabels` object into a strongly-typed
 * {@link ClusterLabelCache}, returning `undefined` when absent or malformed.
 */
export function ParseClusterLabelCache(raw: unknown): ClusterLabelCache | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const fingerprint = typeof rec['fingerprint'] === 'string' ? rec['fingerprint'].trim() : '';
  if (!fingerprint || !Array.isArray(rec['labels'])) {
    return undefined;
  }
  const updatedAt = typeof rec['updatedAt'] === 'string' && rec['updatedAt'].trim()
    ? rec['updatedAt'].trim()
    : new Date(0).toISOString();

  const labels: CachedClusterLabelEntry[] = [];
  for (const entry of rec['labels']) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const item = entry as Record<string, unknown>;
    if (typeof item['clusterId'] !== 'number' || !Number.isInteger(item['clusterId'])) {
      continue;
    }
    const label = typeof item['label'] === 'string' ? item['label'].trim() : '';
    if (!label) {
      continue;
    }
    labels.push({
      clusterId: item['clusterId'],
      label,
      ...(typeof item['isUserEdited'] === 'boolean' ? { isUserEdited: item['isUserEdited'] } : {}),
    });
  }

  return {
    fingerprint,
    updatedAt,
    labels,
  };
}

/**
 * Normalizes an opaque host config map into a fully-populated {@link ClusterViewConfig},
 * filling any missing keys from {@link DEFAULT_CLUSTER_VIEW_CONFIG}. Tolerant of partial or
 * empty input (e.g. a brand-new view with no saved config).
 */
export function ToClusterViewConfig(raw: Record<string, unknown> | null | undefined): ClusterViewConfig {
  const r = raw ?? {};
  const algorithm = r['algorithm'] === 'dbscan' ? 'dbscan' : 'kmeans';
  const dimensions = r['dimensions'] === 3 ? 3 : 2;
  const colorBy = r['colorBy'] === 'entity' ? 'entity' : 'cluster';
  const cachedLabels = ParseClusterLabelCache(r['cachedLabels']);
  return {
    algorithm,
    k: typeof r['k'] === 'number' ? (r['k'] as number) : DEFAULT_CLUSTER_VIEW_CONFIG.k,
    dimensions,
    colorBy,
    maxRecords: typeof r['maxRecords'] === 'number' ? (r['maxRecords'] as number) : DEFAULT_CLUSTER_VIEW_CONFIG.maxRecords,
    nameClusters: typeof r['nameClusters'] === 'boolean' ? (r['nameClusters'] as boolean) : DEFAULT_CLUSTER_VIEW_CONFIG.nameClusters,
    showConvexHulls: typeof r['showConvexHulls'] === 'boolean' ? (r['showConvexHulls'] as boolean) : DEFAULT_CLUSTER_VIEW_CONFIG.showConvexHulls,
    showOutlierCallouts: typeof r['showOutlierCallouts'] === 'boolean' ? (r['showOutlierCallouts'] as boolean) : DEFAULT_CLUSTER_VIEW_CONFIG.showOutlierCallouts,
    showSemanticLabels: typeof r['showSemanticLabels'] === 'boolean' ? (r['showSemanticLabels'] as boolean) : DEFAULT_CLUSTER_VIEW_CONFIG.showSemanticLabels,
    ...(cachedLabels ? { cachedLabels } : {}),
  };
}

/** @deprecated Use {@link ToClusterViewConfig}. */
export function toClusterViewConfig(raw: Record<string, unknown> | null | undefined): ClusterViewConfig {
  return ToClusterViewConfig(raw);
}
