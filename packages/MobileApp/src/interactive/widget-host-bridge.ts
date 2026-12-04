/**
 * @fileoverview Shared WidgetHostProps adapter and closed `ops.Execute` allowlist
 * enforcement for both native (`InteractiveComponentRenderer`) and WebView (`DomComponentHost`)
 * widget execution on MobileApp.
 */

import { router } from 'expo-router';
import {
    CompositeKey,
    KeyValuePair,
    Metadata,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type RemoteOpResult,
} from '@memberjunction/core';
import {
    IsComponentOperationDataRequirement,
    IsJsonObject,
    IsNonEmptyString,
    IsValidOperationKey,
    IsWidgetRole,
    IsWidgetSurface,
    ResolveAllowedOperations,
    type JsonObject,
    type JsonValue,
    type RuntimeValue,
    type WidgetHostContext,
    type WidgetHostProps,
    type WidgetInvokeActionRequest,
    type WidgetInvokeActionResult,
    type WidgetNotifyRequest,
    type WidgetOpenRecordRequest,
    type WidgetSettingsSchema,
    type WidgetSizeClass,
    type WidgetSurface,
} from '@memberjunction/interactive-component-types';
import { resolveEntityRecordKey, type ComponentSpec } from '@memberjunction/react-runtime';

/**
 * Widget host props accepted by MobileApp's `InteractiveComponentRenderer` and
 * `DomComponentHost`. Supports both canonical `@memberjunction/interactive-component-types`
 * `WidgetHostProps` and the surface-neutral `sizeClass`, `placementId`, `surfaceKind`,
 * `settings`, `onRecordOpenRequested`, and `onActionRequested` fields.
 */
export type MobileWidgetHostProps<TSettings extends JsonObject = JsonObject> = {
    componentRole?: 'widget';  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    sizeClass?: WidgetSizeClass;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    placementId?: string;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    surfaceKind?: WidgetSurface;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps surface alias
    surface?: WidgetSurface;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    settings?: Readonly<TSettings>;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps settings alias
    userSettings?: Readonly<TSettings>;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    hostContext?: WidgetHostContext;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    settingsSchema?: WidgetSettingsSchema;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    onRecordOpenRequested?: (request: WidgetOpenRecordRequest) => void | Promise<void>;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps callback alias
    onOpenRecord?: (request: WidgetOpenRecordRequest) => void | Promise<void>;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    onActionRequested?: (  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps callback alias
        request: WidgetInvokeActionRequest,
    ) => Promise<WidgetInvokeActionResult> | WidgetInvokeActionResult;
    onInvokeAction?: (request: WidgetInvokeActionRequest) => Promise<WidgetInvokeActionResult>;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    onNotify?: (request: WidgetNotifyRequest) => void;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
    onSaveUserSettings?: (settings: TSettings) => Promise<void> | void;  // case-violation-ok-legacy-back-compat: satisfies shared WidgetHostProps wire contract
};

/**
 * Serializable subset of {@link MobileWidgetHostProps} passed across the WebView `init` boundary.
 */
export type SerializableWidgetHostState = {
    componentRole: 'widget';  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    surface: WidgetSurface;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    surfaceKind: WidgetSurface;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    placementId: string;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    sizeClass: WidgetSizeClass;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    hostContext: WidgetHostContext;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    userSettings: JsonObject;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    settings: JsonObject;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
    settingsSchema?: WidgetSettingsSchema;  // case-violation-ok-legacy-back-compat: WebView postMessage wire payload matching WidgetHostProps
};

/**
 * Resolved widget host contract with normalized callbacks and canonical `WidgetHostProps`.
 */
export interface ResolvedMobileWidgetHost {
    WidgetProps: WidgetHostProps;
    SerializableState: SerializableWidgetHostState;
    HasWidgetHost: boolean;
}

/** Result shape returned by `utilities.ops.Execute`. */
export interface MobileRemoteOperationResult {
    Success: boolean;
    ResultCode: string;
    Output?: JsonValue;
    ErrorMessage?: string;
    Handle?: string;
}

function isRemoteOperationProvider(
    provider: IMetadataProvider | IRemoteOperationProvider | null | undefined,
): provider is IRemoteOperationProvider {
    return Boolean(
        provider
        && typeof provider === 'object'
        && 'RouteOperation' in provider
        && typeof provider.RouteOperation === 'function',
    );
}

/**
 * Default record-open handler when a host surface did not supply `onRecordOpenRequested` /
 * `onOpenRecord`: resolves the primary key via `resolveEntityRecordKey` and navigates to the
 * MobileApp record detail route.
 */
export async function DefaultMobileOpenRecordHandler(
    request: WidgetOpenRecordRequest,
    provider?: IMetadataProvider | null,
): Promise<void> {
    if (!IsNonEmptyString(request.entityName)) return;
    const activeProvider = provider ?? Metadata.Provider; // global-provider-ok: single-session RN client fallback when caller omits explicit provider
    if (!activeProvider) return;

    const pairs: KeyValuePair[] = [];
    if (Array.isArray(request.primaryKey)) {
        for (const field of request.primaryKey) {
            pairs.push(new KeyValuePair(field.fieldName, field.value));
        }
    } else {
        for (const [k, v] of Object.entries(request.primaryKey)) {
            pairs.push(new KeyValuePair(k, v));
        }
    }

    const resolved = await resolveEntityRecordKey(request.entityName, new CompositeKey(pairs), activeProvider);
    if (!resolved) return;
    router.push({
        pathname: '/explorer/record/[id]',
        params: { id: resolved.ToCompactURLSegment(), entity: request.entityName },
    });
}

/**
 * Resolves a normalized {@link ResolvedMobileWidgetHost} from optional {@link MobileWidgetHostProps}
 * and host-level defaults.
 */
export function ResolveMobileWidgetHostProps(
    spec: ComponentSpec | null | undefined,
    widgetHost: MobileWidgetHostProps | undefined,
    defaults: {
        SavedUserSettings: JsonObject;
        OnNotify: (message: string, style: string) => void;
        OnSaveUserSettings: (settings: JsonObject) => void;
        Provider?: IMetadataProvider | null;
    },
): ResolvedMobileWidgetHost {
    const hasWidgetHost = Boolean(widgetHost) || IsWidgetRole(spec);
    const rawSurface = widgetHost?.surfaceKind ?? widgetHost?.surface;
    const surface: WidgetSurface = IsWidgetSurface(rawSurface) ? rawSurface : 'dashboard';
    const placementId = IsNonEmptyString(widgetHost?.placementId)
        ? widgetHost.placementId.trim()
        : spec?.name?.trim() || 'mobile-widget';
    const sizeClass: WidgetSizeClass = IsNonEmptyString(widgetHost?.sizeClass)
        ? widgetHost.sizeClass.trim()
        : 'md';
    const settingsObj: JsonObject = widgetHost?.settings && IsJsonObject(widgetHost.settings)
        ? widgetHost.settings
        : widgetHost?.userSettings && IsJsonObject(widgetHost.userSettings)
            ? widgetHost.userSettings
            : defaults.SavedUserSettings;

    const activeProvider = defaults.Provider ?? Metadata.Provider; // global-provider-ok: single-session RN client fallback when caller omits explicit provider
    const hostContext: WidgetHostContext = widgetHost?.hostContext ?? {
        applicationName: 'MJMobile',
        userId: activeProvider?.CurrentUser?.ID,
        themeMode: 'light',
        isCompact: true,
    };

    const openRecordCallback = widgetHost?.onRecordOpenRequested ?? widgetHost?.onOpenRecord;
    const actionCallback = widgetHost?.onActionRequested ?? widgetHost?.onInvokeAction;
    const notifyCallback = widgetHost?.onNotify;
    const saveSettingsCallback = widgetHost?.onSaveUserSettings;

    const widgetProps: WidgetHostProps = {
        componentRole: 'widget',
        surface,
        placementId,
        sizeClass,
        hostContext,
        userSettings: settingsObj,
        ...(widgetHost?.settingsSchema ? { settingsSchema: widgetHost.settingsSchema } : {}),
        onOpenRecord: (request: WidgetOpenRecordRequest) => {
            if (openRecordCallback) {
                return openRecordCallback(request);
            }
            return DefaultMobileOpenRecordHandler(request);
        },
        onInvokeAction: async (request: WidgetInvokeActionRequest): Promise<WidgetInvokeActionResult> => {
            if (actionCallback) {
                return await actionCallback(request);
            }
            return {
                success: false,
                resultCode: 'NO_ACTION_HANDLER',
                message: `No host action handler configured for "${request.actionName}".`,
            };
        },
        onNotify: (request: WidgetNotifyRequest) => {
            if (notifyCallback) {
                notifyCallback(request);
                return;
            }
            defaults.OnNotify(request.message, request.severity ?? 'info');
        },
        onSaveUserSettings: (updated: JsonObject) => {
            if (saveSettingsCallback) {
                return saveSettingsCallback(updated);
            }
            defaults.OnSaveUserSettings(updated);
        },
    };

    const serializableState: SerializableWidgetHostState = {
        componentRole: 'widget',
        surface,
        surfaceKind: surface,
        placementId,
        sizeClass,
        hostContext,
        userSettings: settingsObj,
        settings: settingsObj,
        ...(widgetHost?.settingsSchema ? { settingsSchema: widgetHost.settingsSchema } : {}),
    };

    return {
        WidgetProps: widgetProps,
        SerializableState: serializableState,
        HasWidgetHost: hasWidgetHost,
    };
}

/**
 * Extracts the exact allowlist of Remote Operation keys permitted for a `ComponentSpec`.
 *
 * Reads both `spec.dataRequirements.remoteOperations` (accepting exact key strings or
 * `{ operationKey }` descriptors) and `spec.dataRequirements.operations`. Enforces strict
 * default-deny (`[]` when omitted) and rejects wildcard or malformed keys.
 */
export function ResolveAllowedRemoteOperationKeys(spec: ComponentSpec | null | undefined): string[] {
    const requirements = spec?.dataRequirements;
    if (!requirements || typeof requirements !== 'object') {
        return [];
    }

    const keys = new Set<string>();
    for (const op of ResolveAllowedOperations(requirements)) {
        keys.add(op.operationKey);
    }

    const remoteOps: RuntimeValue = Reflect.get(requirements, 'remoteOperations');
    if (Array.isArray(remoteOps)) {
        for (const entry of remoteOps) {
            if (typeof entry === 'string') {
                if (IsValidOperationKey(entry)) {
                    keys.add(entry);
                }
            } else if (IsComponentOperationDataRequirement(entry)) {
                keys.add(entry.operationKey);
            } else if (entry && typeof entry === 'object') {
                const named = Reflect.get(entry, 'name');
                if (typeof named === 'string' && IsValidOperationKey(named)) {
                    keys.add(named);
                }
            }
        }
    }

    return Array.from(keys);
}

/**
 * Returns `true` iff `operationKey` is valid and explicitly listed in `spec.dataRequirements.remoteOperations`
 * (or `spec.dataRequirements.operations`).
 */
export function IsRemoteOperationAllowedForSpec(
    spec: ComponentSpec | null | undefined,
    operationKey: string,
): boolean {
    if (!IsValidOperationKey(operationKey)) {
        return false;
    }
    const allowed = ResolveAllowedRemoteOperationKeys(spec);
    return allowed.includes(operationKey);
}

/**
 * Executes a Remote Operation through `Metadata.Provider` (via `IRemoteOperationProvider.RouteOperation`)
 * ONLY when `operationKey` passes closed allowlist validation against `spec.dataRequirements.remoteOperations`.
 *
 * Rejects with a descriptive `Error` whenever the key is omitted, invalid/wildcarded, or unlisted.
 */
export async function ExecuteAllowlistedRemoteOperation(
    spec: ComponentSpec | null | undefined,
    operationKey: string,
    input: JsonObject = {},
    providerOverride?: IMetadataProvider | IRemoteOperationProvider | null,
): Promise<MobileRemoteOperationResult> {
    if (!IsValidOperationKey(operationKey)) {
        throw new Error(
            `Remote operation "${operationKey}" rejected: operation key must be a valid non-wildcard identifier.`,
        );
    }
    if (!IsRemoteOperationAllowedForSpec(spec, operationKey)) {
        throw new Error(
            `Remote operation "${operationKey}" rejected: not explicitly listed in spec.dataRequirements.remoteOperations.`,
        );
    }

    const provider = providerOverride ?? Metadata.Provider; // global-provider-ok: single-session RN client fallback when caller omits explicit provider
    if (!isRemoteOperationProvider(provider)) {
        throw new Error(
            `Remote operation "${operationKey}" failed: active metadata provider does not support RouteOperation.`,
        );
    }

    const safeInput: JsonObject = IsJsonObject(input) ? input : {};
    const result: RemoteOpResult<JsonValue> = await provider.RouteOperation<JsonObject, JsonValue>(
        operationKey,
        safeInput,
    );
    return {
        Success: result.Success,
        ResultCode: result.ResultCode ?? (result.Success ? 'SUCCESS' : 'EXECUTION_ERROR'),
        Output: result.Output,
        ErrorMessage: result.ErrorMessage,
        Handle: result.Handle,
    };
}
