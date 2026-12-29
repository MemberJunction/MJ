import { DecodeOfficeXml, EscapeOfficeXml } from '../office/office-zip-util.js';
import { GetOutputPageSource } from './slide-block-occurrences.js';
import type {
    SlideDeckThemeSpec, SlideLayoutKind, SlideMasterSpec, SlideRegionSpec, SlideSpec, SlideTransitionKind
} from './slide-deck-engine.js';

export interface CustomPptxRegion extends Pick<SlideRegionSpec, 'RegionID' | 'Label' | 'Kind' | 'Visual' | 'ImageAlt' | 'CalloutTone'> {
    ShapeIds: number[];
    GeneratedLabelShapeId?: number;
    ImageRelId?: string;
}

export interface CustomPptxMetaSlide {
    // Region array order is the semantic slot order, independent of PowerPoint z-order.
    Regions?: CustomPptxRegion[];
    EmptyTitle?: boolean;
    SlideID: string;
    PartPath: string;
    SourceSlideID: string;
    /** Zero-based page within the authored slide. */
    ContinuationIndex: number;
    ContinuationCount: number;
    Layout: SlideLayoutKind;
    Visual?: SlideSpec['Visual'];
    Transition?: SlideTransitionKind;
    Hidden?: boolean;
}

export interface CustomPptxMeta {
    DeckID?: string;
    Subtitle?: string;
    Master?: SlideMasterSpec;
    Theme?: Partial<SlideDeckThemeSpec>;
    Slides?: CustomPptxMetaSlide[];
}

const metaProperty = /(<property\b[^>]*\bname=["']MJSlideDeckMeta["'][^>]*>\s*<vt:lpwstr>)([\s\S]*?)(<\/vt:lpwstr>)/i;

/** Read optional layout hints. Invalid, absent, and external metadata must not impede native import. */
export function ReadPptxMetadata(xml: string): CustomPptxMeta {
    const value = metaProperty.exec(xml)?.[2];
    if (!value) return {};
    try {
        const parsed = JSON.parse(DecodeOfficeXml(value)) as CustomPptxMeta;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        if (!Array.isArray(parsed.Slides)) delete parsed.Slides;
        return parsed;
    } catch {
        return {};
    }
}

/** Preserve other Office custom properties verbatim. */
export function ReplacePptxMetadata(xml: string, metadata: CustomPptxMeta): string {
    return xml.replace(metaProperty, (_, start: string, _old: string, end: string) =>
        start + EscapeOfficeXml(JSON.stringify(metadata)) + end);
}

/** Bind output page identities to the exact package parts allocated by the writer. */
export function PptxPageIdentities(pages: readonly SlideSpec[]) {
    const counts = new Map<SlideSpec, number>();
    const indices = new Map<SlideSpec, number>();
    const sources = pages.map(GetOutputPageSource);
    for (const source of sources) counts.set(source, (counts.get(source) ?? 0) + 1);
    return sources.map((source, index) => {
        const page = indices.get(source) ?? 0;
        indices.set(source, page + 1);
        return {
            PartPath: `ppt/slides/slide${index + 1}.xml`,
            SourceSlideID: source.SlideID,
            ContinuationIndex: page,
            ContinuationCount: counts.get(source)!
        };
    });
}
