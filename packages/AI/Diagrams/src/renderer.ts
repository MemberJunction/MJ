/**
 * @fileoverview Compatibility wrapper delegating deterministic declarative SVG rendering
 * to `@memberjunction/diagram-core/presets` (§3.4).
 *
 * @module @memberjunction/ai-diagrams
 */

import {
    MeasureDeclarativeTextWidth,
    RenderDeclarativeDiagramSvg,
} from '@memberjunction/diagram-core/presets';
import { DIAGRAM_CSS, type MJDiagramSpec } from './spec.js';

export { DIAGRAM_CSS };

/**
 * Character-class width table for accurate server-side SVG label measurement without a DOM.
 */
export function MeasureTextWidth(text: string | undefined, fontSizePx: number): number {
    return MeasureDeclarativeTextWidth(text, fontSizePx);
}

/**
 * Renders a normalized `MJDiagramSpec` into an SVG string adhering byte-for-byte
 * to the MJ Diagram Data Contract v1.
 */
export function RenderDiagramSvg(spec: MJDiagramSpec, prefix = 'mjd'): string {
    return RenderDeclarativeDiagramSvg(spec, prefix);
}
