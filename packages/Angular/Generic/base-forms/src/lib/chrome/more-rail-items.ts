/**
 * Left-rail "More" display-name resolution, domain extraction, ordering,
 * grouping, filtering, and empty-section handling.
 *
 * Pure functions (no Angular, no DOM, no I/O) so every priority tier and UX
 * invariant is directly unit-tested and shared across the desktop rail, phone
 * section sheet, section manager, and toolbar section search.
 */
import type { EntityInfo, EntityRelationshipInfo, IMetadataProvider } from '@memberjunction/core';
import {
    CreateRelatedEntitySectionKeyResolver,
    type FormContributionRegistration,
} from '../panel-slot/form-contribution';
import {
    HumanizeEntityTitle,
    IsAlwaysMoreSection,
    type FormChromeGroup,
    type FormChromePanelSnapshot,
} from './form-chrome';
import { OrderMoreSectionKeys } from './resolve-form-chrome';

/** Minimum non-always-more item count before domain sub-headers group the More list. */
export const MORE_RAIL_GROUPING_THRESHOLD = 6; // Below 6 items a flat list scans faster than domain sub-headers

/** Minimum total More item count before the inline quick-filter and Hide-empty toggle render. */
export const MORE_RAIL_FILTER_THRESHOLD = 6; // Keeps short More lists visually lightweight without extra filter chrome

const DEFAULT_RELATED_ICON = 'fa-solid fa-table';
const DEFAULT_UTILITY_ICON = 'fa-solid fa-circle-info';
const GENERIC_PANEL_DEFAULT_ICONS = new Set(['fa fa-folder', 'fa-solid fa-folder', 'fa-regular fa-folder']);
const GENERIC_SCHEMA_NAMES = new Set(['dbo', 'public']);
const OTHER_DOMAIN_LABEL = 'Other';
const POPULATED_GROUP_LABEL = 'With Records';

const UPPERCASE_ACRONYMS = new Set([
    'id', 'ids', 'ai', 'api', 'apis', 'url', 'urls', 'sql', 'ui', 'ux',
    'crm', 'sla', 'kpi', 'sso', 'sms', 'pdf', 'json', 'xml', 'html',
    'http', 'https', 'uuid', 'ip', 'sku', 'isa', 'erp', 'hr', 'it',
]);

/** Minimal panel shape needed to resolve a section's display name and icon. */
export interface MoreRailPanelSource {
    SectionKey: string;
    SectionName?: string;
    Icon?: string;
    Variant?: string;
}

/** Enriched More rail item with resolved display metadata, domain, tooltip, and count state. */
export interface MoreRailItem extends FormChromeGroup {
    /** Clean domain / app label (e.g. "Contact Center", "Marketplace", "Tasks"), or '' if none. */
    Domain: string;
    /** Full hover tooltip (e.g. "Contact Center · Caller Credentials", or full Title). */
    Tooltip: string;
    /** Known row count for this section, or undefined when not loaded / not applicable. */
    RowCount: number | undefined;
    /** True when the section's row count is known to be 0 (never true for always-more utility sections). */
    IsKnownEmpty: boolean;
    /** True for audit / utility sections (e.g. System Metadata) pinned to the bottom of More. */
    IsAlwaysMore: boolean;
    /** Underlying related entity name when backed by a relationship or related contribution. */
    RelatedEntityName?: string;
}

/** One visual band inside the expanded More rail tree. */
export interface MoreRailSectionGroup {
    /** Stable key for Angular `@for` tracking. */
    Key: string;
    /** Optional compact sub-header label (null for flat lists and the bottom always-more band). */
    Label: string | null;
    /** True when a subtle hairline divider should appear above this band. */
    HasDividerBefore: boolean;
    /** Ordered items rendered inside this band. */
    Items: MoreRailItem[];
}

/** Fully organized More rail view-model for the expanded desktop tree. */
export interface OrganizedMoreRail {
    /** All resolved items in canonical display order before inline filter / hide-empty. */
    AllItems: MoreRailItem[];
    /** Visible bands after applying inline filter and Hide-empty toggle. */
    Groups: MoreRailSectionGroup[];
    /** Total number of visible items across all bands. */
    VisibleCount: number;
    /** True when the inline quick-filter input should render. */
    ShowFilter: boolean;
    /** Count of known-empty non-active, non-always-more items available to hide or reveal. */
    EmptyCount: number;
    /** True when the Hide/Show empty toggle should render. */
    ShowEmptyToggle: boolean;
    /** True when a non-empty inline filter matched zero visible items. */
    HasNoFilterMatches: boolean;
}

/** Input for {@link ResolveMoreRailItem}. */
export interface ResolveMoreRailItemInput {
    SectionKey: string;
    /** L3 admin rule Title override (`FormChromeSpec.TitleBySectionKey`). */
    TitleOverride?: string | null;
    /** Projected `@ContentChildren` panel matching `SectionKey`, if any. */
    ProjectedPanel?: MoreRailPanelSource | null;
    /** Live DOM panel snapshot (slot-mounted or stock-grid panel), if any. */
    DomPanel?: FormChromePanelSnapshot | null;
    /** Winning contribution registration matching `SectionKey`, if any. */
    Contribution?: FormContributionRegistration | null;
    /** Matching `EntityRelationshipInfo` for this section key, if any. */
    Relationship?: EntityRelationshipInfo | null;
    /** Metadata provider for looking up related `EntityInfo` by ID or Name. */
    Provider?: Pick<IMetadataProvider, 'EntityByID' | 'EntityByName'> | null;
    /** Known row count for this section, if available. */
    RowCount?: number | undefined;
}

/** Options for {@link OrderMoreRailItems}. */
export interface OrderMoreRailOptions {
    /** True when the user has saved a custom section order. */
    HasCustomOrder: boolean;
    /** User's custom section order keys (used only when `HasCustomOrder` is true). */
    CustomSectionOrder?: readonly string[];
}

/** Input for {@link OrganizeMoreRailItems}. */
export interface OrganizeMoreRailInput {
    Items: readonly MoreRailItem[];
    HasCustomOrder: boolean;
    CustomSectionOrder?: readonly string[];
    InlineFilter?: string;
    HideEmpty?: boolean;
    ActiveGroupKey?: string | null;
}

/**
 * Fallback humanizer for raw internal section keys (`deal-team` → `Deal Team`,
 * `fooBarBaz` → `Foo Bar Baz`, `user_profile_id` → `User Profile ID`,
 * `APIKeys` → `API Keys`). Never returns raw kebab-case, snake_case, or camelCase.
 */
export function HumanizeSectionKey(key: string): string {
    const stripped = HumanizeEntityTitle((key ?? '').trim());
    if (!stripped) return '';
    const words = splitSectionKeyWords(stripped);
    if (words.length === 0) return stripped;
    return words.map((word) => formatHumanWord(word)).join(' ');
}

/**
 * Extracts a clean Domain / App label from a schema name or entity prefix
 * (`MJ_BizApps_ContactCenter` → `Contact Center`, `MJ_BizApps_Tasks` → `Tasks`,
 * `__mj` → `System`, `dbo` → `''`).
 */
export function ExtractDomainLabel(schemaOrEntityName: string | null | undefined): string {
    const raw = (schemaOrEntityName ?? '').trim();
    if (!raw) return '';
    const prefix = extractColonPrefix(raw);
    const candidate = prefix ?? raw;
    const lower = candidate.toLowerCase();
    if (GENERIC_SCHEMA_NAMES.has(lower)) return '';
    if (lower === '__mj' || lower === 'mj') return 'System';
    const stripped = candidate
        .replace(/^(?:_{0,2}mj_)?bizapps_/i, '')
        .replace(/^_{0,2}mj_/i, '')
        .replace(/^_+/, '')
        .trim();
    if (!stripped) return lower.includes('mj') ? 'System' : '';
    if (GENERIC_SCHEMA_NAMES.has(stripped.toLowerCase())) return '';
    return HumanizeSectionKey(stripped);
}

/**
 * Resolves a clean Domain / App label from an entity's full name prefix first
 * (e.g. `MJ_BizApps_ContactCenter: Caller Credentials` → `Contact Center`),
 * falling back to its SQL `SchemaName` (e.g. `contact_center` → `Contact Center`).
 */
export function ResolveEntityDomain(
    entityName: string | null | undefined,
    schemaName?: string | null,
): string {
    const prefix = extractColonPrefix((entityName ?? '').trim());
    if (prefix) {
        const fromPrefix = ExtractDomainLabel(prefix);
        if (fromPrefix && fromPrefix !== 'System') return fromPrefix;
        const fromSchema = ExtractDomainLabel(schemaName);
        return fromSchema || fromPrefix;
    }
    return ExtractDomainLabel(schemaName);
}

/**
 * Formats the hover tooltip for a More rail item. Includes `"Domain · Title"`
 * when a domain is known and not already duplicated in the title.
 */
export function FormatMoreRailTooltip(title: string, domain: string): string {
    const cleanTitle = (title ?? '').trim();
    const cleanDomain = (domain ?? '').trim();
    if (!cleanDomain) return cleanTitle;
    if (!cleanTitle) return cleanDomain;
    const titleLower = cleanTitle.toLowerCase();
    const domainLower = cleanDomain.toLowerCase();
    if (titleLower === domainLower || titleLower.startsWith(`${domainLower} `) || titleLower.startsWith(`${domainLower}:`)) {
        return cleanTitle;
    }
    return `${cleanDomain} · ${cleanTitle}`;
}

/**
 * Indexes `EntityInfo.RelatedEntities` by CodeGen / form section key.
 * Indexes `DisplayInForm` relationships first (matching `ResolveFormChrome` and
 * CodeGen's peer set), then fills in any remaining relationships from the full list.
 */
export function BuildRelationshipBySectionKeyMap(
    entity: EntityInfo | null | undefined,
): Map<string, EntityRelationshipInfo> {
    const map = new Map<string, EntityRelationshipInfo>();
    const all = entity?.RelatedEntities ?? [];
    if (all.length === 0) return map;

    const displayInForm = all.filter((rel) => rel.DisplayInForm);
    const displayKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    for (const rel of displayInForm) {
        const key = displayKeyOf(rel);
        if (key && !map.has(key)) map.set(key, rel);
    }

    const allKeyOf = CreateRelatedEntitySectionKeyResolver(all);
    for (const rel of all) {
        const key = allKeyOf(rel);
        if (key && !map.has(key)) map.set(key, rel);
    }
    return map;
}

/**
 * Resolves a single More rail item's Title, Icon, Domain, Tooltip, and count metadata
 * using strict priority order so raw internal keys never surface in the UI.
 */
export function ResolveMoreRailItem(input: ResolveMoreRailItemInput): MoreRailItem {
    const key = input.SectionKey;
    const relatedEntity = lookupRelatedEntity(input.Relationship, input.Contribution, input.Provider);
    const title = resolveDisplayTitle(input, relatedEntity);
    const isAlwaysMore = IsAlwaysMoreSection(key, title);
    const icon = resolveDisplayIcon(input, relatedEntity, isAlwaysMore);
    const domain = isAlwaysMore ? '' : resolveItemDomain(input.Relationship, input.Contribution, relatedEntity);
    const tooltip = FormatMoreRailTooltip(title, domain);
    const rowCount = input.RowCount;
    const isDefaultFieldPanel = (input.ProjectedPanel?.Variant ?? input.DomPanel?.Variant) === 'default';
    const relatedEntityName = relatedEntity?.Name
        ?? input.Relationship?.RelatedEntity
        ?? contributionEntityName(input.Contribution);

    return {
        Key: key,
        Title: title,
        Icon: icon,
        SectionKeys: [key],
        IsMore: true,
        Domain: domain,
        Tooltip: tooltip,
        RowCount: rowCount,
        IsKnownEmpty: !isAlwaysMore && !isDefaultFieldPanel && rowCount === 0,
        IsAlwaysMore: isAlwaysMore,
        ...(relatedEntityName ? { RelatedEntityName: relatedEntityName } : {}),
    };
}

/**
 * Case-insensitive search predicate across a More item's resolved Title, Domain,
 * raw SectionKey, and underlying RelatedEntityName.
 */
export function MatchesMoreRailFilter(item: MoreRailItem, rawFilter: string): boolean {
    const filter = (rawFilter ?? '').trim().toLowerCase();
    if (!filter) return true;
    if (item.Title.toLowerCase().includes(filter)) return true;
    if (item.Domain && item.Domain.toLowerCase().includes(filter)) return true;
    if (item.Key.toLowerCase().includes(filter)) return true;
    if (item.RelatedEntityName && item.RelatedEntityName.toLowerCase().includes(filter)) return true;
    return false;
}

/**
 * Produces the canonical order for More rail items:
 * - Always-more utility sections (e.g. `System Metadata`) are pinned at the bottom.
 * - Custom user section order is respected for regular items when `HasCustomOrder` is true.
 * - Otherwise: populated items (`RowCount > 0`) first (count desc, title asc), then
 *   remaining items sorted by domain (when grouping threshold is met and domains exist)
 *   or alphabetically by title.
 */
export function OrderMoreRailItems(
    items: readonly MoreRailItem[],
    options: OrderMoreRailOptions,
): MoreRailItem[] {
    const regular = items.filter((item) => !item.IsAlwaysMore);
    const alwaysMore = items.filter((item) => item.IsAlwaysMore);

    if (options.HasCustomOrder) {
        const custom = options.CustomSectionOrder ?? [];
        return [
            ...orderByKeys(regular, custom),
            ...orderByKeys(alwaysMore, custom),
        ];
    }

    const populated = regular.filter(isPopulatedItem).sort(comparePopulatedItems);
    const unpopulated = regular.filter((item) => !isPopulatedItem(item));
    const useDomainOrder = shouldUseDomainGrouping(regular.length, unpopulated);
    const orderedUnpopulated = useDomainOrder
        ? [...unpopulated].sort(compareByDomainThenTitle)
        : [...unpopulated].sort(compareByTitle);
    const orderedAlwaysMore = [...alwaysMore].sort(compareByTitle);

    return [...populated, ...orderedUnpopulated, ...orderedAlwaysMore];
}

/**
 * Organizes More rail items into visible bands for the expanded desktop tree,
 * applying canonical ordering, inline quick filter, Hide-empty toggle, populated-first
 * surfacing, domain grouping, and bottom-pinned `System Metadata` separation.
 */
export function OrganizeMoreRailItems(input: OrganizeMoreRailInput): OrganizedMoreRail {
    const ordered = OrderMoreRailItems(input.Items, {
        HasCustomOrder: input.HasCustomOrder,
        CustomSectionOrder: input.CustomSectionOrder,
    });
    const filter = (input.InlineFilter ?? '').trim();
    const activeKey = input.ActiveGroupKey ?? null;
    const hideEmpty = input.HideEmpty === true;

    const emptyCount = ordered.filter((item) => isHideableEmpty(item, activeKey)).length;
    const showFilter = ordered.length > MORE_RAIL_FILTER_THRESHOLD || filter.length > 0;
    const showEmptyToggle = (ordered.length > MORE_RAIL_FILTER_THRESHOLD || hideEmpty) && emptyCount > 0;

    const filtered = filter
        ? ordered.filter((item) => MatchesMoreRailFilter(item, filter))
        : ordered;
    // Smart search-through-empty: when a filter is active, surface matching empty items too.
    const visible = hideEmpty && filter.length === 0
        ? filtered.filter((item) => !isHideableEmpty(item, activeKey))
        : filtered;

    const regularBaseCount = ordered.filter((item) => !item.IsAlwaysMore).length;
    const groups = buildMoreRailGroups(visible, input.HasCustomOrder, regularBaseCount);

    return {
        AllItems: ordered,
        Groups: groups,
        VisibleCount: visible.length,
        ShowFilter: showFilter,
        EmptyCount: emptyCount,
        ShowEmptyToggle: showEmptyToggle,
        HasNoFilterMatches: filter.length > 0 && visible.length === 0,
    };
}

// ---- internal helpers ------------------------------------------------------

function splitSectionKeyWords(input: string): string[] {
    // Normalize CodeGen's camelCased `mJ` prefix (`mJBizApps...` -> `MJBizApps...`) in O(1)
    const normalized = input.length >= 3 && input.startsWith('mJ') && isAsciiUpper(input[2])
        ? 'MJ' + input.slice(2)
        : input;

    // Single linear-time scan (avoids backtracking regexes like /([A-Z]+)([A-Z][a-z])/)
    const words: string[] = [];
    let current = '';

    for (let i = 0; i < normalized.length; i++) {
        const ch = normalized[i];
        if (isSectionSeparator(ch)) {
            if (current.length > 0) {
                words.push(current);
                current = '';
            }
            continue;
        }
        if (current.length > 0 && isCamelBoundary(current[current.length - 1], ch, normalized[i + 1])) {
            words.push(current);
            current = ch;
            continue;
        }
        current += ch;
    }

    if (current.length > 0) {
        words.push(current);
    }
    return words;
}

function isSectionSeparator(ch: string): boolean {
    return ch === '-' || ch === '_' || ch === ':' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isCamelBoundary(prev: string, current: string, next: string | undefined): boolean {
    if (!isAsciiUpper(current)) return false;
    if (isAsciiLower(prev) || isAsciiDigit(prev)) return true;
    return isAsciiUpper(prev) && next !== undefined && isAsciiLower(next);
}

function isAsciiUpper(ch: string): boolean {
    return ch >= 'A' && ch <= 'Z';
}

function isAsciiLower(ch: string): boolean {
    return ch >= 'a' && ch <= 'z';
}

function isAsciiDigit(ch: string): boolean {
    return ch >= '0' && ch <= '9';
}

function formatHumanWord(word: string): string {
    if (!word) return '';
    if (word.length >= 2 && word === word.toUpperCase() && /[A-Z]/.test(word)) {
        return word;
    }
    const lower = word.toLowerCase();
    if (UPPERCASE_ACRONYMS.has(lower)) {
        return lower.toUpperCase();
    }
    return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function extractColonPrefix(value: string): string | null {
    const colon = value.indexOf(':');
    if (colon < 1) return null;
    const prefix = value.slice(0, colon).trim();
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(prefix) ? prefix : null;
}

function resolveDisplayTitle(
    input: ResolveMoreRailItemInput,
    relatedEntity: EntityInfo | null,
): string {
    // 1) L3 TitleBySectionKey admin rule override
    const override = input.TitleOverride?.trim();
    if (override) return override;

    // 2) Rendered panel SectionName (projected or DOM) when distinct from raw SectionKey,
    //    or winning contribution registration Title
    const projectedTitle = meaningfulPanelTitle(input.ProjectedPanel?.SectionName, input.SectionKey);
    if (projectedTitle) return projectedTitle;

    const domTitle = meaningfulPanelTitle(input.DomPanel?.SectionName, input.SectionKey);
    if (domTitle) return domTitle;

    const contribTitle = meaningfulPanelTitle(input.Contribution?.Title, input.SectionKey);
    if (contribTitle) return contribTitle;

    // 3) Matching EntityRelationshipInfo.DisplayName
    const relDisplayName = input.Relationship?.DisplayName?.trim();
    if (relDisplayName) return HumanizeEntityTitle(relDisplayName);

    // 4) Related EntityInfo.DisplayNameOrName (falling back to Name / rel.RelatedEntity)
    const relatedName = relatedEntity?.DisplayNameOrName?.trim()
        || relatedEntity?.Name?.trim()
        || input.Relationship?.RelatedEntity?.trim()
        || contributionEntityName(input.Contribution);
    if (relatedName) return HumanizeEntityTitle(relatedName);

    // 5) Clean humanizer fallback — never show raw camelCase or kebab-case keys
    return HumanizeSectionKey(input.SectionKey) || input.SectionKey;
}

function meaningfulPanelTitle(candidate: string | null | undefined, sectionKey: string): string | null {
    const trimmed = (candidate ?? '').trim();
    if (!trimmed || trimmed === sectionKey) return null;
    const humanized = HumanizeEntityTitle(trimmed);
    if (!humanized || humanized === sectionKey) return null;
    return humanized;
}

function resolveDisplayIcon(
    input: ResolveMoreRailItemInput,
    relatedEntity: EntityInfo | null,
    isAlwaysMore: boolean,
): string {
    const projectedIcon = nonGenericIcon(input.ProjectedPanel?.Icon);
    if (projectedIcon) return projectedIcon;

    const domIcon = nonGenericIcon(input.DomPanel?.Icon);
    if (domIcon) return domIcon;

    const contribIcon = nonGenericIcon(input.Contribution?.Icon);
    if (contribIcon) return contribIcon;

    const relIcon = relationshipIcon(input.Relationship);
    if (relIcon) return relIcon;

    const entityIcon = nonGenericIcon(relatedEntity?.Icon);
    if (entityIcon) return entityIcon;

    const fallbackPanelIcon = input.ProjectedPanel?.Icon?.trim() || input.DomPanel?.Icon?.trim();
    if (isAlwaysMore) return fallbackPanelIcon || DEFAULT_UTILITY_ICON;
    const isDefaultFieldPanel = (input.ProjectedPanel?.Variant ?? input.DomPanel?.Variant) === 'default';
    if (isDefaultFieldPanel && fallbackPanelIcon) return fallbackPanelIcon;
    return DEFAULT_RELATED_ICON;
}

function nonGenericIcon(icon: string | null | undefined): string | null {
    const trimmed = (icon ?? '').trim();
    if (!trimmed || GENERIC_PANEL_DEFAULT_ICONS.has(trimmed.toLowerCase())) return null;
    return trimmed;
}

function relationshipIcon(rel: EntityRelationshipInfo | null | undefined): string | null {
    if (!rel || rel.DisplayIconType === 'None') return null;
    const icon = rel.DisplayIcon?.trim();
    return icon || null;
}

function lookupRelatedEntity(
    rel: EntityRelationshipInfo | null | undefined,
    contribution: FormContributionRegistration | null | undefined,
    provider: Pick<IMetadataProvider, 'EntityByID' | 'EntityByName'> | null | undefined,
): EntityInfo | null {
    if (!provider) return null;
    if (rel) {
        const byId = rel.RelatedEntityID && typeof provider.EntityByID === 'function'
            ? provider.EntityByID(rel.RelatedEntityID)
            : undefined;
        if (byId) return byId;
        const byName = rel.RelatedEntity && typeof provider.EntityByName === 'function'
            ? provider.EntityByName(rel.RelatedEntity)
            : undefined;
        if (byName) return byName;
    }
    const contribEntity = contributionEntityName(contribution);
    if (contribEntity && typeof provider.EntityByName === 'function') {
        return provider.EntityByName(contribEntity) ?? null;
    }
    return null;
}

function contributionEntityName(contribution: FormContributionRegistration | null | undefined): string | undefined {
    const meta = contribution?.Metadata;
    if (!meta) return undefined;
    if (meta.relatedEntity?.trim()) return meta.relatedEntity.trim();
    if (meta.count && meta.count.entity?.trim()) return meta.count.entity.trim();
    return undefined;
}

function resolveItemDomain(
    rel: EntityRelationshipInfo | null | undefined,
    contribution: FormContributionRegistration | null | undefined,
    relatedEntity: EntityInfo | null,
): string {
    if (relatedEntity) {
        return ResolveEntityDomain(relatedEntity.Name, relatedEntity.SchemaName);
    }
    if (rel?.RelatedEntity) {
        return ResolveEntityDomain(rel.RelatedEntity);
    }
    const contribEntity = contributionEntityName(contribution);
    if (contribEntity) {
        return ResolveEntityDomain(contribEntity);
    }
    return '';
}

function isPopulatedItem(item: MoreRailItem): boolean {
    return item.RowCount != null && item.RowCount > 0;
}

function isHideableEmpty(item: MoreRailItem, activeKey: string | null): boolean {
    return item.IsKnownEmpty && !item.IsAlwaysMore && item.Key !== activeKey;
}

function shouldUseDomainGrouping(regularCount: number, unpopulated: readonly MoreRailItem[]): boolean {
    return regularCount >= MORE_RAIL_GROUPING_THRESHOLD
        && unpopulated.some((item) => item.Domain.length > 0);
}

function compareByTitle(a: MoreRailItem, b: MoreRailItem): number {
    return a.Title.localeCompare(b.Title, undefined, { sensitivity: 'base' });
}

function comparePopulatedItems(a: MoreRailItem, b: MoreRailItem): number {
    const diff = (b.RowCount ?? 0) - (a.RowCount ?? 0);
    return diff !== 0 ? diff : compareByTitle(a, b);
}

function compareDomainNames(a: string, b: string): number {
    if (a === b) return 0;
    if (a === OTHER_DOMAIN_LABEL) return 1;
    if (b === OTHER_DOMAIN_LABEL) return -1;
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
}

function compareByDomainThenTitle(a: MoreRailItem, b: MoreRailItem): number {
    const domainDiff = compareDomainNames(a.Domain || OTHER_DOMAIN_LABEL, b.Domain || OTHER_DOMAIN_LABEL);
    return domainDiff !== 0 ? domainDiff : compareByTitle(a, b);
}

function orderByKeys(items: readonly MoreRailItem[], customOrder: readonly string[]): MoreRailItem[] {
    if (items.length <= 1) return [...items];
    const byKey = new Map(items.map((item) => [item.Key, item]));
    const orderedKeys = OrderMoreSectionKeys(items.map((item) => item.Key), customOrder);
    return orderedKeys
        .map((key) => byKey.get(key))
        .filter((item): item is MoreRailItem => item !== undefined);
}

function buildMoreRailGroups(
    visible: readonly MoreRailItem[],
    hasCustomOrder: boolean,
    regularBaseCount: number,
): MoreRailSectionGroup[] {
    const regular = visible.filter((item) => !item.IsAlwaysMore);
    const alwaysMore = visible.filter((item) => item.IsAlwaysMore);
    const groups: MoreRailSectionGroup[] = [];

    if (regular.length > 0) {
        const populated = regular.filter(isPopulatedItem);
        const unpopulated = regular.filter((item) => !isPopulatedItem(item));
        const grouped = !hasCustomOrder && shouldUseDomainGrouping(regularBaseCount, unpopulated);

        if (grouped) {
            if (populated.length > 0) {
                groups.push({
                    Key: 'populated',
                    Label: POPULATED_GROUP_LABEL,
                    HasDividerBefore: false,
                    Items: populated,
                });
            }
            groups.push(...groupItemsByDomain(unpopulated));
        } else {
            groups.push({
                Key: 'flat',
                Label: null,
                HasDividerBefore: false,
                Items: regular,
            });
        }
    }

    if (alwaysMore.length > 0) {
        groups.push({
            Key: 'always-more',
            Label: null,
            HasDividerBefore: groups.length > 0,
            Items: alwaysMore,
        });
    }

    return groups;
}

function groupItemsByDomain(items: readonly MoreRailItem[]): MoreRailSectionGroup[] {
    const buckets = new Map<string, MoreRailItem[]>();
    for (const item of items) {
        const domain = item.Domain || OTHER_DOMAIN_LABEL;
        const list = buckets.get(domain) ?? [];
        list.push(item);
        buckets.set(domain, list);
    }
    const sortedDomains = [...buckets.keys()].sort(compareDomainNames);
    return sortedDomains.map((domain) => ({
        Key: `domain:${domain}`,
        Label: domain,
        HasDividerBefore: false,
        Items: buckets.get(domain) ?? [],
    }));
}
