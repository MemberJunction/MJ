/**
 * JSON shapes for Brand Core entities (`MJ: Brands`, `MJ: Brand Kits`,
 * `MJ: Brand Kit Assets`, and `MJ: Brand Kit Versions`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** Named brand color token in a brand kit palette. */
export interface IBrandVersionColor {
    /** Token name identifying this color in the palette (for example Primary, Accent, Surface). */
    Name: string;
    /** CSS hex color value, for example #0076B6. */
    Value: string;
    /** Optional notes describing when and how to apply this color. */
    Usage?: string;
}

/** Typography assignment for a text role in a brand kit. */
export interface IBrandVersionTypeface {
    /** Semantic text role (for example Headline, Body, Caption, Monospace). */
    Role: string;
    /** Font family name to apply for this role. */
    FontFamily: string;
    /** Optional `MJ: Brand Kit Assets` ID of a Font asset providing the font file. */
    FontAssetID?: string;
    /** Optional numeric font weight (for example 400, 600, 700). */
    Weight?: number;
    /** Optional typography usage notes or sizing guidance. */
    Notes?: string;
}

/** Motion timing rule for a specific class of animated object. */
export interface IBrandVersionMotionRule {
    /** Free text naming what moves (for example Headline, Panel, Camera). */
    ObjectClass: string;
    /** CSS or cubic-bezier easing curve to apply to this object class. */
    Easing: string;
    /** Optional standard transition duration in milliseconds. */
    DurationMs?: number;
    /** Optional motion guidance notes for this object class. */
    Notes?: string;
}

/** Motion rules and guidance used by motion and video generators. */
export interface IBrandVersionMotion {
    /** Per-object-class motion timing and easing rules. */
    Rules?: IBrandVersionMotionRule[];
    /** General motion direction and choreography notes. */
    Notes?: string;
}

/** Visual and motion style tokens stored inside a BrandKitVersion snapshot. */
export interface IBrandVersionStyle {
    /** Brand color palette tokens. */
    Palette: IBrandVersionColor[];
    /** Brand typography role assignments. */
    Typography: IBrandVersionTypeface[];
    /** Optional guidance describing the brand's imagery and illustration style. */
    ImageryStyle?: string;
    /** Optional visual patterns and qualities to preserve on brand. */
    Keep?: string[];
    /** Optional visual patterns and cliches to avoid. */
    Avoid?: string[];
    /** Optional motion rules used by motion and video generators. */
    Motion?: IBrandVersionMotion;
}

/** Text-to-speech voice settings stored inside a BrandKitVersion snapshot (distinct from EditorialVoice). */
export interface IBrandVersionTTSVoice {
    /** Speech synthesis provider name (for example ElevenLabs, OpenAI). */
    Provider: string;
    /** Provider-specific voice identifier. */
    VoiceID: string;
    /** Optional speech model name override for the provider. */
    ModelName?: string;
    /** Optional provider-specific voice settings such as stability or similarity boost. */
    Settings?: Record<string, string | number | boolean>;
    /** Optional pronunciation guide for brand terms, acronyms, and proper nouns. */
    PronunciationNotes?: string;
}

/** Copywriting and editorial voice guidance (distinct from TTS audio synthesis). */
export interface IBrandEditorialVoice {
    /** Adjectives describing the brand tone (for example Authoritative, Warm, Practical). */
    ToneTraits?: string[];
    /** Narrative description of the brand's written voice and point of view. */
    VoiceDescription?: string;
    /** Core value propositions and messaging pillars. */
    KeyMessagingPillars?: string[];
    /** Description of primary audience segments and personas. */
    TargetAudience?: string;
    /** Target reading level (for example Grade 9, Executive, Technical). */
    ReadingLevel?: string;
    /** Words or phrases generators and copywriters must never use. */
    BannedPhrases?: string[];
    /** Map of discouraged term to preferred brand terminology. */
    PreferredTerms?: Record<string, string>;
    /** Approved example copy snippets demonstrating on-brand writing. */
    SampleCopySnippets?: string[];
}

/** Media generation permissions and guardrails inside a BrandKitVersion snapshot. */
export interface IBrandVersionGenerationPolicy {
    /** Whether AI-generated still images are permitted (default true). */
    AllowGeneratedImages?: boolean;
    /** Whether AI-generated video clips are permitted (default true). */
    AllowGeneratedVideo?: boolean;
    /** Whether synthetic people may be generated (default false). */
    AllowSyntheticPeople?: boolean;
    /** Optional brand style prompt prepended or merged into media generation prompts. */
    StylePrompt?: string;
    /** Optional subjects or motifs that media generators must never depict. */
    AvoidSubjects?: string[];
    /** Optional maximum media generation spend in USD per run. */
    MaxGenerationCostPerRun?: number;
}

/** Reference binding a brand claim or policy to a governed Canon GraphConcept. */
export interface IBrandCanonConceptRef {
    /** `MJ: Graph Concepts` ID supplying the canonical fact or rule. */
    ConceptID: string;
    /** Guidance explaining when copywriters or agents should cite this concept. */
    UsageNote?: string;
}

/** Web presentation tokens consumed by MJ Pages, Theme Studio, and Email templates. */
export interface IBrandWebTokens {
    /** Default corner radius in pixels. */
    BorderRadiusPx?: number;
    /** Default button shape style. */
    ButtonStyle?: 'rounded' | 'pill' | 'square';
    /** Default layout spacing density. */
    Density?: 'compact' | 'comfortable' | 'spacious';
    /** `MJ: Files` ID for the light-surface logo mark. */
    LightMarkFileID?: string;
    /** `MJ: Files` ID for the dark-surface logo mark. */
    DarkMarkFileID?: string;
    /** `MJ: Files` ID for the horizontal wordmark. */
    WordmarkFileID?: string;
    /** `MJ: Files` ID for the browser favicon. */
    FaviconFileID?: string;
    /** Optional public HTTPS URL for the light-surface logo mark (alternative to LightMarkFileID). */
    LightMarkExternalURL?: string;
    /** Optional public HTTPS URL for the dark-surface logo mark (alternative to DarkMarkFileID). */
    DarkMarkExternalURL?: string;
    /** Optional public HTTPS URL for the horizontal wordmark (alternative to WordmarkFileID). */
    WordmarkExternalURL?: string;
    /** Optional public HTTPS URL for the browser favicon (alternative to FaviconFileID). */
    FaviconExternalURL?: string;
}

/** `Brand.Configuration` — brand-level metadata, social profiles, and disclosure defaults. */
export interface IBrandConfiguration {
    /** Legal entity name displayed in footers and disclosures. */
    LegalName?: string;
    /** Default tagline or elevator pitch. */
    Tagline?: string;
    /** Default physical mailing address for compliance footers. */
    DefaultPostalAddress?: string;
    /** Public privacy policy URL. */
    PrivacyPolicyURL?: string;
    /** Public terms of service URL. */
    TermsOfServiceURL?: string;
    /** Social media handles or URLs keyed by network (for example linkedin, x, youtube). */
    SocialProfiles?: Record<string, string>;
    /** Default locale / BCP-47 language tag (for example en-US). */
    DefaultLocale?: string;
    /** Extensible brand-specific metadata. */
    Custom?: Record<string, unknown>;
}

/** `BrandKit.Configuration` — additive typed configuration alongside legacy Style/Voice/GenerationPolicy/NeverInvent. */
export interface IBrandKitExtraConfiguration {
    /** Copywriting and editorial voice rules (distinct from TTS Voice). */
    EditorialVoice?: IBrandEditorialVoice;
    /** Governed Canon concept references grounding brand claims. */
    CanonConceptRefs?: IBrandCanonConceptRef[];
    /** Web presentation tokens for MJ Pages, emails, and themes. */
    WebTokens?: IBrandWebTokens;
    /** Optional default Canon Graph ID scoped to this brand kit. */
    DefaultCanonGraphID?: string;
    /** Extensible brand-kit settings. */
    Custom?: Record<string, unknown>;
}

/** `BrandKitAsset.Configuration` — rendering hints and metadata for a BrandKitAsset file. */
export interface IBrandKitAssetConfiguration {
    /** Accessible alternative text for screen readers and HTML img alt attributes. */
    AltText?: string;
    /** Normalized focal point (0..1) used for smart cropping. */
    FocalPoint?: { X: number; Y: number };
    /** Surface theme affinity for logos and artwork. */
    ColorScheme?: 'light' | 'dark' | 'monochrome' | 'any';
    /** Natural pixel dimensions if known. */
    Dimensions?: { Width: number; Height: number };
    /** Optional public CDN or pre-signed delivery URL override. */
    PublicURL?: string;
    /** Extensible asset settings. */
    Custom?: Record<string, unknown>;
}

/** `BrandKitVersion.Configuration` — complete immutable snapshot of a Brand Kit version. */
export interface IBrandKitConfiguration {
    /** Visual palette, typography, imagery, and motion tokens. */
    Style?: IBrandVersionStyle;
    /** Text-to-speech voice settings (distinct from EditorialVoice). */
    TTSVoice?: IBrandVersionTTSVoice;
    /** Copywriting tone, messaging pillars, banned phrases, and sample copy. */
    EditorialVoice?: IBrandEditorialVoice;
    /** Media generation permissions and spend caps. */
    GenerationPolicy?: IBrandVersionGenerationPolicy;
    /** Facts and claims generators must never fabricate. */
    NeverInvent?: string[];
    /** Governed Canon concept references grounding brand claims. */
    CanonConceptRefs?: IBrandCanonConceptRef[];
    /** Web presentation tokens for MJ Pages, emails, and themes. */
    WebTokens?: IBrandWebTokens;
    /** Extensible version configuration. */
    Custom?: Record<string, unknown>;
}

/** Single frozen asset entry inside `BrandKitVersion.AssetSnapshot`. */
export interface IBrandKitAssetSnapshotItem {
    /** Source `MJ: Brand Kit Assets` ID at publish time. */
    AssetID: string;
    /** Referenced `MJ: Files` ID (nullable when backed solely by ExternalURL). */
    FileID?: string | null;
    /** Optional externally hosted HTTPS URL captured at publish time. */
    ExternalURL?: string | null;
    /** Asset display name. */
    Name: string;
    /** AssetType value (Logo, LogoMark, Font, Image, etc.). */
    AssetType: string;
    /** Whether this asset was marked primary for its type. */
    IsPrimary: boolean;
    /** Optional resolved public delivery URL captured at publish time. */
    PublicURL?: string;
    /** Optional accessible alt text captured at publish time. */
    AltText?: string;
}
