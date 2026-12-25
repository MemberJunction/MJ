/**
 * Vanilla DOM L1 MJ Docs Viewer controller (`MJDocViewerController`).
 *
 * Renders MJ Docs Markdown with Brand Kit theme variables, clickable hierarchical outline
 * sidebar, sanitized GFM prose & callouts, word-count/reading-time metadata bar, and live
 * `:::mj-block` embed slot containers — with zero Angular or React dependencies.
 */

import {
    BuildBrandKitCssVariables,
    SanitizeMediaUrl,
    type ArtifactBrandKitTokens,
} from '../brand/brand-kit-theme.js';
import {
    ParseArtifactDoc,
    RenderMarkdownProseToHtml,
    type ArtifactDocModel,
    type ArtifactDocOutlineItem,
} from '../docs/doc-model.js';
import {
    AfterHeadingNavigateEventArgs,
    ArtifactEmbedOpenRequestedEventArgs,
    BeforeHeadingNavigateEventArgs,
} from '../events.js';
import { MountArtifactEmbedSlot, type ArtifactEmbedDomRenderer } from './embed-fallback.js';
import { SanitizeHtmlForSandboxedFrame } from './html-sandbox.js';

export interface MJDocViewerControllerOptions {
    Markdown?: string;
    Title?: string;
    BrandKit?: ArtifactBrandKitTokens | null;
    ShowOutline?: boolean;
    ShowHeader?: boolean;
    AriaLabel?: string;
    OnRenderEmbedSlot?: ArtifactEmbedDomRenderer;
    OnBeforeHeadingNavigate?: (args: BeforeHeadingNavigateEventArgs) => void;
    OnAfterHeadingNavigate?: (args: AfterHeadingNavigateEventArgs) => void;
    OnEmbedOpenRequested?: (args: ArtifactEmbedOpenRequestedEventArgs) => void;
}

/**
 * Framework-free L1 Vanilla DOM viewer controller for MJ Docs.
 */
export class MJDocViewerController {
    private host: HTMLElement | null = null;
    private rootEl: HTMLDivElement | null = null;
    private options: MJDocViewerControllerOptions;
    private model: ArtifactDocModel;
    private activeHeadingSlug: string | null = null;
    private embedCleanups: Array<() => void> = [];
    private destroyed = false;

    constructor(options: MJDocViewerControllerOptions = {}) {
        this.options = { ...options };
        this.model = ParseArtifactDoc(options.Markdown ?? '', options.Title ?? 'Untitled Document');
    }

    public get Model(): ArtifactDocModel {
        return this.model;
    }

    public get RootElement(): HTMLDivElement | null {
        return this.rootEl;
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public Mount(host: HTMLElement): void {
        if (this.destroyed) {
            throw new Error('Cannot mount a destroyed MJDocViewerController.');
        }
        this.unmountInternal();
        this.host = host;

        const doc = host.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'mj-art-doc';
        root.setAttribute('data-mj-ui-layer', 'L1');
        root.setAttribute('data-mj-ui-name', 'MJDocViewer');
        root.setAttribute('role', 'region');
        root.setAttribute('aria-label', this.options.AriaLabel ?? this.model.Title);
        this.rootEl = root;

        host.textContent = '';
        host.appendChild(root);
        this.render();
    }

    public Update(nextOptions: Partial<MJDocViewerControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        this.options = { ...this.options, ...nextOptions };
        this.model = ParseArtifactDoc(this.options.Markdown ?? '', this.options.Title ?? 'Untitled Document');
        if (this.rootEl) {
            this.rootEl.setAttribute('aria-label', this.options.AriaLabel ?? this.model.Title);
            this.render();
        }
    }

    public NavigateToHeading(slug: string): boolean {
        const item = this.model.Outline.find((h) => h.Slug === slug);
        if (!item) {
            return false;
        }
        const before = new BeforeHeadingNavigateEventArgs(item.Slug, item.Text, item.Level);
        this.options.OnBeforeHeadingNavigate?.(before);
        if (before.Cancel) {
            return false;
        }
        this.activeHeadingSlug = item.Slug;
        this.syncActiveOutlineButton();

        const targetHeading = this.rootEl?.querySelector<HTMLElement>(`[data-doc-heading-slug="${cssEscapeAttr(item.Slug)}"]`);
        if (targetHeading && typeof targetHeading.scrollIntoView === 'function') {
            targetHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        this.options.OnAfterHeadingNavigate?.(new AfterHeadingNavigateEventArgs(item.Slug, item.Text, item.Level));
        return true;
    }

    public Destroy(): void {
        this.unmountInternal();
        this.destroyed = true;
    }

    private render(): void {
        const root = this.rootEl;
        if (!root) {
            return;
        }
        this.cleanupEmbeds();
        const doc = root.ownerDocument;
        root.textContent = '';

        // Apply Brand Kit CSS custom properties
        const cssVars = BuildBrandKitCssVariables(this.options.BrandKit);
        for (const [k, v] of Object.entries(cssVars)) {
            root.style.setProperty(k, v);
        }

        if (this.options.ShowHeader !== false) {
            root.appendChild(this.buildHeader(doc));
        }

        const shell = doc.createElement('div');
        shell.className = 'mj-art-doc-shell';

        const showOutline = this.options.ShowOutline !== false && this.model.Outline.length > 0;
        if (showOutline) {
            shell.appendChild(this.buildOutlineSidebar(doc, this.model.Outline));
        }

        const article = doc.createElement('article');
        article.className = 'mj-art-doc-body';

        let headingCursor = 0;
        for (const segment of this.model.Segments) {
            if (segment.Kind === 'markdown') {
                const rawHtml = RenderMarkdownProseToHtml(segment.Markdown);
                const cleanHtml = SanitizeHtmlForSandboxedFrame(rawHtml);
                const wrapper = doc.createElement('div');
                wrapper.className = 'mj-art-doc-prose';
                wrapper.innerHTML = cleanHtml;
                // Tag rendered headings with deterministic slugs matching the L0 outline
                const headings = wrapper.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6');
                headings.forEach((hEl) => {
                    const outlineItem = this.model.Outline[headingCursor];
                    if (outlineItem) {
                        hEl.setAttribute('data-doc-heading-slug', outlineItem.Slug);
                        hEl.id = `mj-doc-${outlineItem.Slug}`;
                        headingCursor += 1;
                    }
                });
                article.appendChild(wrapper);
            } else {
                const cleanup = MountArtifactEmbedSlot(article, segment.Block, {
                    HostRenderer: this.options.OnRenderEmbedSlot,
                    OnOpenRequested: (req) => {
                        this.options.OnEmbedOpenRequested?.(new ArtifactEmbedOpenRequestedEventArgs(req));
                    },
                });
                this.embedCleanups.push(cleanup);
            }
        }

        if (this.options.BrandKit?.LegalFooterText) {
            const footer = doc.createElement('footer');
            footer.className = 'mj-art-doc-footer';
            footer.textContent = this.options.BrandKit.LegalFooterText;
            article.appendChild(footer);
        }

        shell.appendChild(article);
        root.appendChild(shell);
    }

    private buildHeader(doc: Document): HTMLElement {
        const header = doc.createElement('div');
        header.className = 'mj-art-doc-header';

        const brandWrap = doc.createElement('div');
        brandWrap.className = 'mj-art-doc-header-left';

        const logoSrc = SanitizeMediaUrl(this.options.BrandKit?.LogoDataUri ?? this.options.BrandKit?.LogoUrl);
        if (logoSrc) {
            const img = doc.createElement('img');
            img.src = logoSrc;
            img.alt = this.options.BrandKit?.BrandName ? `${this.options.BrandKit.BrandName} logo` : 'Brand logo';
            img.className = 'mj-art-brand-logo';
            brandWrap.appendChild(img);
        }

        const titleWrap = doc.createElement('div');
        const title = doc.createElement('div');
        title.className = 'mj-art-doc-title';
        title.textContent = this.model.Title;
        titleWrap.appendChild(title);

        if (this.options.BrandKit?.BrandName) {
            const brandTag = doc.createElement('span');
            brandTag.className = 'mj-art-badge mj-art-badge--brand';
            brandTag.textContent = this.options.BrandKit.BrandName;
            titleWrap.appendChild(brandTag);
        }
        brandWrap.appendChild(titleWrap);

        const stats = doc.createElement('div');
        stats.className = 'mj-art-doc-stats';
        const { WordCount, ReadingTimeMinutes, LiveBlockCount } = this.model.Stats;
        stats.textContent = `${WordCount} words · ${ReadingTimeMinutes} min read${LiveBlockCount > 0 ? ` · ${LiveBlockCount} live block${LiveBlockCount === 1 ? '' : 's'}` : ''}`;

        header.append(brandWrap, stats);
        return header;
    }

    private buildOutlineSidebar(doc: Document, outline: readonly ArtifactDocOutlineItem[]): HTMLElement {
        const nav = doc.createElement('nav');
        nav.className = 'mj-art-doc-outline';
        nav.setAttribute('aria-label', 'Document outline');

        const heading = doc.createElement('div');
        heading.className = 'mj-art-outline-heading';
        heading.textContent = 'Outline';
        nav.appendChild(heading);

        const list = doc.createElement('ul');
        list.className = 'mj-art-outline-list';

        for (const item of outline) {
            const li = doc.createElement('li');
            li.className = `mj-art-outline-item mj-art-outline-level-${item.Level}`;
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = `mj-art-outline-btn${this.activeHeadingSlug === item.Slug ? ' is-active' : ''}`;
            btn.setAttribute('data-outline-slug', item.Slug);
            btn.textContent = item.Text;
            btn.addEventListener('click', () => {
                this.NavigateToHeading(item.Slug);
            });
            li.appendChild(btn);
            list.appendChild(li);
        }

        nav.appendChild(list);
        return nav;
    }

    private syncActiveOutlineButton(): void {
        if (!this.rootEl) {
            return;
        }
        const btns = this.rootEl.querySelectorAll<HTMLButtonElement>('.mj-art-outline-btn');
        btns.forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-outline-slug') === this.activeHeadingSlug);
        });
    }

    private cleanupEmbeds(): void {
        while (this.embedCleanups.length > 0) {
            const fn = this.embedCleanups.pop();
            fn?.();
        }
    }

    private unmountInternal(): void {
        this.cleanupEmbeds();
        if (this.host) {
            this.host.textContent = '';
        }
        this.host = null;
        this.rootEl = null;
    }
}

function cssEscapeAttr(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
