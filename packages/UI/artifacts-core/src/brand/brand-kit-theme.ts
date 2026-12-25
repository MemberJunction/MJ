/**
 * Pure L0 Brand Kit structural shapes, fail-closed media-generation policy resolution,
 * WCAG luminance & contrast helpers, logo selection, and slide/artifact theme derivation.
 *
 * Zero framework, zero DOM, zero MemberJunction runtime or ORM entity dependencies.
 * `ResolvedBrandKit` from `@memberjunction/core-entities` satisfies {@link BrandKitThemeInput}
 * structurally without casting.
 */

import { UuidsEqual } from '../common/uuid.js';

/** Pure structural palette color entry stored inside a Brand Kit style snapshot. */
export interface BrandPaletteEntry {
    Name?: string;
    Value?: string;
    Usage?: string;
}

/** Pure structural typography role entry stored inside a Brand Kit style snapshot. */
export interface BrandTypographyEntry {
    Role?: string;
    FontFamily?: string;
    Weight?: string | number;
    SizePx?: number;
}

/** Pure structural visual style specification inside a Brand Kit snapshot. */
export interface BrandVersionStyleSpec {
    Palette?: ReadonlyArray<BrandPaletteEntry> | null;
    Typography?: ReadonlyArray<BrandTypographyEntry> | null;
}

/** Pure structural web presentation tokens inside a Brand Kit snapshot. */
export interface BrandWebTokensSpec {
    BorderRadiusPx?: number;
    ButtonStyle?: 'rounded' | 'pill' | 'square';
    Density?: string;
}

/** Pure structural editorial voice specification inside a Brand Kit snapshot. */
export interface BrandEditorialVoiceSpec {
    Tone?: string;
    ToneTraits?: ReadonlyArray<string>;
    VoiceDescription?: string;
    StyleGuidelines?: string;
    Persona?: string;
    KeyMessagingPillars?: ReadonlyArray<string>;
    TargetAudience?: string;
    ReadingLevel?: string;
    BannedPhrases?: ReadonlyArray<string>;
    PreferredTerms?: Record<string, string>;
    Vocabulary?: {
        Preferred?: ReadonlyArray<string>;
        Forbidden?: ReadonlyArray<string>;
    };
}

/** Pure structural Canon concept reference inside a Brand Kit snapshot. */
export interface BrandCanonConceptRefSpec {
    ConceptID: string;
    ConceptName?: string;
    UsageNote?: string;
    Usage?: string;
}

/** Pure structural frozen asset item inside a Brand Kit asset snapshot. */
export interface BrandKitAssetSnapshotItem {
    AssetID: string;
    FileID?: string | null;
    Name?: string | null;
    AssetType?: string | null;
    IsPrimary?: boolean | null;
    PublicURL?: string | null;
    AltText?: string | null;
}

/** Pure structural legal/compliance metadata stored on `Brand.Configuration`. */
export interface BrandConfigurationSpec {
    LegalName?: string;
    DefaultPostalAddress?: string;
    SupportEmail?: string;
    WebsiteURL?: string;
}

/** Pure structural configuration container stored on a Brand Kit version snapshot. */
export interface BrandKitConfigurationSpec {
    Style?: BrandVersionStyleSpec | null;
    EditorialVoice?: BrandEditorialVoiceSpec | null;
    NeverInvent?: ReadonlyArray<string> | null;
    WebTokens?: BrandWebTokensSpec | null;
    CanonConceptRefs?: ReadonlyArray<BrandCanonConceptRefSpec> | null;
}

/** Structural reference to an owning Brand record. */
export interface BrandKitBrandRef {
    ID?: string;
    Name?: string | null;
    Configuration?: string | null;
    ConfigurationObject?: BrandConfigurationSpec | null;
}

/** Structural reference to a Brand Kit record. */
export interface BrandKitEntityRef {
    ID: string;
    Name?: string | null;
}

/** Structural reference to an immutable Brand Kit Version record. */
export interface BrandKitVersionRef {
    ID: string;
}

/**
 * Pure structural Brand Kit snapshot accepted by {@link DeriveThemeFromBrandKit} and
 * `SlideDeckEngine`. Satisfied structurally by `ResolvedBrandKit` from `@memberjunction/core-entities`.
 */
export interface BrandKitThemeInput {
    Brand?: BrandKitBrandRef | null;
    BrandKit: BrandKitEntityRef;
    BrandKitVersion?: BrandKitVersionRef | null;
    Configuration?: BrandKitConfigurationSpec | null;
    Style?: BrandVersionStyleSpec | null;
    EditorialVoice?: BrandEditorialVoiceSpec | null;
    NeverInvent?: ReadonlyArray<string> | null;
    WebTokens?: BrandWebTokensSpec | null;
    CanonConceptRefs?: ReadonlyArray<BrandCanonConceptRefSpec> | null;
    AssetSnapshot?: ReadonlyArray<BrandKitAssetSnapshotItem> | null;
}

/**
 * Resolved media-generation permissions and guardrails for a brand kit, with
 * defaults applied and malformed or non-boolean values failing closed.
 */
export interface EffectiveBrandGenerationPolicy {
    AllowGeneratedImages: boolean;
    AllowGeneratedVideo: boolean;
    AllowSyntheticPeople: boolean;
    AvoidSubjects: string[];
    StylePrompt?: string;
    MaxGenerationCostPerRun?: number;
}

/**
 * Default media-generation policy when no brand kit is selected or `GenerationPolicy` is NULL:
 * generated images and video are allowed, synthetic people are disallowed (§3.4 + D20),
 * and no subjects, style prompt, or spend cap are set.
 */
export const DEFAULT_BRAND_GENERATION_POLICY: Readonly<EffectiveBrandGenerationPolicy> = Object.freeze({
    AllowGeneratedImages: true,
    AllowGeneratedVideo: true,
    AllowSyntheticPeople: false,
    AvoidSubjects: [],
});

/**
 * Returns a fresh mutable copy of {@link DEFAULT_BRAND_GENERATION_POLICY}.
 */
export function CloneDefaultBrandGenerationPolicy(): EffectiveBrandGenerationPolicy {
    return {
        AllowGeneratedImages: DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedImages,
        AllowGeneratedVideo: DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedVideo,
        AllowSyntheticPeople: DEFAULT_BRAND_GENERATION_POLICY.AllowSyntheticPeople,
        AvoidSubjects: [],
    };
}

/**
 * Returns a fail-closed {@link EffectiveBrandGenerationPolicy} disallowing all media generation.
 */
export function FailClosedBrandGenerationPolicy(): EffectiveBrandGenerationPolicy {
    return {
        AllowGeneratedImages: false,
        AllowGeneratedVideo: false,
        AllowSyntheticPeople: false,
        AvoidSubjects: [],
    };
}

/**
 * Pure fail-closed resolver for a raw `GenerationPolicy` JSON value.
 * Missing/null values return the default policy; malformed or non-object values fail closed.
 */
export function EvaluateBrandGenerationPolicy(
    raw: unknown,
    onMalformed?: (message: string) => void,
    label = 'unknown',
): EffectiveBrandGenerationPolicy {
    if (raw === null || raw === undefined) {
        return CloneDefaultBrandGenerationPolicy();
    }

    if (typeof raw !== 'object' || Array.isArray(raw)) {
        if (onMalformed) {
            onMalformed(
                `[BrandKitEngine] GenerationPolicy for brand kit "${label}" is not a JSON object; failing closed.`,
            );
        }
        return FailClosedBrandGenerationPolicy();
    }

    const allowImagesVal: unknown = Reflect.get(raw, 'AllowGeneratedImages');
    const allowVideoVal: unknown = Reflect.get(raw, 'AllowGeneratedVideo');
    const allowPeopleVal: unknown = Reflect.get(raw, 'AllowSyntheticPeople');
    const avoidSubjectsVal: unknown = Reflect.get(raw, 'AvoidSubjects');
    const stylePromptVal: unknown = Reflect.get(raw, 'StylePrompt');
    const maxCostVal: unknown = Reflect.get(raw, 'MaxGenerationCostPerRun');

    const effective: EffectiveBrandGenerationPolicy = {
        AllowGeneratedImages: resolvePolicyBoolean(
            allowImagesVal,
            'AllowGeneratedImages' in raw,
            DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedImages,
        ),
        AllowGeneratedVideo: resolvePolicyBoolean(
            allowVideoVal,
            'AllowGeneratedVideo' in raw,
            DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedVideo,
        ),
        AllowSyntheticPeople: resolvePolicyBoolean(
            allowPeopleVal,
            'AllowSyntheticPeople' in raw,
            DEFAULT_BRAND_GENERATION_POLICY.AllowSyntheticPeople,
        ),
        AvoidSubjects: Array.isArray(avoidSubjectsVal)
            ? avoidSubjectsVal.filter((item): item is string => typeof item === 'string')
            : [],
    };

    if (typeof stylePromptVal === 'string') {
        effective.StylePrompt = stylePromptVal;
    }
    if (typeof maxCostVal === 'number' && Number.isFinite(maxCostVal) && maxCostVal >= 0) {
        effective.MaxGenerationCostPerRun = maxCostVal;
    }

    return effective;
}

function resolvePolicyBoolean(val: unknown, hasKey: boolean, defaultValue: boolean): boolean {
    if (!hasKey || val === undefined) {
        return defaultValue;
    }
    return typeof val === 'boolean' ? val : false;
}

/** Clamps Brand Kit `WebTokens.BorderRadiusPx` for slide cards so structured layouts remain balanced (0..28px). */
export const MAX_BRAND_KIT_CARD_RADIUS_PX = 28;
/** Default corner radius (in px) applied when a Brand Kit does not specify `WebTokens.BorderRadiusPx`. */
export const DEFAULT_BRAND_KIT_CARD_RADIUS_PX = 14;
/** Default 1 MiB cap (1,048,576 chars) for persisted image/logo URLs and inline data URIs in brand-derived themes and deck specs (guards DB/Yjs size). */
export const MAX_BRAND_IMAGE_URL_CHARS = 1_048_576;

/** Background style variants shared by brand-derived slide themes. */
export type BrandDerivedBackgroundStyle = 'solid' | 'gradient' | 'mesh' | 'accent-strip';

/** Card elevation variants shared by brand-derived slide themes. */
export type BrandDerivedCardElevation = 'flat' | 'soft' | 'glass';

/** Options controlling brand-kit theme derivation and logo selection. */
export interface BrandKitThemeBindingOptions {
    /** Optional color mode override (`'auto'` infers from Brand Kit palette background luminance). */
    ColorMode?: 'auto' | 'light' | 'dark';
    /** Optional explicit Brand Kit asset ID to select from `AssetSnapshot`. */
    LogoAssetID?: string | null;
    /** Optional pre-fetched raster data URI (`data:image/png;base64,...`) embedded for offline PPTX/HTML export. */
    LogoDataUri?: string | null;
    /** Optional explicit logo URL override (e.g., signed URL or static asset path) for `Master.LogoUrl`. */
    LogoUrlOverride?: string | null;
    /** Optional override for the derived theme's display name. */
    ThemeNameOverride?: string | null;
    /** Optional background style override (defaults to `'mesh'` on dark stages, `'accent-strip'` on light). */
    BackgroundStyle?: BrandDerivedBackgroundStyle;
    /** Optional card elevation override (defaults to `'glass'` on dark stages, `'soft'` on light). */
    CardElevation?: BrandDerivedCardElevation;
    /** Whether to populate legal/compliance footer text from `Brand.Configuration` (default `true`). */
    IncludeLegalFooter?: boolean;
}

/** Brand-derived theme payload structurally identical to `SlideDeckThemeSpec`. */
export interface DerivedBrandKitTheme {
    ThemeID: string;
    Name: string;
    PrimaryColor: string;
    AccentColor: string;
    BackgroundColor: string;
    SurfaceColor: string;
    TextColor: string;
    MutedTextColor: string;
    HeadingFont: string;
    BodyFont: string;
    BrandSeedSource?: string;
    SecondaryGradientColor?: string;
    BackgroundStyle?: BrandDerivedBackgroundStyle;
    CardRadiusPx?: number;
    CardElevation?: BrandDerivedCardElevation;
    BrandKitID?: string;
    BrandKitVersionID?: string;
    BrandName?: string;
    LogoAssetID?: string;
    LogoDataUri?: string;
}

/** Sanitized name/value pair from a Brand Kit palette. */
export interface SanitizedBrandPaletteEntry {
    NameLower: string;
    Value: string;
}

/**
 * Sanitizes a CSS value token (color, gradient, font stack, or length), rejecting comment/block
 * delimiters, CSS escapes, and dangerous functions (`url()`, `expression()`, `javascript:`).
 */
export function SanitizeBrandCssValue(raw: string | undefined | null, fallback = ''): string {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed || trimmed.length > 300) {
        return fallback;
    }
    if (/[;{}<>\\/*@]/.test(trimmed) || /\b(?:url|image-set|expression|javascript|vbscript)\b/i.test(trimmed)) {
        return fallback;
    }
    if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^var\(\s*--[a-z0-9_-]+(?:\s*,\s*#[0-9a-f]{3,8})?\s*\)$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^(?:linear|radial)-gradient\(\s*[#a-z0-9.%,\s()-]+\s*\)$/i.test(trimmed)) {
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
        const innerFns = trimmed
            .replace(/^(?:linear|radial)-gradient\(/i, '')
            .match(/[a-z_-]+\s*\(/gi);
        const allInnerSafe = !innerFns || innerFns.every((fn) => /^(?:rgba?|hsla?)\s*\($/i.test(fn));
        if (allInnerSafe) {
            return trimmed;
        }
        return fallback;
    }
    if (/^[a-z0-9\s,'".%-]+$/i.test(trimmed)) {
        return trimmed;
    }
    return fallback;
}

/**
 * Validates an image or logo URL: allows `https://`, `http://`, same-origin `/...` (not `//`),
 * and safe raster `data:image/(png|jpeg|jpg|webp|gif);base64,...` data URLs.
 */
export function SanitizeBrandImageUrl(
    raw: string | undefined | null,
    maxLength: number = MAX_BRAND_IMAGE_URL_CHARS,
): string | undefined {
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

/**
 * Accepts only safe raster `data:image/(png|jpeg|jpg|webp|gif);base64,...` URIs.
 */
export function SanitizeRasterDataUri(raw: string | undefined | null): string | undefined {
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

/**
 * Parses RGB channels (`0..255`) from a CSS hex (`#rgb`, `#rrggbb`), `rgb()`/`rgba()`,
 * or common named color (`black`, `white`, `navy`, `midnightblue`, `ivory`, `snow`).
 */
export function ParseColorRgb(color: string): { R: number; G: number; B: number } | null {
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
        return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? { R: r, G: g, B: b } : null;
    }
    const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/i.exec(trimmed);
    if (rgbMatch) {
        return { R: Number(rgbMatch[1]), G: Number(rgbMatch[2]), B: Number(rgbMatch[3]) };
    }
    if (trimmed === 'black') return { R: 0, G: 0, B: 0 };
    if (trimmed === 'navy') return { R: 0, G: 0, B: 128 };
    if (trimmed === 'midnightblue') return { R: 25, G: 25, B: 112 };
    if (trimmed === 'white' || trimmed === 'ivory' || trimmed === 'snow') return { R: 255, G: 255, B: 255 };
    return null;
}

/**
 * Computes perceptual brightness (`0..255` ITU-R BT.601 luma) for a CSS color string, or `null` if unparseable.
 */
export function ComputeColorLuminance(color: string): number | null {
    const trimmed = color.trim().toLowerCase();
    if (trimmed === 'black' || trimmed === 'navy' || trimmed === 'midnightblue') {
        return 0;
    }
    if (trimmed === 'white' || trimmed === 'ivory' || trimmed === 'snow') {
        return 255;
    }
    const rgb = ParseColorRgb(trimmed);
    if (!rgb) {
        return null;
    }
    const lum = 0.299 * rgb.R + 0.587 * rgb.G + 0.114 * rgb.B;
    return Number.isFinite(lum) ? lum : null;
}

/**
 * Returns `true` when `color` parses as a dark surface (`luma < 128`).
 */
export function IsDarkColorValue(color: string): boolean {
    const lum = ComputeColorLuminance(color);
    return lum !== null && lum < 128;
}

/**
 * Computes WCAG 2.1 relative luminance (`0..1`) for a CSS color string, or `null` if unparseable.
 */
export function ComputeWcagRelativeLuminance(color: string): number | null {
    const rgb = ParseColorRgb(color);
    if (!rgb) {
        return null;
    }
    const linearize = (channel: number): number => {
        const s = Math.max(0, Math.min(255, channel)) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * linearize(rgb.R) + 0.7152 * linearize(rgb.G) + 0.0722 * linearize(rgb.B);
}

/**
 * Computes the WCAG 2.1 contrast ratio (`1..21`) between two CSS colors, or `null` if either is unparseable.
 */
export function ComputeWcagContrastRatio(foreground: string, background: string): number | null {
    const l1 = ComputeWcagRelativeLuminance(foreground);
    const l2 = ComputeWcagRelativeLuminance(background);
    if (l1 === null || l2 === null) {
        return null;
    }
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Sanitizes a single Brand Kit palette color token.
 */
export function SanitizeBrandColorToken(
    raw: string | undefined | null,
    allowCssVars = true,
): string | undefined {
    const cssSafe = SanitizeBrandCssValue(raw, '');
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

/**
 * Collects and sanitizes Brand Kit palette entries.
 */
export function CollectSanitizedBrandPaletteEntries(
    palette: ReadonlyArray<BrandPaletteEntry> | undefined | null,
): SanitizedBrandPaletteEntry[] {
    if (!Array.isArray(palette)) {
        return [];
    }
    const entries: SanitizedBrandPaletteEntry[] = [];
    for (const item of palette) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const nameLower = typeof item.Name === 'string' ? item.Name.trim().toLowerCase() : '';
        const sanitized = SanitizeBrandColorToken(item.Value);
        if (nameLower && sanitized) {
            entries.push({ NameLower: nameLower, Value: sanitized });
        }
    }
    return entries;
}

/**
 * Finds the best matching sanitized palette token by exact name, falling back to partial tokens.
 */
export function MatchBrandPaletteToken(
    entries: ReadonlyArray<SanitizedBrandPaletteEntry>,
    exactNames: ReadonlyArray<string>,
    partialTokens: ReadonlyArray<string>,
    excludeTokens: ReadonlyArray<string> = [],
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
                !excludeTokens.some((excluded) => e.NameLower.includes(excluded)),
        );
        if (hit) {
            return hit.Value;
        }
    }
    return undefined;
}

/**
 * Sanitizes a CSS font-family stack token, rejecting hex colors, functional syntax,
 * and unsafe CSS delimiters or functions.
 */
export function SanitizeBrandFontStack(raw: string | undefined | null): string | undefined {
    const candidate = SanitizeBrandCssValue(raw, '');
    if (!candidate || candidate.startsWith('#') || candidate.includes('(')) {
        return undefined;
    }
    return candidate;
}

/**
 * Extracts a sanitized font family matching the requested typography role.
 */
export function ExtractBrandFont(
    typography: ReadonlyArray<BrandTypographyEntry> | undefined | null,
    exactRoles: ReadonlyArray<string>,
    partialRoles: ReadonlyArray<string>,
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
        const candidate = SanitizeBrandFontStack(item.FontFamily);
        if (roleLower && candidate) {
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

/**
 * Resolves a clamped card border-radius in pixels from Brand Kit web tokens.
 */
export function ResolveBrandCardRadiusPx(
    webTokens: Pick<BrandWebTokensSpec, 'BorderRadiusPx' | 'ButtonStyle'> | null | undefined,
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
    'text',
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

/**
 * Determines whether a Brand Kit logo asset name matches a dark or light stage surface.
 */
export function BrandLogoMatchesSurface(nameLower: string, preferDarkSurface: boolean): boolean {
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

/**
 * Selects the best matching logo asset from a Brand Kit asset snapshot for the target stage surface.
 */
export function SelectBrandKitLogoAsset(
    assets: ReadonlyArray<BrandKitAssetSnapshotItem>,
    options: Pick<BrandKitThemeBindingOptions, 'LogoAssetID' | 'ColorMode'> | undefined,
    preferDarkSurface: boolean,
): BrandKitAssetSnapshotItem | undefined {
    if (assets.length === 0) {
        return undefined;
    }
    const explicitAssetId = options?.LogoAssetID?.trim();
    if (explicitAssetId) {
        const byId = assets.find((a) => a && typeof a.AssetID === 'string' && UuidsEqual(a.AssetID, explicitAssetId));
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
        const aHasUrl = Boolean(SanitizeBrandImageUrl(a.PublicURL));
        const bHasUrl = Boolean(SanitizeBrandImageUrl(b.PublicURL));
        if (aHasUrl !== bHasUrl) {
            return aHasUrl ? -1 : 1;
        }
        const aName = (a.Name ?? '').toLowerCase();
        const bName = (b.Name ?? '').toLowerCase();
        const aMatchesSurface = BrandLogoMatchesSurface(aName, preferDarkSurface);
        const bMatchesSurface = BrandLogoMatchesSurface(bName, preferDarkSurface);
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

/**
 * Reads `BrandConfigurationSpec` safely from a structural Brand reference.
 */
export function ReadBrandConfiguration(brand: BrandKitBrandRef | null | undefined): BrandConfigurationSpec | null {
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
                return parsed as BrandConfigurationSpec;
            }
        } catch {
            return null;
        }
    }
    return null;
}

/**
 * Builds the canonical legal/compliance footer text (`LegalName · DefaultPostalAddress`) from `Brand.Configuration`.
 */
export function BuildBrandLegalFooterText(config: BrandConfigurationSpec | null): string | undefined {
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

/**
 * Core pure algorithm deriving a contrast-safe theme from a resolved Brand Kit snapshot,
 * mapping palette colors, typography roles, `WebTokens.BorderRadiusPx`, and optional logo
 * selection with strict CSS/URL sanitization and dark/light stage contrast fallbacks.
 */
export function DeriveThemeFromBrandKit(
    resolved: BrandKitThemeInput,
    options?: BrandKitThemeBindingOptions,
): DerivedBrandKitTheme {
    const style = resolved.Style ?? resolved.Configuration?.Style ?? null;
    const webTokens = resolved.WebTokens ?? resolved.Configuration?.WebTokens ?? null;
    const assets = Array.isArray(resolved.AssetSnapshot) ? resolved.AssetSnapshot : [];

    const paletteEntries = CollectSanitizedBrandPaletteEntries(style?.Palette);
    const primary =
        MatchBrandPaletteToken(paletteEntries, ['primary', 'brand', 'brand-primary', 'brand primary'], ['primary', 'brand']) ??
        paletteEntries[0]?.Value ??
        '#4f46e5';
    const accent =
        MatchBrandPaletteToken(
            paletteEntries,
            ['accent', 'secondary', 'highlight', 'brand-accent', 'brand accent'],
            ['accent', 'secondary', 'highlight'],
        ) ??
        paletteEntries.find((entry) => entry.Value.toLowerCase() !== primary.toLowerCase())?.Value ??
        primary;

    const rawBg = MatchBrandPaletteToken(
        paletteEntries,
        ['background', 'bg', 'canvas', 'page', 'stage'],
        ['background', 'canvas'],
    );
    const rawSurface = MatchBrandPaletteToken(
        paletteEntries,
        ['surface', 'card', 'panel', 'surface-elevated', 'background-alt', 'secondary-bg'],
        ['surface', 'card', 'panel'],
    );
    const rawText = MatchBrandPaletteToken(
        paletteEntries,
        ['text', 'ink', 'foreground', 'fg', 'body', 'text-primary'],
        ['text', 'ink', 'foreground'],
        ['muted', 'subtle', 'secondary'],
    );
    const rawMuted = MatchBrandPaletteToken(
        paletteEntries,
        ['muted', 'subtle', 'text-muted', 'text-secondary', 'secondary-text', 'caption'],
        ['muted', 'subtle'],
    );

    const requestedMode = options?.ColorMode ?? 'auto';
    const inferredDark = rawBg ? IsDarkColorValue(rawBg) : false;
    const isDarkStage = requestedMode === 'dark' ? true : requestedMode === 'light' ? false : inferredDark;

    const bg =
        rawBg && IsDarkColorValue(rawBg) === isDarkStage
            ? rawBg
            : isDarkStage
              ? '#0f172a'
              : '#ffffff';
    const surface =
        rawSurface && IsDarkColorValue(rawSurface) === isDarkStage
            ? rawSurface
            : isDarkStage
              ? '#1e293b'
              : '#f8fafc';
    const text =
        rawText && IsDarkColorValue(rawText) !== isDarkStage
            ? rawText
            : isDarkStage
              ? '#f8fafc'
              : '#0f172a';
    const muted =
        rawMuted && IsDarkColorValue(rawMuted) !== isDarkStage
            ? rawMuted
            : isDarkStage
              ? '#cbd5e1'
              : '#475569';

    const headingFont =
        ExtractBrandFont(style?.Typography, ['headline', 'heading', 'display', 'title', 'h1', 'header'], ['head', 'display', 'title']) ??
        'Inter, system-ui, sans-serif';
    const bodyFont =
        ExtractBrandFont(style?.Typography, ['body', 'paragraph', 'text', 'base', 'default', 'copy', 'ui'], ['body', 'paragraph', 'text']) ??
        'Inter, system-ui, sans-serif';

    const radiusPx = ResolveBrandCardRadiusPx(webTokens);
    const brandName = resolved.Brand?.Name?.trim() || resolved.BrandKit?.Name?.trim() || undefined;
    const selectedLogoAsset = SelectBrandKitLogoAsset(assets, options, isDarkStage);
    const sanitizedLogoDataUri = SanitizeRasterDataUri(SanitizeBrandImageUrl(options?.LogoDataUri));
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
        ...(sanitizedLogoDataUri ? { LogoDataUri: sanitizedLogoDataUri } : {}),
    };
}
