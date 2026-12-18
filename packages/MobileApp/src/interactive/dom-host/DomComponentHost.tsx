import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { Metadata, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import { createRuntimeUtilities, resolveEntityRecordKey } from '@memberjunction/react-runtime';
import {
    IsJsonObject,
    IsNonEmptyString,
    WidgetEventNames,
    type ComponentStyles,
    type ComponentUtilities,
    type JsonObject,
    type RuntimeValue,
    type WidgetInvokeActionRequest,
    type WidgetInvokeActionResult,
    type WidgetOpenRecordRequest,
    type WidgetRecordKeyField,
    type WidgetSizeClass,
    type WidgetSurface,
} from '@memberjunction/interactive-component-types';
import { router } from 'expo-router';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import { BuildHostPage } from './host-page';
import { CapturedData } from '../captured-data';
import { CapturedDataFallback } from '../CapturedDataFallback';
import {
    ExecuteAllowlistedRemoteOperation,
    ResolveMobileWidgetHostProps,
    type MobileWidgetHostProps,
    type ResolvedMobileWidgetHost,
} from '../widget-host-bridge';
import {
    DecodeBridgeRunViewResult,
    EncodeBridgeRunViewResult,
    NormalizeBridgeRunQueryResult,
    ParsePageMessage,
    SerializeNativeMessage,
    type BridgeEntityMeta,
    type BridgeMethod,
    type BridgeRunQueryResult,
    type BridgeRunViewParams,
    type BridgeRunViewResult,
    type DomHostLibrary,
    type InitMessage,
} from './bridge-protocol';

/**
 * @fileoverview The native half of the DOM host: a WebView plus the bridge that serves it.
 *
 * The page renders; this answers. Every MemberJunction call the component makes arrives here as a
 * named request and is executed against the app's own provider — with P11 `RunView` Date vs
 * `RunQuery` string normalization over `postMessage`, `WidgetHostProps` upward intents, and
 * closed allowlist enforcement for `ops.Execute` against `spec.dataRequirements.remoteOperations`.
 */

/** What the host needs to mount a component in a WebView, including optional WidgetHostProps. */
export type DomComponentHostProps = {
    /** The spec to render. */
    Spec: ComponentSpec;
    /** Library definitions from `MJ: Component Libraries`, for the globals the spec declares. */
    Libraries: DomHostLibrary[];
    /** Theme-resolved styles, matching what the native renderer passes. */
    Styles: ComponentStyles | JsonObject | RuntimeValue;
    /** This user's saved settings for the component. */
    SavedUserSettings: JsonObject;
    /** Called when the component saves settings, so the host persists them the usual way. */
    OnSaveUserSettings: (settings: JsonObject) => void;
    /** Called when the component raises a notification. */
    OnNotify: (message: string, style: string) => void;
    /** Optional unified WidgetHostProps descriptor (`componentRole: 'widget'`). */
    WidgetHost?: MobileWidgetHostProps;
    /** Optional WidgetHostProps direct field: layout size class. */
    sizeClass?: WidgetSizeClass;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    /** Optional WidgetHostProps direct field: stable placement ID. */
    placementId?: string;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    /** Optional WidgetHostProps direct field: target surface kind. */
    surfaceKind?: WidgetSurface;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    /** Optional WidgetHostProps direct field: hydrated placement settings. */
    settings?: Readonly<JsonObject>;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    /** Optional WidgetHostProps direct field: upward record-open intent callback. */
    onRecordOpenRequested?: (request: WidgetOpenRecordRequest) => void | Promise<void>;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    /** Optional WidgetHostProps direct field: upward action invocation intent callback. */
    onActionRequested?: (  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
        request: WidgetInvokeActionRequest,
    ) => Promise<WidgetInvokeActionResult> | WidgetInvokeActionResult;
    /** Optional static component props merged into `props` / `data`. */
    ComponentProps?: JsonObject;
    /** Optional P7 asset base URL override for local packaged WebView assets. */
    AssetBaseUrl?: string;
};

/** Context injected into {@link ServeDomBridgeRequest} for bridge RPC execution and testing. */
export interface DomBridgeRequestContext {
    Spec: ComponentSpec;
    WidgetHost: ResolvedMobileWidgetHost;
    Utilities?: ComponentUtilities;
    Provider?: IMetadataProvider | IRemoteOperationProvider | null;
}

/** Height used before the page reports its own — tall enough that a chart is not clipped on arrival. */
const INITIAL_HEIGHT = 260; // 260px pre-measurement height before ResizeObserver reports content height

/** Upper bound on reported height, so a runaway layout cannot produce an unscrollable screen. */
const MAX_HEIGHT = 4000; // 4000px safety ceiling to prevent runaway WebView layouts

let sharedUtilities: ComponentUtilities | null = null;

/** Lazily builds the shared utilities object. */
function getUtilities(): ComponentUtilities {
    if (!sharedUtilities) {
        sharedUtilities = createRuntimeUtilities().buildUtilities(false, Metadata.Provider);
    }
    return sharedUtilities;
}

function buildBridgeEntityMetadata(u: ComponentUtilities): BridgeEntityMeta[] {
    return (u.md.Entities ?? []).map((e) => ({
        Name: e.Name,
        Fields: Array.isArray(e.Fields)
            ? e.Fields.map((f) => ({
                  Name: f.Name,
                  CodeName: f.CodeName,
                  Type: f.Type,
                  TSType: f.TSType,
              }))
            : [],
    }));
}

/**
 * Executes one bridged request against the app's provider with P11 normalization and
 * closed `ops.Execute` allowlist enforcement against `spec.dataRequirements.remoteOperations`.
 */
export async function ServeDomBridgeRequest(
    method: BridgeMethod,
    args: RuntimeValue[],
    captured: CapturedData,
    context: DomBridgeRequestContext,
): Promise<RuntimeValue> {
    const u = context.Utilities ?? getUtilities();
    const entityMeta = buildBridgeEntityMetadata(u);

    const record = (source: string, result: BridgeRunViewResult | BridgeRunQueryResult): void => {
        try {
            captured.Record(source, result.Results);
        } catch {
            /* best effort — capturing must never change what the component received */
        }
    };

    switch (method) {
        case 'rv.RunView': {
            const p = args[0] as Parameters<typeof u.rv.RunView>[0];
            const rawResult = (await u.rv.RunView(p)) as BridgeRunViewResult;
            const decoded = DecodeBridgeRunViewResult(rawResult, p as BridgeRunViewParams, entityMeta);
            record(String(p?.EntityName ?? 'View'), decoded);
            return EncodeBridgeRunViewResult(p as BridgeRunViewParams, rawResult, entityMeta);
        }
        case 'rv.RunViews': {
            const p = args[0] as Parameters<typeof u.rv.RunViews>[0];
            const rawResults = (await u.rv.RunViews(p)) as BridgeRunViewResult[];
            return (rawResults ?? []).map((res, i) => {
                const viewParams = p?.[i] as BridgeRunViewParams | undefined;
                const decoded = DecodeBridgeRunViewResult(res, viewParams, entityMeta);
                record(String(viewParams?.EntityName ?? `View ${i + 1}`), decoded);
                return EncodeBridgeRunViewResult(viewParams, res, entityMeta);
            });
        }
        case 'rq.RunQuery': {
            const p = args[0] as Parameters<typeof u.rq.RunQuery>[0];
            const rawResult = (await u.rq.RunQuery(p)) as BridgeRunQueryResult;
            const normalized = NormalizeBridgeRunQueryResult(rawResult);
            record(String(p?.QueryName ?? p?.QueryID ?? 'Query'), normalized);
            return normalized;
        }
        case 'md.Entities':
            return (u.md.Entities ?? []).map((e) => ({
                Name: e.Name,
                SchemaName: e.SchemaName,
                BaseView: e.BaseView,
                Description: e.Description,
            }));

        case 'ops.Execute': {
            const operationKey = typeof args[0] === 'string' ? args[0] : '';
            const input = IsJsonObject(args[1]) ? args[1] : {};
            return ExecuteAllowlistedRemoteOperation(context.Spec, operationKey, input, context.Provider);
        }

        case 'widget.InvokeAction': {
            const req = IsJsonObject(args[0]) ? args[0] : {};
            const actionName = typeof req['actionName'] === 'string' ? req['actionName'] : '';
            if (!IsNonEmptyString(actionName)) {
                return {
                    success: false,
                    resultCode: 'INVALID_ACTION_REQUEST',
                    message: 'widget.InvokeAction requires a non-empty actionName.',
                };
            }
            const actionReq: WidgetInvokeActionRequest = {
                actionName,
                actionId: typeof req['actionId'] === 'string' ? req['actionId'] : undefined,
                params: IsJsonObject(req['params']) ? req['params'] : undefined,
            };
            return context.WidgetHost.WidgetProps.onInvokeAction(actionReq);
        }

        case 'ai.ExecutePrompt':
            return requireCapability(u.ai, 'ai').ExecutePrompt(args[0] as never);
        case 'ai.EmbedText':
            return requireCapability(u.ai, 'ai').EmbedText(args[0] as never);

        case 'ml.listModels':
            return requireCapability(u.ml, 'ml').listModels(args[0] as never);
        case 'ml.score':
            return requireCapability(u.ml, 'ml').score(args[0] as string, args[1] as never, args[2] as never);

        case 'search.Search':
            return requireCapability(u.search, 'search').Search(args[0] as never);
        case 'search.PreviewSearch':
            return requireCapability(u.search, 'search').PreviewSearch(args[0] as string, args[1] as number | undefined);

        default:
            throw new Error(`Unsupported bridge method: ${String(method)}`);
    }
}

function requireCapability<T>(value: T | undefined, name: string): T {
    if (!value) {
        throw new Error(`The ${name} capability is not available in this environment.`);
    }
    return value;
}

/**
 * Renders a component inside a real browser document backed by P7 local React 19 assets.
 *
 * @param props See {@link DomComponentHostProps}.
 */
export function DomComponentHost({
    Spec,
    Libraries,
    Styles,
    SavedUserSettings,
    OnSaveUserSettings,
    OnNotify,
    WidgetHost,
    sizeClass,
    placementId,
    surfaceKind,
    settings,
    onRecordOpenRequested,
    onActionRequested,
    ComponentProps,
    AssetBaseUrl,
}: DomComponentHostProps): React.ReactElement {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const webRef = useRef<WebView>(null);
    const [height, setHeight] = useState(INITIAL_HEIGHT);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const captured = useRef(new CapturedData()).current;
    const [failed, setFailed] = useState(false);

    const mergedWidgetHost = useMemo<MobileWidgetHostProps | undefined>(() => {
        if (
            !WidgetHost
            && sizeClass === undefined
            && placementId === undefined
            && surfaceKind === undefined
            && settings === undefined
            && !onRecordOpenRequested
            && !onActionRequested
        ) {
            return undefined;
        }
        return {
            ...WidgetHost,
            ...(sizeClass !== undefined ? { sizeClass } : {}),
            ...(placementId !== undefined ? { placementId } : {}),
            ...(surfaceKind !== undefined ? { surfaceKind } : {}),
            ...(settings !== undefined ? { settings } : {}),
            ...(onRecordOpenRequested ? { onRecordOpenRequested } : {}),
            ...(onActionRequested ? { onActionRequested } : {}),
        };
    }, [WidgetHost, sizeClass, placementId, surfaceKind, settings, onRecordOpenRequested, onActionRequested]);

    const resolvedWidgetHost = useMemo(
        () =>
            ResolveMobileWidgetHostProps(Spec, mergedWidgetHost, {
                SavedUserSettings,
                OnNotify,
                OnSaveUserSettings,
            }),
        [Spec, mergedWidgetHost, SavedUserSettings, OnNotify, OnSaveUserSettings],
    );

    const html = useMemo(() => BuildHostPage(Libraries, { AssetBaseUrl }), [Libraries, AssetBaseUrl]);

    const post = useCallback((message: Parameters<typeof SerializeNativeMessage>[0]) => {
        webRef.current?.injectJavaScript(SerializeNativeMessage(message));
    }, []);

    const sendInit = useCallback(() => {
        const init: InitMessage = {
            Type: 'init',
            Spec,
            Libraries,
            Styles,
            SavedUserSettings,
            ...(ComponentProps !== undefined ? { ComponentProps } : {}),
            WidgetHost: resolvedWidgetHost.HasWidgetHost ? resolvedWidgetHost.SerializableState : null,
        };
        post(init);
    }, [Spec, Libraries, Styles, SavedUserSettings, ComponentProps, resolvedWidgetHost, post]);

    const onMessage = useCallback(
        (event: WebViewMessageEvent) => {
            const message = ParsePageMessage(event.nativeEvent.data);
            if (!message) return;

            switch (message.Type) {
                case 'ready':
                    setReady(true);
                    return;

                case 'height':
                    setHeight(Math.min(Math.ceil(message.Pixels), MAX_HEIGHT));
                    return;

                case 'error':
                    setError(message.Message);
                    setReady(true);
                    if (!ready) setFailed(true);
                    return;

                case 'rpc':
                    void ServeDomBridgeRequest(message.Method, message.Args, captured, {
                        Spec,
                        WidgetHost: resolvedWidgetHost,
                    })
                        .then((value) => post({ Type: 'rpc-result', ID: message.ID, Value: value }))
                        .catch((e: Error | string) =>
                            post({
                                Type: 'rpc-result',
                                ID: message.ID,
                                Error: e instanceof Error ? e.message : String(e),
                            }),
                        );
                    return;

                case 'callback':
                    handleBridgeCallback(
                        message.Name,
                        message.Args,
                        resolvedWidgetHost,
                        OnSaveUserSettings,
                        OnNotify,
                    );
                    return;
            }
        },
        [post, Spec, resolvedWidgetHost, OnSaveUserSettings, OnNotify, captured, ready],
    );

    if (failed && captured.HasData) {
        return <CapturedDataFallback Reason={error ?? undefined} Tables={captured.ToTables()} />;
    }

    return (
        <View style={styles.wrap}>
            <WebView
                ref={webRef}
                source={{ html, baseUrl: 'https://localhost' }}
                originWhitelist={['*']}
                onLoadEnd={sendInit}
                onMessage={onMessage}
                style={[styles.web, { height }]}
                scrollEnabled={false}
                nestedScrollEnabled={false}
                javaScriptEnabled
                domStorageEnabled
                setSupportMultipleWindows={false}
                onShouldStartLoadWithRequest={(req) => req.url.startsWith('https://localhost')}
                onError={() =>
                    setError('This component could not be loaded. It needs a connection the first time it runs.')
                }
            />

            {!ready ? (
                <View style={styles.overlay} pointerEvents="none">
                    <ActivityIndicator color={Colors.brand} />
                    <Text style={styles.loadingText}>Rendering with desktop libraries…</Text>
                </View>
            ) : null}

            {error && !ready ? <Text style={styles.errorText}>{error}</Text> : null}
        </View>
    );
}

function extractPrimaryKey(primaryKeyRaw: RuntimeValue): WidgetOpenRecordRequest['primaryKey'] {
    if (IsJsonObject(primaryKeyRaw)) {
        const out: Record<string, string | number> = {};
        for (const [k, v] of Object.entries(primaryKeyRaw)) {
            if (typeof v === 'string' || typeof v === 'number') {
                out[k] = v;
            }
        }
        return out;
    }
    if (Array.isArray(primaryKeyRaw)) {
        const out: WidgetRecordKeyField[] = [];
        for (const item of primaryKeyRaw) {
            if (IsJsonObject(item)) {
                const fieldName = item['fieldName'];
                const val = item['value'];
                if (typeof fieldName === 'string' && (typeof val === 'string' || typeof val === 'number')) {
                    out.push({ fieldName, value: val });
                }
            }
        }
        return out;
    }
    return {};
}

function handleBridgeCallback(
    name: string,
    args: RuntimeValue[],
    widgetHost: ResolvedMobileWidgetHost,
    onSaveUserSettings: (settings: JsonObject) => void,
    onNotify: (message: string, style: string) => void,
): void {
    switch (name) {
        case 'OpenRecord': {
            const req = IsJsonObject(args[0]) ? args[0] : {};
            const entityName = typeof req['entityName'] === 'string' ? req['entityName'] : '';
            if (!entityName) return;
            const openReq: WidgetOpenRecordRequest = {
                entityName,
                primaryKey: extractPrimaryKey(req['primaryKey']),
            };
            void widgetHost.WidgetProps.onOpenRecord(openReq);
            return;
        }
        case 'OpenEntityRecord': {
            const entityName = String(args[0] ?? '');
            const keyArg = args[1];
            if (!entityName) return;
            if (widgetHost.HasWidgetHost && IsJsonObject(keyArg)) {
                void widgetHost.WidgetProps.onOpenRecord({
                    entityName,
                    primaryKey: extractPrimaryKey(keyArg),
                });
                return;
            }
            const provider = Metadata.Provider;
            if (!provider) return;
            void resolveEntityRecordKey(entityName, keyArg as never, provider).then((resolved) => {
                if (!resolved) return;
                router.push({
                    pathname: '/explorer/record/[id]',
                    params: { id: resolved.ToCompactURLSegment(), entity: entityName },
                });
            });
            return;
        }
        case 'CreateSimpleNotification':
            onNotify(String(args[0] ?? ''), String(args[1] ?? 'info'));
            return;
        case 'SaveUserSettings':
            onSaveUserSettings(IsJsonObject(args[0]) ? args[0] : {});
            return;
        case 'NotifyEvent': {
            const eventName = typeof args[0] === 'string' ? args[0] : '';
            const eventArgs = IsJsonObject(args[1]) ? args[1] : null;
            if (!eventArgs) return;
            if (eventName === WidgetEventNames.RecordOpenRequested && IsJsonObject(eventArgs['request'])) {
                const req = eventArgs['request'];
                const entityName = typeof req['entityName'] === 'string' ? req['entityName'] : '';
                if (entityName) {
                    const openReq: WidgetOpenRecordRequest = {
                        entityName,
                        primaryKey: extractPrimaryKey(req['primaryKey']),
                    };
                    void widgetHost.WidgetProps.onOpenRecord(openReq);
                }
            } else if (eventName === WidgetEventNames.ActionRequested && IsJsonObject(eventArgs['request'])) {
                const req = eventArgs['request'];
                const actionName = typeof req['actionName'] === 'string' ? req['actionName'] : '';
                if (actionName) {
                    const actionReq: WidgetInvokeActionRequest = {
                        actionName,
                        actionId: typeof req['actionId'] === 'string' ? req['actionId'] : undefined,
                        params: IsJsonObject(req['params']) ? req['params'] : undefined,
                    };
                    void widgetHost.WidgetProps.onInvokeAction(actionReq);
                }
            } else if (eventName === WidgetEventNames.UserSettingsSaveRequested && IsJsonObject(eventArgs['settings'])) {
                void widgetHost.WidgetProps.onSaveUserSettings(eventArgs['settings']);
            }
            return;
        }
    }
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    wrap: { position: 'relative' },
    web: { backgroundColor: 'transparent', width: '100%' },
    overlay: {
        ...StyleSheet.absoluteFillObject,
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.sm,
    },
    loadingText: { fontSize: Type.small, color: Colors.ink3 },
    errorText: {
        marginTop: Spacing.sm,
        padding: Spacing.md,
        fontSize: Type.small,
        color: Colors.ink2,
        backgroundColor: Colors.surface2,
        borderRadius: Radius.lg,
    },
});
