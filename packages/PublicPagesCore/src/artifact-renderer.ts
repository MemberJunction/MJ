import type {
    ArtifactDocumentSection, ArtifactEmbedProps, ArtifactMediaRenderSpec, ArtifactRenderModel,
    ArtifactSlideRenderSpec, ArtifactTableRenderSpec, PageMediaPlayback
} from './artifact-policy.js';
import { EscapeAttribute, EscapeHtml, SanitizeUrl } from './escape.js';
import { SanitizeRichTextHtml } from './html-sanitizer.js';
import { RenderMarkdownToHtml } from './markdown.js';

export interface RenderedArtifact {
    Html: string;
    HasSlides: boolean;
    HasMedia: boolean;
}

type PublicModel = Exclude<ArtifactRenderModel, { Audience: 'Authenticated' }>;

function plain(html: string): RenderedArtifact {
    return { Html: html, HasSlides: false, HasMedia: false };
}

function unavailable(): RenderedArtifact {
    return plain('<p class="mjp-artifact-unavailable">This embedded content is currently unavailable.</p>');
}

/** No origins, dot segments, escapes, auth tokens or arbitrary query parameters. */
export function IsPageArtifactMediaPath(path: string): boolean {
    return typeof path === 'string' && /^\/pages\/_media\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?:\?asset=[A-Za-z0-9_:.-]+)?$/.test(path);
}

function explorerLink(url?: string): string {
    if (!url || !/^(?:https?:\/\/|\/(?!\/))/i.test(url)) return '';
    const safe = SanitizeUrl(url, { AllowContactSchemes: false });
    return safe ? `<a class="mjp-artifact-open" href="${EscapeAttribute(safe)}" rel="noopener noreferrer">Open in MemberJunction</a>` : '';
}

function renderMedia(media: ArtifactMediaRenderSpec, playback?: PageMediaPlayback, alt?: string): string {
    const { Kind: kind, Url: url, ContentType: mime } = media;
    if (!IsPageArtifactMediaPath(url)) return '';
    const src = EscapeAttribute(url);
    if (kind === 'Image') {
        return `<img src="${src}" alt="${EscapeAttribute(alt ?? media.AltText ?? '')}" loading="lazy" decoding="async">`;
    }
    if (kind !== 'Video' && kind !== 'Audio') return '';
    const video = kind === 'Video';
    const tag = video ? 'video' : 'audio';
    if (typeof mime !== 'string' || !mime.startsWith(tag + '/') || !/^(video|audio)\/[a-z0-9.+-]+$/i.test(mime)) return '';
    const settings = { ...media.Playback, ...playback };
    const attrs = [
        video || settings.AutoplayMuted === true ? 'playsinline' : '',
        settings.ShowControls === false ? '' : 'controls',
        settings.AutoplayMuted === true ? 'autoplay muted' : '',
        settings.Loop === true ? 'loop' : '',
        video && media.PosterUrl && IsPageArtifactMediaPath(media.PosterUrl) ? `poster="${EscapeAttribute(media.PosterUrl)}"` : '',
        `class="mjp-artifact-${tag}"`
    ];
    return `<${tag} ${attrs.filter(Boolean).join(' ')}><source src="${src}" type="${EscapeAttribute(mime)}"></${tag}>`;
}

function renderTable(table: ArtifactTableRenderSpec): string {
    const caption = table.Caption ? `<caption>${EscapeHtml(table.Caption)}</caption>` : '';
    const headers = table.Headers.map(name => `<th scope="col">${EscapeHtml(name)}</th>`).join('');
    const rows = table.Rows.map(row => {
        if (row.length !== table.Headers.length) throw new Error('Invalid projected table width.');
        return '<tr>' + row.map(value => `<td>${EscapeHtml(value)}</td>`).join('') + '</tr>';
    });
    return `<div class="mjp-artifact-scroll"><table class="mjp-artifact-table">${caption}<thead><tr>${headers}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function renderSection(section: ArtifactDocumentSection, state: RenderedArtifact, playback: PageMediaPlayback): string {
    switch (section.Kind) {
        // Only explicit media DTOs may load images. Remove img tags from the sanitizer's canonical output.
        case 'Html': return SanitizeRichTextHtml(section.Html).replace(/<img\b[^>]*>/gi, '');
        case 'Markdown': return RenderMarkdownToHtml(section.Markdown).replace(/<img\b[^>]*>/gi, '');
        case 'Table': return renderTable(section.Table);
        case 'Media': {
            const html = renderMedia(section.Media, playback);
            if (!html) return unavailable().Html;
            state.HasMedia = true;
            return html;
        }
        default: return unavailable().Html;
    }
}

function renderSlide(slide: ArtifactSlideRenderSpec, state: RenderedArtifact, playback: PageMediaPlayback): string {
    const items = slide.Items.map(item => {
        const { X, Y, Width, Height } = item;
        if (![X, Y, Width, Height].every(n => Number.isFinite(n) && n >= 0 && n <= 100) ||
            !Width || !Height || X + Width > 100 || Y + Height > 100) return '';
        const style = `left:${X}%;top:${Y}%;width:${Width}%;height:${Height}%`;
        return `<div class="mjp-artifact-item" style="${style}">${renderSection(item, state, playback)}</div>`;
    }).join('');
    const ratio = slide.AspectRatio === '4:3' ? '4/3' : '16/9';
    const label = slide.Title ? ` aria-label="${EscapeAttribute(slide.Title)}"` : '';
    return `<article class="mjp-artifact-slide"${label} style="aspect-ratio:${ratio}">${items}</article>`;
}

function renderContent(model: PublicModel, props: ArtifactEmbedProps | undefined, state: RenderedArtifact): string {
    const playback = { ...model.MediaPlayback, ...props?.MediaPlayback };
    switch (model.Kind) {
        case 'Document': return model.Sections.map(part => renderSection(part, state, playback)).join('');
        case 'Sheet': return model.Tables.map(renderTable).join('');
        case 'Slides':
            state.HasSlides = model.Slides.length > 0;
            return model.Slides.map(slide => renderSlide(slide, state, playback)).join('');
        case 'Whiteboard': case 'Diagram': case 'Image': case 'Audio': case 'Video': {
            const expected = model.Kind === 'Whiteboard' || model.Kind === 'Diagram' ? 'Image' : model.Kind;
            if (model.Media.Kind !== expected) return '';
            const html = renderMedia(model.Media, playback, props?.AltText);
            state.HasMedia = !!html;
            return html;
        }
        default: return '';
    }
}

function frame(model: PublicModel, props: ArtifactEmbedProps | undefined, content: string): string {
    const requested = props?.EmbedChrome ?? model.EmbedChrome;
    const chrome = requested === 'minimal' || requested === 'full' ? requested : 'content-only';
    const open = model.Audience === 'Both' ? explorerLink(model.ExplorerArtifactUrl) : '';
    const notice = model.UnverifiedSnapshot === true ? '<p class="mjp-artifact-warning" role="note">Unverified snapshot</p>' : '';
    let header = '';
    if (chrome !== 'content-only') {
        const mode = props?.SnapshotPolicy?.Mode ?? model.SnapshotPolicy?.Mode ?? 'Frozen';
        const timestamp = model.CapturedAt ? ' · ' + EscapeHtml(model.CapturedAt) : '';
        const pill = chrome === 'full' ? `<span class="mjp-artifact-pill">${EscapeHtml(mode)}${timestamp}</span>` : '';
        const title = EscapeHtml(props?.Title ?? model.Title);
        header = `<header class="mjp-artifact-header"><span class="mjp-artifact-badge">${EscapeHtml(model.Kind)}</span><strong>${title}</strong>${pill}${open}</header>`;
    }
    const footer = chrome === 'content-only' && open ? `<footer>${open}</footer>` : '';
    return `<div class="mjp-artifact mjp-artifact-chrome-${chrome}">${header}${notice}${content}${footer}</div>`;
}

/** Render only host-prepared data. No viewer, formula evaluator or live data source runs here. */
export function RenderArtifactModel(model?: ArtifactRenderModel | null, props?: ArtifactEmbedProps): RenderedArtifact {
    if (!model || model.Verified !== true || model.Withdrawn || (props && props.Audience !== model.Audience)) return unavailable();
    if (model.Audience === 'Authenticated') {
        const link = explorerLink(model.ExplorerArtifactUrl);
        return link ? plain(link) : unavailable();
    }
    if (model.Audience !== 'Public' && model.Audience !== 'Both') return unavailable();
    try {
        const state = plain('');
        const content = renderContent(model, props, state);
        if (!content) return unavailable();
        state.Html = frame(model, props, content);
        return state;
    } catch {
        return unavailable();
    }
}
