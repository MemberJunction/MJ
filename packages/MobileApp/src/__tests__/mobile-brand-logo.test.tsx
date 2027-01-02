import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}

interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly update: (element: React.ReactElement) => void;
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

const themeState = vi.hoisted(() => ({
    mode: 'light' as 'light' | 'dark',
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Path: 'Path',
}));

vi.mock('@/theme/ThemeContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/theme/ThemeContext')>();
    return {
        ...actual,
        UseTheme: () => {
            const derived = actual.DeriveMobileTheme(themeState.mode);
            return {
                ...derived,
                Appearance: themeState.mode,
                BrandDisplayName: 'MemberJunction',
                BrandSlug: 'mj-mobile',
                BrandLogos: {},
                ActiveLogoUrl: null,
                SetAppearance: () => undefined,
                CycleAppearance: () => themeState.mode,
                SetThemeSeeds: () => undefined,
                SetBrandIdentity: () => undefined,
            };
        },
        UseThemedStyles: <T,>(
            factory: (
                colors: ReturnType<typeof actual.DeriveMobileTheme>['Colors'],
                chatColors: ReturnType<typeof actual.DeriveMobileTheme>['ChatColors'],
            ) => T,
        ): T => {
            const derived = actual.DeriveMobileTheme(themeState.mode);
            return factory(derived.Colors, derived.ChatColors);
        },
    };
});

import { DeriveMobileTheme } from '@/theme/ThemeContext';
import {
    ComputeMobileBrandMonogram,
    IsCustomMobileBrand,
    MJ_BOWTIE_PATHS,
    MJ_BOWTIE_VIEWBOX,
    MemberJunctionBowtieLogo,
    MobileBrandLogo,
} from '@/components/MobileBrandLogo';

function flattenNodes(root: TestRendererNode | TestRendererNode[] | null): TestRendererNode[] {
    if (!root) return [];
    const list = Array.isArray(root) ? root : [root];
    const out: TestRendererNode[] = [];
    for (const node of list) {
        out.push(node);
        for (const child of node.children ?? []) {
            if (typeof child !== 'string') {
                out.push(...flattenNodes(child));
            }
        }
    }
    return out;
}

function collectText(node: TestRendererNode | TestRendererNode[] | null): string {
    if (!node) return '';
    if (Array.isArray(node)) return node.map(collectText).join('');
    return (node.children ?? [])
        .map((c) => (typeof c === 'string' ? c : collectText(c)))
        .join('');
}

function flattenStyle(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (Array.isArray(raw)) {
        return raw.reduce<Record<string, unknown>>((acc, item) => ({ ...acc, ...flattenStyle(item) }), {});
    }
    return typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

describe('MobileBrandLogo & MemberJunctionBowtieLogo', () => {
    it('classifies MemberJunction vs white-label brands accurately, including default-slug white-label builds', () => {
        expect(IsCustomMobileBrand('mj-mobile', 'MemberJunction')).toBe(false);
        expect(IsCustomMobileBrand('memberjunction', 'MemberJunction')).toBe(false);
        expect(IsCustomMobileBrand(null, 'MemberJunction')).toBe(false);
        expect(IsCustomMobileBrand('', '')).toBe(false);

        // Default brand-neutral slug ('mj-mobile') with a white-label displayName MUST NOT leak MJ bowtie!
        expect(IsCustomMobileBrand('mj-mobile', 'Acme Member Hub')).toBe(true);
        expect(IsCustomMobileBrand('memberjunction', 'Acme Member Hub')).toBe(true);
        expect(IsCustomMobileBrand('acme-member-hub', 'Acme Member Hub')).toBe(true);
        expect(IsCustomMobileBrand(null, 'Acme Member Hub')).toBe(true);
        expect(IsCustomMobileBrand('morecheese', 'MoreCheese')).toBe(true);
    });

    it('computes concise 1-2 character uppercase brand monograms', () => {
        expect(ComputeMobileBrandMonogram('Acme Member Hub')).toBe('AM');
        expect(ComputeMobileBrandMonogram('MoreCheese')).toBe('MO');
        expect(ComputeMobileBrandMonogram('X')).toBe('X');
        expect(ComputeMobileBrandMonogram('')).toBe('W');
    });

    it('renders the authentic 2-path MemberJunction bowtie SVG without clipping the outer iOS shadow', async () => {
        themeState.mode = 'light';
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                React.createElement(MobileBrandLogo, {
                    LogoUrl: null,
                    BrandDisplayName: 'MemberJunction',
                    BrandSlug: 'mj-mobile',
                    Size: 80,
                    IconSize: 54,
                    TestId: 'login-brand-logo',
                }),
            );
        });

        const tree = renderer.toJSON();
        const nodes = flattenNodes(tree);

        const outerBadge = nodes.find((n) => n.props?.testID === 'login-brand-logo');
        expect(outerBadge).toBeDefined();
        const outerStyle = flattenStyle(outerBadge!.props?.style);
        expect(outerStyle.overflow).not.toBe('hidden');

        const svgs = nodes.filter((n) => n.type === 'Svg' && n.props?.testID === 'mj-bowtie-logo');
        expect(svgs).toHaveLength(1);
        expect(svgs[0]!.props?.viewBox).toBe(MJ_BOWTIE_VIEWBOX);
        expect(svgs[0]!.props?.width).toBe(54);
        expect(svgs[0]!.props?.height).toBe(54);

        const paths = nodes.filter((n) => n.type === 'Path');
        expect(paths).toHaveLength(2);
        expect(paths[0]!.props?.d).toBe(MJ_BOWTIE_PATHS[0]);
        expect(paths[1]!.props?.d).toBe(MJ_BOWTIE_PATHS[1]);
        expect(paths[0]!.props?.fill).toBe(DeriveMobileTheme('light').Colors.inverse);

        expect(nodes.filter((n) => n.props?.testID === 'mobile-brand-monogram')).toHaveLength(0);
        expect(collectText(tree)).toBe('');
        renderer.unmount();
    });

    it('renders white-label monogram even when BrandSlug falls back to mj-mobile, and uses dark theme inverse color cleanly', async () => {
        themeState.mode = 'dark';
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                React.createElement(MobileBrandLogo, {
                    LogoUrl: null,
                    BrandDisplayName: 'Acme Member Hub',
                    BrandSlug: 'mj-mobile',
                }),
            );
        });

        const nodes = flattenNodes(renderer.toJSON());
        const monogram = nodes.find((n) => n.props?.testID === 'mobile-brand-monogram');
        expect(monogram).toBeDefined();
        expect(collectText(monogram!)).toBe('AM');
        expect(flattenStyle(monogram!.props?.style).color).toBe(DeriveMobileTheme('dark').Colors.inverse);
        expect(nodes.filter((n) => n.props?.testID === 'mj-bowtie-logo')).toHaveLength(0);

        // Dark mode MemberJunction bowtie uses dark theme inverse fill
        await TestRenderer.act(async () => {
            renderer.update(
                React.createElement(MobileBrandLogo, {
                    LogoUrl: null,
                    BrandDisplayName: 'MemberJunction',
                    BrandSlug: 'mj-mobile',
                }),
            );
        });
        const darkPaths = flattenNodes(renderer.toJSON()).filter((n) => n.type === 'Path');
        expect(darkPaths).toHaveLength(2);
        expect(darkPaths[0]!.props?.fill).toBe(DeriveMobileTheme('dark').Colors.inverse);
        renderer.unmount();
    });

    it('renders a custom remote LogoUrl, falls back on onError, and resets failed state when LogoUrl changes', async () => {
        themeState.mode = 'light';
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                React.createElement(MobileBrandLogo, {
                    LogoUrl: 'https://cdn.acme.org/logo-broken.svg',
                    BrandDisplayName: 'Acme Member Hub',
                    BrandSlug: 'acme-member-hub',
                }),
            );
        });

        const firstImg = flattenNodes(renderer.toJSON()).find(
            (n) => n.props?.testID === 'mobile-brand-custom-logo',
        );
        expect(firstImg).toBeDefined();
        expect((firstImg!.props?.source as { uri: string }).uri).toBe('https://cdn.acme.org/logo-broken.svg');

        // Trigger onError -> falls back cleanly to white-label monogram (zero MJ bowtie leak!)
        await TestRenderer.act(async () => {
            (firstImg!.props?.onError as () => void)();
        });
        const afterErrorNodes = flattenNodes(renderer.toJSON());
        expect(afterErrorNodes.find((n) => n.props?.testID === 'mobile-brand-custom-logo')).toBeUndefined();
        const monogram = afterErrorNodes.find((n) => n.props?.testID === 'mobile-brand-monogram');
        expect(monogram).toBeDefined();
        expect(collectText(monogram!)).toBe('AM');
        expect(afterErrorNodes.find((n) => n.props?.testID === 'mj-bowtie-logo')).toBeUndefined();

        // Updating LogoUrl to a new URL resets logoFailed back to false and renders the new image
        await TestRenderer.act(async () => {
            renderer.update(
                React.createElement(MobileBrandLogo, {
                    LogoUrl: 'https://cdn.acme.org/logo-healthy.svg',
                    BrandDisplayName: 'Acme Member Hub',
                    BrandSlug: 'acme-member-hub',
                }),
            );
        });
        const recoveredImg = flattenNodes(renderer.toJSON()).find(
            (n) => n.props?.testID === 'mobile-brand-custom-logo',
        );
        expect(recoveredImg).toBeDefined();
        expect((recoveredImg!.props?.source as { uri: string }).uri).toBe('https://cdn.acme.org/logo-healthy.svg');
        renderer.unmount();
    });

    it('renders MemberJunctionBowtieLogo standalone with custom size and color', async () => {
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                React.createElement(MemberJunctionBowtieLogo, {
                    Size: 40,
                    Color: '#264FAF',
                    TestId: 'standalone-bowtie',
                }),
            );
        });
        const nodes = flattenNodes(renderer.toJSON());
        const svg = nodes.find((n) => n.type === 'Svg' && n.props?.testID === 'standalone-bowtie');
        expect(svg).toBeDefined();
        expect(svg!.props?.width).toBe(40);
        const paths = nodes.filter((n) => n.type === 'Path');
        expect(paths).toHaveLength(2);
        expect(paths[0]!.props?.fill).toBe('#264FAF');
        expect(paths[1]!.props?.fill).toBe('#264FAF');
        renderer.unmount();
    });

    it('replaces the legacy "M" placeholder in packages/MobileApp/app/login.tsx with MobileBrandLogo', () => {
        const loginSrc = readFileSync(resolve(__dirname, '../../app/login.tsx'), 'utf8');
        expect(loginSrc).toContain('<MobileBrandLogo');
        expect(loginSrc).toContain('TestId="login-brand-logo"');
        expect(loginSrc).not.toContain('styles.logoLetter');
        expect(loginSrc).not.toContain("|| 'M'");
    });
});
