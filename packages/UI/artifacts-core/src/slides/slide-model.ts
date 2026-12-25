/**
 * Pure L0 MJ Slides deck model, parser (JSON `SlideDeckSpec` + Markdown-to-Slides fallback),
 * layout catalog, and outline builder. Structurally compatible with `@memberjunction/core-entities`
 * `SlideDeckSpec` so live MJAPI Presentations render with zero schema translation bugs.
 */

import {
    ResolveSlideTheme,
    type ArtifactBrandKitTokens,
    type ArtifactSlideThemeSpec,
} from '../brand/brand-kit-theme.js';
import {
    NormalizeArtifactEmbedSlotRequest,
    type ArtifactEmbedSlotRequest,
} from '../embed/embed-slot-contract.js';

export type ArtifactSlideLayoutKind =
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

export type ArtifactSlideTransitionKind = 'none' | 'fade' | 'slide' | 'zoom';

export type ArtifactSlideRegionKind =
    | 'rich-text'
    | 'mj-block'
    | 'callout'
    | 'table'
    | 'image'
    | 'big-number'
    | 'quote';

export interface ArtifactSlideMasterSpec {
    HeaderText?: string;
    FooterText?: string;
    ShowSlideNumbers: boolean;
    ShowDate: boolean;
    OrganizationName?: string;
    LogoUrl?: string;
    BrandKitID?: string;
    BrandKitVersionID?: string;
    LegalFooterText?: string;
}

export interface ArtifactSlideRegionModel {
    RegionID: string;
    Label: string;
    Kind: ArtifactSlideRegionKind;
    MarkdownContent: string;
    BlockSpec?: ArtifactEmbedSlotRequest;
    BigNumberValue?: string;
    BigNumberLabel?: string;
    BigNumberDelta?: string;
    QuoteAttribution?: string;
    CalloutTone?: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';
    ImageUrl?: string;
    ImageAlt?: string;
    RevealStep?: number;
}

export interface ArtifactSlideModel {
    SlideID: string;
    SlideNumber: number;
    Layout: ArtifactSlideLayoutKind;
    Title: string;
    Subtitle?: string;
    Regions: ArtifactSlideRegionModel[];
    SpeakerNotes: string;
    Transition?: ArtifactSlideTransitionKind;
    Hidden?: boolean;
}

export interface ArtifactSlideDeckModel {
    SchemaVersion: '1.0';
    DeckID: string;
    Title: string;
    Subtitle?: string;
    AspectRatio: '16:9' | '4:3';
    Theme: ArtifactSlideThemeSpec;
    Master: ArtifactSlideMasterSpec;
    Slides: ArtifactSlideModel[];
    UpdatedAt?: string;
}

export interface ArtifactSlideOutlineItem {
    SlideID: string;
    SlideNumber: number;
    Title: string;
    Layout: ArtifactSlideLayoutKind;
    RegionCount: number;
    HasLiveBlock: boolean;
    HasSpeakerNotes: boolean;
    Hidden: boolean;
}

const VALID_LAYOUTS: ReadonlySet<string> = new Set<ArtifactSlideLayoutKind>([
    'Title',
    'SectionHeader',
    'TitleAndBody',
    'TwoColumn',
    'Comparison',
    'LiveDataSlide',
    'ChartAndText',
    'Quote',
    'BigNumber',
    'FullBleedImage',
    'Blank',
    'KpiStrip',
    'Timeline',
    'BentoGrid',
    'Quadrant',
    'MetricComparison',
]);

/** Parse a `SlideDeckSpec` JSON string, pre-parsed object, or `---`-delimited Markdown deck. */
export function ParseSlideDeckContent(
    input: string | Partial<ArtifactSlideDeckModel> | null | undefined,
    fallbackTitle = 'Untitled Presentation',
    brandKitOverride?: ArtifactBrandKitTokens | null,
): ArtifactSlideDeckModel {
    if (input && typeof input === 'object') {
        return normalizeDeckObject(input as Record<string, unknown>, fallbackTitle, brandKitOverride);
    }
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw) {
        return createFallbackDeck(fallbackTitle, brandKitOverride);
    }
    if (raw.startsWith('{')) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return normalizeDeckObject(parsed as Record<string, unknown>, fallbackTitle, brandKitOverride);
            }
        } catch {
            // Fall through to Markdown deck conversion
        }
    }
    return convertMarkdownToSlideDeck(raw, fallbackTitle, brandKitOverride);
}

/** Build a compact outline of all slides in a deck. */
export function BuildSlideDeckOutline(deck: ArtifactSlideDeckModel): ArtifactSlideOutlineItem[] {
    return deck.Slides.map((slide, idx) => ({
        SlideID: slide.SlideID,
        SlideNumber: slide.SlideNumber || idx + 1,
        Title: slide.Title || `Slide ${idx + 1}`,
        Layout: slide.Layout,
        RegionCount: slide.Regions.length,
        HasLiveBlock: slide.Regions.some((r) => r.Kind === 'mj-block' || Boolean(r.BlockSpec)),
        HasSpeakerNotes: Boolean(slide.SpeakerNotes?.trim()),
        Hidden: Boolean(slide.Hidden),
    }));
}

/** Returns the CSS layout grid class modifier for one of the 16 canonical MJ Slide layouts. */
export function GetSlideLayoutClassName(layout: ArtifactSlideLayoutKind): string {
    switch (layout) {
        case 'Title':
            return 'mj-slide-layout--title';
        case 'SectionHeader':
            return 'mj-slide-layout--section';
        case 'TwoColumn':
        case 'Comparison':
        case 'ChartAndText':
        case 'MetricComparison':
            return 'mj-slide-layout--two-col';
        case 'KpiStrip':
        case 'Timeline':
            return 'mj-slide-layout--strip';
        case 'BentoGrid':
        case 'Quadrant':
            return 'mj-slide-layout--grid-2x2';
        case 'BigNumber':
            return 'mj-slide-layout--big-number';
        case 'Quote':
            return 'mj-slide-layout--quote';
        case 'FullBleedImage':
            return 'mj-slide-layout--full-image';
        case 'LiveDataSlide':
            return 'mj-slide-layout--live-data';
        case 'Blank':
            return 'mj-slide-layout--blank';
        case 'TitleAndBody':
        default:
            return 'mj-slide-layout--body';
    }
}

function createFallbackDeck(
    title: string,
    brandKitOverride?: ArtifactBrandKitTokens | null,
): ArtifactSlideDeckModel {
    return {
        SchemaVersion: '1.0',
        DeckID: 'deck-default',
        Title: title,
        AspectRatio: '16:9',
        Theme: ResolveSlideTheme(null, brandKitOverride),
        Master: {
            ShowSlideNumbers: true,
            ShowDate: false,
            OrganizationName: brandKitOverride?.BrandName,
            LogoUrl: brandKitOverride?.LogoDataUri ?? brandKitOverride?.LogoUrl,
            LegalFooterText: brandKitOverride?.LegalFooterText,
        },
        Slides: [
            {
                SlideID: 'slide-1',
                SlideNumber: 1,
                Layout: 'Title',
                Title: title,
                Subtitle: 'MemberJunction Presentation',
                Regions: [],
                SpeakerNotes: '',
            },
        ],
    };
}

function normalizeDeckObject(
    raw: Record<string, unknown>,
    fallbackTitle: string,
    brandKitOverride?: ArtifactBrandKitTokens | null,
): ArtifactSlideDeckModel {
    const rawTheme =
        raw['Theme'] && typeof raw['Theme'] === 'object' && !Array.isArray(raw['Theme'])
            ? (raw['Theme'] as Partial<ArtifactSlideThemeSpec>)
            : null;
    const rawMaster =
        raw['Master'] && typeof raw['Master'] === 'object' && !Array.isArray(raw['Master'])
            ? (raw['Master'] as Record<string, unknown>)
            : {};
    const rawSlides = Array.isArray(raw['Slides'])
        ? raw['Slides'].filter(
            (s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && !Array.isArray(s)),
        )
        : [];

    const slides: ArtifactSlideModel[] = rawSlides.map((s, idx) => normalizeSlide(s, idx));
    const theme = ResolveSlideTheme(rawTheme, brandKitOverride);
    const title = typeof raw['Title'] === 'string' && raw['Title'].trim() ? raw['Title'] : fallbackTitle;

    return {
        SchemaVersion: '1.0',
        DeckID: typeof raw['DeckID'] === 'string' ? raw['DeckID'] : 'deck-1',
        Title: title,
        Subtitle: typeof raw['Subtitle'] === 'string' ? raw['Subtitle'] : undefined,
        AspectRatio: raw['AspectRatio'] === '4:3' ? '4:3' : '16:9',
        Theme: theme,
        Master: {
            HeaderText: typeof rawMaster['HeaderText'] === 'string' ? rawMaster['HeaderText'] : undefined,
            FooterText: typeof rawMaster['FooterText'] === 'string' ? rawMaster['FooterText'] : undefined,
            ShowSlideNumbers: rawMaster['ShowSlideNumbers'] !== false,
            ShowDate: Boolean(rawMaster['ShowDate']),
            OrganizationName:
                brandKitOverride?.BrandName ??
                (typeof rawMaster['OrganizationName'] === 'string' ? rawMaster['OrganizationName'] : theme.BrandName),
            LogoUrl:
                brandKitOverride?.LogoDataUri ??
                brandKitOverride?.LogoUrl ??
                (typeof rawMaster['LogoUrl'] === 'string' ? rawMaster['LogoUrl'] : theme.LogoDataUri),
            BrandKitID: brandKitOverride?.BrandKitID ?? (typeof rawMaster['BrandKitID'] === 'string' ? rawMaster['BrandKitID'] : theme.BrandKitID),
            BrandKitVersionID:
                brandKitOverride?.BrandKitVersionID ??
                (typeof rawMaster['BrandKitVersionID'] === 'string' ? rawMaster['BrandKitVersionID'] : theme.BrandKitVersionID),
            LegalFooterText:
                brandKitOverride?.LegalFooterText ??
                (typeof rawMaster['LegalFooterText'] === 'string' ? rawMaster['LegalFooterText'] : undefined),
        },
        Slides: slides.length > 0 ? slides : createFallbackDeck(title, brandKitOverride).Slides,
        UpdatedAt: typeof raw['UpdatedAt'] === 'string' ? raw['UpdatedAt'] : undefined,
    };
}

function normalizeSlide(raw: Record<string, unknown>, idx: number): ArtifactSlideModel {
    const rawLayout = typeof raw['Layout'] === 'string' && VALID_LAYOUTS.has(raw['Layout'])
        ? (raw['Layout'] as ArtifactSlideLayoutKind)
        : idx === 0
          ? 'Title'
          : 'TitleAndBody';
    const rawRegions = Array.isArray(raw['Regions'])
        ? raw['Regions'].filter(
            (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r)),
        )
        : [];

    return {
        SlideID: typeof raw['SlideID'] === 'string' && raw['SlideID'].trim() ? raw['SlideID'] : `slide-${idx + 1}`,
        SlideNumber: typeof raw['SlideNumber'] === 'number' && raw['SlideNumber'] > 0 ? raw['SlideNumber'] : idx + 1,
        Layout: rawLayout,
        Title: typeof raw['Title'] === 'string' ? raw['Title'] : `Slide ${idx + 1}`,
        Subtitle: typeof raw['Subtitle'] === 'string' ? raw['Subtitle'] : undefined,
        Regions: rawRegions.map((r, rIdx) => normalizeRegion(r, idx, rIdx)),
        SpeakerNotes: typeof raw['SpeakerNotes'] === 'string' ? raw['SpeakerNotes'] : '',
        Transition:
            raw['Transition'] === 'fade' || raw['Transition'] === 'slide' || raw['Transition'] === 'zoom'
                ? raw['Transition']
                : 'none',
        Hidden: Boolean(raw['Hidden']),
    };
}

function normalizeRegion(raw: Record<string, unknown>, slideIdx: number, regionIdx: number): ArtifactSlideRegionModel {
    const kind = normalizeRegionKind(raw['Kind']);
    const blockRaw =
        raw['BlockSpec'] && typeof raw['BlockSpec'] === 'object' && !Array.isArray(raw['BlockSpec'])
            ? (raw['BlockSpec'] as Record<string, unknown>)
            : null;
    return {
        RegionID:
            typeof raw['RegionID'] === 'string' && raw['RegionID'].trim()
                ? raw['RegionID']
                : `region-${slideIdx + 1}-${regionIdx + 1}`,
        Label: typeof raw['Label'] === 'string' ? raw['Label'] : 'Content',
        Kind: kind,
        MarkdownContent: typeof raw['MarkdownContent'] === 'string' ? raw['MarkdownContent'] : '',
        BlockSpec: blockRaw
            ? NormalizeArtifactEmbedSlotRequest(blockRaw, `slide-${slideIdx + 1}-block-${regionIdx + 1}`)
            : undefined,
        BigNumberValue: typeof raw['BigNumberValue'] === 'string' ? raw['BigNumberValue'] : undefined,
        BigNumberLabel: typeof raw['BigNumberLabel'] === 'string' ? raw['BigNumberLabel'] : undefined,
        BigNumberDelta: typeof raw['BigNumberDelta'] === 'string' ? raw['BigNumberDelta'] : undefined,
        QuoteAttribution: typeof raw['QuoteAttribution'] === 'string' ? raw['QuoteAttribution'] : undefined,
        CalloutTone:
            raw['CalloutTone'] === 'TIP' ||
            raw['CalloutTone'] === 'IMPORTANT' ||
            raw['CalloutTone'] === 'WARNING' ||
            raw['CalloutTone'] === 'CAUTION'
                ? raw['CalloutTone']
                : raw['CalloutTone'] === 'NOTE'
                  ? 'NOTE'
                  : undefined,
        ImageUrl: typeof raw['ImageUrl'] === 'string' ? raw['ImageUrl'] : undefined,
        ImageAlt: typeof raw['ImageAlt'] === 'string' ? raw['ImageAlt'] : undefined,
        RevealStep: typeof raw['RevealStep'] === 'number' ? raw['RevealStep'] : undefined,
    };
}

function normalizeRegionKind(raw: unknown): ArtifactSlideRegionKind {
    switch (raw) {
        case 'rich-text':
        case 'mj-block':
        case 'callout':
        case 'table':
        case 'image':
        case 'big-number':
        case 'quote':
            return raw;
        default:
            return 'rich-text';
    }
}

function splitMarkdownSlideChunks(markdown: string): string[] {
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    const chunks: string[] = [];
    let current: string[] = [];
    let activeFence: { Char: string; Length: number } | null = null;
    const openFenceRe = /^ {0,3}(`{3,}|~{3,})(.*)$/;
    const slideBreakRe = /^ {0,3}-{3,}[ \t]*$/;

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (activeFence) {
            current.push(line);
            const closeRe = new RegExp(`^ {0,3}${activeFence.Char}{${activeFence.Length},}[ \\t]*$`);
            if (closeRe.test(line)) {
                activeFence = null;
            }
            continue;
        }
        const openMatch = openFenceRe.exec(line);
        if (openMatch && !(openMatch[1][0] === '`' && openMatch[2].includes('`'))) {
            activeFence = { Char: openMatch[1][0], Length: openMatch[1].length };
            current.push(line);
            continue;
        }
        // Split on `---` outside code fences when it is a thematic break (preceded by blank/heading/list/start)
        // OR immediately followed by a `#` slide heading (compact Marp/Reveal syntax), while still avoiding
        // CommonMark setext H2 underlines (`Heading\n---\nParagraph`).
        const prevLine = i > 0 ? lines[i - 1] : '';
        const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
        const prevAllowsBreak =
            i === 0 ||
            prevLine.trim().length === 0 ||
            /^ {0,3}(?:#{1,6}\s|[-*+]\s|\d+\.\s|>)/.test(prevLine);
        const nextStartsSlideHeading = /^ {0,3}#{1,6}\s/.test(nextLine);
        if (slideBreakRe.test(line) && (prevAllowsBreak || nextStartsSlideHeading)) {
            const joined = current.join('\n').trim();
            if (joined.length > 0) {
                chunks.push(joined);
            }
            current = [];
            continue;
        }
        current.push(line);
    }
    const tail = current.join('\n').trim();
    if (tail.length > 0) {
        chunks.push(tail);
    }
    return chunks;
}

function convertMarkdownToSlideDeck(
    markdown: string,
    fallbackTitle: string,
    brandKitOverride?: ArtifactBrandKitTokens | null,
): ArtifactSlideDeckModel {
    const chunks = splitMarkdownSlideChunks(markdown);

    const slides: ArtifactSlideModel[] = chunks.map((chunk, idx) => {
        const lines = chunk.split('\n');
        let title = idx === 0 ? fallbackTitle : `Slide ${idx + 1}`;
        let bodyStart = 0;
        const firstHeading = /^#{1,3}\s+(.+)$/.exec(lines[0].trim());
        if (firstHeading) {
            title = firstHeading[1].trim();
            bodyStart = 1;
        }
        const body = lines.slice(bodyStart).join('\n').trim();
        return {
            SlideID: `slide-${idx + 1}`,
            SlideNumber: idx + 1,
            Layout: idx === 0 && !body ? 'Title' : 'TitleAndBody',
            Title: title,
            Regions: body
                ? [
                    {
                        RegionID: `region-${idx + 1}-main`,
                        Label: 'Content',
                        Kind: 'rich-text',
                        MarkdownContent: body,
                    },
                ]
                : [],
            SpeakerNotes: '',
        };
    });

    const base = createFallbackDeck(slides[0]?.Title || fallbackTitle, brandKitOverride);
    return {
        ...base,
        Slides: slides.length > 0 ? slides : base.Slides,
    };
}
