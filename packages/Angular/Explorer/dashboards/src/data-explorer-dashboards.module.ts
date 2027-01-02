import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import {
  MJAccordionModule,
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
  MJDropdownComponent,
  MJEmptyStateComponent,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageSearchComponent,
  MJRefreshButtonComponent,
  MJSplitPaneComponent,
  MJStatBadgeComponent,
  MJViewToggleComponent,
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
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { ExportServiceModule } from '@memberjunction/ng-export-service';
import { ListManagementModule } from '@memberjunction/ng-list-management';
import { NgTreesModule } from '@memberjunction/ng-trees';
import { ProjectsModule } from '@memberjunction/ng-projects';

// Data Explorer Components
import { DataExplorerDashboardComponent } from './DataExplorer/data-explorer-dashboard.component';
import { DataExplorerResourceComponent } from './DataExplorer/data-explorer-resource.component';
import { NavigationPanelComponent as ExplorerNavigationPanelComponent } from './DataExplorer/components/navigation-panel/navigation-panel.component';
import {
  DataExplorerEntitiesWidgetComponent,
  LoadDataExplorerEntitiesWidget
} from './DataExplorer/components/data-explorer-entities-widget.component';
import { ExplorerStateService } from './DataExplorer/services/explorer-state.service';
import { AddViewToDashboardDialogComponent } from './DataExplorer/components/add-view-to-dashboard-dialog.component';
import {
  UserViewsLibraryResourceComponent,
  LoadUserViewsLibraryResource,
} from './DataExplorer/views-library/user-views-library-resource.component';

/**
 * DataExplorerDashboardsModule — Data Explorer feature area: the dashboard and its left
 * navigation panel. The saved-view lifecycle (selector, config panel, dialogs) now lives in
 * mj-view-workspace from @memberjunction/ng-entity-viewer.
 */
@NgModule({
  declarations: [
    DataExplorerDashboardComponent,
    DataExplorerResourceComponent,
    ExplorerNavigationPanelComponent,
    UserViewsLibraryResourceComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    ContainerDirectivesModule,
    MJEmptyStateComponent,
    MJAccordionModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJDropdownComponent,
    MJPageLayoutComponent,
    MJPageHeaderComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
    MJViewToggleComponent,
    MJSplitPaneComponent,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
    EntityViewerModule,
    SharedGenericModule,
    ExportServiceModule,
    ListManagementModule,
    NgTreesModule,
    ProjectsModule,
    DataExplorerEntitiesWidgetComponent,
    AddViewToDashboardDialogComponent
  ],
  providers: [
    ExplorerStateService
  ],
  exports: [
    DataExplorerDashboardComponent,
    DataExplorerResourceComponent,
    UserViewsLibraryResourceComponent,
    DataExplorerEntitiesWidgetComponent,
    AddViewToDashboardDialogComponent
  ]
})
export class DataExplorerDashboardsModule { }

// Re-export types and components needed by consumers via subpath import
export { DataExplorerDashboardComponent } from './DataExplorer/data-explorer-dashboard.component';
export {
  UserViewsLibraryResourceComponent,
  LoadUserViewsLibraryResource,
} from './DataExplorer/views-library/user-views-library-resource.component';
export * from './DataExplorer/views-library/user-views-library.helper';
export {
  DataExplorerEntitiesWidgetComponent,
  DATA_EXPLORER_ENTITIES_WIDGET_CLASS,
  LoadDataExplorerEntitiesWidget,
  type DataExplorerEntityItem
} from './DataExplorer/components/data-explorer-entities-widget.component';
export type { DataExplorerFilter } from './DataExplorer/models/explorer-state.interface';
export * from './DataExplorer/view-pin-and-dashboard.helper';
export { AddViewToDashboardDialogComponent } from './DataExplorer/components/add-view-to-dashboard-dialog.component';

/** Retains compiled Data Explorer widgets from tree-shaking. */
export function LoadDataExplorerDashboardsWidgets(): void {
  LoadDataExplorerEntitiesWidget();
  LoadUserViewsLibraryResource();
}
