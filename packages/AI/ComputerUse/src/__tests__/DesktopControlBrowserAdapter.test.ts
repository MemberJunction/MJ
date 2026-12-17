import { describe, it, expect, vi } from 'vitest';
import {
    BrowserConfig,
    ClickAction,
    DesktopControlBrowserAdapter,
    DragAction,
    KeypressAction,
    NavigateAction,
    ScrollAction,
    TypeAction,
    type IDesktopControlBackend,
} from '../index.js';

function createMockDesktopBackend(active = true): IDesktopControlBackend {
    return {
        IsControlActive: vi.fn(() => active),
        GetViewportDimensions: vi.fn(() => ({ Width: 1920, Height: 1080 })),
        CaptureScreenshot: vi.fn(async () => 'iVBORw0KGgo='),
        GetActiveWindowTitle: vi.fn(async () => 'Acme Member Hub — Workspace'),
        GetAccessibilityTree: vi.fn(async () => ({
            Role: 'AXWindow',
            Name: 'Acme Member Hub',
            Children: [
                { Role: 'AXTextField', Name: 'Password', Value: 'do-not-expose', IsPasswordField: true },
                { Role: 'AXTextField', Name: 'API Secret', Value: 'sk-live-secret-123' },
                { Role: 'AXTextField', Subrole: 'AXSecureTextField', Name: 'Vault Pin', Value: '654321' },
                { Role: 'AXTextField', Name: 'Credit Card', Value: '4111-1111-1111-1111' },
                { Role: 'AXTextField', Name: 'Notes', Value: 'Regular note' },
                { Role: 'AXButton', Name: 'Save' },
            ],
        })),
        MoveMouse: vi.fn(async () => ({ Allowed: true, Executed: true })),
        Click: vi.fn(async () => ({ Allowed: true, Executed: true })),
        DoubleClick: vi.fn(async () => ({ Allowed: true, Executed: true })),
        Drag: vi.fn(async () => ({ Allowed: true, Executed: true })),
        Scroll: vi.fn(async () => ({ Allowed: true, Executed: true })),
        TypeText: vi.fn(async () => ({ Allowed: true, Executed: true })),
        KeyPress: vi.fn(async () => ({ Allowed: true, Executed: true })),
    };
}

describe('DesktopControlBrowserAdapter', () => {
    it('fails closed when desktop control lease is inactive', async () => {
        const backend = createMockDesktopBackend(false);
        const adapter = new DesktopControlBrowserAdapter(backend);
        await adapter.Launch(new BrowserConfig());

        expect(adapter.IsOpen).toBe(false);
        await expect(adapter.CaptureScreenshot()).rejects.toThrow(/not active/i);

        const click = new ClickAction();
        click.X = 100;
        click.Y = 200;
        const result = await adapter.ExecuteAction(click);
        expect(result.Success).toBe(false);
        expect(backend.Click).not.toHaveBeenCalled();
    });

    it('routes Click, DoubleClick, Drag, Scroll, Type, Keypress and masks password values in AX snapshots', async () => {
        const backend = createMockDesktopBackend(true);
        const adapter = new DesktopControlBrowserAdapter(backend);
        await adapter.Launch(new BrowserConfig());

        expect(adapter.ViewportWidth).toBe(1920);
        expect(adapter.ViewportHeight).toBe(1080);
        expect(await adapter.GetTitle()).toBe('Acme Member Hub — Workspace');

        const ax = await adapter.GetAccessibilitySnapshot();
        expect(ax?.Role).toBe('AXWindow');
        expect(ax?.Children?.[0]?.Value).toBeUndefined(); // explicit password field value never exposed
        expect(ax?.Children?.[1]?.Value).toBeUndefined(); // API Secret matched by Name
        expect(ax?.Children?.[2]?.Value).toBeUndefined(); // AXSecureTextField matched by Subrole
        expect(ax?.Children?.[3]?.Value).toBeUndefined(); // Credit Card matched by Name
        expect(ax?.Children?.[4]?.Value).toBe('Regular note'); // ordinary text field preserved
        const serializedAx = JSON.stringify(ax);
        expect(serializedAx).not.toContain('sk-live-secret-123');
        expect(serializedAx).not.toContain('654321');
        expect(serializedAx).not.toContain('4111-1111-1111-1111');

        const click = new ClickAction();
        click.X = 300;
        click.Y = 400;
        click.ClickCount = 2;
        expect((await adapter.ExecuteAction(click)).Success).toBe(true);
        expect(backend.DoubleClick).toHaveBeenCalledWith(300, 400, 'left');

        const drag = new DragAction();
        drag.StartX = 10;
        drag.StartY = 20;
        drag.EndX = 50;
        drag.EndY = 60;
        expect((await adapter.ExecuteAction(drag)).Success).toBe(true);
        expect(backend.Drag).toHaveBeenCalledWith(10, 20, 50, 60, 'left');

        const scroll = new ScrollAction();
        scroll.DeltaX = 0;
        scroll.DeltaY = 120;
        expect((await adapter.ExecuteAction(scroll)).Success).toBe(true);
        expect(backend.Scroll).toHaveBeenCalledWith(0, 120, undefined, undefined);

        const type = new TypeAction();
        type.Text = 'hello';
        expect((await adapter.ExecuteAction(type)).Success).toBe(true);
        expect(backend.TypeText).toHaveBeenCalledWith('hello');

        const key = new KeypressAction();
        key.Key = 'Enter';
        key.Modifiers = ['ControlOrMeta'];
        expect((await adapter.ExecuteAction(key)).Success).toBe(true);
        expect(backend.KeyPress).toHaveBeenCalledWith('Enter', ['ControlOrMeta']);

        // Unsupported browser-only action fails closed cleanly
        const nav = new NavigateAction();
        nav.Url = 'https://example.com';
        const navRes = await adapter.ExecuteAction(nav);
        expect(navRes.Success).toBe(false);
    });
});
