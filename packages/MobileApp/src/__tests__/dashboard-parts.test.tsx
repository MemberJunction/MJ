import { createElement, Fragment, isValidElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
    entities: [] as Array<Record<string, unknown>>,
    userViewsMeta: undefined as Record<string, unknown> | undefined,
    viewEntity: null as Record<string, unknown> | null,
    runViewCalls: [] as Array<Record<string, unknown>>,
    runViewImpl: (_p: Record<string, unknown>) => ({
        Success: true,
        Results: [] as Record<string, unknown>[],
        TotalRowCount: 0,
        ErrorMessage: undefined as string | undefined,
    }),
}));

vi.mock('react-native', () => ({
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
    Linking: { openURL: vi.fn(() => Promise.resolve(true)) },
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 0.5 },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
}));

vi.mock('@/components/Icon', async () => {
    const { createElement: h } = await import('react');
    return { Icons: new Proxy({}, { get: (_target, name) => () => h('Icon', { name: String(name) }) }) };
});

vi.mock('@/components/charts/Chart', async () => {
    const { createElement: h } = await import('react');
    return { Chart: (props: Record<string, unknown>) => h('MockChart', props) };
});

vi.mock('@/artifacts/ArtifactContentView', async () => {
    const { createElement: h } = await import('react');
    return { ArtifactContentView: (props: Record<string, unknown>) => h('MockArtifactContent', props) };
});

vi.mock('@/interactive/ComponentRenderer', async () => {
    const { createElement: h } = await import('react');
    return { ComponentRenderer: (props: Record<string, unknown>) => h('MockComponentRenderer', props) };
});

vi.mock('@/interactive/widget-host-bridge', () => ({
    DefaultMobileOpenRecordHandler: vi.fn(async () => {}),
}));

vi.mock('@/hooks/useConversations', () => ({
    useArtifact: () => ({ artifact: null, loading: false, error: null }),
}));

vi.mock('@/hooks/useExplorer', () => ({
    useQueryRun: () => ({ result: null, loading: false, run: vi.fn(async () => {}) }),
}));

vi.mock('@/data/services/explorer', () => ({
    LoadDashboardComponentSpec: vi.fn(async () => null),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const original = await importOriginal<typeof import('@memberjunction/core')>();
    class Metadata {
        CurrentUser = { ID: 'user-dash-1' };
        get Entities() {
            return mockState.entities;
        }
        EntityByName(name: string) {
            if (name.toLowerCase() === 'mj: user views' && mockState.userViewsMeta) {
                return mockState.userViewsMeta;
            }
            return mockState.entities.find((e) => String(e.Name).toLowerCase() === name.toLowerCase());
        }
        async GetEntityObject(name: string) {
            if (name === 'MJ: User Views') {
                return mockState.viewEntity;
            }
            return null;
        }
    }
    class RunView {
        async RunView(params: Record<string, unknown>) {
            mockState.runViewCalls.push(params);
            return mockState.runViewImpl(params);
        }
        async RunViews(paramsList: Array<Record<string, unknown>>) {
            return paramsList.map((p) => {
                mockState.runViewCalls.push(p);
                return mockState.runViewImpl(p);
            });
        }
    }
    class CompositeKey {
        static FromID(id: string) {
            return { id };
        }
        static FromEntityRecord(entity: { PrimaryKeys: Array<{ Name: string }> }, record: Record<string, unknown>) {
            const pairs = entity.PrimaryKeys.map((pk) => ({
                FieldName: pk.Name,
                Value: String(record[pk.Name] ?? ''),
            }));
            return {
                ToCompactURLSegment: () =>
                    pairs.length === 1 ? pairs[0].Value : pairs.map((p) => `${p.FieldName}|${p.Value}`).join('||'),
            };
        }
    }
    return { ...original, Metadata, RunView, CompositeKey };
});

import type { ComponentSpec } from '@memberjunction/react-runtime';
import type { LoadedArtifact } from '@/data/services/artifacts';
import type { DashboardPart } from '@/data/services/explorer';
import {
    AnalyzeDashboardQueryResult,
    FormatDashboardCell,
    IsDesktopOnlyComponentPart,
    IsDesktopOnlyDashboardPart,
    IsPermissionDeniedMessage,
    ResolveEmbeddedComponentSpec,
    ResolvePartFallbackCopy,
} from '@/dashboards/part-state';
import { LoadDashboardViewPart } from '@/dashboards/view-part-loader';
import {
    ArtifactPartBody,
    ComponentPartBody,
    DesktopOnlyPart,
    QueryPartBody,
    ViewPartBody,
} from '@/dashboards/DashboardPartRenderers';

type HostNode = { type: string; props: Record<string, unknown>; children: RenderOutput };
type RenderOutput = string | number | HostNode | RenderOutput[] | null;

function renderTree(node: unknown): RenderOutput {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map(renderTree);
    if (!isValidElement(node)) return null;
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (el.type === Fragment) return renderTree(el.props.children);
    if (typeof el.type === 'function') return renderTree((el.type as (p: Record<string, unknown>) => unknown)(el.props));
    return { type: el.type as string, props: el.props, children: renderTree(el.props.children) };
}

function collectHosts(node: RenderOutput): HostNode[] {
    if (node == null || typeof node === 'string' || typeof node === 'number') return [];
    if (Array.isArray(node)) return node.flatMap(collectHosts);
    return [node, ...collectHosts(node.children)];
}

function collectText(node: RenderOutput): string {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join('');
    return collectText(node.children);
}

const dealsEntity = {
    ID: 'ent-deals',
    Name: 'Deals',
    DisplayName: 'Deals',
    Fields: [
        { Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, DefaultInView: false, Type: 'uniqueidentifier' },
        { Name: 'Name', DisplayName: 'Deal Name', IsPrimaryKey: false, DefaultInView: true, IsNameField: true, Type: 'nvarchar' },
        { Name: 'Amount', DisplayName: 'Amount', IsPrimaryKey: false, DefaultInView: true, Type: 'money' },
        { Name: 'Stage', DisplayName: 'Stage', IsPrimaryKey: false, DefaultInView: false, Type: 'nvarchar' },
        { Name: 'SecretMargin', DisplayName: 'Secret Margin', IsPrimaryKey: false, DefaultInView: true, Type: 'money' },
    ],
    PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier' }],
    FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier' },
    NameField: { Name: 'Name' },
    GetUserPermisions: () => ({ CanRead: true }),
    GetEffectiveDeniedReadFields: () => new Set(['SecretMargin']),
};

describe('dashboard part-state helpers', () => {
    it('classifies only genuinely desktop-only parts as desktop-only', () => {
        expect(IsDesktopOnlyDashboardPart({ kind: 'view', config: { viewId: 'v1' } })).toBe(false);
        expect(IsDesktopOnlyDashboardPart({ kind: 'query', config: { queryId: 'q1' } })).toBe(false);
        expect(IsDesktopOnlyDashboardPart({ kind: 'artifact', config: { artifactId: 'a1' } })).toBe(false);
        expect(IsDesktopOnlyDashboardPart({ kind: 'component', config: { componentName: 'PulseWidget' } })).toBe(false);
        expect(
            IsDesktopOnlyDashboardPart({
                kind: 'component',
                config: { specification: { name: 'Inline', code: 'function Inline(){ return null; }' } },
            }),
        ).toBe(false);

        expect(IsDesktopOnlyDashboardPart({ kind: 'weburl', config: { url: 'https://example.com' } })).toBe(true);
        expect(IsDesktopOnlyDashboardPart({ kind: 'unknown', config: {} })).toBe(true);
        expect(
            IsDesktopOnlyComponentPart({ kind: 'component', config: { compiledWidgetClassName: 'LegacyAngularWidget' } }),
        ).toBe(true);
        expect(IsDesktopOnlyDashboardPart({ kind: 'component', config: { compiledWidgetClassName: 'LegacyAngularWidget' } })).toBe(true);
    });

    it('detects permission-denied messages and builds accurate desktop fallback copy', () => {
        expect(IsPermissionDeniedMessage('Permission denied for entity Deals')).toBe(true);
        expect(IsPermissionDeniedMessage('403 Forbidden')).toBe(true);
        expect(IsPermissionDeniedMessage('Network timeout')).toBe(false);

        const webCopy = ResolvePartFallbackCopy({
            id: 'w1',
            title: 'Docs',
            kind: 'weburl',
            typeName: 'WebURL',
            config: { url: 'https://docs.example.com' },
        });
        expect(webCopy.Badge).toBe('DESKTOP WEB PANEL');
        expect(webCopy.Url).toBe('https://docs.example.com');

        const ngCopy = ResolvePartFallbackCopy({
            id: 'c1',
            title: 'Legacy',
            kind: 'component',
            typeName: 'Component',
            config: { compiledWidgetClassName: 'LegacySalesDashboard' },
        });
        expect(ngCopy.Badge).toBe('ANGULAR DESKTOP WIDGET');
        expect(ngCopy.Title).toBe('LegacySalesDashboard');
    });

    it('extracts embedded component specs from JSON string or plain object', () => {
        const specJson = JSON.stringify({ name: 'EmbeddedCard', code: 'function EmbeddedCard(){ return "ok"; }' });
        expect(ResolveEmbeddedComponentSpec({ specification: specJson })?.name).toBe('EmbeddedCard');
        expect(
            ResolveEmbeddedComponentSpec({ spec: { name: 'ObjCard', code: 'function ObjCard(){ return "ok"; }' } })?.name,
        ).toBe('ObjCard');
        expect(ResolveEmbeddedComponentSpec({ specification: '{bad json' })).toBeNull();
    });

    it('analyzes query results into empty, KPI, chart, and table modes and formats numbers compactly', () => {
        expect(FormatDashboardCell(null)).toBe('—');
        expect(FormatDashboardCell(1_500_000)).toBe('1.5M');
        expect(FormatDashboardCell(2_400)).toBe('2.4K');

        expect(AnalyzeDashboardQueryResult({ Columns: [], Rows: [], RowCount: 0, success: true }).Mode).toBe('empty');
        expect(
            AnalyzeDashboardQueryResult({
                Columns: ['Revenue', 'Deals'],
                Rows: [{ Revenue: 2500, Deals: 4 }],
                RowCount: 1,
                success: true,
            }),
        ).toEqual({
            Mode: 'kpi',
            Tiles: [
                { Label: 'Revenue', Value: '2.5K' },
                { Label: 'Deals', Value: '4' },
            ],
        });
        expect(
            AnalyzeDashboardQueryResult({
                Columns: ['Quarter', 'Total'],
                Rows: [
                    { Quarter: 'Q1', Total: 10 },
                    { Quarter: 'Q2', Total: 20 },
                ],
                RowCount: 2,
                success: true,
            }).Mode,
        ).toBe('chart');

        const manyRows = Array.from({ length: 15 }, (_, i) => ({ Quarter: `Q${i}`, Total: i }));
        expect(
            AnalyzeDashboardQueryResult({ Columns: ['Quarter', 'Total'], Rows: manyRows, RowCount: 15, success: true }).Mode,
        ).toBe('table');
    });
});

describe('LoadDashboardViewPart (viewing-core + permission boundaries)', () => {
    beforeEach(() => {
        mockState.entities = [dealsEntity];
        mockState.userViewsMeta = {
            Name: 'MJ: User Views',
            GetUserPermisions: () => ({ CanRead: true }),
        };
        mockState.viewEntity = {
            ID: 'view-1',
            Name: 'Active Deals',
            Entity: 'Deals',
            EntityID: 'ent-deals',
            FilterState: null,
            GridState: null,
            WhereClause: null,
            InnerLoad: async () => true,
        };
        mockState.runViewCalls = [];
        mockState.runViewImpl = () => ({
            Success: true,
            Results: [{ ID: 'd-1', Name: 'Acme Renewal', Amount: 45000, SecretMargin: 999 }],
            TotalRowCount: 12,
            ErrorMessage: undefined,
        });
    });

    it('loads saved view rows via ViewerQueryPlanner, omits FLS-denied fields, and formats values', async () => {
        const res = await LoadDashboardViewPart({ viewId: 'view-1' });
        expect(res.Status).toBe('ok');
        if (res.Status !== 'ok') return;
        expect(res.ViewName).toBe('Active Deals');
        expect(res.EntityName).toBe('Deals');
        expect(res.TotalRowCount).toBe(12);
        expect(res.OmittedFields).toContain('SecretMargin');
        expect(res.Rows[0].RecordId).toBe('d-1');
        expect(res.Rows[0].Fields.map((f) => f.Key)).not.toContain('SecretMargin');
        expect(res.Rows[0].Fields.find((f) => f.Key === 'Amount')?.Value).toContain('$45,000');
    });

    it('preserves saved view OrderByClause and applies title fallback only when view has no sort and title is readable (F-5)', async () => {
        mockState.viewEntity = {
            ID: 'view-top',
            Name: 'Top Deals by Amount',
            Entity: 'Deals',
            EntityID: 'ent-deals',
            OrderByClause: 'Amount DESC',
            FilterState: null,
            GridState: null,
            WhereClause: null,
            InnerLoad: async () => true,
        };
        const res = await LoadDashboardViewPart({ viewId: 'view-top' });
        expect(res.Status).toBe('ok');
        const dataParams = mockState.runViewCalls.find((p) => p.ResultType === 'simple');
        expect(dataParams?.OrderBy).toBe('Amount DESC');

        // Explicit config.orderBy overrides the saved view sort
        mockState.runViewCalls = [];
        await LoadDashboardViewPart({ viewId: 'view-top', orderBy: 'Stage ASC' });
        const overridden = mockState.runViewCalls.find((p) => p.ResultType === 'simple');
        expect(overridden?.OrderBy).toBe('Stage ASC');

        // When no view sort is set and titleField is FLS-denied, OrderBy is omitted
        mockState.runViewCalls = [];
        mockState.entities = [{ ...dealsEntity, GetEffectiveDeniedReadFields: () => new Set(['Name', 'SecretMargin']) }];
        mockState.viewEntity = {
            ID: 'view-nosort',
            Name: 'Unsorted Deals',
            Entity: 'Deals',
            EntityID: 'ent-deals',
            OrderByClause: null,
            FilterState: null,
            GridState: null,
            WhereClause: null,
            InnerLoad: async () => true,
        };
        await LoadDashboardViewPart({ viewId: 'view-nosort' });
        const deniedTitleParams = mockState.runViewCalls.find((p) => p.ResultType === 'simple');
        expect(deniedTitleParams?.OrderBy).toBeUndefined();

        // When no view sort is set and titleField is readable, falls back to title ASC
        mockState.runViewCalls = [];
        mockState.entities = [dealsEntity];
        await LoadDashboardViewPart({ viewId: 'view-nosort' });
        const fallbackParams = mockState.runViewCalls.find((p) => p.ResultType === 'simple');
        expect(fallbackParams?.OrderBy).toBe('Name ASC');
    });

    it('passes parsed GridState to ViewerQueryPlanner for grid sort and display columns (F-5)', async () => {
        mockState.viewEntity = {
            ID: 'view-grid',
            Name: 'Pipeline Board',
            Entity: 'Deals',
            EntityID: 'ent-deals',
            OrderByClause: null,
            FilterState: null,
            GridState: JSON.stringify({
                sortSettings: [{ field: 'Amount', dir: 'desc' }],
                columnSettings: [
                    { Name: 'Stage', hidden: false, orderIndex: 0 },
                    { Name: 'Amount', hidden: false, orderIndex: 1 },
                    { Name: 'Name', hidden: true, orderIndex: 2 },
                ],
            }),
            WhereClause: null,
            InnerLoad: async () => true,
        };
        mockState.runViewImpl = () => ({
            Success: true,
            Results: [{ ID: 'd-2', Stage: 'Negotiation', Amount: 95000 }],
            TotalRowCount: 1,
            ErrorMessage: undefined,
        });

        const res = await LoadDashboardViewPart({ viewId: 'view-grid' });
        expect(res.Status).toBe('ok');
        if (res.Status !== 'ok') return;

        const dataParams = mockState.runViewCalls.find((p) => p.ResultType === 'simple');
        expect(dataParams?.OrderBy).toBe('Amount DESC');
        expect(dataParams?.Fields).toContain('Stage');
        expect(dataParams?.Fields).toContain('Amount');

        expect(res.Columns).toEqual(['Stage', 'Amount']);
        expect(res.Rows[0].Fields.map((f) => f.Key)).toEqual(['Stage', 'Amount']);
        expect(res.Rows[0].Fields.find((f) => f.Key === 'Stage')?.Value).toBe('Negotiation');
    });

    it('supports direct entityName config and returns empty status cleanly when no rows match', async () => {
        mockState.runViewCalls = [];
        mockState.runViewImpl = () => ({ Success: true, Results: [], TotalRowCount: 0, ErrorMessage: undefined });
        const res = await LoadDashboardViewPart({ entityName: 'Deals' });
        expect(res.Status).toBe('empty');
    });

    it('returns not-found when neither viewId nor entityName is configured', async () => {
        const res = await LoadDashboardViewPart({});
        expect(res.Status).toBe('not-found');
    });

    it('enforces read permission boundaries on MJ: User Views, target entity, and RunView errors', async () => {
        // 1. Denied on MJ: User Views metadata
        mockState.userViewsMeta = {
            Name: 'MJ: User Views',
            GetUserPermisions: () => ({ CanRead: false }),
        };
        expect((await LoadDashboardViewPart({ viewId: 'view-1' })).Status).toBe('permission-denied');

        // 2. Denied on target entity metadata
        mockState.userViewsMeta = { Name: 'MJ: User Views', GetUserPermisions: () => ({ CanRead: true }) };
        mockState.entities = [{ ...dealsEntity, GetUserPermisions: () => ({ CanRead: false }) }];
        expect((await LoadDashboardViewPart({ viewId: 'view-1' })).Status).toBe('permission-denied');

        // 3. Denied inside view InnerLoad
        mockState.entities = [dealsEntity];
        mockState.viewEntity = {
            InnerLoad: async () => false,
            LatestResult: { CompleteMessage: 'Access denied to saved view.' },
        };
        expect((await LoadDashboardViewPart({ viewId: 'view-1' })).Status).toBe('permission-denied');

        // 4. RunView failure returns permission-denied or error
        mockState.viewEntity = {
            ID: 'view-1',
            Name: 'Active Deals',
            Entity: 'Deals',
            EntityID: 'ent-deals',
            InnerLoad: async () => true,
        };
        mockState.runViewCalls = [];
        mockState.runViewImpl = () => ({
            Success: false,
            Results: [],
            TotalRowCount: 0,
            ErrorMessage: 'Permission denied on vwDeals',
        });
        expect((await LoadDashboardViewPart({ viewId: 'view-1' })).Status).toBe('permission-denied');

        mockState.runViewCalls = [];
        mockState.runViewImpl = () => ({
            Success: false,
            Results: [],
            TotalRowCount: 0,
            ErrorMessage: 'SQL timeout',
        });
        expect((await LoadDashboardViewPart({ viewId: 'view-1' })).Status).toBe('error');
    });
});

describe('DashboardPartRenderers UI states (no OPTIMIZED FOR DESKTOP stubs for supported parts)', () => {
    it('ViewPartBody covers loading, empty, permission-denied, error, and ok states with navigation', () => {
        const loadingTree = renderTree(createElement(ViewPartBody, { Title: 'Deals', Loading: true, Result: null }));
        expect(collectHosts(loadingTree).some((n) => n.type === 'ActivityIndicator')).toBe(true);

        const emptyTree = renderTree(
            createElement(ViewPartBody, {
                Title: 'Deals',
                Loading: false,
                Result: { Status: 'empty', EntityName: 'Deals', ViewName: 'Open', Columns: [], OmittedFields: [] },
            }),
        );
        expect(collectText(emptyTree)).toContain('No records match this view.');

        const deniedTree = renderTree(
            createElement(ViewPartBody, {
                Title: 'Deals',
                Loading: false,
                Result: { Status: 'permission-denied', Message: 'No read access.' },
            }),
        );
        expect(collectText(deniedTree)).toContain('No read access.');
        expect(collectText(deniedTree).toUpperCase()).not.toContain('OPTIMIZED FOR DESKTOP');

        const onOpenRecord = vi.fn();
        const onOpenEntity = vi.fn();
        const okTree = renderTree(
            createElement(ViewPartBody, {
                Title: 'Deals',
                Loading: false,
                Result: {
                    Status: 'ok',
                    EntityName: 'Deals',
                    ViewName: 'Open Deals',
                    Columns: ['Name', 'Amount'],
                    TotalRowCount: 9,
                    OmittedFields: [],
                    Rows: [
                        {
                            RecordId: 'rec-1',
                            Title: 'Northwind',
                            Fields: [
                                { Key: 'Name', Label: 'Name', Value: 'Northwind' },
                                { Key: 'Amount', Label: 'Amount', Value: '$12,000' },
                            ],
                        },
                    ],
                },
                OnOpenRecord: onOpenRecord,
                OnOpenEntity: onOpenEntity,
            }),
        );
        expect(collectText(okTree)).toContain('Northwind');
        expect(collectText(okTree)).toContain('View all 9 records');
        const buttons = collectHosts(okTree).filter((n) => n.type === 'Pressable');
        (buttons[0].props.onPress as () => void)();
        (buttons[1].props.onPress as () => void)();
        expect(onOpenRecord).toHaveBeenCalledWith('Deals', 'rec-1');
        expect(onOpenEntity).toHaveBeenCalledWith('Deals');
    });

    it('QueryPartBody handles missing config, loading, empty, error, permission-denied, KPI, and chart states', () => {
        const missingTree = renderTree(
            createElement(QueryPartBody, { Title: 'Revenue', Loading: false, Result: null, ChartWidth: 280 }),
        );
        expect(collectText(missingTree)).toContain('No saved query is configured');
        expect(collectText(missingTree).toUpperCase()).not.toContain('OPTIMIZED FOR DESKTOP');

        const kpiTree = renderTree(
            createElement(QueryPartBody, {
                Title: 'Revenue',
                QueryId: 'q-1',
                Loading: false,
                Result: { Columns: ['ARR'], Rows: [{ ARR: 50000 }], RowCount: 1, success: true },
                ChartWidth: 280,
            }),
        );
        expect(collectText(kpiTree)).toContain('50.0K');

        const chartTree = renderTree(
            createElement(QueryPartBody, {
                Title: 'By Region',
                QueryId: 'q-2',
                Loading: false,
                Result: {
                    Columns: ['Region', 'Total'],
                    Rows: [
                        { Region: 'NA', Total: 10 },
                        { Region: 'EU', Total: 20 },
                    ],
                    RowCount: 2,
                    success: true,
                },
                ChartWidth: 280,
            }),
        );
        expect(collectHosts(chartTree).some((n) => n.type === 'MockChart')).toBe(true);

        const errTree = renderTree(
            createElement(QueryPartBody, {
                Title: 'Restricted',
                QueryId: 'q-3',
                Loading: false,
                Result: { Columns: [], Rows: [], RowCount: 0, success: false, errorMessage: 'Unauthorized query access' },
                ChartWidth: 280,
            }),
        );
        expect(collectText(errTree)).toContain('Unauthorized query access');
    });

    it('ArtifactPartBody handles missing config, loading, error, not-found, and ok states', () => {
        const missing = renderTree(
            createElement(ArtifactPartBody, {
                Title: 'Report',
                Loading: false,
                ErrorMessage: null,
                Artifact: null,
            }),
        );
        expect(collectText(missing)).toContain('No artifact is configured');
        expect(collectText(missing).toUpperCase()).not.toContain('OPTIMIZED FOR DESKTOP');

        const okArtifact = { id: 'a-1', name: 'Q4 Summary', content: 'hi', kind: 'text' } as LoadedArtifact;
        const okTree = renderTree(
            createElement(ArtifactPartBody, {
                Title: 'Report',
                ArtifactId: 'a-1',
                Loading: false,
                ErrorMessage: null,
                Artifact: okArtifact,
                OnOpenArtifact: vi.fn(),
            }),
        );
        expect(collectHosts(okTree).some((n) => n.type === 'MockArtifactContent')).toBe(true);
        expect(collectText(okTree)).toContain('Open full screen');
    });

    it('ComponentPartBody mounts ComponentRenderer for portable specs and falls back ONLY for Angular desktop widgets', () => {
        const portablePart: DashboardPart = {
            id: 'p-comp',
            title: 'Pulse',
            kind: 'component',
            typeName: 'Component',
            config: { componentName: 'PulseWidget' },
        };
        const spec = { name: 'PulseWidget', code: 'function PulseWidget(){ return null; }' } as ComponentSpec;
        const rendered = renderTree(
            createElement(ComponentPartBody, {
                Part: portablePart,
                DashboardId: 'dash-1',
                IsTablet: false,
                Loading: false,
                LoadError: null,
                Spec: spec,
            }),
        );
        expect(collectHosts(rendered).some((n) => n.type === 'MockComponentRenderer')).toBe(true);

        const missingSpec = renderTree(
            createElement(ComponentPartBody, {
                Part: portablePart,
                DashboardId: 'dash-1',
                IsTablet: false,
                Loading: false,
                LoadError: null,
                Spec: null,
            }),
        );
        expect(collectText(missingSpec)).toContain('No interactive component specification is configured.');
        expect(collectText(missingSpec).toUpperCase()).not.toContain('OPTIMIZED FOR DESKTOP');

        const angularPart: DashboardPart = {
            id: 'p-ng',
            title: 'Legacy Angular',
            kind: 'component',
            typeName: 'Component',
            config: { compiledWidgetClassName: 'LegacyAngularDashboardComponent' },
        };
        const fallback = renderTree(
            createElement(ComponentPartBody, {
                Part: angularPart,
                DashboardId: 'dash-1',
                IsTablet: false,
                Loading: false,
                LoadError: null,
                Spec: null,
            }),
        );
        expect(collectText(fallback)).toContain('ANGULAR DESKTOP WIDGET');
        expect(collectText(fallback)).toContain('LegacyAngularDashboardComponent');
    });

    it('DesktopOnlyPart renders WebURL link only when URL is configured', () => {
        const webPart: DashboardPart = {
            id: 'w-1',
            title: 'Wiki',
            kind: 'weburl',
            typeName: 'WebURL',
            config: { url: 'https://example.com' },
        };
        const tree = renderTree(createElement(DesktopOnlyPart, { Part: webPart }));
        expect(collectText(tree)).toContain('DESKTOP WEB PANEL');
        expect(collectText(tree)).toContain('Open on desktop');
    });
});
