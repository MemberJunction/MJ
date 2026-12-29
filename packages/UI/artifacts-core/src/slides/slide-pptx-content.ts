import type { SlideRegionSpec, SlideSpec } from './slide-deck-engine.js';
import { ExtractSlideMarkdownParagraphsForPptx, ParseSlideRegionMarkdown, type SlideMarkdownNode } from './slide-markdown.js';

/** Use identical semantic boundaries for the native writer and surgical text patches. */
export function GroupPptxRegionContent(region: SlideRegionSpec): SlideMarkdownNode[][] {
    const groups: SlideMarkdownNode[][] = [];
    for (const node of ParseSlideRegionMarkdown(region)) {
        const last = groups.at(-1);
        if (node.Type === 'mj-block' || node.Type === 'table' || !last ||
            last[0].Type === 'mj-block' || last[0].Type === 'table') groups.push([node]);
        else last.push(node);
    }
    return groups;
}

export function PptxProseParagraphs(slide: SlideSpec, region: SlideRegionSpec, nodes: SlideMarkdownNode[], first: boolean, last: boolean) {
    const paragraphs = ExtractSlideMarkdownParagraphsForPptx(nodes);
    const label = region.Visual?.Role || region.Label;
    const displayLabel = first && ['Timeline', 'Quadrant', 'Comparison', 'BentoGrid', 'TwoColumn'].includes(slide.Layout) &&
        label && !/^(?:Primary Content|Left Column|Right Column|Region \d+)$/i.test(label) && !paragraphs[0]?.Heading;
    const generatedLabel = !!displayLabel && region.Kind !== 'image' && region.Kind !== 'big-number' && !paragraphs[0]?.TableRow;
    if (generatedLabel) {
        paragraphs.unshift({ Heading: 3, Level: 0, Runs: [{ Text: label }] });
    }
    if (region.Kind === 'quote' && last && region.QuoteAttribution) {
        paragraphs.push({ Level: 0, Attribution: true, Runs: [{ Text: `— ${region.QuoteAttribution}` }] });
    }
    return { paragraphs, generatedLabel };
}

export function PptxProseShapeName(region: SlideRegionSpec, part: number, count: number): string {
    return count === 1 ? `mj:region:${region.RegionID}` : `mj:part:${part}:${region.RegionID}`;
}
