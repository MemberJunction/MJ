import {
    Component,
    ComponentRef,
    ElementRef,
    HostBinding,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    Optional,
    SimpleChanges,
    ViewChild,
    ViewContainerRef,
    inject,
} from '@angular/core';
import { Subject, filter, skip, take, takeUntil, type Observable, type Subscription } from 'rxjs';
import { BaseEntity, LogError } from '@memberjunction/core';
import { InteractiveFormsEngine } from '@memberjunction/core-entities';
import { BaseFormComponent } from '../base-form-component';
import { FormContext } from '../types/form-types';
import { BaseFormPanel, FormPanelSlot } from './base-form-panel';
import { FormSlotCoordinator } from './form-slot-coordinator.service';
import {
    RegistrationsForRecordState,
    ContributionDrawsInSection,
    FormContributionEntityMatches,
    ResolveFormContributionWinners,
    type FormContributionRegistration,
} from './form-contribution';
import { CollectFormContributionRegistrations } from './collect-form-contribution-registrations';
import { MountFormContribution } from './mount-form-contribution';
import { RefreshMountedPanelView } from './refresh-mounted-panel-view';
import { PanelHideKey } from './panel-hides';
import { FORM_PLACEMENT_PREVIEW } from './placement-preview';
import { FormRecordRefreshCoordinator } from '../form-record-refresh.coordinator';

/**
 * `<mj-form-panel-slot>` — dynamic slot host that discovers and mounts every
 * registered `BaseFormPanel` whose metadata matches the slot's `Entity` +
 * `Slot` inputs. Generated entity-form HTML emits one of these at each
 * well-known slot position so consumers can extend the form WITHOUT replacing
 * it via the custom-form override pattern.
 *
 * **Discovery**: uses `ClassFactory.GetAllRegistrationsByMetadata(BaseFormPanel, ...)`
 * to find every panel registered with metadata `{ entity, slot }` matching this
 * slot. Registrations without a metadata bag (or without these required keys)
 * are silently ignored so legacy registrations don't accidentally bind.
 *
 * **Ordering**: registrations are sorted by `metadata.sortKey` descending —
 * higher number renders first within the slot. Use ranges (100/50/10) so future
 * panels can wedge in without renumbering. Ties fall back to the
 * `ClassRegistration.Priority` field (also descending), and finally to
 * registration order.
 *
 * **Fallback chain** (see `FormSlotCoordinator`): each slot host registers
 * with the per-form coordinator and additionally renders panels whose
 * REGISTERED slot is missing in the current form, when this host happens to
 * be the next-existing slot down the chain. The container template guarantees
 * an `after-everything` slot host, so fallback always terminates somewhere.
 * Downstream consumers running an older form template (no CodeGen rerun
 * yet) get every panel rendered at the bottom; consumers on the new template
 * get them in the preferred position.
 *
 * **Re-mount**: any input change OR a coordinator change (another slot
 * registers/deregisters, or the form's panel set changed) triggers a re-render
 * so fallback assignments and hidden panels stay correct.
 */
@Component({
    standalone: false,
    selector: 'mj-form-panel-slot',
    template: `<ng-container #anchor></ng-container>`,
    // `display: contents` makes the host element disappear from the layout
    // tree so the mounted panels (children) participate directly in the
    // parent's flex/grid layout. Without this, the parent's gap/spacing
    // rules treat all mounted panels as a SINGLE child (the slot host),
    // collapsing the spacing between them.
    styles: [`:host { display: contents; }`],
})
export class FormPanelSlotComponent implements OnInit, OnChanges, OnDestroy {
    /** The entity name (e.g., `"MJ: Content Sources"`) being edited. */
    @Input() Entity!: string;
    /** Which slot position this host represents. */
    @Input() Slot!: FormPanelSlot;
    /** The record being edited — threaded through to every mounted panel. */
    @Input() Record!: BaseEntity;
    /** The host form component — used by panels for EditMode + dirty notifications. */
    @Input() FormComponent!: BaseFormComponent;
    /** Optional form context — same shape collapsible-panel chrome expects. */
    @Input() FormContext?: FormContext;

    /** The position, on the element, so a form's slot set can be read without its injector. */
    @HostBinding('attr.data-form-slot')
    get HostSlot(): string {
        return this.Slot ?? '';
    }

    @ViewChild('anchor', { read: ViewContainerRef, static: true })
    private anchor!: ViewContainerRef;

    private mounted: ComponentRef<BaseFormPanel>[] = [];
    private readonly destroy$ = new Subject<void>();
    private registeredSlot: FormPanelSlot | null = null;
    private readonly recordRefresh = inject(FormRecordRefreshCoordinator, { optional: true });
    /** The placement dialog's unsaved panel, when this slot is on the dialog's preview form. */
    private readonly preview = inject(FORM_PLACEMENT_PREVIEW, { optional: true });
    private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
    /** Tracks synchronous re-entry depth into remount() so a future refactor
     *  that reintroduces a remount loop surfaces loudly instead of freezing. */
    private remountDepth = 0;
    private readonly warnedLooseEntities = new Set<string>();
    private awaitingContributions = false;

    /**
     * Process-wide, not per-instance. The readiness wait is a one-time courtesy so the first
     * paint shows both sources together; once it has resolved — ready OR timed out — no slot
     * host anywhere should pay it again. Per-instance state made a failing engine cost every
     * slot on every form 1.5s apiece, which is far worse than the pop-in it was avoiding.
     */
    private static contributionGateResolved = false;

    /** Bounded: a slow or unreachable engine must not leave the form blank. */
    private static readonly READINESS_TIMEOUT_MS = 1500;

    constructor(@Optional() private readonly coordinator?: FormSlotCoordinator) {}

    ngOnInit(): void {
        if (this.Slot && this.coordinator) {
            this.coordinator.registerSlot(this.Slot);
            this.registeredSlot = this.Slot;
            // Re-mount whenever the coordinator's known-slot set changes —
            // a panel that was previously orphaned to us might now have a
            // better slot available (or vice versa).
            this.coordinator.changes
                .pipe(takeUntil(this.destroy$))
                .subscribe(() => this.remount());
        }
        // A hide or show changes which panels win without any slot coming or going.
        this.coordinator?.PanelsChanged
            .pipe(takeUntil(this.destroy$))
            .subscribe(() => this.remount());
        this.recordRefresh?.Refreshed$.pipe(takeUntil(this.destroy$)).subscribe((record) => {
            this.notifyMountedPanels(record);
        });
        this.recordRefresh?.VersionPreviewChanged$.pipe(takeUntil(this.destroy$)).subscribe(() => {
            this.refreshMountedPanels();
        });
        // Rows can arrive after the first paint (cold engine, a contribution saved in another
        // tab). Without this the slot would keep showing whatever it mounted first. The engine's
        // subject replays the current rows on subscribe, which ngOnChanges has already mounted.
        try {
            InteractiveFormsEngine.Instance.Contributions$
                .pipe(skip(1), takeUntil(this.destroy$))
                .subscribe(() => this.remount());
        } catch {
            // No engine here — compiled registrations are the only source.
        }
        this.preview?.Changed$.pipe(takeUntil(this.destroy$)).subscribe(() => this.remount());
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (!this.Entity || !this.Slot || !this.Record || !this.FormComponent) {
            // Inputs still being wired — wait for the next pass.
            return;
        }

        // Only remount when something that affects WHICH panels to mount has
        // changed. FormContext only flows through to mounted panels — pushing
        // it to the existing panels avoids an unmount/remount cycle.
        //
        // Critical for performance: the host form often reconstructs
        // formContext on every CD pass. Treating that as a structural change
        // would loop (remount → detectChanges → another CD → new FormContext
        // → remount again).
        const meaningfulKeys = ['Entity', 'Slot', 'Record', 'FormComponent'];
        const meaningfulChange = meaningfulKeys.some(k => changes[k]?.currentValue !== changes[k]?.previousValue);
        if (!meaningfulChange && changes['FormContext'] && this.mounted.length > 0) {
            for (const ref of this.mounted) {
                ref.instance.FormContext = this.FormContext;
            }
            return;
        }
        if (!meaningfulChange && this.mounted.length > 0) {
            return;
        }
        this.remount();
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        if (this.coordinator && this.registeredSlot) {
            this.coordinator.deregisterSlot(this.registeredSlot);
            this.registeredSlot = null;
        }
        this.unmountAll();
    }

    private notifyMountedPanels(record: BaseEntity): void {
        for (const ref of [...this.mounted]) {
            if (ref.hostView?.destroyed) continue;
            try {
                ref.instance.OnRecordRefreshed(record);
                RefreshMountedPanelView(ref);
            } catch (e) {
                LogError(`[mj-form-panel-slot] Failed to refresh panel for ${this.Entity}:${this.Slot}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    private refreshMountedPanels(): void {
        for (const ref of [...this.mounted]) {
            try {
                RefreshMountedPanelView(ref);
            } catch (e) {
                LogError(`[mj-form-panel-slot] Failed to redraw panel for ${this.Entity}:${this.Slot}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    private remount(): void {
        // A form that renders its own body bars every panel. Checked before the readiness
        // gate so a barred slot never waits on the engine.
        if (this.FormComponent?.OwnsEntireFormBody) {
            this.unmountAll();
            return;
        }
        // Compiled panels and rows mount together or not at all. Mounting compiled panels
        // first and adding rows a tick later is visible — and for a `bare` hero that replaces
        // a baked section, the user watches that section render and then vanish.
        if (!this.contributionsReady()) {
            void this.awaitContributionsThenRemount();
            return;
        }
        this.remountDepth++;
        if (this.remountDepth > 5) {
            console.error(`[mj-form-panel-slot] LOOP DETECTED — remount depth ${this.remountDepth} on slot=${this.Slot}. Bailing.`);
            this.remountDepth--;
            return;
        }
        this.unmountAll();

        const all = this.winnersForThisSlot();
        if (all.length === 0) {
            this.remountDepth--;
            return;
        }

        // Sort: higher sortKey first, then higher Priority, then registration order.
        all.sort((a, b) => {
            const aSort = a.Metadata?.sortKey ?? 0;
            const bSort = b.Metadata?.sortKey ?? 0;
            if (aSort !== bSort) return bSort - aSort;
            return b.Priority - a.Priority;
        });

        for (const reg of all) {
            try {
                const ref = MountFormContribution(this.anchor, reg);
                if (!ref) continue;
                ref.instance.Record = this.Record;
                ref.instance.FormComponent = this.FormComponent;
                ref.instance.RegistrationMetadata = reg.Metadata;
                ref.instance.SlotElement = this.element.nativeElement;
                if (this.FormContext) ref.instance.FormContext = this.FormContext;
                // Left-nav leftover height targets mj-collapsible-panel as a
                // flex child of .mj-forms-all-panels. The slot is already
                // display:contents; the mounted host must be too.
                const host = ref.location.nativeElement as HTMLElement | null;
                if (host) {
                    host.style.display = 'contents';
                    // Lets the drawer tell a panel that drew something from one that self-hid,
                    // by reading the DOM the way the form probe does.
                    const hideKey = PanelHideKey(reg);
                    if (hideKey) host.setAttribute('data-panel-key', hideKey);
                }
                this.FormComponent?.RegisterFormPanel?.(ref.instance);
                // No detectChanges() — Angular's normal CD pass picks the new
                // component up. Calling detectChanges() synchronously inside
                // an ongoing CD cycle (which is when ngOnChanges → remount
                // fires) can re-enter and cause an infinite loop if anything
                // upstream is reconstructing inputs on each CD pass.
                this.mounted.push(ref);
            } catch (e) {
                LogError(`[mj-form-panel-slot] Failed to mount panel for ${this.Entity}:${this.Slot}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        this.remountDepth--;
    }

    /**
     * The form's winning registrations that this slot mounts.
     *
     * The collapse runs once over every registration on the form (see
     * `ResolveFormContributionWinners`), then this slot keeps the winners it hosts: those
     * registered for this slot, and those whose slot is missing from the form when the
     * coordinator resolves them to this one. A winner drawn inside a section is mounted by that
     * section, not by a slot. A wildcard (`entity: '*'`) panel mounts on every form and is
     * expected to hide itself where it does not apply.
     */
    private winnersForThisSlot(): FormContributionRegistration[] {
        const entity = this.Record?.EntityInfo ?? null;
        const provider = this.FormComponent?.ProviderToUse ?? null;
        const all = CollectFormContributionRegistrations(entity, provider, { Preview: this.preview });
        this.warnOnLooseRegistrations(all);
        // A contribution whose `visibleWhen` does not match the record's state is not mounted.
        const applicable = RegistrationsForRecordState(all, this.Record?.IsSaved);
        return ResolveFormContributionWinners(this.Entity, applicable).Winners.filter((reg) => {
            if (ContributionDrawsInSection(reg.Metadata)) return false;
            const slot = reg.Metadata.slot;
            if (slot === this.Slot) return true;
            // Without a coordinator (no parent container) a panel binds to its literal slot only.
            return !!slot && !!this.coordinator && this.coordinator.resolveSlot(slot) === this.Slot;
        });
    }

    /**
     * Diagnostic for the old prefix-insensitive match. A loosely named registration no
     * longer mounts here — and never hid its baked grid on the container side, which has
     * always matched strictly.
     *
     * This runs on every resolve, not only when nothing matched strictly. Keying it on
     * "nothing matched" would miss the likeliest case: a form where some panels are named
     * correctly and one is not, where the broken one would vanish with no warning at all.
     */
    private warnOnLooseRegistrations(all: readonly FormContributionRegistration[]): void {
        if (this.warnedLooseEntities.has(this.Entity)) return;
        const strip = (v: string) => v.replace(/^mj[:_\s]+/i, '').replace(/[\s_]+/g, '').toLowerCase();
        const loose = all.filter((reg) => {
            const name = reg.Metadata?.entity;
            return !!name && !FormContributionEntityMatches(name, this.Entity) && strip(name) === strip(this.Entity);
        });
        if (loose.length === 0) return;
        this.warnedLooseEntities.add(this.Entity);
        const names = [...new Set(loose.map((reg) => reg.Metadata.entity))].join(', ');
        console.warn(
            `[mj-form-panel-slot] ${loose.length} BaseFormPanel registration(s) name "${names}" but the form entity is ` +
            `"${this.Entity}". Entity names must match exactly; these panels will not mount.`,
        );
    }

    /**
     * Whether the slot can mount now, or should wait for contribution rows.
     *
     * It waits only while a load is actually in flight. An engine nobody has configured
     * is not "about to be ready" — blocking on it would delay every host that does not
     * use metadata contributions at all. Those hosts mount immediately and self-heal:
     * the collector kicks `Config`, and the `Contributions$` subscription below remounts
     * when rows arrive.
     */
    private contributionsReady(): boolean {
        if (FormPanelSlotComponent.contributionGateResolved) return true;
        try {
            const engine = InteractiveFormsEngine.Instance;
            if (engine.ContributionsReady) {
                FormPanelSlotComponent.contributionGateResolved = true;
                return true;
            }
            if (!engine.LoadingSubject.value) {
                // Nothing in flight — mount now rather than waiting on a load that may never start.
                return true;
            }
            return false;
        } catch {
            // No engine in this context (a panel composed outside a form host).
            FormPanelSlotComponent.contributionGateResolved = true;
            return true;
        }
    }

    /**
     * Wait for the engine's load to finish, then remount once. Falls through on a timeout so a
     * slow or unreachable engine degrades to compiled panels only rather than leaving the slot
     * empty.
     */
    private async awaitContributionsThenRemount(): Promise<void> {
        if (this.awaitingContributions) return;
        this.awaitingContributions = true;
        try {
            const engine = InteractiveFormsEngine.Instance;
            const outcome = await FormPanelSlotComponent.loadFinishedOrTimeout(engine.LoadingSubject);
            if (!engine.ContributionsReady && !FormPanelSlotComponent.contributionGateResolved) {
                // Once: the first slot to finish waiting closes the gate process-wide below.
                LogError(outcome === 'timeout'
                    ? `[mj-form-panel-slot] contribution cache not ready after ${FormPanelSlotComponent.READINESS_TIMEOUT_MS}ms; mounting compiled panels only from here on.`
                    : '[mj-form-panel-slot] contribution cache failed to load; mounting compiled panels only from here on.');
            }
        } catch (e) {
            LogError(`[mj-form-panel-slot] waiting on contributions failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            this.awaitingContributions = false;
            // Ready or timed out, the gate is spent process-wide: from here every slot mounts
            // whatever the collector returns rather than waiting again.
            FormPanelSlotComponent.contributionGateResolved = true;
        }
        this.remount();
    }

    /** Resolves when `loading` emits false, or after the readiness timeout, whichever is first. */
    private static loadFinishedOrTimeout(loading: Observable<boolean>): Promise<'loaded' | 'timeout'> {
        return new Promise((resolve) => {
            let subscription: Subscription | null = null;
            const timer = setTimeout(() => {
                subscription?.unsubscribe();
                resolve('timeout');
            }, FormPanelSlotComponent.READINESS_TIMEOUT_MS);
            subscription = loading.pipe(filter((busy) => !busy), take(1)).subscribe(() => {
                clearTimeout(timer);
                resolve('loaded');
            });
        });
    }

    private unmountAll(): void {
        for (const ref of this.mounted) this.FormComponent?.UnregisterFormPanel?.(ref.instance);
        this.anchor.clear();
        this.mounted = [];
    }
}
