/*
 * Public API Surface of @memberjunction/ng-dashboard-viewer
 */

// Module
export * from './lib/dashboard-viewer.module';

// Main Component
export * from './lib/dashboard-viewer/dashboard-viewer.component';

// Dashboard Browser Component
export * from './lib/dashboard-browser/dashboard-browser.component';

// Breadcrumb Component
export * from './lib/breadcrumb/dashboard-breadcrumb.component';

// Layout Preview (a miniature of a saved dashboard layout). A host that declares the preview
// component itself (for example a test module) declares the node component with it.
export * from './lib/layout-preview/dashboard-layout-preview';
export * from './lib/layout-preview/dashboard-layout-preview.component';
export * from './lib/layout-preview/dashboard-layout-preview-node.component';

// Dashboard Card (one dashboard: picture, name, owner, Shared marker, favorite star). A host that
// declares the card itself (for example a test module) declares the layout preview components with it.
export * from './lib/dashboard-card/dashboard-card.component';
export * from './lib/dashboard-card/dashboard-card.helpers';

// Namespace-aware Widget Picker & Studio Palette
export * from './lib/widget-namespace-browser/widget-namespace-browser.component';

// Generic Dialogs
export * from './lib/dialogs/part-dialog/dashboard-part-dialog.component';
export * from './lib/dialogs/dashboard-name-dialog/dashboard-name-dialog.component';
export * from './lib/dialogs/add-panel-dialog/add-panel-dialog.component';
export * from './lib/dialogs/edit-part-dialog/edit-part-dialog.component';
export * from './lib/dialogs/properties-dialog/dashboard-properties-dialog.component';
export * from './lib/dialogs/property-default-editor/property-default-editor.component';
export * from './lib/config-dialogs/confirm-dialog.component';

// Base Classes for Extensibility
export * from './lib/config-panels/base-config-panel';
export * from './lib/parts/base-dashboard-part';

// Config Panels (pluggable form components loaded via ClassFactory)
export * from './lib/config-panels/weburl-config-panel.component';
export * from './lib/config-panels/view-config-panel.component';
export * from './lib/config-panels/query-config-panel.component';
export * from './lib/config-panels/artifact-config-panel.component';
export * from './lib/config-panels/component-config-panel.component';

// Runtime Part Components (pluggable renderers loaded via ClassFactory)
export * from './lib/parts/weburl-part.component';
export * from './lib/parts/view-part.component';
export * from './lib/parts/query-part.component';
export * from './lib/parts/artifact-part.component';
export * from './lib/parts/component-part.component';

// Types and Models
export * from './lib/models/dashboard-types';
export * from './lib/models/card-grid-layout';
export * from './lib/models/widget-discovery';
export * from './lib/models/widget-namespace-tree';
export * from './lib/models/dashboard-layout-editor';
export * from './lib/models/remove-part-confirm';
export * from './lib/models/dashboard-properties';
export * from './lib/models/dashboard-config-validator';
export * from './lib/models/dashboard-part-interfaces';
export * from './lib/models/part-inputs-editor';

// Services
export * from './lib/services/golden-layout-wrapper.service';
export * from './lib/services/component-spec-cache.service';

// Zero-circular-dependency Grid Row Expansion dashboard bridge
export * from './lib/detail-bridge/angular-grid-dashboard-detail.driver';
