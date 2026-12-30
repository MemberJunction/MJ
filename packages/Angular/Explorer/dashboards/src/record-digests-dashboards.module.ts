import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MJRecordDigestWorkspaceComponent } from '@memberjunction/ng-record-digests';
import {
    RecordDigestsDashboardResourceComponent,
    LoadRecordDigestsDashboardResource,
    MJRecordDossierPanelComponent,
} from './RecordDigests';

/**
 * RecordDigestsDashboardsModule — lazy-loadable Explorer surface module for the `Record Digests` application.
 */
@NgModule({
    declarations: [
        RecordDigestsDashboardResourceComponent,
        MJRecordDossierPanelComponent,
    ],
    imports: [
        CommonModule,
        MJRecordDigestWorkspaceComponent,
    ],
    exports: [
        RecordDigestsDashboardResourceComponent,
        MJRecordDossierPanelComponent,
    ],
})
export class RecordDigestsDashboardsModule {
    constructor() {
        LoadRecordDigestsDashboardResource();
    }
}
