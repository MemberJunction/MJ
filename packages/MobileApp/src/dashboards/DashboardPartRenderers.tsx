/**
 * @fileoverview Mobile dashboard part renderers covering View, Query, Artifact, and
 * Component parts cleanly — using `@memberjunction/viewing-core`, `@memberjunction/dashboards-core`,
 * and `ComponentRenderer` (`DomComponentHost` sandbox) — while preserving an honest fallback
 * strictly for genuinely desktop-only Angular code widgets, WebURL panels, and custom unknown parts.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { DeriveWidgetSizeClass } from '@memberjunction/dashboards-core';
import {
    IsJsonObject,
    type RuntimeValue,
    type WidgetOpenRecordRequest,
} from '@memberjunction/interactive-component-types';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import { ArtifactContentView } from '@/artifacts/ArtifactContentView';
import { Chart } from '@/components/charts/Chart';
import { Icons } from '@/components/Icon';
import type { LoadedArtifact } from '@/data/services/artifacts';
import { LoadDashboardComponentSpec, type DashboardPart, type QueryRunResult } from '@/data/services/explorer';
import { useArtifact } from '@/hooks/useConversations';
import { useQueryRun } from '@/hooks/useExplorer';
import { ComponentRenderer } from '@/interactive/ComponentRenderer';
import { DefaultMobileOpenRecordHandler } from '@/interactive/widget-host-bridge';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';
import {
    AnalyzeDashboardQueryResult,
    FormatDashboardCell,
    IsDesktopOnlyComponentPart,
    IsPermissionDeniedMessage,
    MAX_PANEL_PREVIEW_ROWS,
    MAX_PANEL_ROW_COLUMNS,
    ResolveEmbeddedComponentSpec,
    ResolvePartFallbackCopy,
} from './part-state';
import { LoadDashboardViewPart, type DashboardViewPartResult } from './view-part-loader';

/** Dispatches a {@link DashboardPart} to its dedicated mobile renderer. */
export function DashboardPartCard({
    Part,
    DashboardId,
    IsTablet,
}: {
    Part: DashboardPart;
    DashboardId: string;
    IsTablet: boolean;
}) {
    switch (Part.kind) {
        case 'view':
            return <ViewPart Part={Part} />;
        case 'query':
            return <QueryPart Part={Part} IsTablet={IsTablet} />;
        case 'artifact':
            return <ArtifactPart Part={Part} />;
        case 'component':
            return <ComponentPart Part={Part} DashboardId={DashboardId} IsTablet={IsTablet} />;
        case 'weburl':
        case 'unknown':
        default:
            return <DesktopOnlyPart Part={Part} />;
    }
}

/** Card wrapper with an uppercase title header. */
export function DashboardPanelFrame({ Title, Children }: { Title: string; Children: ReactNode }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.panel}>
            <View style={styles.panelHead}>
                <Text style={styles.panelTitle} numberOfLines={1}>{Title.toUpperCase()}</Text>
            </View>
            {Children}
        </View>
    );
}

/** Presentational body for a `View` dashboard part (pure, testable without hooks). */
export function ViewPartBody({
    Title,
    Loading,
    Result,
    OnOpenRecord,
    OnOpenEntity,
}: {
    Title: string;
    Loading: boolean;
    Result: DashboardViewPartResult | null;
    OnOpenRecord?: (entityName: string, recordId: string) => void;
    OnOpenEntity?: (entityName: string) => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    return (
        <DashboardPanelFrame
            Title={Title}
            Children={
                Loading && !Result ? (
                    <View style={styles.partLoading} accessibilityLabel="Loading view panel">
                        <ActivityIndicator color={Colors.brand} />
                    </View>
                ) : !Result ? (
                    <Text style={styles.partEmpty}>No view data available.</Text>
                ) : Result.Status === 'permission-denied' ? (
                    <StatusMessage Tone="warn" Message={Result.Message} />
                ) : Result.Status === 'not-found' ? (
                    <Text style={styles.partEmpty}>{Result.Message}</Text>
                ) : Result.Status === 'error' ? (
                    <StatusMessage Tone="error" Message={Result.Message} />
                ) : Result.Status === 'empty' ? (
                    <Text style={styles.partEmpty}>No records match this view.</Text>
                ) : (
                    <>
                        <View style={styles.rowCards}>
                            {Result.Rows.slice(0, MAX_PANEL_PREVIEW_ROWS).map((row, idx) => (
                                <Pressable
                                    key={row.RecordId || `${Result.EntityName}-${idx}`}
                                    style={styles.rowCard}
                                    disabled={!row.RecordId || !OnOpenRecord}
                                    accessibilityRole="button"
                                    accessibilityLabel={`Open ${row.Title}`}
                                    onPress={() => {
                                        if (row.RecordId && OnOpenRecord) {
                                            OnOpenRecord(Result.EntityName, row.RecordId);
                                        }
                                    }}
                                >
                                    {row.Fields.slice(0, MAX_PANEL_ROW_COLUMNS).map((field) => (
                                        <View key={field.Key} style={styles.rowField}>
                                            <Text style={styles.rowFieldLabel} numberOfLines={1}>{field.Label}</Text>
                                            <Text style={styles.rowFieldValue} numberOfLines={2}>{field.Value}</Text>
                                        </View>
                                    ))}
                                </Pressable>
                            ))}
                        </View>
                        {OnOpenEntity ? (
                            <Pressable
                                style={styles.footerLink}
                                accessibilityRole="button"
                                accessibilityLabel={`Open ${Result.ViewName}`}
                                onPress={() => OnOpenEntity(Result.EntityName)}
                            >
                                <Text style={styles.footerLinkText}>
                                    {Result.TotalRowCount != null && Result.TotalRowCount > MAX_PANEL_PREVIEW_ROWS
                                        ? `View all ${Result.TotalRowCount} records`
                                        : `Open ${Result.EntityName}`}
                                </Text>
                                <Icons.ChevronRight size={15} color={Colors.brand} strokeWidth={2.2} />
                            </Pressable>
                        ) : null}
                    </>
                )
            }
        />
    );
}

/** Stateful `View` dashboard part powered by `@memberjunction/viewing-core`. */
function ViewPart({ Part }: { Part: DashboardPart }) {
    const [result, setResult] = useState<DashboardViewPartResult | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let active = true;
        setLoading(true);
        void LoadDashboardViewPart(Part.config)
            .then((res) => {
                if (active) setResult(res);
            })
            .catch((err: Error | string) => {
                if (!active) return;
                const msg = err instanceof Error ? err.message : String(err);
                setResult(
                    IsPermissionDeniedMessage(msg)
                        ? { Status: 'permission-denied', Message: msg }
                        : { Status: 'error', Message: msg },
                );
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [Part.config]);

    return (
        <ViewPartBody
            Title={Part.title}
            Loading={loading}
            Result={result}
            OnOpenRecord={(entityName, recordId) =>
                router.push({ pathname: '/explorer/record/[id]', params: { id: recordId, entity: entityName } })
            }
            OnOpenEntity={(entityName) =>
                router.push({ pathname: '/explorer/entity/[name]', params: { name: entityName } })
            }
        />
    );
}

/** Presentational body for a `Query` dashboard part (pure, testable without hooks). */
export function QueryPartBody({
    Title,
    QueryId,
    Loading,
    Result,
    ChartWidth,
    OnOpenQuery,
}: {
    Title: string;
    QueryId?: string;
    Loading: boolean;
    Result: QueryRunResult | null;
    ChartWidth: number;
    OnOpenQuery?: (queryId: string) => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    if (!QueryId) {
        return (
            <DashboardPanelFrame
                Title={Title}
                Children={<Text style={styles.partEmpty}>No saved query is configured for this panel.</Text>}
            />
        );
    }

    const failedMessage = Result && !Result.success ? (Result.errorMessage ?? 'Query failed.') : null;
    const isPermissionError = IsPermissionDeniedMessage(failedMessage);

    return (
        <DashboardPanelFrame
            Title={Title}
            Children={
                Loading && !Result ? (
                    <View style={styles.partLoading} accessibilityLabel="Loading query panel">
                        <ActivityIndicator color={Colors.brand} />
                    </View>
                ) : !Result || !Result.success ? (
                    <StatusMessage
                        Tone={isPermissionError ? 'warn' : 'error'}
                        Message={failedMessage ?? 'Query failed.'}
                    />
                ) : (
                    <>
                        <QueryResultBody Result={Result} Width={ChartWidth} />
                        {OnOpenQuery ? (
                            <Pressable
                                style={styles.footerLink}
                                accessibilityRole="button"
                                accessibilityLabel={`Open query ${Title}`}
                                onPress={() => OnOpenQuery(QueryId)}
                            >
                                <Text style={styles.footerLinkText}>Open query</Text>
                                <Icons.ChevronRight size={15} color={Colors.brand} strokeWidth={2.2} />
                            </Pressable>
                        ) : null}
                    </>
                )
            }
        />
    );
}

/** Stateful `Query` dashboard part. */
function QueryPart({ Part, IsTablet }: { Part: DashboardPart; IsTablet: boolean }) {
    const queryId = typeof Part.config['queryId'] === 'string' ? Part.config['queryId'].trim() || undefined : undefined;
    const { result, loading } = useQueryRun(queryId);
    const { width } = useWindowDimensions();
    const panelWidth = IsTablet && (Part.ColSpan ?? 0) < 8 ? Math.floor((width - 42) / 2) : width;
    const chartWidth = Math.max(180, panelWidth - 72);

    return (
        <QueryPartBody
            Title={Part.title}
            QueryId={queryId}
            Loading={loading}
            Result={result}
            ChartWidth={chartWidth}
            OnOpenQuery={(id) => router.push({ pathname: '/explorer/query/[id]', params: { id } })}
        />
    );
}

function QueryResultBody({ Result, Width }: { Result: QueryRunResult; Width: number }) {
    const styles = UseThemedStyles(createStyles);
    const view = AnalyzeDashboardQueryResult(Result);

    switch (view.Mode) {
        case 'empty':
            return <Text style={styles.partEmpty}>No rows returned.</Text>;
        case 'kpi':
            return (
                <View style={styles.kpiGrid}>
                    {view.Tiles.map((tile) => (
                        <View key={tile.Label} style={styles.kpi}>
                            <Text style={styles.kpiLabel}>{tile.Label.toUpperCase()}</Text>
                            <Text style={styles.kpiValue}>{tile.Value}</Text>
                        </View>
                    ))}
                </View>
            );
        case 'chart':
            return <Chart Spec={view.Spec} Width={Width} />;
        case 'table':
        default: {
            const cols = view.Columns.slice(0, MAX_PANEL_ROW_COLUMNS);
            return (
                <View style={styles.rowCards}>
                    {view.Rows.slice(0, MAX_PANEL_PREVIEW_ROWS).map((row, rowIdx) => (
                        <View key={rowIdx} style={styles.rowCard}>
                            {cols.map((col) => (
                                <View key={col} style={styles.rowField}>
                                    <Text style={styles.rowFieldLabel} numberOfLines={1}>{col}</Text>
                                    <Text style={styles.rowFieldValue} numberOfLines={2}>
                                        {FormatDashboardCell(row[col])}
                                    </Text>
                                </View>
                            ))}
                        </View>
                    ))}
                    {view.Rows.length > MAX_PANEL_PREVIEW_ROWS ? (
                        <Text style={styles.rowCardsMore}>
                            +{view.Rows.length - MAX_PANEL_PREVIEW_ROWS} more row
                            {view.Rows.length - MAX_PANEL_PREVIEW_ROWS === 1 ? '' : 's'}
                        </Text>
                    ) : null}
                </View>
            );
        }
    }
}

/** Presentational body for an `Artifact` dashboard part (pure, testable without hooks). */
export function ArtifactPartBody({
    Title,
    ArtifactId,
    Loading,
    ErrorMessage,
    Artifact,
    OnOpenArtifact,
}: {
    Title: string;
    ArtifactId?: string;
    Loading: boolean;
    ErrorMessage: string | null;
    Artifact: LoadedArtifact | null;
    OnOpenArtifact?: (artifactId: string) => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    if (!ArtifactId) {
        return (
            <DashboardPanelFrame
                Title={Title}
                Children={<Text style={styles.partEmpty}>No artifact is configured for this panel.</Text>}
            />
        );
    }

    const isPermissionError = IsPermissionDeniedMessage(ErrorMessage);

    return (
        <DashboardPanelFrame
            Title={Title}
            Children={
                Loading && !Artifact ? (
                    <View style={styles.partLoading} accessibilityLabel="Loading artifact panel">
                        <ActivityIndicator color={Colors.brand} />
                    </View>
                ) : ErrorMessage ? (
                    <StatusMessage Tone={isPermissionError ? 'warn' : 'error'} Message={ErrorMessage} />
                ) : !Artifact ? (
                    <Text style={styles.partEmpty}>This artifact could not be found.</Text>
                ) : (
                    <>
                        <ArtifactContentView artifact={Artifact} />
                        {OnOpenArtifact ? (
                            <Pressable
                                style={styles.footerLink}
                                accessibilityRole="button"
                                accessibilityLabel={`Open ${Artifact.name} full screen`}
                                onPress={() => OnOpenArtifact(ArtifactId)}
                            >
                                <Text style={styles.footerLinkText}>Open full screen</Text>
                                <Icons.ChevronRight size={15} color={Colors.brand} strokeWidth={2.2} />
                            </Pressable>
                        ) : null}
                    </>
                )
            }
        />
    );
}

/** Stateful `Artifact` dashboard part (routes interactive artifacts through `ComponentRenderer` / `DomComponentHost`). */
function ArtifactPart({ Part }: { Part: DashboardPart }) {
    const artifactId =
        typeof Part.config['artifactId'] === 'string' ? Part.config['artifactId'].trim() || undefined : undefined;
    const { artifact, loading, error } = useArtifact(artifactId);

    return (
        <ArtifactPartBody
            Title={Part.title}
            ArtifactId={artifactId}
            Loading={loading}
            ErrorMessage={error?.message ?? null}
            Artifact={artifact}
            OnOpenArtifact={(id) => router.push({ pathname: '/artifact/[id]', params: { id } })}
        />
    );
}

/** Presentational body for a `Component` dashboard part (pure, testable without hooks). */
export function ComponentPartBody({
    Part,
    DashboardId,
    IsTablet,
    Loading,
    LoadError,
    Spec,
    OnOpenRecord,
}: {
    Part: DashboardPart;
    DashboardId: string;
    IsTablet: boolean;
    Loading: boolean;
    LoadError: string | null;
    Spec: ComponentSpec | null;
    OnOpenRecord?: (request: WidgetOpenRecordRequest) => void;
}) {
    const { Colors, Mode } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    if (IsDesktopOnlyComponentPart(Part)) {
        return <DesktopOnlyPart Part={Part} />;
    }

    const rawProps = Part.config['props'] as RuntimeValue;
    const staticProps = IsJsonObject(rawProps) ? rawProps : undefined;
    const placementId = Part.PlacementId ?? Part.id;
    const sizeClass = DeriveWidgetSizeClass(Part.ColSpan, Part.RowSpan);
    const surfaceKind = Part.Surface ?? 'dashboard';
    const isPermissionError = IsPermissionDeniedMessage(LoadError);

    return (
        <DashboardPanelFrame
            Title={Part.title}
            Children={
                Loading ? (
                    <View style={styles.partLoading} accessibilityLabel="Loading component panel">
                        <ActivityIndicator color={Colors.brand} />
                    </View>
                ) : LoadError ? (
                    <StatusMessage Tone={isPermissionError ? 'warn' : 'error'} Message={LoadError} />
                ) : !Spec ? (
                    <Text style={styles.partEmpty}>No interactive component specification is configured.</Text>
                ) : (
                    <ComponentRenderer
                        spec={Spec}
                        placementId={placementId}
                        sizeClass={sizeClass}
                        surfaceKind={surfaceKind}
                        settings={staticProps}
                        componentProps={staticProps}
                        onRecordOpenRequested={OnOpenRecord}
                        WidgetHost={{
                            componentRole: 'widget',
                            placementId,
                            sizeClass,
                            surfaceKind,
                            surface: surfaceKind,
                            settings: staticProps,
                            onRecordOpenRequested: OnOpenRecord,
                            hostContext: {
                                applicationName: 'MJMobile',
                                dashboardId: DashboardId,
                                themeMode: Mode,
                                isCompact: !IsTablet,
                            },
                        }}
                    />
                )
            }
        />
    );
}

/** Stateful `Component` dashboard part resolving embedded specs or `MJ: Components` records. */
function ComponentPart({
    Part,
    DashboardId,
    IsTablet,
}: {
    Part: DashboardPart;
    DashboardId: string;
    IsTablet: boolean;
}) {
    const specProp = Part.config['specification'];
    const legacySpecProp = Part.config['spec'];
    const embeddedSpec = useMemo(
        () => ResolveEmbeddedComponentSpec({ specification: specProp, spec: legacySpecProp }),
        [specProp, legacySpecProp],
    );
    const componentName = typeof Part.config['componentName'] === 'string' ? Part.config['componentName'].trim() : '';
    const componentNamespace =
        typeof Part.config['componentNamespace'] === 'string' ? Part.config['componentNamespace'].trim() : undefined;
    const componentVersion =
        typeof Part.config['componentVersion'] === 'string' ? Part.config['componentVersion'].trim() : undefined;

    const [fetchedSpec, setFetchedSpec] = useState<ComponentSpec | null>(null);
    const [loading, setLoading] = useState(!embeddedSpec && Boolean(componentName));
    const [loadError, setLoadError] = useState<string | null>(null);

    useEffect(() => {
        if (embeddedSpec || !componentName) {
            return;
        }
        let active = true;
        setLoading(true);
        setLoadError(null);
        void LoadDashboardComponentSpec(componentName, {
            Namespace: componentNamespace,
            Version: componentVersion,
        })
            .then((spec) => {
                if (!active) return;
                if (!spec) {
                    setFetchedSpec(null);
                    setLoadError(`Component "${componentName}" could not be loaded.`);
                } else {
                    setFetchedSpec(spec);
                }
            })
            .catch((err: Error | string) => {
                if (!active) return;
                setFetchedSpec(null);
                setLoadError(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [embeddedSpec, componentName, componentNamespace, componentVersion]);

    const effectiveSpec = embeddedSpec ?? (componentName ? fetchedSpec : null);
    const effectiveLoading = embeddedSpec || !componentName ? false : loading;
    const effectiveError = embeddedSpec || !componentName ? null : loadError;

    const handleRecordOpen = (request: WidgetOpenRecordRequest): void => {
        void DefaultMobileOpenRecordHandler(request);
    };

    return (
        <ComponentPartBody
            Part={Part}
            DashboardId={DashboardId}
            IsTablet={IsTablet}
            Loading={effectiveLoading}
            LoadError={effectiveError}
            Spec={effectiveSpec}
            OnOpenRecord={handleRecordOpen}
        />
    );
}

/** Graceful fallback reserved strictly for desktop-only Angular code widgets, WebURL, and custom parts. */
export function DesktopOnlyPart({ Part }: { Part: DashboardPart }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const copy = ResolvePartFallbackCopy(Part);

    return (
        <DashboardPanelFrame
            Title={Part.title}
            Children={
                <View style={styles.stub}>
                    <Text style={styles.stubLabel}>{copy.Badge}</Text>
                    <Text style={styles.stubName}>{copy.Title}</Text>
                    <Text style={styles.stubHint}>{copy.Hint}</Text>
                    {copy.Url ? (
                        <Pressable
                            style={styles.stubBtn}
                            accessibilityRole="link"
                            accessibilityLabel={`Open ${copy.Title} on desktop`}
                            onPress={() => {
                                Linking.openURL(copy.Url!).catch(() => {
                                    // Non-fatal: link could not be opened on this device.
                                });
                            }}
                        >
                            <Icons.ChevronRight size={11} color={Colors.brand} strokeWidth={2.2} />
                            <Text style={styles.stubBtnText}>Open on desktop</Text>
                        </Pressable>
                    ) : null}
                </View>
            }
        />
    );
}

function StatusMessage({ Tone, Message }: { Tone: 'warn' | 'error'; Message: string }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={Tone === 'warn' ? styles.warnBox : styles.errorBox} accessibilityRole="alert">
            <Text style={Tone === 'warn' ? styles.warnText : styles.partError}>{Message}</Text>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    panel: {
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: 16,
        padding: 14,
        marginBottom: 10,
        ...Shadow.card,
    },
    panelHead: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 10,
    },
    panelTitle: {
        flex: 1,
        fontSize: 13,
        fontWeight: '700',
        letterSpacing: 0.5,
        color: Colors.ink3,
    },
    partLoading: { paddingVertical: 20, alignItems: 'center' },
    partError: { fontSize: 12.5, color: Colors.danger, lineHeight: 18 },
    partEmpty: { fontSize: 12.5, color: Colors.ink3, lineHeight: 18 },
    warnBox: {
        backgroundColor: Colors.warnSoft,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.warn,
        borderRadius: Radius.md,
        padding: 10,
    },
    warnText: { fontSize: 12.5, color: Colors.warn, lineHeight: 18 },
    errorBox: {
        backgroundColor: Colors.dangerSoft,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.danger,
        borderRadius: Radius.md,
        padding: 10,
    },
    kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    kpi: { width: '47%', backgroundColor: Colors.surface2, borderRadius: 10, padding: 12 },
    kpiLabel: { fontSize: 10.5, color: Colors.ink3, fontWeight: Type.semibold, letterSpacing: 0.8 },
    kpiValue: { fontSize: 22, fontWeight: '700', letterSpacing: -0.4, color: Colors.ink, marginTop: 4 },
    rowCards: { gap: 8 },
    rowCard: {
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        padding: 11,
        gap: 7,
    },
    rowField: { gap: 1 },
    rowFieldLabel: {
        fontSize: 10.5,
        fontWeight: '700',
        letterSpacing: 0.6,
        color: Colors.ink3,
        textTransform: 'uppercase',
    },
    rowFieldValue: { fontSize: 13.5, color: Colors.ink, lineHeight: 18 },
    rowCardsMore: { fontSize: 12, color: Colors.ink3, paddingTop: 2 },
    footerLink: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        alignSelf: 'flex-start',
        paddingTop: 12,
    },
    footerLinkText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.brand },
    stub: {
        backgroundColor: Colors.surface2,
        borderWidth: 1,
        borderColor: Colors.line2,
        borderStyle: 'dashed',
        borderRadius: 12,
        padding: 24,
        alignItems: 'center',
    },
    stubLabel: { fontSize: 11, color: Colors.ink3, fontWeight: '700', letterSpacing: 1.4 },
    stubName: { fontSize: 14.5, fontWeight: Type.semibold, marginTop: 8, color: Colors.ink, textAlign: 'center' },
    stubHint: { fontSize: 12, color: Colors.ink3, marginTop: 4, textAlign: 'center', lineHeight: 17 },
    stubBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        marginTop: 14,
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 7,
    },
    stubBtnText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },
});
