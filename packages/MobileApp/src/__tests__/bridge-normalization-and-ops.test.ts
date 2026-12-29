import { describe, expect, it, vi } from 'vitest';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import type {
    ComponentUtilities,
    JsonObject,
    WidgetInvokeActionRequest,
    WidgetOpenRecordRequest,
} from '@memberjunction/interactive-component-types';

vi.mock('expo-router', () => ({
    router: { push: vi.fn() },
}));

vi.mock('react-native-webview', () => ({
    WebView: 'WebView',
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('@/components/Icon', () => ({
    Icons: new Proxy({}, { get: () => () => null }),
}));

import {
    BRIDGE_DATE_TAG_KEY,
    DecodeBridgeRunViewResult,
    EncodeBridgeRunViewResult,
    NormalizeBridgeRunQueryResult,
    ParseBridgeDateCell,
} from '@/interactive/dom-host/bridge-protocol';
import { ServeDomBridgeRequest } from '@/interactive/dom-host/DomComponentHost';
import type { DomComponentHostProps } from '@/interactive/dom-host/DomComponentHost';
import type { InteractiveComponentRendererProps } from '@/interactive/InteractiveComponentRenderer';
import { CapturedData } from '@/interactive/captured-data';
import {
    ExecuteAllowlistedRemoteOperation,
    IsRemoteOperationAllowedForSpec,
    ResolveAllowedRemoteOperationKeys,
    ResolveMobileWidgetHostProps,
} from '@/interactive/widget-host-bridge';

function createBaseSpec(overrides: Partial<ComponentSpec> = {}): ComponentSpec {
    return {
        name: 'TestWidget',
        title: 'Test Widget',
        description: 'Widget under test',
        type: 'report',
        location: 'embedded',
        componentRole: 'widget',
        code: 'export default function TestWidget() { return null; }',
        functionalRequirements: 'Render metrics',
        technicalDesign: 'Minimal',
        exampleUsage: '<TestWidget />',
        ...overrides,
    };
}

describe('WidgetHostProps, Bridge Normalization & ops.Execute Allowlist (AC-MOB-2)', () => {
    it('accepts WidgetHostProps on both InteractiveComponentRenderer and DomComponentHost and routes upward intents', async () => {
        const openedRecords: WidgetOpenRecordRequest[] = [];
        const invokedActions: WidgetInvokeActionRequest[] = [];

        // Compile-time structural verification for both renderer prop contracts
        const nativeProps: InteractiveComponentRendererProps = {
            spec: createBaseSpec(),
            sizeClass: 'sm',
            placementId: 'home-kpi-1',
            surfaceKind: 'home',
            settings: { refreshSec: 30 },
            componentProps: { region: 'West' },
            onRecordOpenRequested: (req) => {
                openedRecords.push(req);
            },
            onActionRequested: async (req) => {
                invokedActions.push(req);
                return { success: true, resultCode: 'OK' };
            },
        };

        const domProps: DomComponentHostProps = {
            Spec: nativeProps.spec,
            Libraries: [],
            Styles: {},
            SavedUserSettings: {},
            OnSaveUserSettings: () => {},
            OnNotify: () => {},
            ComponentProps: nativeProps.componentProps,
            sizeClass: 'wide',
            placementId: 'dash-chart-2',
            surfaceKind: 'dashboard',
            settings: { palette: 'brand' },
            onRecordOpenRequested: nativeProps.onRecordOpenRequested,
            onActionRequested: nativeProps.onActionRequested,
        };

        expect(domProps.placementId).toBe('dash-chart-2');
        expect(domProps.ComponentProps).toEqual({ region: 'West' });
        expect(nativeProps.surfaceKind).toBe('home');

        const resolved = ResolveMobileWidgetHostProps(
            nativeProps.spec,
            {
                sizeClass: nativeProps.sizeClass,
                placementId: nativeProps.placementId,
                surfaceKind: nativeProps.surfaceKind,
                settings: nativeProps.settings,
                onRecordOpenRequested: nativeProps.onRecordOpenRequested,
                onActionRequested: nativeProps.onActionRequested,
            },
            {
                SavedUserSettings: {},
                OnNotify: () => {},
                OnSaveUserSettings: () => {},
            },
        );

        expect(resolved.HasWidgetHost).toBe(true);
        expect(resolved.WidgetProps.surface).toBe('home');
        expect(resolved.WidgetProps.sizeClass).toBe('sm');
        expect(resolved.WidgetProps.placementId).toBe('home-kpi-1');
        expect(resolved.WidgetProps.userSettings).toEqual({ refreshSec: 30 });

        await resolved.WidgetProps.onOpenRecord({
            entityName: 'MJ: Tasks',
            primaryKey: { ID: 'task-42' },
        });
        expect(openedRecords).toEqual([{ entityName: 'MJ: Tasks', primaryKey: { ID: 'task-42' } }]);

        const actionRes = await resolved.WidgetProps.onInvokeAction({
            actionName: 'Tasks.Complete',
            params: { taskId: 'task-42' },
        });
        expect(actionRes).toEqual({ success: true, resultCode: 'OK' });
        expect(invokedActions).toHaveLength(1);
    });

    it('normalizes RunView rows to Date objects over postMessage while keeping RunQuery rows as ISO strings', async () => {
        const createdAtIso = '2026-10-15T14:30:00.000Z';
        const entityMeta = [
            {
                Name: 'Orders',
                Fields: [
                    { Name: 'ID', Type: 'uniqueidentifier', TSType: 'string' },
                    { Name: 'OrderDate', Type: 'datetime', TSType: 'Date' },
                    { Name: 'OptionalNote', Type: 'nvarchar', TSType: 'string' },
                ],
            },
        ];

        const encoded = EncodeBridgeRunViewResult(
            { EntityName: 'Orders', ResultType: 'simple' },
            {
                Success: true,
                Results: [
                    { ID: 'o-1', OrderDate: new Date(createdAtIso), OptionalNote: null },
                    { ID: 'o-2', OrderDate: createdAtIso, OptionalNote: '' },
                ],
            },
            entityMeta,
        );

        expect(encoded.Results?.[0]?.['OrderDate']).toEqual({ [BRIDGE_DATE_TAG_KEY]: createdAtIso });
        expect(encoded.Results?.[1]?.['OrderDate']).toEqual({ [BRIDGE_DATE_TAG_KEY]: createdAtIso });

        // Simulate real WebView postMessage JSON round-trip
        const afterPostMessage = JSON.parse(JSON.stringify(encoded)) as typeof encoded;
        const decoded = DecodeBridgeRunViewResult(
            afterPostMessage,
            { EntityName: 'Orders', ResultType: 'simple' },
            entityMeta,
        );

        expect(decoded.Results?.[0]?.['OrderDate']).toBeInstanceOf(Date);
        expect((decoded.Results?.[0]?.['OrderDate'] as Date).toISOString()).toBe(createdAtIso);
        expect(decoded.Results?.[1]?.['OrderDate']).toBeInstanceOf(Date);
        expect(decoded.Results?.[0]?.['OptionalNote']).toBeNull();
        expect(decoded.Results?.[1]?.['OptionalNote']).toBe('');

        // Unparseable & empty dates match ProviderBase.NormalizeSimpleRowTypes (untouched)
        expect(ParseBridgeDateCell('')).toBeNull();
        expect(ParseBridgeDateCell('not-a-date')).toBeNull();
        expect(ParseBridgeDateCell(null)).toBeNull();

        // RunQuery rows keep ISO strings (never revived to Date over postMessage)
        const queryNormalized = NormalizeBridgeRunQueryResult({
            Success: true,
            Results: [
                { RowID: 1, CreatedAt: createdAtIso, RawDateObj: new Date(createdAtIso) },
            ],
        });
        const queryAfterPostMessage = JSON.parse(JSON.stringify(queryNormalized)) as typeof queryNormalized;
        expect(typeof queryAfterPostMessage.Results?.[0]?.['CreatedAt']).toBe('string');
        expect(queryAfterPostMessage.Results?.[0]?.['CreatedAt']).toBe(createdAtIso);
        expect(typeof queryAfterPostMessage.Results?.[0]?.['RawDateObj']).toBe('string');
        expect(queryAfterPostMessage.Results?.[0]?.['RawDateObj']).toBe(createdAtIso);
    });

    it('enforces closed ops.Execute allowlist against spec.dataRequirements.remoteOperations', async () => {
        const routeOperation = vi.fn(async (operationKey: string, input: JsonObject) => ({
            Success: true,
            ResultCode: 'OK',
            Output: { executed: operationKey, received: input },
        }));
        const mockProvider = {
            Entities: [],
            CurrentUser: { ID: 'user-1' },
            RouteOperation: routeOperation,
        };

        const defaultDenySpec = createBaseSpec({ dataRequirements: undefined });
        expect(ResolveAllowedRemoteOperationKeys(defaultDenySpec)).toEqual([]);
        expect(IsRemoteOperationAllowedForSpec(defaultDenySpec, 'Deals.Archive')).toBe(false);

        await expect(
            ExecuteAllowlistedRemoteOperation(defaultDenySpec, 'Deals.Archive', { dealId: 'd-1' }, mockProvider as never),
        ).rejects.toThrow(/not explicitly listed/i);
        expect(routeOperation).not.toHaveBeenCalled();

        // Spec declaring remoteOperations explicitly (supports both string keys and { operationKey } descriptors)
        const allowlistedSpec = createBaseSpec({
            dataRequirements: {
                mode: 'views',
                entities: [],
                queries: [],
                remoteOperations: [
                    { operationKey: 'Deals.Archive', executionMode: 'Sync' },
                    'Tasks.Reassign',
                    '*', // Wildcard must be ignored/rejected
                    'Bad Key With Spaces',
                ],
            } as ComponentSpec['dataRequirements'],
        });

        expect(ResolveAllowedRemoteOperationKeys(allowlistedSpec)).toEqual(['Deals.Archive', 'Tasks.Reassign']);
        expect(IsRemoteOperationAllowedForSpec(allowlistedSpec, '*')).toBe(false);
        expect(IsRemoteOperationAllowedForSpec(allowlistedSpec, 'Users.DeleteAll')).toBe(false);

        const widgetHost = ResolveMobileWidgetHostProps(allowlistedSpec, undefined, {
            SavedUserSettings: {},
            OnNotify: () => {},
            OnSaveUserSettings: () => {},
        });
        const captured = new CapturedData();
        const mockUtilities: ComponentUtilities = {
            md: { Entities: [], GetEntityObject: async () => { throw new Error('unused'); } },
            rv: {
                RunView: async () => ({ Success: true, Results: [{ ID: '1', CreatedAt: '2026-01-01T00:00:00.000Z' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' }),
                RunViews: async () => [],
            },
            rq: {
                RunQuery: async () => ({ QueryID: 'q1', QueryName: 'Q1', Success: true, Results: [{ CreatedAt: new Date('2026-01-01T00:00:00.000Z') }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' }),
            },
        };

        // 1. Unlisted remote operation fails closed
        await expect(
            ServeDomBridgeRequest('ops.Execute', ['Users.DeleteAll', {}], captured, {
                Spec: allowlistedSpec,
                WidgetHost: widgetHost,
                Utilities: mockUtilities,
                Provider: mockProvider as never,
            }),
        ).rejects.toThrow(/not explicitly listed/i);

        // 2. Wildcard operation key fails closed
        await expect(
            ServeDomBridgeRequest('ops.Execute', ['Deals.*', {}], captured, {
                Spec: allowlistedSpec,
                WidgetHost: widgetHost,
                Utilities: mockUtilities,
                Provider: mockProvider as never,
            }),
        ).rejects.toThrow(/non-wildcard identifier/i);

        // 3. Allowlisted remote operation delegates to Metadata.Provider.RouteOperation
        const allowedRes = await ServeDomBridgeRequest(
            'ops.Execute',
            ['Deals.Archive', { dealId: 'deal-9' }],
            captured,
            {
                Spec: allowlistedSpec,
                WidgetHost: widgetHost,
                Utilities: mockUtilities,
                Provider: mockProvider as never,
            },
        );
        expect(routeOperation).toHaveBeenCalledTimes(1);
        expect(routeOperation).toHaveBeenCalledWith('Deals.Archive', { dealId: 'deal-9' });
        expect(allowedRes).toMatchObject({
            Success: true,
            ResultCode: 'OK',
            Output: { executed: 'Deals.Archive', received: { dealId: 'deal-9' } },
        });
    });
});
