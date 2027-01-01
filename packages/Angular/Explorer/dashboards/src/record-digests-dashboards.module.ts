import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJRecordDigestWorkspaceComponent } from '@memberjunction/ng-record-digests';
import {
    MJButtonDirective,
    MJPageBodyComponent,
    MJPageBodyInteriorComponent,
    MJPageHeaderComponent,
    MJPageHeaderInteriorComponent,
    MJPageLayoutComponent,
    MJRefreshButtonComponent,
} from '@memberjunction/ng-ui-components';
import {
    RecordDigestStudioResourceComponent,
    LoadRecordDigestStudioResource,
    RecordProcessesQueueResourceComponent,
    LoadRecordProcessesQueueResource,
    MJRecordDossierPanelComponent,
} from './RecordDigests';

/**
 * RecordDigestsDashboardsModule — lazy-loadable Explorer surface module providing:
 * - `RecordDigestStudioResource` (Knowledge Hub -> Digests tab)
 * - `RecordProcessesQueueResource` (Admin -> System & Dev -> Record Processes)
 * - `MJRecordDossierPanelComponent` (reusable dossier panel)
 */
@NgModule({
    declarations: [
        RecordDigestStudioResourceComponent,
        RecordProcessesQueueResourceComponent,
        MJRecordDossierPanelComponent,
    ],
    imports: [
        CommonModule,
        FormsModule,
        MJRecordDigestWorkspaceComponent,
        MJButtonDirective,
        MJPageLayoutComponent,
        MJPageHeaderComponent,
        MJPageBodyComponent,
        MJPageHeaderInteriorComponent,
        MJPageBodyInteriorComponent,
        MJRefreshButtonComponent,
    ],
    exports: [
        RecordDigestStudioResourceComponent,
        RecordProcessesQueueResourceComponent,
        MJRecordDossierPanelComponent,
    ],
})
export class RecordDigestsDashboardsModule {
    constructor() {
        LoadRecordDigestStudioResource();
        LoadRecordProcessesQueueResource();
    }
}
