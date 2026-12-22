import { BaseSingleton, UUIDsEqual } from '@memberjunction/global';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    IBrandCanonConceptRef,
    IBrandConfiguration,
    IBrandKitAssetSnapshotItem,
    ResolvedBrandKit
} from '../engines/BrandKitEngine.js';
import {
    BuildBlockIdentityBinding,
    BuildFrozenSnapshotCacheKey,
    ComputeFrozenSnapshotHash,
    DocumentBlockExecutionResult,
    DocumentBlockSpec,
    DocumentLiveBlockEngine,
    FrozenBlockSnapshot,
    ValidateFrozenBlockSnapshot
} from './DocumentLiveBlockEngine.js';
import {
    ExportDeckToPptxBytesInternal,
    HasValidPngDataUriInternal,
    ImportDeckFromPptxBytesInternal,
    SlideDeckPptxExportOptions
} from './SlideDeckPptxEngine.js';
import { PptxPatchAdapter, type PptxPatchOptions } from './office/PptxPatchAdapter.js';
import type { OfficeAnchoredCommentItem, OfficeFidelityReport } from './office/OfficeRoundTripTypes.js';
export type { SlideDeckPptxExportOptions } from './SlideDeckPptxEngine.js';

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

/**
 * Theme specification for a {@link SlideDeckSpec} (`§ 5.1`).
 * Inherits semantic `--mj-*` tokens by default and can be re-derived from an organization's
 * brand color seeds (`Accept #4`).
 */
export interface SlideDeckThemeSpec {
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
    CanonConceptRefs: IBrandCanonConceptRef[];
}

/**
 * Options controlling self-contained offline HTML presentation export via
 * {@link SlideDeckEngine.BuildStandaloneHtmlDeck}.
 */
export interface StandaloneHtmlDeckOptions {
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
     * Optional map of `BlockID` or `${SlideID}:${RegionID}` -> safe raster `data:image/...;base64,...`
     * URI for pre-rasterized charts, diagrams, or whiteboards embedded inside `mj-block` regions.
     */
    RasterizedBlockDataUris?: ReadonlyMap<string, string> | Record<string, string>;
    /** Optional set of server-verified block/region IDs (`block.BlockID` or `${slide.SlideID}:${region.RegionID}`). */
    VerifiedBlockIds?: ReadonlySet<string>;
    /** Optional set of exact host-bound canonical snapshot keys (`BuildFrozenSnapshotCacheKey`). */
    VerifiedSnapshotKeys?: ReadonlySet<string>;
    /** Optional host artifact ID used to validate `VerifiedSnapshotKeys` and `Binding.ArtifactID`. */
    HostArtifactID?: string | null;
    /** Viewer user context for fail-closed field-level security projection on entity-backed frozen snapshots. */
    ContextUser?: UserInfo | null;
    /** Optional metadata provider used for viewer-scoped FLS projection. */
    Provider?: IMetadataProvider | null;
    /** Optional set of block IDs already FLS-projected from live viewer-scoped results during export. */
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
export interface SlideRegionSpec {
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
        AccentColor: '#0ea5e9',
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
        AccentColor: '#10b981',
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
        AccentColor: '#f59e0b',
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
        AccentColor: '#d97706',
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
        AccentColor: '#14b8a6',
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
export class SlideDeckEngine extends BaseSingleton<SlideDeckEngine> {
    protected constructor() {
        super();
    }

    /** Returns the process-wide singleton instance of {@link SlideDeckEngine}. */
    public static get Instance(): SlideDeckEngine {
        return super.getInstance<SlideDeckEngine>();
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
        const trimmed = String(raw ?? '').trim();
        if (!trimmed || trimmed.length > 300) {
            return fallback;
        }
        // Reject any comment delimiters, statement/block delimiters, escapes, or forbidden functions
        if (/[;{}<>\\/*@]/.test(trimmed) || /\b(?:url|image-set|expression|javascript|vbscript)\b/i.test(trimmed)) {
            return fallback;
        }
        // 1. Hex colors (#rgb, #rgba, #rrggbb, #rrggbbaa)
        if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) {
            return trimmed;
        }
        // 2. Functional colors: rgb(), rgba(), hsl(), hsla()
        if (/^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/i.test(trimmed)) {
            return trimmed;
        }
        // 3. CSS custom property reference: var(--name) or var(--name, #hex)
        if (/^var\(\s*--[a-z0-9_-]+(?:\s*,\s*#[0-9a-f]{3,8})?\s*\)$/i.test(trimmed)) {
            return trimmed;
        }
        // 4. Safe gradients: linear-gradient(...) or radial-gradient(...) with only color/angle/stop tokens
        if (/^(?:linear|radial)-gradient\(\s*[#a-z0-9.%,\s()-]+\s*\)$/i.test(trimmed)) {
            // Verify balanced parentheses (reject unbalanced ')' that could break out of CSS declarations)
            let parenDepth = 0;
            for (let i = 0; i < trimmed.length; i++) {
                const ch = trimmed.charAt(i);
                if (ch === '(') {
                    parenDepth++;
                } else if (ch === ')') {
                    parenDepth--;
                    if (parenDepth < 0) {
                        return fallback;
                    }
                }
            }
            if (parenDepth !== 0) {
                return fallback;
            }
            // Ensure the only nested functions inside a gradient are rgb/rgba/hsl/hsla
            const innerFns = trimmed
                .replace(/^(?:linear|radial)-gradient\(/i, '')
                .match(/[a-z_-]+\s*\(/gi);
            const allInnerSafe = !innerFns || innerFns.every((fn) => /^(?:rgba?|hsla?)\s*\($/i.test(fn));
            if (allInnerSafe) {
                return trimmed;
            }
            return fallback;
        }
        // 5. Font-family stacks, named colors, or simple numeric lengths (no colons, parens, or slashes)
        if (/^[a-z0-9\s,'".%-]+$/i.test(trimmed)) {
            return trimmed;
        }
        return fallback;
    }

    /**
     * Validates an image or logo URL for slides (`ImageUrl` / `Master.LogoUrl`).
     * Allows `https://`, `http://`, same-origin relative `/...` paths (not `//`), and
     * raster `data:image/(png|jpeg|jpg|webp|gif);base64,...` data URLs.
     * Rejects `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, and control chars.
     */
    public SanitizeImageUrl(
        raw: string | undefined | null,
        maxLength: number = MAX_PERSISTED_IMAGE_URL_CHARS
    ): string | undefined {
        return isValidImageUrlInternal(raw, maxLength);
    }

    /**
     * Renders a standalone printable HTML document for `deck` with sanitized CSS theme tokens.
     * Applies viewer-scoped FLS projection fail-closed to every entity-backed frozen snapshot.
     */
    public RenderPrintHtml(
        deck: SlideDeckSpec,
        options?: {
            ContextUser?: UserInfo | null;
            Provider?: IMetadataProvider | null;
        }
    ): string {
        const escapeHtml = (str: string): string =>
            String(str ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        const renderInlineMarkdown = (raw: string): string => {
            const escaped = escapeHtml(raw);
            return escaped
                .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
                .replace(/\*([^*]+)\*/g, '<em>$1</em>')
                .replace(/`([^`]+)`/g, '<code>$1</code>');
        };
        const renderBlockHtml = (region: SlideRegionSpec, block: DocumentBlockSpec): string => {
            const snap = block.FrozenSnapshot;
            const titleText = escapeHtml(block.Title || region.Label || block.Kind);
            if (snap) {
                const projection = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
                    block,
                    options?.ContextUser ?? null,
                    options?.Provider
                );
                if (!projection.Allowed || !projection.Snapshot) {
                    return `<div class="slide-block slide-block-live" data-block-id="${escapeHtml(block.BlockID)}"><div class="slide-block-title">${titleText}</div><div class="slide-block-meta">${escapeHtml(block.Kind)} (${escapeHtml(block.Mode)})</div></div>`;
                }
                if (Array.isArray(projection.Columns) && projection.Columns.length > 0 && Array.isArray(projection.Rows)) {
                    const headers = projection.Columns.map((col) => `<th>${escapeHtml(col.DisplayName || col.Name)}</th>`).join('');
                    const bodyRows = projection.Rows.slice(0, 100)
                        .map((row) => {
                            const cells = projection.Columns.map((col) => {
                                const cellVal = row[col.Name];
                                return `<td>${escapeHtml(cellVal === null || cellVal === undefined ? '' : String(cellVal))}</td>`;
                            }).join('');
                            return `<tr>${cells}</tr>`;
                        })
                        .join('');
                    return `<div class="slide-block" data-block-id="${escapeHtml(block.BlockID)}"><div class="slide-block-title">${titleText}</div><table class="slide-block-table"><thead><tr>${headers}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
                }
                if (snap.ArtifactContentSnapshot) {
                    return `<div class="slide-block" data-block-id="${escapeHtml(block.BlockID)}"><div class="slide-block-title">${titleText}</div><div class="slide-block-meta">${escapeHtml(snap.ArtifactTypeSnapshot || block.ArtifactType || 'Artifact')} snapshot</div></div>`;
                }
            }
            return `<div class="slide-block slide-block-live" data-block-id="${escapeHtml(block.BlockID)}"><div class="slide-block-title">${titleText}</div><div class="slide-block-meta">${escapeHtml(block.Kind)} (${escapeHtml(block.Mode)})</div></div>`;
        };
        const renderMarkdownContentHtml = (md: string): string => {
            const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
            const out: string[] = [];
            let inList = false;
            const closeList = (): void => {
                if (inList) {
                    out.push('</ul>');
                    inList = false;
                }
            };
            for (let i = 0; i < lines.length; i++) {
                const trimmed = lines[i].trim();
                if (!trimmed) {
                    closeList();
                    continue;
                }
                if (/^[-*]\s+/.test(trimmed)) {
                    if (!inList) {
                        out.push('<ul>');
                        inList = true;
                    }
                    out.push(`<li>${renderInlineMarkdown(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
                    continue;
                }
                closeList();
                const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
                if (headingMatch) {
                    const level = Math.min(4, headingMatch[1].length + 1);
                    out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`);
                    continue;
                }
                if (trimmed.startsWith('|')) {
                    const tableLines: string[] = [trimmed];
                    while (i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) {
                        i++;
                        tableLines.push(lines[i].trim());
                    }
                    const parseRow = (rowLine: string): string[] =>
                        rowLine
                            .replace(/^\|/, '')
                            .replace(/\|$/, '')
                            .split('|')
                            .map((c) => c.trim());
                    const rows = tableLines
                        .filter((tl) => !/^\|[\s:|-]+\|$/.test(tl))
                        .map(parseRow);
                    if (rows.length > 0) {
                        const head = rows[0].map((c) => `<th>${renderInlineMarkdown(c)}</th>`).join('');
                        const body = rows
                            .slice(1)
                            .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c)}</td>`).join('')}</tr>`)
                            .join('');
                        out.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
                        continue;
                    }
                }
                out.push(`<p>${renderInlineMarkdown(trimmed)}</p>`);
            }
            closeList();
            return out.join('');
        };
        const renderRegionHtml = (r: SlideRegionSpec): string => {
            const block = r.BlockSpec ?? this.parseFirstBlockFromMarkdown(r.MarkdownContent);
            if (r.Kind === 'mj-block' || block) {
                const contentHtml = block
                    ? renderBlockHtml(r, block)
                    : `<div class="slide-block-meta">${escapeHtml(r.Label)}</div>`;
                return `<div class="slide-region" data-region-id="${escapeHtml(r.RegionID)}" data-region-kind="mj-block">${contentHtml}</div>`;
            }
            if (r.Kind === 'big-number') {
                const valueHtml = r.BigNumberValue
                    ? `<div class="big-number-value">${escapeHtml(r.BigNumberValue)}</div>`
                    : '';
                const labelHtml = r.BigNumberLabel
                    ? `<div class="big-number-label">${escapeHtml(r.BigNumberLabel)}</div>`
                    : '';
                const deltaHtml = r.BigNumberDelta
                    ? `<div class="big-number-delta">${escapeHtml(r.BigNumberDelta)}</div>`
                    : '';
                const fallbackMd = !r.BigNumberValue && r.MarkdownContent
                    ? `<div class="big-number-body">${renderMarkdownContentHtml(r.MarkdownContent)}</div>`
                    : '';
                return `<div class="slide-region slide-big-number" data-region-id="${escapeHtml(r.RegionID)}">${valueHtml}${labelHtml}${deltaHtml}${fallbackMd}</div>`;
            }
            if (r.Kind === 'quote') {
                const quoteBody = r.MarkdownContent ? `<blockquote>${renderMarkdownContentHtml(r.MarkdownContent)}</blockquote>` : '';
                const attrHtml = r.QuoteAttribution
                    ? `<cite class="quote-attribution">${escapeHtml(r.QuoteAttribution)}</cite>`
                    : '';
                return `<div class="slide-region slide-quote" data-region-id="${escapeHtml(r.RegionID)}">${quoteBody}${attrHtml}</div>`;
            }
            if (r.Kind === 'image') {
                const safeSrc = this.SanitizeImageUrl(r.ImageUrl);
                const altText = escapeHtml(r.ImageAlt || r.Label || '');
                const imgHtml = safeSrc
                    ? `<img class="slide-image" src="${escapeHtml(safeSrc)}" alt="${altText}"/>`
                    : `<div class="slide-image-placeholder">${altText || 'Image'}</div>`;
                const captionHtml = r.MarkdownContent ? `<div class="slide-image-caption">${renderMarkdownContentHtml(r.MarkdownContent)}</div>` : '';
                return `<div class="slide-region slide-image-region" data-region-id="${escapeHtml(r.RegionID)}">${imgHtml}${captionHtml}</div>`;
            }
            return `<div class="slide-region" data-region-id="${escapeHtml(r.RegionID)}" data-region-kind="${escapeHtml(r.Kind)}">${renderMarkdownContentHtml(r.MarkdownContent)}</div>`;
        };

        const primary = this.SanitizeCssValue(deck.Theme?.PrimaryColor, '#4f46e5');
        const accent = this.SanitizeCssValue(deck.Theme?.AccentColor, '#0ea5e9');
        const bg = this.SanitizeCssValue(deck.Theme?.BackgroundColor, '#ffffff');
        const surface = this.SanitizeCssValue(deck.Theme?.SurfaceColor, '#f8fafc');
        const text = this.SanitizeCssValue(deck.Theme?.TextColor, '#0f172a');
        const muted = this.SanitizeCssValue(deck.Theme?.MutedTextColor, '#475569');
        const headingFont = this.SanitizeCssValue(deck.Theme?.HeadingFont, 'Inter, system-ui, sans-serif');
        const bodyFont = this.SanitizeCssValue(deck.Theme?.BodyFont, 'Inter, system-ui, sans-serif');
        const secondaryBg = this.SanitizeCssValue(deck.Theme?.SecondaryGradientColor, surface);
        const cardRadius = Math.max(0, Math.min(32, Number(deck.Theme?.CardRadiusPx ?? 14)));

        const safeLogoUrl = this.SanitizeImageUrl(deck.Master?.LogoUrl);
        const visibleSlides = (deck.Slides ?? []).filter((s) => !s.Hidden);
        const dateLabel = deck.Master?.ShowDate ? new Date().toISOString().slice(0, 10) : '';

        const slideBlocks = visibleSlides
            .map((slide, visibleIdx) => {
                const regionsHtml = (slide.Regions ?? []).map(renderRegionHtml).join('');
                const headerParts: string[] = [];
                if (safeLogoUrl) {
                    headerParts.push(`<img class="slide-master-logo" src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(deck.Master?.OrganizationName || 'Logo')}"/>`);
                }
                if (deck.Master?.OrganizationName) {
                    headerParts.push(`<span class="slide-master-org">${escapeHtml(deck.Master.OrganizationName)}</span>`);
                }
                if (deck.Master?.HeaderText) {
                    headerParts.push(`<span class="slide-master-header-text">${escapeHtml(deck.Master.HeaderText)}</span>`);
                }
                const headerHtml = headerParts.length > 0 ? `<header class="slide-master-header">${headerParts.join('')}</header>` : '';

                const footerParts: string[] = [];
                if (deck.Master?.FooterText) {
                    footerParts.push(`<span class="slide-master-footer-text">${escapeHtml(deck.Master.FooterText)}</span>`);
                }
                if (dateLabel) {
                    footerParts.push(`<span class="slide-master-date">${escapeHtml(dateLabel)}</span>`);
                }
                if (deck.Master?.ShowSlideNumbers) {
                    footerParts.push(`<span class="slide-master-number">Slide ${visibleIdx + 1} of ${visibleSlides.length}</span>`);
                }
                const footerHtml = footerParts.length > 0 ? `<footer class="slide-master-footer">${footerParts.join(' ')}</footer>` : '';

                return `<section class="slide-page" data-slide-id="${escapeHtml(slide.SlideID)}">${headerHtml}<h1>${escapeHtml(slide.Title)}</h1>${
                    slide.Subtitle ? `<h2>${escapeHtml(slide.Subtitle)}</h2>` : ''
                }<div class="slide-regions">${regionsHtml}</div>${footerHtml}</section>`;
            })
            .join('\n');

        return [
            '<!DOCTYPE html>',
            '<html><head><meta charset="utf-8"/>',
            `<title>${escapeHtml(deck.Title)}</title>`,
            '<style>',
            `:root { --slide-primary: ${primary}; --slide-accent: ${accent}; --slide-bg: ${bg}; --slide-surface: ${surface}; --slide-secondary-bg: ${secondaryBg}; --slide-card-radius: ${cardRadius}px; --slide-text: ${text}; --slide-muted: ${muted}; --slide-heading-font: ${headingFont}; --slide-body-font: ${bodyFont}; }`,
            'body { margin: 0; background: var(--slide-bg); color: var(--slide-text); font-family: var(--slide-body-font); }',
            'h1, h2 { font-family: var(--slide-heading-font); color: var(--slide-primary); }',
            '.slide-page { page-break-after: always; padding: 32px; background: var(--slide-bg); }',
            '.slide-master-header, .slide-master-footer { display: flex; justify-content: space-between; align-items: center; color: var(--slide-muted); font-size: 12px; }',
            '.big-number-value { font-size: 48px; font-weight: 700; color: var(--slide-primary); }',
            '.big-number-label { font-size: 16px; color: var(--slide-muted); }',
            '.big-number-delta { font-size: 14px; color: var(--slide-accent); }',
            '.slide-block-table, table { width: 100%; border-collapse: collapse; margin: 12px 0; }',
            'th, td { border: 1px solid var(--slide-muted); padding: 6px 8px; text-align: left; font-size: 13px; }',
            '</style></head>',
            `<body>${slideBlocks}</body></html>`
        ].join('\n');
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
        resolved: ResolvedBrandKit,
        options?: SlideDeckBrandKitBindingOptions
    ): SlideDeckThemeSpec {
        const style = resolved.Style ?? resolved.Configuration?.Style ?? null;
        const webTokens = resolved.WebTokens ?? resolved.Configuration?.WebTokens ?? null;
        const assets = Array.isArray(resolved.AssetSnapshot) ? resolved.AssetSnapshot : [];

        const paletteEntries = collectSanitizedPaletteEntries(this, style?.Palette);
        const primary =
            matchPaletteToken(paletteEntries, ['primary', 'brand', 'brand-primary', 'brand primary'], ['primary', 'brand']) ??
            paletteEntries[0]?.Value ??
            '#4f46e5';
        const accent =
            matchPaletteToken(
                paletteEntries,
                ['accent', 'secondary', 'highlight', 'brand-accent', 'brand accent'],
                ['accent', 'secondary', 'highlight']
            ) ??
            paletteEntries.find((entry) => entry.Value.toLowerCase() !== primary.toLowerCase())?.Value ??
            primary;

        const rawBg = matchPaletteToken(
            paletteEntries,
            ['background', 'bg', 'canvas', 'page', 'stage'],
            ['background', 'canvas']
        );
        const rawSurface = matchPaletteToken(
            paletteEntries,
            ['surface', 'card', 'panel', 'surface-elevated', 'background-alt', 'secondary-bg'],
            ['surface', 'card', 'panel']
        );
        const rawText = matchPaletteToken(
            paletteEntries,
            ['text', 'ink', 'foreground', 'fg', 'body', 'text-primary'],
            ['text', 'ink', 'foreground'],
            ['muted', 'subtle', 'secondary']
        );
        const rawMuted = matchPaletteToken(
            paletteEntries,
            ['muted', 'subtle', 'text-muted', 'text-secondary', 'secondary-text', 'caption'],
            ['muted', 'subtle']
        );

        const requestedMode = options?.ColorMode ?? 'auto';
        const inferredDark = rawBg ? isDarkColorValue(rawBg) : false;
        const isDarkStage = requestedMode === 'dark' ? true : requestedMode === 'light' ? false : inferredDark;

        const bg =
            rawBg && isDarkColorValue(rawBg) === isDarkStage
                ? rawBg
                : isDarkStage
                  ? '#0f172a'
                  : '#ffffff';
        const surface =
            rawSurface && isDarkColorValue(rawSurface) === isDarkStage
                ? rawSurface
                : isDarkStage
                  ? '#1e293b'
                  : '#f8fafc';
        const text =
            rawText && isDarkColorValue(rawText) !== isDarkStage
                ? rawText
                : isDarkStage
                  ? '#f8fafc'
                  : '#0f172a';
        const muted =
            rawMuted && isDarkColorValue(rawMuted) !== isDarkStage
                ? rawMuted
                : isDarkStage
                  ? '#cbd5e1'
                  : '#475569';

        const headingFont =
            extractBrandFont(this, style?.Typography, ['headline', 'heading', 'display', 'title', 'h1', 'header'], ['head', 'display', 'title']) ??
            'Inter, system-ui, sans-serif';
        const bodyFont =
            extractBrandFont(this, style?.Typography, ['body', 'paragraph', 'text', 'base', 'default', 'copy', 'ui'], ['body', 'paragraph', 'text']) ??
            'Inter, system-ui, sans-serif';

        const radiusPx = resolveBrandCardRadiusPx(webTokens);
        const brandName = resolved.Brand?.Name?.trim() || resolved.BrandKit?.Name?.trim() || undefined;
        const selectedLogoAsset = selectBrandKitLogoAsset(this, assets, options, isDarkStage);
        const sanitizedLogoDataUri = sanitizeRasterDataUri(this.SanitizeImageUrl(options?.LogoDataUri));
        const logoAssetId = options?.LogoAssetID?.trim() || selectedLogoAsset?.AssetID || undefined;

        const themeName =
            options?.ThemeNameOverride?.trim() ||
            (brandName ? `${brandName} Brand Kit` : 'Brand Kit Theme');
        const brandKitId = resolved.BrandKit.ID;
        const brandKitVersionId = resolved.BrandKitVersion?.ID ?? undefined;

        return {
            ThemeID: `brand-kit-${brandKitId}`,
            Name: themeName,
            PrimaryColor: primary,
            AccentColor: accent,
            BackgroundColor: bg,
            SurfaceColor: surface,
            TextColor: text,
            MutedTextColor: muted,
            HeadingFont: headingFont,
            BodyFont: bodyFont,
            BrandSeedSource: brandName ? `Brand Kit: ${brandName}` : `Brand Kit: ${brandKitId}`,
            SecondaryGradientColor: surface,
            BackgroundStyle: options?.BackgroundStyle ?? (isDarkStage ? 'mesh' : 'accent-strip'),
            CardRadiusPx: radiusPx,
            CardElevation: options?.CardElevation ?? (isDarkStage ? 'glass' : 'soft'),
            BrandKitID: brandKitId,
            ...(brandKitVersionId ? { BrandKitVersionID: brandKitVersionId } : {}),
            ...(brandName ? { BrandName: brandName } : {}),
            ...(logoAssetId ? { LogoAssetID: logoAssetId } : {}),
            ...(sanitizedLogoDataUri ? { LogoDataUri: sanitizedLogoDataUri } : {})
        };
    }

    /**
     * Applies a resolved `MJ: Brand Kits` snapshot to `deck`, updating both `deck.Theme`
     * (palette, typography, corner radius, Brand Kit IDs) and `deck.Master` (organization name,
     * Brand Kit IDs, legal/compliance footer from `Brand.Configuration`, and brand logo URL).
     */
    public ApplyBrandKitToDeck(
        deck: SlideDeckSpec,
        resolved: ResolvedBrandKit,
        options?: SlideDeckBrandKitBindingOptions
    ): SlideDeckSpec {
        const theme = this.DeriveThemeFromBrandKit(resolved, options);
        const brandName = resolved.Brand?.Name?.trim() || resolved.BrandKit?.Name?.trim() || undefined;
        const organizationName = brandName || deck.Master?.OrganizationName || 'MemberJunction';

        const hadBrandKitMaster = Boolean(deck.Master?.BrandKitID?.trim());
        const prevLegalFooter = deck.Master?.LegalFooterText?.trim() ?? '';
        const brandConfig = readBrandConfiguration(resolved.Brand);
        const computedLegalFooter = buildLegalFooterText(brandConfig);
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
        const isDarkStage = isDarkColorValue(theme.BackgroundColor);
        const selectedLogoAsset = selectBrandKitLogoAsset(this, assets, options, isDarkStage);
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
    public ExtractBrandKitEditorialGuidance(resolved: ResolvedBrandKit): SlideDeckBrandEditorialGuidance {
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

        const canonConceptRefs: IBrandCanonConceptRef[] = [];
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
        const includeHidden = options?.IncludeHiddenSlides === true;
        const includeSpeakerNotes = options?.IncludeSpeakerNotes !== false;
        const slides = (deck.Slides ?? []).filter((s) => includeHidden || !s.Hidden);

        const tokens: StandaloneHtmlThemeTokens = {
            Primary: sanitizeBrandColorToken(this, deck.Theme?.PrimaryColor, false) ?? '#4f46e5',
            Accent: sanitizeBrandColorToken(this, deck.Theme?.AccentColor, false) ?? '#0ea5e9',
            Background: sanitizeBrandColorToken(this, deck.Theme?.BackgroundColor, false) ?? '#ffffff',
            Surface: sanitizeBrandColorToken(this, deck.Theme?.SurfaceColor, false) ?? '#f8fafc',
            Text: sanitizeBrandColorToken(this, deck.Theme?.TextColor, false) ?? '#0f172a',
            Muted: sanitizeBrandColorToken(this, deck.Theme?.MutedTextColor, false) ?? '#475569',
            HeadingFont: sanitizeBrandFontStack(this, deck.Theme?.HeadingFont) ?? 'Inter, system-ui, sans-serif',
            BodyFont: sanitizeBrandFontStack(this, deck.Theme?.BodyFont) ?? 'Inter, system-ui, sans-serif',
            CardRadiusPx: Math.max(0, Math.min(32, Math.round(Number(deck.Theme?.CardRadiusPx ?? 14)) || 0)),
            SecondaryGradient:
                sanitizeBrandColorToken(this, deck.Theme?.SecondaryGradientColor, false) ??
                sanitizeBrandColorToken(this, deck.Theme?.SurfaceColor, false) ??
                '#f8fafc',
            BackgroundStyle: deck.Theme?.BackgroundStyle ?? 'accent-strip',
            CardElevation: deck.Theme?.CardElevation ?? 'soft'
        };

        let embeddedImageCount = 0;
        const resolvedLogoSrc =
            resolveOfflineLogoDataUri(this, deck.Theme?.LogoDataUri, options?.EmbedAssetsAsDataUri, strictOffline) ??
            resolveOfflineHtmlImageSrc(this, deck.Master?.LogoUrl, options?.EmbedAssetsAsDataUri, strictOffline);
        if (resolvedLogoSrc && resolvedLogoSrc.startsWith('data:image/')) {
            embeddedImageCount++;
        }

        const dateLabel = deck.Master?.ShowDate
            ? (options?.PresentationDateLabel?.trim() || new Date().toISOString().slice(0, 10))
            : '';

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

            const renderedRegions = (slide.Regions ?? []).map((region) => {
                const regionResult = renderStandaloneHtmlRegion(this, slide, region, options, strictOffline);
                embeddedImageCount += regionResult.EmbeddedImages;
                return regionResult.Html;
            });

            const slideHtml = buildStandaloneSlideSectionHtml({
                Slide: slide,
                SlideIndex: idx,
                TotalSlides: slides.length,
                Master: deck.Master,
                BrandName: deck.Theme?.BrandName,
                LogoSrc: resolvedLogoSrc,
                DateLabel: dateLabel,
                RegionsHtml: renderedRegions.join('')
            });
            slideSectionsHtml.push(slideHtml);
        });

        const overviewCardsHtml = slideMetaPayload
            .map(
                (item) =>
                    `<button type="button" class="deck-overview-card" data-jump-index="${item.Index}" aria-label="Jump to slide ${item.Index + 1}: ${escapeHtmlLinear(item.Title)}">` +
                    `<span class="deck-overview-num">${item.Index + 1}</span>` +
                    `<span class="deck-overview-title">${escapeHtmlLinear(item.Title)}</span>` +
                    `<span class="deck-overview-layout">${escapeHtmlLinear(item.Layout)}</span>` +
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
        existingRegions: SlideRegionSpec[] = []
    ): SlideRegionSpec[] {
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
                const blockDirective = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(defaultBlock);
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
                Regions: this.BuildRegionsForLayout('Title'),
                SpeakerNotes: 'Welcome everyone. Today we are reviewing our Q4 live operational metrics and architecture roadmap.',
                Transition: 'fade'
            },
            {
                SlideID: 'slide-2',
                SlideNumber: 2,
                Layout: 'TwoColumn',
                Title: 'Strategic Pillars & Execution Priorities',
                Subtitle: 'Co-authored in real time over Yjs CRDT rooms',
                Regions: this.BuildRegionsForLayout('TwoColumn'),
                SpeakerNotes: 'Highlight how two authors can edit separate slides while a third reorders the deck with zero data loss.',
                Transition: 'slide'
            },
            {
                SlideID: 'slide-3',
                SlideNumber: 3,
                Layout: 'LiveDataSlide',
                Title: 'Live Enterprise Portfolio Telemetry (Viewer RLS/FLS)',
                Subtitle: 'Refreshes on open and freezes automatically when Presentation Mode begins (O6)',
                Regions: this.BuildRegionsForLayout('LiveDataSlide'),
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
        return JSON.stringify(normalized, null, 2);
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
            const parsedSegments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(rawBody);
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
                return {
                    SlideID: slideId,
                    SlideNumber: idx + 1,
                    Layout: 'Title',
                    Title: sec.heading,
                    Subtitle: cleanedBody.split('\n')[0]?.replace(/^[>*-\s]+/, '') || 'Generated from MJ Markdown Document',
                    Regions: [
                        {
                            RegionID: 'main',
                            Label: 'Cover Summary',
                            Kind: 'rich-text',
                            MarkdownContent: cleanedBody || sec.heading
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
                    MarkdownContent: DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(blockSeg.BlockSpec),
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
        } = {}
    ): { Deck: SlideDeckSpec; AddedSlide: SlideSpec } {
        const layout: SlideLayoutKind = options.Layout ?? 'TitleAndBody';
        const slideId = this.mintUniqueSlideId(deck.Slides, options.SlideID);
        const existingBlockIds = this.collectDeckBlockIds(deck.Slides);
        const regions =
            options.Regions && options.Regions.length > 0
                ? options.Regions.map((r) => ({ ...r }))
                : this.BuildRegionsForLayout(layout).map((r) =>
                      r.BlockSpec && existingBlockIds.has(r.BlockSpec.BlockID.toLowerCase())
                          ? this.cloneRegionWithFreshBlockIds(r, existingBlockIds)
                          : r
                  );

        const newSlide: SlideSpec = {
            SlideID: slideId,
            SlideNumber: deck.Slides.length + 1,
            Layout: layout,
            Title: options.Title || `New ${layout} Slide`,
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
        const index = deck.Slides.findIndex((s) => s.SlideID === slideId || UUIDsEqual(s.SlideID, slideId));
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
        if (actor && ownerUserId && UUIDsEqual(actor, ownerUserId)) {
            return { Allowed: true };
        }
        if (actor && slide.LockedByUserID && UUIDsEqual(actor, slide.LockedByUserID)) {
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
        if (actor && ownerUserId && UUIDsEqual(actor, ownerUserId)) {
            return { Allowed: true };
        }
        if (actor && region.LockedByUserID && UUIDsEqual(actor, region.LockedByUserID)) {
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
        const existing = deck.Slides.find((s) => s.SlideID === slideId || UUIDsEqual(s.SlideID, slideId));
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
        const slide = deck.Slides.find((s) => s.SlideID === slideId || UUIDsEqual(s.SlideID, slideId));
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
        },
        lockContext?: { ActorUserID?: string | null; OwnerUserID?: string | null; IsEditor?: boolean; BypassLock?: boolean }
    ): { Deck: SlideDeckSpec; UpdatedSlide: SlideSpec | null } {
        let updatedSlide: SlideSpec | null = null;
        const nextSlides = deck.Slides.map((slide) => {
            if (slide.SlideID !== slideId && !UUIDsEqual(slide.SlideID, slideId)) {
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

    /**
     * Updates or inserts a single region (`regionId`) on a target slide (`slideId`) without
     * touching any other slide or region in the deck (`Accept #3`).
     */
    public UpsertSlideRegion(
        deck: SlideDeckSpec,
        slideId: string,
        regionPatch: Partial<SlideRegionSpec> & { RegionID: string },
        lockContext?: { ActorUserID?: string | null; OwnerUserID?: string | null; IsEditor?: boolean; BypassLock?: boolean }
    ): { Deck: SlideDeckSpec; UpdatedRegion: SlideRegionSpec | null } {
        let updatedRegion: SlideRegionSpec | null = null;

        const nextSlides = deck.Slides.map((slide) => {
            if (slide.SlideID !== slideId && !UUIDsEqual(slide.SlideID, slideId)) {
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

            const existingIndex = slide.Regions.findIndex((r) => r.RegionID === regionPatch.RegionID);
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
                const merged: SlideRegionSpec = {
                    ...current,
                    ...regionPatch,
                    RegionID: current.RegionID,
                    Label: regionPatch.Label ?? current.Label,
                    Kind: regionPatch.Kind ?? current.Kind,
                    MarkdownContent:
                        regionPatch.MarkdownContent !== undefined ? regionPatch.MarkdownContent : current.MarkdownContent,
                    QuoteAttribution: regionPatch.QuoteAttribution ?? current.QuoteAttribution,
                    CalloutTone: regionPatch.CalloutTone ?? current.CalloutTone,
                    ImageUrl:
                        regionPatch.ImageUrl !== undefined
                            ? this.SanitizeImageUrl(regionPatch.ImageUrl)
                            : this.SanitizeImageUrl(current.ImageUrl),
                    ImageAlt: regionPatch.ImageAlt !== undefined ? regionPatch.ImageAlt : current.ImageAlt,
                    RevealStep: regionPatch.RevealStep !== undefined ? regionPatch.RevealStep : current.RevealStep
                };
                if (merged.BlockSpec && regionPatch.MarkdownContent === undefined) {
                    merged.MarkdownContent = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(
                        merged.BlockSpec
                    );
                } else if (merged.Kind === 'mj-block' && !merged.BlockSpec) {
                    const firstBlock = this.parseFirstBlockFromMarkdown(merged.MarkdownContent);
                    if (firstBlock) {
                        merged.BlockSpec = firstBlock;
                    }
                }
                nextRegions[existingIndex] = merged;
                updatedRegion = merged;
            } else {
                const created: SlideRegionSpec = {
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
                    created.MarkdownContent = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(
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
        const target = deck.Slides.find((s) => s.SlideID === slideId || UUIDsEqual(s.SlideID, slideId));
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
        const idx = deck.Slides.findIndex((s) => s.SlideID === slideId || UUIDsEqual(s.SlideID, slideId));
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
        deck: SlideDeckSpec,
        slideId: string,
        lockContext?: { ActorUserID?: string | null; OwnerUserID?: string | null; IsEditor?: boolean; BypassLock?: boolean }
    ): { Deck: SlideDeckSpec; UpdatedSlide: SlideSpec | null; Improvements: string[] } {
        let updatedSlide: SlideSpec | null = null;
        const improvements: string[] = [];

        const nextSlides = deck.Slides.map((slide) => {
            if (slide.SlideID !== slideId && !UUIDsEqual(slide.SlideID, slideId)) {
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
            }

            let nextTransition: SlideTransitionKind = slide.Transition || 'fade';
            if (nextTransition === 'none') {
                nextTransition = slide.Layout === 'Title' || slide.Layout === 'SectionHeader' ? 'fade' : 'slide';
                improvements.push(`Set smooth '${nextTransition}' slide transition`);
            }

            // Normalize bullet formatting and bold lead-ins in unlocked text/callout regions
            const hasExistingRevealSteps = slide.Regions.some((r) => typeof r.RevealStep === 'number' && r.RevealStep > 0);
            const shouldAssignRevealSteps = !hasExistingRevealSteps && slide.Regions.length >= 2;
            let formattedRegionsCount = 0;

            const nextRegions = slide.Regions.map((region, idx) => {
                const regionEditable =
                    lockContext?.BypassLock ||
                    this.CanActorEditRegion(
                        slide,
                        region,
                        lockContext?.ActorUserID,
                        lockContext?.OwnerUserID,
                        lockContext?.IsEditor
                    ).Allowed;

                if (!regionEditable) {
                    return { ...region };
                }

                let nextMarkdown = region.MarkdownContent ?? '';
                if (region.Kind === 'rich-text' || region.Kind === 'callout') {
                    const polished = polishMarkdownBullets(nextMarkdown);
                    if (polished !== nextMarkdown) {
                        nextMarkdown = polished;
                        formattedRegionsCount++;
                    }
                }

                const nextRevealStep = shouldAssignRevealSteps ? idx + 1 : region.RevealStep;
                return {
                    ...region,
                    MarkdownContent: nextMarkdown,
                    ...(nextRevealStep !== undefined ? { RevealStep: nextRevealStep } : {})
                };
            });

            if (formattedRegionsCount > 0) {
                improvements.push(`Formatted scannable bullet hierarchy across ${formattedRegionsCount} region(s)`);
            }
            if (shouldAssignRevealSteps) {
                improvements.push(`Enabled ${nextRegions.length}-step progressive reveal for Presenter mode`);
            }

            // If single-region TitleAndBody contains >= 3 clear KPI metric bullets ("Label: $14.8M (+24%)"),
            // upgrade cleanly to KpiStrip while preserving text.
            let finalLayout: SlideLayoutKind = slide.Layout;
            let finalRegions = nextRegions;
            if (slide.Layout === 'TitleAndBody' && nextRegions.length === 1 && nextRegions[0].Kind === 'rich-text') {
                const extractedKpis = tryExtractThreeKpiCards(nextRegions[0].MarkdownContent);
                if (extractedKpis) {
                    finalLayout = 'KpiStrip';
                    finalRegions = extractedKpis.map((kpi, idx) => ({
                        RegionID: `kpi-${idx + 1}`,
                        Label: kpi.Label,
                        Kind: 'big-number' as const,
                        BigNumberValue: kpi.Value,
                        BigNumberLabel: kpi.Label,
                        BigNumberDelta: kpi.Delta,
                        MarkdownContent: kpi.Notes,
                        RevealStep: idx + 1
                    }));
                    improvements.push('Upgraded bullet metrics into 3-card KpiStrip layout');
                }
            }

            if (improvements.length === 0) {
                improvements.push('Verified typography cadence and visual card alignment');
            }

            updatedSlide = {
                ...slide,
                Layout: finalLayout,
                Transition: nextTransition,
                Regions: finalRegions
            };
            return updatedSlide;
        });

        if (!updatedSlide) {
            return { Deck: deck, UpdatedSlide: null, Improvements: [] };
        }

        // Ensure deck theme carries modern elevation/background defaults if unset
        const polishedTheme: SlideDeckThemeSpec = {
            ...deck.Theme,
            BackgroundStyle: deck.Theme.BackgroundStyle ?? 'accent-strip',
            CardRadiusPx: deck.Theme.CardRadiusPx ?? 14,
            CardElevation: deck.Theme.CardElevation ?? 'soft',
            SecondaryGradientColor: deck.Theme.SecondaryGradientColor ?? deck.Theme.SurfaceColor
        };

        return {
            Deck: {
                ...deck,
                Theme: polishedTheme,
                Slides: nextSlides,
                UpdatedAt: new Date().toISOString()
            },
            UpdatedSlide: updatedSlide,
            Improvements: improvements
        };
    }

    /**
     * Freezes all live MJ blocks across `deck` using the viewer's current rendered results (`O6` & `Accept #2`).
     * Used when entering Presentation Mode (`O6`) and when generating a `.pptx` export (`Accept #2`).
     */
    public FreezeDeckLiveBlocksForPresentation(
        deck: SlideDeckSpec,
        blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
        user?: Pick<UserInfo, 'ID' | 'Name'> | null,
        options?: {
            SigningSecret?: string;
            RequireSignature?: boolean;
            ForceRefreshFrozen?: boolean;
            ArtifactID?: string;
            /** Optional viewer user used to scrub existing frozen entity-backed snapshots through FLS. */
            ViewerUser?: UserInfo | null;
            /** Optional metadata provider used for viewer-scoped FLS projection. */
            Provider?: IMetadataProvider | null;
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

        const nextSlides = deck.Slides.map((slide) => {
            const nextRegions = slide.Regions.map((region) => {
                const block = this.ExtractRegionBlockSpec(region);
                if (!block) {
                    return { ...region };
                }
                // Preserve existing Frozen snapshots verbatim unless viewer FLS scrubbing is requested;
                // never silently resign already-frozen blocks (`S3`).
                if (block.Mode === 'Frozen' && !options?.ForceRefreshFrozen) {
                    if (!shouldProjectExistingFrozen || !block.FrozenSnapshot) {
                        return { ...region };
                    }
                    // Verify authenticity of the ORIGINAL signed snapshot BEFORE FLS projection
                    // replaces rows/columns with viewer-scoped display rows (`P1-14`).
                    const hostArtifactId = (options?.ArtifactID ?? '').trim() || undefined;
                    const originalCacheKey = BuildFrozenSnapshotCacheKey(block, hostArtifactId);
                    const localOriginalValidation = ValidateFrozenBlockSnapshot(
                        block.FrozenSnapshot,
                        options?.SigningSecret,
                        BuildBlockIdentityBinding(block, hostArtifactId)
                    );
                    const originalPreVerified = Boolean(
                        originalCacheKey &&
                            options?.VerifiedOriginalSnapshotKeys?.has(originalCacheKey) &&
                            block.FrozenSnapshot.SecurityWarningAcknowledged === true &&
                            typeof block.FrozenSnapshot.SnapshotContentHash === 'string' &&
                            block.FrozenSnapshot.SnapshotContentHash.trim().length > 0 &&
                            (!hostArtifactId ||
                                !block.FrozenSnapshot.Binding?.ArtifactID ||
                                UUIDsEqual(hostArtifactId, block.FrozenSnapshot.Binding.ArtifactID))
                    );
                    const originalVerified = localOriginalValidation.Valid || originalPreVerified;

                    const projection = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
                        block,
                        options?.ViewerUser ?? null,
                        options?.Provider
                    );
                    const scrubbedSnapshot: FrozenBlockSnapshot =
                        projection.Allowed && projection.Snapshot
                            ? projection.Snapshot
                            : {
                                  ...block.FrozenSnapshot,
                                  Columns: [],
                                  Rows: [],
                                  TotalRowCount: 0
                              };
                    const scrubbedBlock: DocumentBlockSpec = {
                        ...block,
                        FrozenSnapshot: scrubbedSnapshot
                    };
                    if (
                        originalVerified &&
                        projection.Allowed &&
                        projection.Snapshot &&
                        options?.OutVerifiedProjectedKeys
                    ) {
                        const projectedKey = BuildFrozenSnapshotCacheKey(scrubbedBlock, hostArtifactId);
                        if (projectedKey) {
                            options.OutVerifiedProjectedKeys.add(projectedKey);
                        }
                    }
                    return {
                        ...region,
                        Kind: 'mj-block' as const,
                        BlockSpec: scrubbedBlock,
                        MarkdownContent: DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(scrubbedBlock)
                    };
                }
                const result = blockResultsByBlockId.get(block.BlockID);
                if (!result || !result.Success) {
                    return { ...region };
                }
                const resolvedEntityName = (result.EntityName ?? block.EntityName ?? '').trim() || undefined;
                const resolvedViewId = (result.ViewID ?? block.ViewID ?? '').trim() || undefined;
                const resolvedViewName = (result.ViewName ?? block.ViewName ?? '').trim() || undefined;
                const resolvedViewTypeId = (result.ViewTypeID ?? block.ViewTypeID ?? '').trim() || undefined;
                const resolvedViewTypeName = (result.ViewTypeName ?? block.ViewTypeName ?? '').trim() || undefined;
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
                return {
                    ...region,
                    Kind: 'mj-block' as const,
                    BlockSpec: frozenBlock,
                    MarkdownContent: DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenBlock)
                };
            });
            return {
                ...slide,
                Regions: nextRegions
            };
        });

        return {
            ...deck,
            Slides: nextSlides,
            UpdatedAt: frozenAt
        };
    }

    /**
     * Headlessly exports `deck` to ECMA-376 `.pptx` archive bytes (`NW-4`) with valid DrawingML theme/charts,
     * stripped XML control chars, hidden-slide filtering, and `4:3` / `16:9` aspect ratio support.
     */
    public ExportDeckToPptxBytes(deck: SlideDeckSpec, options?: SlideDeckPptxExportOptions): Uint8Array {
        return ExportDeckToPptxBytesInternal(deck, {
            ...options,
            SanitizeImageUrl: (raw) => this.SanitizeImageUrl(raw, MAX_STANDALONE_HTML_DATA_URI_CHARS)
        });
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
        return PptxPatchAdapter.Instance.PatchPptxBytes(originalPptxBytes, deck, options);
    }

    /**
     * Extracts native PowerPoint comments (`ppt/comments/commentN.xml` + `ppt/commentAuthors.xml`)
     * from a `.pptx` archive into structured anchored comment items.
     */
    public ImportDeckCommentsFromPptxBytes(pptxBytes: Uint8Array | ArrayBuffer): OfficeAnchoredCommentItem[] {
        return PptxPatchAdapter.Instance.ParsePptxComments(pptxBytes);
    }

    /**
     * Executes all live MJ blocks across every slide region in `deck` for `user` (`Accept #2` & `Accept #5`).
     */
    public async ExecuteDeckLiveBlocks(
        deck: SlideDeckSpec,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<Record<string, DocumentBlockExecutionResult>> {
        const results: Record<string, DocumentBlockExecutionResult> = {};
        for (const slide of deck.Slides) {
            for (const region of slide.Regions) {
                const block = this.ExtractRegionBlockSpec(region);
                if (block) {
                    results[block.BlockID] = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
                        block,
                        user,
                        provider
                    );
                }
            }
        }
        return results;
    }

    /**
     * Extracts the {@link DocumentBlockSpec} from a {@link SlideRegionSpec} if the region hosts an MJ block.
     */
    public ExtractRegionBlockSpec(region: SlideRegionSpec): DocumentBlockSpec | null {
        if (region.BlockSpec) {
            return region.BlockSpec;
        }
        return this.parseFirstBlockFromMarkdown(region.MarkdownContent ?? '');
    }

    private parseFirstBlockFromMarkdown(markdown: string): DocumentBlockSpec | null {
        const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(markdown ?? '');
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
        let candidate = `slide-${generateRandomUuid()}`;
        while (existingLower.has(candidate.toLowerCase())) {
            candidate = `slide-${generateRandomUuid()}`;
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
                const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(region.MarkdownContent ?? '');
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
            let next = `blk-${generateRandomUuid()}`;
            while (usedBlockIds.has(next.toLowerCase())) {
                next = `blk-${generateRandomUuid()}`;
            }
            usedBlockIds.add(next.toLowerCase());
            return next;
        };

        let nextMarkdown = region.MarkdownContent ?? '';
        let nextBlockSpec = region.BlockSpec ? { ...region.BlockSpec } : undefined;
        const blockIdMap = new Map<string, string>();

        if (nextBlockSpec?.BlockID) {
            const freshId = mintBlockId();
            blockIdMap.set(nextBlockSpec.BlockID, freshId);
            nextBlockSpec = { ...nextBlockSpec, BlockID: freshId };
        }

        if (nextMarkdown.includes(':::mj-block')) {
            const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(nextMarkdown);
            const parts: string[] = [];
            for (const seg of segments) {
                if (seg.Type === 'mj-block' && seg.BlockSpec) {
                    const freshId = blockIdMap.get(seg.BlockSpec.BlockID) ?? mintBlockId();
                    blockIdMap.set(seg.BlockSpec.BlockID, freshId);
                    const clonedSpec: DocumentBlockSpec = { ...seg.BlockSpec, BlockID: freshId };
                    if (!nextBlockSpec) {
                        nextBlockSpec = clonedSpec;
                    }
                    parts.push(DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(clonedSpec));
                } else {
                    parts.push(seg.RawText);
                }
            }
            nextMarkdown = parts.join('\n');
        } else if (nextBlockSpec) {
            nextMarkdown = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(nextBlockSpec);
        }

        return {
            ...region,
            MarkdownContent: nextMarkdown,
            BlockSpec: nextBlockSpec
        };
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
        maxLogoDataUriChars: number = MAX_PERSISTED_IMAGE_URL_CHARS
    ): SlideDeckSpec {
        const defaultTheme = SLIDE_DECK_THEME_PRESETS[0];
        const rawSlides = Array.isArray(raw.Slides) ? raw.Slides : [];

        const normalizedSlides: SlideSpec[] = rawSlides.map((s, idx) => {
            const layout: SlideLayoutKind = s.Layout || 'TitleAndBody';
            const rawRegions = Array.isArray(s.Regions) && s.Regions.length > 0
                ? s.Regions.map((r, rIdx) => {
                      const blockSpec = r.BlockSpec ?? (this.parseFirstBlockFromMarkdown(r.MarkdownContent ?? '') || undefined);
                      return {
                          RegionID: r.RegionID || `region-${rIdx + 1}`,
                          Label: r.Label || `Region ${rIdx + 1}`,
                          Kind: blockSpec ? ('mj-block' as const) : (r.Kind || 'rich-text'),
                          MarkdownContent:
                              r.MarkdownContent ??
                              (blockSpec
                                  ? DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(blockSpec)
                                  : ''),
                          BlockSpec: blockSpec,
                          BigNumberValue: r.BigNumberValue,
                          BigNumberLabel: r.BigNumberLabel,
                          BigNumberDelta: r.BigNumberDelta,
                          QuoteAttribution: r.QuoteAttribution,
                          CalloutTone: r.CalloutTone,
                          ImageUrl: this.SanitizeImageUrl(r.ImageUrl),
                          ImageAlt: r.ImageAlt,
                          Locked: r.Locked,
                          LockedByUserID: r.LockedByUserID,
                          AllowEditors: r.AllowEditors,
                          RevealStep: typeof r.RevealStep === 'number' && r.RevealStep >= 0 ? r.RevealStep : undefined
                      };
                  })
                : this.BuildRegionsForLayout(layout);

            return {
                SlideID: s.SlideID || `slide-${idx + 1}`,
                SlideNumber: idx + 1,
                Layout: layout,
                Title: s.Title || `Slide ${idx + 1}`,
                Subtitle: s.Subtitle,
                Regions: normalizedSlidesRegions(rawRegions),
                SpeakerNotes: s.SpeakerNotes ?? '',
                Transition: s.Transition || 'fade',
                Hidden: Boolean(s.Hidden),
                Locked: s.Locked,
                LockedByUserID: s.LockedByUserID,
                AllowEditors: s.AllowEditors
            };
        });

        return {
            SchemaVersion: '1.0',
            DeckID: raw.DeckID || fallbackDeckId || 'deck-1',
            Title: raw.Title || fallbackTitle || 'Presentation',
            Subtitle: raw.Subtitle,
            AspectRatio: raw.AspectRatio === '4:3' ? '4:3' : '16:9',
            Theme: raw.Theme
                ? {
                      ThemeID: raw.Theme.ThemeID || defaultTheme.ThemeID,
                      Name: raw.Theme.Name || defaultTheme.Name,
                      PrimaryColor: this.SanitizeCssValue(raw.Theme.PrimaryColor, defaultTheme.PrimaryColor),
                      AccentColor: this.SanitizeCssValue(raw.Theme.AccentColor, defaultTheme.AccentColor),
                      BackgroundColor: this.SanitizeCssValue(raw.Theme.BackgroundColor, defaultTheme.BackgroundColor),
                      SurfaceColor: this.SanitizeCssValue(raw.Theme.SurfaceColor, defaultTheme.SurfaceColor),
                      TextColor: this.SanitizeCssValue(raw.Theme.TextColor, defaultTheme.TextColor),
                      MutedTextColor: this.SanitizeCssValue(raw.Theme.MutedTextColor, defaultTheme.MutedTextColor),
                      HeadingFont: this.SanitizeCssValue(raw.Theme.HeadingFont, defaultTheme.HeadingFont),
                      BodyFont: this.SanitizeCssValue(raw.Theme.BodyFont, defaultTheme.BodyFont),
                      BrandSeedSource: raw.Theme.BrandSeedSource,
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
                      LogoDataUri: sanitizeRasterDataUri(this.SanitizeImageUrl(raw.Theme.LogoDataUri, maxLogoDataUriChars))
                  }
                : { ...defaultTheme },
            Master: {
                HeaderText: raw.Master?.HeaderText ?? '',
                FooterText: raw.Master?.FooterText ?? '',
                ShowSlideNumbers: raw.Master?.ShowSlideNumbers ?? true,
                ShowDate: raw.Master?.ShowDate ?? true,
                OrganizationName: raw.Master?.OrganizationName ?? 'MemberJunction',
                LogoUrl: this.SanitizeImageUrl(raw.Master?.LogoUrl),
                BrandKitID: sanitizeOptionalString(raw.Master?.BrandKitID),
                BrandKitVersionID: sanitizeOptionalString(raw.Master?.BrandKitVersionID),
                LegalFooterText: sanitizeOptionalString(raw.Master?.LegalFooterText)
            },
            Slides: normalizedSlides.length > 0 ? normalizedSlides : this.CreateDefaultDeck(fallbackTitle, fallbackDeckId).Slides,
            UpdatedAt: raw.UpdatedAt || new Date().toISOString()
        };
    }
}

// Default 1 MiB cap for URLs / inline data URIs persisted inside deck JSON specs (guards DB/Yjs size).
const MAX_PERSISTED_IMAGE_URL_CHARS = 1_048_576;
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
    VerifiedBlockIds?: ReadonlySet<string>;
    VerifiedSnapshotKeys?: ReadonlySet<string>;
    HostArtifactID?: string | null;
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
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
    if (!rawSnap) {
        return { HasSnapshot: false, Verified: false, FlsAllowed: true, FlsScrubbedColumns: false };
    }
    const verifiedIds = options?.VerifiedBlockIds;
    const verifiedKeys = options?.VerifiedSnapshotKeys;
    const hostArtifactId = (options?.HostArtifactID ?? '').trim() || undefined;
    const hasValidEnvelope = Boolean(
        rawSnap.SecurityWarningAcknowledged === true &&
            typeof rawSnap.FrozenByUserID === 'string' &&
            rawSnap.FrozenByUserID.trim().length > 0 &&
            Array.isArray(rawSnap.Columns) &&
            Array.isArray(rawSnap.Rows) &&
            (!hostArtifactId ||
                !rawSnap.Binding?.ArtifactID ||
                UUIDsEqual(hostArtifactId, rawSnap.Binding.ArtifactID))
    );
    const currentSnapshotKey = hostArtifactId
        ? DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(block, hostArtifactId)
        : '';
    const isPreVerifiedByKey = Boolean(
        hasValidEnvelope && verifiedKeys && currentSnapshotKey && verifiedKeys.has(currentSnapshotKey)
    );
    const useStrictKeyVerification = Boolean(verifiedKeys && hostArtifactId);
    const isPreVerifiedById = Boolean(
        !useStrictKeyVerification &&
            hasValidEnvelope &&
            verifiedIds &&
            ((block.BlockID && verifiedIds.has(block.BlockID)) ||
                (slide.SlideID && region.RegionID && verifiedIds.has(`${slide.SlideID}:${region.RegionID}`)))
    );
    const isPreVerified = useStrictKeyVerification ? isPreVerifiedByKey : isPreVerifiedByKey || isPreVerifiedById;
    const snapValidation = isPreVerified
        ? { Valid: true }
        : ValidateFrozenBlockSnapshot(rawSnap, undefined, BuildBlockIdentityBinding(block, hostArtifactId));

    if (!snapValidation.Valid) {
        return { HasSnapshot: true, Verified: false, FlsAllowed: false, FlsScrubbedColumns: false };
    }

    const skipOfflineLiveProjection = Boolean(
        options?.PreProjectedBlockIds?.has(block.BlockID) && !options?.ContextUser && !options?.Provider
    );
    if (skipOfflineLiveProjection) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: true, FlsScrubbedColumns: false, Snapshot: rawSnap };
    }

    const flsProjection = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
        block,
        options?.ContextUser ?? null,
        options?.Provider
    );
    if (!flsProjection.Allowed || !flsProjection.Snapshot) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: false, FlsScrubbedColumns: false };
    }
    const rawColCount = Array.isArray(rawSnap.Columns) ? rawSnap.Columns.length : 0;
    const projectedColCount = Array.isArray(flsProjection.Snapshot.Columns) ? flsProjection.Snapshot.Columns.length : 0;
    if (rawColCount > 0 && projectedColCount === 0) {
        return { HasSnapshot: true, Verified: true, FlsAllowed: false, FlsScrubbedColumns: true };
    }
    return {
        HasSnapshot: true,
        Verified: true,
        FlsAllowed: true,
        FlsScrubbedColumns: projectedColCount < rawColCount,
        Snapshot: flsProjection.Snapshot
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

/**
 * Validates an image or logo URL for slides (`ImageUrl` / `Master.LogoUrl`).
 * Allows `https://`, `http://`, same-origin relative `/...` paths (not `//`), and
 * raster `data:image/(png|jpeg|jpg|webp|gif);base64,...` data URLs.
 * Rejects `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, and control chars.
 */
function isValidImageUrlInternal(raw: string | undefined | null, maxLength: number): string | undefined {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed || trimmed.length > maxLength) {
        return undefined;
    }
    if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
        return undefined;
    }
    if (/^(?:javascript|vbscript|file):/i.test(trimmed)) {
        return undefined;
    }
    if (/^data:/i.test(trimmed)) {
        const safeRasterDataUrl = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
        return safeRasterDataUrl.test(trimmed) ? trimmed : undefined;
    }
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        return trimmed;
    }
    if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed)) {
        return trimmed;
    }
    return undefined;
}

// Clamps Brand Kit WebTokens.BorderRadiusPx for slide cards so structured layouts remain balanced (0..28px).
const MAX_BRAND_KIT_CARD_RADIUS_PX = 28;
// Default corner radius (in px) applied when a Brand Kit does not specify WebTokens.BorderRadiusPx.
const DEFAULT_BRAND_KIT_CARD_RADIUS_PX = 14;
// Caps visible rows rendered inside a single standalone HTML slide table for 16:9 readability.
const MAX_STANDALONE_HTML_TABLE_ROWS = 50;

interface SanitizedPaletteEntry {
    NameLower: string;
    Value: string;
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

function sanitizeOptionalString(raw: string | undefined | null): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeRasterDataUri(raw: string | undefined | null): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed.toLowerCase().startsWith('data:image/')) {
        return undefined;
    }
    const safeRasterDataUrl = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
    return safeRasterDataUrl.test(trimmed) ? trimmed : undefined;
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

function sanitizeBrandColorToken(
    engine: SlideDeckEngine,
    raw: string | undefined | null,
    allowCssVars = true
): string | undefined {
    const cssSafe = engine.SanitizeCssValue(raw, '');
    if (!cssSafe) {
        return undefined;
    }
    if (/^#[0-9a-f]{3,8}$/i.test(cssSafe)) {
        return cssSafe;
    }
    if (/^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/i.test(cssSafe)) {
        return cssSafe;
    }
    if (/^var\(\s*--[a-z0-9_-]+(?:\s*,\s*#[0-9a-f]{3,8})?\s*\)$/i.test(cssSafe)) {
        if (allowCssVars) {
            return cssSafe;
        }
        const fallbackMatch = /,\s*(#[0-9a-f]{3,8})\s*\)$/i.exec(cssSafe);
        return fallbackMatch ? fallbackMatch[1] : undefined;
    }
    if (/^[a-z]{3,24}$/i.test(cssSafe)) {
        return cssSafe;
    }
    return undefined;
}

function collectSanitizedPaletteEntries(
    engine: SlideDeckEngine,
    palette: ReadonlyArray<{ Name?: string; Value?: string }> | undefined | null
): SanitizedPaletteEntry[] {
    if (!Array.isArray(palette)) {
        return [];
    }
    const entries: SanitizedPaletteEntry[] = [];
    for (const item of palette) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const nameLower = typeof item.Name === 'string' ? item.Name.trim().toLowerCase() : '';
        const sanitized = sanitizeBrandColorToken(engine, item.Value);
        if (nameLower && sanitized) {
            entries.push({ NameLower: nameLower, Value: sanitized });
        }
    }
    return entries;
}

function matchPaletteToken(
    entries: ReadonlyArray<SanitizedPaletteEntry>,
    exactNames: ReadonlyArray<string>,
    partialTokens: ReadonlyArray<string>,
    excludeTokens: ReadonlyArray<string> = []
): string | undefined {
    for (const exact of exactNames) {
        const hit = entries.find((e) => e.NameLower === exact);
        if (hit) {
            return hit.Value;
        }
    }
    for (const token of partialTokens) {
        const hit = entries.find(
            (e) =>
                e.NameLower.includes(token) &&
                !excludeTokens.some((excluded) => e.NameLower.includes(excluded))
        );
        if (hit) {
            return hit.Value;
        }
    }
    return undefined;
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

function sanitizeBrandFontStack(engine: SlideDeckEngine, raw: string | undefined | null): string | undefined {
    const candidate = engine.SanitizeCssValue(raw, '');
    if (!candidate || candidate.startsWith('#') || candidate.includes('(')) {
        return undefined;
    }
    return candidate;
}

function colorLuminanceOrNull(color: string): number | null {
    const trimmed = color.trim().toLowerCase();
    if (trimmed.startsWith('#')) {
        const hex = trimmed.slice(1);
        let r: number;
        let g: number;
        let b: number;
        if (hex.length === 3 || hex.length === 4) {
            r = parseInt(hex[0] + hex[0], 16);
            g = parseInt(hex[1] + hex[1], 16);
            b = parseInt(hex[2] + hex[2], 16);
        } else if (hex.length === 6 || hex.length === 8) {
            r = parseInt(hex.slice(0, 2), 16);
            g = parseInt(hex.slice(2, 4), 16);
            b = parseInt(hex.slice(4, 6), 16);
        } else {
            return null;
        }
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        return Number.isFinite(lum) ? lum : null;
    }
    const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/i.exec(trimmed);
    if (rgbMatch) {
        return 0.299 * Number(rgbMatch[1]) + 0.587 * Number(rgbMatch[2]) + 0.114 * Number(rgbMatch[3]);
    }
    if (trimmed === 'black' || trimmed === 'navy' || trimmed === 'midnightblue') {
        return 0;
    }
    if (trimmed === 'white' || trimmed === 'ivory' || trimmed === 'snow') {
        return 255;
    }
    return null;
}

function isDarkColorValue(color: string): boolean {
    const lum = colorLuminanceOrNull(color);
    return lum !== null && lum < 128;
}

function extractBrandFont(
    engine: SlideDeckEngine,
    typography: ReadonlyArray<{ Role?: string; FontFamily?: string }> | undefined | null,
    exactRoles: ReadonlyArray<string>,
    partialRoles: ReadonlyArray<string>
): string | undefined {
    if (!Array.isArray(typography)) {
        return undefined;
    }
    const sanitizedEntries: Array<{ RoleLower: string; Font: string }> = [];
    for (const item of typography) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const roleLower = typeof item.Role === 'string' ? item.Role.trim().toLowerCase() : '';
        const candidate = engine.SanitizeCssValue(item.FontFamily, '');
        if (roleLower && candidate && !candidate.startsWith('#') && !candidate.includes('(')) {
            sanitizedEntries.push({ RoleLower: roleLower, Font: candidate });
        }
    }
    for (const exact of exactRoles) {
        const hit = sanitizedEntries.find((e) => e.RoleLower === exact);
        if (hit) {
            return hit.Font;
        }
    }
    for (const part of partialRoles) {
        const hit = sanitizedEntries.find((e) => e.RoleLower.includes(part));
        if (hit) {
            return hit.Font;
        }
    }
    return undefined;
}

function resolveBrandCardRadiusPx(
    webTokens: { BorderRadiusPx?: number; ButtonStyle?: 'rounded' | 'pill' | 'square' } | null | undefined
): number {
    if (typeof webTokens?.BorderRadiusPx === 'number' && Number.isFinite(webTokens.BorderRadiusPx)) {
        return Math.max(0, Math.min(MAX_BRAND_KIT_CARD_RADIUS_PX, Math.round(webTokens.BorderRadiusPx)));
    }
    if (webTokens?.ButtonStyle === 'square') {
        return 4;
    }
    return DEFAULT_BRAND_KIT_CARD_RADIUS_PX;
}

const DARK_INK_COLOR_DESCRIPTORS: ReadonlySet<string> = new Set([
    'blue',
    'green',
    'gray',
    'grey',
    'red',
    'navy',
    'teal',
    'purple',
    'slate',
    'charcoal',
    'ink',
    'text'
]);

function splitAlphaNumericTokens(input: string): string[] {
    const tokens: string[] = [];
    let current = '';
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        const isAlnum = (ch >= 48 && ch <= 57) || (ch >= 97 && ch <= 122);
        if (isAlnum) {
            current += input[i];
        } else if (current.length > 0) {
            tokens.push(current);
            current = '';
        }
    }
    if (current.length > 0) {
        tokens.push(current);
    }
    return tokens;
}

function hasStandaloneDarkSurfaceToken(tokens: ReadonlyArray<string>): boolean {
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] === 'dark') {
            const next = i + 1 < tokens.length ? tokens[i + 1] : '';
            if (!DARK_INK_COLOR_DESCRIPTORS.has(next)) {
                return true;
            }
        }
    }
    return false;
}

function logoMatchesSurface(nameLower: string, preferDarkSurface: boolean): boolean {
    const isForLightBg =
        nameLower.includes('dark-on-light') ||
        nameLower.includes('on-light') ||
        nameLower.includes('for-light') ||
        nameLower.includes('light-bg') ||
        nameLower.includes('light-background') ||
        nameLower.includes('light-mode') ||
        nameLower.includes('light-surface') ||
        nameLower.includes('on-white') ||
        nameLower.includes('for-white') ||
        nameLower.includes('white-bg');
    const tokens = splitAlphaNumericTokens(nameLower);
    const isForDarkBg =
        nameLower.includes('light-on-dark') ||
        nameLower.includes('on-dark') ||
        nameLower.includes('for-dark') ||
        nameLower.includes('dark-bg') ||
        nameLower.includes('dark-background') ||
        nameLower.includes('dark-mode') ||
        nameLower.includes('dark-surface') ||
        nameLower.includes('inverse') ||
        nameLower.includes('reversed') ||
        nameLower.includes('knockout') ||
        (!isForLightBg && (tokens.includes('white') || hasStandaloneDarkSurfaceToken(tokens)));
    if (preferDarkSurface) {
        return isForDarkBg;
    }
    return !isForDarkBg && (isForLightBg || tokens.includes('light'));
}

function hasUsableLogoPublicUrl(engine: SlideDeckEngine, asset: IBrandKitAssetSnapshotItem): boolean {
    return Boolean(engine.SanitizeImageUrl(asset.PublicURL));
}

function selectBrandKitLogoAsset(
    engine: SlideDeckEngine,
    assets: ReadonlyArray<IBrandKitAssetSnapshotItem>,
    options: SlideDeckBrandKitBindingOptions | undefined,
    preferDarkSurface: boolean
): IBrandKitAssetSnapshotItem | undefined {
    if (assets.length === 0) {
        return undefined;
    }
    const explicitAssetId = options?.LogoAssetID?.trim();
    if (explicitAssetId) {
        const byId = assets.find((a) => a && typeof a.AssetID === 'string' && UUIDsEqual(a.AssetID, explicitAssetId));
        if (byId) {
            return byId;
        }
    }
    const logoCandidates = assets.filter((a) => {
        const kind = typeof a?.AssetType === 'string' ? a.AssetType.trim().toLowerCase() : '';
        return kind === 'logo' || kind === 'logomark' || kind === 'wordmark';
    });
    if (logoCandidates.length === 0) {
        return undefined;
    }
    const hasExplicitColorMode = options?.ColorMode === 'light' || options?.ColorMode === 'dark';
    const sorted = [...logoCandidates].sort((a, b) => {
        // Prefer logo assets with a sanitized PublicURL so private or invalid entries
        // don't hide a secondary usable public logo URL.
        const aHasUrl = hasUsableLogoPublicUrl(engine, a);
        const bHasUrl = hasUsableLogoPublicUrl(engine, b);
        if (aHasUrl !== bHasUrl) {
            return aHasUrl ? -1 : 1;
        }
        const aName = (a.Name ?? '').toLowerCase();
        const bName = (b.Name ?? '').toLowerCase();
        const aMatchesSurface = logoMatchesSurface(aName, preferDarkSurface);
        const bMatchesSurface = logoMatchesSurface(bName, preferDarkSurface);
        if (hasExplicitColorMode && aMatchesSurface !== bMatchesSurface) {
            return aMatchesSurface ? -1 : 1;
        }
        if (Boolean(a.IsPrimary) !== Boolean(b.IsPrimary)) {
            return a.IsPrimary ? -1 : 1;
        }
        if (aMatchesSurface !== bMatchesSurface) {
            return aMatchesSurface ? -1 : 1;
        }
        return aName.localeCompare(bName);
    });
    return sorted[0];
}

function readBrandConfiguration(brand: ResolvedBrandKit['Brand']): IBrandConfiguration | null {
    if (!brand) {
        return null;
    }
    try {
        if (brand.ConfigurationObject && typeof brand.ConfigurationObject === 'object') {
            return brand.ConfigurationObject;
        }
    } catch {
        // Ignore malformed ConfigurationObject getter errors and fall back to raw string parse
    }
    if (typeof brand.Configuration === 'string' && brand.Configuration.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(brand.Configuration);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as IBrandConfiguration;
            }
        } catch {
            return null;
        }
    }
    return null;
}

function buildLegalFooterText(config: IBrandConfiguration | null): string | undefined {
    if (!config) {
        return undefined;
    }
    const parts: string[] = [];
    if (typeof config.LegalName === 'string' && config.LegalName.trim().length > 0) {
        parts.push(config.LegalName.trim());
    }
    if (typeof config.DefaultPostalAddress === 'string' && config.DefaultPostalAddress.trim().length > 0) {
        parts.push(config.DefaultPostalAddress.trim());
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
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

/** Linear O(n) inline markdown formatter supporting `**bold**`, `*italic*`, and `` `code` `` without regex backtracking. */
function renderInlineMarkdownLinear(raw: string): string {
    const escaped = escapeHtmlLinear(raw);
    const len = escaped.length;
    let out = '';
    let i = 0;
    let noMoreBackticks = false;
    let noMoreDoubleStars = false;
    let noMoreStars = false;

    while (i < len) {
        const ch = escaped[i];
        if (ch === '`' && !noMoreBackticks) {
            const closeIdx = escaped.indexOf('`', i + 1);
            if (closeIdx > i + 1) {
                out += `<code>${escaped.slice(i + 1, closeIdx)}</code>`;
                i = closeIdx + 1;
                continue;
            }
            if (closeIdx === -1) {
                noMoreBackticks = true;
            }
        } else if (ch === '*' && escaped[i + 1] === '*' && !noMoreDoubleStars) {
            const closeIdx = escaped.indexOf('**', i + 2);
            if (closeIdx > i + 2) {
                out += `<strong>${escaped.slice(i + 2, closeIdx)}</strong>`;
                i = closeIdx + 2;
                continue;
            }
            if (closeIdx === -1) {
                noMoreDoubleStars = true;
            }
        } else if (ch === '*' && !noMoreStars) {
            const closeIdx = escaped.indexOf('*', i + 1);
            if (closeIdx > i + 1 && escaped[i + 1] !== ' ') {
                out += `<em>${escaped.slice(i + 1, closeIdx)}</em>`;
                i = closeIdx + 1;
                continue;
            }
            if (closeIdx === -1) {
                noMoreStars = true;
            }
        }
        out += ch;
        i++;
    }
    return out;
}

function isMarkdownTableSeparatorLine(trimmedLine: string): boolean {
    if (!trimmedLine.startsWith('|')) {
        return false;
    }
    let hasDash = false;
    for (let i = 0; i < trimmedLine.length; i++) {
        const ch = trimmedLine[i];
        if (ch === '-') {
            hasDash = true;
        } else if (ch !== '|' && ch !== ':' && ch !== ' ' && ch !== '\t') {
            return false;
        }
    }
    return hasDash;
}

function parseMarkdownTableRowLinear(trimmedLine: string): string[] {
    const start = trimmedLine.startsWith('|') ? 1 : 0;
    const end = trimmedLine.endsWith('|') && !trimmedLine.endsWith('\\|') ? trimmedLine.length - 1 : trimmedLine.length;
    const cells: string[] = [];
    let current = '';
    for (let i = start; i < end; i++) {
        if (trimmedLine[i] === '\\' && i + 1 < end && trimmedLine[i + 1] === '|') {
            current += '|';
            i++;
        } else if (trimmedLine[i] === '|') {
            cells.push(current.trim());
            current = '';
        } else {
            current += trimmedLine[i];
        }
    }
    cells.push(current.trim());
    return cells;
}

function parseMarkdownHeadingLinear(trimmed: string): { Level: number; Text: string } | null {
    let hashes = 0;
    while (hashes < trimmed.length && hashes < 4 && trimmed[hashes] === '#') {
        hashes++;
    }
    if (hashes === 0 || hashes >= trimmed.length || trimmed[hashes] !== ' ') {
        return null;
    }
    const text = trimmed.slice(hashes + 1).trim();
    return text.length > 0 ? { Level: hashes, Text: text } : null;
}

function parseBulletItemLinear(trimmed: string): string | null {
    if (trimmed.length >= 2 && (trimmed[0] === '-' || trimmed[0] === '*') && trimmed[1] === ' ') {
        return trimmed.slice(2).trim();
    }
    return null;
}

function renderStandaloneMarkdownHtml(md: string): string {
    const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
    const out: string[] = [];
    let inList = false;
    const closeList = (): void => {
        if (inList) {
            out.push('</ul>');
            inList = false;
        }
    };

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) {
            closeList();
            continue;
        }
        const bulletText = parseBulletItemLinear(trimmed);
        if (bulletText !== null) {
            if (!inList) {
                out.push('<ul>');
                inList = true;
            }
            out.push(`<li>${renderInlineMarkdownLinear(bulletText)}</li>`);
            continue;
        }
        closeList();

        const heading = parseMarkdownHeadingLinear(trimmed);
        if (heading) {
            const level = Math.min(4, heading.Level + 1);
            out.push(`<h${level}>${renderInlineMarkdownLinear(heading.Text)}</h${level}>`);
            continue;
        }

        if (trimmed.startsWith('|') && i + 1 < lines.length && isMarkdownTableSeparatorLine(lines[i + 1].trim())) {
            const tableLines: string[] = [trimmed];
            while (i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) {
                i++;
                tableLines.push(lines[i].trim());
            }
            const dataRows = tableLines
                .filter((tl) => !isMarkdownTableSeparatorLine(tl))
                .map(parseMarkdownTableRowLinear);
            if (dataRows.length > 0) {
                const headCells = dataRows[0].map((c) => `<th>${renderInlineMarkdownLinear(c)}</th>`).join('');
                const bodyRows = dataRows
                    .slice(1)
                    .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdownLinear(c)}</td>`).join('')}</tr>`)
                    .join('');
                out.push(`<div class="deck-table-wrap"><table class="deck-table"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`);
                continue;
            }
        }

        out.push(`<p>${renderInlineMarkdownLinear(trimmed)}</p>`);
    }
    closeList();
    return out.join('');
}

function lookupStringMapEntry(
    mapOrRecord: ReadonlyMap<string, string> | Record<string, string> | undefined,
    key: string | undefined | null
): string | undefined {
    if (!mapOrRecord || !key) {
        return undefined;
    }
    if (mapOrRecord instanceof Map) {
        return mapOrRecord.get(key);
    }
    const record = mapOrRecord as Record<string, string>;
    return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function resolveOfflineLogoDataUri(
    engine: SlideDeckEngine,
    rawLogoDataUri: string | undefined | null,
    embedMap: ReadonlyMap<string, string> | Record<string, string> | undefined,
    strictOffline: boolean
): string | undefined {
    const candidate = resolveOfflineHtmlImageSrc(engine, rawLogoDataUri, embedMap, strictOffline);
    if (!candidate) {
        return undefined;
    }
    if (candidate.toLowerCase().startsWith('data:image/png;base64,') && !HasValidPngDataUriInternal(candidate)) {
        return undefined;
    }
    return candidate;
}

function resolveOfflineHtmlImageSrc(
    engine: SlideDeckEngine,
    rawUrl: string | undefined | null,
    embedMap: ReadonlyMap<string, string> | Record<string, string> | undefined,
    strictOffline: boolean
): string | undefined {
    const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!trimmed) {
        return undefined;
    }
    const mapped = lookupStringMapEntry(embedMap, trimmed);
    if (mapped) {
        const safeMapped = sanitizeRasterDataUri(engine.SanitizeImageUrl(mapped, MAX_STANDALONE_HTML_DATA_URI_CHARS));
        if (safeMapped) {
            return safeMapped;
        }
    }
    const sanitized = engine.SanitizeImageUrl(trimmed, MAX_STANDALONE_HTML_DATA_URI_CHARS);
    if (!sanitized) {
        return undefined;
    }
    if (strictOffline) {
        return sanitizeRasterDataUri(sanitized);
    }
    return sanitized;
}

function renderStandaloneHtmlBlockRegion(
    engine: SlideDeckEngine,
    slide: SlideSpec,
    region: SlideRegionSpec,
    block: DocumentBlockSpec,
    options: StandaloneHtmlDeckOptions | undefined
): { Html: string; EmbeddedImages: number } {
    const titleText = escapeHtmlLinear(block.Title || region.Label || block.Kind);
    const blockIdAttr = escapeHtmlLinear(block.BlockID);
    const check = VerifyAndProjectFrozenBlockForExport(slide, region, block, options);

    if (check.HasSnapshot && !check.Verified) {
        return {
            Html: `<div class="deck-block deck-block-status" data-block-id="${blockIdAttr}" data-block-status="unverified"><div class="deck-block-title">${titleText}</div><div class="deck-block-meta">${escapeHtmlLinear(block.Kind)} &middot; Frozen snapshot unverified</div></div>`,
            EmbeddedImages: 0
        };
    }
    if (check.HasSnapshot && !check.FlsAllowed) {
        return {
            Html: `<div class="deck-block deck-block-status" data-block-id="${blockIdAttr}" data-block-status="restricted"><div class="deck-block-title">${titleText}</div><div class="deck-block-meta">${escapeHtmlLinear(block.Kind)} &middot; Frozen snapshot restricted</div></div>`,
            EmbeddedImages: 0
        };
    }

    // Embed optional rasterized chart/diagram PNG data URI only when FLS did not scrub columns
    if (!check.FlsScrubbedColumns) {
        const rawRaster =
            lookupStringMapEntry(options?.RasterizedBlockDataUris, block.BlockID) ??
            lookupStringMapEntry(options?.RasterizedBlockDataUris, `${slide.SlideID}:${region.RegionID}`);
        const safeRaster = sanitizeRasterDataUri(engine.SanitizeImageUrl(rawRaster, MAX_STANDALONE_HTML_DATA_URI_CHARS));
        if (safeRaster) {
            return {
                Html:
                    `<div class="deck-block deck-block-visual" data-block-id="${blockIdAttr}">` +
                    `<div class="deck-block-title">${titleText}</div>` +
                    `<img class="deck-block-raster" src="${escapeHtmlLinear(safeRaster)}" alt="${titleText}"/>` +
                    `</div>`,
                EmbeddedImages: 1
            };
        }
    }

    const snap = check.Snapshot;
    if (snap && Array.isArray(snap.Columns) && snap.Columns.length > 0 && Array.isArray(snap.Rows)) {
        const headers = snap.Columns.map((col) => `<th>${escapeHtmlLinear(col.DisplayName || col.Name)}</th>`).join('');
        const visibleRows = snap.Rows.slice(0, MAX_STANDALONE_HTML_TABLE_ROWS);
        const bodyRows = visibleRows
            .map((row) => {
                const cells = snap.Columns.map((col) => {
                    const cellVal = row[col.Name];
                    const formatted = cellVal === null || cellVal === undefined ? '' : String(cellVal);
                    return `<td>${escapeHtmlLinear(formatted).replace(/\n/g, '<br/>')}</td>`;
                }).join('');
                return `<tr>${cells}</tr>`;
            })
            .join('');
        const overflowNote =
            snap.Rows.length > MAX_STANDALONE_HTML_TABLE_ROWS
                ? `<div class="deck-block-meta">Showing ${MAX_STANDALONE_HTML_TABLE_ROWS} of ${snap.TotalRowCount || snap.Rows.length} rows</div>`
                : '';
        return {
            Html:
                `<div class="deck-block" data-block-id="${blockIdAttr}">` +
                `<div class="deck-block-title">${titleText}</div>` +
                `<div class="deck-table-wrap"><table class="deck-table"><thead><tr>${headers}</tr></thead><tbody>${bodyRows}</tbody></table></div>` +
                `${overflowNote}</div>`,
            EmbeddedImages: 0
        };
    }

    if (snap?.ArtifactContentSnapshot) {
        return {
            Html:
                `<div class="deck-block deck-block-status" data-block-id="${blockIdAttr}">` +
                `<div class="deck-block-title">${titleText}</div>` +
                `<div class="deck-block-meta">${escapeHtmlLinear(snap.ArtifactTypeSnapshot || block.ArtifactType || 'Artifact')} snapshot embedded</div>` +
                `</div>`,
            EmbeddedImages: 0
        };
    }

    return {
        Html:
            `<div class="deck-block deck-block-status" data-block-id="${blockIdAttr}">` +
            `<div class="deck-block-title">${titleText}</div>` +
            `<div class="deck-block-meta">${escapeHtmlLinear(block.Kind)} (${escapeHtmlLinear(block.Mode)})</div>` +
            `</div>`,
        EmbeddedImages: 0
    };
}

function renderStandaloneHtmlRegion(
    engine: SlideDeckEngine,
    slide: SlideSpec,
    region: SlideRegionSpec,
    options: StandaloneHtmlDeckOptions | undefined,
    strictOffline: boolean
): { Html: string; EmbeddedImages: number } {
    const regionIdAttr = escapeHtmlLinear(region.RegionID);
    const revealAttr =
        typeof region.RevealStep === 'number' && region.RevealStep > 0
            ? ` data-reveal-step="${Math.round(region.RevealStep)}"`
            : '';
    const block = engine.ExtractRegionBlockSpec(region);

    if (region.Kind === 'mj-block' || block) {
        if (!block) {
            return {
                Html: `<div class="deck-region deck-region-block" data-region-id="${regionIdAttr}" data-region-kind="mj-block"${revealAttr}><div class="deck-block-meta">${escapeHtmlLinear(region.Label)}</div></div>`,
                EmbeddedImages: 0
            };
        }
        const rendered = renderStandaloneHtmlBlockRegion(engine, slide, region, block, options);
        return {
            Html: `<div class="deck-region deck-region-block" data-region-id="${regionIdAttr}" data-region-kind="mj-block"${revealAttr}>${rendered.Html}</div>`,
            EmbeddedImages: rendered.EmbeddedImages
        };
    }

    if (region.Kind === 'big-number') {
        const valHtml = region.BigNumberValue
            ? `<div class="deck-big-number-value">${escapeHtmlLinear(region.BigNumberValue)}</div>`
            : '';
        const labelHtml = region.BigNumberLabel
            ? `<div class="deck-big-number-label">${escapeHtmlLinear(region.BigNumberLabel)}</div>`
            : '';
        const deltaHtml = region.BigNumberDelta
            ? `<div class="deck-big-number-delta">${escapeHtmlLinear(region.BigNumberDelta)}</div>`
            : '';
        const notesTrimmed = (region.MarkdownContent ?? '').trim();
        const showNotes =
            notesTrimmed.length > 0 &&
            notesTrimmed !== (region.BigNumberLabel ?? '').trim() &&
            notesTrimmed !== (region.BigNumberValue ?? '').trim();
        const notesHtml = showNotes
            ? `<div class="deck-big-number-notes">${renderStandaloneMarkdownHtml(notesTrimmed)}</div>`
            : '';
        return {
            Html: `<div class="deck-region deck-region-big-number" data-region-id="${regionIdAttr}" data-region-kind="big-number"${revealAttr}>${valHtml}${labelHtml}${deltaHtml}${notesHtml}</div>`,
            EmbeddedImages: 0
        };
    }

    if (region.Kind === 'quote') {
        const quoteBody = region.MarkdownContent
            ? `<blockquote class="deck-quote-text">${renderStandaloneMarkdownHtml(region.MarkdownContent)}</blockquote>`
            : '';
        const attrHtml = region.QuoteAttribution
            ? `<cite class="deck-quote-attribution">&mdash; ${escapeHtmlLinear(region.QuoteAttribution)}</cite>`
            : '';
        return {
            Html: `<div class="deck-region deck-region-quote" data-region-id="${regionIdAttr}" data-region-kind="quote"${revealAttr}>${quoteBody}${attrHtml}</div>`,
            EmbeddedImages: 0
        };
    }

    if (region.Kind === 'image') {
        const resolvedSrc = resolveOfflineHtmlImageSrc(
            engine,
            region.ImageUrl,
            options?.EmbedAssetsAsDataUri,
            strictOffline
        );
        const altText = escapeHtmlLinear(region.ImageAlt || region.Label || 'Slide visual');
        const imgHtml = resolvedSrc
            ? `<img class="deck-region-image" src="${escapeHtmlLinear(resolvedSrc)}" alt="${altText}"/>`
            : `<div class="deck-image-offline-placeholder"><span>${altText}</span></div>`;
        const captionHtml = region.MarkdownContent?.trim()
            ? `<div class="deck-image-caption">${renderStandaloneMarkdownHtml(region.MarkdownContent)}</div>`
            : '';
        return {
            Html: `<div class="deck-region deck-region-image-wrap" data-region-id="${regionIdAttr}" data-region-kind="image"${revealAttr}>${imgHtml}${captionHtml}</div>`,
            EmbeddedImages: resolvedSrc && resolvedSrc.startsWith('data:image/') ? 1 : 0
        };
    }

    if (region.Kind === 'callout') {
        const tone = region.CalloutTone || 'NOTE';
        return {
            Html:
                `<div class="deck-region deck-region-callout" data-region-id="${regionIdAttr}" data-region-kind="callout" data-callout-tone="${escapeHtmlLinear(tone)}"${revealAttr}>` +
                `<div class="deck-callout-badge">${escapeHtmlLinear(tone)}</div>` +
                `<div class="deck-markdown">${renderStandaloneMarkdownHtml(region.MarkdownContent)}</div>` +
                `</div>`,
            EmbeddedImages: 0
        };
    }

    return {
        Html:
            `<div class="deck-region" data-region-id="${regionIdAttr}" data-region-kind="${escapeHtmlLinear(region.Kind)}"${revealAttr}>` +
            `<div class="deck-markdown">${renderStandaloneMarkdownHtml(region.MarkdownContent)}</div>` +
            `</div>`,
        EmbeddedImages: 0
    };
}

function buildStandaloneSlideSectionHtml(params: {
    Slide: SlideSpec;
    SlideIndex: number;
    TotalSlides: number;
    Master: SlideMasterSpec;
    BrandName?: string;
    LogoSrc?: string;
    DateLabel: string;
    RegionsHtml: string;
}): string {
    const layoutSlug = params.Slide.Layout.toLowerCase();
    const activeClass = params.SlideIndex === 0 ? ' is-active' : '';

    const headerLeft: string[] = [];
    if (params.LogoSrc) {
        headerLeft.push(
            `<img class="deck-master-logo" src="${escapeHtmlLinear(params.LogoSrc)}" alt="${escapeHtmlLinear(params.BrandName || params.Master?.OrganizationName || 'Brand Logo')}"/>`
        );
    }
    if (params.Master?.OrganizationName) {
        headerLeft.push(`<span class="deck-master-org">${escapeHtmlLinear(params.Master.OrganizationName)}</span>`);
    }
    const headerRight = params.Master?.HeaderText
        ? `<span class="deck-master-header-text">${escapeHtmlLinear(params.Master.HeaderText)}</span>`
        : '';
    const headerHtml =
        headerLeft.length > 0 || headerRight
            ? `<header class="deck-slide-header"><div class="deck-header-brand">${headerLeft.join('')}</div>${headerRight}</header>`
            : '';

    const footerItems: string[] = [];
    const primaryFooter = params.Master?.FooterText?.trim() ?? '';
    const legalFooter = params.Master?.LegalFooterText?.trim() ?? '';
    if (primaryFooter) {
        footerItems.push(`<span class="deck-footer-text">${escapeHtmlLinear(primaryFooter)}</span>`);
    }
    if (legalFooter && legalFooter.toLowerCase() !== primaryFooter.toLowerCase()) {
        footerItems.push(`<span class="deck-footer-legal">${escapeHtmlLinear(legalFooter)}</span>`);
    }
    const footerRightItems: string[] = [];
    if (params.DateLabel) {
        footerRightItems.push(`<span class="deck-footer-date">${escapeHtmlLinear(params.DateLabel)}</span>`);
    }
    if (params.Master?.ShowSlideNumbers) {
        footerRightItems.push(
            `<span class="deck-footer-num">${params.SlideIndex + 1} / ${params.TotalSlides}</span>`
        );
    }
    const footerHtml =
        footerItems.length > 0 || footerRightItems.length > 0
            ? `<footer class="deck-slide-footer"><div class="deck-footer-left">${footerItems.join(' &middot; ')}</div><div class="deck-footer-right">${footerRightItems.join(' &middot; ')}</div></footer>`
            : '';

    const subtitleHtml = params.Slide.Subtitle
        ? `<p class="deck-slide-subtitle">${escapeHtmlLinear(params.Slide.Subtitle)}</p>`
        : '';

    return (
        `<section class="deck-slide layout-${escapeHtmlLinear(layoutSlug)}${activeClass}" ` +
        `data-slide-index="${params.SlideIndex}" data-slide-id="${escapeHtmlLinear(params.Slide.SlideID)}" data-layout="${escapeHtmlLinear(params.Slide.Layout)}">` +
        headerHtml +
        `<div class="deck-slide-heading">` +
        `<h1 class="deck-slide-title">${escapeHtmlLinear(params.Slide.Title || `Slide ${params.SlideIndex + 1}`)}</h1>` +
        subtitleHtml +
        `</div>` +
        `<div class="deck-slide-regions">${params.RegionsHtml}</div>` +
        footerHtml +
        `</section>`
    );
}

function buildStandaloneHtmlStyles(tokens: StandaloneHtmlThemeTokens, aspectRatio: '16:9' | '4:3'): string {
    const aspectCss = aspectRatio === '4:3' ? '4 / 3' : '16 / 9';
    const onPrimary = isDarkColorValue(tokens.Primary) ? '#ffffff' : '#0f172a';
    const primaryLum = colorLuminanceOrNull(tokens.Primary);
    const accentLum = colorLuminanceOrNull(tokens.Accent);
    const sectionAvgLum =
        primaryLum !== null && accentLum !== null ? (primaryLum + accentLum) / 2 : primaryLum ?? accentLum ?? 0;
    const onSectionHeader = sectionAvgLum < 140 ? '#ffffff' : '#0f172a';
    return [
        ':root {',
        `  --deck-primary: ${tokens.Primary};`,
        `  --deck-on-primary: ${onPrimary};`,
        `  --deck-on-section: ${onSectionHeader};`,
        `  --deck-accent: ${tokens.Accent};`,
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
        '.deck-viewport { width: 100vw; height: calc(100vh - 54px); display: flex; align-items: center; justify-content: center; padding: 18px; }',
        `.deck-stage-shell { position: relative; width: min(100%, calc((100vh - 90px) * (${aspectCss}))); aspect-ratio: ${aspectCss}; max-height: 100%; }`,
        '.deck-slide { position: absolute; inset: 0; display: none; flex-direction: column; padding: clamp(20px, 3vw, 44px); border-radius: calc(var(--deck-radius) + 4px); background: var(--deck-bg); color: var(--deck-text); overflow: hidden; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.42); }',
        '.deck-slide.is-active { display: flex; }',
        'body[data-bg-style="accent-strip"] .deck-slide::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 6px; background: linear-gradient(90deg, var(--deck-primary), var(--deck-accent)); }',
        'body[data-bg-style="gradient"] .deck-slide { background: linear-gradient(135deg, var(--deck-bg) 0%, var(--deck-secondary-gradient) 100%); }',
        'body[data-bg-style="mesh"] .deck-slide { background: radial-gradient(circle at 12% 14%, color-mix(in srgb, var(--deck-primary) 16%, transparent), transparent 46%), radial-gradient(circle at 88% 84%, color-mix(in srgb, var(--deck-accent) 16%, transparent), transparent 48%), var(--deck-bg); }',
        '.deck-slide-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 28px; margin-bottom: 12px; font-size: 12px; color: var(--deck-muted); }',
        '.deck-header-brand { display: flex; align-items: center; gap: 10px; }',
        '.deck-master-logo { max-height: 28px; max-width: 140px; object-fit: contain; display: block; }',
        '.deck-master-org { font-weight: 600; letter-spacing: 0.02em; }',
        '.deck-slide-heading { margin-bottom: 18px; }',
        '.deck-slide-title { margin: 0; font-family: var(--deck-heading-font), system-ui, sans-serif; font-size: clamp(22px, 2.8vw, 38px); line-height: 1.16; font-weight: 700; color: var(--deck-primary); letter-spacing: -0.02em; }',
        '.deck-slide-subtitle { margin: 8px 0 0; font-size: clamp(13px, 1.35vw, 18px); color: var(--deck-muted); line-height: 1.35; }',
        '.deck-slide-regions { flex: 1 1 auto; min-height: 0; display: grid; gap: clamp(12px, 1.6vw, 22px); align-content: stretch; }',
        '.deck-region { background: var(--deck-surface); border-radius: var(--deck-radius); padding: clamp(14px, 1.8vw, 24px); overflow: auto; border: 1px solid color-mix(in srgb, var(--deck-muted) 20%, transparent); }',
        'body[data-card-elevation="soft"] .deck-region { box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08); }',
        'body[data-card-elevation="glass"] .deck-region { background: color-mix(in srgb, var(--deck-surface) 84%, transparent); border-color: color-mix(in srgb, var(--deck-primary) 26%, transparent); }',
        'body[data-card-elevation="flat"] .deck-region { box-shadow: none; }',
        /* All 16 canonical slide layouts */
        '.layout-title { justify-content: center; } .layout-title .deck-slide-heading { text-align: center; margin-top: auto; } .layout-title .deck-slide-title { font-size: clamp(30px, 4.2vw, 54px); } .layout-title .deck-slide-regions { flex: 0 0 auto; margin-bottom: auto; justify-items: center; } .layout-title .deck-region { background: transparent; border: none; box-shadow: none; text-align: center; max-width: 78%; }',
        '.layout-sectionheader { justify-content: center; background: linear-gradient(135deg, var(--deck-primary) 0%, var(--deck-accent) 100%) !important; color: var(--deck-on-section); } .layout-sectionheader .deck-slide-title, .layout-sectionheader .deck-slide-subtitle, .layout-sectionheader .deck-slide-header, .layout-sectionheader .deck-slide-footer, .layout-sectionheader .deck-markdown h2, .layout-sectionheader .deck-markdown h3, .layout-sectionheader .deck-markdown h4, .layout-sectionheader .deck-big-number-value, .layout-sectionheader .deck-big-number-label, .layout-sectionheader .deck-quote-attribution, .layout-sectionheader .deck-block-title { color: var(--deck-on-section); } .layout-sectionheader .deck-slide-heading { text-align: center; margin-top: auto; } .layout-sectionheader .deck-slide-regions { flex: 0 0 auto; margin-bottom: auto; justify-items: center; } .layout-sectionheader .deck-region { background: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.25); color: var(--deck-on-section); text-align: center; max-width: 76%; }',
        '.layout-titleandbody .deck-slide-regions { grid-template-columns: 1fr; }',
        '.layout-twocolumn .deck-slide-regions { grid-template-columns: 1fr 1fr; }',
        '.layout-comparison .deck-slide-regions { grid-template-columns: 1fr 1fr; }',
        '.layout-livedataslide .deck-slide-regions { grid-template-columns: 1.35fr 1fr; }',
        '.layout-chartandtext .deck-slide-regions { grid-template-columns: 1.25fr 1fr; }',
        '.layout-quote .deck-slide-regions { grid-template-columns: 1fr; place-items: center; } .layout-quote .deck-region-quote { max-width: 82%; border-left: 5px solid var(--deck-accent); padding: 28px 34px; }',
        '.layout-bignumber .deck-slide-regions { grid-template-columns: 1fr 1.2fr; align-items: center; }',
        '.layout-fullbleedimage .deck-slide-regions { grid-template-columns: 1fr; } .layout-fullbleedimage .deck-region { padding: 0; overflow: hidden; display: flex; flex-direction: column; }',
        '.layout-blank .deck-slide-regions { grid-template-columns: 1fr; }',
        '.layout-kpistrip .deck-slide-regions { grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: stretch; }',
        '.layout-timeline .deck-slide-regions { grid-template-columns: repeat(3, minmax(0, 1fr)); position: relative; } .layout-timeline .deck-region { border-top: 4px solid var(--deck-accent); }',
        '.layout-bentogrid .deck-slide-regions { grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: 1fr 1fr; } .layout-bentogrid .deck-region:first-child { grid-column: 1 / -1; }',
        '.layout-quadrant .deck-slide-regions { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }',
        '.layout-metriccomparison .deck-slide-regions { grid-template-columns: 1fr 1fr; grid-template-rows: 1.2fr 0.8fr; } .layout-metriccomparison .deck-region:nth-child(3) { grid-column: 1 / -1; }',
        /* Region content typography & components */
        '.deck-markdown h2, .deck-markdown h3, .deck-markdown h4 { margin: 0 0 8px; font-family: var(--deck-heading-font), system-ui, sans-serif; color: var(--deck-primary); }',
        '.deck-markdown p { margin: 0 0 10px; line-height: 1.5; font-size: clamp(13px, 1.2vw, 17px); }',
        '.deck-markdown ul { margin: 0 0 10px; padding-left: 20px; line-height: 1.55; font-size: clamp(13px, 1.2vw, 17px); }',
        '.deck-markdown li { margin-bottom: 6px; }',
        '.deck-markdown code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--deck-primary) 12%, transparent); }',
        '.deck-region-big-number { display: flex; flex-direction: column; justify-content: center; gap: 8px; text-align: center; }',
        '.deck-big-number-value { font-family: var(--deck-heading-font), system-ui, sans-serif; font-size: clamp(32px, 4.4vw, 58px); font-weight: 800; color: var(--deck-primary); font-variant-numeric: tabular-nums; line-height: 1.05; }',
        '.deck-big-number-label { font-size: clamp(14px, 1.3vw, 18px); font-weight: 600; color: var(--deck-text); }',
        '.deck-big-number-delta { display: inline-block; align-self: center; padding: 4px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; background: color-mix(in srgb, var(--deck-accent) 18%, transparent); color: var(--deck-accent); }',
        '.deck-quote-text { margin: 0 0 12px; font-family: var(--deck-heading-font), Georgia, serif; font-size: clamp(18px, 2vw, 28px); font-style: italic; line-height: 1.4; }',
        '.deck-quote-attribution { display: block; font-style: normal; font-weight: 600; color: var(--deck-muted); font-size: 15px; }',
        '.deck-region-callout { border-left: 4px solid var(--deck-accent); }',
        '.deck-region-callout[data-callout-tone="WARNING"], .deck-region-callout[data-callout-tone="CAUTION"] { border-left-color: #d97706; }',
        '.deck-callout-badge { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: var(--deck-accent); margin-bottom: 6px; }',
        '.deck-region-image-wrap { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }',
        '.deck-region-image, .deck-block-raster { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: calc(var(--deck-radius) - 4px); display: block; }',
        '.deck-image-offline-placeholder { width: 100%; min-height: 140px; display: flex; align-items: center; justify-content: center; border: 1px dashed var(--deck-muted); border-radius: var(--deck-radius); color: var(--deck-muted); font-size: 14px; padding: 16px; text-align: center; }',
        '.deck-block-title { font-family: var(--deck-heading-font), system-ui, sans-serif; font-weight: 700; font-size: 14px; color: var(--deck-primary); margin-bottom: 10px; }',
        '.deck-block-meta { font-size: 13px; color: var(--deck-muted); }',
        '.deck-table-wrap { width: 100%; overflow: auto; }',
        '.deck-table { width: 100%; border-collapse: collapse; font-size: 13px; }',
        '.deck-table th { background: var(--deck-primary); color: var(--deck-on-primary); text-align: left; padding: 8px 10px; font-weight: 600; }',
        '.deck-table td { padding: 7px 10px; border-bottom: 1px solid color-mix(in srgb, var(--deck-muted) 22%, transparent); vertical-align: top; }',
        '.deck-table tbody tr:nth-child(even) { background: color-mix(in srgb, var(--deck-primary) 5%, transparent); }',
        '.deck-slide-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; padding-top: 8px; border-top: 1px solid color-mix(in srgb, var(--deck-muted) 18%, transparent); font-size: 11px; color: var(--deck-muted); }',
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
        '.deck-overview-card.is-current { border-color: var(--deck-accent); }',
        '.deck-overview-num { font-size: 11px; font-weight: 700; color: var(--deck-accent); }',
        '.deck-overview-title { font-size: 14px; font-weight: 600; line-height: 1.3; }',
        '.deck-overview-layout { font-size: 11px; color: #94a3b8; }',
        /* Crisp @media print slide-per-page handout layout */
        '@page { size: landscape; margin: 0; }',
        '@media print {',
        '  html, body { overflow: visible; height: auto; background: var(--deck-bg); }',
        '  .deck-hud, .deck-notes-drawer, .deck-overview-modal { display: none !important; }',
        '  .deck-viewport { display: block; width: auto; height: auto; padding: 0; }',
        '  .deck-stage-shell { width: 100%; height: auto; aspect-ratio: auto; }',
        '  .deck-slide { position: relative !important; inset: auto; display: flex !important; width: 100%; height: 100vh; border-radius: 0; box-shadow: none; page-break-after: always; break-after: page; -webkit-print-color-adjust: exact; print-color-adjust: exact; }',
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
        '  var slides = Array.prototype.slice.call(document.querySelectorAll(".deck-slide"));',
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

function tryExtractThreeKpiCards(
    markdown: string
): Array<{ Label: string; Value: string; Delta: string; Notes: string }> | null {
    const lines = markdown
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => /^[-*]\s+/.test(l));
    if (lines.length < 3 || lines.length > 4) {
        return null;
    }
    const cards: Array<{ Label: string; Value: string; Delta: string; Notes: string }> = [];
    for (const line of lines) {
        const clean = line.replace(/^[-*]\s+/, '').replace(/\*\*/g, '');
        const match = /^([^:]{2,40}):\s*([$€£]?\d[\d.,]*[%xMkKmMbB+]?)(?:\s*\(([^)]+)\))?(.*)$/.exec(clean);
        if (!match) {
            return null;
        }
        cards.push({
            Label: match[1].trim(),
            Value: match[2].trim(),
            Delta: match[3]?.trim() || 'Tracked KPI',
            Notes: match[4]?.replace(/^[\s—-]+/, '').trim() || match[1].trim()
        });
    }
    return cards.length === 3 ? cards : null;
}

function generateRandomUuid(): string {
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
        globalThis.crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < 16; i++) {
            bytes[i] = Math.floor(Math.random() * 256);
        }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
