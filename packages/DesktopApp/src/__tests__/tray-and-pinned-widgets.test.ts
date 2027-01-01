import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
        expect(windowFactory.CreatedWindows[0]?.Options.Frame).toBe(false);
        expect(windowFactory.CreatedWindows[0]?.Options.Transparent).toBe(true);
        expect(windowFactory.CreatedWindows[0]?.Options.HasShadow).toBe(true);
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

    it('updates macOS Menu Bar title, Windows tray badge/tooltip, and resident toggle context menu items (PR 3)', () => {
        const macTray = new FakeTrayHost();
        const screen = new FakeScreenHost();
        const factory = new FakeBrowserWindowFactory();
        let keepRunning = true;
        let launchAtLogin = false;
        let paused = false;
        let openedSettings = 0;

        const macController = new DesktopTrayController({
            TrayHost: macTray,
            WindowFactory: factory,
            ScreenHost: screen,
            Platform: 'darwin',
            AppName: 'MemberJunction',
            KeepRunningInBackground: keepRunning,
            LaunchAtLogin: launchAtLogin,
            NotificationsPaused: paused,
            OnToggleKeepRunningInBackground: (next) => {
                keepRunning = next;
            },
            OnToggleLaunchAtLogin: (next) => {
                launchAtLogin = next;
            },
            OnTogglePauseNotifications: (pause) => {
                paused = pause;
            },
            OnOpenNotificationSettings: () => {
                openedSettings += 1;
            },
        });
        macController.Initialize();

        macController.SetUnreadCount(5);
        expect(macTray.Title).toBe('5');
        expect(macTray.ToolTip).toBe('MemberJunction — 5 unread');
        expect(macTray.UnreadBadgeCount).toBe(5);

        macController.SetUnreadCount(142);
        expect(macTray.Title).toBe('99+');

        macController.SetUnreadCount(0);
        expect(macTray.Title).toBe('');
        expect(macTray.ToolTip).toBe('MemberJunction');

        const launchItem = macTray.MenuItems.find((i) => i.Id === 'tray-launch-at-login');
        expect(launchItem?.Checked).toBe(false);
        launchItem?.OnClick?.();
        expect(launchAtLogin).toBe(true);

        const settingsItem = macTray.MenuItems.find((i) => i.Id === 'tray-open-notification-settings');
        settingsItem?.OnClick?.();
        expect(openedSettings).toBe(1);

        macController.SetResidentMenuState({ LaunchAtLogin: true, NotificationsPaused: true });
        expect(macTray.MenuItems.find((i) => i.Id === 'tray-launch-at-login')?.Checked).toBe(true);
        expect(macTray.MenuItems.find((i) => i.Id === 'tray-toggle-pause-notifications')?.Label).toBe(
            'Resume Notifications'
        );

        // Windows tray updates tooltip + badged icon without setting macOS menu-bar title
        const winTray = new FakeTrayHost();
        const winController = new DesktopTrayController({
            TrayHost: winTray,
            WindowFactory: factory,
            ScreenHost: screen,
            Platform: 'win32',
            AppName: 'MemberJunction',
        });
        winController.Initialize();
        winController.SetUnreadCount(3);
        expect(winTray.Title).toBe('');
        expect(winTray.ToolTip).toBe('MemberJunction — 3 unread');
        expect(winTray.UnreadBadgeCount).toBe(3);

        macController.Dispose();
        winController.Dispose();
    });

    it('renders the tray popover as a single-surface 100% card with compact media permissions strip, proper button gaps, focus-visible ring guard, and relative timestamps', () => {
        const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
        const popoverSrc = readFileSync(
            resolve(pkgRoot, 'renderer-app', 'app', 'desktop-tray-popover.component.ts'),
            'utf8'
        );

        // Single-surface 100% card with zero outer padding/clipped shadow double-border
        expect(popoverSrc).toMatch(/\.mj-tray-shell\s*\{[^}]*padding:\s*0;/s);
        expect(popoverSrc).toMatch(/\.mj-tray-card\s*\{[^}]*box-shadow:\s*none;/s);

        // Proper 6px icon-to-label gap on Pause 1h and OS Alerts link buttons
        expect(popoverSrc).toMatch(/\.mj-tray-link-btn\s*\{[^}]*display:\s*inline-flex;[^}]*gap:\s*6px;/s);

        // Suppresses initial/programmatic focus outline while keeping :focus-visible keyboard ring
        expect(popoverSrc).toContain(':focus:not(:focus-visible)');
        expect(popoverSrc).toContain(':focus-visible');
        expect(popoverSrc).toContain("@HostListener('window:focus')");

        // Compact single-line media permissions strip instead of tall 3-column card grid
        expect(popoverSrc).toContain('class="mj-tray-perm-strip"');
        expect(popoverSrc).not.toContain('mj-tray-perm-grid');

        // Relative timestamps refreshed on window focus/summary, strict IsUnread === true check, and explicit a11y labels
        expect(popoverSrc).toContain('FormatRelativeTime(item.CreatedAt, NowMs)');
        expect(popoverSrc).toContain('return item.IsUnread === true;');
        expect(popoverSrc).toContain('[attr.aria-label]="GetNotificationAriaLabel(item, NowMs)"');
        expect(popoverSrc).toContain("[attr.aria-label]=\"'Mark ' + item.Title + ' as read'\"");
        expect(popoverSrc).toContain('class="mj-tray-unread-dot"');
    });
});
