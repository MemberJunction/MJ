import { NgModule } from '@angular/core';

// Feature modules — each declares and exports its own components
import { CoreDashboardsModule, LoadHomeDefaultWidgets } from './core-dashboards.module';
import { AIDashboardsModule } from './ai-dashboards.module';
import { SharedDashboardWidgetsModule } from './shared/shared-dashboard-widgets.module';
import { ActionsDashboardsModule } from './actions-dashboards.module';
import { TestingDashboardsModule } from './testing-dashboards.module';
import { SchedulingDashboardsModule } from './scheduling-dashboards.module';
import { RubricsDashboardsModule } from './rubrics-dashboards.module';
import { CommunicationDashboardsModule } from './communication-dashboards.module';
import { AgentRelayDashboardsModule } from './agent-relay-dashboards.module';
import { CredentialsDashboardsModule } from './credentials-dashboards.module';
import { DataExplorerDashboardsModule } from './data-explorer-dashboards.module';
import { PredictiveStudioDashboardsModule } from './predictive-studio-dashboards.module';
import { WorkflowsDashboardsModule } from './workflows-dashboards.module';
import { ListsDashboardsModule } from './lists-dashboards.module';
import { RoutinesDashboardsModule } from './routines-dashboards.module';
import { ComponentStudioDashboardsModule } from './component-studio-dashboards.module';
import { ArchivingDashboardsModule } from './archiving-dashboards.module';
import { WorkQueueDashboardsModule } from './work-queue-dashboards.module';
import { DatabaseDesignerDashboardsModule } from './DatabaseDesigner/database-designer-dashboards.module';
import { VideoStudioDashboardsModule } from './video-studio-dashboards.module';
import { PagesDashboardsModule } from './pages-dashboards.module';
import { WebStudioDashboardsModule } from './web-studio-dashboards.module';
import { InboxDashboardsModule } from './inbox-dashboards.module';
import { RecordDigestsDashboardsModule } from './record-digests-dashboards.module';
// Existing standalone modules
import { MCPModule } from './MCP';
import { IntegrationModule } from './Integration/integration.module';
// External generic modules (imported for backward compatibility with non-MJExplorer consumers)
import { CredentialsModule } from '@memberjunction/ng-credentials';
import { AgentRequestsModule } from '@memberjunction/ng-agent-requests';
import { SharedPipesModule } from './shared/shared-pipes.module';
import { ActionsModule } from '@memberjunction/ng-actions';
import { AgentsModule } from '@memberjunction/ng-agents';
import { MarkdownModule } from '@memberjunction/ng-markdown';
import { VersionsModule } from '@memberjunction/ng-versions';
import { SchedulingModule } from '@memberjunction/ng-scheduling';
import { NgTreesModule } from '@memberjunction/ng-trees';

/**
 * DashboardsModule — backward-compatible wrapper that imports and re-exports
 * all feature modules. Non-MJExplorer consumers can continue importing this
 * single module to get everything.
 *
 * MJExplorer itself will switch to importing individual feature modules
 * for lazy loading in a later phase.
 */
@NgModule({
  imports: [
    CoreDashboardsModule,
    AIDashboardsModule,
    SharedDashboardWidgetsModule,
    ActionsDashboardsModule,
    TestingDashboardsModule,
    SchedulingDashboardsModule,
    RubricsDashboardsModule,
    CommunicationDashboardsModule,
    AgentRelayDashboardsModule,
    CredentialsDashboardsModule,
    DataExplorerDashboardsModule,
    PredictiveStudioDashboardsModule,
    WorkflowsDashboardsModule,
    ListsDashboardsModule,
    RoutinesDashboardsModule,
    ComponentStudioDashboardsModule,
    ArchivingDashboardsModule,
    WorkQueueDashboardsModule,
    DatabaseDesignerDashboardsModule,
    VideoStudioDashboardsModule,
    PagesDashboardsModule,
    WebStudioDashboardsModule,
    InboxDashboardsModule,
    RecordDigestsDashboardsModule,
    MCPModule,
    IntegrationModule,
    // External generic modules (re-exported for backward compatibility)
    CredentialsModule,
    AgentRequestsModule,
    SharedPipesModule,
    ActionsModule,
    AgentsModule,
    MarkdownModule,
    VersionsModule,
    SchedulingModule,
    NgTreesModule
  ],
  exports: [
    CoreDashboardsModule,
    AIDashboardsModule,
    SharedDashboardWidgetsModule,
    ActionsDashboardsModule,
    TestingDashboardsModule,
    SchedulingDashboardsModule,
    RubricsDashboardsModule,
    CommunicationDashboardsModule,
    AgentRelayDashboardsModule,
    CredentialsDashboardsModule,
    DataExplorerDashboardsModule,
    PredictiveStudioDashboardsModule,
    WorkflowsDashboardsModule,
    ListsDashboardsModule,
    RoutinesDashboardsModule,
    ComponentStudioDashboardsModule,
    ArchivingDashboardsModule,
    WorkQueueDashboardsModule,
    DatabaseDesignerDashboardsModule,
    VideoStudioDashboardsModule,
    PagesDashboardsModule,
    WebStudioDashboardsModule,
    InboxDashboardsModule,
    RecordDigestsDashboardsModule,
    MCPModule,
    IntegrationModule,
    // External generic modules (re-exported for backward compatibility)
    CredentialsModule,
    AgentRequestsModule,
    SharedPipesModule
  ]
})
export class DashboardsModule {
  constructor() {
    LoadHomeDefaultWidgets();
  }
}
