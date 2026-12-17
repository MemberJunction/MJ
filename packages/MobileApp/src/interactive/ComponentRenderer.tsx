import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Metadata } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import type {
    JsonObject,
    WidgetInvokeActionRequest,
    WidgetInvokeActionResult,
    WidgetOpenRecordRequest,
    WidgetSizeClass,
    WidgetSurface,
} from '@memberjunction/interactive-component-types';
import { UseTheme } from '@/theme/ThemeContext';
import { Spacing } from '@/theme/tokens';
import { AssessSpec, type RenderMode } from './mobile-safety';
import { DesktopFallback, InteractiveComponentRenderer } from './InteractiveComponentRenderer';
import { BuildMobileComponentStyles } from './component-styles';
import { BuildSaveUserSettings, LoadUserSettings } from './user-settings';
import { ResolveHierarchy } from './hierarchy-resolver';
import { DomComponentHost } from './dom-host/DomComponentHost';
import { DeclaredGlobals, LoadDomHostLibraries } from './dom-host/library-definitions';
import type { DomHostLibrary } from './dom-host/bridge-protocol';
import type { MobileWidgetHostProps } from './widget-host-bridge';

/**
 * @fileoverview Chooses which of the two renderers a component goes to (native RN or DOM WebView)
 * while forwarding unified `WidgetHostProps` (`sizeClass`, `placementId`, `surfaceKind`, `settings`,
 * `onRecordOpenRequested`, `onActionRequested`).
 */

/** Props accepted by {@link ComponentRenderer}. */
export type ComponentRendererProps = {
    spec: ComponentSpec;  // case-violation-ok-legacy-back-compat: React component prop contract
    WidgetHost?: MobileWidgetHostProps;
    sizeClass?: WidgetSizeClass;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    placementId?: string;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    surfaceKind?: WidgetSurface;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    settings?: Readonly<JsonObject>;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    onRecordOpenRequested?: (request: WidgetOpenRecordRequest) => void | Promise<void>;  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
    onActionRequested?: (  // case-violation-ok-legacy-back-compat: AC-MOB-2 WidgetHostProps prop contract
        request: WidgetInvokeActionRequest,
    ) => Promise<WidgetInvokeActionResult> | WidgetInvokeActionResult;
    componentProps?: JsonObject;  // case-violation-ok-legacy-back-compat: React component prop contract
};

/** The resolved hierarchy and everything derived from it, settled before either renderer runs. */
type Prepared = {
    Spec: ComponentSpec;
    Mode: RenderMode;
    Reason?: string;
    SavedUserSettings: JsonObject;
    Libraries: DomHostLibrary[];
};

/**
 * Renders an interactive component or widget through whichever renderer suits it
 * (native RN MJ UI Primitives or P7 local React 19 DOM WebView).
 */
export function ComponentRenderer({
    spec,
    WidgetHost,
    sizeClass,
    placementId,
    surfaceKind,
    settings,
    onRecordOpenRequested,
    onActionRequested,
    componentProps,
}: ComponentRendererProps): React.ReactElement {
    const { Colors, Mode, Derived } = UseTheme();
    const [prepared, setPrepared] = useState<Prepared | null>(null);
    const activeThemeTokens = Mode === 'dark' ? Derived.tokens.dark : Derived.tokens.light;
    const componentStyles = useMemo(
        () => BuildMobileComponentStyles(spec, activeThemeTokens),
        [spec, activeThemeTokens],
    );

    useEffect(() => {
        let active = true;
        void (async () => {
            const user = Metadata.Provider?.CurrentUser;
            const hierarchy = await ResolveHierarchy(spec, user);
            const resolved = hierarchy.Spec ?? spec;

            const assessment = AssessSpec(resolved);
            const savedUserSettings = (await LoadUserSettings(spec, user)) as JsonObject;
            const libraries =
                assessment.Mode === 'dom'
                    ? await LoadDomHostLibraries(DeclaredGlobals(resolved, hierarchy.Libraries), user)
                    : [];

            if (!active) return;
            setPrepared({
                Spec: resolved,
                Mode: assessment.Mode,
                Reason: assessment.reason,
                SavedUserSettings: savedUserSettings,
                Libraries: libraries,
            });
        })();
        return () => {
            active = false;
        };
    }, [spec]);

    if (!prepared) {
        return (
            <View style={styles.center}>
                <ActivityIndicator color={Colors.brand} />
            </View>
        );
    }

    if (prepared.Mode === 'none') {
        return <DesktopFallback reason={prepared.Reason} />;
    }
    if (prepared.Mode === 'native') {
        return (
            <InteractiveComponentRenderer
                spec={prepared.Spec}
                widgetHost={WidgetHost}
                sizeClass={sizeClass}
                placementId={placementId}
                surfaceKind={surfaceKind}
                settings={settings}
                onRecordOpenRequested={onRecordOpenRequested}
                onActionRequested={onActionRequested}
                componentProps={componentProps}
            />
        );
    }

    return (
        <DomComponentHost
            Spec={prepared.Spec}
            Libraries={prepared.Libraries}
            Styles={componentStyles}
            SavedUserSettings={prepared.SavedUserSettings}
            OnSaveUserSettings={BuildSaveUserSettings(spec, Metadata.Provider?.CurrentUser, prepared.SavedUserSettings)}
            OnNotify={(message, style) => console.log(`[component:${style}] ${message}`)}
            WidgetHost={WidgetHost}
            sizeClass={sizeClass}
            placementId={placementId}
            surfaceKind={surfaceKind}
            settings={settings}
            onRecordOpenRequested={onRecordOpenRequested}
            onActionRequested={onActionRequested}
            ComponentProps={componentProps}
        />
    );
}

const styles = StyleSheet.create({
    center: { paddingVertical: Spacing.xxxl, alignItems: 'center', justifyContent: 'center' },
});
