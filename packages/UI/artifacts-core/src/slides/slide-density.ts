import { GenerateSlideUuid } from '../common/slide-id.js';
import { UuidsEqual } from '../common/uuid.js';
import type { SlideDeckSpec, SlideLayoutKind, SlideRegionSpec, SlideSpec } from './slide-deck-engine.js';
import { ComputeSlideGeometry, type SlideGeometry, type SlideRect } from './slide-geometry.js';
import { ExtractSlideMarkdownParagraphsForPptx, GetSlideMarkdownBreaks, ParseSlideMarkdown, type SlideMarkdownNode } from './slide-markdown.js';

type Aspect = SlideDeckSpec['AspectRatio'];
export type SlideDensityStatus = 'optimal' | 'tight' | 'overflow-risk';
export type SlideRepairKind = 'split' | 'spill-to-notes' | 'change-layout' | 'shorten-headline' | 'paginate-table';

export interface SlideDensityIssue {
    SlideID: string;
    RegionID?: string;
    Rule: string;
    Actual: number;
    Budget: number;
    Message: string;
    Repairs: readonly SlideRepairKind[];
}

export interface SlideDensityReport {
    SlideID: string;
    AspectRatio: Aspect;
    Status: SlideDensityStatus;
    Score: number;
    Issues: SlideDensityIssue[];
}

export interface DeckCompositionReport {
    Slides: SlideDensityReport[];
    Warnings: string[];
    DensityIssues: SlideDensityIssue[];
    RepeatedLayoutRuns: string[];
    MissingEvidenceSlides: string[];
    DuplicateHeadlines: string[];
    MissingAttributions: string[];
    InvalidRegionAssignments: string[];
}

export interface SlideDensityContext {
    AspectRatio: Aspect;
    Geometry?: SlideGeometry;
    Markdown?: readonly (readonly SlideMarkdownNode[])[];
}

export interface SlideRepairPlan {
    Kind: SlideRepairKind;
    PreviewSummary: string;
    MovedTextPreview: string;
    RegionID?: string;
    /** Replacement in deck order. The first slide retains the original slide identity. */
    Slides: SlideSpec[];
}

type RepairCandidate = Omit<SlideRepairPlan, 'PreviewSummary' | 'MovedTextPreview'>;

export interface SlideDensityBudget {
    TitleChars: number;
    SubtitleChars: number;
    BodyWords: number;
    Bullets: number;
    Regions: number;
    TableRows: number;
    TableColumns: number;
    SupportingWords?: number;
}

// Widescreen editorial targets, never truncation limits. Body budgets apply per region.
const budgets = {
    Title: [58, 18, 0, 1],
    SectionHeader: [50, 22, 0, 1],
    TitleAndBody: [72, 65, 5, 1],
    TwoColumn: [68, 40, 3, 2],
    Comparison: [64, 32, 3, 2],
    KpiStrip: [64, 12, 0, 4],
    BigNumber: [64, 38, 3, 2],
    LiveDataSlide: [68, 30, 3, 2],
    ChartAndText: [68, 32, 3, 2],
    Timeline: [60, 17, 2, 4],
    BentoGrid: [64, 25, 2, 4],
    Quadrant: [60, 18, 2, 4],
    MetricComparison: [64, 12, 2, 3],
    Quote: [48, 38, 0, 1],
    FullBleedImage: [55, 16, 0, 1],
    Blank: [72, 70, 5, 1]
} satisfies Record<SlideLayoutKind, [titleChars: number, bodyWords: number, bullets: number, regions: number]>;

/** Return independent authoring targets for synthesis, analysis and layout repair. */
export function GetSlideDensityBudget(layout: SlideLayoutKind, aspectRatio: Aspect = '16:9'): SlideDensityBudget {
    const [title, words, bullets, regions] = budgets[layout];
    const scale = (count: number) => Math.floor(count * (aspectRatio === '4:3' ? 0.75 : 1));
    const table = layout === 'TitleAndBody' || layout === 'Blank';
    return {
        TitleChars: scale(title), SubtitleChars: scale(90), BodyWords: scale(words),
        Bullets: bullets, Regions: regions, TableRows: table ? 8 : 6, TableColumns: scale(table ? 7 : 5),
        SupportingWords: layout === 'BentoGrid' ? scale(14) : layout === 'MetricComparison' ? scale(24) : undefined
    };
}

// Leave 15% headroom for font substitution and uneven line breaks before measurement.
const tightPressure = 0.85;

/** Classify by the most constrained dimension, never an average masking overflow. */
export function ClassifyDensity(ratios: readonly number[]): SlideDensityStatus {
    const pressure = ratios.reduce((worst, ratio) => Math.max(worst, ratio), 0);
    return pressure > 1 ? 'overflow-risk' : pressure > tightPressure ? 'tight' : 'optimal';
}

// Keep the headless entry point usable in embedded runtimes without Intl.Segmenter.
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'word' }) : null;
const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;

function lengthOf(text = ''): number {
    let count = 0;
    for (const _ of graphemes?.segment(text) ?? text) count++;
    return count;
}

function* wordSegments(prose: string): Iterable<string> {
    if (words) {
        for (const item of words.segment(prose)) if (item.isWordLike) yield item.segment;
    } else {
        for (const item of prose.matchAll(/[\p{L}\p{N}]+/gu)) yield item[0];
    }
}

type Check = (rule: string, actual: number, limit: number, repairs: SlideRepairKind[], region?: SlideRegionSpec) => void;

function analyzeContent(
    nodes: readonly SlideMarkdownNode[], bounds: SlideRect, budget: SlideDensityBudget,
    region: SlideRegionSpec, check: Check
): void {
    const paragraphs = ExtractSlideMarkdownParagraphsForPptx(nodes);
    const repairs: SlideRepairKind[] = ['split', 'spill-to-notes', 'change-layout'];
    const narrative = paragraphs.filter(p => !p.TableRow);
    const lines = narrative.flatMap(p => p.Runs.map(run => run.Text).join('').split('\n'));
    const prose = lines.join(' ');
    let wordCount = 0;
    let longest = 0;
    for (const word of wordSegments(prose)) {
        wordCount++;
        longest = Math.max(longest, lengthOf(word));
    }
    check('body words', wordCount, budget.BodyWords, repairs, region);
    check('bullets', narrative.filter(p => p.Bullet).length, budget.Bullets, repairs, region);
    // Body type uses a half-em average advance at 20px with 1.35 line height.
    const capacity = Math.max(1, Math.floor(bounds.Width / 10));
    check('unbreakable word length', longest, capacity, ['change-layout'], region);
    const wrapped = lines.reduce((total, line) => total + Math.max(1, Math.ceil(lengthOf(line) / capacity)), 0);
    const tableRows = paragraphs.filter(p => p.TableRow);
    const columns = tableRows.reduce((max, row) => Math.max(max, row.TableRow?.length ?? 0), 0);
    const dataRows = tableRows.filter(p => !p.Header).length;
    check('table rows', dataRows, budget.TableRows, ['paginate-table'], region);
    check('table columns', columns, budget.TableColumns, ['change-layout'], region);
    check('estimated height (px)', wrapped * 27 + tableRows.length * 40, Math.floor(bounds.Height),
        tableRows.length ? ['paginate-table', 'change-layout'] : repairs, region);
}

function analyzeRegions(slide: SlideSpec, context: SlideDensityContext, budget: SlideDensityBudget, check: Check): void {
    const geometry = context.Geometry ?? ComputeSlideGeometry(slide, context.AspectRatio);
    slide.Regions.forEach((region, index) => {
        const nodes = context.Markdown?.[index] ?? ParseSlideMarkdown(region.MarkdownContent);
        const supporting = slide.Layout === 'BentoGrid' ? index > 0 : index > 1;
        const bodyWords = supporting && budget.SupportingWords ? budget.SupportingWords : budget.BodyWords;
        analyzeContent(nodes, geometry.Regions[index].ContentBounds, { ...budget, BodyWords: bodyWords }, region, check);
        if (region.Kind === 'big-number') {
            check('metric length', lengthOf(region.BigNumberValue), 10, ['change-layout'], region);
            check('metric label length', lengthOf(region.BigNumberLabel), 28, ['change-layout'], region);
        }
        if (slide.Layout === 'Timeline') check('milestone label length', lengthOf(region.Label), 24, ['change-layout'], region);
        if (region.Kind === 'quote') check('attribution length', lengthOf(region.QuoteAttribution), 65, ['change-layout'], region);
    });
}

/** Estimate editorial pressure in logical coordinates before the DOM fitter is available. */
export function AnalyzeSlideDensity(slide: SlideSpec, context: SlideDensityContext = { AspectRatio: '16:9' }): SlideDensityReport {
    const budget = GetSlideDensityBudget(slide.Layout, context.AspectRatio);
    const issues: SlideDensityIssue[] = [];
    const protectedContent = slide.Locked || slide.Regions.some(region => region.Locked);
    let score = 0;
    const check: Check = (rule, actual, limit, repairs, region) => {
        const ratio = limit > 0 ? actual / limit : actual > 0 ? 1 + actual : 0;
        score = Math.max(score, ratio);
        if (ratio <= tightPressure) return;
        const available = protectedContent ? [] : repairs;
        const advice = available.length ? available.join(', ') : 'unlock to repair';
        issues.push({
            SlideID: slide.SlideID, RegionID: region?.RegionID, Rule: rule, Actual: actual, Budget: limit,
            Message: `Slide ${slide.SlideNumber} ${slide.Layout} ${rule} ${actual} of ${limit} — ${advice}.`,
            Repairs: available
        });
    };
    check('title length', lengthOf(slide.Title), budget.TitleChars, ['shorten-headline']);
    check('subtitle length', lengthOf(slide.Subtitle), budget.SubtitleChars, ['spill-to-notes']);
    // Using every intended slot is normal, only additional slots create pressure.
    if (slide.Regions.length > budget.Regions) check('regions', slide.Regions.length, budget.Regions, ['change-layout', 'split']);
    analyzeRegions(slide, context, budget, check);
    return { SlideID: slide.SlideID, AspectRatio: context.AspectRatio, Status: ClassifyDensity([score]), Score: score, Issues: issues };
}

function inspectEvidence(slide: SlideSpec, report: DeckCompositionReport): void {
    const metrics = slide.Regions.filter(region => region.Kind === 'big-number');
    const required: Partial<Record<SlideLayoutKind, number>> = { BigNumber: 1, MetricComparison: 2, KpiStrip: 3 };
    const expected = required[slide.Layout];
    const visual = slide.Layout === 'LiveDataSlide' || slide.Layout === 'ChartAndText';
    const hasVisual = slide.Regions.some(region => ['table', 'mj-block', 'image'].includes(region.Kind));
    if ((visual && !hasVisual) || metrics.some(metric => !metric.BigNumberValue?.trim())) {
        report.MissingEvidenceSlides.push(slide.SlideID);
        report.Warnings.push(`Slide ${slide.SlideNumber} needs source-backed data or a narrative layout.`);
    }
    if ((expected && metrics.length < expected) || (slide.Layout === 'Timeline' && slide.Regions.length < 3)) {
        report.InvalidRegionAssignments.push(slide.SlideID);
        report.Warnings.push(`Check the number and types of regions for ${slide.Layout} on slide ${slide.SlideNumber}.`);
    }
    if (slide.Regions.some(region => region.Kind === 'quote' && !region.QuoteAttribution?.trim())) {
        report.MissingAttributions.push(slide.SlideID);
        report.Warnings.push(`Add an attribution to the quotation on slide ${slide.SlideNumber}.`);
    }
}

/** Pacing follows the visible sequence while density is available for every authored slide. */
export function AnalyzeDeckComposition(deck: SlideDeckSpec): DeckCompositionReport {
    const slides = deck.Slides.map(slide => AnalyzeSlideDensity(slide, { AspectRatio: deck.AspectRatio }));
    const issues = slides.flatMap(slide => slide.Issues);
    const report: DeckCompositionReport = {
        Slides: slides, DensityIssues: issues, Warnings: issues.map(issue => issue.Message),
        RepeatedLayoutRuns: [], MissingEvidenceSlides: [], DuplicateHeadlines: [], MissingAttributions: [], InvalidRegionAssignments: []
    };
    let textRun = 0;
    const headlines = new Set<string>();
    for (const slide of deck.Slides) {
        if (slide.Hidden) continue;
        inspectEvidence(slide, report);
        const body = slide.Layout === 'TitleAndBody' || slide.Layout === 'TwoColumn';
        textRun = body && slide.Regions.every(r => r.Kind === 'rich-text' || r.Kind === 'callout') ? textRun + 1 : 0;
        if (textRun === 3) {
            report.RepeatedLayoutRuns.push(slide.SlideID);
            report.Warnings.push(`Three consecutive text slides through slide ${slide.SlideNumber}. Vary the pacing with a supported visual or a section break.`);
        }
        const title = slide.Title.trim().toLowerCase();
        if (title && headlines.has(title)) {
            report.DuplicateHeadlines.push(slide.SlideID);
            report.Warnings.push(`Give slide ${slide.SlideNumber} a distinct headline.`);
        }
        headlines.add(title);
    }
    return report;
}

function replaceContent(slide: SlideSpec, target: SlideRegionSpec, markdown: string): SlideSpec {
    return { ...slide, Regions: slide.Regions.map(r => r === target ? { ...r, MarkdownContent: markdown } : r) };
}

function continuation(slide: SlideSpec, regions: SlideRegionSpec[], offset: number): SlideSpec {
    return {
        ...slide, SlideID: `slide-${GenerateSlideUuid()}`, SlideNumber: slide.SlideNumber + offset,
        Layout: 'TitleAndBody', Title: `${slide.Title} (continued ${offset + 1})`, Regions: regions, SpeakerNotes: ''
    };
}

function tablePlan(slide: SlideSpec, region: SlideRegionSpec, rows: number): RepairCandidate | undefined {
    const source = region.MarkdownContent;
    const [table, next] = ParseSlideMarkdown(source);
    if (next || table?.Type !== 'table' || table.Rows.length <= rows) return;
    // Repeat the exact source header and alignment row, retaining all cell formatting.
    const lines = source.match(/[^\n]*(?:\n|$)/g) ?? [];
    const header = lines.findIndex(line => line.trim().length > 0);
    const first = header + 2;
    if (lines.slice(first + table.Rows.length).join('').trim() || !lines[header]?.includes('|')) return;
    const prefix = lines.slice(0, first).join('');
    const pages = [replaceContent(slide, region, lines.slice(0, first + rows).join(''))];
    for (let index = first + rows; index < first + table.Rows.length; index += rows) {
        const last = index + rows >= first + table.Rows.length;
        const content = prefix + lines.slice(index, last ? undefined : index + rows).join('');
        pages.push(continuation(slide, [{ ...region, MarkdownContent: content }], pages.length));
    }
    return { Kind: 'paginate-table', RegionID: region.RegionID, Slides: pages };
}

function narrativePlans(slide: SlideSpec, region: SlideRegionSpec): RepairCandidate[] {
    const source = region.MarkdownContent;
    if (region.Kind !== 'rich-text' && region.Kind !== 'callout') return [];
    const breaks = GetSlideMarkdownBreaks(source);
    // Only use sentence boundaries in plain prose, never inside links or inline emphasis.
    if (!breaks.length && !/[\n*_~`<>[\]|]/.test(source)) {
        for (const segment of sentences?.segment(source) ?? []) if (segment.index) breaks.push(segment.index);
    }
    if (!breaks.length) return [];
    const distance = (offset: number) => Math.abs(source.length / 2 - offset);
    const midpoint = breaks.reduce((best, offset) => distance(offset) < distance(best) ? offset : best);
    const head = source.slice(0, midpoint);
    const tail = source.slice(midpoint);
    if (!head.trim() || !tail.trim()) return [];
    const first = replaceContent(slide, region, head);
    const second = continuation(slide, [{ ...region, MarkdownContent: tail }], 1);
    const notes = [slide.SpeakerNotes, tail].filter(Boolean).join('\n\n');
    return [
        { Kind: 'split', RegionID: region.RegionID, Slides: [first, second] },
        { Kind: 'spill-to-notes', RegionID: region.RegionID, Slides: [{ ...first, SpeakerNotes: notes }] }
    ];
}

function structuralPlans(slide: SlideSpec, budget: SlideDensityBudget): RepairCandidate[] {
    const regions = slide.Regions;
    if (regions.some(r => r.BlockSpec || r.MarkdownContent.includes(':::mj-block'))) return [];
    const plans: RepairCandidate[] = [];
    if (regions.length > budget.Regions) {
        const pages = [{ ...slide, Regions: regions.slice(0, budget.Regions) }];
        for (const region of regions.slice(budget.Regions)) pages.push(continuation(slide, [region], pages.length));
        plans.push({ Kind: 'split', Slides: pages });
    }
    const text = regions.every(r => r.Kind === 'rich-text' || r.Kind === 'callout');
    const target = text && regions.length === 2 ? 'TwoColumn' : text && regions.length === 1 ? 'TitleAndBody' : undefined;
    if (target && target !== slide.Layout && slide.Layout !== 'Title' && slide.Layout !== 'SectionHeader') {
        plans.push({ Kind: 'change-layout', Slides: [{ ...slide, Layout: target }] });
    }
    return plans;
}

function previewCandidate(slide: SlideSpec, candidate: RepairCandidate, report: SlideDensityReport): SlideRepairPlan | undefined {
    const relevant = report.Issues.filter(issue => issue.Actual > issue.Budget && issue.Repairs.includes(candidate.Kind) &&
        (candidate.Kind === 'change-layout' || issue.RegionID === candidate.RegionID));
    if (!relevant.length) return;

    // A continuation may still need work, but the worst page must have lower pressure
    // on the same field. A larger layout budget counts only if the ratio improves.
    const remaining = candidate.Slides.flatMap(page => AnalyzeSlideDensity(page, { AspectRatio: report.AspectRatio }).Issues);
    const improved = relevant.find(issue => remaining.every(next =>
        next.Rule !== issue.Rule || next.RegionID !== issue.RegionID ||
        next.Actual / Math.max(1, next.Budget) < issue.Actual / Math.max(1, issue.Budget)));
    if (!improved) return;
    const first = candidate.Slides[0];
    const notes = candidate.Kind === 'spill-to-notes';
    const moved = notes ? first.SpeakerNotes.slice(slide.SpeakerNotes.length).trim() :
        candidate.Slides.slice(1).flatMap(item => item.Regions.map(region => region.MarkdownContent)).join('\n');
    const action = notes ? 'Move supporting detail to speaker notes' :
        candidate.Kind === 'change-layout' ? `Switch to ${first.Layout}` : `Distribute across ${candidate.Slides.length} slides`;
    return {
        ...candidate, RegionID: improved.RegionID,
        PreviewSummary: `${action} to reduce ${improved.Rule} (${improved.Actual} of ${improved.Budget})` +
            (improved.RegionID ? ` in ${improved.RegionID}.` : '.'),
        MovedTextPreview: moved
    };
}

/** Preview lossless alternatives. Never relocate governed data or edit a protected region. */
export function PlanSlideRepairs(slide: SlideSpec, report: SlideDensityReport): SlideRepairPlan[] {
    if (!UuidsEqual(slide.SlideID, report.SlideID) || slide.Locked || slide.Regions.some(r => r.Locked)) return [];
    const current = AnalyzeSlideDensity(slide, { AspectRatio: report.AspectRatio });
    const issues = report.Issues.filter(issue => current.Issues.some(other =>
        issue.RegionID === other.RegionID && issue.Rule === other.Rule && issue.Actual === other.Actual && issue.Budget === other.Budget));
    if (!issues.length) return [];
    const budget = GetSlideDensityBudget(slide.Layout, report.AspectRatio);
    const plans = structuralPlans(slide, budget);
    const targets = new Set(issues.filter(issue => issue.Actual > issue.Budget).map(issue => issue.RegionID));
    for (const region of slide.Regions) {
        if (!targets.has(region.RegionID) || region.BlockSpec || region.Kind === 'mj-block' || region.MarkdownContent.includes(':::mj-block')) continue;
        const table = tablePlan(slide, region, budget.TableRows);
        if (table) plans.push(table);
        else plans.push(...narrativePlans(slide, region));
    }
    return plans.map(plan => previewCandidate(slide, plan, { ...report, Issues: issues })).filter(plan => plan !== undefined);
}
