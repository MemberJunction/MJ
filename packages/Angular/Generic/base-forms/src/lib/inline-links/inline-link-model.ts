import { CompositeKey, type EntityInfo, type IMetadataProvider, type KeyValuePair } from '@memberjunction/core';
import { UUIDsEqual, type InAppLinkToken } from '@memberjunction/global';

/**
 * Shared, router-free model for inline in-app link chips (records, apps, mentions).
 *
 * Used by every chip surface — read-mode `<mj-inline-link-text>`, the `<mj-inline-link-editor>`
 * contenteditable editor, and anything else that wants identical chip visuals (icon, label,
 * tooltip, kind class) and identical record-key resolution. The token grammar itself lives in
 * `@memberjunction/global` (`ParseInAppLinkTokens`) — this file only adds MJ-metadata awareness.
 */

/** Fired when the user activates a record chip. The host (L4) decides how to open it. */
export class RecordChipClickedEventArgs {
    constructor(
        /** Entity name from the token. */
        public readonly EntityName: string,
        /** Resolved primary key (uses the entity's real PK field names — never assumes `ID`). */
        public readonly PrimaryKey: CompositeKey,
        /** The parsed token that was activated. */
        public readonly Token: InAppLinkToken,
        /** True when the user asked for a new tab (Ctrl/Cmd/Shift/middle click). */
        public readonly OpenInNewTab: boolean = false,
    ) {}
}

/** Fired when the user activates an app-navigation chip. The host (L4) decides how to navigate. */
export class AppChipClickedEventArgs {
    constructor(
        /** Target application name, path slug, or UUID. */
        public readonly AppNameOrID: string,
        /** Optional nav item inside the application. */
        public readonly NavItemName: string | undefined,
        /** Optional sanitized query parameters. */
        public readonly QueryParams: Record<string, string> | undefined,
        /** The parsed token that was activated. */
        public readonly Token: InAppLinkToken,
        /** True when the user asked for a new tab. */
        public readonly OpenInNewTab: boolean = false,
    ) {}
}

/** Fully-resolved presentation for one chip. */
export interface InAppLinkChipView {
    /** BEM modifier for the token kind, e.g. `mj-ilink-chip--record`. */
    KindClass: string;
    /** Font Awesome icon classes (entity / app icon when known). */
    IconClass: string;
    /** Visible chip text (prefixed with `@` / `#` for mentions). */
    Label: string;
    /** Tooltip / accessible description. */
    Title: string;
    /** Whether activating the chip navigates somewhere (records with a resolvable key, apps). */
    Navigable: boolean;
}

const MENTION_ICONS: Readonly<Record<string, string>> = {
    agent: 'fa-solid fa-robot',
    user: 'fa-solid fa-user',
    entity: 'fa-solid fa-database',
    query: 'fa-solid fa-magnifying-glass-chart',
    mention: 'fa-solid fa-at',
};

/** Normalizes an icon value from metadata into Font Awesome classes (`fa-user` → `fa-solid fa-user`). */
export function NormalizeChipIconClass(raw: string | null | undefined, fallback: string): string {
    const icon = (raw ?? '').trim();
    if (!icon) {
        return fallback;
    }
    if (/\bfa-(solid|regular|light|thin|duotone|brands)\b|\bfa[srldb]\b/.test(icon)) {
        return icon;
    }
    return icon.startsWith('fa-') ? `fa-solid ${icon}` : fallback;
}

/** Finds an application by UUID, Name, or Path (case-insensitive). */
export function FindChipApplication(provider: IMetadataProvider | null | undefined, appNameOrId: string): { Name: string; Icon: string | null } | null {
    const apps = provider?.Applications ?? [];
    const needle = appNameOrId.trim().toLowerCase();
    const match = apps.find(a =>
        UUIDsEqual(a.ID, appNameOrId) ||
        a.Name?.trim().toLowerCase() === needle ||
        a.Path?.trim().toLowerCase() === needle);
    return match ? { Name: match.Name, Icon: match.Icon } : null;
}

function safeEntity(provider: IMetadataProvider | null | undefined, entityName: string | undefined): EntityInfo | undefined {
    if (!provider || !entityName) {
        return undefined;
    }
    try {
        return provider.EntityByName(entityName);
    } catch {
        return undefined;
    }
}

/**
 * Builds the entity's real composite key from a record token's key map. Matches each primary-key
 * field by name; a single-PK entity also accepts a lone value under any name (wiki tokens store
 * `[[Entity|42]]` as `{ ID: '42' }` even when the PK column is not named `ID`). Returns `null`
 * when the entity is unknown or any PK part is missing.
 */
export function ResolveRecordChipCompositeKey(token: InAppLinkToken, provider: IMetadataProvider | null | undefined): CompositeKey | null {
    if (token.Kind !== 'record' || !token.Keys) {
        return null;
    }
    const entity = safeEntity(provider, token.EntityName);
    const pks = entity?.PrimaryKeys ?? [];
    if (pks.length === 0) {
        return null;
    }
    const keys = token.Keys;
    const values = Object.values(keys);
    const pairs: KeyValuePair[] = [];
    for (const pk of pks) {
        const direct = keys[pk.Name] ?? (pk.Name === 'ID' ? keys['id'] : undefined);
        const value = direct ?? (pks.length === 1 && values.length === 1 ? values[0] : undefined);
        if (value == null || value === '') {
            return null;
        }
        pairs.push({ FieldName: pk.Name, Value: String(value) });
    }
    return new CompositeKey(pairs);
}

function recordView(token: InAppLinkToken, provider: IMetadataProvider | null | undefined): InAppLinkChipView {
    const entity = safeEntity(provider, token.EntityName);
    const entityLabel = entity?.DisplayNameOrName?.trim() || token.EntityName || 'Record';
    const sameAsEntity = token.DisplayLabel.trim().toLowerCase() === (token.EntityName ?? '').trim().toLowerCase();
    const label = sameAsEntity ? entityLabel : token.DisplayLabel;
    const navigable = ResolveRecordChipCompositeKey(token, provider) != null;
    return {
        KindClass: 'mj-ilink-chip--record',
        IconClass: NormalizeChipIconClass(entity?.Icon, 'fa-solid fa-file-lines'),
        Label: label,
        Title: navigable ? `Open ${label} (${entityLabel})` : `${label} (${entityLabel} — not available)`,
        Navigable: navigable,
    };
}

function appView(token: InAppLinkToken, provider: IMetadataProvider | null | undefined): InAppLinkChipView {
    const app = FindChipApplication(provider, token.AppNameOrID ?? '');
    const appLabel = app?.Name ?? token.AppNameOrID ?? 'App';
    const destination = token.NavItemName ? `${appLabel} › ${token.NavItemName}` : appLabel;
    const label = token.DisplayLabel;
    return {
        KindClass: 'mj-ilink-chip--app',
        IconClass: NormalizeChipIconClass(app?.Icon, 'fa-solid fa-table-cells-large'),
        Label: label,
        Title: label.toLowerCase().startsWith('open ') ? `${label} (${destination})` : `Open ${destination}`,
        Navigable: true,
    };
}

/** Resolves icon, label, tooltip and navigability for a chip from MJ metadata (all lookups are cache-only). */
export function ResolveInAppLinkChipView(token: InAppLinkToken, provider: IMetadataProvider | null | undefined): InAppLinkChipView {
    if (token.Kind === 'record') {
        return recordView(token, provider);
    }
    if (token.Kind === 'app') {
        return appView(token, provider);
    }
    return {
        KindClass: `mj-ilink-chip--${token.Kind}`,
        IconClass: MENTION_ICONS[token.Kind] ?? MENTION_ICONS['mention'],
        Label: token.RenderedText,
        Title: token.RenderedText,
        Navigable: false,
    };
}

/** True when the pointer/keyboard event asks for a new tab (Ctrl/Cmd/Shift-click or middle click). */
export function IsOpenInNewTabGesture(event: MouseEvent | KeyboardEvent | null | undefined): boolean {
    if (!event) {
        return false;
    }
    const middle = 'button' in event && event.button === 1;
    return Boolean(event.ctrlKey || event.metaKey || event.shiftKey || middle);
}

/** Converts a chip activation into the matching event args, or `null` when the chip is not navigable. */
export function BuildChipActivation(
    token: InAppLinkToken,
    provider: IMetadataProvider | null | undefined,
    openInNewTab: boolean
): RecordChipClickedEventArgs | AppChipClickedEventArgs | null {
    if (token.Kind === 'record') {
        const key = ResolveRecordChipCompositeKey(token, provider);
        return key && token.EntityName ? new RecordChipClickedEventArgs(token.EntityName, key, token, openInNewTab) : null;
    }
    if (token.Kind === 'app' && token.AppNameOrID) {
        return new AppChipClickedEventArgs(token.AppNameOrID, token.NavItemName, token.QueryParams, token, openInNewTab);
    }
    return null;
}
