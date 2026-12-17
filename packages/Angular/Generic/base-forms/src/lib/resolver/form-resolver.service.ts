import { Injectable, Type } from '@angular/core';
import { IMetadataProvider, UserInfo, EntityInfo, LogError, LogStatus } from '@memberjunction/core';
import { FormScopeAllowedOnEntity, InteractiveFormsEngine, IsSelectableFormOverride } from '@memberjunction/core-entities';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { BaseFormComponent } from '../base-form-component';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
    FORM_VARIANT_EXPLICIT_DEFAULT,
    FORM_VARIANT_SETTING_PREFIX,
} from '@memberjunction/interactive-component-types/forms';

/**
 * Slim row shape for an `EntityFormOverride` lookup. Resolution doesn't need
 * the full BaseEntity object — `simple` ResultType is faster and avoids a
 * compile-time dependency on the generated entity class. The row is only ever
 * read by the resolver; mutation goes through the generated entity in other
 * code paths (Studio, AI authoring).
 */
export interface EntityFormOverrideRow {
    ID: string;
    EntityID: string;
    ComponentID: string;
    Scope: 'User' | 'Role' | 'Global';
    UserID: string | null;
    RoleID: string | null;
    Priority: number;
    Status: 'Active' | 'Inactive' | 'Pending';
    Name?: string;
    Description?: string | null;
}

/**
 * Which form a host should mount. `'default'` = the resolver's normal pick
 * (interactive override, else the highest-priority class form);
 * `'standard'` = the CodeGen-generated form (see
 * {@link FormResolverService.ResolveStandardForm}).
 */
export type EntityFormMode = 'default' | 'standard';

/**
 * Resolved form kind for a given (entity, user, roles) tuple. Every variant
 * also carries `standard` — the CodeGen-generated form class, or null when no
 * class form is registered — so a host can offer it when a custom form hides it.
 */
export type FormResolution =
    | { kind: 'interactive'; override: EntityFormOverrideRow; variants: EntityFormOverrideRow[]; standard: Type<BaseFormComponent> | null }
    | { kind: 'class'; subClass: Type<BaseFormComponent>; variants: EntityFormOverrideRow[]; standard: Type<BaseFormComponent> | null }
    | { kind: 'none'; variants: EntityFormOverrideRow[]; standard: Type<BaseFormComponent> | null };

/**
 * True when a standard form exists AND the resolution is not already it —
 * i.e. a custom form (a higher-priority class form or an interactive
 * override) is hiding the CodeGen form. False for the common case of an
 * entity whose only registration is the generated form.
 */
export function HasStandardFormAlternative(resolution: FormResolution): boolean {
    if (!resolution.standard) return false;
    if (resolution.kind === 'interactive') return true;
    if (resolution.kind === 'class') return resolution.subClass !== resolution.standard;
    return false;
}

/**
 * UserInfoEngine setting-key prefix for per-user, per-entity form-variant
 * preferences. Persisted to `MJ: User Settings` so the choice follows the
 * user across browsers and devices — localStorage is intentionally NOT used.
 *
 * Key format: `mj.formVariant.<entityname-lowercased>`.
 *
 * Value is one of:
 *   - an `EntityFormOverride.ID` (UUID) → use that specific override
 *   - {@link FormResolverService.EXPLICIT_DEFAULT_SENTINEL} → user picked
 *     the CodeGen Angular fallback explicitly; resolver skips all overrides
 *   - (key absent) → no preference, apply auto-pick rules
 */
const VARIANT_SETTING_PREFIX = FORM_VARIANT_SETTING_PREFIX;

/**
 * Picks the form to render for an entity record and exposes the full list of
 * applicable variants so the toolbar's variant switcher can offer alternates.
 *
 * Tier order for the **default** pick:
 *   1. `EntityFormOverride` row matching the caller's User/Role/Global scope,
 *      Status='Active', ordered by scope tier (User > Role > Global), then
 *      Priority DESC, then `__mj_CreatedAt DESC`. First row wins.
 *   2. Existing `ClassFactory.GetRegistration(BaseFormComponent, entityName)` —
 *      the @RegisterClass + CodeGen-generated path used today.
 *   3. None — caller surfaces the "no form registered" error.
 *
 * **Standard form.** Every resolution also carries `standard`, the
 * CodeGen-generated form ({@link ResolveStandardForm}). Tiers 1 and 2 can
 * both hide it — an override replaces it, and a custom `@RegisterClass` with
 * a higher priority outranks it — so hosts use it as an escape hatch to reach
 * every field of the entity.
 *
 * **Session selection.** If the user previously chose a non-default variant
 * via the variant switcher and that choice is still applicable + Active, that
 * choice wins over the default. Choice is keyed by entity name in
 * `localStorage`. Honoring this is part of the variant-switcher contract;
 * without it, switching variants would only last for the lifetime of the
 * record-form view.
 *
 * **Performance.** Backed by `InteractiveFormsEngine` (in MJCoreEntities)
 * — overrides are cached in memory with BaseEntity event-driven
 * invalidation, so resolution is an O(N) JS filter against a small
 * set instead of a per-LoadForm RunView round-trip. Cold latency
 * dropped from ~50ms to <1ms after the first load. The engine is
 * lazy-Config'd here on first resolution; users who never open a
 * record pay nothing.
 */
@Injectable({ providedIn: 'root' })
export class FormResolverService {

    async ResolveFormForEntity(
        entity: EntityInfo,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<FormResolution> {
        const variants = await this.listApplicableVariants(entity, user, provider);
        const active = this.pickActive(entity, variants);

        const reg = await this.classRegistrationForEntity(entity);
        const standard = this.ResolveStandardForm(entity);

        if (active) {
            return { kind: 'interactive', override: active, variants, standard };
        }

        return reg
            ? { kind: 'class', subClass: reg, variants, standard }
            : { kind: 'none', variants, standard };
    }

    /**
     * The highest-priority class form registered for the entity. When the entity has none and is
     * an IS-A child, the nearest parent with a registered form is used instead: the child record
     * carries every parent field and shares the parent's primary key, so the parent form binds
     * to it. The child's own fields are not shown on that form. Only class registrations are
     * inherited; a parent's `EntityFormOverride` rows are scoped to the parent and are not.
     */
    private async classRegistrationForEntity(entity: EntityInfo): Promise<Type<BaseFormComponent> | null> {
        const reg = await this.classRegistrationByName(entity.Name);
        if (reg) return reg;
        const parent = this.nearestParentWithForm(entity);
        if (!parent) return null;
        return this.classRegistrationByName(parent.Name);
    }

    /**
     * The highest-priority class form registered under `entityName`, loading a lazily registered
     * form when the class factory supports it. Runs before {@link ResolveStandardForm}, so a lazy
     * registration is in place when the standard form is resolved.
     */
    private async classRegistrationByName(entityName: string): Promise<Type<BaseFormComponent> | null> {
        let reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseFormComponent, entityName);
        if (!reg && typeof MJGlobal.Instance.ClassFactory.GetRegistrationAsync === 'function') {
            reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseFormComponent, entityName);
        }
        return reg ? reg.SubClass as Type<BaseFormComponent> : null;
    }

    /**
     * The nearest IS-A ancestor (parent first, then grandparent, ...) that has a class form
     * registered, or null. Logs once per child entity when a parent form is used, so an app
     * author can see why the child's own fields are missing from the form.
     */
    private nearestParentWithForm(entity: EntityInfo): EntityInfo | null {
        for (const parent of entity.ParentChain ?? []) {
            if (MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormComponent, parent.Name).length === 0) continue;
            const childKey = entity.Name.trim().toLowerCase();
            if (!FormResolverService.loggedParentFallbacks.has(childKey)) {
                FormResolverService.loggedParentFallbacks.add(childKey);
                LogStatus(`No form is registered for "${entity.Name}"; using the form of its IS-A parent "${parent.Name}". Fields of "${entity.Name}" itself are not shown until it has its own form.`);
            }
            return parent;
        }
        return null;
    }

    /** Child entities whose parent-form fallback has been logged, so it is logged once. */
    private static readonly loggedParentFallbacks = new Set<string>();

    /**
     * The CodeGen-generated ("standard") form class for an entity, or null
     * when no class form is registered.
     *
     * **Why lowest priority = standard.** CodeGen emits
     * `@RegisterClass(BaseFormComponent, '<Entity>')` with no priority, so
     * ClassFactory auto-assigns `highest + 1` at registration time. A custom
     * form either declares a higher explicit priority or extends the
     * generated class (so it loads after it and gets a higher auto
     * priority). The generated form is therefore the lowest-priority
     * registration for the key. On a priority tie the FIRST registered wins
     * here — the opposite of ClassFactory's winner rule (last wins), which is
     * what makes a tied custom form outrank the generated one. With exactly
     * one registration, that registration is the standard form.
     */
    ResolveStandardForm(entity: EntityInfo): Type<BaseFormComponent> | null {
        let regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormComponent, entity.Name);
        if (regs.length === 0) {
            // An IS-A child with no form of its own uses its nearest parent's (see classRegistrationForEntity).
            const parent = this.nearestParentWithForm(entity);
            if (parent) regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormComponent, parent.Name);
        }
        if (regs.length === 0) return null;
        let lowest = regs[0];
        for (const r of regs) {
            if (r.Priority < lowest.Priority) lowest = r; // strict < keeps the FIRST on ties
        }
        return lowest.SubClass as Type<BaseFormComponent>;
    }

    /**
     * Public list-API for the variant switcher UI. Returns all variants
     * applicable to (entity, user). Includes Active, Pending, and Inactive
     * rows so the picker can offer "switch back to v1.0.0" alongside the
     * current active variant.
     */
    async ListVariantsForEntity(
        entity: EntityInfo,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<EntityFormOverrideRow[]> {
        return this.listApplicableVariants(entity, user, provider);
    }

    /**
     * Sentinel stored in localStorage when the user **explicitly picks the
     * "Default form"** option from the variant picker. Distinct from a
     * missing localStorage key (= "no preference, use auto-pick rules")
     * and from an override UUID. Without this sentinel, picking "Default"
     * cleared the preference and `pickActive` re-applied the auto-pick —
     * which always selects the first Active override, making the
     * CodeGen/Angular fallback unreachable from the UI.
     *
     * Format: a leading `__` makes it visually distinct from a UUID and
     * impossible to collide with one (UUIDs don't contain underscores).
     */
    public static readonly EXPLICIT_DEFAULT_SENTINEL = FORM_VARIANT_EXPLICIT_DEFAULT;

    /**
     * Build the per-entity setting key. Lowercased so case variants of
     * the entity name collapse onto a single record in `MJ: User Settings`.
     */
    private settingKey(entityName: string): string {
        return VARIANT_SETTING_PREFIX + entityName.toLowerCase();
    }

    /**
     * Persist a specific override choice. Pass the override UUID. Writes
     * via `UserInfoEngine.SetSettingDebounced` so rapid successive picks
     * don't hammer the DB. Use {@link SetExplicitDefault} to record "user
     * wants the CodeGen Angular fallback" and {@link ClearSelectedVariant}
     * to wipe the preference entirely (revert to auto-pick).
     */
    SetSelectedVariant(entityName: string, overrideID: string): void {
        UserInfoEngine.Instance.SetSettingDebounced(this.settingKey(entityName), overrideID);
    }

    /**
     * Record that the user explicitly picked the "Default form" row in
     * the picker. `pickActive` reads this sentinel and returns null even
     * when Active overrides exist for the entity, so the form-loading
     * path falls back to CodeGen's `@RegisterClass` lookup.
     */
    SetExplicitDefault(entityName: string): void {
        UserInfoEngine.Instance.SetSettingDebounced(
            this.settingKey(entityName),
            FormResolverService.EXPLICIT_DEFAULT_SENTINEL,
        );
    }

    /**
     * Wipe the user's stored preference for this entity. Next load
     * applies the auto-pick rules (first Active override in tier order).
     * Called internally when a saved override ID is no longer valid.
     * Fire-and-forget — the resolver doesn't need to await the delete.
     */
    ClearSelectedVariant(entityName: string): void {
        void UserInfoEngine.Instance.DeleteSetting(this.settingKey(entityName))
            .catch(err => LogError(`FormResolverService.ClearSelectedVariant: ${err instanceof Error ? err.message : String(err)}`));
    }

    /**
     * Read the user's previously-saved variant choice for the entity.
     * Synchronous because `UserInfoEngine` keeps the user-settings table
     * in memory after bootstrap. Returns the stored UUID, the explicit-
     * default sentinel, or null when no preference exists.
     */
    GetSelectedVariant(entityName: string): string | null {
        return UserInfoEngine.Instance.GetSetting(this.settingKey(entityName)) ?? null;
    }

    // ── internals ────────────────────────────────────────────────────────

    private async listApplicableVariants(
        entity: EntityInfo,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<EntityFormOverrideRow[]> {
        // Lazy-load the form-metadata engine on first call. No-op when
        // already loaded. BaseEngine's event subscription keeps the
        // cache fresh through save / delete / remote-invalidate — we
        // don't need `BypassCache: true` (the previous RunView path's
        // escape hatch) because the engine's invalidation IS that
        // freshness guarantee. See `InteractiveFormsEngine` doc-block.
        try {
            await InteractiveFormsEngine.Instance.Config(false, user, provider);
        } catch (err) {
            LogError(`FormResolverService: InteractiveFormsEngine.Config failed: ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }

        // If the engine couldn't load due to permission denial, fall back to
        // the generated form — no overrides available.
        if (InteractiveFormsEngine.Instance.IsPermissionConstrained) {
            return [];
        }

        const userRoleIds = new Set(
            (user.UserRoles ?? []).map(r => r.RoleID).filter((id): id is string => !!id),
        );

        // Filter cached overrides for this (entity, user, roles) tuple.
        // Includes Active + Pending + Inactive; the variant picker and
        // pickActive() keep the ones IsSelectableFormOverride allows. Replaces
        // a per-LoadForm RunView with an in-memory predicate — sub-ms.
        // An identity or permission entity takes only the user's own forms.
        const applicable = InteractiveFormsEngine.Instance.Overrides.filter(o => {
            if (!o.EntityID || !UUIDsEqual(o.EntityID, entity.ID)) return false;
            if (!FormScopeAllowedOnEntity(entity.Name, o.Scope)) return false;
            if (o.Scope === 'User')   return !!o.UserID && o.UserID.toLowerCase() === user.ID.toLowerCase();
            if (o.Scope === 'Role')   return !!o.RoleID && userRoleIds.has(o.RoleID);
            if (o.Scope === 'Global') return true;
            return false;
        });

        // Sort: User > Role > Global, then Priority DESC (higher beats),
        // then newest first. Matches the prior SQL ORDER BY semantics so
        // pickActive() / the variant switcher see the same order.
        const scopeRank = (s: string | null | undefined): number => {
            if (s === 'User')   return 1;
            if (s === 'Role')   return 2;
            if (s === 'Global') return 3;
            return 4;
        };
        applicable.sort((a, b) => {
            const sa = scopeRank(a.Scope);
            const sb = scopeRank(b.Scope);
            if (sa !== sb) return sa - sb;
            const pa = a.Priority ?? 0;
            const pb = b.Priority ?? 0;
            if (pa !== pb) return pb - pa;  // Priority DESC
            const ca = a.__mj_CreatedAt instanceof Date ? a.__mj_CreatedAt.getTime() : 0;
            const cb = b.__mj_CreatedAt instanceof Date ? b.__mj_CreatedAt.getTime() : 0;
            return cb - ca;  // newest first
        });

        // Project to the slim row shape the resolver returns. Keeps the
        // contract identical to the old RunView return so callers don't
        // change shape.
        return applicable.map(o => ({
            ID: o.ID,
            EntityID: o.EntityID,
            ComponentID: o.ComponentID,
            Scope: o.Scope as 'User' | 'Role' | 'Global',
            UserID: o.UserID,
            RoleID: o.RoleID,
            Priority: o.Priority,
            Status: o.Status as 'Active' | 'Inactive' | 'Pending',
            Name: o.Name,
            Description: o.Description,
        }));
    }

    /**
     * Pick the override that should actually render given the variant list
     * and the user's stored selection (if any).
     *
     * Selection rules:
     *   - If the user explicitly picked the "Default form" row in the
     *     variant picker (sentinel in localStorage) → return null so the
     *     form-loading path falls back to CodeGen's `@RegisterClass` lookup.
     *     This is what makes the Angular fallback reachable from the UI.
     *   - Else if the user has a saved variant ID AND that variant is in
     *     the applicable list AND it is selectable (`IsSelectableFormOverride`:
     *     Active, or the user's own form set aside by a later apply) → use it.
     *   - Else → the stored choice is dropped, and the first Active row in
     *     tier+priority order is used (auto-pick).
     *   - Else → null (fall back to CodeGen/@RegisterClass path).
     */
    private pickActive(
        entity: EntityInfo,
        variants: EntityFormOverrideRow[],
    ): EntityFormOverrideRow | null {
        const selectedID = this.GetSelectedVariant(entity.Name);
        if (selectedID === FormResolverService.EXPLICIT_DEFAULT_SENTINEL) {
            return null;
        }
        if (selectedID) {
            // The user's own set-aside form is a legitimate choice, not history: applying a
            // second form sets the first one aside rather than merging into it, so the picker
            // offers both and the user's pick outranks which row happens to hold Active. A
            // shared form set aside was retracted, and a Pending row is a draft; neither renders.
            const sel = variants.find(v => IsSelectableFormOverride(v) && UUIDsEqual(v.ID, selectedID));
            if (sel) return sel;
            // Selection no longer valid — wipe it so future loads auto-pick.
            this.ClearSelectedVariant(entity.Name);
        }
        return variants.find(v => v.Status === 'Active') ?? null;
    }
}
