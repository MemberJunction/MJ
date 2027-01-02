/**
 * @fileoverview Unit and render tests verifying that inline bold markdown with emoji
 * (such as `**Turbo Cheese-Powered Order Rollercoaster 🚀🧀**`, emoji+word suffix,
 * and whitespace-padded bold spans) renders cleanly without leaking literal `**`,
 * while keeping inline code spans and escaped asterisks untouched.
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}
interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    SvgXml: 'SvgXml',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => undefined),
}));

import { ParseInlineBoldFallback } from '@/components/markdown/inline-bold-fallback';
import { MarkdownView } from '@/components/markdown/MarkdownView';

function collectText(node: TestRendererNode | TestRendererNode[] | string | null | undefined): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map((n) => collectText(n)).join('');
    return (node.children ?? []).map((c) => collectText(c)).join('');
}

function findBoldTexts(node: TestRendererNode | TestRendererNode[] | string | null | undefined, out: string[] = []): string[] {
    if (!node || typeof node === 'string') return out;
    if (Array.isArray(node)) {
        for (const child of node) findBoldTexts(child, out);
        return out;
    }
    const style = node.props?.style;
    const flatStyles = Array.isArray(style) ? style : style ? [style] : [];
    const isBold = flatStyles.some(
        (s) => s && typeof s === 'object' && ((s as Record<string, unknown>).fontWeight === '700' || (s as Record<string, unknown>).fontWeight === 'bold'),
    );
    if (isBold) {
        out.push(collectText(node));
    }
    for (const child of node.children ?? []) {
        findBoldTexts(child, out);
    }
    return out;
}

describe('ParseInlineBoldFallback', () => {
    it('extracts bold spans ending with emoji even when followed directly by a word character', () => {
        const segs = ParseInlineBoldFallback('**Turbo Cheese-Powered Order Rollercoaster 🚀🧀**s');
        expect(segs).toEqual([
            { Bold: true, Text: 'Turbo Cheese-Powered Order Rollercoaster 🚀🧀' },
            { Bold: false, Text: 's' },
        ]);
    });

    it('handles whitespace-padded bold spans with emoji while preserving outer spacing', () => {
        const segs = ParseInlineBoldFallback('Open **Turbo Cheese-Powered Order Rollercoaster 🚀🧀 **now');
        expect(segs).toEqual([
            { Bold: false, Text: 'Open ' },
            { Bold: true, Text: 'Turbo Cheese-Powered Order Rollercoaster 🚀🧀' },
            { Bold: false, Text: ' ' },
            { Bold: false, Text: 'now' },
        ]);
    });

    it('leaves unmatched **, empty ** **, and exponent-style math `2 ** 3 ** 4` literal', () => {
        expect(ParseInlineBoldFallback('Just ** unmatched')).toEqual([{ Bold: false, Text: 'Just ** unmatched' }]);
        expect(ParseInlineBoldFallback('Empty ** ** here')).toEqual([{ Bold: false, Text: 'Empty ** ** here' }]);
        expect(ParseInlineBoldFallback('Result is 2 ** 3 ** 4 in Python')).toEqual([
            { Bold: false, Text: 'Result is 2 ** 3 ** 4 in Python' },
        ]);
    });
});

describe('MarkdownView bold + emoji rendering', () => {
    it('renders **Turbo Cheese-Powered Order Rollercoaster 🚀🧀** (including edge cases) as bold with zero literal **', async () => {
        const md = [
            'I created **Turbo Cheese-Powered Order Rollercoaster 🚀🧀** for you!',
            '',
            'Also works with suffix: **Turbo Cheese-Powered Order Rollercoaster 🚀🧀**s and padded **Turbo Cheese-Powered Order Rollercoaster 🚀🧀 **.',
            '',
            'Inline code stays literal: `**keep_stars**`',
        ].join('\n');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(<MarkdownView value={md} />);
        });

        const tree = renderer.toJSON();
        const fullText = collectText(tree);
        const boldTexts = findBoldTexts(tree);

        expect(fullText).toContain('Turbo Cheese-Powered Order Rollercoaster 🚀🧀');
        // No leaked `**` outside the inline code span
        expect(fullText.replace('**keep_stars**', '')).not.toContain('**');
        // Inline code preserved verbatim
        expect(fullText).toContain('**keep_stars**');
        // All three bold emoji spans rendered with bold fontWeight
        expect(boldTexts.filter((t) => t.includes('Turbo Cheese-Powered Order Rollercoaster 🚀🧀'))).toHaveLength(3);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});
