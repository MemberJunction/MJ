/**
 * @fileoverview Canonical serializer + key extraction for `@{"_mode":"mention","type":"record",...}`
 * record-link tokens and `@{"_mode":"mention","type":"app",...}` app-navigation tokens.
 *
 * These are the exact byte-for-byte encodings produced by `ConversationUtility.CreateRecordLink`
 * / `CreateMention` in `@memberjunction/ai-core-plus` (which now delegate here), so a chip
 * created in Chat, a form field, a task, or a comment is the same string everywhere.
 *
 * @module @memberjunction/global
 */

import { NormalizeAppNavPayload, type AppNavChipPayload } from './AppNavTokens';

/**
 * Field names on a mention token that are never primary-key values.
 * Composite PK fields that collide with these go under `keys` instead.
 */
export const RECORD_LINK_RESERVED_KEYS: readonly string[] = [
    '_mode',
    'type',
    'name',
    'entityName',
    'configurationId',
    'configurationName',
    'configId',
    'config',
    'keys',
    'id',
];

const reservedKeySet: ReadonlySet<string> = new Set(RECORD_LINK_RESERVED_KEYS);

/** Returns true when `key` is a reserved (non primary-key) record-link mention property. */
export function IsRecordLinkReservedKey(key: string): boolean {
    return reservedKeySet.has(key);
}

/** Copies non-empty string/number values from a nested `keys` object into `target`. */
function collectNestedKeys(nested: unknown, target: Record<string, string | number>): void {
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) {
        return;
    }
    for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
        if ((typeof v === 'string' || typeof v === 'number') && v !== '') {
            target[k] = v;
        }
    }
}

/**
 * All primary-key-ish values on a parsed record-link token object: nested `keys`, sibling
 * (non-reserved) string/number fields, and `id` as an alias for `ID`.
 *
 * Mirrors `ConversationUtility.RecordLinkKeyMap` exactly (which delegates here).
 */
export function ExtractRecordLinkKeys(content: Readonly<Record<string, unknown>>): Record<string, string | number> {
    const map: Record<string, string | number> = {};
    collectNestedKeys(content['keys'], map);
    for (const [k, v] of Object.entries(content)) {
        if (IsRecordLinkReservedKey(k)) {
            continue;
        }
        if (typeof v === 'string' || typeof v === 'number') {
            map[k] = v;
        }
    }
    const id = content['id'];
    // Truthy string or number (integer PKs are often emitted as `"id":42`) — the original Chat rule.
    if (map['ID'] == null && (typeof id === 'string' || typeof id === 'number') && id) {
        map['ID'] = id;
    }
    return map;
}

/**
 * Builds a compact record ID string from a primary-key map: the bare value for a single key,
 * or `Key1=Val1;Key2=Val2` (keys sorted) for a composite key. Returns `undefined` when empty.
 */
export function BuildRecordIdFromKeyMap(keys: Readonly<Record<string, string | number>>): string | undefined {
    const entries = Object.entries(keys).filter(([, v]) => v != null && String(v).trim() !== '');
    if (entries.length === 0) {
        return undefined;
    }
    if (entries.length === 1) {
        return String(entries[0][1]).trim();
    }
    return entries
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${String(v).trim()}`)
        .join(';');
}

/**
 * Serializes a clickable record-link token — byte-identical to
 * `ConversationUtility.CreateRecordLink`. Primary-key fields are siblings named as in entity
 * metadata; reserved names land in a nested `keys` object.
 *
 * `label` is the pill label. Omit it (or pass empty) for an icon-only pill.
 */
export function SerializeRecordLinkToken(
    entityName: string,
    label: string | null | undefined,
    primaryKey: Readonly<Record<string, string | number>>
): string {
    const content: Record<string, string | number | Record<string, string | number>> = {
        _mode: 'mention',
        type: 'record',
        entityName,
    };
    const trimmedLabel = (label ?? '').trim();
    if (trimmedLabel) {
        content['name'] = trimmedLabel;
    }
    const nested: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(primaryKey)) {
        if (IsRecordLinkReservedKey(k)) {
            nested[k] = v;
        } else {
            content[k] = v;
        }
    }
    if (Object.keys(nested).length > 0) {
        content['keys'] = nested;
    }
    return `@${JSON.stringify(content)}`;
}

/** Input accepted by {@link SerializeAppLinkToken}. */
export interface AppLinkTokenInput {
    /** Target application name, URL path slug, or UUID. */
    AppNameOrID: string;
    /** Optional navigation item name inside the target application. */
    NavItemName?: string;
    /** Optional query parameters applied on navigation. */
    QueryParams?: Record<string, string>;
    /** Optional chip label (defaults to nav item, then app). */
    Label?: string;
}

/**
 * Serializes a validated app-navigation token:
 * `@{"_mode":"mention","type":"app","app":"...","nav":"...","params":{...},"label":"..."}`.
 *
 * Runs the input through the same sanitizer the parser uses ({@link NormalizeAppNavPayload}),
 * so the emitted token always re-parses to the same payload. Returns `null` when the target
 * application identifier (or an explicit nav item) is invalid or unsafe.
 */
export function SerializeAppLinkToken(input: AppLinkTokenInput): string | null {
    const normalized: AppNavChipPayload | null = NormalizeAppNavPayload({
        app: input.AppNameOrID,
        nav: input.NavItemName,
        params: input.QueryParams,
        label: input.Label,
    });
    if (!normalized) {
        return null;
    }
    const content: Record<string, string | Record<string, string>> = {
        _mode: 'mention',
        type: 'app',
        app: normalized.AppNameOrID,
    };
    if (normalized.NavItemName) {
        content['nav'] = normalized.NavItemName;
    }
    if (normalized.QueryParams) {
        content['params'] = normalized.QueryParams;
    }
    content['label'] = normalized.Label;
    return `@${JSON.stringify(content)}`;
}

/**
 * Serializes an agent / user / entity / query mention — byte-identical to
 * `ConversationUtility.CreateMention`.
 */
export function SerializeMentionToken(
    type: string,
    id: string,
    name: string,
    configurationId?: string,
    configurationName?: string
): string {
    return `@${JSON.stringify({ _mode: 'mention', type, id, name, configurationId, configurationName })}`;
}
