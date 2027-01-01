import { ReadEmbeddingInstanceOptions, type EmbeddingInstanceOptions } from '../common/embed-policy.js';
import { StripTransientMediaUrlsFromExport } from '../media/prepared-media-playback.js';
import { ExpandSlidesForOverflowSafeOutput } from './slide-overflow.js';
import { IsUniqueSlideBlock, ResolveSlideBlockOptions, GetSlideRegionBlocks, IndexSlideBlockOccurrences, IsSlideResultDenied, MapSlideRegionBlocks, SlideBlockOccurrenceKey, SlideBlockResult } from './slide-block-occurrences.js';
import { SelectReadableInk } from './slide-visual-tokens.js';
import { BuildPrintableSlideDeckHtml } from '../export/slide-deck-export.util.js';
import { BuildSlideRenderPlan, BuildSlideSceneStyles, RenderSlideSceneHtml } from './slide-scene-renderer.js';
import { GetSlideMarkdownBreaks, ParseSlideMarkdown, type SlideMarkdownNode, type SlideMarkdownRun } from './slide-markdown.js';
import { GenerateSlideUuid } from '../common/slide-id.js';
import type { SlideSurfaceRole, SlideMotif } from './slide-visual-tokens.js';
import { UuidsEqual } from '../common/uuid.js';
import {
    BuildBrandLegalFooterText,
    DeriveThemeFromBrandKit as DeriveBrandKitThemeCore,
    IsDarkColorValue,
    MAX_BRAND_IMAGE_URL_CHARS,
    ReadBrandConfiguration,
    SanitizeBrandColorToken,
    SanitizeBrandCssValue,
    SanitizeBrandFontStack,
    SanitizeBrandImageUrl,
    SanitizeRasterDataUri,
    SelectBrandKitLogoAsset,
    type BrandCanonConceptRefSpec,
    type BrandKitThemeInput,
} from '../brand/brand-kit-theme.js';
import {
    BuildBlockIdentityBinding,
    BuildFrozenSnapshotCacheKey,
    HasValidBlockIdentity,
    IsProtectedDiagramArtifactBlock,
    ComputeFrozenSnapshotHash,
    DocumentBlockExecutionResult,
    DocumentBlockSpec,
    FrozenBlockSnapshot,
    type FrozenSnapshotViewerProjection,
    ParseDocumentBlocks,
    ReplaceDocumentBlock,
    SerializeDocumentBlock,
    ValidateFrozenBlockSnapshot,
    VerifyProtectedDiagramFrozenBlock
} from '../docs/document-blocks.js';
import {
    NormalizeProtectedDiagramLeafType,
    ProjectDiagramForFreeze,
    ValidateProjectedFrozenDiagramScene,
} from '../diagram/project-for-freeze.js';
import { AugmentPptxBytesWithVerifiedDiagramVectorsL0 } from '../diagram/pptx-vector-embed.js';
import {
    ExportDeckToPptxBytesInternal,
    HasValidPngDataUriInternal,
    ImportDeckFromPptxBytesInternal,
    SlideDeckPptxExportOptions
} from './slide-deck-pptx-engine.js';
import {
    GetDefaultSlideDeckHostAdapter,
    ProjectSlideFrozenSnapshotForViewer,
    type SlideDeckHostAdapter,
    type SlideDeckHostProvider,
    type SlideDeckHostUser
} from './slide-deck-host-adapter.js';
import { GetDefaultPptxPatchAdapter, type PptxPatchOptions } from '../office/pptx-patch-adapter.js';
import type { OfficeAnchoredCommentItem, OfficeFidelityReport } from '../office/office-round-trip-types.js';
export type { SlideDeckPptxExportOptions } from './slide-deck-pptx-engine.js';

/**
 * Canonical slide layout types supported by MJ Slides (`plans/docs-slides-sheets.md § 5.1`).
 *
 * Slide layouts are intentionally structured (not a free-form canvas). When a slide needs a
 * free-form diagram or sketch, a slide region embeds a Whiteboard `Artifact` block (`§ 3.4.1`).
 */
export type SlideLayoutKind =
    | 'Title'
    | 'SectionHeader'
    | 'TitleAndBody'
    | 'TwoColumn'
    | 'Comparison'
    | 'LiveDataSlide'
    | 'ChartAndText'
    | 'Quote'
    | 'BigNumber'
    | 'FullBleedImage'
    | 'Blank'
    | 'KpiStrip'
    | 'Timeline'
    | 'BentoGrid'
    | 'Quadrant'
    | 'MetricComparison';

/** Visual transition style when advancing to a slide in Present mode. */
export type SlideTransitionKind = 'none' | 'fade' | 'slide' | 'zoom';

/** Background surface styling mode for a slide deck theme. */
export type SlideBackgroundStyle = 'solid' | 'gradient' | 'mesh' | 'accent-strip';

/** Card surface elevation treatment for slide regions. */
export type SlideCardElevation = 'flat' | 'soft' | 'glass';

/**
 * Content kind hosted inside a single structured {@link SlideRegionSpec}.
 */
export type SlideRegionKind =
    | 'rich-text'
    | 'mj-block'
    | 'callout'
    | 'table'
    | 'image'
    | 'big-number'
    | 'quote';

export interface SlideBeautifyOptions {
    ActorUserID?: string | null;
    OwnerUserID?: string | null;
    IsEditor?: boolean;
    BypassLock?: boolean;
    EnableMotion?: boolean;
}
export type SlideCreationPurpose = 'starter-demo' | 'authoring' | 'synthesis' | 'repair';
export interface SlideVisualSpec {
    AxisLabels?: { Vertical?: string; Horizontal?: string };
    Surface?: SlideSurfaceRole;
    Motif?: SlideMotif;
    SectionOrdinal?: string;
    ImageFocalPoint?: { X: number; Y: number };
    FitPolicy?: 'auto' | 'fixed';
}
export interface SlideRegionVisualSpec {
    Role?: string;
    Emphasis?: 'normal' | 'primary' | 'secondary';
    Alignment?: 'start' | 'center' | 'end';
    NumericColumns?: string[];
}
export interface SlideBrandLogoVariants {
    ForLightSurface?: string;
    ForDarkSurface?: string;
}

export function IsSlideLayoutKind(value: string): value is SlideLayoutKind {
    return SLIDE_LAYOUT_CATALOG.some(layout => layout.Kind === value);
}

function choice<T extends string>(value: T | undefined, values: readonly T[]): T | undefined {
    return value && values.includes(value) ? value : undefined;
}
export function NormalizeSlideVisual(raw?: SlideVisualSpec): SlideVisualSpec | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const point = raw.ImageFocalPoint;
    const unit = (v: number) => Math.max(0, Math.min(1, v));
    return {
        AxisLabels: raw.AxisLabels && typeof raw.AxisLabels === 'object' && !Array.isArray(raw.AxisLabels) ? {
            Vertical: sanitizeOptionalString(raw.AxisLabels.Vertical),
            Horizontal: sanitizeOptionalString(raw.AxisLabels.Horizontal)
        } : undefined,
        Surface: choice(raw.Surface, ['light', 'dark', 'brand-hero', 'tinted']),
        Motif: choice(raw.Motif, ['accent-rail', 'top-ribbon', 'corner-glow', 'editorial-rule', 'minimal']),
        SectionOrdinal: sanitizeOptionalString(raw.SectionOrdinal),
        ImageFocalPoint: point && Number.isFinite(point.X) && Number.isFinite(point.Y)
            ? { X: unit(point.X), Y: unit(point.Y) } : undefined,
        FitPolicy: choice(raw.FitPolicy, ['auto', 'fixed'])
    };
}
export function NormalizeSlideRegionVisual(raw?: SlideRegionVisualSpec): SlideRegionVisualSpec | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    return {
        Role: sanitizeOptionalString(raw.Role),
        Emphasis: choice(raw.Emphasis, ['normal', 'primary', 'secondary']),
        Alignment: choice(raw.Alignment, ['start', 'center', 'end']),
        NumericColumns: Array.isArray(raw.NumericColumns) ? filterNonEmptyStrings(raw.NumericColumns) : undefined
    };
}

/**
 * Theme specification for a {@link SlideDeckSpec} (`§ 5.1`).
 * Inherits semantic `--mj-*` tokens by default and can be re-derived from an organization's
 * brand color seeds (`Accept #4`).
 */
export interface SlideDeckThemeSpec {
    LogoVariants?: SlideBrandLogoVariants;
    /** Identifier of the active theme preset or `'brand-custom'`. */
    ThemeID: string;
    /** Human-readable theme name. */
    Name: string;
    /** Primary brand accent color (CSS color or `--mj-*` token). */
    PrimaryColor: string;
    /** Secondary highlight color. */
    AccentColor: string;
    /** Slide stage background color. */
    BackgroundColor: string;
    /** Elevated card/region surface color. */
    SurfaceColor: string;
    /** Primary heading and body text color. */
    TextColor: string;
    /** Secondary/muted text color. */
    MutedTextColor: string;
    /** Font family for slide titles and section headers. */
    HeadingFont: string;
    /** Font family for body copy, tables, and speaker notes. */
    BodyFont: string;
    /** Optional organization brand kit ID or seed label from which tokens were derived. */
    BrandSeedSource?: string;
    /** Optional secondary stop color for gradient/mesh stage backdrops. */
    SecondaryGradientColor?: string;
    /** Background treatment for slide stages (default `'accent-strip'`). */
    BackgroundStyle?: SlideBackgroundStyle;
    /** Corner radius (in CSS px, 0–32) for structured cards and panels. */
    CardRadiusPx?: number;
    /** Visual elevation treatment for content cards (`'flat' | 'soft' | 'glass'`). */
    CardElevation?: SlideCardElevation;
    /** Optional `MJ: Brand Kits` ID bound to this slide theme. */
    BrandKitID?: string;
    /** Optional pinned `MJ: Brand Kit Versions` ID bound to this slide theme. */
    BrandKitVersionID?: string;
    /** Optional human-readable brand or brand kit name associated with this theme. */
    BrandName?: string;
    /** Optional `MJ: Brand Kit Assets` ID of the primary brand logo asset. */
    LogoAssetID?: string;
    /** Optional inline raster `data:image/...;base64,...` URI for offline HTML and PPTX brand logo rendering. */
    LogoDataUri?: string;
}

/**
 * Organization brand seed input used to derive or re-theme a {@link SlideDeckThemeSpec} (`Accept #4`).
 */
export interface OrganizationBrandThemeSeeds {
    OrganizationName?: string;
    PrimaryColor: string;
    AccentColor?: string;
    BackgroundColor?: string;
    SurfaceColor?: string;
    TextColor?: string;
    HeadingFont?: string;
    BodyFont?: string;
    BrandSeedSource?: string;
}

/**
 * Master slide chrome shared across all slides in a {@link SlideDeckSpec}.
 */
export interface SlideMasterSpec {
    /** Top-left or top-right running header label. */
    HeaderText?: string;
    /** Bottom running footer text (e.g., confidentiality notice or event name). */
    FooterText?: string;
    /** Whether slide numbers (`1 / N`) are rendered in the slide footer. */
    ShowSlideNumbers: boolean;
    /** Whether the presentation date is shown in the master footer. */
    ShowDate: boolean;
    /** Organization or presenter name displayed in the master bar. */
    OrganizationName?: string;
    /** Optional brand logo URL or inline raster data URI. */
    LogoUrl?: string;
    /** Optional `MJ: Brand Kits` ID governing master slide chrome. */
    BrandKitID?: string;
    /** Optional pinned `MJ: Brand Kit Versions` ID governing master slide chrome. */
    BrandKitVersionID?: string;
    /** Optional legal or compliance footer text derived from `Brand.Configuration`. */
    LegalFooterText?: string;
}

/**
 * Options controlling how a resolved `MJ: Brand Kits` snapshot is mapped onto a
 * {@link SlideDeckThemeSpec} and {@link SlideMasterSpec}.
 */
export interface SlideDeckBrandKitBindingOptions {
    /**
     * Explicit stage color mode (`'light' | 'dark' | 'auto'`). Defaults to `'auto'`
     * (inferred from the Brand Kit palette background when present, otherwise `'light'`).
     */
    ColorMode?: 'light' | 'dark' | 'auto';
    /** Optional inline raster `data:image/...;base64,...` URI for the brand logo (used in offline HTML & PPTX). */
    LogoDataUri?: string;
    /** Optional explicit logo URL override (takes precedence over AssetSnapshot public URL when valid). */
    LogoUrlOverride?: string;
    /** Optional explicit `MJ: Brand Kit Assets` ID to select from `resolved.AssetSnapshot`. */
    LogoAssetID?: string;
    /**
     * When `true` (default), populates `Master.LegalFooterText` (and `Master.FooterText` if blank)
     * from `resolved.Brand?.Configuration` (`LegalName`, `DefaultPostalAddress`).
     */
    IncludeLegalFooter?: boolean;
    /** Optional stage background styling override (`'solid' | 'gradient' | 'mesh' | 'accent-strip'`). */
    BackgroundStyle?: SlideBackgroundStyle;
    /** Optional card surface elevation override (`'flat' | 'soft' | 'glass'`). */
    CardElevation?: SlideCardElevation;
    /** Optional explicit display name for the derived theme. */
    ThemeNameOverride?: string;
}

/**
 * Copywriting and editorial governance guidance extracted from a resolved Brand Kit
 * (`EditorialVoice`, `NeverInvent`, and `CanonConceptRefs`) for slide authors and AI agents.
 */
export interface SlideDeckBrandEditorialGuidance {
    BrandName: string;
    BrandKitID: string;
    BrandKitVersionID?: string;
    ToneTraits: string[];
    VoiceDescription?: string;
    KeyMessagingPillars: string[];
    TargetAudience?: string;
    ReadingLevel?: string;
    BannedPhrases: string[];
    PreferredTerms: Record<string, string>;
    NeverInvent: string[];
    CanonConceptRefs: BrandCanonConceptRefSpec[];
}

/**
 * Options controlling self-contained offline HTML presentation export via
 * {@link SlideDeckEngine.BuildStandaloneHtmlDeck}.
 */
export interface StandaloneHtmlDeckOptions extends FrozenBlockExportVerificationOptions {
    /** When `true`, includes slides with `Hidden: true`; defaults to `false`. */
    IncludeHiddenSlides?: boolean;
    /** When `true` (default), includes the toggleable presenter speaker notes drawer. */
    IncludeSpeakerNotes?: boolean;
    /**
     * When `true` (default), enforces strict offline self-containment: external `http://`/`https://`
     * and relative image URLs are omitted unless replaced by a safe base64 `data:image/...` entry
     * in `EmbedAssetsAsDataUri`, guaranteeing zero network requests when opened offline.
     */
    StrictOffline?: boolean;
    /**
     * Optional map of asset URLs (`ImageUrl`, `Master.LogoUrl`) -> safe raster `data:image/...;base64,...`
     * URIs to inline into the standalone HTML presentation for offline rendering.
     */
    EmbedAssetsAsDataUri?: ReadonlyMap<string, string> | Record<string, string>;
    /**
     * Optional map of `${SlideID}:${RegionID}:${BlockID}` -> safe raster `data:image/...;base64,...`
     * URI for pre-rasterized charts, diagrams, or whiteboards embedded inside `mj-block` regions.
     */
    RasterizedBlockDataUris?: ReadonlyMap<string, string> | Record<string, string>;

    /** Optional set of exact host-bound canonical snapshot keys (`BuildFrozenSnapshotCacheKey`). */
    VerifiedSnapshotKeys?: ReadonlySet<string>;
    /** Optional host artifact ID used to validate `VerifiedSnapshotKeys` and `Binding.ArtifactID`. */
    HostArtifactID?: string | null;
    /** Viewer user context for fail-closed field-level security projection on entity-backed frozen snapshots. */
    ContextUser?: SlideDeckHostUser | null;
    /** Optional metadata provider used for viewer-scoped FLS projection. */
    Provider?: SlideDeckHostProvider | null;
    /** Optional host adapter override for viewer-scoped FLS projection. */
    HostAdapter?: SlideDeckHostAdapter | null;
    /** Optional set of occurrence keys already FLS-projected from live viewer-scoped results during export. */
    PreProjectedBlockIds?: ReadonlySet<string>;
    /** Optional explicit date string shown in the master footer when `Master.ShowDate` is true. */
    PresentationDateLabel?: string;
}

/**
 * Result returned by {@link SlideDeckEngine.BuildStandaloneHtmlDeck}.
 */
export interface StandaloneHtmlDeckResult {
    /** Complete, self-contained HTML5 presentation document ready for offline presenting. */
    Html: string;
    /** Number of slides rendered in the exported presentation. */
    SlideCount: number;
    /** Count of inline base64 `data:image/...` assets embedded (brand logo counted once + embedded region/block images). */
    EmbeddedImageCount: number;
    /** `true` when the deck's theme or master carries a bound `BrandKitID`. */
    BrandKitApplied: boolean;
}

/**
 * Structured content region within a {@link SlideSpec}.
 *
 * Each region can hold rich Markdown (lists, tables, headings, callouts), a KPI big number,
 * a quote, an image, or a live/frozen MJ Block (`EntityView`, `SavedQuery`, `DashboardPart`,
 * `InteractiveComponent`, or inline OLE `Artifact` / `Whiteboard` per `§ 3.4.1`).
 */
export interface SlideRegionSpec extends EmbeddingInstanceOptions {
    Visual?: SlideRegionVisualSpec;
    /** Stable identifier for this region within the slide (e.g., `'main'`, `'left'`, `'right'`, `'data'`, `'narrative'`). */
    RegionID: string;
    /** Human-readable slot label (e.g., `'Primary Content'`, `'Left Column'`, `'Live MJ Block'`). */
    Label: string;
    /** Content type rendered in this region. */
    Kind: SlideRegionKind;
    /**
     * Markdown payload for this region. May include `:::mj-block` directives for live MJ blocks
     * and embedded OLE `Artifact` / `Whiteboard` blocks.
     */
    MarkdownContent: string;
    /**
     * Explicit {@link DocumentBlockSpec} when `Kind === 'mj-block'` (kept in sync with `MarkdownContent`).
     */
    BlockSpec?: DocumentBlockSpec;
    /** Headline metric value when `Kind === 'big-number'` (e.g., `'$14.8M'` or `'1,250'`). */
    BigNumberValue?: string;
    /** Metric label when `Kind === 'big-number'`. */
    BigNumberLabel?: string;
    /** Metric delta badge when `Kind === 'big-number'` (e.g., `'+24% YoY'`). */
    BigNumberDelta?: string;
    /** Attribution line when `Kind === 'quote'`. */
    QuoteAttribution?: string;
    /** Callout tone when `Kind === 'callout'`. */
    CalloutTone?: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';
    /** Image URL or data URI when `Kind === 'image'`. */
    ImageUrl?: string;
    /** Accessible alt text / caption when `Kind === 'image'`. */
    ImageAlt?: string;
    /** When true, editing/deleting this region is locked to its locker/owner (`§6.2`). */
    Locked?: boolean;
    /** User ID that locked this region. */
    LockedByUserID?: string;
    /** When true, artifact editors (not only the owner/locker) may still edit this locked region. */
    AllowEditors?: boolean;
    /**
     * Optional 1-based progressive reveal step during Full-Screen Present mode.
     * Regions without a RevealStep (or `<= 0`) appear immediately with the slide.
     */
    RevealStep?: number;
}

/**
 * Single slide within a {@link SlideDeckSpec}.
 */
export interface SlideSpec {
    Visual?: SlideVisualSpec;
    /** Stable unique identifier for this slide (preserved across reorders and concurrent edits). */
    SlideID: string;
    /** 1-based ordinal position in the deck. */
    SlideNumber: number;
    /** Canonical layout governing how `Regions` are arranged on the 16:9 stage. */
    Layout: SlideLayoutKind;
    /** Slide title. */
    Title: string;
    /** Optional slide subtitle or section kicker. */
    Subtitle?: string;
    /** Ordered regions hosted by this slide's layout. */
    Regions: SlideRegionSpec[];
    /** Presenter speaker notes (Markdown / plain text) shown in the Speaker Notes bar and Presenter View. */
    SpeakerNotes: string;
    /** Visual transition when advancing to this slide in Present mode. */
    Transition?: SlideTransitionKind;
    /** Whether this slide is skipped during full-screen Present mode. */
    Hidden?: boolean;
    /** When true, edits/deletions on this slide are locked to its locker/owner (`§6.2`). */
    Locked?: boolean;
    /** User ID that locked this slide. */
    LockedByUserID?: string;
    /** When true, artifact editors may edit this locked slide. */
    AllowEditors?: boolean;
}

/**
 * Top-level persisted JSON schema for the `"Presentation"` (`MJ: Artifact Types`) artifact (`§ 5.1`).
 */
export interface SlideDeckSpec {
    /** Schema version (`'1.0'`). */
    SchemaVersion: '1.0';
    /** Stable deck identifier (`MJ: Artifacts.ID` or generated UUID). */
    DeckID: string;
    /** Presentation title. */
    Title: string;
    /** Optional presentation subtitle. */
    Subtitle?: string;
    /** Canvas aspect ratio (`'16:9'` canonical default per `§ 5.1`). */
    AspectRatio: '16:9' | '4:3';
    /** Active deck theme tokens. */
    Theme: SlideDeckThemeSpec;
    /** Master header/footer/slide-number settings. */
    Master: SlideMasterSpec;
    /** Ordered list of slides in the presentation. */
    Slides: SlideSpec[];
    /** ISO timestamp of the last deck modification. */
    UpdatedAt?: string;
}

/**
 * Concise summary of a slide deck returned by {@link SlideDeckEngine.BuildDeckOutline}
 * and `SlideDeckToolLibrary.get_deck_outline`.
 */
export interface SlideDeckOutlineSummary {
    DeckID: string;
    Title: string;
    AspectRatio: '16:9' | '4:3';
    ThemeName: string;
    ThemeID: string;
    SlideCount: number;
    Slides: Array<{
        SlideID: string;
        SlideNumber: number;
        Layout: SlideLayoutKind;
        Title: string;
        Subtitle?: string;
        RegionIDs: string[];
        EmbeddedBlockIDs: string[];
        HasSpeakerNotes: boolean;
        Hidden: boolean;
    }>;
}

/**
 * Metadata descriptor for each canonical {@link SlideLayoutKind}.
 */
export interface SlideLayoutMetadata {
    Kind: SlideLayoutKind;
    Label: string;
    Description: string;
    Icon: string;
    DefaultRegionCount: number;
}

/**
 * Canonical layout catalog for MJ Slides (`§ 5.1`).
 */
export const SLIDE_LAYOUT_CATALOG: ReadonlyArray<SlideLayoutMetadata> = [
    {
        Kind: 'Title',
        Label: 'Title Slide',
        Description: 'Executive cover slide with headline title, subtitle, and presenter callout.',
        Icon: 'fa-solid fa-heading',
        DefaultRegionCount: 1
    },
    {
        Kind: 'SectionHeader',
        Label: 'Section Break',
        Description: 'Bold chapter divider introducing a new strategic topic or agenda section.',
        Icon: 'fa-solid fa-grip-lines',
        DefaultRegionCount: 1
    },
    {
        Kind: 'TitleAndBody',
        Label: 'Title & Body',
        Description: 'Standard content slide with title bar and a full-width rich content or block region.',
        Icon: 'fa-solid fa-align-left',
        DefaultRegionCount: 1
    },
    {
        Kind: 'TwoColumn',
        Label: 'Two Columns',
        Description: 'Side-by-side regions for narrative + diagram, table, or embedded Whiteboard.',
        Icon: 'fa-solid fa-table-columns',
        DefaultRegionCount: 2
    },
    {
        Kind: 'Comparison',
        Label: 'Comparison',
        Description: 'Structured left-vs-right comparison cards with distinct headers and takeaways.',
        Icon: 'fa-solid fa-scale-balanced',
        DefaultRegionCount: 2
    },
    {
        Kind: 'LiveDataSlide',
        Label: 'Live MJ Data & Narrative',
        Description: 'Primary viewer-scoped Live MJ Block (EntityView / SavedQuery) paired with executive insights.',
        Icon: 'fa-solid fa-database',
        DefaultRegionCount: 2
    },
    {
        Kind: 'ChartAndText',
        Label: 'Chart / Visual & Text',
        Description: 'Visual chart or OLE Whiteboard region on the left with key findings on the right.',
        Icon: 'fa-solid fa-chart-column',
        DefaultRegionCount: 2
    },
    {
        Kind: 'BigNumber',
        Label: 'Big Number KPI',
        Description: 'High-impact KPI metric callout paired with supporting context and drivers.',
        Icon: 'fa-solid fa-arrow-trend-up',
        DefaultRegionCount: 2
    },
    {
        Kind: 'Quote',
        Label: 'Executive Quote',
        Description: 'Full-width customer or leadership pull-quote with attribution.',
        Icon: 'fa-solid fa-quote-left',
        DefaultRegionCount: 1
    },
    {
        Kind: 'FullBleedImage',
        Label: 'Full-Bleed Visual',
        Description: 'Edge-to-edge architecture diagram or visual with overlay caption.',
        Icon: 'fa-solid fa-image',
        DefaultRegionCount: 1
    },
    {
        Kind: 'Blank',
        Label: 'Blank / Full Canvas',
        Description: 'Full-bleed region ideal for an interactive embedded OLE Whiteboard canvas.',
        Icon: 'fa-solid fa-chalkboard',
        DefaultRegionCount: 1
    },
    {
        Kind: 'KpiStrip',
        Label: 'KPI Metric Strip',
        Description: 'Three executive headline KPI cards arranged across a scannable horizontal strip.',
        Icon: 'fa-solid fa-gauge-high',
        DefaultRegionCount: 3
    },
    {
        Kind: 'Timeline',
        Label: 'Roadmap Timeline',
        Description: 'Three sequential milestone phases connected cleanly from left to right.',
        Icon: 'fa-solid fa-timeline',
        DefaultRegionCount: 3
    },
    {
        Kind: 'BentoGrid',
        Label: 'Bento Spotlight Grid',
        Description: 'Asymmetric 4-card editorial bento showcase with a wide featured hero card.',
        Icon: 'fa-solid fa-table-cells-large',
        DefaultRegionCount: 4
    },
    {
        Kind: 'Quadrant',
        Label: '2×2 Strategic Quadrant',
        Description: 'Structured 2×2 matrix for positioning, prioritization, or architectural tradeoffs.',
        Icon: 'fa-solid fa-border-all',
        DefaultRegionCount: 4
    },
    {
        Kind: 'MetricComparison',
        Label: 'Before / After Metrics',
        Description: 'Twin headline metric scorecards paired with a full-width synthesis takeaway.',
        Icon: 'fa-solid fa-code-compare',
        DefaultRegionCount: 3
    }
];

/**
 * Built-in theme presets for MJ Slides (`§ 5.1`).
 */
export const SLIDE_DECK_THEME_PRESETS: ReadonlyArray<SlideDeckThemeSpec> = [
    {
        ThemeID: 'mj-default',
        Name: 'MJ Brand Indigo',
        PrimaryColor: '#4f46e5',
        AccentColor: '#0284b8',
        BackgroundColor: '#ffffff',
        SurfaceColor: '#f8fafc',
        TextColor: '#0f172a',
        MutedTextColor: '#475569',
        HeadingFont: 'Inter, system-ui, sans-serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'MJ Default Design Tokens',
        SecondaryGradientColor: '#eef2ff',
        BackgroundStyle: 'accent-strip',
        CardRadiusPx: 14,
        CardElevation: 'soft'
    },
    {
        ThemeID: 'executive-slate',
        Name: 'Executive Midnight Slate',
        PrimaryColor: '#38bdf8',
        AccentColor: '#818cf8',
        BackgroundColor: '#0f172a',
        SurfaceColor: '#1e293b',
        TextColor: '#f8fafc',
        MutedTextColor: '#cbd5e1',
        HeadingFont: 'Inter, system-ui, sans-serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Executive Dark Suite',
        SecondaryGradientColor: '#1e1b4b',
        BackgroundStyle: 'mesh',
        CardRadiusPx: 16,
        CardElevation: 'glass'
    },
    {
        ThemeID: 'emerald-growth',
        Name: 'Emerald Enterprise Growth',
        PrimaryColor: '#047857',
        AccentColor: '#048664',
        BackgroundColor: '#ffffff',
        SurfaceColor: '#f0fdf4',
        TextColor: '#064e3b',
        MutedTextColor: '#374151',
        HeadingFont: 'Inter, system-ui, sans-serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Emerald Brand Kit',
        SecondaryGradientColor: '#ecfdf5',
        BackgroundStyle: 'gradient',
        CardRadiusPx: 14,
        CardElevation: 'soft'
    },
    {
        ThemeID: 'crimson-bold',
        Name: 'Crimson Boardroom',
        PrimaryColor: '#b91c1c',
        AccentColor: '#b76908',
        BackgroundColor: '#ffffff',
        SurfaceColor: '#fef2f2',
        TextColor: '#111827',
        MutedTextColor: '#4b5563',
        HeadingFont: 'Georgia, serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Crimson Brand Kit',
        SecondaryGradientColor: '#fffbeb',
        BackgroundStyle: 'accent-strip',
        CardRadiusPx: 12,
        CardElevation: 'soft'
    },
    {
        ThemeID: 'cobalt-editorial',
        Name: 'Cobalt Studio Dark',
        PrimaryColor: '#60a5fa',
        AccentColor: '#34d399',
        BackgroundColor: '#090d16',
        SurfaceColor: '#111827',
        TextColor: '#f9fafb',
        MutedTextColor: '#9ca3af',
        HeadingFont: '"Plus Jakarta Sans", Inter, system-ui, sans-serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Cobalt Dark Studio',
        SecondaryGradientColor: '#0f172a',
        BackgroundStyle: 'mesh',
        CardRadiusPx: 16,
        CardElevation: 'glass'
    },
    {
        ThemeID: 'ivory-luxury',
        Name: 'Warm Ivory Editorial',
        PrimaryColor: '#7c2d12',
        AccentColor: '#b86306',
        BackgroundColor: '#fdfbf7',
        SurfaceColor: '#f5f0e8',
        TextColor: '#1c1917',
        MutedTextColor: '#57534e',
        HeadingFont: 'Georgia, "Times New Roman", serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Editorial Magazine Suite',
        SecondaryGradientColor: '#fef3c7',
        BackgroundStyle: 'gradient',
        CardRadiusPx: 10,
        CardElevation: 'flat'
    },
    {
        ThemeID: 'carbon-mono',
        Name: 'Carbon Monochrome',
        PrimaryColor: '#f4f4f5',
        AccentColor: '#a1a1aa',
        BackgroundColor: '#09090b',
        SurfaceColor: '#18181b',
        TextColor: '#fafafa',
        MutedTextColor: '#a1a1aa',
        HeadingFont: 'Inter, system-ui, sans-serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Carbon Minimal Dark',
        SecondaryGradientColor: '#27272a',
        BackgroundStyle: 'solid',
        CardRadiusPx: 12,
        CardElevation: 'glass'
    },
    {
        ThemeID: 'nordic-mint',
        Name: 'Nordic Teal & Mint',
        PrimaryColor: '#0f766e',
        AccentColor: '#078477',
        BackgroundColor: '#f8fafc',
        SurfaceColor: '#ffffff',
        TextColor: '#0f172a',
        MutedTextColor: '#475569',
        HeadingFont: 'Inter, system-ui, sans-serif',
        BodyFont: 'Inter, system-ui, sans-serif',
        BrandSeedSource: 'Nordic Light Palette',
        SecondaryGradientColor: '#ccfbf1',
        BackgroundStyle: 'gradient',
        CardRadiusPx: 16,
        CardElevation: 'soft'
    }
];

/**
 * Isomorphic engine for parsing, constructing, mutating, theming, and converting
 * MJ Slide Decks (`Presentation` artifacts, `plans/docs-slides-sheets.md § 5`).
 */
export class SlideDeckEngine {
    private hostAdapter: SlideDeckHostAdapter | null;

    public constructor(hostAdapter?: SlideDeckHostAdapter | null) {
        this.hostAdapter = hostAdapter ?? null;
    }

    /** Returns the active host adapter (instance override or process-wide default). */
    public GetHostAdapter(): SlideDeckHostAdapter | null {
        return this.hostAdapter ?? GetDefaultSlideDeckHostAdapter();
    }

    /** Sets or clears the instance-level {@link SlideDeckHostAdapter}. */
    public SetHostAdapter(hostAdapter: SlideDeckHostAdapter | null): void {
        this.hostAdapter = hostAdapter;
    }

    /**
     * Returns the built-in theme presets available for slide decks.
     */
    public GetThemePresets(): ReadonlyArray<SlideDeckThemeSpec> {
        return SLIDE_DECK_THEME_PRESETS;
    }

    /**
     * Returns the canonical slide layout catalog.
     */
    public GetLayoutCatalog(): ReadonlyArray<SlideLayoutMetadata> {
        return SLIDE_LAYOUT_CATALOG;
    }

    /**
     * Validates a CSS property value (color, gradient, font family, or length) against a strict
     * allow-list before interpolating it into a `<style>` block or theme spec.
     * Any value not matching the allow-list returns `fallback`.
     */
    public SanitizeCssValue(raw: string | undefined | null, fallback = ''): string {
        return SanitizeBrandCssValue(raw, fallback);
    }

    /**
     * Validates an image or logo URL for slides (`ImageUrl` / `Master.LogoUrl`).
     * Allows `https://`, `http://`, same-origin relative `/...` paths (not `//`), and
     * raster `data:image/(png|jpeg|jpg|webp|gif);base64,...` data URLs.
     * Rejects `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, and control chars.
     */
    public SanitizeImageUrl(
        raw: string | undefined | null,
        maxLength: number = MAX_BRAND_IMAGE_URL_CHARS
    ): string | undefined {
        return SanitizeBrandImageUrl(raw, maxLength);
    }

    /**
     * Renders a standalone printable HTML document for `deck` with sanitized CSS theme tokens.
     * Applies viewer-scoped FLS projection fail-closed to every entity-backed frozen snapshot.
     */
    public RenderPrintHtml(
        deck: SlideDeckSpec,
        options?: FrozenBlockExportVerificationOptions & { IncludeSpeakerNotes?: boolean }
    ): string {
        return BuildPrintableSlideDeckHtml(deck, options?.IncludeSpeakerNotes ?? false, new Set(), {
            ...options, HostAdapter: options?.HostAdapter ?? this.GetHostAdapter()
        });
    }

    /**
     * Derives a complete {@link SlideDeckThemeSpec} from organization brand color seeds (`Accept #4`).
     */
    public DeriveThemeFromBrandSeeds(seeds: OrganizationBrandThemeSeeds): SlideDeckThemeSpec {
        const primary = this.SanitizeCssValue(seeds.PrimaryColor, '#4f46e5');
        const accent = this.SanitizeCssValue(seeds.AccentColor, primary);
        const bg = this.SanitizeCssValue(seeds.BackgroundColor, '#ffffff');
        const isDarkBg = /^#(0|1|2)[0-9a-f]{5}$/i.test(bg);
        const surface = this.SanitizeCssValue(seeds.SurfaceColor, isDarkBg ? '#1e293b' : '#f8fafc');
        const text = this.SanitizeCssValue(seeds.TextColor, isDarkBg ? '#f8fafc' : '#0f172a');
        const muted = isDarkBg ? '#cbd5e1' : '#475569';

        return {
            ThemeID: 'brand-custom',
            Name: seeds.OrganizationName ? `${seeds.OrganizationName} Brand Theme` : 'Organization Brand Theme',
            PrimaryColor: primary,
            AccentColor: accent,
            BackgroundColor: bg,
            SurfaceColor: surface,
            TextColor: text,
            MutedTextColor: muted,
            HeadingFont: this.SanitizeCssValue(seeds.HeadingFont, 'Inter, system-ui, sans-serif'),
            BodyFont: this.SanitizeCssValue(seeds.BodyFont, 'Inter, system-ui, sans-serif'),
            BrandSeedSource: seeds.BrandSeedSource || seeds.OrganizationName || 'Organization Brand Seeds',
            SecondaryGradientColor: surface,
            BackgroundStyle: 'accent-strip',
            CardRadiusPx: 14,
            CardElevation: isDarkBg ? 'glass' : 'soft'
        };
    }

    /**
     * Derives a complete {@link SlideDeckThemeSpec} from a resolved `MJ: Brand Kits` snapshot
     * (`BrandKitEngine.Instance.ResolveBrandKit`), mapping palette colors, typography roles,
     * `WebTokens.BorderRadiusPx`, and optional logo data URI with strict CSS/URL sanitization
     * and contrast-safe dark/light fallbacks.
     */
    public DeriveThemeFromBrandKit(
        resolved: BrandKitThemeInput,
        options?: SlideDeckBrandKitBindingOptions
    ): SlideDeckThemeSpec {
        return DeriveBrandKitThemeCore(resolved, options);
    }

    /**
     * Applies a resolved `MJ: Brand Kits` snapshot to `deck`, updating both `deck.Theme`
     * (palette, typography, corner radius, Brand Kit IDs) and `deck.Master` (organization name,
     * Brand Kit IDs, legal/compliance footer from `Brand.Configuration`, and brand logo URL).
     */
    public ApplyBrandKitToDeck(
        deck: SlideDeckSpec,
        resolved: BrandKitThemeInput,
        options?: SlideDeckBrandKitBindingOptions
    ): SlideDeckSpec {
        const theme = this.DeriveThemeFromBrandKit(resolved, options);
        const brandName = resolved.Brand?.Name?.trim() || resolved.BrandKit?.Name?.trim() || undefined;
        const organizationName = brandName || deck.Master?.OrganizationName || 'MemberJunction';

        const hadBrandKitMaster = Boolean(deck.Master?.BrandKitID?.trim());
        const prevLegalFooter = deck.Master?.LegalFooterText?.trim() ?? '';
        const brandConfig = ReadBrandConfiguration(resolved.Brand);
        const computedLegalFooter = BuildBrandLegalFooterText(brandConfig);
        const includeLegalFooter = options?.IncludeLegalFooter !== false;
        const legalFooterText = includeLegalFooter ? computedLegalFooter : undefined;
        const existingFooter = deck.Master?.FooterText?.trim() ?? '';
        const footerCameFromPrevBrandKit =
            hadBrandKitMaster && prevLegalFooter.length > 0 && existingFooter.toLowerCase() === prevLegalFooter.toLowerCase();
        const nextFooterText =
            existingFooter.length > 0 && !footerCameFromPrevBrandKit
                ? deck.Master.FooterText
                : legalFooterText ?? '';

        const assets = Array.isArray(resolved.AssetSnapshot) ? resolved.AssetSnapshot : [];
        const isDarkStage = IsDarkColorValue(theme.BackgroundColor);
        const selectedLogoAsset = SelectBrandKitLogoAsset(assets, options, isDarkStage);
        if (!options?.LogoUrlOverride && !options?.LogoDataUri && !options?.LogoAssetID) {
            const light = this.SanitizeImageUrl(SelectBrandKitLogoAsset(assets, undefined, false)?.PublicURL);
            const dark = this.SanitizeImageUrl(SelectBrandKitLogoAsset(assets, undefined, true)?.PublicURL);
            if (light && dark && light !== dark) theme.LogoVariants = { ForLightSurface: light, ForDarkSurface: dark };
        }
        const resolvedLogoUrl =
            theme.LogoDataUri ??
            this.SanitizeImageUrl(options?.LogoUrlOverride) ??
            this.SanitizeImageUrl(selectedLogoAsset?.PublicURL) ??
            (!hadBrandKitMaster ? this.SanitizeImageUrl(deck.Master?.LogoUrl) : undefined);

        const nextMaster: SlideMasterSpec = {
            ...deck.Master,
            OrganizationName: organizationName,
            FooterText: nextFooterText,
            BrandKitID: resolved.BrandKit.ID,
            BrandKitVersionID: resolved.BrandKitVersion?.ID ?? undefined,
            ...(legalFooterText ? { LegalFooterText: legalFooterText } : { LegalFooterText: undefined }),
            LogoUrl: resolvedLogoUrl
        };

        return {
            ...deck,
            Theme: theme,
            Master: nextMaster,
            UpdatedAt: new Date().toISOString()
        };
    }

    /**
     * Extracts structured copywriting and governance guidance (`EditorialVoice`, `NeverInvent`,
     * and `CanonConceptRefs`) from a resolved Brand Kit for slide authoring and AI review.
     */
    public ExtractBrandKitEditorialGuidance(resolved: BrandKitThemeInput): SlideDeckBrandEditorialGuidance {
        const editorial = resolved.EditorialVoice ?? resolved.Configuration?.EditorialVoice ?? null;
        const rawNeverInvent = Array.isArray(resolved.NeverInvent)
            ? resolved.NeverInvent
            : Array.isArray(resolved.Configuration?.NeverInvent)
              ? resolved.Configuration.NeverInvent
              : [];
        const rawCanonRefs = Array.isArray(resolved.CanonConceptRefs)
            ? resolved.CanonConceptRefs
            : Array.isArray(resolved.Configuration?.CanonConceptRefs)
              ? resolved.Configuration.CanonConceptRefs
              : [];

        const toneTraits = filterNonEmptyStrings(editorial?.ToneTraits);
        const keyMessagingPillars = filterNonEmptyStrings(editorial?.KeyMessagingPillars);
        const bannedPhrases = filterNonEmptyStrings(editorial?.BannedPhrases);
        const neverInvent = filterNonEmptyStrings(rawNeverInvent);

        const preferredTerms: Record<string, string> = {};
        if (editorial?.PreferredTerms && typeof editorial.PreferredTerms === 'object' && !Array.isArray(editorial.PreferredTerms)) {
            for (const [discouraged, preferred] of Object.entries(editorial.PreferredTerms)) {
                if (typeof preferred === 'string' && discouraged.trim().length > 0 && preferred.trim().length > 0) {
                    preferredTerms[discouraged] = preferred;
                }
            }
        }

        const canonConceptRefs: BrandCanonConceptRefSpec[] = [];
        for (const ref of rawCanonRefs) {
            if (ref && typeof ref === 'object' && typeof ref.ConceptID === 'string' && ref.ConceptID.trim().length > 0) {
                canonConceptRefs.push({
                    ConceptID: ref.ConceptID.trim(),
                    ...(typeof ref.UsageNote === 'string' && ref.UsageNote.trim().length > 0
                        ? { UsageNote: ref.UsageNote.trim() }
                        : {})
                });
            }
        }

        const voiceDescription =
            typeof editorial?.VoiceDescription === 'string' && editorial.VoiceDescription.trim().length > 0
                ? editorial.VoiceDescription.trim()
                : undefined;
        const targetAudience =
            typeof editorial?.TargetAudience === 'string' && editorial.TargetAudience.trim().length > 0
                ? editorial.TargetAudience.trim()
                : undefined;
        const readingLevel =
            typeof editorial?.ReadingLevel === 'string' && editorial.ReadingLevel.trim().length > 0
                ? editorial.ReadingLevel.trim()
                : undefined;

        return {
            BrandName: resolved.Brand?.Name?.trim() || resolved.BrandKit?.Name?.trim() || 'Brand',
            BrandKitID: resolved.BrandKit.ID,
            ...(resolved.BrandKitVersion?.ID ? { BrandKitVersionID: resolved.BrandKitVersion.ID } : {}),
            ToneTraits: toneTraits,
            ...(voiceDescription ? { VoiceDescription: voiceDescription } : {}),
            KeyMessagingPillars: keyMessagingPillars,
            ...(targetAudience ? { TargetAudience: targetAudience } : {}),
            ...(readingLevel ? { ReadingLevel: readingLevel } : {}),
            BannedPhrases: bannedPhrases,
            PreferredTerms: preferredTerms,
            NeverInvent: neverInvent,
            CanonConceptRefs: canonConceptRefs
        };
    }

    /**
     * Builds a 100% self-contained single-file offline HTML5 presentation for `deck` with zero
     * external network dependencies, Brand Kit theming, all 16 canonical layouts, viewer-scoped
     * FLS + host-bound frozen snapshot verification, interactive vanilla-JS presenter controls
     * (keyboard, touch swipe, speaker notes drawer, slide overview modal, fullscreen), and crisp
     * `@media print` slide-per-page handout layout.
     */
    public BuildStandaloneHtmlDeck(
        deck: SlideDeckSpec,
        options?: StandaloneHtmlDeckOptions
    ): StandaloneHtmlDeckResult {
        const strictOffline = options?.StrictOffline !== false;
        const sceneOptions = { ...options, StrictOffline: strictOffline, HostAdapter: options?.HostAdapter ?? this.GetHostAdapter() };
        deck = ExpandSlidesForOverflowSafeOutput(StripTransientMediaUrlsFromExport(deck), sceneOptions);
        const includeHidden = options?.IncludeHiddenSlides === true;
        const includeSpeakerNotes = options?.IncludeSpeakerNotes !== false;
        const slides = (deck.Slides ?? []).filter((s) => includeHidden || !s.Hidden);

        const tokens: StandaloneHtmlThemeTokens = {
            Primary: SanitizeBrandColorToken(deck.Theme?.PrimaryColor, false) ?? '#4f46e5',
            Accent: SanitizeBrandColorToken(deck.Theme?.AccentColor, false) ?? '#0ea5e9',
            Background: SanitizeBrandColorToken(deck.Theme?.BackgroundColor, false) ?? '#ffffff',
            Surface: SanitizeBrandColorToken(deck.Theme?.SurfaceColor, false) ?? '#f8fafc',
            Text: SanitizeBrandColorToken(deck.Theme?.TextColor, false) ?? '#0f172a',
            Muted: SanitizeBrandColorToken(deck.Theme?.MutedTextColor, false) ?? '#475569',
            HeadingFont: SanitizeBrandFontStack(deck.Theme?.HeadingFont) ?? 'Inter, system-ui, sans-serif',
            BodyFont: SanitizeBrandFontStack(deck.Theme?.BodyFont) ?? 'Inter, system-ui, sans-serif',
            CardRadiusPx: Math.max(0, Math.min(32, Math.round(Number(deck.Theme?.CardRadiusPx ?? 14)) || 0)),
            SecondaryGradient:
                SanitizeBrandColorToken(deck.Theme?.SecondaryGradientColor, false) ??
                SanitizeBrandColorToken(deck.Theme?.SurfaceColor, false) ??
                '#f8fafc',
            BackgroundStyle: deck.Theme?.BackgroundStyle ?? 'accent-strip',
            CardElevation: deck.Theme?.CardElevation ?? 'soft'
        };

        const logos = new Set<string>();
        let embeddedImageCount = 0;
        const slideMetaPayload: Array<{ Index: number; SlideID: string; Title: string; Layout: SlideLayoutKind; SpeakerNotes: string }> = [];
        const slideSectionsHtml: string[] = [];

        slides.forEach((slide, idx) => {
            slideMetaPayload.push({
                Index: idx,
                SlideID: slide.SlideID,
                Title: slide.Title || `Slide ${idx + 1}`,
                Layout: slide.Layout,
                SpeakerNotes: includeSpeakerNotes ? (slide.SpeakerNotes ?? '') : ''
            });

            const plan = BuildSlideRenderPlan(slide, deck, { ...sceneOptions, Mode: 'offline' });
            const scene = RenderSlideSceneHtml(plan);
            const logo = plan.Tokens.LogoSource;
            if (logo?.startsWith('data:')) logos.add(logo);
            embeddedImageCount += (scene.match(/<img class="(?:mj-photo|deck-block-raster)" src="data:/gi) ?? []).length;
            slideSectionsHtml.push(
                `<section class="deck-slide${idx ? '' : ' is-active'}" data-slide-index="${idx}" data-slide-id="${escapeHtmlLinear(slide.SlideID)}">${scene}</section>`
            );
        });
        embeddedImageCount += logos.size;

        const overviewCardsHtml = slideMetaPayload
            .map(
                (item) =>
                    `<button type="button" class="deck-overview-card" data-jump-index="${item.Index}" aria-label="Jump to slide ${item.Index + 1}: ${escapeHtmlLinear(item.Title)}">` +
                    `<span class="deck-miniature" inert aria-hidden="true"></span>` +
                    `<span class="deck-overview-num">${item.Index + 1}</span>` +
                    `<span class="deck-overview-title">${escapeHtmlLinear(item.Title)}</span>` +
                    `</button>`
            )
            .join('');

        const metaJsonSafe = escapeInlineJsonLinear({
            Title: deck.Title || 'Presentation',
            AspectRatio: deck.AspectRatio === '4:3' ? '4:3' : '16:9',
            IncludeSpeakerNotes: includeSpeakerNotes,
            Slides: slideMetaPayload
        });

        const css = buildStandaloneHtmlStyles(tokens, deck.AspectRatio === '4:3' ? '4:3' : '16:9');
        const script = buildStandaloneHtmlPresenterScript();
        const brandKitApplied = Boolean(
            (deck.Theme?.BrandKitID && deck.Theme.BrandKitID.trim().length > 0) ||
                (deck.Master?.BrandKitID && deck.Master.BrandKitID.trim().length > 0)
        );
        const firstCounterText = slides.length > 0 ? `1 / ${slides.length}` : '0 / 0';
        const initialProgressPct = slides.length > 0 ? Math.round((1 / slides.length) * 100) : 0;

        const html = [
            '<!DOCTYPE html>',
            '<html lang="en">',
            '<head>',
            '<meta charset="utf-8"/>',
            '<meta name="viewport" content="width=device-width, initial-scale=1"/>',
            `<title>${escapeHtmlLinear(deck.Title || 'Presentation')}</title>`,
            '<style>',
            css,
            '</style>',
            '</head>',
            `<body data-aspect-ratio="${deck.AspectRatio === '4:3' ? '4:3' : '16:9'}" data-bg-style="${escapeHtmlLinear(tokens.BackgroundStyle)}" data-card-elevation="${escapeHtmlLinear(tokens.CardElevation)}" data-brand-kit-applied="${brandKitApplied ? 'true' : 'false'}">`,
            '<main class="deck-viewport" id="mj-deck-viewport" aria-live="polite">',
            '<div class="deck-stage-shell">',
            slideSectionsHtml.join('\n'),
            '</div>',
            '</main>',
            includeSpeakerNotes
                ? '<aside class="deck-notes-drawer" id="mj-notes-drawer" aria-label="Speaker Notes" hidden>' +
                  '<div class="deck-notes-header"><strong>Speaker Notes</strong>' +
                  '<button type="button" class="deck-hud-btn" id="mj-notes-close" aria-label="Close speaker notes">&times;</button></div>' +
                  '<div class="deck-notes-body" id="mj-notes-body"></div>' +
                  '</aside>'
                : '',
            '<div class="deck-overview-modal" id="mj-overview-modal" role="dialog" aria-modal="true" aria-label="Slide Overview" hidden>',
            '<div class="deck-overview-panel">',
            '<div class="deck-overview-header"><strong>Slide Overview</strong><button type="button" class="deck-hud-btn" id="mj-overview-close" aria-label="Close overview">&times;</button></div>',
            `<div class="deck-overview-grid" id="mj-overview-grid">${overviewCardsHtml}</div>`,
            '</div>',
            '</div>',
            '<nav class="deck-hud" aria-label="Presentation Controls">',
            '<div class="deck-progress-track"><div class="deck-progress-fill" id="mj-progress-fill" style="width:' + `${initialProgressPct}%` + '"></div></div>',
            '<div class="deck-hud-row">',
            '<div class="deck-hud-group">',
            '<button type="button" class="deck-hud-btn" id="mj-btn-prev" title="Previous slide (Left Arrow)" aria-label="Previous slide">&#8592;</button>',
            `<span class="deck-hud-counter" id="mj-slide-counter">${firstCounterText}</span>`,
            '<button type="button" class="deck-hud-btn" id="mj-btn-next" title="Next slide (Right Arrow / Space)" aria-label="Next slide">&#8594;</button>',
            '</div>',
            `<div class="deck-hud-title">${escapeHtmlLinear(deck.Title || 'Presentation')}</div>`,
            '<div class="deck-hud-group">',
            includeSpeakerNotes
                ? '<button type="button" class="deck-hud-btn" id="mj-btn-notes" title="Toggle speaker notes (N)" aria-label="Toggle speaker notes">Notes (N)</button>'
                : '',
            '<button type="button" class="deck-hud-btn" id="mj-btn-overview" title="Slide overview (G)" aria-label="Slide overview">Overview (G)</button>',
            '<button type="button" class="deck-hud-btn" id="mj-btn-fullscreen" title="Toggle fullscreen (F)" aria-label="Toggle fullscreen">Fullscreen (F)</button>',
            '</div>',
            '</div>',
            '</nav>',
            `<script id="mj-deck-meta" type="application/json">${metaJsonSafe}</script>`,
            '<script>',
            script,
            '</script>',
            '</body>',
            '</html>'
        ]
            .filter((part) => part.length > 0)
            .join('\n');

        return {
            Html: html,
            SlideCount: slides.length,
            EmbeddedImageCount: embeddedImageCount,
            BrandKitApplied: brandKitApplied
        };
    }

    /**
     * Builds the default regions for a given {@link SlideLayoutKind}, preserving existing
     * region content when switching a slide from one layout to another.
     */
    public BuildRegionsForLayout(
        layout: SlideLayoutKind,
        existingOrPurpose: SlideRegionSpec[] | SlideCreationPurpose = 'authoring',
        purpose: SlideCreationPurpose = 'authoring'
    ): SlideRegionSpec[] {
        const existing = Array.isArray(existingOrPurpose) ? existingOrPurpose : [];
        const mode = typeof existingOrPurpose === 'string' ? existingOrPurpose : purpose;
        if (mode === 'starter-demo') return this.starterRegions(layout, existing);
        const slots = this.starterRegions(layout, []).map((slot): SlideRegionSpec => ({
            RegionID: slot.RegionID,
            Label: '',
            Kind: layout === 'FullBleedImage' ? 'image' : slot.Kind,
            MarkdownContent: ''
        }));
        return migrateLayoutRegions(slots, existing);
    }

    public CreateSlide(layout: SlideLayoutKind, purpose: SlideCreationPurpose = 'authoring'): SlideSpec {
        return {
            SlideID: GenerateSlideUuid(), SlideNumber: 1, Layout: layout, Title: '',
            Regions: this.BuildRegionsForLayout(layout, purpose), SpeakerNotes: ''
        };
    }

    private starterRegions(layout: SlideLayoutKind, existingRegions: SlideRegionSpec[]): SlideRegionSpec[] {
        const firstExisting = existingRegions[0];
        const secondExisting = existingRegions[1];
        const thirdExisting = existingRegions[2];
        const fourthExisting = existingRegions[3];

        switch (layout) {
            case 'Title':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'main',
                        Label: 'Cover Tagline & Presenter Metadata',
                        Kind: 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            'Prepared for Executive Leadership · Real-Time Collaborative Presentation'
                    })
                ];

            case 'SectionHeader':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'main',
                        Label: 'Section Overview',
                        Kind: 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            'Key objectives, architecture milestones, and governance metrics for this section.'
                    })
                ];

            case 'TwoColumn':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'left',
                        Label: 'Left Column',
                        Kind: 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '- **Strategic Pillar 1:** Unified metadata governance\n- **Strategic Pillar 2:** Viewer-scoped RLS & FLS security\n- **Strategic Pillar 3:** Real-time Yjs CRDT co-editing'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'right',
                        Label: 'Right Column',
                        Kind: 'rich-text',
                        MarkdownContent:
                            secondExisting?.MarkdownContent ||
                            '- **Execution Cadence:** Quarterly milestone gates\n- **AI Co-Authoring:** `@SlidesAgent` region updates\n- **Export Targets:** Editable `.pptx` & printable `.pdf`'
                    })
                ];

            case 'Comparison':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'left',
                        Label: 'Baseline Approach',
                        Kind: 'callout',
                        CalloutTone: 'WARNING',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '### Legacy Static Decks\n- Manual copy-paste from spreadsheets\n- Stale numbers the moment slides are emailed\n- Zero row-level or field-level security'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'right',
                        Label: 'MJ Collaborative Slides',
                        Kind: 'callout',
                        CalloutTone: 'TIP',
                        MarkdownContent:
                            secondExisting?.MarkdownContent ||
                            '### Live Governed Presentations\n- Viewer-scoped `EntityView` & `SavedQuery` blocks\n- Automatic freeze when Presentation Mode starts (`O6`)\n- Inline MS OLE `Whiteboard` architecture diagrams'
                    })
                ];

            case 'LiveDataSlide':
            case 'ChartAndText': {
                const defaultBlock: DocumentBlockSpec = firstExisting?.BlockSpec ?? {
                    BlockID: `slide-blk-ev-1`,
                    Kind: 'EntityView',
                    Mode: 'Live',
                    Title: 'Live Portfolio Initiatives (Viewer RLS/FLS)',
                    EntityName: 'MJ: Artifacts',
                    DisplayMode: 'table'
                };
                const blockDirective = SerializeDocumentBlock(defaultBlock);
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'data',
                        Label: 'Live MJ Data / Chart Region',
                        Kind: firstExisting?.Kind === 'mj-block' ? 'mj-block' : 'mj-block',
                        MarkdownContent:
                            firstExisting?.Kind === 'mj-block' && firstExisting.MarkdownContent
                                ? firstExisting.MarkdownContent
                                : blockDirective,
                        BlockSpec: defaultBlock
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'narrative',
                        Label: 'Executive Commentary',
                        Kind: 'rich-text',
                        MarkdownContent:
                            secondExisting?.MarkdownContent ||
                            '### Key Takeaways\n- Data refreshes live under each viewer\'s MJ permissions\n- Freezes automatically when Presentation Mode begins (`O6`)\n- Exports as a native table/chart in `.pptx`'
                    })
                ];
            }

            case 'BigNumber':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'kpi',
                        Label: 'Headline KPI Metric',
                        Kind: 'big-number',
                        BigNumberValue: firstExisting?.BigNumberValue || '—',
                        BigNumberLabel: firstExisting?.BigNumberLabel || 'Key Performance Indicator',
                        BigNumberDelta: firstExisting?.BigNumberDelta || 'Target comparison',
                        MarkdownContent:
                            firstExisting?.MarkdownContent || 'Key Performance Indicator — Replace with target metric details.'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'context',
                        Label: 'Metric Context & Drivers',
                        Kind: 'rich-text',
                        MarkdownContent:
                            secondExisting?.MarkdownContent ||
                            '- Zero data-loss Yjs CRDT binary checkpoints in `MJ: Artifact Working States`\n- Cross-instance room relay support\n- Strict viewer-scoped permission enforcement'
                    })
                ];

            case 'Quote':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'quote',
                        Label: 'Featured Quote',
                        Kind: 'quote',
                        QuoteAttribution:
                            firstExisting?.QuoteAttribution || 'Speaker Name, Title',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '"Add a key takeaway or stakeholder quote for this section."'
                    })
                ];

            case 'FullBleedImage':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'visual',
                        Label: 'Full-Bleed Visual & Caption',
                        Kind: firstExisting?.Kind === 'mj-block' ? 'mj-block' : 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '### Global Multi-Region Topology\nHigh-availability MJAPI cluster with Redis Yjs room relay and SQL Server working-state persistence.'
                    })
                ];

            case 'Blank':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'canvas',
                        Label: 'Full Slide Canvas Region',
                        Kind: firstExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            'Use `/` or the region toolbar to embed an interactive OLE Whiteboard or Live MJ Block.'
                    })
                ];

            case 'KpiStrip':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'kpi-1',
                        Label: 'Primary KPI',
                        Kind: firstExisting?.Kind || 'big-number',
                        BigNumberValue: firstExisting?.BigNumberValue || '$14.8M',
                        BigNumberLabel: firstExisting?.BigNumberLabel || 'Annual Recurring Revenue',
                        BigNumberDelta: firstExisting?.BigNumberDelta || '+24% YoY',
                        MarkdownContent: firstExisting?.MarkdownContent || 'ARR growth led by enterprise expansion.'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'kpi-2',
                        Label: 'Efficiency KPI',
                        Kind: secondExisting?.Kind || 'big-number',
                        BigNumberValue: secondExisting?.BigNumberValue || '98.4%',
                        BigNumberLabel: secondExisting?.BigNumberLabel || 'Net Dollar Retention',
                        BigNumberDelta: secondExisting?.BigNumberDelta || '+4.2 pts',
                        MarkdownContent: secondExisting?.MarkdownContent || 'High adoption across core workspaces.'
                    }),
                    this.mergeOrCreateRegion(thirdExisting, {
                        RegionID: 'kpi-3',
                        Label: 'Velocity KPI',
                        Kind: thirdExisting?.Kind || 'big-number',
                        BigNumberValue: thirdExisting?.BigNumberValue || '3.4x',
                        BigNumberLabel: thirdExisting?.BigNumberLabel || 'Faster Reporting Cycle',
                        BigNumberDelta: thirdExisting?.BigNumberDelta || '-18 hrs / wk',
                        MarkdownContent: thirdExisting?.MarkdownContent || 'Automated live queries replace manual prep.'
                    })
                ];

            case 'Timeline':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'step-1',
                        Label: 'Phase 1 · Foundation',
                        Kind: firstExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '### Q1 · Foundation\n- Unified metadata schema & RLS governance\n- Live data bindings & co-editing rooms'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'step-2',
                        Label: 'Phase 2 · Scale',
                        Kind: secondExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            secondExisting?.MarkdownContent ||
                            '### Q2 · Acceleration\n- Automated AI brief & deck synthesis\n- Cross-artifact OLE embeds & exports'
                    }),
                    this.mergeOrCreateRegion(thirdExisting, {
                        RegionID: 'step-3',
                        Label: 'Phase 3 · Optimization',
                        Kind: thirdExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            thirdExisting?.MarkdownContent ||
                            '### Q3 · Autonomous Ops\n- Executive board packs refreshed on schedule\n- Zero-drift metric signoff workflows'
                    })
                ];

            case 'BentoGrid':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'bento-hero',
                        Label: 'Featured Spotlight',
                        Kind: firstExisting?.Kind || 'callout',
                        CalloutTone: firstExisting?.CalloutTone || 'IMPORTANT',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '### Strategic Breakthrough\nPair governed enterprise data with executive visual storytelling in one shared workspace.'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'bento-2',
                        Label: 'Customer Proof',
                        Kind: secondExisting?.Kind || 'big-number',
                        BigNumberValue: secondExisting?.BigNumberValue || '420+',
                        BigNumberLabel: secondExisting?.BigNumberLabel || 'Active Teams',
                        BigNumberDelta: secondExisting?.BigNumberDelta || '+38% QoQ',
                        MarkdownContent: secondExisting?.MarkdownContent || 'Enterprise adoption metric'
                    }),
                    this.mergeOrCreateRegion(thirdExisting, {
                        RegionID: 'bento-3',
                        Label: 'Key Driver',
                        Kind: thirdExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            thirdExisting?.MarkdownContent ||
                            '### Security First\nRow-level security travels automatically with every live block.'
                    }),
                    this.mergeOrCreateRegion(fourthExisting, {
                        RegionID: 'bento-4',
                        Label: 'Next Milestone',
                        Kind: fourthExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            fourthExisting?.MarkdownContent ||
                            '### Q4 Rollout\nAll regional teams onboarded with zero manual migrations.'
                    })
                ];

            case 'Quadrant':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'q1',
                        Label: 'High Impact · Quick Wins',
                        Kind: firstExisting?.Kind || 'callout',
                        CalloutTone: firstExisting?.CalloutTone || 'TIP',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '### Quick Wins\n- Automated live query decks\n- One-click executive styling'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'q2',
                        Label: 'High Impact · Strategic Bets',
                        Kind: secondExisting?.Kind || 'callout',
                        CalloutTone: secondExisting?.CalloutTone || 'IMPORTANT',
                        MarkdownContent:
                            secondExisting?.MarkdownContent ||
                            '### Strategic Bets\n- Real-time multi-agent co-authoring\n- Cross-system governance ledger'
                    }),
                    this.mergeOrCreateRegion(thirdExisting, {
                        RegionID: 'q3',
                        Label: 'Incremental · Hygiene',
                        Kind: thirdExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            thirdExisting?.MarkdownContent ||
                            '### Operational Hygiene\n- Template library curation\n- Consistent chart labeling'
                    }),
                    this.mergeOrCreateRegion(fourthExisting, {
                        RegionID: 'q4',
                        Label: 'Deprioritize / Reassess',
                        Kind: fourthExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            fourthExisting?.MarkdownContent ||
                            '### Defer\n- Static screenshot imports\n- Unverifiable manual spreadsheets'
                    })
                ];

            case 'MetricComparison':
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'before-metric',
                        Label: 'Baseline Period',
                        Kind: firstExisting?.Kind || 'big-number',
                        BigNumberValue: firstExisting?.BigNumberValue || '18 hrs',
                        BigNumberLabel: firstExisting?.BigNumberLabel || 'Weekly Deck Preparation',
                        BigNumberDelta: firstExisting?.BigNumberDelta || 'Manual exports',
                        MarkdownContent: firstExisting?.MarkdownContent || 'Legacy static workflow'
                    }),
                    this.mergeOrCreateRegion(secondExisting, {
                        RegionID: 'after-metric',
                        Label: 'Current Performance',
                        Kind: secondExisting?.Kind || 'big-number',
                        BigNumberValue: secondExisting?.BigNumberValue || '12 min',
                        BigNumberLabel: secondExisting?.BigNumberLabel || 'With Live MJ Slides',
                        BigNumberDelta: secondExisting?.BigNumberDelta || '98% faster',
                        MarkdownContent: secondExisting?.MarkdownContent || 'Live governed workflow'
                    }),
                    this.mergeOrCreateRegion(thirdExisting, {
                        RegionID: 'synthesis',
                        Label: 'Executive Takeaway',
                        Kind: thirdExisting?.Kind || 'callout',
                        CalloutTone: thirdExisting?.CalloutTone || 'NOTE',
                        MarkdownContent:
                            thirdExisting?.MarkdownContent ||
                            'Reclaimed analyst bandwidth shifts focus from data wrangling to strategic decision-making.'
                    })
                ];

            case 'TitleAndBody':
            default:
                return [
                    this.mergeOrCreateRegion(firstExisting, {
                        RegionID: 'main',
                        Label: 'Slide Body',
                        Kind: firstExisting?.Kind || 'rich-text',
                        MarkdownContent:
                            firstExisting?.MarkdownContent ||
                            '- **Structured 16:9 Layouts:** Title, Section Break, Title & Body, Two Columns, Comparison, Live Data, Big Number, Quote\n- **Live MJ Blocks:** Viewer-scoped `EntityView`, `SavedQuery`, `DashboardPart`, and `InteractiveComponent`\n- **Inline OLE Artifacts:** Interactive `Whiteboard` diagrams embedded directly in slide regions'
                    })
                ];
        }
    }

    /**
     * Creates a default starter {@link SlideDeckSpec} when an empty or new presentation is opened.
     */
    public CreateDefaultDeck(title = 'Executive Strategy & Live Operations Deck', deckId = 'deck-default'): SlideDeckSpec {
        const defaultTheme = { ...SLIDE_DECK_THEME_PRESETS[0] };
        const slides: SlideSpec[] = [
            {
                SlideID: 'slide-1',
                SlideNumber: 1,
                Layout: 'Title',
                Title: title,
                Subtitle: 'Q4 Architecture, Live Telemetry & Collaborative Governance Review',
                Regions: this.BuildRegionsForLayout('Title', 'starter-demo'),
                SpeakerNotes: 'Welcome everyone. Today we are reviewing our Q4 live operational metrics and architecture roadmap.',
                Transition: 'fade'
            },
            {
                SlideID: 'slide-2',
                SlideNumber: 2,
                Layout: 'TwoColumn',
                Title: 'Strategic Pillars & Execution Priorities',
                Subtitle: 'Co-authored in real time over Yjs CRDT rooms',
                Regions: this.BuildRegionsForLayout('TwoColumn', 'starter-demo'),
                SpeakerNotes: 'Highlight how two authors can edit separate slides while a third reorders the deck with zero data loss.',
                Transition: 'slide'
            },
            {
                SlideID: 'slide-3',
                SlideNumber: 3,
                Layout: 'LiveDataSlide',
                Title: 'Live Enterprise Portfolio Telemetry (Viewer RLS/FLS)',
                Subtitle: 'Refreshes on open and freezes automatically when Presentation Mode begins (O6)',
                Regions: this.BuildRegionsForLayout('LiveDataSlide', 'starter-demo'),
                SpeakerNotes: 'Point out that every viewer sees only rows permitted by their Row-Level and Field-Level Security.',
                Transition: 'fade'
            }
        ];

        return {
            SchemaVersion: '1.0',
            DeckID: deckId,
            Title: title,
            Subtitle: 'MemberJunction Collaborative Presentations',
            AspectRatio: '16:9',
            Theme: defaultTheme,
            Master: {
                HeaderText: '',
                FooterText: '',
                ShowSlideNumbers: true,
                ShowDate: true,
                OrganizationName: 'MemberJunction'
            },
            Slides: slides,
            UpdatedAt: new Date().toISOString()
        };
    }

    /**
     * Parses raw artifact content (either serialized `SlideDeckSpec` JSON or Markdown text)
     * into a normalized {@link SlideDeckSpec}.
     */
    public ParseDeckSpec(rawContent: string | null | undefined, fallbackTitle?: string, fallbackDeckId?: string): SlideDeckSpec {
        const trimmed = (rawContent ?? '').trim();
        if (!trimmed) {
            return this.CreateDefaultDeck(fallbackTitle, fallbackDeckId);
        }

        if (trimmed.startsWith('{')) {
            try {
                const parsed = JSON.parse(trimmed) as Partial<SlideDeckSpec>;
                if (parsed && Array.isArray(parsed.Slides) && parsed.Slides.length > 0) {
                    return this.normalizeDeckSpec(parsed, fallbackTitle, fallbackDeckId);
                }
            } catch {
                // Fall through to Markdown-to-Slides conversion if JSON is malformed
            }
        }

        return this.ConvertMarkdownToSlideDeck(trimmed, fallbackTitle, undefined, fallbackDeckId);
    }

    /**
     * Serializes a {@link SlideDeckSpec} to formatted JSON.
     */
    public SerializeDeckSpec(deck: SlideDeckSpec): string {
        const normalized = this.normalizeDeckSpec(deck, deck.Title, deck.DeckID);
        return JSON.stringify(StripTransientMediaUrlsFromExport(normalized), null, 2);
    }

    /**
     * Converts a Markdown Document (including headings, bullet lists, callouts, tables,
     * and `:::mj-block` directives for Live MJ Blocks and OLE Whiteboards) into a structured
     * {@link SlideDeckSpec} (`§ 5.2` — *"make a deck from this doc"*).
     */
    public ConvertMarkdownToSlideDeck(
        markdown: string,
        deckTitle?: string,
        theme?: SlideDeckThemeSpec,
        deckId = 'deck-from-markdown'
    ): SlideDeckSpec {
        const normalizedMd = (markdown ?? '').replace(/\r\n/g, '\n').trim();
        if (!normalizedMd) {
            return this.CreateDefaultDeck(deckTitle, deckId);
        }

        const lines = normalizedMd.split('\n');
        const sections: Array<{ level: number; heading: string; bodyLines: string[] }> = [];
        let currentSection: { level: number; heading: string; bodyLines: string[] } | null = null;
        let inBacktickFence = false;
        let inColonFence = false;

        for (const line of lines) {
            const trimmedLine = line.trim();
            if (!inColonFence && trimmedLine.startsWith('```')) {
                inBacktickFence = !inBacktickFence;
            } else if (!inBacktickFence && trimmedLine.startsWith(':::')) {
                if (!inColonFence && /^:::[a-zA-Z0-9_-]+/.test(trimmedLine)) {
                    inColonFence = true;
                } else if (inColonFence && trimmedLine === ':::') {
                    inColonFence = false;
                }
            }
            const headingMatch = !inBacktickFence && !inColonFence ? /^(#{1,3})\s+(.+)$/.exec(trimmedLine) : null;
            if (headingMatch) {
                if (currentSection) {
                    sections.push(currentSection);
                }
                currentSection = {
                    level: headingMatch[1].length,
                    heading: headingMatch[2].trim(),
                    bodyLines: []
                };
            } else {
                if (!currentSection) {
                    currentSection = {
                        level: 1,
                        heading: deckTitle || 'Executive Presentation',
                        bodyLines: []
                    };
                }
                currentSection.bodyLines.push(line);
            }
        }
        if (currentSection) {
            sections.push(currentSection);
        }

        const resolvedTitle = deckTitle || sections[0]?.heading || 'Executive Presentation';
        const slides: SlideSpec[] = sections.map((sec, idx) => {
            const slideId = `slide-${idx + 1}`;
            const rawBody = sec.bodyLines.join('\n').trim();
            const parsedSegments = ParseDocumentBlocks(rawBody);
            const parsedBlocks = parsedSegments.filter(
                (seg): seg is typeof seg & { BlockSpec: DocumentBlockSpec } =>
                    seg.Type === 'mj-block' && Boolean(seg.BlockSpec)
            );

            // Extract speaker notes if marked with `> Speaker Notes:`
            const noteLines: string[] = [];
            const contentLines: string[] = [];
            for (const bLine of sec.bodyLines) {
                const noteMatch = /^>\s*Speaker Notes:\s*(.+)$/i.exec(bLine.trim());
                if (noteMatch) {
                    noteLines.push(noteMatch[1]);
                } else {
                    contentLines.push(bLine);
                }
            }
            const cleanedBody = contentLines.join('\n').trim();

            if (idx === 0 && sec.level === 1 && parsedBlocks.length === 0) {
                const cover = extractCoverSummary(sec.heading, cleanedBody);
                return {
                    SlideID: slideId,
                    SlideNumber: idx + 1,
                    Layout: 'Title',
                    Title: sec.heading,
                    Subtitle: cover.Subtitle,
                    Regions: [
                        {
                            RegionID: 'main',
                            Label: 'Cover Summary',
                            Kind: 'rich-text',
                            MarkdownContent: cover.Body
                        }
                    ],
                    SpeakerNotes: noteLines.join('\n') || `Cover slide for ${sec.heading}.`,
                    Transition: 'fade'
                };
            }

            if (parsedBlocks.length > 0) {
                const firstBlock = parsedBlocks[0].BlockSpec;
                let strippedNarrative = cleanedBody;
                for (const blockSeg of parsedBlocks) {
                    strippedNarrative = strippedNarrative.replace(blockSeg.RawText, () => '');
                }
                strippedNarrative = strippedNarrative.trim();
                const isWhiteboard = firstBlock.Kind === 'Artifact' && firstBlock.ArtifactType === 'Whiteboard';

                const regions: SlideRegionSpec[] = parsedBlocks.map((blockSeg, bIdx) => ({
                    RegionID: bIdx === 0 ? 'data' : `data-${bIdx + 1}`,
                    Label: blockSeg.BlockSpec.Title || (bIdx === 0 ? 'Embedded MJ Block' : `Embedded MJ Block ${bIdx + 1}`),
                    Kind: 'mj-block',
                    MarkdownContent: SerializeDocumentBlock(blockSeg.BlockSpec),
                    BlockSpec: blockSeg.BlockSpec
                }));
                regions.push({
                    RegionID: 'narrative',
                    Label: 'Key Insights',
                    Kind: 'rich-text',
                    MarkdownContent:
                        strippedNarrative ||
                        `- Live ${firstBlock.Kind} block integrated from source document\n- Viewer-scoped permissions enforced`
                });

                return {
                    SlideID: slideId,
                    SlideNumber: idx + 1,
                    Layout: isWhiteboard ? 'ChartAndText' : 'LiveDataSlide',
                    Title: sec.heading,
                    Subtitle: firstBlock.Title || `${firstBlock.Kind} Slide`,
                    Regions: regions,
                    SpeakerNotes: noteLines.join('\n') || `Discuss ${firstBlock.Title || sec.heading}.`,
                    Transition: 'slide'
                };
            }

            return {
                SlideID: slideId,
                SlideNumber: idx + 1,
                Layout: sec.level === 1 ? 'SectionHeader' : 'TitleAndBody',
                Title: sec.heading,
                Regions: [
                    {
                        RegionID: 'main',
                        Label: 'Slide Content',
                        Kind: cleanedBody.includes('| ---') ? 'table' : 'rich-text',
                        MarkdownContent: cleanedBody || `- Key points for ${sec.heading}`
                    }
                ],
                SpeakerNotes: noteLines.join('\n') || `Speaker notes for ${sec.heading}.`,
                Transition: 'fade'
            };
        });

        return {
            SchemaVersion: '1.0',
            DeckID: deckId,
            Title: resolvedTitle,
            Subtitle: 'Converted from MJ Markdown Document',
            AspectRatio: '16:9',
            Theme: theme ? { ...theme } : { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: {
                HeaderText: resolvedTitle,
                FooterText: 'Generated by MJ Slides',
                ShowSlideNumbers: true,
                ShowDate: true,
                OrganizationName: 'MemberJunction'
            },
            Slides: slides,
            UpdatedAt: new Date().toISOString()
        };
    }

    /**
     * Adds a new slide to `deck` with the requested `layout` and optional insertion index.
     */
    public AddSlide(
        deck: SlideDeckSpec,
        options: {
            SlideID?: string;
            Layout?: SlideLayoutKind;
            Title?: string;
            Subtitle?: string;
            Regions?: SlideRegionSpec[];
            SpeakerNotes?: string;
            InsertAtIndex?: number;
            Purpose?: SlideCreationPurpose;
            Visual?: SlideVisualSpec;
        } = {}
    ): { Deck: SlideDeckSpec; AddedSlide: SlideSpec } {
        const layout: SlideLayoutKind = options.Layout ?? 'TitleAndBody';
        const slideId = this.mintUniqueSlideId(deck.Slides, options.SlideID);
        const existingBlockIds = this.collectDeckBlockIds(deck.Slides);
        const regions =
            options.Regions && options.Regions.length > 0
                ? options.Regions.map((r) => ({ ...r }))
                : this.BuildRegionsForLayout(layout, options.Purpose ?? 'authoring').map((r) =>
                      r.BlockSpec && existingBlockIds.has(r.BlockSpec.BlockID.toLowerCase())
                          ? this.cloneRegionWithFreshBlockIds(r, existingBlockIds)
                          : r
                  );

        const newSlide: SlideSpec = {
            SlideID: slideId,
            SlideNumber: deck.Slides.length + 1,
            Layout: layout,
            Title: options.Title ?? (layout === 'Blank' ? '' : `New ${layout} Slide`),
            Visual: NormalizeSlideVisual(options.Visual),
            Subtitle: options.Subtitle,
            Regions: regions,
            SpeakerNotes: options.SpeakerNotes ?? '',
            Transition: 'fade'
        };

        const nextSlides = [...deck.Slides.map((s) => this.cloneSlide(s))];
        if (
            typeof options.InsertAtIndex === 'number' &&
            options.InsertAtIndex >= 0 &&
            options.InsertAtIndex <= nextSlides.length
        ) {
            nextSlides.splice(options.InsertAtIndex, 0, newSlide);
        } else {
            nextSlides.push(newSlide);
        }

        const renumbered = this.renumberSlides(nextSlides);
        const updatedDeck: SlideDeckSpec = {
            ...deck,
            Slides: renumbered,
            UpdatedAt: new Date().toISOString()
        };

        const added = renumbered.find((s) => s.SlideID === slideId) ?? newSlide;
        return { Deck: updatedDeck, AddedSlide: added };
    }

    /**
     * Duplicates an existing slide right after its current position, minting a unique `SlideID`
     * and fresh `BlockID`s for any embedded MJ blocks on the duplicated regions (`D6`).
     */
    public DuplicateSlide(deck: SlideDeckSpec, slideId: string): { Deck: SlideDeckSpec; DuplicatedSlide: SlideSpec | null } {
        const index = deck.Slides.findIndex((s) => s.SlideID === slideId || UuidsEqual(s.SlideID, slideId));
        if (index < 0) {
            return { Deck: deck, DuplicatedSlide: null };
        }
        const source = deck.Slides[index];
        const copyId = this.mintUniqueSlideId(deck.Slides);
        const usedBlockIds = this.collectDeckBlockIds(deck.Slides);
        const clonedSource = this.cloneSlide(source);
        const copy: SlideSpec = {
            ...clonedSource,
            SlideID: copyId,
            Title: `${source.Title} (Copy)`,
            Regions: clonedSource.Regions.map((region) => this.cloneRegionWithFreshBlockIds(region, usedBlockIds))
        };
        const nextSlides = [...deck.Slides.map((s) => this.cloneSlide(s))];
        nextSlides.splice(index + 1, 0, copy);
        const renumbered = this.renumberSlides(nextSlides);
        return {
            Deck: {
                ...deck,
                Slides: renumbered,
                UpdatedAt: new Date().toISOString()
            },
            DuplicatedSlide: renumbered[index + 1] ?? copy
        };
    }

    /**
     * Checks whether an actor is allowed to mutate a slide given its lock settings (`§6.2`).
     */
    public CanActorEditSlide(
        slide: Pick<SlideSpec, 'SlideID' | 'Locked' | 'LockedByUserID' | 'AllowEditors'>,
        actorUserId?: string | null,
        ownerUserId?: string | null,
        isEditor = false
    ): { Allowed: boolean; Reason?: string } {
        if (!slide.Locked) {
            return { Allowed: true };
        }
        const actor = (actorUserId ?? '').trim();
        if (actor && ownerUserId && UuidsEqual(actor, ownerUserId)) {
            return { Allowed: true };
        }
        if (actor && slide.LockedByUserID && UuidsEqual(actor, slide.LockedByUserID)) {
            return { Allowed: true };
        }
        if (slide.AllowEditors && isEditor) {
            return { Allowed: true };
        }
        return {
            Allowed: false,
            Reason: `Slide '${slide.SlideID}' is locked (owner-only protection).`
        };
    }

    /**
     * Checks whether an actor is allowed to mutate a region within a slide (`§6.2`).
     */
    public CanActorEditRegion(
        slide: Pick<SlideSpec, 'SlideID' | 'Locked' | 'LockedByUserID' | 'AllowEditors'>,
        region: Pick<SlideRegionSpec, 'RegionID' | 'Locked' | 'LockedByUserID' | 'AllowEditors'>,
        actorUserId?: string | null,
        ownerUserId?: string | null,
        isEditor = false
    ): { Allowed: boolean; Reason?: string } {
        const slideCheck = this.CanActorEditSlide(slide, actorUserId, ownerUserId, isEditor);
        if (!slideCheck.Allowed) {
            return slideCheck;
        }
        if (!region.Locked) {
            return { Allowed: true };
        }
        const actor = (actorUserId ?? '').trim();
        if (actor && ownerUserId && UuidsEqual(actor, ownerUserId)) {
            return { Allowed: true };
        }
        if (actor && region.LockedByUserID && UuidsEqual(actor, region.LockedByUserID)) {
            return { Allowed: true };
        }
        if (region.AllowEditors && isEditor) {
            return { Allowed: true };
        }
        return {
            Allowed: false,
            Reason: `Region '${region.RegionID}' on slide '${slide.SlideID}' is locked (owner-only protection).`
        };
    }

    /**
     * Toggles lock state on a slide (`§6.2`). Only the locker or artifact owner may unlock a locked slide.
     */
    public SetSlideLock(
        deck: SlideDeckSpec,
        slideId: string,
        locked: boolean,
        actorUserId: string,
        allowEditors = false,
        ownerUserId?: string | null
    ): { Deck: SlideDeckSpec; UpdatedSlide: SlideSpec | null } {
        const existing = deck.Slides.find((s) => s.SlideID === slideId || UuidsEqual(s.SlideID, slideId));
        if (!existing) {
            return { Deck: deck, UpdatedSlide: null };
        }
        if (existing.Locked) {
            const canUnlock = this.CanActorEditSlide(existing, actorUserId, ownerUserId, false);
            if (!canUnlock.Allowed) {
                throw new Error(canUnlock.Reason);
            }
        }
        let updatedSlide: SlideSpec | null = null;
        const nextSlides = deck.Slides.map((s) => {
            if (s.SlideID !== existing.SlideID) return s;
            updatedSlide = {
                ...s,
                Locked: locked,
                LockedByUserID: locked ? actorUserId : undefined,
                AllowEditors: locked ? allowEditors : undefined
            };
            return updatedSlide;
        });
        return {
            Deck: { ...deck, Slides: nextSlides, UpdatedAt: new Date().toISOString() },
            UpdatedSlide: updatedSlide
        };
    }

    /**
     * Toggles lock state on a specific region within a slide (`§6.2`).
     */
    public SetRegionLock(
        deck: SlideDeckSpec,
        slideId: string,
        regionId: string,
        locked: boolean,
        actorUserId: string,
        allowEditors = false,
        ownerUserId?: string | null
    ): { Deck: SlideDeckSpec; UpdatedRegion: SlideRegionSpec | null } {
        const slide = deck.Slides.find((s) => s.SlideID === slideId || UuidsEqual(s.SlideID, slideId));
        if (!slide) {
            return { Deck: deck, UpdatedRegion: null };
        }
        const region = slide.Regions.find((r) => r.RegionID === regionId);
        if (!region) {
            return { Deck: deck, UpdatedRegion: null };
        }
        if (region.Locked || slide.Locked) {
            const check = this.CanActorEditRegion(slide, region, actorUserId, ownerUserId, false);
            if (!check.Allowed) {
                throw new Error(check.Reason);
            }
        }
        let updatedRegion: SlideRegionSpec | null = null;
        const nextSlides = deck.Slides.map((s) => {
            if (s.SlideID !== slide.SlideID) return s;
            const nextRegions = s.Regions.map((r) => {
                if (r.RegionID !== regionId) return r;
                updatedRegion = {
                    ...r,
                    Locked: locked,
                    LockedByUserID: locked ? actorUserId : undefined,
                    AllowEditors: locked ? allowEditors : undefined
                };
                return updatedRegion;
            });
            return { ...s, Regions: nextRegions };
        });
        return {
            Deck: { ...deck, Slides: nextSlides, UpdatedAt: new Date().toISOString() },
            UpdatedRegion: updatedRegion
        };
    }

    /**
     * Updates a single slide's metadata (`Title`, `Subtitle`, `Layout`, `SpeakerNotes`, `Transition`, `Hidden`)
     * by `SlideID` without modifying any other slide in the deck (`Accept #3`).
     */
    public UpdateSlideMetadata(
        deck: SlideDeckSpec,
        slideId: string,
        patch: {
            Title?: string;
            Subtitle?: string;
            Layout?: SlideLayoutKind;
            SpeakerNotes?: string;
            Transition?: SlideTransitionKind;
            Hidden?: boolean;
            Visual?: SlideVisualSpec;
        },
        lockContext?: { ActorUserID?: string | null; OwnerUserID?: string | null; IsEditor?: boolean; BypassLock?: boolean }
    ): { Deck: SlideDeckSpec; UpdatedSlide: SlideSpec | null } {
        let updatedSlide: SlideSpec | null = null;
        const nextSlides = deck.Slides.map((slide) => {
            if (slide.SlideID !== slideId && !UuidsEqual(slide.SlideID, slideId)) {
                return slide;
            }
            if (!lockContext?.BypassLock) {
                const check = this.CanActorEditSlide(
                    slide,
                    lockContext?.ActorUserID,
                    lockContext?.OwnerUserID,
                    lockContext?.IsEditor
                );
                if (!check.Allowed) {
                    throw new Error(check.Reason);
                }
                if (patch.Layout && patch.Layout !== slide.Layout) {
                    for (const region of slide.Regions) {
                        if (region.Locked) {
                            const regionCheck = this.CanActorEditRegion(
                                slide,
                                region,
                                lockContext?.ActorUserID,
                                lockContext?.OwnerUserID,
                                lockContext?.IsEditor
                            );
                            if (!regionCheck.Allowed) {
                                throw new Error(
                                    `Cannot change layout on slide '${slide.SlideID}' because region '${region.RegionID}' is locked (owner-only protection).`
                                );
                            }
                        }
                    }
                }
            }
            const nextLayout = patch.Layout ?? slide.Layout;
            const nextRegions =
                patch.Layout && patch.Layout !== slide.Layout
                    ? this.BuildRegionsForLayout(patch.Layout, slide.Regions)
                    : slide.Regions.map((r) => ({ ...r }));

            updatedSlide = {
                ...slide,
                Title: patch.Title !== undefined ? patch.Title : slide.Title,
                Subtitle: patch.Subtitle !== undefined ? patch.Subtitle : slide.Subtitle,
                Layout: nextLayout,
                Regions: nextRegions,
                SpeakerNotes: patch.SpeakerNotes !== undefined ? patch.SpeakerNotes : slide.SpeakerNotes,
                Transition: patch.Transition !== undefined ? patch.Transition : slide.Transition,
                Visual: patch.Visual ? NormalizeSlideVisual(patch.Visual) : slide.Visual,
                Hidden: patch.Hidden !== undefined ? patch.Hidden : slide.Hidden
            };
            return updatedSlide;
        });

        if (!updatedSlide) {
            return { Deck: deck, UpdatedSlide: null };
        }

        return {
            Deck: {
                ...deck,
                Slides: nextSlides,
                UpdatedAt: new Date().toISOString()
            },
            UpdatedSlide: updatedSlide
        };
    }

    /** Replace only content-bearing fields, preserving slot identity, presentation and access controls. */
    private emptyRegionContent(region: SlideRegionSpec): SlideRegionSpec {
        const { RegionID, Label, Visual, Locked, LockedByUserID, AllowEditors, RevealStep } = region;
        return { RegionID, Label, Visual, Locked, LockedByUserID, AllowEditors, RevealStep, Kind: 'rich-text', MarkdownContent: '' };
    }

    /** A secondary directive is independent of the region's structured primary block. */
    private mergeRegionPatch(current: SlideRegionSpec, regionPatch: Partial<SlideRegionSpec>): SlideRegionSpec {
        const patch: Partial<SlideRegionSpec> = Object.fromEntries(
            Object.entries(regionPatch).filter(([, value]) => value !== undefined)
        );
        if (patch.Visual) patch.Visual = NormalizeSlideRegionVisual(patch.Visual);
        if (patch.ImageUrl !== undefined) patch.ImageUrl = this.SanitizeImageUrl(patch.ImageUrl);
        const merged: SlideRegionSpec = { ...current, ...patch, RegionID: current.RegionID };
        if (patch.BlockSpec) {
            const next = patch.BlockSpec;
            const previous = patch.MarkdownContent === undefined ? current.BlockSpec : undefined;
            const occurrences = ParseDocumentBlocks(merged.MarkdownContent).filter(segment => segment.BlockSpec?.BlockID === next.BlockID);
            if (occurrences.length > 1) throw new Error('Cannot update an ambiguous block ID: ' + next.BlockID);
            const target = occurrences.length ? next.BlockID : previous?.BlockID ?? next.BlockID;
            if (previous && previous.BlockID !== target) merged.BlockSpec = previous;
            const replacement = ReplaceDocumentBlock(merged.MarkdownContent, target, next);
            if (replacement.Found) merged.MarkdownContent = replacement.Markdown;
            else if (!merged.MarkdownContent) merged.MarkdownContent = SerializeDocumentBlock(next);
        } else if (merged.Kind === 'mj-block' && !merged.BlockSpec) {
            merged.BlockSpec = this.parseFirstBlockFromMarkdown(merged.MarkdownContent) ?? undefined;
        }
        return merged;
    }

    /**
     * Updates or inserts a single region (`regionId`) on a target slide (`slideId`) without
     * touching any other slide or region in the deck (`Accept #3`).
     * Sparse updates ignore undefined values. Set ReplaceContent to clear previous payload fields first.
     */
    public UpsertSlideRegion(
        deck: SlideDeckSpec,
        slideId: string,
        regionPatch: Partial<SlideRegionSpec> & { RegionID: string },
        lockContext?: { ActorUserID?: string | null; OwnerUserID?: string | null; IsEditor?: boolean; BypassLock?: boolean },
        options?: { ReplaceContent?: boolean }
    ): { Deck: SlideDeckSpec; UpdatedRegion: SlideRegionSpec | null } {
        let updatedRegion: SlideRegionSpec | null = null;

        const nextSlides = deck.Slides.map((slide) => {
            if (slide.SlideID !== slideId && !UuidsEqual(slide.SlideID, slideId)) {
                return slide;
            }
            if (!lockContext?.BypassLock) {
                const slideCheck = this.CanActorEditSlide(
                    slide,
                    lockContext?.ActorUserID,
                    lockContext?.OwnerUserID,
                    lockContext?.IsEditor
                );
                if (!slideCheck.Allowed) {
                    throw new Error(slideCheck.Reason);
                }
            }

            const existingIndex = slide.Regions.findIndex((r) => UuidsEqual(r.RegionID, regionPatch.RegionID));
            const nextRegions = slide.Regions.map((r) => ({ ...r }));

            if (existingIndex >= 0) {
                const current = nextRegions[existingIndex];
                if (!lockContext?.BypassLock) {
                    const regionCheck = this.CanActorEditRegion(
                        slide,
                        current,
                        lockContext?.ActorUserID,
                        lockContext?.OwnerUserID,
                        lockContext?.IsEditor
                    );
                    if (!regionCheck.Allowed) {
                        throw new Error(regionCheck.Reason);
                    }
                }
                const base = options?.ReplaceContent ? this.emptyRegionContent(current) : current;
                const merged = this.mergeRegionPatch(base, regionPatch);
                nextRegions[existingIndex] = merged;
                updatedRegion = merged;
            } else {
                const created: SlideRegionSpec = {
                    ...ReadEmbeddingInstanceOptions(regionPatch),
                    Visual: NormalizeSlideRegionVisual(regionPatch.Visual),
                    RegionID: regionPatch.RegionID,
                    Label: regionPatch.Label || regionPatch.RegionID,
                    Kind: regionPatch.Kind || 'rich-text',
                    MarkdownContent: regionPatch.MarkdownContent ?? '',
                    BlockSpec: regionPatch.BlockSpec,
                    BigNumberValue: regionPatch.BigNumberValue,
                    BigNumberLabel: regionPatch.BigNumberLabel,
                    BigNumberDelta: regionPatch.BigNumberDelta,
                    QuoteAttribution: regionPatch.QuoteAttribution,
                    CalloutTone: regionPatch.CalloutTone,
                    ImageUrl: this.SanitizeImageUrl(regionPatch.ImageUrl),
                    ImageAlt: regionPatch.ImageAlt,
                    RevealStep: regionPatch.RevealStep
                };
                if (created.BlockSpec && !created.MarkdownContent) {
                    created.MarkdownContent = SerializeDocumentBlock(
                        created.BlockSpec
                    );
                }
                nextRegions.push(created);
                updatedRegion = created;
            }

            return {
                ...slide,
                Regions: nextRegions
            };
        });

        if (!updatedRegion) {
            return { Deck: deck, UpdatedRegion: null };
        }

        return {
            Deck: {
                ...deck,
                Slides: nextSlides,
                UpdatedAt: new Date().toISOString()
            },
            UpdatedRegion: updatedRegion
        };
    }

    /**
     * Deletes a slide by `slideId` (preserving at least 1 slide in the deck) and renumbers remaining slides.
     */
    public DeleteSlide(
        deck: SlideDeckSpec,
        slideId: string,
        lockContext?: { ActorUserID?: string | null; OwnerUserID?: string | null; IsEditor?: boolean; BypassLock?: boolean }
    ): { Deck: SlideDeckSpec; Deleted: boolean } {
        if (deck.Slides.length <= 1) {
            return { Deck: deck, Deleted: false };
        }
        const target = deck.Slides.find((s) => s.SlideID === slideId || UuidsEqual(s.SlideID, slideId));
        if (!target) {
            return { Deck: deck, Deleted: false };
        }
        if (!lockContext?.BypassLock) {
            const check = this.CanActorEditSlide(
                target,
                lockContext?.ActorUserID,
                lockContext?.OwnerUserID,
                lockContext?.IsEditor
            );
            if (!check.Allowed) {
                throw new Error(check.Reason);
            }
            for (const region of target.Regions) {
                if (region.Locked) {
                    const regionCheck = this.CanActorEditRegion(
                        target,
                        region,
                        lockContext?.ActorUserID,
                        lockContext?.OwnerUserID,
                        lockContext?.IsEditor
                    );
                    if (!regionCheck.Allowed) {
                        throw new Error(regionCheck.Reason);
                    }
                }
            }
        }
        const filtered = deck.Slides.filter((s) => s.SlideID !== target.SlideID);
        return {
            Deck: {
                ...deck,
                Slides: this.renumberSlides(filtered.map((s) => this.cloneSlide(s))),
                UpdatedAt: new Date().toISOString()
            },
            Deleted: true
        };
    }

    /**
     * Reorders slides according to `orderedSlideIds`. Any slides not mentioned in `orderedSlideIds`
     * are appended in their existing relative order so no slide is ever lost during concurrent edits (`Accept #1`).
     */
    public ReorderSlides(deck: SlideDeckSpec, orderedSlideIds: string[]): SlideDeckSpec {
        const byId = new Map<string, SlideSpec>();
        for (const s of deck.Slides) {
            byId.set(s.SlideID, this.cloneSlide(s));
        }

        const nextSlides: SlideSpec[] = [];
        const placedIds = new Set<string>();

        for (const id of orderedSlideIds) {
            const match = byId.get(id);
            if (match && !placedIds.has(match.SlideID)) {
                nextSlides.push(match);
                placedIds.add(match.SlideID);
            }
        }

        for (const s of deck.Slides) {
            if (!placedIds.has(s.SlideID)) {
                nextSlides.push(this.cloneSlide(s));
                placedIds.add(s.SlideID);
            }
        }

        return {
            ...deck,
            Slides: this.renumberSlides(nextSlides),
            UpdatedAt: new Date().toISOString()
        };
    }

    /**
     * Moves a single slide up (`-1`) or down (`+1`) in the deck order.
     */
    public MoveSlide(deck: SlideDeckSpec, slideId: string, delta: -1 | 1): SlideDeckSpec {
        const idx = deck.Slides.findIndex((s) => s.SlideID === slideId || UuidsEqual(s.SlideID, slideId));
        if (idx < 0) {
            return deck;
        }
        const targetIdx = idx + delta;
        if (targetIdx < 0 || targetIdx >= deck.Slides.length) {
            return deck;
        }
        const ids = deck.Slides.map((s) => s.SlideID);
        const [moved] = ids.splice(idx, 1);
        ids.splice(targetIdx, 0, moved);
        return this.ReorderSlides(deck, ids);
    }

    /**
     * Applies either a named theme preset (`ThemeID`) or organization brand color seeds to `deck` (`Accept #4`).
     */
    public ApplyTheme(
        deck: SlideDeckSpec,
        themeOrSeeds: string | SlideDeckThemeSpec | OrganizationBrandThemeSeeds
    ): SlideDeckSpec {
        let resolvedTheme: SlideDeckThemeSpec;
        if (typeof themeOrSeeds === 'string') {
            const preset = SLIDE_DECK_THEME_PRESETS.find(
                (p) => p.ThemeID.toLowerCase() === themeOrSeeds.trim().toLowerCase() || p.Name.toLowerCase() === themeOrSeeds.trim().toLowerCase()
            );
            resolvedTheme = preset ? { ...preset } : { ...SLIDE_DECK_THEME_PRESETS[0] };
        } else if ('ThemeID' in themeOrSeeds && 'SurfaceColor' in themeOrSeeds && 'MutedTextColor' in themeOrSeeds) {
            resolvedTheme = { ...themeOrSeeds };
        } else {
            resolvedTheme = this.DeriveThemeFromBrandSeeds(themeOrSeeds);
        }

        const seedOrgName =
            typeof themeOrSeeds === 'object' && !('ThemeID' in themeOrSeeds)
                ? themeOrSeeds.OrganizationName?.trim()
                : undefined;
        const nextMaster = resolvedTheme.BrandKitID?.trim()
            ? deck.Master
            : clearBrandKitFromMaster(deck.Master, deck.Theme, seedOrgName);

        return {
            ...deck,
            Theme: resolvedTheme,
            Master: nextMaster,
            UpdatedAt: new Date().toISOString()
        };
    }

    /**
     * Applies a visual design preset (theme ID and optional slide-level transition across
     * unlocked slides) to `deck` in one atomic operation.
     */
    public ApplyDesignPreset(
        deck: SlideDeckSpec,
        themeOrSeeds: string | SlideDeckThemeSpec | OrganizationBrandThemeSeeds,
        options?: {
            Transition?: SlideTransitionKind;
            CardElevation?: SlideCardElevation;
            BackgroundStyle?: SlideBackgroundStyle;
        }
    ): SlideDeckSpec {
        let updated = this.ApplyTheme(deck, themeOrSeeds);
        if (options?.CardElevation || options?.BackgroundStyle) {
            updated = {
                ...updated,
                Theme: {
                    ...updated.Theme,
                    ...(options.CardElevation ? { CardElevation: options.CardElevation } : {}),
                    ...(options.BackgroundStyle ? { BackgroundStyle: options.BackgroundStyle } : {})
                }
            };
        }
        if (options?.Transition) {
            const transition = options.Transition;
            updated = {
                ...updated,
                Slides: updated.Slides.map((s) => (s.Locked ? s : { ...s, Transition: transition }))
            };
        }
        return updated;
    }

    /**
     * Deterministically polishes a slide's typography, visual pacing, progressive reveal steps,
     * and layout structure without losing content or embedded MJ blocks (`#2`).
     */
    public BeautifySlide(
        deck: SlideDeckSpec, slideId: string, options: SlideBeautifyOptions = {}
    ): { Deck: SlideDeckSpec; UpdatedSlide: SlideSpec | null; Improvements: string[] } {
        const slide = deck.Slides.find(item => UuidsEqual(item.SlideID, slideId));
        const unchanged = { Deck: deck, UpdatedSlide: null, Improvements: [] };
        if (!slide) return unchanged;
        const { ActorUserID: actor, OwnerUserID: owner, IsEditor: editor } = options;
        const permission = this.CanActorEditSlide(slide, actor, owner, editor);
        if (!permission.Allowed && !options.BypassLock) throw new Error(permission.Reason);
        if (slide.Locked || slide.Regions.some(region => region.Locked ||
            !this.CanActorEditRegion(slide, region, actor, owner, editor).Allowed)) return unchanged;

        const improvements: string[] = [];
        const cards = extractMetricRegions(slide);
        if (cards) improvements.push(`Upgraded bullet metrics into ${cards.length}-card KpiStrip layout`);
        const regions = cards ?? slide.Regions.map(region => {
            if (!['rich-text', 'callout'].includes(region.Kind) || region.BlockSpec ||
                /^(?:\s*:::|\s*`{3}|\s*~~~)/m.test(region.MarkdownContent)) return region;
            const polished = polishMarkdownBullets(region.MarkdownContent);
            if (polished === region.MarkdownContent) return region;
            improvements.push(`Formatted bullets in ${region.RegionID}`);
            return { ...region, MarkdownContent: polished };
        });
        const updated = { ...slide, Regions: regions };
        if (cards) updated.Layout = 'KpiStrip';
        if (options.EnableMotion) enableMotion(updated, improvements);
        if (!improvements.length) return unchanged;
        return {
            Deck: { ...deck, Slides: deck.Slides.map(item => item === slide ? updated : item), UpdatedAt: new Date().toISOString() },
            UpdatedSlide: updated, Improvements: improvements
        };
    }

    public BeautifyDeck(deck: SlideDeckSpec, options: SlideBeautifyOptions = {}) {
        let result = deck;
        const improvements: string[] = [];
        for (const slide of deck.Slides) {
            if (slide.Locked) continue;
            const change = this.BeautifySlide(result, slide.SlideID, options);
            result = change.Deck;
            improvements.push(...change.Improvements);
        }
        return { Deck: result, Improvements: improvements };
    }

    /**
     * Freezes all live MJ blocks across `deck` using the viewer's current rendered results (`O6` & `Accept #2`).
     * Used when entering Presentation Mode (`O6`) and when generating a `.pptx` export (`Accept #2`).
     */
    public FreezeDeckLiveBlocksForPresentation(
        deck: SlideDeckSpec,
        blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
        user?: SlideDeckHostUser | null,
        options?: {
            SigningSecret?: string;
            RequireSignature?: boolean;
            ForceRefreshFrozen?: boolean;
            ArtifactID?: string;
            /** Optional viewer user used to scrub existing frozen entity-backed snapshots through FLS. */
            ViewerUser?: SlideDeckHostUser | null;
            /** Optional metadata provider used for viewer-scoped FLS projection. */
            Provider?: SlideDeckHostProvider | null;
            /** When true, projects already-frozen snapshots through viewer-scoped FLS (failing closed when unavailable). */
            ProjectExistingFrozenForViewer?: boolean;
            /**
             * Optional set of exact host-bound canonical cache keys (`BuildFrozenSnapshotCacheKey`) of
             * already-verified original frozen blocks in `deck` (verified BEFORE FLS projection).
             */
            VerifiedOriginalSnapshotKeys?: ReadonlySet<string>;
            /**
             * Optional output set populated with the host-bound canonical cache keys of FLS-projected
             * frozen blocks whose ORIGINAL signed snapshots verified cleanly before projection.
             */
            OutVerifiedProjectedKeys?: Set<string>;
        }
    ): SlideDeckSpec {
        const frozenAt = new Date().toISOString();
        const frozenByUserId = user?.ID ?? 'presenter';
        const frozenByUserName = user?.Name ?? 'Presenter';
        const shouldProjectExistingFrozen = Boolean(
            options?.ProjectExistingFrozenForViewer ||
                options?.ViewerUser !== undefined ||
                options?.Provider !== undefined
        );

        const occurrences = IndexSlideBlockOccurrences(deck);
        const nextSlides = deck.Slides.map(slide => ({
            ...slide,
            Regions: slide.Regions.map(region => MapSlideRegionBlocks(region, block => {
                const result = SlideBlockResult(blockResultsByBlockId, occurrences, slide, region, block);
                if (IsSlideResultDenied(result) || IsSlideResultDenied(blockResultsByBlockId.get(block.BlockID))) return { ...block, FrozenSnapshot: undefined };
                if (block.Mode === 'Frozen' && !options?.ForceRefreshFrozen) {
                    if (!shouldProjectExistingFrozen || !block.FrozenSnapshot) return block;
                    const host = options?.ArtifactID;
                    const key = BuildFrozenSnapshotCacheKey(block, host);
                    const signed = !options?.VerifiedOriginalSnapshotKeys &&
                        ValidateFrozenBlockSnapshot(block.FrozenSnapshot, options?.SigningSecret, BuildBlockIdentityBinding(block, host)).Valid;
                    const decision = VerifyAndProjectFrozenBlockForExport(slide, region, block, {
                        HostArtifactID: host, ContextUser: options?.ViewerUser, Provider: options?.Provider,
                        HostAdapter: this.GetHostAdapter(),
                        VerifiedSnapshotKeys: signed ? new Set([key]) : options?.VerifiedOriginalSnapshotKeys,
                        VerifiedBlockIds: !host && (signed || options?.VerifiedOriginalSnapshotKeys?.has(key))
                            ? new Set([SlideBlockOccurrenceKey(slide, region, block)]) : undefined
                    });
                    const projected = { ...block, FrozenSnapshot: decision.Snapshot };
                    if (decision.Snapshot) options?.OutVerifiedProjectedKeys?.add(BuildFrozenSnapshotCacheKey(projected, host));
                    return projected;
                }
                if (!result?.Success || result.Mode !== 'Live') return block;
                const resolvedEntityName = sanitizeOptionalString(result.EntityName) ?? sanitizeOptionalString(block.EntityName);
                const resolvedViewId = sanitizeOptionalString(result.ViewID) ?? sanitizeOptionalString(block.ViewID);
                const resolvedViewName = sanitizeOptionalString(result.ViewName) ?? sanitizeOptionalString(block.ViewName);
                const resolvedViewTypeId = sanitizeOptionalString(result.ViewTypeID) ?? sanitizeOptionalString(block.ViewTypeID);
                const resolvedViewTypeName = sanitizeOptionalString(result.ViewTypeName) ?? sanitizeOptionalString(block.ViewTypeName);
                const resolvedViewTypeOverride =
                    result.ViewTypeOverride !== undefined ? result.ViewTypeOverride : block.ViewTypeOverride;
                const resolvedDisplayState =
                    result.DisplayState !== undefined ? result.DisplayState : block.DisplayState;
                const resolvedEmbedDisplayMode = result.EmbedDisplayMode ?? block.EmbedDisplayMode;

                const resolvedBlockForBinding: DocumentBlockSpec = {
                    ...block,
                    ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
                    ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
                    ...(resolvedViewName ? { ViewName: resolvedViewName } : {})
                };

                const snapshotBase: FrozenBlockSnapshot = {
                    FrozenAt: frozenAt,
                    FrozenByUserID: frozenByUserId,
                    FrozenByUserName: frozenByUserName,
                    Columns: result.Columns,
                    Rows: result.Rows,
                    TotalRowCount: result.TotalRowCount,
                    ...(result.ArtifactContent !== undefined ? { ArtifactContentSnapshot: result.ArtifactContent } : {}),
                    ...(result.ArtifactType !== undefined ? { ArtifactTypeSnapshot: result.ArtifactType } : {}),
                    ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
                    ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
                    ...(resolvedViewName ? { ViewName: resolvedViewName } : {}),
                    ...(resolvedViewTypeId ? { ViewTypeID: resolvedViewTypeId } : {}),
                    ...(resolvedViewTypeName ? { ViewTypeName: resolvedViewTypeName } : {}),
                    ...(resolvedViewTypeOverride !== undefined ? { ViewTypeOverride: resolvedViewTypeOverride } : {}),
                    ...(resolvedDisplayState !== undefined ? { DisplayState: resolvedDisplayState } : {}),
                    ...(resolvedEmbedDisplayMode ? { EmbedDisplayMode: resolvedEmbedDisplayMode } : {}),
                    SecurityWarningAcknowledged: true,
                    Binding: BuildBlockIdentityBinding(resolvedBlockForBinding, options?.ArtifactID)
                };
                let snapshotContentHash: string | undefined;
                try {
                    snapshotContentHash = ComputeFrozenSnapshotHash(snapshotBase, options?.SigningSecret);
                } catch (err) {
                    if (options?.RequireSignature) {
                        throw err;
                    }
                }
                const signedSnapshot: FrozenBlockSnapshot = snapshotContentHash
                    ? { ...snapshotBase, SnapshotContentHash: snapshotContentHash }
                    : snapshotBase;
                const frozenBlock: DocumentBlockSpec = {
                    ...block,
                    ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
                    ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
                    ...(resolvedViewName ? { ViewName: resolvedViewName } : {}),
                    ...(resolvedViewTypeId ? { ViewTypeID: resolvedViewTypeId } : {}),
                    ...(resolvedViewTypeName ? { ViewTypeName: resolvedViewTypeName } : {}),
                    ...(resolvedViewTypeOverride !== undefined ? { ViewTypeOverride: resolvedViewTypeOverride } : {}),
                    ...(resolvedDisplayState !== undefined ? { DisplayState: resolvedDisplayState } : {}),
                    ...(resolvedEmbedDisplayMode ? { EmbedDisplayMode: resolvedEmbedDisplayMode } : {}),
                    Mode: 'Frozen',
                    FrozenSnapshot: signedSnapshot
                };
                return frozenBlock;
            }))
        }));

        return StripTransientMediaUrlsFromExport({
            ...deck,
            Slides: nextSlides,
            UpdatedAt: frozenAt
        });
    }

    /**
     * Headlessly exports `deck` to ECMA-376 `.pptx` archive bytes (`NW-4`) with valid DrawingML theme/charts,
     * stripped XML control chars, hidden-slide filtering, and `4:3` / `16:9` aspect ratio support.
     */
    public ExportDeckToPptxBytes(deck: SlideDeckSpec, options?: SlideDeckPptxExportOptions): Uint8Array {
        const sanitizedDeck = StripTransientMediaUrlsFromExport(deck);
        const effectiveOptions: SlideDeckPptxExportOptions = {
            ...options,
            HostAdapter: options?.HostAdapter ?? this.GetHostAdapter(),
            SanitizeImageUrl: (raw) => this.SanitizeImageUrl(raw, MAX_STANDALONE_HTML_DATA_URI_CHARS)
        };
        const baseBytes = ExportDeckToPptxBytesInternal(sanitizedDeck, effectiveOptions);
        return AugmentPptxBytesWithVerifiedDiagramVectorsL0(
            baseBytes,
            sanitizedDeck,
            effectiveOptions,
            (slide, region, block, opts) => VerifyAndProjectFrozenBlockForExport(slide, region, block, opts),
        );
    }

    /**
     * Headlessly imports `.pptx` archive bytes into a normalized {@link SlideDeckSpec} (`NW-4`).
     * Embedded `ppt/media/brand-logo.png` logos up to `MAX_STANDALONE_HTML_DATA_URI_CHARS` (~5 MiB PNG)
     * are preserved on the returned deck spec; persisted JSON parsing (`ParseDeckSpec`) retains its 1 MiB cap.
     */
    public ImportDeckFromPptxBytes(pptxBytes: Uint8Array, fallbackTitle = 'Imported Presentation'): SlideDeckSpec {
        const parsed = ImportDeckFromPptxBytesInternal(pptxBytes, fallbackTitle);
        return this.normalizeDeckSpec(parsed, parsed.Title, parsed.DeckID, MAX_STANDALONE_HTML_DATA_URI_CHARS);
    }

    /**
     * Surgically patches an existing `.pptx` archive with updated deck text, speaker notes, slide
     * visibility, and native PowerPoint comments (in `'markup'` mode) while preserving untouched
     * slide masters, layouts, themes, media, animations (`<p:timing>`), charts, and SmartArt byte-for-byte.
     */
    public PatchDeckPptxBytes(
        originalPptxBytes: Uint8Array | ArrayBuffer,
        deck: SlideDeckSpec,
        options?: PptxPatchOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return GetDefaultPptxPatchAdapter().PatchPptxBytes(originalPptxBytes, deck, {
            ...options, HostAdapter: options?.HostAdapter ?? this.GetHostAdapter()
        });
    }

    /**
     * Extracts native PowerPoint comments (`ppt/comments/commentN.xml` + `ppt/commentAuthors.xml`)
     * from a `.pptx` archive into structured anchored comment items.
     */
    public ImportDeckCommentsFromPptxBytes(pptxBytes: Uint8Array | ArrayBuffer): OfficeAnchoredCommentItem[] {
        return GetDefaultPptxPatchAdapter().ParsePptxComments(pptxBytes);
    }

    /**
     * Executes all live MJ blocks across every slide region in `deck` for `user` (`Accept #2` & `Accept #5`).
     */
    public async ExecuteDeckLiveBlocks(
        deck: SlideDeckSpec,
        provider: SlideDeckHostProvider,
        user: SlideDeckHostUser
    ): Promise<Record<string, DocumentBlockExecutionResult>> {
        const host = this.GetHostAdapter();
        const results: Record<string, DocumentBlockExecutionResult> = Object.create(null);
        const counts = IndexSlideBlockOccurrences(deck);
        for (const slide of deck.Slides) {
            for (const region of slide.Regions) {
                for (const block of GetSlideRegionBlocks(region)) {
                    // Retain the public result lookup for unambiguous live calls only.
                    const key = block.Mode === 'Live' && counts.get(block.BlockID) === 1
                        ? block.BlockID : SlideBlockOccurrenceKey(slide, region, block);
                    results[key] = host?.ExecuteDocumentBlock ? await host.ExecuteDocumentBlock(block, user, provider) : {
                        BlockID: block.BlockID, Kind: block.Kind, Mode: block.Mode, Success: false,
                        ErrorMessage: 'SlideDeckEngine.ExecuteDeckLiveBlocks requires a configured SlideDeckHostAdapter with ExecuteDocumentBlock.',
                        Columns: [], Rows: [], TotalRowCount: 0
                    };
                }
            }
        }
        return results;
    }

    /**
     * Extracts the {@link DocumentBlockSpec} from a {@link SlideRegionSpec} if the region hosts an MJ block.
     */
    public ExtractRegionBlockSpec(region: SlideRegionSpec): DocumentBlockSpec | null {
        const block = region.BlockSpec ?? this.parseFirstBlockFromMarkdown(region.MarkdownContent ?? '');
        return block ? ResolveSlideBlockOptions(region, block) : null;
    }

    private parseFirstBlockFromMarkdown(markdown: string): DocumentBlockSpec | null {
        const segments = ParseDocumentBlocks(markdown ?? '');
        for (const seg of segments) {
            if (seg.Type === 'mj-block' && seg.BlockSpec) {
                return seg.BlockSpec;
            }
        }
        return null;
    }

    /**
     * Builds a structured outline summary of `deck` for agent perception (`SlideDeckToolLibrary`)
     * and slide sorter inspection.
     */
    public BuildDeckOutline(deck: SlideDeckSpec): SlideDeckOutlineSummary {
        return {
            DeckID: deck.DeckID,
            Title: deck.Title,
            AspectRatio: deck.AspectRatio,
            ThemeName: deck.Theme.Name,
            ThemeID: deck.Theme.ThemeID,
            SlideCount: deck.Slides.length,
            Slides: deck.Slides.map((slide) => {
                const blockIds: string[] = [];
                for (const r of slide.Regions) {
                    const b = this.ExtractRegionBlockSpec(r);
                    if (b) {
                        blockIds.push(b.BlockID);
                    }
                }
                return {
                    SlideID: slide.SlideID,
                    SlideNumber: slide.SlideNumber,
                    Layout: slide.Layout,
                    Title: slide.Title,
                    Subtitle: slide.Subtitle,
                    RegionIDs: slide.Regions.map((r) => r.RegionID),
                    EmbeddedBlockIDs: blockIds,
                    HasSpeakerNotes: Boolean(slide.SpeakerNotes && slide.SpeakerNotes.trim().length > 0),
                    Hidden: Boolean(slide.Hidden)
                };
            })
        };
    }

    private mergeOrCreateRegion(
        existing: SlideRegionSpec | undefined,
        fallback: SlideRegionSpec
    ): SlideRegionSpec {
        if (!existing) {
            return { ...fallback };
        }
        return {
            ...fallback,
            ...existing,
            RegionID: fallback.RegionID,
            Label: fallback.Label,
            MarkdownContent: existing.MarkdownContent || fallback.MarkdownContent
        };
    }

    private cloneSlide(slide: SlideSpec): SlideSpec {
        return {
            ...slide,
            Regions: slide.Regions.map((r) => ({
                ...r,
                BlockSpec: r.BlockSpec ? { ...r.BlockSpec } : undefined
            }))
        };
    }

    private mintUniqueSlideId(existingSlides: ReadonlyArray<SlideSpec>, requestedId?: string): string {
        const existingLower = new Set(existingSlides.map((s) => s.SlideID.toLowerCase()));
        if (requestedId && requestedId.trim().length > 0 && !existingLower.has(requestedId.trim().toLowerCase())) {
            return requestedId.trim();
        }
        let candidate = `slide-${GenerateSlideUuid()}`;
        while (existingLower.has(candidate.toLowerCase())) {
            candidate = `slide-${GenerateSlideUuid()}`;
        }
        return candidate;
    }

    private collectDeckBlockIds(slides: ReadonlyArray<SlideSpec>): Set<string> {
        const used = new Set<string>();
        for (const slide of slides) {
            for (const region of slide.Regions) {
                if (region.BlockSpec?.BlockID) {
                    used.add(region.BlockSpec.BlockID.toLowerCase());
                }
                const segments = ParseDocumentBlocks(region.MarkdownContent ?? '');
                for (const seg of segments) {
                    if (seg.Type === 'mj-block' && seg.BlockSpec?.BlockID) {
                        used.add(seg.BlockSpec.BlockID.toLowerCase());
                    }
                }
            }
        }
        return used;
    }

    private cloneRegionWithFreshBlockIds(region: SlideRegionSpec, usedBlockIds: Set<string>): SlideRegionSpec {
        const mintBlockId = (): string => {
            let next = `blk-${GenerateSlideUuid()}`;
            while (usedBlockIds.has(next.toLowerCase())) {
                next = `blk-${GenerateSlideUuid()}`;
            }
            usedBlockIds.add(next.toLowerCase());
            return next;
        };

        return MapSlideRegionBlocks(structuredClone(region), block => ({ ...block, BlockID: mintBlockId() }));
    }

    private renumberSlides(slides: SlideSpec[]): SlideSpec[] {
        return slides.map((s, idx) => ({
            ...s,
            SlideNumber: idx + 1
        }));
    }

    private normalizeDeckSpec(
        raw: Partial<SlideDeckSpec>,
        fallbackTitle?: string,
        fallbackDeckId?: string,
        maxLogoDataUriChars: number = MAX_BRAND_IMAGE_URL_CHARS
    ): SlideDeckSpec {
        const defaultTheme = SLIDE_DECK_THEME_PRESETS[0];
        const rawSlides = Array.isArray(raw.Slides) ? raw.Slides : [];

        const normalizedSlides: SlideSpec[] = rawSlides.map((item, idx) => {
            const s: Partial<SlideSpec> = item ?? {};
            const layout = s.Layout && IsSlideLayoutKind(s.Layout) ? s.Layout : 'TitleAndBody';
            const rawRegions = Array.isArray(s.Regions) && s.Regions.length > 0
                ? s.Regions.map((row, rIdx) => {
                      const r: Partial<SlideRegionSpec> = row ?? {};
                      const content = scalarText(r.MarkdownContent);
                      const blockSpec = typeof r.BlockSpec?.BlockID === 'string' && typeof r.BlockSpec.Kind === 'string'
                          ? r.BlockSpec : (this.parseFirstBlockFromMarkdown(content ?? '') || undefined);
                      return {
                          ...ReadEmbeddingInstanceOptions(r),
                          Visual: NormalizeSlideRegionVisual(r.Visual),
                          RegionID: sanitizeOptionalString(r.RegionID) || `region-${rIdx + 1}`,
                          Label: scalarText(r.Label) ?? `Region ${rIdx + 1}`,
                          Kind: blockSpec ? ('mj-block' as const) : (choice<SlideRegionKind>(r.Kind, ['rich-text','mj-block','quote','big-number','image','table','callout']) ?? 'rich-text'),
                          MarkdownContent:
                              content ??
                              (blockSpec
                                  ? SerializeDocumentBlock(blockSpec)
                                  : ''),
                          BlockSpec: blockSpec,
                          BigNumberValue: scalarText(r.BigNumberValue),
                          BigNumberLabel: scalarText(r.BigNumberLabel),
                          BigNumberDelta: scalarText(r.BigNumberDelta),
                          QuoteAttribution: scalarText(r.QuoteAttribution),
                          CalloutTone: r.CalloutTone,
                          ImageUrl: this.SanitizeImageUrl(r.ImageUrl, maxLogoDataUriChars),
                          ImageAlt: scalarText(r.ImageAlt),
                          Locked: r.Locked,
                          LockedByUserID: r.LockedByUserID,
                          AllowEditors: r.AllowEditors,
                          RevealStep: typeof r.RevealStep === 'number' && r.RevealStep >= 0 ? r.RevealStep : undefined
                      };
                  })
                : this.BuildRegionsForLayout(layout);

            return {
                SlideID: sanitizeOptionalString(s.SlideID) || `slide-${idx + 1}`,
                SlideNumber: idx + 1,
                Layout: layout,
                Visual: NormalizeSlideVisual(s.Visual),
                Title: scalarText(s.Title) ?? `Slide ${idx + 1}`,
                Subtitle: scalarText(s.Subtitle),
                Regions: normalizedSlidesRegions(rawRegions),
                SpeakerNotes: scalarText(s.SpeakerNotes) ?? '',
                Transition: choice<SlideTransitionKind>(s.Transition, ['fade','slide','zoom','none']) ?? 'fade',
                Hidden: Boolean(s.Hidden),
                Locked: s.Locked,
                LockedByUserID: s.LockedByUserID,
                AllowEditors: s.AllowEditors
            };
        });

        return {
            SchemaVersion: '1.0',
            DeckID: scalarText(raw.DeckID) || fallbackDeckId || 'deck-1',
            Title: scalarText(raw.Title) || fallbackTitle || 'Presentation',
            Subtitle: scalarText(raw.Subtitle),
            AspectRatio: raw.AspectRatio === '4:3' ? '4:3' : '16:9',
            Theme: raw.Theme
                ? {
                      ThemeID: scalarText(raw.Theme.ThemeID) || defaultTheme.ThemeID,
                      Name: scalarText(raw.Theme.Name) || defaultTheme.Name,
                      PrimaryColor: this.SanitizeCssValue(raw.Theme.PrimaryColor, defaultTheme.PrimaryColor),
                      AccentColor: this.SanitizeCssValue(raw.Theme.AccentColor, defaultTheme.AccentColor),
                      BackgroundColor: this.SanitizeCssValue(raw.Theme.BackgroundColor, defaultTheme.BackgroundColor),
                      SurfaceColor: this.SanitizeCssValue(raw.Theme.SurfaceColor, defaultTheme.SurfaceColor),
                      TextColor: this.SanitizeCssValue(raw.Theme.TextColor, defaultTheme.TextColor),
                      MutedTextColor: this.SanitizeCssValue(raw.Theme.MutedTextColor, defaultTheme.MutedTextColor),
                      HeadingFont: this.SanitizeCssValue(raw.Theme.HeadingFont, defaultTheme.HeadingFont),
                      BodyFont: this.SanitizeCssValue(raw.Theme.BodyFont, defaultTheme.BodyFont),
                      BrandSeedSource: scalarText(raw.Theme.BrandSeedSource),
                      SecondaryGradientColor: raw.Theme.SecondaryGradientColor
                          ? this.SanitizeCssValue(raw.Theme.SecondaryGradientColor, defaultTheme.SurfaceColor)
                          : undefined,
                      BackgroundStyle: raw.Theme.BackgroundStyle,
                      CardRadiusPx:
                          typeof raw.Theme.CardRadiusPx === 'number'
                              ? Math.max(0, Math.min(32, raw.Theme.CardRadiusPx))
                              : undefined,
                      CardElevation: raw.Theme.CardElevation,
                      BrandKitID: sanitizeOptionalString(raw.Theme.BrandKitID),
                      BrandKitVersionID: sanitizeOptionalString(raw.Theme.BrandKitVersionID),
                      BrandName: sanitizeOptionalString(raw.Theme.BrandName),
                      LogoAssetID: sanitizeOptionalString(raw.Theme.LogoAssetID),
                      LogoVariants: raw.Theme.LogoVariants ? {
                          ForDarkSurface: this.SanitizeImageUrl(raw.Theme.LogoVariants.ForDarkSurface, maxLogoDataUriChars),
                          ForLightSurface: this.SanitizeImageUrl(raw.Theme.LogoVariants.ForLightSurface, maxLogoDataUriChars)
                      } : undefined,
                      LogoDataUri: SanitizeRasterDataUri(this.SanitizeImageUrl(raw.Theme.LogoDataUri, maxLogoDataUriChars))
                  }
                : { ...defaultTheme },
            Master: {
                HeaderText: scalarText(raw.Master?.HeaderText) ?? '',
                FooterText: scalarText(raw.Master?.FooterText) ?? '',
                ShowSlideNumbers: typeof raw.Master?.ShowSlideNumbers === 'boolean' ? raw.Master.ShowSlideNumbers : true,
                ShowDate: typeof raw.Master?.ShowDate === 'boolean' ? raw.Master.ShowDate : true,
                OrganizationName: scalarText(raw.Master?.OrganizationName) ?? 'MemberJunction',
                LogoUrl: this.SanitizeImageUrl(raw.Master?.LogoUrl),
                BrandKitID: sanitizeOptionalString(raw.Master?.BrandKitID),
                BrandKitVersionID: sanitizeOptionalString(raw.Master?.BrandKitVersionID),
                LegalFooterText: sanitizeOptionalString(raw.Master?.LegalFooterText)
            },
            Slides: normalizedSlides.length > 0 ? normalizedSlides : this.CreateDefaultDeck(fallbackTitle, fallbackDeckId).Slides,
            UpdatedAt: scalarText(raw.UpdatedAt) || new Date().toISOString()
        };
    }
}

/**
 * Maximum base64 data URI string length allowed for transient export-time offline assets
 * (5 MiB binary ≈ 6.67 MiB base64, plus MIME prefix headroom).
 */
export const MAX_STANDALONE_HTML_DATA_URI_CHARS = 7_000_000;

/**
 * Result of verifying a frozen block's authenticity/host-binding and projecting it through viewer FLS.
 */
export interface FrozenBlockExportVerificationResult {
    HasSnapshot: boolean;
    Verified: boolean;
    FlsAllowed: boolean;
    FlsScrubbedColumns: boolean;
    Snapshot?: FrozenBlockSnapshot;
}

/**
 * Options for verifying and FLS-projecting a frozen block during HTML/PPTX/media export.
 */
export interface FrozenBlockExportVerificationOptions {
    /** Explicit refusals take precedence over local and remote verification. */
    DeniedBlockIds?: ReadonlySet<string>;
    RestrictedBlockIds?: ReadonlySet<string>;
    ScrubbedBlockIds?: ReadonlySet<string>;
    /** Per-export projection decisions, bound to both occurrence and exact projected payload. */
    ProjectedSnapshotKeys?: ReadonlySet<string>;
    ProjectFrozenSnapshotForViewer?: (block: DocumentBlockSpec) => FrozenSnapshotViewerProjection;
    /** Guest decisions keyed by slide, region and block ID. */
    VerifiedBlockIds?: ReadonlySet<string>;
    VerifiedSnapshotKeys?: ReadonlySet<string>;
    HostArtifactID?: string | null;
    ContextUser?: SlideDeckHostUser | null;
    Provider?: SlideDeckHostProvider | null;
    HostAdapter?: SlideDeckHostAdapter | null;
    PreProjectedBlockIds?: ReadonlySet<string>;
}

/**
 * Verifies a block's `FrozenSnapshot` authenticity/host binding and projects it through viewer-scoped
 * FLS fail-closed. Shared by `BuildStandaloneHtmlDeck` and `SlideDeckExportService` so HTML rendering
 * and raster/media export cannot drift.
 */
export function VerifyAndProjectFrozenBlockForExport(
    slide: SlideSpec,
    region: SlideRegionSpec,
    block: DocumentBlockSpec,
    options: FrozenBlockExportVerificationOptions | undefined
): FrozenBlockExportVerificationResult {
    const rawSnap = block.FrozenSnapshot;
    const refused = { HasSnapshot: true, Verified: false, FlsAllowed: false, FlsScrubbedColumns: false };
    if (!HasValidBlockIdentity(block, options?.HostArtifactID)) return refused;
    const occurrence = SlideBlockOccurrenceKey(slide, region, block);
    if (!rawSnap && (options?.DeniedBlockIds?.has(occurrence) || options?.RestrictedBlockIds?.has(occurrence))) {
        return { HasSnapshot: true, Verified: !!options.RestrictedBlockIds?.has(occurrence), FlsAllowed: false, FlsScrubbedColumns: true };
    }
    if (!rawSnap) {
        return { HasSnapshot: false, Verified: false, FlsAllowed: true, FlsScrubbedColumns: false };
    }
    const host = options?.HostArtifactID?.trim();
    if (options?.DeniedBlockIds?.has(occurrence) || block.Mode !== 'Frozen' || rawSnap.SecurityWarningAcknowledged !== true ||
        (typeof rawSnap === 'object' && 'SnapshotVerified' in rawSnap && rawSnap.SnapshotVerified === false) ||
        typeof rawSnap.FrozenByUserID !== 'string' || !rawSnap.FrozenByUserID.trim() ||
        !Array.isArray(rawSnap.Columns) || !Array.isArray(rawSnap.Rows) ||
        rawSnap.Columns.some(column => typeof column?.Name !== 'string') ||
        rawSnap.Rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)) ||
        (host && rawSnap.Binding?.ArtifactID && !UuidsEqual(host, rawSnap.Binding.ArtifactID))) return refused;

    // A guest grant cannot identify two same-ID directives within a region.
    const canonical = BuildFrozenSnapshotCacheKey(block, host);
    if (options?.RestrictedBlockIds?.has(occurrence)) return { ...refused, Verified: true };
    const isProtectedDiagram = IsProtectedDiagramArtifactBlock(block);
    const isPreProjectedLiveProtectedDiagram = Boolean(
        isProtectedDiagram &&
        options?.PreProjectedBlockIds?.has(occurrence) &&
        !options?.DeniedBlockIds?.has(occurrence)
    );
    const hasServerVerifiedProtectedKey = Boolean(
        isProtectedDiagram &&
        host &&
        options?.VerifiedSnapshotKeys?.has(canonical) &&
        rawSnap.SecurityWarningAcknowledged === true &&
        typeof rawSnap.SnapshotContentHash === 'string' &&
        rawSnap.SnapshotContentHash.startsWith('hmac-sha256:') &&
        Boolean(rawSnap.Binding?.ArtifactID && UuidsEqual(host, rawSnap.Binding.ArtifactID)) &&
        rawSnap.Columns.length === 0 &&
        rawSnap.Rows.length === 0 &&
        rawSnap.TotalRowCount === 0 &&
        Boolean(block.ArtifactID?.trim()) &&
        Boolean(typeof block.VersionID === 'string' && block.VersionID.trim()) &&
        Boolean(typeof block.PageID === 'string' && block.PageID.trim())
    );
    if (isProtectedDiagram && !host && !isPreProjectedLiveProtectedDiagram) {
        return refused;
    }
    const approved = isProtectedDiagram
        ? isPreProjectedLiveProtectedDiagram || hasServerVerifiedProtectedKey || VerifyProtectedDiagramFrozenBlock(block, host).Valid
        : host
            ? options?.VerifiedSnapshotKeys?.has(canonical)
            : options?.VerifiedBlockIds || options?.VerifiedSnapshotKeys
                ? options.VerifiedBlockIds?.has(occurrence) && IsUniqueSlideBlock(slide, region, block)
                : ValidateFrozenBlockSnapshot(rawSnap, undefined, BuildBlockIdentityBinding(block)).Valid;
    if (!approved) return refused;
    if (options?.ProjectedSnapshotKeys?.has(`${occurrence}:${canonical}`)) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: true,
            FlsScrubbedColumns: !!options.ScrubbedBlockIds?.has(occurrence), Snapshot: rawSnap };
    }

    if (isProtectedDiagram && (hasServerVerifiedProtectedKey || isPreProjectedLiveProtectedDiagram)) {
        const leafType =
            NormalizeProtectedDiagramLeafType(rawSnap.ArtifactTypeSnapshot ?? block.ArtifactType) ?? 'Diagram';
        const rawContent = (rawSnap.ArtifactContentSnapshot ?? '').trim();
        if (!rawContent) {
            return refused;
        }
        const preValidated = ValidateProjectedFrozenDiagramScene(rawContent, {
            SourceType: leafType,
            SourceArtifactID: block.ArtifactID || undefined,
            SourceVersionID: hasServerVerifiedProtectedKey ? (block.VersionID ?? undefined) : undefined,
            PageID: block.PageID ?? undefined,
        });
        let safeScene = preValidated.Valid && preValidated.Scene ? preValidated.Scene : null;
        if (!safeScene && isPreProjectedLiveProtectedDiagram) {
            try {
                safeScene = ProjectDiagramForFreeze(rawContent, {
                    SourceType: leafType,
                    SourceArtifactID: block.ArtifactID || block.BlockID,
                    SourceVersionID: block.VersionID || 'live-viewer-version',
                    PageID: block.PageID ?? null,
                    Appearance: 'light',
                    Title: block.Title || region.Label,
                });
            } catch {
                safeScene = null;
            }
        }
        if (!safeScene) {
            // Preserve offline legacy rasterized-image live blocks (no host/user/provider, e.g.
            // explicit RasterizedImagesByBlockId in standalone HTML) without ever treating them
            // as verified vector scenes (AugmentPptxBytesWithVerifiedDiagramVectorsL0 still requires
            // a valid ProjectedFrozenDiagramScene).
            if (
                isPreProjectedLiveProtectedDiagram &&
                !host &&
                !options?.ContextUser &&
                !options?.Provider &&
                !options?.ProjectFrozenSnapshotForViewer &&
                options?.VerifiedBlockIds?.has(occurrence)
            ) {
                return { HasSnapshot: true, Verified: true, FlsAllowed: true, FlsScrubbedColumns: false, Snapshot: rawSnap };
            }
            return refused;
        }
        return {
            HasSnapshot: true,
            Verified: true,
            FlsAllowed: true,
            FlsScrubbedColumns: false,
            Snapshot: {
                ...rawSnap,
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContentSnapshot: JSON.stringify(safeScene),
                ArtifactTypeSnapshot: safeScene.SourceType,
            },
        };
    }

    const skipOfflineLiveProjection = Boolean(
        !isProtectedDiagram &&
        options?.PreProjectedBlockIds?.has(occurrence) && !options.ContextUser && !options.Provider && !options.ProjectFrozenSnapshotForViewer
    );
    if (skipOfflineLiveProjection) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: true, FlsScrubbedColumns: false, Snapshot: rawSnap };
    }

    const flsProjection = options?.ProjectFrozenSnapshotForViewer?.(block) ?? ProjectSlideFrozenSnapshotForViewer(
        block,
        options?.ContextUser ?? null,
        options?.Provider,
        options?.HostAdapter,
        host
    );
    if (!flsProjection.Allowed || !flsProjection.Snapshot) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: false, FlsScrubbedColumns: false };
    }
    const rawColCount = rawSnap.Columns.length;
    const projectedColCount = Array.isArray(flsProjection.Columns) ? flsProjection.Columns.length : 0;
    if (!Array.isArray(flsProjection.Columns) || !Array.isArray(flsProjection.Rows) || (rawColCount > 0 && projectedColCount === 0)) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: false, FlsScrubbedColumns: true };
    }
    const allowed = new Set(flsProjection.Columns.map(column => column.Name));
    const rows = flsProjection.Rows.map(row => Object.fromEntries(Object.entries(row).filter(([name]) => allowed.has(name))));
    return {
        HasSnapshot: true,
        Verified: true,
        FlsAllowed: true,
        FlsScrubbedColumns: rawSnap.Columns.some(column => !allowed.has(column.Name)) || !!options?.ScrubbedBlockIds?.has(occurrence),
        Snapshot: { ...flsProjection.Snapshot, Columns: flsProjection.Columns, Rows: rows }
    };
}

/**
 * Checks whether `bytes` starts with the PNG 4-byte file signature (`89 50 4E 47`).
 */
export function HasPngSignature(bytes: Uint8Array): boolean {
    return (
        bytes.byteLength >= 4 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47
    );
}

/**
 * Checks whether `raw` is a syntactically valid `data:image/png;base64,...` URI whose decoded
 * bytes begin with the PNG magic signature.
 */
export function HasValidPngDataUri(raw: string | undefined | null): boolean {
    return HasValidPngDataUriInternal(raw);
}

interface StandaloneHtmlThemeTokens {
    Primary: string;
    Accent: string;
    Background: string;
    Surface: string;
    Text: string;
    Muted: string;
    HeadingFont: string;
    BodyFont: string;
    CardRadiusPx: number;
    SecondaryGradient: string;
    BackgroundStyle: SlideBackgroundStyle;
    CardElevation: SlideCardElevation;
}

function scalarText(value: string | number | boolean | null | undefined): string | undefined {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
}

function sanitizeOptionalString(raw: string | undefined | null): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function filterNonEmptyStrings(values: ReadonlyArray<unknown> | undefined | null): string[] {
    if (!Array.isArray(values)) {
        return [];
    }
    const out: string[] = [];
    for (const item of values) {
        if (typeof item === 'string' && item.trim().length > 0) {
            out.push(item.trim());
        }
    }
    return out;
}

function clearBrandKitFromMaster(
    master: SlideMasterSpec,
    previousTheme: SlideDeckThemeSpec | undefined,
    orgNameOverride?: string
): SlideMasterSpec {
    const hadBrandKitMaster = Boolean(master?.BrandKitID?.trim());
    const prevLegalFooter = master?.LegalFooterText?.trim() ?? '';
    const existingFooter = master?.FooterText?.trim() ?? '';
    const footerCameFromPrevBrandKit =
        hadBrandKitMaster && prevLegalFooter.length > 0 && existingFooter.toLowerCase() === prevLegalFooter.toLowerCase();
    const prevBrandName = previousTheme?.BrandName?.trim() ?? '';
    const existingOrg = master?.OrganizationName?.trim() ?? '';
    const orgCameFromPrevBrandKit =
        hadBrandKitMaster && prevBrandName.length > 0 && existingOrg.toLowerCase() === prevBrandName.toLowerCase();

    return {
        ...master,
        BrandKitID: undefined,
        BrandKitVersionID: undefined,
        LegalFooterText: undefined,
        ...(footerCameFromPrevBrandKit ? { FooterText: '' } : {}),
        ...(hadBrandKitMaster ? { LogoUrl: undefined } : {}),
        ...(orgNameOverride
            ? { OrganizationName: orgNameOverride }
            : orgCameFromPrevBrandKit
              ? { OrganizationName: 'MemberJunction' }
              : {})
    };
}

/** Linear O(n) HTML character escaper for text nodes and attribute values. */
function escapeHtmlLinear(raw: string | undefined | null): string {
    const str = String(raw ?? '');
    let out = '';
    let lastIdx = 0;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        let rep = '';
        if (ch === 38) rep = '&amp;'; // &
        else if (ch === 60) rep = '&lt;'; // <
        else if (ch === 62) rep = '&gt;'; // >
        else if (ch === 34) rep = '&quot;'; // "
        else if (ch === 39) rep = '&#39;'; // '
        if (rep) {
            if (i > lastIdx) {
                out += str.slice(lastIdx, i);
            }
            out += rep;
            lastIdx = i + 1;
        }
    }
    return lastIdx === 0 ? str : out + str.slice(lastIdx);
}

/** Linear O(n) JSON serializer safe inside `<script>` tags (prevents `</script>` and line-separator breakouts). */
function escapeInlineJsonLinear(payload: unknown): string {
    const json = JSON.stringify(payload);
    let out = '';
    let lastIdx = 0;
    for (let i = 0; i < json.length; i++) {
        const ch = json.charCodeAt(i);
        let rep = '';
        if (ch === 60) rep = '\\u003c'; // <
        else if (ch === 62) rep = '\\u003e'; // >
        else if (ch === 38) rep = '\\u0026'; // &
        else if (ch === 0x2028) rep = '\\u2028';
        else if (ch === 0x2029) rep = '\\u2029';
        if (rep) {
            if (i > lastIdx) {
                out += json.slice(lastIdx, i);
            }
            out += rep;
            lastIdx = i + 1;
        }
    }
    return lastIdx === 0 ? json : out + json.slice(lastIdx);
}

function buildStandaloneHtmlStyles(tokens: StandaloneHtmlThemeTokens, aspectRatio: '16:9' | '4:3'): string {
    const aspectCss = aspectRatio === '4:3' ? '4 / 3' : '16 / 9';
    return [
        ':root {',
        `  --deck-primary: ${tokens.Primary};`,
        `  --deck-accent: ${tokens.Accent};`,
        `  --overview-ink: ${SelectReadableInk('#1e293b', [tokens.Accent, '#f8fafc'])};`,
        `  --deck-bg: ${tokens.Background};`,
        `  --deck-surface: ${tokens.Surface};`,
        `  --deck-text: ${tokens.Text};`,
        `  --deck-muted: ${tokens.Muted};`,
        `  --deck-heading-font: ${tokens.HeadingFont};`,
        `  --deck-body-font: ${tokens.BodyFont};`,
        `  --deck-radius: ${tokens.CardRadiusPx}px;`,
        `  --deck-secondary-gradient: ${tokens.SecondaryGradient};`,
        '}',
        '* { box-sizing: border-box; }',
        'html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0b1020; color: var(--deck-text); font-family: var(--deck-body-font), system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }',
        BuildSlideSceneStyles({ Mode: 'offline' }),
        '.deck-viewport { width: 100%; height: calc(100% - 54px); display: grid; place-items: center; }',
        ':fullscreen .deck-viewport { height: 100%; } :fullscreen .deck-hud { display: none; }',
        `.deck-stage-shell, .deck-miniature { position: relative; overflow: hidden; aspect-ratio: ${aspectCss}; }`,
        '.deck-slide { position: absolute; inset: 0; display: none; }',
        '.deck-slide.is-active { display: block; }',
        '.deck-slide .mj-slide-scene { transform: scale(var(--scale, 1)); }',
        '.deck-miniature { display:block; width:100%; pointer-events:none; }',
        '.deck-miniature .mj-slide-scene { position:absolute; inset:0; }',
        /* Presenter HUD, Notes drawer, Overview modal */
        '.deck-hud { position: fixed; left: 0; right: 0; bottom: 0; height: 54px; background: rgba(11, 16, 32, 0.94); color: #e2e8f0; border-top: 1px solid rgba(148, 163, 184, 0.2); display: flex; flex-direction: column; z-index: 40; }',
        '.deck-progress-track { width: 100%; height: 3px; background: rgba(148, 163, 184, 0.25); }',
        '.deck-progress-fill { height: 100%; background: linear-gradient(90deg, var(--deck-primary), var(--deck-accent)); transition: width 0.2s ease; }',
        '.deck-hud-row { flex: 1; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; gap: 12px; }',
        '.deck-hud-group { display: flex; align-items: center; gap: 8px; }',
        '.deck-hud-title { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40vw; color: #f8fafc; }',
        '.deck-hud-counter { font-size: 13px; font-variant-numeric: tabular-nums; min-width: 56px; text-align: center; }',
        '.deck-hud-btn { background: rgba(255, 255, 255, 0.08); color: #f8fafc; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }',
        '.deck-hud-btn:hover { background: rgba(255, 255, 255, 0.18); }',
        '.deck-notes-drawer { position: fixed; right: 18px; bottom: 68px; width: min(460px, calc(100vw - 36px)); max-height: 36vh; background: rgba(15, 23, 42, 0.96); color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 12px; padding: 14px 16px; overflow: auto; z-index: 50; box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45); }',
        '.deck-notes-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; font-size: 13px; }',
        '.deck-notes-body { font-size: 14px; line-height: 1.5; white-space: pre-wrap; color: #cbd5e1; }',
        '.deck-overview-modal { position: fixed; inset: 0; background: rgba(2, 6, 23, 0.82); display: flex; align-items: center; justify-content: center; padding: 24px; z-index: 60; }',
        '.deck-overview-modal[hidden], .deck-notes-drawer[hidden] { display: none; }',
        '.deck-overview-panel { width: min(960px, 100%); max-height: 84vh; background: #0f172a; color: #f8fafc; border-radius: 14px; border: 1px solid rgba(148, 163, 184, 0.3); padding: 18px; display: flex; flex-direction: column; gap: 14px; }',
        '.deck-overview-header { display: flex; align-items: center; justify-content: space-between; }',
        '.deck-overview-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; overflow: auto; }',
        '.deck-overview-card { text-align: left; background: #1e293b; color: #f8fafc; border: 2px solid transparent; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 6px; cursor: pointer; }',
        '.deck-overview-card.is-current { border-color: var(--overview-ink); }',
        '.deck-overview-num { font-size: 11px; font-weight: 700; color: var(--overview-ink); }',
        '.deck-overview-title { font-size: 14px; font-weight: 600; line-height: 1.3; }',
        '.deck-overview-layout { font-size: 11px; color: #94a3b8; }',
        /* Crisp @media print slide-per-page handout layout */
        `@page { size: ${aspectRatio === '4:3' ? '720pt 540pt' : '960pt 540pt'}; margin: 0; }`,
        '@media print {',
        '  html, body { overflow: visible; height: auto; background: var(--deck-bg); }',
        '  .deck-hud, .deck-notes-drawer, .deck-overview-modal { display: none !important; }',
        '  .deck-viewport, .deck-stage-shell { display: block; width: auto !important; height: auto !important; aspect-ratio: auto; overflow: visible; }',
        '  .deck-slide { position: relative; display: block; break-after: page; }',
        '  .deck-slide .mj-slide-scene { transform: none; }',
        '  .deck-slide:last-child { page-break-after: auto; break-after: auto; }',
        '}'
    ].join('\n');
}

function buildStandaloneHtmlPresenterScript(): string {
    return [
        '(function () {',
        '  var metaEl = document.getElementById("mj-deck-meta");',
        '  var meta = { Slides: [], IncludeSpeakerNotes: true };',
        '  try { if (metaEl && metaEl.textContent) { meta = JSON.parse(metaEl.textContent); } } catch (e) {}',
        '  var slides = Array.prototype.slice.call(document.querySelectorAll("#mj-deck-viewport .deck-stage-shell > .deck-slide"));',
        '  var total = slides.length;',
        '  var current = 0;',
        '  var counterEl = document.getElementById("mj-slide-counter");',
        '  var progressEl = document.getElementById("mj-progress-fill");',
        '  var notesDrawer = document.getElementById("mj-notes-drawer");',
        '  var notesBody = document.getElementById("mj-notes-body");',
        '  var overviewModal = document.getElementById("mj-overview-modal");',
        '  var overviewCards = Array.prototype.slice.call(document.querySelectorAll(".deck-overview-card"));',
        '  var btnPrev = document.getElementById("mj-btn-prev");',
        '  var btnNext = document.getElementById("mj-btn-next");',
        '  var btnNotes = document.getElementById("mj-btn-notes");',
        '  var btnNotesClose = document.getElementById("mj-notes-close");',
        '  var btnOverview = document.getElementById("mj-btn-overview");',
        '  var btnOverviewClose = document.getElementById("mj-overview-close");',
        '  var btnFullscreen = document.getElementById("mj-btn-fullscreen");',
        '  var viewport = document.getElementById("mj-deck-viewport");',
        '  var shell = viewport.querySelector(".deck-stage-shell");',
        '  var width = meta.AspectRatio === "4:3" ? 960 : 1280;',
        '  function resize() {',
        '    var scale = Math.min(viewport.clientWidth / width, viewport.clientHeight / 720);',
        '    shell.style.width = (scale * width) + "px"; shell.style.height = (scale * 720) + "px";',
        '    shell.style.setProperty("--scale", String(scale));',
        '    if (!overviewModal.hidden) overviewCards.forEach(function (card, index) {',
        '      var slot = card.querySelector(".deck-miniature");',
        '      if (!slot.firstChild) {',
        '        var miniature = slides[index].querySelector(".mj-slide-scene").cloneNode(true);',
        '        miniature.dataset.mode = "thumbnail";',
        '        miniature.querySelectorAll("[id]").forEach(function(el){ el.removeAttribute("id"); });',
        '        slot.appendChild(miniature);',
        '      }',
        '      slot.firstChild.style.transform = "scale(" + slot.clientWidth / width + ")";',
        '    });',
        '  }',
        '  window.addEventListener("resize", resize);',
        '  document.addEventListener("fullscreenchange", resize);',
        '  resize();',
        '  function showSlide(index) {',
        '    if (total === 0) { return; }',
        '    current = Math.max(0, Math.min(total - 1, index));',
        '    for (var i = 0; i < total; i++) {',
        '      slides[i].classList.toggle("is-active", i === current);',
        '    }',
        '    for (var j = 0; j < overviewCards.length; j++) {',
        '      overviewCards[j].classList.toggle("is-current", j === current);',
        '    }',
        '    if (counterEl) { counterEl.textContent = (current + 1) + " / " + total; }',
        '    if (progressEl) { progressEl.style.width = Math.round(((current + 1) / total) * 100) + "%"; }',
        '    if (notesBody) {',
        '      var noteMeta = meta.Slides && meta.Slides[current] ? meta.Slides[current].SpeakerNotes : "";',
        '      notesBody.textContent = noteMeta || "No speaker notes for this slide.";',
        '    }',
        '    try { history.replaceState(null, "", "#slide-" + (current + 1)); } catch (e) {}',
        '  }',
        '  function toggleNotes(forceState) {',
        '    if (!notesDrawer) { return; }',
        '    var open = typeof forceState === "boolean" ? forceState : notesDrawer.hidden;',
        '    notesDrawer.hidden = !open;',
        '  }',
        '  function toggleOverview(forceState) {',
        '    if (!overviewModal) { return; }',
        '    var open = typeof forceState === "boolean" ? forceState : overviewModal.hidden;',
        '    overviewModal.hidden = !open;',
        '    if (open) resize();',
        '  }',
        '  function toggleFullscreen() {',
        '    if (!document.fullscreenElement) {',
        '      if (document.documentElement.requestFullscreen) { document.documentElement.requestFullscreen().catch(function () {}); }',
        '    } else if (document.exitFullscreen) {',
        '      document.exitFullscreen().catch(function () {});',
        '    }',
        '  }',
        '  if (btnPrev) { btnPrev.addEventListener("click", function () { showSlide(current - 1); }); }',
        '  if (btnNext) { btnNext.addEventListener("click", function () { showSlide(current + 1); }); }',
        '  if (btnNotes) { btnNotes.addEventListener("click", function () { toggleNotes(); }); }',
        '  if (btnNotesClose) { btnNotesClose.addEventListener("click", function () { toggleNotes(false); }); }',
        '  if (btnOverview) { btnOverview.addEventListener("click", function () { toggleOverview(); }); }',
        '  if (btnOverviewClose) { btnOverviewClose.addEventListener("click", function () { toggleOverview(false); }); }',
        '  if (btnFullscreen) { btnFullscreen.addEventListener("click", toggleFullscreen); }',
        '  for (var k = 0; k < overviewCards.length; k++) {',
        '    overviewCards[k].addEventListener("click", function (ev) {',
        '      var idx = Number(ev.currentTarget.getAttribute("data-jump-index"));',
        '      if (!isNaN(idx)) { showSlide(idx); toggleOverview(false); }',
        '    });',
        '  }',
        '  var touchStartX = null;',
        '  if (viewport) {',
        '    viewport.addEventListener("touchstart", function (ev) {',
        '      if (ev.changedTouches && ev.changedTouches.length > 0) { touchStartX = ev.changedTouches[0].clientX; }',
        '    }, { passive: true });',
        '    viewport.addEventListener("touchend", function (ev) {',
        '      if (touchStartX === null || !ev.changedTouches || ev.changedTouches.length === 0) { return; }',
        '      var dx = ev.changedTouches[0].clientX - touchStartX;',
        '      touchStartX = null;',
        '      if (Math.abs(dx) > 48) { showSlide(dx < 0 ? current + 1 : current - 1); }',
        '    }, { passive: true });',
        '    viewport.addEventListener("click", function (ev) {',
        '      if (overviewModal && !overviewModal.hidden) { return; }',
        '      var sel = window.getSelection ? window.getSelection().toString() : "";',
        '      if (sel && sel.length > 0) { return; }',
        '      if (ev.target && ev.target.closest && ev.target.closest("button, a, table, code, .deck-hud, .deck-notes-drawer, .deck-overview-modal")) { return; }',
        '      var rect = viewport.getBoundingClientRect();',
        '      if (rect.width > 0) { showSlide((ev.clientX - rect.left) < rect.width * 0.25 ? current - 1 : current + 1); }',
        '    });',
        '  }',
        '  document.addEventListener("keydown", function (ev) {',
        '    if (ev.ctrlKey || ev.metaKey || ev.altKey) { return; }',
        '    var key = ev.key;',
        '    if (key === "Escape") { toggleOverview(false); toggleNotes(false); return; }',
        '    if (key === "g" || key === "G") { toggleOverview(); return; }',
        '    if (overviewModal && !overviewModal.hidden) { return; }',
        '    if (key === "ArrowRight" || key === "PageDown" || key === " ") { ev.preventDefault(); showSlide(current + 1); }',
        '    else if (key === "ArrowLeft" || key === "PageUp") { ev.preventDefault(); showSlide(current - 1); }',
        '    else if (key === "Home") { ev.preventDefault(); showSlide(0); }',
        '    else if (key === "End") { ev.preventDefault(); showSlide(total - 1); }',
        '    else if (key === "n" || key === "N") { toggleNotes(); }',
        '    else if (key === "f" || key === "F") { toggleFullscreen(); }',
        '  });',
        '  var hashMatch = /^#slide-(\\d+)$/.exec(window.location.hash || "");',
        '  showSlide(hashMatch ? Number(hashMatch[1]) - 1 : 0);',
        '})();'
    ].join('\n');
}

function normalizedSlidesRegions(regions: SlideRegionSpec[]): SlideRegionSpec[] {
    return regions.map((r) => ({ ...r }));
}

/** Normalizes bullet markers and bolds `"Label: value"` lead-ins using linear string scanning. */
function polishMarkdownBullets(markdown: string): string {
    return markdown
        .split('\n')
        .map((rawLine) => {
            const trimmedEnd = rawLine.trimEnd();
            const trimmedStart = trimmedEnd.trimStart();
            const indent = trimmedEnd.slice(0, trimmedEnd.length - trimmedStart.length);
            let normalized = trimmedEnd;
            if (trimmedStart.length >= 3 && (trimmedStart[0] === '*' || trimmedStart[0] === '+')) {
                const afterMarkerRaw = trimmedStart.slice(1);
                const afterMarker = afterMarkerRaw.trimStart();
                if (afterMarker.length < afterMarkerRaw.length && afterMarker.length > 0) {
                    normalized = `${indent}- ${afterMarker}`;
                }
            }
            return boldLeadInLabel(normalized);
        })
        .join('\n')
        .trim();
}

/** Bolds plain `"Label: value"` bullet lead-ins without regular expression backtracking. */
function boldLeadInLabel(line: string): string {
    const trimmedStart = line.trimStart();
    if (!trimmedStart.startsWith('-')) {
        return line;
    }
    const afterDashRaw = trimmedStart.slice(1);
    const afterDash = afterDashRaw.trimStart();
    const dashSpaceLen = afterDashRaw.length - afterDash.length;
    if (dashSpaceLen === 0 || afterDash.length < 3 || afterDash.startsWith('**')) {
        return line;
    }
    const first = afterDash[0];
    const isUpperOrDigit = (first >= 'A' && first <= 'Z') || (first >= '0' && first <= '9');
    if (!isUpperOrDigit) {
        return line;
    }
    const colonIdx = afterDash.indexOf(':');
    if (colonIdx < 2 || colonIdx > 37) {
        return line;
    }
    const label = afterDash.slice(0, colonIdx);
    if (label.includes('*')) {
        return line;
    }
    const afterColonRaw = afterDash.slice(colonIdx + 1);
    const value = afterColonRaw.trimStart();
    if (value.length === 0 || value.length === afterColonRaw.length) {
        return line;
    }
    const indent = line.slice(0, line.length - trimmedStart.length);
    const dashPrefix = `-${afterDashRaw.slice(0, dashSpaceLen)}`;
    return `${indent}${dashPrefix}**${label.trim()}:** ${value}`;
}

function enableMotion(slide: SlideSpec, improvements: string[]): void {
    if (!slide.Transition || slide.Transition === 'none') {
        slide.Transition = slide.Layout === 'Title' || slide.Layout === 'SectionHeader' ? 'fade' : 'slide';
        improvements.push(`Enabled ${slide.Transition} transition`);
    }
    if (slide.Regions.length > 1 && !slide.Regions.some(region => region.RevealStep != null)) {
        slide.Regions = slide.Regions.map((region, index) => ({ ...region, RevealStep: index + 1 }));
        improvements.push('Enabled progressive reveal');
    }
}

/** Reserve stable IDs and authored roles before assigning content to remaining compatible slots. */
function migrateLayoutRegions(slots: SlideRegionSpec[], existing: SlideRegionSpec[]): SlideRegionSpec[] {
    const usedIds = new Set(existing.map(region => region.RegionID.trim().toLowerCase()));
    if (usedIds.size !== existing.length) throw new Error('Duplicate RegionID in layout migration.');
    const remaining = new Set(existing);
    const assigned = new Map<SlideRegionSpec, SlideRegionSpec>();
    function match(predicate: (slot: SlideRegionSpec, region: SlideRegionSpec) => boolean): void {
        for (const slot of slots) {
            if (assigned.has(slot)) continue;
            const region = existing.find(item => remaining.has(item) && predicate(slot, item));
            if (region) {
                remaining.delete(region);
                assigned.set(slot, region);
            }
        }
    }
    match((slot, region) => UuidsEqual(slot.RegionID, region.RegionID));
    match((slot, region) => UuidsEqual(slot.RegionID, region.Visual?.Role));
    match((slot, region) => slot.Kind === region.Kind);
    match(() => true);
    const regions = slots.map(slot => {
        const preserved = assigned.get(slot);
        if (preserved) return { ...preserved };
        let id = slot.RegionID;
        let suffix = 1;
        while (usedIds.has(id.toLowerCase())) id = slot.RegionID + '-' + ++suffix;
        usedIds.add(id.toLowerCase());
        return { ...slot, RegionID: id };
    });
    return [...regions, ...Array.from(remaining, region => ({ ...region }))];
}

/** Read text through the same Markdown grammar as the scene, including real list and quote markers. */
function coverRuns(source: string): SlideMarkdownRun[] {
    let node: SlideMarkdownNode | undefined = ParseSlideMarkdown(source)[0];
    while (node?.Type === 'list' || node?.Type === 'blockquote') {
        node = node.Type === 'list' ? node.Items[0]?.[0] : node.Children[0];
    }
    return node?.Type === 'paragraph' || node?.Type === 'heading' ? node.Runs : [];
}

function coverKey(text: string): string {
    return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Preserve the untouched source suffix. Re-open a mark only when the sentence splits a styled run. */
function coverRemainder(line: string, sentence: string, runs: SlideMarkdownRun[]): string {
    const full = runs.map(run => run.Text).join('');
    if (full === sentence) return '';
    const suffix = full.slice(sentence.length).trimStart();
    const boundary = /[.!?](?:[*_~`]+)?(?=\s)/.exec(line);
    if (boundary) {
        const rest = line.slice(boundary.index + boundary[0].length).trimStart();
        if (coverRuns(rest).map(run => run.Text).join('') === suffix) return rest;
    }
    let skip = full.length - suffix.length;
    return runs.map(run => {
        const text = run.Text.slice(skip);
        skip = Math.max(0, skip - run.Text.length);
        if (!text) return '';
        const mark = (run.Bold ? '**' : '') + (run.Italic ? '*' : '') + (run.Strike ? '~~' : '') + (run.Code ? '`' : '');
        const formatted = mark + text + [...mark].reverse().join('');
        return run.Href ? '[' + formatted + '](' + run.Href + ')' : formatted;
    }).join('');
}

function extractCoverSummary(title: string, body: string): { Subtitle?: string; Body: string } {
    const [first, ...lines] = body.split('\n');
    const runs = coverRuns(first);
    const text = runs.map(run => run.Text).join('');
    if (!text || ParseSlideMarkdown(body)[0]?.Type === 'table') return { Body: body };
    const sentence = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
    const titleText = coverRuns(title).map(run => run.Text).join('') || title;
    const keys = new Set([coverKey(titleText), coverKey(sentence)]);
    lines.unshift(coverRemainder(first, sentence, runs));
    // Exclude only duplicate prose lines. Preserve literal code, list items and table rows.
    const remainder = lines.join('\n').trim();
    const boundaries = [0, ...GetSlideMarkdownBreaks(remainder), remainder.length];
    const cleaned = boundaries.slice(1).map((end, index) => {
        const paragraph = remainder.slice(boundaries[index], end);
        const nodes = ParseSlideMarkdown(paragraph);
        if (nodes.length !== 1 || nodes[0].Type !== 'paragraph') return paragraph;
        return paragraph.split('\n').filter(line => !keys.has(coverKey(coverRuns(line).map(run => run.Text).join('')))).join('\n');
    }).join('').trim();
    return { Subtitle: keys.size === 1 ? undefined : sentence, Body: cleaned };
}

// Match the entire claim. Unsupported units or trailing qualifiers keep the original list intact.
const financialAmount = /(?:[+−-]?\p{Sc}?|\p{Sc}[+−-]?)(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:%|bps?|pts?|thousand|million|billion|trillion|mo|months?|years?|[xkmbt]))?/u.source;
const financialClaim = new RegExp(
    '^((?:[<>]=?|[≤≥])?\\s*' + financialAmount + '(?:\\s*[-–—]\\s*' + financialAmount + ')?)(?:\\s*\\(([^)]+)\\))?$', 'iu'
);

/** Reject mixed lists, embedded directives and other structured content instead of flattening them. */
function extractMetricRegions(slide: SlideSpec): SlideRegionSpec[] | null {
    if (slide.Layout !== 'TitleAndBody' || slide.Regions.length !== 1) return null;
    const source = slide.Regions[0];
    if (source.Kind !== 'rich-text' || source.BlockSpec || source.ImageUrl ||
        /^\s*(?::::|`{3}|~~~|\||\d+[.)] |#+ )/m.test(source.MarkdownContent)) return null;
    const cards: SlideRegionSpec[] = [];
    const lead: string[] = [];
    for (const line of source.MarkdownContent.split('\n')) {
        if (!/^\s*[-*+]\s+/.test(line)) {
            if (!cards.length) lead.push(line);
            else cards[cards.length - 1].MarkdownContent += '\n' + line;
            continue;
        }
        const fields = /^[-*+]\s+(?:\*\*)?([^:]{1,60}):(?:\*\*)?\s*(.+)$/.exec(line.trim());
        const claim = fields && financialClaim.exec(fields[2]);
        if (!fields || !claim || cards.length === 4) return null;
        const label = fields[1].replace(/\*\*$/, '').trim();
        const id = cards.length ? `${source.RegionID}-metric-${cards.length + 1}` : source.RegionID;
        cards.push({
            ...source, RegionID: id, Label: label, Kind: 'big-number', BigNumberLabel: label,
            BigNumberValue: claim[1], BigNumberDelta: claim[2],
            MarkdownContent: lead.join('\n').trim()
        });
        lead.length = 0;
    }
    return cards.length >= 3 ? cards : null;
}

let defaultSlideDeckEngine: SlideDeckEngine | null = null;

/** Returns a shared L0 {@link SlideDeckEngine} instance for convenience in pure L0 callers. */
export function GetDefaultSlideDeckEngine(): SlideDeckEngine {
    if (!defaultSlideDeckEngine) {
        defaultSlideDeckEngine = new SlideDeckEngine();
    }
    return defaultSlideDeckEngine;
}
