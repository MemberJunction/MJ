import {
    ApplyFormChromeRules,
    ContributionInclusionFromRules,
    EntityInfo,
    EntityRelationshipInfo,
    ResolveFormLayout,
    ReadRelationshipSortKey,
    ResolveRelatedFormRoles,
    type FormChromeRule,
    type FormInclusion,
    type FormRole,
    type IEntityFormConfiguration,
    type RelatedFormRoleAssignment,
    type RelatedFormRoleCandidate,
    type RelatedFormRoleResolution,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { CreateRelatedEntitySectionKeyResolver } from '../panel-slot/form-contribution';
import { BaseFormPolicy, type FormChromeContext } from './base-form-policy';
import {
    DETAILS_SECTION_KEY,
    DETAILS_SECTION_TITLE,
    MORE_SECTION_KEY,
    HumanizeEntityTitle,
    IsAlwaysMoreSection,
    type FormChromeGroup,
    type FormChromePanelSnapshot,
    type FormChromeSpec,
} from './form-chrome';

/** User override of which sections live in More vs first-class. */
export interface ChromeMembershipOverride {
    moreSectionKeys?: readonly string[];
    firstClassSectionKeys?: readonly string[];
}

export interface ResolveFormChromeInput {
    Entity: EntityInfo;
    Panels: FormChromePanelSnapshot[];
    /** Related-entity schema by entity ID. Built from the active provider. */
    RelatedSchemaByEntityId: ReadonlyMap<string, string>;
    /**
     * Section keys a contribution claimed or replaced. Must not appear in
     * the rail — otherwise a custom Contact Methods widget and the baked
     * grid merge into one group and both show.
     */
    HiddenSectionKeys?: readonly string[];
    /** Persisted user move-in / move-out of More. */
    Membership?: ChromeMembershipOverride | null;
    /**
     * RelatedEntityID (lowercase) → how many EntityRelationships point at
     * that entity. Used as graph in-degree by the smart ranker.
     */
    InboundRelationshipCountByEntityId?: ReadonlyMap<string, number>;
    /**
     * Section keys of registered form contributions (custom widgets). These
     * stay first-class instead of folding into Details, and rank above
     * stock related grids.
     */
    ContributionSectionKeys?: readonly string[];
    /** contribution SectionKey → details | more. Overrides first-class lift. */
    ContributionChromeGroupByKey?: ReadonlyMap<string, 'details' | 'more'>;
    /**
     * L1 inclusion from the winning contribution registration.
     * L3 `ChromeRules` still wins on the same key.
     */
    ContributionInclusionByKey?: ReadonlyMap<string, FormInclusion>;
    /** `sortKey` from the winning registration. Higher = earlier in the lead band. */
    ContributionSortKeyByKey?: ReadonlyMap<string, number>;
    /**
     * Install overlay (L3) from `MJ: Form Chrome Rules`. Empty when the
     * entity is not installed or the parent has no rows.
     */
    ChromeRules?: readonly FormChromeRule[];
    /**
     * When false, do not invent chrome groups for DisplayInForm related
     * that have no baked / contributed panel. Custom forms that set
     * `ShowRelatedEntities: false` use this so leftover More does not
     * appear for grids the template already owns (or chose not to show).
     */
    IncludeUnbakedRelated?: boolean;
    /**
     * Sections known to be empty whose metadata says to hide them or move them
     * to More (`whenEmpty`). Applied AFTER the layout is chosen, so counts
     * arriving never flip accordion ↔ left-nav. Omit / empty = no change.
     */
    EmptySectionBehavior?: ReadonlyMap<string, 'hide' | 'more'>;
}

export interface ResolveFormChromeResult {
    Spec: FormChromeSpec;
    RelatedRoles: RelatedFormRoleResolution;
    PolicyUsed: boolean;
    /**
     * Section keys an inclusion of `None` removed from the form: a relationship ruled `None`
     * (L1 config or an L3 `MJ: Form Chrome Rules` row) and a contribution ruled `None`. These
     * sections are not shown anywhere, so their content must not mount or load data.
     */
    SuppressedSectionKeys: string[];
}

/**
 * Last-wins `BaseFormPolicy` for this entity, or `null` when none is registered.
 */
export function ResolveFormPolicy(entityName: string): BaseFormPolicy | null {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrationsByMetadata(
        BaseFormPolicy,
        (metadata) => {
            if (!metadata) return false;
            const entity = (metadata as { entity?: unknown }).entity;
            return typeof entity === 'string' && entity === entityName;
        },
    );
    if (registrations.length === 0) return null;
    const winner = [...registrations].sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0)).at(-1);
    if (!winner?.SubClass) return null;
    const Ctor = winner.SubClass as new () => BaseFormPolicy;
    return new Ctor();
}

export function BuildRelatedFormRoleCandidates(
    entity: EntityInfo,
    relatedSchemaByEntityId: ReadonlyMap<string, string>,
    inboundCountByRelatedEntityId: ReadonlyMap<string, number> = new Map(),
): RelatedFormRoleCandidate[] {
    return entity.RelatedEntities.map((rel) =>
        toCandidate(rel, relatedSchemaByEntityId, inboundCountByRelatedEntityId),
    );
}

export function ResolveFormChrome(input: ResolveFormChromeInput): ResolveFormChromeResult {
    const formConfig = input.Entity.ConfigurationObject?.UI?.Form ?? null;
    const ranked = ResolveRelatedFormRoles(
        input.Entity.SchemaName,
        formConfig,
        BuildRelatedFormRoleCandidates(
            input.Entity,
            input.RelatedSchemaByEntityId,
            input.InboundRelationshipCountByEntityId,
        ),
    );
    const assignments = ApplyFormChromeRules(
        input.Entity.ID ?? '',
        ranked.Assignments,
        input.ChromeRules ?? [],
    );
    const resolution: RelatedFormRoleResolution = { ...ranked, Assignments: assignments };

    const relatedRoles = mapRelatedRoles(input.Entity, assignments);
    const contributionGroups = applyContributionRules(
        input.Entity.ID ?? '',
        input.ContributionSectionKeys ?? [],
        input.ContributionChromeGroupByKey ?? new Map(),
        input.ContributionInclusionByKey ?? new Map(),
        input.ChromeRules ?? [],
    );
    const hidden = new Set(input.HiddenSectionKeys ?? []);
    for (const key of displayInFormFalseSectionKeys(input.Entity)) hidden.add(key);
    const suppressed = [...new Set([...noneInclusionSectionKeys(input.Entity, assignments), ...contributionGroups.hiddenKeys])];
    for (const key of suppressed) hidden.add(key);
    const visiblePanels = input.Panels.filter((p) => !hidden.has(p.SectionKey));
    const defaultSpec = BuildDefaultChromeSpec(
        visiblePanels,
        relatedRoles,
        formConfig,
        input.ContributionSectionKeys,
        contributionGroups.chromeGroupByKey,
    );
    if (input.IncludeUnbakedRelated !== false) {
        addMissingRelatedGroups(defaultSpec, input.Entity, relatedRoles, hidden);
    }
    applyRelatedDisplayNames(defaultSpec, input.Entity);
    mergeRelatedGroupsByEntity(defaultSpec, input.Entity);
    sortFirstClassRelatedGroups(
        defaultSpec,
        input.Entity,
        assignments,
        input.ContributionSectionKeys,
        contributionGroups.leadKeys,
        input.ContributionSortKeyByKey ?? new Map(),
    );
    ApplyUserChromeMembership(defaultSpec, input.Membership, visiblePanels);

    const policy = ResolveFormPolicy(input.Entity.Name);
    if (policy) {
        const ctx: FormChromeContext = {
            Entity: input.Entity,
            RelatedRoles: resolution,
            Panels: input.Panels,
            PrimarySectionCount: countFirstClass(defaultSpec),
        };
        const decorated = policy.DecorateChrome(defaultSpec, ctx);
        const spec = TakeDecoratedChrome(defaultSpec, decorated ?? defaultSpec);
        ApplyUserChromeMembership(spec, input.Membership, visiblePanels);
        ApplyEmptySectionBehavior(spec, input.EmptySectionBehavior, visiblePanels);
        ApplyFormChromeRuleTitles(spec, input.Entity, input.ChromeRules ?? []);
        return { Spec: spec, RelatedRoles: resolution, PolicyUsed: true, SuppressedSectionKeys: suppressed };
    }

    ApplyEmptySectionBehavior(defaultSpec, input.EmptySectionBehavior, visiblePanels);
    ApplyFormChromeRuleTitles(defaultSpec, input.Entity, input.ChromeRules ?? []);
    return { Spec: defaultSpec, RelatedRoles: resolution, PolicyUsed: false, SuppressedSectionKeys: suppressed };
}

/**
 * Empty-section chrome (`whenEmpty`). `'hide'` removes the section from every
 * group and from More. `'more'` moves a first-class group into More — only when
 * EVERY section in that group is empty-`'more'`, so a merged Bill-To / Ship-To
 * group with rows in one half stays put. Layout is left unchanged. Runs after
 * user membership so a hidden-when-empty section never reappears through a
 * persisted rail order, and after the policy decorate so it cannot be undone.
 */
export function ApplyEmptySectionBehavior(
    spec: FormChromeSpec,
    behavior: ReadonlyMap<string, 'hide' | 'more'> | null | undefined,
    panels: readonly FormChromePanelSnapshot[] = [],
): FormChromeSpec {
    if (!behavior || behavior.size === 0) return spec;
    const hide = new Set([...behavior].filter(([, b]) => b === 'hide').map(([key]) => key));
    const more = new Set(spec.MoreSectionKeys.filter((key) => !hide.has(key)));
    for (const group of spec.Groups) {
        if (group.IsMore) continue;
        group.SectionKeys = group.SectionKeys.filter((key) => !hide.has(key));
        const keys = group.SectionKeys;
        if (keys.length > 0 && keys.every((key) => behavior.get(key) === 'more')) {
            for (const key of keys) more.add(key);
        }
    }
    spec.Groups = spec.Groups.filter((g) => g.IsMore || g.SectionKeys.length > 0);
    spec.MoreSectionKeys = spec.MoreSectionKeys.filter((key) => !hide.has(key));
    return RebuildChromeSpecMembership(spec, [...more], panels);
}

/** Key of the rail group that gathers related sections with no rows (populated-first ordering). */
export const NO_RECORDS_GROUP_KEY = '__mj_form_no_records';

/**
 * The first-class related-entity groups that have no rows, for populated-first ordering.
 *
 * A group counts only when every one of its sections is a related-entity section and every one
 * has a known count of 0; a section with no known count is treated as populated, so a count that
 * never arrives (counting turned off) cannot gather a section with rows. Lead groups, Details,
 * More and the groups in `keep` (the one the user is on) are never gathered.
 */
export function EmptyRelatedGroupKeys(
    spec: FormChromeSpec,
    rowCountOf: (sectionKey: string) => number | undefined,
    keep: ReadonlySet<string> = new Set(),
): string[] {
    return spec.Groups
        .filter((g) => !g.IsMore && !g.IsLead && g.Key !== DETAILS_SECTION_KEY && g.Key !== NO_RECORDS_GROUP_KEY && !keep.has(g.Key))
        .filter((g) => g.SectionKeys.length > 0 && g.SectionKeys.every((key) => spec.RelatedRoles.has(key)))
        .filter((g) => g.SectionKeys.every((key) => rowCountOf(key) === 0))
        .map((g) => g.Key);
}

/**
 * Populated-first related sections: the groups named in `emptyGroupKeys` leave their places and
 * are gathered into one "No records" group after every other first-class group (before More).
 * Every other group keeps its relative order, so the populated related groups now come before
 * the empty ones. The gathered group still shows each section, so a first record can be added
 * from its grid. A spec with none of those groups is returned unchanged.
 */
export function GatherEmptyRelatedGroups(
    spec: FormChromeSpec,
    emptyGroupKeys: ReadonlySet<string>,
    title = 'No records',
): FormChromeSpec {
    const gathered = spec.Groups.filter((g) => !g.IsMore && emptyGroupKeys.has(g.Key));
    if (gathered.length === 0) return spec;
    const kept = spec.Groups.filter((g) => g.IsMore || !emptyGroupKeys.has(g.Key));
    const noRecords: FormChromeGroup = {
        Key: NO_RECORDS_GROUP_KEY,
        Title: title,
        Icon: 'fa-regular fa-folder-open',
        SectionKeys: gathered.flatMap((g) => g.SectionKeys),
        IsMore: false,
    };
    const firstMore = kept.findIndex((g) => g.IsMore);
    const at = firstMore < 0 ? kept.length : firstMore;
    spec.Groups = [...kept.slice(0, at), noRecords, ...kept.slice(at)];
    return spec;
}

/**
 * Policy may rename groups and swap icons. Membership (section keys and
 * More vs first-class) is data — a violating decorate is ignored.
 */
export function TakeDecoratedChrome(base: FormChromeSpec, decorated: FormChromeSpec): FormChromeSpec {
    return sameChromeMembership(base, decorated) ? decorated : base;
}

/**
 * L3 Title overlay. Last Sequence wins. Blank Title is ignored so an
 * incomplete rule cannot wipe DisplayName. Applied after policy decorate
 * so an admin title survives an OpenApp policy rename.
 */
export function ApplyFormChromeRuleTitles(
    spec: FormChromeSpec,
    entity: EntityInfo,
    rules: readonly FormChromeRule[],
): void {
    const parent = (entity.ID ?? '').trim().toLowerCase();
    if (!parent) return;
    const titled = rules
        .filter((rule) => chromeIdsEqual(rule.EntityID, parent) && hasChromeTitle(rule.Title))
        .sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0));
    if (titled.length === 0) return;

    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const keysByRelatedId = new Map<string, string[]>();
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const id = (rel.RelatedEntityID ?? '').trim().toLowerCase();
        if (!id) continue;
        const key = sectionKeyOf(rel);
        const list = keysByRelatedId.get(id) ?? [];
        list.push(key);
        keysByRelatedId.set(id, list);
    }

    const titleByKey = new Map<string, string>(spec.TitleBySectionKey);
    for (const rule of titled) {
        const title = (rule.Title ?? '').trim();
        if (rule.TargetKind === 'Contribution') {
            const key = (rule.ContributionKey ?? '').trim();
            if (key) titleByKey.set(key, title);
            continue;
        }
        const relatedId = (rule.RelatedEntityID ?? '').trim().toLowerCase();
        for (const key of keysByRelatedId.get(relatedId) ?? []) {
            titleByKey.set(key, title);
        }
    }
    if (titleByKey.size === 0) return;

    spec.TitleBySectionKey = titleByKey;
    for (const group of spec.Groups) {
        if (group.IsMore) continue;
        const override = group.SectionKeys
            .map((key) => titleByKey.get(key))
            .find((value): value is string => !!value)
            ?? titleByKey.get(group.Key);
        if (override) group.Title = override;
    }
}

function hasChromeTitle(title: string | null | undefined): boolean {
    return (title ?? '').trim().length > 0;
}

function chromeIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    const left = (a ?? '').trim().toLowerCase();
    const right = (b ?? '').trim().toLowerCase();
    return left.length > 0 && left === right;
}

function sameChromeMembership(a: FormChromeSpec, b: FormChromeSpec): boolean {
    return keyFingerprint(collectSectionKeys(a)) === keyFingerprint(collectSectionKeys(b))
        && keyFingerprint(a.MoreSectionKeys) === keyFingerprint(b.MoreSectionKeys);
}

function collectSectionKeys(spec: FormChromeSpec): string[] {
    return [...spec.Groups.flatMap((g) => g.SectionKeys), ...spec.MoreSectionKeys];
}

function keyFingerprint(keys: readonly string[]): string {
    return [...new Set(keys.filter((k) => !!k))].sort().join('\0');
}

function applyContributionRules(
    parentEntityId: string,
    contributionSectionKeys: readonly string[],
    declared: ReadonlyMap<string, 'details' | 'more'>,
    l1InclusionByKey: ReadonlyMap<string, FormInclusion>,
    rules: readonly FormChromeRule[],
): { chromeGroupByKey: Map<string, 'details' | 'more'>; hiddenKeys: string[]; leadKeys: string[] } {
    const chromeGroupByKey = new Map(declared);
    const hiddenKeys: string[] = [];
    const leadKeys: string[] = [];
    for (const key of contributionSectionKeys) {
        const inclusion = ContributionInclusionFromRules(parentEntityId, key, rules)
            ?? l1InclusionByKey.get(key)
            ?? null;
        applyContributionInclusion(key, inclusion, chromeGroupByKey, hiddenKeys);
        if (isLeadContribution(key, inclusion, chromeGroupByKey)) {
            leadKeys.push(key);
        }
    }
    return { chromeGroupByKey, hiddenKeys, leadKeys };
}

function applyContributionInclusion(
    key: string,
    inclusion: FormInclusion | null,
    chromeGroupByKey: Map<string, 'details' | 'more'>,
    hiddenKeys: string[],
): void {
    if (inclusion == null) return;
    if (inclusion === 'None') {
        hiddenKeys.push(key);
        return;
    }
    if (inclusion === 'More') {
        chromeGroupByKey.set(key, 'more');
    }
    // Primary is its own first-class rail item. Do not fold into Details.
}

function isLeadContribution(
    key: string,
    inclusion: FormInclusion | null,
    chromeGroupByKey: ReadonlyMap<string, 'details' | 'more'>,
): boolean {
    if (inclusion !== 'Primary') return false;
    const pinned = chromeGroupByKey.get(key);
    return pinned !== 'details' && pinned !== 'more';
}

export function BuildDefaultChromeSpec(
    panels: FormChromePanelSnapshot[],
    relatedRoles: ReadonlyMap<string, FormRole>,
    formConfig: IEntityFormConfiguration | null,
    contributionSectionKeys: readonly string[] = [],
    contributionChromeGroupByKey: ReadonlyMap<string, 'details' | 'more'> = new Map(),
): FormChromeSpec {
    const moreKeys: string[] = [];
    const fieldKeys: string[] = [];
    const relatedGroups: FormChromeGroup[] = [];
    const contributions = new Set(contributionSectionKeys);

    for (const panel of panels) {
        if (!panel.SectionKey) continue;
        if (IsAlwaysMoreSection(panel.SectionKey, panel.SectionName)) {
            moreKeys.push(panel.SectionKey);
            continue;
        }
        const pinned = contributionChromeGroupByKey.get(panel.SectionKey);
        if (pinned === 'details') {
            fieldKeys.push(panel.SectionKey);
            continue;
        }
        if (pinned === 'more') {
            moreKeys.push(panel.SectionKey);
            continue;
        }
        if (panel.Variant === 'related-entity' || contributions.has(panel.SectionKey)) {
            if (relatedRoles.get(panel.SectionKey) === 'Detail') {
                moreKeys.push(panel.SectionKey);
                continue;
            }
            relatedGroups.push(relatedGroupFromPanel(panel));
            continue;
        }
        fieldKeys.push(panel.SectionKey);
    }

    const groups: FormChromeGroup[] = [];
    if (fieldKeys.length > 0) {
        const firstField = panels.find((p) => p.SectionKey === fieldKeys[0]);
        groups.push({
            Key: DETAILS_SECTION_KEY,
            Title: DETAILS_SECTION_TITLE,
            Icon: firstField?.Icon?.trim() || 'fa-solid fa-id-card',
            SectionKeys: fieldKeys,
            IsMore: false,
        });
    }
    groups.push(...MergeChromeGroupsByTitle(relatedGroups));
    appendMoreGroup(groups, moreKeys);

    const nonMoreGroupCount = groups.filter((g) => !g.IsMore).length;
    const layout = ResolveFormLayout(formConfig, nonMoreGroupCount);
    return {
        Layout: layout,
        Groups: groups,
        RelatedRoles: relatedRoles,
        MoreSectionKeys: moreKeys,
    };
}

function relatedRailIcon(rel: EntityRelationshipInfo): string {
    if (rel.DisplayIconType === 'Custom' && rel.DisplayIcon?.trim()) {
        return rel.DisplayIcon.trim();
    }
    if (rel.DisplayIcon?.trim()) return rel.DisplayIcon.trim();
    return 'fa-solid fa-table';
}

function relatedGroupFromPanel(panel: FormChromePanelSnapshot): FormChromeGroup {
    return {
        Key: panel.SectionKey,
        Title: HumanizeEntityTitle(panel.SectionName || panel.SectionKey),
        Icon: panel.Icon?.trim() || 'fa-solid fa-table',
        SectionKeys: [panel.SectionKey],
        IsMore: false,
    };
}

/** First SectionKey index in a user order; used to sort rail groups. */
export function ChromeGroupOrderIndex(group: FormChromeGroup, sectionOrder: readonly string[]): number {
    let min = Number.MAX_SAFE_INTEGER;
    for (const key of group.SectionKeys) {
        const index = sectionOrder.indexOf(key);
        if (index >= 0 && index < min) min = index;
    }
    return min;
}

/**
 * Layer a (possibly incomplete) user ranking on the current default rail.
 * Keys the user ranked keep that relative order. Keys they never ranked
 * (Overview, a new related grid) stay in their default slots instead of
 * falling to the end — `form.sections` does not list slot-mounted leads.
 */
export function OverlayChromeSectionOrder(
    defaultOrder: readonly string[],
    userOrder: readonly string[],
): string[] {
    if (userOrder.length === 0) return [...defaultOrder];
    const defaultSet = new Set(defaultOrder);
    const userSet = new Set(userOrder);
    const result = userOrder.filter((key) => defaultSet.has(key));
    for (let i = 0; i < defaultOrder.length; i++) {
        const key = defaultOrder[i];
        if (userSet.has(key)) continue;
        let insertAt = 0;
        for (let j = i - 1; j >= 0; j--) {
            const idx = result.indexOf(defaultOrder[j]);
            if (idx >= 0) {
                insertAt = idx + 1;
                break;
            }
        }
        result.splice(insertAt, 0, key);
    }
    return result;
}

/** Reorder More children from a persisted section-key order. */
export function OrderMoreSectionKeys(
    moreKeys: readonly string[],
    sectionOrder: readonly string[],
): string[] {
    return OverlayChromeSectionOrder(moreKeys, sectionOrder);
}

/**
 * Keep the first-class rail order from the previous spec when chrome
 * re-resolves (slot mount, grid load, contribution key appearing).
 * Clicking a rail item must not reshuffle the list.
 * New related groups append. New lead contributions (Overview) insert
 * into the lead band before Details. More stays last.
 * User drag still wins via {@link OrderChromeGroups}.
 */
export function StabilizeFirstClassGroupOrder(
    previous: FormChromeSpec | null | undefined,
    next: FormChromeSpec,
): FormChromeSpec {
    if (!previous || previous.Groups.length === 0) return next;
    const details = next.Groups.filter((g) => g.Key === DETAILS_SECTION_KEY);
    const more = next.Groups.filter((g) => g.IsMore);
    const leads = next.Groups.filter((g) => !g.IsMore && !!g.IsLead && g.Key !== DETAILS_SECTION_KEY);
    const related = next.Groups.filter((g) => !g.IsMore && !g.IsLead && g.Key !== DETAILS_SECTION_KEY);
    if (leads.length === 0 && related.length === 0) return next;

    const used = new Set<string>();
    const orderedLeads: FormChromeGroup[] = [];
    const orderedRelated: FormChromeGroup[] = [];
    const take = (bucket: FormChromeGroup[], group: FormChromeGroup | undefined): void => {
        if (!group || used.has(group.Key)) return;
        used.add(group.Key);
        bucket.push(group);
    };
    const matchIn = (pool: FormChromeGroup[], prev: FormChromeGroup): FormChromeGroup | undefined => {
        const prevTitle = prev.Title.trim().toLowerCase();
        const prevKeys = new Set(prev.SectionKeys);
        return pool.find((g) => g.Key === prev.Key)
            ?? pool.find((g) => g.SectionKeys.some((key) => prevKeys.has(key)))
            ?? pool.find((g) => g.Title.trim().toLowerCase() === prevTitle);
    };

    for (const prev of previous.Groups) {
        if (prev.IsMore || prev.Key === DETAILS_SECTION_KEY) continue;
        take(orderedLeads, matchIn(leads, prev));
        take(orderedRelated, matchIn(related, prev));
    }
    for (const group of leads) {
        take(orderedLeads, group);
    }
    for (const group of related) {
        take(orderedRelated, group);
    }
    next.Groups = [...orderedLeads, ...details, ...orderedRelated, ...more];
    return next;
}

/** Reorder first-class rail groups from a persisted section-key order. More stays last. */
export function OrderChromeGroups(
    groups: readonly FormChromeGroup[],
    sectionOrder: readonly string[],
): FormChromeGroup[] {
    if (sectionOrder.length === 0) return [...groups];
    const more = groups.filter((g) => g.IsMore);
    const rest = groups.filter((g) => !g.IsMore);
    const defaultKeys = rest.flatMap((g) => g.SectionKeys);
    const overlaid = OverlayChromeSectionOrder(defaultKeys, sectionOrder);
    rest.sort((a, b) => {
        const ai = ChromeGroupOrderIndex(a, overlaid);
        const bi = ChromeGroupOrderIndex(b, overlaid);
        return ai - bi;
    });
    return [...rest, ...more];
}

/**
 * Move every SectionKey of `dragged` as a block in front of `target`
 * inside a section-order list. Used by left-nav rail drag/drop.
 */
export function MoveChromeGroupInSectionOrder(
    sectionOrder: readonly string[],
    dragged: FormChromeGroup,
    target: FormChromeGroup,
): string[] {
    const draggedKeys = new Set(dragged.SectionKeys);
    const without = sectionOrder.filter((key) => !draggedKeys.has(key));
    const insertAt = without.findIndex((key) => target.SectionKeys.includes(key));
    const next = [...without];
    const at = insertAt >= 0 ? insertAt : next.length;
    next.splice(at, 0, ...dragged.SectionKeys);
    return next;
}

/** Collapse rail items that share a humanized title (From/To Relationships). */
export function MergeChromeGroupsByTitle(groups: FormChromeGroup[]): FormChromeGroup[] {
    const merged: FormChromeGroup[] = [];
    const byTitle = new Map<string, FormChromeGroup>();
    for (const group of groups) {
        const titleKey = group.Title.trim().toLowerCase();
        const existing = byTitle.get(titleKey);
        if (!existing) {
            const copy: FormChromeGroup = { ...group, SectionKeys: [...group.SectionKeys] };
            byTitle.set(titleKey, copy);
            merged.push(copy);
            continue;
        }
        for (const key of group.SectionKeys) {
            if (!existing.SectionKeys.includes(key)) {
                existing.SectionKeys.push(key);
            }
        }
    }
    return merged;
}

/**
 * Apply a persisted user membership (move in/out of More) onto a spec
 * in place. Always-more sections (System Metadata) cannot leave More.
 */
export function ApplyUserChromeMembership(
    spec: FormChromeSpec,
    override: ChromeMembershipOverride | null | undefined,
    panels: readonly FormChromePanelSnapshot[] = [],
): FormChromeSpec {
    if (!override) return spec;
    const userMore = override.moreSectionKeys ?? [];
    const userFirst = override.firstClassSectionKeys ?? [];
    if (userMore.length === 0 && userFirst.length === 0) return spec;

    const more = new Set(spec.MoreSectionKeys);
    for (const key of userMore) {
        if (key) more.add(key);
    }
    const panelByKey = new Map(panels.map((p) => [p.SectionKey, p]));
    for (const key of userFirst) {
        if (!key) continue;
        const panel = panelByKey.get(key);
        if (!IsAlwaysMoreSection(key, panel?.SectionName)) {
            more.delete(key);
        }
    }
    for (const panel of panels) {
        if (IsAlwaysMoreSection(panel.SectionKey, panel.SectionName)) {
            more.add(panel.SectionKey);
        }
    }
    for (const key of spec.MoreSectionKeys) {
        if (IsAlwaysMoreSection(key)) more.add(key);
    }

    return RebuildChromeSpecMembership(spec, [...more], panels);
}

/** Rebuild Groups / MoreSectionKeys after membership changes. Layout is unchanged. */
export function RebuildChromeSpecMembership(
    spec: FormChromeSpec,
    moreKeys: readonly string[],
    panels: readonly FormChromePanelSnapshot[] = [],
): FormChromeSpec {
    const moreSet = new Set(moreKeys);
    const panelByKey = new Map(panels.map((p) => [p.SectionKey, p]));
    const groups: FormChromeGroup[] = [];

    for (const group of spec.Groups) {
        if (group.IsMore) continue;
        const stay = group.SectionKeys.filter((key) => !moreSet.has(key));
        if (stay.length === 0) continue;
        groups.push({ ...group, SectionKeys: stay });
    }

    const firstClass = new Set(groups.flatMap((g) => g.SectionKeys));
    const allKnown = new Set<string>([
        ...spec.Groups.flatMap((g) => g.SectionKeys),
        ...spec.MoreSectionKeys,
        ...moreKeys,
    ]);
    for (const key of allKnown) {
        if (!key || moreSet.has(key) || firstClass.has(key)) continue;
        const panel = panelByKey.get(key);
        groups.push({
            Key: key,
            Title: HumanizeEntityTitle(panel?.SectionName || key),
            Icon: panel?.Icon?.trim() || 'fa-solid fa-table',
            SectionKeys: [key],
            IsMore: false,
        });
        firstClass.add(key);
    }

    appendMoreGroup(groups, [...moreSet]);
    spec.Groups = groups;
    spec.MoreSectionKeys = [...moreSet];
    return spec;
}

/** Prefer EntityRelationship.DisplayName on single-key related groups. */
function applyRelatedDisplayNames(spec: FormChromeSpec, entity: EntityInfo): void {
    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const name = rel.DisplayName?.trim();
        if (!name) continue;
        const sectionKey = sectionKeyOf(rel);
        const group = spec.Groups.find((g) => !g.IsMore && g.SectionKeys.length === 1 && g.SectionKeys[0] === sectionKey);
        if (group) group.Title = name;
    }
}

function appendMoreGroup(groups: FormChromeGroup[], moreKeys: string[]): void {
    if (moreKeys.length === 0) return;
    const existing = groups.find((g) => g.IsMore);
    if (existing) {
        existing.SectionKeys = moreKeys;
        return;
    }
    groups.push({
        Key: MORE_SECTION_KEY,
        Title: 'More',
        Icon: 'fa-solid fa-ellipsis',
        SectionKeys: moreKeys,
        IsMore: true,
    });
}

function mapRelatedRoles(
    entity: EntityInfo,
    assignments: readonly RelatedFormRoleAssignment[],
): Map<string, FormRole> {
    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const byId = new Map(assignments.map((a) => [a.RelationshipID.toLowerCase(), a]));
    const roles = new Map<string, FormRole>();
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const assignment = byId.get((rel.ID ?? '').toLowerCase());
        if (!assignment) continue;
        const sectionKey = sectionKeyOf(rel);
        roles.set(sectionKey, assignment.Role);
    }
    return roles;
}

function toCandidate(
    rel: EntityRelationshipInfo,
    relatedSchemaByEntityId: ReadonlyMap<string, string>,
    inboundCountByRelatedEntityId: ReadonlyMap<string, number> = new Map(),
): RelatedFormRoleCandidate {
    const relatedId = rel.RelatedEntityID ?? '';
    const schema = relatedSchemaByEntityId.get(relatedId.toLowerCase())
        ?? relatedSchemaByEntityId.get(relatedId)
        ?? '';
    const inbound = inboundCountByRelatedEntityId.get(relatedId.toLowerCase())
        ?? inboundCountByRelatedEntityId.get(relatedId);
    return {
        ID: rel.ID,
        RelatedEntity: rel.RelatedEntity,
        RelatedEntityID: rel.RelatedEntityID,
        RelatedEntityJoinField: rel.RelatedEntityJoinField,
        RelatedEntitySchemaName: schema,
        DisplayInForm: rel.DisplayInForm,
        DisplayLocation: rel.DisplayLocation,
        DisplayComponentID: rel.DisplayComponentID,
        RelatedRecordCollection: rel.RelatedRecordCollection,
        JoinView: rel.JoinView,
        Type: rel.Type,
        Sequence: rel.Sequence,
        Configuration: rel.Configuration,
        InboundRelationshipCount: inbound,
    };
}

/** First-class rail: lead contributions, then Details, then related by Primary/score. */
function sortFirstClassRelatedGroups(
    spec: FormChromeSpec,
    entity: EntityInfo,
    assignments: readonly RelatedFormRoleAssignment[],
    contributionSectionKeys: readonly string[] = [],
    leadKeys: readonly string[] = [],
    sortKeyByKey: ReadonlyMap<string, number> = new Map(),
): void {
    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const byId = new Map(assignments.map((a) => [a.RelationshipID.toLowerCase(), a]));
    const scoreByKey = new Map<string, number>();
    const explicitPrimary = new Set<string>();
    const contrib = new Set(contributionSectionKeys);
    const leadSet = new Set(leadKeys);
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const assignment = byId.get((rel.ID ?? '').toLowerCase());
        if (!assignment) continue;
        const key = sectionKeyOf(rel);
        const current = scoreByKey.get(key);
        scoreByKey.set(key, current == null ? assignment.Score : Math.max(current, assignment.Score));
        if (assignment.Reason === 'explicit-primary') explicitPrimary.add(key);
    }
    for (const key of contrib) {
        scoreByKey.set(key, (scoreByKey.get(key) ?? 0) + 150);
    }

    const details = spec.Groups.filter((g) => g.Key === DETAILS_SECTION_KEY);
    const more = spec.Groups.filter((g) => g.IsMore);
    const firstClass = spec.Groups.filter((g) => !g.IsMore && g.Key !== DETAILS_SECTION_KEY);
    const leads: FormChromeGroup[] = [];
    const related: FormChromeGroup[] = [];
    for (const group of firstClass) {
        if (group.SectionKeys.some((key) => leadSet.has(key))) {
            group.IsLead = true;
            leads.push(group);
        } else {
            related.push(group);
        }
    }
    const combinedSort = mergeRelatedSortKeys(entity, displayInForm, sortKeyByKey);
    leads.sort((a, b) => groupSortKey(b, combinedSort) - groupSortKey(a, combinedSort));
    related.sort((a, b) => {
        const aSort = groupSortKey(a, combinedSort);
        const bSort = groupSortKey(b, combinedSort);
        if (aSort !== bSort) return bSort - aSort;
        const aExplicit = a.SectionKeys.some((key) => explicitPrimary.has(key));
        const bExplicit = b.SectionKeys.some((key) => explicitPrimary.has(key));
        if (aExplicit !== bExplicit) return aExplicit ? -1 : 1;
        return groupScore(b, scoreByKey) - groupScore(a, scoreByKey);
    });
    spec.Groups = [...leads, ...details, ...related, ...more];
}

function mergeRelatedSortKeys(
    entity: EntityInfo,
    displayInForm: readonly EntityRelationshipInfo[],
    contributionSortKeyByKey: ReadonlyMap<string, number>,
): Map<string, number> {
    const merged = new Map(contributionSortKeyByKey);
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const sort = ReadRelationshipSortKey(rel.Configuration);
        if (sort == null) continue;
        const key = sectionKeyOf(rel);
        const current = merged.get(key);
        merged.set(key, current == null ? sort : Math.max(current, sort));
    }
    return merged;
}

function groupSortKey(group: FormChromeGroup, sortKeyByKey: ReadonlyMap<string, number>): number {
    let max = Number.NEGATIVE_INFINITY;
    for (const key of group.SectionKeys) {
        const value = sortKeyByKey.get(key);
        if (value != null && value > max) max = value;
    }
    return max === Number.NEGATIVE_INFINITY ? 0 : max;
}

function noneInclusionSectionKeys(
    entity: EntityInfo,
    assignments: readonly RelatedFormRoleAssignment[],
): string[] {
    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const noneIds = new Set(
        assignments.filter((a) => a.Inclusion === 'None').map((a) => a.RelationshipID.toLowerCase()),
    );
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    return displayInForm
        .filter((rel) => noneIds.has((rel.ID ?? '').toLowerCase()))
        .map((rel) => sectionKeyOf(rel));
}

function displayInFormFalseSectionKeys(entity: EntityInfo): string[] {
    const all = entity.RelatedEntities ?? [];
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(all);
    return all
        .filter((rel) => !rel.DisplayInForm)
        .map((rel) => sectionKeyOf(rel));
}

/**
 * Collapse first-class groups that are the same related entity on different
 * join fields (Bill-To Orders + Ship-To Orders → one Orders rail item).
 */
function mergeRelatedGroupsByEntity(spec: FormChromeSpec, entity: EntityInfo): void {
    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const entityIdByKey = new Map<string, string>();
    const titleByEntityId = new Map<string, string>();
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const key = sectionKeyOf(rel);
        const id = (rel.RelatedEntityID ?? '').toLowerCase();
        if (!id) continue;
        entityIdByKey.set(key, id);
        const named = rel.DisplayName?.trim();
        if (named) titleByEntityId.set(id, named);
        else if (!titleByEntityId.has(id)) {
            titleByEntityId.set(id, HumanizeEntityTitle(rel.RelatedEntity));
        }
    }

    const details = spec.Groups.filter((g) => g.Key === DETAILS_SECTION_KEY);
    const more = spec.Groups.filter((g) => g.IsMore);
    const related = spec.Groups.filter((g) => !g.IsMore && g.Key !== DETAILS_SECTION_KEY);
    const merged: FormChromeGroup[] = [];
    const byEntity = new Map<string, FormChromeGroup>();

    for (const group of related) {
        const entityId = group.SectionKeys
            .map((key) => entityIdByKey.get(key))
            .find((id): id is string => !!id);
        if (!entityId) {
            merged.push(group);
            continue;
        }
        const existing = byEntity.get(entityId);
        if (!existing) {
            const copy: FormChromeGroup = {
                ...group,
                Title: titleByEntityId.get(entityId) || group.Title,
                SectionKeys: [...group.SectionKeys],
            };
            byEntity.set(entityId, copy);
            merged.push(copy);
            continue;
        }
        for (const key of group.SectionKeys) {
            if (!existing.SectionKeys.includes(key)) existing.SectionKeys.push(key);
        }
        const preferred = titleByEntityId.get(entityId);
        if (preferred) existing.Title = preferred;
    }

    spec.Groups = [...details, ...merged, ...more];
}

function groupScore(group: FormChromeGroup, scoreByKey: ReadonlyMap<string, number>): number {
    let max = Number.NEGATIVE_INFINITY;
    for (const key of group.SectionKeys) {
        const score = scoreByKey.get(key);
        if (score != null && score > max) max = score;
    }
    return max === Number.NEGATIVE_INFINITY ? 0 : max;
}

function addMissingRelatedGroups(
    spec: FormChromeSpec,
    entity: EntityInfo,
    relatedRoles: ReadonlyMap<string, FormRole>,
    hiddenSectionKeys: ReadonlySet<string> = new Set(),
): void {
    const displayInForm = entity.RelatedEntities.filter((rel) => rel.DisplayInForm);
    const known = new Set<string>([
        ...spec.Groups.flatMap((g) => g.SectionKeys),
        ...spec.MoreSectionKeys,
        ...hiddenSectionKeys,
    ]);

    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const sectionKey = sectionKeyOf(rel);
        if (known.has(sectionKey) || hiddenSectionKeys.has(sectionKey)) continue;
        const role = relatedRoles.get(sectionKey);
        if (role === 'Detail') {
            spec.MoreSectionKeys.push(sectionKey);
            known.add(sectionKey);
            continue;
        }
        if (role === 'Primary') {
            const title = HumanizeEntityTitle(rel.DisplayName?.trim() || rel.RelatedEntity);
            const existing = spec.Groups.find(
                (g) => !g.IsMore && g.Title.trim().toLowerCase() === title.toLowerCase(),
            );
            if (existing) {
                existing.SectionKeys.push(sectionKey);
            } else {
                spec.Groups.push({
                    Key: sectionKey,
                    Title: title,
                    Icon: relatedRailIcon(rel),
                    SectionKeys: [sectionKey],
                    IsMore: false,
                });
            }
            known.add(sectionKey);
        }
    }

    appendMoreGroup(spec.Groups, spec.MoreSectionKeys);

    const nonMoreGroupCount = spec.Groups.filter((g) => !g.IsMore).length;
    spec.Layout = ResolveFormLayout(entity.ConfigurationObject?.UI?.Form ?? null, nonMoreGroupCount);
}

/** Input for {@link ResolveInitialChromeActiveGroupKey}. */
export interface ResolveInitialChromeActiveGroupInput {
    Groups: readonly FormChromeGroup[];
    MoreSectionKeys: readonly string[];
    IsSaved: boolean | null | undefined;
    PersistedActiveGroupKey?: string | null;
    UnsavedLeadGroupKey?: string | null;
    CurrentActiveGroupKey?: string | null;
    UserSelectedActiveGroup?: boolean;
}

/**
 * Resolves the initial active left-nav rail group key.
 *
 * - User's explicit tab click in the current session stays selected when still valid.
 * - Saved records (`IsSaved === true`) honor a valid persisted `activeGroup` first, otherwise open
 *   on the Lead group (`IsLead === true`) when present, falling back to the first non-More group.
 * - Unsaved new records (`!IsSaved`) honor an explicit `UnsavedLeadGroupKey` first, otherwise focus
 *   `DETAILS_SECTION_KEY` when the first group is Lead (`IsLead === true`) and Details exists,
 *   falling back to the current or first non-More group.
 */
export function ResolveInitialChromeActiveGroupKey(
    input: ResolveInitialChromeActiveGroupInput,
): string | null {
    const firstClass = input.Groups.filter((g) => !g.IsMore);
    const isValid = (key: string | null | undefined): key is string =>
        !!key && (firstClass.some((g) => g.Key === key) || input.MoreSectionKeys.includes(key));

    if (input.UserSelectedActiveGroup && isValid(input.CurrentActiveGroupKey)) {
        return input.CurrentActiveGroupKey;
    }

    if (input.IsSaved === true) {
        if (isValid(input.PersistedActiveGroupKey)) {
            return input.PersistedActiveGroupKey;
        }
        const leadGroup = firstClass.find((g) => g.IsLead === true);
        if (leadGroup) {
            return leadGroup.Key;
        }
        if (isValid(input.CurrentActiveGroupKey)) {
            return input.CurrentActiveGroupKey;
        }
        return firstClass[0]?.Key ?? input.MoreSectionKeys[0] ?? null;
    }

    if (isValid(input.UnsavedLeadGroupKey)) {
        return input.UnsavedLeadGroupKey;
    }
    if (firstClass[0]?.IsLead === true && firstClass.some((g) => g.Key === DETAILS_SECTION_KEY)) {
        return DETAILS_SECTION_KEY;
    }
    if (isValid(input.CurrentActiveGroupKey)) {
        return input.CurrentActiveGroupKey;
    }
    return firstClass[0]?.Key ?? input.MoreSectionKeys[0] ?? null;
}

function countFirstClass(spec: FormChromeSpec): number {
    return spec.Groups.length;
}
