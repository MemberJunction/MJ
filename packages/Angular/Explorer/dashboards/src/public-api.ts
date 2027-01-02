/*
 * Public API Surface of dashboards
 */

// Dashboards
export * from './EntityAdmin/entity-admin-dashboard.component';
export * from './ComponentStudio';
export * from './Scheduling/scheduling-dashboard.component';
export * from './Testing/testing-dashboard.component';
export * from './DataExplorer';
export * from './Communication/communication-dashboard.component';
export * from './Communication/compliance/communications-admin-dashboard.component';
export * from './Credentials';
export * from './SystemDiagnostics';
export * from './ThemeStudio/theme-studio-dashboard.component';
export * from './ThemeStudio/theme-studio-resource.component';
export * from './ThemeStudio/theme-manager-dashboard.component';
export * from './ThemeStudio/theme-manager-resource.component';
export * from './LoginStudio/login-studio-resource.component';
export * from './TourStudio/tour-studio-dashboard.component';
export * from './TourStudio/tour-studio.types';
export * from './TourStudio/tour-studio-agent-context';
export * from './DevTools';
export * from './Admin';
export * from './Lists';

// Export AI components as resources (BaseResourceComponent-based)
export {
  ExecutionMonitoringComponent,
  LoadExecutionMonitoringResource,
  PromptManagementComponent,
  AgentConfigurationComponent,
  ModelManagementComponent,
  SystemConfigurationComponent,
  AIRealtimeBridgesResourceComponent,
  LoadAIRealtimeBridgesResource,
  BaseAIWorkspaceContainerComponent,
  AIOperateContainerComponent,
  LoadAIOperateContainer,
  AIGovernanceContainerComponent,
  LoadAIGovernanceContainer,
  AIInfraContainerComponent,
  LoadAIInfraContainer,
  AIBuildContainerComponent,
  LoadAIBuildContainer,
  AIObserveContainerComponent,
  LoadAIObserveContainer,
  AIGovernanceAgreementsComponent,
  LoadAIGovernanceAgreements,
  AIGovernanceRequirementsComponent,
  LoadAIGovernanceRequirements,
  AIGovernanceCredentialsComponent,
  LoadAIGovernanceCredentials,
  AIGovernanceSimulatorComponent,
  LoadAIGovernanceSimulator,
  AIGovernanceRedactionComponent,
  LoadAIGovernanceRedaction,
  AIGovernanceAuditComponent,
  LoadAIGovernanceAudit,
  KPICardComponent,
  LiveExecutionWidgetComponent,
  TimeSeriesChartComponent,
  PerformanceHeatmapComponent,
  AgentRequestsResourceComponent,
  AutotaggingPipelineResourceComponent,
  TagsResourceComponent,
  LoadTagsResource,
  VectorManagementResourceComponent,
  DuplicateDetectionResourceComponent,
  AIAnalyticsResourceComponent,
  LoadAIAnalyticsResource,
  AnalyticsFilterBarComponent,
  AIOverviewHubComponent,
  LoadAIOverviewHub,
  AnalyticsExecutiveSummaryComponent,
  LoadAnalyticsExecutiveSummary,
  AnalyticsPromptRunsComponent,
  LoadAnalyticsPromptRuns,
  AnalyticsAgentRunsComponent,
  LoadAnalyticsAgentRuns,
  AnalyticsModelPerformanceComponent,
  LoadAnalyticsModelPerformance,
  AnalyticsCostBudgetComponent,
  LoadAnalyticsCostBudget,
  AnalyticsErrorAnalysisComponent,
  LoadAnalyticsErrorAnalysis,
  AnalyticsUsagePatternsComponent,
  LoadAnalyticsUsagePatterns,
  UsageExplorerComponent,
  LoadUsageExplorer
} from './AI/index';
export * from './AI/governance/ai-governance-core';

// Knowledge Hub components
export {
  KnowledgeConfigResourceComponent,
  LoadKnowledgeConfigResource
} from './KnowledgeHub/components/config/knowledge-config-resource.component';
export { SearchResultDetailComponent } from './KnowledgeHub/components/results-detail/search-result-detail.component';
export {
  ClusterVisualizationResourceComponent,
  LoadClusterVisualizationResource
} from './KnowledgeHub/components/clusters/cluster-visualization-resource.component';
export {
  VisualizeResourceComponent,
  LoadVisualizeResource
} from './KnowledgeHub/components/visualize/visualize-resource.component';
export { TagCloudComponent } from './KnowledgeHub/components/visualize/tag-cloud/tag-cloud.component';
export {
  SemanticGraphExplorerComponent,
  LoadSemanticGraphExplorerComponent
} from './KnowledgeHub/components/visualize/semantic-graph/semantic-graph-explorer.component';
export {
  CanonReviewQueueComponent,
  LoadCanonReviewQueueComponent
} from './KnowledgeHub/components/visualize/semantic-graph/canon-review-queue.component';
export {
  CanonFleetViewComponent,
  LoadCanonFleetViewComponent
} from './KnowledgeHub/components/visualize/semantic-graph/canon-fleet-view.component';
export {
  CanonDeleteWarningComponent,
  LoadCanonDeleteWarningComponent
} from './KnowledgeHub/components/visualize/semantic-graph/canon-delete-warning.component';
export { RecordDrilldownComponent } from './KnowledgeHub/components/visualize/record-drilldown/record-drilldown.component';
export {
  AnalyticsResourceComponent,
  LoadAnalyticsResource
} from './KnowledgeHub/components/analytics/analytics-resource.component';
export {
  FeaturePipelinesResourceComponent,
  LoadFeaturePipelinesResource
} from './KnowledgeHub/components/feature-pipelines/feature-pipelines-resource.component';

// Archiving components
export {
  ArchiveConfigResourceComponent,
  LoadArchiveConfigResource
} from './Archiving/components/archive-config-resource.component';
export {
  ArchiveRunsResourceComponent,
  LoadArchiveRunsResource
} from './Archiving/components/archive-runs-resource.component';

// Export Actions components as resources (BaseResourceComponent-based)
export {
  ActionsOverviewComponent,
  CodeManagementComponent,
  EntityIntegrationComponent,
  // Action Explorer components
  ActionExplorerComponent,
  ActionTreePanelComponent,
  ActionBreadcrumbComponent,
  ActionCardComponent,
  ActionListItemComponent,
  NewCategoryPanelComponent,
  NewActionPanelComponent,
  // State service
  ActionExplorerStateService
} from './Actions';

// Re-export Actions ExecutionMonitoringComponent (renamed to avoid conflict with AI version)
export { ActionExecutionMonitoringComponent } from './Actions/components/execution-monitoring.component';

// Export Scheduling components as resources (BaseResourceComponent-based)
export {
  SchedulingOverviewResourceComponent,
  SchedulingJobsResourceComponent,
  SchedulingActivityResourceComponent
} from './Scheduling/components';

// Export Communication components as resources
export {
  CommunicationMonitorResourceComponent
} from './Communication/communication-monitor-resource.component';
export {
  CommunicationComplianceAdminResourceComponent
} from './Communication/compliance/communication-compliance-admin-resource.component';
export {
  CommunicationLogsResourceComponent
} from './Communication/communication-logs-resource.component';
export {
  CommunicationProvidersResourceComponent
} from './Communication/communication-providers-resource.component';
export * from './AgentRelay/agent-relay-teams-resource.component';
export * from './AgentRelay/agent-relay-slack-resource.component';
export {
  CommunicationRunsResourceComponent
} from './Communication/communication-runs-resource.component';
export {
  CommunicationTemplatesResourceComponent
} from './Communication/communication-templates-resource.component';
export {
  NotificationAdminChannelsComponent
} from './Communication/notification-admin-channels.component';
export {
  NotificationEmailPreviewComponent
} from './Communication/notification-email-preview.component';
export {
  CommunicationsNewMessageResource,
  LoadCommunicationsNewMessageResource
} from './Communication/communication-new-message-resource.component';

// Export Testing components as resources (BaseResourceComponent-based)
export {
  TestingDashboardTabResourceComponent,
  TestingRunsResourceComponent,
  TestingAnalyticsResourceComponent,
  TestingReviewResourceComponent,
  TestingExplorerResourceComponent,
  TestingBenchmarksResourceComponent,
  TestingCanariesResourceComponent
} from './Testing/components';

// Query Browser
export {
  QueryBrowserResourceComponent
} from './QueryBrowser/query-browser-resource.component';

// Dashboard Browser
export {
  DashboardBrowserResourceComponent
} from './DashboardBrowser/dashboard-browser-resource.component';
export {
  DashboardShareDialogComponent,
  ShareDialogResult
} from './DashboardBrowser/dashboard-share-dialog.component';

// Dashboards app pages (the Library is DashboardBrowserResourceComponent above)
export { DashboardsCategoriesResourceComponent, LoadDashboardsCategoriesResource } from './DashboardBrowser/dashboards-categories-resource.component';
export * from './shared/dashboards-app.helpers';

// Home Application, Dashboard, Layered Card Grid & Compiled Default Widgets
export { HomeApplication } from './Home/home-application';
export { HomeDashboardComponent } from './Home/home-dashboard.component';
export * from './Home/home-layered-layout';
export {
  HomeQuickAccessWidgetComponent,
  HomeQuickAccessAppItem,
  HomeQuickAccessRecentItem,
  IsApplicationAccessibleForUser,
  LoadHomeQuickAccessWidget,
} from './Home/home-quick-access-widget.component';
export {
  HomePinnedShortcutsWidgetComponent,
  HomePinnedShortcutSummary,
  LoadHomePinnedShortcutsWidget,
} from './Home/home-pinned-shortcuts-widget.component';
export {
  HomeNotificationsSummaryWidgetComponent,
  HomeNotificationSummaryItem,
  LoadHomeNotificationsSummaryWidget,
} from './Home/home-notifications-summary-widget.component';

// Application Roles
export { ApplicationRolesResourceComponent, LoadApplicationRolesResource } from './ApplicationRoles/application-roles-resource.component';

// Realtime Recordings — review & replay recorded realtime sessions (audio + transcript)
export { RealtimeRecordingsDashboardComponent, LoadRealtimeRecordingsDashboard } from './RealtimeRecordings/realtime-recordings-dashboard.component';

// Telephony & Interaction Operations
export { TelephonyOperationsDashboardComponent } from './TelephonyOperations/telephony-operations-dashboard.component';
export * from './TelephonyOperations/telephony-operations-agent-context';

// Permissions admin — three independent resource tabs (Phase 2a/b/c — unified permissions)
export {
    PermissionsUserAccessResourceComponent,
    LoadPermissionsUserAccessResource,
} from './Permissions/user-access-resource.component';
export {
    PermissionsResourceAccessResourceComponent,
    LoadPermissionsResourceAccessResource,
} from './Permissions/resource-access-resource.component';
export {
    PermissionsAuditLogResourceComponent,
    LoadPermissionsAuditLogResource,
} from './Permissions/audit-log-resource.component';

// API Keys
export { APIKeysResourceComponent } from './APIKeys/api-keys-resource.component';
export { APIKeyCreateDialogComponent, APIKeyCreateResult } from './APIKeys/api-key-create-dialog.component';
export { APIKeyEditPanelComponent } from './APIKeys/api-key-edit-panel.component';
export { APIKeyListComponent, APIKeyFilter } from './APIKeys/api-key-list.component';
export { APIApplicationsPanelComponent } from './APIKeys/api-applications-panel.component';
export { APIScopesPanelComponent } from './APIKeys/api-scopes-panel.component';
export { APIUsagePanelComponent } from './APIKeys/api-usage-panel.component';

// MCP (Model Context Protocol)
export * from './MCP';

// Version History Dashboard Components
export * from './VersionHistory';

// Integration Dashboard
export * from './Integration';

// NOTE: DashboardsModule (backward-compatible wrapper that imports ALL feature modules) is
// intentionally not re-exported from the barrel to enable ESBuild code splitting.
// Consumers who need it: import { DashboardsModule } from '@memberjunction/ng-dashboards/module'

// Feature modules for lazy loading
export * from './core-dashboards.module';
export * from './ai-dashboards.module';
export * from './actions-dashboards.module';
export * from './testing-dashboards.module';
export * from './scheduling-dashboards.module';
export * from './rubrics-dashboards.module';
export * from './communication-dashboards.module';
export * from './agent-relay-dashboards.module';
export * from './credentials-dashboards.module';
export * from './data-explorer-dashboards.module';
export * from './lists-dashboards.module';
export * from './routines-dashboards.module';
export * from './component-studio-dashboards.module';
export * from './predictive-studio-dashboards.module';

// Workflows app — the workflow list, the Create Workflow front door, and the run history (D18/D19).
export * from './workflows-dashboards.module';
export * from './Workflows/workflows-dashboard.component';
export * from './Workflows/components/create-workflow.component';
export * from './Workflows/components/workflows-resource.component';
export * from './Workflows/components/workflow-runs-resource.component';
export * from './Workflows/workflows.types';
export { PredictiveStudioEngine } from './PredictiveStudio/engine/predictive-studio.engine';
export * from './DatabaseDesigner/database-designer-dashboards.module';
export { DatabaseDesignerDashboardComponent, LoadDatabaseDesignerDashboard } from './DatabaseDesigner/components/database-designer-dashboard.component';
export * from './shared/shared-dashboard-widgets.module';
export * from './archiving-dashboards.module';

// Work Queue app — operator dashboard over the WorkQueue.* remote operations (spec 09b)
export * from './work-queue-dashboards.module';
export { WorkQueueDashboardComponent } from './WorkQueue/work-queue-dashboard.component';

// Routines app — schedule AI agents to run on a cron cadence
export { UserRoutinesResourceComponent, LoadUserRoutinesResource } from './UserRoutines/user-routines-resource.component';

// Video Studio app — Productions, Brand Kits, and Archetypes resource tabs
export * from './video-studio-dashboards.module';
export * from './VideoStudio';

// Pages app — compose, preview, version and publish public pages (MJ Pages)
export * from './pages-dashboards.module';
export { PagesResourceComponent, LoadPagesResource, PAGES_PUBLISH_ACTION_NAME } from './Pages/pages-resource.component';
export * from './Pages/pages-agent-context';

// Web Studio app — Brand Kits, Split Tests and Visitors (its Pages tab is PagesResourceComponent above)
export * from './web-studio-dashboards.module';
export { BrandKitsResourceComponent } from './WebStudio/brand-kits-resource.component';
export { SplitTestsResourceComponent } from './WebStudio/split-tests-resource.component';
export { VisitorsResourceComponent, type InspectedVisitor } from './WebStudio/visitors-resource.component';
// NOTE: the Brand Kit view model (BrandKitAssetCard, PolicyCell, BuildPaletteAudit, …), the split-test
// analytics / charts / data loader, and the <mj-brand-kit-overview> / <mj-split-test-analytics> widgets
// moved to @memberjunction/ng-pages — import them from there (no cross-package re-exports).
export * from './WebStudio/brand-kits-agent-context';
export * from './WebStudio/split-tests-agent-context';
export * from './WebStudio/visitors-agent-context';
export * from './WebStudio/visitors-view-model';
export * from './WebStudio/web-studio-agent-helpers';

// Chief of Staff app: one resource component per nav item
export { BaseChiefOfStaffPage, type ChiefOfStaffClientTool } from './ChiefOfStaff/chief-of-staff-page-base';
export { ChiefOfStaffOverviewComponent, LoadChiefOfStaffOverview } from './ChiefOfStaff/chief-of-staff-overview.component';
export { ChiefOfStaffApprovalsComponent, LoadChiefOfStaffApprovals } from './ChiefOfStaff/chief-of-staff-approvals.component';
export { ChiefOfStaffAgentChannelsComponent, LoadChiefOfStaffAgentChannels } from './ChiefOfStaff/chief-of-staff-agent-channels.component';
export { ChiefOfStaffGovernanceComponent, LoadChiefOfStaffGovernance } from './ChiefOfStaff/chief-of-staff-governance.component';
export { ChiefOfStaffSimpleAgentViewComponent } from './ChiefOfStaff/chief-of-staff-simple-agent-view.component';
export { ChiefOfStaffGuidedSetupWizardComponent, type GuidedSetupAgentOption, type GuidedSetupWizardSaveResult } from './ChiefOfStaff/chief-of-staff-guided-setup-wizard.component';
export { ChiefOfStaffSetupHelperPanelComponent } from './ChiefOfStaff/chief-of-staff-setup-helper-panel.component';
export { ChiefOfStaffRuleBuilderSimulatorComponent } from './ChiefOfStaff/chief-of-staff-rule-builder-simulator.component';
export { ChiefOfStaffFollowedSurfacesComponent, LoadChiefOfStaffFollowedSurfaces } from './ChiefOfStaff/chief-of-staff-followed-surfaces.component';
export * from './ChiefOfStaff/chief-of-staff-agent-context';
export * from './ChiefOfStaff/chief-of-staff-live-refresh';

// My Connected Accounts app & agent-scoped connected accounts panel
export {
  ConnectedAccountsResourceComponent,
  LoadConnectedAccountsResource,
} from './ConnectedAccounts/connected-accounts-resource.component';
export {
  ConnectAccountWizardComponent,
  type ConnectWizardOAuthSubmitEvent,
  type ConnectWizardSecretSubmitEvent,
  type ConnectWizardStep,
} from './ConnectedAccounts/connect-account-wizard.component';
export {
  ConnectedAccountBindingsDrawerComponent,
  type BindingsDrawerTargetSection,
} from './ConnectedAccounts/connected-account-bindings-drawer.component';
export {
  AgentConnectedAccountsPanelComponent,
  type AgentConnectedAccountRow,
} from './ConnectedAccounts/agent-connected-accounts-panel.component';
export * from './ConnectedAccounts/connected-accounts-helpers';
export * from './ConnectedAccounts/connected-accounts-work-surfaces.helpers';
export * from './ConnectedAccounts/connected-accounts-view-models';
export * from './ConnectedAccounts/connected-accounts-api';

// Health & Telemetry Observatory
export * from './HealthObservatory';

// Admin Limits Governance Resource
export * from './AdminLimits';
export * from './AdminEgressGovernance';
export * from './AdminOverrides';

// Notetaker Studio Explorer Resource (L3 wrapper over <mj-notetaker-studio>)
export * from './Notetaker';

// Inbox Explorer Resource (thin L4A wrapper over <mj-inbox-connected-workspace>)
export * from './Inbox';
export { InboxDashboardsModule } from './inbox-dashboards.module';

// Record Digests Explorer Resource
export * from './RecordDigests';
export { RecordDigestsDashboardsModule } from './record-digests-dashboards.module';
