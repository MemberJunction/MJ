// Constants
export * from './integration-constants';

// Services
export * from './services/integration-data.service';
export * from './services/integration-feedback.service';
export * from './services/integration-overview-data.service';

// Shared Components
export * from './components/shared/integration-toast-host.component';
export * from './components/shared/integration-error-banner.component';
export * from './components/shared/integration-schedule-drawer.component';

// Overview (composable card-grid dashboard)
export * from './components/overview/overview.component';

// Connections (directory + 4-tab detail workspace)
export * from './components/connections/connections.component';
export * from './components/connections/schema-drift-tab.component';
export * from './components/connections/connection-settings-tab.component';

// Visual Field Editor
export * from './components/visual-editor/visual-editor.component';

// Activity (sync history + monitoring)
export * from './components/activity/activity.component';

// Schedules (compact fleet matrix + 24h timeline)
export * from './components/schedules/schedules.component';

// Connector analytics (what each connector did in its sync runs)
export * from './components/connector-analytics/connector-analytics.component';

// Composable Dashboard Part Widgets
export * from './widgets/integration-kpi-summary-widget.component';
export * from './widgets/integration-health-grid-widget.component';
export * from './widgets/integration-recent-activity-widget.component';
export * from './widgets/integration-sync-volume-widget.component';
export * from './widgets/integration-schedule-timeline-widget.component';
export * from './widgets/integration-drift-alerts-widget.component';
export * from './widgets/integration-connector-health-widget.component';
export * from './widgets/integration-active-ops-widget.component';

// Flat file import wizard (end-user multi-entity CSV/TSV/XLSX import)
export * from './components/flat-file-import/flat-file-import-wizard.component';
export * from './components/flat-file-import/flat-file-import.helpers';

// Module
export * from './integration.module';
