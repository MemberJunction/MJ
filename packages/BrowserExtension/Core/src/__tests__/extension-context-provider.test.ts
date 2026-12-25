import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseBrowserPageExtractor,
    BaseExtensionContextProvider,
    BrowserContextEngine,
    CoachMarkPlaybookProvider,
    CompanyWebsiteOrgProvider,
    EventsRegistrationsFacetProvider,
    ExtensionContextProviderRegistry,
    InboxCaptureProvider,
    LinkedInPersonContextProvider,
    LoadReferenceExtensionContextProviders,
    ResolveContextProviderAllowlistKeys,
    RuntimeBrandKitHydrator,
    SalesDealsFacetProvider,
    ValidateBrandProfileSchema,
    type BrowserContextRuleSpec,
    type BrowserEntityFacetSpec,
    type BrowserPageStateSnapshot,
    type ExtensionBrandProfile,
    type ExtensionQuickAction,
    type ExtractedPageSignals,
    type IBrowserEntityViewRunner,
} from '../index.js';
import type { RunViewParams } from '@memberjunction/core';

LoadReferenceExtensionContextProviders();

function createPageSnapshot(overrides: Partial<BrowserPageStateSnapshot>): BrowserPageStateSnapshot {
    return {
        Url: 'https://www.linkedin.com/in/henri-dubois',
        Title: 'Henri Dubois - Master Affineur - Fromagerie Saint-Clair | LinkedIn',
        Hostname: 'www.linkedin.com',
        ViewportWidth: 1280,
        ViewportHeight: 800,
        InteractiveElements: [],
        VisibleTextExcerpt: 'Henri Dubois Master Affineur at Fromagerie Saint-Clair',
        OpenGraph: {
            'og:title': 'Henri Dubois - Master Affineur - Fromagerie Saint-Clair | LinkedIn',
            'og:site_name': 'LinkedIn',
        },
        SchemaOrgEntities: [],
        MetaTags: {},
        CapturedSignals: {},
        IsAuthOrMfaScreen: false,
        ActiveBackend: 'content-script',
        CapturedAtIso: '2026-12-25T09:00:00.000Z',
        ...overrides,
    };
}

describe('BaseExtensionContextProvider, ExtensionContextProviderRegistry & 4 Reference Providers', () => {
    afterEach(() => {
        ExtensionContextProviderRegistry.Instance.ClearRegisteredProviders();
    });

    it('discovers all 4 @RegisterClass reference providers in priority order', () => {
        const discovered = ExtensionContextProviderRegistry.Instance.DiscoverRegisteredProviders();
        const keys = discovered.map((p) => p.ProviderKey);

        expect(keys).toContain('linkedin-person');
        expect(keys).toContain('inbox-capture');
        expect(keys).toContain('coach-mark-playbooks');
        expect(keys).toContain('bizapps-sales');
        expect(keys).toContain('bizapps-events');
        expect(keys).toContain('company-website-org');

        const linkedinIdx = keys.indexOf('linkedin-person');
        const inboxIdx = keys.indexOf('inbox-capture');
        const coachIdx = keys.indexOf('coach-mark-playbooks');
        const salesIdx = keys.indexOf('bizapps-sales');
        const eventsIdx = keys.indexOf('bizapps-events');
        const companyIdx = keys.indexOf('company-website-org');
        expect(linkedinIdx).toBeLessThan(inboxIdx);
        expect(inboxIdx).toBeLessThan(coachIdx);
        expect(coachIdx).toBeLessThan(salesIdx);
        expect(salesIdx).toBeLessThan(eventsIdx);
        expect(eventsIdx).toBeLessThan(companyIdx);
    });

    it('filters active providers by enabledKeys and builds merged Stage 1/Stage 2 braiding config', () => {
        const merged = ExtensionContextProviderRegistry.Instance.BuildMergedBraidingConfig([
            'linkedin-person',
            'company-website-org',
        ]);
        expect(merged.Providers.map((p) => p.ProviderKey)).toEqual([
            'linkedin-person',
            'company-website-org',
        ]);
        expect(merged.ContextRules.length).toBe(2);
        expect(merged.ContextRules[0].TargetEntityName).toBe('MJ_BizApps_Common: People');
        expect(merged.ContextRules[0].Priority).toBe(10);
        expect(merged.ContextRules[1].TargetEntityName).toBe('MJ_BizApps_Common: Organizations');
        expect(merged.ContextRules[1].Priority).toBe(50);
        expect(merged.EntityFacets.some((f) => f.CardTemplate.HeaderTitle === 'Key Contacts')).toBe(true);
        expect(
            merged.EntityFacets.some((f) => f.CardTemplate.HeaderTitle === 'Subscriptions & Renewal Health')
        ).toBe(true);
    });

    it('integrates providers into BrowserContextEngine via ConfigureFromProviders and executes Stage 1 + Stage 2 batched RunViews()', async () => {
        const calls: RunViewParams[][] = [];
        const mockRunner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                calls.push(params);
                if (calls.length === 1) {
                    return params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'person-henri-1',
                                        Name: 'Henri Dubois',
                                        Title: 'Master Affineur',
                                        LinkedInURL: 'https://www.linkedin.com/in/henri-dubois',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                }
                return params.map((p) => ({
                    Success: true,
                    TotalRowCount: 1,
                    Results: [
                        {
                            ID: `facet-${p.EntityName}-1`,
                            Name: 'ICF Summit 2027 Tasting Pavilion',
                            EventName: 'ICF Summit 2027 — Lyon',
                            Stage: 'Proposal',
                            Amount: '$28,000',
                        },
                    ],
                }));
            },
        };

        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: [
                'linkedin-person',
                'company-website-org',
                'bizapps-sales',
                'bizapps-events',
            ],
            ViewRunner: mockRunner,
        });

        const payload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        expect(calls.length).toBe(2);
        expect(payload.Matches.length).toBe(1);
        expect(payload.Matches[0].Anchor.EntityName).toBe('MJ_BizApps_Common: People');
        expect(payload.Matches[0].Anchor.RecordDisplayName).toBe('Henri Dubois');
        expect(payload.Matches[0].Facets.map((f) => f.HeaderTitle)).toEqual(['Deals', 'Upcoming Events']);
        expect(payload.Matches[0].Facets.map((f) => f.OpenAppSlug)).toEqual([
            'bizapps-sales',
            'bizapps-events',
        ]);

        // Excluding bizapps-sales omits Deals from Stage 2 completely
        calls.length = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-events'],
            ViewRunner: mockRunner,
        });
        const withoutSales = await engine.ResolveBraidedContext(createPageSnapshot({}));
        expect(calls.length).toBe(2);
        expect(withoutSales.Matches[0].Facets.map((f) => f.HeaderTitle)).toEqual(['Upcoming Events']);

        // Execute LinkedIn quick actions via BrowserContextEngine.GetQuickActionsForContext
        const actions = engine.GetQuickActionsForContext(payload.PageSnapshot, payload.Matches[0]);
        const labels = actions.map((a) => a.Label);
        expect(labels).toContain('Log Note');
        expect(labels).toContain('Save');
        expect(labels).toContain('Attach');
        expect(labels).toContain('Full Record');

        const openPortal = vi.fn();
        const openInbox = vi.fn();
        const launchPlaybook = vi.fn();
        const logNoteAction = actions.find((a) => a.ActionKey === 'log-note');
        expect(logNoteAction?.Tone).toBe('Primary');
        await logNoteAction!.Execute({
            Snapshot: payload.PageSnapshot,
            Match: payload.Matches[0],
            OpenPortalUrl: openPortal,
            OpenInboxCapture: openInbox,
            LaunchPlaybook: launchPlaybook,
        });
        expect(openPortal).toHaveBeenCalledWith(expect.stringContaining('person-henri-1'));
    });

    it('supports custom provider registration via BrowserContextEngine.RegisterContextProvider', () => {
        class CustomEventProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'custom-events';
            public readonly OpenAppSlug = 'bizapps-events';
            public readonly FriendlyName = 'Custom Events';
            public readonly FriendlyDescription = 'Match conference pages';
            public readonly DisplayName = 'Custom Events Provider';
            public readonly Priority = 15;

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'Conference Event Rule',
                        UrlPattern: '*://events.example.org/*',
                        Signals: [{ Source: 'FullUrl', Normalize: 'StripTrailingSlash' }],
                        TargetEntityName: 'MJ_BizApps_Events: Events',
                        LookupFilterTemplate: "EventURL = '{{FullUrl}}'",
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

        const provider = new CustomEventProvider();
        BrowserContextEngine.Instance.RegisterContextProvider(provider);
        const active = ExtensionContextProviderRegistry.Instance.GetActiveProviders(['custom-events']);
        expect(active.length).toBe(1);
        expect(active[0].GetDescriptor().OpenAppSlug).toBe('bizapps-events');
        expect(active[0].MatchesUrl('https://events.example.org/summit-2027')).toBe(true);
    });

    it('verifies CompanyWebsiteOrgProvider rules, Stage 2 facets, and StandardPageExtractor', () => {
        const provider = new CompanyWebsiteOrgProvider();
        const rules = provider.GetContextRules();
        expect(rules[0].UrlPattern).toBe('*://*/*');
        expect(rules[0].TargetEntityName).toBe('MJ_BizApps_Common: Organizations');
        expect(rules[0].Priority).toBe(50);
        expect(provider.GetCustomExtractor()).not.toBeNull();
        expect(provider.GetEntityFacets().map((f) => f.CardTemplate.HeaderTitle)).toEqual([
            'Key Contacts',
            'Subscriptions & Renewal Health',
        ]);
    });

    it('verifies CoachMarkPlaybookProvider builds Coach-Mark requests and launches playbooks', async () => {
        const provider = new CoachMarkPlaybookProvider();
        const playbooks = provider.GetPlaybooksForUrl('https://app.hubspot.com/developer');
        expect(playbooks.length).toBeGreaterThan(0);
        const highlightReq = provider.BuildCoachMarkRequest(playbooks[0], 1);
        expect(highlightReq).not.toBeNull();
        expect(highlightReq?.StepBadge).toContain('Step 2 of');

        const launchPlaybook = vi.fn();
        const snapshot = createPageSnapshot({
            Url: 'https://app.hubspot.com/developer',
            Hostname: 'app.hubspot.com',
        });
        const actions = provider.GetQuickActions({ Snapshot: snapshot, Match: null });
        expect(actions.length).toBe(1);
        await actions[0].Execute({
            Snapshot: snapshot,
            Match: null,
            OpenPortalUrl: vi.fn(),
            OpenInboxCapture: vi.fn(),
            LaunchPlaybook: launchPlaybook,
        });
        expect(launchPlaybook).toHaveBeenCalledWith(playbooks[0].Id, 0);
    });

    it('verifies InboxCaptureProvider Only Me / Share With Team modes and 10-second Undo window', () => {
        const provider = new InboxCaptureProvider();
        expect(provider.DetectChannel('https://mail.google.com/mail/u/0/#inbox/123')).toBe('Gmail');
        expect(provider.DetectChannel('https://outlook.office.com/mail/inbox')).toBe('Outlook');
        expect(provider.DetectChannel('https://fromageriesaintclair.fr/')).toBe('Web');

        const gmailSnapshot = createPageSnapshot({
            Url: 'https://mail.google.com/mail/u/0/#inbox/123',
            Title: 'Re: ICF Summit 2027 Tasting Pavilion',
            Hostname: 'mail.google.com',
        });
        const privateDraft = provider.CreateCaptureDraft({
            Snapshot: gmailSnapshot,
            Mode: 'private',
        });
        expect(privateDraft.Channel).toBe('Gmail');
        expect(privateDraft.VisibilityLabel).toBe('Only Me');
        expect(privateDraft.PayloadStrategy).toBe('PrivateLink');
        expect(privateDraft.UndoWindowMs).toBe(10_000);

        const sharedDraft = provider.CreateCaptureDraft({
            Snapshot: gmailSnapshot,
            Mode: 'shared',
        });
        expect(sharedDraft.VisibilityLabel).toBe('Share With Team');
        expect(sharedDraft.PayloadStrategy).toBe('SharedSnapshot');

        const onUndo = vi.fn();
        const handle = provider.CreateUndoableCapture(privateDraft, { OnUndo: onUndo });
        expect(handle.CanUndo()).toBe(true);
        expect(handle.Undo()).toBe(true);
        expect(handle.IsUndone()).toBe(true);
        expect(handle.CanUndo()).toBe(false);
        expect(handle.Undo()).toBe(false);
        expect(onUndo).toHaveBeenCalledTimes(1);
        handle.Dispose();
    });

    it('hydrates RuntimeBrandKitHydrator from GET /auth/login-screen?appSlug= with offline fallback and light/dark CSS', async () => {
        const hydrator = new RuntimeBrandKitHydrator();
        expect(
            hydrator.BuildLoginScreenUrl('https://api.acme.example.com/graphql', 'acme-assist')
        ).toBe('https://api.acme.example.com/auth/login-screen?appSlug=acme-assist');

        const baseProfile: ExtensionBrandProfile = {
            BrandSlug: 'acme-assist',
            BrandName: 'Acme Assist',
            ShortName: 'Acme',
            Version: '6.3.0',
            Description: 'Acme Browser Companion',
            AssistantDisplayName: 'Acme Assist',
            Tagline: 'Acme Intelligence',
            DefaultControlBackend: 'content-script',
            IncludeDebuggerPermission: false,
            HostPermissions: ['<all_urls>'],
            ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
            BlockedDomains: [],
            ThemeSeeds: { primary: '#0f766e', accent: '#14b8a6', radius: 8 },
            Icons: {
                Icon16: 'icons/icon-16.png',
                Icon32: 'icons/icon-32.png',
                Icon48: 'icons/icon-48.png',
                Icon128: 'icons/icon-128.png',
            },
        };

        const mockFetch = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    DisplayName: 'Acme Cloud Assist',
                    Seeds: { primary: '#1E3A8A', accent: '#F59E0B', radius: 10 },
                    Logos: {
                        lightMarkURL: 'https://cdn.acme.example.com/logo-light.png',
                        darkMarkURL: 'https://cdn.acme.example.com/logo-dark.png',
                    },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            )
        ) as unknown as typeof fetch;

        const remote = await hydrator.FetchAndHydrateFromLoginScreen(
            baseProfile,
            'https://api.acme.example.com/graphql',
            { FetchImpl: mockFetch }
        );
        expect(remote.Source).toBe('remote');
        expect(remote.DisplayName).toBe('Acme Cloud Assist');
        expect(remote.Logos?.LightMarkURL).toBe('https://cdn.acme.example.com/logo-light.png');
        expect(remote.Logos?.DarkMarkURL).toBe('https://cdn.acme.example.com/logo-dark.png');
        expect(remote.Theme.StylesheetCss).toContain('[data-theme="dark"]');
        expect(remote.Theme.StylesheetCss).toContain('[data-theme="light"]');

        // Offline fallback preserves build-stamped profile without throwing
        const offlineFetch = vi.fn(async () => {
            throw new Error('offline');
        }) as unknown as typeof fetch;
        const fallback = await hydrator.FetchAndHydrateFromLoginScreen(
            baseProfile,
            'https://api.acme.example.com/graphql',
            { FetchImpl: offlineFetch }
        );
        expect(fallback.Source).toBe('fallback');
        expect(fallback.Theme.BrandName).toBe('Acme Assist');
    });

    it('F-6: BrowserContextEngine.RegisterContextProvider replaces existing provider rules, facets, and custom extractors without duplication', async () => {
        class TestCustomExtractor extends BaseBrowserPageExtractor {
            public constructor(private readonly tagValue: string) {
                super();
            }

            public override Extract(
                snapshot: BrowserPageStateSnapshot,
                _rule: BrowserContextRuleSpec
            ): ExtractedPageSignals {
                return {
                    SignalsByKey: { FullUrl: snapshot.Url, signal_0: this.tagValue },
                    CandidateEntityFields: { Tag: this.tagValue },
                };
            }
        }

        class VersionedProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'dup-check-provider';
            public readonly OpenAppSlug = 'dup-check-app';
            public readonly FriendlyName = 'Dup Check';
            public readonly FriendlyDescription = 'Verifies no duplicate rules or facets on re-register';
            public readonly DisplayName = 'Dup Check Provider';
            public readonly Priority = 15;

            public constructor(
                private readonly ruleSuffix: string,
                private readonly facetTitle: string,
                private readonly extractorTag: string
            ) {
                super();
            }

            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: `Dup Check Rule ${this.ruleSuffix}`,
                        UrlPattern: '*://dup.example.org/*',
                        Signals: [{ Source: 'FullUrl', Normalize: 'StripTrailingSlash' }],
                        TargetEntityName: 'DupAnchor',
                        LookupFilterTemplate: "Tag = '{{signal_0}}'",
                    },
                ];
            }

            public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                return [
                    {
                        AnchorEntityName: 'DupAnchor',
                        FacetEntityName: 'DupFacet',
                        ForeignKeyField: 'AnchorID',
                        CardTemplate: {
                            HeaderTitle: this.facetTitle,
                            TitleField: 'Name',
                        },
                    },
                ];
            }

            public override GetCustomExtractor(): BaseBrowserPageExtractor {
                return new TestCustomExtractor(this.extractorTag);
            }
        }

        const calls: RunViewParams[][] = [];
        const runner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                calls.push(params);
                if (calls.length === 1) {
                    return params.map(() => ({
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'anchor-1', Name: 'Dup Anchor 1' }],
                    }));
                }
                return params.map(() => ({
                    Success: true,
                    TotalRowCount: 1,
                    Results: [{ ID: 'facet-1', Name: 'Facet Row 1' }],
                }));
            },
        };

        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: [],
            ViewRunner: runner,
        });

        const v1 = new VersionedProvider('v1', 'Facet V1', 'tag-v1');
        const v2 = new VersionedProvider('v2', 'Facet V2', 'tag-v2');
        engine.RegisterContextProvider(v1);
        engine.RegisterContextProvider(v2);

        expect(engine.GetContextRules().length).toBe(1);
        expect(engine.GetContextRules()[0].Name).toBe('Dup Check Rule v2');
        expect(engine.GetEntityFacets().length).toBe(1);
        expect(engine.GetEntityFacets()[0].CardTemplate.HeaderTitle).toBe('Facet V2');

        const payload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://dup.example.org/item/1',
                Hostname: 'dup.example.org',
            })
        );
        expect(calls.length).toBe(2);
        expect(calls[0].length).toBe(1);
        expect(calls[0][0].ExtraFilter).toBe("Tag = 'tag-v2'");
        expect(calls[1].length).toBe(1);
        expect(payload.Matches.length).toBe(1);
        expect(payload.Matches[0].Facets.map((f) => f.HeaderTitle)).toEqual(['Facet V2']);

        // Also verify re-registering a key already included via ConfigureFromProviders does not duplicate
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['dup-check-provider'],
            ViewRunner: runner,
        });
        engine.RegisterContextProvider(new VersionedProvider('v3', 'Facet V3', 'tag-v3'));
        expect(engine.GetContextRules().length).toBe(1);
        expect(engine.GetEntityFacets().length).toBe(1);
        expect(engine.GetContextRules()[0].Name).toBe('Dup Check Rule v3');
    });

    it('F-3 & F-1 Core: resolves EnabledContextProviders aliases and flushes pending InboxCaptureHandle via FlushNow', () => {
        const expanded = ResolveContextProviderAllowlistKeys(['linkedin', 'hubspot']);
        expect(expanded.has('linkedin-person')).toBe(true);
        expect(expanded.has('bizapps-sales')).toBe(true);
        expect(expanded.has('coach-mark-playbooks')).toBe(true);

        const active = ExtensionContextProviderRegistry.Instance.GetActiveProviders(['linkedin', 'hubspot']);
        const activeKeys = active.map((p) => p.ProviderKey);
        expect(activeKeys).toContain('linkedin-person');
        expect(activeKeys).toContain('bizapps-sales');
        expect(activeKeys).toContain('coach-mark-playbooks');
        expect(activeKeys).not.toContain('inbox-capture');

        expect(() =>
            ValidateBrandProfileSchema({
                BrandSlug: 'alias-check',
                BrandName: 'Alias Check',
                ShortName: 'Alias',
                Version: '6.3.0',
                Description: 'Validates EnabledContextProviders keys.',
                AssistantDisplayName: 'Assist',
                Tagline: 'Aliases',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['https://portal.example.com/*'],
                ExternallyConnectableMatches: ['https://portal.example.com/*'],
                BlockedDomains: [],
                EnabledContextProviders: ['invalid key with spaces!'],
                ThemeSeeds: { primary: '#0076B6' },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            })
        ).toThrow(/EnabledContextProviders/i);

        // Separate Sales & Events providers exist with expected keys
        expect(new SalesDealsFacetProvider().ProviderKey).toBe('bizapps-sales');
        expect(new EventsRegistrationsFacetProvider().ProviderKey).toBe('bizapps-events');

        // FlushNow commits immediately once and disables subsequent Undo
        const inboxProvider = new InboxCaptureProvider();
        const draft = inboxProvider.CreateCaptureDraft({
            Snapshot: createPageSnapshot({ Url: 'https://mail.google.com/mail/u/0/#inbox/xyz' }),
            Mode: 'private',
        });
        const onFinalized = vi.fn();
        const onUndo = vi.fn();
        const handle = inboxProvider.CreateUndoableCapture(draft, {
            OnFinalized: onFinalized,
            OnUndo: onUndo,
        });
        handle.FlushNow();
        handle.FlushNow();
        expect(onFinalized).toHaveBeenCalledTimes(1);
        expect(handle.IsFinalized()).toBe(true);
        expect(handle.CanUndo()).toBe(false);
        expect(handle.Undo()).toBe(false);
        expect(onUndo).not.toHaveBeenCalled();
    });
});
