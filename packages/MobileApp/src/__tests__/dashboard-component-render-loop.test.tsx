import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookState = vi.hoisted(() => {
    type EffectEntry = { deps: readonly unknown[] | undefined; cleanup?: () => void };
    return {
        slots: [] as unknown[],
        cursor: 0,
        dirty: false,
        pendingEffects: [] as Array<() => void>,
        mountedEffects: [] as EffectEntry[],
        reset() {
            this.slots = [];
            this.cursor = 0;
            this.dirty = false;
            this.pendingEffects = [];
            this.mountedEffects = [];
        },
        unmount() {
            for (const entry of this.mountedEffects) {
                entry.cleanup?.();
            }
            this.reset();
        },
    };
});

function depsEqual(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
    if (!prev || !next || prev.length !== next.length) return false;
    for (let i = 0; i < prev.length; i += 1) {
        if (!Object.is(prev[i], next[i])) return false;
    }
    return true;
}

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return {
        ...actual,
        useState<T>(initial: T | (() => T)) {
            const idx = hookState.cursor++;
            if (!(idx in hookState.slots)) {
                hookState.slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
            }
            const setState = (next: T | ((prev: T) => T)) => {
                const prev = hookState.slots[idx] as T;
                const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
                if (!Object.is(prev, value)) {
                    hookState.slots[idx] = value;
                    hookState.dirty = true;
                }
            };
            return [hookState.slots[idx] as T, setState] as const;
        },
        useMemo<T>(factory: () => T, deps: readonly unknown[]) {
            const idx = hookState.cursor++;
            const existing = hookState.slots[idx] as { deps: readonly unknown[]; value: T } | undefined;
            if (!existing || !depsEqual(existing.deps, deps)) {
                const value = factory();
                hookState.slots[idx] = { deps, value };
                return value;
            }
            return existing.value;
        },
        useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
            const idx = hookState.cursor++;
            const existing = hookState.slots[idx] as { deps: readonly unknown[] | undefined; cleanup?: () => void } | undefined;
            if (!existing || !deps || !depsEqual(existing.deps, deps)) {
                hookState.pendingEffects.push(() => {
                    existing?.cleanup?.();
                    const cleanup = effect();
                    const entry = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
                    hookState.slots[idx] = entry;
                    hookState.mountedEffects.push(entry);
                });
            }
        },
    };
});

vi.mock('react-native', () => ({
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
    Linking: { openURL: vi.fn(() => Promise.resolve(true)) },
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 0.5 },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
}));

vi.mock('@/components/Icon', async () => {
    const { createElement: h } = await import('react');
    return { Icons: new Proxy({}, { get: (_target, name) => () => h('Icon', { name: String(name) }) }) };
});

vi.mock('@/components/charts/Chart', async () => {
    const { createElement: h } = await import('react');
    return { Chart: (props: Record<string, unknown>) => h('MockChart', props) };
});

vi.mock('@/artifacts/ArtifactContentView', async () => {
    const { createElement: h } = await import('react');
    return { ArtifactContentView: (props: Record<string, unknown>) => h('MockArtifactContent', props) };
});

const seenSpecs = vi.hoisted(() => [] as unknown[]);
const mockLoadDashboardComponentSpec = vi.hoisted(() => vi.fn(async () => null as unknown));

vi.mock('@/interactive/ComponentRenderer', async () => {
    const { createElement: h } = await import('react');
    return {
        ComponentRenderer: (props: Record<string, unknown>) => {
            seenSpecs.push(props.spec);
            return h('MockComponentRenderer', props);
        },
    };
});

vi.mock('@/interactive/widget-host-bridge', () => ({
    DefaultMobileOpenRecordHandler: vi.fn(async () => {}),
}));

vi.mock('@/hooks/useConversations', () => ({
    useArtifact: () => ({ artifact: null, loading: false, error: null }),
}));

vi.mock('@/hooks/useExplorer', () => ({
    useQueryRun: () => ({ result: null, loading: false, run: vi.fn(async () => {}) }),
}));

vi.mock('@/data/services/explorer', () => ({
    LoadDashboardComponentSpec: mockLoadDashboardComponentSpec,
}));

import { createElement, Fragment, isValidElement } from 'react';
import type { DashboardPart } from '@/data/services/explorer';
import { DashboardPartCard } from '@/dashboards/DashboardPartRenderers';

const MAX_RENDER_DEPTH = 20; // Test safety ceiling to detect infinite render loops before stack overflow

function renderWithHooks(renderFn: () => unknown): number {
    let renders = 0;
    do {
        if (renders >= MAX_RENDER_DEPTH) {
            throw new Error('Maximum update depth exceeded');
        }
        renders += 1;
        hookState.cursor = 0;
        hookState.dirty = false;
        hookState.pendingEffects = [];

        const expand = (node: unknown): void => {
            if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
                return;
            }
            if (Array.isArray(node)) {
                node.forEach(expand);
                return;
            }
            if (!isValidElement(node)) return;
            const el = node as { type: unknown; props: Record<string, unknown> };
            if (el.type === Fragment) {
                expand(el.props.children);
                return;
            }
            if (typeof el.type === 'function') {
                expand((el.type as (p: Record<string, unknown>) => unknown)(el.props));
                return;
            }
            expand(el.props.children);
        };

        expand(renderFn());
        const effects = [...hookState.pendingEffects];
        hookState.pendingEffects = [];
        for (const runEffect of effects) {
            runEffect();
        }
    } while (hookState.dirty);
    return renders;
}

describe('DashboardPartCard ComponentPart embedded spec stability (F-1)', () => {
    beforeEach(() => {
        hookState.unmount();
        seenSpecs.length = 0;
        mockLoadDashboardComponentSpec.mockReset();
        mockLoadDashboardComponentSpec.mockResolvedValue(null);
    });

    it('settles in 1 render and preserves spec reference across re-renders for JSON string specification', () => {
        const specJson = JSON.stringify({
            name: 'RevenuePulse',
            code: 'function RevenuePulse(){ return null; }',
        });
        const makePart = (extra?: Record<string, unknown>): DashboardPart => ({
            id: 'p-json',
            title: 'Pulse',
            kind: 'component',
            typeName: 'Component',
            config: { specification: specJson, ...extra },
        });

        const firstRenders = renderWithHooks(() =>
            createElement(DashboardPartCard, { Part: makePart(), DashboardId: 'd-1', IsTablet: false }),
        );
        expect(firstRenders).toBe(1);
        expect(seenSpecs).toHaveLength(1);
        const firstRef = seenSpecs[0];
        expect(firstRef).toMatchObject({ name: 'RevenuePulse' });

        // Re-render simulating parent update, rotation (IsTablet flip), and new Part.config wrapper
        const secondRenders = renderWithHooks(() =>
            createElement(DashboardPartCard, { Part: makePart({ themeHint: 'dark' }), DashboardId: 'd-1', IsTablet: true }),
        );
        expect(secondRenders).toBe(1);
        expect(seenSpecs).toHaveLength(2);
        expect(Object.is(seenSpecs[0], seenSpecs[1])).toBe(true);
        expect(mockLoadDashboardComponentSpec).not.toHaveBeenCalled();
    });

    it('settles in 1 render and preserves spec reference across re-renders for object spec', () => {
        const specObj = {
            name: 'PipelineCard',
            code: 'function PipelineCard(){ return null; }',
        };
        const part: DashboardPart = {
            id: 'p-obj',
            title: 'Pipeline',
            kind: 'component',
            typeName: 'Component',
            config: { spec: specObj },
        };

        const firstRenders = renderWithHooks(() =>
            createElement(DashboardPartCard, { Part: part, DashboardId: 'd-1', IsTablet: false }),
        );
        expect(firstRenders).toBe(1);
        const secondRenders = renderWithHooks(() =>
            createElement(DashboardPartCard, { Part: { ...part, config: { spec: specObj } }, DashboardId: 'd-1', IsTablet: true }),
        );
        expect(secondRenders).toBe(1);
        expect(seenSpecs).toHaveLength(2);
        expect(Object.is(seenSpecs[0], seenSpecs[1])).toBe(true);
    });

    it('fetches component by name once and renders the resolved spec', async () => {
        const fetched = { name: 'RemoteWidget', code: 'function RemoteWidget(){ return null; }' };
        mockLoadDashboardComponentSpec.mockResolvedValue(fetched);
        const part: DashboardPart = {
            id: 'p-remote',
            title: 'Remote',
            kind: 'component',
            typeName: 'Component',
            config: { componentName: 'RemoteWidget' },
        };

        renderWithHooks(() =>
            createElement(DashboardPartCard, { Part: part, DashboardId: 'd-1', IsTablet: false }),
        );
        expect(mockLoadDashboardComponentSpec).toHaveBeenCalledTimes(1);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(hookState.dirty).toBe(true);

        const settleRenders = renderWithHooks(() =>
            createElement(DashboardPartCard, { Part: part, DashboardId: 'd-1', IsTablet: false }),
        );
        expect(settleRenders).toBe(1);
        expect(seenSpecs[seenSpecs.length - 1]).toBe(fetched);
        expect(mockLoadDashboardComponentSpec).toHaveBeenCalledTimes(1);
    });
});
