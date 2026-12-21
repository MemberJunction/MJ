/** Plain JSON object record parsed from CLI stdout. */
export type JsonRecord = Record<string, unknown>;

/** Numeric effort ceiling for the `'low'` tier (1-33 on MJ's 1-100 scale). */
const EFFORT_LOW_MAX = 33; // Upper bound of low reasoning effort band on MJ's 1-100 effort scale
/** Numeric effort ceiling for the `'medium'` tier (34-66 on MJ's 1-100 scale). */
const EFFORT_MEDIUM_MAX = 66; // Upper bound of medium reasoning effort band on MJ's 1-100 effort scale

/** Reads a string property from a JSON record, returning undefined when absent or non-string. */
export function ReadString(record: JsonRecord | undefined, key: string): string | undefined {
    if (!record) {
        return undefined;
    }
    const value = record[key];
    return typeof value === 'string' ? value : undefined;
}

/** Reads a finite numeric property from a JSON record. */
export function ReadNumber(record: JsonRecord | undefined, key: string): number | undefined {
    if (!record) {
        return undefined;
    }
    const value = record[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Reads a nested plain object from a JSON record. */
export function ReadRecord(record: JsonRecord | undefined, key: string): JsonRecord | undefined {
    if (!record) {
        return undefined;
    }
    const value = record[key];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        return value as JsonRecord;
    }
    return undefined;
}

/** Safely parses a JSON string into a plain {@link JsonRecord}, returning null on failure. */
export function ParseJsonRecord(rawText: string): JsonRecord | null {
    const trimmed = rawText.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as JsonRecord;
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Extracts balanced top-level `{...}` JSON object candidates from noisy text,
 * ignoring braces inside JSON string literals.
 */
function findBalancedJsonObjectSubstrings(rawText: string): string[] {
    const candidates: string[] = [];
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;

    for (let i = 0; i < rawText.length; i++) {
        const ch = rawText[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            if (depth > 0) {
                inString = true;
            }
            continue;
        }
        if (ch === '{') {
            if (depth === 0) {
                start = i;
            }
            depth += 1;
        } else if (ch === '}' && depth > 0) {
            depth -= 1;
            if (depth === 0 && start >= 0) {
                candidates.push(rawText.slice(start, i + 1));
                start = -1;
            }
        }
    }
    return candidates;
}

/**
 * Noise-resilient extraction of a single {@link JsonRecord} from CLI stdout that may contain
 * leading or trailing warning/banner lines.
 *
 * Returns `null` when multiple JSON object lines/records are present (so NDJSON streams still
 * route to NDJSON aggregators) or when no valid JSON object can be parsed.
 */
export function ExtractSingleJsonRecord(rawText: string): JsonRecord | null {
    const direct = ParseJsonRecord(rawText);
    if (direct) {
        return direct;
    }

    // Check if there is a single standalone JSON object line surrounded by non-JSON banner lines.
    const lines = rawText.split(/\r?\n/);
    const lineRecords: JsonRecord[] = [];
    for (const line of lines) {
        const record = ParseJsonRecord(line);
        if (record) {
            lineRecords.push(record);
            if (lineRecords.length > 1) {
                return null;
            }
        }
    }
    if (lineRecords.length === 1) {
        return lineRecords[0];
    }

    // Fallback: locate a single balanced multi-line `{...}` JSON object surrounded by banner noise.
    const validRecords: JsonRecord[] = [];
    for (const snippet of findBalancedJsonObjectSubstrings(rawText)) {
        const record = ParseJsonRecord(snippet);
        if (record) {
            validRecords.push(record);
            if (validRecords.length > 1) {
                return null;
            }
        }
    }
    return validRecords.length === 1 ? validRecords[0] : null;
}

/**
 * Extracts normalized token usage counts from a CLI usage object supporting Anthropic,
 * OpenAI, Gemini, and Grok field naming conventions.
 */
export function ExtractUsageTokens(usage: JsonRecord | undefined): {
    PromptTokens: number;
    CompletionTokens: number;
    TotalTokens: number;
} {
    if (!usage) {
        return { PromptTokens: 0, CompletionTokens: 0, TotalTokens: 0 };
    }
    const promptTokens =
        ReadNumber(usage, 'prompt_token_count') ??
        ReadNumber(usage, 'input_tokens') ??
        ReadNumber(usage, 'prompt_tokens') ??
        0;
    const completionTokens =
        ReadNumber(usage, 'candidates_token_count') ??
        ReadNumber(usage, 'output_tokens') ??
        ReadNumber(usage, 'completion_tokens') ??
        0;
    const totalTokens =
        ReadNumber(usage, 'total_token_count') ??
        ReadNumber(usage, 'total_tokens') ??
        promptTokens + completionTokens;
    return {
        PromptTokens: Math.max(0, promptTokens),
        CompletionTokens: Math.max(0, completionTokens),
        TotalTokens: Math.max(0, totalTokens),
    };
}

/**
 * Maps an MJ `ChatParams.effortLevel` string (either `'1'`-`'100'` or `'low'`/`'medium'`/`'high'`/`'max'`/`'xhigh'`)
 * onto `'low' | 'medium' | 'high'`. Returns undefined when `effortLevel` is blank or unrecognized.
 */
export function MapStandardEffortLevel(effortLevel?: string): 'low' | 'medium' | 'high' | undefined {
    if (!effortLevel) {
        return undefined;
    }
    const normalized = effortLevel.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (normalized === 'low' || normalized === 'minimal') {
        return 'low';
    }
    if (normalized === 'medium' || normalized === 'med') {
        return 'medium';
    }
    if (normalized === 'high' || normalized === 'max' || normalized === 'xhigh') {
        return 'high';
    }
    const numeric = Number(normalized);
    if (Number.isFinite(numeric) && numeric >= 1) {
        if (numeric <= EFFORT_LOW_MAX) {
            return 'low';
        }
        if (numeric <= EFFORT_MEDIUM_MAX) {
            return 'medium';
        }
        return 'high';
    }
    return undefined;
}
