/**
 * @fileoverview Compatibility wrapper delegating declarative spec validation and normalization
 * to `@memberjunction/diagram-core/presets` (§3.4).
 *
 * @module @memberjunction/ai-diagrams
 */

import { ValidateDeclarativeDiagramSpec } from '@memberjunction/diagram-core/presets';
import type { MJDiagramValidationResult } from './spec.js';

const MAX_NODES = 40;
const MAX_EDGES = 80;

/** Published compatibility limits mirroring the relocated declarative spec validator. */
export const DIAGRAM_SPEC_LIMITS: Readonly<{ MaxNodes: number; MaxEdges: number }> = Object.freeze({
    MaxNodes: MAX_NODES,
    MaxEdges: MAX_EDGES,
});

/**
 * Validates and normalizes an input diagram specification. `fallbackKind` fills in a missing `kind`;
 * when both are set they must match.
 */
export function ValidateDiagramSpec(rawInput: unknown, fallbackKind?: string): MJDiagramValidationResult {
    return ValidateDeclarativeDiagramSpec(rawInput, fallbackKind);
}
