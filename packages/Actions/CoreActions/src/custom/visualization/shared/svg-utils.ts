/**
 * @fileoverview Utility functions for SVG creation, manipulation, and sanitization.
 * These utilities provide security, consistency, and convenience for all visualization actions.
 *
 * @module @memberjunction/actions-core/visualization
 * @since 2.107.0
 */

import { JSDOM } from 'jsdom';
import createDOMPurify, { type DOMPurify } from 'dompurify';
import { ViewBox, Accessibility, Palette } from './svg-types';

/**
 * Utility class for SVG operations
 */
export class SVGUtils {
    /**
     * Creates a base SVG element with proper namespace and dimensions
     *
     * @param width - SVG width in pixels
     * @param height - SVG height in pixels
     * @param idPrefix - Optional ID prefix for the root SVG element
     * @returns JSDOM Document containing the SVG
     */
    static CreateSVG(width: number, height: number, idPrefix?: string): Document {
        const svgId = idPrefix ? ` id="${idPrefix}-root"` : '';
        const dom = new JSDOM(`<svg xmlns="http://www.w3.org/2000/svg"
                                     width="${width}"
                                     height="${height}"
                                     viewBox="0 0 ${width} ${height}"${svgId}
                                ></svg>`);
        return dom.window.document;
    }

    /** @deprecated Use {@link CreateSVG}. */
    static createSVG(width: number, height: number, idPrefix?: string): Document {
        return this.CreateSVG(width, height, idPrefix);
    }

    /**
     * Sanitizes text content to prevent XSS attacks
     *
     * @param text - Raw text content
     * @returns HTML-safe text
     */
    static SanitizeText(text: string): string {
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    /** @deprecated Use {@link SanitizeText}. */
    static sanitizeText(text: string): string {
        return this.SanitizeText(text);
    }

    /**
     * Sanitizes an SVG string with DOMPurify (SVG and HTML profiles, plus `<use>`), which removes
     * scripts, event handlers and `javascript:` links. Every chart, diagram and visualization
     * action's output goes through this. Deviations from DOMPurify's defaults:
     * - `dominant-baseline` and `pointer-events` are kept; DOMPurify's list lacks them, and
     *   chart, network and Mermaid output use them to center text and to route tooltip clicks.
     * - SANITIZE_DOM off: it would drop ids that collide with document properties (`title`,
     *   `name`, ...), and diagram node ids come from the caller. Nothing reads globals off
     *   `window` by element id here, so DOM clobbering has no effect.
     * - A hook empties `href` unless it starts with `#` or `mailto:`, and `xlink:href` unless
     *   it starts with `#` or `data:`.
     * Throws when DOMPurify reports it is unsupported in this environment, since it would
     * otherwise return its input unchanged.
     *
     * @param svgString - Raw SVG XML string
     * @returns Sanitized SVG string
     */
    static SanitizeSVG(svgString: string): string {
        return this.getSvgPurifier().sanitize(svgString, {
            USE_PROFILES: { html: true, svg: true, svgFilters: true },
            ADD_TAGS: ['use'],
            ADD_ATTR: ['dominant-baseline', 'pointer-events'],
            SANITIZE_DOM: false,
        });
    }

    private static svgPurifier: DOMPurify | null = null;

    /**
     * DOMPurify bound to a jsdom window, created once, with a hook that empties every `href`
     * not starting with `#` or `mailto:` and every `xlink:href` not starting with `#` or `data:`.
     */
    private static getSvgPurifier(): DOMPurify {
        if (!this.svgPurifier) {
            const purifier = createDOMPurify(new JSDOM('').window as unknown as Window & typeof globalThis);
            if (!purifier.isSupported) {
                throw new Error('SVGUtils.SanitizeSVG: DOMPurify is not supported in this environment');
            }
            purifier.addHook('afterSanitizeAttributes', (node: Element) => {
                for (const name of ['href', 'xlink:href']) {
                    const value = node.getAttribute(name);
                    if (value === null) continue;
                    const allowed = name === 'href' ? /^(#|mailto:)/i : /^(#|data:)/i;
                    if (!allowed.test(value.trim())) node.setAttribute(name, '');
                }
            });
            this.svgPurifier = purifier;
        }
        return this.svgPurifier;
    }

    /** @deprecated Use {@link SanitizeSVG}. */
    static sanitizeSVG(svgString: string): string {
        return this.SanitizeSVG(svgString);
    }

    /**
     * Generates a unique ID with prefix and timestamp
     *
     * @param prefix - ID prefix (e.g., 'flow', 'node')
     * @param index - Index or identifier
     * @returns Unique ID string
     */
    static GenerateId(prefix: string, index: number | string): string {
        return `${prefix}-${index}-${Date.now()}`;
    }

    /** @deprecated Use {@link GenerateId}. */
    static generateId(prefix: string, index: number | string): string {
        return this.GenerateId(prefix, index);
    }

    /**
     * Adds accessibility elements to SVG root
     *
     * @param svg - SVG element to enhance
     * @param a11y - Accessibility configuration
     */
    static AddA11y(svg: SVGElement, a11y: Accessibility): void {
        if (!a11y) return;

        const doc = svg.ownerDocument;
        const ns = svg.namespaceURI;

        // Add title
        if (a11y.title) {
            const title = doc.createElementNS(ns, 'title');
            title.textContent = a11y.title;
            svg.insertBefore(title, svg.firstChild);
        }

        // Add description
        if (a11y.desc) {
            const desc = doc.createElementNS(ns, 'desc');
            desc.textContent = a11y.desc;
            // Insert after title if it exists
            const titleEl = svg.querySelector('title');
            if (titleEl && titleEl.nextSibling) {
                svg.insertBefore(desc, titleEl.nextSibling);
            } else {
                svg.insertBefore(desc, svg.firstChild);
            }
        }

        // Set ARIA role
        if (a11y.ariaRole) {
            svg.setAttribute('role', a11y.ariaRole);
        }
    }

    /** @deprecated Use {@link AddA11y}. */
    static addA11y(svg: SVGElement, a11y: Accessibility): void {
        return this.AddA11y(svg, a11y);
    }

    /**
     * Injects inline CSS styles into SVG
     *
     * @param svg - SVG element
     * @param css - CSS string to inject
     */
    static AddStyles(svg: SVGElement, css: string): void {
        const doc = svg.ownerDocument;
        const ns = svg.namespaceURI;

        const style = doc.createElementNS(ns, 'style');
        style.textContent = css;

        // Insert style after title/desc but before content
        const lastMetaElement = Array.from(svg.children).find(
            (el) => el.tagName === 'desc' || el.tagName === 'title'
        );

        if (lastMetaElement && lastMetaElement.nextSibling) {
            svg.insertBefore(style, lastMetaElement.nextSibling);
        } else {
            svg.insertBefore(style, svg.firstChild);
        }
    }

    /** @deprecated Use {@link AddStyles}. */
    static addStyles(svg: SVGElement, css: string): void {
        return this.AddStyles(svg, css);
    }

    /**
     * Calculates viewBox with padding applied
     *
     * @param viewBox - ViewBox configuration
     * @returns Padding-adjusted dimensions and offsets
     */
    static CalculateViewBox(viewBox: ViewBox): {
        x: number;
        y: number;
        width: number;
        height: number;
        contentWidth: number;
        contentHeight: number;
    } {
        let top = 0,
            right = 0,
            bottom = 0,
            left = 0;

        if (viewBox.padding !== undefined) {
            if (typeof viewBox.padding === 'number') {
                top = right = bottom = left = viewBox.padding;
            } else {
                top = viewBox.padding.top || 0;
                right = viewBox.padding.right || 0;
                bottom = viewBox.padding.bottom || 0;
                left = viewBox.padding.left || 0;
            }
        }

        return {
            x: left,
            y: top,
            width: viewBox.width,
            height: viewBox.height,
            contentWidth: viewBox.width - left - right,
            contentHeight: viewBox.height - top - bottom,
        };
    }

    /** @deprecated Use {@link CalculateViewBox}. */
    static calculateViewBox(viewBox: ViewBox): {
        x: number;
        y: number;
        width: number;
        height: number;
        contentWidth: number;
        contentHeight: number;
    } {
        return this.CalculateViewBox(viewBox);
    }

    /**
     * Fits an SVG's `viewBox`, `width`, and `height` to the laid-out content bounds with padding
     * and optional top title headroom so nodes and labels are never clipped or overlapped.
     */
    static FitViewBox(
        svg: SVGElement,
        bounds: { minX: number; minY: number; maxX: number; maxY: number },
        options?: {
            padding?: number;
            title?: string;
            font?: { family: string; size: number };
            titleColor?: string;
            minWidth?: number;
            minHeight?: number;
        }
    ): { x: number; y: number; width: number; height: number } {
        const pad = options?.padding ?? 36;
        const title = options?.title?.trim() || '';
        const titleHeadroom = title ? 40 : 0;

        const hasFiniteBounds =
            Number.isFinite(bounds.minX) &&
            Number.isFinite(bounds.minY) &&
            Number.isFinite(bounds.maxX) &&
            Number.isFinite(bounds.maxY) &&
            bounds.maxX >= bounds.minX &&
            bounds.maxY >= bounds.minY;

        let x = hasFiniteBounds ? Math.floor(bounds.minX - pad) : 0;
        let y = hasFiniteBounds ? Math.floor(bounds.minY - pad - titleHeadroom) : 0;
        let width = hasFiniteBounds ? Math.ceil(bounds.maxX - bounds.minX + pad * 2) : (options?.minWidth ?? 400);
        let height = hasFiniteBounds
            ? Math.ceil(bounds.maxY - bounds.minY + pad * 2 + titleHeadroom)
            : (options?.minHeight ?? 300);

        if (options?.minWidth && width < options.minWidth) {
            const extra = (options.minWidth - width) / 2;
            x = Math.floor(x - extra);
            width = options.minWidth;
        }
        if (options?.minHeight && height < options.minHeight) {
            const extra = (options.minHeight - height) / 2;
            y = Math.floor(y - extra);
            height = options.minHeight;
        }

        width = Math.max(100, width);
        height = Math.max(100, height);

        if (!svg.getAttribute('width')) {
            svg.setAttribute('width', String(width));
        }
        if (!svg.getAttribute('height')) {
            svg.setAttribute('height', String(height));
        }
        svg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);

        if (title) {
            const doc = svg.ownerDocument;
            const ns = svg.namespaceURI!;
            const text = doc.createElementNS(ns, 'text');
            text.setAttribute('x', String(x + width / 2));
            text.setAttribute('y', String(y + 26));
            text.setAttribute('text-anchor', 'middle');
            text.setAttribute('font-family', options?.font?.family || 'Inter, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Arial, sans-serif');
            text.setAttribute('font-size', String((options?.font?.size ?? 14) + 4));
            text.setAttribute('font-weight', 'bold');
            if (options?.titleColor) {
                text.setAttribute('fill', options.titleColor);
            }
            text.textContent = title;
            svg.appendChild(text);
        }

        return { x, y, width, height };
    }

    /**
     * Creates a <defs> element if it doesn't exist in SVG
     *
     * @param svg - SVG element
     * @returns The defs element (existing or newly created)
     */
    static GetOrCreateDefs(svg: SVGElement): SVGDefsElement {
        let defs = svg.querySelector('defs');
        if (!defs) {
            defs = svg.ownerDocument.createElementNS(svg.namespaceURI, 'defs') as SVGDefsElement;
            svg.insertBefore(defs, svg.firstChild);
        }
        return defs;
    }

    /** @deprecated Use {@link GetOrCreateDefs}. */
    static getOrCreateDefs(svg: SVGElement): SVGDefsElement {
        return this.GetOrCreateDefs(svg);
    }

    /**
     * Adds an arrowhead marker definition to SVG
     *
     * @param svg - SVG element
     * @param id - Marker ID
     * @param color - Arrow color
     * @returns Marker ID for use in marker-end attribute
     */
    static AddArrowMarker(svg: SVGElement, id: string, color: string = '#000'): string {
        const defs = this.GetOrCreateDefs(svg);
        const doc = svg.ownerDocument;
        const ns = svg.namespaceURI;

        // Check if marker already exists
        if (defs.querySelector(`#${id}`)) {
            return `url(#${id})`;
        }

        const marker = doc.createElementNS(ns, 'marker');
        marker.setAttribute('id', id);
        marker.setAttribute('markerWidth', '10');
        marker.setAttribute('markerHeight', '10');
        marker.setAttribute('refX', '9');
        marker.setAttribute('refY', '3');
        marker.setAttribute('orient', 'auto');
        marker.setAttribute('markerUnits', 'strokeWidth');

        const path = doc.createElementNS(ns, 'path');
        path.setAttribute('d', 'M0,0 L0,6 L9,3 z');
        path.setAttribute('fill', color);

        marker.appendChild(path);
        defs.appendChild(marker);

        return `url(#${id})`;
    }

    /** @deprecated Use {@link AddArrowMarker}. */
    static addArrowMarker(svg: SVGElement, id: string, color: string = '#000'): string {
        return this.AddArrowMarker(svg, id, color);
    }

    /**
     * Creates a seeded pseudo-random number generator
     * Uses simple Linear Congruential Generator for deterministic output
     *
     * @param seed - Random seed
     * @returns Function that returns random numbers between 0 and 1
     */
    static SeededRandom(seed: number): () => number {
        let s = seed;
        return function () {
            s = (s * 9301 + 49297) % 233280;
            return s / 233280;
        };
    }

    /** @deprecated Use {@link SeededRandom}. */
    static seededRandom(seed: number): () => number {
        return this.SeededRandom(seed);
    }

    /**
     * Wraps text to fit within a specified width
     *
     * @param text - Text to wrap
     * @param maxWidth - Maximum width in characters (approximate)
     * @returns Array of text lines
     */
    static WrapText(text: string, maxWidth: number): string[] {
        const words = text.split(/\s+/);
        const lines: string[] = [];
        let currentLine = '';

        for (const word of words) {
            const testLine = currentLine ? `${currentLine} ${word}` : word;
            if (testLine.length <= maxWidth) {
                currentLine = testLine;
            } else {
                if (currentLine) lines.push(currentLine);
                currentLine = word;
            }
        }

        if (currentLine) lines.push(currentLine);
        return lines;
    }

    /** @deprecated Use {@link WrapText}. */
    static wrapText(text: string, maxWidth: number): string[] {
        return this.WrapText(text, maxWidth);
    }

    /**
     * Calculates text width (approximate based on character count and font size)
     * More accurate measurement would require actual rendering
     *
     * @param text - Text content
     * @param fontSize - Font size in pixels
     * @returns Estimated width in pixels
     */
    static EstimateTextWidth(text: string, fontSize: number = 14): number {
        // Average character width is approximately 0.6 of font size
        return text.length * fontSize * 0.6;
    }

    /** @deprecated Use {@link EstimateTextWidth}. */
    static estimateTextWidth(text: string, fontSize: number = 14): number {
        return this.EstimateTextWidth(text, fontSize);
    }

    /**
     * Creates a rounded rectangle path
     *
     * @param x - X coordinate
     * @param y - Y coordinate
     * @param width - Width
     * @param height - Height
     * @param radius - Corner radius
     * @returns SVG path data string
     */
    static RoundedRectPath(
        x: number,
        y: number,
        width: number,
        height: number,
        radius: number
    ): string {
        radius = Math.min(radius, width / 2, height / 2);
        return `
            M ${x + radius},${y}
            L ${x + width - radius},${y}
            Q ${x + width},${y} ${x + width},${y + radius}
            L ${x + width},${y + height - radius}
            Q ${x + width},${y + height} ${x + width - radius},${y + height}
            L ${x + radius},${y + height}
            Q ${x},${y + height} ${x},${y + height - radius}
            L ${x},${y + radius}
            Q ${x},${y} ${x + radius},${y}
            Z
        `.replace(/\s+/g, ' ').trim();
    }

    /** @deprecated Use {@link RoundedRectPath}. */
    static roundedRectPath(
        x: number,
        y: number,
        width: number,
        height: number,
        radius: number
    ): string {
        return this.RoundedRectPath(x, y, width, height, radius);
    }

    /**
     * Wraps SVG string in a scrollable HTML container
     * Useful for large visualizations that exceed viewport size
     *
     * @param svgString - The SVG XML string to wrap
     * @param maxWidth - Maximum container width in pixels (default: 1200)
     * @param maxHeight - Maximum container height in pixels (default: 800)
     * @param showBorder - Whether to show container border (default: true)
     * @param borderColor - Border color (default: #ddd)
     * @returns HTML string with SVG wrapped in scrollable div
     */
    static WrapWithScrollContainer(
        svgString: string,
        maxWidth: number = 1200,
        maxHeight: number = 800,
        showBorder: boolean = true,
        borderColor: string = '#ddd'
    ): string {
        const borderStyle = showBorder ? `border: 1px solid ${borderColor};` : '';
        return `<div style="max-width: ${maxWidth}px; max-height: ${maxHeight}px; overflow: auto; ${borderStyle} border-radius: 4px; background: white; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">${svgString}</div>`;
    }

    /** @deprecated Use {@link WrapWithScrollContainer}. */
    static wrapWithScrollContainer(
        svgString: string,
        maxWidth: number = 1200,
        maxHeight: number = 800,
        showBorder: boolean = true,
        borderColor: string = '#ddd'
    ): string {
        return this.WrapWithScrollContainer(svgString, maxWidth, maxHeight, showBorder, borderColor);
    }

    /**
     * Generates self-contained pan/zoom script for SVG.
     * No external dependencies - fully embedded JavaScript.
     *
     * Note: {@link SanitizeSVG} strips `<script>` elements by design. Actions that
     * pass output through `SanitizeSVG` should use {@link AddPanZoomMetadata} instead
     * so host-side viewers can provide pan/zoom safely without inline scripts.
     *
     * @param containerId - ID of the SVG group to apply transform to
     * @param minScale - Minimum zoom level (default: 0.5)
     * @param maxScale - Maximum zoom level (default: 3)
     * @param showControls - Show zoom in/out/reset buttons (default: false)
     * @returns Script tag with pan/zoom implementation
     */
    static GeneratePanZoomScript(
        containerId: string = 'pan-zoom-container',
        minScale: number = 0.5,
        maxScale: number = 3,
        showControls: boolean = false
    ): string {
        return `<script type="text/javascript"><![CDATA[
${this.GeneratePanZoomScriptBody(containerId, minScale, maxScale, showControls)}
]]></script>`;
    }

    /**
     * The JavaScript of {@link GeneratePanZoomScript} without the `<script>` wrapper, for setting
     * as the `textContent` of a script element built through the DOM.
     */
    static GeneratePanZoomScriptBody(
        containerId: string = 'pan-zoom-container',
        minScale: number = 0.5,
        maxScale: number = 3,
        showControls: boolean = false
    ): string {
        return `(function() {
    const svg = document.currentScript.closest('svg');
    const container = svg.getElementById('${containerId}');
    if (!container) return;

    let scale = 1, translateX = 0, translateY = 0;
    let isDragging = false, startX, startY;

    function updateTransform() {
        container.setAttribute('transform',
            'translate(' + translateX + ',' + translateY + ') scale(' + scale + ')');
    }

    // Mouse wheel zoom
    svg.addEventListener('wheel', function(e) {
        e.preventDefault();
        const delta = e.deltaY > 0 ? 0.9 : 1.1;
        const newScale = Math.max(${minScale}, Math.min(${maxScale}, scale * delta));

        // Zoom toward mouse position
        const rect = svg.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        translateX = x - (x - translateX) * (newScale / scale);
        translateY = y - (y - translateY) * (newScale / scale);
        scale = newScale;

        updateTransform();
    });

    // Pan with drag
    svg.addEventListener('mousedown', function(e) {
        if (e.button !== 0) return; // Left button only
        isDragging = true;
        startX = e.clientX - translateX;
        startY = e.clientY - translateY;
        svg.style.cursor = 'grabbing';
    });

    svg.addEventListener('mousemove', function(e) {
        if (!isDragging) return;
        translateX = e.clientX - startX;
        translateY = e.clientY - startY;
        updateTransform();
    });

    svg.addEventListener('mouseup', function() {
        isDragging = false;
        svg.style.cursor = 'grab';
    });

    svg.addEventListener('mouseleave', function() {
        isDragging = false;
        svg.style.cursor = 'default';
    });

    // Touch gestures
    let touchStartDist = 0;
    let touch1StartX = 0, touch1StartY = 0;

    svg.addEventListener('touchstart', function(e) {
        if (e.touches.length === 2) {
            touchStartDist = Math.hypot(
                e.touches[0].clientX - e.touches[1].clientX,
                e.touches[0].clientY - e.touches[1].clientY
            );
        } else if (e.touches.length === 1) {
            touch1StartX = e.touches[0].clientX - translateX;
            touch1StartY = e.touches[0].clientY - translateY;
        }
    });

    svg.addEventListener('touchmove', function(e) {
        if (e.touches.length === 2) {
            e.preventDefault();
            const dist = Math.hypot(
                e.touches[0].clientX - e.touches[1].clientX,
                e.touches[0].clientY - e.touches[1].clientY
            );
            const delta = dist / touchStartDist;
            scale = Math.max(${minScale}, Math.min(${maxScale}, scale * delta));
            touchStartDist = dist;
            updateTransform();
        } else if (e.touches.length === 1 && !isDragging) {
            translateX = e.touches[0].clientX - touch1StartX;
            translateY = e.touches[0].clientY - touch1StartY;
            updateTransform();
        }
    });

    svg.style.cursor = 'grab';
    ${showControls ? this.generateZoomControlsScript() : ''}
})();`;
    }

    /** @deprecated Use {@link GeneratePanZoomScript}. */
    static generatePanZoomScript(
        containerId: string = 'pan-zoom-container',
        minScale: number = 0.5,
        maxScale: number = 3,
        showControls: boolean = false
    ): string {
        return this.GeneratePanZoomScript(containerId, minScale, maxScale, showControls);
    }

    /**
     * Generates zoom control buttons script
     * @returns Script code for zoom controls (internal use)
     */
    private static generateZoomControlsScript(): string {
        return `
    // Add zoom controls
    const controlsGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    controlsGroup.setAttribute('id', 'zoom-controls');
    controlsGroup.setAttribute('transform', 'translate(10, 10)');

    const minScaleVal = ${0.5};
    const maxScaleVal = ${3};

    const buttonData = [
        { y: 0, text: '+', action: 'in' },
        { y: 35, text: '-', action: 'out' },
        { y: 70, text: '⟲', action: 'reset' }
    ];

    buttonData.forEach(function(btn) {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.style.cursor = 'pointer';

        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('width', '30');
        rect.setAttribute('height', '30');
        rect.setAttribute('y', btn.y);
        rect.setAttribute('fill', '#fff');
        rect.setAttribute('stroke', '#333');
        rect.setAttribute('stroke-width', '1');
        rect.setAttribute('rx', '4');

        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', '15');
        text.setAttribute('y', btn.y + 20);
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('font-size', '16');
        text.setAttribute('font-weight', 'bold');
        text.textContent = btn.text;

        g.appendChild(rect);
        g.appendChild(text);

        g.addEventListener('click', function() {
            if (btn.action === 'in') {
                scale = Math.min(maxScaleVal, scale * 1.2);
            } else if (btn.action === 'out') {
                scale = Math.max(minScaleVal, scale * 0.8);
            } else if (btn.action === 'reset') {
                scale = 1;
                translateX = 0;
                translateY = 0;
            }
            updateTransform();
        });

        controlsGroup.appendChild(g);
    });

    svg.appendChild(controlsGroup);
    `;
    }

    /**
     * Attaches script-free pan/zoom metadata attributes to the root `<svg>` element so
     * host-side viewers can provide pan/zoom without embedding `<script>` elements that
     * {@link SanitizeSVG} strips by design.
     *
     * @param svg - Root SVG element to annotate
     * @param options - Pan/zoom contract options for host-side viewers
     * @returns Warning message describing why inline scripts are not embedded
     */
    static AddPanZoomMetadata(
        svg: SVGElement,
        options: {
            containerId?: string;
            minScale?: number;
            maxScale?: number;
            showControls?: boolean;
        } = {}
    ): string {
        const containerId = options.containerId ?? 'pan-zoom-container';
        const minScale = options.minScale ?? 0.5;
        const maxScale = options.maxScale ?? 3;
        const showControls = options.showControls ?? false;

        svg.setAttribute('data-pan-zoom', 'true');
        svg.setAttribute('data-pan-zoom-container', containerId);
        svg.setAttribute('data-pan-zoom-min-scale', String(minScale));
        svg.setAttribute('data-pan-zoom-max-scale', String(maxScale));
        if (showControls) {
            svg.setAttribute('data-zoom-controls', 'true');
            return (
                'EnablePanZoom and ShowZoomControls do not embed inline scripts or buttons because ' +
                'SVG sanitization strips <script> elements. The SVG includes data-pan-zoom and ' +
                'data-zoom-controls metadata for host-side viewers.'
            );
        }

        return (
            'EnablePanZoom does not embed inline scripts because SVG sanitization strips <script> ' +
            'elements. The SVG includes data-pan-zoom metadata for host-side pan/zoom viewers.'
        );
    }

    /**
     * Adds script-free tooltip support to SVG elements carrying `data-tooltip`.
     * Inserts a native SVG `<title>` child inside each matching element (unless one already
     * exists) so browsers render accessible hover tooltips even after {@link SanitizeSVG}
     * strips inline `<script>` elements, while preserving `data-tooltip` for host-side viewers.
     *
     * @param svg - SVG element to enhance
     * @param doc - Document to create elements in
     */
    static AddTooltipSupport(svg: SVGElement, doc: Document): void {
        const ns = svg.namespaceURI;
        const tooltipTargets = svg.querySelectorAll('[data-tooltip]');

        tooltipTargets.forEach((el) => {
            const content = el.getAttribute('data-tooltip')?.trim();
            if (!content) {
                return;
            }
            const hasDirectTitle = Array.from(el.children).some(
                (child) => child.tagName.toLowerCase() === 'title'
            );
            if (hasDirectTitle) {
                return;
            }

            const titleEl = doc.createElementNS(ns, 'title');
            titleEl.textContent = content;
            el.insertBefore(titleEl, el.firstChild);
        });
    }

    /** @deprecated Use {@link AddTooltipSupport}. */
    static addTooltipSupport(svg: SVGElement, doc: Document): void {
        return this.AddTooltipSupport(svg, doc);
    }
}
