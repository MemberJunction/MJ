import { NgModule } from '@angular/core';
import { PageBlockEditorComponent } from './page-block-editor/page-block-editor.component';
import { PageDomainsPanelComponent } from './page-domains-panel/page-domains-panel.component';
import { PagesWorkspaceComponent } from './pages-workspace/pages-workspace.component';

/**
 * PagesModule — convenience NgModule for hosts that declare components in modules. Every component
 * is standalone, so standalone hosts can import them directly instead.
 */
@NgModule({
    imports: [PagesWorkspaceComponent, PageBlockEditorComponent, PageDomainsPanelComponent],
    exports: [PagesWorkspaceComponent, PageBlockEditorComponent, PageDomainsPanelComponent],
})
export class PagesModule {}
