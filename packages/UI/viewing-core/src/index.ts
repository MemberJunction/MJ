// Types, Schemas & Contracts (L2 MJ-aware generic viewing core)
// Note: For L3 source-bound data sources (EntityViewDataSource, SavedQueryDataSource, RuntimeDataSource),
// import from '@memberjunction/viewing-core/datasources'.
export * from './types/view-metadata.types.js';
export * from './types/view-config-schemas.js';

// IMJDatasetSchema & 3 Canonical Schema Adapters (Entity, Query, Runtime) + FLS-safe Smart Defaults
export * from './schema/index.js';

// View-Type Registry Core (13-modality schema-driven evaluation)
export * from './registry/view-type-registry.core.js';

// Filter Pill Adapter & PR #7481 AST Shapes
export * from './filters/filter-pill.adapter.js';

// Query Planner
export * from './query/viewer-query-planner.js';
export * from './query/view-type-required-fields.util.js';

// Inline & Bulk Grid Edit Session (+ Entity.BulkUpdateField Remote Operation Contract)
export * from './editing/bulk-update.operation.js';
export * from './editing/grid-edit-session.util.js';
export * from './editing/bulk-edit-auth-policy.js';
export * from './editing/bulk-execute-field-rules.operation.js';
export * from './editing/bulk-edit-suggest-rules.operation.js';
export * from './editing/bulk-edit-session.core.js';

// Workspace Draft State & Layout Preferences
export * from './workspace/workspace-preferences.js';
export * from './workspace/workspace-draft-state.js';

// Utilities & Formatters
export * from './utils/record.util.js';
export * from './utils/aggregate-field.util.js';
export * from './utils/export-column.util.js';
export * from './utils/highlight.util.js';
export * from './utils/pill-color.util.js';
export * from './utils/field-formatter.core.js';
export * from './utils/column-layout.core.js';
export * from './utils/card-template.engine.js';
export * from './utils/smart-view-defaults.js';
export * from './utils/view-type-preview-motif.util.js';

// Projection Engines (Calendar, Kanban, Pivot, Chart, Timeline Gantt, Grid Formatting, TagCloud, Cluster, Spatial)
export * from './projections/calendar-placement.js';
export * from './projections/kanban-grouping.engine.js';
export * from './projections/kanban-board-state.js';
export * from './projections/pivot-aggregator.engine.js';
export * from './projections/chart-series.engine.js';
export * from './projections/timeline-gantt.engine.js';
export * from './projections/grid-formatting.engine.js';
export * from './projections/tag-cloud.engine.js';
export * from './projections/cluster-geometry.util.js';
export * from './projections/spatial-filter.util.js';

// Master-Detail Inbound Relationship Discovery, Saved Views & Form Contribution Driver Contracts
export * from './relationships/inbound-relationships.js';
export * from './relationships/saved-view-detail.helper.js';
export * from './contracts/form-detail-contribution.contracts.js';

// Bidirectional View <-> Query Interoperability Kernel (Grain Analyzer, Discovery, Binding Compilers)
export * from './interoperability/index.js';
