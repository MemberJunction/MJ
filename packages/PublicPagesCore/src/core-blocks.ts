/**
 * @fileoverview The 13 core MJ Pages blocks and {@link CreateDefaultBlockRegistry}.
 *
 * Every renderer receives props that already passed {@link BlockRegistry.SanitizeProps}; each one
 * still escapes every interpolated value (defense in depth) and only uses inline styles for constrained slide geometry. Visual styling comes from the
 * `mjp-*` classes in {@link PAGE_BASE_CSS}, which read the compiled `--mj-page-*` tokens.
 * @module @memberjunction/public-pages-core
 */
import { ARTIFACT_EMBED_BLOCK } from './artifact-embed.js';
import { BlockRegistry, type BlockPropSchema, type BlockRenderContext, type IBlockDefinition } from './block-registry.js';
import { EscapeAttribute, EscapeHtml } from './escape.js';
import { IsPageJsonObject, ReadJsonBoolean, ReadJsonNumber, ReadJsonObjectArray, ReadJsonString } from './json.js';
import { RenderMarkdownToHtml } from './markdown.js';
import type { PageJsonObject } from './types.js';

const text = (label: string, required = false, maxLength?: number): BlockPropSchema => ({ Kind: 'text', Label: label, Required: required, MaxLength: maxLength });
const url = (label: string, required = false): BlockPropSchema => ({ Kind: 'url', Label: label, Required: required });
const imageUrl = (label: string): BlockPropSchema => ({ Kind: 'image-url', Label: label });
const choice = (label: string, values: readonly string[], fallback: string): BlockPropSchema => ({ Kind: 'enum', Label: label, EnumValues: values, Default: fallback });
const LINK_ITEM: Readonly<Record<string, BlockPropSchema>> = { Label: text('Label', true, 120), Href: url('Link', true), External: { Kind: 'boolean', Label: 'Opens a new tab' } };

/** Escaped string prop (empty string when absent). */
function prop(props: PageJsonObject, name: string): string {
    return EscapeHtml(ReadJsonString(props, name) ?? '');
}

/** Renders an anchor button when both label and href are present (`data-mj-cta` feeds the beacon). */
function ctaButton(props: PageJsonObject, labelProp: string, hrefProp: string, style: 'primary' | 'secondary'): string {
    const label = ReadJsonString(props, labelProp);
    const href = ReadJsonString(props, hrefProp);
    if (!label || !href) {
        return '';
    }
    return `<a class="mjp-button mjp-button-${style}" href="${EscapeAttribute(href)}" data-mj-cta="${EscapeAttribute(label)}">${EscapeHtml(label)}</a>`;
}

function image(props: PageJsonObject, srcProp: string, altProp: string, className: string): string {
    const src = ReadJsonString(props, srcProp);
    if (!src) {
        return '';
    }
    return `<img class="${className}" src="${EscapeAttribute(src)}" alt="${EscapeAttribute(ReadJsonString(props, altProp) ?? '')}" loading="lazy" decoding="async">`;
}

function linkList(items: PageJsonObject[], className: string): string {
    const links = items
        .filter((item) => ReadJsonString(item, 'Label') && ReadJsonString(item, 'Href'))
        .map((item) => {
            const external = ReadJsonBoolean(item, 'External') === true;
            const target = external ? ' target="_blank" rel="noopener noreferrer"' : '';
            return `<li><a href="${EscapeAttribute(ReadJsonString(item, 'Href') ?? '')}"${target}>${EscapeHtml(ReadJsonString(item, 'Label') ?? '')}</a></li>`;
        });
    return links.length > 0 ? `<ul class="${className}">${links.join('')}</ul>` : '';
}

function section(ctx: BlockRenderContext, type: string, extraClasses: string, inner: string): string {
    const variant = ctx.Block.Variant && /^[a-z][a-z0-9-]{0,31}$/.test(ctx.Block.Variant) ? ` mjp-variant-${ctx.Block.Variant}` : '';
    const classes = `mjp-block mjp-${type}${extraClasses ? ` ${extraClasses}` : ''}${variant}`;
    return `<section class="${EscapeAttribute(classes)}" id="mjp-block-${EscapeAttribute(ctx.Block.ID)}" data-block-type="${EscapeAttribute(type)}">${inner}${ctx.RenderChildren()}</section>`;
}

const HERO: IBlockDefinition = {
    Type: 'hero',
    DisplayName: 'Hero',
    Description: 'Headline banner with optional eyebrow, sub-headline, image, and up to two calls to action.',
    Category: 'layout',
    Aliases: ['HeroBanner', 'Hero Banner', 'Banner'],
    AcceptsChildren: true,
    Props: {
        Eyebrow: text('Eyebrow', false, 120),
        Headline: { ...text('Headline', true, 200), Default: 'Your headline here' },
        Subheadline: text('Sub-headline', false, 600),
        CtaLabel: text('Primary button label', false, 80),
        CtaHref: url('Primary button link'),
        SecondaryCtaLabel: text('Secondary button label', false, 80),
        SecondaryCtaHref: url('Secondary button link'),
        ImageURL: imageUrl('Image'),
        ImageAlt: text('Image alt text', false, 300),
        Align: choice('Alignment', ['left', 'center'], 'left'),
    },
    Render: (ctx) => {
        const p = ctx.Props;
        const align = ReadJsonString(p, 'Align') === 'center' ? ' mjp-align-center' : '';
        const eyebrow = ReadJsonString(p, 'Eyebrow') ? `<p class="mjp-eyebrow">${prop(p, 'Eyebrow')}</p>` : '';
        const sub = ReadJsonString(p, 'Subheadline') ? `<p class="mjp-lead">${prop(p, 'Subheadline')}</p>` : '';
        const actions = ctaButton(p, 'CtaLabel', 'CtaHref', 'primary') + ctaButton(p, 'SecondaryCtaLabel', 'SecondaryCtaHref', 'secondary');
        const body = `<div class="mjp-hero-copy${align}">${eyebrow}<h1 class="mjp-hero-title">${prop(p, 'Headline')}</h1>${sub}${actions ? `<div class="mjp-actions">${actions}</div>` : ''}</div>`;
        return section(ctx, 'hero', '', `<div class="mjp-container mjp-hero-grid">${body}${image(p, 'ImageURL', 'ImageAlt', 'mjp-hero-image')}</div>`);
    },
};

const SPLIT_FEATURE: IBlockDefinition = {
    Type: 'split-feature',
    DisplayName: 'Split Feature',
    Description: 'Two-column feature: copy and bullets beside an image.',
    Category: 'content',
    Aliases: ['SplitFeature', 'Feature', 'FeatureSplit', 'MediaText'],
    Props: {
        Headline: { ...text('Headline', true, 200), Default: 'Feature headline' },
        Body: text('Body', false, 2000),
        Bullets: { Kind: 'string-list', Label: 'Bullet points', MaxItems: 12 },
        ImageURL: imageUrl('Image'),
        ImageAlt: text('Image alt text', false, 300),
        ImagePosition: choice('Image position', ['left', 'right'], 'right'),
        CtaLabel: text('Button label', false, 80),
        CtaHref: url('Button link'),
    },
    Render: (ctx) => {
        const p = ctx.Props;
        const reverse = ReadJsonString(p, 'ImagePosition') === 'left' ? ' mjp-reverse' : '';
        const bullets = Array.isArray(p['Bullets'])
            ? p['Bullets'].filter((b): b is string => typeof b === 'string').map((b) => `<li>${EscapeHtml(b)}</li>`).join('')
            : '';
        const copy = `<div class="mjp-split-copy"><h2>${prop(p, 'Headline')}</h2>${ReadJsonString(p, 'Body') ? `<p>${prop(p, 'Body')}</p>` : ''}${bullets ? `<ul class="mjp-bullets">${bullets}</ul>` : ''}${ctaButton(p, 'CtaLabel', 'CtaHref', 'primary')}</div>`;
        return section(ctx, 'split-feature', '', `<div class="mjp-container mjp-split${reverse}">${copy}${image(p, 'ImageURL', 'ImageAlt', 'mjp-split-image')}</div>`);
    },
};

const STATS: IBlockDefinition = {
    Type: 'stats',
    DisplayName: 'Stats',
    Description: 'A row of headline numbers with labels.',
    Category: 'content',
    Aliases: ['StatsBar', 'Statistics', 'Metrics', 'StatBlock'],
    Props: {
        Headline: text('Headline', false, 200),
        Items: {
            Kind: 'object-list',
            Label: 'Stats',
            Required: true,
            MaxItems: 8,
            Items: { Value: text('Value', true, 40), Label: text('Label', true, 120), Description: text('Description', false, 300) },
            Default: [{ Value: '98%', Label: 'Member satisfaction' }],
        },
    },
    Render: (ctx) => {
        const items = ReadJsonObjectArray(ctx.Props, 'Items')
            .map((item) => `<div class="mjp-stat"><dt class="mjp-stat-label">${prop(item, 'Label')}</dt><dd class="mjp-stat-value">${prop(item, 'Value')}</dd>${ReadJsonString(item, 'Description') ? `<dd class="mjp-stat-description">${prop(item, 'Description')}</dd>` : ''}</div>`)
            .join('');
        const headline = ReadJsonString(ctx.Props, 'Headline') ? `<h2>${prop(ctx.Props, 'Headline')}</h2>` : '';
        return section(ctx, 'stats', '', `<div class="mjp-container">${headline}<dl class="mjp-stat-grid">${items}</dl></div>`);
    },
};

const RICH_TEXT: IBlockDefinition = {
    Type: 'rich-text',
    DisplayName: 'Rich Text',
    Description: 'Formatted copy from sanitized HTML or Markdown.',
    Category: 'content',
    Aliases: ['RichText', 'Text', 'Content', 'Markdown', 'Html'],
    Props: {
        Heading: text('Heading', false, 200),
        Html: { Kind: 'html', Label: 'HTML' },
        Markdown: { Kind: 'text', Label: 'Markdown', MaxLength: 50_000 },
    },
    Render: (ctx) => {
        const html = ReadJsonString(ctx.Props, 'Html');
        const body = html && html.trim().length > 0 ? html : RenderMarkdownToHtml(ReadJsonString(ctx.Props, 'Markdown'));
        const heading = ReadJsonString(ctx.Props, 'Heading') ? `<h2>${prop(ctx.Props, 'Heading')}</h2>` : '';
        return section(ctx, 'rich-text', '', `<div class="mjp-container mjp-prose">${heading}${body}</div>`);
    },
};

const FAQ: IBlockDefinition = {
    Type: 'faq',
    DisplayName: 'FAQ',
    Description: 'Accessible question-and-answer list using native disclosure elements.',
    Category: 'content',
    Aliases: ['FAQList', 'Faqs', 'Accordion', 'QuestionsAnswers'],
    Props: {
        Headline: text('Headline', false, 200),
        Items: {
            Kind: 'object-list',
            Label: 'Questions',
            Required: true,
            MaxItems: 40,
            Items: { Question: text('Question', true, 300), Answer: text('Answer', true, 4000) },
            Default: [{ Question: 'Who can attend?', Answer: 'Everyone is welcome.' }],
        },
    },
    Render: (ctx) => {
        const items = ReadJsonObjectArray(ctx.Props, 'Items')
            .map((item) => `<details class="mjp-faq-item"><summary>${prop(item, 'Question')}</summary><div class="mjp-faq-answer">${RenderMarkdownToHtml(ReadJsonString(item, 'Answer'))}</div></details>`)
            .join('');
        const headline = ReadJsonString(ctx.Props, 'Headline') ? `<h2>${prop(ctx.Props, 'Headline')}</h2>` : '';
        return section(ctx, 'faq', '', `<div class="mjp-container">${headline}${items}</div>`);
    },
};

const CTA: IBlockDefinition = {
    Type: 'cta',
    DisplayName: 'Call to Action',
    Description: 'Focused conversion band with one primary button.',
    Category: 'conversion',
    Aliases: ['CallToAction', 'CTABand', 'CtaBanner'],
    Props: {
        Headline: { ...text('Headline', true, 200), Default: 'Ready to get started?' },
        Body: text('Body', false, 1000),
        ButtonLabel: { ...text('Button label', true, 80), Default: 'Get started' },
        ButtonHref: { ...url('Button link', true), Default: '#' },
        Tone: choice('Tone', ['primary', 'accent', 'surface'], 'primary'),
    },
    Render: (ctx) => {
        const p = ctx.Props;
        const tone = ReadJsonString(p, 'Tone') ?? 'primary';
        const body = ReadJsonString(p, 'Body') ? `<p>${prop(p, 'Body')}</p>` : '';
        const button = ctaButton(p, 'ButtonLabel', 'ButtonHref', tone === 'surface' ? 'primary' : 'secondary');
        return section(ctx, 'cta', `mjp-tone-${tone}`, `<div class="mjp-container mjp-cta-inner"><h2>${prop(p, 'Headline')}</h2>${body}<div class="mjp-actions">${button}</div></div>`);
    },
};

const NAV: IBlockDefinition = {
    Type: 'nav',
    DisplayName: 'Navigation',
    Description: 'Site header with brand, links, and optional button.',
    Category: 'navigation',
    Aliases: ['NavBar', 'Navigation', 'Header', 'SiteHeader'],
    Props: {
        BrandName: text('Brand name', false, 120),
        LogoURL: imageUrl('Logo'),
        LogoAlt: text('Logo alt text', false, 200),
        HomeHref: url('Home link'),
        Links: { Kind: 'object-list', Label: 'Links', MaxItems: 12, Items: LINK_ITEM },
        CtaLabel: text('Button label', false, 80),
        CtaHref: url('Button link'),
    },
    Render: (ctx) => {
        const p = ctx.Props;
        const logo = image(p, 'LogoURL', 'LogoAlt', 'mjp-nav-logo');
        const home = EscapeAttribute(ReadJsonString(p, 'HomeHref') ?? '/');
        const brand = `<a class="mjp-nav-brand" href="${home}">${logo}${ReadJsonString(p, 'BrandName') ? `<span>${prop(p, 'BrandName')}</span>` : ''}</a>`;
        const inner = `<div class="mjp-container mjp-nav-inner">${brand}<nav aria-label="Main">${linkList(ReadJsonObjectArray(p, 'Links'), 'mjp-nav-links')}</nav>${ctaButton(p, 'CtaLabel', 'CtaHref', 'primary')}</div>`;
        return `<header class="mjp-block mjp-nav" id="mjp-block-${EscapeAttribute(ctx.Block.ID)}" data-block-type="nav">${inner}</header>`;
    },
};

const FOOTER: IBlockDefinition = {
    Type: 'footer',
    DisplayName: 'Footer',
    Description: 'Site footer with legal line and links.',
    Category: 'navigation',
    Aliases: ['SiteFooter', 'PageFooter'],
    Props: {
        Text: text('Footer text', false, 500),
        LegalName: text('Legal name', false, 200),
        Links: { Kind: 'object-list', Label: 'Links', MaxItems: 20, Items: LINK_ITEM },
    },
    Render: (ctx) => {
        const p = ctx.Props;
        const legal = ReadJsonString(p, 'LegalName') ? `<p class="mjp-legal">${prop(p, 'LegalName')}</p>` : '';
        const textLine = ReadJsonString(p, 'Text') ? `<p>${prop(p, 'Text')}</p>` : '';
        const inner = `<div class="mjp-container mjp-footer-inner">${textLine}${legal}<nav aria-label="Footer">${linkList(ReadJsonObjectArray(p, 'Links'), 'mjp-footer-links')}</nav></div>`;
        return `<footer class="mjp-block mjp-footer" id="mjp-block-${EscapeAttribute(ctx.Block.ID)}" data-block-type="footer">${inner}</footer>`;
    },
};

/** Builds an island block definition (form, checkout, widget). */
function embedBlock(type: string, displayName: string, kind: 'form' | 'checkout' | 'widget', keyProp: string, aliases: readonly string[], fallback: string): IBlockDefinition {
    return {
        Type: type,
        DisplayName: displayName,
        Description: `${displayName} loaded lazily as an island when it scrolls into view.`,
        Category: 'embed',
        Aliases: aliases,
        Island: kind,
        Props: {
            Headline: text('Headline', false, 200),
            [keyProp]: text(`${displayName} key`, true, 128),
            Src: url('Island module URL'),
            ...(kind === 'form' ? { ActionUrl: url('Submission endpoint (same-origin or allowed island origin)') } : {}),
            FallbackText: { ...text('Fallback text', false, 300), Default: fallback },
            Config: { Kind: 'json', Label: 'Island config (non-secret)' },
        },
        Render: (ctx) => {
            const p = ctx.Props;
            const headline = ReadJsonString(p, 'Headline') ? `<h2>${prop(p, 'Headline')}</h2>` : '';
            const config = IsPageJsonObject(p['Config']) ? p['Config'] : null;
            const island = ctx.RenderIsland({
                Kind: kind,
                BlockID: ctx.Block.ID,
                Src: ReadJsonString(p, 'Src'),
                ResourceKey: ReadJsonString(p, keyProp),
                ActionUrl: kind === 'form' ? ReadJsonString(p, 'ActionUrl') : null,
                Config: config,
                FallbackHtml: `<p>${EscapeHtml(ReadJsonString(p, 'FallbackText') ?? fallback)}</p>`,
            });
            return section(ctx, type, '', `<div class="mjp-container">${headline}${island}</div>`);
        },
    };
}

const FORM_EMBED = embedBlock('form-embed', 'Form', 'form', 'FormKey', ['FormEmbed', 'Form', 'EmbeddedForm'], 'Loading the form…');
const CHECKOUT_EMBED = embedBlock('checkout-embed', 'Checkout', 'checkout', 'CheckoutKey', ['CheckoutEmbed', 'Checkout', 'Payment'], 'Loading secure checkout…');
const WIDGET_EMBED = embedBlock('widget-embed', 'Widget', 'widget', 'WidgetKey', ['WidgetEmbed', 'Widget', 'ChatWidget'], 'Loading…');

const CUSTOM_ISLAND: IBlockDefinition = {
    Type: 'custom-island',
    DisplayName: 'Custom Island',
    Description: 'Any custom element from an allowlisted module origin, hydrated lazily.',
    Category: 'embed',
    Aliases: ['CustomIsland', 'Custom', 'Island', 'WebComponent'],
    Island: 'custom',
    Props: {
        Component: { ...text('Custom element tag (x-name)', true, 64), Default: 'x-island' },
        Src: url('Module URL'),
        Height: { Kind: 'number', Label: 'Reserved height (px)', Min: 0, Max: 4000 },
        FallbackText: text('Fallback text', false, 300),
        Config: { Kind: 'json', Label: 'Island config (non-secret)' },
    },
    Render: (ctx) => {
        const p = ctx.Props;
        const height = ReadJsonNumber(p, 'Height');
        const reserve = height ? `mjp-reserve-${Math.min(Math.ceil(height / 100), 40)}` : '';
        const island = ctx.RenderIsland({
            Kind: 'custom',
            BlockID: ctx.Block.ID,
            Src: ReadJsonString(p, 'Src'),
            Component: ReadJsonString(p, 'Component'),
            SlotText: ReadJsonString(p, 'FallbackText'),
            Config: IsPageJsonObject(p['Config']) ? p['Config'] : null,
            FallbackHtml: `<p>${EscapeHtml(ReadJsonString(p, 'FallbackText') ?? 'Loading…')}</p>`,
        });
        return section(ctx, 'custom-island', reserve, `<div class="mjp-container">${island}</div>`);
    },
};

/** The 13 core block definitions in palette order. */
export const CORE_BLOCK_DEFINITIONS: readonly IBlockDefinition[] = Object.freeze([
    HERO, SPLIT_FEATURE, STATS, RICH_TEXT, FAQ, CTA, NAV, FOOTER, FORM_EMBED, CHECKOUT_EMBED, WIDGET_EMBED, CUSTOM_ISLAND, ARTIFACT_EMBED_BLOCK,
]);

/** The 13 core block types in palette order. */
export const CORE_BLOCK_TYPES: readonly string[] = Object.freeze(CORE_BLOCK_DEFINITIONS.map((d) => d.Type));

/** A fresh registry with all 13 core blocks (extend it freely; it is not shared). */
export function CreateDefaultBlockRegistry(): BlockRegistry {
    const registry = new BlockRegistry();
    for (const definition of CORE_BLOCK_DEFINITIONS) {
        registry.Register(definition);
    }
    return registry;
}

/** Global-object key for the shared default registry (survives duplicated bundles). */
const DEFAULT_REGISTRY_GLOBAL_KEY = '___MJ_PUBLIC_PAGES_CORE_DEFAULT_BLOCK_REGISTRY';

interface DefaultRegistryHolder {
    [DEFAULT_REGISTRY_GLOBAL_KEY]?: BlockRegistry;
}

/**
 * The process-wide default registry with the 13 core blocks. Open Apps register their plugins
 * here (`GetDefaultBlockRegistry().RegisterPlugin(...)`) so both SSR and the editor see them.
 * Stored on `globalThis` so duplicated bundles still share one registry.
 */
export function GetDefaultBlockRegistry(): BlockRegistry {
    const holder = globalThis as DefaultRegistryHolder;
    let registry = holder[DEFAULT_REGISTRY_GLOBAL_KEY];
    if (!registry) {
        registry = CreateDefaultBlockRegistry();
        holder[DEFAULT_REGISTRY_GLOBAL_KEY] = registry;
    }
    return registry;
}
