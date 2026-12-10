/**
 * @fileoverview Pure configuration, media-conversion, question-validation, and answer-summarization
 * helpers for {@link DecisionTaxonomyClassifier}.
 *
 * @module @memberjunction/content-pipeline
 */

import { IsPlainObject, MJGlobal, NormalizeUUID } from '@memberjunction/global';
import {
    BaseDecision,
    type ChoiceAnswer,
    type DecisionAnswer,
    type DecisionMedia,
    type DecisionMediaType,
    type DecisionQuestion,
    type LikelihoodAnswer,
    type ScoreAnswer,
} from '@memberjunction/ai';
import {
    FatalStageError,
    type GraphExtractionMediaBlock,
    type GraphExtractionMediaBlockType,
} from '@memberjunction/content-pipeline-base';

const DATA_URI_SCHEME_PREFIX = 'data:';
const DATA_URI_BASE64_MARKER = 'base64';
const MIN_DISCRETE_ANSWERS = 2; // ChoiceQuestion and ScoreQuestion require at least 2 options/levels
const MAX_ATTRIBUTE_NAME_LENGTH = 100; // Matches [__mj].[ContentItemAttribute].[Name] NVARCHAR(100)
const DISALLOWED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Closed-set custom attribute question bundled into the same forward pass as taxonomy tagging. */
export interface DecisionAttributeQuestionConfig {
    /** Attribute name written to `MJ: Content Item Attributes.Name` (max 100 characters). */
    readonly Name: string;
    /** Typed `Likelihood`, `Choice`, or `Score` question evaluated over the item's text and media. */
    readonly Question: DecisionQuestion;
    /** Optional minimum winning confidence in `[0, 1]` required to persist the attribute (default 0). */
    readonly MinProbability?: number;
    /** Optional `Likelihood` probability threshold in `[0, 1]` deciding `'true'` vs `'false'` (default 0.5). */
    readonly Threshold?: number;
}

/** Ingestion triage or governance flag question bundled into the same forward pass. */
export interface DecisionTriageQuestionConfig {
    /** Stable identifier for the triage result in `ClassifyResult.Extensions.triage`. */
    readonly Key: string;
    /** Typed `Likelihood`, `Choice`, or `Score` question (e.g. PII check, sensitivity, quality rubric). */
    readonly Question: DecisionQuestion;
    /** Optional `MJ: Content Item Attributes.Name` to persist the winning value under (max 100 characters). */
    readonly AttributeName?: string;
    /** Probability threshold in `[0, 1]` for flagging a `Likelihood` question as `Flagged: true` (default 0.5). */
    readonly Threshold?: number;
}

/** Structured answer summary for one triage question, stored under `ClassifyResult.Extensions.triage`. */
export interface DecisionTriageResult {
    readonly Kind: DecisionAnswer['Kind'];
    readonly Probability: number;
    readonly Value?: string;
    readonly Level?: number;
    readonly LevelLabel?: string;
    readonly Flagged?: boolean;
    readonly Probabilities?: Readonly<Record<string, number>> | readonly number[];
}

/** Configuration knobs for {@link DecisionTaxonomyClassifier}, resolved from Run / Source / ContentType config. */
export interface DecisionTaxonomyConfig {
    /** `MJ: AI Prompts` name for decision routing (default `'Default Decision'`). */
    readonly DecisionPromptName?: string;
    /** Optional `MJ: AI Models.Name` override (e.g. `'Gemini Decision 1'`). */
    readonly ModelName?: string;
    /** Optional `MJ: AI Vendors.Name` override (e.g. `'Google'` or `'OpenRouter'`). */
    readonly VendorName?: string;
    /** Optional `MJ: AI Configurations.ID` passed to `AIDecisionRunner`. */
    readonly AIConfigurationID?: string;
    /** Optional per-call timeout override in milliseconds. */
    readonly TimeoutMS?: number;
    /** Minimum probability in `[0, 1]` for a taxonomy tag to be selected (default `0.5`). */
    readonly MinTagProbability?: number;
    /** Minimum probability floor in `[0, 1]` when backfilling to satisfy `ContentType.MinTags` (default `0.2`). */
    readonly FallbackMinTagProbability?: number;
    /** Maximum number of governed taxonomy tags to score per call (default `500`). */
    readonly MaxTaxonomyTags?: number;
    /** Optional `MJ: Tags.ID` root restricting candidate tags to that subtree. */
    readonly TaxonomyRootTagID?: string;
    /** Whether to include a `__valid_content` Likelihood check against the configured ContentType (default `true`). */
    readonly CheckContentValidity?: boolean;
    /** Minimum probability in `[0, 1]` for `__valid_content` to pass (default `0.5`). */
    readonly MinValidityProbability?: number;
    /** Maximum text characters placed into `DecisionParams.State` (default `32000`). */
    readonly MaxStateTextChars?: number;
    /** Closed-set `MJ: Content Item Attributes` questions evaluated in the same forward pass. */
    readonly AttributeQuestions?: readonly DecisionAttributeQuestionConfig[];
    /** Ingestion triage / governance questions evaluated in the same forward pass. */
    readonly TriageQuestions?: readonly DecisionTriageQuestionConfig[];
    /** When true, every triage question without an explicit `AttributeName` is also persisted as `triage.<Key>`. */
    readonly PersistTriageAttributes?: boolean;
}

/**
 * Converts Content Pipeline {@link GraphExtractionMediaBlock} payloads (from `ContentMediaLoader`)
 * into {@link DecisionMedia} entries accepted by `AIDecisionRunner` and `GeminiDecision`.
 *
 * Inline `data:<mime>[;params];base64,<payload>` blocks are unwrapped to `{ Type, MimeType, Data }`;
 * remote `https://` or `gs://` URLs with a non-empty `MimeType` are passed through as
 * `{ Type, MimeType, URI }`. Note that remote URL blocks loaded through `ContentMediaLoader`
 * without a pre-populated `ByteLength` require `AllowedRemoteMediaHosts` in run configuration.
 */
export function ConvertMediaBlocksToDecisionMedia(blocks: readonly GraphExtractionMediaBlock[] | undefined): DecisionMedia[] {
    if (!Array.isArray(blocks) || blocks.length === 0) {
        return [];
    }
    const media: DecisionMedia[] = [];
    for (const block of blocks) {
        const type = mapMediaBlockType(block.Type);
        if (!type) {
            continue;
        }
        const trimmedContent = typeof block.Content === 'string' ? block.Content.trim() : '';
        if (trimmedContent.length === 0) {
            continue;
        }
        const blockMime = typeof block.MimeType === 'string' ? block.MimeType.trim() : '';
        if (trimmedContent.slice(0, DATA_URI_SCHEME_PREFIX.length).toLowerCase() === DATA_URI_SCHEME_PREFIX) {
            const parsed = parseBase64DataUri(trimmedContent);
            if (!parsed) {
                continue;
            }
            const mimeType = blockMime || parsed.MimeType.trim();
            if (mimeType.length === 0) {
                continue;
            }
            media.push({
                Type: type,
                MimeType: mimeType,
                Data: parsed.Base64,
            });
        } else if (blockMime.length > 0 && isAllowedMediaUri(trimmedContent)) {
            media.push({
                Type: type,
                MimeType: blockMime,
                URI: trimmedContent,
            });
        }
    }
    return media;
}

function mapMediaBlockType(type: GraphExtractionMediaBlockType): DecisionMediaType | null {
    switch (type) {
        case 'image_url':
            return 'image';
        case 'audio_url':
            return 'audio';
        case 'video_url':
            return 'video';
        case 'file_url':
            return 'document';
        default:
            return null;
    }
}

/** Allows only validated `https:` and `gs:` remote media URIs (rejects `file:`, `http:`, `javascript:`, etc.). */
function isAllowedMediaUri(uri: string): boolean {
    try {
        const parsed = new URL(uri);
        return parsed.protocol === 'https:' || parsed.protocol === 'gs:';
    } catch {
        return false;
    }
}

/**
 * Linearly parses a base64 `data:` URI (supporting optional MIME parameters such as
 * `data:audio/webm;codecs=opus;base64,...` and stripping embedded whitespace/newlines).
 */
function parseBase64DataUri(content: string): { MimeType: string; Base64: string } | null {
    const commaIdx = content.indexOf(',');
    if (commaIdx < DATA_URI_SCHEME_PREFIX.length) {
        return null;
    }
    const header = content.slice(DATA_URI_SCHEME_PREFIX.length, commaIdx);
    const segments = header.split(';').map((s) => s.trim());
    const lastSegment = segments[segments.length - 1]?.toLowerCase();
    if (lastSegment !== DATA_URI_BASE64_MARKER) {
        return null;
    }
    const mimeType = segments[0] ?? '';
    const base64 = content.slice(commaIdx + 1).replace(/\s+/g, '');
    if (base64.length === 0) {
        return null;
    }
    return { MimeType: mimeType, Base64: base64 };
}

/**
 * Extracts a normalized {@link DecisionTaxonomyConfig} from a configuration object (or nested
 * `DecisionTaxonomy` sub-object) plus string `ClassifyRequest.Parameters`.
 */
export function ParseDecisionTaxonomyConfig(
    rawConfig: Record<string, unknown> | undefined,
    parameters?: Readonly<Record<string, string>>,
): DecisionTaxonomyConfig {
    const nested = ExtractDecisionSection(rawConfig);
    const paramConfig = parseJsonParameter(parameters?.DecisionTaxonomy);
    const merged = MergeDecisionConfigLayers(nested, paramConfig);

    const str = (key: string, paramKey?: string): string | undefined => {
        const rawParam: unknown = paramKey && parameters && Object.hasOwn(parameters, paramKey) ? parameters[paramKey] : undefined;
        if (typeof rawParam === 'string' && rawParam.trim().length > 0) {
            return rawParam.trim();
        }
        const val = Object.hasOwn(merged, key) ? merged[key] : undefined;
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
    };
    const num = (key: string, paramKey?: string): number | undefined => {
        const rawParam: unknown = paramKey && parameters && Object.hasOwn(parameters, paramKey) ? parameters[paramKey] : undefined;
        if (typeof rawParam === 'number' && Number.isFinite(rawParam)) {
            return rawParam;
        }
        if (typeof rawParam === 'string' && rawParam.trim().length > 0) {
            const parsed = Number(rawParam);
            if (Number.isFinite(parsed)) {
                return parsed;
            }
        }
        const val = Object.hasOwn(merged, key) ? merged[key] : undefined;
        return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
    };
    const bool = (key: string, paramKey?: string): boolean | undefined => {
        const rawParam: unknown = paramKey && parameters && Object.hasOwn(parameters, paramKey) ? parameters[paramKey] : undefined;
        if (typeof rawParam === 'boolean') {
            return rawParam;
        }
        if (typeof rawParam === 'string') {
            const normalized = rawParam.trim().toLowerCase();
            if (normalized === 'true' || normalized === 'false') {
                return normalized === 'true';
            }
        }
        const val = Object.hasOwn(merged, key) ? merged[key] : undefined;
        return typeof val === 'boolean' ? val : undefined;
    };

    return {
        DecisionPromptName: str('DecisionPromptName', 'DecisionPromptName'),
        ModelName: str('ModelName', 'DecisionModelName'),
        VendorName: str('VendorName', 'DecisionVendorName'),
        AIConfigurationID: str('AIConfigurationID', 'AIConfigurationID'),
        TimeoutMS: num('TimeoutMS', 'DecisionTimeoutMS'),
        MinTagProbability: num('MinTagProbability', 'MinTagProbability'),
        FallbackMinTagProbability: num('FallbackMinTagProbability', 'FallbackMinTagProbability'),
        MaxTaxonomyTags: num('MaxTaxonomyTags', 'MaxTaxonomyTags'),
        TaxonomyRootTagID: str('TaxonomyRootTagID', 'TaxonomyRootTagID'),
        CheckContentValidity: bool('CheckContentValidity', 'CheckContentValidity'),
        MinValidityProbability: num('MinValidityProbability', 'MinValidityProbability'),
        MaxStateTextChars: num('MaxStateTextChars', 'MaxStateTextChars'),
        AttributeQuestions: Array.isArray(merged.AttributeQuestions)
            ? (merged.AttributeQuestions as DecisionAttributeQuestionConfig[])
            : undefined,
        TriageQuestions: Array.isArray(merged.TriageQuestions)
            ? (merged.TriageQuestions as DecisionTriageQuestionConfig[])
            : undefined,
        PersistTriageAttributes: bool('PersistTriageAttributes', 'PersistTriageAttributes'),
    };
}

/**
 * Extracts ONLY an explicit `DecisionTaxonomy` sub-object from a multi-purpose configuration layer
 * (Content Source Type, Content Type, Content Source, or Run configuration). Returns `{}` when the
 * layer has no `DecisionTaxonomy` sub-object so unrelated sibling keys never clobber lower layers.
 */
export function ExtractExplicitDecisionSection(raw: unknown): Record<string, unknown> {
    if (!IsPlainObject(raw)) {
        return {};
    }
    return IsPlainObject(raw.DecisionTaxonomy) ? raw.DecisionTaxonomy : {};
}

/** Extracts the `DecisionTaxonomy` sub-object from a config layer, or returns the layer itself when flat. */
export function ExtractDecisionSection(raw: Record<string, unknown> | undefined): Record<string, unknown> {
    if (!raw || !IsPlainObject(raw)) {
        return {};
    }
    return IsPlainObject(raw.DecisionTaxonomy) ? raw.DecisionTaxonomy : raw;
}

/**
 * Merges configuration layers in ascending precedence order (lowest to highest), ignoring `null`,
 * `undefined`, blank strings, nested `DecisionTaxonomy` containers, and prototype-pollution keys
 * so a higher layer only overrides keys it actually sets.
 */
export function MergeDecisionConfigLayers(
    ...layers: ReadonlyArray<Record<string, unknown> | undefined>
): Record<string, unknown> {
    const merged: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const layer of layers) {
        if (!layer || !IsPlainObject(layer)) {
            continue;
        }
        for (const [key, value] of Object.entries(layer)) {
            if (DISALLOWED_KEYS.has(key) || key === 'DecisionTaxonomy') {
                continue;
            }
            if (value === undefined || value === null) {
                continue;
            }
            if (typeof value === 'string' && value.trim().length === 0) {
                continue;
            }
            merged[key] = value;
        }
    }
    return { ...merged };
}

function parseJsonParameter(raw: unknown): Record<string, unknown> {
    if (IsPlainObject(raw)) {
        return raw;
    }
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return IsPlainObject(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/** Validates numeric probability bounds on {@link DecisionTaxonomyConfig}, throwing {@link FatalStageError} when out of `[0, 1]`. */
export function ValidateDecisionTaxonomyConfig(config: DecisionTaxonomyConfig): void {
    assertUnitProbability(config.MinTagProbability, 'MinTagProbability');
    assertUnitProbability(config.FallbackMinTagProbability, 'FallbackMinTagProbability');
    assertUnitProbability(config.MinValidityProbability, 'MinValidityProbability');
}

/** Validates an attribute question entry, throwing {@link FatalStageError} on malformed configuration. */
export function ValidateAttributeQuestion(attr: DecisionAttributeQuestionConfig | undefined, index: number): void {
    if (!attr || typeof attr.Name !== 'string' || attr.Name.trim().length === 0) {
        throw new FatalStageError(`DecisionTaxonomyClassifier: AttributeQuestions[${index}] requires a non-empty Name`);
    }
    const trimmedName = attr.Name.trim();
    if (DISALLOWED_KEYS.has(trimmedName)) {
        throw new FatalStageError(`DecisionTaxonomyClassifier: AttributeQuestions[${index}] Name '${trimmedName}' is reserved`);
    }
    if (trimmedName.length > MAX_ATTRIBUTE_NAME_LENGTH) {
        throw new FatalStageError(
            `DecisionTaxonomyClassifier: AttributeQuestions[${index}] Name exceeds ${MAX_ATTRIBUTE_NAME_LENGTH} characters`,
        );
    }
    assertUnitProbability(attr.MinProbability, `AttributeQuestions[${index}].MinProbability`);
    assertUnitProbability(attr.Threshold, `AttributeQuestions[${index}].Threshold`);
    validateDecisionQuestion(attr.Question, `AttributeQuestions[${index}] ('${trimmedName}')`);
}

const TRIAGE_ATTRIBUTE_PREFIX = 'triage.';

/** Validates a triage question entry, throwing {@link FatalStageError} on malformed configuration. */
export function ValidateTriageQuestion(
    triage: DecisionTriageQuestionConfig | undefined,
    index: number,
    persistTriageAttributes = false,
): void {
    if (!triage || typeof triage.Key !== 'string' || triage.Key.trim().length === 0) {
        throw new FatalStageError(`DecisionTaxonomyClassifier: TriageQuestions[${index}] requires a non-empty Key`);
    }
    const trimmedKey = triage.Key.trim();
    if (DISALLOWED_KEYS.has(trimmedKey)) {
        throw new FatalStageError(`DecisionTaxonomyClassifier: TriageQuestions[${index}] Key '${trimmedKey}' is reserved`);
    }
    if (triage.AttributeName !== undefined) {
        const trimmedAttr = typeof triage.AttributeName === 'string' ? triage.AttributeName.trim() : '';
        if (trimmedAttr.length === 0 || DISALLOWED_KEYS.has(trimmedAttr) || trimmedAttr.length > MAX_ATTRIBUTE_NAME_LENGTH) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: TriageQuestions[${index}].AttributeName must be a valid non-empty name (max ${MAX_ATTRIBUTE_NAME_LENGTH} characters)`,
            );
        }
    } else if (persistTriageAttributes && `${TRIAGE_ATTRIBUTE_PREFIX}${trimmedKey}`.length > MAX_ATTRIBUTE_NAME_LENGTH) {
        throw new FatalStageError(
            `DecisionTaxonomyClassifier: TriageQuestions[${index}] persisted attribute '${TRIAGE_ATTRIBUTE_PREFIX}${trimmedKey}' exceeds ${MAX_ATTRIBUTE_NAME_LENGTH} characters`,
        );
    }
    assertUnitProbability(triage.Threshold, `TriageQuestions[${index}].Threshold`);
    validateDecisionQuestion(triage.Question, `TriageQuestions[${index}] ('${trimmedKey}')`);
}

function assertUnitProbability(value: number | undefined, fieldName: string): void {
    if (value === undefined) {
        return;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new FatalStageError(`DecisionTaxonomyClassifier: ${fieldName} must be a finite number between 0 and 1`);
    }
}

function validateDecisionQuestion(question: DecisionQuestion | undefined, label: string): void {
    if (!question || typeof question !== 'object' || typeof question.Instructions !== 'string' || question.Instructions.trim().length === 0) {
        throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} requires a Question with non-empty Instructions`);
    }
    if (question.Kind === 'Likelihood') {
        return;
    }
    if (question.Kind === 'Choice') {
        if (!Array.isArray(question.Options) || question.Options.length < MIN_DISCRETE_ANSWERS) {
            throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} Choice question requires at least ${MIN_DISCRETE_ANSWERS} Options`);
        }
        const seenValues = new Set<string>();
        for (const opt of question.Options) {
            if (!opt || typeof opt.Value !== 'string' || !opt.Value.trim() || typeof opt.Description !== 'string' || !opt.Description.trim()) {
                throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} Choice options require non-empty Value and Description`);
            }
            const normalizedVal = opt.Value.trim();
            if (seenValues.has(normalizedVal)) {
                throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} Choice question contains duplicate option Value '${normalizedVal}'`);
            }
            seenValues.add(normalizedVal);
        }
        return;
    }
    if (question.Kind === 'Score') {
        if (!Array.isArray(question.Levels) || question.Levels.length < MIN_DISCRETE_ANSWERS || question.Levels.some((l) => typeof l !== 'string' || !l.trim())) {
            throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} Score question requires at least ${MIN_DISCRETE_ANSWERS} non-empty Levels`);
        }
        const seenLevels = new Set<string>();
        for (const level of question.Levels) {
            const normalizedLevel = level.trim().toLowerCase();
            if (seenLevels.has(normalizedLevel)) {
                throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} Score question contains duplicate Level '${level.trim()}'`);
            }
            seenLevels.add(normalizedLevel);
        }
        return;
    }
    throw new FatalStageError(`DecisionTaxonomyClassifier: ${label} has unsupported Question.Kind`);
}

/** True when a decision runner failure message indicates a permanent configuration error that will not succeed on retry. */
export function IsPermanentDecisionFailure(message: string): boolean {
    const lower = message.toLowerCase();
    return (
        lower.includes('no decision model candidates found') ||
        lower.includes('is required (params.') ||
        lower.includes('no decision driver is registered') ||
        lower.includes('model override "') ||
        (lower.includes("llmdecision's chat prompt") && lower.includes('was not found')) ||
        lower.includes("selectionstrategy is 'specific' but no valid aipromptmodel candidates found")
    );
}

/** Summarizes a typed decision answer into a uniform attribute/triage summary. */
export function SummarizeDecisionAnswer(
    answer: DecisionAnswer,
    question: DecisionQuestion,
    threshold: number,
): DecisionTriageResult {
    switch (answer.Kind) {
        case 'Likelihood':
            return summarizeLikelihood(answer, threshold);
        case 'Choice':
            return summarizeChoice(answer);
        case 'Score':
            return summarizeScore(answer, question);
    }
}

/**
 * Returns the model's confidence in the winning outcome of a summarized answer:
 * for `Likelihood`, `P(true)` when flagged `'true'` and `1 - P(true)` when `'false'`;
 * for `Choice` and `Score`, the winning option/level probability.
 */
export function WinningAnswerConfidence(summary: DecisionTriageResult): number {
    if (summary.Kind === 'Likelihood') {
        return summary.Flagged ? summary.Probability : 1 - summary.Probability;
    }
    return summary.Probability;
}

function summarizeLikelihood(answer: LikelihoodAnswer, threshold: number): DecisionTriageResult {
    const prob = Number.isFinite(answer.Probability) ? Math.max(0, Math.min(1, answer.Probability)) : 0;
    return {
        Kind: 'Likelihood',
        Probability: prob,
        Flagged: prob >= threshold,
        Value: prob >= threshold ? 'true' : 'false',
    };
}

function summarizeChoice(answer: ChoiceAnswer): DecisionTriageResult {
    const rawProb = Object.hasOwn(answer.Probabilities, answer.Value) ? answer.Probabilities[answer.Value] : undefined;
    const winningProb = typeof rawProb === 'number' && Number.isFinite(rawProb) ? rawProb : 0;
    return {
        Kind: 'Choice',
        Probability: winningProb,
        Value: answer.Value,
        Probabilities: answer.Probabilities,
    };
}

function summarizeScore(answer: ScoreAnswer, question: DecisionQuestion): DecisionTriageResult {
    const levels = question.Kind === 'Score' ? question.Levels : [];
    const safeValue = Number.isFinite(answer.Value) ? answer.Value : 0;
    const nearestIndex = levels.length > 0
        ? Math.max(0, Math.min(levels.length - 1, Math.round(safeValue)))
        : Math.round(safeValue);
    const label = levels[nearestIndex];
    const labelProb = label !== undefined && Object.hasOwn(answer.Probabilities, label) ? answer.Probabilities[label] : undefined;
    const fallbackConfidence = Number.isFinite(answer.Confidence) ? answer.Confidence : 0;
    const winningProb = typeof labelProb === 'number' && Number.isFinite(labelProb) ? labelProb : fallbackConfidence;
    return {
        Kind: 'Score',
        Probability: winningProb,
        Level: nearestIndex,
        LevelLabel: label,
        Value: label ?? String(safeValue),
        Probabilities: answer.Probabilities,
    };
}

/** Formats a summarized decision answer as a string value for `MJ: Content Item Attributes.Value`. */
export function FormatAnswerAsAttribute(summary: DecisionTriageResult): string | null {
    if (typeof summary.Value === 'string' && summary.Value.length > 0) {
        return summary.Value;
    }
    if (typeof summary.Level === 'number') {
        return String(summary.Level);
    }
    return null;
}

/**
 * Checks whether a registered {@link BaseDecision} driver's `SupportedMediaTypes` prototype getter
 * covers every media type in `requiredMediaTypes`, without instantiating the driver with an empty key.
 */
export function DriverSupportsDecisionMedia(
    driverClass: string | null | undefined,
    requiredMediaTypes: readonly DecisionMediaType[],
): boolean {
    if (requiredMediaTypes.length === 0) {
        return true;
    }
    const trimmed = driverClass?.trim();
    if (!trimmed) {
        return false;
    }
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDecision, trimmed);
    if (!registration) {
        return false;
    }
    try {
        const supported = (registration.SubClass.prototype as BaseDecision | undefined)?.SupportedMediaTypes;
        if (!Array.isArray(supported) || supported.length === 0) {
            return false;
        }
        const supportedSet = new Set<string>(supported);
        return requiredMediaTypes.every((t) => supportedSet.has(t));
    } catch {
        return false;
    }
}

/**
 * Maps unambiguous `Name` and `DisplayName` strings (appearing once across `tags`) to their
 * normalized governed `TagID`, so shadow comparisons match slug names against display names
 * without collapsing distinct governed tags that share a `DisplayName`.
 */
export function BuildUnambiguousTagLabelMap(
    tags: ReadonlyArray<{ readonly ID: string; readonly Name?: string | null; readonly DisplayName?: string | null }>,
): Map<string, string> {
    const counts = new Map<string, number>();
    const bump = (label: string | null | undefined) => {
        const norm = label?.trim().toLowerCase();
        if (norm) {
            counts.set(norm, (counts.get(norm) ?? 0) + 1);
        }
    };
    for (const tag of tags) {
        const slug = tag.Name?.trim().toLowerCase();
        const display = tag.DisplayName?.trim().toLowerCase();
        bump(slug);
        if (display && display !== slug) {
            bump(display);
        }
    }
    const labelToID = new Map<string, string>();
    for (const tag of tags) {
        const normID = NormalizeUUID(tag.ID);
        const slug = tag.Name?.trim().toLowerCase();
        const display = tag.DisplayName?.trim().toLowerCase();
        if (slug && counts.get(slug) === 1) {
            labelToID.set(slug, normID);
        }
        if (display && counts.get(display) === 1) {
            labelToID.set(display, normID);
        }
    }
    return labelToID;
}
