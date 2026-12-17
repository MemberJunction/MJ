/**
 * @module @memberjunction/teams-app-manifest
 * @description Draws SVG to PNG with @resvg/resvg-js, loaded once.
 */

import { LogWarning } from '@memberjunction/core';

type ResvgModule = typeof import('@resvg/resvg-js');

/** A drawn PNG with its premultiplied RGBA pixels. */
export interface RenderedIcon {
    Png: Uint8Array;
    Pixels: Uint8Array;
    Width: number;
    Height: number;
}

/** A pixel with alpha at or above this value counts as opaque. Edges of a scaled image are a little below 255. */
const OPAQUE_ALPHA = 250;

interface PixelBox {
    Left: number;
    Top: number;
    Right: number;
    Bottom: number;
}

let resvgModule: Promise<ResvgModule | null> | null = null;

/**
 * Loads @resvg/resvg-js once. It is a native binary that can be missing on a platform, and a static
 * import would then stop MJAPI and the CLI at start. Null when it cannot load: bots then use the MJ icons.
 */
export function LoadResvg(): Promise<ResvgModule | null> {
    resvgModule ??= import('@resvg/resvg-js').then(
        (module) => module,
        (error: unknown) => {
            LogWarning(`Agent icons are off, because @resvg/resvg-js could not load: ${error instanceof Error ? error.message : String(error)}. Bots use the MJ icons.`);
            return null;
        },
    );
    return resvgModule;
}

/** Draws an SVG at `size` × `size` on a transparent background. Null when resvg is not available. */
export async function RenderPng(svg: string, size: number): Promise<RenderedIcon | null> {
    const resvg = await LoadResvg();
    if (!resvg) {
        return null;
    }
    const image = new resvg.Resvg(svg, { fitTo: { mode: 'width', value: size }, font: { loadSystemFonts: false } }).render();
    return { Png: new Uint8Array(image.asPng()), Pixels: new Uint8Array(image.pixels), Width: image.width, Height: image.height };
}

/** True when the drawn image has at least one pixel that is not fully transparent. */
export function HasVisiblePixel(pixels: Uint8Array, width: number, height: number): boolean {
    return visibleBox(pixels, width, height) !== null;
}

/**
 * True when the drawn image has a pixel that is not opaque inside the box of its visible pixels, one pixel
 * in from each edge. A logo that fills its box (a photo, a square) has none, so its shape is not an outline.
 */
export function HasTransparentPixel(pixels: Uint8Array, width: number, height: number): boolean {
    const box = visibleBox(pixels, width, height);
    if (!box) {
        return false;
    }
    for (let y = box.Top + 1; y < box.Bottom; y++) {
        for (let x = box.Left + 1; x < box.Right; x++) {
            if (pixels[(y * width + x) * 4 + 3] < OPAQUE_ALPHA) {
                return true;
            }
        }
    }
    return false;
}

function visibleBox(pixels: Uint8Array, width: number, height: number): PixelBox | null {
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (pixels[(y * width + x) * 4 + 3] > 0) {
                left = Math.min(left, x);
                top = Math.min(top, y);
                right = Math.max(right, x);
                bottom = Math.max(bottom, y);
            }
        }
    }
    return right < 0 ? null : { Left: left, Top: top, Right: right, Bottom: bottom };
}
