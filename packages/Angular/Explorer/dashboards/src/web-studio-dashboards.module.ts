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
import { LoadWebStudioPagesWidget, WebStudioPagesWidgetComponent } from './WebStudio/widgets/web-studio-pages-widget.component';
import { LoadWebStudioBrandKitsWidget, WebStudioBrandKitsWidgetComponent } from './WebStudio/widgets/web-studio-brand-kits-widget.component';
import { LoadWebStudioSplitTestsWidget, WebStudioSplitTestsWidgetComponent } from './WebStudio/widgets/web-studio-split-tests-widget.component';
import { LoadWebStudioVisitorsWidget, WebStudioVisitorsWidgetComponent } from './WebStudio/widgets/web-studio-visitors-widget.component';

/**
 * WebStudioDashboardsModule — the Web Studio app's Brand Kits, Split Tests and Visitors surfaces.
 * (The app's Pages tab is `PagesResourceComponent` from `PagesDashboardsModule`.) Each component is
 * a thin Explorer (L3) host. The Brand Kit preview grid and the split-test analytics (KPIs, table,
 * charts, guardrails) are the reusable `<mj-brand-kit-overview>` / `<mj-split-test-analytics>`
 * widgets from `@memberjunction/ng-pages`, which also owns their pure L0 math; the Visitors math
 * lives in the local `WebStudio/visitors-view-model.ts`. The four compiled Home/Dashboard widgets
 * (`WebStudio/widgets/`) summarize Pages, Brand Kits, Split Tests and Visitors and deep-link into the app.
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
    WebStudioPagesWidgetComponent,
    WebStudioBrandKitsWidgetComponent,
    WebStudioSplitTestsWidgetComponent,
    WebStudioVisitorsWidgetComponent,
  ],
  exports: [
    BrandKitsResourceComponent,
    SplitTestsResourceComponent,
    VisitorsResourceComponent,
    WebStudioPagesWidgetComponent,
    WebStudioBrandKitsWidgetComponent,
    WebStudioSplitTestsWidgetComponent,
    WebStudioVisitorsWidgetComponent,
  ],
})
export class WebStudioDashboardsModule { }

/** Tree-shaking prevention for every Web Studio surface registered by this module. */
export function LoadWebStudioDashboards(): void {
  LoadBrandKitsResource();
  LoadSplitTestsResource();
  LoadVisitorsResource();
  LoadWebStudioDashboardsWidgets();
}

/** Retains the compiled Web Studio Home/Dashboard widgets from tree-shaking. */
export function LoadWebStudioDashboardsWidgets(): void {
  LoadWebStudioPagesWidget();
  LoadWebStudioBrandKitsWidget();
  LoadWebStudioSplitTestsWidget();
  LoadWebStudioVisitorsWidget();
}

export { LoadBrandKitsResource, LoadSplitTestsResource, LoadVisitorsResource };

export {
  WebStudioPagesWidgetComponent,
  WEB_STUDIO_PAGES_WIDGET_CLASS,
  LoadWebStudioPagesWidget,
  type WebStudioPageItem,
  type WebStudioPageStatus,
} from './WebStudio/widgets/web-studio-pages-widget.component';
export {
  WebStudioBrandKitsWidgetComponent,
  WEB_STUDIO_BRAND_KITS_WIDGET_CLASS,
  LoadWebStudioBrandKitsWidget,
  type WebStudioBrandKitItem,
  type WebStudioBrandKitSwatch,
} from './WebStudio/widgets/web-studio-brand-kits-widget.component';
export {
  WebStudioSplitTestsWidgetComponent,
  WEB_STUDIO_SPLIT_TESTS_WIDGET_CLASS,
  LoadWebStudioSplitTestsWidget,
  type WebStudioSplitTestCard,
  type WebStudioSplitTestTone,
} from './WebStudio/widgets/web-studio-split-tests-widget.component';
export {
  WebStudioVisitorsWidgetComponent,
  WEB_STUDIO_VISITORS_WIDGET_CLASS,
  LoadWebStudioVisitorsWidget,
  type WebStudioVisitorStreamItem,
} from './WebStudio/widgets/web-studio-visitors-widget.component';
