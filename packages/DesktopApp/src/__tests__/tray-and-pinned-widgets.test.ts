import { describe, expect, it } from 'vitest';
import type { WidgetOpenRecordRequest } from '@memberjunction/interactive-component-types';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import {
    BuildPinnedWidgetHostProps,
    BuildTrayWidgetHostProps,
    DEFAULT_TRAY_WIDGET_PLACEMENTS,
    DesktopTrayController,
    PinnedDesktopWidgetsManager,
} from '../main/tray-and-pinned-widgets.js';
import { FakeBrowserWindowFactory, FakeScreenHost, FakeTrayHost } from './test-fakes.js';

describe('DesktopTrayController & PinnedDesktopWidgetsManager', () => {
    it('builds valid WidgetHostProps for tray and desktop-widget surfaces and toggles Tray Card Grid popover', async () => {
        const trayHost = new FakeTrayHost();
        const windowFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const openedRecords: WidgetOpenRecordRequest[] = [];
        let mainShellFocused = 0;

        const trayController = new DesktopTrayController({
            TrayHost: trayHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            OnOpenMainShell: () => {
                mainShellFocused += 1;
            },
            OnRecordOpenRequested: (req) => {
                openedRecords.push(req);
            },
        });

        trayController.Initialize();
        expect(trayHost.ToolTip).toBe('MemberJunction');
        expect(trayController.Widgets).toHaveLength(DEFAULT_TRAY_WIDGET_PLACEMENTS.length);

        const widgetProps = BuildTrayWidgetHostProps(trayController.Widgets[0], {
            HostContext: { applicationName: 'DesktopApp', themeMode: 'light' },
            OnOpenRecord: (req) => trayController.HandleRecordOpenRequested(req),
            OnInvokeAction: async () => ({ success: true }),
            OnNotify: () => undefined,
            OnSaveUserSettings: async () => undefined,
        });
        expect(widgetProps.surface).toBe('tray');
        expect(widgetProps.componentRole).toBe('widget');

        // Click tray icon -> opens popover; click again -> hides
        trayHost.TriggerClick();
        await Promise.resolve();
        await Promise.resolve();
        expect(trayController.IsPopoverVisible).toBe(true);
        expect(windowFactory.CreatedWindows[0]?.Options.WebPreferences.ContextIsolation).toBe(true);
        expect(windowFactory.CreatedWindows[0]?.Options.WebPreferences.NodeIntegration).toBe(false);

        // Emit RecordOpenRequested from tray widget -> hides popover, focuses main window, opens record
        await trayController.HandleRecordOpenRequested({
            entityName: 'MJ: Tasks',
            primaryKey: [{ fieldName: 'ID', value: 'TASK-4092' }],
        });
        expect(trayController.IsPopoverVisible).toBe(false);
        expect(mainShellFocused).toBe(1);
        expect(openedRecords[0]?.entityName).toBe('MJ: Tasks');

        trayController.Dispose();
        expect(trayHost.Destroyed).toBe(true);
    });

    it('pins Tier 1 desktop widgets on secondary displays, restores across restarts, clamps disconnected monitors, and routes RecordOpenRequested', async () => {
        const windowFactory1 = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const stateStore = new InMemoryDesktopStateStore();
        const openedRecords: WidgetOpenRecordRequest[] = [];

        const manager1 = new PinnedDesktopWidgetsManager({
            WindowFactory: windowFactory1,
            ScreenHost: screenHost,
            StateStore: stateStore,
            OnRecordOpenRequested: (req) => {
                openedRecords.push(req);
            },
        });

        const pinned = await manager1.PinWidget({
            PlacementId: 'kpi-mrr-hud',
            ComponentName: 'Metrics.MRRCard',
            Title: 'Monthly Recurring Revenue',
            SizeClass: 'sm',
            PinMode: 'floating-hud',
            Bounds: { X: 2040, Y: 60, Width: 340, Height: 220, DisplayId: 'display-2' },
        });

        expect(pinned.Config.SurfaceKind).toBe('desktop-widget');
        expect(pinned.Config.Bounds.DisplayId).toBe('display-2');
        expect(pinned.Window.Options.Frame).toBe(false);
        expect(pinned.Window.Options.Transparent).toBe(true);
        expect(pinned.Window.Options.AlwaysOnTop).toBe(true);

        const pinnedProps = BuildPinnedWidgetHostProps(pinned.Config, {
            HostContext: { applicationName: 'DesktopApp', themeMode: 'dark' },
            OnOpenRecord: (req) => manager1.EmitRecordOpenRequested(pinned.Config.PlacementId, req),
            OnInvokeAction: async () => ({ success: true }),
            OnNotify: () => undefined,
            OnSaveUserSettings: async () => undefined,
        });
        expect(pinnedProps.surface).toBe('desktop-widget');

        await manager1.EmitRecordOpenRequested('kpi-mrr-hud', {
            entityName: 'MJ: Opportunities',
            primaryKey: [{ fieldName: 'ID', value: 'OPP-2026-17' }],
        });
        expect(openedRecords[0]?.entityName).toBe('MJ: Opportunities');

        // Toggle pin mode to wallpaper
        expect(await manager1.SetPinMode('kpi-mrr-hud', 'wallpaper')).toBe(true);
        expect(pinned.Window.AlwaysOnTop).toBe(false);
        expect(pinned.Window.AlwaysOnTopLevel).toBe('desktop');

        // Simulate restart with secondary monitor still connected -> restores exact coordinates
        const manager2 = new PinnedDesktopWidgetsManager({
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: screenHost,
            StateStore: stateStore,
        });
        const restoredMulti = await manager2.RestorePinnedWidgets();
        expect(restoredMulti).toHaveLength(1);
        expect(restoredMulti[0]?.Config.Bounds.X).toBe(2040);
        expect(restoredMulti[0]?.Config.Bounds.DisplayId).toBe('display-2');
        expect(restoredMulti[0]?.Config.PinMode).toBe('wallpaper');

        // Simulate secondary monitor disconnected -> clamps cleanly onto primary display WorkArea
        const primaryOnlyScreen = new FakeScreenHost([screenHost.Displays[0]]);
        const manager3 = new PinnedDesktopWidgetsManager({
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: primaryOnlyScreen,
            StateStore: stateStore,
        });
        const restoredClamped = await manager3.RestorePinnedWidgets();
        expect(restoredClamped).toHaveLength(1);
        expect(restoredClamped[0]?.Config.Bounds.DisplayId).toBe('display-1');
        expect(restoredClamped[0]?.Config.Bounds.X).toBeLessThanOrEqual(1920 - 340);

        expect(await manager3.UnpinWidget('kpi-mrr-hud')).toBe(true);
        expect(manager3.ListPinnedWidgets()).toHaveLength(0);
    });
});
