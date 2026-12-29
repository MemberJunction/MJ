import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageBodyComponent,
  MJTabNavComponent,
  MJPageSearchComponent,
  MJFilterChipComponent,
  MJFilterPopoverComponent,
  MJFilterPanelComponent,
  MJStatBadgeComponent,
  MJRefreshButtonComponent,
  MJEmptyStateComponent,
  MJAlertComponent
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
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { SchedulingModule } from '@memberjunction/ng-scheduling';

// Scheduling Components
import { SchedulingDashboardComponent } from './Scheduling/scheduling-dashboard.component';
import { SchedulingOverviewComponent } from './Scheduling/components/scheduling-overview.component';
import { SchedulingJobsComponent } from './Scheduling/components/scheduling-jobs.component';
import { SchedulingActivityComponent } from './Scheduling/components/scheduling-activity.component';
import { SchedulingOverviewResourceComponent } from './Scheduling/components/scheduling-overview-resource.component';
import { SchedulingJobsResourceComponent } from './Scheduling/components/scheduling-jobs-resource.component';
import { SchedulingActivityResourceComponent } from './Scheduling/components/scheduling-activity-resource.component';
import {
  SchedulingHealthWidgetComponent,
  LoadSchedulingHealthWidget
} from './Scheduling/components/scheduling-health-widget.component';
import { SchedulingInstrumentationService } from './Scheduling/services/scheduling-instrumentation.service';

/**
 * SchedulingDashboardsModule — Scheduling feature area: overview, jobs,
 * activity monitoring, and job slideout panel (via SchedulingModule).
 */
@NgModule({
  declarations: [
    SchedulingDashboardComponent,
    SchedulingOverviewComponent,
    SchedulingJobsComponent,
    SchedulingActivityComponent,
    SchedulingOverviewResourceComponent,
    SchedulingJobsResourceComponent,
    SchedulingActivityResourceComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    MJButtonDirective,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageBodyComponent,
    MJTabNavComponent,
    MJPageSearchComponent,
    MJFilterChipComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJStatBadgeComponent,
    MJRefreshButtonComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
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
    SharedGenericModule,
    CodeEditorModule,
    SchedulingModule,
    SchedulingHealthWidgetComponent
  ],
  providers: [
    SchedulingInstrumentationService
  ],
  exports: [
    SchedulingDashboardComponent,
    SchedulingOverviewResourceComponent,
    SchedulingJobsResourceComponent,
    SchedulingActivityResourceComponent,
    SchedulingHealthWidgetComponent
  ]
})
export class SchedulingDashboardsModule { }

export {
  SchedulingHealthWidgetComponent,
  SCHEDULING_HEALTH_WIDGET_CLASS,
  LoadSchedulingHealthWidget,
  type SchedulingHealthRunItem
} from './Scheduling/components/scheduling-health-widget.component';

/** Retains compiled Scheduling widgets from tree-shaking. */
export function LoadSchedulingDashboardsWidgets(): void {
  LoadSchedulingHealthWidget();
}
