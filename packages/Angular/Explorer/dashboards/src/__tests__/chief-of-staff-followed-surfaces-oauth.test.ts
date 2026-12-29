import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
    ChiefOfStaffFollowedSurfacesComponent,
    type ConnectedAccountProviderOption,
} from '../ChiefOfStaff/chief-of-staff-followed-surfaces.component';

interface HarnessState {
    component: ChiefOfStaffFollowedSurfacesComponent;
    markForCheck: ReturnType<typeof vi.fn>;
    listeners: Array<(event: MessageEvent) => void>;
    popupMock: { closed: boolean; close: ReturnType<typeof vi.fn> };
    openMock: ReturnType<typeof vi.fn>;
    fetchMock: ReturnType<typeof vi.fn>;
    setApiBaseUrl: (url: string) => void;
}

const googleOption: ConnectedAccountProviderOption = {
    Provider: 'Google',
    Slug: 'google',
    IconClass: 'fa-brands fa-google',
    EnabledForOrg: true,
    Configured: true,
    Available: true,
};

function createHarness(): HarnessState {
    const rawInstance: object = Object.create(ChiefOfStaffFollowedSurfacesComponent.prototype) as object;
    const component = rawInstance as ChiefOfStaffFollowedSurfacesComponent;
    const internal = rawInstance as {
        cdr: { markForCheck: () => void };
        oauthMessageListener: ((event: MessageEvent) => void) | null;
        LoadData: () => Promise<void>;
    };

    const markForCheck = vi.fn();
    internal.cdr = { markForCheck };
    internal.oauthMessageListener = null;
    internal.LoadData = vi.fn().mockResolvedValue(undefined);

    component.BusyKeys = new Set<string>();
    component.ErrorMessage = null;

    let apiBaseUrl = 'https://api.example.com';
    const providerDouble = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
    Object.defineProperty(providerDouble, 'ConfigData', {
        get: () => ({ MJAPIURL: apiBaseUrl, Token: 'user-jwt-token' }),
        configurable: true,
    });

    Object.defineProperty(component, 'ProviderToUse', {
        get: () => providerDouble,
        configurable: true,
    });

    const listeners: Array<(event: MessageEvent) => void> = [];
    const popupMock = { closed: false, close: vi.fn() };
    const openMock = vi.fn().mockReturnValue(popupMock);

    const windowStub = {
        location: { origin: 'https://explorer.example.com' },
        screen: { width: 1440, height: 900 },
        open: openMock,
        addEventListener: vi.fn((type: string, handler: (event: MessageEvent) => void) => {
            if (type === 'message') {
                listeners.push(handler);
            }
        }),
        removeEventListener: vi.fn((type: string, handler: (event: MessageEvent) => void) => {
            if (type === 'message') {
                const idx = listeners.indexOf(handler);
                if (idx >= 0) listeners.splice(idx, 1);
            }
        }),
    };
    vi.stubGlobal('window', windowStub);

    const fetchMock = vi.fn().mockResolvedValue(
        new Response(
            JSON.stringify({ authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    return {
        component,
        markForCheck,
        listeners,
        popupMock,
        openMock,
        fetchMock,
        setApiBaseUrl: (url: string) => {
            apiBaseUrl = url;
        },
    };
}

describe('ChiefOfStaffFollowedSurfacesComponent OAuth Security', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('rejects postMessage events from wrong origin or non-popup event.source and completes H-1 flow via authenticated POST /complete', async () => {
        const harness = createHarness();
        await harness.component.ConnectAccount(googleOption);

        expect(harness.listeners).toHaveLength(1);
        const listener = harness.listeners[0];

        // 1. Spoofed origin MUST be ignored and MUST NOT call /complete
        listener({
            origin: 'https://evil.attacker.com',
            source: harness.popupMock as unknown as Window,
            data: {
                type: 'mj-connected-account-oauth-complete',
                slug: 'google',
                status: 'pending_completion',
                code: 'evil-code',
                state: 'evil-state',
            },
        } as MessageEvent);
        expect(harness.component.BusyKeys.has('connect:google')).toBe(true);
        expect(harness.listeners).toHaveLength(1);
        expect(harness.fetchMock).toHaveBeenCalledTimes(1);

        // 2. Same origin BUT wrong event.source (not the opened popup window) MUST be ignored
        const otherTabWindow = { fake: 'other-frame' } as unknown as Window;
        listener({
            origin: 'https://api.example.com',
            source: otherTabWindow,
            data: {
                type: 'mj-connected-account-oauth-complete',
                slug: 'google',
                status: 'pending_completion',
                code: 'other-code',
                state: 'other-state',
            },
        } as MessageEvent);
        expect(harness.component.BusyKeys.has('connect:google')).toBe(true);
        expect(harness.listeners).toHaveLength(1);
        expect(harness.fetchMock).toHaveBeenCalledTimes(1);

        // 3. Valid origin AND exact event.source === popup with pending_completion calls authenticated POST /complete and removes listener
        harness.fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({ success: true, provider: 'Google', slug: 'google', externalEmail: 'alice@gmail.com' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        );
        listener({
            origin: 'https://api.example.com',
            source: harness.popupMock as unknown as Window,
            data: {
                type: 'mj-connected-account-oauth-complete',
                slug: 'google',
                status: 'pending_completion',
                code: 'auth-code-1',
                state: 'signed-state-1',
            },
        } as MessageEvent);
        await vi.waitFor(() => expect(harness.component.BusyKeys.has('connect:google')).toBe(false));
        expect(harness.listeners).toHaveLength(0);
        expect(harness.fetchMock).toHaveBeenCalledTimes(2);
        const [startUrl, startInit] = harness.fetchMock.mock.calls[0] as [string, RequestInit];
        expect(startUrl).toBe('https://api.example.com/oauth/connected-accounts/google/start');
        expect(startInit.credentials).toBe('include');
        const [completeUrl, completeInit] = harness.fetchMock.mock.calls[1] as [string, RequestInit];
        expect(completeUrl).toBe('https://api.example.com/oauth/connected-accounts/google/complete');
        expect((completeInit.headers as Record<string, string>)['Authorization']).toBe('Bearer user-jwt-token');
        expect(JSON.parse(String(completeInit.body))).toEqual({ code: 'auth-code-1', state: 'signed-state-1' });
    });

    it('fails closed when API BaseUrl origin cannot be parsed (never opens popup or installs permissive listener)', async () => {
        const harness = createHarness();
        harness.setApiBaseUrl('/relative-path-no-origin');

        await harness.component.ConnectAccount(googleOption);

        expect(harness.openMock).not.toHaveBeenCalled();
        expect(harness.listeners).toHaveLength(0);
        expect(harness.component.BusyKeys.has('connect:google')).toBe(false);
        expect(harness.component.ErrorMessage).toBeTruthy();
    });

    it('rejects non-HTTPS or untrusted authorizeUrl schemes (e.g., javascript: or evil.com) before window.open', async () => {
        const harness = createHarness();
        harness.fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ authorizeUrl: 'javascript:alert(1)' }), { status: 200 })
        );

        await harness.component.ConnectAccount(googleOption);
        expect(harness.openMock).not.toHaveBeenCalled();
        expect(harness.listeners).toHaveLength(0);
        expect(harness.component.BusyKeys.has('connect:google')).toBe(false);
        expect(harness.component.ErrorMessage).toBeTruthy();

        harness.fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ authorizeUrl: 'https://evil-phishing.example/oauth' }), { status: 200 })
        );
        await harness.component.ConnectAccount(googleOption);
        expect(harness.openMock).not.toHaveBeenCalled();
        expect(harness.component.ErrorMessage).toBeTruthy();

        harness.fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ authorizeUrl: 'https://untrusted-sub.slack.com/oauth' }), { status: 200 })
        );
        await harness.component.ConnectAccount(googleOption);
        expect(harness.openMock).not.toHaveBeenCalled();
        expect(harness.component.ErrorMessage).toBeTruthy();
    });

    it('clears listener, timer, and BusyKeys if user closes the OAuth popup manually', async () => {
        const harness = createHarness();
        await harness.component.ConnectAccount(googleOption);

        expect(harness.component.BusyKeys.has('connect:google')).toBe(true);
        expect(harness.listeners).toHaveLength(1);

        // User closes popup manually without completing OAuth
        harness.popupMock.closed = true;
        vi.advanceTimersByTime(1000);

        expect(harness.component.BusyKeys.has('connect:google')).toBe(false);
        expect(harness.listeners).toHaveLength(0);
    });

    it('L-7: fails closed in DisconnectAccount when API connection is unavailable instead of calling client-side account.Save()', async () => {
        const harness = createHarness();
        harness.setApiBaseUrl('');
        Object.defineProperty(harness.component, 'ProviderToUse', {
            get: () => null,
            configurable: true,
        });
        const saveSpy = vi.fn().mockResolvedValue(true);
        const account = {
            ID: 'acct-local-1',
            Provider: 'Google',
            Status: 'Connected',
            Save: saveSpy,
        } as unknown as Parameters<ChiefOfStaffFollowedSurfacesComponent['DisconnectAccount']>[0];

        await harness.component.DisconnectAccount(account);
        expect(saveSpy).not.toHaveBeenCalled();
        expect(account.Status).toBe('Connected');
        expect(harness.component.ErrorMessage).toBeTruthy();
        expect(harness.component.BusyKeys.has('acct:acct-local-1')).toBe(false);
    });

    it('SF2: template renders account.LastError on Connected Accounts cards using design-token error class', () => {
        const html = readFileSync(
            resolve(__dirname, '../ChiefOfStaff/chief-of-staff-followed-surfaces.component.html'),
            'utf8'
        );
        expect(html).toContain('account.LastError');
        expect(html).toContain('cos-card__error');
    });

    it('M-1: prefers validated same-origin launchUrl for popup top-level cookie navigation and refuses untrusted launchUrl origins', async () => {
        const harness = createHarness();
        harness.fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
                    launchUrl: 'https://api.example.com/oauth/connected-accounts/google/start-redirect?ticket=t1',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        );
        await harness.component.ConnectAccount(googleOption);
        expect(harness.openMock).toHaveBeenCalledWith(
            'https://api.example.com/oauth/connected-accounts/google/start-redirect?ticket=t1',
            'mj-connected-account-oauth',
            expect.any(String)
        );

        // Untrusted cross-origin launchUrl MUST be refused before calling window.open
        const harness2 = createHarness();
        harness2.fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
                    launchUrl: 'https://evil.attacker.com/oauth/connected-accounts/google/start-redirect?ticket=t1',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        );
        await harness2.component.ConnectAccount(googleOption);
        expect(harness2.openMock).not.toHaveBeenCalled();
        expect(harness2.component.ErrorMessage).toBeTruthy();
    });
});
