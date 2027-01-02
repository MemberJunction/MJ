import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { AngularSplitModule } from 'angular-split';
import { AgGridModule } from 'ag-grid-angular';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { AgentsModule } from '@memberjunction/ng-agents';
import { AgentRequestsModule } from '@memberjunction/ng-agent-requests';
import { NgTreesModule } from '@memberjunction/ng-trees';
import { SharedDashboardWidgetsModule } from './shared/shared-dashboard-widgets.module';
import { SharedPipesModule } from './shared/shared-pipes.module';
import { SearchModule } from '@memberjunction/ng-search';
import { QueryViewerModule } from '@memberjunction/ng-query-viewer';
import { MJButtonDirective, MJClickableDirective, MJComboboxComponent, MJDropdownComponent, MJSwitchComponent, MJPageHeaderComponent, MJPageLayoutComponent, MJPageBodyComponent, MJPageHeaderInteriorComponent, MJPageBodyInteriorComponent, MJFilterPopoverComponent, MJPageSearchComponent, MJFilterPanelComponent, MJFilterFieldComponent, MJFilterChipComponent, MJTabNavComponent, MJViewToggleComponent, MJStatBadgeComponent, MJRefreshButtonComponent, MJLeftNavComponent, MJLeftNavContentComponent, MJDialogComponent, MJDialogActionsComponent, MJEmptyStateComponent, MJAlertComponent, MJAccordionModule, MjSlidePanelComponent } from '@memberjunction/ng-ui-components';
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
import { ConversationsModule } from '@memberjunction/ng-conversations';

// AI Components
import { ModelManagementComponent } from './AI/components/models/model-management.component';
import { PromptManagementComponent } from './AI/components/prompts/prompt-management.component';
import { AgentConfigurationComponent } from './AI/components/agents/agent-configuration.component';
import { AgentEditorComponent } from './AI/components/agents/agent-editor.component';
import { ExecutionMonitoringComponent, LoadExecutionMonitoringResource } from './AI/components/execution-monitoring.component';
import { SystemConfigurationComponent } from './AI/components/system/system-configuration.component';
import { AIRealtimeBridgesResourceComponent, LoadAIRealtimeBridgesResource } from './AI/components/system/ai-realtime-bridges-resource.component';
import { AIOperateContainerComponent, LoadAIOperateContainer } from './AI/workspace/ai-operate-container.component';
import { AIGovernanceContainerComponent, LoadAIGovernanceContainer } from './AI/workspace/ai-governance-container.component';
import { AIInfraContainerComponent, LoadAIInfraContainer } from './AI/workspace/ai-infra-container.component';
import { AIBuildContainerComponent, LoadAIBuildContainer } from './AI/workspace/ai-build-container.component';
import { AIObserveContainerComponent, LoadAIObserveContainer } from './AI/workspace/ai-observe-container.component';
import { AIGovernanceAgreementsComponent, LoadAIGovernanceAgreements } from './AI/components/governance/ai-governance-agreements.component';
import { AIGovernanceRequirementsComponent, LoadAIGovernanceRequirements } from './AI/components/governance/ai-governance-requirements.component';
import { AIGovernanceCredentialsComponent, LoadAIGovernanceCredentials } from './AI/components/governance/ai-governance-credentials.component';
import { AIGovernanceSimulatorComponent, LoadAIGovernanceSimulator } from './AI/components/governance/ai-governance-simulator.component';
import { AIGovernanceRedactionComponent, LoadAIGovernanceRedaction } from './AI/components/governance/ai-governance-redaction.component';
import { AIGovernanceAuditComponent, LoadAIGovernanceAudit } from './AI/components/governance/ai-governance-audit.component';
import { ModelPromptPriorityMatrixComponent } from './AI/components/prompts/model-prompt-priority-matrix.component';
import { PromptVersionControlComponent } from './AI/components/prompts/prompt-version-control.component';
// AI Instrumentation Widgets (KPICard and TimeSeriesChart are in SharedDashboardWidgetsModule)
import { LiveExecutionWidgetComponent } from './AI/components/widgets/live-execution-widget.component';
import {
  AIAgentActivityWidgetComponent,
  AI_AGENT_ACTIVITY_WIDGET_CLASS,
  LoadAIAgentActivityWidget
} from './AI/components/widgets/ai-agent-activity-widget.component';
import { PerformanceHeatmapComponent } from './AI/components/charts/performance-heatmap.component';
import { AgentRequestsResourceComponent } from './AI/components/requests/agent-requests-resource.component';
import { AutotaggingPipelineResourceComponent } from './AI/components/autotagging/autotagging-pipeline-resource.component';
import { ClassifyHistoryTabComponent } from './AI/components/autotagging/tabs/history-tab.component';
import { ClassifyTypesTabComponent } from './AI/components/autotagging/tabs/types-tab.component';
import { ClassifyTagsTabComponent } from './AI/components/autotagging/tabs/tags-tab.component';
import { ClassifySourcesTabComponent } from './AI/components/autotagging/tabs/sources-tab.component';
import { ClassifyPipelineTabComponent } from './AI/components/autotagging/tabs/pipeline-tab.component';
import { ClassifyTaxonomyTabComponent } from './AI/components/autotagging/tabs/taxonomy-tab.component';
import { ClassifyInboxTabComponent } from './AI/components/autotagging/tabs/inbox-tab.component';
import { ClassifyHealthTabComponent } from './AI/components/autotagging/tabs/health-tab.component';
import { ClassifyItemDetailDialogComponent } from './AI/components/autotagging/dialogs/item-detail.dialog.component';
import { ClassifyItemGridComponent } from './AI/components/autotagging/components/classify-item-grid.component';
import { ClassifyItemDrilldownComponent } from './AI/components/autotagging/components/classify-item-drilldown.component';
import { ClassifyOverviewAnalyticsComponent } from './AI/components/autotagging/components/classify-overview-analytics.component';
import { ClassifyNoContentTypeWarningComponent } from './AI/components/autotagging/dialogs/no-content-type-warning.dialog.component';
import { ClassifySourceTypeFormDialogComponent } from './AI/components/autotagging/dialogs/source-type-form.dialog.component';
import { ClassifyDryRunPreviewDialogComponent } from './AI/components/autotagging/dialogs/dry-run-preview.dialog.component';
import { ClassifyOrgContextEditorComponent } from './AI/components/autotagging/components/classify-org-context-editor.component';
import { ClassifySeedTaxonomyComponent } from './AI/components/autotagging/components/classify-seed-taxonomy.component';
import { ClassifySetupWizardComponent } from './AI/components/autotagging/dialogs/classify-setup-wizard.component';
import { TagsResourceComponent, LoadTagsResource } from './AI/components/tags/tags-resource.component';
import { DuplicateDetectionResourceComponent } from './AI/components/duplicates/duplicate-detection-resource.component';
import { CompareValueComponent } from './AI/components/duplicates/compare-value.component';
import { VectorManagementResourceComponent } from './AI/components/vectors/vector-management-resource.component';
import { AIInstrumentationService } from './AI/services/ai-instrumentation.service';
import { AIAnalyticsResourceComponent, LoadAIAnalyticsResource } from './AI/components/analytics/ai-analytics-resource.component';
import { AnalyticsFilterBarComponent } from './AI/components/analytics/analytics-filter-bar.component';
import { AnalyticsExecutiveSummaryComponent, LoadAnalyticsExecutiveSummary } from './AI/components/analytics/executive-summary/executive-summary.component';
import { AnalyticsPromptRunsComponent, LoadAnalyticsPromptRuns } from './AI/components/analytics/prompt-runs/prompt-run-analysis.component';
import { AnalyticsAgentRunsComponent, LoadAnalyticsAgentRuns } from './AI/components/analytics/agent-runs/agent-run-analysis.component';
import { AnalyticsModelPerformanceComponent, LoadAnalyticsModelPerformance } from './AI/components/analytics/model-performance/model-performance.component';
import { AnalyticsCostBudgetComponent, LoadAnalyticsCostBudget } from './AI/components/analytics/cost-budget/cost-budget.component';
import { AnalyticsErrorAnalysisComponent, LoadAnalyticsErrorAnalysis } from './AI/components/analytics/error-analysis/error-analysis.component';
import { AnalyticsUsagePatternsComponent, LoadAnalyticsUsagePatterns } from './AI/components/analytics/usage-patterns/usage-patterns.component';
import { UsageExplorerComponent, LoadUsageExplorer } from './AI/components/analytics/usage-explorer/usage-explorer.component';
import { AnalyticsRealtimeOverviewComponent, LoadAnalyticsRealtimeOverview } from './AI/components/analytics/realtime/realtime-overview.component';
import { AnalyticsRealtimeSessionsComponent, LoadAnalyticsRealtimeSessions } from './AI/components/analytics/realtime/realtime-sessions.component';
import { RealtimeManagementComponent, LoadRealtimeManagement } from './AI/components/analytics/realtime/realtime-management.component';
import { AnalyticsRealtimeTranscriptsComponent, LoadAnalyticsRealtimeTranscripts } from './AI/components/analytics/realtime/realtime-transcripts.component';

// AI Overview Hub
import { AIOverviewHubComponent, LoadAIOverviewHub } from './AI/components/overview/ai-overview-hub.component';
import { ChiefOfStaffOverviewComponent, LoadChiefOfStaffOverview } from './ChiefOfStaff/chief-of-staff-overview.component';
import { ChiefOfStaffApprovalsComponent, LoadChiefOfStaffApprovals } from './ChiefOfStaff/chief-of-staff-approvals.component';
import { ChiefOfStaffGovernanceComponent, LoadChiefOfStaffGovernance } from './ChiefOfStaff/chief-of-staff-governance.component';
import { ChiefOfStaffSimpleAgentViewComponent } from './ChiefOfStaff/chief-of-staff-simple-agent-view.component';
import { ChiefOfStaffGuidedSetupWizardComponent } from './ChiefOfStaff/chief-of-staff-guided-setup-wizard.component';
import { ChiefOfStaffSetupHelperPanelComponent } from './ChiefOfStaff/chief-of-staff-setup-helper-panel.component';
import { ChiefOfStaffRuleBuilderSimulatorComponent } from './ChiefOfStaff/chief-of-staff-rule-builder-simulator.component';
import { ChiefOfStaffAgentChannelsComponent, LoadChiefOfStaffAgentChannels } from './ChiefOfStaff/chief-of-staff-agent-channels.component';
import { ChiefOfStaffFollowedSurfacesComponent, LoadChiefOfStaffFollowedSurfaces } from './ChiefOfStaff/chief-of-staff-followed-surfaces.component';
import {
  NotetakerStudioResourceComponent,
  LoadNotetakerStudioResource
} from './Notetaker/notetaker-studio-resource.component';
import {
  ConnectedAccountsResourceComponent,
  LoadConnectedAccountsResource
} from './ConnectedAccounts/connected-accounts-resource.component';
import { ConnectAccountWizardComponent } from './ConnectedAccounts/connect-account-wizard.component';
import { ConnectedAccountBindingsDrawerComponent } from './ConnectedAccounts/connected-account-bindings-drawer.component';
import { ConnectedAccountsWidgetsModule } from '@memberjunction/ng-connected-accounts';
import { AgentConnectedAccountsPanelComponent } from './ConnectedAccounts/agent-connected-accounts-panel.component';

// Knowledge Hub components
import {
  KnowledgeConfigResourceComponent,
  LoadKnowledgeConfigResource
} from './KnowledgeHub/components/config/knowledge-config-resource.component';
import { SearchResultDetailComponent } from './KnowledgeHub/components/results-detail/search-result-detail.component';
import {
  ClusterVisualizationResourceComponent,
  LoadClusterVisualizationResource
} from './KnowledgeHub/components/clusters/cluster-visualization-resource.component';
import {
  VisualizeResourceComponent,
  LoadVisualizeResource
} from './KnowledgeHub/components/visualize/visualize-resource.component';
import { TagCloudComponent } from './KnowledgeHub/components/visualize/tag-cloud/tag-cloud.component';
import {
  SemanticGraphExplorerComponent,
  LoadSemanticGraphExplorerComponent
} from './KnowledgeHub/components/visualize/semantic-graph/semantic-graph-explorer.component';
import {
  CanonReviewQueueComponent,
  LoadCanonReviewQueueComponent
} from './KnowledgeHub/components/visualize/semantic-graph/canon-review-queue.component';
import {
  CanonFleetViewComponent,
  LoadCanonFleetViewComponent
} from './KnowledgeHub/components/visualize/semantic-graph/canon-fleet-view.component';
import {
  CanonDeleteWarningComponent,
  LoadCanonDeleteWarningComponent
} from './KnowledgeHub/components/visualize/semantic-graph/canon-delete-warning.component';
import { RecordDrilldownComponent } from './KnowledgeHub/components/visualize/record-drilldown/record-drilldown.component';
import {
  SchedulingResourceComponent,
  LoadSchedulingResource
} from './KnowledgeHub/components/scheduling/scheduling-resource.component';
import {
  AnalyticsResourceComponent,
  LoadAnalyticsResource
} from './KnowledgeHub/components/analytics/analytics-resource.component';
import {
  FeaturePipelinesResourceComponent,
  LoadFeaturePipelinesResource
} from './KnowledgeHub/components/feature-pipelines/feature-pipelines-resource.component';
import { ClusteringModule } from '@memberjunction/ng-clustering';
import { SchedulingModule } from '@memberjunction/ng-scheduling';
import { RecordProcessEditorComponent } from '@memberjunction/ng-record-process-studio';
import { MJWordCloudComponent } from '@memberjunction/ng-word-cloud';
import { GraphViewComponent } from '@memberjunction/ng-graph-view';

/**
 * AIDashboardsModule — AI feature area: models, prompts, agents,
 * execution monitoring, system configuration, and instrumentation widgets.
 */
@NgModule({
  declarations: [
    ModelManagementComponent,
    PromptManagementComponent,
    AgentConfigurationComponent,
    AgentEditorComponent,
    ExecutionMonitoringComponent,
    SystemConfigurationComponent,
    AIRealtimeBridgesResourceComponent,
    AIOperateContainerComponent,
    AIGovernanceContainerComponent,
    AIInfraContainerComponent,
    AIBuildContainerComponent,
    AIObserveContainerComponent,
    AIGovernanceAgreementsComponent,
    AIGovernanceRequirementsComponent,
    AIGovernanceCredentialsComponent,
    AIGovernanceSimulatorComponent,
    AIGovernanceRedactionComponent,
    AIGovernanceAuditComponent,
    ModelPromptPriorityMatrixComponent,
    PromptVersionControlComponent,
    LiveExecutionWidgetComponent,
    PerformanceHeatmapComponent,
    AgentRequestsResourceComponent,
    AutotaggingPipelineResourceComponent,
    ClassifyHistoryTabComponent,
    ClassifyTypesTabComponent,
    ClassifyTagsTabComponent,
    ClassifySourcesTabComponent,
    ClassifyPipelineTabComponent,
    ClassifyTaxonomyTabComponent,
    ClassifyInboxTabComponent,
    ClassifyHealthTabComponent,
    ClassifyItemDetailDialogComponent,
    ClassifyItemGridComponent,
    ClassifyItemDrilldownComponent,
    ClassifyOverviewAnalyticsComponent,
    ClassifyNoContentTypeWarningComponent,
    ClassifySourceTypeFormDialogComponent,
    ClassifyDryRunPreviewDialogComponent,
    ClassifyOrgContextEditorComponent,
    ClassifySeedTaxonomyComponent,
    ClassifySetupWizardComponent,
    TagsResourceComponent,
    DuplicateDetectionResourceComponent,
    VectorManagementResourceComponent,
    KnowledgeConfigResourceComponent,
    SearchResultDetailComponent,
    ClusterVisualizationResourceComponent,
    VisualizeResourceComponent,
    TagCloudComponent,
    SemanticGraphExplorerComponent,
    CanonReviewQueueComponent,
    CanonFleetViewComponent,
    CanonDeleteWarningComponent,
    RecordDrilldownComponent,
    SchedulingResourceComponent,
    AnalyticsResourceComponent,
    FeaturePipelinesResourceComponent,
    AIAnalyticsResourceComponent,
    AnalyticsFilterBarComponent,
    AnalyticsExecutiveSummaryComponent,
    AnalyticsPromptRunsComponent,
    AnalyticsAgentRunsComponent,
    AnalyticsModelPerformanceComponent,
    AnalyticsCostBudgetComponent,
    AnalyticsErrorAnalysisComponent,
    AnalyticsUsagePatternsComponent,
    UsageExplorerComponent,
    AnalyticsRealtimeOverviewComponent,
    AnalyticsRealtimeSessionsComponent,
    RealtimeManagementComponent,
    AnalyticsRealtimeTranscriptsComponent,
    AIOverviewHubComponent,
    ChiefOfStaffOverviewComponent,
    ChiefOfStaffApprovalsComponent,
    ChiefOfStaffAgentChannelsComponent,
    ChiefOfStaffGovernanceComponent,
    ChiefOfStaffSimpleAgentViewComponent,
    ChiefOfStaffGuidedSetupWizardComponent,
    ChiefOfStaffSetupHelperPanelComponent,
    ChiefOfStaffRuleBuilderSimulatorComponent,
    ChiefOfStaffFollowedSurfacesComponent,
    NotetakerStudioResourceComponent,
    ConnectedAccountsResourceComponent,
    ConnectAccountWizardComponent,
    ConnectedAccountBindingsDrawerComponent,
    AgentConnectedAccountsPanelComponent
  ],
  imports: [
    ConnectedAccountsWidgetsModule,
    ConversationsModule,
    CompareValueComponent,
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    AngularSplitModule,
    AgGridModule,
    ContainerDirectivesModule,
    CodeEditorModule,
    SharedGenericModule,
    AgentsModule,
    AgentRequestsModule,
    NgTreesModule,
    SharedDashboardWidgetsModule,
    SharedPipesModule,
    SearchModule,
    QueryViewerModule,
    MJButtonDirective,
    MJClickableDirective,
    MJComboboxComponent,
    MJDropdownComponent,
    MJSwitchComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageBodyComponent,
    MJPageHeaderInteriorComponent,
    MJPageBodyInteriorComponent,
    MJLeftNavComponent,
    MJLeftNavContentComponent,
    MJFilterPopoverComponent,
    MJPageSearchComponent,
    MJFilterPanelComponent,
    MJFilterFieldComponent,
    MJFilterChipComponent,
    MJTabNavComponent,
    MJViewToggleComponent,
    MJStatBadgeComponent,
    MJRefreshButtonComponent,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJAccordionModule,
    MjSlidePanelComponent,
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
    AIAgentActivityWidgetComponent,
    ClusteringModule,
    SchedulingModule,
    MJWordCloudComponent,
    GraphViewComponent,
    RecordProcessEditorComponent
  ],
  providers: [
    AIInstrumentationService
  ],
  exports: [
    ConnectedAccountsWidgetsModule,
    ModelManagementComponent,
    PromptManagementComponent,
    AgentConfigurationComponent,
    ExecutionMonitoringComponent,
    SystemConfigurationComponent,
    AIRealtimeBridgesResourceComponent,
    AIOperateContainerComponent,
    AIGovernanceContainerComponent,
    AIInfraContainerComponent,
    AIBuildContainerComponent,
    AIObserveContainerComponent,
    AIGovernanceAgreementsComponent,
    AIGovernanceRequirementsComponent,
    AIGovernanceCredentialsComponent,
    AIGovernanceSimulatorComponent,
    AIGovernanceRedactionComponent,
    AIGovernanceAuditComponent,
    LiveExecutionWidgetComponent,
    AIAgentActivityWidgetComponent,
    PerformanceHeatmapComponent,
    AgentRequestsResourceComponent,
    AutotaggingPipelineResourceComponent,
    TagsResourceComponent,
    DuplicateDetectionResourceComponent,
    VectorManagementResourceComponent,
    KnowledgeConfigResourceComponent,
    SearchResultDetailComponent,
    ClusterVisualizationResourceComponent,
    VisualizeResourceComponent,
    SemanticGraphExplorerComponent,
    CanonReviewQueueComponent,
    CanonFleetViewComponent,
    CanonDeleteWarningComponent,
    SchedulingResourceComponent,
    AnalyticsResourceComponent,
    FeaturePipelinesResourceComponent,
    AIAnalyticsResourceComponent,
    AnalyticsFilterBarComponent,
    AnalyticsExecutiveSummaryComponent,
    AnalyticsPromptRunsComponent,
    AnalyticsAgentRunsComponent,
    AnalyticsModelPerformanceComponent,
    AnalyticsCostBudgetComponent,
    AnalyticsErrorAnalysisComponent,
    AnalyticsUsagePatternsComponent,
    UsageExplorerComponent,
    AnalyticsRealtimeOverviewComponent,
    AnalyticsRealtimeSessionsComponent,
    RealtimeManagementComponent,
    AnalyticsRealtimeTranscriptsComponent,
    AIOverviewHubComponent,
    ChiefOfStaffOverviewComponent,
    ChiefOfStaffApprovalsComponent,
    ChiefOfStaffAgentChannelsComponent,
    ChiefOfStaffGovernanceComponent,
    ChiefOfStaffSimpleAgentViewComponent,
    ChiefOfStaffGuidedSetupWizardComponent,
    ChiefOfStaffSetupHelperPanelComponent,
    ChiefOfStaffRuleBuilderSimulatorComponent,
    ChiefOfStaffFollowedSurfacesComponent,
    NotetakerStudioResourceComponent,
    ConnectedAccountsResourceComponent,
    ConnectAccountWizardComponent,
    ConnectedAccountBindingsDrawerComponent,
    AgentConnectedAccountsPanelComponent,
    SharedDashboardWidgetsModule
  ]
})
export class AIDashboardsModule {
    constructor() {
        // Ensure tree-shaking prevention loaders are called
        LoadTagsResource();
        LoadClusterVisualizationResource();
        LoadVisualizeResource();
        LoadSemanticGraphExplorerComponent();
        LoadCanonReviewQueueComponent();
        LoadCanonFleetViewComponent();
        LoadCanonDeleteWarningComponent();
        LoadSchedulingResource();
        LoadAnalyticsResource();
        LoadFeaturePipelinesResource();
        LoadAIAnalyticsResource();
        LoadAnalyticsExecutiveSummary();
        LoadAnalyticsPromptRuns();
        LoadAnalyticsAgentRuns();
        LoadAnalyticsModelPerformance();
        LoadAnalyticsCostBudget();
        LoadAnalyticsErrorAnalysis();
        LoadAnalyticsUsagePatterns();
        LoadUsageExplorer();
        LoadAnalyticsRealtimeOverview();
        LoadAnalyticsRealtimeSessions();
        LoadRealtimeManagement();
        LoadAnalyticsRealtimeTranscripts();
        LoadAIOverviewHub();
        LoadExecutionMonitoringResource();
        LoadAIRealtimeBridgesResource();
        LoadAIOperateContainer();
        LoadAIGovernanceContainer();
        LoadAIInfraContainer();
        LoadAIBuildContainer();
        LoadAIObserveContainer();
        LoadAIGovernanceAgreements();
        LoadAIGovernanceRequirements();
        LoadAIGovernanceCredentials();
        LoadAIGovernanceSimulator();
        LoadAIGovernanceRedaction();
        LoadAIGovernanceAudit();
        LoadChiefOfStaffOverview();
        LoadChiefOfStaffApprovals();
        LoadChiefOfStaffAgentChannels();
        LoadChiefOfStaffGovernance();
        LoadChiefOfStaffFollowedSurfaces();
        LoadNotetakerStudioResource();
        LoadConnectedAccountsResource();
        LoadAIAgentActivityWidget();
    }
}

export {
  AIAgentActivityWidgetComponent,
  AI_AGENT_ACTIVITY_WIDGET_CLASS,
  LoadAIAgentActivityWidget,
  AgentConnectedAccountsPanelComponent,
  ConnectedAccountBindingsDrawerComponent
};
