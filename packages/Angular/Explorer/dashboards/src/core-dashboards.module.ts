import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJClickableDirective,
  MJDatepickerComponent,
  MJWindowComponent,
  MJWindowTitlebarComponent,
  MJDialogComponent,
  MJDialogActionsComponent,
  MJDropdownComponent,
  MJComboboxComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageBodyComponent,
  MJPageSearchComponent,
  MJSplitPaneComponent,
  MJFilterPopoverComponent,
  MJFilterPanelComponent,
  MJFilterChipComponent,
  MJPageHeaderInteriorComponent,
  MJPageBodyInteriorComponent,
  MJViewToggleComponent,
  MJStatBadgeComponent,
  MJRefreshButtonComponent,
  MJLeftNavComponent,
  MJLeftNavContentComponent,
  MJSwitchComponent,
  MJTabNavComponent,
  MJEmptyStateComponent,
  MJAlertComponent,
  MJAccordionModule
} from '@memberjunction/ng-ui-components';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJIconComponent,
  MJMetricComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJSurfaceComponent
} from '@memberjunction/ui-primitives-core/angular';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { UserSettingsModule } from '@memberjunction/ng-explorer-settings/user-settings.module';
import { DashboardEditorModule } from './dashboard-editor.module';
import { EntityRelationshipDiagramModule } from '@memberjunction/ng-entity-relationship-diagram';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { MJTabStripModule } from '@memberjunction/ng-tabstrip';
import { MJWorkspaceTabStripComponent } from '@memberjunction/ng-ui-components';
import { QueryViewerModule } from '@memberjunction/ng-query-viewer';
import { DashboardViewerModule, DashboardNameDialogComponent } from '@memberjunction/ng-dashboard-viewer';
import { VersionsModule } from '@memberjunction/ng-versions';
import { ExportServiceModule } from '@memberjunction/ng-export-service';
import { NgTreesModule } from '@memberjunction/ng-trees';
import { ResourcePermissionsModule } from '@memberjunction/ng-resource-permissions';
import { ProjectsModule } from '@memberjunction/ng-projects';
import { SharedPipesModule } from './shared/shared-pipes.module';

// Core components — eagerly loaded, most-visited pages
import { EntityAdminDashboardComponent } from './EntityAdmin/entity-admin-dashboard.component';
import { HomeDashboardComponent } from './Home/home-dashboard.component';
import { HomeDashboardSwitcherComponent } from './Home/home-dashboard-switcher.component';
import { HomeQuickAccessWidgetComponent, LoadHomeQuickAccessWidget } from './Home/home-quick-access-widget.component';
import { HomePinnedShortcutsWidgetComponent, LoadHomePinnedShortcutsWidget } from './Home/home-pinned-shortcuts-widget.component';
import { HomeNotificationsSummaryWidgetComponent, LoadHomeNotificationsSummaryWidget } from './Home/home-notifications-summary-widget.component';
import { ActionPinConfigDialogComponent } from './Home/action-pin-config-dialog.component';
import { ActionPinRunnerDialogComponent } from './Home/action-pin-runner-dialog.component';
// HomeApplication is a non-Angular class registered via @RegisterClass(BaseApplication, 'HomeApplication').
// It must be imported here so ESBuild includes it in this chunk, making it discoverable
// via the lazy loading system when ApplicationManager calls CreateInstanceAsync.
import { HomeApplication } from './Home/home-application';
import { SystemDiagnosticsComponent } from './SystemDiagnostics/system-diagnostics.component';
import {
  SystemHealthWidgetComponent,
  SYSTEM_HEALTH_WIDGET_CLASS,
  LoadSystemHealthWidget
} from './SystemDiagnostics/system-health-widget.component';
import { HealthObservatoryComponent } from './HealthObservatory/health-observatory.component';
import { TelemetrySharingComponent } from './Admin/telemetry-sharing.component';
import { AdminLimitsResourceComponent } from './AdminLimits/admin-limits-resource.component';
import { AdminEgressGovernancePanelComponent } from './AdminEgressGovernance/admin-egress-governance-panel.component';
import { AdminEgressGovernanceResourceComponent, LoadAdminEgressGovernanceResource } from './AdminEgressGovernance/admin-egress-governance-resource.component';
import { AdminMetadataOverridesResourceComponent } from './AdminOverrides/admin-metadata-overrides-resource.component';
import { ThemeStudioDashboardComponent } from './ThemeStudio/theme-studio-dashboard.component';
import { ThemeStudioResourceComponent } from './ThemeStudio/theme-studio-resource.component';
import { ThemeManagerDashboardComponent } from './ThemeStudio/theme-manager-dashboard.component';
import { ThemeManagerResourceComponent } from './ThemeStudio/theme-manager-resource.component';
import { LoginStudioResourceComponent } from './LoginStudio/login-studio-resource.component';
import { TourStudioDashboardComponent } from './TourStudio/tour-studio-dashboard.component';
// Developer Tools
import { AppStateInspectorComponent } from './DevTools/app-state-inspector.component';
import { LayoutInspectorComponent } from './DevTools/layout-inspector.component';
import { ClassRegistryInspectorComponent } from './DevTools/class-registry.component';
import { LazyModuleStatusComponent } from './DevTools/lazy-module-status.component';
import { SettingsExplorerComponent } from './DevTools/settings-explorer.component';
import { EventMonitorComponent } from './DevTools/event-monitor.component';
import { GraphQLConsoleComponent } from './DevTools/graphql-console.component';
import { GridWidthLabComponent } from './DevTools/grid-width-lab.component';
import { TabStripLabComponent } from './DevTools/tab-strip-lab.component';
// Admin Containers, Overview, Analytics, Hubs & Compiled Widgets
import { AdminOverviewResourceComponent, LoadAdminOverviewResource } from './Admin/admin-overview-resource.component';
import { AdminAnalyticsAuditComponent, LoadAdminAnalyticsAudit } from './Admin/admin-analytics-audit.component';
import { AdminSystemDevComponent, LoadAdminSystemDev } from './Admin/admin-system-dev.component';
import { AdminAuthorizationsResourceComponent, LoadAdminAuthorizationsResource } from './Admin/admin-authorizations-resource.component';
import { AdminUsageMembersComponent, LoadAdminUsageMembersResource } from './Admin/analytics/admin-usage-members.component';
import { AdminUsageContentComponent, LoadAdminUsageContentResource } from './Admin/analytics/admin-usage-content.component';
import { AdminUsageAIComponent, LoadAdminUsageAIResource } from './Admin/analytics/admin-usage-ai.component';
import { AdminAuditErrorsComponent, LoadAdminAuditErrorsResource } from './Admin/analytics/admin-audit-errors.component';
import {
  AdminMemberAdoptionWidgetComponent,
  ADMIN_MEMBER_ADOPTION_WIDGET_CLASS,
  LoadAdminMemberAdoptionWidget
} from './Admin/widgets/admin-member-adoption-widget.component';
import {
  AdminTopMembersWidgetComponent,
  ADMIN_TOP_MEMBERS_WIDGET_CLASS,
  LoadAdminTopMembersWidget
} from './Admin/widgets/admin-top-members-widget.component';
import {
  AdminSecurityWatchlistWidgetComponent,
  ADMIN_SECURITY_WATCHLIST_WIDGET_CLASS,
  LoadAdminSecurityWatchlistWidget
} from './Admin/widgets/admin-security-watchlist-widget.component';
import {
  AdminRuntimeTelemetryWidgetComponent,
  ADMIN_RUNTIME_TELEMETRY_WIDGET_CLASS,
  LoadAdminRuntimeTelemetryWidget
} from './Admin/widgets/admin-runtime-telemetry-widget.component';
import { AdminDevToolsResourceComponent } from './Admin/admin-dev-tools-resource.component';
import { AdminIdentityAccessComponent } from './Admin/admin-identity-access.component';
import { BulkOperationsContainerComponent } from './BulkOperations/bulk-operations-container.component';
import { BulkOperationsOperationsComponent } from './BulkOperations/bulk-operations-operations.component';
import { BulkOperationsRunHistoryComponent } from './BulkOperations/bulk-operations-run-history.component';
import { RecordProcessStudioComponent, RecordProcessHistoryComponent } from '@memberjunction/ng-record-process-studio';
import { AdminDataSchemaComponent } from './Admin/admin-data-schema.component';
import { AdminMonitoringComponent } from './Admin/admin-monitoring.component';
import { QueryBrowserResourceComponent } from './QueryBrowser/query-browser-resource.component';
import { DashboardBrowserResourceComponent } from './DashboardBrowser/dashboard-browser-resource.component';
import { DashboardsCategoriesResourceComponent } from './DashboardBrowser/dashboards-categories-resource.component';
// API Keys
import { APIKeysResourceComponent } from './APIKeys/api-keys-resource.component';
import { APIKeyCreateDialogComponent } from './APIKeys/api-key-create-dialog.component';
import { APIKeyEditPanelComponent } from './APIKeys/api-key-edit-panel.component';
import { APIKeyListComponent } from './APIKeys/api-key-list.component';
import { APIApplicationsPanelComponent } from './APIKeys/api-applications-panel.component';
import { APIScopesPanelComponent } from './APIKeys/api-scopes-panel.component';
import { APIUsagePanelComponent } from './APIKeys/api-usage-panel.component';
// Application Roles
import { ApplicationRolesResourceComponent } from './ApplicationRoles/application-roles-resource.component';
// Realtime Recordings (recorded realtime sessions — replay audio + transcript)
import { RealtimeRecordingsDashboardComponent } from './RealtimeRecordings/realtime-recordings-dashboard.component';
import { TelephonyOperationsDashboardComponent } from './TelephonyOperations/telephony-operations-dashboard.component';
import { MJStorageMediaPlayerComponent } from '@memberjunction/ng-media-player';
import { AngularSplitModule } from 'angular-split';
// Permissions (Phase 2a/b/c — unified permissions admin); three independent resources
import { PermissionsUserAccessResourceComponent } from './Permissions/user-access-resource.component';
import { PermissionsResourceAccessResourceComponent } from './Permissions/resource-access-resource.component';
import { PermissionsAuditLogResourceComponent } from './Permissions/audit-log-resource.component';
// Version History
import { VersionHistoryLabelsResourceComponent } from './VersionHistory/components/labels-resource.component';
import { VersionHistoryDiffResourceComponent } from './VersionHistory/components/diff-resource.component';
import { VersionHistoryRestoreResourceComponent } from './VersionHistory/components/restore-resource.component';
import { VersionHistoryGraphResourceComponent } from './VersionHistory/components/graph-resource.component';

/**
 * CoreDashboardsModule — eagerly loaded core features: Home, EntityAdmin,
 * SystemDiagnostics, QueryBrowser, the Dashboards app pages (Library, Categories),
 * the shared dashboard editor, APIKeys, VersionHistory.
 */
@NgModule({
  declarations: [
    BulkOperationsContainerComponent,
    BulkOperationsOperationsComponent,
    BulkOperationsRunHistoryComponent,
    EntityAdminDashboardComponent,
    HomeDashboardComponent,
    HomeDashboardSwitcherComponent,
    HomeQuickAccessWidgetComponent,
    HomePinnedShortcutsWidgetComponent,
    HomeNotificationsSummaryWidgetComponent,
    ThemeStudioDashboardComponent,
    ThemeStudioResourceComponent,
    ThemeManagerDashboardComponent,
    ThemeManagerResourceComponent,
    TourStudioDashboardComponent,
    ActionPinConfigDialogComponent,
    ActionPinRunnerDialogComponent,
    SystemDiagnosticsComponent,
    HealthObservatoryComponent,
    TelemetrySharingComponent,
    AdminLimitsResourceComponent,
    AdminEgressGovernancePanelComponent,
    AdminEgressGovernanceResourceComponent,
    AdminMetadataOverridesResourceComponent,
    AppStateInspectorComponent,
    LayoutInspectorComponent,
    ClassRegistryInspectorComponent,
    LazyModuleStatusComponent,
    SettingsExplorerComponent,
    EventMonitorComponent,
    GraphQLConsoleComponent,
    GridWidthLabComponent,
    TabStripLabComponent,
    AdminOverviewResourceComponent,
    AdminAnalyticsAuditComponent,
    AdminSystemDevComponent,
    AdminAuthorizationsResourceComponent,
    AdminUsageMembersComponent,
    AdminUsageContentComponent,
    AdminUsageAIComponent,
    AdminAuditErrorsComponent,
    AdminDevToolsResourceComponent,
    AdminIdentityAccessComponent,
    AdminDataSchemaComponent,
    AdminMonitoringComponent,
    QueryBrowserResourceComponent,
    DashboardBrowserResourceComponent,
    DashboardsCategoriesResourceComponent,
    // API Keys
    APIKeysResourceComponent,
    APIKeyCreateDialogComponent,
    APIKeyEditPanelComponent,
    APIKeyListComponent,
    APIApplicationsPanelComponent,
    APIScopesPanelComponent,
    APIUsagePanelComponent,
    // Application Roles
    ApplicationRolesResourceComponent,
    // Realtime Recordings
    RealtimeRecordingsDashboardComponent,
    // Telephony Operations Dashboard
    TelephonyOperationsDashboardComponent,
    // Permissions admin — three independent resource tabs
    PermissionsUserAccessResourceComponent,
    PermissionsResourceAccessResourceComponent,
    PermissionsAuditLogResourceComponent,
    // Version History
    VersionHistoryLabelsResourceComponent,
    VersionHistoryDiffResourceComponent,
    VersionHistoryRestoreResourceComponent,
    VersionHistoryGraphResourceComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    EntityViewerModule,
    MJTabStripModule,
    MJWorkspaceTabStripComponent,
    MJButtonDirective,
    MJClickableDirective,
    MJDatepickerComponent,
    MJWindowComponent,
    MJWindowTitlebarComponent,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJDropdownComponent,
    MJComboboxComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJSplitPaneComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJFilterChipComponent,
    MJPageHeaderInteriorComponent,
    MJPageBodyInteriorComponent,
    MJViewToggleComponent,
    MJStatBadgeComponent,
    MJRefreshButtonComponent,
    MJLeftNavComponent,
    MJLeftNavContentComponent,
    MJSwitchComponent,
    MJTabNavComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJAccordionModule,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJMetricComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
    SystemHealthWidgetComponent,
    AdminMemberAdoptionWidgetComponent,
    AdminRuntimeTelemetryWidgetComponent,
    AdminTopMembersWidgetComponent,
    AdminSecurityWatchlistWidgetComponent,
    ContainerDirectivesModule,
    SharedGenericModule,
    RecordProcessStudioComponent,
    RecordProcessHistoryComponent,
    CodeEditorModule,
    UserSettingsModule,
    DashboardEditorModule,
    EntityRelationshipDiagramModule,
    QueryViewerModule,
    DashboardViewerModule,
    DashboardNameDialogComponent,
    VersionsModule,
    ExportServiceModule,
    NgTreesModule,
    ResourcePermissionsModule,
    ProjectsModule,
    SharedPipesModule,
    AngularSplitModule,
    MJStorageMediaPlayerComponent,
    LoginStudioResourceComponent  // Standalone: the Login Studio app's sign-in page designer
  ],
  exports: [
    LoginStudioResourceComponent,
    BulkOperationsContainerComponent,
    BulkOperationsOperationsComponent,
    BulkOperationsRunHistoryComponent,
    EntityAdminDashboardComponent,
    HomeDashboardComponent,
    HomeQuickAccessWidgetComponent,
    HomePinnedShortcutsWidgetComponent,
    HomeNotificationsSummaryWidgetComponent,
    ThemeStudioDashboardComponent,
    ThemeStudioResourceComponent,
    ThemeManagerDashboardComponent,
    ThemeManagerResourceComponent,
    TourStudioDashboardComponent,
    SystemDiagnosticsComponent,
    SystemHealthWidgetComponent,
    AdminMemberAdoptionWidgetComponent,
    AdminRuntimeTelemetryWidgetComponent,
    AdminTopMembersWidgetComponent,
    AdminSecurityWatchlistWidgetComponent,
    AdminOverviewResourceComponent,
    AdminAnalyticsAuditComponent,
    AdminSystemDevComponent,
    AdminAuthorizationsResourceComponent,
    AdminUsageMembersComponent,
    AdminUsageContentComponent,
    AdminUsageAIComponent,
    AdminAuditErrorsComponent,
    HealthObservatoryComponent,
    TelemetrySharingComponent,
    AdminLimitsResourceComponent,
    AdminEgressGovernancePanelComponent,
    AdminEgressGovernanceResourceComponent,
    AdminMetadataOverridesResourceComponent,
    AppStateInspectorComponent,
    LayoutInspectorComponent,
    ClassRegistryInspectorComponent,
    LazyModuleStatusComponent,
    SettingsExplorerComponent,
    EventMonitorComponent,
    GraphQLConsoleComponent,
    GridWidthLabComponent,
    TabStripLabComponent,
    AdminOverviewResourceComponent,
    AdminAnalyticsAuditComponent,
    AdminSystemDevComponent,
    AdminAuthorizationsResourceComponent,
    AdminUsageMembersComponent,
    AdminUsageContentComponent,
    AdminUsageAIComponent,
    AdminAuditErrorsComponent,
    AdminDevToolsResourceComponent,
    AdminIdentityAccessComponent,
    AdminDataSchemaComponent,
    AdminMonitoringComponent,
    QueryBrowserResourceComponent,
    DashboardBrowserResourceComponent,
    DashboardsCategoriesResourceComponent,
    DashboardEditorModule,
    APIKeysResourceComponent,
    APIKeyCreateDialogComponent,
    APIKeyEditPanelComponent,
    APIKeyListComponent,
    APIApplicationsPanelComponent,
    APIScopesPanelComponent,
    APIUsagePanelComponent,
    ApplicationRolesResourceComponent,
    RealtimeRecordingsDashboardComponent,
    TelephonyOperationsDashboardComponent,
    PermissionsUserAccessResourceComponent,
    PermissionsResourceAccessResourceComponent,
    PermissionsAuditLogResourceComponent,
    VersionHistoryLabelsResourceComponent,
    VersionHistoryDiffResourceComponent,
    VersionHistoryRestoreResourceComponent,
    VersionHistoryGraphResourceComponent,
    SharedPipesModule
  ]
})
export class CoreDashboardsModule {
  constructor() {
    LoadSystemHealthWidget();
    LoadAdminMemberAdoptionWidget();
    LoadAdminRuntimeTelemetryWidget();
    LoadAdminTopMembersWidget();
    LoadAdminSecurityWatchlistWidget();
    LoadAdminOverviewResource();
    LoadAdminAnalyticsAudit();
    LoadAdminSystemDev();
  LoadAdminEgressGovernanceResource();
    LoadAdminAuthorizationsResource();
    LoadAdminUsageMembersResource();
    LoadAdminUsageContentResource();
    LoadAdminUsageAIResource();
    LoadAdminAuditErrorsResource();
  }
}

export {
  SystemHealthWidgetComponent,
  SYSTEM_HEALTH_WIDGET_CLASS,
  LoadSystemHealthWidget,
  AdminMemberAdoptionWidgetComponent,
  ADMIN_MEMBER_ADOPTION_WIDGET_CLASS,
  LoadAdminMemberAdoptionWidget,
  AdminTopMembersWidgetComponent,
  ADMIN_TOP_MEMBERS_WIDGET_CLASS,
  LoadAdminTopMembersWidget,
  AdminSecurityWatchlistWidgetComponent,
  ADMIN_SECURITY_WATCHLIST_WIDGET_CLASS,
  LoadAdminSecurityWatchlistWidget,
  AdminRuntimeTelemetryWidgetComponent,
  ADMIN_RUNTIME_TELEMETRY_WIDGET_CLASS,
  LoadAdminRuntimeTelemetryWidget
};

// Re-export types needed by consumers via subpath import
export type { ShareDialogResult } from './DashboardBrowser/dashboard-share-dialog.component';
export { DashboardShareDialogComponent } from './DashboardBrowser/dashboard-share-dialog.component';
export { DashboardEditorComponent } from './DashboardEditor/dashboard-editor.component';
export { DashboardLayerBarComponent } from './DashboardEditor/dashboard-layer-bar.component';
export { DashboardViewerFactory } from './DashboardEditor/dashboard-viewer-factory';
export * from './DashboardEditor/dashboard-editor.types';
export * from './DashboardEditor/dashboard-layer-state';
export * from './DashboardEditor/dashboard-user-state-storage';

// Re-export HomeApplication so it's reachable from this subpath for lazy loading.
// The @RegisterClass decorator fires on import, registering it with ClassFactory.
export { HomeApplication } from './Home/home-application';

/** Retains all built-in compiled Angular Core Home widgets (default and opt-in catalog parts) from tree-shaking. */
export function LoadHomeDefaultWidgets(): void {
  LoadHomeQuickAccessWidget();
  LoadHomePinnedShortcutsWidget();
  LoadHomeNotificationsSummaryWidget();
}
