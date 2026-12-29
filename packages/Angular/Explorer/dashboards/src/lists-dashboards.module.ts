import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJDialogComponent,
  MJDialogActionsComponent,
  MJDropdownComponent,
  MJPageLayoutComponent,
  MJPageHeaderComponent,
  MJPageHeaderInteriorComponent,
  MJPageBodyComponent,
  MJPageSearchComponent,
  MJFilterPopoverComponent,
  MJFilterPanelComponent,
  MJFilterFieldComponent,
  MJViewToggleComponent,
  MJStatBadgeComponent,
  MJEmptyStateComponent,
  MJAlertComponent,
  MJFilterChipComponent,
  MJRefreshButtonComponent,
  MJSplitPaneComponent,
} from '@memberjunction/ng-ui-components';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { ListManagementModule } from '@memberjunction/ng-list-management';

// Lists Components
import { ListsHubResource, LoadListsHubResource } from './Lists/components/lists-hub-resource.component';
import { ListsMyListsResource } from './Lists/components/lists-my-lists-resource.component';
import { ListsBrowseResource } from './Lists/components/lists-browse-resource.component';
import { ListsCategoriesResource } from './Lists/components/lists-categories-resource.component';
import { ListsOperationsResource } from './Lists/components/lists-operations-resource.component';
import { ListsSharedWithMeResource } from './Lists/components/lists-shared-with-me-resource.component';
import { ListsRefreshesResource } from './Lists/components/lists-refreshes-resource.component';
import { VennDiagramComponent } from './Lists/components/venn-diagram/venn-diagram.component';
import { ListSetOperationsService } from './Lists/services/list-set-operations.service';

/**
 * ListsDashboardsModule — Unified Lists Hub (hosted inside Data Explorer's Lists tab)
 * plus all five Lists surfaces: browse, shared-with-me, view refreshes, set operations
 * (with Venn diagram visualization), categories, and legacy my-lists.
 */
@NgModule({
  declarations: [
    ListsHubResource,
    ListsMyListsResource,
    ListsBrowseResource,
    ListsCategoriesResource,
    ListsOperationsResource,
    ListsSharedWithMeResource,
    ListsRefreshesResource,
    VennDiagramComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJDropdownComponent,
    MJPageLayoutComponent,
    MJPageHeaderComponent,
    MJPageHeaderInteriorComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJFilterFieldComponent,
    MJViewToggleComponent,
    MJStatBadgeComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJFilterChipComponent,
    MJRefreshButtonComponent,
    MJSplitPaneComponent,
    ContainerDirectivesModule,
    SharedGenericModule,
    ListManagementModule
  ],
  providers: [
    ListSetOperationsService
  ],
  exports: [
    ListsHubResource,
    ListsMyListsResource,
    ListsBrowseResource,
    ListsCategoriesResource,
    ListsOperationsResource,
    ListsSharedWithMeResource,
    ListsRefreshesResource,
    VennDiagramComponent
  ]
})
export class ListsDashboardsModule { }

export { ListsHubResource, LoadListsHubResource } from './Lists/components/lists-hub-resource.component';
export * from './Lists/lists-hub.helper';

/** Retains `ListsHubResource` from tree-shaking. */
export function LoadListsDashboardsResources(): void {
  LoadListsHubResource();
}
