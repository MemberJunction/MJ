/**
 * @fileoverview Deterministic brief → page-spec composition for `Pages: Create Page From Brief`.
 * A brief is either free text (first line = headline, rest = Markdown body) or a structured
 * object; either way the output only uses core blocks and passes `ValidatePageSpec`.
 * @module @memberjunction/server/pages
 */
import {
    CURRENT_PAGE_SPEC_SCHEMA_VERSION,
    IsPageJsonObject,
    ReadJsonObjectArray,
    ReadJsonString,
    type IPageBlock,
    type IPageSpec,
    type PageJsonObject,
    type PageJsonValue,
} from '@memberjunction/public-pages-core';

/** Builds a page spec from a text or structured brief. */
export function BuildPageSpecFromBrief(brief: PageJsonValue, layout?: string | null): IPageSpec {
    const blocks = typeof brief === 'string' ? blocksFromTextBrief(brief) : IsPageJsonObject(brief) ? blocksFromStructuredBrief(brief) : [];
    const spec: IPageSpec = { SchemaVersion: CURRENT_PAGE_SPEC_SCHEMA_VERSION, Blocks: blocks };
    if (layout) spec.Layout = layout;
    return spec;
}

function blocksFromTextBrief(text: string): IPageBlock[] {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const headline = (lines.shift() ?? '').replace(/^#+\s*/, '').trim() || 'Untitled page';
    const body = lines.join('\n').trim();
    const blocks: IPageBlock[] = [{ ID: 'hero', Type: 'hero', Props: { Headline: headline.slice(0, 200) } }];
    if (body) blocks.push({ ID: 'body', Type: 'rich-text', Props: { Markdown: body } });
    return blocks;
}

function blocksFromStructuredBrief(brief: PageJsonObject): IPageBlock[] {
    const blocks: IPageBlock[] = [heroFromBrief(brief)];
    const stats = ReadJsonObjectArray(brief, 'Stats');
    if (stats.length > 0) blocks.push({ ID: 'stats', Type: 'stats', Props: { Items: stats } });
    ReadJsonObjectArray(brief, 'Sections').forEach((section, index) => {
        blocks.push({ ID: `section-${index + 1}`, Type: 'rich-text', Props: pickStrings(section, { Heading: 'Heading', Markdown: 'Body' }) });
    });
    const faq = ReadJsonObjectArray(brief, 'FAQ');
    if (faq.length > 0) blocks.push({ ID: 'faq', Type: 'faq', Props: { Items: faq } });
    const form = brief['Form'];
    if (IsPageJsonObject(form) && ReadJsonString(form, 'FormKey')) {
        blocks.push({ ID: 'form', Type: 'form-embed', Props: pickStrings(form, { FormKey: 'FormKey', Headline: 'Headline', Src: 'Src' }) });
    }
    const cta = brief['CTA'];
    if (IsPageJsonObject(cta) && ReadJsonString(cta, 'ButtonLabel') && ReadJsonString(cta, 'ButtonHref')) {
        blocks.push({ ID: 'cta', Type: 'cta', Props: pickStrings(cta, { Headline: 'Headline', Body: 'Body', ButtonLabel: 'ButtonLabel', ButtonHref: 'ButtonHref' }) });
    }
    return blocks;
}

function heroFromBrief(brief: PageJsonObject): IPageBlock {
    const props = pickStrings(brief, { Eyebrow: 'Eyebrow', Headline: 'Headline', Subheadline: 'Subheadline', CtaLabel: 'CtaLabel', CtaHref: 'CtaHref', ImageURL: 'ImageURL', ImageAlt: 'ImageAlt' });
    if (!props['Headline']) props['Headline'] = ReadJsonString(brief, 'Title') ?? 'Untitled page';
    return { ID: 'hero', Type: 'hero', Props: props };
}

/** Copies string props, renaming source keys to block prop names. */
function pickStrings(source: PageJsonObject, mapping: Record<string, string>): PageJsonObject {
    const out: PageJsonObject = {};
    for (const [target, from] of Object.entries(mapping)) {
        const value = ReadJsonString(source, from);
        if (value) out[target] = value;
    }
    return out;
}
