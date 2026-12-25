/**
 * Canonical cancelable Before/After event arguments for `@memberjunction/artifacts-core`
 * (aligned with `guides/UI_LAYERING_GUIDE.md §6`).
 */

import type { ArtifactEmbedSlotRequest } from './embed/embed-slot-contract.js';

/** Base cancelable event args: set `Cancel = true` synchronously to veto an action. */
export class CancellableArtifactEventArgs {
    public Cancel = false;
    public CancelReason?: string;
}

/** Fired BEFORE navigating to a heading in an MJ Doc. */
export class BeforeHeadingNavigateEventArgs extends CancellableArtifactEventArgs {
    constructor(
        public readonly HeadingSlug: string,
        public readonly HeadingText: string,
        public readonly Level: number,
    ) {
        super();
    }
}

/** Fired AFTER navigating to a heading in an MJ Doc. */
export class AfterHeadingNavigateEventArgs {
    constructor(
        public readonly HeadingSlug: string,
        public readonly HeadingText: string,
        public readonly Level: number,
    ) {}
}

/** Fired BEFORE advancing/jumping to another slide in MJ Slides. */
export class BeforeSlideChangeEventArgs extends CancellableArtifactEventArgs {
    constructor(
        public readonly PreviousIndex: number,
        public readonly NextIndex: number,
        public readonly NextSlideID: string,
    ) {
        super();
    }
}

/** Fired AFTER the active slide changed in MJ Slides. */
export class AfterSlideChangeEventArgs {
    constructor(
        public readonly ActiveIndex: number,
        public readonly SlideID: string,
        public readonly TotalSlides: number,
    ) {}
}

/** Fired BEFORE switching the active worksheet tab in MJ Sheets. */
export class BeforeSheetSelectEventArgs extends CancellableArtifactEventArgs {
    constructor(
        public readonly PreviousSheetID: string,
        public readonly NextSheetID: string,
        public readonly NextSheetName: string,
    ) {
        super();
    }
}

/** Fired AFTER switching the active worksheet tab in MJ Sheets. */
export class AfterSheetSelectEventArgs {
    constructor(
        public readonly ActiveSheetID: string,
        public readonly SheetName: string,
    ) {}
}

/** Fired BEFORE committing an inline cell edit in MJ Sheets. */
export class BeforeCellEditEventArgs extends CancellableArtifactEventArgs {
    constructor(
        public readonly SheetID: string,
        public readonly Address: string,
        public readonly PreviousInput: string,
        public readonly NextInput: string,
    ) {
        super();
    }
}

/** Fired AFTER an inline cell edit committed and formulas recalculated in MJ Sheets. */
export class AfterCellEditEventArgs {
    constructor(
        public readonly SheetID: string,
        public readonly Address: string,
        public readonly Input: string,
        public readonly ComputedDisplay: string,
    ) {}
}

/** Intent event fired when a user asks to open an embedded MJ View/Query/Artifact in full view. */
export class ArtifactEmbedOpenRequestedEventArgs {
    constructor(public readonly Request: ArtifactEmbedSlotRequest) {}
}
