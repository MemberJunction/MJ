/*
 * Public API Surface for @memberjunction/ng-shared-generic
 */

// Module
export * from './lib/module';

// Services
export * from './lib/recent-access.service';
export * from './lib/recent-resource-type';
export * from './lib/theme.service';
export * from './lib/brand-overlay-prepaint';
export * from './lib/page-background-prepaint';

// DOM helpers
export * from './lib/dom-utils';

// Theming constants
export * from './lib/ag-grid-theme-params';

// Components
export * from './lib/loading/loading.component';

// Rich-text rendering (safe HTML/SVG sanitization) & Level 2 realtime card HTML sanitization
export * from './lib/rich-text/rich-text-sanitize';
export * from './lib/rich-text/safe-rich-html.pipe';
export * from './lib/rich-text/realtime-card-sanitize';
export * from './lib/rich-text/safe-realtime-card-html.pipe';

// Angular GraphQL Provider
export * from './lib/angular-graphql-data-provider';

