/**
 * `@memberjunction/display-core` — Pure L0 Display Core.
 * Zero MemberJunction runtime, zero framework, zero DOM dependencies.
 */

// Canonical L0 event hierarchy (re-exported from @memberjunction/ui-primitives-core/core — zero class duplication)
export * from './events/index.js';

// Core schemas, persisted display configuration, and 13-modality config validators
export * from './types/dataset-schema.js';
export * from './types/display-config.js';
export * from './types/view-type-config-schemas.js';

// Pure utilities
export * from './utils/date-utils.js';
export * from './utils/smart-display-defaults.js';
export * from './utils/display-availability.js';
export * from './utils/preview-motif.util.js';
export * from './utils/column-layout.engine.js';
export * from './utils/field-name-tokens.util.js';
export * from './utils/tabular-export.util.js';
export * from './utils/export-workbook.util.js';
export * from './utils/cluster-palette.util.js';
export * from './utils/field-formatter.engine.js';

// All 13 pure projection & layout engines
export * from './engines/grid-formatting.engine.js';
export * from './engines/master-detail.engine.js';
export * from './engines/card-template.engine.js';
export * from './engines/kanban-grouping.engine.js';
export * from './engines/kanban-board-state.engine.js';
export * from './engines/chart-series.engine.js';
export * from './engines/pivot-aggregator.engine.js';
export * from './engines/pivot-conditional-format.engine.js';
export * from './engines/timeline-projection.engine.js';
export * from './engines/gantt-calendar.engine.js';
export * from './engines/gantt-cpm.engine.js';
export * from './engines/gantt-wbs.engine.js';
export * from './engines/calendar-placement.engine.js';
export * from './engines/spatial-filter.engine.js';
export * from './engines/cluster-geometry.engine.js';
export * from './engines/tag-cloud.engine.js';
export * from './engines/graph-layout.engine.js';
export * from './engines/hierarchy-layout.engine.js';
export * from './engines/drilldown-tabs.engine.js';
export * from './engines/bulk-edit-studio.engine.js';

// Canonical keyboard shortcut & ARIA map for all 13 display widgets (+ Tree)
export * from './dom/keyboard-map.js';
