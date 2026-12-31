/**
 * @fileoverview Event-argument classes for the MJ Pages widgets.
 *
 * Follows the `Before*` / `After*` contract from `guides/UI_LAYERING_GUIDE.md` §6: a cancelable
 * `Before*` event carries a mutable `Cancel` flag the host flips synchronously, and the matching
 * follow-up event is NOT emitted on the canceled path. Intent-only events (`RecordOpenRequested`)
 * say what the user asked for and leave the meaning to the host.
 *
 * @module @memberjunction/ng-pages
 */

import type { PageArtifactCapture } from './page-artifact-capture';

/**
 * Base for cancelable MJ Pages events. A listener sets `Cancel = true` (optionally with a
 * `CancelReason`) to halt the default behavior; the follow-up event will NOT fire.
 * Handlers must be synchronous — an `await` returns control before `Cancel` is set.
 */
export class CancellablePagesEventArgs {
    public Cancel = false;
    public CancelReason?: string;
}

/** Fired BEFORE the workspace asks its host to publish a page version. Cancel to veto. */
export class BeforePagePublishEventArgs extends CancellablePagesEventArgs {
    constructor(
        public readonly PageID: string,
        public readonly PageVersionID: string,
        public readonly VersionNumber: number,
    ) {
        super();
    }
}

/**
 * Fired when the user confirmed publishing a page version and `BeforePagePublish` was not canceled.
 * The widget does not publish by itself: the host runs the publish (in MJ Explorer, the
 * `Pages: Publish Page` action with `PageVersionID`) and then calls `Refresh()` on the workspace.
 */
export class PagePublishedEventArgs {
    constructor(
        public readonly PageID: string,
        public readonly PageVersionID: string,
        public readonly VersionNumber: number,
        /** Present only after all artifact occurrences in the reviewed draft were captured. */
        public readonly ArtifactCapture?: PageArtifactCapture,
    ) {}
}

/** Fired BEFORE the workspace saves the working spec as a draft `MJ: Page Versions` row. */
export class BeforeDraftSaveEventArgs extends CancellablePagesEventArgs {
    constructor(
        public readonly PageID: string,
        public readonly PageVersionID: string | null,
    ) {
        super();
    }
}

/** Fired AFTER a draft save attempt. NOT fired when `BeforeDraftSave` was canceled. */
export class AfterDraftSaveEventArgs {
    constructor(
        public readonly PageID: string,
        public readonly PageVersionID: string | null,
        public readonly Success: boolean,
        public readonly ErrorMessage: string | null = null,
    ) {}
}

/** Fired after the workspace created a new `MJ: Pages` row. */
export class PageCreatedEventArgs {
    constructor(
        public readonly PageID: string,
        public readonly Name: string,
        public readonly Slug: string,
    ) {}
}

/** Fired BEFORE a `MJ: Page Domains` row is saved. Cancel to veto. */
export class BeforeDomainSaveEventArgs extends CancellablePagesEventArgs {
    constructor(
        public readonly DomainID: string | null,
        public readonly Hostname: string,
        public readonly IsNew: boolean,
    ) {
        super();
    }
}

/** Fired AFTER a domain was saved successfully. NOT fired when `BeforeDomainSave` was canceled. */
export class DomainSavedEventArgs {
    constructor(
        public readonly DomainID: string,
        public readonly Hostname: string,
        public readonly IsNew: boolean,
    ) {}
}

/** The user asked to open a related record. The host decides how (tab, dialog, slide-in). */
export class RecordOpenRequestedEventArgs {
    constructor(
        public readonly EntityName: string,
        public readonly RecordID: string,
    ) {}
}

/** Password protection mutation requested from Page Settings. */
export type PagePasswordActionKind = 'set' | 'generate' | 'clear';

/**
 * Fired when the user submits a password-protection change from `<mj-page-settings-panel>`.
 * The host runs the `Pages: Set Page Password` server action (never writing `PasswordHash` directly).
 */
export class PagePasswordChangeRequestedEventArgs {
    constructor(
        public readonly PageID: string,
        public readonly Action: PagePasswordActionKind,
        public readonly Password?: string,
        public readonly PasswordHint?: string | null,
    ) {}
}

/** Result returned by the host after executing `Pages: Set Page Password`. */
export interface PagePasswordChangeOutcome {
    Success: boolean;
    PageID: string;
    Action: PagePasswordActionKind;
    Message: string;
    IsPasswordProtected?: boolean;
    PasswordHint?: string | null;
    PasswordUpdatedAt?: string | null;
    /** Transient in-memory generated password shown once when `Action === 'generate'`. */
    GeneratedPassword?: string | null;
}
