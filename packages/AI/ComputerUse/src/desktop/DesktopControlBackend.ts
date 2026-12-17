/**
 * @fileoverview Optional OS Desktop Control backend contract for `@memberjunction/computer-use`.
 *
 * Allows `ComputerUseEngine` to drive an opt-in, lease-gated OS desktop control host
 * (such as `@memberjunction/desktop-app`'s `DesktopControlHostManager`) via
 * {@link DesktopControlBrowserAdapter} without coupling `@memberjunction/computer-use`
 * to Electron or native OS modules.
 */

/** Outcome returned by an {@link IDesktopControlBackend} input action. */
export interface DesktopControlBackendActionOutcome {
    readonly Allowed: boolean;
    readonly Executed: boolean;
    readonly ErrorCode?: string;
    readonly Reason?: string;
}

/** Optional OS accessibility tree node returned by an {@link IDesktopControlBackend}. */
export interface DesktopControlAccessibilityTreeNode {
    readonly Role: string;
    readonly Subrole?: string;
    readonly Name?: string;
    readonly Value?: string;
    readonly IsPasswordField?: boolean;
    readonly Children?: readonly DesktopControlAccessibilityTreeNode[];
}

/**
 * Clean DI backend interface bridged into {@link DesktopControlBrowserAdapter}.
 * Implementations MUST enforce active user-approved leases, permission ladders,
 * and Sensitive-App Guard checks before performing OS input.
 */
export interface IDesktopControlBackend {
    IsControlActive(): boolean;
    GetViewportDimensions(): { readonly Width: number; readonly Height: number };
    CaptureScreenshot(): Promise<string>;
    GetActiveWindowTitle(): Promise<string>;
    GetAccessibilityTree(maxDepth?: number): Promise<DesktopControlAccessibilityTreeNode | null>;
    MoveMouse(x: number, y: number): Promise<DesktopControlBackendActionOutcome>;
    Click(x: number, y: number, button?: 'left' | 'right' | 'middle'): Promise<DesktopControlBackendActionOutcome>;
    DoubleClick(x: number, y: number, button?: 'left' | 'right' | 'middle'): Promise<DesktopControlBackendActionOutcome>;
    Drag(
        fromX: number,
        fromY: number,
        toX: number,
        toY: number,
        button?: 'left' | 'right' | 'middle'
    ): Promise<DesktopControlBackendActionOutcome>;
    Scroll(
        deltaX: number,
        deltaY: number,
        x?: number,
        y?: number
    ): Promise<DesktopControlBackendActionOutcome>;
    TypeText(text: string): Promise<DesktopControlBackendActionOutcome>;
    KeyPress(key: string, modifiers?: readonly string[]): Promise<DesktopControlBackendActionOutcome>;
}
