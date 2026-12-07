import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { DragDropModule } from '@angular/cdk/drag-drop';

import {
  MJButtonDirective,
  MJPageHeaderInteriorComponent,
  MJPageBodyInteriorComponent,
  MJPageSearchComponent,
  MJFilterPopoverComponent,
  MJFilterPanelComponent,
  MJFilterChipComponent,
  MJRefreshButtonComponent,
  MJStatBadgeComponent,
  MJViewToggleComponent,
  MJEmptyStateComponent,
  MJAlertComponent,
  MJSwitchComponent,
  MJAccordionModule,
  MJDropdownComponent
} from '@memberjunction/ng-ui-components';

import { EntityPermissionsModule } from '@memberjunction/ng-entity-permissions';
import { EntityFormDialogModule } from '@memberjunction/ng-entity-form-dialog';
import { SimpleRecordListModule } from '@memberjunction/ng-simple-record-list';
import { JoinGridModule } from '@memberjunction/ng-join-grid';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';

// Shared module
import { SharedSettingsModule } from './shared/shared-settings.module';
import { UserSettingsModule } from './user-settings.module';

// Main settings container
import { SettingsComponent } from './settings/settings.component';

// User-facing components
import { NotificationPreferencesComponent } from './notification-preferences/notification-preferences.component';

// New user settings components
import { GeneralSettingsComponent } from './general-settings/general-settings.component';
import { AccountInfoComponent } from './account-info/account-info.component';
import { ApplicationSettingsComponent } from './application-settings/application-settings.component';
import { AppearanceSettingsComponent } from './appearance-settings/appearance-settings.component';

// Admin components (used by Admin app dashboards)
import { SqlLoggingComponent } from './sql-logging/sql-logging.component';
import { UserManagementComponent } from './user-management/user-management.component';
import { RoleManagementComponent } from './role-management/role-management.component';
import { ApplicationManagementComponent } from './application-management/application-management.component';
import { EntityPermissionsComponent } from './entity-permissions/entity-permissions.component';
import { SecurityCenterComponent } from './security-center/security-center.component';

// Admin dialog components
import { RoleDialogComponent } from './role-management/role-dialog/role-dialog.component';
import { UserDialogComponent } from './user-management/user-dialog/user-dialog.component';
import { PermissionDialogComponent } from './entity-permissions/permission-dialog/permission-dialog.component';
import { ApplicationDialogComponent } from './application-management/application-dialog/application-dialog.component';

@NgModule({
  declarations: [
    // Main settings container
    SettingsComponent,
    // User-facing components
    NotificationPreferencesComponent,
    // New user settings components
    GeneralSettingsComponent,
    AccountInfoComponent,
    ApplicationSettingsComponent,
    AppearanceSettingsComponent,
    // Admin components (used by Admin app dashboards)
    SqlLoggingComponent,
    UserManagementComponent,
    RoleManagementComponent,
    ApplicationManagementComponent,
    EntityPermissionsComponent,
    SecurityCenterComponent,
    // Admin dialog components
    RoleDialogComponent,
    UserDialogComponent,
    PermissionDialogComponent,
    ApplicationDialogComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    DragDropModule,
    EntityPermissionsModule,
    EntityFormDialogModule,
    SimpleRecordListModule,
    JoinGridModule,
    CodeEditorModule,
    SharedSettingsModule,
    UserSettingsModule,
    SharedGenericModule,
    MJButtonDirective,
    MJPageHeaderInteriorComponent,
    MJPageBodyInteriorComponent,
    MJPageSearchComponent,
    MJFilterPopoverComponent,
    MJFilterPanelComponent,
    MJFilterChipComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
    MJViewToggleComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJSwitchComponent,
    MJAccordionModule,
    MJDropdownComponent
  ],
  exports: [
    // Re-export user settings components
    UserSettingsModule,
    // Main settings container
    SettingsComponent,
    // User-facing components
    NotificationPreferencesComponent,
    // New user settings components
    GeneralSettingsComponent,
    AccountInfoComponent,
    ApplicationSettingsComponent,
    AppearanceSettingsComponent,
    // Admin components (used by Admin app dashboards)
    SqlLoggingComponent,
    UserManagementComponent,
    RoleManagementComponent,
    ApplicationManagementComponent,
    EntityPermissionsComponent,
    SecurityCenterComponent,
    // Admin dialog components
    RoleDialogComponent,
    UserDialogComponent,
    PermissionDialogComponent,
    ApplicationDialogComponent
  ]
})
export class ExplorerSettingsModule { }
