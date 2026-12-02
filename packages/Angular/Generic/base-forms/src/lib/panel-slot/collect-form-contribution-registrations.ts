// packages/Angular/Generic/base-forms/src/lib/panel-slot/collect-form-contribution-registrations.ts
import { LogError, type EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { InteractiveFormsEngine, ParseClaimedFieldNames, ParseHiddenFormPanelKeys, type MJEntityFormContributionEntity } from '@memberjunction/core-entities';
import { MJGlobal, SafeJSONParse } from '@memberjunction/global';
import type { FormContributionSpec } from '@memberjunction/interactive-component-types/forms';
import { BaseFormPanel, type FormPanelRegistrationMetadata } from './base-form-panel';
import { ContributionSpecToRegistration, type FormContributionRegistration } from './form-contribution';
import { ForgetHiddenPanelsSettings, HiddenPanelsSetting, WithoutHiddenPanels } from './panel-hides';
import { WithPlacementPreview, type FormPlacementPreview } from './placement-preview';

/**
 * One list of form contributions from two sources:
 *   - compiled `BaseFormPanel` registrations in the ClassFactory (`Source: 'class'`)
 *   - Active, scope-matching `MJ: Entity Form Contributions` rows (`Source: 'metadata'`)
 *
 * Rows come from the `InteractiveFormsEngine` singleton, which holds the rows of the
 * provider that loaded it.
 *
 * Memoized per (provider, entity, user). The memo key also folds in the ClassFactory
 * registration count (lazy-loaded OpenApp modules register late) and an engine
 * version that bumps on every `Contributions$` emission. The whole-form host
 * awaits the resolver — which Configs the engine — before the form mounts, so
 * slots normally see rows on first render; when the engine is cold this kicks a
 * `Config` and returns class registrations, and the emission re-fills the memo.
 */

const MAX_CACHE_ENTRIES = 16;
const cache = new Map<string, FormContributionRegistration[]>();
let engineVersion = 0;
let engineSubscribed = false;

function ensureEngineSubscription(): void {
    if (engineSubscribed) return;
    engineSubscribed = true;
    try {
        InteractiveFormsEngine.Instance.Contributions$.subscribe(() => {
            engineVersion++;
            cache.clear();
        });
    } catch (err) {
        engineSubscribed = false;
        LogError(`CollectFormContributionRegistrations: could not subscribe to Contributions$: ${err instanceof Error ? err.message : String(err)}`);
    }
}

/**
 * Registration count, probed at most once per interval.
 *
 * The count is the memo's invalidation signal for lazily-registered panels, but
 * `GetAllRegistrations` filters every registration in the process (~2,000 in Explorer) and
 * allocates an array. This function sits on the hottest path in the form runtime —
 * `BaseFormComponent.formContext` is a getter bound in dozens of places per form and
 * re-evaluated on every change-detection pass — so probing per call is not affordable.
 * A lazily-loaded module's panels therefore appear within one interval rather than instantly,
 * which is the right trade: module loads are rare, change detection is not.
 */
const CLASS_COUNT_PROBE_INTERVAL_MS = 1000;
let lastClassCount = -1;
let lastClassCountAt = 0;

function currentClassCount(): number {
    const now = Date.now();
    if (lastClassCount < 0 || now - lastClassCountAt >= CLASS_COUNT_PROBE_INTERVAL_MS) {
        lastClassCount = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormPanel).length;
        lastClassCountAt = now;
    }
    return lastClassCount;
}

/**
 * The key a form host asks the class factory's lazy loaders for, to load every chunk that registers a form panel for
 * `entityName` (PR 5, D5-67). Explorer's lazy registry reads a key ending in `:*` as a prefix, so a panel in a lazily
 * loaded chunk is found only when its own registration key is `form-panel:<its metadata entity>:<name>`.
 */
export function FormPanelEntityWildcardKey(entityName: string): string {
    return `form-panel:${entityName}:*`;
}

/**
 * Loads every lazily loaded chunk that registers a form panel for `entityName`, so the form's slots see those panels
 * on their first render. A panel in a lazy chunk otherwise appears only after something else has loaded its chunk: a
 * deep link or a reload of the record showed none. Without a lazy loader (a host outside Explorer) this is a no-op.
 * The registration-count probe is reset afterwards, so the next collection reads the panels the load added.
 */
export async function LoadLazyFormPanels(entityName: string): Promise<void> {
    await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseFormPanel, FormPanelEntityWildcardKey(entityName));
    lastClassCount = -1;
    lastClassCountAt = 0;
}

/** Test seam and escape hatch — drops every memoized list and every remembered hide list. */
export function InvalidateFormContributionRegistrationCache(): void {
    cache.clear();
    ForgetHiddenPanelsSettings();
    lastClassCount = -1;
    lastClassCountAt = 0;
    providerKeys = new WeakMap<IMetadataProvider, string>();
    nextProviderKey = 0;
}

/**
 * Stable per-instance identity for a provider, without assuming it exposes a name
 * or an ID. A WeakMap keeps this from pinning providers in memory.
 */
let providerKeys = new WeakMap<IMetadataProvider, string>();
let nextProviderKey = 0;
function ProviderCacheKey(provider: IMetadataProvider): string {
    let k = providerKeys.get(provider);
    if (!k) {
        k = `p${++nextProviderKey}`;
        providerKeys.set(provider, k);
    }
    return k;
}

/** Compiled `BaseFormPanel` registrations that declare an `entity`. */
export function CollectClassFormPanelRegistrations(): FormContributionRegistration[] {
    return MJGlobal.Instance.ClassFactory.GetAllRegistrationsByMetadata(
        BaseFormPanel,
        (metadata) => {
            if (!metadata) return false;
            const entity = (metadata as Partial<FormPanelRegistrationMetadata>).entity;
            return typeof entity === 'string' && entity.length > 0;
        },
    ).map((reg) => ({
        Priority: reg.Priority,
        Metadata: reg.Metadata as FormPanelRegistrationMetadata,
        Source: 'class' as const,
        Registration: reg,
    }));
}

/** One `MJ: Entity Form Contributions` row as a registration, through {@link ContributionSpecToRegistration}. */
export function MetadataContributionToRegistration(row: MJEntityFormContributionEntity): FormContributionRegistration {
    return {
        ...ContributionSpecToRegistration(row.Entity ?? '', contributionRowSpec(row), row.ComponentID),
        Priority: row.Precedence ?? 0,
        RowID: row.ID,
        Scope: row.Scope,
    };
}

/** The spec a stored row holds. */
function contributionRowSpec(row: MJEntityFormContributionEntity): FormContributionSpec {
    const spec: FormContributionSpec = {
        slot: row.Slot,
        sortKey: row.SortKey ?? 0,
        presentation: row.Presentation,
        title: row.Title ?? row.Name,
        configuration: SafeJSONParse<Record<string, unknown>>(row.Configuration ?? '', false) ?? {},
    };
    if (row.Icon) spec.icon = row.Icon;
    if (row.ContributionKey) spec.contributionKey = row.ContributionKey;
    if (row.RelatedEntity) spec.relatedEntity = row.RelatedEntity;
    if (row.RelatedJoinField) spec.relatedJoinField = row.RelatedJoinField;
    if (row.ReplacesSectionKey) spec.replacesSectionKey = row.ReplacesSectionKey;
    const claimedFields = ParseClaimedFieldNames(row.ReplacesFieldNames);
    if (claimedFields.length > 0) spec.replacesFieldNames = claimedFields;
    const claimedSections = ParseClaimedFieldNames(row.ReplacesSectionKeys);
    if (claimedSections.length > 0) spec.replacesSectionKeys = claimedSections;
    if (row.InSectionKey) spec.inSectionKey = row.InSectionKey;
    if (row.SectionPosition) spec.sectionPosition = row.SectionPosition;
    if (row.Inclusion) spec.inclusion = row.Inclusion;
    if (row.ChromeGroup) spec.chromeGroup = row.ChromeGroup;
    return spec;
}

export interface CollectFormContributionOptions {
    /**
     * Include the panels this user has hidden. Only the drawer wants these, to list them under
     * "Hidden by you" so a hide can be undone; everything that draws the form leaves it false.
     */
    IncludeHidden?: boolean;

    /**
     * The placement dialog's unsaved panel, added to the list. Passed only by a form the
     * dialog renders as its preview.
     */
    Preview?: FormPlacementPreview | null;
}

/**
 * Class registrations plus the rows that apply to (entity, current user).
 * Falls back to class-only when there is no entity or provider (standalone
 * panel composition outside a form).
 */
export function CollectFormContributionRegistrations(
    entity: EntityInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
    options?: CollectFormContributionOptions,
): FormContributionRegistration[] {
    if (!entity || !provider) return CollectClassFormPanelRegistrations();
    return WithPlacementPreview(collectFromSources(entity, provider, options), options?.Preview);
}

/** Class registrations plus applicable rows, memoized. Everything but the preview. */
function collectFromSources(
    entity: EntityInfo,
    provider: IMetadataProvider,
    options: CollectFormContributionOptions | undefined,
): FormContributionRegistration[] {
    ensureEngineSubscription();
    const user = provider.CurrentUser;
    const userID = user?.ID ?? '';
    const roleIDs = (user?.UserRoles ?? []).map((r) => r.RoleID).filter((id): id is string => !!id);
    const classCount = currentClassCount();
    // The provider is part of the key. Every provider reads rows from the one engine
    // instance, but each has its own entity metadata and current user, so one provider's
    // list is never served to another.
    // The user's hidden panels are part of the identity too, so hiding one repaints at once
    // rather than waiting for an unrelated change to clear the memo. The setting itself is
    // remembered until the user's settings change (HiddenPanelsSetting), so this costs no scan.
    const includeHidden = options?.IncludeHidden === true;
    const hiddenSetting = includeHidden ? '' : HiddenPanelsSetting(entity.Name);
    const key = `${ProviderCacheKey(provider)}::${entity.Name}::${userID}::${classCount}::${engineVersion}` +
        `::${includeHidden ? 'all' : hiddenSetting}`;
    const hit = cache.get(key);
    if (hit) return hit;

    // Only past the cache: `GetAllRegistrationsByMetadata` filters every registration in the
    // process and runs a predicate on each. `BaseFormComponent.formContext` calls this getter
    // on every change-detection pass, so paying that scan per pass is precisely the cost this
    // memo exists to remove — it has to sit behind the cache, not in front of it.
    const classRegs = CollectClassFormPanelRegistrations();

    let rows: MJEntityFormContributionEntity[] = [];
    try {
        const engine = InteractiveFormsEngine.Instance;
        if (engine.IsPermissionConstrained) {
            // Expected on deployments where this role has no read on the new entity.
            // Not an error — the idiom used by FormResolverService and ApplicationManager.
            rows = [];
        } else if (engine.Loaded) {
            rows = engine.GetApplicableContributions(entity.ID, userID, roleIDs);
        } else {
            // Kick the load; the Contributions$ subscription above refills the memo when it
            // lands. `.catch` is load-bearing: a rejected Config here would otherwise surface
            // as an unhandled rejection on every entity whose form is opened.
            void engine.Config(false, user ?? undefined, provider).catch((err: unknown) => {
                LogError(`CollectFormContributionRegistrations: engine Config failed: ${err instanceof Error ? err.message : String(err)}`);
            });
        }
    } catch (err) {
        LogError(`CollectFormContributionRegistrations: engine read failed for ${entity.Name}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const all = [...classRegs, ...rows.map(MetadataContributionToRegistration)];
    const merged = includeHidden ? all : WithoutHiddenPanels(all, ParseHiddenFormPanelKeys(hiddenSetting));
    if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, merged);
    return merged;
}
