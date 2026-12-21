/**
 * @memberjunction/ng-base-application
 *
 * BaseApplication class system for app-centric navigation in MemberJunction Explorer.
 * Provides extensible application classes, workspace configuration types, and state management.
 */

// Core classes
export * from './lib/app-shell-layout';
export * from './lib/base-application';
export * from './lib/nav-item-authorization';
export * from './lib/nav-item-extensions';
export * from './lib/landing-hostnames';
export * from './lib/application-manager';
export * from './lib/workspace-state-manager';
export * from './lib/workspace-journal';
export * from './lib/golden-layout-manager';
export * from './lib/layout-transforms';
export * from './lib/tab.service';
export * from './lib/notetaker-active-session.service';
export * from './lib/meet-active-session.service';

// Interfaces
export * from './lib/interfaces/nav-item.interface';
export * from './lib/interfaces/tab-request.interface';
export * from './lib/interfaces/workspace-configuration.interface';
