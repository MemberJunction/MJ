/**
 * @fileoverview Pure viewport math (delegating fit calculations to `@memberjunction/diagram-core`)
 * and bounded per-workflow viewport persistence helpers for `<mj-flow-editor>`.
 *
 * @module @memberjunction/ng-flow-editor
 */
import {
    ComputeFitViewport,
    DEFAULT_MAX_FIT_SCALE,
    DEFAULT_MIN_FIT_SCALE,
    type DiagramRect,
} from '@memberjunction/diagram-core';
import type { FlowNode } from '../interfaces/flow-types';

/** User setting key holding the bounded per-workflow pan & zoom dictionary. */
export const FLOW_VIEWPORTS_SETTING_KEY = 'mj.flowEditor.viewports.v1';

/** Maximum automatic fit-to-screen scale so small 1–5 step workflows never blow up past 95%. */
export const MAX_FIT_SCALE = DEFAULT_MAX_FIT_SCALE;

/** Minimum fit scale matching Foblex's `[fZoomMinimum]`. */
export const MIN_FIT_SCALE = DEFAULT_MIN_FIT_SCALE;

/** Default node width (px) preserved for legacy flow-editor viewport fit compatibility. */
const DEFAULT_NODE_WIDTH = 220;
/** Default node height (px) preserved for legacy flow-editor viewport fit compatibility. */
const DEFAULT_NODE_HEIGHT = 96;

/** Cap stored viewport entries so the single User Setting JSON payload remains small. */
export const MAX_STORED_VIEWPORTS = 100;

export interface FlowViewportState {
    x: number;
    y: number;
    scale: number;
    updatedAt: number;
}

export interface FlowViewportStoreAdapter {
    Get(key: string): string | undefined;
    Set(key: string, value: string): void;
}

/**
 * Computes a centered pan `{ x, y }` and zoom `scale` that fits all `nodes` inside
 * `(viewportWidth, viewportHeight)` by delegating to `@memberjunction/diagram-core`.
 */
export function ComputeCappedFitViewport(
    nodes: readonly FlowNode[],
    viewportWidth: number,
    viewportHeight: number,
    options?: { padding?: number; maxScale?: number; minScale?: number },
): { x: number; y: number; scale: number } | null {
    const rects: Partial<DiagramRect>[] = nodes.map((node) => ({
        X: node.Position?.X,
        Y: node.Position?.Y,
        Width: node.Size?.Width,
        Height: node.Size?.Height,
    }));
    const fitted = ComputeFitViewport(rects, viewportWidth, viewportHeight, {
        Padding: options?.padding,
        MaxScale: options?.maxScale ?? MAX_FIT_SCALE,
        MinScale: options?.minScale ?? MIN_FIT_SCALE,
        DefaultWidth: DEFAULT_NODE_WIDTH,
        DefaultHeight: DEFAULT_NODE_HEIGHT,
    });
    if (!fitted) return null;
    return { x: fitted.X, y: fitted.Y, scale: fitted.Scale };
}

/**
 * Bounded per-key pan/zoom dictionary backed by `UserInfoEngine` (`MJ: User Settings`).
 * Caps stored keys to the most recent `MAX_STORED_VIEWPORTS` entries.
 */
export class FlowViewportStore {
    private cache: Record<string, FlowViewportState> | null = null;

    constructor(
        private readonly adapter: FlowViewportStoreAdapter,
        private readonly maxEntries: number = MAX_STORED_VIEWPORTS,
    ) {}

    public Load(viewportKey: string | null | undefined): FlowViewportState | null {
        const key = viewportKey?.trim();
        if (!key) return null;
        const dict = this.readAll();
        const entry = dict[key];
        return isValidViewport(entry) ? entry : null;
    }

    public Save(viewportKey: string | null | undefined, viewport: { x: number; y: number; scale: number }): void {
        const key = viewportKey?.trim();
        if (!key) return;
        if (!Number.isFinite(viewport.x) || !Number.isFinite(viewport.y) || !Number.isFinite(viewport.scale) || viewport.scale <= 0) {
            return;
        }
        const dict = { ...this.readAll() };
        dict[key] = {
            x: Math.round(viewport.x),
            y: Math.round(viewport.y),
            scale: Math.round(viewport.scale * 1000) / 1000,
            updatedAt: Date.now(),
        };

        const keys = Object.keys(dict);
        if (keys.length > this.maxEntries) {
            keys.sort((a, b) => (dict[b]?.updatedAt ?? 0) - (dict[a]?.updatedAt ?? 0));
            const trimmed: Record<string, FlowViewportState> = {};
            for (const k of keys.slice(0, this.maxEntries)) {
                trimmed[k] = dict[k];
            }
            this.cache = trimmed;
        } else {
            this.cache = dict;
        }

        try {
            this.adapter.Set(FLOW_VIEWPORTS_SETTING_KEY, JSON.stringify(this.cache));
        } catch {
            // Engine not bootstrapped in unit tests
        }
    }

    private readAll(): Record<string, FlowViewportState> {
        if (this.cache) return this.cache;
        try {
            const raw = this.adapter.Get(FLOW_VIEWPORTS_SETTING_KEY);
            if (raw) {
                const parsed: unknown = JSON.parse(raw);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    const clean: Record<string, FlowViewportState> = {};
                    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
                        if (isValidViewport(v)) clean[k] = v;
                    }
                    this.cache = clean;
                    return clean;
                }
            }
        } catch {
            // Malformed JSON or uninitialized engine
        }
        this.cache = {};
        return this.cache;
    }
}

function isValidViewport(value: unknown): value is FlowViewportState {
    if (!value || typeof value !== 'object') return false;
    const v = value as Partial<FlowViewportState>;
    return (
        typeof v.x === 'number' && Number.isFinite(v.x) &&
        typeof v.y === 'number' && Number.isFinite(v.y) &&
        typeof v.scale === 'number' && Number.isFinite(v.scale) && v.scale > 0
    );
}
