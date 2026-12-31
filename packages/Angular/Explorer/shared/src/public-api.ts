/*
 * Public API Surface
 */

export * from './lib/urlPipe';
export * from './lib/base-dashboard';
export * from './lib/simpleTextFormat';
export * from './lib/shared.service';
export * from './lib/base-resource-component'
export * from './lib/base-navigation-component';
export * from './lib/navigation.service';
export * from './lib/entity-record-opener';
export * from './lib/moved-nav-items';
export * from './lib/record-open-style';
export * from './lib/record-delete';
export * from './lib/record-tab-icon';
export * from './lib/record-tab-title';
export * from './lib/explorer-breakpoint.service';
export * from './lib/safe-detect-changes';
export * from './lib/navigation.interfaces';
export * from './lib/activity.service';
export * from './lib/title.service';
export * from './lib/developer-mode.service';
export * from './lib/home-pin.types';
export * from './lib/home-pin.service';
export * from './lib/dashboard-pin';
export * from './lib/element-capture';
export * from './lib/dashboard-favorites';
export * from './lib/dashboard-favorites.service';
export { SYSTEM_APP_ID } from './lib/navigation.service';
export * from './lib/user-preference.helper';
// Re-export from ng-shared-generic for backwards compatibility
export * from '@memberjunction/ng-shared-generic';
export * from './module';