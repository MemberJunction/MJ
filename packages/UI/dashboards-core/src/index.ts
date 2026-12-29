/**
 * @fileoverview Main DOM-free, framework-agnostic L0 entrypoint for `@memberjunction/dashboards-core`.
 *
 * Safe to import from Node, Vitest, React Native / Hermes, Electron main, and any browser app
 * with zero `@angular/*`, zero DOM, and zero runtime `golden-layout` dependencies.
 *
 * For the optional pure-JS Golden Layout 2.x DOM host adapter, import from
 * `@memberjunction/dashboards-core/golden-layout-dom`.
 */

export * from './part-type-registry.js';
export * from './dashboard-properties.js';
export * from './dashboard-types.js';
export * from './dashboard-config-validator.js';
export * from './part-inputs-editor.js';
export * from './dashboard-layout-editor.js';
export * from './dashboard-layout-preview.js';
export * from './widget-discovery-types.js';
export * from './card-grid-geometry.js';
export * from './card-grid-layout.js';
export * from './dashboard-config-codec.js';
export * from './entity-bound-dashboard.js';
