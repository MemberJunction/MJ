import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJComboboxComponent,
  MJDropdownComponent,
  MJSwitchComponent,
  MJPageLayoutComponent,
  MJPageHeaderComponent,
  MJPageBodyComponent,
  MJPageSearchComponent,
  MJSplitPaneComponent,
  MJFilterChipComponent,
  MJFilterPopoverComponent,
  MJFilterPanelComponent,
  MJStatBadgeComponent,
  MJRefreshButtonComponent,
  MJEmptyStateComponent,
  MJAlertComponent,
  MJAccordionModule
} from '@memberjunction/ng-ui-components';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { CredentialsModule } from '@memberjunction/ng-credentials';
import { NgTreesModule } from '@memberjunction/ng-trees';
import { SchedulingModule } from '@memberjunction/ng-scheduling';
import { ConnectorRunDetailComponent, ConnectorRunTableComponent, ConnectorSharePreviewComponent } from '@memberjunction/ng-integration-analytics';
import { DashboardEditorModule } from '../dashboard-editor.module';
import { FlatFileImportWizardWidgetComponent } from '@memberjunction/ng-flat-file-import';

import { OverviewComponent, LoadIntegrationOverview } from './components/overview/overview.component';
import { ConnectionsComponent } from './components/connections/connections.component';
import { SchemaDriftTabComponent } from './components/connections/schema-drift-tab.component';
import { ConnectionSettingsTabComponent } from './components/connections/connection-settings-tab.component';
import { ActivityComponent, LoadActivityComponent } from './components/activity/activity.component';
import { SchedulesComponent, LoadIntegrationSchedules } from './components/schedules/schedules.component';
import { ConnectorAnalyticsComponent } from './components/connector-analytics/connector-analytics.component';
import { VisualFieldEditorComponent, LoadVisualFieldEditorComponent } from './components/visual-editor/visual-editor.component';
import { FlatFileImportWizardComponent, LoadFlatFileImportWizardComponent } from './components/flat-file-import/flat-file-import-wizard.component';
import { IntegrationToastHostComponent } from './components/shared/integration-toast-host.component';
import { IntegrationErrorBannerComponent } from './components/shared/integration-error-banner.component';
import { IntegrationScheduleDrawerComponent } from './components/shared/integration-schedule-drawer.component';

import { IntegrationKpiSummaryWidgetComponent, LoadIntegrationKpiSummaryWidget } from './widgets/integration-kpi-summary-widget.component';
import { IntegrationHealthGridWidgetComponent, LoadIntegrationHealthGridWidget } from './widgets/integration-health-grid-widget.component';
import { IntegrationRecentActivityWidgetComponent, LoadIntegrationRecentActivityWidget } from './widgets/integration-recent-activity-widget.component';
import { IntegrationSyncVolumeWidgetComponent, LoadIntegrationSyncVolumeWidget } from './widgets/integration-sync-volume-widget.component';
import { IntegrationScheduleTimelineWidgetComponent, LoadIntegrationScheduleTimelineWidget } from './widgets/integration-schedule-timeline-widget.component';
import { IntegrationDriftAlertsWidgetComponent, LoadIntegrationDriftAlertsWidget } from './widgets/integration-drift-alerts-widget.component';
import { IntegrationConnectorHealthWidgetComponent, LoadIntegrationConnectorHealthWidget } from './widgets/integration-connector-health-widget.component';
import { IntegrationActiveOpsWidgetComponent, LoadIntegrationActiveOpsWidget } from './widgets/integration-active-ops-widget.component';
import { IntegrationDataService } from './services/integration-data.service';
import { IntegrationFeedbackService } from './services/integration-feedback.service';
import { IntegrationOverviewDataService } from './services/integration-overview-data.service';

@NgModule({
  declarations: [
    OverviewComponent,
    ConnectionsComponent,
    ActivityComponent,
    SchedulesComponent,
    ConnectorAnalyticsComponent,
    VisualFieldEditorComponent,
    FlatFileImportWizardComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    MJButtonDirective,
    MJComboboxComponent,
    MJDropdownComponent,
    MJSwitchComponent,
    MJPageLayoutComponent,
    MJPageHeaderComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJSplitPaneComponent,
    MJFilterChipComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJStatBadgeComponent,
    MJRefreshButtonComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJAccordionModule,
    SharedGenericModule,
    CredentialsModule,
    NgTreesModule,
    SchedulingModule,
    DashboardEditorModule,
    ConnectorRunTableComponent,
    ConnectorRunDetailComponent,
    ConnectorSharePreviewComponent,
    IntegrationToastHostComponent,
    IntegrationErrorBannerComponent,
    IntegrationScheduleDrawerComponent,
    SchemaDriftTabComponent,
    ConnectionSettingsTabComponent,
    IntegrationKpiSummaryWidgetComponent,
    IntegrationHealthGridWidgetComponent,
    IntegrationRecentActivityWidgetComponent,
    IntegrationSyncVolumeWidgetComponent,
    IntegrationScheduleTimelineWidgetComponent,
    IntegrationDriftAlertsWidgetComponent,
    IntegrationConnectorHealthWidgetComponent,
    IntegrationActiveOpsWidgetComponent,
    FlatFileImportWizardWidgetComponent
  ],
  providers: [
    IntegrationDataService,
    IntegrationFeedbackService,
    IntegrationOverviewDataService
  ],
  exports: [
    OverviewComponent,
    ConnectionsComponent,
    ActivityComponent,
    SchedulesComponent,
    ConnectorAnalyticsComponent,
    VisualFieldEditorComponent,
    FlatFileImportWizardComponent,
    IntegrationToastHostComponent,
    IntegrationErrorBannerComponent,
    IntegrationScheduleDrawerComponent,
    SchemaDriftTabComponent,
    ConnectionSettingsTabComponent,
    IntegrationKpiSummaryWidgetComponent,
    IntegrationHealthGridWidgetComponent,
    IntegrationRecentActivityWidgetComponent,
    IntegrationSyncVolumeWidgetComponent,
    IntegrationScheduleTimelineWidgetComponent,
    IntegrationDriftAlertsWidgetComponent,
    IntegrationConnectorHealthWidgetComponent,
    IntegrationActiveOpsWidgetComponent
  ]
})
export class IntegrationModule {
  constructor() {
    LoadIntegrationOverview();
    LoadActivityComponent();
    LoadIntegrationSchedules();
    LoadVisualFieldEditorComponent();
    LoadFlatFileImportWizardComponent();
    LoadIntegrationKpiSummaryWidget();
    LoadIntegrationHealthGridWidget();
    LoadIntegrationRecentActivityWidget();
    LoadIntegrationSyncVolumeWidget();
    LoadIntegrationScheduleTimelineWidget();
    LoadIntegrationDriftAlertsWidget();
    LoadIntegrationConnectorHealthWidget();
    LoadIntegrationActiveOpsWidget();
  }
}
