/** Host-independent logical dimensions, shared with the L0 geometry result. */
export interface SlideLogicalPage {
    readonly Width: number;
    readonly Height: number;
}

export interface SlideViewportScaleEvent extends SlideLogicalPage {
    readonly Scale: number;
}

/** Scale the fixed canvas to fit the available slot, including oversized presentation windows. */
export function ObserveStage(
    slot: HTMLElement, clip: HTMLElement, canvas: HTMLElement, page: SlideLogicalPage,
    onScale?: (event: SlideViewportScaleEvent) => void
): () => void {
    const win = slot.ownerDocument.defaultView;
    if (!win) throw new Error('A mounted document is required');
    Object.assign(canvas.style, {
        position: 'absolute', top: '0', left: '0', transformOrigin: 'top left',
        width: `${page.Width}px`, height: `${page.Height}px`
    });
    Object.assign(clip.style, { position: 'relative', overflow: 'hidden', visibility: 'hidden' });
    let frame: number | undefined;
    const observer = new win.ResizeObserver(([entry]) => {
        if (!entry) return;
        if (frame !== undefined) win.cancelAnimationFrame(frame);
        frame = win.requestAnimationFrame(() => {
            frame = undefined;
            const scale = Math.min(entry.contentRect.width / page.Width, entry.contentRect.height / page.Height);
            if (!(scale > 0 && Number.isFinite(scale))) {
                clip.style.visibility = 'hidden';
                return;
            }
            const width = page.Width * scale;
            const height = page.Height * scale;
            clip.style.width = `${width}px`;
            clip.style.height = `${height}px`;
            canvas.style.transform = `scale(${scale})`;
            clip.style.visibility = 'visible';
            onScale?.({ Width: width, Height: height, Scale: scale });
        });
    });
    observer.observe(slot);
    return () => {
        observer.disconnect();
        if (frame !== undefined) win.cancelAnimationFrame(frame);
    };
}

/** Resolve pointer positions against the actual projected page, including ancestor transforms. */
export function ToLogicalCoordinates(
    event: Pick<MouseEvent, 'clientX' | 'clientY'>, canvas: HTMLElement, page: SlideLogicalPage
): { X: number; Y: number; U: number; V: number } | null {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const u = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    return { X: u * page.Width, Y: v * page.Height, U: u, V: v };
}
