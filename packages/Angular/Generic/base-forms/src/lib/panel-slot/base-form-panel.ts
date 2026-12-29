import { Directive, HostBinding, Input } from '@angular/core';
import { BaseEntity, ValidationResult, type FormInclusion, type FormWhenEmpty } from '@memberjunction/core';
import { StampClassName } from '@memberjunction/global';
import { BaseFormComponent } from '../base-form-component';
import { FormContext } from '../types/form-types';
import { FormToolbarItemConfig, FormToolbarItemKey } from '../types/form-toolbar-item';
import { ANCHORED_SLOTS, SlotAnchorSectionKey, SlotDisplayOrder } from './slot-order';
import { ReplacedSectionKeys } from './form-contribution';

/**
 * Well-known slot positions where panels can be injected into a generated
 * entity form. Used as the `slot` field in a panel's registration metadata.
 *
 * Slot positions inside the form, top to bottom:
 *
 *   ┌─ <mj-record-form-container>
 *   │     [header slot]              ← Container-emitted; persistent across rail switches above .mj-forms-layout-row
 *   │     ┌─ .mj-forms-layout-row
 *   │     │  [top-area slot]         ← CodeGen-emitted; rare (entities with top-area section)
 *   │     │  [before-fields slot]    ← CodeGen-emitted; banners / warnings above field panels
 *   │     │  <connection details>
 *   │     │  <other generated field panels>
 *   │     │  [after-fields slot]     ← CodeGen-emitted; typed config knobs, secondary settings — most common slot
 *   │     │  <content items grid>
 *   │     │  <other related-entity grids>
 *   │     │  [after-related slot]    ← CodeGen-emitted; bottom-of-form addenda
 *   │     │  [after-everything slot] ← Container-emitted; ALWAYS present (fallback target)
 *   │     └─
 *   └─ </mj-record-form-container>
 *
 * Pick the slot that matches the panel's role. `header` renders persistently above
 * the left-nav rail and body row (never as a rail tab). `after-fields` is the default
 * for most "additional settings" panels — it sits in the field column, before
 * the related-entity grids.
 *
 * **Fallback behavior** — see `FormSlotCoordinator`. If the registered slot is
 * missing in the current form (CodeGen hasn't been rerun against the new
 * template emitter), the panel walks forward in the chain until it finds an
 * existing slot. `after-everything` is always emitted by the container, so
 * fallback never dead-ends. Pre-CodeGen-regen forms show every panel at the
 * bottom of the form; post-regen forms show them in the preferred position.
 */
export type FormPanelSlot =
    | 'header'
    | 'top-area'
    | 'before-fields'
    | 'after-fields'
    | 'after-related'
    | 'after-everything';

/**
 * Shape of the `metadata` object every BaseFormPanel registration MUST attach
 * via `@RegisterClass(BaseFormPanel, { metadata: {...} })`. The
 * `<mj-form-panel-slot>` host filters registrations by matching against this
 * shape — registrations without it are silently ignored.
 *
 *   - `entity` — the exact entity name (case-sensitive equality enforced by the
 *                slot host), OR the wildcard `'*'` to register an
 *                **entity-agnostic** panel that mounts on EVERY entity's form.
 *                Wildcard panels are expected to self-hide (render nothing) when
 *                they don't apply to the current record, so the cross-cutting
 *                registration stays unobtrusive on forms it has no business on.
 *   - `slot`   — which slot the panel renders into.
 *   - `sortKey`— higher = earlier within the slot. Defaults to 0 if omitted.
 *                Use ranges (e.g., 100/50/10) so future panels can wedge in
 *                without recomputing every neighbor's sort.
 */
export interface FormPanelRegistrationMetadata extends Record<string, unknown> {
    entity: string;
    slot: FormPanelSlot;
    sortKey?: number;
    /**
     * Identity for last-wins collapse. Two registrations with the same key
     * compete; highest ClassFactory `Priority` wins. Omit to derive:
     * `related:${relatedEntity}:${relatedJoinField}` when claiming a
     * relationship, otherwise the registration is unique and never collapses.
     */
    contributionKey?: string;
    /**
     * When set, this panel **replaces** the default related-entity grid for
     * that relationship on `entity`'s form. The baked CodeGen panel (if any)
     * is hidden; the stock fill-in grid is not mounted.
     */
    relatedEntity?: string;
    /**
     * Disambiguates two FKs to the same related entity (BillTo vs ShipTo).
     * Compared after stripping wrapping `[]`.
     */
    relatedJoinField?: string;
    /**
     * CodeGen `SectionKey` of a baked field (or other) panel this contribution
     * replaces — e.g. `'details'`, `'personalIdentity'`. Hidden at runtime via
     * `HiddenSectionKeys`. Use with `slot: 'before-fields'` for a form hero that
     * is not a collapsible panel. Must name a concrete `entity` (not `'*'`).
     */
    replacesSectionKey?: string;
    /**
     * Fields this contribution stands in for, all within one section. The panel renders at
     * the top of that section and the named fields are not drawn. Use instead of
     * `replacesSectionKey` when the panel replaces some inputs rather than a whole group.
     */
    replacesFieldNames?: readonly string[];
    /**
     * Sections this contribution stands in for, all within one tab. It draws in the place of the
     * first of them in the form's order, and the others are not drawn.
     */
    replacesSectionKeys?: readonly string[];
    /** A section this contribution draws inside, replacing nothing. */
    inSectionKey?: string;
    /** Where inside its section it draws, for `inSectionKey` and field claims. Absent means the start. */
    sectionPosition?: 'start' | 'end';
    /**
     * Pin this contribution to a chrome bucket instead of its own rail item.
     * `'details'` — leftover own-fields group. `'more'` — overflow folder.
     */
    chromeGroup?: 'details' | 'more';
    /**
     * L1 inclusion for this contribution (same verbs as relationships).
     * `'Primary'` — own first-class rail item, in the lead band before Details.
     * `'More'` — overflow folder. `'None'` — hidden.
     * L3 `MJ: Form Chrome Rules` still wins. `chromeGroup` still merges.
     */
    inclusion?: FormInclusion;
    /**
     * Which record state this contribution applies to. `'saved'` — only once the record exists
     * (a panel keyed by the parent's ID has nothing to show on a new record). `'new'` — only
     * while the record is unsaved. `'always'` (or absent) — both. A contribution that does not
     * apply is dropped before the rail is worked out and is not mounted, so a new record shows
     * no rail item for it. The form re-resolves when the record is first saved.
     */
    visibleWhen?: FormVisibleWhen;

    /**
     * `'bare'` = a hero strip that draws no collapsible chrome and is never a rail item.
     * `'panel'` (default) = a normal collapsible section.
     *
     * This is how a compiled panel declares hero-ness, and it is the same field a
     * `MJ: Entity Form Contributions` row carries, so the container treats both sources
     * identically instead of guessing from a contribution key.
     */
    presentation?: 'panel' | 'bare';

    /**
     * Open a NEW (unsaved) record on this contribution instead of the first first-class group.
     *
     * A saved record opens where the user last was, or on the lead group. That is right for reading a
     * record and wrong for creating one: the lead group is usually a summary, and a summary of a record
     * with no data is a page of blanks the user has to look past to find where typing starts.
     *
     * Only consulted when the record is unsaved, so it cannot change how an existing record opens.
     * If several contributions on one entity set it, the highest ClassFactory `Priority` wins, matching
     * how every other conflict between registrations is settled.
     */
    leadsWhenUnsaved?: boolean;

    /**
     * What the form does with this contribution's section when it has 0 rows.
     * `'show'` (default) | `'hide'` | `'more'` (moved into the More folder while
     * empty). Same verbs as `EntityRelationship.Configuration.UI.whenEmpty`; omit to
     * inherit the parent entity's `UI.Form.RelatedWhenEmpty`.
     */
    whenEmpty?: FormWhenEmpty;
    /**
     * The `SectionKey` of the `<mj-collapsible-panel>` this contribution renders,
     * when it differs from {@link contributionKey} (e.g. `contributionKey: 'links'`
     * rendering `SectionKey="activityParticipants"`). Counts, badges and `whenEmpty`
     * are keyed by the section the user sees. Omit when they are the same.
     */
    sectionKey?: string;
    /**
     * Prefetch this contribution's row count when the record loads and show it as
     * a badge. Omit to inherit the parent entity's `UI.Form.ShowRelatedCounts`
     * (default `true`).
     */
    showCount?: boolean;
    /**
     * What to count for this contribution. Omit to derive it from
     * {@link relatedEntity} / {@link relatedJoinField}. `false` disables the
     * prefetch. A contribution with no count source can still report its own
     * count after it mounts via `FormComponent.SetSectionRowCount(key, n)`.
     */
    count?: FormContributionCountSpec | false;
    /**
     * Whether this form contribution may be embedded inside a Grid Master-Detail row.
     * Defaults to `true`. Panels tightly coupled to a custom `*Extended` host form class
     * should set `detailEligible: false` so they are excluded from detail-row pickers.
     */
    detailEligible?: boolean;
}

/** Record state a contribution applies to. See {@link FormPanelRegistrationMetadata.visibleWhen}. */
export type FormVisibleWhen = 'always' | 'saved' | 'new';

/** The related rows a contribution's badge / empty check counts. */
export interface FormContributionCountSpec {
    /** Entity to count (e.g. `'MJ_BizApps_Orders: Order Headers'`). */
    entity: string;
    /**
     * FK field(s) on {@link entity} that point at the parent record. Several
     * fields are ORed (Bill-To OR Ship-To). Omit when the entity has exactly one
     * relationship to the parent.
     */
    joinFields?: string[];
}

/**
 * Abstract base for every dynamically-injectable form panel.
 *
 * Subclasses are standalone Angular components decorated with
 * `@RegisterClass(BaseFormPanel, { metadata: { entity, slot, sortKey? } })`.
 * At runtime, `<mj-form-panel-slot>` discovers matching registrations via
 * `ClassFactory.GetAllRegistrationsByMetadata`, instantiates each via
 * `ViewContainerRef.createComponent`, and wires `Record` + `FormComponent` +
 * `FormContext` into the inputs.
 *
 * Lifecycle hooks: standard Angular `ngOnInit` / `ngOnDestroy` work as usual.
 * `Record` is guaranteed to be set before the first change-detection pass.
 *
 * Optional `Validate()` returns a validation result, or a Promise of one.
 * `BaseFormComponent.SaveRecord()` awaits every mounted panel's result and refuses the
 * save when one fails. Panels that don't validate anything beyond what the
 * record itself does can leave this method off.
 */
@Directive()
export abstract class BaseFormPanel<TRecord extends BaseEntity = BaseEntity> {
    /**
     * Slot-mounted hosts must not sit in the left-nav flex column — leftover
     * height targets `mj-collapsible-panel` as a direct child of
     * `.mj-forms-all-panels`. `display: contents` makes the inner panel that child.
     */
    @HostBinding('style.display')
    readonly HostDisplay = 'contents';

    /** The entity record being edited. Set by the slot host before view init. */
    @Input() Record!: TRecord;
    /** The host form component (use for EditMode, dirty notifications, etc). Set by the slot host. */
    @Input() FormComponent!: BaseFormComponent;
    /** Optional form context — same shape the collapsible-panel chrome expects. Set by the slot host. */
    @Input() FormContext?: FormContext;

    /**
     * The registration this panel was mounted from. Set by the slot host.
     *
     * A panel reads its own slot from here, which is the only way it can know where in the
     * form it was asked to sit: the class registration is looked up by the host, not by the
     * panel, so nothing else on the instance carries it.
     */
    @Input() RegistrationMetadata?: FormPanelRegistrationMetadata;

    /**
     * The slot element the panel was mounted in, set by the slot host. It is where the panel is
     * on the page, which {@link DisplayOrder} reads its neighbours from.
     */
    public SlotElement: HTMLElement | null = null;

    /**
     * The registration a subclass answers from. Overridden where the panel holds its
     * registration somewhere other than {@link RegistrationMetadata}.
     */
    protected get PanelMetadata(): FormPanelRegistrationMetadata | undefined {
        return this.RegistrationMetadata;
    }

    /**
     * Flex order for the panel's own `mj-collapsible-panel`, to pass as `[Order]`.
     *
     * A panel's section key is not in the form's section order, so without this the form
     * falls back to the section count and draws every panel at the bottom whatever slot it
     * asked for. A panel standing in for a section takes that section's place instead, so
     * replacing something does not also move it.
     *
     * A slot between the form's blocks takes the order of the section beside it on the page,
     * so the panel draws where the slot is (see {@link SlotAnchorSectionKey}). The very top and
     * the very bottom keep fixed bands: the bottom has to stay below the More folder.
     */
    public get DisplayOrder(): number {
        const metadata = this.PanelMetadata;
        // Standing in for several sections, it takes the place of whichever comes first.
        const places = ReplacedSectionKeys(metadata)
            .map((key) => this.FormComponent?.getSectionOrderIndex?.(key))
            .filter((index): index is number => index != null);
        if (places.length > 0) return Math.min(...places);
        return this.anchoredOrder() ?? SlotDisplayOrder(metadata?.slot ?? 'after-everything', metadata?.sortKey ?? 0);
    }

    /** The order of the section beside the slot this panel is in, or null when there is none to read. */
    private anchoredOrder(): number | null {
        const slot = this.SlotElement?.getAttribute('data-form-slot') as FormPanelSlot | null | undefined;
        if (!slot || !ANCHORED_SLOTS.has(slot) || !this.FormComponent?.getSectionDisplayOrder) return null;
        const anchor = SlotAnchorSectionKey(this.SlotElement!);
        return anchor ? this.FormComponent.getSectionDisplayOrder(anchor.Key) : null;
    }

    /**
     * Convenience getter for read-only / edit-mode rendering. Falls back to
     * `false` when the panel is shown outside a `BaseFormComponent` host (e.g.,
     * a dashboard quick-edit dialog reusing the same panel — see the
     * "composable panel" docs).
     */
    public get EditMode(): boolean {
        return this.FormComponent?.EditMode ?? false;
    }

    /**
     * Override to add per-panel validation that should block the parent form's
     * `SaveRecord()`. Return `{ Success: true, Errors: [] }` when valid, or include
     * `ValidationErrorInfo` entries to surface field-level errors. The default
     * implementation reports valid (panels that don't need extra validation
     * can leave this method off).
     *
     * May return a Promise: a panel that validates against the server has no
     * synchronous answer. `BaseFormComponent.ValidateAsync()` awaits it, which is
     * what `SaveRecord()` calls.
     */
    public Validate(): ValidationResult | Promise<ValidationResult> {
        // Inline construction — ValidationResult is a class in @memberjunction/core,
        // not a plain interface, so callers can construct via `new`.
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    /** @deprecated Use {@link Validate}. */
    public validate(): ValidationResult | Promise<ValidationResult> {
        return this.Validate();
    }

    /**
     * The panel's validity as already known, with no awaiting and no work.
     *
     * Synchronous callers (`BaseFormComponent.Validate()`) use this; it reports valid
     * unless the panel has cached a failing result from an earlier validation. A panel
     * whose `Validate()` is asynchronous should override this to return its last
     * reported state so synchronous callers are not simply blind to it.
     */
    public LastKnownValidation(): ValidationResult {
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    /**
     * Called after the parent form reloads the current record from the database.
     * Default is a no-op. Override to refresh panel-owned data that is not a
     * related-entity grid (those already subscribe to
     * {@link FormRecordRefreshCoordinator} themselves).
     */
    public OnRecordRefreshed(_record: TRecord): void {
        // Subclasses can override
    }

    /**
     * Registers a dynamic toolbar action item / button into the host form toolbar.
     */
    public RegisterToolbarItem(item: FormToolbarItemConfig): void {
        this.FormComponent?.RegisterToolbarItem(item);
    }

    /**
     * Unregisters a previously registered dynamic toolbar item by key.
     */
    public UnregisterToolbarItem(key: string): void {
        this.FormComponent?.UnregisterToolbarItem(key);
    }

    /**
     * Configures overrides for any toolbar item (standard built-in items like 'edit',
     * 'delete', 'favorite', 'history', etc., or custom items).
     */
    public ConfigureToolbarItem(key: FormToolbarItemKey, overrides: Partial<FormToolbarItemConfig>): void {
        this.FormComponent?.ConfigureToolbarItem(key, overrides);
    }

    /**
     * Dynamically hides a toolbar item by key.
     */
    public HideToolbarItem(key: FormToolbarItemKey): void {
        this.FormComponent?.HideToolbarItem(key);
    }

    /**
     * Dynamically shows a toolbar item by key.
     */
    public ShowToolbarItem(key: FormToolbarItemKey): void {
        this.FormComponent?.ShowToolbarItem(key);
    }

    /**
     * Dynamically disables a toolbar item by key, with an optional reason string for the tooltip.
     */
    public DisableToolbarItem(key: FormToolbarItemKey, reason?: string): void {
        this.FormComponent?.DisableToolbarItem(key, reason);
    }

    /**
     * Dynamically enables a toolbar item by key.
     */
    public EnableToolbarItem(key: FormToolbarItemKey): void {
        this.FormComponent?.EnableToolbarItem(key);
    }

    /**
     * Sets the numeric display order for a toolbar item.
     */
    public SetToolbarItemOrder(key: FormToolbarItemKey, order: number): void {
        this.FormComponent?.SetToolbarItemOrder(key, order);
    }
}

// The on-demand forms bundle is found by this class's name. A minified build shortens the runtime
// name, so record the real one (see CORE_FORMS_WILDCARD_BASE_CLASSES in ng-explorer-modules).
StampClassName(BaseFormPanel, 'BaseFormPanel');
