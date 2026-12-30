import { NgModule } from '@angular/core';
import { ArtifactBlockConfigComponent } from './artifact-block-config/artifact-block-config.component';
import { BrandKitOverviewWidgetComponent } from './brand-kit-overview/brand-kit-overview-widget.component';
import { PageBlockEditorComponent } from './page-block-editor/page-block-editor.component';
import { PageDomainsPanelComponent } from './page-domains-panel/page-domains-panel.component';
import { PageSettingsPanelComponent } from './page-settings-panel/page-settings-panel.component';
import { PagesWorkspaceComponent } from './pages-workspace/pages-workspace.component';
import { SplitTestAnalyticsWidgetComponent } from './split-test-analytics/split-test-analytics-widget.component';

/** Every standalone component this package provides. */
const PAGES_COMPONENTS = [
    PagesWorkspaceComponent,
    PageBlockEditorComponent,
    ArtifactBlockConfigComponent,
    PageDomainsPanelComponent,
    PageSettingsPanelComponent,
    BrandKitOverviewWidgetComponent,
    SplitTestAnalyticsWidgetComponent,
];

/**
 * PagesModule — convenience NgModule for hosts that declare components in modules. Every component
 * is standalone, so standalone hosts can import them directly instead.
 */
@NgModule({
    imports: PAGES_COMPONENTS,
    exports: PAGES_COMPONENTS,
})
export class PagesModule {}
