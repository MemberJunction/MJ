/**
 * @fileoverview Multimodal, single-pass content classifier powered by MemberJunction's typed
 * Decision Model layer (`AIDecisionRunner` + `GeminiDecision` / `gemini-decision-1` or any
 * configured `BaseDecision` provider).
 *
 * Unlike generative prompt classification, a decision model scores closed-set `Likelihood`,
 * `Choice`, and `Score` questions in one forward pass — billing input tokens only and natively
 * reading raw video, audio, images, and PDFs alongside text. That allows `TagStage` to:
 *
 * 1. Classify textless binary media (video, audio, images, PDFs) directly into the governed
 *    `MJ: Tags` taxonomy without a prior transcription or captioning pass.
 * 2. Score content validity, governed taxonomy tags, closed-set `MJ: Content Item Attributes`,
 *    and ingestion triage/governance flags in the **same** forward pass over the media payload.
 * 3. Run in shadow mode (`StartShadowDecision`) beside `ManagedPromptClassifier` on existing text
 *    content to measure agreement and calibrate probability thresholds before switching.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogStatus, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentSourceEntity,
    MJContentTypeEntity,
    MJTagEntity,
} from '@memberjunction/core-entities';
import { IsPlainObject, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    ChoiceAnswer,
    DecisionAnswer,
    DecisionMedia,
    DecisionMediaType,
    DecisionQuestion,
    LikelihoodAnswer,
    ScoreAnswer,
} from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AIDecisionParams,
    AIDecisionRunner,
    type AIDecisionRunResult,
    type ShadowDecisionComparison,
    StartShadowDecision,
} from '@memberjunction/ai-prompts';
import { ResolveItemClassificationContext } from '@memberjunction/content-autotagging';
import { TagEngine } from '@memberjunction/tag-engine';
import {
    BaseContentClassifier,
    ClassifiedTag,
    ClassifyRequest,
    ClassifyResult,
    FatalStageError,
    type GraphExtractionMediaBlock,
    type GraphExtractionMediaBlockType,
} from '@memberjunction/content-pipeline-base';

/** Registered classifier key for {@link DecisionTaxonomyClassifier}. */
export const DECISION_TAXONOMY_CLASSIFIER = 'DecisionTaxonomy';

/** Default `MJ: AI Prompts` name used to resolve decision model bindings and failover. */
export const DEFAULT_DECISION_PROMPT_NAME = 'Default Decision';

/** Default calibrated probability threshold above which a taxonomy tag is selected. */
export const DEFAULT_MIN_TAG_PROBABILITY = 0.5; // Standard 0.5 midpoint threshold for calibrated binary Likelihood answers

/** Fallback probability floor used only when promoting top tags to satisfy `ContentType.MinTags`. */
export const DEFAULT_FALLBACK_MIN_TAG_PROBABILITY = 0.2; // Prevents near-zero-relevance noise tags from filling MinTags

/** Default calibrated probability threshold for the content-validity gate (`__valid_content`). */
export const DEFAULT_MIN_VALIDITY_PROBABILITY = 0.5; // Standard 0.5 midpoint threshold for the content-type validity check

/** Default maximum number of governed taxonomy tags scored in a single decision request. */
export const DEFAULT_MAX_TAXONOMY_TAGS = 500; // Leaves headroom under Gemini Decision 1's 1,000-question cap for validity, attributes, and triage

/** Maximum text characters included in the decision state so long bodies do not crowd out media/questions. */
export const DEFAULT_MAX_STATE_TEXT_CHARS = 32_000; // ~8k tokens keeps text state compact and well inside 262k-token decision windows

const VALIDITY_QUESTION_KEY = '__valid_content';
const TAG_QUESTION_PREFIX = 'tag__';
const ATTRIBUTE_QUESTION_PREFIX = 'attr__';
const TRIAGE_QUESTION_PREFIX = 'triage__';
const SHADOW_DECISION_USE_NAME = 'content-pipeline-tag';
const DATA_URI_BASE64_PATTERN = /^data:([^;,]+);base64,(.+)$/i;

/** Closed-set custom attribute question bundled into the same forward pass as taxonomy tagging. */
export interface DecisionAttributeQuestionConfig {
    /** Attribute name written to `MJ: Content Item Attributes.Name`. */
    readonly Name: string;
    /** Typed `Likelihood`, `Choice`, or `Score` question evaluated over the item's text and media. */
    readonly Question: DecisionQuestion;
    /** Optional minimum winning probability required to persist the attribute (default 0). */
    readonly MinProbability?: number;
}

/** Ingestion triage or governance flag question bundled into the same forward pass. */
export interface DecisionTriageQuestionConfig {
    /** Stable identifier for the triage result in `ClassifyResult.Extensions.triage`. */
    readonly Key: string;
    /** Typed `Likelihood`, `Choice`, or `Score` question (e.g. PII check, sensitivity, quality rubric). */
    readonly Question: DecisionQuestion;
    /** Optional `MJ: Content Item Attributes.Name` to persist the winning value under. */
    readonly AttributeName?: string;
    /** Probability threshold for flagging a `Likelihood` question as `Flagged: true` (default 0.5). */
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
    /** Minimum probability for a taxonomy tag to be selected (default `0.5`). */
    readonly MinTagProbability?: number;
    /** Minimum probability floor when backfilling to satisfy `ContentType.MinTags` (default `0.2`). */
    readonly FallbackMinTagProbability?: number;
    /** Maximum number of governed taxonomy tags to score per call (default `500`). */
    readonly MaxTaxonomyTags?: number;
    /** Optional `MJ: Tags.ID` root restricting candidate tags to that subtree. */
    readonly TaxonomyRootTagID?: string;
    /** Whether to include a `__valid_content` Likelihood check against the configured ContentType (default `true`). */
    readonly CheckContentValidity?: boolean;
    /** Minimum probability for `__valid_content` to pass (default `0.5`). */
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

/** Internal mapping from a question key back to the governed tag it scores. */
interface IndexedTagQuestion {
    readonly QuestionKey: string;
    readonly Tag: MJTagEntity;
    readonly ParentName: string | null;
}

/**
 * Converts Content Pipeline {@link GraphExtractionMediaBlock} payloads (from `ContentMediaLoader`)
 * into {@link DecisionMedia} entries accepted by `AIDecisionRunner` and `GeminiDecision`.
 *
 * Inline `data:<mime>;base64,<payload>` blocks are unwrapped to `{ Type, MimeType, Data }`;
 * remote `https://` or `gs://` URLs are passed through as `{ Type, MimeType, URI }`.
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
        const dataMatch = DATA_URI_BASE64_PATTERN.exec(trimmedContent);
        if (dataMatch) {
            media.push({
                Type: type,
                MimeType: block.MimeType || dataMatch[1],
                Data: dataMatch[2],
            });
        } else {
            media.push({
                Type: type,
                MimeType: block.MimeType,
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

/**
 * Extracts a normalized {@link DecisionTaxonomyConfig} from a configuration object (or nested
 * `DecisionTaxonomy` sub-object) plus string `ClassifyRequest.Parameters`.
 */
export function ParseDecisionTaxonomyConfig(
    rawConfig: Record<string, unknown> | undefined,
    parameters?: Readonly<Record<string, string>>,
): DecisionTaxonomyConfig {
    const nested = rawConfig && IsPlainObject(rawConfig.DecisionTaxonomy)
        ? (rawConfig.DecisionTaxonomy as Record<string, unknown>)
        : rawConfig ?? {};
    const paramConfig = parseJsonParameter(parameters?.DecisionTaxonomy);
    const merged: Record<string, unknown> = { ...nested, ...paramConfig };

    const str = (key: string, paramKey?: string): string | undefined => {
        const fromParam = paramKey && parameters?.[paramKey]?.trim();
        if (fromParam) {
            return fromParam;
        }
        const val = merged[key];
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
    };
    const num = (key: string, paramKey?: string): number | undefined => {
        const fromParam = paramKey && parameters?.[paramKey];
        if (typeof fromParam === 'string' && fromParam.trim().length > 0) {
            const parsed = Number(fromParam);
            if (Number.isFinite(parsed)) {
                return parsed;
            }
        }
        const val = merged[key];
        return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
    };
    const bool = (key: string, paramKey?: string): boolean | undefined => {
        const fromParam = paramKey && parameters?.[paramKey]?.trim().toLowerCase();
        if (fromParam === 'true' || fromParam === 'false') {
            return fromParam === 'true';
        }
        const val = merged[key];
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

function parseJsonParameter(raw: string | undefined): Record<string, unknown> {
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

/**
 * Classifies text, video, audio, images, and PDFs against the governed `MJ: Tags` taxonomy (plus
 * optional closed-set attributes and triage flags) in a single typed decision call via
 * {@link AIDecisionRunner}.
 */
@RegisterClass(BaseContentClassifier, DECISION_TAXONOMY_CLASSIFIER)
export class DecisionTaxonomyClassifier extends BaseContentClassifier {
    public readonly Key = DECISION_TAXONOMY_CLASSIFIER;

    /** Supports direct classification of video, audio, image, and PDF payloads even when `Text` is empty. */
    public override get SupportsMedia(): boolean {
        return true;
    }

    /** Optional runner factory seam for unit testing without patching globals. */
    protected CreateDecisionRunner(): AIDecisionRunner {
        return new AIDecisionRunner();
    }

    /** Classify text and/or multimodal media in one single forward pass. */
    public async Classify(request: ClassifyRequest): Promise<ClassifyResult> {
        const { source, contentType, config } = await this.resolveContext(request);
        const media = ConvertMediaBlocksToDecisionMedia(request.Media);
        const hasText = typeof request.Text === 'string' && request.Text.trim().length > 0;
        if (!hasText && media.length === 0) {
            return { Tags: [], PromptRunID: null, IsValidContent: true };
        }

        const candidateTags = await this.loadCandidateTags(config, request.ContextUser);
        const { questions, indexedTags, attributeMap, triageMap, hasValidityCheck } = this.buildQuestions(
            contentType,
            candidateTags,
            config,
        );
        if (Object.keys(questions).length === 0) {
            LogStatus(
                `DecisionTaxonomyClassifier: no governed tags, attributes, or triage questions configured for source '${source.ID}'; skipping`,
            );
            return { Tags: [], PromptRunID: null, IsValidContent: true };
        }

        const classificationContext = await ResolveItemClassificationContext(
            source.ID,
            contentType.ID,
            request.ContextUser,
            request.Provider,
        );
        const decisionParams = await this.buildDecisionParams(
            request,
            contentType,
            classificationContext,
            questions,
            media,
            config,
        );

        request.ReportProgress(
            `scoring ${indexedTags.length} tag(s)${media.length > 0 ? ` over ${media.length} media block(s)` : ''}`,
        );
        const runner = this.CreateDecisionRunner();
        const runResult = await runner.ExecuteDecision(decisionParams);
        if (!runResult.success) {
            throw new Error(
                `DecisionTaxonomyClassifier failed: ${runResult.errorMessage ?? 'unknown decision runner error'}`,
            );
        }

        return this.interpretResult(
            runResult,
            contentType,
            indexedTags,
            attributeMap,
            triageMap,
            hasValidityCheck,
            config,
        );
    }

    /**
     * Runs {@link DecisionTaxonomyClassifier} in shadow mode beside another primary classifier
     * (e.g. `ManagedPromptClassifier`) using MJ's `StartShadowDecision`. Never alters the primary
     * classification result and records tag-set agreement on the shadow `MJ: AI Prompt Runs` row.
     */
    public async RunShadowBeside(
        request: ClassifyRequest,
        primaryResult: ClassifyResult,
    ): Promise<void> {
        try {
            const { source, contentType, config } = await this.resolveContext(request);
            const media = ConvertMediaBlocksToDecisionMedia(request.Media);
            const hasText = typeof request.Text === 'string' && request.Text.trim().length > 0;
            if (!hasText && media.length === 0) {
                return;
            }
            const candidateTags = await this.loadCandidateTags(config, request.ContextUser);
            const { questions, indexedTags } = this.buildQuestions(contentType, candidateTags, config);
            if (Object.keys(questions).length === 0) {
                return;
            }
            const classificationContext = await ResolveItemClassificationContext(
                source.ID,
                contentType.ID,
                request.ContextUser,
                request.Provider,
            );
            const decisionParams = await this.buildDecisionParams(
                request,
                contentType,
                classificationContext,
                questions,
                media,
                config,
            );
            const minProbability = config.MinTagProbability ?? DEFAULT_MIN_TAG_PROBABILITY;
            const fallbackProbability = config.FallbackMinTagProbability ?? DEFAULT_FALLBACK_MIN_TAG_PROBABILITY;
            const shadow = StartShadowDecision<readonly ClassifiedTag[]>({
                Use: SHADOW_DECISION_USE_NAME,
                Decision: decisionParams,
                Runner: this.CreateDecisionRunner(),
                Compare: (answers, primaryTags) =>
                    this.compareShadowTags(primaryTags, answers, indexedTags, contentType, minProbability, fallbackProbability),
            });
            await shadow.Record(primaryResult.Tags);
        } catch (error: unknown) {
            LogStatus(
                `DecisionTaxonomyClassifier: shadow decision skipped (${error instanceof Error ? error.message : String(error)})`,
            );
        }
    }

    private compareShadowTags(
        primaryTags: readonly ClassifiedTag[],
        answers: Record<string, DecisionAnswer>,
        indexedTags: readonly IndexedTagQuestion[],
        contentType: MJContentTypeEntity,
        minProbability: number,
        fallbackProbability: number,
    ): ShadowDecisionComparison {
        const decisionTags = this.selectTags(answers, indexedTags, contentType, minProbability, fallbackProbability);
        const primarySet = new Set(primaryTags.map((t) => t.Name.trim().toLowerCase()));
        const decisionSet = new Set(decisionTags.map((t) => t.Name.trim().toLowerCase()));
        let overlap = 0;
        for (const name of decisionSet) {
            if (primarySet.has(name)) {
                overlap++;
            }
        }
        const union = primarySet.size + decisionSet.size - overlap;
        const jaccard = union > 0 ? overlap / union : 1;
        return {
            Agreed: union > 0 ? jaccard >= 0.5 : true,
            Summary: `decision selected ${decisionSet.size} tag(s), primary selected ${primarySet.size} tag(s) (overlap ${overlap}/${union}, Jaccard ${jaccard.toFixed(2)})`,
            Details: {
                Primary: [...primarySet],
                Decision: decisionTags.map((t) => ({ Tag: t.Name, Score: t.Score })),
                Overlap: overlap,
                Union: union,
                Jaccard: Number(jaccard.toFixed(4)),
            },
        };
    }

    private async resolveContext(request: ClassifyRequest): Promise<{
        source: MJContentSourceEntity;
        contentType: MJContentTypeEntity;
        config: DecisionTaxonomyConfig;
    }> {
        const contentSourceID = request.ContentSourceID ?? null;
        if (!contentSourceID) {
            throw new FatalStageError('DecisionTaxonomyClassifier needs the Content Source the item belongs to, and none was given');
        }
        const knowledge = KnowledgeHubMetadataEngine.Instance;
        const lookup = () => {
            const source = knowledge.GetContentSourceByID(contentSourceID);
            return { source, contentType: source ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined };
        };
        await knowledge.Config(false, request.ContextUser, request.Provider);
        let found = lookup();
        if (!found.source || !found.contentType) {
            await knowledge.Config(true, request.ContextUser, request.Provider);
            found = lookup();
        }
        if (!found.source || !found.contentType) {
            throw new FatalStageError(
                `Content Source '${contentSourceID}' or its Content Type is not in metadata`,
            );
        }
        const sourceConfig = found.source.ConfigurationObject as Record<string, unknown> | undefined;
        const config = ParseDecisionTaxonomyConfig(sourceConfig, request.Parameters);
        return { source: found.source, contentType: found.contentType, config };
    }

    private async loadCandidateTags(
        config: DecisionTaxonomyConfig,
        contextUser: UserInfo,
    ): Promise<MJTagEntity[]> {
        await TagEngine.Instance.Config(false, contextUser).catch((e: unknown) =>
            LogStatus(`DecisionTaxonomyClassifier: could not refresh TagEngine (${e instanceof Error ? e.message : String(e)})`),
        );
        let rawTags = config.TaxonomyRootTagID
            ? TagEngine.Instance.GetSubtree(config.TaxonomyRootTagID)
            : TagEngine.Instance.Tags;
        if (rawTags.length === 0) {
            await TagEngine.Instance.Config(true, contextUser).catch((e: unknown) =>
                LogStatus(`DecisionTaxonomyClassifier: could not force-refresh TagEngine (${e instanceof Error ? e.message : String(e)})`),
            );
            rawTags = config.TaxonomyRootTagID
                ? TagEngine.Instance.GetSubtree(config.TaxonomyRootTagID)
                : TagEngine.Instance.Tags;
        }
        const activeTags = rawTags.filter((tag) => tag.Status === 'Active');
        const maxTags = Math.max(0, config.MaxTaxonomyTags ?? DEFAULT_MAX_TAXONOMY_TAGS);
        return activeTags.slice(0, maxTags);
    }

    private buildQuestions(
        contentType: MJContentTypeEntity,
        candidateTags: readonly MJTagEntity[],
        config: DecisionTaxonomyConfig,
    ): {
        questions: Record<string, DecisionQuestion>;
        indexedTags: IndexedTagQuestion[];
        attributeMap: Map<string, DecisionAttributeQuestionConfig>;
        triageMap: Map<string, DecisionTriageQuestionConfig>;
        hasValidityCheck: boolean;
    } {
        const questions: Record<string, DecisionQuestion> = {};
        const indexedTags: IndexedTagQuestion[] = [];
        const attributeMap = new Map<string, DecisionAttributeQuestionConfig>();
        const triageMap = new Map<string, DecisionTriageQuestionConfig>();

        const hasValidityCheck = config.CheckContentValidity !== false && Boolean(contentType.Name?.trim());
        if (hasValidityCheck) {
            const desc = contentType.Description?.trim();
            questions[VALIDITY_QUESTION_KEY] = {
                Kind: 'Likelihood',
                Instructions: desc
                    ? `Is this content a valid example of content type "${contentType.Name}" (${desc})?`
                    : `Is this content a valid example of content type "${contentType.Name}"?`,
            };
        }

        const tagsByID = new UUIDMap<MJTagEntity>();
        for (const tag of candidateTags) {
            tagsByID.Set(tag.ID, tag);
        }

        for (let i = 0; i < candidateTags.length; i++) {
            const tag = candidateTags[i];
            const parent = tag.ParentID
                ? (tagsByID.Get(tag.ParentID) ?? TagEngine.Instance.GetTagByID(tag.ParentID))
                : undefined;
            const parentName = parent?.DisplayName || parent?.Name || null;
            const questionKey = `${TAG_QUESTION_PREFIX}${i}`;
            const label = tag.DisplayName || tag.Name;
            const contextParts: string[] = [];
            if (parentName) {
                contextParts.push(`category: ${parentName}`);
            }
            if (tag.Description?.trim()) {
                contextParts.push(tag.Description.trim());
            }
            const suffix = contextParts.length > 0 ? ` (${contextParts.join('; ')})` : '';
            questions[questionKey] = {
                Kind: 'Likelihood',
                Instructions: `Does this content belong under the tag "${label}"${suffix}?`,
            };
            indexedTags.push({ QuestionKey: questionKey, Tag: tag, ParentName: parentName });
        }

        for (let i = 0; i < (config.AttributeQuestions?.length ?? 0); i++) {
            const attr = config.AttributeQuestions![i];
            const questionKey = `${ATTRIBUTE_QUESTION_PREFIX}${i}`;
            questions[questionKey] = attr.Question;
            attributeMap.set(questionKey, attr);
        }

        for (let i = 0; i < (config.TriageQuestions?.length ?? 0); i++) {
            const triage = config.TriageQuestions![i];
            const questionKey = `${TRIAGE_QUESTION_PREFIX}${i}`;
            questions[questionKey] = triage.Question;
            triageMap.set(questionKey, triage);
        }

        return { questions, indexedTags, attributeMap, triageMap, hasValidityCheck };
    }

    private async buildDecisionParams(
        request: ClassifyRequest,
        contentType: MJContentTypeEntity,
        classificationContext: string | null,
        questions: Record<string, DecisionQuestion>,
        media: DecisionMedia[],
        config: DecisionTaxonomyConfig,
    ): Promise<AIDecisionParams> {
        await AIEngine.Instance.Config(false, request.ContextUser, request.Provider);
        const promptName = config.DecisionPromptName ?? DEFAULT_DECISION_PROMPT_NAME;
        const prompt = AIEngine.Instance.Prompts.find(
            (p) => p.Name.trim().toLowerCase() === promptName.toLowerCase(),
        );
        if (!prompt) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: AI Prompt '${promptName}' was not found in AIEngine metadata`,
            );
        }

        const params = new AIDecisionParams();
        params.prompt = prompt;
        params.contextUser = request.ContextUser;
        params.cancellationToken = request.Signal;
        params.State = this.buildState(request, contentType, classificationContext, config);
        params.Questions = questions;
        if (media.length > 0) {
            params.Media = media;
        }
        if (config.AIConfigurationID) {
            params.configurationId = config.AIConfigurationID;
        }
        if (typeof config.TimeoutMS === 'number' && config.TimeoutMS >= 0) {
            params.timeoutMS = config.TimeoutMS;
        }
        const override = this.resolveModelOverride(config);
        if (override) {
            params.override = override;
        }
        return params;
    }

    private buildState(
        request: ClassifyRequest,
        contentType: MJContentTypeEntity,
        classificationContext: string | null,
        config: DecisionTaxonomyConfig,
    ): Record<string, unknown> {
        const state: Record<string, unknown> = {};
        if (request.Title && request.Title.trim().length > 0) {
            state.Title = request.Title.trim();
        }
        if (request.Modality && request.Modality.trim().length > 0) {
            state.Modality = request.Modality.trim();
        }
        if (contentType.Name?.trim()) {
            state.ContentType = contentType.Name.trim();
        }
        if (classificationContext && classificationContext.trim().length > 0) {
            state.ClassificationContext = classificationContext.trim();
        }
        const maxChars = Math.max(0, config.MaxStateTextChars ?? DEFAULT_MAX_STATE_TEXT_CHARS);
        const trimmedText = typeof request.Text === 'string' ? request.Text.trim() : '';
        if (trimmedText.length > 0 && maxChars > 0) {
            state.Text = trimmedText.length > maxChars ? trimmedText.slice(0, maxChars) : trimmedText;
        }
        if (Object.keys(state).length === 0) {
            // BaseDecision requires a non-empty state even when the primary payload is in Media.
            state.Modality = request.Modality ?? 'multimodal';
        }
        return state;
    }

    private resolveModelOverride(config: DecisionTaxonomyConfig): { modelId?: string; vendorId?: string } | undefined {
        if (!config.ModelName && !config.VendorName) {
            return undefined;
        }
        const override: { modelId?: string; vendorId?: string } = {};
        if (config.ModelName) {
            const model = AIEngine.Instance.Models.find(
                (m) => m.Name.trim().toLowerCase() === config.ModelName!.toLowerCase(),
            );
            if (model) {
                override.modelId = model.ID;
            }
        }
        if (config.VendorName) {
            const vendor = AIEngine.Instance.Vendors.find(
                (v) => v.Name.trim().toLowerCase() === config.VendorName!.toLowerCase(),
            );
            if (vendor) {
                override.vendorId = vendor.ID;
            }
        }
        return override.modelId || override.vendorId ? override : undefined;
    }

    private interpretResult(
        runResult: AIDecisionRunResult,
        contentType: MJContentTypeEntity,
        indexedTags: readonly IndexedTagQuestion[],
        attributeMap: ReadonlyMap<string, DecisionAttributeQuestionConfig>,
        triageMap: ReadonlyMap<string, DecisionTriageQuestionConfig>,
        hasValidityCheck: boolean,
        config: DecisionTaxonomyConfig,
    ): ClassifyResult {
        const answers = runResult.Answers;
        const promptRunID = runResult.promptRun?.ID ?? null;

        let isValidContent = true;
        let validityProbability: number | undefined;
        if (hasValidityCheck) {
            const validityAnswer = answers[VALIDITY_QUESTION_KEY];
            if (validityAnswer && validityAnswer.Kind === 'Likelihood') {
                validityProbability = validityAnswer.Probability;
                const minValidity = config.MinValidityProbability ?? DEFAULT_MIN_VALIDITY_PROBABILITY;
                isValidContent = validityAnswer.Probability >= minValidity;
            }
        }

        const attributes: Record<string, string> = {};
        const triage: Record<string, DecisionTriageResult> = {};

        for (const [key, triageCfg] of triageMap) {
            const answer = answers[key];
            if (!answer) {
                continue;
            }
            const parsed = summarizeAnswer(answer, triageCfg.Question, triageCfg.Threshold ?? DEFAULT_MIN_TAG_PROBABILITY);
            triage[triageCfg.Key] = parsed;
            const attrName = triageCfg.AttributeName ?? (config.PersistTriageAttributes ? `triage.${triageCfg.Key}` : undefined);
            if (attrName) {
                const formatted = formatAnswerAsAttribute(parsed);
                if (formatted !== null) {
                    attributes[attrName] = formatted;
                }
            }
        }

        if (!isValidContent) {
            return {
                Tags: [],
                PromptRunID: promptRunID,
                IsValidContent: false,
                Extensions: {
                    resolvedModel: runResult.DecisionResult?.ResolvedModel ?? runResult.modelSelectionInfo?.modelSelected?.Name ?? null,
                    validityProbability,
                    ...(Object.keys(triage).length > 0 ? { triage } : {}),
                    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
                },
            };
        }

        const minProbability = config.MinTagProbability ?? DEFAULT_MIN_TAG_PROBABILITY;
        const fallbackProbability = config.FallbackMinTagProbability ?? DEFAULT_FALLBACK_MIN_TAG_PROBABILITY;
        const tags = this.selectTags(answers, indexedTags, contentType, minProbability, fallbackProbability);

        for (const [key, attrCfg] of attributeMap) {
            const answer = answers[key];
            if (!answer) {
                continue;
            }
            const summarized = summarizeAnswer(answer, attrCfg.Question, attrCfg.MinProbability ?? DEFAULT_MIN_TAG_PROBABILITY);
            const minAttrProb = attrCfg.MinProbability ?? 0;
            if (summarized.Probability >= minAttrProb) {
                const formatted = formatAnswerAsAttribute(summarized);
                if (formatted !== null) {
                    attributes[attrCfg.Name] = formatted;
                }
            }
        }

        return {
            Tags: tags,
            PromptRunID: promptRunID,
            IsValidContent: true,
            Extensions: {
                resolvedModel: runResult.DecisionResult?.ResolvedModel ?? runResult.modelSelectionInfo?.modelSelected?.Name ?? null,
                ...(validityProbability !== undefined ? { validityProbability } : {}),
                ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
                ...(Object.keys(triage).length > 0 ? { triage } : {}),
            },
        };
    }

    private selectTags(
        answers: Readonly<Record<string, DecisionAnswer>>,
        indexedTags: readonly IndexedTagQuestion[],
        contentType: MJContentTypeEntity,
        minProbability: number,
        fallbackProbability: number,
    ): ClassifiedTag[] {
        const scored: Array<{ Tag: MJTagEntity; ParentName: string | null; Probability: number }> = [];
        for (const item of indexedTags) {
            const answer = answers[item.QuestionKey];
            if (answer && answer.Kind === 'Likelihood') {
                scored.push({
                    Tag: item.Tag,
                    ParentName: item.ParentName,
                    Probability: answer.Probability,
                });
            }
        }
        scored.sort((a, b) => b.Probability - a.Probability);

        let selected = scored.filter((s) => s.Probability >= minProbability);
        const minTags = contentType.MinTags ?? 0;
        if (minTags > 0 && selected.length < minTags) {
            const already = new UUIDSet(selected.map((s) => s.Tag.ID));
            for (const candidate of scored) {
                if (selected.length >= minTags) {
                    break;
                }
                if (candidate.Probability < fallbackProbability) {
                    break;
                }
                if (!already.Has(candidate.Tag.ID)) {
                    selected.push(candidate);
                    already.Add(candidate.Tag.ID);
                }
            }
        }

        const maxTags = contentType.MaxTags ?? 0;
        if (maxTags > 0 && selected.length > maxTags) {
            selected = selected.slice(0, maxTags);
        }

        return selected.map((s) => ({
            Name: s.Tag.DisplayName || s.Tag.Name,
            Score: Number(s.Probability.toFixed(4)),
            TagID: s.Tag.ID,
            ...(s.ParentName ? { Parent: s.ParentName } : {}),
        }));
    }
}

function summarizeAnswer(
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

function summarizeLikelihood(answer: LikelihoodAnswer, threshold: number): DecisionTriageResult {
    return {
        Kind: 'Likelihood',
        Probability: answer.Probability,
        Flagged: answer.Probability >= threshold,
        Value: answer.Probability >= threshold ? 'true' : 'false',
    };
}

function summarizeChoice(answer: ChoiceAnswer): DecisionTriageResult {
    const winningProb = answer.Probabilities[answer.Value] ?? 0;
    return {
        Kind: 'Choice',
        Probability: winningProb,
        Value: answer.Value,
        Probabilities: answer.Probabilities,
    };
}

function summarizeScore(answer: ScoreAnswer, question: DecisionQuestion): DecisionTriageResult {
    const levels = question.Kind === 'Score' ? question.Levels : [];
    const nearestIndex = levels.length > 0
        ? Math.max(0, Math.min(levels.length - 1, Math.round(answer.Value)))
        : Math.round(answer.Value);
    const label = levels[nearestIndex];
    const winningProb = (label !== undefined ? answer.Probabilities[label] : undefined) ?? answer.Confidence;
    return {
        Kind: 'Score',
        Probability: winningProb,
        Level: nearestIndex,
        LevelLabel: label,
        Value: label ?? String(answer.Value),
        Probabilities: answer.Probabilities,
    };
}

function formatAnswerAsAttribute(summary: DecisionTriageResult): string | null {
    if (typeof summary.Value === 'string' && summary.Value.length > 0) {
        return summary.Value;
    }
    if (typeof summary.Level === 'number') {
        return String(summary.Level);
    }
    return null;
}
