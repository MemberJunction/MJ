#!/usr/bin/env node
/**
 * Repeatable stage-latency benchmark harness for `@memberjunction/clustering-engine`.
 *
 * Measures per-stage durations (`FetchMs`, `ClusterMs`, `SilhouetteMs`, `UmapMs`,
 * `NamingMs`, `TotalMs`) across configurable corpus sizes (default `n = 500, 5000, 50000`).
 *
 * Usage:
 *   node packages/AI/Clustering/benchmarks/stage-timings.mjs
 *   node packages/AI/Clustering/benchmarks/stage-timings.mjs --sizes 500,5000,50000 --auto-k
 *   node packages/AI/Clustering/benchmarks/stage-timings.mjs --skip-umap-above 5000
 */

import { pathToFileURL } from 'node:url';
import {
    ClusteringEngine,
    DefaultClusterConfig,
    InMemoryVectorSource,
} from '../dist/index.js';
import { CreateSeededRandom } from '../../Vectors/Memory/dist/index.js';

/**
 * Generates deterministic multi-cluster synthetic vectors for repeatable benchmarks.
 *
 * @param {number} count
 * @param {number} dims
 * @param {number} clusterCount
 * @param {number} seed
 */
export function BuildSyntheticVectors(count, dims, clusterCount, seed) {
    const rng = CreateSeededRandom(seed);
    const centers = [];
    for (let c = 0; c < clusterCount; c++) {
        const center = new Array(dims).fill(0);
        center[c % dims] = 12 * (Math.floor(c / dims) + 1);
        centers.push(center);
    }

    const vectors = new Array(count);
    for (let i = 0; i < count; i++) {
        const center = centers[i % clusterCount];
        const vec = new Array(dims);
        for (let d = 0; d < dims; d++) {
            vec[d] = center[d] + (rng() - 0.5) * 0.6;
        }
        vectors[i] = {
            Key: `bench-${i}`,
            Label: `Benchmark Record ${i}`,
            Vector: vec,
            Metadata: { cohort: i % clusterCount },
        };
    }
    return vectors;
}

/**
 * Attaches an offline deterministic naming stub onto `engine` so the naming
 * stage exercises cluster sample assembly and timing without external LLM calls.
 */
function attachSimulatedNamer(engine) {
    const target = engine;
    if (!target.namer || typeof target.namer.NameClusters !== 'function') {
        return;
    }
    target.namer.NameClusters = async (clusters, points) => {
        const byCluster = new Map();
        for (const p of points) {
            let list = byCluster.get(p.ClusterIndex);
            if (!list) {
                list = [];
                byCluster.set(p.ClusterIndex, list);
            }
            if (list.length < 12) {
                list.push(p.Label);
            }
        }
        for (const cluster of clusters) {
            const sample = byCluster.get(cluster.Index) ?? [];
            cluster.Label = sample.length > 0 ? `Theme ${cluster.Index + 1} (${sample.length})` : cluster.Label;
        }
    };
}

/**
 * Attaches a fast projection override onto `engine.reducer.Reduce` when supplied.
 */
function attachProjectorOverride(engine, projectorOverride) {
    const target = engine;
    if (target.reducer && typeof projectorOverride === 'function') {
        target.reducer.Reduce = (vectorMap, dimensions, seed) => projectorOverride(vectorMap, dimensions, seed);
    }
}

/**
 * Executes the 5-stage clustering benchmark across `Sizes`.
 *
 * @param {object} [options]
 */
export async function RunStageBenchmarks(options = {}) {
    const sizes = options.Sizes ?? [500, 5000, 50000];
    const dims = options.Dimensions ?? 16;
    const clusterCount = options.ClusterCount ?? 5;
    const seed = options.Seed ?? 42;
    const silhouetteSampleSize = options.SilhouetteSampleSize ?? 2500;
    const autoK = options.AutoK ?? false;
    const strategy = options.Strategy;
    const skipProjectionAbove = options.SkipProjectionAbove ?? Infinity;
    const namingMode = options.NamingMode ?? 'simulated';
    const projectorOverride = options.ProjectorOverride;

    const runs = [];
    for (const n of sizes) {
        const vectors = BuildSyntheticVectors(n, dims, clusterCount, seed);
        const source = new InMemoryVectorSource(vectors);
        const engine = new ClusteringEngine();

        if (namingMode === 'simulated') {
            attachSimulatedNamer(engine);
        }
        if (projectorOverride) {
            attachProjectorOverride(engine, projectorOverride);
        }

        const skipProjection = n > skipProjectionAbove;
        const config = {
            ...DefaultClusterConfig(),
            Algorithm: 'kmeans',
            ...(autoK ? { AutoK: true } : { K: Math.min(clusterCount, n) }),
            ...(strategy ? { Strategy: strategy } : {}),
            DistanceMetric: 'euclidean',
            MaxRecords: n,
            Dimensions: 2,
            SkipProjection: skipProjection,
            NameClusters: namingMode !== 'skip',
            Seed: seed,
            SilhouetteSampleSize: silhouetteSampleSize,
        };
        if (autoK) {
            delete config.K;
        }

        const result = await engine.RunPipeline(config, source);
        const timings = result.Metrics.StageTimingsMs ?? {
            FetchMs: 0,
            ClusterMs: 0,
            SilhouetteMs: 0,
            UmapMs: 0,
            NamingMs: 0,
            TotalMs: result.Metrics.ComputationTimeMs,
        };

        runs.push({
            n,
            k: result.Metrics.ClusterCount,
            silhouetteScore: result.Metrics.SilhouetteScore,
            silhouetteSampled: Boolean(result.Metrics.SilhouetteSampled),
            silhouetteSampleSize: result.Metrics.SilhouetteSampleSize ?? n,
            umapExecuted: !skipProjection,
            stageTimingsMs: {
                fetchMs: timings.FetchMs,
                clusterMs: timings.ClusterMs,
                silhouetteMs: timings.SilhouetteMs,
                umapMs: timings.UmapMs,
                namingMs: timings.NamingMs,
                totalMs: timings.TotalMs,
            },
        });
    }

    return {
        schemaVersion: '1.0',
        seed,
        dimensions: dims,
        expectedClusterCount: clusterCount,
        autoK,
        strategy: strategy ?? (autoK ? 'xmeans' : 'fixed'),
        silhouetteSampleSize,
        namingMode,
        runs,
    };
}

function parseCliArgs(argv) {
    const opts = {};
    for (let i = 2; i < argv.length; i++) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === '--sizes' && next) {
            opts.Sizes = next.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
            i++;
        } else if (arg === '--dims' && next) {
            opts.Dimensions = Number(next);
            i++;
        } else if (arg === '--clusters' && next) {
            opts.ClusterCount = Number(next);
            i++;
        } else if (arg === '--seed' && next) {
            opts.Seed = Number(next);
            i++;
        } else if (arg === '--sample-size' && next) {
            opts.SilhouetteSampleSize = Number(next);
            i++;
        } else if (arg === '--skip-umap-above' && next) {
            opts.SkipProjectionAbove = Number(next);
            i++;
        } else if (arg === '--strategy' && next) {
            opts.Strategy = next;
            i++;
        } else if (arg === '--naming' && next) {
            opts.NamingMode = next;
            i++;
        } else if (arg === '--auto-k') {
            opts.AutoK = true;
        }
    }
    return opts;
}

const isMain = typeof process !== 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    const cliOpts = parseCliArgs(process.argv);
    const report = await RunStageBenchmarks(cliOpts);
    console.log(JSON.stringify(report, null, 2));
}
