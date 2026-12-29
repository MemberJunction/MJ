import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  MJButtonDirective,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJRefreshButtonComponent,
} from '@memberjunction/ng-ui-components';
import { PagesModule } from '@memberjunction/ng-pages';

import { PagesResourceComponent } from './Pages/pages-resource.component';

/**
 * PagesDashboardsModule — the MJ Pages app: compose, preview, version and publish public pages.
 * Thin Explorer chrome around the generic `<mj-pages-workspace>` from `@memberjunction/ng-pages`.
 */
@NgModule({
  declarations: [
    PagesResourceComponent,
  ],
  imports: [
    CommonModule,
    MJButtonDirective,
    MJPageLayoutComponent,
    MJPageHeaderComponent,
    MJPageBodyComponent,
    MJRefreshButtonComponent,
    PagesModule,
  ],
  exports: [
    PagesResourceComponent,
  ],
})
export class PagesDashboardsModule { }
