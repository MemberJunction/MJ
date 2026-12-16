/**
 * @fileoverview Remote streaming {@link BaseClusterAlgorithm} driver targeting an optional
 * server-configured Python Faiss e-means HTTP service (`MJ_EMEANS_SERVICE_URL` or constructor
 * `ServiceUrl`, with optional server-side `MJ_EMEANS_ALLOWED_HOSTS` / constructor
 * `AllowedHosts` or `AllowServiceUrlOverride` guarding per-call `DriverOptions.ServiceUrl`).
 *
 * Streams bounded vector chunks incrementally via the remote session protocol
 * (`POST /v1/sessions` -> `POST /v1/sessions/:id/chunks` -> `POST /v1/sessions/:id/finalize`)
 * without holding the entire vector corpus in Node memory, L2-normalizes outgoing chunks when
 * `DistanceMetric === 'cosine'`, forwards deterministic `Seed`, and re-normalizes returned
 * centroids with {@link NormalizeCentroidsL2}.
 *
 * @module @memberjunction/clustering-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { DistanceMetric } from '@memberjunction/ai-vectors-memory';
import {
  ClusterConfig,
  ClusterInputVector,
  RemoteEMeansConfig,
  ToVectorMetric,
  VectorChunk,
} from '../types';
import { NormalizeBatchL2, NormalizeCentroidsL2 } from '../utils/VectorNormalization';
import {
  BaseClusterAlgorithm,
  ClusterDriverCapabilities,
  ClusterDriverContext,
  VectorClusterResult,
} from './BaseClusterAlgorithm';

export type { RemoteEMeansConfig };

/** ClassFactory registration key for {@link RemoteEMeansClusterDriver}. */
export const REMOTE_EMEANS_CLUSTER_DRIVER_KEY = 'RemoteEMeans';

/** Environment variable specifying the external Python Faiss e-means service base URL. */
export const MJ_EMEANS_SERVICE_URL_ENV = 'MJ_EMEANS_SERVICE_URL';

/** Environment variable specifying an optional bearer/API key for the remote e-means service. */
export const MJ_EMEANS_API_KEY_ENV = 'MJ_EMEANS_API_KEY';

/** Environment variable specifying a comma-separated host allowlist for dynamic ServiceUrl overrides. */
export const MJ_EMEANS_ALLOWED_HOSTS_ENV = 'MJ_EMEANS_ALLOWED_HOSTS';

/** Default HTTP request timeout (ms) when neither context nor config specifies one. */
export const DEFAULT_EMEANS_TIMEOUT_MS = 120_000; // Tuning: 2m default HTTP timeout for remote clustering requests

/** Default number of vectors uploaded per HTTP streaming chunk. */
export const DEFAULT_EMEANS_BATCH_SIZE = 2_000; // Tuning: default chunk batch size matching EntityDocumentVectorSource keyset page size

/** Default transient retry count for idempotent HTTP requests (5xx / 429 / network failures). */
export const DEFAULT_EMEANS_MAX_RETRIES = 2; // ResourceGuard: bounded retry attempts for transient remote service failures

/** Default number of e-means training epochs (`nepochs`). */
export const DEFAULT_EMEANS_EPOCHS = 5; // Tuning: Faiss e-means scaling-law default epoch budget

const RETRY_BACKOFF_BASE_MS = 200; // Tuning: initial exponential backoff delay (ms) between transient HTTP retries
const BINARY_FRAME_HEADER_BYTES = 8; // ProtocolLimit: 4-byte uint32 vector count + 4-byte uint32 dimension header
const FLOAT32_BYTES_PER_ELEMENT = 4; // ProtocolLimit: IEEE-754 float32 byte width per vector component
const PROGRESS_UPLOAD_START = 0.05; // Tuning: progress fraction emitted when remote session starts
const PROGRESS_UPLOAD_MAX = 0.85; // Tuning: maximum progress fraction during chunk uploads before finalize
const PROGRESS_UPLOAD_STEP = 0.05; // Tuning: per-chunk progress increment during streaming upload
const MAX_ERROR_BODY_PREVIEW_CHARS = 500; // Tuning: cap HTTP error body excerpt included in exception messages

/** Error category codes surfaced by {@link RemoteEMeansError}. */
export type RemoteEMeansErrorCode =
  | 'MISSING_SERVICE_URL'
  | 'INVALID_CONFIG'
  | 'UNSAFE_SERVICE_URL'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE';

/**
 * Typed error raised by {@link RemoteEMeansClusterDriver} for configuration, SSRF validation,
 * timeout, cancellation, HTTP status, network, and response-contract failures.
 */
export class RemoteEMeansError extends Error {
  /** Machine-readable failure classification code. */
  public readonly Code: RemoteEMeansErrorCode;
  /** HTTP status code when the failure originated from an HTTP response. */
  public readonly StatusCode?: number;
  /** Target endpoint path or sanitized URL associated with the failure. */
  public readonly Endpoint?: string;
  /** Underlying caught error, if any. */
  public readonly CauseError?: Error;

  constructor(
    code: RemoteEMeansErrorCode,
    message: string,
    details?: { StatusCode?: number; Endpoint?: string; CauseError?: Error },
  ) {
    super(message);
    this.name = 'RemoteEMeansError';
    this.Code = code;
    this.StatusCode = details?.StatusCode;
    this.Endpoint = details?.Endpoint;
    this.CauseError = details?.CauseError;
  }
}

interface ResolvedEndpoint {
  BaseUrl: string;
  ApiKey?: string;
  AuthHeaderName: string;
}

interface ResolvedRuntimeOptions {
  K: number;
  BatchSize: number;
  TimeoutMs: number;
  MaxRetries: number;
  Epochs: number;
  BatchLaw: 'auto' | 'quality' | 'throughput';
  BinaryUpload: boolean;
}

interface StartSessionResponse {
  session_id: string;
}

interface AppendChunkResponse {
  session_id?: string;
  chunk_count?: number;
  chunk_vectors?: number;
  total_vectors?: number;
  dimensions?: number;
}

interface FinalizeSessionResponse {
  centroids: number[][];
  assignments: number[];
  distances?: number[];
  iterations?: number;
  inertia?: number;
  metric?: string;
  seed?: number | null;
  cluster_duration_ms?: number;
}

const REMOTE_EMEANS_CAPABILITIES: ClusterDriverCapabilities = Object.freeze({
  SupportedAlgorithms: Object.freeze(['kmeans'] as const),
  SupportedMetrics: Object.freeze(['cosine', 'euclidean'] as const),
  SupportsAutoK: false,
  SupportsStreaming: true,
  SupportsCancellation: true,
  SupportsDeterministicSeed: true,
  ExecutionMode: 'remote',
});

/**
 * Remote streaming clustering driver registered under `'RemoteEMeans'`.
 *
 * Connects to an optional standalone Python Faiss e-means service configured on the server
 * via `MJ_EMEANS_SERVICE_URL` or constructor `ServiceUrl` (caller-supplied
 * `ClusterConfig.DriverOptions.ServiceUrl` fails closed unless permitted by the server origin,
 * server `AllowedHosts`, or constructor `AllowServiceUrlOverride`). Implements both
 * {@link ClusterStream} (true incremental streaming from `AsyncIterable<VectorChunk>`) and
 * {@link DoCluster} (chunked slicing over in-memory arrays) using the same binary Float32
 * session protocol.
 */
@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')
export class RemoteEMeansClusterDriver extends BaseClusterAlgorithm {
  private readonly defaultOptions: RemoteEMeansConfig;

  constructor(defaultOptions?: RemoteEMeansConfig) {
    super();
    this.defaultOptions = defaultOptions ?? {};
  }

  /** @inheritdoc */
  public override get DriverKey(): string {
    return REMOTE_EMEANS_CLUSTER_DRIVER_KEY;
  }

  /** @inheritdoc */
  public override get Capabilities(): ClusterDriverCapabilities {
    return REMOTE_EMEANS_CAPABILITIES;
  }

  /**
   * Returns `true` only when a valid service URL resolves within the server-trusted boundary
   * (`MJ_EMEANS_SERVICE_URL`, constructor `ServiceUrl`, server `AllowedHosts`, or constructor
   * `AllowServiceUrlOverride`). Caller-supplied `config.DriverOptions.ServiceUrl` alone fails
   * closed when the server has not opted in. When `false`, {@link ClusteringEngine.ResolveDriver}
   * skips automatic large-scale routing to this driver and falls back cleanly to `'InProcess'`.
   */
  public override IsConfigured(config?: ClusterConfig): boolean {
    try {
      this.resolveEndpoint(config?.DriverOptions);
      return true;
    } catch {
      return false;
    }
  }

  /** @inheritdoc */
  protected override async DoCluster(
    vectors: readonly ClusterInputVector[],
    config: ClusterConfig,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult> {
    const endpoint = this.resolveEndpoint(config.DriverOptions);
    const runtime = this.resolveRuntimeOptions(config, context);

    if (vectors.length === 0) {
      context?.OnProgress?.(1, 'No vectors to cluster');
      return buildEmptyRemoteResult(ToVectorMetric(config.DistanceMetric), config.Seed);
    }

    return this.executeStreamSession(
      sliceVectorsToChunks(vectors, runtime.BatchSize),
      config,
      endpoint,
      runtime,
      context,
    );
  }

  /**
   * Stream vector chunks incrementally to the remote Python e-means service without retaining
   * raw embedding vectors in Node memory across batches.
   *
   * @param vectorStream Async iterable yielding bounded {@link VectorChunk} batches.
   * @param config Clustering configuration (requires finite `K >= 1` and `'kmeans'`).
   * @param context Optional execution context (`AbortSignal`, `TimeoutMs`, `OnProgress`).
   * @returns Standardized {@link VectorClusterResult} with re-normalized centroids (for cosine)
   *   and `DistancesToCentroid` / `DistanceKeys`.
   */
  public override async ClusterStream(
    vectorStream: AsyncIterable<VectorChunk>,
    config: ClusterConfig,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult> {
    this.ValidateStreamCall(config, context);
    const endpoint = this.resolveEndpoint(config.DriverOptions);
    const runtime = this.resolveRuntimeOptions(config, context);
    return this.executeStreamSession(vectorStream, config, endpoint, runtime, context);
  }

  /** Run the start -> chunks -> finalize remote clustering session with guaranteed abort cleanup. */
  private async executeStreamSession(
    vectorStream: AsyncIterable<VectorChunk>,
    config: ClusterConfig,
    endpoint: ResolvedEndpoint,
    runtime: ResolvedRuntimeOptions,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult> {
    this.throwAbortedIfNeeded(context?.AbortSignal);

    const metric = ToVectorMetric(config.DistanceMetric);
    const headers = buildAuthHeaders(endpoint);
    const keys: string[] = [];
    let sessionId: string | null = null;
    let finalized = false;
    let expectedDimensions: number | undefined;
    let chunkIndex = 0;

    try {
      for await (const rawChunk of vectorStream) {
        this.throwAbortedIfNeeded(context?.AbortSignal);
        if (rawChunk.length === 0) {
          continue;
        }

        expectedDimensions = validateChunkVectors(rawChunk, expectedDimensions);
        if (sessionId === null) {
          context?.OnProgress?.(PROGRESS_UPLOAD_START, 'Starting remote e-means clustering session');
          sessionId = await this.startRemoteSession(endpoint, headers, expectedDimensions, config, runtime, context);
        }

        await this.uploadChunk(endpoint, headers, sessionId, chunkIndex, rawChunk, expectedDimensions, config, runtime, context);
        appendKeys(keys, rawChunk);
        chunkIndex++;

        const uploadProgress = Math.min(PROGRESS_UPLOAD_MAX, PROGRESS_UPLOAD_START + chunkIndex * PROGRESS_UPLOAD_STEP);
        context?.OnProgress?.(uploadProgress, `Uploaded ${keys.length} vectors to remote e-means session`);
      }

      if (keys.length === 0 || sessionId === null) {
        context?.OnProgress?.(1, 'No vectors to cluster');
        return buildEmptyRemoteResult(metric, config.Seed);
      }

      const rawResponse = await this.finalizeRemoteSession(endpoint, headers, sessionId, config, runtime, context);
      finalized = true;
      context?.OnProgress?.(1, 'Remote e-means clustering complete');
      return buildVectorClusterResult(rawResponse, keys, config, metric);
    } finally {
      if (sessionId !== null && !finalized) {
        await this.bestEffortDeleteSession(endpoint, headers, sessionId, runtime.TimeoutMs);
      }
    }
  }

  /** Validate and resolve the remote service URL and credentials with SSRF protections. */
  private resolveEndpoint(callOptions?: RemoteEMeansConfig): ResolvedEndpoint {
    const envUrl = readProcessEnv(MJ_EMEANS_SERVICE_URL_ENV);
    const envKey = readProcessEnv(MJ_EMEANS_API_KEY_ENV);
    const envAllowedHosts = parseAllowedHosts(readProcessEnv(MJ_EMEANS_ALLOWED_HOSTS_ENV));
    // Security: trust boundary allowlist comes strictly from server env + constructor options.
    // Never merge caller-supplied callOptions.AllowedHosts into the trusted allowlist.
    const serverAllowedHosts = mergeAllowedHosts(
      envAllowedHosts,
      this.defaultOptions.AllowedHosts,
    );

    const { RawUrl, Source } = selectRawServiceUrl(callOptions?.ServiceUrl, this.defaultOptions.ServiceUrl, envUrl);
    const parsedUrl = validateServiceUrl(RawUrl);

    if (Source === 'config') {
      assertDynamicUrlPermitted(
        parsedUrl,
        envUrl,
        this.defaultOptions.ServiceUrl,
        Boolean(this.defaultOptions.AllowServiceUrlOverride),
        serverAllowedHosts,
      );
    }

    const apiKey = resolveApiKeyForEndpoint(
      Source,
      parsedUrl,
      callOptions?.ApiKey,
      this.defaultOptions.ApiKey,
      envKey,
      envUrl,
      this.defaultOptions.ServiceUrl,
      serverAllowedHosts,
    );

    return {
      BaseUrl: normalizeBaseUrl(parsedUrl),
      ApiKey: apiKey,
      AuthHeaderName: (callOptions?.AuthHeaderName ?? this.defaultOptions.AuthHeaderName ?? 'Authorization').trim() || 'Authorization',
    };
  }

  /** Resolve and validate numeric execution options (`K`, `BatchSize`, `TimeoutMs`, `MaxRetries`, `Epochs`). */
  private resolveRuntimeOptions(config: ClusterConfig, context?: ClusterDriverContext): ResolvedRuntimeOptions {
    if (config.K === undefined || !Number.isFinite(config.K) || Math.trunc(config.K) < 1) {
      throw new RemoteEMeansError(
        'INVALID_CONFIG',
        `RemoteEMeansClusterDriver requires a positive finite ClusterConfig.K (>= 1), got ${config.K}`,
      );
    }

    const driverOpts = config.DriverOptions;
    const timeoutMs = context?.TimeoutMs ?? driverOpts?.TimeoutMs ?? this.defaultOptions.TimeoutMs ?? DEFAULT_EMEANS_TIMEOUT_MS;
    const batchSize = driverOpts?.BatchSize ?? this.defaultOptions.BatchSize ?? DEFAULT_EMEANS_BATCH_SIZE;
    const maxRetries = driverOpts?.MaxRetries ?? this.defaultOptions.MaxRetries ?? DEFAULT_EMEANS_MAX_RETRIES;
    const epochs = driverOpts?.Epochs ?? this.defaultOptions.Epochs ?? DEFAULT_EMEANS_EPOCHS;
    const batchLaw = driverOpts?.BatchLaw ?? this.defaultOptions.BatchLaw ?? 'auto';
    const binaryUpload = driverOpts?.BinaryUpload ?? this.defaultOptions.BinaryUpload ?? true;

    assertPositiveFinite(timeoutMs, 'TimeoutMs');
    assertPositiveInteger(batchSize, 'BatchSize');
    assertNonNegativeInteger(maxRetries, 'MaxRetries');
    assertPositiveFinite(epochs, 'Epochs');

    return {
      K: Math.trunc(config.K),
      BatchSize: Math.trunc(batchSize),
      TimeoutMs: timeoutMs,
      MaxRetries: Math.trunc(maxRetries),
      Epochs: epochs,
      BatchLaw: batchLaw,
      BinaryUpload: binaryUpload,
    };
  }

  /** Call `POST /v1/sessions` to initialize a streaming clustering session on the Python service. */
  private async startRemoteSession(
    endpoint: ResolvedEndpoint,
    headers: Record<string, string>,
    dimensions: number,
    config: ClusterConfig,
    runtime: ResolvedRuntimeOptions,
    context?: ClusterDriverContext,
  ): Promise<string> {
    const url = `${endpoint.BaseUrl}/v1/sessions`;
    const body = JSON.stringify({
      k: runtime.K,
      metric: config.DistanceMetric,
      ...(config.Seed !== undefined ? { seed: config.Seed } : {}),
      nepochs: runtime.Epochs,
      batch_law: runtime.BatchLaw,
      dimensions,
    });

    const data = await this.fetchJsonWithRetry<StartSessionResponse>(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body,
      },
      runtime.TimeoutMs,
      runtime.MaxRetries,
      context?.AbortSignal,
    );

    if (!data || typeof data.session_id !== 'string' || data.session_id.trim().length === 0) {
      throw new RemoteEMeansError('INVALID_RESPONSE', 'Remote e-means /v1/sessions response missing session_id', {
        Endpoint: url,
      });
    }
    return data.session_id;
  }

  /** Normalize (if cosine), serialize (binary Float32 or JSON), and POST one chunk to `/v1/sessions/:id/chunks`. */
  private async uploadChunk(
    endpoint: ResolvedEndpoint,
    headers: Record<string, string>,
    sessionId: string,
    chunkIndex: number,
    rawChunk: readonly ClusterInputVector[],
    dimensions: number,
    config: ClusterConfig,
    runtime: ResolvedRuntimeOptions,
    context?: ClusterDriverContext,
  ): Promise<void> {
    const outgoing = config.DistanceMetric === 'cosine' ? NormalizeBatchL2(rawChunk) : rawChunk;
    const url = `${endpoint.BaseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/chunks`;

    const requestInit: RequestInit = runtime.BinaryUpload
      ? {
          method: 'POST',
          headers: {
            ...headers,
            'Content-Type': 'application/octet-stream',
            'X-Chunk-Index': String(chunkIndex),
            'X-Vector-Count': String(outgoing.length),
            'X-Vector-Dimensions': String(dimensions),
          },
          body: encodeBinaryFloat32Frame(outgoing, dimensions),
        }
      : {
          method: 'POST',
          headers: {
            ...headers,
            'Content-Type': 'application/json',
            'X-Chunk-Index': String(chunkIndex),
          },
          body: JSON.stringify({ vectors: outgoing.map((item) => item.Vector) }),
        };

    await this.fetchJsonWithRetry<AppendChunkResponse>(
      url,
      requestInit,
      runtime.TimeoutMs,
      runtime.MaxRetries,
      context?.AbortSignal,
    );
  }

  /** Call `POST /v1/sessions/:id/finalize` to run Faiss e-means and retrieve centroids/assignments/distances. */
  private async finalizeRemoteSession(
    endpoint: ResolvedEndpoint,
    headers: Record<string, string>,
    sessionId: string,
    config: ClusterConfig,
    runtime: ResolvedRuntimeOptions,
    context?: ClusterDriverContext,
  ): Promise<FinalizeSessionResponse> {
    const url = `${endpoint.BaseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/finalize`;
    const body = JSON.stringify({
      nepochs: runtime.Epochs,
      batch_law: runtime.BatchLaw,
      ...(config.Seed !== undefined ? { seed: config.Seed } : {}),
    });

    // Do not retry /finalize on timeout or network error: the server marks the session
    // `finalizing` while computing, so retrying converts a TIMEOUT into HTTP 409.
    const data = await this.fetchJsonWithRetry<FinalizeSessionResponse>(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body,
      },
      runtime.TimeoutMs,
      0,
      context?.AbortSignal,
    );

    validateFinalizeResponse(data, url);
    return data;
  }

  /** Best-effort session cleanup invoked in `finally` if an upload or finalize fails mid-run. */
  private async bestEffortDeleteSession(
    endpoint: ResolvedEndpoint,
    headers: Record<string, string>,
    sessionId: string,
    timeoutMs: number,
  ): Promise<void> {
    const url = `${endpoint.BaseUrl}/v1/sessions/${encodeURIComponent(sessionId)}`;
    try {
      await this.fetchOnceWithTimeout(url, { method: 'DELETE', headers }, Math.min(timeoutMs, DEFAULT_EMEANS_TIMEOUT_MS));
    } catch {
      // Best-effort cleanup; never mask the primary error.
    }
  }

  /** Execute an HTTP JSON request with bounded retries on transient 429/5xx/network errors. */
  private async fetchJsonWithRetry<T>(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    maxRetries: number,
    abortSignal?: AbortSignal,
  ): Promise<T> {
    let lastError: RemoteEMeansError | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      this.throwAbortedIfNeeded(abortSignal);
      try {
        const result = await this.fetchAndReadJsonWithTimeout<T>(url, init, timeoutMs, abortSignal);
        if (result.Ok && result.Data !== undefined) {
          return result.Data;
        }
        const err = new RemoteEMeansError(
          'HTTP_ERROR',
          `Remote e-means service returned HTTP ${result.Status} from ${sanitizeUrlForLog(url)}${result.ErrorDetail ? `: ${result.ErrorDetail}` : ''}`,
          { StatusCode: result.Status, Endpoint: sanitizeUrlForLog(url) },
        );
        if (attempt < maxRetries && isRetryableStatus(result.Status)) {
          lastError = err;
          await waitBackoff(attempt, abortSignal);
          continue;
        }
        throw err;
      } catch (err) {
        if (err instanceof RemoteEMeansError) {
          if (err.Code === 'ABORTED' || err.Code === 'INVALID_RESPONSE' || (err.Code === 'HTTP_ERROR' && !isRetryableStatus(err.StatusCode))) {
            throw err;
          }
          lastError = err;
          if (attempt < maxRetries) {
            await waitBackoff(attempt, abortSignal);
            continue;
          }
          throw err;
        }
        const wrapped = new RemoteEMeansError(
          'NETWORK_ERROR',
          `Remote e-means request failed for ${sanitizeUrlForLog(url)}: ${err instanceof Error ? err.message : String(err)}`,
          { Endpoint: sanitizeUrlForLog(url), CauseError: err instanceof Error ? err : new Error(String(err)) },
        );
        lastError = wrapped;
        if (attempt < maxRetries) {
          await waitBackoff(attempt, abortSignal);
          continue;
        }
        throw wrapped;
      }
    }
    throw lastError ?? new RemoteEMeansError('NETWORK_ERROR', `Remote e-means request failed for ${sanitizeUrlForLog(url)}`);
  }

  /**
   * Perform a single `fetch` and read/parse its full response body under one shared timeout
   * and caller `AbortSignal` so stalled response bodies cannot outlive `timeoutMs`.
   */
  private async fetchAndReadJsonWithTimeout<T>(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    callerSignal?: AbortSignal,
  ): Promise<{ Ok: boolean; Data?: T; Status?: number; ErrorDetail?: string }> {
    this.throwAbortedIfNeeded(callerSignal);

    const controller = new AbortController();
    let timedOut = false;

    const onCallerAbort = (): void => {
      controller.abort(callerSignal?.reason);
    };
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const response = await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
      if (!response.ok) {
        const detail = await readErrorBodySafe(response);
        return { Ok: false, Status: response.status, ErrorDetail: detail };
      }
      const data = await parseJsonResponse<T>(response, url);
      return { Ok: true, Data: data };
    } catch (err) {
      const cause = err instanceof Error ? err : new Error(String(err));
      if (callerSignal?.aborted) {
        throw new RemoteEMeansError('ABORTED', formatAbortReason(callerSignal), {
          Endpoint: sanitizeUrlForLog(url),
          CauseError: cause,
        });
      }
      if (timedOut) {
        throw new RemoteEMeansError(
          'TIMEOUT',
          `Remote e-means request to ${sanitizeUrlForLog(url)} timed out after ${timeoutMs}ms`,
          { Endpoint: sanitizeUrlForLog(url), CauseError: cause },
        );
      }
      if (err instanceof RemoteEMeansError) {
        throw err;
      }
      throw new RemoteEMeansError(
        'NETWORK_ERROR',
        `Remote e-means network error for ${sanitizeUrlForLog(url)}: ${cause.message}`,
        { Endpoint: sanitizeUrlForLog(url), CauseError: cause },
      );
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /** Perform a single `fetch` with independent timeout + caller `AbortSignal` propagation. */
  private async fetchOnceWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    callerSignal?: AbortSignal,
  ): Promise<Response> {
    this.throwAbortedIfNeeded(callerSignal);

    const controller = new AbortController();
    let timedOut = false;

    const onCallerAbort = (): void => {
      controller.abort(callerSignal?.reason);
    };
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const response = await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
      // Drain body cleanly within the timeout window for fire-and-forget calls like DELETE.
      try {
        await response.arrayBuffer();
      } catch {
        // Ignore body drain errors on cleanup calls.
      }
      return response;
    } catch (err) {
      const cause = err instanceof Error ? err : new Error(String(err));
      if (callerSignal?.aborted) {
        throw new RemoteEMeansError('ABORTED', formatAbortReason(callerSignal), {
          Endpoint: sanitizeUrlForLog(url),
          CauseError: cause,
        });
      }
      if (timedOut) {
        throw new RemoteEMeansError(
          'TIMEOUT',
          `Remote e-means request to ${sanitizeUrlForLog(url)} timed out after ${timeoutMs}ms`,
          { Endpoint: sanitizeUrlForLog(url), CauseError: cause },
        );
      }
      throw new RemoteEMeansError(
        'NETWORK_ERROR',
        `Remote e-means network error for ${sanitizeUrlForLog(url)}: ${cause.message}`,
        { Endpoint: sanitizeUrlForLog(url), CauseError: cause },
      );
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /** Throw a typed {@link RemoteEMeansError} (`ABORTED`) when the caller's signal is aborted. */
  private throwAbortedIfNeeded(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new RemoteEMeansError('ABORTED', formatAbortReason(signal));
    }
  }
}

/**
 * Tree-shaking prevention export — invoked by {@link EnsureClusterDriversRegistered} so
 * bundlers retain {@link RemoteEMeansClusterDriver} and its
 * `@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')` registration side effect.
 */
export function LoadRemoteEMeansClusterDriver(): void {
  // Intentionally empty — referencing this function retains module evaluation.
}

// ============================================================================
// Pure helper utilities
// ============================================================================

async function* sliceVectorsToChunks(
  vectors: readonly ClusterInputVector[],
  batchSize: number,
): AsyncGenerator<VectorChunk, void, undefined> {
  for (let offset = 0; offset < vectors.length; offset += batchSize) {
    yield vectors.slice(offset, offset + batchSize);
  }
}

function encodeBinaryFloat32Frame(vectors: readonly ClusterInputVector[], dimensions: number): Uint8Array<ArrayBuffer> {
  const count = vectors.length;
  const totalBytes = BINARY_FRAME_HEADER_BYTES + count * dimensions * FLOAT32_BYTES_PER_ELEMENT;
  const buffer = new ArrayBuffer(totalBytes);
  const header = new DataView(buffer, 0, BINARY_FRAME_HEADER_BYTES);
  header.setUint32(0, count, true);
  header.setUint32(4, dimensions, true);

  const payload = new Float32Array(buffer, BINARY_FRAME_HEADER_BYTES, count * dimensions);
  for (let row = 0; row < count; row++) {
    const vec = vectors[row].Vector;
    const baseOffset = row * dimensions;
    for (let col = 0; col < dimensions; col++) {
      payload[baseOffset + col] = vec[col];
    }
  }
  return new Uint8Array(buffer);
}

function validateChunkVectors(chunk: readonly ClusterInputVector[], expectedDimensions: number | undefined): number {
  let dims = expectedDimensions;
  for (let i = 0; i < chunk.length; i++) {
    const item = chunk[i];
    if (!Array.isArray(item.Vector) || item.Vector.length === 0) {
      throw new RemoteEMeansError(
        'INVALID_CONFIG',
        `RemoteEMeansClusterDriver: vector '${item.Key}' must be a non-empty numeric array.`,
      );
    }
    if (dims === undefined) {
      dims = item.Vector.length;
    } else if (item.Vector.length !== dims) {
      throw new RemoteEMeansError(
        'INVALID_CONFIG',
        `RemoteEMeansClusterDriver: inconsistent vector dimensionality for '${item.Key}' (expected ${dims}, got ${item.Vector.length}).`,
      );
    }
    for (let j = 0; j < item.Vector.length; j++) {
      if (!Number.isFinite(item.Vector[j])) {
        throw new RemoteEMeansError(
          'INVALID_CONFIG',
          `RemoteEMeansClusterDriver: non-finite value at vector '${item.Key}' index ${j}.`,
        );
      }
    }
  }
  return dims ?? 0;
}

function appendKeys(target: string[], chunk: readonly ClusterInputVector[]): void {
  for (let i = 0; i < chunk.length; i++) {
    target.push(chunk[i].Key);
  }
}

function validateFinalizeResponse(data: FinalizeSessionResponse, url: string): void {
  if (!data || !Array.isArray(data.centroids) || !Array.isArray(data.assignments)) {
    throw new RemoteEMeansError(
      'INVALID_RESPONSE',
      `Remote e-means /finalize response from ${sanitizeUrlForLog(url)} must include centroids and assignments arrays.`,
      { Endpoint: sanitizeUrlForLog(url) },
    );
  }
}

function buildVectorClusterResult(
  raw: FinalizeSessionResponse,
  keys: string[],
  config: ClusterConfig,
  metric: DistanceMetric,
): VectorClusterResult {
  if (raw.assignments.length !== keys.length) {
    throw new RemoteEMeansError(
      'INVALID_RESPONSE',
      `Remote e-means assignment count (${raw.assignments.length}) does not match uploaded vector count (${keys.length}).`,
    );
  }

  const clusters = new Map<number, string[]>();
  for (let i = 0; i < keys.length; i++) {
    const cid = raw.assignments[i];
    if (typeof cid !== 'number' || !Number.isInteger(cid) || cid < 0) {
      throw new RemoteEMeansError(
        'INVALID_RESPONSE',
        `Remote e-means returned invalid cluster assignment '${cid}' at index ${i}.`,
      );
    }
    const members = clusters.get(cid);
    if (members) {
      members.push(keys[i]);
    } else {
      clusters.set(cid, [keys[i]]);
    }
  }

  const rawCentroids = new Map<number, number[]>();
  for (let c = 0; c < raw.centroids.length; c++) {
    rawCentroids.set(c, raw.centroids[c]);
  }
  const centroids = config.DistanceMetric === 'cosine' ? NormalizeCentroidsL2(rawCentroids) : rawCentroids;

  const hasValidDistances = Array.isArray(raw.distances) && raw.distances.length === keys.length;
  return {
    Clusters: clusters,
    Centroids: centroids,
    ...(hasValidDistances ? { DistancesToCentroid: Float32Array.from(raw.distances!), DistanceKeys: keys } : {}),
    Metadata: {
      Metric: metric,
      ...(typeof raw.iterations === 'number' ? { Iterations: raw.iterations } : {}),
      ...(typeof raw.inertia === 'number' ? { Inertia: raw.inertia } : {}),
      ...(typeof raw.cluster_duration_ms === 'number' ? { ClusterDurationMs: raw.cluster_duration_ms } : {}),
      ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
    },
  };
}

function buildEmptyRemoteResult(metric: DistanceMetric, seed?: number): VectorClusterResult {
  return {
    Clusters: new Map<number, string[]>(),
    Centroids: new Map<number, number[]>(),
    DistancesToCentroid: new Float32Array(0),
    DistanceKeys: [],
    Metadata: {
      Metric: metric,
      Iterations: 0,
      Inertia: 0,
      ClusterDurationMs: 0,
      ...(seed !== undefined ? { Seed: seed } : {}),
    },
  };
}

function readProcessEnv(name: string): string | undefined {
  if (typeof process === 'undefined' || !process.env) {
    return undefined;
  }
  const value = process.env[name];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function selectRawServiceUrl(
  configUrl?: string,
  defaultUrl?: string,
  envUrl?: string,
): { RawUrl: string; Source: 'config' | 'constructor' | 'env' } {
  if (typeof configUrl === 'string' && configUrl.trim().length > 0) {
    return { RawUrl: configUrl.trim(), Source: 'config' };
  }
  if (typeof defaultUrl === 'string' && defaultUrl.trim().length > 0) {
    return { RawUrl: defaultUrl.trim(), Source: 'constructor' };
  }
  if (typeof envUrl === 'string' && envUrl.trim().length > 0) {
    return { RawUrl: envUrl.trim(), Source: 'env' };
  }
  throw new RemoteEMeansError(
    'MISSING_SERVICE_URL',
    `RemoteEMeansClusterDriver requires a service URL via ${MJ_EMEANS_SERVICE_URL_ENV} or ClusterConfig.DriverOptions.ServiceUrl.`,
  );
}

function validateServiceUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new RemoteEMeansError('INVALID_CONFIG', `Invalid RemoteEMeans service URL '${rawUrl}'.`, {
      CauseError: err instanceof Error ? err : new Error(String(err)),
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RemoteEMeansError(
      'UNSAFE_SERVICE_URL',
      `RemoteEMeans service URL must use http: or https: scheme, got '${parsed.protocol}'.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new RemoteEMeansError(
      'UNSAFE_SERVICE_URL',
      'RemoteEMeans service URL must not embed username or password credentials.',
    );
  }
  if (isBlockedMetadataOrLinkLocalHost(parsed.hostname)) {
    throw new RemoteEMeansError(
      'UNSAFE_SERVICE_URL',
      `RemoteEMeans service URL host '${parsed.hostname}' is blocked by SSRF link-local/metadata policy.`,
    );
  }
  return parsed;
}

function isBlockedMetadataOrLinkLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host === '0:0:0:0:0:0:0:0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.azure.internal' ||
    host === 'instance-data' ||
    host.endsWith('.internal.cloudapp.net')
  ) {
    return true;
  }
  if (host.startsWith('169.254.') || host.startsWith('::ffff:169.254.') || host === '::ffff:0.0.0.0') {
    return true;
  }
  if (/^fe[89ab][0-9a-f]:/.test(host) || host.startsWith('fd00:ec2::254')) {
    return true;
  }
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return ipv4.startsWith('169.254.') || ipv4 === '0.0.0.0';
  }
  return false;
}

function assertDynamicUrlPermitted(
  parsedUrl: URL,
  envUrl: string | undefined,
  constructorUrl: string | undefined,
  allowOverride: boolean,
  allowedHosts: ReadonlySet<string>,
): void {
  const serverOrigin = tryParseOrigin(constructorUrl) ?? tryParseOrigin(envUrl);
  const matchesServerOrigin = serverOrigin !== null && parsedUrl.origin === serverOrigin;
  const hostAllowed = allowedHosts.size > 0 && isHostAllowed(parsedUrl, allowedHosts);

  // Fail closed: caller-supplied ServiceUrl is only permitted when its origin matches the
  // server-configured origin, its host is on the server-trusted AllowedHosts allowlist, or
  // the server constructor explicitly opted into AllowServiceUrlOverride.
  if (!matchesServerOrigin && !hostAllowed && !allowOverride) {
    if (serverOrigin) {
      throw new RemoteEMeansError(
        'UNSAFE_SERVICE_URL',
        `ClusterConfig.DriverOptions.ServiceUrl origin '${parsedUrl.origin}' cannot override server-configured origin '${serverOrigin}' without server-side AllowServiceUrlOverride or an explicit host allowlist.`,
      );
    }
    throw new RemoteEMeansError(
      'UNSAFE_SERVICE_URL',
      `ClusterConfig.DriverOptions.ServiceUrl '${parsedUrl.origin}' is not permitted when no server MJ_EMEANS_SERVICE_URL, constructor ServiceUrl, AllowedHosts, or AllowServiceUrlOverride is configured.`,
    );
  }
  if (allowedHosts.size > 0 && !hostAllowed) {
    throw new RemoteEMeansError(
      'UNSAFE_SERVICE_URL',
      `RemoteEMeans ServiceUrl host '${parsedUrl.host}' is not in the configured AllowedHosts allowlist.`,
    );
  }
}

function resolveApiKeyForEndpoint(
  source: 'config' | 'constructor' | 'env',
  parsedUrl: URL,
  configApiKey: string | undefined,
  constructorApiKey: string | undefined,
  envApiKey: string | undefined,
  envUrl: string | undefined,
  constructorUrl: string | undefined,
  allowedHosts: ReadonlySet<string>,
): string | undefined {
  if (typeof configApiKey === 'string' && configApiKey.trim().length > 0) {
    return configApiKey.trim();
  }
  if (typeof constructorApiKey === 'string' && constructorApiKey.trim().length > 0) {
    if (source !== 'config' || parsedUrl.origin === tryParseOrigin(constructorUrl) || isHostAllowed(parsedUrl, allowedHosts)) {
      return constructorApiKey.trim();
    }
    return undefined;
  }
  if (typeof envApiKey === 'string' && envApiKey.trim().length > 0) {
    const trustedOrigin = tryParseOrigin(envUrl);
    if (source === 'env' || source === 'constructor' || (trustedOrigin && parsedUrl.origin === trustedOrigin) || isHostAllowed(parsedUrl, allowedHosts)) {
      return envApiKey.trim();
    }
  }
  return undefined;
}

function parseAllowedHosts(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

function mergeAllowedHosts(
  envHosts: readonly string[],
  constructorHosts?: readonly string[],
  configHosts?: readonly string[],
): Set<string> {
  const merged = new Set<string>();
  for (const list of [envHosts, constructorHosts ?? [], configHosts ?? []]) {
    for (const host of list) {
      const normalized = host.trim().toLowerCase();
      if (normalized.length > 0) {
        merged.add(normalized);
      }
    }
  }
  return merged;
}

function isHostAllowed(parsedUrl: URL, allowedHosts: ReadonlySet<string>): boolean {
  return allowedHosts.has(parsedUrl.host.toLowerCase()) || allowedHosts.has(parsedUrl.hostname.toLowerCase());
}

function tryParseOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

function normalizeBaseUrl(url: URL): string {
  return url.toString().replace(/\/+$/, '');
}

function buildAuthHeaders(endpoint: ResolvedEndpoint): Record<string, string> {
  if (!endpoint.ApiKey) {
    return {};
  }
  if (endpoint.AuthHeaderName.toLowerCase() === 'authorization') {
    const value = endpoint.ApiKey.startsWith('Bearer ') ? endpoint.ApiKey : `Bearer ${endpoint.ApiKey}`;
    return { Authorization: value };
  }
  return { [endpoint.AuthHeaderName]: endpoint.ApiKey };
}

function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.username = '';
    u.password = '';
    u.search = '';
    return u.toString();
  } catch {
    return '<invalid-url>';
  }
}

function isRetryableStatus(status: number | undefined): boolean {
  return status === 429 || (status !== undefined && status >= 500 && status <= 599);
}

async function parseJsonResponse<T>(response: Response, url: string): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err) {
    throw new RemoteEMeansError(
      'INVALID_RESPONSE',
      `Failed to parse JSON response from ${sanitizeUrlForLog(url)}`,
      {
        StatusCode: response.status,
        Endpoint: sanitizeUrlForLog(url),
        CauseError: err instanceof Error ? err : new Error(String(err)),
      },
    );
  }
}

async function readErrorBodySafe(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    return text.slice(0, MAX_ERROR_BODY_PREVIEW_CHARS);
  } catch {
    return '';
  }
}

async function waitBackoff(attempt: number, abortSignal?: AbortSignal): Promise<void> {
  const delayMs = RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt);
  await new Promise<void>((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(new RemoteEMeansError('ABORTED', formatAbortReason(abortSignal)));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new RemoteEMeansError('ABORTED', formatAbortReason(abortSignal!)));
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

function formatAbortReason(signal: AbortSignal): string {
  return signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? 'Clustering operation aborted');
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RemoteEMeansError('INVALID_CONFIG', `RemoteEMeansConfig.${name} must be a positive finite number, got ${value}`);
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isFinite(value) || Math.trunc(value) < 1) {
    throw new RemoteEMeansError('INVALID_CONFIG', `RemoteEMeansConfig.${name} must be a positive integer >= 1, got ${value}`);
  }
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isFinite(value) || Math.trunc(value) < 0) {
    throw new RemoteEMeansError('INVALID_CONFIG', `RemoteEMeansConfig.${name} must be a non-negative integer, got ${value}`);
  }
}
