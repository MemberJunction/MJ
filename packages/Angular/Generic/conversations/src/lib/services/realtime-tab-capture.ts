import { type DisplayCaptureOptions, type DisplayCaptureResult, RequestDisplayCapture } from '@memberjunction/ai-realtime-client/media';

/** Capture Handle is an optional browser API. Display surface or tab title alone cannot identify this tab. */
interface CaptureDevices extends MediaDevices {
    setCaptureHandleConfig?: (config: { handle: string; permittedOrigins: string[]; exposeOrigin: boolean }) => void;
}
interface CaptureTrack extends MediaStreamTrack {
    getCaptureHandle?: () => { handle: string; origin?: string } | null;
}

/** The host explicitly marks the controllable app content. Sign-in and the floating call UI are outside it. */
export function TabControlRoot(): HTMLElement | null {
    if (typeof document === 'undefined' || window.top !== window) return null;
    const roots = document.querySelectorAll<HTMLElement>('[data-mj-tab-control-root]');
    return roots.length === 1 ? roots[0] : null;
}

let currentHandle: string | null = null;

/** Read the browser's live selection on every action, including when the browser changes it mid-share. */
export function IsCurrentTabTrack(track: CaptureTrack): boolean {
    if (!currentHandle || track.readyState !== 'live' || !track.enabled || track.muted) return false;
    try {
        const identity = track.getCaptureHandle?.();
        return identity?.handle === currentHandle && identity.origin === window.location.origin;
    } catch {
        return false;
    }
}

/** Choose a fresh, same-origin-only identity before opening the picker, still inside the user's gesture. */
export async function RequestBrowserShare(options?: DisplayCaptureOptions): Promise<DisplayCaptureResult> {
    if (options?.Panel || (options?.PreferredSurface && options.PreferredSurface !== 'tab') || !TabControlRoot()) {
        return RequestDisplayCapture(options);
    }
    const devices: CaptureDevices | undefined = navigator.mediaDevices;
    if (!devices?.setCaptureHandleConfig) return RequestDisplayCapture(options);
    let handle: string;
    try {
        handle = crypto.randomUUID();
        devices.setCaptureHandleConfig({ handle, permittedOrigins: [window.location.origin], exposeOrigin: true });
        currentHandle = handle;
    } catch {
        return RequestDisplayCapture(options);
    }
    const clear = () => {
        if (currentHandle !== handle) return;
        currentHandle = null;
        try {
            devices.setCaptureHandleConfig?.({ handle: '', permittedOrigins: [], exposeOrigin: false });
        } catch {
            // The document may have become inactive. The previous handle is already invalid locally.
        }
    };
    try {
        const result = await RequestDisplayCapture({ ...options, PreferCurrentTab: true });
        if (result.Status === 'started') result.Capture.OnEnded(clear);
        else clear();
        return result;
    } catch (error) {
        clear();
        throw error;
    }
}
