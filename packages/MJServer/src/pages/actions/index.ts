/**
 * @fileoverview MJ Pages Core Actions.
 * @module @memberjunction/server/pages
 */
export * from './BasePagesAction.js';
export * from './pageBrief.js';
export * from './pendingSplitTest.js';
export * from './CreatePageFromBriefAction.js';
export * from './ClonePageAsSplitVariantAction.js';
export * from './PublishPageAction.js';
export * from './GetPageMetricsAction.js';
export * from './SetPagePasswordAction.js';

/** Tree-shaking retention hook: importing and calling this keeps the `@RegisterClass` action registrations. */
export function LoadPagesActions(): void {
    // Intentionally empty — the import side effect registers the `Pages:` actions with ClassFactory.
}
