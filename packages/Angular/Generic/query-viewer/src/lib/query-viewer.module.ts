import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

// AG Grid
import { AgGridModule } from 'ag-grid-angular';

// MJ Components
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { PaginationComponent } from '@memberjunction/ng-pagination';
import { ExportServiceModule } from '@memberjunction/ng-export-service';
import { MarkdownModule } from '@memberjunction/ng-markdown';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { MJEmptyStateComponent, MJAccordionModule, MJButtonDirective } from '@memberjunction/ng-ui-components';
import { MJDataViewerComponent } from '@memberjunction/ng-data-viewer';

// Query Viewer Components
import { QueryDataGridComponent } from './query-data-grid/query-data-grid.component';
import { QueryParameterFormComponent } from './query-parameter-form/query-parameter-form.component';
import { QueryViewerComponent } from './query-viewer/query-viewer.component';
import { QueryRowDetailComponent } from './query-row-detail/query-row-detail.component';
import { QueryInfoPanelComponent } from './query-info-panel/query-info-panel.component';
import { QueryPivotComponent } from './query-pivot/query-pivot.component';
import { QueryDiagnosticsComponent } from './query-diagnostics/query-diagnostics.component';
import { QueryRefreshReportComponent } from './query-refresh/query-refresh-report.component';
import { QueryRefreshDialogComponent } from './query-refresh/query-refresh-dialog.component';
import { QuerySqlViewerComponent } from './query-sql-viewer/query-sql-viewer.component';

@NgModule({
    declarations: [
        QueryDataGridComponent,
        QueryParameterFormComponent,
        QueryViewerComponent,
        QueryRowDetailComponent,
        QueryInfoPanelComponent,
        QueryPivotComponent,
        QuerySqlViewerComponent
    ],
    imports: [
        CommonModule,
        FormsModule,
        AgGridModule,
        SharedGenericModule,
        PaginationComponent,
        ExportServiceModule,
        MarkdownModule,
        CodeEditorModule,
        MJEmptyStateComponent,
        MJAccordionModule,
        MJButtonDirective,
        MJDataViewerComponent,
        QueryDiagnosticsComponent,
        QueryRefreshReportComponent,
        QueryRefreshDialogComponent
    ],
    exports: [
        QueryDataGridComponent,
        QueryParameterFormComponent,
        QueryViewerComponent,
        QueryRowDetailComponent,
        QueryInfoPanelComponent,
        QueryPivotComponent,
        QuerySqlViewerComponent,
        QueryDiagnosticsComponent,
        QueryRefreshReportComponent,
        QueryRefreshDialogComponent
    ]
})
export class QueryViewerModule { }
