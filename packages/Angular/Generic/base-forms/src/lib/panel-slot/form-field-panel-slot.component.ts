import {
    Component,
    ComponentRef,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    SimpleChanges,
    ViewChild,
    ViewContainerRef,
    inject,
} from '@angular/core';
import { Subject, skip, takeUntil } from 'rxjs';
import { BaseEntity, LogError } from '@memberjunction/core';
import { InteractiveFormsEngine } from '@memberjunction/core-entities';
import { BaseFormComponent } from '../base-form-component';
import { FormContext } from '../types/form-types';
import { BaseFormPanel } from './base-form-panel';
import {
    RegistrationsForRecordState,
    ContributionSectionPosition,
    PlacedInSectionKey,
    ResolveFormContributionWinners,
    type FormContributionRegistration,
} from './form-contribution';
import { CollectFormContributionRegistrations } from './collect-form-contribution-registrations';
import { FORM_PLACEMENT_PREVIEW } from './placement-preview';
import { MountFormContribution } from './mount-form-contribution';
import { RefreshMountedPanelView } from './refresh-mounted-panel-view';
import { FormRecordRefreshCoordinator } from '../form-record-refresh.coordinator';
import { FormSlotCoordinator } from './form-slot-coordinator.service';

/**
 * `<mj-form-field-panel-slot>` — mounts the contributions drawn inside a section.
 *
 * Two kinds: a contribution that stands in for some of the section's fields, and one placed in
 * the section by its key without replacing anything. Either belongs inside the section, so it
 * reads as part of it rather than as a separate card elsewhere on the form.
 * `<mj-collapsible-panel>` renders two of these, one above its projected content and one below,
 * and each mounts the contributions whose `sectionPosition` matches it. A claimed field stops
 * drawing, which `FormContext.claimedFieldNames` handles.
 *
 * Distinct from `<mj-form-panel-slot>`, which selects by slot position. This one selects by
 * field, and its position is wherever the section is — there is no slot involved and no
 * fallback chain, because a claim on a field the form does not draw is simply not matched
 * by any section.
 */
@Component({
    standalone: false,
    selector: 'mj-form-field-panel-slot',
    template: `<ng-container #anchor></ng-container>`,
    styles: [`:host { display: contents; }`],
})
export class FormFieldPanelSlotComponent implements OnInit, OnChanges, OnDestroy {
    /** The entity name being edited. */
    @Input() Entity!: string;
    /** The fields this section draws — the set a contribution may claim from. */
    @Input() FieldNames: readonly string[] = [];
    /** The section's key, which a contribution placed in the section names. */
    @Input() SectionKey = '';
    /** Which end of the section this host draws at. */
    @Input() Position: 'start' | 'end' = 'start';
    /** The record being edited, threaded through to every mounted panel. */
    @Input() Record!: BaseEntity;
    /** The host form component. */
    @Input() FormComponent!: BaseFormComponent;
    /** Optional form context. */
    @Input() FormContext?: FormContext;

    @ViewChild('anchor', { read: ViewContainerRef, static: true })
    private anchor!: ViewContainerRef;

    private mounted: ComponentRef<BaseFormPanel>[] = [];
    private readonly destroy$ = new Subject<void>();
    private readonly recordRefresh = inject(FormRecordRefreshCoordinator, { optional: true });
    /** The placement dialog's unsaved panel, when this slot is on the dialog's preview form. */
    private readonly preview = inject(FORM_PLACEMENT_PREVIEW, { optional: true });
    /** The form's slot coordinator, which says when the user hid or showed a panel. */
    private readonly slots = inject(FormSlotCoordinator, { optional: true });

    public ngOnInit(): void {
        this.recordRefresh?.Refreshed$.pipe(takeUntil(this.destroy$)).subscribe((record) => {
            this.notifyMountedPanels(record);
        });
        this.recordRefresh?.VersionPreviewChanged$.pipe(takeUntil(this.destroy$)).subscribe(() => {
            this.refreshMountedPanels();
        });
        // The engine's subject replays the current rows on subscribe, which ngOnChanges has
        // already mounted.
        try {
            InteractiveFormsEngine.Instance.Contributions$
                .pipe(skip(1), takeUntil(this.destroy$))
                .subscribe(() => this.remount());
        } catch {
            // No engine here — compiled registrations are the only source.
        }
        this.preview?.Changed$.pipe(takeUntil(this.destroy$)).subscribe(() => this.remount());
        this.slots?.PanelsChanged.pipe(takeUntil(this.destroy$)).subscribe(() => this.remount());
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (!this.Entity || !this.Record || !this.FormComponent) return;
        const structural = ['Entity', 'FieldNames', 'SectionKey', 'Position', 'Record', 'FormComponent'];
        const changed = structural.some((k) => changes[k] && changes[k].currentValue !== changes[k].previousValue);
        if (!changed && this.mounted.length > 0) {
            if (changes['FormContext']) {
                for (const ref of this.mounted) ref.instance.FormContext = this.FormContext;
            }
            return;
        }
        this.remount();
    }

    public ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        this.unmountAll();
    }

    /**
     * Registrations claiming one of this section's fields, mounted in place.
     *
     * A form that renders its own body composes nothing, so the check the slot host makes
     * applies here for the same reason.
     */
    private remount(): void {
        this.unmountAll();
        if (this.FormComponent?.OwnsEntireFormBody) return;
        const claims = this.claimsForFields();
        if (claims.length === 0) return;

        for (const reg of claims) {
            try {
                const ref = MountFormContribution(this.anchor, reg);
                if (!ref) continue;
                ref.instance.Record = this.Record;
                ref.instance.FormComponent = this.FormComponent;
                ref.instance.RegistrationMetadata = reg.Metadata;
                if (this.FormContext) ref.instance.FormContext = this.FormContext;
                this.FormComponent?.RegisterFormPanel?.(ref.instance);
                this.mounted.push(ref);
            } catch (e) {
                LogError(`[mj-form-field-panel-slot] Failed to mount a panel on ${this.Entity}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    /**
     * The form's winning registrations drawn at this end of this section, highest sort first:
     * those standing in for a field the section draws, and those placed in the section by its
     * key ({@link PlacedInSectionKey}, which ignores a wildcard's place). The collapse runs once
     * over every registration on the form, so a key a row took from a compiled panel draws where
     * the row says.
     */
    private claimsForFields(): FormContributionRegistration[] {
        const fields = new Set(this.FieldNames.filter((name) => !!name));
        const sectionKey = this.SectionKey.trim();
        if (fields.size === 0 && !sectionKey) return [];
        // A contribution whose `visibleWhen` does not match the record's state is not mounted.
        const all = RegistrationsForRecordState(CollectFormContributionRegistrations(
            this.Record?.EntityInfo ?? null, this.FormComponent?.ProviderToUse ?? null, { Preview: this.preview }), this.Record?.IsSaved);
        // A field claim belongs to this section when any of its fields is one this section draws.
        // Any, not every: a claim naming a field the form stopped drawing still belongs where its
        // remaining fields are, and dropping it there would leave the panel nowhere while its
        // other fields stayed hidden.
        const matching = ResolveFormContributionWinners(this.Entity, all).Winners.filter((reg) => {
            if (ContributionSectionPosition(reg.Metadata) !== this.Position) return false;
            if (sectionKey && PlacedInSectionKey(reg.Metadata) === sectionKey) return true;
            const claimed = reg.Metadata.replacesFieldNames ?? [];
            return claimed.some((name) => fields.has(name.trim()));
        });
        return matching.sort((a, b) => {
            const aSort = a.Metadata.sortKey ?? 0;
            const bSort = b.Metadata.sortKey ?? 0;
            if (aSort !== bSort) return bSort - aSort;
            return b.Priority - a.Priority;
        });
    }

    private notifyMountedPanels(record: BaseEntity): void {
        for (const ref of [...this.mounted]) {
            if (ref.hostView?.destroyed) continue;
            try {
                ref.instance.OnRecordRefreshed(record);
                RefreshMountedPanelView(ref);
            } catch (e) {
                LogError(`[mj-form-field-panel-slot] Failed to refresh a panel on ${this.Entity}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    private refreshMountedPanels(): void {
        for (const ref of [...this.mounted]) {
            try {
                RefreshMountedPanelView(ref);
            } catch (e) {
                LogError(`[mj-form-field-panel-slot] Failed to redraw a panel on ${this.Entity}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }

    private unmountAll(): void {
        for (const ref of this.mounted) this.FormComponent?.UnregisterFormPanel?.(ref.instance);
        this.anchor.clear();
        this.mounted = [];
    }
}
