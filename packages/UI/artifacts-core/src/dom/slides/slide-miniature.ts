/**
 * Observe lightweight thumbnail slots. The caller observes each slot, mounts or unmounts
 * the corresponding scene on changes and disconnects when the filmstrip is destroyed.
 */
export function CreateThumbnailVisibilityObserver(
    container: HTMLElement,
    onVisibilityChange: (slot: Element, visible: boolean) => void,
    options: { OverscanPx?: number } = {}
): IntersectionObserver {
    const win = container.ownerDocument.defaultView;
    if (!win) throw new Error('A mounted document is required');
    // About two 16:9 filmstrip rows, in every direction to cover both rail orientations.
    const overscan = Math.max(0, options.OverscanPx ?? 320);
    return new win.IntersectionObserver(entries => {
        for (const entry of entries) onVisibilityChange(entry.target, entry.isIntersecting);
    }, { root: container, rootMargin: `${overscan}px` });
}
