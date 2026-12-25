import '@angular/compiler';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { RealtimeSessionService } from '@memberjunction/ng-conversations';
import { BrowserContextEngine } from '@memberjunction/browser-extension-core';
import { WebExtensionBrowserBridge } from '../src/web-extension-bridge.js';
import { ExtensionSidePanelRootComponent } from './sidepanel-root.component.js';

function createComponent(): ExtensionSidePanelRootComponent {
    const injector = Injector.create({
        providers: [
            {
                provide: ChangeDetectorRef,
                useValue: {
                    markForCheck: vi.fn(),
                    detectChanges: vi.fn(),
                    detach: vi.fn(),
                    checkNoChanges: vi.fn(),
                    reattach: vi.fn(),
                },
            },
            {
                provide: RealtimeSessionService,
                useValue: { UpdateAppContext: vi.fn(), EndRealtimeSession: vi.fn() },
            },
            {
                provide: AgentClientService,
                useValue: { StopSession: vi.fn() },
            },
        ],
    });
    return runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
}

describe('CS4 3-Level Progressive Disclosure Side Panel UX, Dark/Light Theme & Brand Hygiene', () => {
    afterEach(() => {
        document.documentElement.removeAttribute('data-theme');
        document.head.innerHTML = '';
    });

    it('defaults to Overview tab and preserves backward-compatible context -> overview and playbooks -> guide aliases', () => {
        const comp = createComponent();
        expect(comp.ActiveTab).toBe('overview');
        expect(comp.UnderTheHoodEnabled).toBe(false);

        comp.SwitchTab('chat');
        expect(comp.ActiveTab).toBe('chat');

        comp.SwitchTab('context');
        expect(comp.ActiveTab).toBe('overview');

        comp.SwitchTab('playbooks');
        expect(comp.ActiveTab).toBe('guide');

        comp.SwitchTab('inbox');
        expect(comp.ActiveTab).toBe('inbox');
    });

    it('toggles Dark and Light themes syncing <html data-theme> and <meta name="color-scheme">', () => {
        const comp = createComponent();
        comp.ApplyColorTheme('light');
        expect(comp.ActiveTheme).toBe('light');
        expect(document.documentElement.getAttribute('data-theme')).toBe('light');
        expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light');

        comp.OnToggleTheme();
        expect(comp.ActiveTheme).toBe('dark');
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark');

        comp.OnToggleTheme();
        expect(comp.ActiveTheme).toBe('light');
        expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    });

    it('initializes plain-English Connected Apps and updates BrowserContextEngine when toggled', () => {
        const comp = createComponent();
        comp.ngOnInit();

        expect(comp.ConnectedApps.length).toBe(5);
        expect(comp.ConnectedApps.map((a) => a.FriendlyName)).toEqual([
            'Contacts & Organizations',
            'Sales & Deals',
            'Events & Badges',
            'Unified Inbox',
            'Interactive Guides',
        ]);
        expect(comp.ActiveConnectedAppCount).toBe(5);

        comp.OnToggleConnectedApp('bizapps-common');
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(false);
        expect(comp.ActiveConnectedAppCount).toBe(4);
        const activeProviderKeys = BrowserContextEngine.Instance.GetActiveContextProviders().map(
            (p) => p.ProviderKey
        );
        expect(activeProviderKeys).not.toContain('linkedin-person');
        expect(activeProviderKeys).not.toContain('company-website-org');

        comp.OnEnableConnectedApp('bizapps-common');
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(true);
        expect(comp.ActiveConnectedAppCount).toBe(5);
        comp.ngOnDestroy();
    });

    it('keeps UnderTheHoodEnabled strictly OFF by default and toggles ON cleanly', () => {
        const comp = createComponent();
        comp.ngOnInit();
        expect(comp.UnderTheHoodEnabled).toBe(false);

        comp.OnToggleUnderTheHood();
        expect(comp.UnderTheHoodEnabled).toBe(true);
        expect(comp.ActiveTechnicalPackageSlugs).toContain('bizapps-common');

        comp.OnToggleUnderTheHood();
        expect(comp.UnderTheHoodEnabled).toBe(false);
        comp.ngOnDestroy();
    });

    it('captures items to Unified Inbox in Only Me / Share With Team mode and supports 10s Undo', () => {
        const comp = createComponent();
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/abc';
        comp.ActiveHostLabel = 'mail.google.com';

        expect(comp.InboxCaptureMode).toBe('private');
        comp.OnCaptureCurrentPageToInbox();
        expect(comp.CapturedInboxItems.length).toBe(1);
        expect(comp.CapturedInboxItems[0].VisibilityLabel).toBe('Only Me');
        expect(comp.ToastUndoLabel).toBe('Undo');

        comp.OnToastUndo();
        expect(comp.CapturedInboxItems.length).toBe(0);

        comp.SetInboxCaptureMode('shared');
        comp.OnCaptureCurrentPageToInbox();
        expect(comp.CapturedInboxItems.length).toBe(1);
        expect(comp.CapturedInboxItems[0].VisibilityLabel).toBe('Share With Team');
        comp.ngOnDestroy();
    });

    it('logs inline notes and hydrates runtime BrandKit via /auth/login-screen', async () => {
        const comp = createComponent();
        comp.OnToggleLogNote();
        expect(comp.LogNoteOpen).toBe(true);
        comp.InlineNoteDraft = 'Confirmed loyalty waiver for renewal';
        comp.OnSubmitInlineNote({ preventDefault: vi.fn() } as unknown as Event);
        expect(comp.RecentNotes.length).toBe(1);
        expect(comp.RecentNotes[0].Text).toBe('Confirmed loyalty waiver for renewal');
        expect(comp.RecentNotesExpanded).toBe(true);
        expect(comp.LogNoteOpen).toBe(false);

        const mockFetch = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    DisplayName: 'Hydrated Brand',
                    Seeds: { primary: '#1D4ED8', accent: '#6366F1', radius: 10 },
                    Logos: {
                        lightMarkURL: 'https://cdn.example.com/light.png',
                        darkMarkURL: 'https://cdn.example.com/dark.png',
                    },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            )
        ) as unknown as typeof fetch;

        const hydrated = await comp.HydrateRuntimeBrandKit({
            ServerUrl: 'https://api.example.com/graphql',
            FetchImpl: mockFetch,
        });
        expect(hydrated).toBe(true);
        comp.ApplyColorTheme('dark');
        expect(comp.ResolvedHeaderLogoUrl).toBe('https://cdn.example.com/dark.png');
        comp.ApplyColorTheme('light');
        expect(comp.ResolvedHeaderLogoUrl).toBe('https://cdn.example.com/light.png');
    });

    it('removes hardcoded MemberJunction string from WebExtensionBrowserBridge offscreen justification', async () => {
        let capturedJustification = '';
        await WebExtensionBrowserBridge.EnsureAudioDaemonHost('offscreen.html', {
            chrome: {
                offscreen: {
                    hasDocument: async () => false,
                    createDocument: async (opts: { justification: string }) => {
                        capturedJustification = opts.justification;
                    },
                },
            },
        });
        expect(capturedJustification.length).toBeGreaterThan(10);
        expect(capturedJustification.toLowerCase()).not.toContain('memberjunction');
    });
});
