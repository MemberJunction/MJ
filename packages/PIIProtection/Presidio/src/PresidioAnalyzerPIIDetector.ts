import {
    PIIStage2FailedClosedError,
    type IPIIDecisionModel,
    type PIIBatchExtractRequest,
    type PIIEntityType,
    type PIISpan,
    type PIIStage2FailureMode,
    type PIIVendorTrustTier,
} from '@memberjunction/pii-protection';
import { FromPresidioEntityType, ToPresidioEntityTypes } from './PresidioEntityMapping.js';

/** Private Analyzer endpoint and request policy. Headers apply to analysis and health probes. */
export interface PresidioAnalyzerPIIDetectorOptions {
    BaseUrl?: string;
    TrustTier?: PIIVendorTrustTier;
    Authorization?: string;
    ApiKey?: string;
    Headers?: Readonly<Record<string, string>>;
    TimeoutMs?: number;
    MaxConcurrency?: number;
    Language?: string;
    FailureMode?: PIIStage2FailureMode;
    FetchImpl?: typeof fetch;
}

interface AnalyzerResult {
    entity_type: string;
    start: number;
    end: number;
    score: number;
}

// Bound each network round trip to five seconds unless the caller sets a tighter budget.
const DEFAULT_TIMEOUT_MS = 5_000;
// Keep batch fan-out modest for single-host deployments with CPU-bound NLP workers.
const DEFAULT_MAX_CONCURRENCY = 4;
// Stage 2 should yield to high-priority checksummed Stage 1 hits in an overlap.
const SPAN_PRIORITY = 0;

function parseBaseUrl(value: string): URL {
    try {
        const url = new URL(value);
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
            return url;
        }
    } catch {
        // URL errors can include credentials. Never let the parser's error escape.
    }
    throw new Error('Presidio requires an HTTP(S) BaseUrl without credentials, query or fragment');
}

function defaultTier(hostname: string): PIIVendorTrustTier {
    return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname)
        ? 'Local' : 'VPC_Private';
}

function buildHeaders(options: PresidioAnalyzerPIIDetectorOptions): Headers {
    try {
        const headers = new Headers(options.Headers);
        headers.set('Content-Type', 'application/json');
        if (options.Authorization) headers.set('Authorization', options.Authorization);
        if (options.ApiKey) headers.set('X-API-Key', options.ApiKey);
        return headers;
    } catch {
        throw new Error('Invalid Presidio request headers');
    }
}

/** Presidio indexes Python Unicode code points. MJ offsets count UTF-16 code units. */
function codePointOffsets(text: string): number[] {
    const offsets = [0];
    let offset = 0;
    for (const character of text) {
        offset += character.length;
        offsets.push(offset);
    }
    return offsets;
}

function mapResults(
    text: string,
    results: readonly AnalyzerResult[],
    enabled: ReadonlySet<PIIEntityType>,
    threshold: number
): PIISpan[] {
    if (!Array.isArray(results)) throw new Error('Invalid Presidio response');
    if (!results.length) return [];
    const offsets = codePointOffsets(text);
    const spans: PIISpan[] = [];
    for (const result of results) {
        if (!result || typeof result.entity_type !== 'string' || !result.entity_type.trim() ||
            !Number.isSafeInteger(result.start) || !Number.isSafeInteger(result.end) ||
            result.start < 0 || result.end <= result.start || result.end >= offsets.length ||
            !Number.isFinite(result.score)) {
            throw new Error('Invalid Presidio span');
        }
        const type = FromPresidioEntityType(result.entity_type);
        const score = Math.min(1, Math.max(0, result.score));
        if (enabled.has(type) && score >= threshold) {
            spans.push({
                Start: offsets[result.start], End: offsets[result.end],
                EntityType: type, Score: score, Priority: SPAN_PRIORITY,
            });
        }
    }
    return spans;
}

/** Stage-2 span extraction over Presidio Analyzer's JSON API. No candidate verification. */
export class PresidioAnalyzerPIIDetector implements IPIIDecisionModel {
    public readonly Name = 'PresidioAnalyzerPIIDetector';
    public readonly SupportsCandidateVerification = false;
    public readonly SupportsSpanExtraction = true;
    public readonly TrustTier: PIIVendorTrustTier;

    private readonly baseUrl: string;
    private readonly headers: Headers;
    private readonly timeoutMs: number;
    private readonly maxConcurrency: number;
    private readonly language: string;
    private readonly failureMode: PIIStage2FailureMode;
    private readonly fetchImpl: typeof fetch;

    constructor(options: PresidioAnalyzerPIIDetectorOptions = {}) {
        const url = parseBaseUrl(options.BaseUrl ?? process.env.MJ_PRESIDIO_ANALYZER_URL ?? 'http://127.0.0.1:5002');
        this.baseUrl = url.href.replace(/\/+$/, '');
        this.TrustTier = options.TrustTier ?? defaultTier(url.hostname);
        this.headers = buildHeaders(options);
        this.timeoutMs = options.TimeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.maxConcurrency = options.MaxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
        this.language = options.Language ?? 'en';
        this.failureMode = options.FailureMode ?? 'FailClosed';
        this.fetchImpl = options.FetchImpl ?? fetch;
        if (![this.timeoutMs, this.maxConcurrency].every(n => Number.isSafeInteger(n) && n > 0)) {
            throw new Error('Presidio TimeoutMs and MaxConcurrency must be positive integers');
        }
    }

    /** Use one per-call budget per wave of parallel requests. */
    public EstimateBatchTimeoutMs(perCallTimeoutMs: number, _verifyCount: number, texts: readonly string[]): number {
        return perCallTimeoutMs * Math.max(1, Math.ceil(texts.length / this.maxConcurrency));
    }

    /** Probe without sending a sample document. */
    public async HealthCheck(signal?: AbortSignal): Promise<boolean> {
        try {
            const deadline = this.deadline(this.timeoutMs, signal);
            return await this.withAbort(deadline, async () => {
                const response = await this.fetchImpl(`${this.baseUrl}/health`, {
                    method: 'GET', redirect: 'error', headers: this.headers, signal: deadline,
                });
                await response.body?.cancel();
                return response.ok;
            });
        } catch {
            return false;
        }
    }

    /** Preserve input order, abort sibling requests on a closed failure, and never forward an abort reason. */
    public async ExtractSpans(request: PIIBatchExtractRequest, signal?: AbortSignal): Promise<PIISpan[][]> {
        if (signal?.aborted) throw this.abortError();
        const results: PIISpan[][] = request.Texts.map(() => []);
        const entities = ToPresidioEntityTypes(request.EntityTypes);
        if (!entities.length) return results;
        const enabled = new Set(request.EntityTypes);
        const stop = new AbortController();
        const batch = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
        let next = 0;
        const run = async (): Promise<void> => {
            while (!batch.aborted && next < request.Texts.length) {
                const index = next++;
                const text = request.Texts[index];
                if (!text) continue;
                try {
                    const body = JSON.stringify({
                        text, entities, language: request.Language ?? this.language, score_threshold: request.ScoreThreshold,
                        allow_list: request.AllowList, context: request.ContextWords,
                    });
                    const resultsForText = await this.analyze(body, request.PerCallTimeoutMs, batch);
                    results[index] = mapResults(text, resultsForText, enabled, request.ScoreThreshold);
                } catch {
                    if (signal?.aborted) throw this.abortError();
                    if (this.failureMode !== 'FallbackToStage1') {
                        stop.abort();
                        throw new PIIStage2FailedClosedError('Presidio analysis failed or timed out');
                    }
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.maxConcurrency, request.Texts.length) }, run));
        if (signal?.aborted) throw this.abortError();
        return results;
    }

    private async analyze(body: string, budgetMs: number | undefined, batch: AbortSignal): Promise<AnalyzerResult[]> {
        const signal = this.deadline(Math.min(budgetMs ?? this.timeoutMs, this.timeoutMs), batch);
        return this.withAbort(signal, async () => {
            const response = await this.fetchImpl(`${this.baseUrl}/analyze`, {
                method: 'POST', redirect: 'error', headers: this.headers, body, signal,
            });
            if (!response.ok) {
                await response.body?.cancel();
                throw new Error('Presidio analysis failed');
            }
            return response.json();
        });
    }

    private deadline(timeoutMs: number, signal?: AbortSignal): AbortSignal {
        const timeout = AbortSignal.timeout(timeoutMs);
        return signal ? AbortSignal.any([signal, timeout]) : timeout;
    }

    private abortError(): DOMException {
        return new DOMException('Presidio request aborted', 'AbortError');
    }

    /** Also enforce cancellation for injected transports that ignore RequestInit.signal. */
    private async withAbort<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
        if (signal.aborted) throw this.abortError();
        let abort: (() => void) | undefined;
        const cancelled = new Promise<never>((_, reject) => {
            abort = () => reject(this.abortError());
            signal.addEventListener('abort', abort, { once: true });
        });
        try {
            return await Promise.race([operation(), cancelled]);
        } finally {
            if (abort) signal.removeEventListener('abort', abort);
        }
    }
}
