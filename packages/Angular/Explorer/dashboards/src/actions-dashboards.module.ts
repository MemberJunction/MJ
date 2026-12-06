import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJDropdownComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageBodyComponent,
  MJPageSearchComponent,
  MJFilterPopoverComponent,
  MJFilterPanelComponent,
  MJViewToggleComponent,
  MJStatBadgeComponent,
  MJRefreshButtonComponent,
  MJEmptyStateComponent,
  MJAlertComponent,
  MJAccordionModule
} from '@memberjunction/ng-ui-components';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJIconComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJSurfaceComponent
} from '@memberjunction/ui-primitives-core/angular';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { ActionGalleryModule } from '@memberjunction/ng-action-gallery';
import { AITestHarnessModule } from '@memberjunction/ng-ai-test-harness';
import { ActionsModule } from '@memberjunction/ng-actions';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';

// Actions Components
import { ActionsOverviewComponent } from './Actions/components/actions-overview.component';
import { ActionExecutionMonitoringComponent } from './Actions/components/execution-monitoring.component';
import { CodeManagementComponent } from './Actions/components/code-management.component';
import { EntityIntegrationComponent } from './Actions/components/entity-integration.component';
import { SecurityPermissionsComponent } from './Actions/components/security-permissions.component';
import { ActionsListViewComponent } from './Actions/components/actions-list-view.component';
import { ExecutionsListViewComponent } from './Actions/components/executions-list-view.component';
import { CategoriesListViewComponent } from './Actions/components/categories-list-view.component';
// Action Explorer Components
import {
  ActionExplorerComponent,
  ActionTreePanelComponent,
  ActionBreadcrumbComponent,
  ActionCardComponent,
  ActionListItemComponent,
  NewCategoryPanelComponent,
  NewActionPanelComponent
} from './Actions/components/explorer';
import {
  ActionsSummaryWidgetComponent,
  LoadActionsSummaryWidget
} from './Actions/components/actions-summary-widget.component';

/**
 * ActionsDashboardsModule — Actions feature area: overview, execution monitoring,
 * code management, entity integration, security permissions, and Action Explorer.
 */
@NgModule({
  declarations: [
    ActionsOverviewComponent,
    ActionExecutionMonitoringComponent,
    CodeManagementComponent,
    EntityIntegrationComponent,
    SecurityPermissionsComponent,
    ActionsListViewComponent,
    ExecutionsListViewComponent,
    CategoriesListViewComponent,
    ActionExplorerComponent,
    ActionTreePanelComponent,
    ActionBreadcrumbComponent,
    ActionCardComponent,
    ActionListItemComponent,
    NewCategoryPanelComponent,
    NewActionPanelComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    MJButtonDirective,
    MJPageBodyComponent,
    MJDropdownComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageSearchComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJViewToggleComponent,
    MJStatBadgeComponent,
    MJRefreshButtonComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJAccordionModule,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
    ContainerDirectivesModule,
    CodeEditorModule,
    ActionGalleryModule,
    AITestHarnessModule,
    ActionsModule,
    SharedGenericModule,
    ActionsSummaryWidgetComponent
  ],
  exports: [
    ActionsOverviewComponent,
    ActionExecutionMonitoringComponent,
    CodeManagementComponent,
    EntityIntegrationComponent,
    SecurityPermissionsComponent,
    ActionExplorerComponent,
    ActionTreePanelComponent,
    ActionBreadcrumbComponent,
    ActionCardComponent,
    ActionListItemComponent,
    NewCategoryPanelComponent,
    NewActionPanelComponent,
    ActionsSummaryWidgetComponent
  ]
})
export class ActionsDashboardsModule { }

export {
  ActionsSummaryWidgetComponent,
  ACTIONS_SUMMARY_WIDGET_CLASS,
  LoadActionsSummaryWidget,
  type ActionsSummaryItem
} from './Actions/components/actions-summary-widget.component';

/** Retains compiled Actions widgets from tree-shaking. */
export function LoadActionsDashboardsWidgets(): void {
  LoadActionsSummaryWidget();
}
