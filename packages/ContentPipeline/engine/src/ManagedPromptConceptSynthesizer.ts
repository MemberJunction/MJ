/**
 * @fileoverview Model-backed {@link BaseConceptSynthesizer} & {@link IGraphModelExtractor} implementation
 * (`ManagedPrompt`). Executes MJ's `Graph Concept Extraction` managed prompt via `AIPromptRunner`
 * and validates untrusted model output strictly through {@link ValidateModelExtractionOutput}.
 *
 * Per canon rulings D56 and D58, rule-based deterministic synthesis has been removed: when no AI
 * model or AI configuration can be resolved, {@link CanResolveModel} reports `{ Resolved: false }` so
 * `GraphStage` returns `Outcome.Skipped` cleanly without writing any concepts or edges.
 *
 * @module @memberjunction/content-pipeline
 */

import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { AIPromptParams, AIPromptRunResult, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import {
    BaseConceptSynthesizer,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphExtractionEdgeTypeRule,
    IGraphModelExtractor,
    ModelResolutionCheckResult,
    SynthesizeConceptRequest,
    SynthesizeConceptResult,
} from '@memberjunction/content-pipeline-base';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    type ExtractionRawRecord,
    type ExtractionRawValue,
    ValidateModelExtractionOutput,
} from './graph/ModelExtractionOutputValidator.js';

/** Registration key for the model-backed concept extractor (`ManagedPrompt`). */
export const MANAGED_PROMPT_CONCEPT_SYNTHESIZER = 'ManagedPrompt';

/** Legacy registration key retained solely for config migration / detection; never emits deterministic output. */
export const LEGACY_DETERMINISTIC_CONCEPT_SYNTHESIZER = 'Deterministic';

/** Deterministic sampling temperature for reproducible extraction across identical inputs. */
const EXTRACTION_TEMPERATURE = 0.0; // Minimizes stochastic variance in structured concept extraction

/** Canonical MJ edge-type contracts advertised to the extraction prompt when metadata rules are omitted. */
export const KNOWN_GRAPH_EDGE_TYPES: readonly GraphExtractionEdgeTypeRule[] = [
    { EdgeTypeName: 'SourcedFrom', IsDirected: true, AllowedSources: ['MJ: Graph Concepts'], AllowedTargets: ['MJ: Content Item Chunks'] },
    { EdgeTypeName: 'Mentions', IsDirected: true, AllowedSources: ['MJ: Content Items'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'BroaderThan', IsDirected: true, AllowedSources: ['MJ: Graph Concepts'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'NarrowerThan', IsDirected: true, AllowedSources: ['MJ: Graph Concepts'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'Describes', IsDirected: true, AllowedSources: ['MJ: Entities'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'Defines', IsDirected: true, AllowedSources: ['MJ: Entity Alternate Base Views'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'Measures', IsDirected: true, AllowedSources: ['MJ: Queries'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'Implements', IsDirected: true, AllowedSources: ['MJ: Actions', 'MJ: AI Skills'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'Governs', IsDirected: true, AllowedSources: ['MJ: Graph Concepts'], AllowedTargets: ['MJ: Graph Concepts'] },
    { EdgeTypeName: 'Contradicts', IsDirected: true, AllowedSources: ['MJ: Graph Concepts'], AllowedTargets: ['MJ: Content Item Chunks', 'MJ: Graph Concepts'] },
    { EdgeTypeName: 'RelatedTo', IsDirected: false, AllowedSources: ['MJ: Graph Concepts'], AllowedTargets: ['MJ: Graph Concepts'] },
];

/**
 * Default {@link BaseConceptSynthesizer} registered under `'ManagedPrompt'`.
 *
 * Uses `AIEngine` + `AIPromptRunner` to run the `'Graph Concept Extraction'` prompt against
 * delimited untrusted document sections and weak metadata hints, with strict JSON validation.
 */
@RegisterClass(BaseConceptSynthesizer, MANAGED_PROMPT_CONCEPT_SYNTHESIZER)
export class ManagedPromptConceptSynthesizer extends BaseConceptSynthesizer implements IGraphModelExtractor {
    public readonly Key: string = MANAGED_PROMPT_CONCEPT_SYNTHESIZER;

    /**
     * Checks whether the extraction prompt and an active AI configuration or prompt model can be resolved.
     * Never throws for missing configuration; returns `{ Resolved: false, Reason }` so `GraphStage` skips cleanly.
     */
    public async CanResolveModel(
        request: Pick<ExtractSectionConceptsRequest, 'OverlayConfig' | 'ContextUser' | 'Provider'>,
    ): Promise<ModelResolutionCheckResult> {
        const engine = AIEngine.Instance;
        try {
            await engine.Config(false, request.ContextUser, request.Provider);
        } catch (error) {
            return {
                Resolved: false,
                Reason: `AI Engine could not initialize: ${error instanceof Error ? error.message : String(error)}`,
            };
        }

        const prompt = this.findPromptByName(engine, request.OverlayConfig.ExtractionPromptName);
        if (!prompt || prompt.Status !== 'Active') {
            return {
                Resolved: false,
                Reason: `AI Prompt '${request.OverlayConfig.ExtractionPromptName}' is not available or inactive`,
            };
        }

        const configID = request.OverlayConfig.AIConfigurationID;
        if (configID) {
            const config = engine.Configurations.find((c) => UUIDsEqual(c.ID, configID) && c.Status === 'Active');
            if (!config) {
                return {
                    Resolved: false,
                    Reason: `Configured AI Configuration '${configID}' does not exist or is inactive`,
                };
            }
            return { Resolved: true };
        }

        const promptModels = (engine.PromptModelsByPromptID.get(prompt.ID) ?? []).filter(
            (pm) => pm.Status === 'Active',
        );
        if (promptModels.length === 0) {
            return {
                Resolved: false,
                Reason: `No AIConfigurationID or active prompt models configured for '${request.OverlayConfig.ExtractionPromptName}'`,
            };
        }

        return { Resolved: true };
    }

    /**
     * Extracts concepts and edges from a single delimited section using MJ's managed prompt runner.
     * Validates untrusted JSON strictly and guarantees no document tags enter concept `Synonyms`.
     */
    public async ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
        const resolution = await this.CanResolveModel(request);
        if (!resolution.Resolved) {
            return {
                Concepts: [],
                Edges: [],
                ModelResolved: false,
                UnavailableReason: resolution.Reason,
            };
        }

        const engine = AIEngine.Instance;
        const prompt = this.findPromptByName(engine, request.OverlayConfig.ExtractionPromptName);
        if (!prompt) {
            return {
                Concepts: [],
                Edges: [],
                ModelResolved: false,
                UnavailableReason: `AI Prompt '${request.OverlayConfig.ExtractionPromptName}' not found`,
            };
        }

        const params = this.BuildPromptParams(prompt, request);
        const runner = new AIPromptRunner();
        const runResult: AIPromptRunResult<ExtractionRawRecord> = await runner.ExecutePrompt<ExtractionRawRecord>(params);
        const costUSD = extractPromptRunCostUSD(runResult.promptRun);
        const promptRunID = runResult.promptRun?.ID ?? null;

        if (!runResult.success) {
            const msg = runResult.errorMessage ?? 'Model execution failed without error details';
            if (isUnresolvableModelError(msg)) {
                return {
                    Concepts: [],
                    Edges: [],
                    PromptRunID: promptRunID,
                    CostUSD: costUSD,
                    ModelResolved: false,
                    UnavailableReason: msg,
                };
            }
            throw new Error(`Graph concept extraction prompt failed: ${msg}`);
        }

        // Pass rawResult directly as a string when result is null so ValidateModelExtractionOutput can unwrap markdown fences.
        const rawPayload: ExtractionRawValue = runResult.result ?? runResult.rawResult ?? null;
        const validated = ValidateModelExtractionOutput(rawPayload, {
            GraphID: request.GraphID,
            ContentItemID: request.Section.ContentItemID,
            ContentSourceID: request.Section.ContentSourceID,
            SectionID: request.Section.SectionID,
            SectionAlias: EXTRACTION_SECTION_ALIAS,
            ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
            HeadingPath: request.Section.Hints.HeadingPath,
            AuthorityTier: request.Section.Hints.AuthorityTier ?? request.OverlayConfig.AuthorityTier,
            AuthorityTierID: request.OverlayConfig.AuthorityTierID,
            DocumentTags: request.Section.Hints.Tags,
            ExistingConcepts: request.ExistingConcepts,
            ConceptTypes: request.ConceptTypes,
            GroundingTargets: request.GroundingTargets,
            EdgeTypeRules: request.EdgeTypeRules,
        });

        return {
            Concepts: validated.Concepts,
            Edges: validated.Edges,
            PromptRunID: promptRunID,
            CostUSD: costUSD,
            ModelResolved: true,
            RejectedEntryCount: validated.Rejected.length,
        };
    }

    /**
     * Legacy cluster interface retained only for abstract base compatibility; rule-based synthesis
     * is disabled so this method always returns an empty result.
     */
    public async SynthesizeCluster(_request: SynthesizeConceptRequest): Promise<SynthesizeConceptResult> {
        return { Concept: null, Edges: [] };
    }

    private findPromptByName(engine: AIEngine, name: string): MJAIPromptEntityExtended | undefined {
        const target = name.trim().toLowerCase();
        return engine.Prompts.find((p) => p.Name.trim().toLowerCase() === target);
    }

    /**
     * Builds the strongly-typed {@link AIPromptParams} sent to `AIPromptRunner` for one section.
     * Exposes opaque provenance handles (`CurrentSectionRef`, `CurrentContentItemRef`) without leaking
     * internal database IDs into the prompt.
     */
    public BuildPromptParams(prompt: MJAIPromptEntityExtended, request: ExtractSectionConceptsRequest): AIPromptParams {
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.contextUser = request.ContextUser;
        params.provider = request.Provider;
        if (request.OverlayConfig.AIConfigurationID) {
            params.configurationId = request.OverlayConfig.AIConfigurationID;
        }
        params.attemptJSONRepair = true;
        params.skipValidation = false;
        params.additionalParameters = { temperature: EXTRACTION_TEMPERATURE };
        params.cancellationToken = request.Signal;

        const allowedEdgeTypes =
            request.EdgeTypeRules.length > 0 ? request.EdgeTypeRules : KNOWN_GRAPH_EDGE_TYPES;

        params.data = {
            Title: request.Section.Hints.Title,
            HeadingPath: request.Section.Hints.HeadingPath ?? '(none)',
            TagsJson: JSON.stringify(request.Section.Hints.Tags),
            URL: request.Section.Hints.URL ?? '(none)',
            FileType: request.Section.Hints.FileType ?? '(unknown)',
            AuthorityTier: request.Section.Hints.AuthorityTier ?? request.OverlayConfig.AuthorityTier ?? 'Unranked',
            CurrentSectionRef: EXTRACTION_SECTION_ALIAS,
            CurrentContentItemRef: EXTRACTION_CONTENT_ITEM_ALIAS,
            ConceptTypesJson: JSON.stringify(request.ConceptTypes.map((ct) => ct.Name)),
            AllowedEdgeTypesJson: JSON.stringify(allowedEdgeTypes),
            ExistingConceptsJson: JSON.stringify(
                request.ExistingConcepts.map((c) => ({
                    Name: c.Name,
                    ConceptType: c.ConceptType,
                    Synonyms: c.Synonyms ?? [],
                    ...(c.AuthorityTier ? { AuthorityTier: c.AuthorityTier } : {}),
                    ...(c.Description ? { Description: c.Description } : {}),
                    ...(c.Specification ? { Specification: c.Specification } : {}),
                })),
            ),
            GroundingTargetsJson: JSON.stringify(
                request.GroundingTargets.map((t) => ({
                    EntityName: t.EntityName,
                    RecordID: t.RecordID,
                    Name: t.Name,
                    ...(t.Description ? { Description: t.Description } : {}),
                    ...(t.SynonymsOrKeywords && t.SynonymsOrKeywords.length > 0 ? { Keywords: t.SynonymsOrKeywords } : {}),
                })),
            ),
            SectionText: request.Section.Text,
        };

        return params;
    }
}

function extractPromptRunCostUSD(promptRun: MJAIPromptRunEntity | undefined): number {
    if (!promptRun) {
        return 0;
    }
    const cost = promptRun.TotalCost;
    return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : 0;
}

function isUnresolvableModelError(message: string): boolean {
    const lower = message.toLowerCase();
    return (
        lower.includes('no model') ||
        lower.includes('no suitable model') ||
        lower.includes('no runnable model') ||
        lower.includes('unable to select') ||
        lower.includes('could not select') ||
        lower.includes('api key') ||
        lower.includes('no active') ||
        lower.includes('configuration')
    );
}
