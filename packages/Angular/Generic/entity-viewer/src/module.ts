import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AgGridModule } from 'ag-grid-angular';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { PaginationComponent } from '@memberjunction/ng-pagination';
import { TimelineModule } from '@memberjunction/ng-timeline';
import { ExportServiceModule } from '@memberjunction/ng-export-service';
import { ListManagementModule } from '@memberjunction/ng-list-management';
import { RecordChangesModule } from '@memberjunction/ng-record-changes';
import { RecordMergeModule } from '@memberjunction/ng-record-merge';
import { MjSlidePanelComponent, MJSplitPaneComponent, MJButtonDirective, MJAccordionModule, MJEmptyStateComponent, MJAlertComponent, MJDialogComponent, MJDialogActionsComponent, MJViewToggleComponent, MJDropdownComponent, MJComboboxComponent, MJSwitchComponent, MJDatepickerComponent, MJNumericInputComponent, MJFilterPopoverComponent, MJAppliedFiltersComponent } from '@memberjunction/ng-ui-components';
import { GridContextMenuComponent } from './lib/entity-data-grid/grid-context-menu/grid-context-menu.component';
import { MjGridFkCellEditorComponent } from './lib/entity-data-grid/grid-fk-cell-editor/grid-fk-cell-editor.component';
import { MjGridFkPickerComponent } from './lib/entity-data-grid/grid-fk-picker/grid-fk-picker.component';
import { GridBulkActionBarComponent } from './lib/entity-data-grid/grid-bulk-action-bar/grid-bulk-action-bar.component';
import { GridBulkEditDialogComponent } from './lib/entity-data-grid/grid-bulk-edit-dialog/grid-bulk-edit-dialog.component';
import { GridBulkEditStudioComponent } from './lib/entity-data-grid/grid-bulk-edit-studio/grid-bulk-edit-studio.component';
import { FilterBuilderModule } from '@memberjunction/ng-filter-builder';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { MJDataViewerComponent, MasterDetailPropSheetComponent } from '@memberjunction/ng-data-viewer';
import { MJCardGalleryComponent } from '@memberjunction/ng-card-gallery';
import { ResourcePermissionsModule } from '@memberjunction/ng-resource-permissions';

import { EntityCardsComponent } from './lib/entity-cards/entity-cards.component';
import { EntityTimelineComponent } from './lib/entity-timeline/entity-timeline.component';
import { EntityViewerComponent } from './lib/entity-viewer/entity-viewer.component';
import { EntityRecordDetailPanelComponent } from './lib/entity-record-detail-panel/entity-record-detail-panel.component';
import { PillComponent } from './lib/pill/pill.component';
import { EntityDataGridComponent } from './lib/entity-data-grid/entity-data-grid.component';
import { ViewConfigPanelComponent } from './lib/view-config-panel/view-config-panel.component';
import { ViewPropertiesEditorComponent } from './lib/view-properties-editor/view-properties-editor.component';
import { AggregatePanelComponent } from './lib/aggregate-panel/aggregate-panel.component';
import { AggregateSetupDialogComponent } from './lib/aggregate-setup-dialog/aggregate-setup-dialog.component';
import { ConfirmDialogComponent } from './lib/confirm-dialog/confirm-dialog.component';
import { QuickSaveDialogComponent } from './lib/quick-save-dialog/quick-save-dialog.component';
import { ViewHeaderComponent } from './lib/view-header/view-header.component';
import { DuplicateViewDialogComponent } from './lib/duplicate-view-dialog/duplicate-view-dialog.component';
import { SharedViewWarningDialogComponent } from './lib/shared-view-warning-dialog/shared-view-warning-dialog.component';
import { RecycleBinComponent } from './lib/recycle-bin/recycle-bin.component';
import { RecycleBinChipComponent } from './lib/recycle-bin/recycle-bin-chip.component';
import { ViewSelectorComponent } from './lib/view-selector/view-selector.component';
import { ViewQueryPickerComponent } from './lib/view-query-picker/view-query-picker.component';
import { ViewWorkspaceComponent } from './lib/view-workspace/view-workspace.component';
import { FilterBuilderDialogComponent } from './lib/view-workspace/filter-builder-dialog/filter-builder-dialog.component';
import { FilterPillBarComponent } from './lib/view-workspace/filter-pill-bar/filter-pill-bar.component';
import { AiFilterBarComponent } from './lib/view-workspace/ai-filter-bar/ai-filter-bar.component';
import { ViewTypeSwitcherComponent } from './lib/view-type-switcher/view-type-switcher.component';
import { GridViewPropSheetComponent } from './lib/view-types/renderers/grid-view-prop-sheet.component';
import { CardsViewPropSheetComponent } from './lib/view-types/renderers/cards-view-prop-sheet.component';
import { TimelineViewPropSheetComponent } from './lib/view-types/renderers/timeline-view-prop-sheet.component';
import { MapViewPropSheetComponent } from './lib/view-types/renderers/map-view-prop-sheet.component';
import { CalendarViewPropSheetComponent } from './lib/view-types/renderers/calendar-view-prop-sheet.component';
import { KanbanViewPropSheetComponent } from './lib/view-types/renderers/kanban-view-prop-sheet.component';
import { ChartViewPropSheetComponent } from './lib/view-types/renderers/chart-view-prop-sheet.component';
import { PivotViewPropSheetComponent } from './lib/view-types/renderers/pivot-view-prop-sheet.component';
import { TagCloudViewPropSheetComponent } from './lib/view-types/renderers/tag-cloud-view-prop-sheet.component';
import { ViewSharingPanelComponent } from './lib/view-config-panel/view-sharing-panel/view-sharing-panel.component';
import { LoadViewTypeDescriptors } from './lib/view-types';
import { EntityActionUXHostComponent, LoadEntityActionUX } from '@memberjunction/ng-entity-action-ux';

// Register the built-in view-type descriptors with the ClassFactory at module load.
// This force-references each @RegisterClass-decorated descriptor so bundlers don't
// tree-shake them out, making them discoverable by the ViewTypeEngine via DriverClass.
LoadViewTypeDescriptors();

// Force-reference the entity-action runtime-UX drivers (e.g. RecordProcessRunnerUX) so the ClassFactory
// can resolve them when the grid mounts a driver named by an entity action's RuntimeUXDriverClass.
LoadEntityActionUX();

/**
 * EntityViewerModule - Provides components for viewing entity data
 *
 * This module exports:
 * - EntityViewerComponent: Composite component with grid/cards toggle, server-side filtering/sorting/pagination
 * - EntityDataGridComponent: Modern AG Grid-based grid with Before/After cancelable events
 * - EntityCardsComponent: Card-based view with standalone or parent-managed data
 * - EntityRecordDetailPanelComponent: Detail panel for displaying single record information
 * - PillComponent: Semantic color pills for categorical values
 * - ViewConfigPanelComponent: Sliding panel for configuring view settings (columns, sort, filters)
 *
 * @example
 * ```typescript
 * import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
 *
 * @NgModule({
 *   imports: [EntityViewerModule]
 * })
 * export class MyModule { }
 * ```
 */
@NgModule({
  declarations: [
    EntityCardsComponent,
    EntityViewerComponent,
    EntityRecordDetailPanelComponent,
    PillComponent,
    EntityDataGridComponent,
    ViewConfigPanelComponent,
    ViewPropertiesEditorComponent,
    AggregatePanelComponent,
    AggregateSetupDialogComponent,
    ConfirmDialogComponent,
    QuickSaveDialogComponent,
    ViewHeaderComponent,
    DuplicateViewDialogComponent,
    SharedViewWarningDialogComponent,
    RecycleBinComponent,
    RecycleBinChipComponent,
    ViewSelectorComponent,
    ViewQueryPickerComponent,
    ViewWorkspaceComponent,
    FilterBuilderDialogComponent,
    FilterPillBarComponent,
    AiFilterBarComponent,
    ViewTypeSwitcherComponent,
    GridViewPropSheetComponent,
    CardsViewPropSheetComponent,
    TimelineViewPropSheetComponent,
    MapViewPropSheetComponent,
    CalendarViewPropSheetComponent,
    KanbanViewPropSheetComponent,
    ChartViewPropSheetComponent,
    PivotViewPropSheetComponent,
    TagCloudViewPropSheetComponent,
    ViewSharingPanelComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    AgGridModule,
    SharedGenericModule,
    PaginationComponent,
    TimelineModule,
    ExportServiceModule,
    ListManagementModule,
    RecordChangesModule,
    RecordMergeModule,
    MjSlidePanelComponent,
    MJSplitPaneComponent,
    GridContextMenuComponent,
    MjGridFkCellEditorComponent,
    MjGridFkPickerComponent,
    GridBulkActionBarComponent,
    GridBulkEditDialogComponent,
    GridBulkEditStudioComponent,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJButtonDirective,
    MJAccordionModule,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJViewToggleComponent,
    MJDropdownComponent,
    MJComboboxComponent,
    MJSwitchComponent,
    MJDatepickerComponent,
    MJNumericInputComponent,
    MJFilterPopoverComponent,
    MJAppliedFiltersComponent,
    FilterBuilderModule,
    CodeEditorModule,
    MJDataViewerComponent,
    MasterDetailPropSheetComponent,
    MJCardGalleryComponent,
    ResourcePermissionsModule,
    EntityActionUXHostComponent,
    EntityTimelineComponent
  ],
  exports: [
    EntityCardsComponent,
    EntityTimelineComponent,
    EntityViewerComponent,
    EntityRecordDetailPanelComponent,
    PillComponent,
    EntityDataGridComponent,
    GridContextMenuComponent,
    MjGridFkCellEditorComponent,
    MjGridFkPickerComponent,
    GridBulkActionBarComponent,
    GridBulkEditDialogComponent,
    GridBulkEditStudioComponent,
    ViewConfigPanelComponent,
    ViewPropertiesEditorComponent,
    AggregatePanelComponent,
    AggregateSetupDialogComponent,
    ConfirmDialogComponent,
    QuickSaveDialogComponent,
    ViewHeaderComponent,
    DuplicateViewDialogComponent,
    SharedViewWarningDialogComponent,
    RecycleBinComponent,
    ViewSelectorComponent,
    ViewQueryPickerComponent,
    ViewWorkspaceComponent,
    FilterBuilderDialogComponent,
    FilterPillBarComponent,
    AiFilterBarComponent,
    ViewTypeSwitcherComponent,
    ViewSharingPanelComponent
  ]
})
export class EntityViewerModule { }
