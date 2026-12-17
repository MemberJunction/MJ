import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { ClusterConfig, ClusterInputVector, IClusterVectorSource, VectorChunk } from '../../types';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

/** MB of JS heap still in use after a full garbage collection. Unlike a plain `heapUsed`, this does not depend on when V8 last collected. */
export function LiveHeapMB(): number {
  collectGarbage();
  collectGarbage();
  return process.memoryUsage().heapUsed / 1048576;
}

/**
 * Wraps a vector source and records the highest live heap seen while its stream is being read.
 * Measuring during the stream matters: a pipeline that collects the whole corpus and drops it at the
 * end looks fine afterwards.
 */
export class HeapSampledVectorSource implements IClusterVectorSource {
  private baselineMB = 0;
  private peakMB = 0;

  constructor(
    private readonly inner: IClusterVectorSource & Required<Pick<IClusterVectorSource, 'StreamVectors' | 'CountVectors'>>,
    private readonly samplesPerStream = 4,
  ) {}

  /** Starts a new measurement from the current live heap. */
  public Reset(): void {
    this.baselineMB = LiveHeapMB();
    this.peakMB = 0;
  }

  /** Highest live heap above the baseline since the last {@link Reset}, in MB. */
  public get PeakMB(): number {
    return this.peakMB;
  }

  public CountVectors(config: ClusterConfig): Promise<number> {
    return this.inner.CountVectors(config);
  }

  public FetchVectors(config: ClusterConfig): Promise<ClusterInputVector[]> {
    return this.inner.FetchVectors(config);
  }

  public async *StreamVectors(config: ClusterConfig, pageSize?: number): AsyncGenerator<VectorChunk, void, undefined> {
    const total = await this.inner.CountVectors(config);
    const sampleEvery = Math.max(1, Math.floor(total / this.samplesPerStream));
    let nextSampleAt = sampleEvery;
    let streamed = 0;
    for await (const chunk of this.inner.StreamVectors(config, pageSize)) {
      streamed += chunk.length;
      yield chunk;
      if (streamed >= nextSampleAt) {
        this.peakMB = Math.max(this.peakMB, LiveHeapMB() - this.baselineMB);
        // Skip past everything already streamed, so a chunk larger than `sampleEvery` is sampled once.
        nextSampleAt = (Math.floor(streamed / sampleEvery) + 1) * sampleEvery;
      }
    }
  }
}
