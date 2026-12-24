/**
 * Public API surface of `@memberjunction/ng-data-viewer` (`L2A`).
 * Source-agnostic Angular `<mj-data-viewer>` orchestrating all 13 PascalCase
 * `IDataRenderer` implementations over pure L1A widgets, canonical `IDisplayConfiguration`,
 * synchronous `MJCancellableEventArgs` propagation, FLS/FK enforcement, and legacy
 * `IViewRenderer` bridging.
 */

export * from './lib/contracts/data-renderer.contracts';
export * from './lib/contracts/data-viewer-nesting.token';
export * from './lib/contracts/data-viewer.events';
export * from './lib/contracts/grid-dashboard-detail.contracts';
export * from './lib/helpers';
export * from './lib/registry/data-view-type.registry';
export * from './lib/renderers/base-data-renderer.directive';
export * from './lib/renderers/grid-data-renderer.component';
export * from './lib/renderers/form-contribution-detail-host.component';
export * from './lib/renderers/dashboard-detail-host.component';
export * from './lib/renderers/grid-row-detail-composer.component';
export * from './lib/renderers/cards-data-renderer.component';
export * from './lib/renderers/kanban-data-renderer.component';
export * from './lib/renderers/chart-data-renderer.component';
export * from './lib/renderers/pivot-data-renderer.component';
export * from './lib/renderers/timeline-data-renderer.component';
export * from './lib/renderers/gantt-data-renderer.component';
export * from './lib/renderers/calendar-data-renderer.component';
export * from './lib/renderers/map-data-renderer.component';
export * from './lib/renderers/cluster-data-renderer.component';
export * from './lib/renderers/tag-cloud-data-renderer.component';
export * from './lib/renderers/graph-data-renderer.component';
export * from './lib/renderers/hierarchy-data-renderer.component';
export * from './lib/prop-sheets/display-config-prop-sheet.component';
export * from './lib/prop-sheets/master-detail-prop-sheet.component';
export * from './lib/data-viewer/data-viewer.component';
export * from './lib/data-viewer.module';

export { BuildRowKey, RowKeysEqual } from './lib/helpers/fls-fk.helper';
