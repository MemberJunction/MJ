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

import { LogStatus, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentSourceEntity,
    MJContentTypeEntity,
    MJTagEntity,
} from '@memberjunction/core-entities';
import {
    IsPlainObject,
    NormalizeUUID,
    RegisterClass,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    DecisionAnswer,
    DecisionMedia,
    DecisionMediaType,
    DecisionQuestion,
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
} from '@memberjunction/content-pipeline-base';
import {
    BuildUnambiguousTagLabelMap,
    ConvertMediaBlocksToDecisionMedia,
    type DecisionAttributeQuestionConfig,
    type DecisionTaxonomyConfig,
    type DecisionTriageQuestionConfig,
    type DecisionTriageResult,
    DriverSupportsDecisionMedia,
    ExtractExplicitDecisionSection,
    FormatAnswerAsAttribute,
    IsPermanentDecisionFailure,
    MergeDecisionConfigLayers,
    ParseDecisionTaxonomyConfig,
    SummarizeDecisionAnswer,
    ValidateAttributeQuestion,
    ValidateDecisionTaxonomyConfig,
    ValidateTriageQuestion,
    WinningAnswerConfidence,
} from './DecisionTaxonomyHelpers.js';

export {
    ConvertMediaBlocksToDecisionMedia,
    ParseDecisionTaxonomyConfig,
    type DecisionAttributeQuestionConfig,
    type DecisionTaxonomyConfig,
    type DecisionTriageQuestionConfig,
    type DecisionTriageResult,
};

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
const PROBABILITY_DECIMALS = 4; // 4-decimal rounding preserves calibrated score precision without floating-point noise
const DECISION_MODEL_TYPE_NAME = 'decision';

/** Handle for an in-flight shadow decision started concurrently with a primary classifier. */
export interface DecisionShadowHandle {
    /** Records the primary classifier's result against the in-flight shadow decision. Never throws. */
    Record(primaryResult: ClassifyResult): Promise<void>;
    /** Cancels the in-flight shadow decision when the primary classifier aborts or fails. */
    Cancel(): void;
}

/** Internal mapping from a question key back to the governed tag it scores. */
interface IndexedTagQuestion {
    readonly QuestionKey: string;
    readonly Tag: MJTagEntity;
    readonly ParentName: string | null;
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
        if (indexedTags.length === 0 && attributeMap.size === 0 && triageMap.size === 0) {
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
        const runner = this.CreateDecisionRunner();
        const decisionParams = await this.buildDecisionParams(
            request,
            contentType,
            classificationContext,
            questions,
            media,
            config,
            runner,
        );

        request.ReportProgress(
            `scoring ${indexedTags.length} tag(s)${media.length > 0 ? ` over ${media.length} media block(s)` : ''}`,
        );
        const runResult = await runner.ExecuteDecision(decisionParams);
        if (!runResult.success) {
            const errMsg = runResult.errorMessage ?? 'unknown decision runner error';
            if (!runResult.cancelled && !request.Signal.aborted && IsPermanentDecisionFailure(errMsg)) {
                throw new FatalStageError(`DecisionTaxonomyClassifier failed: ${errMsg}`);
            }
            throw new Error(`DecisionTaxonomyClassifier failed: ${errMsg}`);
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
     * Starts a shadow decision in flight concurrently with another primary classifier (e.g.
     * `ManagedPromptClassifier`) using MJ's `StartShadowDecision`. Call before awaiting the primary
     * classifier, then call `handle.Record(primaryResult)` once the primary finishes or
     * `handle.Cancel()` if the primary fails or aborts. Never throws.
     */
    public async StartShadow(request: ClassifyRequest): Promise<DecisionShadowHandle | null> {
        if (request.Signal.aborted) {
            return null;
        }
        try {
            const { source, contentType, config } = await this.resolveContext(request);
            const media = ConvertMediaBlocksToDecisionMedia(request.Media);
            const hasText = typeof request.Text === 'string' && request.Text.trim().length > 0;
            if (!hasText && media.length === 0) {
                return null;
            }
            // Shadow comparison evaluates tag selection + content validity only; skip attribute/triage
            // questions so shadow runs stay lightweight and never fail on unrelated question config.
            const shadowConfig: DecisionTaxonomyConfig = {
                ...config,
                AttributeQuestions: undefined,
                TriageQuestions: undefined,
            };
            const candidateTags = await this.loadCandidateTags(shadowConfig, request.ContextUser);
            const { questions, indexedTags, hasValidityCheck } = this.buildQuestions(contentType, candidateTags, shadowConfig);
            if (indexedTags.length === 0) {
                return null;
            }
            const classificationContext = await ResolveItemClassificationContext(
                source.ID,
                contentType.ID,
                request.ContextUser,
                request.Provider,
            );
            const runner = this.CreateDecisionRunner();
            const decisionParams = await this.buildDecisionParams(
                request,
                contentType,
                classificationContext,
                questions,
                media,
                shadowConfig,
                runner,
            );
            if (request.Signal.aborted) {
                return null;
            }
            const shadowController = new AbortController();
            const onParentAbort = () => shadowController.abort();
            request.Signal.addEventListener('abort', onParentAbort, { once: true });
            const cleanupSignal = () => {
                request.Signal.removeEventListener('abort', onParentAbort);
            };
            decisionParams.cancellationToken = shadowController.signal;

            const shadow = StartShadowDecision<ClassifyResult>({
                Use: SHADOW_DECISION_USE_NAME,
                Decision: decisionParams,
                Runner: runner,
                Compare: (answers, primaryResult) =>
                    this.compareShadowResult(primaryResult, answers, indexedTags, contentType, hasValidityCheck, shadowConfig),
            });
            return {
                Record: async (primaryResult: ClassifyResult): Promise<void> => {
                    try {
                        await shadow.Record(primaryResult);
                    } catch (error: unknown) {
                        LogStatus(
                            `DecisionTaxonomyClassifier: shadow record failed (${error instanceof Error ? error.message : String(error)})`,
                        );
                    } finally {
                        cleanupSignal();
                    }
                },
                Cancel: (): void => {
                    cleanupSignal();
                    if (!shadowController.signal.aborted) {
                        shadowController.abort();
                    }
                },
            };
        } catch (error: unknown) {
            LogStatus(
                `DecisionTaxonomyClassifier: shadow decision skipped (${error instanceof Error ? error.message : String(error)})`,
            );
            return null;
        }
    }

    /**
     * Convenience wrapper that starts and records a shadow decision beside a completed primary result.
     * Prefer {@link StartShadow} when the caller can start the shadow before awaiting the primary classifier.
     */
    public async RunShadowBeside(
        request: ClassifyRequest,
        primaryResult: ClassifyResult,
    ): Promise<void> {
        const handle = await this.StartShadow(request);
        if (handle) {
            await handle.Record(primaryResult);
        }
    }

    private compareShadowResult(
        primaryResult: ClassifyResult,
        answers: Record<string, DecisionAnswer>,
        indexedTags: readonly IndexedTagQuestion[],
        contentType: MJContentTypeEntity,
        hasValidityCheck: boolean,
        config: DecisionTaxonomyConfig,
    ): ShadowDecisionComparison {
        const primaryValid = primaryResult.IsValidContent !== false;
        const { IsValid: decisionValid, ValidityProbability: validityProbability } = this.evaluateValidity(
            answers,
            hasValidityCheck,
            config,
        );
        const minProbability = config.MinTagProbability ?? DEFAULT_MIN_TAG_PROBABILITY;
        const fallbackProbability = config.FallbackMinTagProbability ?? DEFAULT_FALLBACK_MIN_TAG_PROBABILITY;
        const decisionTags = decisionValid
            ? this.selectTags(answers, indexedTags, contentType, minProbability, fallbackProbability)
            : [];
        const primaryTags = primaryValid ? primaryResult.Tags : [];
        const labelToTagID = BuildUnambiguousTagLabelMap(indexedTags.map((i) => i.Tag));
        const canonicalKey = (tag: ClassifiedTag): string => {
            if (tag.TagID) {
                return NormalizeUUID(tag.TagID);
            }
            const lower = tag.Name.trim().toLowerCase();
            return labelToTagID.get(lower) ?? lower;
        };
        const primaryKeys = new Set(primaryTags.map(canonicalKey));
        const decisionKeys = new Set(decisionTags.map(canonicalKey));
        let overlap = 0;
        for (const key of decisionKeys) {
            if (primaryKeys.has(key)) {
                overlap++;
            }
        }
        const union = primaryKeys.size + decisionKeys.size - overlap;
        const jaccard = union > 0 ? overlap / union : primaryValid === decisionValid ? 1 : 0;
        const agreed = primaryValid === decisionValid && (union > 0 ? jaccard >= DEFAULT_MIN_TAG_PROBABILITY : true);
        return {
            Agreed: agreed,
            Summary: `decision selected ${decisionTags.length} tag(s) (valid=${decisionValid}), primary selected ${primaryTags.length} tag(s) (valid=${primaryValid}) (overlap ${overlap}/${union}, Jaccard ${jaccard.toFixed(2)})`,
            Details: {
                PrimaryValid: primaryValid,
                DecisionValid: decisionValid,
                ...(validityProbability !== undefined ? { ValidityProbability: validityProbability } : {}),
                Primary: primaryTags.map((t) => t.Name.trim().toLowerCase()),
                Decision: decisionTags.map((t) => ({ Tag: t.Name, TagID: t.TagID, Score: t.Score })),
                Overlap: overlap,
                Union: union,
                Jaccard: Number(jaccard.toFixed(PROBABILITY_DECIMALS)),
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
            return {
                source,
                contentType: source ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined,
                sourceType: source?.ContentSourceTypeID
                    ? knowledge.GetContentSourceTypeByID(source.ContentSourceTypeID)
                    : undefined,
            };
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
        const sourceConfig = IsPlainObject(found.source.ConfigurationObject) ? found.source.ConfigurationObject : undefined;
        const sourceSpecificConfig = IsPlainObject(sourceConfig?.SourceSpecificConfiguration)
            ? sourceConfig.SourceSpecificConfiguration
            : undefined;
        const mergedLayers = MergeDecisionConfigLayers(
            ExtractExplicitDecisionSection(found.sourceType?.ConfigurationObject),
            ExtractExplicitDecisionSection(found.contentType.ConfigurationObject),
            ExtractExplicitDecisionSection(sourceSpecificConfig),
            ExtractExplicitDecisionSection(sourceConfig),
            ExtractExplicitDecisionSection(request.Configuration),
        );
        const config = ParseDecisionTaxonomyConfig(mergedLayers, request.Parameters);
        ValidateDecisionTaxonomyConfig(config);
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
        const shouldForceRefresh =
            rawTags.length === 0 &&
            (TagEngine.Instance.Tags.length === 0 ||
                (Boolean(config.TaxonomyRootTagID) && !TagEngine.Instance.GetTagByID(config.TaxonomyRootTagID!)));
        if (shouldForceRefresh) {
            await TagEngine.Instance.Config(true, contextUser).catch((e: unknown) =>
                LogStatus(`DecisionTaxonomyClassifier: could not force-refresh TagEngine (${e instanceof Error ? e.message : String(e)})`),
            );
            rawTags = config.TaxonomyRootTagID
                ? TagEngine.Instance.GetSubtree(config.TaxonomyRootTagID)
                : TagEngine.Instance.Tags;
        }
        const activeTags = rawTags.filter((tag) => tag.Status === 'Active');
        const maxTags = Math.max(0, config.MaxTaxonomyTags ?? DEFAULT_MAX_TAXONOMY_TAGS);
        if (activeTags.length > maxTags) {
            LogStatus(
                `DecisionTaxonomyClassifier: truncating ${activeTags.length} active governed tag(s) to MaxTaxonomyTags=${maxTags}`,
            );
        }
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
            ValidateAttributeQuestion(attr, i);
            const questionKey = `${ATTRIBUTE_QUESTION_PREFIX}${i}`;
            questions[questionKey] = attr.Question;
            attributeMap.set(questionKey, attr);
        }

        for (let i = 0; i < (config.TriageQuestions?.length ?? 0); i++) {
            const triage = config.TriageQuestions![i];
            ValidateTriageQuestion(triage, i, config.PersistTriageAttributes === true);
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
        runner: AIDecisionRunner,
    ): Promise<AIDecisionParams> {
        await AIEngine.Instance.Config(false, request.ContextUser, request.Provider);
        const promptName = (config.DecisionPromptName ?? DEFAULT_DECISION_PROMPT_NAME).trim();
        const matchingPrompts = AIEngine.Instance.Prompts.filter(
            (p) => p.Name.trim().toLowerCase() === promptName.toLowerCase(),
        );
        if (matchingPrompts.length === 0) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: AI Prompt '${promptName}' was not found in AIEngine metadata`,
            );
        }
        const prompt = matchingPrompts.find((p) => p.Status === 'Active')
            ?? matchingPrompts.find((p) => p.Status == null);
        if (!prompt) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: AI Prompt '${promptName}' is not active in AIEngine metadata`,
            );
        }

        const params = new AIDecisionParams();
        params.prompt = prompt;
        params.contextUser = request.ContextUser;
        params.provider = request.Provider;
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
        const override = this.resolveModelOverride(config, media, prompt, runner);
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

    /**
     * Resolves model/vendor overrides:
     * 1. Explicit `ModelName` (validated active & Decision model type) + optional `VendorName`.
     * 2. `VendorName` alone — resolves a matching active Decision model served by that vendor
     *    (because `BaseModelRunner`'s `Specific` strategy ignores `vendorId` without `modelId`).
     * 3. Multimodal request (`media.length > 0`) with neither specified — selects the top active
     *    Decision model/vendor whose registered `BaseDecision` driver supports every media type
     *    in `media`, avoiding text-only prompt failover exhaustion on stock `Default Decision`.
     */
    private resolveModelOverride(
        config: DecisionTaxonomyConfig,
        media: readonly DecisionMedia[],
        prompt: AIDecisionParams['prompt'],
        runner: AIDecisionRunner,
    ): { modelId?: string; vendorId?: string } | undefined {
        const requiredMediaTypes = [...new Set(media.map((m) => m.Type))];
        const vendor = config.VendorName ? this.resolveVendorByName(config.VendorName) : undefined;

        if (config.ModelName) {
            const model = this.resolveExplicitDecisionModel(config.ModelName);
            return {
                modelId: model.ID,
                ...(vendor ? { vendorId: vendor.ID } : {}),
            };
        }

        if (vendor) {
            const previewMatch = this.findCandidateFromRunnerPreview(prompt, config.AIConfigurationID, runner, requiredMediaTypes, vendor);
            if (previewMatch) {
                return { modelId: previewMatch.ModelID, vendorId: vendor.ID };
            }
            const match = this.findBestDecisionCandidate(requiredMediaTypes, vendor.ID);
            if (!match) {
                const mediaNote = requiredMediaTypes.length > 0 ? ` supporting [${requiredMediaTypes.join(', ')}]` : '';
                throw new FatalStageError(
                    `DecisionTaxonomyClassifier: no active Decision model${mediaNote} is configured for VendorName '${config.VendorName}'`,
                );
            }
            return { modelId: match.ModelID, vendorId: vendor.ID };
        }

        if (requiredMediaTypes.length > 0) {
            const previewMatch = this.findCandidateFromRunnerPreview(prompt, config.AIConfigurationID, runner, requiredMediaTypes, undefined);
            if (previewMatch) {
                return {
                    modelId: previewMatch.ModelID,
                    ...(previewMatch.VendorID ? { vendorId: previewMatch.VendorID } : {}),
                };
            }
            const match = this.findBestDecisionCandidate(requiredMediaTypes, undefined);
            if (match) {
                return {
                    modelId: match.ModelID,
                    ...(match.VendorID ? { vendorId: match.VendorID } : {}),
                };
            }
        }

        return undefined;
    }

    /**
     * Queries `runner.PreviewModelSelection` first so `AIConfigurationID`, `AIPromptModel` ordering,
     * and live credential availability (`HasCredentials`) guide multimodal and vendor-only routing.
     */
    private findCandidateFromRunnerPreview(
        prompt: AIDecisionParams['prompt'],
        configurationId: string | undefined,
        runner: AIDecisionRunner,
        requiredMediaTypes: readonly DecisionMediaType[],
        preferredVendor: { ID: string; Name: string } | undefined,
    ): { ModelID: string; VendorID?: string } | null {
        if (typeof runner.PreviewModelSelection !== 'function') {
            return null;
        }
        try {
            const preview = runner.PreviewModelSelection(prompt, configurationId);
            const matching = preview.filter((item) => {
                if (preferredVendor && item.VendorName?.trim().toLowerCase() !== preferredVendor.Name.trim().toLowerCase()) {
                    return false;
                }
                return DriverSupportsDecisionMedia(item.DriverClass, requiredMediaTypes);
            });
            const chosen = matching.find((item) => item.HasCredentials) ?? matching[0];
            if (!chosen) {
                return null;
            }
            const vendorID =
                preferredVendor?.ID ??
                (chosen.VendorName
                    ? (AIEngine.Instance.Vendors ?? []).find(
                          (v) => v.Name.trim().toLowerCase() === chosen.VendorName!.trim().toLowerCase(),
                      )?.ID
                    : undefined);
            return { ModelID: chosen.ModelID, ...(vendorID ? { VendorID: vendorID } : {}) };
        } catch {
            return null;
        }
    }

    private resolveVendorByName(vendorName: string): { ID: string; Name: string } {
        const target = vendorName.trim().toLowerCase();
        const vendor = (AIEngine.Instance.Vendors ?? []).find(
            (v) => v.Name.trim().toLowerCase() === target,
        );
        if (!vendor) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: configured VendorName '${vendorName}' was not found in AIEngine metadata`,
            );
        }
        return vendor;
    }

    private resolveExplicitDecisionModel(modelName: string): { ID: string; Name: string } {
        const target = modelName.trim().toLowerCase();
        const matches = (AIEngine.Instance.Models ?? []).filter(
            (m) => m.Name.trim().toLowerCase() === target,
        );
        if (matches.length === 0) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: configured ModelName '${modelName}' was not found in AIEngine metadata`,
            );
        }
        const active = matches.filter((m) => m.IsActive !== false);
        if (active.length === 0) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: configured ModelName '${modelName}' is not active in AIEngine metadata`,
            );
        }
        const decisionTypeID = this.decisionModelTypeID();
        const decisionModel = active.find((m) => this.isDecisionModelType(m, decisionTypeID));
        if (!decisionModel) {
            throw new FatalStageError(
                `DecisionTaxonomyClassifier: configured ModelName '${modelName}' is not a Decision model`,
            );
        }
        return decisionModel;
    }

    private findBestDecisionCandidate(
        requiredMediaTypes: readonly DecisionMediaType[],
        preferredVendorID: string | undefined,
    ): { ModelID: string; VendorID?: string } | null {
        const models = AIEngine.Instance.Models ?? [];
        if (models.length === 0) {
            return null;
        }
        const decisionTypeID = this.decisionModelTypeID();
        const isInference = (mv: Parameters<typeof AIEngine.Instance.IsInferenceProvider>[0]): boolean =>
            typeof AIEngine.Instance.IsInferenceProvider === 'function' ? AIEngine.Instance.IsInferenceProvider(mv) : true;

        const candidates: Array<{ ModelID: string; VendorID?: string; PowerRank: number; Priority: number }> = [];
        for (const model of models) {
            if (model.IsActive === false || !this.isDecisionModelType(model, decisionTypeID)) {
                continue;
            }
            const modelVendors = (model.ModelVendors ?? []).filter(
                (mv) => (mv.Status == null || mv.Status === 'Active') && isInference(mv),
            );
            if (modelVendors.length > 0) {
                for (const mv of modelVendors) {
                    if (preferredVendorID && !UUIDsEqual(mv.VendorID, preferredVendorID)) {
                        continue;
                    }
                    const driverClass = mv.DriverClass || model.DriverClass;
                    if (DriverSupportsDecisionMedia(driverClass, requiredMediaTypes)) {
                        candidates.push({
                            ModelID: model.ID,
                            VendorID: mv.VendorID,
                            PowerRank: model.PowerRank ?? 0,
                            Priority: mv.Priority ?? 0,
                        });
                    }
                }
            } else if (!preferredVendorID && DriverSupportsDecisionMedia(model.DriverClass, requiredMediaTypes)) {
                candidates.push({
                    ModelID: model.ID,
                    PowerRank: model.PowerRank ?? 0,
                    Priority: 0,
                });
            }
        }
        if (candidates.length === 0) {
            return null;
        }
        candidates.sort((a, b) => b.PowerRank - a.PowerRank || b.Priority - a.Priority);
        return { ModelID: candidates[0].ModelID, VendorID: candidates[0].VendorID };
    }

    private decisionModelTypeID(): string | undefined {
        const types = AIEngine.Instance.ModelTypes ?? [];
        return types.find((t) => t.Name?.trim().toLowerCase() === DECISION_MODEL_TYPE_NAME)?.ID;
    }

    private isDecisionModelType(
        model: { AIModelTypeID?: string | null; AIModelType?: string | null },
        decisionTypeID: string | undefined,
    ): boolean {
        if (decisionTypeID && model.AIModelTypeID) {
            return UUIDsEqual(model.AIModelTypeID, decisionTypeID);
        }
        if (typeof model.AIModelType === 'string' && model.AIModelType.trim().length > 0) {
            return model.AIModelType.trim().toLowerCase() === DECISION_MODEL_TYPE_NAME;
        }
        // Minimal unit-test mocks without AIModelType metadata are treated as Decision models.
        return true;
    }

    private evaluateValidity(
        answers: Readonly<Record<string, DecisionAnswer>>,
        hasValidityCheck: boolean,
        config: DecisionTaxonomyConfig,
    ): { IsValid: boolean; ValidityProbability: number | undefined } {
        if (!hasValidityCheck) {
            return { IsValid: true, ValidityProbability: undefined };
        }
        const validityAnswer = answers[VALIDITY_QUESTION_KEY];
        if (validityAnswer && validityAnswer.Kind === 'Likelihood') {
            const minValidity = config.MinValidityProbability ?? DEFAULT_MIN_VALIDITY_PROBABILITY;
            return {
                IsValid: validityAnswer.Probability >= minValidity,
                ValidityProbability: validityAnswer.Probability,
            };
        }
        return { IsValid: true, ValidityProbability: undefined };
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

        const { IsValid: isValidContent, ValidityProbability: validityProbability } = this.evaluateValidity(
            answers,
            hasValidityCheck,
            config,
        );

        const attributes: Record<string, string> = {};
        const triage: Record<string, DecisionTriageResult> = {};

        for (const [key, triageCfg] of triageMap) {
            const answer = answers[key];
            if (!answer) {
                continue;
            }
            const triageKey = triageCfg.Key.trim();
            const parsed = SummarizeDecisionAnswer(answer, triageCfg.Question, triageCfg.Threshold ?? DEFAULT_MIN_TAG_PROBABILITY);
            triage[triageKey] = parsed;
            const explicitAttrName = triageCfg.AttributeName?.trim();
            const attrName = explicitAttrName || (config.PersistTriageAttributes ? `triage.${triageKey}` : undefined);
            if (attrName) {
                const formatted = FormatAnswerAsAttribute(parsed);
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
            const threshold = attrCfg.Threshold ?? DEFAULT_MIN_TAG_PROBABILITY;
            const summarized = SummarizeDecisionAnswer(answer, attrCfg.Question, threshold);
            const minAttrProb = attrCfg.MinProbability ?? 0;
            if (WinningAnswerConfidence(summarized) >= minAttrProb) {
                const formatted = FormatAnswerAsAttribute(summarized);
                if (formatted !== null) {
                    attributes[attrCfg.Name.trim()] = formatted;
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
            Score: Number(s.Probability.toFixed(PROBABILITY_DECIMALS)),
            TagID: s.Tag.ID,
            ...(s.ParentName ? { Parent: s.ParentName } : {}),
        }));
    }
}
