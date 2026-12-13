/**
 * @fileoverview Renders an interactive component artifact or widget natively.
 *
 * Injects `props.primitives` (all 10 core RN MJ UI Primitives from `rn-primitives.ts`),
 * supports `WidgetHostProps` (`sizeClass`, `placementId`, `surfaceKind`, `settings`,
 * `onRecordOpenRequested`, `onActionRequested`), and attaches closed allowlist-enforced
 * `utilities.ops.Execute` against `spec.dataRequirements.remoteOperations`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Metadata } from '@memberjunction/core';
import { resolveEntityRecordKey } from '@memberjunction/react-runtime';
import type { ComponentProps as RuntimeComponentProps, ComponentSpec } from '@memberjunction/react-runtime';
import {
    IsJsonObject,
    WidgetEventNames,
    type BaseEventArgs,
    type JsonObject,
    type RuntimeValue,
    type WidgetActionRequestedArgs,
    type WidgetInvokeActionRequest,
    type WidgetInvokeActionResult,
    type WidgetNotificationRequestedArgs,
    type WidgetOpenRecordRequest,
    type WidgetRecordOpenRequestedArgs,
    type WidgetSizeClass,
    type WidgetSurface,
    type WidgetUserSettingsSaveRequestedArgs,
} from '@memberjunction/interactive-component-types';
import { Icons } from '@/components/Icon';
import { Colors, Radius, Spacing, Type } from '@/theme/tokens';
import { GetInteractiveRuntime } from './runtime-loader';
import { ShimReact } from './react-native-shim';
import { BuildMobileComponentStyles } from './component-styles';
import { BuildSaveUserSettings, LoadUserSettings } from './user-settings';
import { ResolveHierarchy } from './hierarchy-resolver';
import { CapturedData, WrapUtilitiesWithCapture } from './captured-data';
import { CapturedDataFallback } from './CapturedDataFallback';
import { CreateMobileUIPrimitiveRegistry, type MobileUIPrimitiveRegistry } from './rn-primitives';
import {
    ExecuteAllowlistedRemoteOperation,
    ResolveMobileWidgetHostProps,
    type MobileWidgetHostProps,
    type ResolvedMobileWidgetHost,
} from './widget-host-bridge';

/** Props accepted by {@link InteractiveComponentRenderer}. */
export type InteractiveComponentRendererProps = {
    spec: ComponentSpec;  // case-violation-ok-legacy-back-compat: React component prop contract
    /** Optional unified WidgetHostProps descriptor (`componentRole: 'widget'`). */
    widgetHost?: MobileWidgetHostProps;  // case-violation-ok-legacy-back-compat: React component prop contract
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
    componentProps?: JsonObject;  // case-violation-ok-legacy-back-compat: React component prop contract
};

/** A message a component raised through `callbacks.CreateSimpleNotification`. */
type ComponentNotice = { Message: string; Style: string };

/** Extended runtime prop bag handed to compiled native React components. */
type MobileRuntimeProps = RuntimeComponentProps & {
    primitives: MobileUIPrimitiveRegistry;
    libraries: object;
    savedUserSettings: JsonObject;
    onSaveUserSettings: (settings: JsonObject) => void;
    [key: string]: RuntimeValue;
};

/** A compiled interactive component: a React component over the runtime prop bag. */
type CompiledComponent = React.ComponentType<MobileRuntimeProps>;

/** An error-boundary component produced by the runtime's `createErrorBoundary`. */
type BoundaryComponent = React.ComponentType<{ children?: React.ReactNode }>;

/** Internal load state for the async compile pipeline. */
type LoadState =
    | { status: 'loading' }
    | { status: 'ready'; Compiled: CompiledComponent; Boundary: BoundaryComponent; props: MobileRuntimeProps }
    | { status: 'failed'; reason: string };

/**
 * Render an interactive component artifact or widget natively.
 */
export function InteractiveComponentRenderer({
    spec,
    widgetHost,
    sizeClass,
    placementId,
    surfaceKind,
    settings,
    onRecordOpenRequested,
    onActionRequested,
    componentProps,
}: InteractiveComponentRendererProps): React.ReactElement {
    const [notice, setNotice] = useState<ComponentNotice | null>(null);

    const notify = useRef((message: string, style: string) => {
        setNotice({ Message: message, Style: style });
    }).current;

    const mergedWidgetHost = useMemo<MobileWidgetHostProps | undefined>(() => {
        if (
            !widgetHost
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
            ...widgetHost,
            ...(sizeClass !== undefined ? { sizeClass } : {}),
            ...(placementId !== undefined ? { placementId } : {}),
            ...(surfaceKind !== undefined ? { surfaceKind } : {}),
            ...(settings !== undefined ? { settings } : {}),
            ...(onRecordOpenRequested ? { onRecordOpenRequested } : {}),
            ...(onActionRequested ? { onActionRequested } : {}),
        };
    }, [widgetHost, sizeClass, placementId, surfaceKind, settings, onRecordOpenRequested, onActionRequested]);

    const dismiss = useCallback(() => setNotice(null), []);
    const state = useCompiledComponent(spec, notify, mergedWidgetHost, componentProps);

    if (state.status === 'loading') {
        return (
            <View style={styles.center}>
                <ActivityIndicator color={Colors.brand} />
            </View>
        );
    }
    if (state.status === 'failed') {
        return <DesktopFallback reason={state.reason} />;
    }

    const { Compiled, Boundary, props } = state;
    return (
        <View>
            {notice ? <ComponentNoticeBanner Notice={notice} OnDismiss={dismiss} /> : null}
            <Boundary>
                <Compiled {...props} />
            </Boundary>
        </View>
    );
}

function ComponentNoticeBanner({ Notice, OnDismiss }: { Notice: ComponentNotice; OnDismiss: () => void }) {
    const tone = NOTICE_TONES[Notice.Style] ?? NOTICE_TONES.info;
    return (
        <Pressable
            style={[styles.notice, { backgroundColor: tone.Background, borderColor: tone.Border }]}
            accessibilityRole="button"
            accessibilityLabel={`Dismiss notification: ${Notice.Message}`}
            onPress={OnDismiss}
        >
            <Text style={[styles.noticeText, { color: tone.Text }]}>{Notice.Message}</Text>
            <Icons.X size={15} color={tone.Text} strokeWidth={2} />
        </Pressable>
    );
}

const NOTICE_TONES: Readonly<Record<string, { Background: string; Border: string; Text: string }>> = {
    success: { Background: Colors.positiveSoft, Border: Colors.positive, Text: Colors.positive },
    error: { Background: Colors.dangerSoft, Border: Colors.danger, Text: Colors.danger },
    warning: { Background: Colors.warnSoft, Border: Colors.warn, Text: Colors.warn },
    info: { Background: Colors.brandSoft, Border: Colors.line2, Text: Colors.ink },
    none: { Background: Colors.surface2, Border: Colors.line2, Text: Colors.ink2 },
};

function useCompiledComponent(
    spec: ComponentSpec,
    notify: (message: string, style: string) => void,
    widgetHost: MobileWidgetHostProps | undefined,
    componentProps: JsonObject | undefined,
): LoadState {
    const [state, setState] = useState<LoadState>({ status: 'loading' });

    useEffect(() => {
        let active = true;
        void compileSpec(spec, notify, widgetHost, componentProps).then((next) => {
            if (active) {
                setState(next);
            }
        });
        return () => {
            active = false;
        };
    }, [spec, notify, widgetHost, componentProps]);

    return state;
}

async function compileSpec(
    spec: ComponentSpec,
    notify: (message: string, style: string) => void,
    widgetHost: MobileWidgetHostProps | undefined,
    componentProps: JsonObject | undefined,
): Promise<LoadState> {
    try {
        const runtime = await GetInteractiveRuntime();

        const user = Metadata.Provider?.CurrentUser;
        const hierarchy = await ResolveHierarchy(spec, user);

        const missing = await runtime.EnsureLibraries(spec, hierarchy.Libraries);
        if (missing.length > 0) {
            return { status: 'failed', reason: `This component needs ${missing.join(', ')}.` };
        }

        const result = await runtime.Manager.loadHierarchy(spec, {
            defaultNamespace: 'Global',
            defaultVersion: spec.version || runtime.GenerateComponentHierarchyHash(spec),
            returnType: 'both',
        });

        const compiled = UnwrapRootComponent(result.rootComponent);
        if (!result.success || !compiled) {
            if (hierarchy.Unresolved.length > 0) {
                return {
                    status: 'failed',
                    reason: `This component is built from parts that couldn't be loaded: ${hierarchy.Unresolved.join(', ')}.`,
                };
            }
            return { status: 'failed', reason: describeErrors(result.errors) };
        }

        const savedUserSettings = (await LoadUserSettings(spec, user)) as JsonObject;
        const saveSettingsFn = BuildSaveUserSettings(spec, user, savedUserSettings);
        const resolvedWidgetHost = ResolveMobileWidgetHostProps(spec, widgetHost, {
            SavedUserSettings: savedUserSettings,
            OnNotify: notify,
            OnSaveUserSettings: saveSettingsFn,
        });

        const captured = new CapturedData();
        const baseUtilities = WrapUtilitiesWithCapture(
            runtime.CreateRuntimeUtilities().buildUtilities(false, Metadata.Provider),
            captured,
        );
        const utilitiesWithOps = {
            ...baseUtilities,
            ops: {
                Execute: (operationKey: string, input: JsonObject = {}) =>
                    ExecuteAllowlistedRemoteOperation(spec, operationKey, input, Metadata.Provider),
            },
        };

        const builtProps = runtime.BuildComponentProps(
            componentProps ?? {},
            savedUserSettings,
            utilitiesWithOps,
            buildCallbacks(notify, resolvedWidgetHost),
            result.components ?? {},
            BuildMobileComponentStyles(spec),
        );

        const props: MobileRuntimeProps = {
            ...builtProps,
            ...(componentProps ?? {}),
            libraries: runtime.Libraries,
            primitives: CreateMobileUIPrimitiveRegistry({ CoarsePointer: true }),
            savedUserSettings,
            onSaveUserSettings: saveSettingsFn,
        };

        if (resolvedWidgetHost.HasWidgetHost) {
            const wh = resolvedWidgetHost.WidgetProps;
            props['componentRole'] = wh.componentRole;
            props['surface'] = wh.surface;
            props['surfaceKind'] = wh.surface;
            props['placementId'] = wh.placementId;
            props['sizeClass'] = wh.sizeClass;
            props['hostContext'] = wh.hostContext;
            props['userSettings'] = wh.userSettings;
            props['settings'] = wh.userSettings;
            if (wh.settingsSchema) {
                props['settingsSchema'] = wh.settingsSchema;
            }
            props['onOpenRecord'] = wh.onOpenRecord;
            props['onRecordOpenRequested'] = wh.onOpenRecord;
            props['onInvokeAction'] = wh.onInvokeAction;
            props['onActionRequested'] = wh.onInvokeAction;
            props['onNotify'] = wh.onNotify;
            props['onSaveUserSettings'] = wh.onSaveUserSettings;
        }

        const Boundary = runtime.CreateErrorBoundary(ShimReact, {
            fallback: <ComponentErrorFallback Captured={captured} />,
            logErrors: true,
            recovery: 'retry',
        }) as BoundaryComponent;
        return { status: 'ready', Compiled: compiled, Boundary, props };
    } catch {
        return { status: 'failed', reason: 'This interactive component could not be loaded on mobile.' };
    }
}

function UnwrapRootComponent(root: RuntimeValue): CompiledComponent | null {
    if (typeof root === 'function') return root as CompiledComponent;
    if (root && typeof root === 'object' && 'component' in root) {
        const inner = Reflect.get(root, 'component');
        if (typeof inner === 'function') return inner as CompiledComponent;
    }
    return null;
}

function describeErrors(errors: { componentName?: string; message: string }[] | undefined): string {
    if (errors && errors.length > 0) {
        const first = errors[0];
        return first.componentName ? `${first.componentName}: ${first.message}` : first.message;
    }
    return 'This interactive component could not be compiled on mobile.';
}

function buildCallbacks(
    notify: (message: string, style: string) => void,
    widgetHost: ResolvedMobileWidgetHost,
): Parameters<InteractiveRuntimeBuildProps>[3] {
    return {
        OpenEntityRecord: async (entityName, key) => {
            if (widgetHost.HasWidgetHost) {
                const pairs = key?.KeyValuePairs ?? [];
                const pkRecord: Record<string, string | number> = {};
                for (const pair of pairs) {
                    if (typeof pair.Value === 'string' || typeof pair.Value === 'number') {
                        pkRecord[pair.FieldName] = pair.Value;
                    } else if (pair.Value != null) {
                        pkRecord[pair.FieldName] = String(pair.Value);
                    }
                }
                await widgetHost.WidgetProps.onOpenRecord({ entityName, primaryKey: pkRecord });
                return;
            }
            const provider = Metadata.Provider;
            if (!provider) return;
            const resolved = await resolveEntityRecordKey(entityName, key, provider);
            if (!resolved) return;
            router.push({
                pathname: '/explorer/record/[id]',
                params: { id: resolved.ToCompactURLSegment(), entity: entityName },
            });
        },
        CreateSimpleNotification: (message, style) => {
            notify(message, style ?? 'info');
        },
        NotifyEvent: async (eventName: string, args: BaseEventArgs) => {
            if (eventName === WidgetEventNames.RecordOpenRequested) {
                const recordArgs = args as WidgetRecordOpenRequestedArgs;
                if (recordArgs?.request && !recordArgs.cancel) {
                    await widgetHost.WidgetProps.onOpenRecord(recordArgs.request);
                }
                return;
            }
            if (eventName === WidgetEventNames.ActionRequested) {
                const actionArgs = args as WidgetActionRequestedArgs;
                if (actionArgs?.request && !actionArgs.cancel) {
                    actionArgs.result = await widgetHost.WidgetProps.onInvokeAction(actionArgs.request);
                }
                return;
            }
            if (eventName === WidgetEventNames.NotificationRequested) {
                const notifyArgs = args as WidgetNotificationRequestedArgs;
                if (notifyArgs?.request) {
                    widgetHost.WidgetProps.onNotify(notifyArgs.request);
                }
                return;
            }
            if (eventName === WidgetEventNames.UserSettingsSaveRequested) {
                const saveArgs = args as WidgetUserSettingsSaveRequestedArgs;
                if (saveArgs?.settings && !saveArgs.cancel && IsJsonObject(saveArgs.settings)) {
                    await widgetHost.WidgetProps.onSaveUserSettings(saveArgs.settings);
                }
            }
        },
        RegisterMethod: () => {},
    };
}

type InteractiveRuntimeBuildProps = Awaited<ReturnType<typeof GetInteractiveRuntime>>['BuildComponentProps'];

function ComponentErrorFallback({ Captured }: { Captured: CapturedData }): React.ReactElement {
    if (Captured.HasData) {
        return <CapturedDataFallback Tables={Captured.ToTables()} />;
    }
    return <DesktopFallback reason="This interactive component ran into an error on mobile." />;
}

/**
 * Fallback card shown when a component can't or shouldn't render on-device.
 */
export function DesktopFallback({ reason }: { reason?: string }): React.ReactElement {
    return (
        <View style={styles.card}>
            <Icons.Sparkle size={22} color={Colors.brand} strokeWidth={2} />
            <Text style={styles.title}>Best viewed on desktop</Text>
            <Text style={styles.body}>{reason ?? 'This interactive component is best viewed on desktop.'}</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    center: { paddingVertical: Spacing.xxxl, alignItems: 'center', justifyContent: 'center' },
    notice: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: Spacing.sm,
        marginBottom: Spacing.md,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: Radius.lg,
    },
    noticeText: { flex: 1, fontSize: Type.small, lineHeight: 19 },
    card: {
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.lg,
        padding: Spacing.xl,
        alignItems: 'center',
        gap: Spacing.sm,
    },
    title: { fontSize: Type.bodyLarge, fontWeight: Type.semibold, color: Colors.ink },
    body: { fontSize: Type.small, color: Colors.ink3, textAlign: 'center', lineHeight: 18 },
});
