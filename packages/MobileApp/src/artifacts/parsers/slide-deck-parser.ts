/**
 * @fileoverview Pure L0 parser for MJ Slides (`SlideDeckSpec` JSON) and generic slide-deck
 * JSON artifacts into a normalized presentation model for native mobile rendering.
 */

/** Visual kind of one slide content region. */
export type ParsedSlideRegionKind =
    | 'markdown'
    | 'big-number'
    | 'quote'
    | 'callout'
    | 'image'
    | 'mj-block';

/** One content region inside a parsed slide. */
export interface ParsedSlideRegion {
    readonly RegionID: string;
    readonly Label: string;
    readonly Kind: ParsedSlideRegionKind;
    readonly MarkdownContent: string;
    readonly BigNumberValue?: string;
    readonly BigNumberLabel?: string;
    readonly BigNumberDelta?: string;
    readonly QuoteAttribution?: string;
    readonly CalloutTone?: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';
    readonly ImageUrl?: string;
    readonly ImageAlt?: string;
    readonly BlockTitle?: string;
    readonly BlockType?: string;
    readonly ViewID?: string;
    readonly QueryID?: string;
    readonly DashboardID?: string;
    readonly EntityName?: string;
    readonly ExtraFilter?: string;
    readonly Parameters?: Record<string, unknown>;
    readonly ArtifactID?: string;
    readonly VersionID?: string;
}

/** One parsed slide inside a deck. */
export interface ParsedSlide {
    readonly SlideID: string;
    readonly SlideNumber: number;
    readonly Layout: string;
    readonly Title: string;
    readonly Subtitle?: string;
    readonly Regions: readonly ParsedSlideRegion[];
    readonly SpeakerNotes?: string;
    readonly Hidden: boolean;
}

/** Complete normalized slide deck ready for {@link SlideDeckArtifactView}. */
export interface ParsedSlideDeck {
    readonly Title: string;
    readonly Subtitle?: string;
    readonly AspectRatio: '16:9' | '4:3';
    readonly ThemeName?: string;
    readonly Slides: readonly ParsedSlide[];
}

function isRecord(val: unknown): val is Record<string, unknown> {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readStr(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const k of keys) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    }
    return undefined;
}

function normalizeRegionKind(raw: unknown, obj: Record<string, unknown>): ParsedSlideRegionKind {
    const k = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (k === 'big-number' || k === 'metric' || k === 'kpi' || obj.BigNumberValue !== undefined) return 'big-number';
    if (k === 'quote' || obj.QuoteAttribution !== undefined) return 'quote';
    if (k === 'callout' || obj.CalloutTone !== undefined) return 'callout';
    if (k === 'image' || obj.ImageUrl !== undefined) return 'image';
    if (k === 'mj-block' || isRecord(obj.BlockSpec)) return 'mj-block';
    return 'markdown';
}

function normalizeCalloutTone(raw: unknown): ParsedSlideRegion['CalloutTone'] {
    const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (upper === 'TIP' || upper === 'IMPORTANT' || upper === 'WARNING' || upper === 'CAUTION' || upper === 'NOTE') {
        return upper;
    }
    return 'NOTE';
}

function parseSlideRegion(raw: Record<string, unknown>, idx: number): ParsedSlideRegion {
    const kind = normalizeRegionKind(raw.Kind ?? raw.kind, raw);
    const blockSpec = isRecord(raw.BlockSpec) ? raw.BlockSpec : null;
    const rawBullets = Array.isArray(raw.bullets)
        ? raw.bullets
        : Array.isArray(raw.Bullets)
          ? raw.Bullets
          : null;
    const mdFromBullets = rawBullets
        ? rawBullets
              .filter((b) => typeof b === 'string' && b.trim().length > 0)
              .map((b) => `- ${String(b).trim()}`)
              .join('\n')
        : '';

    return {
        RegionID: readStr(raw, 'RegionID', 'regionId', 'id') ?? `region-${idx + 1}`,
        Label: readStr(raw, 'Label', 'label', 'title') ?? `Section ${idx + 1}`,
        Kind: kind,
        MarkdownContent:
            readStr(raw, 'MarkdownContent', 'markdownContent', 'markdown', 'body', 'content', 'text') ??
            mdFromBullets,
        BigNumberValue: readStr(raw, 'BigNumberValue', 'value', 'metricValue'),
        BigNumberLabel: readStr(raw, 'BigNumberLabel', 'metricLabel', 'label'),
        BigNumberDelta: readStr(raw, 'BigNumberDelta', 'delta', 'change'),
        QuoteAttribution: readStr(raw, 'QuoteAttribution', 'attribution', 'author'),
        CalloutTone: kind === 'callout' ? normalizeCalloutTone(raw.CalloutTone ?? raw.tone) : undefined,
        ImageUrl: readStr(raw, 'ImageUrl', 'imageUrl', 'src', 'url'),
        ImageAlt: readStr(raw, 'ImageAlt', 'imageAlt', 'alt', 'caption'),
        BlockTitle: blockSpec ? readStr(blockSpec, 'Title', 'title', 'Name', 'name', 'EntityName', 'entityName') : undefined,
        BlockType: blockSpec ? readStr(blockSpec, 'BlockType', 'blockType', 'Kind', 'kind', 'Type', 'type') : undefined,
        ViewID: blockSpec ? readStr(blockSpec, 'ViewID', 'viewId', 'UserViewID', 'userViewId') : undefined,
        QueryID: blockSpec ? readStr(blockSpec, 'QueryID', 'queryId', 'SavedQueryID', 'savedQueryId') : undefined,
        DashboardID: blockSpec ? readStr(blockSpec, 'DashboardID', 'dashboardId') : undefined,
        EntityName: blockSpec ? readStr(blockSpec, 'EntityName', 'entityName') : undefined,
        ExtraFilter: blockSpec ? readStr(blockSpec, 'ExtraFilter', 'extraFilter') : undefined,
        Parameters:
            blockSpec && isRecord(blockSpec.Parameters)
                ? blockSpec.Parameters
                : blockSpec && isRecord(blockSpec.parameters)
                  ? blockSpec.parameters
                  : undefined,
        ArtifactID: blockSpec ? readStr(blockSpec, 'ArtifactID', 'artifactId') : undefined,
        VersionID: blockSpec ? readStr(blockSpec, 'VersionID', 'versionId') : undefined,
    };
}

function parseSingleSlide(raw: Record<string, unknown>, idx: number): ParsedSlide {
    const rawRegions = Array.isArray(raw.Regions)
        ? raw.Regions
        : Array.isArray(raw.regions)
          ? raw.regions
          : null;

    const regions: ParsedSlideRegion[] = [];
    if (rawRegions) {
        rawRegions.forEach((r, rIdx) => {
            if (isRecord(r)) regions.push(parseSlideRegion(r, rIdx));
        });
    } else {
        // Synthesize regions from generic slide schemas ({ bullets, points, metrics, body, content, markdown, quote, image })
        const rawMetrics = Array.isArray(raw.metrics) ? raw.metrics : Array.isArray(raw.kpis) ? raw.kpis : null;
        if (rawMetrics) {
            rawMetrics.forEach((m, mIdx) => {
                if (!isRecord(m)) return;
                const val = m.value ?? m.Value;
                if (val === undefined || val === null) return;
                regions.push({
                    RegionID: `metric-${mIdx + 1}`,
                    Label: readStr(m, 'label', 'Label', 'title') ?? 'Metric',
                    Kind: 'big-number',
                    MarkdownContent: '',
                    BigNumberValue: String(val),
                    BigNumberLabel: readStr(m, 'label', 'Label', 'title'),
                    BigNumberDelta: readStr(m, 'delta', 'change', 'Delta'),
                });
            });
        }
        const bullets = Array.isArray(raw.bullets)
            ? raw.bullets
            : Array.isArray(raw.points)
              ? raw.points
              : Array.isArray(raw.items)
                ? raw.items
                : null;
        if (bullets && bullets.length > 0) {
            const md = bullets
                .map((b) => (typeof b === 'string' ? b.trim() : isRecord(b) ? readStr(b, 'text', 'title') ?? '' : ''))
                .filter(Boolean)
                .map((line) => `- ${line}`)
                .join('\n');
            if (md) {
                regions.push({
                    RegionID: 'bullets',
                    Label: 'Key Points',
                    Kind: 'markdown',
                    MarkdownContent: md,
                });
            }
        }
        const body = readStr(raw, 'markdown', 'body', 'content', 'text');
        if (body) {
            regions.push({
                RegionID: 'body',
                Label: 'Content',
                Kind: 'markdown',
                MarkdownContent: body,
            });
        }
        const quote = readStr(raw, 'quote');
        if (quote) {
            regions.push({
                RegionID: 'quote',
                Label: 'Quote',
                Kind: 'quote',
                MarkdownContent: quote,
                QuoteAttribution: readStr(raw, 'attribution', 'author'),
            });
        }
        const imageUrl = readStr(raw, 'imageUrl', 'image');
        if (imageUrl) {
            regions.push({
                RegionID: 'image',
                Label: 'Visual',
                Kind: 'image',
                MarkdownContent: '',
                ImageUrl: imageUrl,
                ImageAlt: readStr(raw, 'imageAlt', 'caption'),
            });
        }
    }

    const slideNum =
        typeof raw.SlideNumber === 'number' && raw.SlideNumber > 0
            ? raw.SlideNumber
            : typeof raw.slideNumber === 'number' && raw.slideNumber > 0
              ? raw.slideNumber
              : idx + 1;

    return {
        SlideID: readStr(raw, 'SlideID', 'slideId', 'id') ?? `slide-${slideNum}`,
        SlideNumber: slideNum,
        Layout: readStr(raw, 'Layout', 'layout') ?? (idx === 0 ? 'Title' : 'Content'),
        Title: readStr(raw, 'Title', 'title', 'heading') ?? `Slide ${slideNum}`,
        Subtitle: readStr(raw, 'Subtitle', 'subtitle', 'kicker'),
        Regions: regions,
        SpeakerNotes: readStr(raw, 'SpeakerNotes', 'speakerNotes', 'notes'),
        Hidden: raw.Hidden === true || raw.hidden === true,
    };
}

/**
 * Attempts to parse an already-parsed JSON object as an MJ Slides `SlideDeckSpec`
 * or generic slide deck payload (`{ slides: [...] }` / `{ deck: { slides: [...] } }`).
 */
export function ParseSlideDeckArtifact(parsed: unknown): ParsedSlideDeck | null {
    if (!isRecord(parsed)) return null;
    const root = isRecord(parsed.deck) ? parsed.deck : parsed;
    const rawSlides = Array.isArray(root.Slides)
        ? root.Slides
        : Array.isArray(root.slides)
          ? root.slides
          : null;
    if (!rawSlides) return null;

    const isExplicitDeckSpec =
        typeof root.DeckID === 'string' || root.SchemaVersion === '1.0';
    if (rawSlides.length === 0 && !isExplicitDeckSpec) return null;

    const validSlides = rawSlides.filter(isRecord);
    if (validSlides.length === 0 && !isExplicitDeckSpec) return null;

    const themeRec = isRecord(root.Theme) ? root.Theme : isRecord(root.theme) ? root.theme : null;
    const aspectRaw = readStr(root, 'AspectRatio', 'aspectRatio');
    const aspectRatio: '16:9' | '4:3' = aspectRaw === '4:3' ? '4:3' : '16:9';

    return {
        Title: readStr(root, 'Title', 'title', 'name') ?? 'Presentation',
        Subtitle: readStr(root, 'Subtitle', 'subtitle'),
        AspectRatio: aspectRatio,
        ThemeName: themeRec ? readStr(themeRec, 'Name', 'name', 'ThemeName') : undefined,
        Slides: validSlides.map((s, idx) => parseSingleSlide(s, idx)),
    };
}
