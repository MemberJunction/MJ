/**
 * @fileoverview Staging a split test on a Draft page version. A split test linked while the page
 * is live is stored on the draft (`Configuration.Custom.PendingSplitTestID`) and only promoted to
 * `MJ: Pages.SplitTestID` when `Pages: Publish Page` publishes that draft, so visitors of the live
 * version are never assigned to arms the live HTML does not contain.
 * @module @memberjunction/server/pages
 */
import type { MJPageVersionEntity } from '@memberjunction/core-entities';

/** Key inside `MJ: Page Versions.Configuration.Custom` that stages a split test until the draft is published. */
export const PENDING_SPLIT_TEST_CONFIG_KEY = 'PendingSplitTestID';

/** The generated `MJ: Page Versions.Configuration` shape. */
export type PageVersionConfiguration = NonNullable<MJPageVersionEntity['ConfigurationObject']>;

/** Reads the split test staged on a version (`Configuration.Custom.PendingSplitTestID`), or null. */
export function ReadPendingSplitTestID(version: Pick<MJPageVersionEntity, 'ConfigurationObject'>): string | null {
    const pending = version.ConfigurationObject?.Custom?.[PENDING_SPLIT_TEST_CONFIG_KEY];
    return typeof pending === 'string' && pending.trim().length > 0 ? pending.trim() : null;
}

/**
 * Returns `Configuration` JSON with `Custom.PendingSplitTestID` set to `splitTestID` (or removed
 * when null), preserving every other setting. Returns null when nothing remains.
 */
export function WithPendingSplitTestID(configuration: MJPageVersionEntity['ConfigurationObject'], splitTestID: string | null): string | null {
    const next: PageVersionConfiguration = { ...(configuration ?? {}) };
    const custom: NonNullable<PageVersionConfiguration['Custom']> = { ...(next.Custom ?? {}) };
    if (splitTestID) {
        custom[PENDING_SPLIT_TEST_CONFIG_KEY] = splitTestID;
    } else {
        delete custom[PENDING_SPLIT_TEST_CONFIG_KEY];
    }
    if (Object.keys(custom).length > 0) {
        next.Custom = custom;
    } else {
        delete next.Custom;
    }
    return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
}
