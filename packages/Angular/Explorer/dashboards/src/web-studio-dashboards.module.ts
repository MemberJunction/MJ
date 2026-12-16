import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
  MJDropdownComponent,
  MJEmptyStateComponent,
  MJFilterPanelComponent,
  MJFilterPopoverComponent,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageSearchComponent,
  MJRefreshButtonComponent,
  MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { BrandKitOverviewWidgetComponent, SplitTestAnalyticsWidgetComponent } from '@memberjunction/ng-pages';

import { BrandKitsResourceComponent, LoadBrandKitsResource } from './WebStudio/brand-kits-resource.component';
import { LoadSplitTestsResource, SplitTestsResourceComponent } from './WebStudio/split-tests-resource.component';
import { LoadVisitorsResource, VisitorsResourceComponent } from './WebStudio/visitors-resource.component';

/**
 * WebStudioDashboardsModule — the Web Studio app's Brand Kits, Split Tests and Visitors surfaces.
 * (The app's Pages tab is `PagesResourceComponent` from `PagesDashboardsModule`.) Each component is
 * a thin Explorer (L3) host. The Brand Kit preview grid and the split-test analytics (KPIs, table,
 * charts, guardrails) are the reusable `<mj-brand-kit-overview>` / `<mj-split-test-analytics>`
 * widgets from `@memberjunction/ng-pages`, which also owns their pure L0 math; the Visitors math
 * lives in the local `WebStudio/visitors-view-model.ts`.
 */
@NgModule({
  declarations: [
    BrandKitsResourceComponent,
    SplitTestsResourceComponent,
    VisitorsResourceComponent,
  ],
  imports: [
    CommonModule,
    FormsModule,
    SharedGenericModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJDropdownComponent,
    MJEmptyStateComponent,
    MJFilterPanelComponent,
    MJFilterPopoverComponent,
    MJPageLayoutComponent,
    MJPageHeaderComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
    BrandKitOverviewWidgetComponent,
    SplitTestAnalyticsWidgetComponent,
  ],
  exports: [
    BrandKitsResourceComponent,
    SplitTestsResourceComponent,
    VisitorsResourceComponent,
  ],
})
export class WebStudioDashboardsModule { }

/** Tree-shaking prevention for every Web Studio surface registered by this module. */
export function LoadWebStudioDashboards(): void {
  LoadBrandKitsResource();
  LoadSplitTestsResource();
  LoadVisitorsResource();
}

export { LoadBrandKitsResource, LoadSplitTestsResource, LoadVisitorsResource };
