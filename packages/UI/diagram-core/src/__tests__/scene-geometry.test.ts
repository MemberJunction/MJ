import { afterEach, describe, expect, it, vi } from 'vitest';

describe('scene-geometry Hermes Intl.Segmenter fallback', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it('imports and lays out non-ASCII and emoji text when Intl.Segmenter is undefined', async () => {
        const originalIntl = globalThis.Intl;
        const intlWithoutSegmenter = Object.create(originalIntl, {
            Segmenter: { value: undefined, configurable: true, enumerable: true },
        }) as typeof Intl;

        vi.resetModules();
        vi.stubGlobal('Intl', intlWithoutSegmenter);

        const mod = await import('../scene-geometry.js');

        // ASCII fast path
        expect(mod.MeasureDiagramTextWidth('Hello', 14)).toBeGreaterThan(0);

        // Non-ASCII + surrogate-pair emoji path exercises segmentGraphemes() Array.from fallback
        const emojiWidth = mod.MeasureDiagramTextWidth('Café 🚀✨', 14);
        expect(Number.isFinite(emojiWidth)).toBe(true);
        expect(emojiWidth).toBeGreaterThan(0);

        // Layout + wrapping + ellipsis truncation on non-ASCII text without splitting surrogate pairs
        const layout = mod.LayoutDiagramText('Résumé 🚀 Workflow Diagram Node Label', {
            Box: { X: 0, Y: 0, Width: 70, Height: 24 },
            FontFamily: 'Helvetica, Arial, sans-serif',
            FontSize: 12,
            FontWeight: 400,
            Align: 'left',
            Color: '#111827',
            MaxLines: 1,
        });
        expect(layout.Truncated).toBe(true);
        expect(layout.Runs).toHaveLength(1);
        expect(layout.Runs[0]!.Text.endsWith('…')).toBe(true);
        // Ensure no lone UTF-16 surrogates were produced during truncation
        expect(layout.Runs[0]!.Text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    });

    it('imports cleanly when global Intl is undefined', async () => {
        vi.resetModules();
        vi.stubGlobal('Intl', undefined);

        const mod = await import('../scene-geometry.js');
        const width = mod.MeasureDiagramTextWidth('Über 🎉', 16);
        expect(Number.isFinite(width)).toBe(true);
        expect(width).toBeGreaterThan(0);
    });
});
