/**
 * @fileoverview Pure, Angular-free view-model builders for the Web Studio "Brand Kits" surface (L0):
 * the live WCAG 2.1 AA palette audit (via `@memberjunction/public-pages-core`), the typography
 * scale preview, asset preview-URL safety, published-version badges and pin counts.
 */
import type {
    MJBrandKitAssetEntity,
    MJBrandKitEntity,
    MJBrandKitVersionEntity,
    MJPageEntity,
    MJSplitTestEntity,
} from '@memberjunction/core-entities';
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
type BrandWebTokens = NonNullable<NonNullable<MJBrandKitEntity['ConfigurationObject']>['WebTokens']>;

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
    return asset.ConfigurationObject?.ColorScheme === 'dark' || /light/i.test(asset.Name ?? '');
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
    return (kit.NeverInventObject ?? []).filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
}
