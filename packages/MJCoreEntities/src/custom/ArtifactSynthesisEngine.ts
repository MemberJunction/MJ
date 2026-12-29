import { LogError } from '@memberjunction/core';
import {
    AnalyzeDeckComposition,
    BuildSynthesizedWorkbook,
    CreateAudioMediaProjectSpec,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    FinalizeSynthesizedWorkbook,
    GenerateOrderKeyBetween,
    GetSlideDensityBudget,
    IsMediaArtifactTypeName,
    IsSlideLayoutKind,
    MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
    CompareOrderKeys,
  MEDIA_TICKS_PER_SECOND,
  SortByOrderKey,
    NormalizeSlideRegionVisual,
    NormalizeSlideVisual,
    ParseDocumentBlocks,
    ParseDocumentFrontmatter,
    SLIDE_LAYOUT_CATALOG,
    ValidateMediaProjectSpec,
    type AudioMediaProjectSpec,
    type AudioProductionBrief,
    type ImageAspectRatio,
    type ImageCreativeBrief,
    type ImageMediaProjectSpec,
    type ImageOutputFormat,
    type ImageStylePreset,
    type MediaBeatSpec,
    type MediaNarrationLineMeta,
    type MediaProjectSpec,
    type MediaSourceRef,
    type VideoMediaProjectSpec,
    type VideoProductionBrief,
} from '@memberjunction/artifacts-core';
import { BaseSingleton, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MJArtifactVersionEntity } from '../generated/entity_subclasses.js';
import {
    DocumentBlockKind,
    DocumentBlockMode,
    DocumentBlockSpec,
    DocumentLiveBlockEngine,
} from './DocumentLiveBlockEngine.js';
import {
    SlideDeckEngine,
    SlideDeckSpec,
    SlideRegionKind,
    SlideRegionSpec,
    SlideSpec,
} from './SlideDeckEngine.js';
import { SpreadsheetEngine } from './SpreadsheetEngine.js';

/**
 * Supported target artifact formats produced by {@link ArtifactSynthesisEngine}.
 */
export type ArtifactSynthesisTargetKind =
    | 'presentation'
    | 'document'
    | 'spreadsheet'
    | 'image'
    | 'video'
    | 'audio';

/**
 * Canonical `MJ: Artifact Types.Name` values corresponding to {@link ArtifactSynthesisTargetKind}.
 */
export const SYNTHESIS_TARGET_TYPE_NAME_MAP: Readonly<Record<ArtifactSynthesisTargetKind, string>> = {
    presentation: 'Presentation',
    document: 'Markdown Document',
    spreadsheet: 'Excel Spreadsheet',
    image: 'Image Production',
    video: 'Video Production',
    audio: 'Audio Production',
};

/**
 * Raw source artifact input passed to {@link ArtifactSynthesisEngine.ExtractSourceDigest}.
 */
export interface ArtifactSynthesisSourceInput {
    ArtifactID: string;
    Name: string;
    ArtifactType: string;
    VersionNumber?: number;
    ContentMode?: MJArtifactVersionEntity['ContentMode'];
    Content?: string | null;
    Configuration?: string | null;
    Description?: string | null;
    MimeType?: string | null;
}

/**
 * Reference to an existing chart or named range inside a source Spreadsheet artifact
 * that synthesized Docs/Slides can embed as a live linked `Artifact` block.
 */
export interface ArtifactSynthesisChartRef {
    ArtifactID: string;
    ArtifactName: string;
    VersionNumber?: number;
    WorksheetName: string;
    ChartID: string;
    ChartTitle: string;
    RangeAddress: string;
}

/** Require a resolvable target even when the tool caller bypasses the JSON schema. */
export function ValidateSlideBlockSource(block: DocumentBlockSpec): string | null {
    const present = (value?: string) => typeof value === 'string' && !!value.trim();
    switch (block.Kind) {
        case 'EntityView':
            return present(block.EntityName) || present(block.ViewID) ? null : 'EntityView requires EntityName or ViewID.';
        case 'SavedQuery':
            return present(block.QueryID) || present(block.QueryName) ? null : 'SavedQuery requires QueryID or QueryName.';
        case 'DashboardPart':
            return present(block.DashboardID) || present(block.DashboardPartID) ? null : 'DashboardPart requires DashboardID or PartID.';
        case 'InteractiveComponent':
            return present(block.ComponentID) || present(block.ComponentName) ? null : 'InteractiveComponent requires ComponentID or ComponentName.';
        case 'Artifact':
            return present(block.ArtifactID) ? null : 'Artifact requires ArtifactID.';
        default:
            return 'Unsupported live block source.';
    }
}

/** Resolve the full tuple against one trusted catalog entry. Never combine fields from different charts. */
export function FindVerifiedSlideChart(
    block: DocumentBlockSpec, catalog: readonly ArtifactSynthesisChartRef[],
): ArtifactSynthesisChartRef | undefined {
    const { ArtifactID, SheetID, SheetChartID, SheetRange } = block;
    if (typeof ArtifactID !== 'string' || typeof SheetID !== 'string' ||
        typeof SheetChartID !== 'string' || typeof SheetRange !== 'string') return;
    return catalog.find(ref => ref.WorksheetName && ref.ChartID && ref.RangeAddress
        && UUIDsEqual(ref.ArtifactID, ArtifactID)
        && UUIDsEqual(ref.WorksheetName, SheetID)
        && UUIDsEqual(ref.ChartID, SheetChartID)
        && ref.RangeAddress === SheetRange);
}

/**
 * Compact, LLM-ready digest extracted from a single heterogeneous source artifact.
 */
export interface ArtifactSynthesisSourceDigest {
    ArtifactID: string;
    Name: string;
    ArtifactType: string;
    VersionNumber?: number;
    SummaryText: string;
    Sections: string[];
    EmbeddedCharts: ArtifactSynthesisChartRef[];
    CharCount: number;
}

/**
 * Canonical `MJ: AI Prompts.Name` for multi-artifact synthesis (stored in `metadata/prompts/.artifact-synthesis-prompt.json`).
 */
export const ARTIFACT_SYNTHESIS_PROMPT_NAME = 'Multi-Artifact Synthesis';

/**
 * Canonical `MJ: AI Prompt Categories.Name` for {@link ARTIFACT_SYNTHESIS_PROMPT_NAME}.
 */
export const ARTIFACT_SYNTHESIS_PROMPT_CATEGORY = 'MJ: System';

export interface BuildSynthesisPromptOptions {
    Digests: ArtifactSynthesisSourceDigest[];
    TargetKind: ArtifactSynthesisTargetKind;
    Goal: string;
    Title?: string;
    LinkChartsAndRanges?: boolean;
    /** Optional pre-rendered system prompt loaded from `MJ: AI Prompts` (`Multi-Artifact Synthesis`). */
    SystemPrompt?: string;
}

export interface SynthesisPromptPair {
    SystemPrompt: string;
    UserPrompt: string;
}

export interface NormalizeSynthesizedOutputOptions {
    TargetKind: ArtifactSynthesisTargetKind;
    RawOutput: string;
    FallbackTitle?: string;
    AllowedSourceArtifactIds: ReadonlyArray<string>;
    AvailableChartRefs?: ReadonlyArray<ArtifactSynthesisChartRef>;
}

export interface NormalizedSynthesizedArtifact {
    TargetKind: ArtifactSynthesisTargetKind;
    ArtifactTypeName: string;
    Title: string;
    Description: string;
    Content: string;
    LinkedChartCount: number;
    Warnings: string[];
}

export type SynthesisJsonValue = string | number | boolean | object | null | undefined;
type JsonRecord = Record<string, SynthesisJsonValue>;

interface SynthesisBlockScope {
    AllowedIds: readonly string[];
    Warnings: string[];
    UsedBlockIds: Set<string>;
    /** Both Docs and Slides require a complete catalog match. */
    ChartRefs: readonly ArtifactSynthesisChartRef[];
}

const VALID_IMAGE_STYLE_PRESETS: ReadonlySet<ImageStylePreset> = new Set<ImageStylePreset>([
    'photorealistic',
    'editorial',
    'illustration',
    'isometric',
    'product-hero',
    'diagram-visual',
    'custom',
]);
const VALID_IMAGE_ASPECT_RATIOS: ReadonlySet<ImageAspectRatio> = new Set<ImageAspectRatio>([
    '16:9',
    '1:1',
    '4:5',
    '9:16',
    '3:2',
    '21:9',
]);
const VALID_IMAGE_OUTPUT_FORMATS: ReadonlySet<ImageOutputFormat> = new Set<ImageOutputFormat>([
    'png',
    'webp',
]);
const DEFAULT_SYNTHESIZED_BEAT_DURATION_SECONDS = 8; // Standard 8s fallback beat duration when synthesis output omits explicit timing
const MIN_SYNTHESIZED_BEAT_DURATION_SECONDS = 1; // Floor preventing zero-length beats in synthesized Video/Audio specs

const VALID_REGION_KINDS = new Set<SlideRegionKind>([
    'rich-text',
    'mj-block',
    'callout',
    'table',
    'image',
    'big-number',
    'quote',
]);

/**
 * Headless engine responsible for extracting structured digests across heterogeneous MJ artifacts
 * (Markdown Documents, Spreadsheets, Presentations, Whiteboards, JSON/CSV/SQL data artifacts),
 * constructing token-bounded synthesis prompts with live chart/range link hints, and normalizing +
 * permission-filtering AI synthesis outputs into valid serialized artifact payloads.
 */
export class ArtifactSynthesisEngine extends BaseSingleton<ArtifactSynthesisEngine> {
    private _blockSequence = 0;

    protected constructor() {
        super();
    }

    public static get Instance(): ArtifactSynthesisEngine {
        return super.getInstance<ArtifactSynthesisEngine>();
    }

    /**
     * Resolves any common target alias (`'presentation' | 'slides' | 'deck'`, `'document' | 'doc' | 'markdown'`,
     * `'spreadsheet' | 'sheet' | 'excel'`, `'image' | 'image production'`, `'video' | 'video production'`,
     * `'audio' | 'audio production' | 'audio briefing'`) into a canonical {@link ArtifactSynthesisTargetKind}.
     *
     * Throws an explicit validation error when `rawKind` is missing or unrecognized instead of
     * silently falling back to `'presentation'`.
     */
    public NormalizeTargetKind(rawKind: string | null | undefined): ArtifactSynthesisTargetKind {
        const norm = (rawKind ?? '').trim().toLowerCase();
        if (['presentation', 'presentations', 'slide', 'slides', 'mj slides', 'deck', 'slide deck', 'pptx', 'powerpoint'].includes(norm)) {
            return 'presentation';
        }
        if (['document', 'doc', 'docs', 'mj docs', 'docx', 'word', 'md', 'markdown', 'markdown document'].includes(norm)) {
            return 'document';
        }
        if (['spreadsheet', 'sheet', 'sheets', 'excel', 'excel spreadsheet', 'xlsx', 'csv', 'workbook', 'mj sheets'].includes(norm)) {
            return 'spreadsheet';
        }
        if (['image', 'images', 'image production', 'mj image', 'mj images', 'visual', 'graphic', 'hero image', 'illustration'].includes(norm)) {
            return 'image';
        }
        if (['video', 'videos', 'video production', 'mj video', 'film', 'video studio', 'motion'].includes(norm)) {
            return 'video';
        }
        if (['audio', 'audio production', 'mj audio', 'audio briefing', 'briefing', 'podcast', 'narration'].includes(norm)) {
            return 'audio';
        }
        throw new Error(
            `Unsupported artifact synthesis target kind "${rawKind ?? ''}". Expected one of: presentation, document, spreadsheet, image, video, audio.`,
        );
    }

    /**
     * Extracts a compact, structured digest from any supported source artifact without leaking
     * raw internal fence JSON (`mj-block`) or exceeding `maxChars`.
     * Always passes `{ SkipEvaluate: true }` so untrusted formulas are never evaluated on the main thread (`R8-3`).
     */
    public ExtractSourceDigest(
        source: ArtifactSynthesisSourceInput,
        maxChars = 6000,
    ): ArtifactSynthesisSourceDigest {
        return this.extractSourceDigestInternal(source, maxChars);
    }

    /**
     * Isolated async counterpart to {@link ExtractSourceDigest}: for spreadsheets, parses and evaluates
     * via {@link SpreadsheetEngine.ParseWorkbookIsolated} (using server `worker_threads` isolation when
     * registered) so computed formula values appear safely in the digest (`R8-3`).
     */
    public async ExtractSourceDigestIsolated(
        source: ArtifactSynthesisSourceInput,
        maxChars = 6000,
    ): Promise<ArtifactSynthesisSourceDigest> {
        const normType = (source.ArtifactType ?? '').trim().toLowerCase();
        const raw = typeof source.Content === 'string' ? source.Content : '';
        const isBinaryPlaceholder = source.ContentMode === 'File' || (!raw.trim() && Boolean(source.Description));
        let preparsedWorkbook: ReturnType<SpreadsheetEngine['ParseWorkbook']> | undefined;
        if (!isBinaryPlaceholder && (normType.includes('spreadsheet') || normType === 'excel')) {
            try {
                preparsedWorkbook = await SpreadsheetEngine.Instance.ParseWorkbookIsolated(raw, source.Configuration);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(
                    `ArtifactSynthesisEngine.ExtractSourceDigestIsolated failed for artifact '${source.ArtifactID}': ${msg}`,
                );
                throw err;
            }
        }
        return this.extractSourceDigestInternal(source, maxChars, preparsedWorkbook);
    }

    private extractSourceDigestInternal(
        source: ArtifactSynthesisSourceInput,
        maxChars = 6000,
        preparsedWorkbook?: ReturnType<SpreadsheetEngine['ParseWorkbook']>,
    ): ArtifactSynthesisSourceDigest {
        const normType = (source.ArtifactType ?? '').trim().toLowerCase();
        const raw = typeof source.Content === 'string' ? source.Content : '';
        const sections: string[] = [];
        const embeddedCharts: ArtifactSynthesisChartRef[] = [];
        const summaryParts: string[] = [];

        if (source.ContentMode === 'File' || (!raw.trim() && source.Description)) {
            summaryParts.push(
                `Binary/File Artifact (${source.MimeType || source.ArtifactType})${
                    source.Description ? `: ${source.Description}` : ''
                }`,
            );
        } else if (IsMediaArtifactTypeName(source.ArtifactType)) {
            this.digestMedia(source, raw, summaryParts, sections);
        } else if (normType.includes('spreadsheet') || normType === 'excel') {
            this.digestSpreadsheet(source, raw, summaryParts, sections, embeddedCharts, preparsedWorkbook);
        } else if (normType.includes('presentation') || normType.includes('slide')) {
            this.digestPresentation(source, raw, summaryParts, sections);
        } else if (normType.includes('whiteboard')) {
            this.digestWhiteboard(raw, summaryParts, sections);
        } else if (normType.includes('markdown') || normType === 'text' || normType === 'document') {
            this.digestMarkdown(raw, summaryParts, sections);
        } else {
            this.digestGenericStructured(source, raw, summaryParts, sections);
        }

        const combined = summaryParts.join('\n').trim() || source.Description?.trim() || '(Empty artifact)';
        const bounded =
            combined.length > maxChars
                ? `${combined.slice(0, Math.max(0, maxChars - 18))}\n...[truncated]`
                : combined;

        return {
            ArtifactID: source.ArtifactID,
            Name: source.Name,
            ArtifactType: source.ArtifactType,
            VersionNumber: source.VersionNumber,
            SummaryText: bounded,
            Sections: sections.slice(0, 25),
            EmbeddedCharts: embeddedCharts,
            CharCount: bounded.length,
        };
    }

    /**
     * Constructs the user prompt (and optional system-prompt passthrough) for multi-artifact synthesis.
     *
     * The governed system prompt lives in `metadata/prompts/.artifact-synthesis-prompt.json`
     * (`Multi-Artifact Synthesis`) and is rendered/executed server-side via `AIPromptRunner`
     * so `@memberjunction/core-entities` remains isomorphic and browser-safe.
     */
    public BuildSynthesisPrompts(options: BuildSynthesisPromptOptions): SynthesisPromptPair {
        const linkCharts = options.LinkChartsAndRanges !== false;
        const chartCatalog: ArtifactSynthesisChartRef[] = [];
        for (const d of options.Digests) {
            for (const c of d.EmbeddedCharts) {
                chartCatalog.push(c);
            }
        }

        const systemPrompt = (options.SystemPrompt ?? '').trim();

        const sourceBlocks = options.Digests.map((d, index) => {
            const verLabel = d.VersionNumber != null ? ` v${d.VersionNumber}` : '';
            const chartLines =
                linkCharts && d.EmbeddedCharts.length > 0
                    ? `\nAvailable Live Charts:\n${d.EmbeddedCharts.map(
                          (c) =>
                              `  - ChartID="${c.ChartID}" Sheet="${c.WorksheetName}" Range="${c.RangeAddress}" Title="${c.ChartTitle}" (ArtifactID=${c.ArtifactID})`,
                      ).join('\n')}`
                    : '';
            return [
                `### Source ${index + 1}: "${d.Name}" (${d.ArtifactType}${verLabel}) [ArtifactID: ${d.ArtifactID}]`,
                d.SummaryText,
                chartLines,
            ]
                .filter(Boolean)
                .join('\n');
        }).join('\n\n---\n\n');

        const userPrompt = [
            `Target Format: ${SYNTHESIS_TARGET_TYPE_NAME_MAP[options.TargetKind]}`,
            options.TargetKind === 'presentation' ? this.presentationCatalog(linkCharts && chartCatalog.length > 0) : '',
            options.TargetKind === 'image' || options.TargetKind === 'video' || options.TargetKind === 'audio'
                ? this.mediaSynthesisGuidance(options.TargetKind)
                : '',
            options.Title ? `Requested Title: ${options.Title}` : '',
            `Synthesis Goal / Instructions:\n${options.Goal.trim() || 'Synthesize key insights, metrics, and recommendations across the source artifacts.'}`,
            linkCharts && chartCatalog.length > 0
                ? 'Preserve live data links: embed verified source Spreadsheet ChartID/Range references using the ArtifactID values provided in the digests.'
                : '',
            `Source Artifacts (${options.Digests.length}):\n\n${sourceBlocks}`,
        ]
            .filter(Boolean)
            .join('\n\n');

        return { SystemPrompt: systemPrompt, UserPrompt: userPrompt };
    }

    private presentationCatalog(live: boolean): string {
        const layouts = SLIDE_LAYOUT_CATALOG.map(({ Kind, Description }) => {
            const budget = GetSlideDensityBudget(Kind);
            return `- ${Kind} — ${Description} ${JSON.stringify(budget)}`;
        });
        return [
            'Use these 16:9 slide layouts and editorial budgets. Move excess detail to SpeakerNotes.',
            live ? 'Copy ArtifactID, SheetID (Sheet), SheetChartID (ChartID) and SheetRange (Range) from the same live chart.'
                : 'Do not include live chart or range links.',
            ...layouts,
        ].join('\n');
    }

    private mediaSynthesisGuidance(targetKind: 'image' | 'video' | 'audio'): string {
        if (targetKind === 'image') {
            return [
                'Produce a structured Image Production brief JSON (never inline base64 data URIs or raw HTML).',
                'Include objective, audience, subject, stylePreset (photorealistic|editorial|illustration|isometric|product-hero|diagram-visual|custom), aspectRatio (16:9|1:1|4:5|9:16|3:2|21:9), outputFormat (png|webp), optional negativePrompt, and an initialPrompt grounded in verified source facts.',
            ].join('\n');
        }
        if (targetKind === 'video') {
            return [
                'Produce a structured Video Production storyboard JSON (never inline base64 data URIs or raw HTML).',
                'Include brief (oneSentence, audience, purpose, targetDurationSeconds), ordered beats (label, durationSeconds, purpose, onScreenText), and spoken narrationLines tied to each beat.',
            ].join('\n');
        }
        return [
            `Produce a structured Audio Production briefing JSON (never inline base64 data URIs or raw HTML; total duration MUST NOT exceed ${MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS} seconds / 15 minutes).`,
            'Include brief (objective, audience, formatStyle: briefing|executive-summary|podcast|narration|custom), ordered chapters/beats (label, durationSeconds, purpose), and spoken narrationLines tied to each chapter.',
        ].join('\n');
    }

    /**
     * Parses, normalizes, and permission-filters raw model output into a clean, ready-to-save
     * artifact payload (`SlideDeckSpec` JSON, Markdown, or `WorkbookSpec` JSON).
     */
    public NormalizeSynthesizedOutput(
        options: NormalizeSynthesizedOutputOptions,
    ): NormalizedSynthesizedArtifact {
        const warnings: string[] = [];
        const fallbackTitle = (options.FallbackTitle ?? '').trim() || 'Synthesized Artifact';
        const allowedSet = options.AllowedSourceArtifactIds;
        const stripped = this.stripJsonFence(options.RawOutput);
        const targetTypeName = SYNTHESIS_TARGET_TYPE_NAME_MAP[options.TargetKind];

        let parsedObj: JsonRecord | null = null;
        if (stripped.startsWith('{') || stripped.startsWith('[')) {
            try {
                const candidate = JSON.parse(stripped) as SynthesisJsonValue;
                if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
                    parsedObj = candidate as JsonRecord;
                } else if (Array.isArray(candidate) && options.TargetKind === 'presentation') {
                    parsedObj = { slides: candidate as SynthesisJsonValue[] };
                }
            } catch {
                parsedObj = null;
            }
        }

        if (options.TargetKind === 'presentation') {
            return this.normalizePresentationResult(
                parsedObj,
                stripped,
                fallbackTitle,
                { AllowedIds: allowedSet, Warnings: warnings, UsedBlockIds: new Set(), ChartRefs: options.AvailableChartRefs ?? [] },
            );
        }

        if (options.TargetKind === 'spreadsheet') {
            return this.normalizeSpreadsheetResult(
                parsedObj,
                fallbackTitle,
                targetTypeName,
                warnings,
            ).artifact;
        }

        if (options.TargetKind === 'image' || options.TargetKind === 'video' || options.TargetKind === 'audio') {
            return this.normalizeMediaResult(
                options.TargetKind,
                parsedObj,
                stripped,
                fallbackTitle,
                targetTypeName,
                allowedSet,
                warnings,
            );
        }

        return this.normalizeDocumentResult(
            parsedObj,
            stripped,
            fallbackTitle,
            targetTypeName,
            { AllowedIds: allowedSet, Warnings: warnings, UsedBlockIds: new Set(), ChartRefs: options.AvailableChartRefs ?? [] },
        );
    }

    /**
     * Worker-isolated async counterpart to {@link NormalizeSynthesizedOutput} (`R9-2`):
     * builds synthesized spreadsheet workbooks with `recalculate = false` and evaluates
     * via {@link SpreadsheetEngine.EvaluateWorkbookIsolated}.
     */
    public async NormalizeSynthesizedOutputIsolated(
        options: NormalizeSynthesizedOutputOptions,
    ): Promise<NormalizedSynthesizedArtifact> {
        const warnings: string[] = [];
        const fallbackTitle = (options.FallbackTitle ?? '').trim() || 'Synthesized Artifact';
        const allowedSet = options.AllowedSourceArtifactIds;
        const stripped = this.stripJsonFence(options.RawOutput);
        const targetTypeName = SYNTHESIS_TARGET_TYPE_NAME_MAP[options.TargetKind];

        let parsedObj: JsonRecord | null = null;
        if (stripped.startsWith('{') || stripped.startsWith('[')) {
            try {
                const candidate = JSON.parse(stripped) as SynthesisJsonValue;
                if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
                    parsedObj = candidate as JsonRecord;
                } else if (Array.isArray(candidate) && options.TargetKind === 'presentation') {
                    parsedObj = { slides: candidate as SynthesisJsonValue[] };
                }
            } catch {
                parsedObj = null;
            }
        }

        if (options.TargetKind === 'presentation') {
            return this.normalizePresentationResult(
                parsedObj,
                stripped,
                fallbackTitle,
                { AllowedIds: allowedSet, Warnings: warnings, UsedBlockIds: new Set(), ChartRefs: options.AvailableChartRefs ?? [] },
            );
        }

        if (options.TargetKind === 'spreadsheet') {
            const { artifact, workbook } = this.normalizeSpreadsheetResult(
                parsedObj,
                fallbackTitle,
                targetTypeName,
                warnings,
                true,
            );
            if (workbook) {
                await SpreadsheetEngine.Instance.EvaluateWorkbookIsolated(workbook);
                warnings.push(...FinalizeSynthesizedWorkbook(workbook, SpreadsheetEngine.Instance));
                artifact.Content = SpreadsheetEngine.Instance.SerializeWorkbook(workbook);
            }
            return artifact;
        }

        if (options.TargetKind === 'image' || options.TargetKind === 'video' || options.TargetKind === 'audio') {
            return this.normalizeMediaResult(
                options.TargetKind,
                parsedObj,
                stripped,
                fallbackTitle,
                targetTypeName,
                allowedSet,
                warnings,
            );
        }

        return this.normalizeDocumentResult(
            parsedObj,
            stripped,
            fallbackTitle,
            targetTypeName,
            { AllowedIds: allowedSet, Warnings: warnings, UsedBlockIds: new Set(), ChartRefs: options.AvailableChartRefs ?? [] },
        );
    }

    /**
     * Produces a deterministic, clean baseline synthesis directly from digests (used when an AI
     * provider fails structured output or in offline synthesis smoke/unit checks).
     */
    public BuildDeterministicFallbackSynthesis(
        digests: ReadonlyArray<ArtifactSynthesisSourceDigest>,
        targetKind: ArtifactSynthesisTargetKind,
        title: string,
        goal: string,
        linkChartsAndRanges = true,
    ): NormalizedSynthesizedArtifact {
        const cleanTitle = title.trim() || `Synthesized ${SYNTHESIS_TARGET_TYPE_NAME_MAP[targetKind]}`;
        const allCharts = linkChartsAndRanges ? digests.flatMap((d) => d.EmbeddedCharts) : [];

        if (targetKind === 'presentation') {
            const deck = SlideDeckEngine.Instance.CreateDefaultDeck(cleanTitle);
            const slides: SlideSpec[] = [
                {
                    SlideID: 'slide-1',
                    SlideNumber: 1,
                    Layout: 'Title',
                    Title: cleanTitle,
                    Subtitle: 'Executive overview',
                    Regions: [
                        {
                            RegionID: 'subtitle',
                            Label: 'Overview',
                            Kind: 'rich-text',
                            MarkdownContent: `${digests.length} source artifact${digests.length === 1 ? '' : 's'}`,
                        },
                    ],
                    SpeakerNotes: [goal.trim(), ...digests.map((source) => source.Name)].filter(Boolean).join('\n'),
                    Transition: 'fade',
                },
            ];

            let idx = 2;
            const usedIds = new Set<string>();
            for (const d of digests) {
                const chart = linkChartsAndRanges ? d.EmbeddedCharts[0] : undefined;
                if (chart) {
                    const blockSpec: DocumentBlockSpec = {
                        BlockID: this.mintUniqueBlockId('chart-blk', undefined, usedIds),
                        Kind: 'Artifact',
                        Mode: 'Live',
                        EmbedMode: 'Inline',
                        ArtifactID: chart.ArtifactID,
                        ArtifactType: 'Excel Spreadsheet',
                        SheetID: chart.WorksheetName,
                        SheetChartID: chart.ChartID,
                        SheetRange: chart.RangeAddress,
                        Title: chart.ChartTitle,
                    };
                    slides.push({
                        SlideID: `slide-${idx}`,
                        SlideNumber: idx,
                        Layout: 'ChartAndText',
                        Title: `${d.Name} — ${chart.ChartTitle}`,
                        Subtitle: `Live chart linked from ${d.ArtifactType}`,
                        Regions: [
                            {
                                RegionID: 'chart',
                                Label: 'Linked Chart',
                                Kind: 'mj-block',
                                MarkdownContent: DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(blockSpec),
                                BlockSpec: blockSpec,
                            },
                            {
                                RegionID: 'narrative',
                                Label: 'Key Takeaways',
                                Kind: 'rich-text',
                                MarkdownContent: this.toBulletSummary(d.SummaryText),
                            },
                        ],
                        SpeakerNotes: `Live-linked data from ${d.Name} (${chart.WorksheetName}).`,
                        Transition: 'slide',
                    });
                } else {
                    slides.push({
                        SlideID: `slide-${idx}`,
                        SlideNumber: idx,
                        Layout: 'TitleAndBody',
                        Title: d.Name,
                        Subtitle: d.ArtifactType,
                        Regions: [
                            {
                                RegionID: 'body',
                                Label: 'Summary',
                                Kind: 'rich-text',
                                MarkdownContent: this.toBulletSummary(d.SummaryText),
                            },
                        ],
                        SpeakerNotes: `Summary of ${d.Name}.`,
                        Transition: 'slide',
                    });
                }
                idx++;
            }

            const finalDeck: SlideDeckSpec = {
                ...deck,
                Title: cleanTitle,
                Subtitle: slides[0].Subtitle,
                Slides: slides,
                UpdatedAt: new Date().toISOString(),
            };
            return {
                TargetKind: 'presentation',
                ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.presentation,
                Title: cleanTitle,
                Description: `Synthesized from ${digests.length} artifacts`,
                Content: SlideDeckEngine.Instance.SerializeDeckSpec(finalDeck),
                LinkedChartCount: allCharts.length > 0 ? Math.min(allCharts.length, digests.filter((d) => d.EmbeddedCharts.length > 0).length) : 0,
                Warnings: [...AnalyzeDeckComposition(finalDeck).Warnings],
            };
        }

        if (targetKind === 'spreadsheet') {
            const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook(cleanTitle);
            const firstSheet = wb.Worksheets[0];
            SpreadsheetEngine.Instance.RenameWorksheet(wb, firstSheet.SheetID, 'Synthesis Index', false);
            SpreadsheetEngine.Instance.SetCell(wb, firstSheet.SheetID, 'A1', { Value: 'Source Artifact', Formula: null }, false);
            SpreadsheetEngine.Instance.SetCell(wb, firstSheet.SheetID, 'B1', { Value: 'Type', Formula: null }, false);
            SpreadsheetEngine.Instance.SetCell(wb, firstSheet.SheetID, 'C1', { Value: 'Summary Highlights', Formula: null }, false);
            digests.forEach((d, rowOffset) => {
                const row = rowOffset + 2;
                SpreadsheetEngine.Instance.SetCell(wb, firstSheet.SheetID, `A${row}`, { Value: d.Name, Formula: null }, false);
                SpreadsheetEngine.Instance.SetCell(wb, firstSheet.SheetID, `B${row}`, { Value: d.ArtifactType, Formula: null }, false);
                SpreadsheetEngine.Instance.SetCell(
                    wb,
                    firstSheet.SheetID,
                    `C${row}`,
                    { Value: d.SummaryText.replace(/\s+/g, ' ').slice(0, 220), Formula: null },
                    false,
                );
            });
            return {
                TargetKind: 'spreadsheet',
                ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.spreadsheet,
                Title: cleanTitle,
                Description: `Consolidated index across ${digests.length} artifacts`,
                Content: SpreadsheetEngine.Instance.SerializeWorkbook(wb),
                LinkedChartCount: 0,
                Warnings: [],
            };
        }

        if (targetKind === 'image' || targetKind === 'video' || targetKind === 'audio') {
            return this.buildDeterministicMediaFallback(digests, targetKind, cleanTitle, goal);
        }

        const lines: string[] = [
            `# ${cleanTitle}`,
            '',
            goal.trim() ? `> ${goal.trim()}` : `> Synthesized across ${digests.length} Library artifacts.`,
            '',
        ];
        let linkedCount = 0;
        const usedDocIds = new Set<string>();
        for (const d of digests) {
            lines.push(`## ${d.Name} (${d.ArtifactType})`);
            lines.push('');
            lines.push(this.toBulletSummary(d.SummaryText));
            lines.push('');
            if (linkChartsAndRanges && d.EmbeddedCharts.length > 0) {
                const chart = d.EmbeddedCharts[0];
                const spec: DocumentBlockSpec = {
                    BlockID: this.mintUniqueBlockId('chart-blk', undefined, usedDocIds),
                    Kind: 'Artifact',
                    Mode: 'Live',
                    EmbedMode: 'Inline',
                    ArtifactID: chart.ArtifactID,
                    ArtifactType: 'Excel Spreadsheet',
                    SheetID: chart.WorksheetName,
                    SheetChartID: chart.ChartID,
                    SheetRange: chart.RangeAddress,
                    Title: chart.ChartTitle,
                };
                lines.push(DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(spec));
                lines.push('');
                linkedCount++;
            }
        }
        return {
            TargetKind: 'document',
            ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.document,
            Title: cleanTitle,
            Description: `Synthesized report combining ${digests.length} artifacts`,
            Content: lines.join('\n').trim(),
            LinkedChartCount: linkedCount,
            Warnings: [],
        };
    }

    // -------------------------------------------------------------------------
    // Source Digesters
    // -------------------------------------------------------------------------

    private digestMedia(
        source: ArtifactSynthesisSourceInput,
        raw: string,
        summaryParts: string[],
        sections: string[],
    ): void {
        try {
            const parsed = JSON.parse(raw) as Partial<MediaProjectSpec>;
            if (!parsed || typeof parsed !== 'object' || !parsed.MediaKind) {
                this.digestGenericStructured(source, raw, summaryParts, sections);
                return;
            }
            const title = typeof parsed.Title === 'string' && parsed.Title.trim() ? parsed.Title.trim() : source.Name;
            if (parsed.MediaKind === 'image' && parsed.Image) {
                const brief = parsed.Image.CreativeBrief;
                summaryParts.push(
                    `Image Production "${title}" (${brief?.AspectRatio ?? '16:9'} ${brief?.StylePreset ?? 'editorial'}):`,
                );
                if (brief?.Objective) summaryParts.push(`- Objective: ${brief.Objective}`);
                if (brief?.Audience) summaryParts.push(`- Audience: ${brief.Audience}`);
                if (brief?.Subject) summaryParts.push(`- Subject: ${brief.Subject}`);
                const activeIterations = Object.values(parsed.Image.IterationsById ?? {}).filter((i) => !i.DeletedAt);
                const activeVariants = Object.values(parsed.Image.VariantsById ?? {}).filter((v) => !v.DeletedAt);
                if (activeIterations.length > 0) {
                    sections.push('Creative Brief', 'Image Iterations');
                    for (const iter of activeIterations.slice(0, 6)) {
                        summaryParts.push(`- Iteration ${iter.IterationID} (${iter.EditMode}): ${iter.Prompt.slice(0, 200)}`);
                    }
                }
                if (activeVariants.length > 0) {
                    const selected = activeVariants.filter((v) => v.IsSelected).map((v) => v.Label || v.VariantID);
                    summaryParts.push(
                        `- Variants: ${activeVariants.length} total${selected.length > 0 ? ` (selected: ${selected.join(', ')})` : ''}`,
                    );
                }
                return;
            }
            if (parsed.MediaKind === 'video' && parsed.Video) {
                const brief = parsed.Video.Brief;
                summaryParts.push(`Video Production "${title}": ${brief?.OneSentence ?? ''}`.trim());
                const beats = SortByOrderKey(
                    Object.values(parsed.Video.BeatsById ?? {}).filter((b) => b && !b.DeletedAt),
                    (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
                );
                const beatRank = new Map<string, number>(beats.map((b, idx) => [b.BeatID, idx]));
                for (const beat of beats.slice(0, 20)) {
                    sections.push(beat.Label);
                    const durSec = Math.round((beat.DurationTicks / MEDIA_TICKS_PER_SECOND) * 10) / 10;
                    const textSnippet = (beat.OnScreenText ?? []).join(' / ').slice(0, 160);
                    summaryParts.push(
                        `- Beat "${beat.Label}" (${durSec}s)${beat.Purpose ? `: ${beat.Purpose}` : ''}${textSnippet ? ` [${textSnippet}]` : ''}`,
                    );
                }
                const activeLineMetas = Object.values(parsed.Video.LineMetaById ?? {})
                    .filter((m) => m && !m.DeletedAt)
                    .sort((a, b) => {
                        const rA = beatRank.get(a.BeatID) ?? Number.MAX_SAFE_INTEGER;
                        const rB = beatRank.get(b.BeatID) ?? Number.MAX_SAFE_INTEGER;
                        if (rA !== rB) return rA - rB;
                        const oCmp = CompareOrderKeys(a.OrderKey, b.OrderKey);
                        return oCmp !== 0 ? oCmp : CompareOrderKeys(a.LineID, b.LineID);
                    });
                const lines = activeLineMetas
                    .map((m) => [m.LineID, parsed.Video!.NarrationLinesById?.[m.LineID] ?? ''] as const)
                    .filter(([, text]) => String(text).trim().length > 0)
                    .slice(0, 15);
                if (lines.length > 0) {
                    summaryParts.push('Narration:');
                    for (const [, text] of lines) {
                        summaryParts.push(`  "${String(text).trim().slice(0, 220)}"`);
                    }
                }
                return;
            }
            if (parsed.MediaKind === 'audio' && parsed.Audio) {
                const brief = parsed.Audio.Brief;
                summaryParts.push(
                    `Audio Production "${title}" (${brief?.FormatStyle ?? 'briefing'}): ${brief?.Objective ?? ''}`.trim(),
                );
                const beats = SortByOrderKey(
                    Object.values(parsed.Audio.BeatsById ?? {}).filter((b) => b && !b.DeletedAt),
                    (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
                );
                const beatRank = new Map<string, number>(beats.map((b, idx) => [b.BeatID, idx]));
                for (const beat of beats.slice(0, 20)) {
                    sections.push(beat.Label);
                    const durSec = Math.round((beat.DurationTicks / MEDIA_TICKS_PER_SECOND) * 10) / 10;
                    summaryParts.push(`- Chapter "${beat.Label}" (${durSec}s)${beat.Purpose ? `: ${beat.Purpose}` : ''}`);
                }
                const activeLineMetas = Object.values(parsed.Audio.LineMetaById ?? {})
                    .filter((m) => m && !m.DeletedAt)
                    .sort((a, b) => {
                        const rA = beatRank.get(a.BeatID) ?? Number.MAX_SAFE_INTEGER;
                        const rB = beatRank.get(b.BeatID) ?? Number.MAX_SAFE_INTEGER;
                        if (rA !== rB) return rA - rB;
                        const oCmp = CompareOrderKeys(a.OrderKey, b.OrderKey);
                        return oCmp !== 0 ? oCmp : CompareOrderKeys(a.LineID, b.LineID);
                    });
                const lines = activeLineMetas
                    .map((m) => [m.LineID, parsed.Audio!.NarrationLinesById?.[m.LineID] ?? ''] as const)
                    .filter(([, text]) => String(text).trim().length > 0)
                    .slice(0, 20);
                if (lines.length > 0) {
                    summaryParts.push('Transcript:');
                    for (const [, text] of lines) {
                        summaryParts.push(`  "${String(text).trim().slice(0, 240)}"`);
                    }
                }
                return;
            }
            this.digestGenericStructured(source, raw, summaryParts, sections);
        } catch {
            this.digestGenericStructured(source, raw, summaryParts, sections);
        }
    }

    private digestSpreadsheet(
        source: ArtifactSynthesisSourceInput,
        raw: string,
        summaryParts: string[],
        sections: string[],
        embeddedCharts: ArtifactSynthesisChartRef[],
        preparsedWorkbook?: ReturnType<SpreadsheetEngine['ParseWorkbook']>,
    ): void {
        try {
            const wb =
                preparsedWorkbook ??
                SpreadsheetEngine.Instance.ParseWorkbook(raw, source.Configuration, { SkipEvaluate: true });
            const maxSheets = 12;
            for (const sheet of wb.Worksheets.slice(0, maxSheets)) {
                sections.push(sheet.Name);
                const cellEntries = Object.entries(sheet.Cells ?? {});
                const previewRows: string[] = [];
                const rowsMap = new Map<number, Array<{ col: number; val: string }>>();
                const summaryOrFormulaRows = new Set<number>();

                for (const [addr, cell] of cellEntries) {
                    const m = /^([A-Za-z]+)(\d+)$/.exec(addr);
                    if (!m) continue;
                    const rowNum = Number(m[2]);
                    const colNum = this.colLettersToNumber(m[1]);
                    const rawVal = cell.ComputedValue !== undefined ? cell.ComputedValue : cell.RawValue;
                    const strVal = rawVal != null ? String(rawVal).trim() : '';
                    if (!strVal) continue;
                    const rowArr = rowsMap.get(rowNum) ?? [];
                    rowArr.push({ col: colNum, val: strVal.slice(0, 60) });
                    rowsMap.set(rowNum, rowArr);
                    if (
                        (typeof cell.Formula === 'string' && cell.Formula.trim().length > 0) ||
                        /\b(?:total|subtotal|grand|summary|net|balance)\b/i.test(strVal)
                    ) {
                        summaryOrFormulaRows.add(rowNum);
                    }
                }

                const sortedRows = Array.from(rowsMap.keys()).sort((a, b) => a - b);
                const headRows = sortedRows.slice(0, 12);
                const tailRows = sortedRows.slice(-8);
                const lastHeadRow = headRows.length > 0 ? headRows[headRows.length - 1] : 0;
                const selectedSet = new Set<number>(headRows);
                for (const r of sortedRows) {
                    if (summaryOrFormulaRows.has(r) && r > lastHeadRow) {
                        selectedSet.add(r);
                    }
                }
                for (const r of tailRows) {
                    selectedSet.add(r);
                }
                const selectedRows = Array.from(selectedSet).sort((a, b) => a - b);
                let prevSelectedRow = 0;
                for (const r of selectedRows) {
                    if (prevSelectedRow > 0 && r > prevSelectedRow + 1 && prevSelectedRow <= lastHeadRow) {
                        previewRows.push('... (summary & trailing rows) ...');
                    }
                    const cells = rowsMap.get(r)!.sort((a, b) => a.col - b.col);
                    previewRows.push(`Row ${r}: ${cells.map((c) => c.val).join(' | ')}`);
                    prevSelectedRow = r;
                }

                summaryParts.push(
                    `Worksheet "${sheet.Name}" (${cellEntries.length} non-empty cells):` +
                        (previewRows.length > 0 ? `\n${previewRows.join('\n')}` : ' (no sample rows)'),
                );

                for (const chart of sheet.Charts ?? []) {
                    if (!chart.ChartID || !sheet.Name || !chart.SourceRange) continue;
                    embeddedCharts.push({
                        ArtifactID: source.ArtifactID,
                        ArtifactName: source.Name,
                        VersionNumber: source.VersionNumber,
                        WorksheetName: sheet.Name,
                        ChartID: chart.ChartID,
                        ChartTitle: chart.Title || `${sheet.Name} Chart`,
                        RangeAddress: chart.SourceRange,
                    });
                }
            }
            if (wb.Worksheets.length > maxSheets) {
                const omitted = wb.Worksheets.slice(maxSheets).map((w) => w.Name).join(', ');
                summaryParts.push(`Additional worksheets (${wb.Worksheets.length - maxSheets}): ${omitted}`);
            }
        } catch {
            this.digestGenericStructured(source, raw, summaryParts, sections);
        }
    }

    private digestPresentation(
        source: ArtifactSynthesisSourceInput,
        raw: string,
        summaryParts: string[],
        sections: string[],
    ): void {
        try {
            const deck = SlideDeckEngine.Instance.ParseDeckSpec(raw, source.Name, source.ArtifactID);
            summaryParts.push(`Presentation "${deck.Title}" (${deck.Slides.length} slides):`);
            for (const slide of deck.Slides.slice(0, 20)) {
                sections.push(slide.Title);
                const regionSnippets = slide.Regions.map((r) => {
                    if (r.Kind === 'big-number' && (r.BigNumberValue || r.BigNumberLabel)) {
                        return `${r.BigNumberLabel ?? 'KPI'}: ${r.BigNumberValue ?? ''} ${r.BigNumberDelta ?? ''}`.trim();
                    }
                    if (r.Kind === 'mj-block') {
                        return `[Live Block: ${r.BlockSpec?.Title || r.BlockSpec?.Kind || r.Label}]`;
                    }
                    return r.MarkdownContent.replace(/\s+/g, ' ').trim().slice(0, 240);
                }).filter(Boolean);
                summaryParts.push(
                    `- Slide ${slide.SlideNumber} (${slide.Layout}): ${slide.Title}` +
                        (regionSnippets.length > 0 ? ` — ${regionSnippets.join(' / ')}` : ''),
                );
            }
        } catch {
            this.digestGenericStructured(source, raw, summaryParts, sections);
        }
    }

    private digestWhiteboard(raw: string, summaryParts: string[], sections: string[]): void {
        try {
            const parsed = JSON.parse(raw) as SynthesisJsonValue;
            const texts: string[] = [];
            if (parsed && typeof parsed === 'object') {
                const obj = parsed as JsonRecord;
                const pages = Array.isArray(obj['pages']) ? (obj['pages'] as SynthesisJsonValue[]) : [];
                for (const p of pages) {
                    if (!p || typeof p !== 'object') continue;
                    const pageObj = p as JsonRecord;
                    const name = typeof pageObj['name'] === 'string' ? pageObj['name'] : 'Page';
                    sections.push(name);
                    const items = Array.isArray(pageObj['items']) ? (pageObj['items'] as SynthesisJsonValue[]) : [];
                    for (const item of items) {
                        if (!item || typeof item !== 'object') continue;
                        const it = item as JsonRecord;
                        for (const key of ['Label', 'Text', 'Sub']) {
                            const val = it[key];
                            if (typeof val === 'string' && val.trim()) {
                                texts.push(val.trim());
                            }
                        }
                    }
                }
                const legacyElements = Array.isArray(obj['Elements'])
                    ? (obj['Elements'] as SynthesisJsonValue[])
                    : Array.isArray(obj['elements'])
                      ? (obj['elements'] as SynthesisJsonValue[])
                      : [];
                for (const el of legacyElements) {
                    if (!el || typeof el !== 'object') continue;
                    const rec = el as JsonRecord;
                    for (const key of ['Text', 'text', 'Label', 'label']) {
                        const val = rec[key];
                        if (typeof val === 'string' && val.trim()) {
                            texts.push(val.trim());
                        }
                    }
                }
            }
            summaryParts.push(
                texts.length > 0
                    ? `Whiteboard elements:\n- ${texts.slice(0, 40).join('\n- ')}`
                    : 'Whiteboard diagram (graphical ink/shapes with no text labels).',
            );
        } catch {
            summaryParts.push('Whiteboard artifact');
        }
    }

    private digestMarkdown(raw: string, summaryParts: string[], sections: string[]): void {
        const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(raw);
        for (const seg of segments) {
            if (seg.Type === 'mj-block' && seg.BlockSpec) {
                summaryParts.push(
                    `[Embedded Block (${seg.BlockSpec.Kind}): ${seg.BlockSpec.Title || seg.BlockSpec.EntityName || seg.BlockSpec.QueryName || seg.BlockSpec.BlockID}]`,
                );
                continue;
            }
            const lines = seg.RawText.split('\n');
            for (const line of lines) {
                const trimmedLine = line.trim();
                if (trimmedLine.startsWith('#')) {
                    let hashes = 0;
                    while (hashes < trimmedLine.length && hashes < 4 && trimmedLine[hashes] === '#') {
                        hashes++;
                    }
                    if (
                        hashes >= 1 &&
                        hashes <= 3 &&
                        hashes < trimmedLine.length &&
                        /\s/.test(trimmedLine[hashes])
                    ) {
                        const headingText = trimmedLine.slice(hashes + 1).trim();
                        if (headingText) {
                            sections.push(headingText);
                        }
                    }
                }
            }
            const cleaned = seg.RawText.trim();
            if (cleaned) {
                summaryParts.push(cleaned);
            }
        }
    }

    private digestGenericStructured(
        source: ArtifactSynthesisSourceInput,
        raw: string,
        summaryParts: string[],
        sections: string[],
    ): void {
        const trimmed = raw.trim();
        if (!trimmed) {
            if (source.Description) {
                summaryParts.push(source.Description);
            }
            return;
        }
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed) as SynthesisJsonValue;
                if (Array.isArray(parsed)) {
                    const keys =
                        parsed[0] && typeof parsed[0] === 'object'
                            ? Object.keys(parsed[0] as JsonRecord).slice(0, 12)
                            : [];
                    if (keys.length > 0) sections.push(...keys);
                    summaryParts.push(
                        `Structured dataset (${parsed.length} rows, columns: ${keys.join(', ') || 'values'}). Sample rows:\n${JSON.stringify(parsed.slice(0, 8), null, 2)}`,
                    );
                    return;
                }
            } catch {
                // fall back to trimmed plain text
            }
        }
        summaryParts.push(trimmed);
    }

    // -------------------------------------------------------------------------
    // Prompt & Output Helpers
    // -------------------------------------------------------------------------

    private normalizePresentationResult(
        parsedObj: JsonRecord | null,
        strippedRaw: string,
        fallbackTitle: string,
        scope: SynthesisBlockScope,
    ): NormalizedSynthesizedArtifact {
        const title = this.readStringField(parsedObj, 'title', 'Title') || fallbackTitle;
        const description = this.readStringField(parsedObj, 'description', 'Description') || 'AI-synthesized presentation';
        const rawSlides = this.readArrayField(parsedObj, 'slides', 'Slides');
        let deck: SlideDeckSpec;
        let linked = 0;
        if (!parsedObj && strippedRaw && !strippedRaw.startsWith('{') && !strippedRaw.startsWith('[')) {
            const clean = this.stripUnauthorizedMarkdownArtifactBlocks(strippedRaw, scope);
            deck = SlideDeckEngine.Instance.ConvertMarkdownToSlideDeck(clean.Markdown.trim() || `# ${title}`, title);
            linked = clean.VerifiedChartCount;
        } else {
            const slides: SlideSpec[] = [];
            for (const raw of rawSlides) {
                if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                    scope.Warnings.push('Skipped a malformed slide. Provide a slide object with a title and layout.');
                    continue;
                }
                const result = this.normalizeSlide(raw as JsonRecord, slides.length + 1, scope);
                slides.push(result.Slide);
                linked += result.Linked;
            }
            if (!slides.length) {
                scope.Warnings.push('No usable slides supplied. Initialized a neutral title slide.');
                slides.push(this.normalizeSlide({ Layout: 'Title', Title: title }, 1, scope).Slide);
            }
            deck = { ...SlideDeckEngine.Instance.CreateDefaultDeck(title), Subtitle: slides[0].Subtitle, Slides: slides };
        }
        return {
            TargetKind: 'presentation', ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.presentation,
            Title: title, Description: description, Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck),
            LinkedChartCount: linked, Warnings: [...scope.Warnings, ...AnalyzeDeckComposition(deck).Warnings],
        };
    }

    private normalizeSlide(raw: JsonRecord, number: number, scope: SynthesisBlockScope): { Slide: SlideSpec; Linked: number } {
        const requested = this.readStringField(raw, 'Layout');
        const layout = IsSlideLayoutKind(requested) ? requested : 'TitleAndBody';
        if (raw.Layout != null && !IsSlideLayoutKind(requested)) {
            scope.Warnings.push(`Slide ${number} has unknown layout "${String(raw.Layout)}". Using TitleAndBody.`);
        }
        const regions: SlideRegionSpec[] = [];
        const ids = new Set<string>();
        let linked = 0;
        for (const item of this.readArrayField(raw, 'Regions')) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const result = this.normalizeSlideRegion(item as JsonRecord, regions.length + 1, scope);
            if (!result) continue;
            const region = result.Region;
            const base = region.RegionID;
            let suffix = 1;
            while (ids.has(region.RegionID.toLowerCase())) region.RegionID = `${base}-${++suffix}`;
            ids.add(region.RegionID.toLowerCase());
            regions.push(region);
            linked += result.Linked;
        }
        return {
            Linked: linked,
            Slide: {
                SlideID: `slide-${number}`, SlideNumber: number, Layout: layout,
                Title: layout === 'Blank' && raw.Title === '' ? '' : this.readStringField(raw, 'Title') || `Slide ${number}`,
                Subtitle: this.readStringField(raw, 'Subtitle') || undefined,
                Visual: NormalizeSlideVisual(raw.Visual as SlideSpec['Visual']),
                Regions: regions.length ? regions : SlideDeckEngine.Instance.BuildRegionsForLayout(layout, 'synthesis'),
                SpeakerNotes: this.readRawStringField(raw, 'SpeakerNotes'), Transition: 'none',
            },
        };
    }

    private normalizeSlideRegion(
        raw: JsonRecord, number: number, scope: SynthesisBlockScope,
    ): { Region: SlideRegionSpec; Linked: number } | null {
        const requested = this.readStringField(raw, 'Kind') as SlideRegionKind;
        const kind = VALID_REGION_KINDS.has(requested) ? requested : 'rich-text';
        let block: DocumentBlockSpec | undefined;
        let linked = 0;
        let markdown = this.readRawStringField(raw, 'MarkdownContent');
        const structured = kind === 'mj-block' && raw.BlockSpec && typeof raw.BlockSpec === 'object'
            ? raw.BlockSpec as DocumentBlockSpec : undefined;
        if (structured) {
            block = this.sanitizeArtifactBlockSpec(structured, scope) ?? undefined;
            if (block?.SheetChartID) linked++;
        }
        if (markdown) {
            const sanitized = this.stripUnauthorizedMarkdownArtifactBlocks(markdown, scope, structured?.BlockID, block);
            markdown = sanitized.Markdown;
            linked += sanitized.VerifiedChartCount;
        } else if (block) {
            markdown = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block);
        }
        if (kind === 'mj-block' && !block && !markdown.trim()) return null;
        const tone = raw.CalloutTone;
        return {
            Linked: linked,
            Region: {
                RegionID: this.readStringField(raw, 'RegionID') || `region-${number}`,
                Label: this.readStringField(raw, 'Label') || `Section ${number}`,
                Kind: kind === 'mj-block' && !block && !linked ? 'rich-text' : kind,
                MarkdownContent: markdown, BlockSpec: block,
                BigNumberValue: this.readStringField(raw, 'BigNumberValue') || undefined,
                BigNumberLabel: this.readStringField(raw, 'BigNumberLabel') || undefined,
                BigNumberDelta: this.readStringField(raw, 'BigNumberDelta') || undefined,
                QuoteAttribution: this.readStringField(raw, 'QuoteAttribution') || undefined,
                ImageUrl: SlideDeckEngine.Instance.SanitizeImageUrl(this.readStringField(raw, 'ImageUrl')),
                ImageAlt: this.readStringField(raw, 'ImageAlt') || undefined,
                RevealStep: typeof raw.RevealStep === 'number' && Number.isSafeInteger(raw.RevealStep) && raw.RevealStep >= 0 ? raw.RevealStep : undefined,
                CalloutTone: tone === 'NOTE' || tone === 'WARNING' || tone === 'CAUTION' || tone === 'TIP' || tone === 'IMPORTANT' ? tone : undefined,
                Visual: NormalizeSlideRegionVisual(raw.Visual as SlideRegionSpec['Visual']),
            },
        };
    }

    private normalizeSpreadsheetResult(
        parsedObj: JsonRecord | null,
        fallbackTitle: string,
        targetTypeName: string,
        warnings: string[],
        skipEvaluate = false,
    ): { artifact: NormalizedSynthesizedArtifact; workbook?: ReturnType<SpreadsheetEngine['CreateEmptyWorkbook']> } {
        const title = this.readStringField(parsedObj, 'title', 'Title') || fallbackTitle;
        const description =
            this.readStringField(parsedObj, 'description', 'Description') || 'AI-synthesized spreadsheet';

        const wb = BuildSynthesizedWorkbook(SpreadsheetEngine.Instance, title, parsedObj ?? {}, warnings);
        if (!skipEvaluate) {
            SpreadsheetEngine.Instance.EvaluateWorkbook(wb);
            warnings.push(...FinalizeSynthesizedWorkbook(wb, SpreadsheetEngine.Instance));
        }

        return {
            workbook: wb,
            artifact: {
                TargetKind: 'spreadsheet',
                ArtifactTypeName: targetTypeName,
                Title: title,
                Description: description,
                Content: skipEvaluate ? '' : SpreadsheetEngine.Instance.SerializeWorkbook(wb),
                LinkedChartCount: 0,
                Warnings: warnings,
            },
        };
    }

    private normalizeDocumentResult(
        parsedObj: JsonRecord | null,
        strippedRaw: string,
        fallbackTitle: string,
        targetTypeName: string,
        scope: SynthesisBlockScope,
    ): NormalizedSynthesizedArtifact {
        const warnings = scope.Warnings;
        const title = this.readStringField(parsedObj, 'title', 'Title') || fallbackTitle;
        const description =
            this.readStringField(parsedObj, 'description', 'Description') || 'AI-synthesized document';

        let rawMarkdown = this.readRawStringField(parsedObj, 'markdown', 'Markdown', 'content', 'Content');
        if (!rawMarkdown) {
            if (!parsedObj && strippedRaw) {
                warnings.push('Expected JSON document output. Treated the response as Markdown.');
                rawMarkdown = strippedRaw;
            } else {
                rawMarkdown = `# ${title}\n\n`;
            }
        }

        const sanitized = this.stripUnauthorizedMarkdownArtifactBlocks(rawMarkdown, scope);
        let finalMarkdown = sanitized.Markdown.trim();
        const { EndLine, Body } = ParseDocumentFrontmatter(finalMarkdown);
        let hasTitle = false;
        ParseDocumentBlocks(Body, level => { if (level === 1) hasTitle = true; });
        if (!hasTitle) {
            const frontmatter = EndLine ? finalMarkdown.split(/\r?\n/).slice(0, EndLine).join('\n') + '\n' : '';
            finalMarkdown = `${frontmatter}# ${title}\n\n${Body.trimStart()}`;
        }

        return {
            TargetKind: 'document',
            ArtifactTypeName: targetTypeName,
            Title: title,
            Description: description,
            Content: finalMarkdown,
            LinkedChartCount: sanitized.VerifiedChartCount,
            Warnings: warnings,
        };
    }

    private mintUniqueBlockId(prefix: string, candidate?: string, usedBlockIds?: Set<string>): string {
        const trimmed = (candidate ?? '').trim();
        if (trimmed && (!usedBlockIds || !usedBlockIds.has(trimmed))) {
            usedBlockIds?.add(trimmed);
            return trimmed;
        }
        let generated = `${prefix}-${Date.now()}-${++this._blockSequence}`;
        while (usedBlockIds?.has(generated)) {
            generated = `${prefix}-${Date.now()}-${++this._blockSequence}`;
        }
        usedBlockIds?.add(generated);
        return generated;
    }

    private sanitizeArtifactBlockSpec(raw: DocumentBlockSpec, scope: SynthesisBlockScope): DocumentBlockSpec | null {
        if (raw.Kind !== 'Artifact') {
            scope.Warnings.push(
                `Removed disallowed synthesized block of kind "${String(raw.Kind ?? 'unspecified')}": only Kind="Artifact" embeds referencing verified source artifacts are allowed.`,
            );
            return null;
        }
        const targetId = typeof raw.ArtifactID === 'string' ? raw.ArtifactID.trim() : '';
        if (ValidateSlideBlockSource(raw) || !scope.AllowedIds.some((id) => UUIDsEqual(id, targetId))) {
            scope.Warnings.push(`Removed unverified Artifact reference "${targetId || 'unspecified'}".`);
            return null;
        }
        const candidateId = typeof raw.BlockID === 'string' ? raw.BlockID : undefined;
        const blockId = this.mintUniqueBlockId('synth-blk', candidateId, scope.UsedBlockIds);
        if (raw.SheetID != null || raw.SheetRange != null || raw.SheetChartID != null) {
            const chart = FindVerifiedSlideChart(raw, scope.ChartRefs);
            if (!chart) {
                scope.Warnings.push(`Removed an unverified chart or range for "${targetId}". Use one complete worksheet, chart and range from the chart catalog.`);
                return null;
            }
            // Rebuild the live link from the authorized catalog. Never honor a model-supplied
            // version override, frozen payload or an alternative source in the same block.
            return {
                BlockID: blockId, Kind: 'Artifact', Mode: 'Live', EmbedMode: 'Inline',
                ArtifactID: chart.ArtifactID, ArtifactType: 'Excel Spreadsheet', Title: chart.ChartTitle,
                SheetID: chart.WorksheetName, SheetChartID: chart.ChartID, SheetRange: chart.RangeAddress,
            };
        }
        const cleaned: DocumentBlockSpec = { ...raw, ArtifactID: targetId, BlockID: blockId, Mode: 'Live' };
        delete cleaned.FrozenSnapshot;
        return cleaned;
    }

    private normalizeBacktickMjBlockFences(
        markdown: string,
        scope: SynthesisBlockScope,
    ): string {
        const warnings = scope.Warnings;
        const lines = (markdown ?? '').replace(/\r\n/g, '\n').split('\n');
        const out: string[] = [];
        let i = 0;
        while (i < lines.length) {
            const openMatch = /^\s*(`{3,}|~{3,})\s*mj-block\b/i.exec(lines[i]);
            if (!openMatch) {
                out.push(lines[i]);
                i++;
                continue;
            }
            const fenceChar = openMatch[1][0];
            const fenceLen = openMatch[1].length;
            const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
            let closeIdx = -1;
            for (let j = i + 1; j < lines.length; j++) {
                if (closeRe.test(lines[j])) {
                    closeIdx = j;
                    break;
                }
            }
            if (closeIdx < 0) {
                // Unterminated backtick mj-block fence — strip from output
                warnings.push('Removed malformed backtick mj-block fence from synthesized markdown.');
                break;
            }
            const innerJson = lines.slice(i + 1, closeIdx).join('\n').trim();
            try {
                const candidate = JSON.parse(innerJson) as DocumentBlockSpec;
                const verified = this.sanitizeArtifactBlockSpec(candidate, scope);
                if (verified) {
                    out.push(DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(verified));
                }
            } catch {
                warnings.push('Removed invalid JSON inside backtick mj-block fence from synthesized markdown.');
            }
            i = closeIdx + 1;
        }
        return out.join('\n');
    }

    private stripUnauthorizedMarkdownArtifactBlocks(
        markdown: string,
        scope: SynthesisBlockScope,
        originalBlockId?: string,
        replacement?: DocumentBlockSpec,
    ): { Markdown: string; VerifiedChartCount: number } {
        const normalizedMarkdown = this.normalizeBacktickMjBlockFences(markdown, scope);
        const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(normalizedMarkdown);
        let verifiedCount = 0;
        const rebuilt: string[] = [];
        for (const seg of segments) {
            if (seg.Type !== 'mj-block' || !seg.BlockSpec) {
                rebuilt.push(seg.RawText);
                continue;
            }
            if (typeof originalBlockId === 'string' && seg.BlockSpec.BlockID === originalBlockId) {
                // The structured block has already been checked. Replace only its matching occurrence.
                originalBlockId = undefined;
                if (replacement) rebuilt.push(DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(replacement));
                continue;
            }
            const verified = this.sanitizeArtifactBlockSpec(seg.BlockSpec, scope);
            if (!verified) {
                continue;
            }
            if (verified.SheetChartID) {
                verifiedCount++;
            }
            rebuilt.push(DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(verified));
        }
        return { Markdown: rebuilt.join('\n'), VerifiedChartCount: verifiedCount };
    }

    private normalizeMediaResult(
        targetKind: 'image' | 'video' | 'audio',
        parsedObj: JsonRecord | null,
        strippedRaw: string,
        fallbackTitle: string,
        targetTypeName: string,
        allowedSourceIds: ReadonlyArray<string>,
        warnings: string[],
    ): NormalizedSynthesizedArtifact {
        const title = this.readStringField(parsedObj, 'title', 'Title') || fallbackTitle;
        const description =
            this.readStringField(parsedObj, 'description', 'Description') ||
            `AI-synthesized ${targetTypeName.toLowerCase()}`;
        const projectId = `media-${targetKind}-${Date.now()}`;

        // If the model already returned a canonical MediaProjectSpec with matching MediaKind, sanitize and validate it.
        if (
            parsedObj &&
            parsedObj['SpecVersion'] === '1.0' &&
            parsedObj['MediaKind'] === targetKind
        ) {
            const candidateSpec = structuredClone(parsedObj) as unknown as MediaProjectSpec;
            this.sanitizeMediaSourcesById(candidateSpec, allowedSourceIds, warnings);
            const validation = ValidateMediaProjectSpec(candidateSpec);
            if (validation.Valid) {
                return {
                    TargetKind: targetKind,
                    ArtifactTypeName: targetTypeName,
                    Title: candidateSpec.Title || title,
                    Description: description,
                    Content: JSON.stringify(candidateSpec, null, 2),
                    LinkedChartCount: 0,
                    Warnings: warnings,
                };
            }
            for (const err of validation.Errors) {
                warnings.push(`Rebuilt synthesized ${targetTypeName} spec after validation issue (${err.Code} at ${err.Path}): ${err.Message}`);
            }
        }

        const spec = this.buildMediaSpecFromSynthesisObject(
            targetKind,
            projectId,
            title,
            parsedObj,
            strippedRaw,
            allowedSourceIds,
            warnings,
        );

        const validation = ValidateMediaProjectSpec(spec);
        if (!validation.Valid) {
            for (const err of validation.Errors) {
                warnings.push(`Media validation warning (${err.Code} at ${err.Path}): ${err.Message}`);
            }
        }

        return {
            TargetKind: targetKind,
            ArtifactTypeName: targetTypeName,
            Title: title,
            Description: description,
            Content: JSON.stringify(spec, null, 2),
            LinkedChartCount: 0,
            Warnings: warnings,
        };
    }

    private buildMediaSpecFromSynthesisObject(
        targetKind: 'image' | 'video' | 'audio',
        projectId: string,
        title: string,
        parsedObj: JsonRecord | null,
        strippedRaw: string,
        allowedSourceIds: ReadonlyArray<string>,
        warnings: string[],
    ): MediaProjectSpec {
        const briefObj = this.readObjectField(parsedObj, 'brief', 'Brief', 'creativeBrief', 'CreativeBrief');
        const verifiedSources = this.extractVerifiedMediaSources(parsedObj, allowedSourceIds, warnings);
        const fallbackSummary = !parsedObj && strippedRaw ? strippedRaw.slice(0, 600) : '';

        if (targetKind === 'image') {
            const rawPreset = this.readStringField(briefObj, 'stylePreset', 'StylePreset') ||
                this.readStringField(parsedObj, 'stylePreset', 'StylePreset');
            const stylePreset: ImageStylePreset = VALID_IMAGE_STYLE_PRESETS.has(rawPreset as ImageStylePreset)
                ? (rawPreset as ImageStylePreset)
                : 'editorial';
            const rawAspect = this.readStringField(briefObj, 'aspectRatio', 'AspectRatio') ||
                this.readStringField(parsedObj, 'aspectRatio', 'AspectRatio');
            const aspectRatio: ImageAspectRatio = VALID_IMAGE_ASPECT_RATIOS.has(rawAspect as ImageAspectRatio)
                ? (rawAspect as ImageAspectRatio)
                : '16:9';
            const rawFormat = this.readStringField(briefObj, 'outputFormat', 'OutputFormat') ||
                this.readStringField(parsedObj, 'outputFormat', 'OutputFormat');
            const outputFormat: ImageOutputFormat = VALID_IMAGE_OUTPUT_FORMATS.has(rawFormat as ImageOutputFormat)
                ? (rawFormat as ImageOutputFormat)
                : 'png';

            const brief: ImageCreativeBrief = {
                Objective:
                    this.readStringField(briefObj, 'objective', 'Objective') ||
                    this.readStringField(parsedObj, 'objective', 'Objective') ||
                    `Create an executive visual for ${title}`,
                Audience:
                    this.readStringField(briefObj, 'audience', 'Audience') ||
                    this.readStringField(parsedObj, 'audience', 'Audience') ||
                    'Executive stakeholders',
                Subject:
                    this.readStringField(briefObj, 'subject', 'Subject') ||
                    this.readStringField(parsedObj, 'subject', 'Subject') ||
                    fallbackSummary ||
                    title,
                StylePreset: stylePreset,
                AspectRatio: aspectRatio,
                OutputFormat: outputFormat,
                ...(this.readStringField(briefObj, 'negativePrompt', 'NegativePrompt') ||
                this.readStringField(parsedObj, 'negativePrompt', 'NegativePrompt')
                    ? {
                          NegativePrompt:
                              this.readStringField(briefObj, 'negativePrompt', 'NegativePrompt') ||
                              this.readStringField(parsedObj, 'negativePrompt', 'NegativePrompt'),
                      }
                    : {}),
            };
            const imageSpec: ImageMediaProjectSpec = CreateImageMediaProjectSpec(projectId, title, brief);
            imageSpec.SourcesById = verifiedSources;

            const initialPrompt =
                this.readStringField(parsedObj, 'initialPrompt', 'InitialPrompt', 'prompt', 'Prompt') ||
                `${brief.Subject} — ${brief.Objective}`;
            imageSpec.Image.IterationsById['iter-1'] = {
                IterationID: 'iter-1',
                OrderKey: GenerateOrderKeyBetween(null, null),
                Prompt: initialPrompt,
                EditMode: 'generate',
                CreatedAt: imageSpec.CreatedAt ?? new Date().toISOString(),
            };
            return imageSpec;
        }

        const rawBeats = this.readArrayField(parsedObj, 'beats', 'Beats', 'chapters', 'Chapters');
        const rawLines = this.readArrayField(parsedObj, 'narrationLines', 'NarrationLines', 'script', 'Script');
        const beatsById: Record<string, MediaBeatSpec> = {};
        const narrationLinesById: Record<string, string> = {};
        const lineMetaById: Record<string, MediaNarrationLineMeta> = {};

        let prevBeatKey: string | null = null;
        let prevLineKey: string | null = null;
        let totalDurationTicks = 0;
        const maxTotalTicks =
            targetKind === 'audio' ? MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS * MEDIA_TICKS_PER_SECOND : Number.MAX_SAFE_INTEGER;

        const beatIdList: string[] = [];
        for (let i = 0; i < rawBeats.length; i++) {
            const rawBeat = rawBeats[i];
            if (!rawBeat || typeof rawBeat !== 'object' || Array.isArray(rawBeat)) continue;
            const rec = rawBeat as JsonRecord;
            const beatId = this.readStringField(rec, 'beatId', 'BeatID', 'key', 'Key') || `beat-${beatIdList.length + 1}`;
            const label = this.readStringField(rec, 'label', 'Label', 'title', 'Title') || `Section ${beatIdList.length + 1}`;
            const rawSec =
                typeof rec['durationSeconds'] === 'number'
                    ? rec['durationSeconds']
                    : typeof rec['DurationSeconds'] === 'number'
                      ? rec['DurationSeconds']
                      : DEFAULT_SYNTHESIZED_BEAT_DURATION_SECONDS;
            const safeSec = Math.max(MIN_SYNTHESIZED_BEAT_DURATION_SECONDS, Math.round(rawSec));
            let durationTicks = safeSec * MEDIA_TICKS_PER_SECOND;
            if (targetKind === 'audio' && totalDurationTicks + durationTicks > maxTotalTicks) {
                const remaining = maxTotalTicks - totalDurationTicks;
                if (remaining < MEDIA_TICKS_PER_SECOND) {
                    warnings.push(
                        `Omitted chapter "${label}" to stay within the ${MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS}s Audio Production ceiling.`,
                    );
                    continue;
                }
                durationTicks = remaining;
                warnings.push(
                    `Clamped chapter "${label}" duration to stay within the ${MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS}s Audio Production ceiling.`,
                );
            }
            const orderKey = GenerateOrderKeyBetween(prevBeatKey, null);
            prevBeatKey = orderKey;
            const onScreenRaw = this.readArrayField(rec, 'onScreenText', 'OnScreenText')
                .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
                .map((x) => x.trim());
            const beat: MediaBeatSpec = {
                BeatID: beatId,
                OrderKey: orderKey,
                Label: label,
                DurationTicks: durationTicks,
                ...(this.readStringField(rec, 'purpose', 'Purpose')
                    ? { Purpose: this.readStringField(rec, 'purpose', 'Purpose') }
                    : {}),
                ...(onScreenRaw.length > 0 ? { OnScreenText: onScreenRaw } : {}),
            };
            beatsById[beatId] = beat;
            beatIdList.push(beatId);
            totalDurationTicks += durationTicks;

            const inlineNarration = this.readStringField(rec, 'narration', 'Narration', 'script', 'Script');
            if (inlineNarration) {
                const lineId = `line-${Object.keys(lineMetaById).length + 1}`;
                const lineKey = GenerateOrderKeyBetween(prevLineKey, null);
                prevLineKey = lineKey;
                narrationLinesById[lineId] = inlineNarration;
                lineMetaById[lineId] = { LineID: lineId, OrderKey: lineKey, BeatID: beatId };
            }
        }

        if (beatIdList.length === 0) {
            const defaultBeatId = 'beat-1';
            const orderKey = GenerateOrderKeyBetween(null, null);
            beatsById[defaultBeatId] = {
                BeatID: defaultBeatId,
                OrderKey: orderKey,
                Label: 'Opening Overview',
                DurationTicks: DEFAULT_SYNTHESIZED_BEAT_DURATION_SECONDS * MEDIA_TICKS_PER_SECOND,
                Purpose: title,
            };
            beatIdList.push(defaultBeatId);
            totalDurationTicks = DEFAULT_SYNTHESIZED_BEAT_DURATION_SECONDS * MEDIA_TICKS_PER_SECOND;
        }

        for (let i = 0; i < rawLines.length; i++) {
            const rawLine = rawLines[i];
            if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) continue;
            const rec = rawLine as JsonRecord;
            const text = this.readStringField(rec, 'text', 'Text');
            if (!text) continue;
            const requestedBeatId = this.readStringField(rec, 'beatId', 'BeatID', 'beatKey', 'BeatKey');
            const beatId = requestedBeatId && beatsById[requestedBeatId] ? requestedBeatId : beatIdList[0];
            const lineId = this.readStringField(rec, 'lineId', 'LineID') || `line-${Object.keys(lineMetaById).length + 1}`;
            const lineKey = GenerateOrderKeyBetween(prevLineKey, null);
            prevLineKey = lineKey;
            narrationLinesById[lineId] = text;
            lineMetaById[lineId] = { LineID: lineId, OrderKey: lineKey, BeatID: beatId };
        }

        if (targetKind === 'video') {
            const brief: VideoProductionBrief = {
                OneSentence:
                    this.readStringField(briefObj, 'oneSentence', 'OneSentence', 'objective', 'Objective') ||
                    fallbackSummary ||
                    `Synthesized video production for ${title}`,
                Audience:
                    this.readStringField(briefObj, 'audience', 'Audience') || 'Executive stakeholders',
                Purpose:
                    this.readStringField(briefObj, 'purpose', 'Purpose') || 'Communicate key insights clearly',
                TargetDurationTicks: totalDurationTicks,
                Formats: ['16:9'],
            };
            const videoSpec: VideoMediaProjectSpec = CreateVideoMediaProjectSpec(projectId, title, brief);
            videoSpec.SourcesById = verifiedSources;
            videoSpec.Video.BeatsById = beatsById;
            videoSpec.Video.NarrationLinesById = narrationLinesById;
            videoSpec.Video.LineMetaById = lineMetaById;
            return videoSpec;
        }

        const rawStyle = this.readStringField(briefObj, 'formatStyle', 'FormatStyle');
        const formatStyle: AudioProductionBrief['FormatStyle'] =
            rawStyle === 'briefing' ||
            rawStyle === 'executive-summary' ||
            rawStyle === 'podcast' ||
            rawStyle === 'narration' ||
            rawStyle === 'custom'
                ? rawStyle
                : 'briefing';
        const audioBrief: AudioProductionBrief = {
            Title: title,
            Objective:
                this.readStringField(briefObj, 'objective', 'Objective') ||
                fallbackSummary ||
                `Synthesized audio briefing for ${title}`,
            Audience: this.readStringField(briefObj, 'audience', 'Audience') || 'Executive stakeholders',
            FormatStyle: formatStyle,
        };
        const audioSpec: AudioMediaProjectSpec = CreateAudioMediaProjectSpec(projectId, title, audioBrief);
        audioSpec.SourcesById = verifiedSources;
        audioSpec.Audio.BeatsById = beatsById;
        audioSpec.Audio.NarrationLinesById = narrationLinesById;
        audioSpec.Audio.LineMetaById = lineMetaById;
        return audioSpec;
    }

    private extractVerifiedMediaSources(
        parsedObj: JsonRecord | null,
        allowedSourceIds: ReadonlyArray<string>,
        warnings: string[],
    ): Record<string, MediaSourceRef> {
        const out: Record<string, MediaSourceRef> = {};
        const allowedSet = new UUIDSet(allowedSourceIds);
        const requestedIds = this.readArrayField(parsedObj, 'sourceArtifactIds', 'SourceArtifactIds')
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim());
        // M3: Always attach every source artifact supplied to the model so model omission cannot
        // drop source provenance or restricted-data inheritance.
        const attachedSeen = new UUIDSet();
        const idsToAttach: string[] = [];
        for (const id of [...requestedIds, ...allowedSourceIds]) {
            if (!allowedSet.Has(id)) {
                warnings.push(`Removed unverified media source artifact reference "${id}".`);
                continue;
            }
            if (!attachedSeen.Has(id)) {
                attachedSeen.Add(id);
                idsToAttach.push(id);
            }
        }
        let prevKey: string | null = null;
        for (const id of idsToAttach) {
            if (!allowedSet.Has(id)) {
                warnings.push(`Removed unverified media source artifact reference "${id}".`);
                continue;
            }
            const orderKey = GenerateOrderKeyBetween(prevKey, null);
            prevKey = orderKey;
            out[id] = {
                SourceID: id,
                OrderKey: orderKey,
                Kind: 'artifact',
                Label: `Source Artifact ${id.slice(0, 8)}`,
            };
        }
        return out;
    }

    private sanitizeMediaSourcesById(
        spec: MediaProjectSpec,
        allowedSourceIds: ReadonlyArray<string>,
        warnings: string[],
    ): void {
        if (!spec.SourcesById || typeof spec.SourcesById !== 'object') {
            spec.SourcesById = {};
            return;
        }
        const allowedSet = new UUIDSet(allowedSourceIds);
        for (const [key, ref] of Object.entries(spec.SourcesById)) {
            if (!ref || ref.Kind !== 'artifact') continue;
            const refId = ref.SourceID || key;
            if (!allowedSet.Has(refId)) {
                delete spec.SourcesById[key];
                warnings.push(`Removed unverified media source artifact reference "${refId}".`);
            }
        }
    }

    private buildDeterministicMediaFallback(
        digests: ReadonlyArray<ArtifactSynthesisSourceDigest>,
        targetKind: 'image' | 'video' | 'audio',
        cleanTitle: string,
        goal: string,
    ): NormalizedSynthesizedArtifact {
        const projectId = `media-${targetKind}-${Date.now()}`;
        const sourcesById: Record<string, MediaSourceRef> = {};
        let prevSourceKey: string | null = null;
        for (const d of digests) {
            const orderKey = GenerateOrderKeyBetween(prevSourceKey, null);
            prevSourceKey = orderKey;
            sourcesById[d.ArtifactID] = {
                SourceID: d.ArtifactID,
                OrderKey: orderKey,
                Kind: 'artifact',
                Label: d.Name,
            };
        }

        if (targetKind === 'image') {
            const highlights = digests
                .map((d) => `${d.Name}: ${d.SummaryText.replace(/\s+/g, ' ').slice(0, 120)}`)
                .join(' | ');
            const spec = CreateImageMediaProjectSpec(projectId, cleanTitle, {
                Objective: goal.trim() || `Visual synthesis across ${digests.length} source artifact(s)`,
                Audience: 'Executive stakeholders',
                Subject: highlights || cleanTitle,
                StylePreset: 'editorial',
                AspectRatio: '16:9',
                OutputFormat: 'png',
            });
            spec.SourcesById = sourcesById;
            spec.Image.IterationsById['iter-1'] = {
                IterationID: 'iter-1',
                OrderKey: GenerateOrderKeyBetween(null, null),
                Prompt: `${cleanTitle}: ${goal.trim() || highlights || 'Editorial executive visual'}`,
                EditMode: 'generate',
                CreatedAt: spec.CreatedAt ?? new Date().toISOString(),
            };
            return {
                TargetKind: 'image',
                ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.image,
                Title: cleanTitle,
                Description: `Synthesized Image Production from ${digests.length} artifact(s)`,
                Content: JSON.stringify(spec, null, 2),
                LinkedChartCount: 0,
                Warnings: [],
            };
        }

        const beatsById: Record<string, MediaBeatSpec> = {};
        const narrationLinesById: Record<string, string> = {};
        const lineMetaById: Record<string, MediaNarrationLineMeta> = {};
        let prevBeatKey: string | null = null;
        let prevLineKey: string | null = null;
        let totalTicks = 0;
        const maxTicks =
            targetKind === 'audio'
                ? MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS * MEDIA_TICKS_PER_SECOND
                : Number.MAX_SAFE_INTEGER;

        const items = digests.length > 0 ? digests : [{ ArtifactID: 'overview', Name: cleanTitle, ArtifactType: 'Summary', SummaryText: goal.trim() || cleanTitle, Sections: [], EmbeddedCharts: [], CharCount: 0 }];
        for (let i = 0; i < items.length; i++) {
            const d = items[i];
            const durationTicks = DEFAULT_SYNTHESIZED_BEAT_DURATION_SECONDS * MEDIA_TICKS_PER_SECOND;
            if (targetKind === 'audio' && totalTicks + durationTicks > maxTicks) {
                break;
            }
            const beatId = `beat-${i + 1}`;
            const beatKey = GenerateOrderKeyBetween(prevBeatKey, null);
            prevBeatKey = beatKey;
            const summaryLine = d.SummaryText.replace(/\s+/g, ' ').trim().slice(0, 260) || d.Name;
            beatsById[beatId] = {
                BeatID: beatId,
                OrderKey: beatKey,
                Label: d.Name,
                DurationTicks: durationTicks,
                Purpose: `Synthesize highlights from ${d.Name}`,
                OnScreenText: [d.Name],
            };
            const lineId = `line-${i + 1}`;
            const lineKey = GenerateOrderKeyBetween(prevLineKey, null);
            prevLineKey = lineKey;
            narrationLinesById[lineId] = `${d.Name}. ${summaryLine}`;
            lineMetaById[lineId] = {
                LineID: lineId,
                OrderKey: lineKey,
                BeatID: beatId,
            };
            totalTicks += durationTicks;
        }

        if (targetKind === 'video') {
            const spec = CreateVideoMediaProjectSpec(projectId, cleanTitle, {
                OneSentence: goal.trim() || `Executive video summary across ${digests.length} source artifact(s)`,
                Audience: 'Executive stakeholders',
                Purpose: goal.trim() || 'Present synthesized highlights clearly',
                TargetDurationTicks: totalTicks,
                Formats: ['16:9'],
            });
            spec.SourcesById = sourcesById;
            spec.Video.BeatsById = beatsById;
            spec.Video.NarrationLinesById = narrationLinesById;
            spec.Video.LineMetaById = lineMetaById;
            return {
                TargetKind: 'video',
                ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.video,
                Title: cleanTitle,
                Description: `Synthesized Video Production from ${digests.length} artifact(s)`,
                Content: JSON.stringify(spec, null, 2),
                LinkedChartCount: 0,
                Warnings: [],
            };
        }

        const spec = CreateAudioMediaProjectSpec(projectId, cleanTitle, {
            Title: cleanTitle,
            Objective: goal.trim() || `Audio briefing synthesizing ${digests.length} source artifact(s)`,
            Audience: 'Executive stakeholders',
            FormatStyle: 'briefing',
        });
        spec.SourcesById = sourcesById;
        spec.Audio.BeatsById = beatsById;
        spec.Audio.NarrationLinesById = narrationLinesById;
        spec.Audio.LineMetaById = lineMetaById;
        return {
            TargetKind: 'audio',
            ArtifactTypeName: SYNTHESIS_TARGET_TYPE_NAME_MAP.audio,
            Title: cleanTitle,
            Description: `Synthesized Audio Production from ${digests.length} artifact(s)`,
            Content: JSON.stringify(spec, null, 2),
            LinkedChartCount: 0,
            Warnings: [],
        };
    }

    private readObjectField(obj: JsonRecord | null, ...keys: string[]): JsonRecord | null {
        if (!obj) return null;
        for (const key of keys) {
            const val = obj[key];
            if (val && typeof val === 'object' && !Array.isArray(val)) {
                return val as JsonRecord;
            }
        }
        return null;
    }

    private readStringField(
        obj: JsonRecord | null,
        ...args: string[]
    ): string {
        if (!obj) return '';
        for (const key of args) {
            const val = obj[key];
            if (typeof val === 'string' && val.trim().length > 0) {
                return val.trim();
            }
        }
        return '';
    }

    private readRawStringField(obj: JsonRecord | null, ...keys: string[]): string {
        if (!obj) return '';
        for (const key of keys) {
            const val = obj[key];
            if (typeof val === 'string' && val.length > 0) {
                return val;
            }
        }
        return '';
    }

    private readArrayField(obj: JsonRecord | null, ...keys: string[]): SynthesisJsonValue[] {
        if (!obj) return [];
        for (const key of keys) {
            const val = obj[key];
            if (Array.isArray(val)) return val as SynthesisJsonValue[];
        }
        return [];
    }

    private stripJsonFence(raw: string): string {
        const trimmed = (raw ?? '').trim();
        if (!trimmed.startsWith('```') || !trimmed.endsWith('```')) {
            return trimmed;
        }
        const firstNewline = trimmed.indexOf('\n');
        const lastNewline = trimmed.lastIndexOf('\n');
        if (firstNewline === -1 || lastNewline <= firstNewline) {
            return trimmed;
        }
        const header = trimmed.slice(3, firstNewline).trim().toLowerCase();
        const footer = trimmed.slice(lastNewline + 1).trim();
        if ((header === '' || header === 'json' || header === 'markdown' || header === 'md') && footer === '```') {
            return trimmed.slice(firstNewline + 1, lastNewline).trim();
        }
        return trimmed;
    }

    private toBulletSummary(summaryText: string): string {
        const lines = summaryText
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 0 && !l.startsWith('...'))
            .slice(0, 6);
        if (lines.length === 0) return '- Source highlights pending review.';
        return lines.map((l) => (l.startsWith('- ') || l.startsWith('* ') ? l : `- ${l}`)).join('\n');
    }

    private colLettersToNumber(letters: string): number {
        let num = 0;
        const upper = letters.toUpperCase();
        for (let i = 0; i < upper.length; i++) {
            num = num * 26 + (upper.charCodeAt(i) - 64);
        }
        return num;
    }
}
