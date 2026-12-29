import { describe, expect, it } from 'vitest';
import { InMemoryVectorSource } from '../adapters/InMemoryVectorSource';
import { ClusterConfig, ClusterInputVector, DefaultClusterConfig } from '../types';

function makeVectors(count: number): ClusterInputVector[] {
  return Array.from({ length: count }, (_, idx) => ({
    Key: `k-${idx}`,
    Label: `Label ${idx}`,
    Vector: [idx, idx * 0.5],
  }));
}

describe('InMemoryVectorSource', () => {
  it('honors MaxRecords in FetchVectors and returns full corpus when MaxRecords is unset', async () => {
    const source = new InMemoryVectorSource(makeVectors(10));
    const capped = await source.FetchVectors({ ...DefaultClusterConfig(), MaxRecords: 4 });
    expect(capped.map((v) => v.Key)).toEqual(['k-0', 'k-1', 'k-2', 'k-3']);

    const full = await source.FetchVectors({ ...DefaultClusterConfig(), MaxRecords: 0 });
    expect(full).toHaveLength(10);
  });

  it('counts matching vectors with and without MaxVectors ceiling and rejects invalid MaxVectors', async () => {
    const source = new InMemoryVectorSource(makeVectors(15));
    expect(await source.CountVectors(DefaultClusterConfig())).toBe(15);
    expect(await source.CountVectors({ ...DefaultClusterConfig(), MaxVectors: 7.9 })).toBe(7);
    expect(await source.CountVectors({ ...DefaultClusterConfig(), MaxVectors: 0 })).toBe(0);
    expect(await source.CountVectors({ ...DefaultClusterConfig(), MaxVectors: 100 })).toBe(15);

    await expect(source.CountVectors({ ...DefaultClusterConfig(), MaxVectors: -1 })).rejects.toThrow(/MaxVectors/);
    await expect(source.CountVectors({ ...DefaultClusterConfig(), MaxVectors: Number.NaN })).rejects.toThrow(/MaxVectors/);
  });

  it('streams chunks bounded by pageSize and MaxVectors and validates inputs', async () => {
    const source = new InMemoryVectorSource(makeVectors(11));
    const config: ClusterConfig = { ...DefaultClusterConfig(), MaxVectors: 9 };

    const chunks: ClusterInputVector[][] = [];
    for await (const chunk of source.StreamVectors(config, 4)) {
      chunks.push(chunk);
    }
    expect(chunks.map((c) => c.length)).toEqual([4, 4, 1]);
    expect(chunks.flat().map((v) => v.Key)).toEqual(makeVectors(9).map((v) => v.Key));

    // MaxVectors = 0 yields zero chunks
    const emptyChunks: ClusterInputVector[][] = [];
    for await (const chunk of source.StreamVectors({ ...DefaultClusterConfig(), MaxVectors: 0 }, 4)) {
      emptyChunks.push(chunk);
    }
    expect(emptyChunks).toEqual([]);

    const consumeInvalidPage = async () => {
      const observed: ClusterInputVector[] = [];
      for await (const chunk of source.StreamVectors(DefaultClusterConfig(), 0)) {
        observed.push(...chunk);
      }
      return observed;
    };
    await expect(consumeInvalidPage()).rejects.toThrow(/pageSize/);

    const consumeInvalidMax = async () => {
      const observed: ClusterInputVector[] = [];
      for await (const chunk of source.StreamVectors({ ...DefaultClusterConfig(), MaxVectors: -2 }, 4)) {
        observed.push(...chunk);
      }
      return observed;
    };
    await expect(consumeInvalidMax()).rejects.toThrow(/MaxVectors/);
  });
});
