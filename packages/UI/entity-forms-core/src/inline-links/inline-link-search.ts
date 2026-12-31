import { LogError, RunView, type EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { SerializeAppLinkToken, SerializeRecordLinkToken } from '@memberjunction/global';
import { NormalizeChipIconClass } from './inline-link-model.js';

/**
 * L2 data side of the shared `@` / "+ Link Record / App" picker (framework-agnostic). Pure functions over an explicit
 * `IMetadataProvider` (multi-provider safe); metadata lookups are cache-only, record search is a
 * single `RunView` scoped to the chosen entity.
 */

/** Default number of rows shown per picker step — fits the popover without scrolling. */
export const DEFAULT_INLINE_LINK_PICKER_LIMIT = 8; // fits the popover viewport without a scrollbar

/** Max sublabel characters — one line in the 320px-wide popover. */
const MAX_PICKER_SUBLABEL_CHARS = 80; // one ellipsized line in the 320px popover

/** One selectable row in the picker. */
export interface InAppLinkPickerItem {
    /** `entity` rows drill into a record search; `record` / `app` rows insert a chip. */
    Kind: 'entity' | 'record' | 'app';
    /** Stable unique key for `@for` tracking. */
    Key: string;
    Label: string;
    Sublabel?: string;
    IconClass: string;
    EntityName?: string;
    PrimaryKey?: Record<string, string | number>;
    AppNameOrID?: string;
}

function matches(haystack: string | null | undefined, needle: string): boolean {
    return !needle || (haystack ?? '').toLowerCase().includes(needle);
}

function canRead(entity: EntityInfo, provider: IMetadataProvider): boolean {
    try {
        const user = provider.CurrentUser;
        return Boolean(user && entity.GetUserPermisions(user)?.CanRead);
    } catch {
        return false;
    }
}

/** Entities the current user can read, filtered by `query` (display name or name). */
export function SearchLinkableEntities(provider: IMetadataProvider, query: string, limit = DEFAULT_INLINE_LINK_PICKER_LIMIT): InAppLinkPickerItem[] {
    const needle = query.trim().toLowerCase();
    const items: InAppLinkPickerItem[] = [];
    const sorted = [...(provider.Entities ?? [])].sort((a, b) => a.DisplayNameOrName.localeCompare(b.DisplayNameOrName));
    for (const e of sorted) {
        if (items.length >= limit) {
            break;
        }
        // Only API-exposed, keyed, readable entities can be searched and produce a record token.
        if (!e.IncludeInAPI || e.PrimaryKeys.length === 0 || !(matches(e.DisplayNameOrName, needle) || matches(e.Name, needle)) || !canRead(e, provider)) {
            continue;
        }
        items.push({
            Kind: 'entity',
            Key: `entity:${e.Name}`,
            Label: e.DisplayNameOrName,
            Sublabel: e.DisplayNameOrName !== e.Name ? e.Name : undefined,
            IconClass: NormalizeChipIconClass(e.Icon, 'fa-solid fa-table'),
            EntityName: e.Name,
        });
    }
    return items;
}

/** Applications available in metadata, filtered by `query` (name or path). */
export function SearchLinkableApps(provider: IMetadataProvider, query: string, limit = DEFAULT_INLINE_LINK_PICKER_LIMIT): InAppLinkPickerItem[] {
    const needle = query.trim().toLowerCase();
    return (provider.Applications ?? [])
        .filter(a => matches(a.Name, needle) || matches(a.Path, needle))
        .sort((a, b) => a.Name.localeCompare(b.Name))
        .slice(0, limit)
        .map(a => ({
            Kind: 'app' as const,
            Key: `app:${a.ID}`,
            Label: a.Name,
            Sublabel: a.Description ? a.Description.slice(0, MAX_PICKER_SUBLABEL_CHARS) : undefined,
            IconClass: NormalizeChipIconClass(a.Icon, 'fa-solid fa-table-cells-large'),
            AppNameOrID: a.Name,
        }));
}

/**
 * The entity's name field when the current user may read it under field-level security —
 * otherwise `undefined`, so the search falls back to (readable) primary keys instead of
 * failing outright (sorting / selecting an unreadable field rejects the whole RunView).
 */
function readableNameField(entity: EntityInfo, provider: IMetadataProvider): string | undefined {
    const nameField = entity.NameField?.Name;
    if (!nameField) {
        return undefined;
    }
    try {
        const user = provider.CurrentUser;
        return user && entity.IsFieldReadableByUser(nameField, user) ? nameField : undefined;
    } catch {
        return undefined;
    }
}

function rowLabel(row: Record<string, unknown>, nameField: string | undefined, pkMap: Record<string, string | number>): string {
    const name = nameField ? row[nameField] : undefined;
    if (typeof name === 'string' && name.trim()) {
        return name.trim();
    }
    return Object.values(pkMap).join(' · ');
}

function rowPrimaryKey(row: Record<string, unknown>, entity: EntityInfo): Record<string, string | number> | null {
    const map: Record<string, string | number> = {};
    for (const pk of entity.PrimaryKeys) {
        const v = row[pk.Name];
        if (typeof v !== 'string' && typeof v !== 'number') {
            return null;
        }
        map[pk.Name] = v;
    }
    return map;
}

/** Searches one entity's records with the entity's own `UserSearchString` rules. Never throws. */
export async function SearchLinkableRecords(
    provider: IMetadataProvider,
    entityName: string,
    query: string,
    limit = DEFAULT_INLINE_LINK_PICKER_LIMIT
): Promise<InAppLinkPickerItem[]> {
    const entity = provider.EntityByName(entityName);
    if (!entity || entity.PrimaryKeys.length === 0) {
        return [];
    }
    const nameField = readableNameField(entity, provider);
    const fields = Array.from(new Set([...entity.PrimaryKeys.map(pk => pk.Name), ...(nameField ? [nameField] : [])]));
    try {
        const result = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>({
            EntityName: entity.Name,
            UserSearchString: query.trim() || undefined,
            OrderBy: nameField ? `[${nameField}]` : undefined, // bracket-quoted: names may hold spaces / reserved words
            Fields: fields,
            MaxRows: limit,
            ResultType: 'simple',
        }, provider.CurrentUser); // contextUser: required by server / multi-user providers
        if (!result.Success) {
            LogError(`Inline link picker: record search on ${entity.Name} failed: ${result.ErrorMessage}`);
            return [];
        }
        return result.Results.flatMap(row => {
            const pk = rowPrimaryKey(row, entity);
            return pk ? [{
                Kind: 'record' as const,
                Key: `record:${entity.Name}:${JSON.stringify(pk)}`,
                Label: rowLabel(row, nameField, pk),
                Sublabel: entity.DisplayNameOrName,
                IconClass: NormalizeChipIconClass(entity.Icon, 'fa-solid fa-file-lines'),
                EntityName: entity.Name,
                PrimaryKey: pk,
            }] : [];
        });
    } catch (e) {
        LogError(`Inline link picker: record search on ${entity.Name} threw: ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
}

/** Serializes a picked record / app row into the canonical token string, or `null` for drill-in rows. */
export function BuildTokenFromPickerItem(item: InAppLinkPickerItem): string | null {
    if (item.Kind === 'record' && item.EntityName && item.PrimaryKey) {
        return SerializeRecordLinkToken(item.EntityName, item.Label, item.PrimaryKey);
    }
    if (item.Kind === 'app' && item.AppNameOrID) {
        return SerializeAppLinkToken({ AppNameOrID: item.AppNameOrID, Label: item.Label });
    }
    return null;
}
