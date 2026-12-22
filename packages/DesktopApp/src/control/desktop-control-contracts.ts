/**
 * @fileoverview Strongly typed contracts for Opt-In OS Desktop Control (ADR-6)
 * inside `@memberjunction/desktop-app`.
 *
 * Keeps native OS accessibility/input execution behind clean DI interfaces so
 * macOS, Windows, and Linux backends are 100% unit-testable without moving the
 * host cursor or requiring elevated TCC permissions during CI runs.
 */

import type {
    ControlAuditLogEntry,
    ControlLease,
    ControlLeaseTransitionReason,
    EnterpriseManagedPolicy,
    SupportPermissionLevel,
} from '@memberjunction/ai-control-security-core';
import type { DesktopPlatform, DisplayBounds } from '../contracts/electron-host.js';

/** Error raised when OS accessibility permission, secure desktop, or tool prerequisites fail closed. */
export class DesktopControlPermissionError extends Error {
    public readonly ErrorCode: string;

    public constructor(message: string, errorCode: string = 'accessibility_permission_denied') {
        super(message);
        this.name = 'DesktopControlPermissionError';
        this.ErrorCode = errorCode;
    }
}

/** Mouse button identifier for native desktop pointer actions. */
export type DesktopMouseButton = 'left' | 'right' | 'middle';

/** Verified target display identity passed into native screen capture (G1). */
export interface DesktopCaptureDisplayTarget {
    readonly DisplayId: string | number;
    readonly Bounds: DisplayBounds;
    readonly ScaleFactor?: number;
    readonly LayoutEpoch?: number;
}

/** Screen cursor point in logical display coordinates. */
export interface DesktopCursorPoint {
    readonly X: number;
    readonly Y: number;
}

/** Node inside a bounded OS accessibility tree snapshot (`AXUIElement` / `UIAutomation` / `AT-SPI`). */
export interface DesktopAccessibilityNode {
    readonly Role: string;
    readonly Subrole?: string;
    readonly Name?: string;
    readonly Description?: string;
    readonly Value?: string;
    readonly MinValue?: number;
    readonly MaxValue?: number;
    readonly Enabled?: boolean;
    readonly Focused?: boolean;
    readonly Selected?: boolean;
    readonly IsPasswordField?: boolean;
    readonly Bounds?: DisplayBounds;
    readonly Children?: readonly DesktopAccessibilityNode[];
}

/** Active foreground application and focused element metadata inspected before every OS action. */
export interface DesktopActiveWindowInfo {
    readonly AppName: string;
    readonly BundleId?: string;
    readonly ProcessName?: string;
    readonly ProcessId?: number;
    readonly WindowTitle: string;
    readonly IsSecureDesktop: boolean;
    readonly FocusedElementRole?: string;
    readonly FocusedElementSubrole?: string;
    readonly FocusedElementLabel?: string;
    readonly IsFocusedElementPassword?: boolean;
    readonly Bounds?: DisplayBounds;
}

/** Visual state rendered by the full-monitor click-through colored border overlay. */
export type DesktopControlOverlayState = 'off' | 'screen-shared' | 'controlling' | 'paused';

/** Execution options passed to {@link DesktopControlCommandRunner.Run}. */
export interface DesktopControlCommandOptions {
    readonly Input?: string;
    readonly TimeoutMs?: number;
    readonly Env?: Readonly<Record<string, string | undefined>>;
    /** When `true`, captures raw stdout bytes in `StdoutBytes` without UTF-8 decoding. */
    readonly BinaryStdout?: boolean;
}

/** Result returned by {@link DesktopControlCommandRunner.Run}. */
export interface DesktopControlCommandResult {
    readonly ExitCode: number;
    readonly Stdout: string;
    readonly Stderr: string;
    readonly StdoutBytes?: Uint8Array;
}

/** DI command execution abstraction (implemented via `child_process.execFile` in production). */
export interface DesktopControlCommandRunner {
    Run(
        command: string,
        args: readonly string[],
        options?: DesktopControlCommandOptions
    ): Promise<DesktopControlCommandResult>;
}

/** Request targeting a non-password OS accessibility element (such as an `AXSlider`) for direct value assignment. */
export interface DesktopElementValueRequest {
    readonly Role: string;
    readonly Name?: string;
    readonly Bounds?: DisplayBounds;
    /** Raw target numeric value clamped to `[MinValue, MaxValue]`, or normalized `0..1` fraction when `Normalized` is `true`. */
    readonly Value: number;
    readonly Normalized?: boolean;
    readonly CoordinateSpace?: DesktopCoordinateSpace;
}

/** Result returned by {@link INativeDesktopInputBackend.SetElementValue}. */
export interface DesktopElementValueResult {
    readonly Updated: boolean;
    readonly AppliedValue?: number;
    readonly MinValue?: number;
    readonly MaxValue?: number;
}

/**
 * Native OS accessibility & input backend contract implemented per platform
 * (macOS `AXUIElement`/`CGEvent`, Windows `UIAutomation`/`SendInput`, Linux `xdotool`/`ydotool` + `wmctrl`/`AT-SPI`).
 */
export interface INativeDesktopInputBackend {
    readonly Platform: DesktopPlatform;
    CheckAccessibilityPermission(): Promise<boolean>;
    RequestAccessibilityPermission(): Promise<boolean>;
    GetActiveWindowInfo(): Promise<DesktopActiveWindowInfo>;
    /** Returns visible on-screen desktop windows for full-screen capture Sensitive-App Guard checks. */
    GetVisibleWindows?(): Promise<readonly DesktopActiveWindowInfo[]>;
    /** Hit-tests the window and accessibility element at logical screen coordinates `(x, y)`. */
    GetTargetAtPoint?(x: number, y: number): Promise<DesktopActiveWindowInfo | null>;
    GetAccessibilityTree(maxDepth?: number): Promise<DesktopAccessibilityNode | null>;
    /** Moves the frontmost window onto `bounds` when outside the shared display. Returns `true` if relocated. */
    MoveActiveWindowToDisplay?(bounds: DisplayBounds, excludeProcessId?: number): Promise<boolean>;
    /** Sets a numeric value directly on a matching non-password AX element (e.g. `AXSlider`). */
    SetElementValue?(request: DesktopElementValueRequest): Promise<DesktopElementValueResult>;
    CaptureScreenSnapshot(target?: DesktopCaptureDisplayTarget): Promise<string>;
    GetCursorPosition(): Promise<DesktopCursorPoint | null>;
    MoveMouse(x: number, y: number): Promise<void>;
    Click(x: number, y: number, button?: DesktopMouseButton): Promise<void>;
    DoubleClick(x: number, y: number, button?: DesktopMouseButton): Promise<void>;
    Drag(fromX: number, fromY: number, toX: number, toY: number, button?: DesktopMouseButton): Promise<void>;
    Scroll(deltaX: number, deltaY: number, x?: number, y?: number): Promise<void>;
    TypeText(text: string): Promise<void>;
    KeyPress(key: string, modifiers?: readonly string[]): Promise<void>;
}

/** Audit sink delivering immutable redacted control audit entries to MJ server/IPC. */
export interface DesktopControlAuditSink {
    Emit(entry: ControlAuditLogEntry): Promise<boolean>;
}

/** Coordinate space for mouse actions. `'shared-display'` maps `(0, 0)` to the selected shared monitor's top-left corner. */
export type DesktopCoordinateSpace = 'global' | 'shared-display';

/** Discriminated union of OS desktop actions routed through {@link DesktopControlHostManager.ExecuteAction}. */
export type DesktopControlActionRequest =
    | { readonly Kind: 'snapshot'; readonly ApprovedByUser?: boolean }
    | { readonly Kind: 'getActiveWindowInfo'; readonly ApprovedByUser?: boolean }
    | { readonly Kind: 'getAccessibilityTree'; readonly MaxDepth?: number; readonly ApprovedByUser?: boolean }
    | {
          readonly Kind: 'moveMouse';
          readonly X: number;
          readonly Y: number;
          readonly CoordinateSpace?: DesktopCoordinateSpace;
          readonly ApprovedByUser?: boolean;
      }
    | {
          readonly Kind: 'click';
          readonly X: number;
          readonly Y: number;
          readonly Button?: DesktopMouseButton;
          readonly CoordinateSpace?: DesktopCoordinateSpace;
          readonly ApprovedByUser?: boolean;
      }
    | {
          readonly Kind: 'doubleClick';
          readonly X: number;
          readonly Y: number;
          readonly Button?: DesktopMouseButton;
          readonly CoordinateSpace?: DesktopCoordinateSpace;
          readonly ApprovedByUser?: boolean;
      }
    | {
          readonly Kind: 'drag';
          readonly FromX: number;
          readonly FromY: number;
          readonly ToX: number;
          readonly ToY: number;
          readonly Button?: DesktopMouseButton;
          readonly CoordinateSpace?: DesktopCoordinateSpace;
          readonly ApprovedByUser?: boolean;
      }
    | {
          readonly Kind: 'scroll';
          readonly DeltaX: number;
          readonly DeltaY: number;
          readonly X?: number;
          readonly Y?: number;
          readonly CoordinateSpace?: DesktopCoordinateSpace;
          readonly ApprovedByUser?: boolean;
      }
    | { readonly Kind: 'typeText'; readonly Text: string; readonly ApprovedByUser?: boolean }
    | {
          readonly Kind: 'keyPress';
          readonly Key: string;
          readonly Modifiers?: readonly string[];
          readonly ApprovedByUser?: boolean;
      }
    | {
          readonly Kind: 'moveActiveWindowToDisplay';
          readonly ApprovedByUser?: boolean;
      }
    | {
          readonly Kind: 'setElementValue';
          readonly Role: string;
          readonly Name?: string;
          readonly Bounds?: DisplayBounds;
          readonly Value: number;
          readonly Normalized?: boolean;
          readonly CoordinateSpace?: DesktopCoordinateSpace;
          readonly ApprovedByUser?: boolean;
      };

/** Standardized outcome envelope returned by {@link DesktopControlHostManager.ExecuteAction}. */
export interface DesktopControlActionResult {
    readonly Allowed: boolean;
    readonly Executed: boolean;
    readonly ErrorCode?: string;
    readonly Reason?: string;
    readonly AuditId: string;
    readonly ScreenshotBase64?: string;
    readonly ActiveWindow?: DesktopActiveWindowInfo;
    readonly AccessibilityTree?: DesktopAccessibilityNode | null;
    readonly SharedDisplayBounds?: DisplayBounds | null;
    readonly WindowMoved?: boolean;
    readonly ValueUpdated?: boolean;
    readonly AppliedValue?: number;
}

/** Serializable snapshot of current desktop control state pushed to renderer, border overlay, and HUD. */
export interface DesktopControlStateSnapshot {
    readonly Platform: DesktopPlatform;
    readonly OverlayState: DesktopControlOverlayState;
    readonly AccessibilityGranted: boolean;
    readonly KillSwitchAccelerator: string;
    readonly ScreenShareActive: boolean;
    readonly SharedDisplayBounds?: DisplayBounds | null;
    readonly MdmDesktopControlPermitted: boolean;
    readonly MdmPermissionCeiling: SupportPermissionLevel | null;
    readonly MdmMaxLeaseDurationMs: number | null;
    readonly PendingLease: ControlLease | null;
    readonly ActiveLease: ControlLease | null;
    readonly RemainingMs: number;
    readonly LastTransitionReason?: ControlLeaseTransitionReason;
    readonly PendingAuditCount: number;
    readonly ManagedPolicySummary?: {
        readonly TenantOrganizationID: string | null;
        readonly AllowDesktopControl: boolean;
    };
}

/** Options for updating MDM policy on the desktop control host. */
export interface DesktopControlPolicyUpdate {
    readonly ManagedPolicy: EnterpriseManagedPolicy | null;
}
