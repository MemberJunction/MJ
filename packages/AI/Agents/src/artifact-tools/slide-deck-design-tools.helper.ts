import { UUIDsEqual } from '@memberjunction/global';
import type { ArtifactJsonValue, ArtifactToolArgs, ArtifactToolDefinition, ArtifactToolExecutionContext, ArtifactToolResult } from '@memberjunction/ai-core-plus';
import {
    AnalyzeDeckComposition,
    AnalyzeSlideDensity,
    NormalizeSlideRegionVisual,
    PlanSlideRepairs,
    ParseRangeAddress,
    type SlideDeckSpec,
    type SlideRegionSpec,
    type SlideSpec,
} from '@memberjunction/artifacts-core';
import {
    type ArtifactSynthesisChartRef, type DocumentBlockSpec,
    DocumentLiveBlockEngine, FindVerifiedSlideChart, SlideDeckEngine, ValidateSlideBlockSource,
} from '@memberjunction/core-entities';

/** Optional trusted inputs from the artifact host. Never accept chart catalogs in model-authored arguments. */
export interface SlideDeckToolContext extends ArtifactToolExecutionContext {
    AvailableChartRefs?: readonly ArtifactSynthesisChartRef[];
    ResolveChartRefs?: (artifactId: string, versionId?: string | null) => Promise<readonly ArtifactSynthesisChartRef[] | undefined>;
}

export const SLIDE_BLOCK_ROLE_FIELDS = {
    XColumn: { type: 'string', minLength: 1 },
    YColumns: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
};

/** Validate before canonicalization so malformed roles cannot silently fall back to inferred fields. */
export function ReadSlideChartRoles(input: ArtifactToolArgs | DocumentBlockSpec): Pick<DocumentBlockSpec, 'XColumn' | 'YColumns'> | string {
    const { XColumn, YColumns } = input;
    if (XColumn !== undefined && (typeof XColumn !== 'string' || !XColumn.trim())) return 'XColumn must be a non-empty field name.';
    const roles: Pick<DocumentBlockSpec, 'XColumn' | 'YColumns'> = {};
    if (typeof XColumn === 'string') roles.XColumn = XColumn;
    if (YColumns === undefined) return roles;
    if (!Array.isArray(YColumns) || !YColumns.length) return 'YColumns must be a non-empty array.';
    roles.YColumns = [];
    for (const name of YColumns) {
        if (typeof name !== 'string' || !name.trim()) return 'YColumns must contain field names.';
        roles.YColumns.push(name);
    }
    return roles;
}

/** Validate a canonicalized block after host access and short-ID resolution. */
export async function ValidateSlideToolBlock(block: DocumentBlockSpec, context?: SlideDeckToolContext): Promise<string | null> {
    const roles = ReadSlideChartRoles(block);
    if (typeof roles === 'string') return roles;
    const error = ValidateSlideBlockSource(block);
    if (error) return error;
    if (block.FrozenSnapshot || (block.Mode && block.Mode !== 'Live')) return 'New blocks must be live.';
    if (block.Kind !== 'Artifact' || !block.ArtifactID) return null;
    if (block.SheetID == null && block.SheetChartID == null && block.SheetRange == null) return null;
    if (typeof block.SheetID !== 'string' || !block.SheetID.trim() ||
        typeof block.SheetRange !== 'string' || !ParseRangeAddress(block.SheetRange)) {
        return 'A worksheet reference requires SheetID and a valid SheetRange.';
    }
    if (block.SheetChartID == null) return null;
    if (typeof block.SheetChartID !== 'string' || !block.SheetChartID.trim()) return 'Invalid SheetChartID.';
    try {
        // Only a resolver scoped to the requested version can attest a pinned chart.
        const catalog = context?.ResolveChartRefs
            ? await context.ResolveChartRefs(block.ArtifactID, block.VersionID)
            : block.VersionID ? undefined : context?.AvailableChartRefs;
        if (!Array.isArray(catalog)) return 'Chart catalog unavailable for this workbook version.';
        if (FindVerifiedSlideChart(block, catalog)) return null;
    } catch {
        return 'Could not resolve the chart catalog for this workbook version.';
    }
    return 'Unverified chart or range. Copy the artifact, worksheet, chart and range from one catalog entry.';
}

/** Omitted tool arguments must never clear fields on an existing slide. */
export function BuildSlideRegionPatch(
    input: ArtifactToolArgs, id: string, kind?: SlideRegionSpec['Kind'], markdown?: string, block?: DocumentBlockSpec,
): RegionPatch {
    const patch: RegionPatch = { RegionID: id };
    if (typeof input.label === 'string') patch.Label = input.label;
    if (kind) patch.Kind = kind;
    if (markdown !== undefined) patch.MarkdownContent = markdown;
    if (block) patch.BlockSpec = block;
    if (typeof input.imageUrl === 'string') patch.ImageUrl = input.imageUrl;
    if (typeof input.imageAlt === 'string') patch.ImageAlt = input.imageAlt;
    if (typeof input.bigNumberValue === 'string') patch.BigNumberValue = input.bigNumberValue;
    if (typeof input.bigNumberLabel === 'string') patch.BigNumberLabel = input.bigNumberLabel;
    if (typeof input.bigNumberDelta === 'string') patch.BigNumberDelta = input.bigNumberDelta;
    if (typeof input.quoteAttribution === 'string') patch.QuoteAttribution = input.quoteAttribution;
    if (typeof input.calloutTone === 'string') patch.CalloutTone = input.calloutTone as SlideRegionSpec['CalloutTone'];
    if (typeof input.revealStep === 'number' && Number.isFinite(input.revealStep)) {
        patch.RevealStep = Math.max(0, Math.floor(input.revealStep));
    }
    if (input.visual && typeof input.visual === 'object' && !Array.isArray(input.visual)) {
        patch.Visual = NormalizeSlideRegionVisual(input.visual as SlideRegionSpec['Visual']);
    }
    return patch;
}

const regionFields = {
    RegionID: { type: 'string' },
    Kind: { type: 'string', enum: ['rich-text', 'big-number', 'quote', 'table', 'image', 'callout', 'mj-block'] },
    Label: { type: 'string' },
    MarkdownContent: { type: 'string' },
    BigNumberValue: { type: 'string' },
    BigNumberLabel: { type: 'string' },
    BigNumberDelta: { type: 'string' },
    QuoteAttribution: { type: 'string' },
    CalloutTone: { type: 'string', enum: ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] },
    ImageUrl: { type: 'string' },
    ImageAlt: { type: 'string' },
    RevealStep: { type: 'integer', minimum: 0 },
    BlockSpec: { type: 'object', properties: SLIDE_BLOCK_ROLE_FIELDS, description: 'Use the same live block descriptor as upsert_slide_element.mjBlock.' },
    Visual: {
        type: 'object',
        properties: {
            Role: { type: 'string' }, Emphasis: { type: 'string', enum: ['normal', 'primary', 'secondary'] },
            Alignment: { type: 'string', enum: ['start', 'center', 'end'] },
            NumericColumns: { type: 'array', items: { type: 'string' } },
        },
    },
};

export const SLIDE_REGIONS_SCHEMA: ArtifactToolArgs = {
    type: 'array',
    description: 'Ordered SlideRegionSpec elements. Use instead of markdownContent for structured layouts.',
    items: { type: 'object', properties: regionFields, required: ['Kind'] },
};

const repairSchema: ArtifactToolArgs = {
    type: 'object',
    properties: {
        slideId: { type: 'string' },
        regionId: { type: 'string', description: 'Optional region to repair.' },
        expectedRevisionHash: { type: 'string', description: 'Revision hash from read_deck or analyze_deck_design.' },
    },
    required: ['slideId'],
};

export const SLIDE_DESIGN_TOOLS: ArtifactToolDefinition[] = [
    {
        name: 'analyze_deck_design',
        description: 'Inspect deck pacing, composition and per-slide content density without changing the presentation.',
        inputSchema: { type: 'object', properties: {} }, Mutates: false, Permission: 'read',
    },
    {
        name: 'split_slide',
        description: 'Split an over-budget slide at a semantic boundary, or paginate its table. Retain all content.',
        inputSchema: repairSchema,
            Mutates: true, Permission: 'edit',
    },
    {
        name: 'move_detail_to_notes',
        description: 'Keep the leading point on the slide and append supporting detail to the existing speaker notes.',
        inputSchema: repairSchema,
            Mutates: true, Permission: 'edit',
    },
];

type RegionPatch = Partial<SlideRegionSpec> & Pick<SlideRegionSpec, 'RegionID'>;
type PrepareRegion = (input: ArtifactToolArgs, regionId: string) => Promise<RegionPatch | string>;

function asRegionArgs(item: ArtifactJsonValue, index: number): ArtifactToolArgs | string {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return `Invalid region at index ${index}.`;
    // Accept both the deck's PascalCase contract and upsert_slide_element argument names.
    const args: ArtifactToolArgs = {};
    for (const [name, field] of Object.entries(regionFields)) {
        const key = name === 'RegionID' ? 'regionId' : name === 'BlockSpec' ? 'mjBlock' : name[0].toLowerCase() + name.slice(1);
        const value = item[name] ?? item[key];
        if (value === undefined) continue;
        const valid = field.type === 'integer'
            ? typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
            : typeof value === field.type && value !== null && !Array.isArray(value);
        if (!valid || ('enum' in field && !field.enum.includes(String(value)))) return `Invalid ${name} for region ${index + 1}.`;
        args[key] = value;
    }
    if (!args.kind) return `Missing Kind for region ${index + 1}.`;
    if (args.kind === 'mj-block') {
        const block = args.mjBlock;
        if (!block || typeof block !== 'object' || Array.isArray(block)
            || !['EntityView', 'SavedQuery', 'DashboardPart', 'InteractiveComponent', 'Artifact'].includes(String(block.Kind))) {
            return 'An mj-block region requires a valid BlockSpec.';
        }
        if (block.FrozenSnapshot || (block.Mode && block.Mode !== 'Live')) return 'New blocks must be live.';
    } else if (args.mjBlock) {
        return 'Only mj-block regions may supply BlockSpec.';
    }
    return args;
}

function blockIds(region: SlideRegionSpec): string[] {
    const ids = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(region.MarkdownContent)
        .flatMap((segment) => segment.BlockSpec ? [segment.BlockSpec.BlockID] : []);
    const structured = region.BlockSpec?.BlockID;
    if (structured && !ids.some(id => UUIDsEqual(id, structured))) ids.push(structured);
    return ids.map((id) => id.toLowerCase());
}

/** Resolve and authorize all regions before adding a slide. Fail atomically on invalid or ambiguous input. */
export async function PrepareStructuredRegions(
    deck: SlideDeckSpec, raw: ArtifactJsonValue, prepare: PrepareRegion,
): Promise<SlideRegionSpec[] | string> {
    if (!Array.isArray(raw)) return 'regions must be an array of SlideRegionSpec objects.';
    const seenBlocks = new Set(deck.Slides.flatMap((slide) => slide.Regions.flatMap(blockIds)));
    const seenRegions = new Set<string>();
    const regions: SlideRegionSpec[] = [];
    for (const [index, item] of raw.entries()) {
        const args = asRegionArgs(item, index);
        if (typeof args === 'string') return args;
        const id = typeof args.regionId === 'string' ? args.regionId.trim() : `region-${index + 1}`;
        if (!id || seenRegions.has(id.toLowerCase())) return `Empty or duplicate RegionID "${id}".`;
        seenRegions.add(id.toLowerCase());
        const patch = await prepare(args, id);
        if (typeof patch === 'string') return patch;
        const region: SlideRegionSpec = {
            ...patch,
            Kind: patch.Kind ?? 'rich-text',
            Label: patch.Label || patch.RegionID,
            MarkdownContent: patch.MarkdownContent ?? (patch.BlockSpec
                ? DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(patch.BlockSpec) : ''),
            ImageUrl: SlideDeckEngine.Instance.SanitizeImageUrl(patch.ImageUrl),
        };
        for (const blockId of blockIds(region)) {
            if (seenBlocks.has(blockId)) return `Duplicate BlockID "${blockId}".`;
            seenBlocks.add(blockId);
        }
        regions.push(region);
    }
    return regions;
}

type DesignTool = 'analyze_deck_design' | 'split_slide' | 'move_detail_to_notes';

function failure(errorMessage: string): ArtifactToolResult {
    return { success: false, data: null, errorMessage };
}

/** Apply the L0 plan once, after checking permission for the target and all slides that would be renumbered. */
export function ExecuteSlideDesignTool(
    tool: DesignTool, content: string, input: ArtifactToolArgs,
    hash: (serialized: string) => string, checkLocks: (deck: SlideDeckSpec, proposed: readonly SlideSpec[]) => string | null,
): ArtifactToolResult {
    const deck = SlideDeckEngine.Instance.ParseDeckSpec(content);
    if (tool === 'analyze_deck_design') {
        const composition = AnalyzeDeckComposition(deck);
        return { success: true, data: { revisionHash: hash(content), composition, slides: composition.Slides } };
    }
    const slideId = typeof input.slideId === 'string' ? input.slideId.trim() : '';
    const index = deck.Slides.findIndex((slide) => UUIDsEqual(slide.SlideID, slideId));
    if (index < 0) return failure('A valid slideId is required.');
    const slide = deck.Slides[index];
    const split = tool === 'split_slide';
    const report = AnalyzeSlideDensity(slide, { AspectRatio: deck.AspectRatio });
    const plan = PlanSlideRepairs(slide, report).find((repair) =>
        (split ? repair.Kind === 'split' || repair.Kind === 'paginate-table' : repair.Kind === 'spill-to-notes')
        && (input.regionId == null || (typeof input.regionId === 'string' && UUIDsEqual(input.regionId, repair.RegionID))));
    if (!plan) return failure('No safe repair available. Check the content boundaries, region ID and locks.');
    const slides = [...deck.Slides];
    slides.splice(index, 1, ...plan.Slides);
    const lockError = checkLocks(deck, slides);
    if (lockError) return failure(lockError);
    if (new Set(slides.map((item) => item.SlideID.toLowerCase())).size !== slides.length) return failure('Duplicate slide ID.');
    const updatedContent = SlideDeckEngine.Instance.SerializeDeckSpec({
        ...deck, Slides: slides.map((item, i) => ({ ...item, SlideNumber: i + 1 })), UpdatedAt: new Date().toISOString(),
    });
    return { success: true, data: { updatedContent, revisionHash: hash(updatedContent), slideCount: slides.length } };
}
