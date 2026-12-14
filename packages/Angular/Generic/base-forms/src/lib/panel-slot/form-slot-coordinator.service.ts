import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { FormPanelSlot } from './base-form-panel';

/**
 * Document-order chain used by the slot host to figure out where to render a
 * panel whose preferred slot is missing in the current form. Walks forward:
 * a panel registered for `after-fields` looks for the next existing slot down
 * the chain (`after-related`, then `after-everything`) until it finds one.
 *
 * The chain is intentionally short — these are the only positions any panel
 * should ever need. New positions can be added by inserting into this array
 * at the right document-order position.
 */
export const FORM_SLOT_CHAIN: FormPanelSlot[] = [
    'header',
    'top-area',
    'before-fields',
    'after-fields',
    'after-related',
    'after-everything',
];

/**
 * Per-form coordinator that tracks which slot positions are physically present
 * in the current form's DOM. Provided at the `<mj-record-form-container>` level
 * (one instance per form) so descendant slot hosts can register themselves and
 * compute the fallback chain.
 *
 * The container template guarantees an `after-everything` slot host at the very
 * bottom of the form body — so panels whose preferred slot is missing always
 * have a final landing spot. Pre-CodeGen-regen forms still display every
 * panel; post-regen forms display them at the better position.
 */
@Injectable()
export class FormSlotCoordinator {
    private readonly presentSlots = new Set<FormPanelSlot>();
    private readonly changes$ = new Subject<void>();
    private readonly panelsChanged$ = new Subject<void>();
    /** Tracks synchronous re-entry depth into safeEmit so an emit storm
     *  caused by a future refactor surfaces loudly instead of freezing. */
    private emitDepth = 0;

    /** Slot host calls this on init. Idempotent — safe if invoked twice. */
    public RegisterSlot(slot: FormPanelSlot): void {
        if (!this.presentSlots.has(slot)) {
            this.presentSlots.add(slot);
            this.safeEmit('registerSlot');
        }
    }

    /** @deprecated Use {@link RegisterSlot}. */
    public registerSlot(slot: FormPanelSlot): void {
        return this.RegisterSlot(slot);
    }

    /** Slot host calls this on destroy. */
    public DeregisterSlot(slot: FormPanelSlot): void {
        if (this.presentSlots.has(slot)) {
            this.presentSlots.delete(slot);
            this.safeEmit('deregisterSlot');
        }
    }

    /** @deprecated Use {@link DeregisterSlot}. */
    public deregisterSlot(slot: FormPanelSlot): void {
        return this.DeregisterSlot(slot);
    }

    public HasSlot(slot: FormPanelSlot): boolean {
        return this.presentSlots.has(slot);
    }

    /** @deprecated Use {@link HasSlot}. */
    public hasSlot(slot: FormPanelSlot): boolean {
        return this.HasSlot(slot);
    }

    /** Slots physically present in this form, in document order. */
    public get PresentSlots(): FormPanelSlot[] {
        return FORM_SLOT_CHAIN.filter((slot) => this.presentSlots.has(slot));
    }

    /**
     * Resolve a preferred slot to the slot that should ACTUALLY render the
     * panel. Returns the preferred slot if it's present; otherwise walks
     * forward in the chain to find the next existing slot.
     *
     * Returns null only in the (impossible) case where no slot at all is
     * present — the container guarantees `after-everything` exists, so this
     * should never happen in practice.
     */
    public ResolveSlot(preferred: FormPanelSlot): FormPanelSlot | null {
        const startIdx = FORM_SLOT_CHAIN.indexOf(preferred);
        if (startIdx === -1) return null;
        for (let i = startIdx; i < FORM_SLOT_CHAIN.length; i++) {
            const candidate = FORM_SLOT_CHAIN[i];
            if (this.presentSlots.has(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    /** @deprecated Use {@link ResolveSlot}. */
    public resolveSlot(preferred: FormPanelSlot): FormPanelSlot | null {
        return this.ResolveSlot(preferred);
    }

    /** RxJS stream that fires whenever a slot registers or deregisters. */
    public get Changes() {
        return this.changes$.asObservable();
    }

    /** @deprecated Use {@link Changes}. */
    public get changes() {
        return this.Changes;
    }

    /**
     * Fires when the set of panels this form shows changed without any slot coming or going,
     * for example when the user hides or shows a panel. The slot hosts resolve their panels
     * again when it fires.
     */
    public get PanelsChanged() {
        return this.panelsChanged$.asObservable();
    }

    /** Tells every slot host on this form to resolve its panels again. */
    public NotifyPanelsChanged(): void {
        this.panelsChanged$.next();
    }

    /**
     * Emit with re-entrancy detection. If we're already in the middle of an
     * emit (i.e., a subscriber triggered another emit), log loudly so the loop
     * is visible in the console instead of silently freezing the browser.
     */
    private safeEmit(cause: string): void {
        if (this.emitDepth > 10) {
            console.error(`[FormSlotCoordinator] LOOP DETECTED — emit depth ${this.emitDepth} from ${cause}. Bailing out to prevent freeze.`);
            return;
        }
        this.emitDepth++;
        try {
            this.changes$.next();
        } finally {
            this.emitDepth--;
        }
    }
}
