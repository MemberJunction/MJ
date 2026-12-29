export interface RecordPreviewAnchorRect {
    top: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    bottom: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    left: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    right: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    width: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    height: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
}

export interface RecordPreviewPositionResult {
    OpenAbove: boolean;
    Style: Record<string, string>;
}

// Keep preview cards above floating windows and below confirmation dialogs and the omnibar.
const DEFAULT_POPOVER_Z_INDEX = '10050';

/** Prefer below. If neither side fits, scroll within the larger available space. */
export function ComputePopoverPosition(
    rect: RecordPreviewAnchorRect, viewportWidth: number, viewportHeight: number, measuredHeight = 200, preferredWidth = 328
): RecordPreviewPositionResult {
    const margin = Math.min(12, viewportWidth / 4, viewportHeight / 4);
    const gap = 8;
    const width = Math.min(preferredWidth, viewportWidth - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, viewportWidth - width - margin));
    const below = viewportHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const openAbove = below < measuredHeight && above > below;
    // Tall or offscreen anchors can consume both sides. Overlap just enough to keep the card usable.
    const available = Math.max(above, below) < Math.min(measuredHeight, 80)
        ? viewportHeight - margin * 2 : openAbove ? above : below;
    const maxHeight = Math.min(available, viewportHeight - margin * 2);
    const offset = `${viewportHeight - margin - maxHeight}px`;
    return {
        OpenAbove: openAbove,
        Style: {
            position: 'fixed', left: `${left}px`, width: `${width}px`,
            top: openAbove ? 'auto' : offset, bottom: openAbove ? offset : 'auto',
            'max-height': `${maxHeight}px`, 'overflow-y': 'auto', 'z-index': DEFAULT_POPOVER_Z_INDEX
        }
    };
}
