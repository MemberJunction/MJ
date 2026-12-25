import '@angular/compiler';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { RealtimeSessionService } from '@memberjunction/ng-conversations';
import {
    BaseExtensionContextProvider,
    BrowserContextEngine,
    ExtensionContextProviderRegistry,
    type BrowserContextRuleSpec,
    type BrowserEntityFacetSpec,
    type BrowserPageStateSnapshot,
    type ExtensionBrandProfile,
    type ExtensionQuickAction,
} from '@memberjunction/browser-extension-core';
import { WebExtensionBrowserBridge } from '../src/web-extension-bridge.js';
import type { SidePanelWindowGlobals } from './chrome-extension-ambient.js';
import { ExtensionSidePanelRootComponent } from './sidepanel-root.component.js';

const TEST_USER = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Alice Tester',
    Email: 'alice@example.com',
    UserRoles: [],
} as unknown as UserInfo;

const TEST_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const TEST_RECORD_ID_A = '33333333-3333-4333-8333-333333333333';
const TEST_RECORD_ID_B = '44444444-4444-4444-8444-444444444444';

interface MockPersistedEntity {
    ID: string;
    UserID?: string;
    EntityID?: string;
    RecordID?: string;
    Setting?: string;
    Value?: string;
    Title?: string;
    Message?: string;
    ResourceRecordID?: string;
    ResourceConfiguration?: string;
    Unread?: boolean;
    LatestResult: { CompleteMessage: string };
    NewRecord: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    Delete: ReturnType<typeof vi.fn>;
}

function createMockAuthenticatedProvider(options?: {
    SaveResult?: boolean;
    SaveErrorMessage?: string;
    DeleteResult?: boolean;
    DeleteErrorMessage?: string;
}) {
    const saveResult = options?.SaveResult ?? true;
    const deleteResult = options?.DeleteResult ?? true;
    const createdEntities: Array<{ EntityName: string; Entity: MockPersistedEntity }> = [];
    let idCounter = 0;

    const getEntityObject = vi.fn(async (entityName: string) => {
        idCounter += 1;
        const entity: MockPersistedEntity = {
            ID: `mock-${entityName.replace(/[^a-z0-9]/gi, '').toLowerCase()}-${idCounter}`,
            LatestResult: {
                CompleteMessage:
                    saveResult && deleteResult
                        ? ''
                        : options?.SaveErrorMessage ||
                          options?.DeleteErrorMessage ||
                          `Simulated persistence failure for ${entityName}`,
            },
            NewRecord: vi.fn(),
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => saveResult),
            Delete: vi.fn(async () => deleteResult),
        };
        createdEntities.push({ EntityName: entityName, Entity: entity });
        return entity;
    });

    const runView = vi.fn(async () => ({
        Success: true,
        Results: [],
        TotalRowCount: 0,
    }));

    const provider = {
        GetEntityObject: getEntityObject,
        RunView: runView,
        RunViews: vi.fn(async () => []),
        CurrentUser: TEST_USER,
        EntityByName: vi.fn(() => ({ ID: TEST_ENTITY_ID })),
    } as unknown as GraphQLDataProvider;

    return { provider, getEntityObject, runView, createdEntities };
}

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

function attachSignedInProvider(
    comp: ExtensionSidePanelRootComponent,
    provider: GraphQLDataProvider
): void {
    comp.IsSignedIn = true;
    comp.IsProviderReady = true;
    comp.GraphQLProvider = provider;
    comp.Provider = provider;
    comp.CurrentUser = TEST_USER;
    comp.SignedInUserDisplay = 'Alice Tester';
    comp.SignedInUserEmail = 'alice@example.com';
}

describe('CS4 3-Level Progressive Disclosure Side Panel UX, Dark/Light Theme & Brand Hygiene', () => {
    afterEach(() => {
        document.documentElement.removeAttribute('data-theme');
        document.head.innerHTML = '';
        delete (window as unknown as SidePanelWindowGlobals).__MJ_EXTENSION_BRAND_PROFILE__;
        ExtensionContextProviderRegistry.Instance.ClearRegisteredProviders();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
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

    it('F-1: captures items to Unified Inbox in Only Me mode with 10s Undo, commits on OnFinalized via BaseEntity.Save, flushes on second capture/destroy, and rejects signed-out or unsupported shared captures', async () => {
        vi.useFakeTimers();
        const comp = createComponent();
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/abc';
        comp.ActiveHostLabel = 'mail.google.com';

        // Signed-out capture is rejected with zero fake items
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);
        expect(comp.CapturedInboxItems.length).toBe(0);
        expect(comp.ToastMessage).toContain('Sign in');

        const { provider, createdEntities } = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, provider);
        expect(comp.CanCaptureToInbox).toBe(true);

        // 1. Only Me capture + Undo cancels cleanly with zero persistence calls
        expect(comp.InboxCaptureMode).toBe('private');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.CapturedInboxItems.length).toBe(1);
        expect(comp.CapturedInboxItems[0].VisibilityLabel).toBe('Only Me');
        expect(comp.CapturedInboxItems[0].Status).toBe('pending');
        expect(comp.ToastUndoLabel).toBe('Undo');

        comp.OnToastUndo();
        expect(comp.CapturedInboxItems.length).toBe(0);
        await vi.advanceTimersByTimeAsync(11_000);
        expect(createdEntities.length).toBe(0);

        // 2. Share With Team is rejected honestly until team-share backend exists
        comp.SetInboxCaptureMode('shared');
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);
        expect(comp.CapturedInboxItems.length).toBe(0);

        // 3. Only Me capture commits on OnFinalized after 10s via MJ: User Notifications BaseEntity.Save()
        comp.SetInboxCaptureMode('private');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.CapturedInboxItems[0].Status).toBe('pending');
        await vi.advanceTimersByTimeAsync(10_500);
        expect(createdEntities.length).toBe(1);
        expect(createdEntities[0].EntityName).toBe('MJ: User Notifications');
        expect(createdEntities[0].Entity.Save).toHaveBeenCalledTimes(1);
        expect(comp.CapturedInboxItems[0].Status).toBe('saved');

        // 4. Starting a second capture flushes the first pending capture immediately (never silently dropped)
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(createdEntities.length).toBe(2);

        // 5. Panel destroy flushes the remaining pending capture immediately
        comp.ngOnDestroy();
        await Promise.resolve();
        await Promise.resolve();
        expect(createdEntities.length).toBe(3);

        // 6. Failure path surfaces LatestResult.CompleteMessage and marks capture failed
        const compFail = createComponent();
        const failMock = createMockAuthenticatedProvider({
            SaveResult: false,
            SaveErrorMessage: 'Inbox write permission denied',
        });
        attachSignedInProvider(compFail, failMock.provider);
        compFail.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/fail';
        expect(compFail.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(10_500);
        expect(compFail.CapturedInboxItems[0].Status).toBe('failed');
        expect(compFail.ToastMessage).toContain('Inbox write permission denied');
        compFail.ngOnDestroy();
    });

    it('F-1: persists Log Note via MJ: User Settings BaseEntity.Save, persists Save/Unsave via MJ: User Favorites keyed by record, and surfaces persistence failures', async () => {
        const comp = createComponent();
        comp.OnToggleLogNote();
        expect(comp.LogNoteOpen).toBe(true);
        comp.InlineNoteDraft = 'Confirmed loyalty waiver for renewal';

        // Signed-out Log Note fails without mutating RecentNotes
        const signedOutNoteOk = await comp.OnSubmitInlineNote({ preventDefault: vi.fn() } as unknown as Event);
        expect(signedOutNoteOk).toBe(false);
        expect(comp.RecentNotes.length).toBe(0);

        // Signed-in Log Note persists via BaseEntity.Save()
        const okMock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, okMock.provider);
        const savedNoteOk = await comp.OnSubmitInlineNote({ preventDefault: vi.fn() } as unknown as Event);
        expect(savedNoteOk).toBe(true);
        expect(comp.RecentNotes.length).toBe(1);
        expect(comp.RecentNotes[0].Text).toBe('Confirmed loyalty waiver for renewal');
        expect(comp.RecentNotesExpanded).toBe(true);
        expect(comp.LogNoteOpen).toBe(false);
        expect(okMock.createdEntities[0].EntityName).toBe('MJ: User Settings');
        expect(okMock.createdEntities[0].Entity.Save).toHaveBeenCalledTimes(1);

        // Failed Log Note Save() returns false, does NOT add note, and surfaces CompleteMessage
        const failMock = createMockAuthenticatedProvider({
            SaveResult: false,
            SaveErrorMessage: 'User Settings write rejected',
        });
        attachSignedInProvider(comp, failMock.provider);
        comp.OnToggleLogNote();
        comp.InlineNoteDraft = 'Should fail cleanly';
        const failNoteOk = await comp.OnSubmitInlineNote({ preventDefault: vi.fn() } as unknown as Event);
        expect(failNoteOk).toBe(false);
        expect(comp.RecentNotes.length).toBe(1);
        expect(comp.InlineNoteDraft).toBe('Should fail cleanly');
        expect(comp.ToastMessage).toContain('User Settings write rejected');

        // Save/Unsave Favorite is persisted via MJ: User Favorites and keyed to the matched record
        attachSignedInProvider(comp, okMock.provider);
        comp.MatchedEntityId = TEST_ENTITY_ID;
        comp.PageDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: '',
            SearchQuery: 'Henri',
            DisplayName: 'Henri Dubois',
            Subtitle: 'Master Affineur',
            BadgeText: 'LinkedIn',
            MatchedInMJ: true,
            MatchedRecordID: TEST_RECORD_ID_A,
            MatchedEntityName: 'MJ_BizApps_Common: People',
            Fields: {},
            FieldEntries: [],
            Facets: [],
        };
        expect(comp.IsCurrentRecordSaved).toBe(false);
        expect(await comp.OnToggleSaveCurrentRecord()).toBe(true);
        expect(comp.IsCurrentRecordSaved).toBe(true);
        expect(okMock.createdEntities.some((e) => e.EntityName === 'MJ: User Favorites')).toBe(true);

        // Navigating to record B resets IsCurrentRecordSaved to false (no cross-page leak!)
        comp.PageDossier = {
            ...comp.PageDossier,
            DisplayName: 'Claire Moreau',
            MatchedRecordID: TEST_RECORD_ID_B,
        };
        expect(comp.IsCurrentRecordSaved).toBe(false);

        // Returning to record A still shows Saved, and clicking again deletes via BaseEntity.Delete()
        comp.PageDossier = {
            ...comp.PageDossier,
            DisplayName: 'Henri Dubois',
            MatchedRecordID: TEST_RECORD_ID_A,
        };
        expect(comp.IsCurrentRecordSaved).toBe(true);
        expect(await comp.OnToggleSaveCurrentRecord()).toBe(true);
        expect(comp.IsCurrentRecordSaved).toBe(false);

        // Failure path on Save favorite surfaces CompleteMessage and leaves IsCurrentRecordSaved false
        const favFailMock = createMockAuthenticatedProvider({
            SaveResult: false,
            SaveErrorMessage: 'Favorite duplicate constraint',
        });
        attachSignedInProvider(comp, favFailMock.provider);
        expect(await comp.OnToggleSaveCurrentRecord()).toBe(false);
        expect(comp.IsCurrentRecordSaved).toBe(false);
        expect(comp.ToastMessage).toContain('Favorite duplicate constraint');
    });

    it('F-7: hydrates runtime BrandKit via /auth/login-screen, clears Server A branding on Server B fallback or logo-less response, and restores build-stamped brand on sign-out', async () => {
        const comp = createComponent();
        comp.ngOnInit();

        const serverAFetch = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    DisplayName: 'Server A Brand',
                    Seeds: { primary: '#1D4ED8', accent: '#6366F1', radius: 10 },
                    Logos: {
                        lightMarkURL: 'https://cdn.server-a.example.com/light.png',
                        darkMarkURL: 'https://cdn.server-a.example.com/dark.png',
                    },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            )
        ) as unknown as typeof fetch;

        const hydratedA = await comp.HydrateRuntimeBrandKit({
            ServerUrl: 'https://api-a.example.com/graphql',
            FetchImpl: serverAFetch,
        });
        expect(hydratedA).toBe(true);
        comp.ApplyColorTheme('dark');
        expect(comp.ResolvedHeaderLogoUrl).toBe('https://cdn.server-a.example.com/dark.png');
        comp.ApplyColorTheme('light');
        expect(comp.ResolvedHeaderLogoUrl).toBe('https://cdn.server-a.example.com/light.png');
        const styleAfterA = document.getElementById('mj-extension-brand-theme')?.textContent ?? '';

        // Connect to Server B whose /auth/login-screen fails -> must clear Server A logos & restore fallback theme
        const serverBFallbackFetch = vi.fn(async () => new Response('Unavailable', { status: 503 })) as unknown as typeof fetch;
        const hydratedB = await comp.HydrateRuntimeBrandKit({
            ServerUrl: 'https://api-b.example.com/graphql',
            FetchImpl: serverBFallbackFetch,
        });
        expect(hydratedB).toBe(false);
        expect(comp.ResolvedHeaderLogoUrl).toBeNull();
        const styleAfterB = document.getElementById('mj-extension-brand-theme')?.textContent ?? '';
        expect(styleAfterB).not.toBe(styleAfterA);

        // Re-hydrate Server A, then connect to Server C returning remote theme WITHOUT logos -> clears Server A logos
        await comp.HydrateRuntimeBrandKit({
            ServerUrl: 'https://api-a.example.com/graphql',
            FetchImpl: serverAFetch,
        });
        expect(comp.ResolvedHeaderLogoUrl).toBe('https://cdn.server-a.example.com/light.png');
        const serverCNoLogoFetch = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    DisplayName: 'Server C Brand',
                    Seeds: { primary: '#047857', accent: '#10B981', radius: 6 },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            )
        ) as unknown as typeof fetch;
        const hydratedC = await comp.HydrateRuntimeBrandKit({
            ServerUrl: 'https://api-c.example.com/graphql',
            FetchImpl: serverCNoLogoFetch,
        });
        expect(hydratedC).toBe(true);
        expect(comp.ResolvedHeaderLogoUrl).toBeNull();

        // Re-hydrate Server A, then sign out -> restores build-stamped brand theme and clears runtime logos
        await comp.HydrateRuntimeBrandKit({
            ServerUrl: 'https://api-a.example.com/graphql',
            FetchImpl: serverAFetch,
        });
        expect(comp.ResolvedHeaderLogoUrl).toBe('https://cdn.server-a.example.com/light.png');
        comp.OnSignOut();
        expect(comp.ResolvedHeaderLogoUrl).toBeNull();
        comp.ngOnDestroy();
    });

    it('F-3: hydrates window.__MJ_EXTENSION_BRAND_PROFILE__ BEFORE initializing ConnectedApps so EnabledContextProviders allowlist and aliases are enforced', () => {
        const comp = createComponent();
        const baseProfile: ExtensionBrandProfile = {
            ...comp.BrandProfile,
            BrandSlug: 'inbox-only-brand',
            EnabledContextProviders: ['inbox-capture'],
        };
        (window as unknown as SidePanelWindowGlobals).__MJ_EXTENSION_BRAND_PROFILE__ = baseProfile;

        comp.ngOnInit();
        expect(comp.ActiveConnectedAppCount).toBe(1);
        expect(comp.IsConnectedAppEnabled('mj-inbox')).toBe(true);
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(false);
        expect(comp.IsConnectedAppEnabled('bizapps-sales')).toBe(false);
        expect(comp.IsConnectedAppEnabled('bizapps-events')).toBe(false);
        expect(comp.IsConnectedAppEnabled('mj-coach-marks')).toBe(false);
        expect(BrowserContextEngine.Instance.GetActiveContextProviders().map((p) => p.ProviderKey)).toEqual([
            'inbox-capture',
        ]);
        comp.ngOnDestroy();

        // Builder fixture shorthand aliases ['linkedin', 'hubspot'] resolve cleanly instead of disabling everything
        const compAlias = createComponent();
        (window as unknown as SidePanelWindowGlobals).__MJ_EXTENSION_BRAND_PROFILE__ = {
            ...compAlias.BrandProfile,
            BrandSlug: 'alias-brand',
            EnabledContextProviders: ['linkedin', 'hubspot'],
        };
        compAlias.ngOnInit();
        expect(compAlias.IsConnectedAppEnabled('bizapps-common')).toBe(true);
        expect(compAlias.IsConnectedAppEnabled('bizapps-sales')).toBe(true);
        expect(compAlias.IsConnectedAppEnabled('mj-coach-marks')).toBe(true);
        expect(compAlias.IsConnectedAppEnabled('mj-inbox')).toBe(false);
        const aliasKeys = BrowserContextEngine.Instance.GetActiveContextProviders().map((p) => p.ProviderKey);
        expect(aliasKeys).toContain('linkedin-person');
        expect(aliasKeys).not.toContain('company-website-org');
        expect(aliasKeys).toContain('bizapps-sales');
        compAlias.ngOnDestroy();
    });

    it('F-4: clears private notes, drafts, saved favorites, Only Me captures, undo handle, and undo toast on OnSignOut', async () => {
        vi.useFakeTimers();
        const comp = createComponent();
        const { provider, createdEntities } = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, provider);
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/private-user-a';
        comp.ActiveHostLabel = 'mail.google.com';
        comp.MatchedEntityId = TEST_ENTITY_ID;
        comp.PageDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: '',
            SearchQuery: 'Henri',
            DisplayName: 'Henri Dubois',
            Subtitle: 'Master Affineur',
            BadgeText: 'LinkedIn',
            MatchedInMJ: true,
            MatchedRecordID: TEST_RECORD_ID_A,
            MatchedEntityName: 'MJ_BizApps_Common: People',
            Fields: {},
            FieldEntries: [],
            Facets: [],
        };

        // User A logs a note, leaves a draft open, saves favorite, and queues an Only Me capture
        comp.InlineNoteDraft = 'Confidential user A note';
        expect(await comp.OnSubmitInlineNote({ preventDefault: vi.fn() } as unknown as Event)).toBe(true);
        comp.LogNoteOpen = true;
        comp.InlineNoteDraft = 'Unsaved private draft';
        expect(await comp.OnToggleSaveCurrentRecord()).toBe(true);
        expect(comp.IsCurrentRecordSaved).toBe(true);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.CapturedInboxItems.length).toBe(1);
        expect(comp.ToastUndoCallback).not.toBeNull();

        const preSignOutCount = createdEntities.length;
        comp.OnSignOut();

        expect(comp.RecentNotes).toEqual([]);
        expect(comp.RecentNotesExpanded).toBe(false);
        expect(comp.InlineNoteDraft).toBe('');
        expect(comp.LogNoteOpen).toBe(false);
        expect(comp.IsCurrentRecordSaved).toBe(false);
        expect(comp.CapturedInboxItems).toEqual([]);
        expect(comp.ToastUndoCallback).toBeNull();
        expect(comp.ToastUndoLabel).toBe('');

        // Even after 10s elapses, user A's cancelled pending capture NEVER writes to MJ
        await vi.advanceTimersByTimeAsync(11_000);
        expect(createdEntities.length).toBe(preSignOutCount);
        comp.ngOnDestroy();
    });

    it('F-2: stops RunViews lookups and clears AgentAppContext when Contacts is off, removes populated Deals when Sales is off, and runs custom registered providers', async () => {
        let activeTabUrl = 'https://www.linkedin.com/in/henri-dubois';
        const makeSnapshot = (url: string): BrowserPageStateSnapshot => ({
            Url: url,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: new URL(url).hostname,
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, active: true, windowId: 1, url: activeTabUrl }]),
                sendMessage: vi.fn(async () => makeSnapshot(activeTabUrl)),
            },
            runtime: {
                onMessage: { addListener: vi.fn() },
            },
        });

        const runViewsCalls: Array<Array<{ EntityName: string; ExtraFilter?: string }>> = [];
        const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
            };
            const inputs = parsed.variables?.input ?? [];
            runViewsCalls.push(inputs);
            return new Response(
                JSON.stringify({
                    data: {
                        RunViews: inputs.map((inp) => {
                            if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            Data: JSON.stringify({
                                                ID: TEST_RECORD_ID_A,
                                                Name: 'Henri Dubois',
                                            }),
                                        },
                                    ],
                                };
                            }
                            if (inp.EntityName === 'Deals') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            Data: JSON.stringify({
                                                ID: 'deal-1',
                                                Name: 'Summit Pavilion Deal',
                                                Stage: 'Proposal',
                                                Amount: '$28,000',
                                            }),
                                        },
                                    ],
                                };
                            }
                            if (inp.EntityName === 'CustomPartnerEntity') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            Data: JSON.stringify({
                                                ID: 'partner-99',
                                                Name: 'Partner Portal Match',
                                            }),
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }),
                    },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            );
        });
        vi.stubGlobal('fetch', fetchMock);

        class CustomPartnerProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'custom-partner-plugin';
            public readonly OpenAppSlug = 'partner-hub';
            public readonly FriendlyName = 'Partner Hub';
            public readonly FriendlyDescription = 'Match partner portal records';
            public readonly DisplayName = 'Partner Hub Provider';
            public readonly Priority = 12;

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'Partner Portal Rule',
                        UrlPattern: '*://partners.example.org/*',
                        Signals: [{ Source: 'FullUrl', Normalize: 'StripTrailingSlash' }],
                        TargetEntityName: 'CustomPartnerEntity',
                        LookupFilterTemplate: "PortalURL = '{{FullUrl}}'",
                    },
                ];
            }

            public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                return [];
            }

            public override GetQuickActions(): ExtensionQuickAction[] {
                return [];
            }
        }
        ExtensionContextProviderRegistry.Instance.RegisterProvider(new CustomPartnerProvider());

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(comp, 'installedAppNames', ['BizApps']);

        // Custom registered provider appears automatically in ConnectedApps!
        expect(comp.ConnectedApps.some((a) => a.Key === 'custom-partner-plugin' && a.FriendlyName === 'Partner Hub')).toBe(true);

        // 1. Scan LinkedIn with Contacts & Sales ON -> resolves Henri + Deals facet
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.DisplayName).toBe('Henri Dubois');
        expect(comp.VisibleDossierFacets.map((f) => f.Header)).toContain('Deals');

        // 2. Turn OFF Sales & Deals -> populated Deals disappear immediately from VisibleDossierFacets & AgentAppContext!
        comp.OnToggleConnectedApp('bizapps-sales');
        expect(comp.VisibleDossierFacets.map((f) => f.Header)).not.toContain('Deals');
        const matchedCtxAfterSalesOff = comp.AgentAppContext.AdditionalContext?.[
            `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`
        ] as { RelatedFacets?: Array<{ Header: string }> } | undefined;
        expect((matchedCtxAfterSalesOff?.RelatedFacets ?? []).map((f) => f.Header)).not.toContain('Deals');

        // 3. Turn OFF Contacts & Organizations -> ScanActiveTab sends ZERO RunViews lookups & AgentAppContext has no matched record!
        comp.OnToggleConnectedApp('bizapps-common');
        expect(comp.PageDossier).toBeNull();
        runViewsCalls.length = 0;
        await comp.ScanActiveTab();
        expect(runViewsCalls.length).toBe(0);
        expect(comp.PageDossier).toBeNull();
        expect(comp.AgentAppContext.View.Selection).toBeNull();

        // 4. Custom registered provider still runs on its matching URL even while Contacts is OFF!
        activeTabUrl = 'https://partners.example.org/accounts/acme';
        await comp.ScanActiveTab();
        expect(runViewsCalls.length).toBeGreaterThan(0);
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedEntityName).toBe('CustomPartnerEntity');
        expect(comp.PageDossier?.DisplayName).toBe('Partner Portal Match');
        comp.ngOnDestroy();
    });

    it('F-5: merges CoachMarkPlaybookProvider fallback guides into canonical AvailablePlaybooks/SelectedPlaybook so step execution works and selection survives rescan', async () => {
        const currentUrl = 'https://portal.example.com/setup';
        const makeSnap = (): BrowserPageStateSnapshot => ({
            Url: currentUrl,
            Title: 'Portal Setup',
            Hostname: 'portal.example.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Portal Setup',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        const tabsUpdate = vi.fn(async () => ({ id: 7, url: currentUrl }));
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 7, active: true, windowId: 1, url: currentUrl }]),
                get: vi.fn(async () => ({ id: 7, active: true, windowId: 1, url: currentUrl })),
                update: tabsUpdate,
                sendMessage: vi.fn(async (_tabId: number, msg: { Type: string }) => {
                    if (msg.Type === 'MJ_CS_GET_PAGE_STATE') {
                        return makeSnap();
                    }
                    return { Success: true, Data: { HighlightId: 'h-1' } };
                }),
            },
            runtime: {
                onMessage: { addListener: vi.fn() },
            },
        });

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        await comp.ScanActiveTab();

        // Fallback reference guides populate AvailablePlaybooks & SelectedPlaybook canonically
        expect(comp.AvailablePlaybooks.length).toBeGreaterThan(1);
        expect(comp.SelectedPlaybook).not.toBeNull();
        expect(comp.EffectiveSelectedPlaybook?.Id).toBe(comp.SelectedPlaybook?.Id);

        // Clicking step 0 on the fallback guide executes instead of returning immediately as a no-op!
        const firstPb = comp.SelectedPlaybook!;
        const step0 = firstPb.Steps[0];
        expect(comp.ActivePlaybookStepIndex).toBe(0);
        await comp.OnExecutePlaybookStep({
            PlaybookID: firstPb.Id,
            StepID: step0.StepId,
            StepIndex: 0,
            ConfirmedByUser: true,
        });
        expect(comp.ActivePlaybookStepIndex).toBe(1);

        // Picking the second fallback guide survives a subsequent ScanActiveTab() rescan
        const secondPb = comp.AvailablePlaybooks[1];
        comp.SelectPlaybook(secondPb);
        expect(comp.SelectedPlaybook?.Id).toBe(secondPb.Id);
        await comp.ScanActiveTab();
        expect(comp.SelectedPlaybook?.Id).toBe(secondPb.Id);

        // Disabling Interactive Guides clears AvailablePlaybooks & SelectedPlaybook immediately
        comp.OnToggleConnectedApp('mj-coach-marks');
        expect(comp.AvailablePlaybooks).toEqual([]);
        expect(comp.SelectedPlaybook).toBeNull();
        comp.ngOnDestroy();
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
