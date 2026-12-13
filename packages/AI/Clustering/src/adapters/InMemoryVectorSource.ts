/**
 * @fileoverview A trivial in-memory {@link IClusterVectorSource}.
 *
 * Useful for tests, demos, and callers that already have vectors in hand and
 * just want to run the engine pipeline over them. Server / client transport
 * adapters (fetching from Entity Document Runs over SQL or GraphQL) are wired
 * in separate increments — this provides the clean seam in the meantime.
 */

import { ClusterConfig, ClusterInputVector, IClusterVectorSource, VectorChunk } from '../types';
import { DEFAULT_VECTOR_STREAM_PAGE_SIZE, MAX_VECTOR_STREAM_PAGE_SIZE } from './EntityDocumentVectorSource';

/**
 * An {@link IClusterVectorSource} backed by an in-memory array of vectors.
 * Honors the config's `MaxRecords` cap in {@link FetchVectors} and optional
 * `MaxVectors` ceiling in {@link StreamVectors}.
 */
export class InMemoryVectorSource implements IClusterVectorSource {
    /**
     * @param vectors The vectors to serve.
     */
    constructor(private readonly vectors: ClusterInputVector[]) {}

    /** @inheritdoc */
    public async FetchVectors(config: ClusterConfig): Promise<ClusterInputVector[]> {
        const max = config.MaxRecords && config.MaxRecords > 0 ? config.MaxRecords : this.vectors.length;
        return this.vectors.slice(0, max);
    }

    /** @inheritdoc */
    public async CountVectors(config: ClusterConfig): Promise<number> {
        if (config.MaxVectors !== undefined) {
            if (!Number.isFinite(config.MaxVectors) || config.MaxVectors < 0) {
                throw new Error(`ClusterConfig.MaxVectors must be a non-negative finite number, got ${config.MaxVectors}`);
            }
            return Math.min(Math.trunc(config.MaxVectors), this.vectors.length);
        }
        return this.vectors.length;
    }

    /**
     * Stream vectors in bounded {@link VectorChunk} pages for streaming clustering drivers.
     *
     * @param config Clustering configuration (honors optional `MaxVectors`).
     * @param pageSize Number of vectors per yielded chunk (clamped to `[1, MAX_VECTOR_STREAM_PAGE_SIZE]`).
     */
    public async *StreamVectors(
        config: ClusterConfig,
        pageSize: number = DEFAULT_VECTOR_STREAM_PAGE_SIZE,
    ): AsyncGenerator<VectorChunk, void, undefined> {
        if (!Number.isFinite(pageSize) || pageSize <= 0) {
            throw new Error(`InMemoryVectorSource.StreamVectors pageSize must be a positive finite number, got ${pageSize}`);
        }
        if (config.MaxVectors !== undefined && (!Number.isFinite(config.MaxVectors) || config.MaxVectors < 0)) {
            throw new Error(`ClusterConfig.MaxVectors must be a non-negative finite number, got ${config.MaxVectors}`);
        }

        const effectivePageSize = Math.min(Math.max(1, Math.trunc(pageSize)), MAX_VECTOR_STREAM_PAGE_SIZE);
        const limit = config.MaxVectors !== undefined
            ? Math.min(Math.trunc(config.MaxVectors), this.vectors.length)
            : this.vectors.length;

        for (let offset = 0; offset < limit; offset += effectivePageSize) {
            const end = Math.min(offset + effectivePageSize, limit);
            yield this.vectors.slice(offset, end);
        }
    }
}
