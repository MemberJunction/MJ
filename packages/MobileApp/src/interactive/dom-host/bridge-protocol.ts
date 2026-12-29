/**
 * @fileoverview The message protocol between the native app and the DOM host page.
 *
 * ## Why there is a protocol at all
 *
 * A component rendered in the DOM host runs inside a WebView, which has a real `document`, a real
 * `<canvas>`, and none of this app's session. It cannot call `RunView` — it has no provider, no
 * token, and no business holding one. So the component contract is split across the boundary:
 * rendering happens in the page, and everything that touches MemberJunction is proxied back to the
 * native side, which already owns exactly one authenticated provider.
 *
 * ## P11 Date Normalization Parity over `postMessage`
 *
 * `RunView` simple-mode rows normalize date columns to `Date` instances via
 * `ProviderBase.NormalizeSimpleRowTypes`, whereas `RunQuery` rows leave date columns as ISO strings.
 * Because `JSON.stringify` over `postMessage` turns `Date` instances into strings, this protocol
 * explicitly tags `RunView` `Date` cells with `{ __mjBridgeDateIso }` during serialization and
 * revives them into `Date` instances on the receiving side, while keeping `RunQuery` date cells as
 * ISO strings.
 */

import { TypeScriptTypeFromSQLType } from '@memberjunction/core';
import {
    IsJsonObject,
    IsPlainObject,
    type ComponentStyles,
    type JsonObject,
    type JsonValue,
    type RuntimeValue,
} from '@memberjunction/interactive-component-types';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import type { SerializableWidgetHostState } from '../widget-host-bridge';

/** Tag property used to round-trip `Date` instances across `postMessage` JSON boundaries. */
export const BRIDGE_DATE_TAG_KEY = '__mjBridgeDateIso';

/** Wire representation of a serialized `Date` cell inside a bridged `RunView` result. */
export interface BridgeTaggedDate {
    readonly [BRIDGE_DATE_TAG_KEY]: string;
}

/** Cell value type inside a bridged row before/after `Date` normalization. */
export type BridgeCellValue = JsonValue | Date | BridgeTaggedDate | BridgeRow | BridgeCellArray | undefined;

/** Array of bridged cell values. */
export interface BridgeCellArray extends Array<BridgeCellValue> {}

/** Plain-object row shape carried across the bridge. */
export interface BridgeRow {
    [key: string]: BridgeCellValue;
}

/** Minimal field metadata descriptor used for `RunView` date-column normalization. */
export interface BridgeEntityFieldMeta {
    Name: string;
    CodeName?: string;
    Type?: string;
    TSType?: string;
}

/** Minimal entity metadata descriptor used for `RunView` date-column normalization. */
export interface BridgeEntityMeta {
    Name: string;
    Fields: readonly BridgeEntityFieldMeta[];
}

/** Minimal `RunView` parameters shape inspected by bridge normalization. */
export interface BridgeRunViewParams {
    EntityName?: string;
    ResultType?: string;
}

/** Minimal `RunView` result shape normalized by the bridge. */
export interface BridgeRunViewResult {
    Success: boolean;
    Results?: BridgeRow[];
    RowCount?: number;
    TotalRowCount?: number;
    ExecutionTime?: number;
    ErrorMessage?: string;
    UserViewRunID?: string;
}

/** Minimal `RunQuery` result shape normalized by the bridge. */
export interface BridgeRunQueryResult {
    QueryID?: string;
    QueryName?: string;
    Success: boolean;
    Results?: BridgeRow[];
    RowCount?: number;
    TotalRowCount?: number;
    ExecutionTime?: number;
    ErrorMessage?: string;
}

/**
 * Methods the page may invoke on the native side, spelled as `namespace.Method`.
 *
 * Closed contract — `ops.Execute` additionally enforces `spec.dataRequirements.remoteOperations`.
 */
export type BridgeMethod =
    | 'rv.RunView'
    | 'rv.RunViews'
    | 'rq.RunQuery'
    | 'md.Entities'
    | 'ops.Execute'
    | 'widget.InvokeAction'
    | 'ai.ExecutePrompt'
    | 'ai.EmbedText'
    | 'ml.listModels'
    | 'ml.score'
    | 'search.Search'
    | 'search.PreviewSearch';

/**
 * Parts of `ComponentUtilities` a DOM-hosted component cannot reach, and why.
 */
export const UNPROXYABLE_UTILITIES: Readonly<Record<string, string>> = {
    'md.GetEntityObject': 'returns a live BaseEntity whose methods cannot cross the bridge',
    'ai.VectorService': 'holds in-memory state that cannot cross the bridge',
    'geoDataEngine': 'ResolvePointToLocation is synchronous; a bridge can only answer asynchronously',
};

/** Callbacks the page raises that the native host acts on. */
export type BridgeCallback =
    | 'OpenEntityRecord'
    | 'OpenRecord'
    | 'CreateSimpleNotification'
    | 'NotifyEvent'
    | 'SaveUserSettings';

/** Native -> page: everything the component needs to mount. */
export type InitMessage = {
    Type: 'init';
    /** The component spec, already resolved as far as the native side could take it. */
    Spec: ComponentSpec | JsonObject | RuntimeValue;
    /** Library definitions to load, in the registry's own shape. */
    Libraries: DomHostLibrary[];
    /** The theme-resolved `ComponentStyles` the native renderer would have passed. */
    Styles: ComponentStyles | JsonObject | RuntimeValue;
    /** This user's saved settings for the component. */
    SavedUserSettings: JsonObject;
    /** Optional static component props merged into `props` / `data`. */
    ComponentProps?: JsonObject;
    /** Optional WidgetHostProps state for `componentRole: 'widget'` components (P8). */
    WidgetHost?: SerializableWidgetHostState | null;
};

/** Native -> page: the result of an earlier {@link RpcMessage}. */
export type RpcResultMessage = {
    Type: 'rpc-result';
    /** Correlates with the originating request. */
    ID: string;
    /** The resolved value, when `Error` is absent. */
    Value?: RuntimeValue;
    /** A failure message; the page rejects the pending promise with it. */
    Error?: string;
};

/** Page -> native: a data request the page cannot serve itself. */
export type RpcMessage = {
    Type: 'rpc';
    ID: string;
    Method: BridgeMethod;
    Args: RuntimeValue[];
};

/** Page -> native: a component callback. */
export type CallbackMessage = {
    Type: 'callback';
    Name: BridgeCallback;
    Args: RuntimeValue[];
};

/** Page -> native: the page is mounted and has rendered. */
export type ReadyMessage = { Type: 'ready' };

/** Page -> native: the rendered content's height, so the native container can size to it. */
export type HeightMessage = { Type: 'height'; Pixels: number };

/** Page -> native: something failed in a way the page could not recover from. */
export type HostErrorMessage = { Type: 'error'; Message: string };

/** Anything the page may send. */
export type PageMessage = RpcMessage | CallbackMessage | ReadyMessage | HeightMessage | HostErrorMessage;

/** Anything the native side may send. */
export type NativeMessage = InitMessage | RpcResultMessage;

/** A library the page should load, as the component registry / P7 resolver describes it. */
export type DomHostLibrary = {
    /** Package name, e.g. `chart.js`. */
    Name: string;
    /** The global the UMD bundle defines, e.g. `Chart`. */
    GlobalVariable: string;
    /** Script URL. */
    CdnUrl: string;
    /** Optional stylesheet the library needs to render correctly. */
    CdnCssUrl?: string | null;
    /** Optional W3C Subresource Integrity hash (sha256-/sha384-/sha512-) for Gate G10. */
    Integrity?: string | null;
    /** Optional crossorigin attribute (`anonymous` | `use-credentials`) when SRI is active. */
    CrossOrigin?: 'anonymous' | 'use-credentials' | null;
};

/**
 * Parses a single `RunView` cell into a `Date` matching `ProviderBase.NormalizeSimpleRowTypes`.
 * Returns `null` for `null`, `undefined`, empty strings, and unparseable values.
 */
export function ParseBridgeDateCell(value: BridgeCellValue): Date | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }
    if (IsBridgeTaggedDate(value)) {
        const parsed = new Date(value[BRIDGE_DATE_TAG_KEY]);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof value === 'string') {
        if (value.trim().length === 0) return null;
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return null;
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
}

/** Type guard for an explicit {@link BridgeTaggedDate} sentinel object. */
export function IsBridgeTaggedDate(value: RuntimeValue): value is BridgeTaggedDate {
    if (!IsPlainObject(value)) return false;
    const keys = Object.keys(value);
    if (keys.length !== 1 || keys[0] !== BRIDGE_DATE_TAG_KEY) return false;
    return typeof Reflect.get(value, BRIDGE_DATE_TAG_KEY) === 'string';
}

function isDateEntityField(field: BridgeEntityFieldMeta): boolean {
    if (field.TSType === 'Date') return true;
    if (typeof field.Type === 'string' && field.Type.trim().length > 0) {
        return TypeScriptTypeFromSQLType(field.Type) === 'Date';
    }
    return false;
}

/** Collects the date/datetime field keys (`Name` and distinct `CodeName`) for an entity. */
export function CollectBridgeEntityDateKeys(
    entityName: string | undefined,
    entities: readonly BridgeEntityMeta[] | undefined,
): string[] {
    if (!entityName || !entityName.trim() || !Array.isArray(entities)) return [];
    const wanted = entityName.trim().toLowerCase();
    const entity = entities.find((e) => typeof e?.Name === 'string' && e.Name.trim().toLowerCase() === wanted);
    if (!entity || !Array.isArray(entity.Fields)) return [];

    const keys: string[] = [];
    for (const field of entity.Fields) {
        if (!field || typeof field.Name !== 'string' || !isDateEntityField(field)) continue;
        keys.push(field.Name);
        if (field.CodeName && field.CodeName !== field.Name) {
            keys.push(field.CodeName);
        }
    }
    return keys;
}

function encodeValueWithDateTags(value: BridgeCellValue): BridgeCellValue {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : { [BRIDGE_DATE_TAG_KEY]: value.toISOString() };
    }
    if (Array.isArray(value)) {
        return value.map((item) => encodeValueWithDateTags(item));
    }
    if (IsPlainObject(value)) {
        const out: BridgeRow = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) {
                out[k] = encodeValueWithDateTags(v);
            }
        }
        return out;
    }
    return value;
}

function decodeValueWithDateTags(value: BridgeCellValue): BridgeCellValue {
    if (IsBridgeTaggedDate(value)) {
        const parsed = new Date(value[BRIDGE_DATE_TAG_KEY]);
        return Number.isNaN(parsed.getTime()) ? value[BRIDGE_DATE_TAG_KEY] : parsed;
    }
    if (Array.isArray(value)) {
        return value.map((item) => decodeValueWithDateTags(item));
    }
    if (IsPlainObject(value)) {
        const out: BridgeRow = {};
        for (const [k, v] of Object.entries(value)) {
            out[k] = decodeValueWithDateTags(v);
        }
        return out;
    }
    return value;
}

/**
 * Normalizes a `RunView` result on the native host side before `postMessage` JSON serialization:
 * - Parses date columns identified by `entities` metadata (matching `ProviderBase.NormalizeSimpleRowTypes`)
 * - Encodes every `Date` instance as `{ __mjBridgeDateIso: iso }` so `Date` identity survives `postMessage`
 */
export function EncodeBridgeRunViewResult<TResult extends BridgeRunViewResult>(
    params: BridgeRunViewParams | undefined,
    result: TResult,
    entities?: readonly BridgeEntityMeta[],
): TResult {
    if (!result?.Success || !Array.isArray(result.Results)) {
        return result;
    }
    if (params?.ResultType === 'entity_object' || params?.ResultType === 'count_only') {
        return result;
    }

    const dateKeys = CollectBridgeEntityDateKeys(params?.EntityName, entities);
    const encodedRows: BridgeRow[] = result.Results.map((row) => {
        if (!row || typeof row !== 'object') return row;
        const working: BridgeRow = { ...row };
        for (const key of dateKeys) {
            const parsed = ParseBridgeDateCell(working[key]);
            if (parsed !== null) {
                working[key] = parsed;
            }
        }
        return encodeValueWithDateTags(working) as BridgeRow;
    });

    return {
        ...result,
        Results: encodedRows,
    };
}

/**
 * Revives a `RunView` result on the receiving side of `postMessage`:
 * converts `{ __mjBridgeDateIso }` tags (and optional entity date-column strings) into `Date` instances.
 */
export function DecodeBridgeRunViewResult<TResult extends BridgeRunViewResult>(
    result: TResult,
    params?: BridgeRunViewParams,
    entities?: readonly BridgeEntityMeta[],
): TResult {
    if (!result?.Success || !Array.isArray(result.Results)) {
        return result;
    }
    const dateKeys = CollectBridgeEntityDateKeys(params?.EntityName, entities);
    const decodedRows: BridgeRow[] = result.Results.map((row) => {
        if (!row || typeof row !== 'object') return row;
        const revived = decodeValueWithDateTags(row) as BridgeRow;
        for (const key of dateKeys) {
            if (!(revived[key] instanceof Date)) {
                const parsed = ParseBridgeDateCell(revived[key]);
                if (parsed !== null) {
                    revived[key] = parsed;
                }
            }
        }
        return revived;
    });

    return {
        ...result,
        Results: decodedRows,
    };
}

function normalizeQueryCellToStringSafe(value: BridgeCellValue): JsonValue {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? '' : value.toISOString();
    }
    if (IsBridgeTaggedDate(value)) {
        return value[BRIDGE_DATE_TAG_KEY];
    }
    if (value === undefined) {
        return null;
    }
    if (Array.isArray(value)) {
        return value.map((item) => normalizeQueryCellToStringSafe(item as BridgeCellValue));
    }
    if (IsPlainObject(value)) {
        const out: JsonObject = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) {
                out[k] = normalizeQueryCellToStringSafe(v as BridgeCellValue);
            }
        }
        return out;
    }
    return value as JsonValue;
}

/**
 * Enforces P11 parity for `RunQuery` results over `postMessage`: preserves all date/datetime
 * strings as strings (never turning them into `Date` objects) and converts any `Date` instances
 * into ISO strings.
 */
export function NormalizeBridgeRunQueryResult<TResult extends BridgeRunQueryResult>(result: TResult): TResult {
    if (!result?.Success || !Array.isArray(result.Results)) {
        return result;
    }
    const normalizedRows: BridgeRow[] = result.Results.map((row) => {
        if (!row || typeof row !== 'object') return row;
        return normalizeQueryCellToStringSafe(row) as JsonObject;
    });
    return {
        ...result,
        Results: normalizedRows,
    };
}

/**
 * Parses a raw message from the page.
 *
 * Returns `null` rather than throwing for anything unrecognised: a WebView emits messages this app
 * did not send — injected scripts, devtools, third-party library chatter — and one of those must
 * never take down the screen hosting it.
 *
 * @param raw The `event.nativeEvent.data` string.
 */
export function ParsePageMessage(raw: string | null | undefined): PageMessage | null {
    if (!raw) return null;
    let parsed: JsonValue;
    try {
        parsed = JSON.parse(raw) as JsonValue;
    } catch {
        return null;
    }
    if (!IsJsonObject(parsed)) return null;

    const msgType = parsed['Type'];
    switch (msgType) {
        case 'ready':
            return { Type: 'ready' };
        case 'height': {
            const px = parsed['Pixels'];
            return typeof px === 'number' && Number.isFinite(px) && px > 0
                ? { Type: 'height', Pixels: px }
                : null;
        }
        case 'error': {
            const m = parsed['Message'];
            return { Type: 'error', Message: typeof m === 'string' ? m : 'The component failed to render.' };
        }
        case 'rpc': {
            const id = parsed['ID'];
            const method = parsed['Method'];
            const args = parsed['Args'];
            if (typeof id !== 'string' || typeof method !== 'string') return null;
            return {
                Type: 'rpc',
                ID: id,
                Method: method as BridgeMethod,
                Args: Array.isArray(args) ? args : [],
            };
        }
        case 'callback': {
            const name = parsed['Name'];
            const args = parsed['Args'];
            if (typeof name !== 'string') return null;
            return {
                Type: 'callback',
                Name: name as BridgeCallback,
                Args: Array.isArray(args) ? args : [],
            };
        }
        default:
            return null;
    }
}

/**
 * Serialises a native message for injection into the page.
 *
 * Emitted as a `window.__mjReceive(...)` call rather than `postMessage`, because the page needs to
 * receive this identically on both platforms and RN's `injectJavaScript` is the one path that
 * behaves the same on each.
 *
 * @param message The message to deliver.
 */
export function SerializeNativeMessage(message: NativeMessage): string {
    return `window.__mjReceive(${JSON.stringify(JSON.stringify(message))}); true;`;
}
