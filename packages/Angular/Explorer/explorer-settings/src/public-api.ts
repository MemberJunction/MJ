/*
 * Public API Surface
 */

// Modules
export * from './lib/module';
export * from './lib/user-settings.module';

// Main dashboard components
export * from './lib/settings/settings.component';
export * from './lib/sql-logging/sql-logging.component';
export * from './lib/user-management/user-management.component';
export * from './lib/role-management/role-management.component';
export * from './lib/application-management/application-management.component';
export * from './lib/entity-permissions/entity-permissions.component';
export * from './lib/security-center/security-center.component';
export * from './lib/user-profile-settings/user-profile-settings.component';
export * from './lib/notification-preferences/notification-preferences.component';

// Settings sub-pages
export * from './lib/general-settings/general-settings.component';
export * from './lib/account-info/account-info.component';
export * from './lib/appearance-settings/appearance-settings.component';
export * from './lib/application-settings/application-settings.component';
export * from './lib/shared/settings-card.component';

// Dialog components
export * from './lib/role-management/role-dialog/role-dialog.component';
export * from './lib/user-management/user-dialog/user-dialog.component';
export * from './lib/entity-permissions/permission-dialog/permission-dialog.component';
export * from './lib/application-management/application-dialog/application-dialog.component';
export * from './lib/user-app-config/user-app-config.component';
export * from './lib/user-app-config/user-app-config-content.component';
