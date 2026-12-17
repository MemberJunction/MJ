/**
 * @fileoverview Pure, Angular-free view-model builders for Brand Kit previews (L0): the live WCAG
 * 2.1 AA palette audit (via `@memberjunction/public-pages-core`), the typography scale preview,
 * asset preview-URL safety, published-version badges, pin counts, the GenerationPolicy 2×2 cells,
 * and safe (never-throwing) readers for the kit's JSON columns so a half-typed JSON edit on an
 * entity form degrades the preview instead of breaking it.
 */
import type {
    EffectiveBrandGenerationPolicy,
    MJBrandKitAssetEntity,
    MJBrandKitEntity,
    MJBrandKitVersionEntity,
    MJPageEntity,
    MJSplitTestEntity,
} from '@memberjunction/core-entities';
import { BrandKitEngine } from '@memberjunction/core-entities';
import { GroupByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CompileBrandKitCssVariables,
    CompiledBrandKitCss,
    ContrastCheck,
    ContrastRatio,
    FormatContrastRatio,
    PagePaletteRole,
    PickAccessibleForeground,
    WCAG_AA_LARGE_TEXT_RATIO,
    WCAG_AA_NORMAL_TEXT_RATIO,
} from '@memberjunction/public-pages-core';

type BrandStyle = NonNullable<MJBrandKitEntity['StyleObject']>;
type BrandColor = BrandStyle['Palette'][number];
type BrandTypeface = BrandStyle['Typography'][number];
type BrandConfiguration = NonNullable<MJBrandKitEntity['ConfigurationObject']>;
type BrandWebTokens = NonNullable<BrandConfiguration['WebTokens']>;
type BrandNeverInvent = NonNullable<MJBrandKitEntity['NeverInventObject']>;
type BrandGenerationPolicy = NonNullable<MJBrandKitEntity['GenerationPolicyObject']>;

/** One logo/asset card in a Brand Kit preview. */
export interface BrandKitAssetCard {
    Asset: MJBrandKitAssetEntity;
    /** A safe `<img src>` (public URL or minted preview), or null to show a placeholder. */
    PreviewUrl: string | null;
    DarkPreview: boolean;
    AltText: string;
}

/** One cell of the GenerationPolicy 2×2 grid. */
export interface PolicyCell {
    Label: string;
    Caption: string;
    Value: string;
    /** true = allowed, false = blocked, null = not a yes/no setting (e.g. the cost cap). */
    Allowed: boolean | null;
}

/** WCAG verdict pill for one swatch. */
export type SwatchVerdict = 'AA' | 'AA Large' | 'Fails AA' | 'Exempt';

/** One palette swatch card. */
export interface PaletteSwatch {
    Name: string;
    Hex: string;
    /** Semantic role the name maps to (null for custom colors). */
    Role: PagePaletteRole | null;
    /** Accessible text color rendered on the swatch (`Aa`). */
    SampleForeground: string;
    /** Foreground / background the ratio was measured for. */
    PairLabel: string;
    Ratio: number | null;
    RatioDisplay: string | null;
    Verdict: SwatchVerdict;
    Usage: string;
}

/** Full palette audit for one kit. */
export interface PaletteAudit {
    Swatches: PaletteSwatch[];
    /** Every compiled text pair passes WCAG 2.1 AA. */
    PassesAA: boolean;
    FailingChecks: ContrastCheck[];
    Compiled: CompiledBrandKitCss;
}

/** One typography preview row. */
export interface TypographyRow {
    Label: 'Display' | 'Headline' | 'Subhead' | 'Body' | 'Caption';
    FontFamily: string;
    Weight: number;
    Sample: string;
    /** Whether the family came from the kit (false → system fallback). */
    FromKit: boolean;
}

/** Pin counts of a kit across pages and split tests. */
export interface BrandKitPinCounts {
    PinnedPageCount: number;
    PublishedPageCount: number;
    SplitTestCount: number;
    RunningSplitTestCount: number;
}

/** Header version badge. */
export interface VersionBadge {
    Label: string;
    Variant: 'success' | 'warning' | 'default';
    VersionNumber: number | null;
}

/** Default typography weights (CSS font-weight keywords as numbers). */
const DEFAULT_HEADING_WEIGHT = 700; // CSS `bold`
const DEFAULT_SUBHEAD_WEIGHT = 600; // CSS semi-bold
const DEFAULT_BODY_WEIGHT = 400; // CSS `normal`
const SYSTEM_FONT_FALLBACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** Palette-name synonyms (lower-cased, whitespace/`-`/`_` removed) → role. Mirrors `ResolvePagePalette`. */
const ROLE_SYNONYMS: Readonly<Record<string, PagePaletteRole>> = {
    primary: 'Primary', brand: 'Primary', brandprimary: 'Primary', main: 'Primary',
    accent: 'Accent', secondary: 'Accent', highlight: 'Accent',
    background: 'Background', bg: 'Background', page: 'Background', canvas: 'Background', paper: 'Background',
    surface: 'Surface', card: 'Surface', panel: 'Surface',
    text: 'Text', foreground: 'Text', body: 'Text', ink: 'Text',
    muted: 'Muted', subtle: 'Muted', textmuted: 'Muted', secondarytext: 'Muted',
    border: 'Border', divider: 'Border', outline: 'Border',
};

/** Default usage caption per role when the kit color carries none. */
const ROLE_USAGE: Readonly<Record<PagePaletteRole, string>> = {
    Primary: 'Buttons, links, key highlights',
    Accent: 'Badges, secondary CTAs, emphasis',
    Background: 'Page canvas',
    Surface: 'Cards, panels, sections',
    Text: 'Headings and body copy',
    Muted: 'Captions, helper text',
    Border: 'Dividers and outlines (decorative)',
};

/** Semantic role of a palette color name, or null for a custom color. */
export function PaletteRoleOf(name: string | null | undefined): PagePaletteRole | null {
    return ROLE_SYNONYMS[(name ?? '').toLowerCase().replace(/[\s_-]/g, '')] ?? null;
}

/** Compiles the kit's style + web tokens exactly as public pages will render them. */
export function CompileKitCss(style: BrandStyle | null | undefined, webTokens: BrandWebTokens | null | undefined): CompiledBrandKitCss {
    return CompileBrandKitCssVariables({ Style: style ?? null, WebTokens: webTokens ?? null });
}

/** Builds the swatch for one kit color against the compiled (effective) palette. */
function buildSwatch(color: BrandColor, palette: Record<PagePaletteRole, string>): PaletteSwatch {
    const role = PaletteRoleOf(color.Name);
    const hex = color.Value;
    const base = { Name: color.Name, Hex: hex, Role: role, SampleForeground: PickAccessibleForeground(hex), Usage: color.Usage?.trim() || (role ? ROLE_USAGE[role] : 'Custom brand color') };
    if (role === 'Border') {
        return { ...base, PairLabel: 'Decorative', Ratio: null, RatioDisplay: null, Verdict: 'Exempt' };
    }
    const pair = swatchPair(role, hex, palette);
    const ratio = ContrastRatio(pair.Foreground, pair.Background);
    return { ...base, PairLabel: pair.Label, Ratio: ratio, RatioDisplay: FormatContrastRatio(ratio), Verdict: verdictFor(ratio) };
}

/** Which pair a swatch is graded on: surfaces carry Text; fills carry their on-color; text colors sit on Background. */
function swatchPair(role: PagePaletteRole | null, hex: string, palette: Record<PagePaletteRole, string>): { Foreground: string; Background: string; Label: string } {
    if (role === 'Background' || role === 'Surface') {
        return { Foreground: palette.Text, Background: hex, Label: 'Text on this' };
    }
    if (role === 'Accent') {
        return { Foreground: PickAccessibleForeground(hex), Background: hex, Label: 'On-accent text' };
    }
    return { Foreground: hex, Background: palette.Background, Label: 'On Background' };
}

function verdictFor(ratio: number): SwatchVerdict {
    if (ratio >= WCAG_AA_NORMAL_TEXT_RATIO) return 'AA';
    if (ratio >= WCAG_AA_LARGE_TEXT_RATIO) return 'AA Large';
    return 'Fails AA';
}

/** Live WCAG 2.1 AA audit of a kit's palette. */
export function BuildPaletteAudit(style: BrandStyle | null | undefined, webTokens: BrandWebTokens | null | undefined): PaletteAudit {
    const compiled = CompileKitCss(style, webTokens);
    const swatches = (style?.Palette ?? []).filter((c) => !!c?.Name && !!c?.Value).map((c) => buildSwatch(c, compiled.Palette));
    return { Swatches: swatches, PassesAA: compiled.Contrast.PassesAA, FailingChecks: compiled.Contrast.Checks.filter((c) => !c.Passes), Compiled: compiled };
}

/** Formats compiled variables as a readable `:root { … }` block for "Export tokens". */
export function FormatCssTokens(compiled: CompiledBrandKitCss, selector = ':root'): string {
    const lines = Object.entries(compiled.Variables).map(([name, value]) => `  ${name}: ${value};`);
    return `${selector} {\n${lines.join('\n')}\n}`;
}

/** Finds the first typeface whose role matches one of `roles` (case-insensitive). */
function findFace(typography: BrandTypeface[], roles: readonly string[]): BrandTypeface | null {
    return typography.find((t) => roles.includes((t?.Role ?? '').toLowerCase())) ?? null;
}

/** Display / Headline / Subhead / Body / Caption preview rows from the kit typography. */
export function BuildTypographyScale(style: BrandStyle | null | undefined): TypographyRow[] {
    const typography = style?.Typography ?? [];
    const headline = findFace(typography, ['headline', 'heading', 'title']);
    const body = findFace(typography, ['body', 'text', 'paragraph']);
    const row = (label: TypographyRow['Label'], face: BrandTypeface | null, fallback: BrandTypeface | null, weight: number, sample: string): TypographyRow => {
        const chosen = face ?? fallback;
        return { Label: label, FontFamily: chosen?.FontFamily ? `${chosen.FontFamily}, ${SYSTEM_FONT_FALLBACK}` : SYSTEM_FONT_FALLBACK, Weight: chosen?.Weight ?? weight, Sample: sample, FromKit: !!chosen?.FontFamily };
    };
    return [
        row('Display', findFace(typography, ['display', 'hero']), headline, DEFAULT_HEADING_WEIGHT, 'Build what is next'),
        row('Headline', headline, null, DEFAULT_HEADING_WEIGHT, 'Three days of practical sessions'),
        row('Subhead', findFace(typography, ['subhead', 'subheading', 'subtitle']), headline, DEFAULT_SUBHEAD_WEIGHT, 'Workshops, field visits and peer roundtables'),
        row('Body', body, null, DEFAULT_BODY_WEIGHT, 'Join members who run programs every day and leave with a plan you can use on Monday.'),
        row('Caption', findFace(typography, ['caption', 'small', 'fineprint']), body, DEFAULT_BODY_WEIGHT, 'Doors open at 8:30 · Registration closes when seats run out'),
    ];
}

/** True for URLs safe to bind as an `<img src>`: `https:`, `http:`, site-relative `/…`, or `data:image/…`. */
export function IsSafeAssetUrl(url: string | null | undefined): url is string {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(trimmed)) return true;
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
    return /^https?:\/\/[^\s]+$/i.test(trimmed);
}

/** Light logos need a dark preview background: `ColorScheme === 'dark'` or a name containing "light". */
export function NeedsDarkPreview(asset: Pick<MJBrandKitAssetEntity, 'Name' | 'ConfigurationObject'>): boolean {
    return SafeAssetConfiguration(asset)?.ColorScheme === 'dark' || /light/i.test(asset.Name ?? '');
}

/** Versions of a kit, newest first. */
export function VersionsForKit<T extends Pick<MJBrandKitVersionEntity, 'BrandKitID' | 'VersionNumber'>>(versions: readonly T[], kitID: string): T[] {
    return versions.filter((v) => UUIDsEqual(v.BrandKitID, kitID)).sort((a, b) => b.VersionNumber - a.VersionNumber);
}

/** Header badge: `v3 · Published`, `v4 · Draft`, or `Unpublished`. */
export function BuildVersionBadge(
    kit: Pick<MJBrandKitEntity, 'ID' | 'CurrentPublishedVersionID'>,
    versions: ReadonlyArray<Pick<MJBrandKitVersionEntity, 'ID' | 'BrandKitID' | 'VersionNumber' | 'Status'>>,
): VersionBadge {
    const kitVersions = VersionsForKit(versions, kit.ID);
    const current = kitVersions.find((v) => UUIDsEqual(v.ID, kit.CurrentPublishedVersionID ?? '')) ?? kitVersions.find((v) => v.Status === 'Published') ?? null;
    if (current) {
        return { Label: `v${current.VersionNumber} · Published`, Variant: 'success', VersionNumber: current.VersionNumber };
    }
    const draft = kitVersions.find((v) => v.Status === 'Draft') ?? null;
    return draft ? { Label: `v${draft.VersionNumber} · Draft`, Variant: 'warning', VersionNumber: draft.VersionNumber } : { Label: 'Unpublished', Variant: 'default', VersionNumber: null };
}

/** How many pages pin this kit, and the split tests running on those pages. */
export function CountKitPins(
    kitID: string,
    pages: ReadonlyArray<Pick<MJPageEntity, 'ID' | 'BrandKitID' | 'SplitTestID' | 'Status'>>,
    splitTests: ReadonlyArray<Pick<MJSplitTestEntity, 'ID' | 'Status'>>,
): BrandKitPinCounts {
    const pinned = pages.filter((p) => UUIDsEqual(p.BrandKitID ?? '', kitID) && !!p.BrandKitID);
    const testIDs = new UUIDSet(pinned.map((p) => p.SplitTestID).filter((id): id is string => !!id));
    const tests = splitTests.filter((t) => testIDs.Has(t.ID));
    return {
        PinnedPageCount: pinned.length,
        PublishedPageCount: pinned.filter((p) => p.Status === 'Published').length,
        SplitTestCount: tests.length,
        RunningSplitTestCount: tests.filter((t) => t.Status === 'Running').length,
    };
}

/** Assets of a kit ordered by `Sequence`, primary first. */
export function AssetsForKit<T extends Pick<MJBrandKitAssetEntity, 'BrandKitID' | 'Sequence' | 'IsPrimary'>>(assets: readonly T[], kitID: string): T[] {
    const grouped = GroupByUUID(assets, (a) => a.BrandKitID);
    return [...(grouped.Get(kitID) ?? [])].sort((a, b) => Number(b.IsPrimary) - Number(a.IsPrimary) || a.Sequence - b.Sequence);
}

/** The NeverInvent rules of a kit (non-empty strings only). */
export function NeverInventRules(kit: Pick<MJBrandKitEntity, 'NeverInventObject'>): string[] {
    return (SafeNeverInventObject(kit) ?? []).filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
}

// ── Safe JSON readers ────────────────────────────────────────────────────────────────────────
// The generated `*Object` accessors parse the raw JSON column and throw on malformed text. On an
// entity form the user may be mid-way through typing that JSON, so previews read through these.

/** Reads a parsed JSON accessor, returning null when the raw JSON is malformed. */
function readJson<T>(read: () => T | null | undefined): T | null {
    try {
        return read() ?? null;
    } catch {
        return null;
    }
}

function isPlainObject<T extends object>(value: T | null | undefined | string | number | boolean): value is T {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A JSON value as parsed at runtime, whatever its declared TS shape: syntactically valid JSON can
 * still carry the wrong primitive in any nested slot (`{"Typography":[{"Role":42}]}`), so every
 * consumed nested property is re-checked through these narrowers before it reaches a compiler.
 */
type JsonSlot = string | number | boolean | object | null | undefined;

function stringOrUndefined(value: JsonSlot): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function nonBlankString(value: JsonSlot): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function finiteNumberOrUndefined(value: JsonSlot): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function booleanOrUndefined(value: JsonSlot): boolean | undefined {
    return typeof value === 'boolean' ? value : undefined;
}

function stringArrayOrUndefined(value: JsonSlot): string[] | undefined {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
}

/** `value` when it is one of `allowed`, else undefined. */
function oneOf<T extends string>(value: JsonSlot, allowed: readonly T[]): T | undefined {
    return allowed.find((a) => a === value);
}

/** Drops keys whose value is undefined, so normalized objects compare/serialize like the source. */
function compact<T extends object>(value: T): T {
    for (const key of Object.keys(value) as Array<keyof T>) {
        if (value[key] === undefined) {
            Reflect.deleteProperty(value, key);
        }
    }
    return value;
}

/** A palette entry with a non-blank string `Name` + `Value`, or null. */
function normalizeColor(raw: BrandColor | null | undefined): BrandColor | null {
    if (!isPlainObject(raw) || !nonBlankString(raw.Name) || !nonBlankString(raw.Value)) return null;
    return compact({ Name: raw.Name, Value: raw.Value, Usage: stringOrUndefined(raw.Usage) });
}

/** A typography entry with a string `Role` and normalized `FontFamily` / `Weight`, or null. */
function normalizeTypeface(raw: BrandTypeface | null | undefined): BrandTypeface | null {
    if (!isPlainObject(raw) || typeof raw.Role !== 'string') return null;
    return compact({
        Role: raw.Role,
        FontFamily: typeof raw.FontFamily === 'string' ? raw.FontFamily : '',
        FontAssetID: stringOrUndefined(raw.FontAssetID),
        Weight: finiteNumberOrUndefined(raw.Weight),
        Notes: stringOrUndefined(raw.Notes),
    });
}

/**
 * The kit's `Style`, or null when missing / malformed. `Palette` and `Typography` are always arrays
 * whose every entry is deep-validated, so the result is safe for `CompileBrandKitCssVariables` and
 * {@link BuildTypographyScale} even when the JSON carries wrong nested primitive types.
 */
export function SafeStyleObject(kit: Pick<MJBrandKitEntity, 'StyleObject'> | null | undefined): BrandStyle | null {
    const style = readJson(() => kit?.StyleObject);
    if (!isPlainObject(style)) return null;
    const palette: Array<BrandColor | null> = Array.isArray(style.Palette) ? style.Palette : [];
    const typography: Array<BrandTypeface | null> = Array.isArray(style.Typography) ? style.Typography : [];
    return compact({
        ...style,
        Palette: palette.map(normalizeColor).filter((c): c is BrandColor => c != null),
        Typography: typography.map(normalizeTypeface).filter((t): t is BrandTypeface => t != null),
        ImageryStyle: stringOrUndefined(style.ImageryStyle),
        Keep: stringArrayOrUndefined(style.Keep),
        Avoid: stringArrayOrUndefined(style.Avoid),
        Motion: isPlainObject(style.Motion) ? style.Motion : undefined,
    });
}

/** The kit's `NeverInvent` list (string entries only), or null when missing / malformed. */
export function SafeNeverInventObject(kit: Pick<MJBrandKitEntity, 'NeverInventObject'> | null | undefined): BrandNeverInvent | null {
    const rules = readJson(() => kit?.NeverInventObject);
    return Array.isArray(rules) ? rules.filter((r): r is string => typeof r === 'string') : null;
}

/** The kit's raw `GenerationPolicy` with every field type-checked, or null when missing / malformed. */
export function SafeGenerationPolicyObject(kit: Pick<MJBrandKitEntity, 'GenerationPolicyObject'> | null | undefined): BrandGenerationPolicy | null {
    const policy = readJson(() => kit?.GenerationPolicyObject);
    if (!isPlainObject(policy)) return null;
    return compact({
        AllowGeneratedImages: booleanOrUndefined(policy.AllowGeneratedImages),
        AllowGeneratedVideo: booleanOrUndefined(policy.AllowGeneratedVideo),
        AllowSyntheticPeople: booleanOrUndefined(policy.AllowSyntheticPeople),
        StylePrompt: stringOrUndefined(policy.StylePrompt),
        AvoidSubjects: stringArrayOrUndefined(policy.AvoidSubjects),
        MaxGenerationCostPerRun: finiteNumberOrUndefined(policy.MaxGenerationCostPerRun),
    });
}

/** Allowed `WebTokens.ButtonStyle` values (mirrors the generated union). */
const BUTTON_STYLES: ReadonlyArray<NonNullable<BrandWebTokens['ButtonStyle']>> = ['rounded', 'pill', 'square'];
/** Allowed `WebTokens.Density` values (mirrors the generated union). */
const DENSITIES: ReadonlyArray<NonNullable<BrandWebTokens['Density']>> = ['compact', 'comfortable', 'spacious'];

/** `WebTokens` with every field type-checked, or undefined when not an object. */
function normalizeWebTokens(raw: BrandWebTokens | null | undefined): BrandWebTokens | undefined {
    if (!isPlainObject(raw)) return undefined;
    return compact({
        BorderRadiusPx: finiteNumberOrUndefined(raw.BorderRadiusPx),
        ButtonStyle: oneOf(raw.ButtonStyle, BUTTON_STYLES),
        Density: oneOf(raw.Density, DENSITIES),
        LightMarkFileID: stringOrUndefined(raw.LightMarkFileID),
        DarkMarkFileID: stringOrUndefined(raw.DarkMarkFileID),
        WordmarkFileID: stringOrUndefined(raw.WordmarkFileID),
        FaviconFileID: stringOrUndefined(raw.FaviconFileID),
    });
}

/** The kit's `Configuration` (with `WebTokens` deep-validated), or null when missing / malformed. */
export function SafeConfigurationObject(kit: Pick<MJBrandKitEntity, 'ConfigurationObject'> | null | undefined): BrandConfiguration | null {
    const config = readJson(() => kit?.ConfigurationObject);
    if (!isPlainObject(config)) return null;
    return compact({
        ...config,
        WebTokens: normalizeWebTokens(config.WebTokens),
        DefaultCanonGraphID: stringOrUndefined(config.DefaultCanonGraphID),
        CanonConceptRefs: Array.isArray(config.CanonConceptRefs) ? config.CanonConceptRefs.filter((r) => isPlainObject(r)) : undefined,
        EditorialVoice: isPlainObject(config.EditorialVoice) ? config.EditorialVoice : undefined,
    });
}

/** The kit's `Configuration.WebTokens` (deep-validated), or null when missing / malformed. */
export function SafeWebTokens(kit: Pick<MJBrandKitEntity, 'ConfigurationObject'> | null | undefined): BrandWebTokens | null {
    return SafeConfigurationObject(kit)?.WebTokens ?? null;
}

type BrandAssetConfiguration = NonNullable<MJBrandKitAssetEntity['ConfigurationObject']>;
/** Allowed asset `ColorScheme` values (mirrors the generated union). */
const COLOR_SCHEMES: ReadonlyArray<NonNullable<BrandAssetConfiguration['ColorScheme']>> = ['light', 'dark', 'monochrome', 'any'];

/** An asset's `Configuration` (consumed fields type-checked), or null when missing / malformed. */
export function SafeAssetConfiguration(asset: Pick<MJBrandKitAssetEntity, 'ConfigurationObject'> | null | undefined): BrandAssetConfiguration | null {
    const config = readJson(() => asset?.ConfigurationObject);
    if (!isPlainObject(config)) return null;
    return compact({
        ...config,
        AltText: stringOrUndefined(config.AltText),
        PublicURL: stringOrUndefined(config.PublicURL),
        ColorScheme: oneOf(config.ColorScheme, COLOR_SCHEMES),
    });
}

// ── GenerationPolicy grid ────────────────────────────────────────────────────────────────────

/** The four GenerationPolicy cells shown in the 2×2 grid. */
export function BuildPolicyCells(policy: EffectiveBrandGenerationPolicy): PolicyCell[] {
    const allow = (v: boolean): string => (v ? 'Allowed' : 'Blocked');
    const cap = policy.MaxGenerationCostPerRun;
    return [
        { Label: 'GenerationPolicy · images', Caption: 'AI-generated imagery', Value: allow(policy.AllowGeneratedImages), Allowed: policy.AllowGeneratedImages },
        { Label: 'GenerationPolicy · video', Caption: 'AI-generated video', Value: allow(policy.AllowGeneratedVideo), Allowed: policy.AllowGeneratedVideo },
        { Label: 'AllowSyntheticPeople', Caption: 'Synthetic human likenesses', Value: allow(policy.AllowSyntheticPeople), Allowed: policy.AllowSyntheticPeople },
        { Label: 'MaxGenerationCostPerRun', Caption: 'Spend cap per generation run', Value: cap != null ? `$${cap.toFixed(2)}` : 'No cap', Allowed: null },
    ];
}

/**
 * The kit's effective GenerationPolicy via `BrandKitEngine` (a pure evaluation — it reads no engine
 * cache). When the raw `GenerationPolicy` text is present but malformed (mid-edit on a form) this
 * fails closed (everything blocked) without asking the engine, which would log an error per keystroke.
 */
export function EffectiveGenerationPolicyFor(kit: MJBrandKitEntity): EffectiveBrandGenerationPolicy {
    const hasRaw = typeof kit.GenerationPolicy === 'string' && kit.GenerationPolicy.trim().length > 0;
    if (hasRaw && !SafeGenerationPolicyObject(kit)) {
        return { AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false, AvoidSubjects: [] };
    }
    return BrandKitEngine.Instance.GetEffectiveGenerationPolicy(kit);
}
