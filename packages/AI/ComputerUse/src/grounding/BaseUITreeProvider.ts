/**
 * Cross-platform semantic UI tree provider abstraction for MemberJunction
 * Computer Use grounding, self-healing, twin disambiguation, and safety vetting.
 *
 * Designed with zero OS lock-in via MemberJunction's standard `@RegisterClass` /
 * `ClassFactory` plugin architecture:
 * - `'PlaywrightDOM'` (`PlaywrightDomTreeProvider`) — browser DOM across macOS, Windows, Linux
 * - Future plugins: `'WindowsUIA'`, `'LinuxATSPI'`, `'MacOSAX'`, `'BrowserExtensionDOM'`
 *
 * Pure-TS consumers (`LogprobElementSelector`, `ReresolveTarget`, `SettleTwinByRowProximity`,
 * `VetoOnlySafetyGate`) depend only on {@link BaseUITreeProvider} and {@link UITreeSnapshot}.
 */

import { MJGlobal, RequiresSubclass } from '@memberjunction/global';
import { BoundingBox, InteractiveElement } from '../types/browser.js';

/** Normalized coordinate space scale matching MJ Computer Use's 0-1000 grid. */
export const UI_TREE_NORMALIZED_SCALE = 1000; // Matches MJ normalized 0..1000 coordinate convention (X-first)

/** Operating system / host surface supported by a {@link BaseUITreeProvider}. */
export type UITreePlatform = 'web' | 'macos' | 'windows' | 'linux' | 'cross-platform';

/** Capability advertisement exposed by each registered {@link BaseUITreeProvider}. */
export interface UITreeProviderCapabilities {
    /** Host surface this provider targets. */
    Platform: UITreePlatform;
    /** Whether the provider can extract active modal/dialog text for safety gating. */
    SupportsDialogContext: boolean;
    /** Whether the provider can walk off-viewport / full-document elements on request. */
    SupportsWholeTree: boolean;
    /** Whether every element with a bounding box also receives a 0..1000 normalized box. */
    SupportsNormalizedBounds: boolean;
}

/** Options controlling a single {@link BaseUITreeProvider.CaptureSnapshot} call. */
export interface UITreeCaptureOptions {
    /** Timeout budget in milliseconds for tree extraction. */
    TimeoutMs?: number;
    /** When true, capture offscreen/whole-document elements instead of viewport-only. */
    WholeTree?: boolean;
    /** When true, also capture visible modal/dialog context text for safety checks. */
    IncludeDialogContext?: boolean;
}

/** Semantic UI tree snapshot returned by any {@link BaseUITreeProvider}. */
export interface UITreeSnapshot {
    /** Registered provider key that produced this snapshot (e.g. `'PlaywrightDOM'`). */
    ProviderKey: string;
    /** Indexed interactive elements in tree order. */
    Elements: InteractiveElement[];
    /** Normalized 0..1000 bounding boxes keyed by `InteractiveElement.Index` (X-first). */
    NormalizedBounds: Map<number, BoundingBox>;
    /** Logical surface width in CSS/screen pixels. */
    SurfaceWidth: number;
    /** Logical surface height in CSS/screen pixels. */
    SurfaceHeight: number;
    /** Active URL or window/app identifier, when available. */
    SurfaceIdentifier?: string;
    /** Visible heading/body text of an active modal/dialog, when present. */
    ActiveDialogText?: string;
    /** ISO-8601 timestamp when the snapshot was captured. */
    CapturedAtIso: string;
}

/** Safe action context extracted from a {@link BaseUITreeProvider} for veto-only safety gating. */
export interface UISafetyContext {
    /** Accessible label of the target control, when known. */
    TargetLabel?: string;
    /** Semantic role of the target control, when known. */
    TargetRole?: string;
    /** Visible text of an active confirmation modal or surrounding risk context. */
    DialogOrNearbyText?: string;
    /** Active URL or window title where the action would execute. */
    SurfaceIdentifier?: string;
}

/**
 * Convert a pixel-space {@link BoundingBox} into MJ's normalized 0..1000
 * X-first coordinate space (`XMin, YMin, XMax, YMax`), clamped to `[0, 1000]`.
 */
export function NormalizeUITreeBoundingBox(
    box: BoundingBox,
    surfaceWidth: number,
    surfaceHeight: number
): BoundingBox {
    const safeW = surfaceWidth > 0 ? surfaceWidth : 1;
    const safeH = surfaceHeight > 0 ? surfaceHeight : 1;
    const clamp = (value: number): number => Math.max(0, Math.min(UI_TREE_NORMALIZED_SCALE, Math.round(value)));
    const normalized = new BoundingBox();
    normalized.XMin = clamp((box.XMin / safeW) * UI_TREE_NORMALIZED_SCALE);
    normalized.YMin = clamp((box.YMin / safeH) * UI_TREE_NORMALIZED_SCALE);
    normalized.XMax = clamp((box.XMax / safeW) * UI_TREE_NORMALIZED_SCALE);
    normalized.YMax = clamp((box.YMax / safeH) * UI_TREE_NORMALIZED_SCALE);
    return normalized;
}

/**
 * Abstract cross-platform base class for semantic UI tree providers.
 *
 * Register concrete implementations with:
 * ```ts
 * @RegisterClass(BaseUITreeProvider, 'MyPlatformProvider')
 * export class MyPlatformTreeProvider extends BaseUITreeProvider { ... }
 * ```
 */
@RequiresSubclass()
export abstract class BaseUITreeProvider {
    /** Unique registration key matching the `@RegisterClass(BaseUITreeProvider, key)` token. */
    public abstract get ProviderKey(): string;

    /** Capabilities supported by this provider implementation. */
    public abstract get Capabilities(): UITreeProviderCapabilities;

    /** Capture a semantic snapshot of interactive controls, normalized bounds, and dialog context. */
    public abstract CaptureSnapshot(options?: UITreeCaptureOptions): Promise<UITreeSnapshot>;

    /** Capture safe action & modal/dialog context for {@link EvaluateVetoOnlySafety}. */
    public abstract CaptureSafetyContext(target?: InteractiveElement): Promise<UISafetyContext>;

    /** Build normalized 0..1000 bounding boxes for all elements that expose pixel geometry. */
    protected BuildNormalizedBounds(
        elements: readonly InteractiveElement[],
        surfaceWidth: number,
        surfaceHeight: number
    ): Map<number, BoundingBox> {
        const map = new Map<number, BoundingBox>();
        if (surfaceWidth <= 0 || surfaceHeight <= 0) {
            return map;
        }
        for (const el of elements) {
            if (el.BoundingBox) {
                map.set(el.Index, NormalizeUITreeBoundingBox(el.BoundingBox, surfaceWidth, surfaceHeight));
            }
        }
        return map;
    }
}

/**
 * Instantiate a registered {@link BaseUITreeProvider} plugin via MJ's standard
 * `ClassFactory` without hard-coding platform concrete imports in consumers.
 */
export function CreateUITreeProvider(
    providerKey: string,
    ...constructorArgs: unknown[]
): BaseUITreeProvider | null {
    return MJGlobal.Instance.ClassFactory.CreateInstance<BaseUITreeProvider>(
        BaseUITreeProvider,
        providerKey,
        ...constructorArgs
    );
}
