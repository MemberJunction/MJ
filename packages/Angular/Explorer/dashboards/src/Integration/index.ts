// Services
export * from './services/integration-data.service';

// Overview (default landing page)
export * from './components/overview/overview.component';

// Pipelines (visual SVG canvas)
export * from './components/pipelines/pipelines.component';

// Connections (connection management + wizard)
export * from './components/connections/connections.component';

// Mapping Workspace (field mapping editor)
export * from './components/mapping-workspace/mapping-workspace.component';

// Activity (sync history + monitoring)
export * from './components/activity/activity.component';

// Schedules (sync schedule management)
export * from './components/schedules/schedules.component';

// Connector analytics (what each connector did in its sync runs)
export * from './components/connector-analytics/connector-analytics.component';

// Flat file import wizard (end-user multi-entity CSV/TSV/XLSX import)
export * from './components/flat-file-import/flat-file-import-wizard.component';
export * from './components/flat-file-import/flat-file-import.helpers';

// Widgets
export * from './components/widgets/integration-card.component';
export * from './components/widgets/run-history-panel.component';

// Module
export * from './integration.module';
