/**
 * Vanilla DOM L1 MJ Slides Deck Viewer & Presenter controller (`MJSlideDeckController`).
 *
 * Renders all 16 canonical MJ Slide layouts with Brand Kit theming, thumbnail filmstrip,
 * live `mj-block` embed slot containers, collapsible speaker notes, keyboard navigation
 * (`ArrowLeft`/`ArrowRight`/`Home`/`End`/`Escape`), and Present mode — zero Angular or React.
 */

import {
    BRAND_KIT_CSS_VAR_KEYS,
    BuildBrandKitCssVariables,
    SanitizeMediaUrl,
    type ArtifactBackgroundStyle,
    type ArtifactBrandKitTokens,
} from '../brand/brand-kit-theme.js';
import { RenderMarkdownProseToHtml } from '../docs/doc-model.js';
import {
    AfterSlideChangeEventArgs,
    ArtifactEmbedOpenRequestedEventArgs,
    BeforeSlideChangeEventArgs,
} from '../events.js';
import {
    GetSlideLayoutClassName,
    ParseSlideDeckContent,
    type ArtifactSlideDeckModel,
    type ArtifactSlideModel,
    type ArtifactSlideRegionModel,
} from '../slides/slide-model.js';
import { MountArtifactEmbedSlot, type ArtifactEmbedDomRenderer } from './embed-fallback.js';
import { SanitizeHtmlForInlineHost } from './html-sandbox.js';

const VALID_BACKGROUND_STYLES = new Set<ArtifactBackgroundStyle>(['solid', 'gradient', 'mesh', 'accent-strip']);

export interface MJSlideDeckControllerOptions {
    Content?: string | Partial<ArtifactSlideDeckModel>;
    Title?: string;
    BrandKit?: ArtifactBrandKitTokens | null;
    ActiveSlideIndex?: number;
    ShowFilmstrip?: boolean;
    ShowSpeakerNotes?: boolean;
    PresentMode?: boolean;
    AriaLabel?: string;
    OnRenderEmbedSlot?: ArtifactEmbedDomRenderer;
    OnBeforeSlideChange?: (args: BeforeSlideChangeEventArgs) => void;
    OnAfterSlideChange?: (args: AfterSlideChangeEventArgs) => void;
    OnPresentModeChange?: (isPresenting: boolean) => void;
    OnEmbedOpenRequested?: (args: ArtifactEmbedOpenRequestedEventArgs) => void;
}

/**
 * Framework-free L1 Vanilla DOM presentation viewer for MJ Slides.
 */
export class MJSlideDeckController {
    private host: HTMLElement | null = null;
    private rootEl: HTMLDivElement | null = null;
    private options: MJSlideDeckControllerOptions;
    private deck: ArtifactSlideDeckModel;
    private activeIndex = 0;
    private presentMode = false;
    private showNotes = true;
    private lastContentKey = '';
    private lastBrandKey = '';
    private lastIncomingSlideIndex: number | undefined;
    private lastIncomingPresentMode: boolean | undefined;
    private lastIncomingShowNotes: boolean | undefined;
    private lastOptionsKey = '';
    private embedCleanups: Array<() => void> = [];
    private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
    private docEscapeHandler: ((ev: KeyboardEvent) => void) | null = null;
    private destroyed = false;

    constructor(options: MJSlideDeckControllerOptions = {}) {
        this.options = { ...options };
        this.deck = ParseSlideDeckContent(options.Content ?? '', options.Title ?? 'Untitled Presentation', options.BrandKit);
        this.activeIndex = clampSlideIndex(options.ActiveSlideIndex ?? 0, this.deck.Slides.length);
        this.presentMode = Boolean(options.PresentMode);
        this.showNotes = options.ShowSpeakerNotes !== false;
        this.lastContentKey = serializeSlideContentKey(options.Content);
        this.lastBrandKey = JSON.stringify(options.BrandKit ?? null);
        this.lastIncomingSlideIndex = options.ActiveSlideIndex;
        this.lastIncomingPresentMode = options.PresentMode;
        this.lastIncomingShowNotes = options.ShowSpeakerNotes;
        this.lastOptionsKey = this.computeOptionsKey();
    }

    public get Deck(): ArtifactSlideDeckModel {
        return this.deck;
    }

    public get ActiveIndex(): number {
        return this.activeIndex;
    }

    public get IsPresentMode(): boolean {
        return this.presentMode;
    }

    public get RootElement(): HTMLDivElement | null {
        return this.rootEl;
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public Mount(host: HTMLElement): void {
        if (this.destroyed) {
            throw new Error('Cannot mount a destroyed MJSlideDeckController.');
        }
        this.unmountInternal();
        this.host = host;

        const doc = host.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'mj-art-slides';
        root.setAttribute('data-mj-ui-layer', 'L1');
        root.setAttribute('data-mj-ui-name', 'MJSlideDeckViewer');
        root.setAttribute('role', 'region');
        root.setAttribute('aria-label', this.options.AriaLabel ?? this.deck.Title);
        root.tabIndex = 0;
        this.rootEl = root;

        this.keydownHandler = (event: KeyboardEvent): void => {
            const target = event.target as HTMLElement | null;
            // Do not hijack arrow/Home/End keys when user interacts with inputs, selects, grids, or live embeds (M15)
            if (
                event.key !== 'Escape' &&
                target &&
                target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="grid"], .mj-art-embed-body')
            ) {
                return;
            }
            switch (event.key) {
                case 'ArrowRight':
                case 'PageDown':
                    event.preventDefault();
                    this.NextSlide();
                    break;
                case 'ArrowLeft':
                case 'PageUp':
                    event.preventDefault();
                    this.PreviousSlide();
                    break;
                case 'Home':
                    event.preventDefault();
                    this.GoToSlide(0);
                    break;
                case 'End':
                    event.preventDefault();
                    this.GoToSlide(this.deck.Slides.length - 1);
                    break;
                case 'Escape':
                    if (this.presentMode) {
                        event.preventDefault();
                        this.SetPresentMode(false);
                    }
                    break;
            }
        };
        root.addEventListener('keydown', this.keydownHandler);

        // Document-level Escape handler so Present mode always exits cleanly even if focus moved off root (M15)
        this.docEscapeHandler = (event: KeyboardEvent): void => {
            if (event.key === 'Escape' && this.presentMode) {
                event.preventDefault();
                this.SetPresentMode(false);
            }
        };
        doc.addEventListener('keydown', this.docEscapeHandler);

        host.textContent = '';
        host.appendChild(root);
        this.render();
    }

    public Update(nextOptions: Partial<MJSlideDeckControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        const prevRenderer = this.options.OnRenderEmbedSlot;
        this.options = { ...this.options, ...nextOptions };

        const nextContentKey =
            nextOptions.Content !== undefined ? serializeSlideContentKey(nextOptions.Content) : this.lastContentKey;
        const nextBrandKey =
            nextOptions.BrandKit !== undefined ? JSON.stringify(nextOptions.BrandKit ?? null) : this.lastBrandKey;
        const deckChanged = nextContentKey !== this.lastContentKey || nextBrandKey !== this.lastBrandKey;
        const slideIdxPropChanged =
            nextOptions.ActiveSlideIndex !== undefined && nextOptions.ActiveSlideIndex !== this.lastIncomingSlideIndex;
        const presentPropChanged =
            nextOptions.PresentMode !== undefined && nextOptions.PresentMode !== this.lastIncomingPresentMode;
        const notesPropChanged =
            nextOptions.ShowSpeakerNotes !== undefined && nextOptions.ShowSpeakerNotes !== this.lastIncomingShowNotes;
        const nextOptionsKey = this.computeOptionsKey();
        const optionsChanged = nextOptionsKey !== this.lastOptionsKey;
        const rendererChanged = nextOptions.OnRenderEmbedSlot !== undefined && nextOptions.OnRenderEmbedSlot !== prevRenderer;

        if (!deckChanged && !slideIdxPropChanged && !presentPropChanged && !notesPropChanged && !optionsChanged && !rendererChanged) {
            return;
        }

        if (deckChanged) {
            this.lastContentKey = nextContentKey;
            this.lastBrandKey = nextBrandKey;
            this.deck = ParseSlideDeckContent(
                this.options.Content ?? '',
                this.options.Title ?? 'Untitled Presentation',
                this.options.BrandKit,
            );
            this.activeIndex = clampSlideIndex(this.activeIndex, this.deck.Slides.length);
        }
        if (slideIdxPropChanged && nextOptions.ActiveSlideIndex !== undefined) {
            this.lastIncomingSlideIndex = nextOptions.ActiveSlideIndex;
            this.activeIndex = clampSlideIndex(nextOptions.ActiveSlideIndex, this.deck.Slides.length);
        }
        if (presentPropChanged && nextOptions.PresentMode !== undefined) {
            this.lastIncomingPresentMode = nextOptions.PresentMode;
            this.presentMode = nextOptions.PresentMode;
        }
        if (notesPropChanged && nextOptions.ShowSpeakerNotes !== undefined) {
            this.lastIncomingShowNotes = nextOptions.ShowSpeakerNotes;
            this.showNotes = nextOptions.ShowSpeakerNotes;
        }
        this.lastOptionsKey = nextOptionsKey;

        if (this.rootEl) {
            this.rootEl.setAttribute('aria-label', this.options.AriaLabel ?? this.deck.Title);
            this.render();
        }
    }

    private computeOptionsKey(): string {
        return JSON.stringify({
            Title: this.options.Title ?? '',
            ShowFilmstrip: this.options.ShowFilmstrip ?? true,
            AriaLabel: this.options.AriaLabel ?? '',
        });
    }

    public GoToSlide(index: number): boolean {
        const clamped = clampSlideIndex(index, this.deck.Slides.length);
        if (clamped === this.activeIndex) {
            return false;
        }
        const targetSlide = this.deck.Slides[clamped];
        if (!targetSlide) {
            return false;
        }
        const before = new BeforeSlideChangeEventArgs(this.activeIndex, clamped, targetSlide.SlideID);
        this.options.OnBeforeSlideChange?.(before);
        if (before.Cancel) {
            return false;
        }
        this.activeIndex = clamped;
        this.render();
        this.options.OnAfterSlideChange?.(
            new AfterSlideChangeEventArgs(clamped, targetSlide.SlideID, this.deck.Slides.length),
        );
        return true;
    }

    public NextSlide(): boolean {
        return this.GoToSlide(this.activeIndex + 1);
    }

    public PreviousSlide(): boolean {
        return this.GoToSlide(this.activeIndex - 1);
    }

    public SetPresentMode(presenting: boolean): void {
        if (this.presentMode === presenting) {
            return;
        }
        this.presentMode = presenting;
        this.render();
        this.options.OnPresentModeChange?.(presenting);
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
        const doc = root.ownerDocument;
        const activeEl = doc.activeElement as HTMLElement | null;
        const restoreTestId = activeEl && root.contains(activeEl) ? activeEl.getAttribute('data-testid') : null;
        const restoreSlideId = activeEl && root.contains(activeEl) ? activeEl.getAttribute('data-slide-id') : null;

        this.cleanupEmbeds();
        root.textContent = '';
        root.classList.toggle('mj-art-slides--present', this.presentMode);

        // Clear stale Brand Kit CSS custom properties before applying next kit (M17)
        for (const key of BRAND_KIT_CSS_VAR_KEYS) {
            root.style.removeProperty(key);
        }
        const cssVars = BuildBrandKitCssVariables(this.deck.Theme);
        for (const [k, v] of Object.entries(cssVars)) {
            root.style.setProperty(k, v);
        }

        const slide = this.deck.Slides[this.activeIndex] ?? this.deck.Slides[0];
        if (!slide) {
            return;
        }

        root.appendChild(this.buildToolbar(doc, slide));

        const body = doc.createElement('div');
        body.className = 'mj-art-slides-workspace';

        if (!this.presentMode && this.options.ShowFilmstrip !== false) {
            body.appendChild(this.buildFilmstrip(doc));
        }

        const stageCol = doc.createElement('div');
        stageCol.className = 'mj-art-slides-stage-col';
        stageCol.appendChild(this.buildSlideStage(doc, slide));

        if (!this.presentMode && this.showNotes && slide.SpeakerNotes.trim().length > 0) {
            const notes = doc.createElement('section');
            notes.className = 'mj-art-slide-notes';
            notes.setAttribute('aria-label', 'Speaker notes');
            const notesLabel = doc.createElement('div');
            notesLabel.className = 'mj-art-slide-notes-label';
            notesLabel.textContent = 'Speaker Notes';
            const notesText = doc.createElement('p');
            notesText.className = 'mj-art-slide-notes-text';
            notesText.textContent = slide.SpeakerNotes;
            notes.append(notesLabel, notesText);
            stageCol.appendChild(notes);
        }

        body.appendChild(stageCol);
        root.appendChild(body);

        // Restore focus to toolbar/filmstrip control after re-render (M15, escaped selector Reg#8)
        if (restoreTestId) {
            const target = root.querySelector<HTMLElement>(`[data-testid="${cssEscapeAttr(restoreTestId)}"]`);
            if (target && !(target as HTMLButtonElement).disabled) {
                target.focus();
            } else {
                root.focus();
            }
        } else if (restoreSlideId) {
            root.querySelector<HTMLElement>(`.mj-art-slide-thumb[data-slide-id="${cssEscapeAttr(restoreSlideId)}"]`)?.focus();
        }
    }

    private buildToolbar(doc: Document, slide: ArtifactSlideModel): HTMLElement {
        const bar = doc.createElement('div');
        bar.className = 'mj-art-slides-bar';

        const left = doc.createElement('div');
        left.className = 'mj-art-slides-bar-group';
        const title = doc.createElement('strong');
        title.className = 'mj-art-slides-deck-title';
        title.textContent = this.deck.Title;
        left.appendChild(title);

        if (this.deck.Theme.BrandName || this.deck.Theme.Name) {
            const badge = doc.createElement('span');
            badge.className = 'mj-art-badge mj-art-badge--brand';
            badge.textContent = this.deck.Theme.BrandName ?? this.deck.Theme.Name;
            left.appendChild(badge);
        }

        const right = doc.createElement('div');
        right.className = 'mj-art-slides-bar-group';

        const prevBtn = doc.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'mj-art-btn mj-art-btn--sm';
        prevBtn.textContent = 'Prev';
        prevBtn.disabled = this.activeIndex <= 0;
        prevBtn.setAttribute('data-testid', 'slide-prev-btn');
        prevBtn.addEventListener('click', () => this.PreviousSlide());

        const counter = doc.createElement('span');
        counter.className = 'mj-art-slide-counter';
        counter.setAttribute('data-testid', 'slide-counter');
        counter.setAttribute('aria-live', 'polite');
        counter.textContent = `${this.activeIndex + 1} / ${this.deck.Slides.length} · ${slide.Layout}`;

        const nextBtn = doc.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'mj-art-btn mj-art-btn--sm';
        nextBtn.textContent = 'Next';
        nextBtn.disabled = this.activeIndex >= this.deck.Slides.length - 1;
        nextBtn.setAttribute('data-testid', 'slide-next-btn');
        nextBtn.addEventListener('click', () => this.NextSlide());

        const notesBtn = doc.createElement('button');
        notesBtn.type = 'button';
        notesBtn.className = 'mj-art-btn mj-art-btn--sm';
        notesBtn.setAttribute('aria-pressed', this.showNotes ? 'true' : 'false');
        notesBtn.textContent = 'Notes';
        notesBtn.addEventListener('click', () => {
            this.showNotes = !this.showNotes;
            this.render();
        });

        const presentBtn = doc.createElement('button');
        presentBtn.type = 'button';
        presentBtn.className = `mj-art-btn mj-art-btn--sm${this.presentMode ? ' mj-art-btn--primary' : ''}`;
        presentBtn.setAttribute('aria-pressed', this.presentMode ? 'true' : 'false');
        presentBtn.setAttribute('data-testid', 'slide-present-btn');
        presentBtn.textContent = this.presentMode ? 'Exit Present' : 'Present';
        presentBtn.addEventListener('click', () => this.SetPresentMode(!this.presentMode));

        right.append(prevBtn, counter, nextBtn, notesBtn, presentBtn);
        bar.append(left, right);
        return bar;
    }

    private buildFilmstrip(doc: Document): HTMLElement {
        const nav = doc.createElement('nav');
        nav.className = 'mj-art-slide-filmstrip';
        nav.setAttribute('aria-label', 'Slide filmstrip');

        this.deck.Slides.forEach((s, idx) => {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = `mj-art-slide-thumb${idx === this.activeIndex ? ' is-active' : ''}`;
            btn.setAttribute('aria-current', idx === this.activeIndex ? 'step' : 'false');
            btn.setAttribute('data-slide-id', s.SlideID);

            const num = doc.createElement('span');
            num.className = 'mj-art-slide-thumb-num';
            num.textContent = String(idx + 1);

            const labelWrap = doc.createElement('div');
            labelWrap.className = 'mj-art-slide-thumb-body';
            const title = doc.createElement('div');
            title.className = 'mj-art-slide-thumb-title';
            title.textContent = s.Title || `Slide ${idx + 1}`;
            const layout = doc.createElement('div');
            layout.className = 'mj-art-slide-thumb-layout';
            layout.textContent = s.Layout;
            labelWrap.append(title, layout);

            btn.append(num, labelWrap);
            btn.addEventListener('click', () => this.GoToSlide(idx));
            nav.appendChild(btn);
        });

        return nav;
    }

    private buildSlideStage(doc: Document, slide: ArtifactSlideModel): HTMLElement {
        const bgStyle =
            this.deck.Theme.BackgroundStyle && VALID_BACKGROUND_STYLES.has(this.deck.Theme.BackgroundStyle)
                ? this.deck.Theme.BackgroundStyle
                : 'accent-strip';
        const frame = doc.createElement('article');
        frame.className = `mj-art-slide-canvas ${GetSlideLayoutClassName(slide.Layout)} mj-art-slide-bg--${bgStyle}`;
        frame.setAttribute('data-aspect-ratio', this.deck.AspectRatio);
        frame.setAttribute('data-slide-id', slide.SlideID);
        frame.setAttribute('aria-label', `Slide ${this.activeIndex + 1}: ${slide.Title}`);

        // Master Header
        if (this.deck.Master.HeaderText || this.deck.Master.OrganizationName || this.deck.Master.LogoUrl || this.deck.Theme.LogoDataUri) {
            const masterHeader = doc.createElement('div');
            masterHeader.className = 'mj-art-slide-master-header';
            const logoUrl = SanitizeMediaUrl(this.deck.Master.LogoUrl) ?? SanitizeMediaUrl(this.deck.Theme.LogoDataUri);
            if (logoUrl) {
                const img = doc.createElement('img');
                img.src = logoUrl;
                img.alt = this.deck.Master.OrganizationName ? `${this.deck.Master.OrganizationName} logo` : 'Brand logo';
                img.className = 'mj-art-brand-logo';
                masterHeader.appendChild(img);
            }
            const headerLabel = doc.createElement('span');
            headerLabel.textContent = this.deck.Master.HeaderText || this.deck.Master.OrganizationName || '';
            masterHeader.appendChild(headerLabel);
            frame.appendChild(masterHeader);
        }

        // Slide Title & Subtitle
        const headingBlock = doc.createElement('div');
        headingBlock.className = 'mj-art-slide-heading';
        const h2 = doc.createElement('h2');
        h2.className = 'mj-art-slide-title';
        h2.textContent = slide.Title;
        headingBlock.appendChild(h2);
        if (slide.Subtitle) {
            const sub = doc.createElement('p');
            sub.className = 'mj-art-slide-subtitle';
            sub.textContent = slide.Subtitle;
            headingBlock.appendChild(sub);
        }
        frame.appendChild(headingBlock);

        // Regions Grid
        if (slide.Regions.length > 0) {
            const grid = doc.createElement('div');
            grid.className = 'mj-art-slide-regions';
            for (const region of slide.Regions) {
                grid.appendChild(this.buildRegionEl(doc, region));
            }
            frame.appendChild(grid);
        }

        // Master Footer
        const footer = doc.createElement('div');
        footer.className = 'mj-art-slide-master-footer';
        const footerLeft = doc.createElement('span');
        footerLeft.textContent = this.deck.Master.FooterText || this.deck.Master.LegalFooterText || this.deck.Master.OrganizationName || '';
        const footerRight = doc.createElement('span');
        footerRight.textContent = this.deck.Master.ShowSlideNumbers
            ? `${this.activeIndex + 1} / ${this.deck.Slides.length}`
            : '';
        footer.append(footerLeft, footerRight);
        frame.appendChild(footer);

        return frame;
    }

    private buildRegionEl(doc: Document, region: ArtifactSlideRegionModel): HTMLElement {
        const card = doc.createElement('div');
        card.className = `mj-art-slide-region mj-art-slide-region--${region.Kind}`;
        card.setAttribute('data-region-id', region.RegionID);

        if (region.Kind === 'mj-block' && region.BlockSpec) {
            const cleanup = MountArtifactEmbedSlot(card, region.BlockSpec, {
                HostRenderer: this.options.OnRenderEmbedSlot,
                OnOpenRequested: (req) => {
                    this.options.OnEmbedOpenRequested?.(new ArtifactEmbedOpenRequestedEventArgs(req));
                },
            });
            this.embedCleanups.push(cleanup);
            return card;
        }

        if (region.Kind === 'big-number') {
            const val = doc.createElement('div');
            val.className = 'mj-art-bignum-value';
            val.textContent = region.BigNumberValue || region.MarkdownContent;
            const lbl = doc.createElement('div');
            lbl.className = 'mj-art-bignum-label';
            lbl.textContent = region.BigNumberLabel || region.Label;
            card.append(val, lbl);
            if (region.BigNumberDelta) {
                const delta = doc.createElement('span');
                delta.className = 'mj-art-bignum-delta';
                delta.textContent = region.BigNumberDelta;
                card.appendChild(delta);
            }
            return card;
        }

        if (region.Kind === 'quote') {
            const bq = doc.createElement('blockquote');
            bq.className = 'mj-art-quote';
            bq.textContent = region.MarkdownContent;
            card.appendChild(bq);
            if (region.QuoteAttribution) {
                const cite = doc.createElement('cite');
                cite.className = 'mj-art-quote-cite';
                cite.textContent = `— ${region.QuoteAttribution}`;
                card.appendChild(cite);
            }
            return card;
        }

        if (region.Kind === 'image') {
            const safeImg = SanitizeMediaUrl(region.ImageUrl);
            if (safeImg) {
                const img = doc.createElement('img');
                img.src = safeImg;
                img.alt = region.ImageAlt || region.Label;
                img.className = 'mj-art-slide-image';
                card.appendChild(img);
                return card;
            }
        }

        if (region.Kind === 'callout') {
            card.setAttribute('data-callout-tone', region.CalloutTone ?? 'NOTE');
        }

        const prose = doc.createElement('div');
        prose.className = 'mj-art-doc-prose';
        const rawHtml = RenderMarkdownProseToHtml(region.MarkdownContent);
        prose.innerHTML = SanitizeHtmlForInlineHost(rawHtml);
        card.appendChild(prose);
        return card;
    }

    private cleanupEmbeds(): void {
        while (this.embedCleanups.length > 0) {
            const fn = this.embedCleanups.pop();
            try {
                fn?.();
            } catch {
                // Isolate throwing embed cleanup so remaining cleanups & re-renders always finish (M13)
            }
        }
    }

    private unmountInternal(): void {
        this.cleanupEmbeds();
        if (this.rootEl && this.keydownHandler) {
            this.rootEl.removeEventListener('keydown', this.keydownHandler);
        }
        if (this.rootEl && this.docEscapeHandler) {
            this.rootEl.ownerDocument.removeEventListener('keydown', this.docEscapeHandler);
        }
        this.keydownHandler = null;
        this.docEscapeHandler = null;
        if (this.host) {
            this.host.textContent = '';
        }
        this.host = null;
        this.rootEl = null;
    }
}

function clampSlideIndex(index: number, count: number): number {
    if (count <= 0) return 0;
    return Math.max(0, Math.min(count - 1, Math.floor(index)));
}

function cssEscapeAttr(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function serializeSlideContentKey(content: string | Partial<ArtifactSlideDeckModel> | undefined): string {
    if (content === undefined) return '';
    if (typeof content === 'string') return `s:${content}`;
    try {
        return `o:${JSON.stringify(content)}`;
    } catch {
        return `o:${String(content)}`;
    }
}
