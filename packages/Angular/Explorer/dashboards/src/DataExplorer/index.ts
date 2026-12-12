// Data Explorer Dashboard - Main exports

// Dashboard component
export { DataExplorerDashboardComponent } from './data-explorer-dashboard.component';

// Resource components (BaseResourceComponent-based)
export { DataExplorerResourceComponent } from './data-explorer-resource.component';
export {
  UserViewsLibraryResourceComponent,
  LoadUserViewsLibraryResource,
  type ViewsLibraryDropdownOption,
} from './views-library/user-views-library-resource.component';
export * from './views-library/user-views-library.helper';

// Child components
export { NavigationPanelComponent } from './components/navigation-panel/navigation-panel.component';
export {
  DataExplorerEntitiesWidgetComponent,
  DATA_EXPLORER_ENTITIES_WIDGET_CLASS,
  LoadDataExplorerEntitiesWidget,
  type DataExplorerEntityItem
} from './components/data-explorer-entities-widget.component';

// Services
export { ExplorerStateService } from './services/explorer-state.service';

// Models
export * from './models/explorer-state.interface';

// Pin-to-Home and Add-to-Dashboard helpers + dialog
export * from './view-pin-and-dashboard.helper';
export { AddViewToDashboardDialogComponent } from './components/add-view-to-dashboard-dialog.component';
