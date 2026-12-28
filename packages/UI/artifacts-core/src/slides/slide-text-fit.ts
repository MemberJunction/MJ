import type { SlideDeckSpec, SlideRegionSpec, SlideSpec } from './slide-deck-engine.js';
import {
    ComputeMetricFrames, EstimateSlideTextLines, SlideHeadingTypography, SlideCoverBodyType,
    type SlideGeometry, type SlideRect
} from './slide-geometry.js';

interface TextSlot {
    Name: string;
    Size: number;
    Scale: number;
    Fits: boolean;
}

interface TextStyle {
    Size: number;
    Minimum: number;
    LineHeight: number;
    SingleLine?: boolean;
}

/** Unscaled body size for export. A fixed-fit page must fit without help from DOM scaling. */
export function SlideBodyFontSize(slide: SlideSpec, region: SlideRegionSpec): number {
    if (slide.Layout === 'Title' || slide.Layout === 'SectionHeader') return SlideCoverBodyType.Size;
    if (slide.Layout === 'Quote') return 40;
    return region.Kind === 'big-number' ? 17 : 20;
}

function fitSlot(slide: SlideSpec, name: string, text: string, box: SlideRect | undefined, style: TextStyle): TextSlot {
    const floor = slide.Visual?.FitPolicy === 'fixed' ? style.Size : style.Minimum;
    let size = style.Size;
    if (box && text) {
        while (size >= floor) {
            const lines = EstimateSlideTextLines(text, box.Width, size);
            if (lines * size * style.LineHeight <= box.Height && (!style.SingleLine || lines === 1)) break;
            size--;
        }
    }
    return { Name: name, Fits: size >= floor, Size: Math.max(floor, size), Scale: Math.max(floor, size) / style.Size };
}

function metricSlots(slide: SlideSpec, region: SlideRegionSpec, bounds: SlideRect) {
    const frames = ComputeMetricFrames(slide.Layout, bounds, slide.Regions.length);
    const compact = bounds.Height < 240;
    const focal = slide.Layout === 'BigNumber';
    const fit = (name: string, text: string, box: SlideRect, style: TextStyle) =>
        fitSlot(slide, `metric ${name} in region "${region.RegionID}"`, text, box, style);
    return {
        Label: fit('label', region.BigNumberLabel || region.Label,
            { ...frames.Label, Width: frames.Label.Width * 0.85 }, {
                Size: compact ? 13 : focal ? 22 : 15, Minimum: compact ? 13 : focal ? 16 : 14, LineHeight: 1.2
            }),
        Value: fit('value', region.BigNumberValue ?? '', frames.Value, {
            Size: frames.ValuePx, Minimum: 30, LineHeight: 1.06, SingleLine: true
        }),
        Delta: fit('delta', region.BigNumberDelta ?? '', {
            ...frames.Delta, Height: frames.Delta.Height - (compact ? 4 : 8),
            Width: frames.Delta.Width - (compact ? 20 : 24)
        }, { Size: compact ? 14 : 15, Minimum: 13, LineHeight: compact ? 1.15 : 1.25 })
    };
}

function masterSlots(slide: SlideSpec, deck: SlideDeckSpec, geometry: SlideGeometry, hasLogo: boolean, dateLabel?: string) {
    const { Master: master } = deck;
    const organization = master.OrganizationName || deck.Theme.BrandName || '';
    const header = geometry.Master;
    const logo = geometry.Logo;
    const wordmarkWidth = hasLogo ? logo?.Width ?? 0 : Math.max(logo?.Width ?? 0,
        Math.min((header?.Width ?? 0) / 2, String(organization).length * 12));
    const footerLeft = [master.FooterText, master.LegalFooterText].filter((s, i, all): s is string => !!s && all.indexOf(s) === i);
    const footerRight: string[] = [];
    if (master.ShowDate) footerRight.push(dateLabel || new Date().toISOString().slice(0, 10));
    if (master.ShowSlideNumbers) {
        const count = String(deck.Slides.length).padStart(2, '0');
        footerRight.push(`${count} / ${count}`);
    }
    const footerText = [footerLeft.join(' · '), footerRight.join(' · ')].filter(Boolean).join('   ');
    const style = { Size: 12, Minimum: 11, LineHeight: 1.4 };
    const footerStyle = { Size: 12, Minimum: 11, LineHeight: 1.3 };
    return {
        WordmarkWidth: wordmarkWidth,
        Wordmark: fitSlot(slide, 'master wordmark', hasLogo ? '' : organization,
            logo && { ...logo, Width: wordmarkWidth * 0.85 }, style),
        Header: fitSlot(slide, 'master header', master.HeaderText ?? '',
            header && { ...header, Width: (header.Width - wordmarkWidth - 24 - 48) * 0.85 }, style),
        Footer: fitSlot(slide, 'master footer', footerText,
            geometry.Footer && { ...geometry.Footer, Width: geometry.Footer.Width - 24 }, footerStyle)
    };
}

/** Text without legal pagination boundaries must fit its actual frame at a readable size.
 * The scene and native PowerPoint writer consume the same per-slot sizes. */
export function PlanSlideTextFit(slide: SlideSpec, deck: SlideDeckSpec, geometry: SlideGeometry, hasLogo: boolean, dateLabel?: string) {
    const typography = SlideHeadingTypography(slide);
    const headline = fitSlot(slide, 'headline', slide.Title, geometry.Headline, typography.Headline);
    const subtitle = fitSlot(slide, 'subtitle', slide.Subtitle ?? '', geometry.Subtitle, typography.Subtitle);
    const master = masterSlots(slide, deck, geometry, hasLogo, dateLabel);
    const slots = [headline, subtitle, master.Wordmark, master.Header, master.Footer];
    const metrics = slide.Regions.map((region, index) => {
        if (region.Kind !== 'big-number') return;
        const metric = metricSlots(slide, region, geometry.Regions[index].ContentBounds);
        slots.push(metric.Label, metric.Value, metric.Delta);
        return metric;
    });
    return {
        Headline: headline, Subtitle: subtitle, Master: master, Metrics: metrics,
        Overflow: slots.find(slot => !slot.Fits)?.Name
    };
}
