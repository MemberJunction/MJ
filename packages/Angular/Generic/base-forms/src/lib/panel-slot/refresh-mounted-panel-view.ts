import { ChangeDetectorRef, type ComponentRef } from '@angular/core';

/**
 * Resolves a dynamically mounted component's own `ChangeDetectorRef` rather than
 * `ComponentRef.changeDetectorRef`, which points at the synthetic host wrapper view.
 * Falls back to `ref.changeDetectorRef` for minimal test doubles whose `injector` is
 * omitted or returns `null`.
 */
export function ResolveMountedComponentCdr<T>(ref: ComponentRef<T>): ChangeDetectorRef | undefined {
    return ref.injector?.get(ChangeDetectorRef, null) ?? ref.changeDetectorRef;
}

/**
 * Marks a dynamically mounted component's own view dirty (safe for `ChangeDetectionStrategy.OnPush`)
 * without triggering synchronous change detection.
 */
export function MarkMountedComponentForCheck<T>(ref: ComponentRef<T>): void {
    if (ref.hostView?.destroyed) {
        return;
    }
    ResolveMountedComponentCdr(ref)?.markForCheck();
}

/**
 * Redraws a dynamically mounted form panel, including `ChangeDetectionStrategy.OnPush` panels.
 *
 * `ComponentRef.changeDetectorRef` points at the component's host wrapper view, not the
 * component's own view. When a live update, manual refresh, or time-travel version preview
 * mutates `Record` in place (same object reference), calling `detectChanges()` or `markForCheck()`
 * on `ref.changeDetectorRef` alone skips an `OnPush` component's template. Resolving
 * `ChangeDetectorRef` from `ref.injector` obtains the component's own view ref so `markForCheck()`
 * marks the component view dirty before `ref.changeDetectorRef.detectChanges()` refreshes both
 * host bindings and the component template.
 */
export function RefreshMountedPanelView<T>(ref: ComponentRef<T>): void {
    if (ref.hostView?.destroyed) {
        return;
    }
    MarkMountedComponentForCheck(ref);
    ref.changeDetectorRef?.detectChanges();
}
