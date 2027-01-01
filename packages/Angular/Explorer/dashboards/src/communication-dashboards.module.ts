import { AgentsModule } from '@memberjunction/ng-agents';
import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { ListManagementModule } from '@memberjunction/ng-list-management';
import { MJButtonDirective, MJDialogComponent, MJDialogTitlebarComponent, MJDialogActionsComponent, MjSlidePanelComponent, MJPageHeaderComponent, MJPageLayoutComponent, MJPageBodyComponent, MJPageSearchComponent, MJFilterChipComponent, MJFilterPopoverComponent, MJFilterPanelComponent, MJRefreshButtonComponent, MJEmptyStateComponent, MJLeftNavComponent, MJLeftNavContentComponent, MJAlertComponent, MJStatBadgeComponent, MJViewToggleComponent, MJPageHeaderInteriorComponent, MJPageBodyInteriorComponent } from '@memberjunction/ng-ui-components';
import { SharedDashboardWidgetsModule } from './shared/shared-dashboard-widgets.module';

// Communication Components
import { CommunicationDashboardComponent } from './Communication/communication-dashboard.component';
import { CommunicationMonitorResourceComponent } from './Communication/communication-monitor-resource.component';
import { CommunicationLogsResourceComponent } from './Communication/communication-logs-resource.component';
import { CommunicationProvidersResourceComponent } from './Communication/communication-providers-resource.component';
import { CommunicationsTurnkeySetupResourceComponent, LoadCommunicationsTurnkeySetupResource } from './Communication/comms-turnkey-setup-resource.component';
import { CommunicationRunsResourceComponent } from './Communication/communication-runs-resource.component';
import { CommunicationTemplatesResourceComponent } from './Communication/communication-templates-resource.component';
import { CommunicationsNewMessageResource } from './Communication/communication-new-message-resource.component';
import { CommsSendTestModalComponent } from './Communication/comms-send-test-modal.component';
import { CommsTestResultPreviewComponent } from './Communication/comms-test-result-preview.component';
import { NotificationAdminChannelsComponent } from './Communication/notification-admin-channels.component';
import { NotificationEmailPreviewComponent } from './Communication/notification-email-preview.component';
import { CommunicationsAdminDashboardComponent } from './Communication/compliance/communications-admin-dashboard.component';
import { CommunicationComplianceAdminResourceComponent } from './Communication/compliance/communication-compliance-admin-resource.component';
import { CommsGateSimulatorTabComponent } from './Communication/compliance/comms-gate-simulator-tab.component';
import { CommsSendersPermissionsTabComponent } from './Communication/compliance/comms-senders-permissions-tab.component';
import { CommsRegimesJurisdictionsTabComponent } from './Communication/compliance/comms-regimes-jurisdictions-tab.component';
import { CommsEndpointsSuppressionsTabComponent } from './Communication/compliance/comms-endpoints-suppressions-tab.component';
import { CommsPrincipalPreferencesTabComponent } from './Communication/compliance/comms-principal-preferences-tab.component';
import { CommsPoliciesPrincipalsTabComponent } from './Communication/compliance/comms-policies-principals-tab.component';
import { CommsSendingDomainsTabComponent } from './Communication/compliance/comms-sending-domains-tab.component';

/**
 * CommunicationDashboardsModule — Communication feature area: dashboard,
 * new message, monitor, logs, providers, runs, templates, and Compliance & Admin.
 */
@NgModule({
  declarations: [
    CommunicationDashboardComponent,
    CommunicationMonitorResourceComponent,
    CommunicationLogsResourceComponent,
    CommunicationProvidersResourceComponent,
    CommunicationsTurnkeySetupResourceComponent,
    CommunicationRunsResourceComponent,
    CommunicationTemplatesResourceComponent,
    CommunicationsNewMessageResource,
    CommunicationsAdminDashboardComponent,
    CommunicationComplianceAdminResourceComponent
  ],
  imports: [
    AgentsModule,
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    ContainerDirectivesModule,
    SharedGenericModule,
    SharedDashboardWidgetsModule,
    ListManagementModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogTitlebarComponent,
    MJDialogActionsComponent,
    MjSlidePanelComponent,
    MJEmptyStateComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJFilterChipComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJRefreshButtonComponent,
    MJLeftNavComponent,
    MJLeftNavContentComponent,
    MJPageBodyInteriorComponent,
    MJAlertComponent,
    MJStatBadgeComponent,
    MJViewToggleComponent,
    MJPageHeaderInteriorComponent,
    CommsGateSimulatorTabComponent,
    CommsSendersPermissionsTabComponent,
    CommsRegimesJurisdictionsTabComponent,
    CommsEndpointsSuppressionsTabComponent,
    CommsPrincipalPreferencesTabComponent,
    CommsPoliciesPrincipalsTabComponent,
    CommsSendingDomainsTabComponent,
    CommsSendTestModalComponent,
    CommsTestResultPreviewComponent,
    NotificationAdminChannelsComponent,
    NotificationEmailPreviewComponent
  ],
  exports: [
    CommunicationDashboardComponent,
    CommunicationMonitorResourceComponent,
    CommunicationLogsResourceComponent,
    CommunicationProvidersResourceComponent,
    CommunicationsTurnkeySetupResourceComponent,
    CommunicationRunsResourceComponent,
    CommunicationTemplatesResourceComponent,
    CommunicationsNewMessageResource,
    CommunicationsAdminDashboardComponent,
    CommunicationComplianceAdminResourceComponent,
    NotificationAdminChannelsComponent,
    NotificationEmailPreviewComponent
  ]
})
export class CommunicationDashboardsModule { }
