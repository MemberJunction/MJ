import '@angular/compiler';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { RealtimeSessionService } from '@memberjunction/ng-conversations';
import {
    BaseBrowserPageExtractor,
    BaseExtensionContextProvider,
    BrowserContextEngine,
    ExtensionContextProviderRegistry,
    InboxCaptureProvider,
    type BrowserContextRuleSpec,
    type BrowserEntityFacetSpec,
    type BrowserPageStateSnapshot,
    type ExtensionBrandProfile,
    type ExtensionQuickAction,
    type ExtractedPageSignals,
    type InboxCaptureDraft,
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
const DEFAULT_TEST_WORKSPACE_SCOPE_KEY = `${TEST_USER.ID}@http://localhost:4000/graphql`;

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

        const serverAFetch = vi.fn(async (input: string | URL | Request) => {
            const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (urlStr.includes('appSlug=')) {
                return new Response(
                    JSON.stringify({
                        DisplayName: 'Server A Brand',
                        Seeds: { primary: '#1D4ED8', accent: '#6366F1', radius: 10 },
                        Logos: {
                            lightMarkURL: 'https://cdn.server-a.example.com/light.png',
                            darkMarkURL: 'https://cdn.server-a.example.com/dark.png',
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    DisplayName: 'Server A Default',
                    Seeds: { primary: '#264FAF', accent: '#0076B6', radius: 8 },
                    Logos: {},
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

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
        const serverCNoLogoFetch = vi.fn(async (input: string | URL | Request) => {
            const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (urlStr.includes('appSlug=')) {
                return new Response(
                    JSON.stringify({
                        DisplayName: 'Server C Brand',
                        Seeds: { primary: '#047857', accent: '#10B981', radius: 6 },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    DisplayName: 'Server C Default',
                    Seeds: { primary: '#264FAF', accent: '#0076B6', radius: 8 },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            );
        }) as unknown as typeof fetch;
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

        // Cycle 2 F-4: clicking disallowed toggles or "Turn On" CTA MUST be rejected and NEVER enable excluded providers!
        comp.OnToggleConnectedApp('bizapps-common');
        comp.OnEnableConnectedApp('bizapps-common');
        comp.OnToggleConnectedApp('bizapps-sales');
        comp.OnEnableConnectedApp('bizapps-events');
        comp.OnToggleConnectedApp('mj-coach-marks');
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(false);
        expect(comp.IsConnectedAppAllowedByPolicy('bizapps-common')).toBe(false);
        expect(comp.IsConnectedAppEnabled('bizapps-sales')).toBe(false);
        expect(comp.IsConnectedAppEnabled('bizapps-events')).toBe(false);
        expect(comp.IsConnectedAppEnabled('mj-coach-marks')).toBe(false);
        expect(comp.ActiveConnectedAppCount).toBe(1);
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
                            if (inp.EntityName === 'MJ_BizApps_Sales: Deals') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            Data: JSON.stringify({
                                                ID: 'deal-1',
                                                Name: 'Summit Pavilion Deal',
                                                PipelineStage: 'Proposal',
                                                Amount: '$28,000',
                                                ExpectedCloseDate: '2027-02-15',
                                                DealStatusType: 'Open',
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

    it('Cycle 2 F-1 & F-6: shows Lookup Error (not Not in platform) on Stage 1 query failure, and shows friendly entity labels in Level 1 while keeping raw entity names for Level 3', async () => {
        let shouldFailQuery = true;
        const tabUrl = 'https://www.linkedin.com/in/henri-dubois';
        const makeSnap = (): BrowserPageStateSnapshot => ({
            Url: tabUrl,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: 'www.linkedin.com',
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
                query: vi.fn(async () => [{ id: 1, active: true, windowId: 1, url: tabUrl }]),
                sendMessage: vi.fn(async () => makeSnap()),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (shouldFailQuery) {
                                    return {
                                        Success: false,
                                        TotalRowCount: 0,
                                        Results: [],
                                        ErrorMessage: `Simulated SQL failure on ${inp.EntityName}`,
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: TEST_RECORD_ID_A,
                                                    DisplayName: 'Henri Dubois',
                                                    Title: 'Master Affineur',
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(comp, 'installedAppNames', ['BizApps']);

        // 1. Stage 1 query failure -> LookupError populated, NOT treated as unmatched
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.LookupError).toContain('Simulated SQL failure');
        expect(comp.HeroSyncStatusLabel).toBe('Could not check workspace records');
        expect(comp.HeroPrimaryMetric.Value).toBe('Check failed');

        // 2. Stage 1 succeeds -> Hero uses friendly label 'Person' (ZERO 'MJ_BizApps_Common:' leak in Level 1!)
        shouldFailQuery = false;
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.PageDossier?.MatchedEntityName).toBe('MJ_BizApps_Common: People');
        expect(comp.HeroMatchedEntityLabel).toBe('Person');
        expect(comp.HeroPrimaryMetric.Sub).toBe('Person');
        expect(comp.HeroMatchedEntityLabel).not.toContain('MJ_BizApps_Common');
        expect(comp.HeroPrimaryMetric.Sub).not.toContain('MJ_BizApps_Common');
        expect(comp.GetFriendlyEntityLabel('MJ_BizApps_Common: Organizations')).toBe('Organization');
        comp.ngOnDestroy();
    });

    it('Cycle 2 F-2: honors installed Open App ContextRules from MJ: Applications targeting a custom entity with default providers enabled', async () => {
        const tabUrl = 'https://fromageriesaintclair.fr/about';
        const makeSnap = (): BrowserPageStateSnapshot => ({
            Url: tabUrl,
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Fromagerie Saint-Clair',
            OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 9, active: true, windowId: 1, url: tabUrl }]),
                sendMessage: vi.fn(async () => makeSnap()),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const queriedEntities: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                queriedEntities.push(inp.EntityName);
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-custom-crm',
                                                    Name: 'Custom CRM',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            ContextRules: [
                                                                {
                                                                    Key: 'common.organization.by-domain',
                                                                    SourceApp: 'custom-crm',
                                                                    Name: 'Custom CRM Account by Domain',
                                                                    Priority: 15,
                                                                    IsActive: true,
                                                                    UrlMatch: {
                                                                        IncludePatterns: ['*://*/*'],
                                                                        ExcludePatterns: ['*://*.linkedin.com/in/*'],
                                                                    },
                                                                    Extractor: {
                                                                        DriverClass: 'StandardPageExtractor',
                                                                    },
                                                                    EntityResolution: {
                                                                        EntityName: 'CustomCRM: Accounts',
                                                                        FilterTemplate: "AccountDomain = '{{HostnameRoot}}'",
                                                                        MaxRows: 5,
                                                                    },
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'CustomCRM: Accounts') {
                                    expect(inp.ExtraFilter).toContain('fromageriesaintclair.fr');
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'acct-custom-42',
                                                    Name: 'Fromagerie Saint-Clair SAS',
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';

        // Default providers are ALL enabled; installed ContextRule redirects lookup to CustomCRM: Accounts!
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(true);
        await comp.ScanActiveTab();

        expect(queriedEntities).toContain('MJ: Applications');
        expect(queriedEntities).toContain('CustomCRM: Accounts');
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedEntityName).toBe('CustomCRM: Accounts');
        expect(comp.PageDossier?.MatchedRecordID).toBe('acct-custom-42');
        expect(comp.PageDossier?.DisplayName).toBe('Fromagerie Saint-Clair SAS');
        expect(comp.HeroMatchedEntityLabel).toBe('Account');
        comp.ngOnDestroy();
    });

    it('Cycle 2 F-3: renders custom provider GetQuickActions(), executes them with working host callbacks, and handles rejected Execute promises cleanly', async () => {
        const openedTabs: string[] = [];
        const tabUrl = 'https://partners.example.org/accounts/saint-clair';
        const snap: BrowserPageStateSnapshot = {
            Url: tabUrl,
            Title: 'Saint-Clair Partner Account',
            Hostname: 'partners.example.org',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Saint-Clair Partner Account',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 12, active: true, windowId: 1, url: tabUrl }]),
                sendMessage: vi.fn(async () => snap),
                create: vi.fn(async (opts: { url: string }) => {
                    openedTabs.push(opts.url);
                    return { id: 99, url: opts.url };
                }),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const executeSpy = vi.fn(async (ctx) => {
            await ctx.OpenPortalUrl('/resource/record/PartnerAccounts/partner-77');
            await ctx.OpenInboxCapture({ Mode: 'shared' });
        });
        const launchSpy = vi.fn(async (ctx) => {
            await ctx.LaunchPlaybook('hubspot-oauth-setup', 1);
        });
        const rejectSpy = vi.fn(async () => {
            throw new Error('Partner API unreachable');
        });

        class CustomActionProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'custom-partner-actions';
            public readonly OpenAppSlug = 'partner-ops';
            public readonly FriendlyName = 'Partner Ops';
            public readonly FriendlyDescription = 'Quick partner actions';
            public readonly DisplayName = 'Partner Ops Provider';
            public readonly Priority = 14;

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'Partner Account Rule',
                        UrlPattern: '*://partners.example.org/*',
                        Signals: [{ Source: 'FullUrl', Normalize: 'StripTrailingSlash' }],
                        TargetEntityName: 'PartnerAccounts',
                        LookupFilterTemplate: "Url = '{{FullUrl}}'",
                    },
                ];
            }

            public override GetQuickActions(): ExtensionQuickAction[] {
                return [
                    {
                        ActionKey: 'partner-sync-ticket',
                        Label: 'Open Partner Ticket',
                        Icon: 'fa-solid fa-ticket',
                        Tone: 'Primary',
                        Execute: executeSpy,
                    },
                    {
                        ActionKey: 'partner-launch-guide',
                        Label: 'Partner Walkthrough',
                        Icon: 'fa-solid fa-compass',
                        Tone: 'Secondary',
                        Execute: launchSpy,
                    },
                    {
                        ActionKey: 'partner-failing-action',
                        Label: 'Failing Sync',
                        Icon: 'fa-solid fa-bolt',
                        Tone: 'Destructive',
                        Execute: rejectSpy,
                    },
                ];
            }
        }

        ExtensionContextProviderRegistry.Instance.RegisterProvider(new CustomActionProvider());

        const comp = createComponent();
        comp.ExplorerOrigin = 'https://portal.example.org';
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        await comp.ScanActiveTab();

        const visibleKeys = comp.VisibleProviderQuickActions.map((a) => a.ActionKey);
        expect(visibleKeys).toContain('partner-sync-ticket');
        expect(visibleKeys).toContain('partner-launch-guide');
        expect(visibleKeys).toContain('partner-failing-action');

        // 1. Execute primary custom action -> invokes OpenPortalUrl & OpenInboxCapture with working context
        const primaryAction = comp.VisibleProviderQuickActions.find(
            (a) => a.ActionKey === 'partner-sync-ticket'
        )!;
        expect(await comp.OnExecuteProviderQuickAction(primaryAction)).toBe(true);
        expect(executeSpy).toHaveBeenCalledTimes(1);
        expect(openedTabs).toContain('https://portal.example.org/resource/record/PartnerAccounts/partner-77');
        expect(comp.ActiveTab).toBe('inbox');
        expect(comp.InboxCaptureMode).toBe('shared');

        // 2. Execute LaunchPlaybook callback -> switches to Guide tab at requested step index
        const guideAction = comp.VisibleProviderQuickActions.find(
            (a) => a.ActionKey === 'partner-launch-guide'
        )!;
        expect(await comp.OnExecuteProviderQuickAction(guideAction)).toBe(true);
        expect(launchSpy).toHaveBeenCalledTimes(1);
        expect(comp.ActiveTab).toBe('guide');
        expect(comp.SelectedPlaybook?.Id).toBe('hubspot-oauth-setup');
        expect(comp.ActivePlaybookStepIndex).toBe(1);

        // 3. Rejected Execute promise is caught cleanly and surfaces toast error (no unhandled rejection)
        const failingAction = comp.VisibleProviderQuickActions.find(
            (a) => a.ActionKey === 'partner-failing-action'
        )!;
        expect(await comp.OnExecuteProviderQuickAction(failingAction)).toBe(false);
        expect(rejectSpy).toHaveBeenCalledTimes(1);
        expect(comp.ToastMessage).toContain('Partner API unreachable');
        expect(comp.ExecutingProviderActionKey).toBeNull();
        comp.ngOnDestroy();
    });

    it('Cycle 2 F-5: persists pending Inbox capture durably before starting 10s timer so abrupt panel close commits on next boot, while Undo and other users never commit it', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = sessionStore[k];
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        Object.assign(sessionStore, items);
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        // 1. Panel 1 queues a capture and is abandoned abruptly (NO ngOnDestroy, timer never fires!)
        const panel1 = createComponent();
        const mock1 = createMockAuthenticatedProvider();
        attachSignedInProvider(panel1, mock1.provider);
        panel1.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/survives-close';
        panel1.ActiveHostLabel = 'mail.google.com';
        expect(panel1.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(mock1.createdEntities.length).toBe(0);
        expect(Array.isArray(sessionStore['mj_ext_pending_inbox_captures'])).toBe(true);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(1);

        // Cancel timers from panel1 to simulate the browser document closing mid-10s window
        vi.clearAllTimers();

        // 2. Different user (User B) opens Panel 2 -> MUST NOT commit User A's pending draft!
        const userB = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'Bob Other',
            Email: 'bob@example.com',
            UserRoles: [],
        } as unknown as UserInfo;
        const panelUserB = createComponent();
        const mockB = createMockAuthenticatedProvider();
        attachSignedInProvider(panelUserB, mockB.provider);
        panelUserB.CurrentUser = userB;
        await (panelUserB as unknown as {
            hydrateUserExtensionWorkspaceData: (
                p: GraphQLDataProvider,
                u: UserInfo,
                seq: number
            ) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockB.provider, userB, 0);
        expect(mockB.createdEntities.length).toBe(0);

        // 3. Same user (User A) reopens Panel 2 -> inside 10s undo window it waits (F-3),
        //    then once the 10s undo window elapses it commits automatically!
        const panel2 = createComponent();
        const mock2 = createMockAuthenticatedProvider();
        attachSignedInProvider(panel2, mock2.provider);
        await (panel2 as unknown as {
            hydrateUserExtensionWorkspaceData: (
                p: GraphQLDataProvider,
                u: UserInfo,
                seq: number
            ) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mock2.provider, TEST_USER, 0);

        expect(mock2.createdEntities.length).toBe(0);
        await vi.advanceTimersByTimeAsync(10_000);

        expect(mock2.createdEntities.length).toBe(1);
        expect(mock2.createdEntities[0].EntityName).toBe('MJ: User Notifications');
        expect(mock2.createdEntities[0].Entity.Save).toHaveBeenCalledTimes(1);
        expect(panel2.CapturedInboxItems.length).toBe(1);
        expect(panel2.CapturedInboxItems[0].Status).toBe('saved');
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);

        // 4. Undo removes the durable draft so reopening commits nothing
        panel2.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/undo-durable-draft';
        panel2.ActiveHostLabel = 'mail.google.com';
        expect(panel2.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(1);
        panel2.OnToastUndo();
        await vi.advanceTimersByTimeAsync(0);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
        panel2.ngOnDestroy();
    });

    it('Cycle 2 F-8: persists Connected Apps toggles across component recreation (chrome.storage.local pre-auth and MJ: User Settings signed-in) and intersects with brand allowlist', async () => {
        const localStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                local: {
                    get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in localStore) {
                                out[k] = localStore[k];
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        Object.assign(localStore, items);
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete localStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        // 1. User turns OFF Contacts & Organizations and Sales & Deals in Instance 1
        const comp1 = createComponent();
        comp1.ngOnInit();
        await vi.waitFor(() => expect(comp1.IsBootstrapped).toBe(true));
        comp1.OnToggleConnectedApp('bizapps-common');
        comp1.OnToggleConnectedApp('bizapps-sales');
        expect(comp1.IsConnectedAppEnabled('bizapps-common')).toBe(false);
        expect(comp1.IsConnectedAppEnabled('bizapps-sales')).toBe(false);
        comp1.ngOnDestroy();

        // 2. Recreate component (Instance 2) -> restores disabled toggles BEFORE first scan!
        const comp2 = createComponent();
        comp2.ngOnInit();
        await vi.waitFor(() => expect(comp2.IsBootstrapped).toBe(true));
        expect(comp2.IsConnectedAppEnabled('bizapps-common')).toBe(false);
        expect(comp2.IsConnectedAppEnabled('bizapps-sales')).toBe(false);
        expect(comp2.IsConnectedAppEnabled('mj-inbox')).toBe(true);
        const restoredKeys = BrowserContextEngine.Instance.GetActiveContextProviders().map(
            (p) => p.ProviderKey
        );
        expect(restoredKeys).not.toContain('linkedin-person');
        expect(restoredKeys).not.toContain('company-website-org');
        expect(restoredKeys).not.toContain('bizapps-sales');
        comp2.ngOnDestroy();

        // 3. Brand allowlist (F-4) intersects persisted prefs: even if storage has mj-inbox=true,
        //    an allowlist excluding mj-inbox forces it OFF!
        localStore['mj_ext_connected_apps_prefs'] = {
            'bizapps-common': true,
            'mj-inbox': true,
            'bizapps-sales': true,
        };
        const compAllowlist = createComponent();
        (window as unknown as SidePanelWindowGlobals).__MJ_EXTENSION_BRAND_PROFILE__ = {
            ...compAllowlist.BrandProfile,
            BrandSlug: 'restricted-brand',
            EnabledContextProviders: ['linkedin-person'],
        };
        compAllowlist.ngOnInit();
        await vi.waitFor(() => expect(compAllowlist.IsBootstrapped).toBe(true));
        expect(compAllowlist.IsConnectedAppEnabled('bizapps-common')).toBe(true);
        expect(compAllowlist.IsConnectedAppEnabled('mj-inbox')).toBe(false);
        expect(compAllowlist.IsConnectedAppEnabled('bizapps-sales')).toBe(false);
        compAllowlist.ngOnDestroy();

        // 4. Signed-in toggle persists to MJ: User Settings via BaseEntity.Save()
        delete (window as unknown as SidePanelWindowGlobals).__MJ_EXTENSION_BRAND_PROFILE__;
        delete localStore['mj_ext_connected_apps_prefs'];
        const compSignedIn = createComponent();
        const mockSignedIn = createMockAuthenticatedProvider();
        compSignedIn.ngOnInit();
        await vi.waitFor(() => expect(compSignedIn.IsBootstrapped).toBe(true));
        attachSignedInProvider(compSignedIn, mockSignedIn.provider);
        compSignedIn.OnToggleConnectedApp('bizapps-events');
        await vi.waitFor(() =>
            expect(
                mockSignedIn.createdEntities.some(
                    (e) =>
                        e.EntityName === 'MJ: User Settings' &&
                        e.Entity.Setting === 'mj.browserExtension.connectedApps.v1'
                )
            ).toBe(true)
        );
        compSignedIn.ngOnDestroy();
    });

    it('Cycle 3 F-1 (Host): labels name-only LinkedIn matches as Possible name match, labels exact handle matches as Matched on LinkedIn, and avoids auto-binding ambiguous same-name rows', async () => {
        const tabUrl = 'https://www.linkedin.com/in/john';
        const makeSnap = (): BrowserPageStateSnapshot => ({
            Url: tabUrl,
            Title: 'John Smith - VP Engineering | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'John Smith',
            OpenGraph: { 'og:title': 'John Smith - VP Engineering | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'John Smith' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, active: true, windowId: 1, url: tabUrl }]),
                sendMessage: vi.fn(async () => makeSnap()),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        let scenario: 'name-only' | 'handle-match' | 'ambiguous' = 'name-only';
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (scenario === 'name-only' && inp.EntityName === 'MJ_BizApps_Common: People') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [{ Data: JSON.stringify({ ID: TEST_RECORD_ID_A, DisplayName: 'John Smith' }) }],
                                    };
                                }
                                if (scenario === 'handle-match') {
                                    if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [{ Data: JSON.stringify({ ID: TEST_RECORD_ID_A, DisplayName: 'John Smith' }) }],
                                        };
                                    }
                                    if (inp.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        ID: 'cm-right',
                                                        PersonID: TEST_RECORD_ID_B,
                                                        Person: 'John Smith',
                                                        ContactType: 'LinkedIn',
                                                        Value: 'https://www.linkedin.com/in/john',
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                }
                                if (scenario === 'ambiguous' && inp.EntityName === 'MJ_BizApps_Common: People') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 2,
                                        Results: [
                                            { Data: JSON.stringify({ ID: TEST_RECORD_ID_A, DisplayName: 'John Smith' }) },
                                            { Data: JSON.stringify({ ID: TEST_RECORD_ID_B, DisplayName: 'John Smith' }) },
                                        ],
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(comp, 'installedAppNames', ['BizApps']);

        // 1. Name-only match MUST NOT claim "Matched on LinkedIn · Synced"
        scenario = 'name-only';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchConfidence).toBe('name-only');
        expect(comp.HeroSyncStatusLabel).toBe('Possible name match · Verify');
        expect(comp.HeroSyncStatusLabel).not.toBe('Matched on LinkedIn · Synced');

        // 2. Handle match beats same-name People row and labels "Matched on LinkedIn · Synced"
        scenario = 'handle-match';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe(TEST_RECORD_ID_B);
        expect(comp.PageDossier?.MatchConfidence).toBe('identity');
        expect(comp.HeroSyncStatusLabel).toBe('Matched on LinkedIn · Synced');

        // 3. Ambiguous same-name rows with no handle match MUST NOT auto-bind
        scenario = 'ambiguous';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.MatchedRecordID).toBeNull();
        expect(comp.PageDossier?.AmbiguousMatchCount).toBe(2);
        expect(comp.HeroSyncStatusLabel).toContain('Multiple matching records');
        comp.ngOnDestroy();
    });

    it('Cycle 3 F-2: clears previous user private notes, inbox captures, drafts, favorites, and undo handle on A-to-B handoff and server switch without sign-out', async () => {
        vi.useFakeTimers();
        const makeJwt = (payload: Record<string, unknown>): string =>
            `eyJhbGciOiJub25lIn0.${btoa(JSON.stringify(payload)).replace(/=+$/, '')}.sig`;

        const userA = TEST_USER;
        const userB = {
            ID: '88888888-8888-4888-8888-888888888888',
            Name: 'Bob Switch',
            Email: 'bob@example.com',
            UserRoles: [],
        } as unknown as UserInfo;

        const comp = createComponent();
        const mockA = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mockA.provider);
        comp.ConnectedServerUrl = 'https://server-a.example.com/graphql';
        comp.SignedInUserEmail = 'alice@example.com';

        // Populate User A's private workspace state: notes, draft, favorites, inbox capture + active undo handle
        comp.RecentNotes = [
            {
                Id: 'note-a-secret',
                CreatedAtLabel: 'Just now',
                Text: 'CONFIDENTIAL ALICE DEAL NOTE',
                EntityLabel: 'Henri Dubois',
            },
        ];
        comp.InlineNoteDraft = 'Unsent secret draft from Alice';
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/alice-private-thread';
        comp.ActiveHostLabel = 'mail.google.com';
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.CapturedInboxItems.length).toBe(1);
        (comp as unknown as { savedFavoriteIdsByRecordKey: Map<string, string> }).savedFavoriteIdsByRecordKey.set(
            'ent:rec-a',
            'fav-a-1'
        );

        // Stub connectMjGraphQLProvider so applyAuthenticatedSession switches directly to User B with 0 rows
        const mockB = createMockAuthenticatedProvider();
        vi.spyOn(
            comp as unknown as {
                connectMjGraphQLProvider: (token: string, url: string, seq?: number) => Promise<void>;
            },
            'connectMjGraphQLProvider'
        ).mockImplementation(async (_token: string, url: string, seq?: number) => {
            comp.ConnectedServerUrl = url;
            comp.GraphQLProvider = mockB.provider;
            comp.Provider = mockB.provider;
            comp.CurrentUser = userB;
            comp.IsProviderReady = true;
            await (comp as unknown as {
                hydrateUserExtensionWorkspaceData: (
                    p: GraphQLDataProvider,
                    u: UserInfo,
                    expectedSeq: number
                ) => Promise<void>;
            }).hydrateUserExtensionWorkspaceData(mockB.provider, userB, seq ?? 0);
        });
        vi.spyOn(
            comp as unknown as { loadInstalledOpenAppMetadata: () => Promise<void> },
            'loadInstalledOpenAppMetadata'
        ).mockResolvedValue();
        vi.spyOn(comp, 'ScanActiveTab').mockResolvedValue();

        // 1. A-to-B handoff WITHOUT signing out (User B has 0 saved notes and 0 captures)
        await (comp as unknown as {
            applyAuthenticatedSession: (session: {
                Provider: string;
                IdToken: string;
                UserName?: string;
                Email?: string;
                GraphQLUrl?: string;
            }) => Promise<void>;
        }).applyAuthenticatedSession({
            Provider: 'Portal Handoff',
            IdToken: makeJwt({ sub: 'user-b', email: 'bob@example.com', name: 'Bob Switch' }),
            UserName: 'Bob Switch',
            Email: 'bob@example.com',
            GraphQLUrl: 'https://server-a.example.com/graphql',
        });

        expect(comp.RecentNotes).toEqual([]);
        expect(comp.CapturedInboxItems).toEqual([]);
        expect(comp.InlineNoteDraft).toBe('');
        expect(
            (comp as unknown as { savedFavoriteIdsByRecordKey: Map<string, string> }).savedFavoriteIdsByRecordKey.size
        ).toBe(0);

        // Advancing 10s MUST NOT commit Alice's old undo handle into Bob's session!
        await vi.advanceTimersByTimeAsync(11_000);
        expect(mockA.createdEntities.length).toBe(0);
        expect(mockB.createdEntities.length).toBe(0);

        // 2. Server switch for the SAME email (server-a -> server-b) where server-b has 0 data
        comp.RecentNotes = [
            {
                Id: 'note-server-a',
                CreatedAtLabel: 'Just now',
                Text: 'Tenant A confidential note',
                EntityLabel: 'Acme',
            },
        ];
        comp.CapturedInboxItems = [
            {
                CaptureID: 'cap-server-a',
                Channel: 'Web',
                TimeLabel: 'Saved',
                Subject: 'Tenant A confidential capture',
                SenderOrSite: 'acme.com',
                EntityLabel: 'Acme',
                VisibilityLabel: 'Only Me',
                VisibilityMode: 'private',
                Status: 'saved',
                PersistedRecordID: 'notif-a',
            },
        ];
        comp.InlineNoteDraft = 'Tenant A draft';

        await (comp as unknown as {
            applyAuthenticatedSession: (session: {
                Provider: string;
                IdToken: string;
                UserName?: string;
                Email?: string;
                GraphQLUrl?: string;
            }) => Promise<void>;
        }).applyAuthenticatedSession({
            Provider: 'Bearer Token',
            IdToken: makeJwt({ sub: 'user-b', email: 'bob@example.com', name: 'Bob Switch' }),
            UserName: 'Bob Switch',
            Email: 'bob@example.com',
            GraphQLUrl: 'https://server-b.example.com/graphql',
        });

        expect(comp.RecentNotes).toEqual([]);
        expect(comp.CapturedInboxItems).toEqual([]);
        expect(comp.InlineNoteDraft).toBe('');
        expect(userA.ID).not.toBe(userB.ID);
        comp.ngOnDestroy();
    });

    it('Cycle 3 F-3: skips live undo captures during same-panel re-hydration and prevents duplicates or false undo across two panels sharing chrome.storage.session', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = sessionStore[k];
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        Object.assign(sessionStore, items);
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        // 1. Same-panel re-hydration inside the 10-second undo window MUST NOT commit early; Undo leaves 0 saves
        const panelSame = createComponent();
        const mockSame = createMockAuthenticatedProvider();
        attachSignedInProvider(panelSame, mockSame.provider);
        panelSame.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/rehydrate-undo';
        panelSame.ActiveHostLabel = 'mail.google.com';
        expect(panelSame.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(2_000);

        await (panelSame as unknown as {
            hydrateUserExtensionWorkspaceData: (p: GraphQLDataProvider, u: UserInfo, seq: number) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockSame.provider, TEST_USER, 0);

        expect(mockSame.createdEntities.length).toBe(0);
        expect(panelSame.CapturedInboxItems.length).toBe(1);
        panelSame.OnToastUndo();
        expect(panelSame.ToastMessage).toBe('Capture undone.');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockSame.createdEntities.length).toBe(0);
        panelSame.ngOnDestroy();

        // 2. Two panels sharing one session store: Panel 1 captures, Panel 2 opens at T=2s ->
        //    ZERO early saves, and when 10s elapses, atomic claim ensures EXACTLY ONE save total!
        const mockA = createMockAuthenticatedProvider();
        const mockB = createMockAuthenticatedProvider();
        const countSavedNotifications = (): number =>
            [...mockA.createdEntities, ...mockB.createdEntities].filter(
                (e) => e.EntityName === 'MJ: User Notifications'
            ).length;

        const panelA = createComponent();
        attachSignedInProvider(panelA, mockA.provider);
        panelA.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/two-panels-commit';
        panelA.ActiveHostLabel = 'mail.google.com';
        expect(panelA.OnCaptureCurrentPageToInbox()).toBe(true);

        await vi.advanceTimersByTimeAsync(2_000);
        const panelB = createComponent();
        attachSignedInProvider(panelB, mockB.provider);
        await (panelB as unknown as {
            hydrateUserExtensionWorkspaceData: (p: GraphQLDataProvider, u: UserInfo, seq: number) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockB.provider, TEST_USER, 0);

        // Panel B must NOT commit early while inside the 10-second undo window!
        expect(countSavedNotifications()).toBe(0);

        // Advance past the 10-second window so both Panel A's timer and Panel B's recovery timer fire
        await vi.advanceTimersByTimeAsync(8_500);
        expect(countSavedNotifications()).toBe(1);

        // 3. Two panels sharing one session store when Panel 1 clicks Undo at T=4s ->
        //    Panel B's recovery timer re-reads storage at T=10s and commits ZERO rows!
        mockA.createdEntities.length = 0;
        mockB.createdEntities.length = 0;
        panelA.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/two-panels-undo';
        expect(panelA.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(2_000);
        await (panelB as unknown as {
            hydrateUserExtensionWorkspaceData: (p: GraphQLDataProvider, u: UserInfo, seq: number) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockB.provider, TEST_USER, 0);
        expect(countSavedNotifications()).toBe(0);

        await vi.advanceTimersByTimeAsync(2_000);
        panelA.OnToastUndo();
        expect(panelA.ToastMessage).toBe('Capture undone.');

        await vi.advanceTimersByTimeAsync(7_000);
        expect(countSavedNotifications()).toBe(0);

        panelA.ngOnDestroy();
        panelB.ngOnDestroy();
    });

    it('Cycle 4 F-1: serializes all pending inbox storage RMW under lock with async chrome.storage.session callbacks so back-to-back captures A then B produce exactly two saves, and never silently drops un-tombstoned missing entries', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                        setTimeout(() => {
                            const out: Record<string, unknown> = {};
                            for (const k of keys) {
                                if (k in sessionStore) {
                                    out[k] = structuredClone(sessionStore[k]);
                                }
                            }
                            cb(out);
                        }, 15);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        setTimeout(() => {
                            for (const [k, v] of Object.entries(items)) {
                                sessionStore[k] = structuredClone(v);
                            }
                            cb?.();
                        }, 20);
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        setTimeout(() => {
                            const arr = Array.isArray(keys) ? keys : [keys];
                            for (const k of arr) {
                                delete sessionStore[k];
                            }
                            cb?.();
                        }, 10);
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const makePageSnap = (url: string, title: string): BrowserPageStateSnapshot => ({
            Url: url,
            Title: title,
            Hostname: 'mail.google.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: title,
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        // 1. Queue Page A then immediately queue Page B back-to-back with async storage callbacks
        const comp = createComponent();
        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);

        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/rapid-page-a';
        comp.ActiveHostLabel = 'mail.google.com';
        comp.PageSnapshot = makePageSnap(comp.ActiveTabUrl, 'Rapid Capture Page A');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);

        // Immediately capture Page B (synchronously triggers FlushNow on A while B enqueues concurrently)
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/rapid-page-b';
        comp.PageSnapshot = makePageSnap(comp.ActiveTabUrl, 'Rapid Capture Page B');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);

        // Advance past async storage callbacks + 10s undo window for Page B
        await vi.advanceTimersByTimeAsync(11_000);

        const savedNotifs = mock.createdEntities.filter((e) => e.EntityName === 'MJ: User Notifications');
        expect(savedNotifs.length).toBe(2);
        const titles = savedNotifs.map((e) => e.Entity.Title).sort();
        expect(titles).toEqual(['Rapid Capture Page A', 'Rapid Capture Page B']);
        expect(comp.CapturedInboxItems.filter((item) => item.Status === 'saved').length).toBe(2);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);

        // 2. If storage loses an entry without an explicit tombstone, a capture queued by this panel
        //    and not undone MUST NOT be silently dropped (commits instead!)
        mock.createdEntities.length = 0;
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/missing-no-tombstone';
        comp.PageSnapshot = makePageSnap(comp.ActiveTabUrl, 'Survives Unexpected Storage Clear');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        // Simulate external wipe of pending array with NO tombstone written
        sessionStore['mj_ext_pending_inbox_captures'] = [];

        await vi.advanceTimersByTimeAsync(10_500);
        const savedAfterWipe = mock.createdEntities.filter(
            (e) => e.EntityName === 'MJ: User Notifications'
        );
        expect(savedAfterWipe.length).toBe(1);
        expect(savedAfterWipe[0].Entity.Title).toBe('Survives Unexpected Storage Clear');

        // 3. Explicit cross-panel 'undone' tombstone DOES suppress commit cleanly
        mock.createdEntities.length = 0;
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/cross-panel-tombstone';
        comp.PageSnapshot = makePageSnap(comp.ActiveTabUrl, 'Cross-Panel Undone Item');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        const pendingNow = sessionStore['mj_ext_pending_inbox_captures'] as Array<{
            UserID: string;
            WorkspaceScopeKey: string;
            Draft: { CaptureID: string };
        }>;
        expect(pendingNow.length).toBe(1);
        const crossPanelCaptureId = pendingNow[0].Draft.CaptureID;
        const crossPanelScopeKey = pendingNow[0].WorkspaceScopeKey;
        sessionStore['mj_ext_pending_inbox_captures'] = [];
        sessionStore['mj_ext_resolved_inbox_captures'] = [
            {
                CaptureID: crossPanelCaptureId,
                UserID: TEST_USER.ID,
                WorkspaceScopeKey: crossPanelScopeKey,
                Resolution: 'undone',
                ResolvedAtIso: new Date().toISOString(),
            },
        ];

        await vi.advanceTimersByTimeAsync(10_500);
        expect(mock.createdEntities.filter((e) => e.EntityName === 'MJ: User Notifications').length).toBe(0);
        comp.ngOnDestroy();
    });

    it('Cycle 4 F-2: retries abandoned cross-panel commit claims after 60s stale timeout, deduplicates against server notifications, and cancels retry timers on sign-out/destroy', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'));
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = structuredClone(sessionStore[k]);
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        for (const [k, v] of Object.entries(items)) {
                            sessionStore[k] = structuredClone(v);
                        }
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const makeAbandonedEntry = (captureId: string, subject: string) => ({
            UserID: TEST_USER.ID,
            WorkspaceScopeKey: DEFAULT_TEST_WORKSPACE_SCOPE_KEY,
            ClaimedByInstanceId: 'panel-closed-mid-commit',
            ClaimedAtIso: new Date(Date.now() - 5_000).toISOString(), // 5s old (fresh within 60s)
            Draft: {
                CaptureID: captureId,
                Channel: 'Gmail' as const,
                SourceUrl: `https://mail.google.com/mail/u/0/#inbox/${captureId}`,
                Subject: subject,
                SenderOrSite: 'mail.google.com',
                LinkedEntityName: null,
                LinkedRecordID: null,
                LinkedRecordDisplayName: null,
                VisibilityMode: 'private' as const,
                VisibilityLabel: 'Only Me' as const,
                PayloadStrategy: 'PrivateLink' as const,
                CapturedAtIso: new Date(Date.now() - 20_000).toISOString(),
                UndoExpiresAtIso: new Date(Date.now() - 10_000).toISOString(),
                UndoWindowMs: 10_000,
            },
        });

        // 1. Panel 2 reopens 5s after Panel 1 crashed mid-commit -> schedules retry, saves once after 60s expiry
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedEntry('cap-abandoned-save', 'Abandoned Mid-Commit Capture'),
        ];
        const panelReopen = createComponent();
        const mockReopen = createMockAuthenticatedProvider();
        attachSignedInProvider(panelReopen, mockReopen.provider);
        await (panelReopen as unknown as {
            hydrateUserExtensionWorkspaceData: (p: GraphQLDataProvider, u: UserInfo, seq: number) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockReopen.provider, TEST_USER, 0);

        // Still within 60s claim window -> 0 saves yet
        expect(mockReopen.createdEntities.length).toBe(0);

        // Advance past the remaining 55s of the 60s stale timeout
        await vi.advanceTimersByTimeAsync(56_000);
        const saved = mockReopen.createdEntities.filter((e) => e.EntityName === 'MJ: User Notifications');
        expect(saved.length).toBe(1);
        expect(saved[0].Entity.Title).toBe('Abandoned Mid-Commit Capture');
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
        panelReopen.ngOnDestroy();

        // 2. Abandoned claim whose Save() DID reach the server -> dedupe RunView finds it and creates 0 duplicates!
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedEntry('cap-already-on-server', 'Already Reached Server'),
        ];
        sessionStore['mj_ext_resolved_inbox_captures'] = [];
        const panelDedupe = createComponent();
        const mockDedupe = createMockAuthenticatedProvider();
        mockDedupe.runView.mockImplementation(async () => ({
            Success: true,
            TotalRowCount: 1,
            Results: [
                {
                    ID: 'existing-notif-999',
                    ResourceConfiguration: JSON.stringify({
                        Source: 'BrowserExtension',
                        CaptureID: 'cap-already-on-server',
                    }),
                },
            ],
        }));
        attachSignedInProvider(panelDedupe, mockDedupe.provider);
        await (panelDedupe as unknown as {
            hydrateUserExtensionWorkspaceData: (p: GraphQLDataProvider, u: UserInfo, seq: number) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockDedupe.provider, TEST_USER, 0);

        await vi.advanceTimersByTimeAsync(56_000);
        expect(mockDedupe.createdEntities.length).toBe(0);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
        panelDedupe.ngOnDestroy();

        // 3. ngOnDestroy cancels the pending stale-claim retry timer so nothing fires after teardown
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedEntry('cap-cancel-on-destroy', 'Cancelled Retry'),
        ];
        sessionStore['mj_ext_resolved_inbox_captures'] = [];
        const panelDestroyed = createComponent();
        const mockDestroyed = createMockAuthenticatedProvider();
        attachSignedInProvider(panelDestroyed, mockDestroyed.provider);
        await (panelDestroyed as unknown as {
            hydrateUserExtensionWorkspaceData: (p: GraphQLDataProvider, u: UserInfo, seq: number) => Promise<void>;
        }).hydrateUserExtensionWorkspaceData(mockDestroyed.provider, TEST_USER, 0);

        panelDestroyed.ngOnDestroy();
        await vi.advanceTimersByTimeAsync(65_000);
        expect(mockDestroyed.createdEntities.length).toBe(0);
    });

    it('Cycle 4 F-3: aborts without creating duplicate MJ: User Settings rows when RunView lookup fails for notes or connected apps, and preserves InlineNoteDraft', async () => {
        // 1. Note persistence lookup failure must NOT call GetEntityObject/NewRecord and must keep InlineNoteDraft
        const compNotes = createComponent();
        const mockNotes = createMockAuthenticatedProvider();
        mockNotes.runView.mockResolvedValue({
            Success: false,
            Results: [],
            TotalRowCount: 0,
            ErrorMessage: 'Simulated transient SQL timeout',
        });
        attachSignedInProvider(compNotes, mockNotes.provider);
        compNotes.InlineNoteDraft = 'Do not lose my note draft';

        const submitted = await compNotes.OnSubmitInlineNote(new Event('submit'));
        expect(submitted).toBe(false);
        expect(mockNotes.getEntityObject).not.toHaveBeenCalled();
        expect(mockNotes.createdEntities.length).toBe(0);
        expect(compNotes.InlineNoteDraft).toBe('Do not lose my note draft');
        expect(compNotes.RecentNotes).toEqual([]);
        expect(compNotes.ToastMessage).toContain('Simulated transient SQL timeout');
        compNotes.ngOnDestroy();

        // 2. Connected Apps fallback settings lookup failure must NOT call GetEntityObject/NewRecord
        const compApps = createComponent();
        const mockApps = createMockAuthenticatedProvider();
        mockApps.runView.mockResolvedValue({
            Success: false,
            Results: [],
            TotalRowCount: 0,
            ErrorMessage: 'Settings read failed',
        });
        compApps.ngOnInit();
        await vi.waitFor(() => expect(compApps.IsBootstrapped).toBe(true));
        attachSignedInProvider(compApps, mockApps.provider);
        compApps.OnToggleConnectedApp('bizapps-events');
        await vi.waitFor(() => expect(mockApps.runView).toHaveBeenCalled());
        // Flush any pending microtasks after RunView resolves
        await Promise.resolve();
        await Promise.resolve();
        expect(mockApps.getEntityObject).not.toHaveBeenCalled();
        expect(mockApps.createdEntities.length).toBe(0);
        compApps.ngOnDestroy();
    });

    it('Cycle 5 F-2: Connected Apps toggles filter by exact ProviderKey so providers sharing a built-in slug or matching an alias can be reliably disabled', async () => {
        class CustomSalesHelperProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'custom-sales-helper';
            public readonly OpenAppSlug = 'bizapps-sales';
            public readonly FriendlyName = 'Custom Sales Helper';
            public readonly FriendlyDescription = 'Extra sales signals';
            public readonly DisplayName = 'Custom Sales Helper';
            public readonly Priority = 41;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
        }
        class CustomAliasKeyProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'crm';
            public readonly OpenAppSlug = 'custom-crm-app';
            public readonly FriendlyName = 'Custom CRM';
            public readonly FriendlyDescription = 'Alias key provider';
            public readonly DisplayName = 'Custom CRM';
            public readonly Priority = 42;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
        }

        ExtensionContextProviderRegistry.Instance.RegisterProvider(new CustomSalesHelperProvider());
        ExtensionContextProviderRegistry.Instance.RegisterProvider(new CustomAliasKeyProvider());

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // 1. Turning OFF custom-sales-helper while bizapps-sales stays ON MUST remove custom-sales-helper from active providers
        comp.OnToggleConnectedApp('custom-sales-helper');
        const activeAfterHelperOff = BrowserContextEngine.Instance.GetActiveContextProviders().map(
            (p) => p.ProviderKey
        );
        expect(activeAfterHelperOff).toContain('bizapps-sales');
        expect(activeAfterHelperOff).not.toContain('custom-sales-helper');

        // 2. Turning OFF bizapps-sales while 'crm' (which is an alias for bizapps-sales) stays ON MUST disable bizapps-sales!
        comp.OnToggleConnectedApp('bizapps-sales');
        const activeAfterSalesOff = BrowserContextEngine.Instance.GetActiveContextProviders().map(
            (p) => p.ProviderKey
        );
        expect(activeAfterSalesOff).toContain('crm');
        expect(activeAfterSalesOff).not.toContain('bizapps-sales');
        comp.ngOnDestroy();
    });

    it('Cycle 5 F-4: company website hero keeps a single primary CTA (Log Note) for both matched and unmatched organizations', async () => {
        const companyUrl = 'https://fromageriesaintclair.fr/about';
        const companySnap: BrowserPageStateSnapshot = {
            Url: companyUrl,
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Fromagerie Saint-Clair artisan cheese producer',
            OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 55, active: true, windowId: 1, url: companyUrl }]),
                sendMessage: vi.fn(async () => companySnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // 1. Unmatched company website -> zero Primary provider quick actions (hero Log Note is the sole primary CTA)
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.VisibleProviderQuickActions.some((a) => a.ActionKey === 'update-details')).toBe(false);
        expect(comp.VisibleProviderQuickActions.filter((a) => a.Tone === 'Primary')).toEqual([]);

        // 2. Matched company website -> still zero Primary provider quick actions (hero Log Note remains the sole primary CTA)
        comp.PageDossier = {
            ...comp.PageDossier!,
            MatchedInMJ: true,
            MatchedEntityName: 'MJ_BizApps_Common: Organizations',
            MatchedRecordID: TEST_RECORD_ID_A,
            MatchConfidence: 'identity',
        };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        expect(comp.VisibleProviderQuickActions.some((a) => a.ActionKey === 'update-details')).toBe(false);
        expect(comp.VisibleProviderQuickActions.filter((a) => a.Tone === 'Primary')).toEqual([]);
        comp.ngOnDestroy();
    });

    it('Cycle 5 F-5: CanCreateFromPage gates both the hero create button and capture-candidate-to-mj quick action on ambiguous matches and lookup errors', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.ActiveTabUrl = 'https://www.linkedin.com/in/john-smith';
        comp.ActiveHostLabel = 'www.linkedin.com';

        const baseDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: "DisplayName = 'John Smith'",
            SearchQuery: 'John Smith',
            DisplayName: 'John Smith',
            Subtitle: 'VP Sales',
            BadgeText: 'LinkedIn',
            MatchedInMJ: false,
            MatchedRecordID: null,
            MatchedEntityName: null,
            Fields: { DisplayName: 'John Smith' },
            FieldEntries: [{ Key: 'DisplayName', Value: 'John Smith' }],
            Facets: [],
        };

        // 1. Clean unmatched dossier -> creation allowed
        comp.PageDossier = { ...baseDossier, LookupError: null, AmbiguousMatchCount: 0 };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        expect(comp.CanCreateFromPage).toBe(true);
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(true);

        // 2. Ambiguous multi-record match -> creation MUST be suppressed in both hero and quick actions
        comp.PageDossier = { ...baseDossier, LookupError: null, AmbiguousMatchCount: 2 };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(false);

        // 3. Lookup error -> creation MUST be suppressed in both hero and quick actions
        comp.PageDossier = { ...baseDossier, LookupError: 'SQL timeout', AmbiguousMatchCount: 0 };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(false);
        comp.ngOnDestroy();
    });

    it('Cycle 5 F-6: surfaces failed Stage 2 facet queries as Unavailable in VisibleDossierFacets, HeroSecondaryMetric, and AgentAppContext', async () => {
        const liUrl = 'https://www.linkedin.com/in/henri-dubois';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: { 'og:title': 'Henri Dubois - Master Affineur | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 66, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(async () => liSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName?: string }> };
                };
                const inputs = body.variables?.input ?? [];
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
                                                    DisplayName: 'Henri Dubois',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Sales: Deals') {
                                    return {
                                        Success: false,
                                        TotalRowCount: 0,
                                        Results: [],
                                        ErrorMessage: 'Permission denied on MJ_BizApps_Sales: Deals',
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(comp, 'installedAppNames', ['BizApps']);

        await comp.ScanActiveTab();
        const dealsFacet = comp.VisibleDossierFacets.find((f) => f.Header === 'Deals');
        expect(dealsFacet).toBeDefined();
        expect(dealsFacet?.Badge).toBe('Unavailable');
        expect(dealsFacet?.ErrorMessage).toContain('Permission denied');
        expect(comp.HeroSecondaryMetric.Value).toBe('Unavailable');

        const addCtx = comp.AgentAppContext?.AdditionalContext as Record<string, unknown>;
        const matchedCtx = Object.entries(addCtx).find(([k]) => k.startsWith('Matched'))?.[1] as {
            RelatedFacets?: Array<{ Header: string; Unavailable?: boolean; ErrorMessage?: string }>;
        };
        const dealsAgentFacet = matchedCtx?.RelatedFacets?.find((f) => f.Header === 'Deals');
        expect(dealsAgentFacet?.Unavailable).toBe(true);
        expect(dealsAgentFacet?.ErrorMessage).toContain('Permission denied');
        comp.ngOnDestroy();
    });

    it('Cycle 5 F-7: propagates MatchConfidence to AgentAppContext and BuildProviderActionExecutionContext and instructs the agent to confirm name-only matches before writing', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.ActiveTabUrl = 'https://www.linkedin.com/in/john-smith-unlinked';
        comp.ActiveHostLabel = 'www.linkedin.com';

        // 1. Name-only match
        comp.PageDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: "DisplayName = 'John Smith'",
            SearchQuery: 'John Smith',
            DisplayName: 'John Smith',
            Subtitle: 'VP Sales',
            BadgeText: 'LinkedIn',
            MatchedInMJ: true,
            MatchedRecordID: TEST_RECORD_ID_A,
            MatchedEntityName: 'MJ_BizApps_Common: People',
            MatchConfidence: 'name-only',
            Fields: { DisplayName: 'John Smith' },
            FieldEntries: [{ Key: 'DisplayName', Value: 'John Smith' }],
            Facets: [],
        };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();

        const addCtx = comp.AgentAppContext?.AdditionalContext as Record<string, unknown>;
        const matchedKey = Object.keys(addCtx).find((k) => k.startsWith('Matched'))!;
        const matchedPayload = addCtx[matchedKey] as {
            MatchConfidence?: string;
            RequiresConfirmationBeforeWrite?: boolean;
        };
        expect(matchedPayload.MatchConfidence).toBe('name-only');
        expect(matchedPayload.RequiresConfirmationBeforeWrite).toBe(true);
        expect(String(addCtx['SpecialAgentInstructions'] ?? '')).toMatch(
            /name-only.*confirm.*before/i
        );

        const execCtx = comp.BuildProviderActionExecutionContext();
        expect(execCtx.Match?.Anchor.MatchConfidence).toBe('name-only');

        // 2. Identity match
        comp.PageDossier = { ...comp.PageDossier, MatchConfidence: 'identity' };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        const addCtxIdentity = comp.AgentAppContext?.AdditionalContext as Record<string, unknown>;
        const identityPayload = addCtxIdentity[matchedKey] as {
            MatchConfidence?: string;
            RequiresConfirmationBeforeWrite?: boolean;
        };
        expect(identityPayload.MatchConfidence).toBe('identity');
        expect(identityPayload.RequiresConfirmationBeforeWrite).toBeUndefined();
        expect(comp.BuildProviderActionExecutionContext().Match?.Anchor.MatchConfidence).toBe('identity');
        comp.ngOnDestroy();
    });

    it('Cycle 6 F-1: preserves 10s Undo for capture B when capture A finishes saving or another toast fires, so clicking Undo saves only A', async () => {
        vi.useFakeTimers();
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        let resolveFirstSave!: (val: boolean) => void;
        let saveCallIdx = 0;
        const createdTitles: string[] = [];
        const getEntityObject = vi.fn(async (entityName: string) => {
            const entity: MockPersistedEntity = {
                ID: `notif-${++saveCallIdx}`,
                LatestResult: { CompleteMessage: '' },
                NewRecord: vi.fn(),
                Load: vi.fn(async () => true),
                Save: vi.fn(() => {
                    createdTitles.push(entity.Title ?? '');
                    if (createdTitles.length === 1) {
                        return new Promise<boolean>((resolve) => {
                            resolveFirstSave = resolve;
                        });
                    }
                    return Promise.resolve(true);
                }),
                Delete: vi.fn(async () => true),
            };
            expect(entityName).toBe('MJ: User Notifications');
            return entity;
        });
        const mockProvider = {
            GetEntityObject: getEntityObject,
            RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
            RunViews: vi.fn(async () => []),
            CurrentUser: TEST_USER,
            EntityByName: vi.fn(() => ({ ID: TEST_ENTITY_ID })),
        } as unknown as GraphQLDataProvider;
        attachSignedInProvider(comp, mockProvider);

        // Capture A
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/thread-a';
        comp.ActiveHostLabel = 'mail.google.com';
        comp.PageSnapshot = {
            Url: comp.ActiveTabUrl,
            Title: 'Thread A Subject',
            Hostname: 'mail.google.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Thread A',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);

        // Capture B immediately while A's save is still in-flight
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/thread-b';
        comp.PageSnapshot = {
            ...comp.PageSnapshot,
            Url: comp.ActiveTabUrl,
            Title: 'Thread B Subject',
        };
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        const captureBId = comp.CapturedInboxItems[0].CaptureID;
        expect(comp.CanUndoInboxCaptureItem(captureBId)).toBe(true);

        // Flush microtasks so A's async Save() starts, then resolve A's save (which triggers showToast('Saved to Unified Inbox...'))
        await vi.advanceTimersByTimeAsync(0);
        expect(typeof resolveFirstSave).toBe('function');
        resolveFirstSave(true);
        await vi.advanceTimersByTimeAsync(0);

        // Undo MUST still be available on BOTH the toast and capture B's card!
        expect(comp.ToastMessage).toContain('Saved to Unified Inbox');
        expect(comp.ToastUndoLabel).toBe('Undo');
        expect(comp.ToastUndoCallback).not.toBeNull();
        expect(comp.CanUndoInboxCaptureItem(captureBId)).toBe(true);

        // Toggling Under the Hood or a connected app during the 10s window MUST also preserve Undo
        comp.OnToggleUnderTheHood();
        expect(comp.ToastUndoLabel).toBe('Undo');
        expect(comp.ToastUndoCallback).not.toBeNull();
        expect(comp.CanUndoInboxCaptureItem(captureBId)).toBe(true);

        // Even after the non-undo toast's 3.8s timer fires, Undo restores for the remaining window
        await vi.advanceTimersByTimeAsync(4_000);
        expect(comp.ToastUndoLabel).toBe('Undo');
        expect(comp.ToastUndoCallback).not.toBeNull();

        // Click Undo -> cancels capture B so ONLY capture A was ever saved!
        comp.OnToastUndo();
        expect(comp.ToastMessage).toBe('Capture undone.');
        expect(comp.ToastUndoLabel).toBe('');
        expect(comp.CanUndoInboxCaptureItem(captureBId)).toBe(false);

        await vi.advanceTimersByTimeAsync(11_000);
        expect(createdTitles).toEqual(['Thread A Subject']);
        comp.ngOnDestroy();
    });

    it('Cycle 6 F-2: Hero Full Record and OnOpenMatchedRecordInExplorer open routable /resource/record/:entity/:id URL', async () => {
        const tabsCreate = vi.fn(async () => ({ id: 99 }));
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []), create: tabsCreate },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.ExplorerOrigin = 'https://explorer.acme.example.com/';
        comp.PageDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: "DisplayName = 'Henri Dubois'",
            SearchQuery: 'Henri Dubois',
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

        comp.OnOpenHeroFullRecord();
        expect(tabsCreate).toHaveBeenCalledWith({
            url: `https://explorer.acme.example.com/resource/record/${encodeURIComponent('MJ_BizApps_Common: People')}/${encodeURIComponent(TEST_RECORD_ID_A)}`,
        });
        comp.ngOnDestroy();
    });

    it('Cycle 6 F-3: OpenInboxCapture stores requested EntityName and RecordID, surfaces target on Inbox card, persists it to ResourceConfiguration/ResourceRecordID, and clears on capture, manual tab open, navigation, and sign-out', async () => {
        vi.useFakeTimers();
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);

        comp.ActiveTabUrl = 'https://www.linkedin.com/in/henri-dubois';
        comp.ActiveHostLabel = 'www.linkedin.com';
        comp.PageSnapshot = {
            Url: comp.ActiveTabUrl,
            Title: 'Henri Dubois | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        // Page is matched to a Person (TEST_RECORD_ID_A), while the provider action targets a Deal (TEST_RECORD_ID_B)
        comp.PageDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: "DisplayName = 'Henri Dubois'",
            SearchQuery: 'Henri Dubois',
            DisplayName: 'Henri Dubois',
            Subtitle: 'Master Affineur',
            BadgeText: 'LinkedIn',
            MatchedInMJ: true,
            MatchedRecordID: TEST_RECORD_ID_A,
            MatchedEntityName: 'MJ_BizApps_Common: People',
            Fields: {},
            FieldEntries: [],
            Facets: [
                {
                    App: 'bizapps-sales',
                    Header: 'Deals',
                    Badge: '1',
                    Items: [
                        {
                            RecordID: TEST_RECORD_ID_B,
                            EntityName: 'Deals',
                            Title: 'Q4 Cheese Expansion',
                            Subtitle: 'Negotiation',
                            Badge: '$120k',
                        },
                    ],
                },
            ],
        };

        const execCtx = comp.BuildProviderActionExecutionContext();
        await execCtx.OpenInboxCapture({
            Mode: 'private',
            EntityName: 'Deals',
            RecordID: TEST_RECORD_ID_B,
        });
        expect(comp.ActiveTab).toBe('inbox');
        expect(comp.PendingInboxCaptureTarget).toEqual({
            EntityName: 'Deals',
            RecordID: TEST_RECORD_ID_B,
            DisplayName: 'Q4 Cheese Expansion',
        });
        expect(comp.InboxCaptureTargetLabel).toContain('Q4 Cheese Expansion');

        // Save to Inbox -> must link to Deals / TEST_RECORD_ID_B (NOT the Person!) and clear target afterward
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.PendingInboxCaptureTarget).toBeNull();
        await vi.advanceTimersByTimeAsync(10_500);

        const savedNotif = mock.createdEntities.find((e) => e.EntityName === 'MJ: User Notifications');
        expect(savedNotif).toBeDefined();
        expect(savedNotif?.Entity.ResourceRecordID).toBe(TEST_RECORD_ID_B);
        const cfg = JSON.parse(savedNotif?.Entity.ResourceConfiguration ?? '{}') as Record<string, unknown>;
        expect(cfg['LinkedEntityName']).toBe('Deals');
        expect(cfg['LinkedRecordID']).toBe(TEST_RECORD_ID_B);
        expect(cfg['LinkedRecordDisplayName']).toBe('Q4 Cheese Expansion');

        // Unmatched page + non-UUID target -> still stored in ResourceConfiguration
        comp.PageDossier = null;
        await comp.BuildProviderActionExecutionContext().OpenInboxCapture({
            Mode: 'private',
            EntityName: 'Deals',
            RecordID: 'deal-1',
        });
        expect(comp.PendingInboxCaptureTarget?.RecordID).toBe('deal-1');
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(10_500);
        const secondNotif = mock.createdEntities.filter((e) => e.EntityName === 'MJ: User Notifications')[1];
        const secondCfg = JSON.parse(secondNotif?.Entity.ResourceConfiguration ?? '{}') as Record<string, unknown>;
        expect(secondCfg['LinkedEntityName']).toBe('Deals');
        expect(secondCfg['LinkedRecordID']).toBe('deal-1');

        // Manual tab switch clears pending target
        await comp.BuildProviderActionExecutionContext().OpenInboxCapture({
            Mode: 'private',
            EntityName: 'Deals',
            RecordID: 'deal-manual',
        });
        expect(comp.PendingInboxCaptureTarget?.RecordID).toBe('deal-manual');
        comp.SwitchTab('inbox');
        expect(comp.PendingInboxCaptureTarget).toBeNull();

        // Navigation / perception clear clears pending target
        await comp.BuildProviderActionExecutionContext().OpenInboxCapture({
            Mode: 'private',
            EntityName: 'Deals',
            RecordID: 'deal-nav',
        });
        expect(comp.PendingInboxCaptureTarget?.RecordID).toBe('deal-nav');
        (comp as unknown as { clearPagePerceptionState: (opts?: { keepDomainHostname?: boolean }) => void }).clearPagePerceptionState({
            keepDomainHostname: true,
        });
        expect(comp.PendingInboxCaptureTarget).toBeNull();

        // Sign-out clears pending target
        await comp.BuildProviderActionExecutionContext().OpenInboxCapture({
            Mode: 'private',
            EntityName: 'Deals',
            RecordID: 'deal-signout',
        });
        expect(comp.PendingInboxCaptureTarget?.RecordID).toBe('deal-signout');
        comp.OnSignOut();
        expect(comp.PendingInboxCaptureTarget).toBeNull();
        comp.ngOnDestroy();
    });

    it('Cycle 6 F-4: toggling connected apps rebuilds Overview when signed out AND restarts an interrupted in-flight scan when no snapshot is committed yet', async () => {
        const liUrl = 'https://www.linkedin.com/in/henri-dubois';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: { 'og:title': 'Henri Dubois - Master Affineur | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        // Case 1: Signed out on a LinkedIn profile — toggle Contacts & Organizations OFF then ON
        const compSignedOut = createComponent();
        compSignedOut.ngOnInit();
        await vi.waitFor(() => expect(compSignedOut.IsBootstrapped).toBe(true));
        compSignedOut.IsSignedIn = false;
        compSignedOut.PageSnapshot = liSnap;
        compSignedOut.ActiveTabUrl = liUrl;
        compSignedOut.ActiveHostLabel = 'www.linkedin.com';
        compSignedOut.PageDossier = (
            compSignedOut as unknown as { extractLivePageSignals: (s: BrowserPageStateSnapshot) => typeof compSignedOut.PageDossier }
        ).extractLivePageSignals(liSnap);
        expect(compSignedOut.PageDossier?.DisplayName).toBe('Henri Dubois');

        compSignedOut.OnToggleConnectedApp('bizapps-common');
        expect(compSignedOut.PageDossier).toBeNull();

        compSignedOut.OnToggleConnectedApp('bizapps-common');
        await Promise.resolve();
        await Promise.resolve();
        expect(compSignedOut.PageDossier).not.toBeNull();
        expect(compSignedOut.PageDossier?.DisplayName).toBe('Henri Dubois');
        compSignedOut.ngOnDestroy();

        // Case 2: Toggle any connected app while initial page scan is still in-flight (PageSnapshot is null)
        const pendingResolvers: Array<(snap: BrowserPageStateSnapshot) => void> = [];
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 77, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(
                    () =>
                        new Promise<BrowserPageStateSnapshot>((resolve) => {
                            pendingResolvers.push(resolve);
                        })
                ),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const compMidScan = createComponent();
        compMidScan.ngOnInit();
        await vi.waitFor(() => expect(pendingResolvers.length).toBeGreaterThanOrEqual(1));
        expect(compMidScan.PageSnapshot).toBeNull();

        const callsBeforeToggle = pendingResolvers.length;
        // Toggle Sales & Deals mid-scan -> cancels first scan and MUST automatically kick off a fresh ScanActiveTab()
        compMidScan.OnToggleConnectedApp('bizapps-sales');
        await vi.waitFor(() => expect(pendingResolvers.length).toBeGreaterThan(callsBeforeToggle));

        // Resolve the stale first scan first (must be ignored), then resolve the restarted scan
        pendingResolvers[0](liSnap);
        await Promise.resolve();
        pendingResolvers[pendingResolvers.length - 1](liSnap);
        await vi.waitFor(() => expect(compMidScan.PageDossier?.DisplayName).toBe('Henri Dubois'));
        expect(compMidScan.PageSnapshot?.Url).toBe(liUrl);
        compMidScan.ngOnDestroy();
    });

    it('Cycle 6 F-5: clears ActiveProviderQuickActions and VisibleProviderQuickActions immediately when page access is paused', async () => {
        class StaleActionProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'stale-action-provider';
            public readonly OpenAppSlug = 'custom-ops';
            public readonly FriendlyName = 'Custom Ops';
            public readonly FriendlyDescription = 'Custom action provider';
            public readonly DisplayName = 'Custom Ops';
            public readonly Priority = 15;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
            public override GetUrlPatterns(): string[] {
                return ['*://*.linkedin.com/in/*'];
            }
            public override GetQuickActions(): ExtensionQuickAction[] {
                return [
                    {
                        ActionKey: 'custom-escalate',
                        Label: 'Escalate Record',
                        Icon: 'fa-solid fa-bolt',
                        Tone: 'Secondary',
                        Execute: () => {},
                    },
                ];
            }
        }
        ExtensionContextProviderRegistry.Instance.RegisterProvider(new StaleActionProvider());

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        comp.ActiveTabUrl = 'https://www.linkedin.com/in/henri-dubois';
        comp.ActiveHostLabel = 'www.linkedin.com';
        comp.PageSnapshot = {
            Url: comp.ActiveTabUrl,
            Title: 'Henri Dubois | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        expect(comp.VisibleProviderQuickActions.some((a) => a.ActionKey === 'custom-escalate')).toBe(true);

        // Pause page exposure -> VisibleProviderQuickActions MUST become empty immediately!
        comp.OnExposureChange({ target: { value: 'none' } } as unknown as Event);
        expect(comp.ExposureMode).toBe('none');
        expect(comp.ActiveProviderQuickActions).toEqual([]);
        expect(comp.VisibleProviderQuickActions).toEqual([]);
        comp.ngOnDestroy();
    });

    it('Cycle 6 F-7: convertDynamicRuleSignals maps every declared Selector Source accurately, carries css-attr Attribute, and yields no signal for unknown sources', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        const convert = (entry: unknown, ruleKey = 'custom.rule') =>
            (
                comp as unknown as {
                    convertDynamicRuleSignals: (
                        e: unknown,
                        key: string
                    ) => Array<{ Key?: string; Source: string; SelectorOrPattern?: string; Attribute?: string; Normalize?: string }>;
                }
            ).convertDynamicRuleSignals(entry, ruleKey);

        const allDeclared = convert({
            Extractor: {
                Selectors: {
                    contactId: { Source: 'url-param', Expression: 'id' },
                    slugPart: { Source: 'url-regex', Expression: '/contacts/([A-Z0-9-]+)' },
                    rootDomain: { Source: 'hostname-root', Expression: '' },
                    ogTitle: { Source: 'meta', Expression: 'og:title' },
                    personName: { Source: 'json-ld', Expression: 'Person.name' },
                    heading: { Source: 'css-text', Expression: 'h1.contact-name' },
                    recordAttr: { Source: 'css-attr', Expression: 'a.record-link', Attribute: 'data-record-id' },
                    unknownSrc: { Source: 'unsupported-future-source', Expression: 'foo' },
                },
            },
        });

        expect(allDeclared).toEqual([
            { Key: 'contactId', Source: 'UrlParam', SelectorOrPattern: 'id' },
            { Key: 'slugPart', Source: 'UrlRegexGroup', SelectorOrPattern: '/contacts/([A-Z0-9-]+)' },
            { Key: 'rootDomain', Source: 'HostnameRoot', Normalize: 'HostnameRoot' },
            { Key: 'ogTitle', Source: 'OpenGraph', SelectorOrPattern: 'og:title' },
            { Key: 'personName', Source: 'SchemaOrgJsonLd', SelectorOrPattern: 'Person.name' },
            { Key: 'heading', Source: 'DomCssSelector', SelectorOrPattern: 'h1.contact-name' },
            { Key: 'recordAttr', Source: 'DomCssSelector', SelectorOrPattern: 'a.record-link', Attribute: 'data-record-id' },
        ]);

        // Rule declaring ONLY an unknown source must yield NO signal (never fall back to FullUrl or HostnameRoot)
        const onlyUnknown = convert(
            {
                Extractor: {
                    Selectors: {
                        bad: { Source: 'not-a-real-source', Expression: 'x' },
                    },
                },
            },
            'common.person.linkedin'
        );
        expect(onlyUnknown).toEqual([]);
        comp.ngOnDestroy();
    });

    it('Cycle 6 F-8: skips uninstalled facet entities once provider metadata is loaded while still reporting Unavailable on real query failures for installed entities', async () => {
        const liUrl = 'https://www.linkedin.com/in/henri-dubois';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: { 'og:title': 'Henri Dubois - Master Affineur | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 88, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(async () => liSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const queriedEntities: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName?: string }> };
                };
                const inputs = body.variables?.input ?? [];
                for (const inp of inputs) {
                    if (inp.EntityName) {
                        queriedEntities.push(inp.EntityName);
                    }
                }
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
                                                    DisplayName: 'Henri Dubois',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Sales: Deals') {
                                    return {
                                        Success: false,
                                        TotalRowCount: 0,
                                        Results: [],
                                        ErrorMessage: 'Permission denied on MJ_BizApps_Sales: Deals',
                                    };
                                }
                                return {
                                    Success: false,
                                    TotalRowCount: 0,
                                    Results: [],
                                    ErrorMessage: `Entity ${inp.EntityName} not found in metadata`,
                                };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        // Case A: Workspace with ONLY BizApps Common installed (MJ_BizApps_Sales: Deals and MJ_BizApps_Orders: Event Order Lines absent from metadata)
        const commonOnlyProvider = {
            Entities: [{ ID: TEST_ENTITY_ID, Name: 'MJ_BizApps_Common: People' }],
            EntityByName: vi.fn((name: string) =>
                name === 'MJ_BizApps_Common: People'
                    ? { ID: TEST_ENTITY_ID, Name: 'MJ_BizApps_Common: People' }
                    : undefined
            ),
            CurrentUser: TEST_USER,
        } as unknown as GraphQLDataProvider;

        const compCommonOnly = createComponent();
        compCommonOnly.ngOnInit();
        await vi.waitFor(() => expect(compCommonOnly.IsBootstrapped).toBe(true));
        attachSignedInProvider(compCommonOnly, commonOnlyProvider);
        compCommonOnly.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(compCommonOnly, 'installedAppNames', ['BizApps Common']);

        await compCommonOnly.ScanActiveTab();
        expect(compCommonOnly.PageDossier?.MatchedInMJ).toBe(true);
        expect(queriedEntities).not.toContain('MJ_BizApps_Sales: Deals');
        expect(queriedEntities).not.toContain('MJ_BizApps_Orders: Event Order Lines');
        expect(compCommonOnly.VisibleDossierFacets).toEqual([]);
        expect(compCommonOnly.HeroSecondaryMetric.Value).not.toBe('Unavailable');
        expect(compCommonOnly.IsFacetEntityInstalled('MJ_BizApps_Sales: Deals')).toBe(false);
        expect(compCommonOnly.IsFacetEntityInstalled('MJ_BizApps_Orders: Event Order Lines')).toBe(false);
        expect(compCommonOnly.IsProviderFacetInstalled('bizapps-sales')).toBe(false);
        expect(compCommonOnly.IsProviderFacetInstalled('bizapps-events')).toBe(false);
        compCommonOnly.ngOnDestroy();

        // Case B: Workspace with real prefixed MJ_BizApps_Sales: Deals installed (real query failure -> Unavailable) and Events NOT installed (skipped)
        queriedEntities.length = 0;
        const withDealsProvider = {
            Entities: [
                { ID: TEST_ENTITY_ID, Name: 'MJ_BizApps_Common: People' },
                { ID: '99999999-9999-4999-8999-999999999999', Name: 'MJ_BizApps_Sales: Deals' },
            ],
            EntityByName: vi.fn((name: string) => {
                if (name === 'MJ_BizApps_Common: People') {
                    return { ID: TEST_ENTITY_ID, Name: 'MJ_BizApps_Common: People' };
                }
                if (name === 'MJ_BizApps_Sales: Deals') {
                    return { ID: '99999999-9999-4999-8999-999999999999', Name: 'MJ_BizApps_Sales: Deals' };
                }
                return undefined;
            }),
            CurrentUser: TEST_USER,
        } as unknown as GraphQLDataProvider;

        const compWithDeals = createComponent();
        compWithDeals.ngOnInit();
        await vi.waitFor(() => expect(compWithDeals.IsBootstrapped).toBe(true));
        attachSignedInProvider(compWithDeals, withDealsProvider);
        compWithDeals.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(compWithDeals, 'installedAppNames', ['BizApps Common', 'BizApps Sales']);

        await compWithDeals.ScanActiveTab();
        expect(queriedEntities).toContain('MJ_BizApps_Sales: Deals');
        expect(queriedEntities).not.toContain('MJ_BizApps_Orders: Event Order Lines');
        expect(compWithDeals.IsProviderFacetInstalled('bizapps-sales')).toBe(true);
        expect(compWithDeals.IsProviderFacetInstalled('bizapps-events')).toBe(false);
        expect(compWithDeals.VisibleDossierFacets.length).toBe(1);
        expect(compWithDeals.VisibleDossierFacets[0].Header).toBe('Deals');
        expect(compWithDeals.VisibleDossierFacets[0].Badge).toBe('Unavailable');
        expect(compWithDeals.HeroSecondaryMetric.Value).toBe('Unavailable');
        compWithDeals.ngOnDestroy();
    });

    it('Cycle 7 F-1: queries and renders Deals facet when metadata contains ONLY real prefixed BizApps entity names (MJ_BizApps_Sales: Deals)', async () => {
        const liUrl = 'https://www.linkedin.com/in/henri-dubois';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: { 'og:title': 'Henri Dubois - Master Affineur | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 101, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(async () => liSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const capturedStage2: Array<{ EntityName?: string; ExtraFilter?: string; OrderBy?: string }> = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: {
                        input?: Array<{ EntityName?: string; ExtraFilter?: string; OrderBy?: string }>;
                    };
                };
                const inputs = body.variables?.input ?? [];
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
                                                    DisplayName: 'Henri Dubois',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Sales: Deals') {
                                    capturedStage2.push(inp);
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'deal-real-1',
                                                    Name: 'ICF Summit 2027 Pavilion',
                                                    PipelineStage: 'Proposal',
                                                    Amount: '$28,000',
                                                    ExpectedCloseDate: '2027-02-15',
                                                    DealStatusType: 'Open',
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
            })
        );

        // Metadata strictly has real prefixed names — NO unprefixed 'Deals' or 'Event Registrations'
        const realMetadataProvider = {
            Entities: [
                { ID: TEST_ENTITY_ID, Name: 'MJ_BizApps_Common: People' },
                { ID: '77777777-7777-4777-8777-777777777771', Name: 'MJ_BizApps_Sales: Deals' },
            ],
            EntityByName: vi.fn((name: string) => {
                if (name === 'MJ_BizApps_Common: People') {
                    return { ID: TEST_ENTITY_ID, Name: 'MJ_BizApps_Common: People' };
                }
                if (name === 'MJ_BizApps_Sales: Deals') {
                    return { ID: '77777777-7777-4777-8777-777777777771', Name: 'MJ_BizApps_Sales: Deals' };
                }
                return undefined;
            }),
            CurrentUser: TEST_USER,
        } as unknown as GraphQLDataProvider;

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        attachSignedInProvider(comp, realMetadataProvider);
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        Reflect.set(comp, 'installedAppNames', ['BizApps Common', 'BizApps Sales']);

        await comp.ScanActiveTab();
        expect(capturedStage2.length).toBe(1);
        expect(capturedStage2[0].EntityName).toBe('MJ_BizApps_Sales: Deals');
        expect(capturedStage2[0].ExtraFilter).toContain('PrimaryContactID');
        expect(capturedStage2[0].ExtraFilter).toContain('ClosedAt IS NULL');
        expect(capturedStage2[0].OrderBy).toBe('ExpectedCloseDate ASC');
        expect(comp.IsProviderFacetInstalled('bizapps-sales')).toBe(true);
        const dealsGroup = comp.VisibleDossierFacets.find((f) => f.Header === 'Deals');
        expect(dealsGroup?.Items.length).toBe(1);
        expect(dealsGroup?.Items[0].Title).toBe('ICF Summit 2027 Pavilion');
        expect(dealsGroup?.Items[0].Subtitle).toBe('Proposal');
        expect(dealsGroup?.Items[0].Badge).toBe('$28,000');
        comp.ngOnDestroy();
    });

    it('Cycle 7 F-2: blocks Inbox capture with zero created records when page access is paused, on a blocked domain, or mid-navigation with no readable URL (never persists workspace.local)', async () => {
        vi.useFakeTimers();
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);

        // 1. Mid-navigation / no page loaded (ActiveTabUrl='', PageSnapshot=null)
        (comp as unknown as { clearPagePerceptionState: () => void }).clearPagePerceptionState();
        expect(comp.HasCapturablePage).toBe(false);
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);

        // 2. Non-http(s) internal browser page
        comp.ActiveTabUrl = 'chrome://extensions/';
        expect(comp.HasCapturablePage).toBe(false);
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);

        // 3. Blocked domain (e.g. 1password.com)
        comp.ActiveTabUrl = 'https://my.1password.com/vaults/all';
        comp.ActiveHostLabel = 'my.1password.com';
        expect(comp.HasCapturablePage).toBe(false);
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);

        // 4. Paused page access (ExposureMode = 'none') even if an https URL was set
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/paused-test';
        comp.ActiveHostLabel = 'mail.google.com';
        comp.OnExposureChange({ target: { value: 'none' } } as unknown as Event);
        expect(comp.HasCapturablePage).toBe(false);
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);

        await vi.advanceTimersByTimeAsync(11_000);
        expect(mock.createdEntities.length).toBe(0);

        // 5. Resuming page access with a real ActiveTabUrl (even without PageSnapshot) succeeds and saves the real URL!
        comp.OnExposureChange({ target: { value: 'state' } } as unknown as Event);
        comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/resumed-real-url';
        comp.ActiveHostLabel = 'mail.google.com';
        expect(comp.HasCapturablePage).toBe(true);
        expect(comp.CanCaptureToInbox).toBe(true);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        await vi.advanceTimersByTimeAsync(11_000);
        expect(mock.createdEntities.length).toBe(1);
        expect(mock.createdEntities[0].Entity.ResourceConfiguration).toContain(
            'https://mail.google.com/mail/u/0/#inbox/resumed-real-url'
        );
        expect(mock.createdEntities[0].Entity.ResourceConfiguration).not.toContain('workspace.local');
        comp.ngOnDestroy();
    });

    it('Cycle 7 F-3: sends active rule DomCssSelector descriptors in MJ_CS_GET_PAGE_STATE payload during ScanActiveTab', async () => {
        const sentPayloads: Array<{ Type: string; Payload?: Record<string, unknown> }> = [];
        const crmUrl = 'https://crm.acme.example.com/accounts/42';
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 202, active: true, windowId: 1, url: crmUrl }]),
                sendMessage: vi.fn(
                    async (_tabId: number, msg: { Type: string; Payload?: Record<string, unknown> }) => {
                        sentPayloads.push(msg);
                        return {
                            Url: crmUrl,
                            Title: 'Acme Account 42',
                            Hostname: 'crm.acme.example.com',
                            ViewportWidth: 1280,
                            ViewportHeight: 800,
                            InteractiveElements: [],
                            VisibleTextExcerpt: 'Acme Account 42',
                            OpenGraph: {},
                            SchemaOrgEntities: [],
                            MetaTags: {},
                            CapturedSignals: {
                                'h1.account-name': 'Acme Corp',
                                'a.account-id@data-id': 'ACCT-42',
                            },
                            IsAuthOrMfaScreen: false,
                            ActiveBackend: 'content-script',
                            CapturedAtIso: new Date().toISOString(),
                        };
                    }
                ),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        BrowserContextEngine.Instance.Configure({
            ContextRules: [
                {
                    Name: 'CRM Custom CSS Rule',
                    UrlPattern: '*://crm.acme.example.com/accounts/*',
                    Signals: [
                        { Key: 'name', Source: 'DomCssSelector', SelectorOrPattern: 'h1.account-name' },
                        {
                            Key: 'acctId',
                            Source: 'DomCssSelector',
                            SelectorOrPattern: 'a.account-id',
                            Attribute: 'data-id',
                        },
                    ],
                    TargetEntityName: 'MJ_BizApps_Common: Organizations',
                    LookupFilterTemplate: "Name = '{{name}}' AND ExternalID = '{{acctId}}'",
                },
            ],
            EntityFacets: [],
        });

        sentPayloads.length = 0;
        await comp.ScanActiveTab();
        const pageStateMsg = sentPayloads.find((m) => m.Type === 'MJ_CS_GET_PAGE_STATE');
        expect(pageStateMsg).toBeDefined();
        const rawJson = String(pageStateMsg?.Payload?.['SignalSelectorsJson'] ?? '[]');
        const parsed = JSON.parse(rawJson) as Array<{
            Source: string;
            Selector: string;
            Attribute?: string;
            Key?: string;
        }>;
        expect(parsed).toEqual([
            { Source: 'DomCssSelector', Selector: 'h1.account-name', Key: 'name' },
            { Source: 'DomCssSelector', Selector: 'a.account-id', Attribute: 'data-id', Key: 'acctId' },
        ]);
        comp.ngOnDestroy();
    });

    it('Cycle 7 F-4: scopes Overview Recent Notes to the active matched record (UUIDsEqual) and falls back to normalized PageUrl on unmatched pages', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);

        const makePersonDossier = (id: string, name: string) => ({
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: '',
            SearchQuery: name,
            DisplayName: name,
            Subtitle: 'Executive',
            BadgeText: 'LinkedIn',
            MatchedInMJ: true,
            MatchedRecordID: id,
            MatchedEntityName: 'MJ_BizApps_Common: People',
            Fields: {},
            FieldEntries: [],
            Facets: [],
        });

        // 1. Log a note on Person A
        comp.ActiveTabUrl = 'https://www.linkedin.com/in/person-a';
        comp.PageDossier = makePersonDossier(TEST_RECORD_ID_A.toLowerCase(), 'Alice Record');
        comp.InlineNoteDraft = 'Note strictly for Person A';
        expect(await comp.OnSubmitInlineNote(new Event('submit'))).toBe(true);
        expect(comp.CurrentContextRecentNotes.length).toBe(1);
        expect(comp.CurrentContextRecentNotes[0].Text).toBe('Note strictly for Person A');

        // 2. Switch to Person B -> MUST NOT show Person A's note!
        comp.ActiveTabUrl = 'https://www.linkedin.com/in/person-b';
        comp.PageDossier = makePersonDossier(TEST_RECORD_ID_B, 'Bob Record');
        expect(comp.CurrentContextRecentNotes).toEqual([]);

        // 3. Log a note on Person B -> shows ONLY Person B's note
        comp.InlineNoteDraft = 'Note strictly for Person B';
        expect(await comp.OnSubmitInlineNote(new Event('submit'))).toBe(true);
        expect(comp.CurrentContextRecentNotes.length).toBe(1);
        expect(comp.CurrentContextRecentNotes[0].Text).toBe('Note strictly for Person B');

        // 4. Switch back to Person A with UPPERCASE UUID -> UUIDsEqual matches ONLY Person A's note
        comp.ActiveTabUrl = 'https://www.linkedin.com/in/person-a';
        comp.PageDossier = makePersonDossier(TEST_RECORD_ID_A.toUpperCase(), 'Alice Record');
        expect(comp.CurrentContextRecentNotes.length).toBe(1);
        expect(comp.CurrentContextRecentNotes[0].Text).toBe('Note strictly for Person A');

        // 5. Unmatched pages scope by normalized PageUrl and exclude matched-record notes
        comp.PageDossier = null;
        comp.ActiveTabUrl = 'https://acme.example.com/pricing/';
        comp.InlineNoteDraft = 'Pricing page observation';
        expect(await comp.OnSubmitInlineNote(new Event('submit'))).toBe(true);
        expect(comp.CurrentContextRecentNotes.length).toBe(1);
        expect(comp.CurrentContextRecentNotes[0].Text).toBe('Pricing page observation');

        comp.ActiveTabUrl = 'https://other.example.com/about';
        expect(comp.CurrentContextRecentNotes).toEqual([]);
        comp.ngOnDestroy();
    });

    it('Cycle 2 F-1: shipped Data Explorer ContextRules do not bypass CompanyWebsiteOrgProvider safeguards (box.com vs dropbox.com, mail.google.com, duplicate domains, and linkedin-person allowlist)', async () => {
        // Exact shipped ContextRules from metadata/app-agent-settings/.data-explorer-agent-settings.json
        const shippedDataExplorerContextRules = [
            {
                Key: 'common.organization.by-domain',
                SourceApp: '@mj-biz-apps/common',
                Name: 'Organization by Website Domain',
                Priority: 100,
                IsActive: true,
                UrlMatch: {
                    IncludePatterns: ['*://*/*'],
                    ExcludePatterns: ['*://*.linkedin.com/in/*'],
                },
                Extractor: {
                    DriverClass: 'StandardPageExtractor',
                    Selectors: {
                        HostnameRoot: { Source: 'hostname-root', Expression: 'hostname' },
                        OrgTitle: { Source: 'meta', Expression: 'og:site_name' },
                    },
                },
                EntityResolution: {
                    EntityName: 'MJ_BizApps_Common: Organizations',
                    FilterTemplate: "Website LIKE '%{{HostnameRoot}}%'",
                    FallbackFilterTemplate: "Name = '{{OrgTitle}}'",
                    MaxRows: 5,
                },
            },
            {
                Key: 'common.person.linkedin',
                SourceApp: '@mj-biz-apps/common',
                Name: 'Person by LinkedIn Profile URL',
                Priority: 10,
                IsActive: true,
                UrlMatch: {
                    IncludePatterns: ['*://*.linkedin.com/in/*'],
                },
                Extractor: {
                    DriverClass: 'LinkedInPageExtractor',
                },
                EntityResolution: {
                    EntityName: 'MJ_BizApps_Common: People',
                    FilterTemplate: "LinkedInURL LIKE '%/in/{{LinkedInHandle}}%'",
                    FallbackFilterTemplate: "FullName = '{{FullName}}'",
                    MaxRows: 5,
                },
            },
        ];

        const makeSiteSnap = (url: string, title: string): BrowserPageStateSnapshot => {
            const parsed = new URL(url);
            return {
                Url: url,
                Title: title,
                Hostname: parsed.hostname,
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: title,
                OpenGraph: { 'og:site_name': title },
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
        };

        let activeSnap = makeSiteSnap('https://box.com/', 'Box');
        const queriedOrgFilters: string[] = [];

        type OrgRow = { ID: string; Name: string; Website: string; WebsiteDomain: string };
        let orgDatabase: OrgRow[] = [
            {
                ID: 'org-dropbox-1',
                Name: 'Dropbox',
                Website: 'https://www.dropbox.com',
                WebsiteDomain: 'dropbox.com',
            },
            {
                ID: 'org-google-1',
                Name: 'Google',
                Website: 'https://google.com',
                WebsiteDomain: 'google.com',
            },
            {
                ID: 'org-acme-us',
                Name: 'Acme US',
                Website: 'https://acme.com',
                WebsiteDomain: 'acme.com',
            },
            {
                ID: 'org-acme-eu',
                Name: 'Acme Europe',
                Website: 'https://acme.com',
                WebsiteDomain: 'acme.com',
            },
        ];

        const installMocks = () => {
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [{ id: 44, active: true, windowId: 1, url: activeSnap.Url }]),
                    sendMessage: vi.fn(async () => activeSnap),
                },
                runtime: { onMessage: { addListener: vi.fn() } },
            });
            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: string, init?: RequestInit) => {
                    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                        variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                    };
                    const inputs = parsed.variables?.input ?? [];
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: inputs.map((inp) => {
                                    if (inp.EntityName === 'MJ: Applications') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        ID: 'app-data-explorer',
                                                        Name: 'Data Explorer',
                                                        AgentSettings: JSON.stringify({
                                                            BrowserExtension: {
                                                                ContextRules: shippedDataExplorerContextRules,
                                                            },
                                                        }),
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                    if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                                        const filter = String(inp.ExtraFilter ?? '');
                                        queriedOrgFilters.push(filter);
                                        const domainEq = /WebsiteDomain\s*=\s*'([^']+)'/i.exec(filter);
                                        if (domainEq) {
                                            const target = domainEq[1].toLowerCase();
                                            const matched = orgDatabase.filter(
                                                (o) => o.WebsiteDomain.toLowerCase() === target
                                            );
                                            return {
                                                Success: true,
                                                TotalRowCount: matched.length,
                                                Results: matched.map((o) => ({ Data: JSON.stringify(o) })),
                                            };
                                        }
                                        const likeMatch = /Website\s+LIKE\s+'%([^%']+)%'/i.exec(filter);
                                        if (likeMatch) {
                                            const needle = likeMatch[1].toLowerCase().replace(/^:\/\/|^\./, '');
                                            const matched = orgDatabase.filter((o) =>
                                                o.Website.toLowerCase().includes(needle)
                                            );
                                            return {
                                                Success: true,
                                                TotalRowCount: matched.length,
                                                Results: matched.map((o) => ({ Data: JSON.stringify(o) })),
                                            };
                                        }
                                        return { Success: true, TotalRowCount: 0, Results: [] };
                                    }
                                    return { Success: true, TotalRowCount: 0, Results: [] };
                                }),
                            },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } }
                    );
                })
            );
        };

        installMocks();
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';

        // 1. https://box.com with only Dropbox in DB MUST NOT bind Dropbox
        activeSnap = makeSiteSnap('https://box.com/', 'Box');
        queriedOrgFilters.length = 0;
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.MatchedRecordID).toBeNull();

        // 2. https://mail.google.com MUST NOT bind Google (webmail excluded)
        activeSnap = makeSiteSnap('https://mail.google.com/mail/u/0/#inbox', 'Gmail');
        queriedOrgFilters.length = 0;
        await comp.ScanActiveTab();
        expect(queriedOrgFilters).toEqual([]);
        expect(comp.PageDossier).toBeNull();

        // 3. Two organizations sharing acme.com MUST be reported as ambiguous, NOT arbitrarily bound
        activeSnap = makeSiteSnap('https://acme.com/', 'Acme');
        queriedOrgFilters.length = 0;
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.MatchedRecordID).toBeNull();
        expect(comp.PageDossier?.AmbiguousMatchCount).toBe(2);
        comp.ngOnDestroy();

        // 4. Brand allowlist ['linkedin-person'] MUST NOT run organization matching (even with a single unique org)
        orgDatabase = [
            {
                ID: 'org-unique-acme',
                Name: 'Acme Solo',
                Website: 'https://acme.com',
                WebsiteDomain: 'acme.com',
            },
        ];
        const winGlobals = window as unknown as SidePanelWindowGlobals;
        const prevBrand = winGlobals.__MJ_EXTENSION_BRAND_PROFILE__;
        const liComp = createComponent();
        winGlobals.__MJ_EXTENSION_BRAND_PROFILE__ = {
            ...liComp.BrandProfile,
            BrandSlug: 'linkedin-only-brand',
            BrandName: 'LinkedIn Only Companion',
            EnabledContextProviders: ['linkedin-person'],
        };
        try {
            liComp.ngOnInit();
            await vi.waitFor(() => expect(liComp.IsBootstrapped).toBe(true));
            liComp.IsSignedIn = true;
            liComp.IsProviderReady = true;
            liComp.ConnectedServerUrl = 'https://api.example.com/graphql';

            activeSnap = makeSiteSnap('https://acme.com/', 'Acme Solo');
            queriedOrgFilters.length = 0;
            await liComp.ScanActiveTab();
            expect(queriedOrgFilters).toEqual([]);
            expect(liComp.PageDossier).toBeNull();
            liComp.ngOnDestroy();
        } finally {
            winGlobals.__MJ_EXTENSION_BRAND_PROFILE__ = prevBrand;
        }
    });

    it('Cycle 2 F-2: sanitizes query/fragment tokens before durable Log Note and Inbox persistence and blocks Auth/MFA Inbox capture under EphemeralPayload mode', async () => {
        vi.useFakeTimers();
        try {
            const sessionStore: Record<string, unknown> = {};
            vi.stubGlobal('chrome', {
                storage: {
                    session: {
                        get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                            const out: Record<string, unknown> = {};
                            for (const k of keys) {
                                if (k in sessionStore) {
                                    out[k] = sessionStore[k];
                                }
                            }
                            cb(out);
                        }),
                        set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                            Object.assign(sessionStore, items);
                            cb?.();
                        }),
                    },
                    local: {
                        get: vi.fn((_k: string[], cb: (items: Record<string, unknown>) => void) => cb({})),
                        set: vi.fn((_items: Record<string, unknown>, cb?: () => void) => cb?.()),
                    },
                },
                runtime: { onMessage: { addListener: vi.fn() } },
            });

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
            expect(comp.RunPrivacyMode).toBe('EphemeralPayload');

            const mock = createMockAuthenticatedProvider();
            attachSignedInProvider(comp, mock.provider);

            // 1. Auth/MFA reset-password URL with query & fragment tokens
            const authUrl = 'https://app.example.com/reset-password?token=SECRET123#access_token=ABC';
            comp.ActiveTabUrl = authUrl;
            comp.PageSnapshot = {
                Url: authUrl,
                Title: 'Reset Password',
                Hostname: 'app.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: '',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: true,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };

            // Log Note stores ONLY normalized PageUrl (no query or fragment tokens in MJ: User Settings.Value)
            comp.InlineNoteDraft = 'Followed up on support ticket';
            expect(await comp.OnSubmitInlineNote(new Event('submit'))).toBe(true);
            const savedSetting = mock.createdEntities.find(
                (e) => e.EntityName === 'MJ: User Settings'
            )?.Entity;
            expect(savedSetting?.Value).toBeDefined();
            expect(savedSetting?.Value).toContain('https://app.example.com/reset-password');
            expect(savedSetting?.Value).not.toContain('SECRET123');
            expect(savedSetting?.Value).not.toContain('access_token');
            expect(savedSetting?.Value).not.toContain('ABC');

            // Inbox capture MUST be blocked on Auth/MFA screens with a clear hint
            expect(comp.HasCapturablePage).toBe(false);
            expect(comp.CanCaptureToInbox).toBe(false);
            expect(comp.InboxNoPageHint).toMatch(/sign-in|password reset|verification/i);
            expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);
            expect(Object.keys(sessionStore).length).toBe(0);

            // 2. Non-auth page with query & fragment tokens: strip BOTH before chrome.storage & MJ: User Notifications
            const dealUrl = 'https://app.example.com/deals/42?token=SECRET123#access_token=ABC';
            comp.ActiveTabUrl = dealUrl;
            comp.PageSnapshot = {
                ...comp.PageSnapshot,
                Url: dealUrl,
                Title: 'Enterprise Renewal Deal',
                IsAuthOrMfaScreen: false,
            };
            expect(comp.HasCapturablePage).toBe(true);
            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await Promise.resolve();
            await Promise.resolve();

            const serializedPending = JSON.stringify(sessionStore);
            expect(serializedPending).toContain('https://app.example.com/deals/42');
            expect(serializedPending).not.toContain('SECRET123');
            expect(serializedPending).not.toContain('access_token');
            expect(serializedPending).not.toContain('ABC');

            await vi.advanceTimersByTimeAsync(10_500);
            const dealNotification = mock.createdEntities.find(
                (e) => e.EntityName === 'MJ: User Notifications'
            )?.Entity;
            expect(dealNotification).toBeDefined();
            expect(dealNotification?.Message).toContain('https://app.example.com/deals/42');
            expect(dealNotification?.Message).not.toContain('SECRET123');
            expect(dealNotification?.Message).not.toContain('access_token');
            expect(dealNotification?.Message).not.toContain('ABC');
            expect(dealNotification?.ResourceConfiguration).toContain('https://app.example.com/deals/42');
            expect(dealNotification?.ResourceConfiguration).not.toContain('SECRET123');
            expect(dealNotification?.ResourceConfiguration).not.toContain('access_token');
            expect(dealNotification?.ResourceConfiguration).not.toContain('ABC');

            // 3. Gmail thread deep link preserves safe #inbox/... route fragment while stripping query secrets;
            //    unsafe OAuth fragment on Gmail is still stripped.
            const gmailSafeUrl = 'https://mail.google.com/mail/u/0/?authuser=0&token=SECRET123#inbox/FMfcgzGtw123';
            comp.ActiveTabUrl = gmailSafeUrl;
            comp.PageSnapshot = {
                ...comp.PageSnapshot,
                Url: gmailSafeUrl,
                Hostname: 'mail.google.com',
                Title: 'Q4 Renewal Thread',
                IsAuthOrMfaScreen: false,
            };
            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(10_500);
            const notifications = mock.createdEntities
                .filter((e) => e.EntityName === 'MJ: User Notifications')
                .map((e) => e.Entity);
            const gmailNotif = notifications[notifications.length - 1];
            expect(gmailNotif?.Message).toContain('https://mail.google.com/mail/u/0/#inbox/FMfcgzGtw123');
            expect(gmailNotif?.Message).not.toContain('SECRET123');
            expect(gmailNotif?.ResourceConfiguration).toContain(
                'https://mail.google.com/mail/u/0/#inbox/FMfcgzGtw123'
            );
            expect(gmailNotif?.ResourceConfiguration).not.toContain('SECRET123');

            const gmailUnsafeFragUrl = 'https://mail.google.com/mail/u/0/?token=SECRET123#access_token=ABC';
            comp.ActiveTabUrl = gmailUnsafeFragUrl;
            comp.PageSnapshot = {
                ...comp.PageSnapshot,
                Url: gmailUnsafeFragUrl,
                Hostname: 'mail.google.com',
                Title: 'Gmail OAuth Callback',
                IsAuthOrMfaScreen: false,
            };
            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(10_500);
            const allNotifs = mock.createdEntities
                .filter((e) => e.EntityName === 'MJ: User Notifications')
                .map((e) => e.Entity);
            const gmailUnsafeNotif = allNotifs[allNotifs.length - 1];
            expect(gmailUnsafeNotif?.Message).not.toContain('SECRET123');
            expect(gmailUnsafeNotif?.Message).not.toContain('access_token');
            expect(gmailUnsafeNotif?.ResourceConfiguration).not.toContain('SECRET123');
            expect(gmailUnsafeNotif?.ResourceConfiguration).not.toContain('access_token');

            comp.ngOnDestroy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Cycle 2 F-4: preserves colliding ActionKeys across providers, does not hide third-party save/log-note actions, and scopes ExecutingProviderActionKey by composite key', async () => {
        let resolveAlphaOpen!: () => void;
        const alphaOpenPromise = new Promise<void>((resolve) => {
            resolveAlphaOpen = resolve;
        });
        const executedLog: string[] = [];

        class ThirdPartyAlphaProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'third-party-alpha';
            public readonly OpenAppSlug = 'third-party-alpha';
            public readonly FriendlyName = 'Third-Party Alpha';
            public readonly FriendlyDescription = 'Alpha CRM actions';
            public readonly DisplayName = 'Third-Party Alpha';
            public readonly Priority = 12;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
            public override GetUrlPatterns(): string[] {
                return ['*://*.linkedin.com/in/*'];
            }
            public override GetQuickActions(): ExtensionQuickAction[] {
                return [
                    {
                        ActionKey: 'open',
                        Label: 'Open in Alpha',
                        Icon: 'fa-solid fa-up-right-from-square',
                        Tone: 'Secondary',
                        Execute: async () => {
                            executedLog.push('alpha:open:start');
                            await alphaOpenPromise;
                            executedLog.push('alpha:open:done');
                        },
                    },
                    {
                        ActionKey: 'save',
                        Label: 'Save to Alpha',
                        Icon: 'fa-solid fa-bookmark',
                        Tone: 'Secondary',
                        Execute: () => {
                            executedLog.push('alpha:save');
                        },
                    },
                    {
                        ActionKey: 'log-note',
                        Label: 'Log Note in Alpha',
                        Icon: 'fa-solid fa-pen',
                        Tone: 'Secondary',
                        Execute: () => {
                            executedLog.push('alpha:log-note');
                        },
                    },
                ];
            }
        }

        class ThirdPartyBetaProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'third-party-beta';
            public readonly OpenAppSlug = 'third-party-beta';
            public readonly FriendlyName = 'Third-Party Beta';
            public readonly FriendlyDescription = 'Beta CRM actions';
            public readonly DisplayName = 'Third-Party Beta';
            public readonly Priority = 14;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
            public override GetUrlPatterns(): string[] {
                return ['*://*.linkedin.com/in/*'];
            }
            public override GetQuickActions(): ExtensionQuickAction[] {
                return [
                    {
                        ActionKey: 'open',
                        Label: 'Open in Beta',
                        Icon: 'fa-solid fa-up-right-from-square',
                        Tone: 'Secondary',
                        Execute: () => {
                            executedLog.push('beta:open');
                        },
                    },
                ];
            }
        }

        const registry = ExtensionContextProviderRegistry.Instance;
        registry.RegisterProvider(new ThirdPartyAlphaProvider());
        registry.RegisterProvider(new ThirdPartyBetaProvider());

        const liUrl = 'https://www.linkedin.com/in/henri-dubois';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'Henri Dubois - Master Affineur | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Henri Dubois',
            OpenGraph: { 'og:title': 'Henri Dubois - Master Affineur | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 52, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(async () => liSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        await comp.ScanActiveTab();
        // Simulate a matched LinkedIn person so LinkedInPersonContextProvider also contributes its native actions
        comp.PageDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: '',
            SearchQuery: 'Henri Dubois',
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
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();

        const visible = comp.VisibleProviderQuickActions;
        const alphaOpen = visible.find(
            (a) => a.ProviderKey === 'third-party-alpha' && a.ActionKey === 'open'
        );
        const betaOpen = visible.find(
            (a) => a.ProviderKey === 'third-party-beta' && a.ActionKey === 'open'
        );
        const alphaSave = visible.find(
            (a) => a.ProviderKey === 'third-party-alpha' && a.ActionKey === 'save'
        );
        const alphaLogNote = visible.find(
            (a) => a.ProviderKey === 'third-party-alpha' && a.ActionKey === 'log-note'
        );
        const linkedInNativeSave = visible.find(
            (a) => a.ProviderKey === 'linkedin-person' && a.ActionKey === 'save'
        );
        const linkedInNativeLogNote = visible.find(
            (a) => a.ProviderKey === 'linkedin-person' && a.ActionKey === 'log-note'
        );

        expect(alphaOpen?.Label).toBe('Open in Alpha');
        expect(betaOpen?.Label).toBe('Open in Beta');
        expect(alphaSave?.Label).toBe('Save to Alpha');
        expect(alphaLogNote?.Label).toBe('Log Note in Alpha');
        // Built-in LinkedIn hero-native buttons remain suppressed
        expect(linkedInNativeSave).toBeUndefined();
        expect(linkedInNativeLogNote).toBeUndefined();

        // Composite keys differ for colliding ActionKeys
        expect(comp.GetProviderQuickActionKey(alphaOpen!)).toBe('third-party-alpha::open');
        expect(comp.GetProviderQuickActionKey(betaOpen!)).toBe('third-party-beta::open');

        // Executing alpha's 'open' guards alpha's composite key without matching beta's composite key
        const alphaExecPromise = comp.OnExecuteProviderQuickAction(alphaOpen!);
        expect(comp.ExecutingProviderActionKey).toBe('third-party-alpha::open');
        expect(comp.ExecutingProviderActionKey === comp.GetProviderQuickActionKey(betaOpen!)).toBe(
            false
        );
        // Re-entrancy guard still blocks duplicate trigger of alpha's own 'open'
        expect(await comp.OnExecuteProviderQuickAction(alphaOpen!)).toBe(false);

        resolveAlphaOpen();
        expect(await alphaExecPromise).toBe(true);
        expect(comp.ExecutingProviderActionKey).toBeNull();
        expect(await comp.OnExecuteProviderQuickAction(betaOpen!)).toBe(true);
        expect(executedLog).toEqual(['alpha:open:start', 'alpha:open:done', 'beta:open']);

        comp.ngOnDestroy();
    });

    it('Cycle 3 F-2: Connected Apps toggle-off and brand EnabledContextProviders allowlist gate non-Common metadata ContextRules (e.g. @mj-biz-apps/sales) and fail-closed on unrecognized SourceApp under allowlist', async () => {
        const siteUrl = 'https://acme-widgets.example.com/pricing';
        const siteSnap: BrowserPageStateSnapshot = {
            Url: siteUrl,
            Title: 'Acme Widgets — Pricing',
            Hostname: 'acme-widgets.example.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Acme Widgets enterprise plans',
            OpenGraph: { 'og:site_name': 'Acme Widgets' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        const queriedEntities: string[] = [];
        const stubFetch = () =>
            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: string, init?: RequestInit) => {
                    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                        variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                    };
                    const inputs = parsed.variables?.input ?? [];
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: inputs.map((inp) => {
                                    queriedEntities.push(inp.EntityName);
                                    if (inp.EntityName === 'MJ: Applications') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 2,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        ID: 'app-sales',
                                                        Name: 'Sales',
                                                        AgentSettings: JSON.stringify({
                                                            BrowserExtension: {
                                                                ContextRules: [
                                                                    {
                                                                        Key: 'sales.account.by-domain',
                                                                        SourceApp: '@mj-biz-apps/sales',
                                                                        Name: 'Sales Account by Domain',
                                                                        Priority: 5,
                                                                        IsActive: true,
                                                                        UrlMatch: {
                                                                            IncludePatterns: ['*://*/*'],
                                                                        },
                                                                        Extractor: {
                                                                            DriverClass: 'StandardPageExtractor',
                                                                        },
                                                                        EntityResolution: {
                                                                            EntityName: 'MJ_BizApps_Sales: Sales Accounts',
                                                                            FilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
                                                                        },
                                                                    },
                                                                ],
                                                            },
                                                        }),
                                                    }),
                                                },
                                                {
                                                    Data: JSON.stringify({
                                                        ID: 'app-acme-erp',
                                                        Name: 'Acme ERP',
                                                        AgentSettings: JSON.stringify({
                                                            BrowserExtension: {
                                                                ContextRules: [
                                                                    {
                                                                        Key: 'erp.vendor.by-domain',
                                                                        SourceApp: 'acme-erp',
                                                                        Name: 'ERP Vendor by Domain',
                                                                        Priority: 8,
                                                                        IsActive: true,
                                                                        UrlMatch: {
                                                                            IncludePatterns: ['*://*/*'],
                                                                        },
                                                                        Extractor: {
                                                                            DriverClass: 'StandardPageExtractor',
                                                                        },
                                                                        EntityResolution: {
                                                                            EntityName: 'AcmeERP: Vendors',
                                                                            FilterTemplate: "Domain = '{{HostnameRoot}}'",
                                                                        },
                                                                    },
                                                                ],
                                                            },
                                                        }),
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                    if (inp.EntityName === 'MJ_BizApps_Sales: Sales Accounts') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        ID: 'sales-acct-1',
                                                        Name: 'Acme Widgets Sales Account',
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                    if (inp.EntityName === 'AcmeERP: Vendors') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        ID: 'erp-vendor-1',
                                                        Name: 'Acme Widgets Vendor',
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
                })
            );

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 61, active: true, windowId: 1, url: siteUrl }]),
                sendMessage: vi.fn(async () => siteSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });
        stubFetch();

        // Scenario A: User toggles Sales & Deals OFF -> @mj-biz-apps/sales rule MUST NOT query Sales Accounts
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';

        // Initial scan loads dynamic rules while Sales & Deals is ON
        await comp.ScanActiveTab();
        expect(queriedEntities).toContain('MJ_BizApps_Sales: Sales Accounts');
        expect(comp.PageDossier?.MatchedEntityName).toBe('MJ_BizApps_Sales: Sales Accounts');

        // Turn OFF Sales & Deals in Connected Apps
        const salesApp = comp.ConnectedApps.find((a) => a.Key === 'bizapps-sales');
        expect(salesApp).toBeDefined();
        comp.OnToggleConnectedApp('bizapps-sales');
        expect(salesApp!.Enabled).toBe(false);

        queriedEntities.length = 0;
        await comp.ScanActiveTab();
        expect(queriedEntities).not.toContain('MJ_BizApps_Sales: Sales Accounts');
        // Without a brand allowlist, unrecognized third-party app (acme-erp) still works
        expect(queriedEntities).toContain('AcmeERP: Vendors');
        comp.ngOnDestroy();

        // Scenario B: Brand EnabledContextProviders allowlist excludes both bizapps-sales and acme-erp
        const win = window as unknown as {
            __MJ_EXTENSION_BRAND_PROFILE__?: Partial<ExtensionBrandProfile>;
        };
        win.__MJ_EXTENSION_BRAND_PROFILE__ = {
            EnabledContextProviders: ['bizapps-common'],
        };
        queriedEntities.length = 0;
        const allowlistComp = createComponent();
        allowlistComp.ngOnInit();
        await vi.waitFor(() => expect(allowlistComp.IsBootstrapped).toBe(true));
        allowlistComp.IsSignedIn = true;
        allowlistComp.IsProviderReady = true;
        allowlistComp.ConnectedServerUrl = 'https://api.example.com/graphql';

        await allowlistComp.ScanActiveTab();
        expect(queriedEntities).toContain('MJ: Applications');
        expect(queriedEntities).not.toContain('MJ_BizApps_Sales: Sales Accounts');
        expect(queriedEntities).not.toContain('AcmeERP: Vendors');
        allowlistComp.ngOnDestroy();

        // Scenario C: Brand allowlist explicitly includes 'acme-erp' -> acme-erp allowed, bizapps-sales still excluded
        win.__MJ_EXTENSION_BRAND_PROFILE__ = {
            EnabledContextProviders: ['bizapps-common', 'acme-erp'],
        };
        queriedEntities.length = 0;
        const explicitErpComp = createComponent();
        explicitErpComp.ngOnInit();
        await vi.waitFor(() => expect(explicitErpComp.IsBootstrapped).toBe(true));
        explicitErpComp.IsSignedIn = true;
        explicitErpComp.IsProviderReady = true;
        explicitErpComp.ConnectedServerUrl = 'https://api.example.com/graphql';

        await explicitErpComp.ScanActiveTab();
        expect(queriedEntities).not.toContain('MJ_BizApps_Sales: Sales Accounts');
        expect(queriedEntities).toContain('AcmeERP: Vendors');
        explicitErpComp.ngOnDestroy();
        delete win.__MJ_EXTENSION_BRAND_PROFILE__;
    });

    it('Cycle 3 F-3: formats ISO subscription EndDate in UTC and numeric Deal Amount as currency in SidePanel facet cards', async () => {
        const orgUrl = 'https://fromageriesaintclair.fr/members';
        const orgSnap: BrowserPageStateSnapshot = {
            Url: orgUrl,
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Fromagerie Saint-Clair SAS',
            OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 62, active: true, windowId: 1, url: orgUrl }]),
                sendMessage: vi.fn(async () => orgSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'org-sub-1',
                                                    Name: 'Fromagerie Saint-Clair',
                                                    WebsiteDomain: 'fromageriesaintclair.fr',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Orders: Subscriptions') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'sub-99',
                                                    Product: 'Enterprise Guild Membership',
                                                    EndDate: '2027-01-31T00:00:00.000Z',
                                                    Status: 'Active',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Sales: Deals') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'deal-99',
                                                    Name: 'Annual Cheese Export Deal',
                                                    PipelineStage: 'Proposal',
                                                    Amount: 45000,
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';

        await comp.ScanActiveTab();

        const subsGroup = comp.PageDossier?.Facets.find(
            (g) => g.Header === 'Subscriptions & Renewal Health'
        );
        const dealsGroup = comp.PageDossier?.Facets.find((g) => g.Header === 'Deals');

        expect(subsGroup?.Items[0]?.Subtitle).toBe('Jan 31, 2027');
        expect(subsGroup?.Items[0]?.Subtitle).not.toContain('2027-01-31T00:00:00.000Z');
        expect(dealsGroup?.Items[0]?.Badge).toBe('$45,000');
        expect(dealsGroup?.Items[0]?.Badge).not.toBe('45000');

        comp.ngOnDestroy();
    });

    it('Cycle 3 F-4: strips Gmail #search/<terms> from stored draft and MJ: User Notifications under EphemeralPayload while rewriting valid thread IDs to #all/<threadId>', async () => {
        vi.useFakeTimers();
        const storedState: Record<string, unknown> = {};
        const savedNotifications: Array<{ Message: string; ResourceConfiguration: string }> = [];

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => []),
                sendMessage: vi.fn(async () => null),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: {
                local: {
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        Object.assign(storedState, items);
                        cb?.();
                    }),
                    get: vi.fn((keys: string[], cb: (res: Record<string, unknown>) => void) => {
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in storedState) {
                                out[k] = storedState[k];
                            }
                        }
                        cb(out);
                    }),
                },
            },
        });

        const fakeProvider = {
            GetEntityObject: vi.fn(async () => {
                const rec: Record<string, unknown> = {
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedNotifications.push({
                            Message: String(rec['Message'] ?? ''),
                            ResourceConfiguration: String(rec['ResourceConfiguration'] ?? ''),
                        });
                        return true;
                    }),
                };
                return rec;
            }),
        };

        const comp = createComponent();
        try {
            comp.ngOnInit();
            await vi.advanceTimersByTimeAsync(50);
            expect(comp.IsBootstrapped).toBe(true);
            comp.IsSignedIn = true;
            comp.IsProviderReady = true;
            comp.RunPrivacyMode = 'EphemeralPayload';
            comp.GraphQLProvider = fakeProvider as unknown as typeof comp.GraphQLProvider;
            comp.CurrentUser = { ID: 'user-f4-1', Name: 'Amith', Email: 'amith@example.com' } as unknown as typeof comp.CurrentUser;

            // Case 1: Thread opened from Gmail search -> rewrites to #all/<threadId> with search term completely absent
            const searchThreadUrl = 'https://mail.google.com/mail/u/0/?authuser=0#search/layoffs/FMfcgzQXabc';
            comp.ActiveTabUrl = searchThreadUrl;
            comp.ActiveHostLabel = 'mail.google.com';
            comp.PageSnapshot = {
                Url: searchThreadUrl,
                Title: 'Q4 Org Planning — Gmail',
                Hostname: 'mail.google.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Planning notes',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };

            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(0);
            expect(Array.isArray(storedState['mj_ext_pending_inbox_captures'])).toBe(true);
            const storedDrafts1 = JSON.stringify(storedState);
            expect(storedDrafts1).not.toContain('layoffs');
            expect(storedDrafts1).toContain('https://mail.google.com/mail/u/0/#all/FMfcgzQXabc');

            await vi.advanceTimersByTimeAsync(10_500);
            expect(savedNotifications.length).toBe(1);
            expect(savedNotifications[0].Message).not.toContain('layoffs');
            expect(savedNotifications[0].ResourceConfiguration).not.toContain('layoffs');
            expect(savedNotifications[0].Message).toContain('https://mail.google.com/mail/u/0/#all/FMfcgzQXabc');
            expect(savedNotifications[0].ResourceConfiguration).toContain(
                'https://mail.google.com/mail/u/0/#all/FMfcgzQXabc'
            );

            // Case 2: Gmail search results page without valid thread ID (including pagination /p2) -> strips hash completely
            const searchListUrl = 'https://mail.google.com/mail/u/0/#search/secret-acquisition/p2';
            comp.ActiveTabUrl = searchListUrl;
            comp.PageSnapshot = {
                ...comp.PageSnapshot,
                Url: searchListUrl,
                Title: 'Search results — Gmail',
            };
            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(0);
            const pending2 = storedState['mj_ext_pending_inbox_captures'] as unknown[] | undefined;
            expect(Array.isArray(pending2) && pending2.length > 0).toBe(true);
            const storedDrafts2 = JSON.stringify(storedState);
            expect(storedDrafts2).not.toContain('secret-acquisition');
            expect(storedDrafts2).not.toContain('#search');

            await vi.advanceTimersByTimeAsync(10_500);
            expect(savedNotifications.length).toBe(2);
            expect(savedNotifications[1].Message).not.toContain('secret-acquisition');
            expect(savedNotifications[1].ResourceConfiguration).not.toContain('secret-acquisition');
            expect(savedNotifications[1].ResourceConfiguration).toContain(
                '"SourceUrl":"https://mail.google.com/mail/u/0/"'
            );
        } finally {
            comp.ngOnDestroy();
            vi.useRealTimers();
        }
    });

    it('Cycle 4 F-1: formats real CurrencyID-only Deals as grouped numbers without $ across both engine and dynamic-facet paths while keeping USD fallback for null CurrencyID', async () => {
        const eurCurrencyId = 'a1b2c3d4-1111-4222-8333-444444444444';
        const orgUrl = 'https://fromageriesaintclair.fr/deals';
        const orgSnap: BrowserPageStateSnapshot = {
            Url: orgUrl,
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Fromagerie Saint-Clair SAS',
            OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 71, active: true, windowId: 1, url: orgUrl }]),
                sendMessage: vi.fn(async () => orgSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-data-explorer',
                                                    Name: 'Data Explorer',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            EntityFacets: [
                                                                {
                                                                    Key: 'sales.active-deals',
                                                                    AnchorEntityName:
                                                                        'MJ_BizApps_Common: Organizations',
                                                                    ApplicationName: 'CRM / Sales',
                                                                    Title: 'Active Opportunities & Deals',
                                                                    TitleField: 'Name',
                                                                    SubtitleField: 'PipelineStage',
                                                                    BadgeField: 'Amount',
                                                                    Query: {
                                                                        EntityName: 'Deals',
                                                                        FilterTemplate:
                                                                            "AccountID = '{{AnchorRecordID}}'",
                                                                    },
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'org-currency-sidepanel-1',
                                                    Name: 'Fromagerie Saint-Clair',
                                                    WebsiteDomain: 'fromageriesaintclair.fr',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Sales: Deals') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 2,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'deal-engine-eur',
                                                    Name: 'EU Wholesale Contract',
                                                    PipelineStage: 'Proposal',
                                                    Amount: 45000,
                                                    CurrencyID: eurCurrencyId,
                                                }),
                                            },
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'deal-engine-usd-null',
                                                    Name: 'US Default Contract',
                                                    PipelineStage: 'Qualification',
                                                    Amount: 12500,
                                                    CurrencyID: null,
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'Deals') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 2,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'deal-dyn-eur',
                                                    Name: 'Lyon Catering Renewal',
                                                    PipelineStage: 'Negotiation',
                                                    Amount: 68000,
                                                    CurrencyID: eurCurrencyId,
                                                }),
                                            },
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'deal-dyn-usd-null',
                                                    Name: 'US Expansion',
                                                    PipelineStage: 'Proposal',
                                                    Amount: 15000,
                                                    CurrencyID: null,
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';

        await comp.ScanActiveTab();

        const engineDealsGroup = comp.VisibleDossierFacets.find((g) => g.Header === 'Deals');
        expect(engineDealsGroup?.Items.length).toBe(2);
        expect(engineDealsGroup?.Items[0]?.Badge).toBe('45,000');
        expect(engineDealsGroup?.Items[0]?.Badge).not.toContain('$');
        expect(engineDealsGroup?.Items[1]?.Badge).toBe('$12,500');

        const dynamicDealsGroup = comp.VisibleDossierFacets.find(
            (g) => g.Header === 'Active Opportunities & Deals'
        );
        expect(dynamicDealsGroup?.Items.length).toBe(2);
        expect(dynamicDealsGroup?.Items[0]?.Badge).toBe('68,000');
        expect(dynamicDealsGroup?.Items[0]?.Badge).not.toContain('$');
        expect(dynamicDealsGroup?.Items[1]?.Badge).toBe('$15,000');

        comp.ngOnDestroy();
    });

    it('Cycle 4 F-2: enforces brand EnabledContextProviders allowlist and Connected Apps toggles on dynamic EntityFacets (Tasks, third-party) and removes facet QuickActions when owning app is toggled off', async () => {
        const orgUrl = 'https://fromageriesaintclair.fr/overview';
        const orgSnap: BrowserPageStateSnapshot = {
            Url: orgUrl,
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Fromagerie Saint-Clair SAS',
            OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        const queriedEntities: string[] = [];
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 72, active: true, windowId: 1, url: orgUrl }]),
                sendMessage: vi.fn(async () => orgSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                queriedEntities.push(inp.EntityName);
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 2,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-data-explorer',
                                                    Name: 'Data Explorer',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            EntityFacets: [
                                                                {
                                                                    Key: 'sales.active-deals',
                                                                    AnchorEntityName:
                                                                        'MJ_BizApps_Common: Organizations',
                                                                    ApplicationName: 'CRM / Sales',
                                                                    Title: 'Active Opportunities & Deals',
                                                                    Query: {
                                                                        EntityName: 'Deals',
                                                                        FilterTemplate:
                                                                            "AccountID = '{{AnchorRecordID}}'",
                                                                    },
                                                                    QuickActions: [
                                                                        {
                                                                            Label: 'Create Deal Opportunity',
                                                                            Kind: 'agent-prompt',
                                                                            Target: 'Create a Deal for {{DisplayName}} ({{AnchorRecordID}})',
                                                                        },
                                                                    ],
                                                                },
                                                                {
                                                                    Key: 'tasks.open-followups',
                                                                    AnchorEntityName:
                                                                        'MJ_BizApps_Common: Organizations',
                                                                    ApplicationName: 'Tasks & Actions',
                                                                    Title: 'Open Follow-Up Tasks',
                                                                    Query: {
                                                                        EntityName: 'MJ: Tasks',
                                                                        FilterTemplate:
                                                                            "ParentID = '{{AnchorRecordID}}'",
                                                                    },
                                                                    QuickActions: [
                                                                        {
                                                                            Label: 'Create Follow-Up Task',
                                                                            Kind: 'agent-prompt',
                                                                            Target: 'Create a task for {{DisplayName}}',
                                                                        },
                                                                    ],
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-acme-erp',
                                                    Name: 'Acme ERP',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            EntityFacets: [
                                                                {
                                                                    Key: 'erp.open-invoices',
                                                                    SourceApp: 'acme-erp',
                                                                    AnchorEntityName:
                                                                        'MJ_BizApps_Common: Organizations',
                                                                    ApplicationName: 'Acme ERP',
                                                                    Title: 'Open ERP Invoices',
                                                                    Query: {
                                                                        EntityName: 'AcmeERP: Invoices',
                                                                        FilterTemplate:
                                                                            "AccountID = '{{AnchorRecordID}}'",
                                                                    },
                                                                    QuickActions: [
                                                                        {
                                                                            Label: 'Issue ERP Invoice',
                                                                            Kind: 'agent-prompt',
                                                                            Target: 'Issue invoice for {{DisplayName}}',
                                                                        },
                                                                    ],
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'org-f2-1',
                                                    Name: 'Fromagerie Saint-Clair',
                                                    WebsiteDomain: 'fromageriesaintclair.fr',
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
                                                    ID: 'deal-f2-1',
                                                    Name: 'Q2 Cheese Contract',
                                                    Status: 'Proposal',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ: Tasks') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'task-f2-1',
                                                    Name: 'Send tasting samples',
                                                    Status: 'Open',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'AcmeERP: Invoices') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'inv-f2-1',
                                                    Name: 'INV-2026-409',
                                                    Status: 'Unpaid',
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
            })
        );

        const win = window as unknown as {
            __MJ_EXTENSION_BRAND_PROFILE__?: Partial<ExtensionBrandProfile>;
        };

        try {
            // Case 1: Brand allowlist ['bizapps-common'] blocks shipped Tasks facet, Sales facet, and unrecognized third-party ERP facet (Stage 2 query, Overview, RelatedFacets, AND QuickActions!)
            win.__MJ_EXTENSION_BRAND_PROFILE__ = {
                EnabledContextProviders: ['bizapps-common'],
            };
            const allowlistComp = createComponent();
            allowlistComp.ngOnInit();
            await vi.waitFor(() => expect(allowlistComp.IsBootstrapped).toBe(true));
            allowlistComp.IsSignedIn = true;
            allowlistComp.IsProviderReady = true;
            allowlistComp.ConnectedServerUrl = 'https://api.example.com/graphql';

            await allowlistComp.ScanActiveTab();
            expect(queriedEntities).toContain('MJ_BizApps_Common: Organizations');
            expect(queriedEntities).not.toContain('MJ: Tasks');
            expect(queriedEntities).not.toContain('Deals');
            expect(queriedEntities).not.toContain('AcmeERP: Invoices');
            expect(allowlistComp.VisibleDossierFacets.map((f) => f.Header)).not.toContain(
                'Open Follow-Up Tasks'
            );
            expect(allowlistComp.VisibleDossierFacets.map((f) => f.Header)).not.toContain(
                'Open ERP Invoices'
            );
            const allowlistMatchedCtx = allowlistComp.AgentAppContext.AdditionalContext?.[
                `Matched${allowlistComp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`
            ] as { RelatedFacets?: Array<{ Header: string }> } | undefined;
            expect((allowlistMatchedCtx?.RelatedFacets ?? []).map((f) => f.Header)).not.toContain(
                'Open Follow-Up Tasks'
            );
            expect((allowlistMatchedCtx?.RelatedFacets ?? []).map((f) => f.Header)).not.toContain(
                'Open ERP Invoices'
            );
            expect(allowlistComp.ContextualQuickActions.map((a) => a.Label)).not.toContain(
                'Create Follow-Up Task'
            );
            expect(allowlistComp.ContextualQuickActions.map((a) => a.Label)).not.toContain(
                'Create Deal Opportunity'
            );
            expect(allowlistComp.ContextualQuickActions.map((a) => a.Label)).not.toContain(
                'Issue ERP Invoice'
            );
            allowlistComp.ngOnDestroy();

            // Case 2: Brand allowlist explicitly includes 'acme-erp' -> third-party ERP facet allowed, Tasks & Sales still blocked
            win.__MJ_EXTENSION_BRAND_PROFILE__ = {
                EnabledContextProviders: ['bizapps-common', 'acme-erp'],
            };
            queriedEntities.length = 0;
            const erpAllowedComp = createComponent();
            erpAllowedComp.ngOnInit();
            await vi.waitFor(() => expect(erpAllowedComp.IsBootstrapped).toBe(true));
            erpAllowedComp.IsSignedIn = true;
            erpAllowedComp.IsProviderReady = true;
            erpAllowedComp.ConnectedServerUrl = 'https://api.example.com/graphql';

            await erpAllowedComp.ScanActiveTab();
            expect(queriedEntities).toContain('AcmeERP: Invoices');
            expect(queriedEntities).not.toContain('MJ: Tasks');
            expect(queriedEntities).not.toContain('Deals');
            expect(erpAllowedComp.VisibleDossierFacets.map((f) => f.Header)).toContain(
                'Open ERP Invoices'
            );
            expect(erpAllowedComp.ContextualQuickActions.map((a) => a.Label)).toContain(
                'Issue ERP Invoice'
            );
            expect(erpAllowedComp.ContextualQuickActions.map((a) => a.Label)).not.toContain(
                'Create Follow-Up Task'
            );
            erpAllowedComp.ngOnDestroy();

            // Case 3: No brand allowlist -> Tasks, ERP, and Sales facets all load; toggling Sales & Deals OFF immediately removes Sales facet AND its QuickActions from Guide!
            delete win.__MJ_EXTENSION_BRAND_PROFILE__;
            queriedEntities.length = 0;
            const unrestrictedComp = createComponent();
            unrestrictedComp.ngOnInit();
            await vi.waitFor(() => expect(unrestrictedComp.IsBootstrapped).toBe(true));
            unrestrictedComp.IsSignedIn = true;
            unrestrictedComp.IsProviderReady = true;
            unrestrictedComp.ConnectedServerUrl = 'https://api.example.com/graphql';

            await unrestrictedComp.ScanActiveTab();
            expect(queriedEntities).toContain('MJ: Tasks');
            expect(queriedEntities).toContain('AcmeERP: Invoices');
            expect(queriedEntities).toContain('Deals');
            expect(unrestrictedComp.VisibleDossierFacets.map((f) => f.Header)).toContain(
                'Open Follow-Up Tasks'
            );
            expect(unrestrictedComp.VisibleDossierFacets.map((f) => f.Header)).toContain(
                'Open ERP Invoices'
            );
            expect(unrestrictedComp.VisibleDossierFacets.map((f) => f.Header)).toContain(
                'Active Opportunities & Deals'
            );
            expect(unrestrictedComp.ContextualQuickActions.map((a) => a.Label)).toContain(
                'Create Deal Opportunity'
            );
            expect(unrestrictedComp.ContextualQuickActions.map((a) => a.Label)).toContain(
                'Create Follow-Up Task'
            );

            // Toggle Sales & Deals OFF -> Sales facet QuickActions disappear immediately and Deals is no longer queried
            queriedEntities.length = 0;
            unrestrictedComp.OnToggleConnectedApp('bizapps-sales');
            expect(unrestrictedComp.ContextualQuickActions.map((a) => a.Label)).not.toContain(
                'Create Deal Opportunity'
            );
            expect(unrestrictedComp.VisibleDossierFacets.map((f) => f.Header)).not.toContain(
                'Active Opportunities & Deals'
            );
            // Tasks & ERP remain active when only Sales & Deals is turned off
            expect(unrestrictedComp.ContextualQuickActions.map((a) => a.Label)).toContain(
                'Create Follow-Up Task'
            );

            await unrestrictedComp.ScanActiveTab();
            expect(queriedEntities).not.toContain('Deals');
            expect(queriedEntities).toContain('MJ: Tasks');
            expect(queriedEntities).toContain('AcmeERP: Invoices');
            expect(unrestrictedComp.ContextualQuickActions.map((a) => a.Label)).not.toContain(
                'Create Deal Opportunity'
            );
            unrestrictedComp.ngOnDestroy();
        } finally {
            delete win.__MJ_EXTENSION_BRAND_PROFILE__;
        }
    });

    it('Cycle 8 F-3: gates metadata AgentPromptInstructions and Playbooks by Connected Apps toggles and Brand EnabledContextProviders allowlist', async () => {
        const liUrl = 'https://www.linkedin.com/in/henri-dubois';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'Henri Dubois | LinkedIn',
            Hostname: 'www.linkedin.com',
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
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 83, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(async () => liSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 2,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-sales-f3',
                                                    Name: 'BizApps Sales',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            AgentPromptInstructions:
                                                                'SALES_SECRET_INSTRUCTION: Always inspect open deals first.',
                                                            Playbooks: [
                                                                {
                                                                    Id: 'pb-sales-qualify',
                                                                    Name: 'Sales Deal Qualification Guide',
                                                                    Description: 'Qualify LinkedIn prospects',
                                                                    UrlPatterns: ['*linkedin.com*'],
                                                                    Steps: [
                                                                        {
                                                                            StepId: 's1',
                                                                            Instruction: 'Review profile',
                                                                            TargetSelector: 'h1',
                                                                        },
                                                                    ],
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-common-f3',
                                                    Name: 'BizApps Common',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            AgentPromptInstructions:
                                                                'COMMON_CONTACT_INSTRUCTION: Verify organization links.',
                                                            Playbooks: [
                                                                {
                                                                    Id: 'pb-common-verify',
                                                                    Name: 'Common Contact Verification Guide',
                                                                    Description: 'Verify contact details',
                                                                    UrlPatterns: ['*linkedin.com*'],
                                                                    Steps: [
                                                                        {
                                                                            StepId: 'c1',
                                                                            Instruction: 'Check title',
                                                                            TargetSelector: 'h1',
                                                                        },
                                                                    ],
                                                                },
                                                            ],
                                                        },
                                                    }),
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
            })
        );

        const win = window as unknown as SidePanelWindowGlobals;
        try {
            // 1. Toggle-off: With both apps allowed, toggling Sales & Deals OFF removes Sales prompt instructions AND Sales playbooks while keeping Common
            delete win.__MJ_EXTENSION_BRAND_PROFILE__;
            const compToggle = createComponent();
            compToggle.ngOnInit();
            await vi.waitFor(() => expect(compToggle.IsBootstrapped).toBe(true));
            compToggle.IsSignedIn = true;
            compToggle.IsProviderReady = true;
            compToggle.ConnectedServerUrl = 'https://api.example.com/graphql';
            await (compToggle as unknown as { loadInstalledOpenAppMetadata: () => Promise<void> }).loadInstalledOpenAppMetadata();
            compToggle.ActiveTabUrl = liUrl;
            (compToggle as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();

            const instrBefore = String(compToggle.AgentAppContext?.AdditionalContext?.['SpecialAgentInstructions'] ?? '');
            expect(instrBefore).toContain('SALES_SECRET_INSTRUCTION');
            expect(instrBefore).toContain('COMMON_CONTACT_INSTRUCTION');
            expect(compToggle.AvailablePlaybooks.map((p) => p.Id)).toContain('pb-sales-qualify');
            expect(compToggle.AvailablePlaybooks.map((p) => p.Id)).toContain('pb-common-verify');

            compToggle.OnToggleConnectedApp('bizapps-sales');
            const instrAfterSalesOff = String(compToggle.AgentAppContext?.AdditionalContext?.['SpecialAgentInstructions'] ?? '');
            expect(instrAfterSalesOff).not.toContain('SALES_SECRET_INSTRUCTION');
            expect(instrAfterSalesOff).toContain('COMMON_CONTACT_INSTRUCTION');
            expect(compToggle.AvailablePlaybooks.map((p) => p.Id)).not.toContain('pb-sales-qualify');
            expect(compToggle.AvailablePlaybooks.map((p) => p.Id)).toContain('pb-common-verify');
            compToggle.ngOnDestroy();

            // 2. Allowlist exclusion: Brand allowlist permits ONLY bizapps-common + mj-coach-marks (excludes bizapps-sales)
            win.__MJ_EXTENSION_BRAND_PROFILE__ = {
                ...createComponent().BrandProfile,
                BrandSlug: 'common-only-brand',
                EnabledContextProviders: ['bizapps-common', 'mj-coach-marks'],
            };
            const compAllow = createComponent();
            compAllow.ngOnInit();
            await vi.waitFor(() => expect(compAllow.IsBootstrapped).toBe(true));
            compAllow.IsSignedIn = true;
            compAllow.IsProviderReady = true;
            compAllow.ConnectedServerUrl = 'https://api.example.com/graphql';
            await (compAllow as unknown as { loadInstalledOpenAppMetadata: () => Promise<void> }).loadInstalledOpenAppMetadata();
            compAllow.ActiveTabUrl = liUrl;
            (compAllow as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();

            const instrAllow = String(compAllow.AgentAppContext?.AdditionalContext?.['SpecialAgentInstructions'] ?? '');
            expect(instrAllow).not.toContain('SALES_SECRET_INSTRUCTION');
            expect(instrAllow).toContain('COMMON_CONTACT_INSTRUCTION');
            expect(compAllow.AvailablePlaybooks.map((p) => p.Id)).not.toContain('pb-sales-qualify');
            expect(compAllow.AvailablePlaybooks.map((p) => p.Id)).toContain('pb-common-verify');
            compAllow.ngOnDestroy();
        } finally {
            delete win.__MJ_EXTENSION_BRAND_PROFILE__;
        }
    });

    it('Cycle 8 F-4: fails closed with rule/facet parity when an explicit unrecognized SourceApp targets MJ_BizApps_Common: People under EnabledContextProviders ["bizapps-common"]', async () => {
        const orgUrl = 'https://fromageriesaintclair.fr/';
        const orgSnap: BrowserPageStateSnapshot = {
            Url: orgUrl,
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Fromagerie Saint-Clair',
            OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 84, active: true, windowId: 1, url: orgUrl }]),
                sendMessage: vi.fn(async () => orgSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        const queriedStage2: Array<{ EntityName?: string; ExtraFilter?: string }> = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName?: string; ExtraFilter?: string }> };
                };
                const inputs = body.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-custom-crm',
                                                    Name: 'BizApps Common',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            ContextRules: [
                                                                {
                                                                    Key: 'custom.people.rule',
                                                                    SourceApp: 'custom-crm',
                                                                    UrlPatterns: ['*://custom-crm.example.com/*'],
                                                                    EntityResolution: {
                                                                        EntityName: 'MJ_BizApps_Common: People',
                                                                        FilterTemplate: "DisplayName = '{{FullUrl}}'",
                                                                    },
                                                                },
                                                            ],
                                                            EntityFacets: [
                                                                {
                                                                    Key: 'common.custom-crm-people',
                                                                    SourceApp: 'custom-crm',
                                                                    AnchorEntityName:
                                                                        'MJ_BizApps_Common: Organizations',
                                                                    Title: 'Custom CRM Contacts',
                                                                    TitleField: 'DisplayName',
                                                                    Query: {
                                                                        EntityName: 'MJ_BizApps_Common: People',
                                                                        FilterTemplate:
                                                                            "CurrentOrganizationID = '{{AnchorRecordID}}' AND CustomCrmFlag = 1",
                                                                    },
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'org-parity-1',
                                                    Name: 'Fromagerie Saint-Clair',
                                                    WebsiteDomain: 'fromageriesaintclair.fr',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                    queriedStage2.push(inp);
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        const win = window as unknown as SidePanelWindowGlobals;
        try {
            win.__MJ_EXTENSION_BRAND_PROFILE__ = {
                ...createComponent().BrandProfile,
                BrandSlug: 'bizapps-common-allowlist',
                EnabledContextProviders: ['bizapps-common'],
            };
            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
            comp.IsSignedIn = true;
            comp.IsProviderReady = true;
            comp.ConnectedServerUrl = 'https://api.example.com/graphql';

            await comp.ScanActiveTab();

            // Parity check 1: Dynamic context rule with SourceApp 'custom-crm' is excluded from engine rules
            const activeRuleNames = BrowserContextEngine.Instance.GetContextRules().map((r) => r.Name);
            expect(activeRuleNames).not.toContain('custom.people.rule');

            // Parity check 2: Dynamic entity facet with explicit SourceApp 'custom-crm' over MJ_BizApps_Common: People
            // MUST ALSO fail closed (never falling back to key/entity/appName ownership!)
            expect(queriedStage2.some((q) => q.ExtraFilter?.includes('CustomCrmFlag'))).toBe(false);
            expect(comp.VisibleDossierFacets.map((f) => f.Header)).not.toContain('Custom CRM Contacts');
            comp.ngOnDestroy();
        } finally {
            delete win.__MJ_EXTENSION_BRAND_PROFILE__;
        }
    });

    it('Cycle 2 F-2 & F-3: gates Share With Team hero action behind IsTeamInboxSharingAvailable while keeping save guard, and labels Log Note toast clearly as private panel note', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // F-2: Team Inbox sharing capability is false by default -> Share With Team is omitted from hero quick actions
        expect(comp.IsTeamInboxSharingAvailable).toBe(false);
        comp.ActiveTabUrl = 'https://fromageriesaintclair.fr/';
        comp.PageSnapshot = {
            Url: 'https://fromageriesaintclair.fr/',
            Title: 'Fromagerie Saint-Clair',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: '',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        // Even if ActiveProviderQuickActions receives an inbox-share-team action, VisibleProviderQuickActions gates it out
        comp.ActiveProviderQuickActions = [
            {
                ProviderKey: 'inbox-capture',
                ActionKey: 'inbox-share-team',
                Label: 'Share With Team',
                Icon: 'fa-solid fa-users',
                Tone: 'Secondary',
                Execute: vi.fn(),
            },
        ];
        expect(comp.VisibleProviderQuickActions.some((a) => a.ActionKey === 'inbox-share-team')).toBe(
            false
        );

        // Guard in CanCaptureToInbox & OnCaptureCurrentPageToInbox remains enforced if shared mode is forced programmatically
        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);
        comp.SetInboxCaptureMode('shared');
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);

        // F-3: Log Note toast clearly communicates private panel-only visibility (not posted to shared record)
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
        comp.InlineNoteDraft = 'Remember to ask about Normandy aging room';
        expect(await comp.OnSubmitInlineNote(new Event('submit'))).toBe(true);
        expect(comp.ToastMessage).toContain('Private note saved');
        expect(comp.ToastMessage).toContain('only visible to you in this panel');
        expect(comp.ToastMessage).not.toBe('Note saved to Henri Dubois.');
        comp.ngOnDestroy();
    });

    it('Cycle 3 F-1: workspace without BizApps Common has zero LookupError, keeps CanCreateFromPage available, does not mask custom rules, and still reports real query failures', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // Scenario (a1): Signed-in workspace with loaded metadata lacking BizApps Common entities
        const queriedEntitiesWithMetadata: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                for (const inp of inputs) {
                    queriedEntitiesWithMetadata.push(inp.EntityName);
                }
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map(() => ({
                                Success: true,
                                TotalRowCount: 0,
                                Results: [],
                            })),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        const coreOnlyMetadataProvider = {
            Entities: [{ ID: 'e-users', Name: 'MJ: Users' }, { ID: 'e-conv', Name: 'MJ: Conversations' }],
            EntityByName: (name: string) =>
                name === 'MJ: Users' || name === 'MJ: Conversations'
                    ? { ID: 'e-core', Name: name }
                    : undefined,
            GetEntityObject: vi.fn(),
        } as unknown as GraphQLDataProvider;
        attachSignedInProvider(comp, coreOnlyMetadataProvider);
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        comp.ActiveTabUrl = 'https://www.acme.com/about';
        comp.PageSnapshot = {
            Url: 'https://www.acme.com/about',
            Title: 'Acme Corporation',
            Hostname: 'www.acme.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Acme builds widgets',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        const resolveLive = comp as unknown as {
            extractLivePageSignals: (snap: BrowserPageStateSnapshot) => unknown;
            resolveLiveMjBraiding: (dossier: unknown) => Promise<{
                LookupError: string | null;
                MatchedInMJ: boolean;
                AmbiguousMatchCount?: number;
            }>;
        };
        const baseDossierAcme = resolveLive.extractLivePageSignals(comp.PageSnapshot);
        const resolvedAcme = await resolveLive.resolveLiveMjBraiding(baseDossierAcme);
        comp.PageDossier = resolvedAcme as typeof comp.PageDossier;

        expect(
            queriedEntitiesWithMetadata.filter((entity) => entity.startsWith('MJ_BizApps_Common:'))
        ).toEqual([]);
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.HeroPrimaryMetric.Value).not.toBe('Check failed');
        expect(comp.CanCreateFromPage).toBe(true);

        // Scenario (a2): Metadata not loaded yet -> server returns 'not found in metadata' on LinkedIn & website
        comp.IsProviderReady = false;
        let notFoundFetchCalls = 0;
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                notFoundFetchCalls += 1;
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName.startsWith('MJ_BizApps_Common:')) {
                                    return {
                                        Success: false,
                                        TotalRowCount: 0,
                                        Results: [],
                                        ErrorMessage: `Entity ${inp.EntityName} not found in metadata`,
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );
        comp.ActiveTabUrl = 'https://www.linkedin.com/in/jane-doe';
        comp.PageSnapshot = {
            ...comp.PageSnapshot,
            Url: 'https://www.linkedin.com/in/jane-doe',
            Hostname: 'www.linkedin.com',
            Title: 'Jane Doe - CTO - Acme | LinkedIn',
        };
        const baseDossierLi = resolveLive.extractLivePageSignals(comp.PageSnapshot);
        const resolvedLi = await resolveLive.resolveLiveMjBraiding(baseDossierLi);
        comp.PageDossier = resolvedLi as typeof comp.PageDossier;
        expect(notFoundFetchCalls).toBeGreaterThan(0);
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.CanCreateFromPage).toBe(true);

        // Scenario (b): Custom CRM rule returning 2 ambiguous rows is NOT masked when BizApps Common is absent
        class CustomCrmAccountsProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'custom-crm-accounts';
            public readonly OpenAppSlug = 'custom-crm';
            public readonly FriendlyName = 'Custom CRM';
            public readonly FriendlyDescription = 'Matches company websites to Custom CRM Accounts';
            public readonly DisplayName = 'Custom CRM Accounts';
            public readonly Priority = 60;

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'Custom CRM Accounts',
                        UrlPattern: '*://*/*',
                        Signals: [{ Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
                        TargetEntityName: 'Custom_CRM: Accounts',
                        LookupFilterTemplate: "Domain = '{{HostnameRoot}}'",
                        RequireUniquePrimaryMatch: true,
                        AllowCreateIfUnmatched: true,
                        Priority: 60,
                    },
                ];
            }
        }
        ExtensionContextProviderRegistry.Instance.RegisterProvider(new CustomCrmAccountsProvider());
        (comp as unknown as { initializeConnectedApps: () => void }).initializeConnectedApps();
        let customAmbigFetchCalls = 0;
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                customAmbigFetchCalls += 1;
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                                    return {
                                        Success: false,
                                        TotalRowCount: 0,
                                        Results: [],
                                        ErrorMessage:
                                            'Entity MJ_BizApps_Common: Organizations not found in metadata',
                                    };
                                }
                                if (inp.EntityName === 'Custom_CRM: Accounts') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 2,
                                        Results: [
                                            { Data: JSON.stringify({ ID: 'acct-1', Name: 'Acme US' }) },
                                            { Data: JSON.stringify({ ID: 'acct-2', Name: 'Acme EU' }) },
                                        ],
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );
        comp.ActiveTabUrl = 'https://www.acme.com/about';
        comp.PageSnapshot = {
            ...comp.PageSnapshot,
            Url: 'https://www.acme.com/about',
            Hostname: 'www.acme.com',
            Title: 'Acme Corporation',
        };
        const resolvedCustomAmbig = await resolveLive.resolveLiveMjBraiding(
            resolveLive.extractLivePageSignals(comp.PageSnapshot)
        );
        comp.PageDossier = resolvedCustomAmbig as typeof comp.PageDossier;
        expect(customAmbigFetchCalls).toBeGreaterThan(0);
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.PageDossier?.AmbiguousMatchCount).toBe(2);

        // Scenario (c): Real query failure (SQL / permission error) STILL populates LookupError and disables creation
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map(() => ({
                                Success: false,
                                TotalRowCount: 0,
                                Results: [],
                                ErrorMessage: 'SQL timeout connecting to workspace database',
                            })),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );
        const resolvedRealErr = await resolveLive.resolveLiveMjBraiding(
            resolveLive.extractLivePageSignals(comp.PageSnapshot)
        );
        comp.PageDossier = resolvedRealErr as typeof comp.PageDossier;
        expect(comp.PageDossier?.LookupError).toContain('SQL timeout');
        expect(comp.CanCreateFromPage).toBe(false);
        comp.ngOnDestroy();
    });

    it('Cycle 3 F-2: derives note timestamps from CreatedAtIso (never rendering stale Just now), uses Saved when invalid/missing, and does not persist CreatedAtLabel', async () => {
        const comp = createComponent();
        const oldIso = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString();
        const persistedLegacyJson = JSON.stringify([
            {
                Id: 'note-old-1',
                CreatedAtLabel: 'Just now',
                CreatedAtIso: oldIso,
                Text: 'Followed up three weeks ago',
                EntityLabel: 'Henri Dubois',
                EntityName: 'MJ_BizApps_Common: People',
                RecordID: TEST_RECORD_ID_A,
            },
            {
                Id: 'note-bad-ts',
                CreatedAtLabel: 'Just now',
                CreatedAtIso: 'not-a-valid-timestamp',
                Text: 'Legacy note with corrupt timestamp',
                EntityLabel: 'Henri Dubois',
                EntityName: 'MJ_BizApps_Common: People',
                RecordID: TEST_RECORD_ID_A,
            },
            {
                Id: 'note-missing-ts',
                CreatedAtLabel: 'Just now',
                Text: 'Legacy note without timestamp',
                EntityLabel: 'Henri Dubois',
                EntityName: 'MJ_BizApps_Common: People',
                RecordID: TEST_RECORD_ID_A,
            },
        ]);

        const parsed = (
            comp as unknown as {
                parsePersistedNotesJson: (raw: string) => Array<{
                    Id: string;
                    CreatedAtLabel?: string;
                    CreatedAtIso?: string;
                }>;
            }
        ).parsePersistedNotesJson(persistedLegacyJson);

        expect(parsed.length).toBe(3);
        expect(parsed[0].CreatedAtLabel).not.toBe('Just now');
        expect(parsed[0].CreatedAtLabel).not.toBe('Saved');
        expect(comp.GetRecentNoteTimestampLabel(parsed[0] as never)).toBe(parsed[0].CreatedAtLabel);
        expect(comp.GetRecentNoteTimestampLabel(parsed[0] as never)).not.toBe('Just now');
        expect(parsed[1].CreatedAtLabel).toBe('Saved');
        expect(comp.GetRecentNoteTimestampLabel(parsed[1] as never)).toBe('Saved');
        expect(parsed[2].CreatedAtLabel).toBe('Saved');
        expect(comp.GetRecentNoteTimestampLabel(parsed[2] as never)).toBe('Saved');

        // Saving a new note MUST persist CreatedAtIso and MUST NOT persist CreatedAtLabel
        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);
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
        comp.InlineNoteDraft = 'Fresh note without persisted display label';
        expect(await comp.OnSubmitInlineNote(new Event('submit'))).toBe(true);
        const savedSetting = mock.createdEntities.find(
            (e) => e.EntityName === 'MJ: User Settings'
        );
        expect(savedSetting).toBeDefined();
        const storedPayload = JSON.parse(savedSetting!.Entity.Value ?? '[]') as Array<
            Record<string, unknown>
        >;
        expect(storedPayload.length).toBe(1);
        expect(typeof storedPayload[0]['CreatedAtIso']).toBe('string');
        expect('CreatedAtLabel' in storedPayload[0]).toBe(false);
        comp.ngOnDestroy();
    });

    it('Cycle 3 F-3: throwing third-party provider does not abort ngOnInit or leave AgentAppContext stuck on the previous page', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            class BadNullMatchProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'bad-null-match-provider';
                public readonly OpenAppSlug = 'bad-null-match';
                public readonly FriendlyName = 'Bad Null Match';
                public readonly FriendlyDescription = 'Throws on unmatched page';
                public readonly DisplayName = 'Bad Null Match';
                public readonly Priority = 5;

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    return [];
                }
                public override GetUrlPatterns(): string[] {
                    return ['*://*/*'];
                }
                public override GetQuickActions(context: {
                    Snapshot: BrowserPageStateSnapshot;
                    Match: import('@memberjunction/browser-extension-core').BraidedEntityContextMatch | null;
                }): ExtensionQuickAction[] {
                    // Throws TypeError when Match is null (exact F-3 repro)
                    const anchorId = context.Match!.Anchor.RecordID;
                    return [
                        {
                            ActionKey: `act-${anchorId}`,
                            Label: 'Anchor Action',
                            Icon: 'fa-solid fa-star',
                            Tone: 'Secondary',
                            Execute: () => {},
                        },
                    ];
                }
            }

            class BadStartupProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'bad-startup-provider';
                public readonly OpenAppSlug = 'bad-startup';
                public readonly FriendlyName = 'Bad Startup';
                public readonly FriendlyDescription = 'Throws during startup';
                public readonly DisplayName = 'Bad Startup';
                public readonly Priority = 7;

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    throw new Error('Startup rule failure');
                }
                public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                    throw new Error('Startup facet failure');
                }
            }

            ExtensionContextProviderRegistry.Instance.RegisterProvider(new BadNullMatchProvider());
            ExtensionContextProviderRegistry.Instance.RegisterProvider(new BadStartupProvider());

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

            // Page A: matched LinkedIn profile -> AgentAppContext reflects Page A and matched record
            comp.ActiveTabUrl = 'https://www.linkedin.com/in/henri-dubois';
            comp.ActiveHostLabel = 'www.linkedin.com';
            comp.PageSnapshot = {
                Url: 'https://www.linkedin.com/in/henri-dubois',
                Title: 'Henri Dubois | LinkedIn',
                Hostname: 'www.linkedin.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Henri Dubois',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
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
            (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
            const ctxPageA = comp.AgentAppContext?.AdditionalContext as Record<string, unknown>;
            expect((ctxPageA['ActiveBrowserTab'] as Record<string, unknown>)['Url']).toBe(
                'https://www.linkedin.com/in/henri-dubois'
            );

            // Page B: navigate to unmatched site where BadNullMatchProvider throws on Match=null
            comp.ActiveTabUrl = 'https://newsite.example.org/pricing';
            comp.ActiveHostLabel = 'newsite.example.org';
            comp.PageSnapshot = {
                ...comp.PageSnapshot,
                Url: 'https://newsite.example.org/pricing',
                Title: 'NewSite Pricing',
                Hostname: 'newsite.example.org',
            };
            comp.PageDossier = {
                EntityType: 'MJ_BizApps_Common: Organizations',
                RuleName: 'Company Website',
                TargetEntityName: 'MJ_BizApps_Common: Organizations',
                LookupFilter: '',
                SearchQuery: 'NewSite',
                DisplayName: 'NewSite',
                Subtitle: 'newsite.example.org',
                BadgeText: 'Website',
                MatchedInMJ: false,
                MatchedRecordID: null,
                MatchedEntityName: null,
                Fields: {},
                FieldEntries: [],
                Facets: [],
            };
            expect(() =>
                (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext()
            ).not.toThrow();

            // AgentAppContext MUST have moved to Page B (no stale Page A URL or matched record)
            const ctxPageB = comp.AgentAppContext?.AdditionalContext as Record<string, unknown>;
            expect((ctxPageB['ActiveBrowserTab'] as Record<string, unknown>)['Url']).toBe(
                'https://newsite.example.org/pricing'
            );
            expect(comp.MatchedEntityId).toBeNull();
            // Healthy InboxCaptureProvider actions still contributed despite BadNullMatchProvider throwing
            expect(
                comp.ActiveProviderQuickActions.some((a) => a.ActionKey === 'inbox-save-private')
            ).toBe(true);
            comp.ngOnDestroy();
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('Cycle 3 F-4: resolves TeamSharingEnabled from registered/active InboxCaptureProvider and honors shared capture gate, quick action, and PersistSharedCapture hook', async () => {
        vi.useFakeTimers();
        const sharedPersister = vi.fn(async () => ({
            Success: true,
            RecordID: 'team-inbox-rec-42',
        }));
        const customInbox = new InboxCaptureProvider();
        customInbox.TeamSharingEnabled = true;
        customInbox.PersistSharedCapture = sharedPersister;
        ExtensionContextProviderRegistry.Instance.RegisterProvider(customInbox);

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // 1. Panel resolves capability from registered/active provider -> true
        expect(comp.IsTeamInboxSharingAvailable).toBe(true);

        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);
        comp.ActiveTabUrl = 'https://fromageriesaintclair.fr/catalog';
        comp.ActiveHostLabel = 'fromageriesaintclair.fr';
        comp.PageSnapshot = {
            Url: 'https://fromageriesaintclair.fr/catalog',
            Title: 'Fromagerie Catalog',
            Hostname: 'fromageriesaintclair.fr',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Catalog',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();

        // 2. Quick action inbox-share-team is visible when TeamSharingEnabled === true
        expect(
            comp.VisibleProviderQuickActions.some((a) => a.ActionKey === 'inbox-share-team')
        ).toBe(true);

        // 3. Switching to Share With Team enables CanCaptureToInbox and commits via PersistSharedCapture
        comp.SetInboxCaptureMode('shared');
        expect(comp.CanCaptureToInbox).toBe(true);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
        expect(comp.CapturedInboxItems.length).toBe(1);
        expect(comp.CapturedInboxItems[0].VisibilityMode).toBe('shared');
        expect(comp.CapturedInboxItems[0].VisibilityLabel).toBe('Share With Team');

        await vi.advanceTimersByTimeAsync(10_500);
        expect(sharedPersister).toHaveBeenCalledTimes(1);
        expect(sharedPersister).toHaveBeenCalledWith(
            expect.objectContaining({
                VisibilityMode: 'shared',
                PayloadStrategy: 'SharedSnapshot',
            }),
            expect.objectContaining({
                Provider: mock.provider,
                ContextUser: TEST_USER,
            })
        );
        expect(comp.CapturedInboxItems[0].Status).toBe('saved');
        expect(comp.CapturedInboxItems[0].PersistedRecordID).toBe('team-inbox-rec-42');
        expect(mock.createdEntities.length).toBe(0);

        // 4. Fail-closed (Cycle 4 F-2): without PersistSharedCapture (even when TeamSharingEnabled === true),
        // team sharing is unavailable, inbox-share-team is hidden, OnCaptureCurrentPageToInbox refuses,
        // and even a direct commitInboxCaptureToMJ call creates 0 MJ: User Notifications rows.
        customInbox.PersistSharedCapture = undefined;
        (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        expect(comp.IsTeamInboxSharingAvailable).toBe(false);
        expect(comp.CanCaptureToInbox).toBe(false);
        expect(
            comp.VisibleProviderQuickActions.some((a) => a.ActionKey === 'inbox-share-team')
        ).toBe(false);
        expect(comp.OnCaptureCurrentPageToInbox()).toBe(false);

        const straySharedDraft: InboxCaptureDraft = {
            CaptureID: 'cap-stray-shared-no-hook',
            Channel: 'Web',
            SourceUrl: 'https://fromageriesaintclair.fr/catalog',
            Subject: 'Should Not Fall Back To Private Notification',
            SenderOrSite: 'fromageriesaintclair.fr',
            LinkedEntityName: null,
            LinkedRecordID: null,
            LinkedRecordDisplayName: null,
            VisibilityMode: 'shared',
            VisibilityLabel: 'Share With Team',
            PayloadStrategy: 'SharedSnapshot',
            CapturedAtIso: new Date().toISOString(),
            UndoExpiresAtIso: new Date(Date.now() + 10_000).toISOString(),
            UndoWindowMs: 10_000,
        };
        const directCommitted = await (
            comp as unknown as {
                commitInboxCaptureToMJ: (
                    draft: InboxCaptureDraft,
                    provider: GraphQLDataProvider,
                    user: UserInfo,
                    signOutEpoch: number
                ) => Promise<boolean>;
            }
        ).commitInboxCaptureToMJ(straySharedDraft, mock.provider, TEST_USER, 0);
        expect(directCommitted).toBe(false);
        expect(mock.createdEntities.length).toBe(0);

        comp.ngOnDestroy();
    });

    it('Cycle 4 F-1 (Host): scanActiveTabInternal still populates PageDossier with healthy match and facets when a third-party provider throws in Extract() and RowFilter()', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            class HostBoomExtractor extends BaseBrowserPageExtractor {
                public override Extract(): ExtractedPageSignals {
                    throw new Error('boom extract in host');
                }
            }

            class HostBadExtractorProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'host-bad-extractor';
                public readonly OpenAppSlug = 'host-bad-extract';
                public readonly FriendlyName = 'Host Bad Extractor';
                public readonly FriendlyDescription = 'Throws in Extract';
                public readonly DisplayName = 'Host Bad Extractor';
                public readonly Priority = 4;

                private readonly ext = new HostBoomExtractor();

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    return [
                        {
                            Name: 'Host Bad Extractor Rule',
                            UrlPattern: '*://*/*',
                            Signals: [{ Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
                            TargetEntityName: 'Custom_HostBad: Items',
                            LookupFilterTemplate: "Domain = '{{HostnameRoot}}'",
                            Priority: 4,
                        },
                    ];
                }

                public override GetCustomExtractor(): BaseBrowserPageExtractor {
                    return this.ext;
                }
            }

            class HostBadRowFilterProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'host-bad-rowfilter';
                public readonly OpenAppSlug = 'host-bad-facet';
                public readonly FriendlyName = 'Host Bad Facet';
                public readonly FriendlyDescription = 'Throws in RowFilter';
                public readonly DisplayName = 'Host Bad Facet';
                public readonly Priority = 46;

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    return [];
                }

                public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                    return [
                        {
                            AnchorEntityName: 'MJ_BizApps_Common: Organizations',
                            FacetEntityName: 'Custom_HostBad: Filtered',
                            ForeignKeyField: 'OrganizationID',
                            MaxRecords: 5,
                            ProviderKey: this.ProviderKey,
                            OpenAppSlug: this.OpenAppSlug,
                            RowFilter: (row) => {
                                const missing = row['MissingCol'] as unknown as { Flag: string };
                                return missing.Flag.toUpperCase() === 'Y';
                            },
                            CardTemplate: {
                                HeaderTitle: 'Host Broken Facet',
                                Icon: 'fa-solid fa-bug',
                                TitleField: 'Name',
                            },
                        },
                    ];
                }
            }

            ExtensionContextProviderRegistry.Instance.RegisterProvider(new HostBadExtractorProvider());
            ExtensionContextProviderRegistry.Instance.RegisterProvider(new HostBadRowFilterProvider());

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

            const mock = createMockAuthenticatedProvider();
            attachSignedInProvider(comp, mock.provider);

            // Seed installed entities so Organizations, Relationships, and Custom_HostBad entities are queried
            (comp as unknown as { installedAppNames: string[] }).installedAppNames = [
                'MJ_BizApps_Common',
                'Custom_HostBad',
            ];
            (comp as unknown as { installedEntityNameSet: Set<string> }).installedEntityNameSet =
                new Set([
                    'mj_bizapps_common: organizations',
                    'mj_bizapps_common: people',
                    'custom_hostbad: items',
                    'custom_hostbad: filtered',
                ]);

            const snapshot: BrowserPageStateSnapshot = {
                Url: 'https://www.acme.com/about',
                Title: 'Acme Corp',
                Hostname: 'www.acme.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Acme Corp overview',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
            comp.ActiveTabUrl = snapshot.Url;
            comp.ActiveHostLabel = snapshot.Hostname;
            comp.PageSnapshot = snapshot;

            vi.spyOn(
                comp as unknown as {
                    readActiveTabPageSnapshot: () => Promise<{
                        Status: 'ok';
                        Snapshot: BrowserPageStateSnapshot;
                    }>;
                },
                'readActiveTabPageSnapshot'
            ).mockResolvedValue({ Status: 'ok', Snapshot: snapshot });

            vi.spyOn(
                comp as unknown as {
                    runViewsViaGraphQL: (
                        inputs: Array<{ EntityName: string }>
                    ) => Promise<
                        Array<{
                            Success: boolean;
                            Results: Array<Record<string, unknown>>;
                            TotalRowCount: number;
                        }>
                    >;
                },
                'runViewsViaGraphQL'
            ).mockImplementation(async (inputs) =>
                inputs.map((inp) => {
                    if (inp.EntityName === 'MJ_BizApps_Common: Organizations') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: TEST_RECORD_ID_A,
                                    Name: 'Acme Corp',
                                    Website: 'https://www.acme.com',
                                },
                            ],
                        };
                    }
                    if (inp.EntityName === 'MJ_BizApps_Common: People') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'person-host-1',
                                    DisplayName: 'Jane Founder',
                                    Title: 'CEO',
                                },
                            ],
                        };
                    }
                    if (inp.EntityName === 'Custom_HostBad: Filtered') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: 'leak-1', Name: 'Unfiltered Row Must Not Show' }],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                })
            );

            await (comp as unknown as { scanActiveTabInternal: () => Promise<void> }).scanActiveTabInternal();

            expect(comp.PageDossier).not.toBeNull();
            expect(comp.PageDossier!.MatchedInMJ).toBe(true);
            expect(comp.PageDossier!.MatchedRecordID).toBe(TEST_RECORD_ID_A);
            expect(comp.PageDossier!.DisplayName).toBe('Acme Corp');

            const healthyFacet = comp.PageDossier!.Facets.find((f) => f.Header === 'Key Contacts');
            expect(healthyFacet).toBeDefined();
            expect(healthyFacet!.Items.length).toBe(1);
            expect(healthyFacet!.Items[0].Title).toBe('Jane Founder');

            const brokenFacet = comp.PageDossier!.Facets.find(
                (f) => f.Header === 'Host Broken Facet'
            );
            expect(brokenFacet).toBeDefined();
            expect(brokenFacet!.ErrorMessage).toBe('Unavailable');
            expect(brokenFacet!.Badge).toBe('Unavailable');
            expect(brokenFacet!.Items).toEqual([]);

            // When the throwing extractor provider is the ONLY enabled matching rule, the Side Panel
            // must fail closed: LookupError populated, CanCreateFromPage === false, and AgentAppContext
            // reports LookupStatus: 'error' with RequiresConfirmationBeforeWrite and no ProposedFields.
            comp.OnToggleConnectedApp('bizapps-common');
            await (comp as unknown as { scanActiveTabInternal: () => Promise<void> }).scanActiveTabInternal();
            expect(comp.PageDossier).not.toBeNull();
            expect(comp.PageDossier!.MatchedInMJ).toBe(false);
            expect(comp.PageDossier!.LookupError).toBeTruthy();
            expect(comp.PageDossier!.LookupError).not.toContain('host boom extract');
            expect(comp.CanCreateFromPage).toBe(false);

            const additional = (comp.AgentAppContext?.AdditionalContext ?? {}) as Record<string, unknown>;
            const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
            const matchedCtx = (additional[matchedKey] ?? {}) as Record<string, unknown>;
            expect(matchedCtx['LookupStatus']).toBe('error');
            expect(matchedCtx['RequiresConfirmationBeforeWrite']).toBe(true);
            expect(matchedCtx['ProposedFields']).toBeUndefined();

            comp.ngOnDestroy();
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('Cycle 4 F-3: reclaimed shared captures dedupe via FindExistingSharedCapture (never querying User Notifications) and pass original CaptureID for idempotency when omitted', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keyOrKeys: string | string[], cb: (items: Record<string, unknown>) => void) => {
                        const keys = Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys];
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = structuredClone(sessionStore[k]);
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        for (const [k, v] of Object.entries(items)) {
                            sessionStore[k] = structuredClone(v);
                        }
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const makeAbandonedSharedEntry = (captureId: string, subject: string) => ({
            UserID: TEST_USER.ID,
            WorkspaceScopeKey: DEFAULT_TEST_WORKSPACE_SCOPE_KEY,
            ClaimedByInstanceId: 'panel-closed-after-team-post',
            ClaimedAtIso: new Date(Date.now() - 5_000).toISOString(),
            Draft: {
                CaptureID: captureId,
                Channel: 'Web' as const,
                SourceUrl: `https://fromageriesaintclair.fr/deals/${captureId}`,
                Subject: subject,
                SenderOrSite: 'fromageriesaintclair.fr',
                LinkedEntityName: null,
                LinkedRecordID: null,
                LinkedRecordDisplayName: null,
                VisibilityMode: 'shared' as const,
                VisibilityLabel: 'Share With Team' as const,
                PayloadStrategy: 'SharedSnapshot' as const,
                CapturedAtIso: new Date(Date.now() - 20_000).toISOString(),
                UndoExpiresAtIso: new Date(Date.now() - 10_000).toISOString(),
                UndoWindowMs: 10_000,
            },
        });

        const persistShared = vi.fn(async (draft: InboxCaptureDraft) => ({
            Success: true,
            RecordID: `team-persisted-${draft.CaptureID}`,
        }));
        const findShared = vi.fn(async () => ({
            Checked: true,
            ExistingRecordID: 'existing-team-rec-77' as string | null,
        }));

        const customInbox = new InboxCaptureProvider();
        customInbox.TeamSharingEnabled = true;
        customInbox.PersistSharedCapture = persistShared;
        customInbox.FindExistingSharedCapture = findShared;
        ExtensionContextProviderRegistry.Instance.RegisterProvider(customInbox);

        // (a) Reclaimed shared capture ALREADY persisted on team backend -> FindExistingSharedCapture
        // finds it, marks item saved, writes committed tombstone, and NEVER re-invokes PersistSharedCapture
        // or queries MJ: User Notifications for dedupe.
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedSharedEntry('cap-shared-already-posted', 'Already Posted To Team'),
        ];
        sessionStore['mj_ext_resolved_inbox_captures'] = [];
        const panelFound = createComponent();
        const mockFound = createMockAuthenticatedProvider();
        attachSignedInProvider(panelFound, mockFound.provider);
        await (
            panelFound as unknown as {
                hydrateUserExtensionWorkspaceData: (
                    p: GraphQLDataProvider,
                    u: UserInfo,
                    seq: number
                ) => Promise<void>;
            }
        ).hydrateUserExtensionWorkspaceData(mockFound.provider, TEST_USER, 0);
        mockFound.runView.mockClear();

        await vi.advanceTimersByTimeAsync(56_000);
        expect(findShared).toHaveBeenCalledTimes(1);
        expect(findShared).toHaveBeenCalledWith(
            'cap-shared-already-posted',
            expect.objectContaining({ Provider: mockFound.provider, ContextUser: TEST_USER })
        );
        expect(persistShared).toHaveBeenCalledTimes(0);
        expect(mockFound.runView).toHaveBeenCalledTimes(0);
        expect(mockFound.createdEntities.length).toBe(0);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
        const foundItem = panelFound.CapturedInboxItems.find(
            (i) => i.CaptureID === 'cap-shared-already-posted'
        );
        expect(foundItem?.Status).toBe('saved');
        expect(foundItem?.PersistedRecordID).toBe('existing-team-rec-77');
        panelFound.ngOnDestroy();

        // (b) Reclaimed shared capture NOT yet on team backend -> FindExistingSharedCapture returns null,
        // so PersistSharedCapture runs once with the original CaptureID.
        findShared.mockClear();
        findShared.mockResolvedValue({ Checked: true, ExistingRecordID: null });
        persistShared.mockClear();
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedSharedEntry('cap-shared-not-yet-posted', 'Needs Replay To Team'),
        ];
        sessionStore['mj_ext_resolved_inbox_captures'] = [];
        const panelReplay = createComponent();
        const mockReplay = createMockAuthenticatedProvider();
        attachSignedInProvider(panelReplay, mockReplay.provider);
        await (
            panelReplay as unknown as {
                hydrateUserExtensionWorkspaceData: (
                    p: GraphQLDataProvider,
                    u: UserInfo,
                    seq: number
                ) => Promise<void>;
            }
        ).hydrateUserExtensionWorkspaceData(mockReplay.provider, TEST_USER, 0);
        mockReplay.runView.mockClear();

        await vi.advanceTimersByTimeAsync(56_000);
        expect(findShared).toHaveBeenCalledTimes(1);
        expect(persistShared).toHaveBeenCalledTimes(1);
        expect(persistShared).toHaveBeenCalledWith(
            expect.objectContaining({ CaptureID: 'cap-shared-not-yet-posted', VisibilityMode: 'shared' }),
            expect.objectContaining({ Provider: mockReplay.provider, ContextUser: TEST_USER })
        );
        expect(mockReplay.runView).toHaveBeenCalledTimes(0);
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
        panelReplay.ngOnDestroy();

        // (c) FindExistingSharedCapture fails (Checked: false) -> releases claim, keeps draft queued,
        // shows 'Will retry' (pending), writes NO 'failed' tombstone, 0 PersistSharedCapture calls.
        findShared.mockClear();
        findShared.mockResolvedValue({
            Checked: false,
            ExistingRecordID: null,
            ErrorMessage: 'Team store timeout',
        });
        persistShared.mockClear();
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedSharedEntry('cap-shared-lookup-fail', 'Team Lookup Timeout'),
        ];
        sessionStore['mj_ext_resolved_inbox_captures'] = [];
        const panelErr = createComponent();
        const mockErr = createMockAuthenticatedProvider();
        attachSignedInProvider(panelErr, mockErr.provider);
        await (
            panelErr as unknown as {
                hydrateUserExtensionWorkspaceData: (
                    p: GraphQLDataProvider,
                    u: UserInfo,
                    seq: number
                ) => Promise<void>;
            }
        ).hydrateUserExtensionWorkspaceData(mockErr.provider, TEST_USER, 0);

        await vi.advanceTimersByTimeAsync(56_000);
        expect(findShared).toHaveBeenCalledTimes(1);
        expect(persistShared).toHaveBeenCalledTimes(0);
        const errItem = panelErr.CapturedInboxItems.find(
            (i) => i.CaptureID === 'cap-shared-lookup-fail'
        );
        expect(errItem?.Status).toBe('pending');
        expect(errItem?.TimeLabel).toBe('Will retry');
        const stillQueuedAfterErr = sessionStore['mj_ext_pending_inbox_captures'] as Array<{
            Draft: { CaptureID: string };
            ClaimedByInstanceId?: string;
        }>;
        expect(stillQueuedAfterErr.length).toBe(1);
        expect(stillQueuedAfterErr[0].Draft.CaptureID).toBe('cap-shared-lookup-fail');
        expect(stillQueuedAfterErr[0].ClaimedByInstanceId).toBeUndefined();
        expect((sessionStore['mj_ext_resolved_inbox_captures'] as unknown[]).length).toBe(0);
        panelErr.ngOnDestroy();

        // (d) When FindExistingSharedCapture is omitted -> skips querying MJ: User Notifications and
        // calls idempotent PersistSharedCapture with the exact original CaptureID.
        customInbox.FindExistingSharedCapture = undefined;
        persistShared.mockClear();
        sessionStore['mj_ext_pending_inbox_captures'] = [
            makeAbandonedSharedEntry('cap-shared-idempotent', 'Idempotent Team Capture'),
        ];
        sessionStore['mj_ext_resolved_inbox_captures'] = [];
        const panelIdem = createComponent();
        const mockIdem = createMockAuthenticatedProvider();
        attachSignedInProvider(panelIdem, mockIdem.provider);
        await (
            panelIdem as unknown as {
                hydrateUserExtensionWorkspaceData: (
                    p: GraphQLDataProvider,
                    u: UserInfo,
                    seq: number
                ) => Promise<void>;
            }
        ).hydrateUserExtensionWorkspaceData(mockIdem.provider, TEST_USER, 0);
        mockIdem.runView.mockClear();

        await vi.advanceTimersByTimeAsync(56_000);
        expect(mockIdem.runView).toHaveBeenCalledTimes(0);
        expect(persistShared).toHaveBeenCalledTimes(1);
        expect(persistShared).toHaveBeenCalledWith(
            expect.objectContaining({ CaptureID: 'cap-shared-idempotent', VisibilityMode: 'shared' }),
            expect.objectContaining({ Provider: mockIdem.provider, ContextUser: TEST_USER })
        );
        expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
        panelIdem.ngOnDestroy();
    });

    it('Cycle 2 F-1: hides Start Guide on LinkedIn/generic pages, shows Start Guide on app.hubspot.com, and never offers a failing launch action when workspace playbooks are configured', async () => {
        const makeSnap = (url: string, title: string): BrowserPageStateSnapshot => ({
            Url: url,
            Title: title,
            Hostname: new URL(url).hostname,
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: title,
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        let activeUrl = 'https://www.linkedin.com/in/henri-dubois';
        let activeTitle = 'Henri Dubois | LinkedIn';

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 21, active: true, windowId: 1, url: activeUrl }]),
                get: vi.fn(async () => ({ id: 21, active: true, windowId: 1, url: activeUrl })),
                sendMessage: vi.fn(async (_tabId: number, msg: { Type: string }) => {
                    if (msg.Type === 'MJ_CS_GET_PAGE_STATE') {
                        return makeSnap(activeUrl, activeTitle);
                    }
                    return { Success: true };
                }),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // 1. LinkedIn profile: NO Start Guide action on Overview, while Guide tab catalog retains fallback guides
        await comp.ScanActiveTab();
        expect(
            comp.VisibleProviderQuickActions.some(
                (a) => a.ActionKey.startsWith('launch-playbook-') || a.Label === 'Start Guide'
            )
        ).toBe(false);
        expect(comp.AvailablePlaybooks.length).toBeGreaterThan(1);

        // 2. Generic Wikipedia page: NO Start Guide action on Overview
        activeUrl = 'https://en.wikipedia.org/wiki/Cheese';
        activeTitle = 'Cheese - Wikipedia';
        await comp.ScanActiveTab();
        expect(
            comp.VisibleProviderQuickActions.some(
                (a) => a.ActionKey.startsWith('launch-playbook-') || a.Label === 'Start Guide'
            )
        ).toBe(false);

        // 3. Matching built-in portal URL (app.hubspot.com) with no workspace playbooks: Start Guide IS present and launches cleanly
        activeUrl = 'https://app.hubspot.com/developer';
        activeTitle = 'HubSpot Developer Portal';
        await comp.ScanActiveTab();
        const hubspotStart = comp.VisibleProviderQuickActions.find(
            (a) => a.ActionKey === 'launch-playbook-hubspot-oauth-setup'
        );
        expect(hubspotStart).toBeDefined();
        expect(hubspotStart?.Label).toBe('Start Guide');
        const launchedBuiltIn = await comp.OnExecuteProviderQuickAction(hubspotStart!);
        expect(launchedBuiltIn).toBe(true);
        expect(comp.ActiveTab).toBe('guide');
        expect(comp.SelectedPlaybook?.Id).toBe('hubspot-oauth-setup');
        expect(comp.ToastMessage).not.toContain('not currently available');

        // 4. Workspace has its OWN configured playbook matching app.hubspot.com -> never offers stale hubspot-oauth-setup;
        //    offers workspace playbook instead and launching it succeeds with zero error toast
        comp.SwitchTab('overview');
        comp.ToastMessage = '';
        (
            comp as unknown as {
                allConfiguredPlaybooks: Array<{
                    Id: string;
                    Name: string;
                    Description: string;
                    StartUrl?: string;
                    UrlPatterns?: string[];
                    Steps: Array<{
                        StepId: string;
                        Title: string;
                        Instruction: string;
                        Kind: 'HighlightElement';
                        TargetSelector: string;
                    }>;
                }>;
            }
        ).allConfiguredPlaybooks = [
            {
                Id: 'ws-hubspot-crm-guide',
                Name: 'Workspace HubSpot Onboarding',
                Description: 'Workspace-owned HubSpot walkthrough',
                StartUrl: 'https://app.hubspot.com/developer',
                UrlPatterns: ['*://app.hubspot.com/*'],
                Steps: [
                    {
                        StepId: 'ws-step-1',
                        Title: 'Review CRM Sync',
                        Instruction: 'Open CRM sync settings.',
                        Kind: 'HighlightElement',
                        TargetSelector: 'main',
                    },
                ],
            },
        ];
        await comp.ScanActiveTab();
        const wsLaunchActions = comp.VisibleProviderQuickActions.filter((a) =>
            a.ActionKey.startsWith('launch-playbook-')
        );
        expect(wsLaunchActions.map((a) => a.ActionKey)).toEqual([
            'launch-playbook-ws-hubspot-crm-guide',
        ]);
        for (const action of wsLaunchActions) {
            await comp.OnExecuteProviderQuickAction(action);
            expect(comp.ToastMessage).not.toContain('not currently available');
        }
        expect(comp.ActiveTab).toBe('guide');
        expect(comp.SelectedPlaybook?.Id).toBe('ws-hubspot-crm-guide');

        // 5. Workspace has configured playbooks that do NOT match app.hubspot.com -> ZERO Start Guide button,
        //    and LaunchPlaybook never falls back to built-in HubSpot OAuth guide
        comp.SwitchTab('overview');
        comp.ToastMessage = '';
        (
            comp as unknown as {
                allConfiguredPlaybooks: Array<{
                    Id: string;
                    Name: string;
                    Description: string;
                    UrlPatterns?: string[];
                    Steps: Array<{
                        StepId: string;
                        Title: string;
                        Instruction: string;
                        Kind: 'HighlightElement';
                        TargetSelector: string;
                    }>;
                }>;
            }
        ).allConfiguredPlaybooks = [
            {
                Id: 'ws-internal-erp-guide',
                Name: 'Internal ERP Guide',
                Description: 'Only for ERP portal',
                UrlPatterns: ['*://erp.internal.example/*'],
                Steps: [
                    {
                        StepId: 'erp-step-1',
                        Title: 'Open Ledger',
                        Instruction: 'Click Ledger.',
                        Kind: 'HighlightElement',
                        TargetSelector: 'main',
                    },
                ],
            },
        ];
        await comp.ScanActiveTab();
        expect(comp.AvailablePlaybooks).toEqual([]);
        expect(
            comp.VisibleProviderQuickActions.some((a) => a.ActionKey.startsWith('launch-playbook-'))
        ).toBe(false);
        await comp.BuildProviderActionExecutionContext().LaunchPlaybook('hubspot-oauth-setup', 0);
        expect(comp.SelectedPlaybook).toBeNull();
        comp.ngOnDestroy();
    });

    it('Cycle 2 F-2: removes failed Inbox captures from durable queue so manual re-save plus rehydration persists exactly one notification (and abandoned failed captures never auto-commit)', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keyOrKeys: string | string[], cb: (items: Record<string, unknown>) => void) => {
                        const keys = Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys];
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = structuredClone(sessionStore[k]);
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        for (const [k, v] of Object.entries(items)) {
                            sessionStore[k] = structuredClone(v);
                        }
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        try {
            const persistedNotifications: Array<{
                ID: string;
                Title: string;
                ResourceConfiguration: string;
            }> = [];
            let saveAttempt = 0;

            const makeSequencedMockProvider = (failNextCount: number) => {
                let remainingFailures = failNextCount;
                const provider = {
                    GetEntityObject: vi.fn(async () => {
                        const rec: Record<string, unknown> = {
                            ID: '',
                            UserID: '',
                            Title: '',
                            Message: '',
                            ResourceRecordID: null,
                            ResourceConfiguration: '',
                            Unread: true,
                            LatestResult: { CompleteMessage: '' },
                            NewRecord: () => undefined,
                            Save: vi.fn(async () => {
                                saveAttempt += 1;
                                if (remainingFailures > 0) {
                                    remainingFailures -= 1;
                                    rec['LatestResult'] = {
                                        CompleteMessage: 'Simulated transient server error',
                                    };
                                    return false;
                                }
                                const id = `notif-f2-${saveAttempt}`;
                                rec['ID'] = id;
                                persistedNotifications.push({
                                    ID: id,
                                    Title: String(rec['Title'] ?? ''),
                                    ResourceConfiguration: String(rec['ResourceConfiguration'] ?? ''),
                                });
                                return true;
                            }),
                        };
                        return rec;
                    }),
                    RunView: vi.fn(async () => ({
                        Success: true,
                        TotalRowCount: persistedNotifications.length,
                        Results: persistedNotifications.map((n) => ({
                            ID: n.ID,
                            Title: n.Title,
                            ResourceConfiguration: n.ResourceConfiguration,
                            __mj_CreatedAt: new Date().toISOString(),
                        })),
                    })),
                    RunViews: vi.fn(async (inputs: Array<{ EntityName: string }>) =>
                        inputs.map((inp) => {
                            if (inp.EntityName === 'MJ: User Notifications') {
                                return {
                                    Success: true,
                                    TotalRowCount: persistedNotifications.length,
                                    Results: persistedNotifications.map((n) => ({
                                        ID: n.ID,
                                        Title: n.Title,
                                        ResourceConfiguration: n.ResourceConfiguration,
                                        __mj_CreatedAt: new Date().toISOString(),
                                    })),
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        })
                    ),
                } as unknown as GraphQLDataProvider;
                return provider;
            };

            const pageUrl = 'https://mail.google.com/mail/u/0/#inbox/f2-thread-1';
            const pageSnap: BrowserPageStateSnapshot = {
                Url: pageUrl,
                Title: 'Q1 Renewal Approval — Gmail',
                Hostname: 'mail.google.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Approved for Q1 renewal',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };

            // 1. First save fails -> item marked 'failed' ('Save failed') AND removed from durable queue
            const provider1 = makeSequencedMockProvider(1);
            const panel1 = createComponent();
            attachSignedInProvider(panel1, provider1);
            panel1.ActiveTabUrl = pageUrl;
            panel1.ActiveHostLabel = 'mail.google.com';
            panel1.PageSnapshot = pageSnap;

            expect(panel1.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(10_500);

            expect(persistedNotifications.length).toBe(0);
            expect(panel1.CapturedInboxItems.length).toBe(1);
            expect(panel1.CapturedInboxItems[0].Status).toBe('failed');
            expect(panel1.CapturedInboxItems[0].TimeLabel).toBe('Save failed');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);

            // 2. User manually clicks "Save to Record & Inbox" again -> succeeds once
            expect(panel1.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(10_500);

            expect(persistedNotifications.length).toBe(1);
            expect(panel1.CapturedInboxItems[0].Status).toBe('saved');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
            panel1.ngOnDestroy();

            // 3. Rehydrate in a new Side Panel session -> must NOT commit the failed original draft;
            //    total persisted notifications remains strictly 1!
            const panel2 = createComponent();
            const provider2 = makeSequencedMockProvider(0);
            attachSignedInProvider(panel2, provider2);
            await (
                panel2 as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(provider2, TEST_USER, 0);
            await vi.advanceTimersByTimeAsync(15_000);

            expect(persistedNotifications.length).toBe(1);
            panel2.ngOnDestroy();

            // 4. Abandoned failed capture (user gave up after Save threw) -> rehydration persists 0 extra rows
            const countBeforeGiveUp = persistedNotifications.length;
            const throwingProvider = {
                ...makeSequencedMockProvider(0),
                GetEntityObject: vi.fn(async () => {
                    throw new Error('Network offline');
                }),
            } as unknown as GraphQLDataProvider;
            const panel3 = createComponent();
            attachSignedInProvider(panel3, throwingProvider);
            panel3.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/f2-abandoned';
            panel3.ActiveHostLabel = 'mail.google.com';
            panel3.PageSnapshot = {
                ...pageSnap,
                Url: panel3.ActiveTabUrl,
                Title: 'Abandoned Thread — Gmail',
            };
            expect(panel3.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(10_500);
            expect(panel3.CapturedInboxItems[0].Status).toBe('failed');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
            panel3.ngOnDestroy();

            const panel4 = createComponent();
            const healthyProvider = makeSequencedMockProvider(0);
            attachSignedInProvider(panel4, healthyProvider);
            await (
                panel4 as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(healthyProvider, TEST_USER, 0);
            await vi.advanceTimersByTimeAsync(15_000);
            expect(persistedNotifications.length).toBe(countBeforeGiveUp);
            panel4.ngOnDestroy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Cycle 3 F-2: failed server dedupe lookup during Inbox recovery releases claim, keeps draft queued with Will retry, retries with ForceServerDedupeCheck using same CaptureID, and keeps failed tombstone for rejected saves', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keyOrKeys: string | string[], cb: (items: Record<string, unknown>) => void) => {
                        const keys = Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys];
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = structuredClone(sessionStore[k]);
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        for (const [k, v] of Object.entries(items)) {
                            sessionStore[k] = structuredClone(v);
                        }
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const makeStaleReclaimEntry = (
            captureId: string,
            subject: string,
            visibilityMode: 'private' | 'shared'
        ) => ({
            UserID: TEST_USER.ID,
            WorkspaceScopeKey: DEFAULT_TEST_WORKSPACE_SCOPE_KEY,
            ClaimedByInstanceId: 'closed-panel-instance',
            ClaimedAtIso: new Date(Date.now() - 120_000).toISOString(),
            Draft: {
                CaptureID: captureId,
                Channel: 'Email' as const,
                SourceUrl: `https://mail.google.com/mail/u/0/#inbox/${captureId}`,
                Subject: subject,
                SenderOrSite: 'mail.google.com',
                LinkedEntityName: null,
                LinkedRecordID: null,
                LinkedRecordDisplayName: null,
                VisibilityMode: visibilityMode,
                VisibilityLabel: (visibilityMode === 'shared' ? 'Share With Team' : 'Only Me') as
                    | 'Only Me'
                    | 'Share With Team',
                PayloadStrategy: (visibilityMode === 'shared'
                    ? 'SharedSnapshot'
                    : 'PrivateLink') as 'PrivateLink' | 'SharedSnapshot',
                CapturedAtIso: new Date(Date.now() - 180_000).toISOString(),
                UndoExpiresAtIso: new Date(Date.now() - 170_000).toISOString(),
                UndoWindowMs: 10_000,
            },
        });

        try {
            // Scenario A: Private capture dedupe lookup fails once (transient network error),
            // then succeeds on scheduled retry with no existing notification -> commits once with exact CaptureID.
            const dedupeFilterHistory: string[] = [];
            let dedupeCalls = 0;
            const savedNotifications: Array<{ ID: string; ResourceConfiguration: string }> = [];

            const makePrivateProvider = (existingOnSecondLookup: { ID: string; CaptureID: string } | null) =>
                ({
                    GetEntityObject: vi.fn(async () => {
                        const rec: Record<string, unknown> = {
                            ID: '',
                            UserID: '',
                            Title: '',
                            Message: '',
                            ResourceRecordID: null,
                            ResourceConfiguration: '',
                            Unread: true,
                            LatestResult: { CompleteMessage: '' },
                            NewRecord: () => undefined,
                            Save: vi.fn(async () => {
                                const id = `notif-f2-retry-${savedNotifications.length + 1}`;
                                rec['ID'] = id;
                                savedNotifications.push({
                                    ID: id,
                                    ResourceConfiguration: String(rec['ResourceConfiguration'] ?? ''),
                                });
                                return true;
                            }),
                        };
                        return rec;
                    }),
                    RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                        if (params.EntityName === 'MJ: User Notifications') {
                            dedupeCalls += 1;
                            dedupeFilterHistory.push(params.ExtraFilter ?? '');
                            if (dedupeCalls === 1) {
                                return {
                                    Success: false,
                                    TotalRowCount: 0,
                                    Results: [],
                                    ErrorMessage: 'Transient network timeout during dedupe check',
                                };
                            }
                            if (existingOnSecondLookup) {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: existingOnSecondLookup.ID,
                                            ResourceConfiguration: JSON.stringify({
                                                CaptureID: existingOnSecondLookup.CaptureID,
                                            }),
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
                    RunViews: vi.fn(async (inputs: Array<{ EntityName: string }>) =>
                        inputs.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }))
                    ),
                }) as unknown as GraphQLDataProvider;

            sessionStore['mj_ext_pending_inbox_captures'] = [
                makeStaleReclaimEntry('cap-f2-retry-commit', 'Retry Then Commit Thread', 'private'),
            ];
            sessionStore['mj_ext_resolved_inbox_captures'] = [];

            const panelA = createComponent();
            const providerA = makePrivateProvider(null);
            attachSignedInProvider(panelA, providerA);
            await (
                panelA as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(providerA, TEST_USER, 0);

            // Immediately after first lookup failure: claim released, draft still queued, 'Will retry', no failed tombstone, 0 saves
            expect(dedupeCalls).toBe(1);
            expect(savedNotifications.length).toBe(0);
            const pendingAfterLookupFail = sessionStore['mj_ext_pending_inbox_captures'] as Array<{
                Draft: { CaptureID: string };
                ClaimedByInstanceId?: string;
            }>;
            expect(pendingAfterLookupFail.length).toBe(1);
            expect(pendingAfterLookupFail[0].Draft.CaptureID).toBe('cap-f2-retry-commit');
            expect(pendingAfterLookupFail[0].ClaimedByInstanceId).toBeUndefined();
            expect((sessionStore['mj_ext_resolved_inbox_captures'] as unknown[]).length).toBe(0);
            const itemA = panelA.CapturedInboxItems.find((i) => i.CaptureID === 'cap-f2-retry-commit');
            expect(itemA?.Status).toBe('pending');
            expect(itemA?.TimeLabel).toBe('Will retry');

            // Advance timers past initial 2s dedupe retry backoff -> retries with ForceServerDedupeCheck using same CaptureID
            await vi.advanceTimersByTimeAsync(2_500);

            expect(dedupeCalls).toBe(2);
            expect(dedupeFilterHistory[0]).toContain('cap-f2-retry-commit');
            expect(dedupeFilterHistory[1]).toContain('cap-f2-retry-commit');
            expect(savedNotifications.length).toBe(1);
            expect(savedNotifications[0].ResourceConfiguration).toContain('"CaptureID":"cap-f2-retry-commit"');
            const itemAAfter = panelA.CapturedInboxItems.find((i) => i.CaptureID === 'cap-f2-retry-commit');
            expect(itemAAfter?.Status).toBe('saved');
            expect(itemAAfter?.TimeLabel).toBe('Saved');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
            const resolvedA = sessionStore['mj_ext_resolved_inbox_captures'] as Array<{
                CaptureID: string;
                Resolution: string;
            }>;
            expect(resolvedA.some((r) => r.CaptureID === 'cap-f2-retry-commit' && r.Resolution === 'committed')).toBe(true);
            panelA.ngOnDestroy();

            // Scenario B: Private capture dedupe lookup fails once, then on retry discovers the other panel
            // ALREADY saved it -> marks saved with ExistingRecordID and creates 0 duplicates.
            dedupeCalls = 0;
            dedupeFilterHistory.length = 0;
            savedNotifications.length = 0;
            sessionStore['mj_ext_pending_inbox_captures'] = [
                makeStaleReclaimEntry('cap-f2-already-saved', 'Already Saved By Other Panel', 'private'),
            ];
            sessionStore['mj_ext_resolved_inbox_captures'] = [];

            const panelB = createComponent();
            const providerB = makePrivateProvider({
                ID: 'notif-existing-from-panel-1',
                CaptureID: 'cap-f2-already-saved',
            });
            attachSignedInProvider(panelB, providerB);
            await (
                panelB as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(providerB, TEST_USER, 0);

            expect(dedupeCalls).toBe(1);
            expect(
                panelB.CapturedInboxItems.find((i) => i.CaptureID === 'cap-f2-already-saved')?.TimeLabel
            ).toBe('Will retry');

            await vi.advanceTimersByTimeAsync(2_500);

            expect(dedupeCalls).toBe(2);
            expect(savedNotifications.length).toBe(0);
            const itemBAfter = panelB.CapturedInboxItems.find((i) => i.CaptureID === 'cap-f2-already-saved');
            expect(itemBAfter?.Status).toBe('saved');
            expect(itemBAfter?.TimeLabel).toBe('Saved');
            expect(itemBAfter?.PersistedRecordID).toBe('notif-existing-from-panel-1');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
            panelB.ngOnDestroy();

            // Scenario C: Shared capture where FindExistingSharedCapture fails once -> releases claim & retries ->
            // second lookup succeeds (not found) -> PersistSharedCapture rejects -> writes 'failed' tombstone!
            let sharedLookupAttempts = 0;
            const findShared = vi.fn(async (captureId: string) => {
                sharedLookupAttempts += 1;
                if (sharedLookupAttempts === 1) {
                    return {
                        Checked: false,
                        ExistingRecordID: null,
                        ErrorMessage: 'Transient gateway timeout',
                    };
                }
                expect(captureId).toBe('cap-f2-shared-reject');
                return { Checked: true, ExistingRecordID: null };
            });
            const persistShared = vi.fn(async () => ({
                Success: false,
                ErrorMessage: 'Server rejected shared capture payload',
            }));
            const customInbox = new InboxCaptureProvider();
            customInbox.TeamSharingEnabled = true;
            customInbox.FindExistingSharedCapture = findShared;
            customInbox.PersistSharedCapture = persistShared;
            ExtensionContextProviderRegistry.Instance.RegisterProvider(customInbox);

            sessionStore['mj_ext_pending_inbox_captures'] = [
                makeStaleReclaimEntry('cap-f2-shared-reject', 'Shared Reject After Dedupe Retry', 'shared'),
            ];
            sessionStore['mj_ext_resolved_inbox_captures'] = [];

            const panelC = createComponent();
            const mockC = createMockAuthenticatedProvider();
            attachSignedInProvider(panelC, mockC.provider);
            await (
                panelC as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(mockC.provider, TEST_USER, 0);

            expect(findShared).toHaveBeenCalledTimes(1);
            expect(persistShared).toHaveBeenCalledTimes(0);
            expect(
                panelC.CapturedInboxItems.find((i) => i.CaptureID === 'cap-f2-shared-reject')?.TimeLabel
            ).toBe('Will retry');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(1);

            await vi.advanceTimersByTimeAsync(2_500);

            expect(findShared).toHaveBeenCalledTimes(2);
            expect(persistShared).toHaveBeenCalledTimes(1);
            expect(persistShared).toHaveBeenCalledWith(
                expect.objectContaining({ CaptureID: 'cap-f2-shared-reject' }),
                expect.anything()
            );
            const itemCAfter = panelC.CapturedInboxItems.find((i) => i.CaptureID === 'cap-f2-shared-reject');
            expect(itemCAfter?.Status).toBe('failed');
            expect(itemCAfter?.TimeLabel).toBe('Save failed');
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
            const resolvedC = sessionStore['mj_ext_resolved_inbox_captures'] as Array<{
                CaptureID: string;
                Resolution: string;
            }>;
            expect(
                resolvedC.some((r) => r.CaptureID === 'cap-f2-shared-reject' && r.Resolution === 'failed')
            ).toBe(true);
            panelC.ngOnDestroy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Cycle 4 F-2: propagates truncated lookup status to Side Panel dossier, hides Create button and quick action, and shows neutral Could not confirm copy', async () => {
        const liUrl = 'https://www.linkedin.com/in/john';
        const liSnap: BrowserPageStateSnapshot = {
            Url: liUrl,
            Title: 'John Doe - Staff Engineer | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'John Doe Staff Engineer',
            OpenGraph: { 'og:title': 'John Doe - Staff Engineer | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        const truncatedContactMethodsRows = Array.from({ length: 25 }, (_, i) => ({
            Data: JSON.stringify({
                ID: `cm-trunc-${i}`,
                PersonID: `person-other-${i}`,
                Person: `Other Host ${i}`,
                ContactType: 'LinkedIn',
                Value: `https://mirror-${i}.example.com/in/john`,
            }),
        }));

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 88, active: true, windowId: 1, url: liUrl }]),
                sendMessage: vi.fn(async () => liSnap),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 40,
                                        Results: truncatedContactMethodsRows,
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
        comp.IsSignedIn = true;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';

        await comp.ScanActiveTab();

        expect(comp.PageDossier).not.toBeNull();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.PageDossier?.LookupTruncated).toBe(true);
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.HeroSyncStatusLabel).toBe('Could not confirm match · Search in workspace');
        expect(comp.HeroSyncStatusLabel).not.toContain('Not in');
        expect(comp.HeroPrimaryMetric).toEqual({
            Label: 'Record Status',
            Value: 'Could not confirm',
            Sub: 'Verify in workspace',
        });
        expect(
            comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')
        ).toBe(false);

        // Control: non-truncated genuine 0-row unmatched lookup STILL allows Create
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map(() => ({
                                Success: true,
                                TotalRowCount: 0,
                                Results: [],
                            })),
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            })
        );

        await comp.ScanActiveTab();
        expect(comp.PageDossier?.LookupTruncated).toBe(false);
        expect(comp.CanCreateFromPage).toBe(true);
        expect(
            comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')
        ).toBe(true);

        comp.ngOnDestroy();
    });

    it('Cycle 4 F-3: scopes pending Inbox captures and tombstones by WorkspaceScopeKey so switching servers with the same UserID produces zero saves on Server B', async () => {
        vi.useFakeTimers();
        const sessionStore: Record<string, unknown> = {};
        vi.stubGlobal('chrome', {
            storage: {
                session: {
                    get: vi.fn((keyOrKeys: string | string[], cb: (items: Record<string, unknown>) => void) => {
                        const keys = Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys];
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in sessionStore) {
                                out[k] = structuredClone(sessionStore[k]);
                            }
                        }
                        cb(out);
                    }),
                    set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                        for (const [k, v] of Object.entries(items)) {
                            sessionStore[k] = structuredClone(v);
                        }
                        cb?.();
                    }),
                    remove: vi.fn((keys: string | string[], cb?: () => void) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) {
                            delete sessionStore[k];
                        }
                        cb?.();
                    }),
                },
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        const serverAUrl = 'https://prod.example.com/graphql';
        const serverBUrl = 'https://staging.example.com/graphql';
        const serverAScopeKey = `${TEST_USER.ID}@${serverAUrl}`;

        try {
            // 1. User captures a page on Server A (with LinkedRecordID from Server A)
            const comp = createComponent();
            const mockServerA = createMockAuthenticatedProvider();
            attachSignedInProvider(comp, mockServerA.provider);
            comp.ConnectedServerUrl = serverAUrl;
            comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/server-a-thread';
            comp.ActiveHostLabel = 'mail.google.com';
            comp.PageSnapshot = {
                Url: comp.ActiveTabUrl,
                Title: 'Confidential Prod Deal Thread — Gmail',
                Hostname: 'mail.google.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Confidential prod deal',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
            comp.PageDossier = {
                EntityType: 'MJ_BizApps_Common: People',
                RuleName: 'LinkedIn',
                TargetEntityName: 'MJ_BizApps_Common: People',
                LookupFilter: '',
                SearchQuery: '',
                DisplayName: 'Prod Contact',
                Subtitle: 'CEO',
                BadgeText: 'Person',
                MatchedInMJ: true,
                MatchedRecordID: TEST_RECORD_ID_A,
                MatchedEntityName: 'MJ_BizApps_Common: People',
                Fields: {},
                FieldEntries: [],
                Facets: [],
            };

            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await vi.advanceTimersByTimeAsync(100);

            const queuedOnA = sessionStore['mj_ext_pending_inbox_captures'] as Array<{
                UserID: string;
                WorkspaceScopeKey: string;
                Draft: { CaptureID: string; LinkedRecordID: string | null };
            }>;
            expect(queuedOnA.length).toBe(1);
            expect(queuedOnA[0].WorkspaceScopeKey).toBe(serverAScopeKey);
            expect(queuedOnA[0].Draft.LinkedRecordID).toBe(TEST_RECORD_ID_A);
            const capturedOnAId = queuedOnA[0].Draft.CaptureID;

            // Also seed a second expired Server A capture (simulating a 'Will retry' dedupe-loop entry)
            sessionStore['mj_ext_pending_inbox_captures'] = [
                ...queuedOnA,
                {
                    UserID: TEST_USER.ID,
                    WorkspaceScopeKey: serverAScopeKey,
                    Draft: {
                        CaptureID: 'cap-server-a-will-retry',
                        Channel: 'Gmail',
                        SourceUrl: 'https://mail.google.com/mail/u/0/#inbox/server-a-retry',
                        Subject: 'Server A Retrying Thread',
                        SenderOrSite: 'mail.google.com',
                        LinkedEntityName: 'MJ_BizApps_Common: People',
                        LinkedRecordID: TEST_RECORD_ID_A,
                        LinkedRecordDisplayName: 'Prod Contact',
                        VisibilityMode: 'private',
                        VisibilityLabel: 'Only Me',
                        PayloadStrategy: 'PrivateLink',
                        CapturedAtIso: new Date(Date.now() - 60_000).toISOString(),
                        UndoExpiresAtIso: new Date(Date.now() - 50_000).toISOString(),
                        UndoWindowMs: 10_000,
                    },
                },
            ];

            // 2. Switch to Server B WITHOUT signing out, using the EXACT SAME TEST_USER.ID
            const mockServerB = createMockAuthenticatedProvider();
            comp.ConnectedServerUrl = serverBUrl;
            comp.GraphQLProvider = mockServerB.provider;
            comp.Provider = mockServerB.provider;
            await (
                comp as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(mockServerB.provider, TEST_USER, 0);

            // Advance well past both the 10s undo window and retry windows
            await vi.advanceTimersByTimeAsync(20_000);

            // CRITICAL: ZERO saves on Server B, and Server A's durable entries remain untouched for Server A!
            expect(mockServerB.createdEntities.length).toBe(0);
            expect(mockServerB.getEntityObject).not.toHaveBeenCalled();
            const stillQueuedAfterServerB = sessionStore['mj_ext_pending_inbox_captures'] as Array<{
                WorkspaceScopeKey: string;
                Draft: { CaptureID: string };
            }>;
            expect(stillQueuedAfterServerB.map((e) => e.Draft.CaptureID)).toEqual([
                capturedOnAId,
                'cap-server-a-will-retry',
            ]);
            expect(stillQueuedAfterServerB.every((e) => e.WorkspaceScopeKey === serverAScopeKey)).toBe(true);

            // 3. Switching back to Server A DOES recover and commit Server A's captures onto Server A
            comp.ConnectedServerUrl = serverAUrl;
            comp.GraphQLProvider = mockServerA.provider;
            comp.Provider = mockServerA.provider;
            await (
                comp as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(mockServerA.provider, TEST_USER, 0);

            await vi.advanceTimersByTimeAsync(500);

            const savedOnA = mockServerA.createdEntities.filter(
                (e) => e.EntityName === 'MJ: User Notifications'
            );
            expect(savedOnA.length).toBe(2);
            expect(mockServerB.createdEntities.length).toBe(0);
            expect((sessionStore['mj_ext_pending_inbox_captures'] as unknown[]).length).toBe(0);
            const resolvedOnA = sessionStore['mj_ext_resolved_inbox_captures'] as Array<{
                CaptureID: string;
                WorkspaceScopeKey: string;
                Resolution: string;
            }>;
            expect(resolvedOnA.every((r) => r.WorkspaceScopeKey === serverAScopeKey)).toBe(true);
            comp.ngOnDestroy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Cycle 4 F-1: emits explicit LookupStatus + RequiresConfirmationBeforeWrite and omits ProposedFields in AgentAppContext for ambiguous, truncated, and failed lookups, while preserving ProposedFields for confirmed non-matches', async () => {
        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        const baseDossier = {
            EntityType: 'MJ_BizApps_Common: People',
            RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
            TargetEntityName: 'MJ_BizApps_Common: People',
            LookupFilter: '',
            SearchQuery: 'Jane Doe',
            DisplayName: 'Jane Doe',
            Subtitle: 'VP Operations',
            BadgeText: 'LinkedIn',
            MatchedInMJ: false,
            MatchedRecordID: null,
            MatchedEntityName: null,
            Fields: { DisplayName: 'Jane Doe', Title: 'VP Operations' },
            FieldEntries: [{ Key: 'DisplayName', Value: 'Jane Doe' }],
            Facets: [],
        };
        const rebuild = () =>
            (comp as unknown as { rebuildAgentAppContext: () => void }).rebuildAgentAppContext();
        const readContext = () => {
            const additional = (comp.AgentAppContext?.AdditionalContext ?? {}) as Record<string, unknown>;
            const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
            const matched = (additional[matchedKey] ?? {}) as Record<string, unknown>;
            const instructions = String(additional['SpecialAgentInstructions'] ?? '');
            return { matched, instructions };
        };

        // 1. Ambiguous lookup (2 matching People) -> LookupStatus: 'ambiguous', no ProposedFields, write guard ON
        comp.PageDossier = {
            ...baseDossier,
            AmbiguousMatchCount: 2,
            LookupTruncated: false,
            LookupError: null,
        };
        rebuild();
        const ambiguousCtx = readContext();
        expect(ambiguousCtx.matched['MatchedInMJ']).toBe(false);
        expect(ambiguousCtx.matched['LookupStatus']).toBe('ambiguous');
        expect(ambiguousCtx.matched['CandidateCount']).toBe(2);
        expect(ambiguousCtx.matched['RequiresConfirmationBeforeWrite']).toBe(true);
        expect(ambiguousCtx.matched['ProposedFields']).toBeUndefined();
        expect(ambiguousCtx.instructions).toContain('LookupStatus: "ambiguous"');
        expect(ambiguousCtx.instructions).toContain('do NOT create a duplicate record automatically');

        // 2. Truncated lookup -> LookupStatus: 'inconclusive', no ProposedFields, write guard ON
        comp.PageDossier = {
            ...baseDossier,
            AmbiguousMatchCount: 0,
            LookupTruncated: true,
            LookupError: null,
        };
        rebuild();
        const truncatedCtx = readContext();
        expect(truncatedCtx.matched['MatchedInMJ']).toBe(false);
        expect(truncatedCtx.matched['LookupStatus']).toBe('inconclusive');
        expect(truncatedCtx.matched['RequiresConfirmationBeforeWrite']).toBe(true);
        expect(truncatedCtx.matched['ProposedFields']).toBeUndefined();
        expect(truncatedCtx.instructions).toContain('LookupStatus: "inconclusive"');
        expect(truncatedCtx.instructions).toContain('do NOT create a duplicate record automatically');

        // 3. Failed lookup (e.g. permission denied) -> LookupStatus: 'error', no ProposedFields, write guard ON
        comp.PageDossier = {
            ...baseDossier,
            AmbiguousMatchCount: 0,
            LookupTruncated: false,
            LookupError: 'Permission denied on MJ_BizApps_Common: People',
        };
        rebuild();
        const errorCtx = readContext();
        expect(errorCtx.matched['MatchedInMJ']).toBe(false);
        expect(errorCtx.matched['LookupStatus']).toBe('error');
        expect(errorCtx.matched['RequiresConfirmationBeforeWrite']).toBe(true);
        expect(errorCtx.matched['ProposedFields']).toBeUndefined();
        expect(errorCtx.instructions).toContain('LookupStatus: "error"');
        expect(errorCtx.instructions).toContain('do NOT create a new record automatically');

        // 4. Confirmed non-match -> preserves original ProposedFields payload without false write guard
        comp.PageDossier = {
            ...baseDossier,
            AmbiguousMatchCount: 0,
            LookupTruncated: false,
            LookupError: null,
        };
        rebuild();
        const notFoundCtx = readContext();
        expect(notFoundCtx.matched['MatchedInMJ']).toBe(false);
        expect(notFoundCtx.matched['LookupStatus']).toBeUndefined();
        expect(notFoundCtx.matched['RequiresConfirmationBeforeWrite']).toBeUndefined();
        expect(notFoundCtx.matched['ProposedFields']).toEqual({
            DisplayName: 'Jane Doe',
            Title: 'VP Operations',
        });
        expect(notFoundCtx.instructions).not.toContain('LookupStatus:');

        comp.ngOnDestroy();
    });

    it('Cycle 4 F-2 & F-3: keeps Inbox capture workspace scope pinned to connected provider when OnServerUrlInput edits the draft URL mid-undo-window or pre-capture, and uses plain-English SupportPermissionOptions when Under the Hood is OFF', async () => {
        vi.useFakeTimers();
        try {
            const sessionStore: Record<string, unknown> = {};
            vi.stubGlobal('chrome', {
                storage: {
                    session: {
                        get: vi.fn((keys: string[], cb: (items: Record<string, unknown>) => void) => {
                            const out: Record<string, unknown> = {};
                            for (const k of keys) {
                                if (k in sessionStore) {
                                    out[k] = sessionStore[k];
                                }
                            }
                            cb(out);
                        }),
                        set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                            Object.assign(sessionStore, items);
                            cb?.();
                        }),
                    },
                    local: {
                        get: vi.fn((_k: string[], cb: (items: Record<string, unknown>) => void) => cb({})),
                        set: vi.fn((_items: Record<string, unknown>, cb?: () => void) => cb?.()),
                    },
                },
                runtime: { onMessage: { addListener: vi.fn() } },
            });

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

            // F-3: Plain-English permission labels by default; technical labels only when Under the Hood is ON
            expect(comp.UnderTheHoodEnabled).toBe(false);
            const defaultLabels = comp.SupportPermissionOptions.map((o) => o.Label).join(' | ');
            expect(defaultLabels).not.toContain('Pre-Act Hook');
            expect(defaultLabels).not.toContain('Read-Only Perception');
            expect(defaultLabels).not.toContain('Non-Mutating');

            comp.UnderTheHoodEnabled = true;
            const techLabels = comp.SupportPermissionOptions.map((o) => o.Label).join(' | ');
            expect(techLabels).toContain('Full Pre-Act Hook');
            comp.UnderTheHoodEnabled = false;

            // F-2 Case 1: Connected to Server A, queue Inbox capture, then edit URL input mid-undo-window without connecting
            const serverAUrl = 'https://prod-a.example.com/graphql';
            const serverBUrl = 'https://staging-b.example.com/graphql';
            const serverAScopeKey = `${TEST_USER.ID.toLowerCase()}@https://prod-a.example.com/graphql`;
            const mockServerA = createMockAuthenticatedProvider();
            comp.ConnectedServerUrl = serverAUrl;
            attachSignedInProvider(comp, mockServerA.provider);
            await (
                comp as unknown as {
                    hydrateUserExtensionWorkspaceData: (
                        p: GraphQLDataProvider,
                        u: UserInfo,
                        seq: number,
                        url?: string
                    ) => Promise<void>;
                }
            ).hydrateUserExtensionWorkspaceData(mockServerA.provider, TEST_USER, 0, serverAUrl);

            comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/mid-edit-1';
            comp.PageSnapshot = {
                Url: comp.ActiveTabUrl,
                Title: 'Mid-Edit Capture 1',
                Hostname: 'mail.google.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Server A thread',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };

            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await Promise.resolve();
            await Promise.resolve();

            // Simulate user typing a different server URL in Advanced connection options WITHOUT clicking Save & Connect
            const fakeInput = document.createElement('input');
            fakeInput.value = serverBUrl;
            comp.OnServerUrlInput({ target: fakeInput } as unknown as Event);
            expect(comp.ConnectedServerUrl).toBe(serverBUrl);

            // Advance past the 10-second undo window: capture MUST still commit cleanly to Server A!
            await vi.advanceTimersByTimeAsync(10_500);
            const savedAfterMidEdit = mockServerA.createdEntities.filter(
                (e) => e.EntityName === 'MJ: User Notifications'
            );
            expect(savedAfterMidEdit.length).toBe(1);
            expect(comp.CapturedInboxItems[0]?.Status).toBe('saved');

            // F-2 Case 2: Capturing ANOTHER item while the draft input still holds Server B (not connected)
            // MUST still tag the durable entry with Server A's workspace scope and commit to Server A!
            comp.ActiveTabUrl = 'https://mail.google.com/mail/u/0/#inbox/after-edit-2';
            comp.PageSnapshot = {
                ...comp.PageSnapshot,
                Url: comp.ActiveTabUrl,
                Title: 'After-Edit Capture 2',
            };
            expect(comp.OnCaptureCurrentPageToInbox()).toBe(true);
            await Promise.resolve();
            await Promise.resolve();

            const queuedAfterEdit = sessionStore['mj_ext_pending_inbox_captures'] as Array<{
                WorkspaceScopeKey: string;
                Draft: { CaptureID: string };
            }>;
            expect(queuedAfterEdit.length).toBe(1);
            expect(queuedAfterEdit[0].WorkspaceScopeKey).toBe(serverAScopeKey);

            await vi.advanceTimersByTimeAsync(10_500);
            const totalSavedOnA = mockServerA.createdEntities.filter(
                (e) => e.EntityName === 'MJ: User Notifications'
            );
            expect(totalSavedOnA.length).toBe(2);
            comp.ngOnDestroy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Cycle 2 F-1: turning on a Connected App whose active rule needs uncaptured DOM selectors triggers a fresh ScanActiveTab so the existing record matches instead of offering Create', async () => {
        const crmUrl = 'https://crm.acme.example.com/deals/99';
        const pageStatePayloads: Array<Record<string, unknown> | undefined> = [];

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 309, active: true, windowId: 1, url: crmUrl }]),
                sendMessage: vi.fn(
                    async (
                        _tabId: number,
                        msg: { Type: string; Payload?: Record<string, unknown> }
                    ) => {
                        if (msg.Type === 'MJ_CS_GET_PAGE_STATE') {
                            pageStatePayloads.push(msg.Payload);
                            const capturedSignals: Record<string, string> = {};
                            const rawJson = String(msg.Payload?.['SignalSelectorsJson'] ?? '');
                            if (rawJson) {
                                const parsed = JSON.parse(rawJson) as Array<{
                                    Selector?: string;
                                    Key?: string;
                                }>;
                                if (parsed.some((d) => d.Selector === 'h1.deal-title')) {
                                    capturedSignals['h1.deal-title'] = 'Acme Enterprise Renewal';
                                }
                            }
                            return {
                                Url: crmUrl,
                                Title: 'Deal #99 | Acme CRM',
                                Hostname: 'crm.acme.example.com',
                                ViewportWidth: 1280,
                                ViewportHeight: 800,
                                InteractiveElements: [],
                                VisibleTextExcerpt: 'Acme Enterprise Renewal',
                                OpenGraph: {},
                                SchemaOrgEntities: [],
                                MetaTags: {},
                                CapturedSignals: capturedSignals,
                                IsAuthOrMfaScreen: false,
                                ActiveBackend: 'content-script',
                                CapturedAtIso: new Date().toISOString(),
                            };
                        }
                        return { Success: true };
                    }
                ),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const parsed = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                };
                const inputs = parsed.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: 'app-bizapps-sales',
                                                    Name: 'Sales',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            ContextRules: [
                                                                {
                                                                    Key: 'sales.deal.by-title',
                                                                    SourceApp: 'bizapps-sales',
                                                                    Name: 'Sales Deal by Heading Selector',
                                                                    Priority: 12,
                                                                    IsActive: true,
                                                                    UrlMatch: {
                                                                        IncludePatterns: [
                                                                            '*://crm.acme.example.com/deals/*',
                                                                        ],
                                                                    },
                                                                    Extractor: {
                                                                        DriverClass: 'StandardPageExtractor',
                                                                        Selectors: {
                                                                            dealTitle: {
                                                                                Source: 'css-text',
                                                                                Expression: 'h1.deal-title',
                                                                            },
                                                                        },
                                                                    },
                                                                    EntityResolution: {
                                                                        EntityName: 'MJ_BizApps_Sales: Deals',
                                                                        FilterTemplate:
                                                                            "Name = '{{dealTitle}}'",
                                                                        MaxRows: 5,
                                                                    },
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (
                                    inp.EntityName === 'MJ_BizApps_Sales: Deals' &&
                                    (inp.ExtraFilter ?? '').includes('Acme Enterprise Renewal')
                                ) {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    ID: TEST_RECORD_ID_B,
                                                    Name: 'Acme Enterprise Renewal',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                        },
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        const mock = createMockAuthenticatedProvider();
        attachSignedInProvider(comp, mock.provider);
        (comp as unknown as { installedEntityNameSet: Set<string> }).installedEntityNameSet =
            new Set([
                'mj_bizapps_common: organizations',
                'mj_bizapps_sales: deals',
            ]);
        await (
            comp as unknown as { loadInstalledOpenAppMetadata: () => Promise<void> }
        ).loadInstalledOpenAppMetadata();

        // 1. Turn Sales & Deals OFF and scan the CRM page
        comp.OnToggleConnectedApp('bizapps-sales');
        expect(comp.IsConnectedAppEnabled('bizapps-sales')).toBe(false);
        pageStatePayloads.length = 0;

        await comp.ScanActiveTab();
        expect(pageStatePayloads.length).toBe(1);
        expect(String(pageStatePayloads[0]?.['SignalSelectorsJson'] ?? '')).not.toContain(
            'h1.deal-title'
        );
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);

        // 2. Turn Sales & Deals ON -> MUST trigger a second MJ_CS_GET_PAGE_STATE carrying h1.deal-title
        //    and resolve the existing CRM deal instead of leaving it unmatched / offering Create.
        comp.OnToggleConnectedApp('bizapps-sales');
        expect(comp.IsConnectedAppEnabled('bizapps-sales')).toBe(true);

        await vi.waitFor(() => {
            expect(pageStatePayloads.length).toBeGreaterThanOrEqual(2);
            expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        });

        const secondSelectors = JSON.parse(
            String(pageStatePayloads[pageStatePayloads.length - 1]?.['SignalSelectorsJson'] ?? '[]')
        ) as Array<{ Source: string; Selector: string; Key?: string }>;
        expect(secondSelectors).toContainEqual({
            Source: 'DomCssSelector',
            Selector: 'h1.deal-title',
            Key: 'dealTitle',
        });
        expect(comp.PageDossier?.MatchedEntityName).toBe('MJ_BizApps_Sales: Deals');
        expect(comp.PageDossier?.MatchedRecordID).toBe(TEST_RECORD_ID_B);
        expect(comp.CanCreateFromPage).toBe(false);

        comp.ngOnDestroy();
    });

    it('Cycle 3 F-1: matches single non-ID and composite primary keys in Side Panel via GraphQL PrimaryKey and EntityInfo, hides Create, preserves dynamic facet non-ID keys, and fails closed on unresolvable keys', async () => {
        const makeEntityInfo = (id: string, name: string, pkNames: string[]): EntityInfo =>
            ({
                ID: id,
                Name: name,
                DisplayName: name,
                PrimaryKeys: pkNames.map((n) => ({ Name: n })),
                FirstPrimaryKey: { Name: pkNames[0] },
            }) as unknown as EntityInfo;

        const readAgentMatchedRecord = (comp: ExtensionSidePanelRootComponent) => {
            const additional = (comp.AgentAppContext?.AdditionalContext ?? {}) as Record<
                string,
                unknown
            >;
            const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
            return {
                matched: (additional[matchedKey] ?? {}) as Record<string, unknown>,
                instructions: String(additional['SpecialAgentInstructions'] ?? ''),
            };
        };

        class ExternalCrmSinglePkProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'external-crm-single-pk';
            public readonly OpenAppSlug = 'external-crm';
            public readonly FriendlyName = 'External CRM';
            public readonly FriendlyDescription = 'Matches external individuals by non-ID key';
            public readonly DisplayName = 'External CRM';
            public readonly Priority = 5;

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'ExternalCRM Individual',
                        UrlPattern: '*://single-pk.example.com/*',
                        Signals: [],
                        TargetEntityName: 'ExternalCRM: Individuals',
                        LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
                        AllowCreateIfUnmatched: true,
                    },
                ];
            }

            public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                return [];
            }
        }

        class ExternalErpCompositePkProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'external-erp-composite-pk';
            public readonly OpenAppSlug = 'external-erp';
            public readonly FriendlyName = 'External ERP';
            public readonly FriendlyDescription = 'Matches external order lines by composite key';
            public readonly DisplayName = 'External ERP';
            public readonly Priority = 6;

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'ExternalERP Order Line',
                        UrlPattern: '*://composite-pk.example.com/*',
                        Signals: [],
                        TargetEntityName: 'ExternalERP: Order Lines',
                        LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
                        AllowCreateIfUnmatched: true,
                    },
                ];
            }

            public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                return [];
            }
        }

        const singleProvider = new ExternalCrmSinglePkProvider();
        const compositeProvider = new ExternalErpCompositePkProvider();
        ExtensionContextProviderRegistry.Instance.RegisterProvider(singleProvider);
        ExtensionContextProviderRegistry.Instance.RegisterProvider(compositeProvider);

        const entityRegistry = new Map<string, EntityInfo>([
            [
                'externalcrm: individuals',
                makeEntityInfo('e-ind', 'ExternalCRM: Individuals', ['individual_id']),
            ],
            [
                'externalcrm: custom deals',
                makeEntityInfo('e-cdeal', 'ExternalCRM: Custom Deals', ['deal_code']),
            ],
            [
                'externalerp: order lines',
                makeEntityInfo('e-ordline', 'ExternalERP: Order Lines', ['OrderID', 'LineNo']),
            ],
        ]);

        let currentMode: 'single-pk-graphql' | 'composite-pk-metadata' | 'unresolvable-pk' =
            'single-pk-graphql';

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                };
                const inputs = body.variables?.input ?? [];
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ: Applications') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    Name: 'ExternalCRM',
                                                    AgentSettings: JSON.stringify({
                                                        BrowserExtension: {
                                                            EntityFacets: [
                                                                {
                                                                    Key: 'ext.custom-deals',
                                                                    AnchorEntityName:
                                                                        'ExternalCRM: Individuals',
                                                                    FacetEntityName:
                                                                        'ExternalCRM: Custom Deals',
                                                                    ForeignKeyField: 'IndividualID',
                                                                    HeaderLabel: 'Custom Deals',
                                                                    TitleField: 'DealTitle',
                                                                    SourceApp: 'ExternalCRM',
                                                                },
                                                            ],
                                                        },
                                                    }),
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'ExternalCRM: Individuals') {
                                    if (currentMode === 'single-pk-graphql') {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    PrimaryKey: [
                                                        {
                                                            FieldName: 'individual_id',
                                                            Value: '42',
                                                        },
                                                    ],
                                                    Data: JSON.stringify({
                                                        individual_id: '42',
                                                        Name: 'Acme Individual',
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    external_pk: '99',
                                                    Name: 'Unresolvable Record',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'ExternalCRM: Custom Deals') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                PrimaryKey: [
                                                    { FieldName: 'deal_code', Value: 'DEAL-7' },
                                                ],
                                                Data: JSON.stringify({
                                                    deal_code: 'DEAL-7',
                                                    DealTitle: 'Renewal Q4',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'ExternalERP: Order Lines') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                // Intentionally omit GraphQL PrimaryKey wrapper to prove EntityInfo composite resolution
                                                Data: JSON.stringify({
                                                    OrderID: 'ORD-100',
                                                    LineNo: 2,
                                                    Name: 'Composite Order Line',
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        const mock = createMockAuthenticatedProvider();
        const providerWithEntities = {
            ...mock.provider,
            EntityByName: (name: string) => entityRegistry.get(name.trim().toLowerCase()),
        } as unknown as GraphQLDataProvider;
        attachSignedInProvider(comp, providerWithEntities);
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        (comp as unknown as { installedEntityNameSet: Set<string> }).installedEntityNameSet =
            new Set([
                'externalcrm: individuals',
                'externalcrm: custom deals',
                'externalerp: order lines',
            ]);

        const internals = comp as unknown as {
            extractLivePageSignals: (snap: BrowserPageStateSnapshot) => unknown;
            resolveLiveMjBraiding: (dossier: unknown) => Promise<typeof comp.PageDossier>;
            rebuildAgentAppContext: () => void;
            syncEnabledProvidersToContextEngine: () => void;
        };
        internals.syncEnabledProvidersToContextEngine();

        // 1. Single non-ID key (`individual_id: '42'`) + dynamic facet non-ID key (`deal_code: 'DEAL-7'`)
        currentMode = 'single-pk-graphql';
        comp.ActiveTabUrl = 'https://single-pk.example.com/contact/42';
        comp.PageSnapshot = {
            Url: comp.ActiveTabUrl,
            Title: 'Acme Individual',
            Hostname: 'single-pk.example.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Acme Individual',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const singleDossier = await internals.resolveLiveMjBraiding(
            internals.extractLivePageSignals(comp.PageSnapshot)
        );
        comp.PageDossier = singleDossier;
        internals.rebuildAgentAppContext();

        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe('42');
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.PageDossier?.LookupPending).toBe(false);
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(
            false
        );
        const singleCtx = readAgentMatchedRecord(comp);
        expect(singleCtx.matched['MatchedInMJ']).toBe(true);
        expect(singleCtx.matched['RecordID']).toBe('42');
        expect(singleCtx.matched['ProposedFields']).toBeUndefined();
        expect(comp.PageDossier?.Facets.length).toBe(1);
        expect(comp.PageDossier?.Facets[0].Items[0].RecordID).toBe('DEAL-7');

        // 2. Composite key (`OrderID: 'ORD-100', LineNo: 2`) resolved via EntityInfo metadata
        currentMode = 'composite-pk-metadata';
        comp.ActiveTabUrl = 'https://composite-pk.example.com/order/100/2';
        comp.PageSnapshot = {
            ...comp.PageSnapshot,
            Url: comp.ActiveTabUrl,
            Hostname: 'composite-pk.example.com',
            Title: 'Composite Order Line',
        };
        const compositeDossier = await internals.resolveLiveMjBraiding(
            internals.extractLivePageSignals(comp.PageSnapshot)
        );
        comp.PageDossier = compositeDossier;
        internals.rebuildAgentAppContext();

        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe('OrderID|ORD-100||LineNo|2');
        expect(comp.PageDossier?.LookupError).toBeNull();
        expect(comp.PageDossier?.LookupPending).toBe(false);
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(
            false
        );
        const compositeCtx = readAgentMatchedRecord(comp);
        expect(compositeCtx.matched['MatchedInMJ']).toBe(true);
        expect(compositeCtx.matched['RecordID']).toBe('OrderID|ORD-100||LineNo|2');
        expect(compositeCtx.matched['ProposedFields']).toBeUndefined();

        // 3. Unresolvable primary key (lightweight mode before metadata loads AND no GraphQL PrimaryKey) ->
        //    MUST fail closed: LookupError populated, CanCreateFromPage === false, write guard ON
        currentMode = 'unresolvable-pk';
        comp.IsProviderReady = false;
        comp.GraphQLProvider = null;
        comp.Provider = null;
        comp.ActiveTabUrl = 'https://single-pk.example.com/contact/99';
        comp.PageSnapshot = {
            ...comp.PageSnapshot,
            Url: comp.ActiveTabUrl,
            Hostname: 'single-pk.example.com',
            Title: 'Unresolvable Record',
        };
        const failedDossier = await internals.resolveLiveMjBraiding(
            internals.extractLivePageSignals(comp.PageSnapshot)
        );
        comp.PageDossier = failedDossier;
        internals.rebuildAgentAppContext();

        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.LookupError).toBeTruthy();
        expect(comp.PageDossier?.LookupPending).toBe(false);
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(
            false
        );
        const failedCtx = readAgentMatchedRecord(comp);
        expect(failedCtx.matched['MatchedInMJ']).toBe(false);
        expect(failedCtx.matched['LookupStatus']).toBe('error');
        expect(failedCtx.matched['RequiresConfirmationBeforeWrite']).toBe(true);
        expect(failedCtx.matched['ProposedFields']).toBeUndefined();

        comp.ngOnDestroy();
    });

    it('Cycle 3 F-2: marks dossier LookupPending on sign-in (Path A), Connected App re-enable (Path B), and stale braiding returns while lookup is in flight', async () => {
        const linkedInUrl = 'https://www.linkedin.com/in/jane-doe/';
        const linkedInSnapshot: BrowserPageStateSnapshot = {
            Url: linkedInUrl,
            Title: 'Jane Doe - VP Engineering - Acme | LinkedIn',
            Hostname: 'www.linkedin.com',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Jane Doe VP Engineering at Acme',
            OpenGraph: {
                'og:title': 'Jane Doe - VP Engineering - Acme | LinkedIn',
                'og:site_name': 'LinkedIn',
            },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {
                PrimaryHeading: 'Jane Doe',
                Headline: 'VP Engineering at Acme',
            },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        vi.stubGlobal('chrome', {
            runtime: {
                id: 'test-ext-id',
                onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            tabs: {
                query: vi.fn(async () => [
                    {
                        id: 101,
                        windowId: 1,
                        url: linkedInUrl,
                        title: linkedInSnapshot.Title,
                        active: true,
                    },
                ]),
                sendMessage: vi.fn(async () => linkedInSnapshot),
                onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
                onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            windows: {
                getCurrent: vi.fn(async () => ({ id: 1 })),
                onFocusChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            storage: {
                local: {
                    get: vi.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        cb?.({});
                        return Promise.resolve({});
                    }),
                    set: vi.fn((_items: unknown, cb?: () => void) => {
                        cb?.();
                        return Promise.resolve();
                    }),
                },
                session: {
                    get: vi.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        cb?.({});
                        return Promise.resolve({});
                    }),
                    set: vi.fn((_items: unknown, cb?: () => void) => {
                        cb?.();
                        return Promise.resolve();
                    }),
                },
                onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            },
        });

        let holdLookupPromise = false;
        let releaseLookup!: () => void;
        let lookupInFlightCount = 0;

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                const isAppsQuery =
                    inputs.length === 1 && inputs[0].EntityName === 'MJ: Applications';
                if (isAppsQuery) {
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    Name: 'CRM',
                                                    AgentSettings: null,
                                                }),
                                            },
                                        ],
                                    },
                                ],
                            },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } }
                    );
                }

                if (holdLookupPromise) {
                    lookupInFlightCount += 1;
                    await new Promise<void>((resolve) => {
                        releaseLookup = resolve;
                    });
                }

                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                PrimaryKey: [{ FieldName: 'ID', Value: 'cm-jane' }],
                                                Data: JSON.stringify({
                                                    ID: 'cm-jane',
                                                    PersonID: TEST_RECORD_ID_A,
                                                    Person: 'Jane Doe',
                                                    ContactType: 'LinkedIn',
                                                    Value: 'https://www.linkedin.com/in/jane-doe',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                PrimaryKey: [
                                                    { FieldName: 'ID', Value: TEST_RECORD_ID_A },
                                                ],
                                                Data: JSON.stringify({
                                                    ID: TEST_RECORD_ID_A,
                                                    DisplayName: 'Jane Doe',
                                                    Title: 'VP Engineering',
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
            })
        );

        const readAgentMatchedRecord = (comp: ExtensionSidePanelRootComponent) => {
            const additional = (comp.AgentAppContext?.AdditionalContext ?? {}) as Record<
                string,
                unknown
            >;
            const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
            return {
                matched: (additional[matchedKey] ?? {}) as Record<string, unknown>,
                instructions: String(additional['SpecialAgentInstructions'] ?? ''),
            };
        };

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        // Ensure signed-out scan produced an unmatched dossier for Jane Doe
        await comp.ScanActiveTab();
        expect(comp.IsSignedIn).toBe(false);
        expect(comp.PageDossier?.DisplayName).toBe('Jane Doe');
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.LookupPending).toBe(false);

        // PATH A: Sign in while viewing the signed-out LinkedIn profile, holding the lookup open
        const mock = createMockAuthenticatedProvider();
        const internals = comp as unknown as {
            connectMjGraphQLProvider: (
                token: string,
                url: string,
                hydrationSeq: number
            ) => Promise<void>;
            applyAuthenticatedSession: (session: {
                Provider: string;
                IdToken: string;
                UserName: string;
                Email: string;
                GraphQLUrl: string;
            }) => Promise<void>;
            resolveLiveMjBraiding: (
                dossier: unknown,
                expectedScanSeq?: number,
                expectedHydrationSeq?: number
            ) => Promise<typeof comp.PageDossier>;
            extractLivePageSignals: (snap: BrowserPageStateSnapshot) => unknown;
            activeScanSeq: number;
            sessionHydrationSeq: number;
        };
        vi.spyOn(internals, 'connectMjGraphQLProvider').mockImplementation(async () => {
            comp.GraphQLProvider = mock.provider;
            comp.Provider = mock.provider;
            comp.CurrentUser = TEST_USER;
            comp.IsProviderReady = true;
        });

        holdLookupPromise = true;
        const signInPromise = internals.applyAuthenticatedSession({
            Provider: 'msal',
            IdToken: 'header.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20ifQ.sig',
            UserName: 'Alice Tester',
            Email: 'alice@example.com',
            GraphQLUrl: 'https://api.example.com/graphql',
        });

        // Wait until loadInstalledOpenAppMetadata finished and the Stage 1 lookup is actively held open
        await vi.waitFor(() => expect(lookupInFlightCount).toBe(1));
        expect(comp.IsSignedIn).toBe(true);
        expect(comp.IsProviderReady).toBe(true);
        expect(comp.PageDossier?.LookupPending).toBe(true);
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.HeroSyncStatusLabel).toBe('Checking…');
        expect(comp.HeroPrimaryMetric.Value).toBe('Checking…');
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(
            false
        );
        const pathACtx = readAgentMatchedRecord(comp);
        expect(pathACtx.matched['MatchedInMJ']).toBe(false);
        expect(pathACtx.matched['LookupStatus']).toBe('pending');
        expect(pathACtx.matched['RequiresConfirmationBeforeWrite']).toBe(true);
        expect(pathACtx.matched['ProposedFields']).toBeUndefined();
        expect(pathACtx.instructions).toContain('LookupStatus: "pending"');

        // Release lookup -> resolves to the existing Person record cleanly
        holdLookupPromise = false;
        releaseLookup();
        await signInPromise;
        expect(comp.PageDossier?.LookupPending).toBe(false);
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe(TEST_RECORD_ID_A);
        expect(comp.CanCreateFromPage).toBe(false);

        // PATH B: Turn Contacts & Organizations OFF and back ON while signed in (no fresh DOM scan needed)
        comp.OnToggleConnectedApp('bizapps-common');
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(false);
        expect(comp.PageDossier).toBeNull();

        holdLookupPromise = true;
        const priorLookupCount = lookupInFlightCount;
        comp.OnToggleConnectedApp('bizapps-common');
        expect(comp.IsConnectedAppEnabled('bizapps-common')).toBe(true);

        // Immediately (even before the held async lookup resolves), provisional dossier MUST be LookupPending
        expect(comp.PageDossier).not.toBeNull();
        expect(comp.PageDossier?.LookupPending).toBe(true);
        expect(comp.CanCreateFromPage).toBe(false);
        expect(comp.HeroSyncStatusLabel).toBe('Checking…');
        expect(comp.HeroPrimaryMetric.Value).toBe('Checking…');
        expect(comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')).toBe(
            false
        );
        const pathBCtx = readAgentMatchedRecord(comp);
        expect(pathBCtx.matched['MatchedInMJ']).toBe(false);
        expect(pathBCtx.matched['LookupStatus']).toBe('pending');
        expect(pathBCtx.matched['RequiresConfirmationBeforeWrite']).toBe(true);
        expect(pathBCtx.matched['ProposedFields']).toBeUndefined();

        await vi.waitFor(() => expect(lookupInFlightCount).toBe(priorLookupCount + 1));
        expect(comp.PageDossier?.LookupPending).toBe(true);
        expect(comp.CanCreateFromPage).toBe(false);

        // Release Path B lookup -> matches existing record
        holdLookupPromise = false;
        releaseLookup();
        await vi.waitFor(() => {
            expect(comp.PageDossier?.LookupPending).toBe(false);
            expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        });
        expect(comp.PageDossier?.MatchedRecordID).toBe(TEST_RECORD_ID_A);
        expect(comp.CanCreateFromPage).toBe(false);

        // Early isBraidingStale() return while signed in MUST keep LookupPending === true
        const staleDossier = await internals.resolveLiveMjBraiding(
            internals.extractLivePageSignals(linkedInSnapshot),
            internals.activeScanSeq - 1,
            internals.sessionHydrationSeq
        );
        expect(staleDossier?.LookupPending).toBe(true);

        comp.ngOnDestroy();
    });

    it('Cycle 4 F-1: channel adapter GetPageState during an in-flight Stage 1 lookup or pre-commit scan read does not leave the panel stuck on Checking…', async () => {
        const linkedInSnapshot: BrowserPageStateSnapshot = {
            Url: 'https://www.linkedin.com/in/jane-doe',
            Hostname: 'www.linkedin.com',
            Title: 'Jane Doe - VP Engineering | LinkedIn',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Jane Doe — VP Engineering at Acme Corp',
            OpenGraph: {
                title: 'Jane Doe - VP Engineering | LinkedIn',
                description: 'VP Engineering at Acme Corp',
            },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {
                HostnameRoot: 'linkedin.com',
                PrimaryHeading: 'Jane Doe',
                Headline: 'VP Engineering at Acme Corp',
            },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        let holdFirstSendMessage = false;
        let releaseFirstSendMessage: (() => void) | null = null;
        let sendMessageCalls = 0;

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [
                    { id: 101, windowId: 1, active: true, url: linkedInSnapshot.Url },
                ]),
                sendMessage: vi.fn(async () => {
                    sendMessageCalls += 1;
                    if (holdFirstSendMessage && sendMessageCalls === 1) {
                        await new Promise<void>((resolve) => {
                            releaseFirstSendMessage = resolve;
                        });
                    }
                    return linkedInSnapshot;
                }),
                onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
                onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            windows: {
                getCurrent: vi.fn(async () => ({ id: 1 })),
                onFocusChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            storage: {
                local: {
                    get: vi.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        cb?.({});
                        return Promise.resolve({});
                    }),
                    set: vi.fn((_items: unknown, cb?: () => void) => {
                        cb?.();
                        return Promise.resolve();
                    }),
                },
                session: {
                    get: vi.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        cb?.({});
                        return Promise.resolve({});
                    }),
                    set: vi.fn((_items: unknown, cb?: () => void) => {
                        cb?.();
                        return Promise.resolve();
                    }),
                },
                onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            },
        });

        let holdStage1Lookup = false;
        let releaseStage1Lookup: (() => void) | null = null;
        let stage1LookupCalls = 0;

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string }> };
                };
                const inputs = body.variables?.input ?? [];
                if (inputs.length === 1 && inputs[0].EntityName === 'MJ: Applications') {
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    Name: 'CRM',
                                                    AgentSettings: null,
                                                }),
                                            },
                                        ],
                                    },
                                ],
                            },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } }
                    );
                }

                if (
                    holdStage1Lookup &&
                    inputs.some(
                        (inp) =>
                            inp.EntityName === 'MJ_BizApps_Common: People' ||
                            inp.EntityName === 'MJ_BizApps_Common: Contact Methods'
                    )
                ) {
                    stage1LookupCalls += 1;
                    await new Promise<void>((resolve) => {
                        releaseStage1Lookup = resolve;
                    });
                }

                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                if (inp.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                PrimaryKey: [{ FieldName: 'ID', Value: 'cm-jane' }],
                                                Data: JSON.stringify({
                                                    ID: 'cm-jane',
                                                    PersonID: TEST_RECORD_ID_A,
                                                    Person: 'Jane Doe',
                                                    ContactType: 'LinkedIn',
                                                    Value: 'https://www.linkedin.com/in/jane-doe',
                                                }),
                                            },
                                        ],
                                    };
                                }
                                if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                PrimaryKey: [
                                                    { FieldName: 'ID', Value: TEST_RECORD_ID_A },
                                                ],
                                                Data: JSON.stringify({
                                                    ID: TEST_RECORD_ID_A,
                                                    DisplayName: 'Jane Doe',
                                                    Title: 'VP Engineering',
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        const mock = createMockAuthenticatedProvider();
        comp.IsSignedIn = true;
        comp.GraphQLProvider = mock.provider;
        comp.Provider = mock.provider;
        comp.CurrentUser = TEST_USER;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        comp.ApiTokenInput = 'header.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20ifQ.sig';
        Reflect.set(comp, 'installedAppNames', ['CRM']);

        const browserChannel = Reflect.get(comp, 'browserChannel') as {
            ApplyVerb: (
                verb: string,
                args: Record<string, unknown>,
                actor: 'user' | 'agent'
            ) => Promise<{ Success: boolean; Result?: Record<string, unknown> }>;
        };

        // Case A: Hold Stage 1 RunViews open, invoke channel adapter GetPageState via GetPageContext,
        // then release the Stage 1 lookup and assert LookupPending clears and Jane Doe is matched.
        holdStage1Lookup = true;
        const scanPromise = comp.ScanActiveTab();
        await vi.waitFor(() => expect(stage1LookupCalls).toBe(1));
        expect(comp.PageDossier?.LookupPending).toBe(true);
        expect(comp.HeroSyncStatusLabel).toBe('Checking…');

        const agentRead = await browserChannel.ApplyVerb(
            'GetPageContext',
            { refresh: true },
            'agent'
        );
        expect(agentRead.Success).toBe(true);

        holdStage1Lookup = false;
        releaseStage1Lookup?.();
        await scanPromise;

        expect(comp.PageDossier?.LookupPending).toBe(false);
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe(TEST_RECORD_ID_A);
        expect(comp.HeroSyncStatusLabel).toBe('Matched on LinkedIn · Synced');

        const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
        const matchedCtxA = (comp.AgentAppContext?.AdditionalContext?.[matchedKey] ?? {}) as Record<
            string,
            unknown
        >;
        expect(matchedCtxA['MatchedInMJ']).toBe(true);
        expect(matchedCtxA['RecordID']).toBe(TEST_RECORD_ID_A);
        expect(matchedCtxA['LookupStatus']).toBeUndefined();

        // Case B: GetPageState supersedes ScanActiveTab BEFORE its base dossier is committed
        comp.PageDossier = null;
        sendMessageCalls = 0;
        holdFirstSendMessage = true;
        const supersededScanPromise = comp.ScanActiveTab();
        await vi.waitFor(() => expect(sendMessageCalls).toBe(1));
        expect(comp.PageDossier).toBeNull();

        // Second read via channel adapter GetPageState completes immediately while ScanActiveTab is blocked
        const agentReadB = await browserChannel.ApplyVerb(
            'GetPageContext',
            { refresh: true },
            'agent'
        );
        expect(agentReadB.Success).toBe(true);

        holdFirstSendMessage = false;
        releaseFirstSendMessage?.();
        await supersededScanPromise;

        await vi.waitFor(() => {
            expect(comp.PageDossier?.LookupPending).toBe(false);
            expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        });
        expect(comp.PageDossier?.MatchedRecordID).toBe(TEST_RECORD_ID_A);
        expect(comp.HeroSyncStatusLabel).toBe('Matched on LinkedIn · Synced');

        comp.ngOnDestroy();
    });

    it('Cycle 4 F-2: enforces RequireUniquePrimaryMatch and name-only confidence for custom-CRM Open App metadata ContextRules (two primary, two fallback, one fallback, and default DisplayName filter)', async () => {
        const acmeSnap: BrowserPageStateSnapshot = {
            Url: 'https://www.acme.com/',
            Hostname: 'www.acme.com',
            Title: 'Acme',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Acme Corp homepage',
            OpenGraph: { site_name: 'Acme' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { HostnameRoot: 'acme.com' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const linkedInSnap: BrowserPageStateSnapshot = {
            Url: 'https://www.linkedin.com/in/alex-smith',
            Hostname: 'www.linkedin.com',
            Title: 'Alex Smith - Director | LinkedIn',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Alex Smith Director at Acme',
            OpenGraph: { title: 'Alex Smith - Director | LinkedIn' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { HostnameRoot: 'linkedin.com', PrimaryHeading: 'Alex Smith' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        let activeSnapshot: BrowserPageStateSnapshot = acmeSnap;
        let queryMode: 'two-primary' | 'two-fallback' | 'one-fallback' | 'one-person-default' =
            'two-primary';

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [
                    { id: 202, windowId: 1, active: true, url: activeSnapshot.Url },
                ]),
                sendMessage: vi.fn(async () => activeSnapshot),
                onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
                onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            windows: {
                getCurrent: vi.fn(async () => ({ id: 1 })),
                onFocusChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            },
            storage: {
                local: {
                    get: vi.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        cb?.({});
                        return Promise.resolve({});
                    }),
                    set: vi.fn((_items: unknown, cb?: () => void) => {
                        cb?.();
                        return Promise.resolve();
                    }),
                },
                session: {
                    get: vi.fn((_keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
                        cb?.({});
                        return Promise.resolve({});
                    }),
                    set: vi.fn((_items: unknown, cb?: () => void) => {
                        cb?.();
                        return Promise.resolve();
                    }),
                },
                onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            },
        });

        const customCrmSettings = JSON.stringify({
            BrowserExtension: {
                ContextRules: [
                    {
                        Key: 'common.organization.by-domain',
                        Name: 'CustomCRM Account by Domain',
                        SourceApp: 'custom-crm',
                        Priority: 15,
                        UrlMatch: { IncludePatterns: ['*://*/*'] },
                        Extractor: {
                            Selectors: {
                                OrgTitle: { Source: 'meta', Expression: 'site_name' },
                            },
                        },
                        EntityResolution: {
                            EntityName: 'CustomCRM: Accounts',
                            FilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
                            FallbackFilterTemplate: "Name = '{{OrgTitle}}'",
                        },
                    },
                    {
                        Key: 'common.person.linkedin',
                        Name: 'CustomCRM Contact by DisplayName',
                        SourceApp: 'custom-crm',
                        Priority: 10,
                        UrlMatch: { IncludePatterns: ['*://*.linkedin.com/in/*'] },
                        EntityResolution: {
                            EntityName: 'CustomCRM: Contacts',
                        },
                    },
                ],
            },
        });

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? '{}')) as {
                    variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                };
                const inputs = body.variables?.input ?? [];
                if (inputs.length === 1 && inputs[0].EntityName === 'MJ: Applications') {
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                Data: JSON.stringify({
                                                    Name: 'Custom CRM',
                                                    AgentSettings: customCrmSettings,
                                                }),
                                            },
                                        ],
                                    },
                                ],
                            },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } }
                    );
                }

                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: inputs.map((inp) => {
                                const filter = inp.ExtraFilter ?? '';
                                if (inp.EntityName === 'CustomCRM: Accounts') {
                                    const isPrimaryDomainFilter = filter.includes('WebsiteDomain');
                                    if (queryMode === 'two-primary' && isPrimaryDomainFilter) {
                                        return {
                                            Success: true,
                                            TotalRowCount: 2,
                                            Results: [
                                                {
                                                    PrimaryKey: [{ FieldName: 'ID', Value: 'acct-1' }],
                                                    Data: JSON.stringify({
                                                        ID: 'acct-1',
                                                        Name: 'Acme Corp US',
                                                        WebsiteDomain: 'acme.com',
                                                    }),
                                                },
                                                {
                                                    PrimaryKey: [{ FieldName: 'ID', Value: 'acct-2' }],
                                                    Data: JSON.stringify({
                                                        ID: 'acct-2',
                                                        Name: 'Acme Corp EU',
                                                        WebsiteDomain: 'acme.com',
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                    if (queryMode === 'two-fallback' && !isPrimaryDomainFilter) {
                                        return {
                                            Success: true,
                                            TotalRowCount: 2,
                                            Results: [
                                                {
                                                    PrimaryKey: [{ FieldName: 'ID', Value: 'acct-p' }],
                                                    Data: JSON.stringify({
                                                        ID: 'acct-p',
                                                        Name: 'Acme',
                                                        WebsiteDomain: 'acme-plumbing.com',
                                                    }),
                                                },
                                                {
                                                    PrimaryKey: [{ FieldName: 'ID', Value: 'acct-i' }],
                                                    Data: JSON.stringify({
                                                        ID: 'acct-i',
                                                        Name: 'Acme',
                                                        WebsiteDomain: 'acme.io',
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                    if (queryMode === 'one-fallback' && !isPrimaryDomainFilter) {
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    PrimaryKey: [{ FieldName: 'ID', Value: 'acct-p' }],
                                                    Data: JSON.stringify({
                                                        ID: 'acct-p',
                                                        Name: 'Acme',
                                                        WebsiteDomain: 'acme-plumbing.com',
                                                    }),
                                                },
                                            ],
                                        };
                                    }
                                }
                                if (
                                    inp.EntityName === 'CustomCRM: Contacts' &&
                                    queryMode === 'one-person-default'
                                ) {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                PrimaryKey: [{ FieldName: 'ID', Value: 'contact-1' }],
                                                Data: JSON.stringify({
                                                    ID: 'contact-1',
                                                    DisplayName: 'Alex Smith',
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
            })
        );

        const comp = createComponent();
        comp.ngOnInit();
        await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

        const mock = createMockAuthenticatedProvider();
        const origEntityByName = mock.provider.EntityByName;
        mock.provider.EntityByName = vi.fn((entityName: string) => {
            if (
                entityName === 'CustomCRM: Accounts' ||
                entityName === 'CustomCRM: Contacts'
            ) {
                return {
                    Name: entityName,
                    PrimaryKeys: [{ Name: 'ID' }],
                    FirstPrimaryKey: { Name: 'ID' },
                } as unknown as ReturnType<typeof origEntityByName>;
            }
            return origEntityByName(entityName);
        });
        comp.IsSignedIn = true;
        comp.GraphQLProvider = mock.provider;
        comp.Provider = mock.provider;
        comp.CurrentUser = TEST_USER;
        comp.IsProviderReady = true;
        comp.ConnectedServerUrl = 'https://api.example.com/graphql';
        comp.ApiTokenInput = 'header.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20ifQ.sig';

        // Load Open App metadata rules and verify RequireUniquePrimaryMatch / confidence defaults
        await (
            comp as unknown as { loadInstalledOpenAppMetadata: (seq: number) => Promise<void> }
        ).loadInstalledOpenAppMetadata(Reflect.get(comp, 'sessionHydrationSeq') as number);

        const configuredRules = BrowserContextEngine.Instance.GetContextRules();
        const crmOrgRule = configuredRules.find(
            (r) => r.TargetEntityName === 'CustomCRM: Accounts'
        );
        const crmPersonRule = configuredRules.find(
            (r) => r.TargetEntityName === 'CustomCRM: Contacts'
        );
        expect(crmOrgRule?.RequireUniquePrimaryMatch).toBe(true);
        expect(crmOrgRule?.PrimaryMatchConfidence).toBe('identity');
        expect(crmOrgRule?.FallbackMatchConfidence).toBe('name-only');
        expect(crmPersonRule?.RequireUniquePrimaryMatch).toBe(true);
        expect(crmPersonRule?.PrimaryMatchConfidence).toBe('name-only');

        const readMatchedCtx = () => {
            const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
            return (comp.AgentAppContext?.AdditionalContext?.[matchedKey] ?? {}) as Record<
                string,
                unknown
            >;
        };

        // 1. Two primary rows -> Ambiguous, NOT bound to Matches[0]
        activeSnapshot = acmeSnap;
        queryMode = 'two-primary';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.AmbiguousMatchCount).toBe(2);
        expect(comp.HeroSyncStatusLabel).toContain('Multiple matching records (2)');
        expect(readMatchedCtx()['LookupStatus']).toBe('ambiguous');
        expect(readMatchedCtx()['RequiresConfirmationBeforeWrite']).toBe(true);

        // 2. Two fallback rows -> Ambiguous, NOT bound to Matches[0]
        queryMode = 'two-fallback';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(comp.PageDossier?.AmbiguousMatchCount).toBe(2);
        expect(comp.HeroSyncStatusLabel).toContain('Multiple matching records (2)');
        expect(readMatchedCtx()['LookupStatus']).toBe('ambiguous');
        expect(readMatchedCtx()['RequiresConfirmationBeforeWrite']).toBe(true);

        // 3. One fallback row -> MatchConfidence: 'name-only' + RequiresConfirmationBeforeWrite
        queryMode = 'one-fallback';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe('acct-p');
        expect(comp.PageDossier?.MatchConfidence).toBe('name-only');
        expect(comp.HeroSyncStatusLabel).toBe('Possible name match · Verify');
        expect(readMatchedCtx()['MatchConfidence']).toBe('name-only');
        expect(readMatchedCtx()['RequiresConfirmationBeforeWrite']).toBe(true);

        // 4. Default DisplayName = '{{DisplayName}}' person filter -> MatchConfidence: 'name-only'
        activeSnapshot = linkedInSnap;
        queryMode = 'one-person-default';
        await comp.ScanActiveTab();
        expect(comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(comp.PageDossier?.MatchedRecordID).toBe('contact-1');
        expect(comp.PageDossier?.MatchConfidence).toBe('name-only');
        expect(comp.HeroSyncStatusLabel).toBe('Possible name match · Verify');
        expect(readMatchedCtx()['MatchConfidence']).toBe('name-only');
        expect(readMatchedCtx()['RequiresConfirmationBeforeWrite']).toBe(true);

        comp.ngOnDestroy();
    });

    it('Cycle 5 F-1: prevents dynamic Open App organization rules (omitted or LIKE FilterTemplate) from matching domain substrings (x.com/ex.com vs fedex.com), merges shared-host exclusions, preserves exact www.fedex.com identity match, and marks unverified LIKE filters as name-only', async () => {
        const makeSnap = (url: string, title: string, siteName: string): BrowserPageStateSnapshot => ({
            Url: url,
            Hostname: new URL(url).hostname,
            Title: title,
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: title,
            OpenGraph: { site_name: siteName },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        let activeSnapshot = makeSnap('https://x.com/home', 'Home / X', 'X');
        const queriedEntities: string[] = [];

        const runScenario = async (mode: 'omitted-filter' | 'shipped-like-filter' | 'unverified-like-filter') => {
            queriedEntities.length = 0;
            const contextRules =
                mode === 'unverified-like-filter'
                    ? [
                          {
                              Key: 'custom.account.by-name-like',
                              Name: 'CustomCRM Account by Name LIKE',
                              SourceApp: 'custom-crm',
                              Priority: 15,
                              UrlMatch: { IncludePatterns: ['*://*/*'] },
                              EntityResolution: {
                                  EntityName: 'CustomCRM: Accounts',
                                  FilterTemplate: "Name LIKE '%{{OrgTitle}}%'",
                              },
                          },
                      ]
                    : [
                          {
                              Key: 'common.organization.by-domain',
                              Name: 'CustomCRM Account by Domain',
                              SourceApp: 'custom-crm',
                              Priority: 15,
                              UrlMatch: { IncludePatterns: ['*://*/*'] },
                              EntityResolution: {
                                  EntityName: 'CustomCRM: Accounts',
                                  ...(mode === 'shipped-like-filter'
                                      ? { FilterTemplate: "Website LIKE '%{{HostnameRoot}}%'" }
                                      : {}),
                              },
                          },
                      ];

            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [
                        { id: 303, windowId: 1, active: true, url: activeSnapshot.Url },
                    ]),
                    sendMessage: vi.fn(async () => activeSnapshot),
                    onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
                    onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
                },
                windows: {
                    getCurrent: vi.fn(async () => ({ id: 1 })),
                    onFocusChanged: { addListener: vi.fn(), removeListener: vi.fn() },
                },
                storage: {
                    local: {
                        get: vi.fn((_k: unknown, cb?: (items: Record<string, unknown>) => void) => {
                            cb?.({});
                            return Promise.resolve({});
                        }),
                        set: vi.fn((_i: unknown, cb?: () => void) => {
                            cb?.();
                            return Promise.resolve();
                        }),
                    },
                    session: {
                        get: vi.fn((_k: unknown, cb?: (items: Record<string, unknown>) => void) => {
                            cb?.({});
                            return Promise.resolve({});
                        }),
                        set: vi.fn((_i: unknown, cb?: () => void) => {
                            cb?.();
                            return Promise.resolve();
                        }),
                    },
                    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
                },
            });

            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: string, init?: RequestInit) => {
                    const body = JSON.parse(String(init?.body ?? '{}')) as {
                        variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                    };
                    const inputs = body.variables?.input ?? [];
                    if (inputs.length === 1 && inputs[0].EntityName === 'MJ: Applications') {
                        return new Response(
                            JSON.stringify({
                                data: {
                                    RunViews: [
                                        {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        Name: 'Custom CRM',
                                                        AgentSettings: JSON.stringify({
                                                            BrowserExtension: { ContextRules: contextRules },
                                                        }),
                                                    }),
                                                },
                                            ],
                                        },
                                    ],
                                },
                            }),
                            { status: 200, headers: { 'content-type': 'application/json' } }
                        );
                    }
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: inputs.map((inp) => {
                                    queriedEntities.push(inp.EntityName);
                                    if (inp.EntityName === 'CustomCRM: Accounts') {
                                        // Simulate SQL LIKE '%x.com%' / '%ex.com%' / '%fedex.com%' returning FedEx
                                        return {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    PrimaryKey: [{ FieldName: 'ID', Value: 'acct-fedex-1' }],
                                                    Data: JSON.stringify({
                                                        ID: 'acct-fedex-1',
                                                        Name: 'FedEx Corporation',
                                                        Website: 'https://www.fedex.com',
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
                })
            );

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));

            const mock = createMockAuthenticatedProvider();
            const origEntityByName = mock.provider.EntityByName;
            mock.provider.EntityByName = vi.fn((entityName: string) => {
                if (entityName === 'CustomCRM: Accounts') {
                    return {
                        Name: entityName,
                        PrimaryKeys: [{ Name: 'ID' }],
                        FirstPrimaryKey: { Name: 'ID' },
                    } as unknown as ReturnType<typeof origEntityByName>;
                }
                return origEntityByName(entityName);
            });
            comp.IsSignedIn = true;
            comp.GraphQLProvider = mock.provider;
            comp.Provider = mock.provider;
            comp.CurrentUser = TEST_USER;
            comp.IsProviderReady = true;
            comp.ConnectedServerUrl = 'https://api.example.com/graphql';
            comp.ApiTokenInput = 'header.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20ifQ.sig';

            await (
                comp as unknown as { loadInstalledOpenAppMetadata: (seq: number) => Promise<void> }
            ).loadInstalledOpenAppMetadata(Reflect.get(comp, 'sessionHydrationSeq') as number);

            return comp;
        };

        // Test BOTH omitted FilterTemplate AND the shipped "Website LIKE '%{{HostnameRoot}}%'" template
        for (const mode of ['omitted-filter', 'shipped-like-filter'] as const) {
            const comp = await runScenario(mode);

            // 1. x.com MUST NOT match FedEx (excluded by shared-host exclusions -> zero queries)
            activeSnapshot = makeSnap('https://x.com/home', 'Home / X', 'X');
            queriedEntities.length = 0;
            await comp.ScanActiveTab();
            expect(queriedEntities, mode).toEqual([]);
            expect(comp.PageDossier, mode).toBeNull();

            // 2. Non-shared short domain ex.com (substring of fedex.com) MUST NOT match FedEx (rejected by RegistrableDomain ExactSignalMatch)
            activeSnapshot = makeSnap('https://ex.com/home', 'Ex Corp', 'Ex Corp');
            queriedEntities.length = 0;
            await comp.ScanActiveTab();
            expect(comp.PageDossier?.MatchedInMJ, mode).toBe(false);
            expect(comp.PageDossier?.MatchedRecordID, mode).toBeNull();

            // 3. www.fedex.com MUST match FedEx as MatchConfidence: 'identity'
            activeSnapshot = makeSnap('https://www.fedex.com/en-us/home.html', 'FedEx Global Home', 'FedEx');
            await comp.ScanActiveTab();
            expect(comp.PageDossier?.MatchedInMJ, mode).toBe(true);
            expect(comp.PageDossier?.MatchedRecordID, mode).toBe('acct-fedex-1');
            expect(comp.PageDossier?.MatchConfidence, mode).toBe('identity');
            expect(comp.HeroSyncStatusLabel, mode).toBe('Matched from website · Synced');

            comp.ngOnDestroy();
        }

        // 4. Any other LIKE filter without an exact post-filter (e.g. Name LIKE '%{{OrgTitle}}%')
        //    MUST be classified 'name-only' and require confirmation before write!
        const likeComp = await runScenario('unverified-like-filter');
        activeSnapshot = makeSnap('https://example.org/about', 'FedEx Partner Info', 'FedEx');
        await likeComp.ScanActiveTab();
        expect(likeComp.PageDossier?.MatchedInMJ).toBe(true);
        expect(likeComp.PageDossier?.MatchConfidence).toBe('name-only');
        const matchedKey = `Matched${likeComp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
        const matchedCtx = (likeComp.AgentAppContext?.AdditionalContext?.[matchedKey] ?? {}) as Record<
            string,
            unknown
        >;
        expect(matchedCtx['MatchConfidence']).toBe('name-only');
        expect(matchedCtx['RequiresConfirmationBeforeWrite']).toBe(true);
        likeComp.ngOnDestroy();
    });

    it('Cycle 2 F-1: handles compound OR primary/fallback dynamic filters with null Website, case-variant LIKE columns, missing compared columns, wildcard shared-host exclusions, and superacme.com substring rejection without false creation', async () => {
        const makeSnap = (url: string, title: string, siteName: string): BrowserPageStateSnapshot => ({
            Url: url,
            Hostname: new URL(url).hostname,
            Title: title,
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: title,
            OpenGraph: { site_name: siteName },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        let activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        const queriedEntities: string[] = [];

        const setupDynamicRuleComp = async (
            contextRules: ReadonlyArray<Record<string, unknown>>,
            handleAccountQuery: (
                extraFilter: string,
                callCount: number
            ) => {
                Success: boolean;
                TotalRowCount: number;
                Results: Array<{
                    PrimaryKey: Array<{ FieldName: string; Value: string }>;
                    Data: string;
                }>;
            }
        ) => {
            queriedEntities.length = 0;
            let accountCallCount = 0;
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [
                        { id: 404, windowId: 1, active: true, url: activeSnapshot.Url },
                    ]),
                    sendMessage: vi.fn(async () => activeSnapshot),
                    onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
                    onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
                },
                windows: {
                    getCurrent: vi.fn(async () => ({ id: 1 })),
                    onFocusChanged: { addListener: vi.fn(), removeListener: vi.fn() },
                },
                storage: {
                    local: {
                        get: vi.fn((_k: unknown, cb?: (items: Record<string, unknown>) => void) => {
                            cb?.({});
                            return Promise.resolve({});
                        }),
                        set: vi.fn((_i: unknown, cb?: () => void) => {
                            cb?.();
                            return Promise.resolve();
                        }),
                    },
                    session: {
                        get: vi.fn((_k: unknown, cb?: (items: Record<string, unknown>) => void) => {
                            cb?.({});
                            return Promise.resolve({});
                        }),
                        set: vi.fn((_i: unknown, cb?: () => void) => {
                            cb?.();
                            return Promise.resolve();
                        }),
                    },
                    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
                },
            });

            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: string, init?: RequestInit) => {
                    const body = JSON.parse(String(init?.body ?? '{}')) as {
                        variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                    };
                    const inputs = body.variables?.input ?? [];
                    if (inputs.length === 1 && inputs[0].EntityName === 'MJ: Applications') {
                        return new Response(
                            JSON.stringify({
                                data: {
                                    RunViews: [
                                        {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        Name: 'Custom CRM',
                                                        AgentSettings: JSON.stringify({
                                                            BrowserExtension: { ContextRules: contextRules },
                                                        }),
                                                    }),
                                                },
                                            ],
                                        },
                                    ],
                                },
                            }),
                            { status: 200, headers: { 'content-type': 'application/json' } }
                        );
                    }
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: inputs.map((inp) => {
                                    queriedEntities.push(inp.EntityName);
                                    if (inp.EntityName === 'CustomCRM: Accounts') {
                                        accountCallCount += 1;
                                        return handleAccountQuery(inp.ExtraFilter ?? '', accountCallCount);
                                    }
                                    return { Success: true, TotalRowCount: 0, Results: [] };
                                }),
                            },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } }
                    );
                })
            );

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
            const mock = createMockAuthenticatedProvider();
            const origEntityByName = mock.provider.EntityByName;
            mock.provider.EntityByName = vi.fn((entityName: string) => {
                if (entityName === 'CustomCRM: Accounts') {
                    return {
                        Name: entityName,
                        PrimaryKeys: [{ Name: 'ID' }],
                        FirstPrimaryKey: { Name: 'ID' },
                    } as unknown as ReturnType<typeof origEntityByName>;
                }
                return origEntityByName(entityName);
            });
            comp.IsSignedIn = true;
            comp.GraphQLProvider = mock.provider;
            comp.Provider = mock.provider;
            comp.CurrentUser = TEST_USER;
            comp.IsProviderReady = true;
            comp.ConnectedServerUrl = 'https://api.example.com/graphql';
            comp.ApiTokenInput = 'header.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20ifQ.sig';

            await (
                comp as unknown as { loadInstalledOpenAppMetadata: (seq: number) => Promise<void> }
            ).loadInstalledOpenAppMetadata(Reflect.get(comp, 'sessionHydrationSeq') as number);
            return comp;
        };

        // 1. Compound OR primary filter with custom rule key and row { ID:'a1', Domain:'acme.com', Website:null }
        //    MUST match as 'name-only' (never drop and offer duplicate creation) AND still exclude x.com / webmail!
        const orPrimaryComp = await setupDynamicRuleComp(
            [
                {
                    Key: 'custom.crm.account-by-domain-or-website',
                    Name: 'CustomCRM Account OR Domain/Website',
                    SourceApp: 'custom-crm',
                    Priority: 15,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate:
                            "Domain = '{{HostnameRoot}}' OR Website LIKE '%{{HostnameRoot}}%'",
                    },
                },
            ],
            () => ({
                Success: true,
                TotalRowCount: 1,
                Results: [
                    {
                        PrimaryKey: [{ FieldName: 'ID', Value: 'a1' }],
                        Data: JSON.stringify({ ID: 'a1', Domain: 'acme.com', Website: null }),
                    },
                ],
            })
        );
        activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        await orPrimaryComp.ScanActiveTab();
        expect(orPrimaryComp.PageDossier?.MatchedInMJ).toBe(true);
        expect(orPrimaryComp.PageDossier?.MatchedRecordID).toBe('a1');
        expect(orPrimaryComp.PageDossier?.MatchConfidence).toBe('name-only');
        expect(orPrimaryComp.CanCreateFromPage).toBe(false);

        // Shared-host & webmail exclusions MUST remain active on custom wildcard HostnameRoot rule keys
        queriedEntities.length = 0;
        activeSnapshot = makeSnap('https://x.com/home', 'Home / X', 'X');
        await orPrimaryComp.ScanActiveTab();
        expect(queriedEntities).toEqual([]);
        expect(orPrimaryComp.PageDossier).toBeNull();

        queriedEntities.length = 0;
        activeSnapshot = makeSnap('https://mail.google.com/mail/u/0/#inbox', 'Inbox', 'Gmail');
        await orPrimaryComp.ScanActiveTab();
        expect(queriedEntities).toEqual([]);
        expect(orPrimaryComp.PageDossier).toBeNull();
        orPrimaryComp.ngOnDestroy();

        // 2. Compound OR FallbackFilterTemplate with null Website MUST match via fallback (CanCreateFromPage === false)
        const orFallbackComp = await setupDynamicRuleComp(
            [
                {
                    Key: 'custom.crm.account-fallback-or',
                    Name: 'CustomCRM Account Fallback OR',
                    SourceApp: 'custom-crm',
                    Priority: 15,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate: "ExternalCode = '{{HostnameRoot}}'",
                        FallbackFilterTemplate:
                            "Domain = '{{HostnameRoot}}' OR Website LIKE '%{{HostnameRoot}}%'",
                    },
                },
            ],
            (_filter, callCount) => {
                if (callCount === 1) {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return {
                    Success: true,
                    TotalRowCount: 1,
                    Results: [
                        {
                            PrimaryKey: [{ FieldName: 'ID', Value: 'a-fb-or' }],
                            Data: JSON.stringify({ ID: 'a-fb-or', Domain: 'acme.com', Website: null }),
                        },
                    ],
                };
            }
        );
        activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        await orFallbackComp.ScanActiveTab();
        expect(orFallbackComp.PageDossier?.MatchedInMJ).toBe(true);
        expect(orFallbackComp.PageDossier?.MatchedRecordID).toBe('a-fb-or');
        expect(orFallbackComp.PageDossier?.MatchConfidence).toBe('name-only');
        expect(orFallbackComp.CanCreateFromPage).toBe(false);
        orFallbackComp.ngOnDestroy();

        // 3. Case-variant column (`website LIKE '%{{HostnameRoot}}%'` vs row `{ Website: 'https://acme.com' }`)
        //    MUST match Acme, AND MUST still reject superacme.com substring collision!
        let caseVariantRow: Record<string, unknown> = {
            ID: 'a-case-1',
            Name: 'Acme Corp',
            Website: 'https://acme.com',
        };
        const caseVariantComp = await setupDynamicRuleComp(
            [
                {
                    Key: 'custom.crm.account-case-variant',
                    Name: 'CustomCRM Account Lowercase Website',
                    SourceApp: 'custom-crm',
                    Priority: 15,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate: "website LIKE '%{{HostnameRoot}}%'",
                    },
                },
            ],
            () => ({
                Success: true,
                TotalRowCount: 1,
                Results: [
                    {
                        PrimaryKey: [{ FieldName: 'ID', Value: String(caseVariantRow['ID']) }],
                        Data: JSON.stringify(caseVariantRow),
                    },
                ],
            })
        );
        activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        await caseVariantComp.ScanActiveTab();
        expect(caseVariantComp.PageDossier?.MatchedInMJ).toBe(true);
        expect(caseVariantComp.PageDossier?.MatchedRecordID).toBe('a-case-1');
        expect(caseVariantComp.PageDossier?.MatchConfidence).toBe('identity');
        expect(caseVariantComp.CanCreateFromPage).toBe(false);

        // superacme.com substring collision is STILL rejected
        caseVariantRow = {
            ID: 'a-super-1',
            Name: 'SuperAcme Corp',
            Website: 'https://superacme.com',
        };
        await caseVariantComp.ScanActiveTab();
        expect(caseVariantComp.PageDossier?.MatchedInMJ).toBe(false);
        expect(caseVariantComp.PageDossier?.MatchedRecordID).toBeNull();
        expect(caseVariantComp.PageDossier?.LookupError).toBeNull();

        // 4. Missing compared column on returned row -> LookupError and CanCreateFromPage === false!
        caseVariantRow = { ID: 'a-missing-col', Name: 'Acme Corp' };
        await caseVariantComp.ScanActiveTab();
        expect(caseVariantComp.PageDossier?.MatchedInMJ).toBe(false);
        expect(caseVariantComp.PageDossier?.LookupError).toContain('website');
        expect(caseVariantComp.CanCreateFromPage).toBe(false);
        expect(
            caseVariantComp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')
        ).toBe(false);
        caseVariantComp.ngOnDestroy();

        // 5. Missing compared column in FallbackFilterTemplate -> LookupError and CanCreateFromPage === false!
        const missingColFallbackComp = await setupDynamicRuleComp(
            [
                {
                    Key: 'custom.crm.account-fallback-missing-col',
                    Name: 'CustomCRM Account Fallback Missing Col',
                    SourceApp: 'custom-crm',
                    Priority: 15,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate: "ExternalCode = '{{HostnameRoot}}'",
                        FallbackFilterTemplate: "website LIKE '%{{HostnameRoot}}%'",
                    },
                },
            ],
            (_filter, callCount) => {
                if (callCount === 1) {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return {
                    Success: true,
                    TotalRowCount: 1,
                    Results: [
                        {
                            PrimaryKey: [{ FieldName: 'ID', Value: 'a-fb-missing' }],
                            Data: JSON.stringify({ ID: 'a-fb-missing', Name: 'Acme Corp' }),
                        },
                    ],
                };
            }
        );
        activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        await missingColFallbackComp.ScanActiveTab();
        expect(missingColFallbackComp.PageDossier?.MatchedInMJ).toBe(false);
        expect(missingColFallbackComp.PageDossier?.LookupError).toContain('website');
        expect(missingColFallbackComp.CanCreateFromPage).toBe(false);
        missingColFallbackComp.ngOnDestroy();
    });

    it('Cycle 3 F-1/F-2/F-3: keeps CanCreateFromPage false for delimited/annotated domain values, prefers exact identity match over higher-priority name-only match, and classifies FullName/Name/FirstName+LastName/title-selector rules as name-only', async () => {
        const makeSnap = (
            url: string,
            title: string,
            siteName?: string,
            ogTitle?: string
        ): BrowserPageStateSnapshot => ({
            Url: url,
            Hostname: new URL(url).hostname,
            Title: title,
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: title,
            OpenGraph: {
                ...(siteName ? { site_name: siteName } : {}),
                ...(ogTitle ? { 'og:title': ogTitle } : {}),
            },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        let activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');

        const setupHostComp = async (
            contextRules: ReadonlyArray<Record<string, unknown>>,
            handleQuery: (
                entityName: string,
                extraFilter: string,
                callCount: number
            ) => {
                Success: boolean;
                TotalRowCount: number;
                Results: Array<{
                    PrimaryKey: Array<{ FieldName: string; Value: string }>;
                    Data: string;
                }>;
            }
        ) => {
            const counts = new Map<string, number>();
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [
                        { id: 505, windowId: 1, active: true, url: activeSnapshot.Url },
                    ]),
                    sendMessage: vi.fn(async () => activeSnapshot),
                    onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
                    onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
                },
                windows: {
                    getCurrent: vi.fn(async () => ({ id: 1 })),
                    onFocusChanged: { addListener: vi.fn(), removeListener: vi.fn() },
                },
                storage: {
                    local: {
                        get: vi.fn((_k: unknown, cb?: (items: Record<string, unknown>) => void) => {
                            cb?.({});
                            return Promise.resolve({});
                        }),
                        set: vi.fn((_i: unknown, cb?: () => void) => {
                            cb?.();
                            return Promise.resolve();
                        }),
                    },
                    session: {
                        get: vi.fn((_k: unknown, cb?: (items: Record<string, unknown>) => void) => {
                            cb?.({});
                            return Promise.resolve({});
                        }),
                        set: vi.fn((_i: unknown, cb?: () => void) => {
                            cb?.();
                            return Promise.resolve();
                        }),
                    },
                    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
                },
            });

            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: string, init?: RequestInit) => {
                    const body = JSON.parse(String(init?.body ?? '{}')) as {
                        variables?: { input?: Array<{ EntityName: string; ExtraFilter?: string }> };
                    };
                    const inputs = body.variables?.input ?? [];
                    if (inputs.length === 1 && inputs[0].EntityName === 'MJ: Applications') {
                        return new Response(
                            JSON.stringify({
                                data: {
                                    RunViews: [
                                        {
                                            Success: true,
                                            TotalRowCount: 1,
                                            Results: [
                                                {
                                                    Data: JSON.stringify({
                                                        Name: 'Custom CRM',
                                                        AgentSettings: JSON.stringify({
                                                            BrowserExtension: { ContextRules: contextRules },
                                                        }),
                                                    }),
                                                },
                                            ],
                                        },
                                    ],
                                },
                            }),
                            { status: 200, headers: { 'content-type': 'application/json' } }
                        );
                    }
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: inputs.map((inp) => {
                                    const nextCount = (counts.get(inp.EntityName) ?? 0) + 1;
                                    counts.set(inp.EntityName, nextCount);
                                    return handleQuery(
                                        inp.EntityName,
                                        inp.ExtraFilter ?? '',
                                        nextCount
                                    );
                                }),
                            },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } }
                    );
                })
            );

            const comp = createComponent();
            comp.ngOnInit();
            await vi.waitFor(() => expect(comp.IsBootstrapped).toBe(true));
            const mock = createMockAuthenticatedProvider();
            const origEntityByName = mock.provider.EntityByName;
            mock.provider.EntityByName = vi.fn((entityName: string) => {
                if (
                    entityName === 'CustomCRM: Accounts' ||
                    entityName === 'CustomCRM: Contacts' ||
                    entityName === 'MJ_BizApps_Common: Organizations' ||
                    entityName === 'MJ_BizApps_Common: People'
                ) {
                    return {
                        Name: entityName,
                        PrimaryKeys: [{ Name: 'ID' }],
                        FirstPrimaryKey: { Name: 'ID' },
                    } as unknown as ReturnType<typeof origEntityByName>;
                }
                return origEntityByName(entityName);
            });
            comp.IsSignedIn = true;
            comp.GraphQLProvider = mock.provider;
            comp.Provider = mock.provider;
            comp.CurrentUser = TEST_USER;
            comp.IsProviderReady = true;
            comp.ConnectedServerUrl = 'https://api.example.com/graphql';
            comp.ApiTokenInput = 'header.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20ifQ.sig';
            (comp as unknown as { installedEntityNameSet: Set<string> }).installedEntityNameSet =
                new Set([
                    'customcrm: accounts',
                    'customcrm: contacts',
                    'mj_bizapps_common: organizations',
                    'mj_bizapps_common: people',
                ]);

            await (
                comp as unknown as { loadInstalledOpenAppMetadata: (seq: number) => Promise<void> }
            ).loadInstalledOpenAppMetadata(Reflect.get(comp, 'sessionHydrationSeq') as number);
            return comp;
        };

        // ── F-1 (Host): multi-value & annotated domain values MUST NEVER expose CanCreateFromPage === true ──
        let currentDomainsVal = 'acme.com,acme.io';
        const f1Comp = await setupHostComp(
            [
                {
                    Key: 'custom.crm.accounts-domains',
                    Name: 'CustomCRM Accounts Domains',
                    SourceApp: 'custom-crm',
                    Priority: 15,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate: "Domains LIKE '%{{HostnameRoot}}%'",
                    },
                },
            ],
            (entityName) => {
                if (entityName === 'CustomCRM: Accounts') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                PrimaryKey: [{ FieldName: 'ID', Value: 'acct-f1-1' }],
                                Data: JSON.stringify({
                                    ID: 'acct-f1-1',
                                    Name: 'Acme Corp',
                                    Domains: currentDomainsVal,
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }
        );

        activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        for (const val of [
            'acme.com,acme.io',
            'acme.com; acme.io',
            'https://www.acme.com / https://www.acme.io',
        ]) {
            currentDomainsVal = val;
            await f1Comp.ScanActiveTab();
            expect(f1Comp.PageDossier?.MatchedInMJ, val).toBe(true);
            expect(f1Comp.PageDossier?.MatchedRecordID, val).toBe('acct-f1-1');
            expect(f1Comp.CanCreateFromPage, val).toBe(false);
        }

        // Annotated unparseable value fails closed: CanCreateFromPage === false, no Create CTA
        currentDomainsVal = 'acme.com (main)';
        await f1Comp.ScanActiveTab();
        expect(f1Comp.PageDossier?.MatchedInMJ).toBe(false);
        expect(f1Comp.PageDossier?.LookupError).toBeTruthy();
        expect(f1Comp.CanCreateFromPage).toBe(false);
        expect(
            f1Comp.ContextualQuickActions.some((a) => a.Id === 'capture-candidate-to-mj')
        ).toBe(false);
        f1Comp.ngOnDestroy();

        // ── F-2 (Host): exact identity match from priority-50 built-in Org beats priority-40 name-only dynamic match ──
        const f2Comp = await setupHostComp(
            [
                {
                    Key: 'custom.crm.compound-like-account',
                    Name: 'CustomCRM Account Compound LIKE',
                    SourceApp: 'custom-crm',
                    Priority: 40,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate:
                            "Website LIKE '%{{HostnameRoot}}%' OR Notes LIKE '%{{HostnameRoot}}%'",
                    },
                },
            ],
            (entityName) => {
                if (entityName === 'CustomCRM: Accounts') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                PrimaryKey: [{ FieldName: 'ID', Value: 'acct-superacme' }],
                                Data: JSON.stringify({
                                    ID: 'acct-superacme',
                                    Name: 'SuperAcme',
                                    Website: 'https://superacme.com',
                                }),
                            },
                        ],
                    };
                }
                if (entityName === 'MJ_BizApps_Common: Organizations') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                PrimaryKey: [{ FieldName: 'ID', Value: 'org-acme-exact' }],
                                Data: JSON.stringify({
                                    ID: 'org-acme-exact',
                                    Name: 'Acme Corp',
                                    WebsiteDomain: 'acme.com',
                                }),
                            },
                        ],
                    };
                }
                if (entityName === 'MJ_BizApps_Common: People') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                PrimaryKey: [{ FieldName: 'ID', Value: 'person-acme-cfo' }],
                                Data: JSON.stringify({
                                    ID: 'person-acme-cfo',
                                    DisplayName: 'Claire Moreau',
                                    Title: 'CFO',
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }
        );

        activeSnapshot = makeSnap('https://www.acme.com/', 'Acme Corp', 'Acme');
        await f2Comp.ScanActiveTab();
        expect(f2Comp.PageDossier?.MatchedInMJ).toBe(true);
        expect(f2Comp.PageDossier?.MatchedEntityName).toBe('MJ_BizApps_Common: Organizations');
        expect(f2Comp.PageDossier?.MatchedRecordID).toBe('org-acme-exact');
        expect(f2Comp.PageDossier?.DisplayName).toBe('Acme Corp');
        expect(f2Comp.PageDossier?.MatchConfidence).toBe('identity');
        expect(f2Comp.HeroSyncStatusLabel).toBe('Matched from website · Synced');
        // Facets from the exact Acme match (Key Contacts) are preserved rather than hidden by SuperAcme
        expect(f2Comp.VisibleDossierFacets.some((f) => f.Header === 'Key Contacts')).toBe(true);
        f2Comp.ngOnDestroy();

        // ── F-3 (Host): FullName, Name = OrgTitle, FirstName+LastName, and title-metadata selectors -> 'name-only' + write guard ──
        const nameOnlyTemplates: Array<{
            label: string;
            url: string;
            title: string;
            siteName?: string;
            ogTitle?: string;
            rule: Record<string, unknown>;
            entityName: string;
            row: Record<string, unknown>;
        }> = [
            {
                label: 'FullName equality on LinkedIn',
                url: 'https://www.linkedin.com/in/jane-doe-99/',
                title: 'Jane Doe - VP Sales - Acme | LinkedIn',
                ogTitle: 'Jane Doe - VP Sales - Acme | LinkedIn',
                entityName: 'CustomCRM: Contacts',
                row: { ID: 'c-fn-1', FullName: 'Jane Doe' },
                rule: {
                    Key: 'common.person.linkedin',
                    Name: 'CustomCRM Contact by FullName',
                    SourceApp: 'custom-crm',
                    Priority: 10,
                    UrlMatch: { IncludePatterns: ['*://*.linkedin.com/in/*'] },
                    Extractor: { DriverClass: 'LinkedInPageExtractor' },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Contacts',
                        FilterTemplate: "FullName = '{{FullName}}'",
                    },
                },
            },
            {
                label: 'FirstName + LastName equality on LinkedIn',
                url: 'https://www.linkedin.com/in/jane-doe-99/',
                title: 'Jane Doe - VP Sales - Acme | LinkedIn',
                ogTitle: 'Jane Doe - VP Sales - Acme | LinkedIn',
                entityName: 'CustomCRM: Contacts',
                row: { ID: 'c-fl-1', FullName: 'Jane Doe', FirstName: 'Jane', LastName: 'Doe' },
                rule: {
                    Key: 'common.person.linkedin',
                    Name: 'CustomCRM Contact by First+Last',
                    SourceApp: 'custom-crm',
                    Priority: 10,
                    UrlMatch: { IncludePatterns: ['*://*.linkedin.com/in/*'] },
                    Extractor: { DriverClass: 'LinkedInPageExtractor' },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Contacts',
                        FilterTemplate:
                            "FirstName = '{{FirstName}}' AND LastName = '{{LastName}}'",
                    },
                },
            },
            {
                label: 'Name = OrgTitle equality on website',
                url: 'https://www.acme.com/',
                title: 'Acme Corp',
                siteName: 'Acme Corp',
                entityName: 'CustomCRM: Accounts',
                row: { ID: 'a-name-1', Name: 'Acme Corp' },
                rule: {
                    Key: 'common.organization.by-domain',
                    Name: 'CustomCRM Account by OrgTitle',
                    SourceApp: 'custom-crm',
                    Priority: 10,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate: "Name = '{{OrgTitle}}'",
                    },
                },
            },
            {
                label: 'Selector key sourced from og:title metadata',
                url: 'https://www.acme.com/',
                title: 'Acme Corp',
                ogTitle: 'Acme Corp',
                entityName: 'CustomCRM: Accounts',
                row: { ID: 'a-meta-1', Name: 'Acme Corp' },
                rule: {
                    Key: 'common.organization.by-domain',
                    Name: 'CustomCRM Account by og:title selector',
                    SourceApp: 'custom-crm',
                    Priority: 10,
                    UrlMatch: { IncludePatterns: ['*://*/*'] },
                    Extractor: {
                        DriverClass: 'StandardPageExtractor',
                        Selectors: {
                            cardLabel: { Source: 'meta', Expression: 'og:title' },
                        },
                    },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Accounts',
                        FilterTemplate: "Name = '{{cardLabel}}'",
                    },
                },
            },
        ];

        for (const tc of nameOnlyTemplates) {
            const comp = await setupHostComp([tc.rule], (entityName) => {
                if (entityName === tc.entityName) {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                PrimaryKey: [{ FieldName: 'ID', Value: String(tc.row['ID']) }],
                                Data: JSON.stringify(tc.row),
                            },
                        ],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            });
            activeSnapshot = makeSnap(tc.url, tc.title, tc.siteName, tc.ogTitle);
            await comp.ScanActiveTab();
            expect(comp.PageDossier?.MatchedInMJ, tc.label).toBe(true);
            expect(comp.PageDossier?.MatchConfidence, tc.label).toBe('name-only');
            expect(comp.HeroSyncStatusLabel, tc.label).not.toBe('Matched on LinkedIn · Synced');
            expect(comp.HeroSyncStatusLabel, tc.label).not.toBe('Matched from website · Synced');
            const matchedKey = `Matched${comp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
            const matchedCtx = (comp.AgentAppContext?.AdditionalContext?.[matchedKey] ??
                {}) as Record<string, unknown>;
            expect(matchedCtx['MatchConfidence'], tc.label).toBe('name-only');
            expect(matchedCtx['RequiresConfirmationBeforeWrite'], tc.label).toBe(true);
            comp.ngOnDestroy();
        }

        // Canonical identifier template (Email) MUST stay 'identity' without write confirmation guard
        const emailIdentityComp = await setupHostComp(
            [
                {
                    Key: 'common.person.linkedin',
                    Name: 'CustomCRM Contact by Email',
                    SourceApp: 'custom-crm',
                    Priority: 10,
                    UrlMatch: { IncludePatterns: ['*://*.linkedin.com/in/*'] },
                    Extractor: {
                        DriverClass: 'LinkedInPageExtractor',
                        Selectors: {
                            WorkEmail: { Source: 'json-ld', Expression: 'Person.email' },
                        },
                    },
                    EntityResolution: {
                        EntityName: 'CustomCRM: Contacts',
                        FilterTemplate: "Email = '{{WorkEmail}}'",
                    },
                },
            ],
            (entityName) => {
                if (entityName === 'CustomCRM: Contacts') {
                    return {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                PrimaryKey: [{ FieldName: 'ID', Value: 'c-email-1' }],
                                Data: JSON.stringify({
                                    ID: 'c-email-1',
                                    FullName: 'Jane Doe',
                                    Email: 'jane@acme.com',
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }
        );
        activeSnapshot = {
            ...makeSnap(
                'https://www.linkedin.com/in/jane-doe-99/',
                'Jane Doe - VP Sales - Acme | LinkedIn',
                undefined,
                'Jane Doe - VP Sales - Acme | LinkedIn'
            ),
            SchemaOrgEntities: [{ '@type': 'Person', email: 'jane@acme.com' }],
        };
        await emailIdentityComp.ScanActiveTab();
        expect(emailIdentityComp.PageDossier?.MatchedInMJ).toBe(true);
        expect(emailIdentityComp.PageDossier?.MatchConfidence).toBe('identity');
        expect(emailIdentityComp.HeroSyncStatusLabel).toBe('Matched on LinkedIn · Synced');
        const emailMatchedKey = `Matched${emailIdentityComp.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace'}Record`;
        const emailMatchedCtx = (emailIdentityComp.AgentAppContext?.AdditionalContext?.[
            emailMatchedKey
        ] ?? {}) as Record<string, unknown>;
        expect(emailMatchedCtx['RequiresConfirmationBeforeWrite']).toBeUndefined();
        emailIdentityComp.ngOnDestroy();
    });
});
