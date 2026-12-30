/**
 * Pure L0 declarative diagram presets & compatibility subpath entry point
 * (`@memberjunction/diagram-core/presets`, §3.4).
 *
 * Zero DOM dependencies. Exposes the relocated deterministic declarative spec validator,
 * Data Contract v1 SVG renderer, and editable `DiagramDocument` preset converter.
 */

export * from './declarative-spec.js';
export * from './declarative-validation.js';
export * from './declarative-renderer.js';
export * from './to-document.js';
