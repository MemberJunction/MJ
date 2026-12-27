import { EscapeHtml as escapeString } from '@memberjunction/markdown-core';
import { UuidsEqual } from '../common/uuid.js';
import type { SlideDeckSpec, SlideLayoutKind, SlideMasterSpec, SlideRegionSpec, SlideSpec, StandaloneHtmlDeckOptions } from './slide-deck-engine.js';
import { AnalyzeSlideDensity, type SlideDensityReport } from './slide-density.js';
import { GetSlideRegionHeading, ComputeImageFrames, ResolveSlideAxisLabels, ComputeMetricFrames, ComputeSlideGeometry, SlideCoverBodyType, SlideRegionHeadingType, type SlideDecorationPrimitive, type SlideGeometry, type SlideRect } from './slide-geometry.js';
import { ParseSlideRegionMarkdown, RenderSlideMarkdownHtml, type SlideMarkdownNode } from './slide-markdown.js';
import { ResolveSlideImage, ResolveSlideTokens, type ResolvedSlideTokens } from './slide-visual-tokens.js';
import { IndexSlideBlockOccurrences } from './slide-block-occurrences.js';
import { PlanSlideTextFit } from './slide-text-fit.js';
import { RenderSlideBlock } from './slide-scene-data.js';

export type SlideRenderMode = 'edit' | 'present' | 'preview' | 'thumbnail' | 'print' | 'offline';
export interface SlideSceneOptions extends StandaloneHtmlDeckOptions {
    Mode?: SlideRenderMode;
    /** Shared logical scales from the measured slide, independent of viewport size. */
    MeasuredFitByGroup?: Readonly<Record<string, number>>;
}
export interface SlideRenderPlan {
    SlideID: string;
    Slide: SlideSpec;
    Layout: SlideLayoutKind;
    Geometry: SlideGeometry;
    Tokens: ResolvedSlideTokens;
    Density: SlideDensityReport;
    TextFit: ReturnType<typeof PlanSlideTextFit>;
    Markdown: SlideMarkdownNode[][];
    Master: SlideMasterSpec;
    Organization: string;
    PageNumber: number;
    PageCount: number;
    SectionOrdinal: string;
    Options: SlideSceneOptions;
    RasterOccurrences?: ReadonlyMap<string, number>;
}
// Callers can also supply legacy decks directly without first going through ParseDeckSpec.
const escapeHtml = (text: string) => escapeString(String(text ?? ''));
const numberLabel = (n: number) => String(n).padStart(2, '0');

export function BuildSlideRenderPlan(slide: SlideSpec, deck: SlideDeckSpec, options: SlideSceneOptions = {}): SlideRenderPlan {
    const aspect = deck.AspectRatio;
    const slides = options.IncludeHiddenSlides ? deck.Slides : deck.Slides.filter(item => !item.Hidden);
    const index = slides.findIndex(item => UuidsEqual(String(item.SlideID), String(slide.SlideID)));
    const ordinal = slides.slice(0, index+1).filter(item => item.Layout === 'SectionHeader').length;
    const config = { ...options, StrictOffline: options.StrictOffline ?? options.Mode === 'offline' };
    const tokens = ResolveSlideTokens(slide, deck.Theme, deck.Master, config);
    const geometry = ComputeSlideGeometry(slide, aspect, { Motif: tokens.Motif });
    const markdown = slide.Regions.map(region => ParseSlideRegionMarkdown({
        ...region, MarkdownContent: String(region.MarkdownContent ?? '')
    }));
    return {
        SlideID: slide.SlideID, Slide: slide, Layout: slide.Layout, Geometry: geometry, Tokens: tokens, Markdown: markdown,
        TextFit: PlanSlideTextFit(slide, deck, geometry, !!tokens.LogoSource, config.PresentationDateLabel),
        Density: AnalyzeSlideDensity(slide, { AspectRatio: aspect, Geometry: geometry, Markdown: markdown }),
        Master: deck.Master, Organization: deck.Master.OrganizationName || deck.Theme.BrandName || '',
        PageNumber: index + 1, PageCount: slides.length, SectionOrdinal: slide.Visual?.SectionOrdinal || numberLabel(ordinal || 1),
        RasterOccurrences: options.RasterizedBlockDataUris ? IndexSlideBlockOccurrences(deck) : undefined,
        Options: config
    };
}

function bounds(box: SlideRect) {
    return `left:${box.X}px;top:${box.Y}px;width:${box.Width}px;height:${box.Height}px`;
}
function groupStyle(plan: SlideRenderPlan, key: string): string {
    if (plan.Slide.Visual?.FitPolicy === 'fixed') return ';--fit:1';
    const slots = plan.TextFit;
    let fit = 1;
    if (key === 'headline') fit = slots.Headline.Scale;
    if (key === 'premise') fit = slots.Subtitle.Scale;
    if (key === 'master') fit = Math.min(slots.Master.Header.Scale, slots.Master.Wordmark.Scale);
    if (key === 'footer') fit = slots.Master.Footer.Scale;
    plan.Geometry.Regions.forEach((placement, index) => {
        const metric = slots.Metrics[index];
        if (metric && placement.FitGroup === key) fit = Math.min(fit, metric.Label.Scale, metric.Value.Scale, metric.Delta.Scale);
    });
    const measured = plan.Options.MeasuredFitByGroup?.[key];
    if (measured != null && Number.isFinite(measured) && measured > 0 && measured <= 1) return `;--fit:${Math.min(fit, measured)}`;
    // Before the first measurement, only a group's own density warnings affect its type.
    for (const issue of plan.Density.Issues) {
        const group = issue.RegionID
            ? plan.Geometry.Regions.find(region => region.RegionID === issue.RegionID)?.FitGroup
            : issue.Rule === 'title length' ? 'headline' : issue.Rule === 'subtitle length' ? 'premise' : undefined;
        if (group !== key) continue;
        fit = Math.min(fit, issue.Actual > issue.Budget ? 0.78 : issue.Actual === issue.Budget ? 0.85 : 0.92);
    }
    return `;--fit:${fit}`;
}

function positioned(name: string, box: SlideRect | undefined, content: string, plan?: SlideRenderPlan) {
    const group = name.split(' ')[0].slice(3);
    const attrs = plan ? ` data-fit-group="${group}"` : '';
    const fit = plan ? groupStyle(plan, group) : '';
    return box && content ? `<div class="mj-placed ${name}" data-fit-box="${group}"${attrs} style="${bounds(box)}${fit}">${content}</div>` : '';
}
export function RenderSlideDecoration(item: SlideDecorationPrimitive) {
    let content = '';
    if (item.Kind === 'timeline-node') content = numberLabel(item.Number);
    if (item.Kind === 'corner-accent') {
        content = '<svg aria-hidden="true" viewBox="0 0 440 720" fill="none" stroke="currentColor"><circle cx="425" cy="204" r="300"/><circle cx="425" cy="204" r="242"/><path d="M0 0L440 440M110 720L440 390M100 0L440 340"/></svg>';
    }
    const hairline = item.Kind === 'rule' && item.Bounds.Height === 1 ? ' mj-hairline' : '';
    return `<div aria-hidden="true" class="mj-placed mj-${item.Kind}${hairline}" style="${bounds(item.Bounds)}">${content}</div>`;
}

function masterArtwork(plan: SlideRenderPlan) {
    const { Master: master, Geometry: geometry, Tokens: tokens } = plan;
    const organization = escapeHtml(plan.Organization);
    const logoImg = tokens.LogoSource && geometry.Logo
        ? `<img class="deck-master-logo" style="width:${geometry.Logo.Width}px;height:${geometry.Logo.Height}px" src="${escapeHtml(tokens.LogoSource)}" alt="${organization}"/>`
        : '';
    const logo = logoImg && geometry.Logo
        ? (tokens.LogoBacking
            ? `<span class="mj-logo-plate mj-logo-plate-${tokens.LogoBacking}" style="height:${geometry.Logo.Height}px;max-width:${geometry.Logo.Width}px">${logoImg}</span>`
            : logoImg)
        : `<span class="mj-wordmark">${organization}</span>`;
    const kicker = master.HeaderText ? `<span class="mj-kicker">${escapeHtml(master.HeaderText)}</span>` : '';
    const footer = [master.FooterText, master.LegalFooterText].filter((value, i, all) => value && all.indexOf(value) === i);
    const date = master.ShowDate ? (plan.Options.PresentationDateLabel || new Date().toISOString().slice(0, 10)) : '';
    const page = master.ShowSlideNumbers && plan.PageNumber ? `${numberLabel(plan.PageNumber)} / ${numberLabel(plan.PageCount)}` : '';
    return positioned('mj-master', geometry.Master, logo + kicker, plan) +
        positioned('mj-footer', geometry.Footer, `<span>${escapeHtml(footer.join(' · '))}</span><span>${escapeHtml([date,page].filter(Boolean).join(' · '))}</span>`, plan);
}

function headings(plan: SlideRenderPlan) {
    const { Slide: slide, Geometry: g } = plan;
    const title = escapeHtml(slide.Title || '');
    const subtitle = escapeHtml(slide.Subtitle || '');
    const labels = ResolveSlideAxisLabels(slide);
    const titleHasOrdinal = plan.Layout === 'SectionHeader' && /^\s*\d{1,2}\s*[·.\-–—:]/.test(slide.Title || '');
    return (titleHasOrdinal ? '' : positioned('mj-ordinal', g.Ordinal, escapeHtml(plan.SectionOrdinal), plan)) +
        positioned('mj-headline', g.Headline, title && `<h1>${title}</h1>`, plan) +
        positioned('mj-premise', g.Subtitle, subtitle, plan) +
        (plan.Layout === 'Quote' ? '<span class="mj-open-quote" aria-hidden="true">“</span>' : '') +
        (plan.Layout === 'Quadrant' ? positioned('mj-axis mj-vertical', g.VerticalAxis, `<span>↑ ${escapeHtml(labels.Vertical)}</span>`, plan) +
            positioned('mj-axis', g.HorizontalAxis, `<span>${escapeHtml(labels.Horizontal)} →</span>`, plan) : '');
}

function metric(plan: SlideRenderPlan, index: number, region: SlideRegionSpec, narrative: string) {
    const placement = plan.Geometry.Regions[index];
    const frames = ComputeMetricFrames(plan.Layout, placement.ContentBounds, plan.Slide.Regions.length);
    const local = (frame: SlideRect) => ({
        ...frame, X: frame.X - placement.Bounds.X, Y: frame.Y - placement.Bounds.Y
    });
    const delta = region.BigNumberDelta ?? '';
    const label = region.BigNumberLabel || region.Label;
    const trend = delta ? `<span class="mj-delta${/^[-−↓]/.test(delta) ? ' mj-down' : ''}">${escapeHtml(delta)}</span>` : '';
    const value = `<span style="--value-size:${frames.ValuePx}px">${escapeHtml(region.BigNumberValue ?? '')}</span>`;
    return positioned('mj-metric-label', local(frames.Label), escapeHtml(label || '')) +
        positioned('mj-value', local(frames.Value), value) +
        positioned('mj-trend', local(frames.Delta), trend) +
        positioned('mj-narrative', local(frames.Narrative), narrative);
}

function renderContent(plan: SlideRenderPlan, region: SlideRegionSpec, index: number) {
    const config = plan.Options;
    const nodes = plan.Markdown[index];
    if (region.Kind !== 'image' && nodes.length === 1 && nodes[0].Type === 'mj-block' && nodes[0].BlockSpec) {
        return RenderSlideBlock(plan, region, nodes[0].BlockSpec);
    }
    const markdown = RenderSlideMarkdownHtml(nodes, {
        StrictOffline: config.StrictOffline || config.Mode === 'thumbnail',
        NumericColumns: Array.isArray(region.Visual?.NumericColumns)
            ? region.Visual.NumericColumns.filter(column => typeof column === 'string') : undefined,
        RenderBlock: spec => RenderSlideBlock(plan, region, spec)
    });
    const narrative = markdown ? `<div class="deck-markdown">${markdown}</div>` : '';
    if (region.Kind === 'big-number') return metric(plan, index, region, narrative);
    if (region.Kind === 'quote') return narrative + (region.QuoteAttribution ? `<cite>${escapeHtml(region.QuoteAttribution)}</cite>` : '');
    if (region.Kind === 'image') {
        const src = ResolveSlideImage(region.ImageUrl, config);
        const alt = escapeHtml(region.ImageAlt || region.Label || '');
        const point = plan.Slide.Visual?.ImageFocalPoint;
        const focal = point ? `object-position:${Number(point.X)*100}% ${Number(point.Y)*100}%` : '';
        const { Bounds: box, ContentBounds: content } = plan.Geometry.Regions[index];
        const { Image: photo, Caption: caption } = ComputeImageFrames(plan.Slide, content);
        const height = narrative ? photo.Height : content.Height;
        const image = src ? `<img class="mj-photo" src="${escapeHtml(src)}" alt="${alt}" style="height:${height}px;${focal}"/>` : alt;
        const scrim = plan.Layout === 'FullBleedImage' && box.Width === plan.Geometry.Canvas.Width ? '<div class="mj-scrim"></div>' : '';
        return image + scrim + positioned('mj-photo-caption', {
            ...caption, X: caption.X - box.X, Y: caption.Y - box.Y
        }, narrative);
    }
    const label = GetSlideRegionHeading(plan.Layout, region);
    return (label ? `<h3>${escapeHtml(label)}</h3>` : '') + narrative;
}

function renderRegion(plan: SlideRenderPlan, index: number) {
    const region = plan.Slide.Regions[index];
    const placement = plan.Geometry.Regions[index];
    const visual = region.Visual;
    const align = visual?.Alignment === 'center' || visual?.Alignment === 'end' ? visual.Alignment : 'start';
    const padding = placement.ContentBounds.X - placement.Bounds.X;
    const style = `${bounds(placement.Bounds)};padding:${padding}px;text-align:${align}${groupStyle(plan, placement.FitGroup)}`;
    const small = placement.ContentBounds.Height < 240 ? ' mj-compact' : '';
    const emphasis = visual?.Emphasis === 'primary' ? ' mj-emphasis' : '';
    return `<div class="mj-placed mj-region mj-${escapeHtml(placement.Treatment)}${small}${emphasis}" ` +
        `data-fit-box="${escapeHtml(region.RegionID)}" data-fit-group="${placement.FitGroup}" style="${style}">${renderContent(plan,region,index)}</div>`;
}

export function SlideCssTokens(tokens: ResolvedSlideTokens) {
    return `--paper:${tokens.Background};--card:${tokens.Surface};--tint:${tokens.SurfaceMuted};--ink:${tokens.OnBackground};` +
        `--brand:${tokens.Primary};--accent:${tokens.Accent};--accent-text:${tokens.AccentText};--on-accent:${tokens.OnAccent};` +
        `--muted:${tokens.MutedText};--positive:${tokens.Positive};--warning:${tokens.Warning};--rule:${tokens.Rule};` +
        `--heading:${tokens.HeadingFont};--body:${tokens.BodyFont};--radius:${tokens.BorderRadiusPx}px;--metric:${tokens.MetricInk}`;
}

/** No editor controls, IDs or event attributes enter a serialized scene. */
export function RenderSlideSceneHtml(plan: SlideRenderPlan, options: SlideSceneOptions = {}): string {
    const mode = options.Mode ?? plan.Options.Mode ?? 'preview';
    const strict = options.StrictOffline ?? (options.Mode === 'offline' && plan.Options.Mode !== 'offline' ? true : plan.Options.StrictOffline);
    const current = { ...plan, Options: { ...plan.Options, ...options, Mode: mode, StrictOffline: strict } };
    if (strict && plan.Tokens.LogoSource && !plan.Tokens.LogoSource.startsWith('data:')) {
        current.Tokens = { ...plan.Tokens, LogoSource: ResolveSlideImage(plan.Tokens.LogoSource, current.Options) };
    }
    const { Width: width, Height: height } = plan.Geometry.Canvas;
    const regions = plan.Slide.Regions.map((_, i) => renderRegion(current, i)).join('');
    const bleed = plan.Layout === 'FullBleedImage' && plan.Geometry.Regions[0]?.Bounds.Width === width;
    const hero = plan.Layout === 'Title' || plan.Layout === 'SectionHeader';
    const classes = `mj-slide-scene layout-${plan.Layout.toLowerCase()}${hero ? ' mj-hero' : ''}${bleed ? ' mj-bleed' : ''}`;
    const style = `width:${width}px;height:${height}px;--fit:1;${SlideCssTokens(plan.Tokens)}`;
    return `<article class="${escapeHtml(classes)}" style="${escapeHtml(style)}" data-layout="${escapeHtml(plan.Layout)}" data-mode="${escapeHtml(mode)}" data-fit-policy="${plan.Slide.Visual?.FitPolicy === 'fixed' ? 'fixed' : 'auto'}" data-regions="${plan.Slide.Regions.length}">` +
        (bleed ? regions : '') + plan.Geometry.Decorations.map(RenderSlideDecoration).join('') +
        masterArtwork(current) + headings(current) + (bleed ? '' : regions) + '</article>';
}


/** All dimensions are logical pixels. Scale the whole article at the viewport boundary. */
export function BuildSlideSceneStyles(options: Pick<SlideSceneOptions, 'Mode'> = {}): string {
    const heading = SlideRegionHeadingType;
    return `
.mj-slide-scene{position:relative;isolation:isolate;overflow:hidden;transform-origin:top left;flex:none;display:block;margin:0;padding:0;background:var(--paper);color:var(--ink);font:400 20px/1.4 var(--body);letter-spacing:normal;text-align:left;overflow-wrap:anywhere;print-color-adjust:exact;-webkit-print-color-adjust:exact}
.mj-slide-scene,.mj-slide-scene *{box-sizing:border-box}
.mj-slide-scene :is(h1,h2,h3,h4,h5,h6,p,ul,ol,li,pre,blockquote,table,a,cite){font:inherit;letter-spacing:inherit;text-transform:none;color:inherit;margin:0;padding:0;background:none;border:0}
.mj-slide-scene .mj-placed{position:absolute;overflow:hidden}
.mj-slide-scene .mj-top-ribbon{background:linear-gradient(90deg,var(--brand),var(--accent))}
.mj-slide-scene :is(.mj-accent-rail,.mj-rule,.mj-timeline-track){background:var(--accent)}
.mj-slide-scene .mj-rule.mj-hairline{background:var(--rule);opacity:.3}
.mj-slide-scene .mj-master,.mj-slide-scene .mj-footer{display:flex;align-items:center;justify-content:space-between;gap:24px;color:var(--muted);font-size:max(11px,calc(12px * var(--fit,1)));font-weight:500;font-variant-numeric:tabular-nums}
.mj-slide-scene :is(.mj-master,.mj-footer,.mj-premise,.mj-metric-label,.mj-delta,cite){white-space:pre-line}
.mj-slide-scene .deck-master-logo{object-fit:contain;object-position:left center}
.mj-slide-scene .mj-logo-plate{display:inline-flex;align-items:center;padding:5px 12px;border-radius:10px;line-height:0;flex:none}
.mj-slide-scene .mj-logo-plate-light{background:rgba(255,255,255,.94);box-shadow:inset 0 0 0 1px rgba(15,23,42,.1)}
.mj-slide-scene .mj-logo-plate-dark{background:rgba(14,26,43,.92);box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)}
.mj-slide-scene .mj-logo-plate .deck-master-logo{width:auto!important;height:100%!important;max-width:100%;max-height:100%}
.mj-slide-scene :is(.mj-wordmark,.mj-kicker,.mj-metric-label){font-weight:750;text-transform:uppercase;letter-spacing:.1em;color:var(--muted)}
.mj-slide-scene .mj-kicker{display:flex;align-items:center;gap:12px;color:var(--accent-text)}
.mj-slide-scene .mj-kicker:before{content:"";background:var(--accent);width:36px;height:3px}
.mj-slide-scene .mj-headline h1{font:800 max(28px, calc(34px * var(--fit, 1)))/1.14 var(--heading);letter-spacing:-.025em;white-space:pre-line}
.mj-slide-scene .mj-premise{color:var(--muted);font-size:max(15px,calc(17px * var(--fit,1)))}
.mj-slide-scene.mj-hero{background:radial-gradient(circle at 86% 18%,color-mix(in srgb,var(--brand) 12%,transparent),transparent 44%),radial-gradient(circle at 12% 94%,color-mix(in srgb,var(--accent) 7%,transparent),transparent 48%),linear-gradient(135deg,var(--paper) 55%,color-mix(in srgb,var(--paper) 94%,var(--brand)))}
.mj-slide-scene .mj-corner-accent{color:var(--accent);opacity:.22}
.mj-slide-scene .mj-corner-accent svg{display:block;width:100%;height:100%}
.mj-slide-scene.mj-hero .mj-headline h1{font-size:max(44px,calc(56px * var(--fit,1)));line-height:1.08;letter-spacing:-.036em}
.mj-slide-scene.layout-sectionheader .mj-headline h1{font-size:max(42px,calc(52px * var(--fit,1)))}
.mj-slide-scene.mj-hero .mj-premise{font-size:max(20px,calc(25px * var(--fit,1)))}
.mj-slide-scene .mj-ordinal{font:800 82px/.85 var(--heading);color:var(--accent);letter-spacing:-.045em}
.mj-slide-scene .mj-region{font-size:max(16px,calc(20px * var(--fit,1)))}
.mj-slide-scene.mj-hero .mj-region{font-size:max(${SlideCoverBodyType.Minimum}px,calc(${SlideCoverBodyType.Size}px * var(--fit,1)));line-height:${SlideCoverBodyType.LineHeight}}
.mj-slide-scene .mj-region :is(h1,h2,h3,h4,h5,h6){font:700 max(${heading.Minimum}px,calc(${heading.Size}px * var(--fit,1)))/${heading.LineHeight} var(--heading);margin-bottom:${heading.MarginBottom}px;letter-spacing:-.015em}
.mj-slide-scene .deck-markdown > * + *{margin-top:.65em}
.mj-slide-scene .deck-markdown :is(ol,ul){padding-left:1.25em}
.mj-slide-scene .deck-markdown ul{list-style:disc}
.mj-slide-scene .deck-markdown ol{list-style:decimal}
.mj-slide-scene .deck-markdown li{margin:.38em 0;padding-left:.32em}
.mj-slide-scene li::marker{color:var(--accent);font-weight:800}
.mj-slide-scene .deck-markdown blockquote{border-left:4px solid var(--accent);padding-left:1em}
.mj-slide-scene .deck-markdown a{color:var(--accent-text);text-decoration:underline}
.mj-slide-scene .deck-markdown code{font: .88em monospace;background:var(--tint);border-radius:4px;padding:2px 4px}
.mj-slide-scene .deck-markdown pre{white-space:pre-wrap}
.mj-slide-scene :is(.mj-photo,.deck-block-raster){display:block;object-fit:contain;width:100%;height:100%}
.mj-slide-scene .deck-block{display:flex;flex-direction:column;height:100%}
.mj-slide-scene .deck-markdown .deck-block{height:auto}
.mj-slide-scene .deck-markdown .deck-block[data-block-visual]{height:320px}
.mj-slide-scene .deck-block :is(svg,img){min-height:0;flex:1;width:100%}
.mj-slide-scene .mj-chart-legend{display:flex;flex-wrap:wrap;gap:16px;font-size:max(14px,calc(16px * var(--fit,1)));color:var(--muted)}
.mj-slide-scene .mj-chart-legend span{border-left:8px solid;padding-left:6px}
.mj-slide-scene .mj-financial-table{width:100%;border-collapse:collapse;font-size:max(14px,calc(17px * var(--fit,1)));table-layout:fixed;font-variant-numeric:tabular-nums;line-height:1.25}
.mj-slide-scene .mj-financial-table :is(th,td){background:none;color:inherit;border:0;border-bottom:1px solid color-mix(in srgb,var(--rule) 32%,transparent);padding:6px 10px;text-align:left}
.mj-slide-scene .mj-financial-table th{color:var(--muted);font-size:max(14px,.82em);letter-spacing:.04em;text-transform:uppercase;border-bottom:2px solid var(--brand)}
.mj-slide-scene:is([data-mode="print"],[data-mode="offline"]) .mj-financial-table{font-size:14px}
.mj-slide-scene .mj-financial-table [data-numeric]{text-align:right}
.mj-slide-scene .mj-financial-table [data-total]{background:var(--tint);font-weight:750}
.mj-slide-scene:is(.layout-comparison,.layout-kpistrip,.layout-quadrant,.layout-bentogrid,.layout-metriccomparison) .mj-region{background:var(--card);border-radius:var(--radius);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--rule) 16%,transparent)}
.mj-slide-scene:is(.layout-comparison,.layout-quadrant,.layout-bentogrid,.layout-metriccomparison) .mj-region:nth-last-child(odd),.mj-slide-scene .mj-emphasis{background:var(--tint)}
.mj-slide-scene:is(.layout-comparison,.layout-kpistrip,.layout-metriccomparison) .mj-region:before{content:"";position:absolute;inset:0 0 auto;height:5px;background:var(--brand)}
.mj-slide-scene:is(.layout-comparison,.layout-kpistrip) .mj-region:nth-last-child(odd):before{background:var(--accent)}
.mj-slide-scene .mj-metric{font-variant-numeric:tabular-nums}
.mj-slide-scene .mj-metric-label{font-size:max(14px,calc(15px * var(--fit,1)));line-height:1.2}
.mj-slide-scene .mj-value{color:var(--metric);font:800 1em/1.06 var(--heading);letter-spacing:-.045em;white-space:nowrap}
.mj-slide-scene .mj-value span{font-size:max(30px,calc(var(--value-size) * var(--fit,1)))}
.mj-slide-scene .mj-delta{display:inline-block;color:var(--positive);font-size:max(13px,calc(15px * var(--fit,1)));line-height:1.25;font-weight:700;background:var(--tint);border-radius:16px;padding:4px 12px}
.mj-slide-scene .mj-down{color:var(--warning)}
.mj-slide-scene.layout-bentogrid .mj-region:nth-last-child(4){font:650 max(20px,calc(26px * var(--fit,1)))/1.28 var(--heading);border-left:6px solid var(--brand)}
.mj-slide-scene.layout-metriccomparison .mj-region:last-child:not(.mj-metric){font-weight:650}
.mj-slide-scene.layout-titleandbody .mj-callout{border-left:4px solid var(--brand);background:var(--tint);padding:18px!important}
.mj-slide-scene .mj-metric .deck-markdown{font-size:max(15px,calc(17px * var(--fit,1)));color:var(--muted)}
.mj-slide-scene.layout-bignumber .mj-metric-label{font-size:max(16px,calc(22px * var(--fit,1)))}
.mj-slide-scene:is(.layout-bignumber,.layout-chartandtext,.layout-livedataslide) .mj-region + .mj-region{border-left:3px solid var(--accent);padding-left:24px!important}
.mj-slide-scene .mj-compact{gap:6px;font-size:max(15px,calc(18px * var(--fit,1)))}
.mj-slide-scene .mj-compact .mj-delta{font-size:14px;line-height:1.15;padding:2px 10px}
.mj-slide-scene .mj-compact .mj-trend{line-height:1}
.mj-slide-scene .mj-compact .mj-metric-label{font-size:13px}
.mj-slide-scene .mj-compact.mj-metric .deck-markdown{font-size:max(14px,calc(16px * var(--fit,1)));line-height:1.2}
.mj-slide-scene .mj-timeline-node{border-radius:50%;display:grid;place-items:center;font-weight:750;background:var(--accent);color:var(--on-accent)}
.mj-slide-scene.layout-timeline .mj-region{text-align:center}
.mj-slide-scene.layout-timeline .mj-region :is(ul,ol){text-align:left}
.mj-slide-scene .mj-axis{display:grid;place-items:center;color:var(--accent-text);font-size:max(14px,calc(16px * var(--fit,1)));line-height:1;background:linear-gradient(var(--rule),var(--rule)) left center/96% 1px no-repeat;justify-items:end}
.mj-slide-scene .mj-axis span{background:var(--paper);padding:4px}
.mj-slide-scene .mj-vertical span{writing-mode:vertical-rl}
.mj-slide-scene .mj-vertical{align-items:start;justify-items:center;background-position:center bottom;background-size:1px 93%}
.mj-slide-scene .mj-open-quote{position:absolute;left:5%;top:196px;font:160px/1 Georgia,serif;color:var(--accent)}
.mj-slide-scene.layout-quote .mj-region{font:500 max(32px,calc(40px * var(--fit,1)))/1.2 var(--heading);letter-spacing:-.015em}
.mj-slide-scene cite{display:block;color:var(--muted);font:600 19px/1.4 var(--body);margin-top:12px}
.mj-slide-scene.layout-quote cite{margin-top:32px}
.mj-slide-scene.mj-bleed .mj-photo{object-fit:cover}
.mj-slide-scene.mj-bleed .mj-headline h1{font-size:max(36px,calc(46px * var(--fit,1)))}
.mj-slide-scene .mj-scrim{position:absolute;inset:0;background:linear-gradient(rgba(7,11,20,0.72) 12%,transparent 25%,transparent 34%,rgba(7,11,20,0.84) 49%)}
${options.Mode === 'thumbnail' ? '.mj-slide-scene[data-mode="thumbnail"]{pointer-events:none}' : ''}
`;
}
