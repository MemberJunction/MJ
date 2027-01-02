/**
 * @fileoverview Render tests for {@link ArtifactContentView} verifying that file-backed and
 * empty-content standalone artifacts (`kind === 'desktop-fallback'`) render {@link DesktopFallback}
 * instead of a blank body, even when a registered renderer claims the artifact's `TypeName`
 * (CS3 Cycle 4 Finding F-2).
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
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('react-native-webview', () => ({
    WebView: 'WebView',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => undefined),
}));

vi.mock('@/explorer/MobileUserViewViewer', () => ({
    MobileUserViewViewer: 'MobileUserViewViewer',
}));

import { RegisterClass } from '@memberjunction/global';
import { BaseMobileArtifactRenderer } from '@/artifacts/BaseMobileArtifactRenderer';
import { ArtifactContentView } from '@/artifacts/ArtifactContentView';
import type { LoadedArtifact } from '@/data/services/artifacts';

@RegisterClass(BaseMobileArtifactRenderer, 'FileFallbackTestType')
class FileFallbackTestRenderer extends BaseMobileArtifactRenderer {
    public static override CanHandle(typeName: string): boolean {
        return typeName === 'FileFallbackTestType';
    }
    public get Component() {
        return function BlankCustomRenderer() {
            return null;
        };
    }
}

void FileFallbackTestRenderer;

function collectText(node: TestRendererNode | TestRendererNode[] | string | null | undefined): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map((n) => collectText(n)).join(' ');
    const childText = (node.children ?? []).map((c) => collectText(c)).join(' ');
    return childText;
}

describe('ArtifactContentView desktop-fallback rendering (Cycle 4 F-2)', () => {
    it('renders DesktopFallback with filename/MIME reason for file-backed artifacts even when a registered renderer matches TypeName', async () => {
        const fileBackedArtifact: LoadedArtifact = {
            id: 'file-artifact-1',
            name: 'Q4 Board Deck',
            description: 'PDF deck stored in MJStorage',
            TypeName: 'FileFallbackTestType',
            ContentType: 'application/pdf',
            Version: 1,
            VersionCount: 1,
            content: '',
            kind: 'desktop-fallback',
            ContentMode: 'File',
            FileName: 'q4-board-deck.pdf',
            FileID: 'FILE-123',
            FallbackReason:
                'File-backed artifact (q4-board-deck.pdf, application/pdf) cannot be previewed inline on mobile. Open it on desktop to view or download.',
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(<ArtifactContentView artifact={fileBackedArtifact} />);
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Best viewed on desktop');
        expect(text).toContain('q4-board-deck.pdf');
        expect(text).toContain('application/pdf');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});
