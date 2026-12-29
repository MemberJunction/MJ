import type {
    IPIIDecisionModel, PIIBatchExtractRequest, PIIEntityType, PIISpan, PIIStage1EntityType, PIIStage2EntityType,
} from '@memberjunction/pii-protection';
import { ChunkGLiNERText, DEFAULT_GLINER_CHUNK_CHARS, DEFAULT_GLINER_OVERLAP_CHARS, MergeGLiNERSpans } from './Chunking.js';
import { GLiNERWorkerHost, type GLiNERWorkerHostOptions } from './worker/GLiNERWorkerHost.js';
import type { GLiNERPrediction } from './worker/WorkerProtocol.js';

const labels: Readonly<Record<PIIStage1EntityType | PIIStage2EntityType, string>> = {
    PERSON: 'person', LOCATION: 'location', ORGANIZATION: 'organization', DATE_TIME: 'date and time',
    FINANCIAL_ACCOUNT: 'bank account number', MEDICAL_CONDITION: 'medical condition',
    MEDICAL_MEDICATION: 'medication', US_MBI: 'Medicare beneficiary identifier',
    HEALTH_PLAN_ID: 'health plan member ID', MRN: 'medical record number',
    US_SSN: 'social security number', US_ITIN: 'individual taxpayer identification number',
    US_EIN: 'employer identification number', CREDIT_CARD: 'credit card number', IBAN_CODE: 'IBAN',
    US_NPI: 'national provider identifier', US_ABA_ROUTING: 'bank routing number',
    EMAIL_ADDRESS: 'email address', PHONE_NUMBER: 'phone number', IP_ADDRESS: 'IP address',
    US_PASSPORT: 'passport number', US_DRIVER_LICENSE: 'driver license number',
    API_KEY: 'API key', JWT: 'JSON web token', BEARER_TOKEN: 'bearer token', PEM_PRIVATE_KEY: 'private key',
};

function isCustom(type: PIIEntityType): type is `CUSTOM:${string}` {
    return type.startsWith('CUSTOM:');
}

/** Strip the custom namespace so user-specified labels work verbatim as GLiNER prompts. */
export function ToGLiNERLabel(type: PIIEntityType): string {
    const label = isCustom(type) ? type.slice('CUSTOM:'.length).trim() : labels[type];
    if (!label || label.includes('<<ENT>>') || label.includes('<<SEP>>')) throw new Error('Invalid GLiNER label');
    return label;
}

/** The reverse map is scoped to a request, since a custom label can match a standard one. */
function requestedLabels(types: readonly PIIEntityType[]): Map<string, Set<PIIEntityType>> {
    const byLabel = new Map<string, Set<PIIEntityType>>();
    for (const type of types) {
        const label = ToGLiNERLabel(type);
        const matches = byLabel.get(label) ?? new Set<PIIEntityType>();
        matches.add(type);
        byLabel.set(label, matches);
    }
    return byLabel;
}

function mapPredictions(
    predictions: readonly GLiNERPrediction[],
    types: ReadonlyMap<string, Set<PIIEntityType>>,
    threshold: number
): PIISpan[] {
    const spans: PIISpan[] = [];
    for (const prediction of predictions) {
        if (!prediction || !Number.isFinite(prediction.Score)) throw new Error('Invalid GLiNER result');
        const score = Math.max(0, Math.min(1, prediction.Score));
        if (score < threshold) continue;
        for (const type of types.get(prediction.Label) ?? []) {
            // Stage 1's structured recognizers take precedence over semantic predictions.
            spans.push({ Start: prediction.Start, End: prediction.End, EntityType: type, Score: score, Priority: 0 });
        }
    }
    return spans;
}

/** Reuse a detector across calls to keep the local model warm. */
export interface LocalGLiNEROnnxPIIDetectorOptions extends GLiNERWorkerHostOptions {
    ChunkChars?: number;
    OverlapChars?: number;
}

/** Off-thread zero-shot GLiNER span extraction with no remote inference calls. */
export class LocalGLiNEROnnxPIIDetector implements IPIIDecisionModel {
    public readonly Name = 'LocalGLiNEROnnxPIIDetector';
    public readonly SupportsCandidateVerification = false;
    public readonly SupportsSpanExtraction = true;
    public readonly TrustTier = 'Local';

    private readonly host: GLiNERWorkerHost;
    private readonly chunkChars: number;
    private readonly overlapChars: number;

    constructor(options: LocalGLiNEROnnxPIIDetectorOptions = {}) {
        this.chunkChars = options.ChunkChars ?? DEFAULT_GLINER_CHUNK_CHARS;
        this.overlapChars = options.OverlapChars ?? DEFAULT_GLINER_OVERLAP_CHARS;
        ChunkGLiNERText('', this.chunkChars, this.overlapChars);
        this.host = new GLiNERWorkerHost(options);
    }

    /** Allocate one per-call timeout for every chunk sent to the worker. */
    public EstimateBatchTimeoutMs(perCallTimeoutMs: number, _verifyCount: number, texts: readonly string[]): number {
        const count = texts.reduce((sum, text) => sum + ChunkGLiNERText(text, this.chunkChars, this.overlapChars).length, 0);
        return Math.max(1, count) * perCallTimeoutMs;
    }

    /** Process chunks serially to bound per-call memory. Concurrent callers share the same worker. */
    public async ExtractSpans(request: PIIBatchExtractRequest, signal?: AbortSignal): Promise<PIISpan[][]> {
        if (signal?.aborted) throw new DOMException('GLiNER request aborted', 'AbortError');
        const byLabel = requestedLabels(request.EntityTypes);
        if (!byLabel.size) return request.Texts.map(() => []);
        const labels = [...byLabel.keys()];
        const results: PIISpan[][] = [];
        for (const text of request.Texts) {
            const chunks = ChunkGLiNERText(text, this.chunkChars, this.overlapChars);
            const spans: PIISpan[][] = [];
            for (const chunk of chunks) {
                const predictions = await this.host.Run({
                    Kind: 'Extract', Text: chunk.Text, Labels: labels, ScoreThreshold: request.ScoreThreshold,
                }, signal, request.PerCallTimeoutMs);
                spans.push(mapPredictions(predictions, byLabel, request.ScoreThreshold));
            }
            results.push(MergeGLiNERSpans(chunks, spans));
        }
        return results;
    }

    /** Load the model and run a synthetic inference probe. */
    public async HealthCheck(signal?: AbortSignal): Promise<boolean> {
        try {
            await this.host.Run({ Kind: 'Health' }, signal);
            return true;
        } catch {
            return false;
        }
    }

    /** Permanently release this detector's worker and model. */
    public Dispose(): Promise<void> {
        return this.host.Dispose();
    }
}
