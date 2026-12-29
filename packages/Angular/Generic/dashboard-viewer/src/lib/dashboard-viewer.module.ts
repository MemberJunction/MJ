import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

// MJ Shared Components
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';

// MJ Trees for hierarchical selection
import { NgTreesModule } from '@memberjunction/ng-trees';

// MJ Entity Viewer for displaying entity data in grid/cards/timeline
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';

// MJ Query Viewer for displaying query results
import { QueryViewerModule } from '@memberjunction/ng-query-viewer';

// MJ Artifacts for displaying conversation artifacts
import { ArtifactsModule } from '@memberjunction/ng-artifacts';

// MJ React host for Interactive Component parts
import { MJReactModule } from '@memberjunction/ng-react';

// MJ UI Components for the canonical empty-state placeholder, collapsible config-panel sections,
// and the dialog and buttons of the part dialog
import {
    MJEmptyStateComponent,
    MJAccordionModule,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJButtonDirective
} from '@memberjunction/ng-ui-components';
import { MJBadgeComponent, MJCardComponent } from '@memberjunction/ui-primitives-core/angular';

// Main Component
import { DashboardViewerComponent } from './dashboard-viewer/dashboard-viewer.component';

// Dialogs
import { DashboardPartDialogComponent } from './dialogs/part-dialog/dashboard-part-dialog.component';
import { AddPanelDialogComponent } from './dialogs/add-panel-dialog/add-panel-dialog.component';
import { EditPartDialogComponent } from './dialogs/edit-part-dialog/edit-part-dialog.component';
import { DashboardPropertiesDialogComponent } from './dialogs/properties-dialog/dashboard-properties-dialog.component';
import { PropertyDefaultEditorComponent } from './dialogs/property-default-editor/property-default-editor.component';

// Confirm Dialog (generic utility)
import { ConfirmDialogComponent } from './config-dialogs/confirm-dialog.component';

// Config Panels (pluggable form components for each part type)
import { WebURLConfigPanelComponent } from './config-panels/weburl-config-panel.component';
import { ViewConfigPanelComponent } from './config-panels/view-config-panel.component';
import { QueryConfigPanelComponent } from './config-panels/query-config-panel.component';
import { ArtifactConfigPanelComponent } from './config-panels/artifact-config-panel.component';
import { ComponentConfigPanelComponent } from './config-panels/component-config-panel.component';

// Runtime Part Components (pluggable renderers for each part type)
import { WebURLPartComponent } from './parts/weburl-part.component';
import { ViewPartComponent } from './parts/view-part.component';
import { QueryPartComponent } from './parts/query-part.component';
import { ArtifactPartComponent } from './parts/artifact-part.component';
import { ComponentPartComponent } from './parts/component-part.component';

// Dashboard Browser Component (generic, no routing dependencies)
import { DashboardBrowserComponent } from './dashboard-browser/dashboard-browser.component';

// Breadcrumb Component (reusable navigation component)
import { DashboardBreadcrumbComponent } from './breadcrumb/dashboard-breadcrumb.component';

// Layout Preview (a miniature of a saved dashboard layout, for dashboard cards)
import { DashboardLayoutPreviewComponent } from './layout-preview/dashboard-layout-preview.component';
import { DashboardLayoutPreviewNodeComponent } from './layout-preview/dashboard-layout-preview-node.component';

// Dashboard Card (one dashboard: picture, name, owner, Shared marker, favorite star)
import { DashboardCardComponent } from './dashboard-card/dashboard-card.component';

// Namespace-aware Widget Picker & Studio Palette (standalone L2 component)
import { WidgetNamespaceBrowserComponent } from './widget-namespace-browser/widget-namespace-browser.component';
import {
    MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
    MJ_GRID_DASHBOARD_DETAIL_RENDERER,
} from '@memberjunction/ng-data-viewer';
import {
    AngularGridDashboardDetailDriver,
    LoadAngularGridDashboardDetailDriver,
} from './detail-bridge/angular-grid-dashboard-detail.driver';

@NgModule({
    declarations: [
        // Main Component
        DashboardViewerComponent,

        // Dashboard Browser Component
        DashboardBrowserComponent,

        // Breadcrumb Component
        DashboardBreadcrumbComponent,

        // Layout Preview (the node component draws the preview's rows, columns and panels)
        DashboardLayoutPreviewComponent,
        DashboardLayoutPreviewNodeComponent,

        // Dashboard Card
        DashboardCardComponent,

        // Generic Dialogs
        DashboardPartDialogComponent,
        AddPanelDialogComponent,
        EditPartDialogComponent,
        ConfirmDialogComponent,
        DashboardPropertiesDialogComponent,
        PropertyDefaultEditorComponent,

        // Config Panels (pluggable form components)
        // These are registered with @RegisterClass and loaded dynamically via ClassFactory
        WebURLConfigPanelComponent,
        ViewConfigPanelComponent,
        QueryConfigPanelComponent,
        ArtifactConfigPanelComponent,
        ComponentConfigPanelComponent,

        // Runtime Part Components (pluggable renderers)
        // These are registered with @RegisterClass and loaded dynamically via ClassFactory
        WebURLPartComponent,
        ViewPartComponent,
        QueryPartComponent,
        ArtifactPartComponent,
        ComponentPartComponent
    ],
    imports: [
        CommonModule,
        FormsModule,
        SharedGenericModule,
        NgTreesModule,
        EntityViewerModule,
        QueryViewerModule,
        ArtifactsModule,
        MJReactModule,
        MJEmptyStateComponent,
        MJAccordionModule,
        MJDialogComponent,
        MJDialogActionsComponent,
        MJButtonDirective,
        MJBadgeComponent,
        MJCardComponent,
        WidgetNamespaceBrowserComponent
    ],
    exports: [
        // Main Component
        DashboardViewerComponent,

        // Dashboard Browser Component
        DashboardBrowserComponent,

        // Breadcrumb Component
        DashboardBreadcrumbComponent,

        // Layout Preview
        DashboardLayoutPreviewComponent,

        // Dashboard Card
        DashboardCardComponent,

        // Generic Dialogs
        DashboardPartDialogComponent,
        AddPanelDialogComponent,
        EditPartDialogComponent,
        ConfirmDialogComponent,
        DashboardPropertiesDialogComponent,
        PropertyDefaultEditorComponent,

        // Config Panels - exported for potential direct use
        WebURLConfigPanelComponent,
        ViewConfigPanelComponent,
        QueryConfigPanelComponent,
        ArtifactConfigPanelComponent,
        ComponentConfigPanelComponent,

        // Runtime Part Components - exported for potential direct use
        WebURLPartComponent,
        ViewPartComponent,
        QueryPartComponent,
        ArtifactPartComponent,
        ComponentPartComponent,

        // Namespace-aware Widget Picker & Studio Palette
        WidgetNamespaceBrowserComponent
    ],
    providers: [
        { provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useExisting: AngularGridDashboardDetailDriver },
        { provide: MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER, useExisting: AngularGridDashboardDetailDriver },
    ]
})
export class DashboardViewerModule {
    constructor() {
        LoadAngularGridDashboardDetailDriver();
    }
}
