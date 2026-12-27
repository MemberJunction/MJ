import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseBrowserPageExtractor,
    BaseExtensionContextProvider,
    BrowserContextEngine,
    BuildProviderQuickActionCompositeKey,
    CoachMarkPlaybookProvider,
    CompanyWebsiteOrgProvider,
    EventsRegistrationsFacetProvider,
    ExtensionContextProviderRegistry,
    ExtractRegistrableDomain,
    FormatBrowserFacetFieldValue,
    InboxCaptureProvider,
    IsEntityNotFoundInMetadataError,
    IsUpcomingEventOrderLineRow,
    LinkedInPersonContextProvider,
    LoadReferenceExtensionContextProviders,
    ResolveContextProviderAllowlistKeys,
    ResolveRecordKeyFromRow,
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
import type { EntityInfo, RunViewParams } from '@memberjunction/core';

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
                        p.EntityName === 'MJ_BizApps_Sales: Deals'
                            ? {
                                  ID: `facet-${p.EntityName}-1`,
                                  Name: 'ICF Summit 2027 Tasting Pavilion',
                                  PipelineStage: 'Proposal',
                                  Amount: '$28,000',
                                  ExpectedCloseDate: '2027-02-15',
                                  DealStatusType: 'Open',
                              }
                            : {
                                  ID: `facet-${p.EntityName}-1`,
                                  Description: 'ICF Summit 2027 — Lyon',
                                  TicketTier: 'VIP Speaker',
                                  AttendanceStatus: 'Registered',
                                  ServicePeriodStart: '2027-05-10',
                                  BadgeName: 'Henri Dubois',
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

        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (urlStr.includes('appSlug=acme-assist')) {
                return new Response(
                    JSON.stringify({
                        DisplayName: 'Acme Cloud Assist',
                        Seeds: { primary: '#1E3A8A', accent: '#F59E0B', radius: 10 },
                        Logos: {
                            lightMarkURL: 'https://cdn.acme.example.com/logo-light.png',
                            darkMarkURL: 'https://cdn.acme.example.com/logo-dark.png',
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    DisplayName: 'MemberJunction',
                    Seeds: { primary: '#264FAF', accent: '#0076B6', radius: 8 },
                    Logos: {
                        lightMarkURL: 'https://cdn.mj.example.com/default-light.png',
                    },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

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

    it('Cycle 2 F-1: validates every MJ_BizApps_Common provider filter, related lookup, facet FK, OrderBy, and CardTemplate field against the real BizApps Common entity schema', () => {
        // Real BizApps Common entity field lists from bizapps-common generated ORM (__mj_BizAppsCommon.ts)
        const BIZAPPS_COMMON_ENTITY_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
            'MJ_BizApps_Common: Organizations': new Set([
                'ID', 'Name', 'LegalName', 'OrganizationTypeID', 'ParentID', 'Website', 'LogoURL',
                'Description', 'Email', 'Phone', 'FoundedDate', 'TaxID', 'Status', '__mj_CreatedAt',
                '__mj_UpdatedAt', 'WebsiteDomain', 'Acronym', 'LinkedCompanyID', 'OrganizationType',
                'Parent', 'LinkedCompany', 'PrimaryEmail', 'PrimaryPhone', 'ActivePersonCount', 'ChildOrgCount',
            ]),
            'MJ_BizApps_Common: People': new Set([
                'ID', 'FirstName', 'LastName', 'MiddleName', 'Prefix', 'Suffix', 'PreferredName',
                'Title', 'Email', 'Phone', 'DateOfBirth', 'Gender', 'PhotoURL', 'Bio', 'LinkedUserID',
                'Status', '__mj_CreatedAt', '__mj_UpdatedAt', 'SeniorityLevelID', 'DisplayName',
                'EmailDomain', 'SupervisorPersonID', 'LinkedUser', 'SeniorityLevel', 'SupervisorPerson',
                'PrimaryEmail', 'PrimaryPhone', 'CurrentOrganizationID', 'CurrentOrganizationName',
                'CurrentJobTitle', 'PrimaryJobFunctionID', 'PrimaryJobFunction',
            ]),
            'MJ_BizApps_Common: Contact Methods': new Set([
                'ID', 'PersonID', 'OrganizationID', 'ContactTypeID', 'Value', 'Label', 'IsPrimary',
                '__mj_CreatedAt', '__mj_UpdatedAt', 'Person', 'Organization', 'ContactType',
            ]),
            'MJ_BizApps_Common: Relationships': new Set([
                'ID', 'RelationshipTypeID', 'FromPersonID', 'FromOrganizationID', 'ToPersonID',
                'ToOrganizationID', 'Title', 'StartDate', 'EndDate', 'Status', 'Notes',
                '__mj_CreatedAt', '__mj_UpdatedAt', 'JobFunctionID', 'SeniorityLevelID',
                'RelationshipType', 'FromPerson', 'FromOrganization', 'ToPerson', 'ToOrganization',
                'JobFunction', 'SeniorityLevel', 'DisplayName',
            ]),
        };

        const SQL_KEYWORDS = new Set([
            'AND', 'OR', 'NOT', 'IN', 'LIKE', 'IS', 'NULL', 'ESCAPE', 'ASC', 'DESC', 'TRUE', 'FALSE', 'LOWER',
        ]);

        const extractSqlColumns = (sqlFragment: string): string[] => {
            // Strip string literals ('...') and template placeholders ({{...}}) before extracting identifiers
            const stripped = sqlFragment
                .replace(/'(?:[^']|'')*'/g, ' ')
                .replace(/\{\{[^}]+\}\}/g, ' ');
            const tokens = stripped.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
            return tokens.filter((t) => !SQL_KEYWORDS.has(t.toUpperCase()));
        };

        const providers = [
            new LinkedInPersonContextProvider(),
            new CompanyWebsiteOrgProvider(),
            new SalesDealsFacetProvider(),
            new EventsRegistrationsFacetProvider(),
        ];

        let checkedRuleCount = 0;
        let checkedFacetCount = 0;

        for (const provider of providers) {
            for (const rule of provider.GetContextRules()) {
                const targetFields = BIZAPPS_COMMON_ENTITY_FIELDS[rule.TargetEntityName];
                if (targetFields) {
                    checkedRuleCount += 1;
                    for (const col of extractSqlColumns(rule.LookupFilterTemplate)) {
                        expect(
                            targetFields.has(col),
                            `Rule "${rule.Name}" references non-existent column "${col}" on "${rule.TargetEntityName}"`
                        ).toBe(true);
                    }
                    if (rule.FallbackLookupFilterTemplate) {
                        for (const col of extractSqlColumns(rule.FallbackLookupFilterTemplate)) {
                            expect(
                                targetFields.has(col),
                                `Rule "${rule.Name}" fallback references non-existent column "${col}" on "${rule.TargetEntityName}"`
                            ).toBe(true);
                        }
                    }
                }
                if (rule.RelatedLookup) {
                    const relFields = BIZAPPS_COMMON_ENTITY_FIELDS[rule.RelatedLookup.EntityName];
                    expect(relFields, `Unknown related lookup entity "${rule.RelatedLookup.EntityName}"`).toBeDefined();
                    if (relFields) {
                        expect(relFields.has(rule.RelatedLookup.AnchorIdField)).toBe(true);
                        if (rule.RelatedLookup.DisplayNameField) {
                            expect(relFields.has(rule.RelatedLookup.DisplayNameField)).toBe(true);
                        }
                        for (const col of extractSqlColumns(rule.RelatedLookup.FilterTemplate)) {
                            expect(
                                relFields.has(col),
                                `RelatedLookup "${rule.RelatedLookup.EntityName}" references non-existent column "${col}"`
                            ).toBe(true);
                        }
                    }
                }
            }

            for (const facet of provider.GetEntityFacets()) {
                const facetFields = BIZAPPS_COMMON_ENTITY_FIELDS[facet.FacetEntityName];
                if (!facetFields) {
                    continue;
                }
                checkedFacetCount += 1;
                expect(
                    facetFields.has(facet.ForeignKeyField),
                    `Facet "${facet.CardTemplate.HeaderTitle}" FK "${facet.ForeignKeyField}" not found on "${facet.FacetEntityName}"`
                ).toBe(true);
                if (facet.OrderBy) {
                    for (const col of extractSqlColumns(facet.OrderBy)) {
                        expect(
                            facetFields.has(col),
                            `Facet "${facet.CardTemplate.HeaderTitle}" OrderBy "${col}" not found on "${facet.FacetEntityName}"`
                        ).toBe(true);
                    }
                }
                if (facet.ExtraFilter) {
                    for (const col of extractSqlColumns(facet.ExtraFilter)) {
                        expect(facetFields.has(col)).toBe(true);
                    }
                }
                const templateFields = [
                    facet.CardTemplate.TitleField,
                    facet.CardTemplate.SubtitleField,
                    facet.CardTemplate.BadgeField,
                    ...(facet.CardTemplate.SummaryFields ?? []),
                ].filter((f): f is string => Boolean(f));
                for (const field of templateFields) {
                    expect(
                        facetFields.has(field),
                        `Facet "${facet.CardTemplate.HeaderTitle}" CardTemplate field "${field}" not found on "${facet.FacetEntityName}"`
                    ).toBe(true);
                }
            }
        }

        expect(checkedRuleCount).toBe(2);
        expect(checkedFacetCount).toBeGreaterThanOrEqual(1);
    });

    it('Cycle 2 F-1: reports Stage 1 query failures as LookupErrors instead of UnmatchedCandidates, and resolves LinkedIn via Contact Methods', async () => {
        const engine = BrowserContextEngine.Instance;

        // 1. Failed Stage 1 query must populate LookupErrors and NEVER emit UnmatchedCandidates
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => ({
                        Success: false,
                        TotalRowCount: 0,
                        Results: [],
                        ErrorMessage: `Invalid column or SQL error on ${p.EntityName}`,
                    })),
            },
        });
        const errorPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://fromageriesaintclair.fr/about',
                Hostname: 'fromageriesaintclair.fr',
                Title: 'Fromagerie Saint-Clair',
            })
        );
        expect(errorPayload.Matches).toEqual([]);
        expect(errorPayload.UnmatchedCandidates).toEqual([]);
        expect(errorPayload.LookupErrors?.length).toBe(1);
        expect(errorPayload.LookupErrors?.[0].EntityName).toBe('MJ_BizApps_Common: Organizations');
        expect(errorPayload.LookupErrors?.[0].ErrorMessage).toContain('SQL error');

        // 2. LinkedIn profile resolves via MJ_BizApps_Common: Contact Methods when People DisplayName differs
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            expect(p.ExtraFilter).toContain("ContactType = 'LinkedIn'");
                            expect(p.ExtraFilter).toContain('/in/henri-dubois');
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'cm-1',
                                        PersonID: 'person-contact-method-1',
                                        Person: 'Henri J. Dubois',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/henri-dubois',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const cmPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/henri-dubois/',
                Title: 'H. Dubois | LinkedIn',
            })
        );
        expect(cmPayload.LookupErrors).toEqual([]);
        expect(cmPayload.Matches.length).toBe(1);
        expect(cmPayload.Matches[0].Anchor.EntityName).toBe('MJ_BizApps_Common: People');
        expect(cmPayload.Matches[0].Anchor.RecordID).toBe('person-contact-method-1');
        expect(cmPayload.Matches[0].Anchor.RecordDisplayName).toBe('Henri J. Dubois');
    });

    it('Cycle 2 F-7: excludes LinkedIn profiles and webmail hosts from CompanyWebsiteOrgProvider so unmatched profiles never falsely match linkedin.com or google.com', async () => {
        const queriedEntities: string[] = [];
        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    for (const p of params) {
                        queriedEntities.push(p.EntityName ?? '');
                    }
                    return params.map((p) => {
                        // Even if a linkedin.com or google.com Organization exists in the database!
                        if (p.EntityName === 'MJ_BizApps_Common: Organizations') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'org-linkedin-1',
                                        Name: 'LinkedIn Corporation',
                                        WebsiteDomain: 'linkedin.com',
                                        Website: 'https://www.linkedin.com',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                },
            },
        });

        // 1. Unmatched LinkedIn profile stays unmatched and NEVER queries Organizations
        const liPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/brand-new-prospect',
                Hostname: 'www.linkedin.com',
                Title: 'Alex Rivera - CTO | LinkedIn',
            })
        );
        expect(queriedEntities).not.toContain('MJ_BizApps_Common: Organizations');
        expect(liPayload.Matches).toEqual([]);

        // 2. Gmail & Outlook webmail tabs NEVER query Organizations
        const orgProvider = new CompanyWebsiteOrgProvider();
        expect(orgProvider.MatchesUrl('https://www.linkedin.com/in/brand-new-prospect')).toBe(false);
        expect(orgProvider.MatchesUrl('https://mail.google.com/mail/u/0/#inbox/123')).toBe(false);
        expect(orgProvider.MatchesUrl('https://outlook.office.com/mail/inbox')).toBe(false);
        expect(orgProvider.MatchesUrl('https://outlook.live.com/mail/0/inbox')).toBe(false);
        expect(orgProvider.MatchesUrl('https://fromageriesaintclair.fr/')).toBe(true);

        queriedEntities.length = 0;
        const gmailPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://mail.google.com/mail/u/0/#inbox/FMfcgz',
                Hostname: 'mail.google.com',
                Title: 'Inbox - Gmail',
            })
        );
        expect(queriedEntities).toEqual([]);
        expect(gmailPayload.Matches).toEqual([]);
    });

    it('Cycle 3 F-1: ranks exact LinkedIn handle match ahead of same-name People row, rejects handle-prefix collisions, and does not auto-bind ambiguous same-name rows', async () => {
        const engine = BrowserContextEngine.Instance;

        // 1. Same-name collision: People returns WRONG John Smith; Contact Methods returns RIGHT handle match
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'WRONG-john-smith-at-other-co',
                                        DisplayName: 'John Smith',
                                        Title: 'Accountant at Other Co',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: true,
                                TotalRowCount: 3,
                                Results: [
                                    {
                                        ID: 'cm-prefix-1',
                                        PersonID: 'WRONG-john-smith-handle-prefix',
                                        Person: 'John Smith Jr',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/john-smith',
                                    },
                                    {
                                        ID: 'cm-prefix-2',
                                        PersonID: 'WRONG-johnny-handle-prefix',
                                        Person: 'Johnny Doe',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/johnny',
                                    },
                                    {
                                        ID: 'cm-exact',
                                        PersonID: 'RIGHT-by-linkedin-handle',
                                        Person: 'John Smith',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/john/',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });

        const exactHandlePayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/john',
                Title: 'John Smith - CTO - Acme Corp | LinkedIn',
                OpenGraph: { 'og:title': 'John Smith - CTO - Acme Corp | LinkedIn' },
            })
        );
        expect(exactHandlePayload.Matches.map((m) => m.Anchor.RecordID)).toEqual([
            'RIGHT-by-linkedin-handle',
        ]);
        expect(exactHandlePayload.Matches[0].Anchor.MatchConfidence).toBe('identity');

        // 2. Handle-prefix-only Contact Methods rows (/in/john-smith, /in/johnny) are rejected when visiting /in/john
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: true,
                                TotalRowCount: 2,
                                Results: [
                                    {
                                        ID: 'cm-p1',
                                        PersonID: 'person-john-smith',
                                        Person: 'John Smith',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/john-smith',
                                    },
                                    {
                                        ID: 'cm-p2',
                                        PersonID: 'person-johnny',
                                        Person: 'Johnny Appleseed',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/johnny',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const prefixOnlyPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/john',
                Title: 'John Smith | LinkedIn',
                OpenGraph: { 'og:title': 'John Smith | LinkedIn' },
            })
        );
        expect(prefixOnlyPayload.Matches).toEqual([]);
        expect(prefixOnlyPayload.UnmatchedCandidates.length).toBe(1);

        // 3. Multiple people share the same name with no handle match -> MUST NOT auto-bind!
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 2,
                                Results: [
                                    { ID: 'john-1', DisplayName: 'John Smith', Title: 'VP Sales' },
                                    { ID: 'john-2', DisplayName: 'John Smith', Title: 'Staff Engineer' },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const ambiguousPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/john-unique-unlinked',
                Title: 'John Smith | LinkedIn',
                OpenGraph: { 'og:title': 'John Smith | LinkedIn' },
            })
        );
        expect(ambiguousPayload.Matches).toEqual([]);
        expect(ambiguousPayload.UnmatchedCandidates).toEqual([]);
        expect(ambiguousPayload.AmbiguousCandidates?.length).toBe(1);
        expect(ambiguousPayload.AmbiguousCandidates?.[0].CandidateCount).toBe(2);

        // 4. Single name-only match carries MatchConfidence: 'name-only'
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [{ ID: 'john-only-1', DisplayName: 'John Smith' }],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const nameOnlyPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/john-unlinked',
                Title: 'John Smith | LinkedIn',
                OpenGraph: { 'og:title': 'John Smith | LinkedIn' },
            })
        );
        expect(nameOnlyPayload.Matches.length).toBe(1);
        expect(nameOnlyPayload.Matches[0].Anchor.MatchConfidence).toBe('name-only');
    });

    it('Cycle 3 F-4: CompanyWebsiteOrgProvider runs exact WebsiteDomain primary lookup and rejects substring collisions like dropbox.com/sandbox.com/inbox.com on box.com', async () => {
        const filtersObserved: string[] = [];
        const engine = BrowserContextEngine.Instance;

        // 1. Exact WebsiteDomain primary lookup matches box.com directly without running fallback
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    for (const p of params) {
                        filtersObserved.push(String(p.ExtraFilter ?? ''));
                    }
                    return params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Organizations') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'org-box-exact',
                                        Name: 'Box Inc',
                                        WebsiteDomain: 'box.com',
                                        Website: 'https://box.com',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                },
            },
        });
        const exactPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://box.com/home',
                Hostname: 'box.com',
                Title: 'Box',
                OpenGraph: { 'og:site_name': 'Box' },
            })
        );
        expect(filtersObserved[0]).toBe("WebsiteDomain = 'box.com'");
        expect(exactPayload.Matches.map((m) => m.Anchor.RecordID)).toEqual(['org-box-exact']);

        // 2. When WebsiteDomain returns 0 rows, fallback anchors host boundaries AND post-filters registrable domain
        filtersObserved.length = 0;
        let callIdx = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    callIdx += 1;
                    for (const p of params) {
                        filtersObserved.push(String(p.ExtraFilter ?? ''));
                    }
                    if (callIdx === 1) {
                        // Primary exact WebsiteDomain query returns 0 rows
                        return params.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }));
                    }
                    if (callIdx === 2) {
                        // Fallback query: even if DB returned substring-colliding domains alongside box.com,
                        // post-filtering by registrable domain MUST reject dropbox.com, sandbox.com, inbox.com, box.company.org
                        return params.map(() => ({
                            Success: true,
                            TotalRowCount: 5,
                            Results: [
                                { ID: 'org-dropbox', Name: 'Dropbox', Website: 'https://www.dropbox.com' },
                                { ID: 'org-sandbox', Name: 'Sandbox', Website: 'https://www.sandbox.com' },
                                { ID: 'org-inbox', Name: 'Inbox', Website: 'https://inbox.com' },
                                { ID: 'org-boxcompany', Name: 'Box Company', Website: 'https://box.company.org' },
                                { ID: 'org-box-fallback', Name: 'Box Inc', Website: 'https://www.box.com/about' },
                            ],
                        }));
                    }
                    return params.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }));
                },
            },
        });
        const fallbackPayload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://box.com/',
                Hostname: 'box.com',
                Title: 'Box',
                OpenGraph: { 'og:site_name': 'Box' },
            })
        );
        expect(filtersObserved[0]).toBe("WebsiteDomain = 'box.com'");
        expect(filtersObserved[1]).toContain("Website LIKE '%://box.com%'");
        expect(filtersObserved[1]).not.toContain("Website LIKE '%box.com%'");
        expect(fallbackPayload.Matches.map((m) => m.Anchor.RecordID)).toEqual(['org-box-fallback']);
    });

    it('Cycle 3 F-5: records LookupError and suppresses UnmatchedCandidate when People succeeds with 0 rows and Contact Methods fails', async () => {
        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: false,
                                TotalRowCount: 0,
                                Results: [],
                                ErrorMessage: 'Read permission denied on MJ_BizApps_Common: Contact Methods',
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });

        const payload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/restricted-person',
                Title: 'Jordan Lee | LinkedIn',
            })
        );
        expect(payload.Matches).toEqual([]);
        expect(payload.UnmatchedCandidates).toEqual([]);
        expect(payload.LookupErrors?.length).toBe(1);
        expect(payload.LookupErrors?.[0].EntityName).toBe('MJ_BizApps_Common: Contact Methods');
        expect(payload.LookupErrors?.[0].ErrorMessage).toContain('Read permission denied');
    });

    it('Cycle 3 F-6: preserves exact registered DriverClassName independent of bundler class renaming', () => {
        const expectedDriversByKey: Record<string, string> = {
            'linkedin-person': 'LinkedInPersonContextProvider',
            'company-website-org': 'CompanyWebsiteOrgProvider',
            'coach-mark-playbooks': 'CoachMarkPlaybookProvider',
            'inbox-capture': 'InboxCaptureProvider',
            'bizapps-sales': 'SalesDealsFacetProvider',
            'bizapps-events': 'EventsRegistrationsFacetProvider',
        };

        const discovered = ExtensionContextProviderRegistry.Instance.DiscoverRegisteredProviders();
        for (const [key, expectedDriver] of Object.entries(expectedDriversByKey)) {
            const found = discovered.find((p) => p.ProviderKey === key);
            expect(found, `Missing provider "${key}"`).toBeDefined();
            expect(found!.GetDescriptor().DriverClassName).toBe(expectedDriver);
        }

        // Simulate a bundler-renamed subclass whose constructor.name is mangled to 'MangledProvider2'
        class MangledProvider2 extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'mangled-test-provider';
            public readonly OpenAppSlug = 'test-app';
            public readonly FriendlyName = 'Mangled Test';
            public readonly FriendlyDescription = 'Tests registration key override';
            public readonly DisplayName = 'Mangled Test';
            public readonly Priority = 99;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
        }
        const mangled = new MangledProvider2();
        mangled.SetRegisteredDriverClassName('CanonicalRegisteredDriver');
        expect(mangled.GetDescriptor().DriverClassName).toBe('CanonicalRegisteredDriver');
    });

    it('Cycle 5 F-1: excludes all linkedin.com paths and multi-tenant hosts from CompanyWebsiteOrgProvider and surfaces duplicate-domain organizations as AmbiguousCandidates in primary and fallback passes', async () => {
        const orgProvider = new CompanyWebsiteOrgProvider();
        expect(orgProvider.GetContextRules()[0].RequireUniquePrimaryMatch).toBe(true);

        // Multi-tenant hosts MUST be excluded
        expect(orgProvider.MatchesUrl('https://www.linkedin.com/company/acme')).toBe(false);
        expect(orgProvider.MatchesUrl('https://www.linkedin.com/feed/')).toBe(false);
        expect(orgProvider.MatchesUrl('https://linkedin.com/jobs/view/123')).toBe(false);
        expect(orgProvider.MatchesUrl('https://github.com/MemberJunction/MJ')).toBe(false);
        expect(orgProvider.MatchesUrl('https://x.com/memberjunction')).toBe(false);
        expect(orgProvider.MatchesUrl('https://preview.vercel.app/home')).toBe(false);
        expect(orgProvider.MatchesUrl('https://fromageriesaintclair.fr/about')).toBe(true);

        const queriedEntities: string[] = [];
        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    for (const p of params) {
                        queriedEntities.push(p.EntityName ?? '');
                    }
                    return params.map(() => ({
                        Success: true,
                        TotalRowCount: 1,
                        Results: [
                            {
                                ID: 'org-linkedin-corp',
                                Name: 'LinkedIn Corporation',
                                WebsiteDomain: 'linkedin.com',
                                Website: 'https://www.linkedin.com',
                            },
                        ],
                    }));
                },
            },
        });

        // 1. linkedin.com/company/* and linkedin.com/feed MUST NOT bind an unrelated org
        const liCompany = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/company/acme-corp/',
                Hostname: 'www.linkedin.com',
                Title: 'Acme Corp | LinkedIn',
            })
        );
        expect(liCompany.Matches).toEqual([]);
        expect(queriedEntities).toEqual([]);

        const liFeed = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/feed/',
                Hostname: 'www.linkedin.com',
                Title: 'Feed | LinkedIn',
            })
        );
        expect(liFeed.Matches).toEqual([]);
        expect(queriedEntities).toEqual([]);

        // 2. Two organizations sharing one domain in the PRIMARY WebsiteDomain pass -> AmbiguousCandidates
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map(() => ({
                        Success: true,
                        TotalRowCount: 2,
                        Results: [
                            { ID: 'org-dup-1', Name: 'Acme US', WebsiteDomain: 'acme.example.com' },
                            { ID: 'org-dup-2', Name: 'Acme EMEA', WebsiteDomain: 'acme.example.com' },
                        ],
                    })),
            },
        });
        const dupPrimary = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://acme.example.com/about',
                Hostname: 'acme.example.com',
                Title: 'Acme',
            })
        );
        expect(dupPrimary.Matches).toEqual([]);
        expect(dupPrimary.UnmatchedCandidates).toEqual([]);
        expect(dupPrimary.AmbiguousCandidates?.length).toBe(1);
        expect(dupPrimary.AmbiguousCandidates?.[0].CandidateCount).toBe(2);
        expect(dupPrimary.AmbiguousCandidates?.[0].CandidateDisplayNames).toEqual([
            'Acme US',
            'Acme EMEA',
        ]);

        // 3. Two organizations sharing one domain in the FALLBACK Website pass -> AmbiguousCandidates
        let pass = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    pass += 1;
                    if (pass === 1) {
                        return params.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }));
                    }
                    return params.map(() => ({
                        Success: true,
                        TotalRowCount: 2,
                        Results: [
                            { ID: 'org-fb-1', Name: 'Acme West', Website: 'https://acme.example.com' },
                            { ID: 'org-fb-2', Name: 'Acme East', Website: 'https://www.acme.example.com/team' },
                        ],
                    }));
                },
            },
        });
        const dupFallback = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.acme.example.com/',
                Hostname: 'www.acme.example.com',
                Title: 'Acme',
            })
        );
        expect(dupFallback.Matches).toEqual([]);
        expect(dupFallback.UnmatchedCandidates).toEqual([]);
        expect(dupFallback.AmbiguousCandidates?.length).toBe(1);
        expect(dupFallback.AmbiguousCandidates?.[0].CandidateCount).toBe(2);
    });

    it('Cycle 5 F-2: separates exact ProviderKey filtering from brand-allowlist slug and alias expansion', () => {
        class SharedSlugProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'custom-sales-helper';
            public readonly OpenAppSlug = 'bizapps-sales';
            public readonly FriendlyName = 'Custom Sales Helper';
            public readonly FriendlyDescription = 'Shares built-in bizapps-sales slug';
            public readonly DisplayName = 'Custom Sales Helper';
            public readonly Priority = 41;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
        }

        class AliasKeyProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'crm';
            public readonly OpenAppSlug = 'custom-crm';
            public readonly FriendlyName = 'Custom CRM';
            public readonly FriendlyDescription = 'ProviderKey equals built-in alias crm';
            public readonly DisplayName = 'Custom CRM';
            public readonly Priority = 42;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [];
            }
        }

        const registry = ExtensionContextProviderRegistry.Instance;
        registry.RegisterProvider(new SharedSlugProvider());
        registry.RegisterProvider(new AliasKeyProvider());

        // ExactProviderKeys: true MUST NOT expand slug 'bizapps-sales' to 'custom-sales-helper'
        const exactBuiltInSales = registry.BuildMergedBraidingConfig(['bizapps-sales'], {
            ExactProviderKeys: true,
        });
        expect(exactBuiltInSales.Providers.map((p) => p.ProviderKey)).toEqual(['bizapps-sales']);

        // ExactProviderKeys: true MUST NOT expand alias key 'crm' to 'bizapps-sales'
        const exactAliasKey = registry.BuildMergedBraidingConfig(['crm'], {
            ExactProviderKeys: true,
        });
        expect(exactAliasKey.Providers.map((p) => p.ProviderKey)).toEqual(['crm']);

        // Brand-allowlist default mode (ExactProviderKeys omitted) keeps alias & slug expansion
        const allowlistExpanded = registry.BuildMergedBraidingConfig(['crm']);
        expect(allowlistExpanded.Providers.map((p) => p.ProviderKey)).toContain('crm');
        expect(allowlistExpanded.Providers.map((p) => p.ProviderKey)).toContain('bizapps-sales');
        expect(allowlistExpanded.Providers.map((p) => p.ProviderKey)).toContain('custom-sales-helper');

        // BrowserContextEngine.ConfigureFromProviders honors ExactProviderKeys: true
        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['crm'],
            ExactProviderKeys: true,
        });
        expect(engine.GetActiveContextProviders().map((p) => p.ProviderKey)).toEqual(['crm']);
    });

    it('Cycle 5 F-3: hydrates target entity row for RelatedLookup-only matches before computing RecordFields and FieldDiffs, and never leaks junction fields', async () => {
        const engine = BrowserContextEngine.Instance;
        let callCount = 0;

        // 1. Page name ("H. Dubois") differs from CRM People.DisplayName ("Henri J. Dubois"), so
        // Stage 1 People returns 0 rows while Contact Methods resolves PersonID = 'person-diff-1'.
        // Stage 2 batched load fetches People by ID and computes accurate diffs against real People fields.
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    callCount += 1;
                    if (callCount === 1) {
                        return params.map((p) => {
                            if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'cm-diff-1',
                                            PersonID: 'person-diff-1',
                                            Person: 'Henri J. Dubois',
                                            ContactType: 'LinkedIn',
                                            Value: 'https://www.linkedin.com/in/henri-dubois',
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        });
                    }
                    // Batched target-row hydration query by resolved ID
                    return params.map((p) => {
                        if (
                            p.EntityName === 'MJ_BizApps_Common: People' &&
                            String(p.ExtraFilter ?? '').includes('person-diff-1')
                        ) {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'person-diff-1',
                                        DisplayName: 'Henri J. Dubois',
                                        FirstName: 'Henri',
                                        LastName: 'Dubois',
                                        Title: 'Master Affineur',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                },
            },
        });

        const hydrated = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/henri-dubois/',
                Title: 'H. Dubois - Master Affineur - Fromagerie Saint-Clair | LinkedIn',
                OpenGraph: {
                    'og:title': 'H. Dubois - Master Affineur - Fromagerie Saint-Clair | LinkedIn',
                },
            })
        );
        expect(hydrated.Matches.length).toBe(1);
        const match = hydrated.Matches[0];
        expect(match.Anchor.RecordID).toBe('person-diff-1');
        expect(match.Anchor.RecordDisplayName).toBe('Henri J. Dubois');
        // RecordFields MUST reflect the People row, NEVER Contact Methods junction columns
        expect(match.Anchor.RecordFields['Title']).toBe('Master Affineur');
        expect(match.Anchor.RecordFields['FirstName']).toBe('Henri');
        expect(match.Anchor.RecordFields['ContactType']).toBeUndefined();
        expect(match.Anchor.RecordFields['PersonID']).toBeUndefined();
        // Existing CRM Title ("Master Affineur") & LastName ("Dubois") MUST be 'unchanged', NOT 'add'!
        const titleDiff = match.FieldDiffs.find((d) => d.FieldName === 'Title');
        const lastNameDiff = match.FieldDiffs.find((d) => d.FieldName === 'LastName');
        const displayNameDiff = match.FieldDiffs.find((d) => d.FieldName === 'DisplayName');
        expect(titleDiff?.Status).toBe('unchanged');
        expect(lastNameDiff?.Status).toBe('unchanged');
        expect(displayNameDiff?.Status).toBe('update');
        expect(displayNameDiff?.CurrentEntityValue).toBe('Henri J. Dubois');

        // 2. When target row cannot be loaded, RecordFields stays empty (no junction fields) and FieldDiffs is []
        callCount = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    callCount += 1;
                    if (callCount === 1) {
                        return params.map((p) => {
                            if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'cm-unloaded',
                                            PersonID: 'person-unloaded-1',
                                            Person: 'Henri J. Dubois',
                                            ContactType: 'LinkedIn',
                                            Value: 'https://www.linkedin.com/in/henri-dubois',
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        });
                    }
                    return params.map(() => ({
                        Success: false,
                        TotalRowCount: 0,
                        Results: [],
                        ErrorMessage: 'Row not readable',
                    }));
                },
            },
        });
        const unloaded = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/henri-dubois/',
                Title: 'H. Dubois - Master Affineur | LinkedIn',
                OpenGraph: { 'og:title': 'H. Dubois - Master Affineur | LinkedIn' },
            })
        );
        expect(unloaded.Matches.length).toBe(1);
        expect(unloaded.Matches[0].Anchor.RecordFields).toEqual({});
        expect(unloaded.Matches[0].FieldDiffs).toEqual([]);
    });

    it('Cycle 5 F-4: CompanyWebsiteOrgProvider returns no record actions when unmatched, omits duplicate primary CTA when matched, and uses only defined Explorer routes', async () => {
        const orgProvider = new CompanyWebsiteOrgProvider();
        const linkedInProvider = new LinkedInPersonContextProvider();
        const orgSnap = createPageSnapshot({
            Url: 'https://fromageriesaintclair.fr/',
            Hostname: 'fromageriesaintclair.fr',
            Title: 'Fromagerie Saint-Clair',
        });

        // Unmatched -> no record actions
        expect(orgProvider.GetQuickActions({ Snapshot: orgSnap, Match: null })).toEqual([]);
        expect(linkedInProvider.GetQuickActions({ Snapshot: createPageSnapshot({}), Match: null })).toEqual([]);

        // Matched -> no 'update-details' and zero Primary CTAs (only Secondary actions)
        const matchedOrg = {
            Anchor: {
                RuleName: 'Company Website -> MJ_BizApps_Common: Organizations',
                EntityName: 'MJ_BizApps_Common: Organizations',
                RecordID: 'org-42',
                RecordDisplayName: 'Fromagerie Saint-Clair',
                RecordFields: {},
                ExtractedPageSignals: {},
                MatchConfidence: 'identity' as const,
            },
            Facets: [],
            FieldDiffs: [],
        };
        const orgActions = orgProvider.GetQuickActions({ Snapshot: orgSnap, Match: matchedOrg });
        expect(orgActions.some((a) => a.ActionKey === 'update-details')).toBe(false);
        expect(orgActions.filter((a) => a.Tone === 'Primary')).toEqual([]);

        const openedPaths: string[] = [];
        for (const action of orgActions) {
            await action.Execute({
                Snapshot: orgSnap,
                Match: matchedOrg,
                OpenPortalUrl: (p) => {
                    openedPaths.push(p);
                },
                OpenInboxCapture: () => {},
                LaunchPlaybook: () => {},
            });
        }
        const matchedPerson = {
            ...matchedOrg,
            Anchor: {
                ...matchedOrg.Anchor,
                EntityName: 'MJ_BizApps_Common: People',
                RecordID: 'person-42',
            },
        };
        for (const action of linkedInProvider.GetQuickActions({ Snapshot: createPageSnapshot({}), Match: matchedPerson })) {
            await action.Execute({
                Snapshot: createPageSnapshot({}),
                Match: matchedPerson,
                OpenPortalUrl: (p) => {
                    openedPaths.push(p);
                },
                OpenInboxCapture: () => {},
                LaunchPlaybook: () => {},
            });
        }
        expect(openedPaths.length).toBeGreaterThanOrEqual(2);
        for (const p of openedPaths) {
            expect(p.startsWith('/resource/record/') || p.startsWith('/resource/view/dynamic/')).toBe(true);
            expect(p.startsWith('/resource/entity/')).toBe(false);
            expect(p.startsWith('/entity/')).toBe(false);
        }
    });

    it('Cycle 5 F-6: carries ErrorMessage on failed Stage 2 BraidedEntityFacetResult distinct from confirmed empty facets', async () => {
        const engine = BrowserContextEngine.Instance;
        let call = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-sales', 'bizapps-events'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    call += 1;
                    if (call === 1) {
                        return params.map((p) => {
                            if (p.EntityName === 'MJ_BizApps_Common: People') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [{ ID: 'person-facet-err-1', DisplayName: 'Henri Dubois' }],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        });
                    }
                    return params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Sales: Deals') {
                            return {
                                Success: false,
                                TotalRowCount: 0,
                                Results: [],
                                ErrorMessage: 'Read permission denied on MJ_BizApps_Sales: Deals',
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                },
            },
        });

        const payload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        expect(payload.Matches.length).toBe(1);
        const dealsFacet = payload.Matches[0].Facets.find((f) => f.HeaderTitle === 'Deals');
        const eventsFacet = payload.Matches[0].Facets.find((f) => f.HeaderTitle === 'Upcoming Events');
        expect(dealsFacet?.ErrorMessage).toBe('Read permission denied on MJ_BizApps_Sales: Deals');
        expect(dealsFacet?.Items).toEqual([]);
        expect(dealsFacet?.TotalCount).toBe(0);
        expect(eventsFacet?.ErrorMessage).toBeUndefined();
        expect(eventsFacet?.Items).toEqual([]);
    });

    it('Cycle 6 F-6: keeps build-stamped white-label profile when server returns its unscoped default theme for an unknown brand slug', async () => {
        const hydrator = new RuntimeBrandKitHydrator();
        const acmeProfile: ExtensionBrandProfile = {
            BrandSlug: 'acme-assist',
            BrandName: 'Acme Assist',
            ShortName: 'AC',
            Version: '6.3.0',
            Description: 'Acme White-Label Companion',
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

        // Server does not recognize appSlug=acme-assist and falls back to the same default theme as unscoped /auth/login-screen
        const defaultThemePayload = {
            DisplayName: 'MemberJunction',
            Seeds: { primary: '#264FAF', accent: '#0076B6', radius: 8 },
            Logos: {
                lightMarkURL: 'https://cdn.mj.example.com/default-light.png',
                darkMarkURL: 'https://cdn.mj.example.com/default-dark.png',
            },
        };
        const unknownSlugFetch = vi.fn(async () =>
            new Response(JSON.stringify(defaultThemePayload), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            })
        ) as unknown as typeof fetch;

        const unknownRes = await hydrator.FetchAndHydrateFromLoginScreen(
            acmeProfile,
            'https://shared.mj.example.com/graphql',
            { FetchImpl: unknownSlugFetch }
        );
        expect(unknownRes.Source).toBe('fallback');
        expect(unknownRes.Theme.BrandName).toBe('Acme Assist');
        expect(unknownRes.Logos).toBeUndefined();
        expect(unknownSlugFetch).toHaveBeenCalledTimes(2);

        // When the server DOES have a brand-specific theme distinct from the unscoped default, apply it
        const brandSpecificFetch = vi.fn(async (input: string | URL | Request) => {
            const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (urlStr.includes('appSlug=acme-assist')) {
                return new Response(
                    JSON.stringify({
                        DisplayName: 'Acme Enterprise Theme',
                        Seeds: { primary: '#065F46', accent: '#10B981', radius: 10 },
                        Logos: { lightMarkURL: 'https://cdn.acme.example.com/mark.png' },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            return new Response(JSON.stringify(defaultThemePayload), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }) as unknown as typeof fetch;

        const specificRes = await hydrator.FetchAndHydrateFromLoginScreen(
            acmeProfile,
            'https://shared.mj.example.com/graphql',
            { FetchImpl: brandSpecificFetch }
        );
        expect(specificRes.Source).toBe('remote');
        expect(specificRes.DisplayName).toBe('Acme Enterprise Theme');
        expect(specificRes.Logos?.LightMarkURL).toBe('https://cdn.acme.example.com/mark.png');
    });

    it('Cycle 6 F-7: BaseBrowserPageExtractor resolves UrlParam query values and DomCssSelector attributes without leaking full URL or element text', async () => {
        const engine = BrowserContextEngine.Instance;
        const capturedFilters: string[] = [];
        engine.Configure({
            ContextRules: [
                {
                    Name: 'CRM Contact by Query Param and Attr',
                    UrlPattern: '*://crm.example.com/contacts*',
                    Signals: [
                        { Key: 'contactId', Source: 'UrlParam', SelectorOrPattern: 'id' },
                        { Key: 'accountAttr', Source: 'DomCssSelector', SelectorOrPattern: 'a.account-link', Attribute: 'data-account-id' },
                        { Key: 'authorMeta', Source: 'OpenGraph', SelectorOrPattern: 'author' },
                    ],
                    TargetEntityName: 'Contacts',
                    LookupFilterTemplate:
                        "ExternalID = '{{contactId}}' AND AccountKey = '{{accountAttr}}' AND Owner = '{{authorMeta}}'",
                },
            ],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    for (const p of params) {
                        if (typeof p.ExtraFilter === 'string') {
                            capturedFilters.push(p.ExtraFilter);
                        }
                    }
                    return params.map(() => ({
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'contact-42', Name: 'Jane Contact' }],
                    }));
                },
            },
        });

        const snap = createPageSnapshot({
            Url: 'https://crm.example.com/contacts?id=C-42&tab=details',
            Hostname: 'crm.example.com',
            OpenGraph: {},
            MetaTags: { author: 'Alex Rep' },
            CapturedSignals: {
                'a.account-link': 'Visible Link Text Should Not Be Used',
                'a.account-link@data-account-id': 'ACCT-900',
            },
        });

        const payload = await engine.ResolveBraidedContext(snap);
        expect(payload.Matches.length).toBe(1);
        expect(capturedFilters).toEqual([
            "ExternalID = 'C-42' AND AccountKey = 'ACCT-900' AND Owner = 'Alex Rep'",
        ]);
    });

    it('Cycle 6 F-8: BrowserContextEngine.ResolveBraidedContext skips facets filtered out by ShouldQueryFacet while preserving real errors on included facets', async () => {
        const engine = BrowserContextEngine.Instance;
        const stage2Entities: string[] = [];
        let call = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-sales', 'bizapps-events'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    call += 1;
                    if (call === 1) {
                        return params.map((p) =>
                            p.EntityName === 'MJ_BizApps_Common: People'
                                ? {
                                      Success: true,
                                      TotalRowCount: 1,
                                      Results: [{ ID: 'person-f8-1', DisplayName: 'Henri Dubois' }],
                                  }
                                : { Success: true, TotalRowCount: 0, Results: [] }
                        );
                    }
                    for (const p of params) {
                        if (p.EntityName) {
                            stage2Entities.push(p.EntityName);
                        }
                    }
                    return params.map((p) =>
                        p.EntityName === 'MJ_BizApps_Sales: Deals'
                            ? {
                                  Success: false,
                                  TotalRowCount: 0,
                                  Results: [],
                                  ErrorMessage: 'Query timeout on MJ_BizApps_Sales: Deals',
                              }
                            : { Success: true, TotalRowCount: 0, Results: [] }
                    );
                },
            },
        });

        const payload = await engine.ResolveBraidedContext(createPageSnapshot({}), {
            ShouldQueryFacet: (facet) => facet.FacetEntityName === 'MJ_BizApps_Sales: Deals',
        });
        expect(stage2Entities).toEqual(['MJ_BizApps_Sales: Deals']);
        expect(payload.Matches[0].Facets.length).toBe(1);
        expect(payload.Matches[0].Facets[0].HeaderTitle).toBe('Deals');
        expect(payload.Matches[0].Facets[0].ErrorMessage).toBe('Query timeout on MJ_BizApps_Sales: Deals');
    });

    it('Cycle 7 F-1: reference facet providers target real prefixed BizApps entities and columns (MJ_BizApps_Sales: Deals, MJ_BizApps_Orders: Event Order Lines, MJ_BizApps_Orders: Subscriptions)', async () => {
        const salesProvider = new SalesDealsFacetProvider();
        const salesFacets = salesProvider.GetEntityFacets();
        expect(salesFacets.length).toBe(2);
        const personDealFacet = salesFacets.find((f) => f.AnchorEntityName === 'MJ_BizApps_Common: People');
        const orgDealFacet = salesFacets.find((f) => f.AnchorEntityName === 'MJ_BizApps_Common: Organizations');
        expect(personDealFacet?.FacetEntityName).toBe('MJ_BizApps_Sales: Deals');
        expect(personDealFacet?.ForeignKeyField).toBe('PrimaryContactID');
        expect(personDealFacet?.ExtraFilter).toBe('ClosedAt IS NULL');
        expect(personDealFacet?.OrderBy).toBe('ExpectedCloseDate ASC');
        expect(personDealFacet?.CardTemplate.SubtitleField).toBe('PipelineStage');
        expect(personDealFacet?.CardTemplate.SummaryFields).toEqual(['ExpectedCloseDate', 'DealStatusType']);

        expect(orgDealFacet?.FacetEntityName).toBe('MJ_BizApps_Sales: Deals');
        expect(orgDealFacet?.ForeignKeyField).toBe('AccountID');
        expect(orgDealFacet?.ExtraFilter).toBe('ClosedAt IS NULL');
        expect(orgDealFacet?.OrderBy).toBe('ExpectedCloseDate ASC');

        const eventsProvider = new EventsRegistrationsFacetProvider();
        const eventFacets = eventsProvider.GetEntityFacets();
        expect(eventFacets.length).toBe(1);
        expect(eventFacets[0].FacetEntityName).toBe('MJ_BizApps_Orders: Event Order Lines');
        expect(eventFacets[0].ForeignKeyField).toBe('PersonID');
        expect(eventFacets[0].TitleLookup).toEqual({
            EntityName: 'MJ_BizApps_Orders: Event Products',
            RowForeignKeyField: 'ProductID',
            LookupKeyField: 'ID',
            LookupTitleField: 'Name',
        });
        expect(eventFacets[0].CardTemplate.TitleField).toBeUndefined();
        expect(eventFacets[0].CardTemplate.FallbackTitle).toBe('Event registration');
        expect(eventFacets[0].CardTemplate.SubtitleField).toBe('TicketTier');
        expect(eventFacets[0].CardTemplate.BadgeField).toBe('AttendanceStatus');

        const orgProvider = new CompanyWebsiteOrgProvider();
        const subsFacet = orgProvider
            .GetEntityFacets()
            .find((f) => f.CardTemplate.HeaderTitle === 'Subscriptions & Renewal Health');
        expect(subsFacet?.FacetEntityName).toBe('MJ_BizApps_Orders: Subscriptions');
        expect(subsFacet?.ForeignKeyField).toBe('HolderOrganizationID');
        expect(subsFacet?.CardTemplate.TitleField).toBe('Product');
        expect(subsFacet?.CardTemplate.SubtitleField).toBe('EndDate');
        expect(subsFacet?.CardTemplate.BadgeField).toBe('Status');
    });

    it('Cycle 2 F-3: EventsRegistrationsFacetProvider filters out past registrations via SQL Server/PostgreSQL ExtraFilter and RowFilter', async () => {
        const eventsProvider = new EventsRegistrationsFacetProvider();
        const facetSpec = eventsProvider.GetEntityFacets()[0];
        expect(facetSpec.ExtraFilter).toContain('ServicePeriodEnd >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE)');
        expect(facetSpec.ExtraFilter).toContain('ServicePeriodStart >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE)');
        expect(facetSpec.ExtraFilter).not.toMatch(/\b(GETDATE|GETUTCDATE|NOW)\s*\(/i);
        expect(facetSpec.OrderBy).toBe('ServicePeriodStart ASC');

        // Direct boundary helper checks
        const fixedNowMs = Date.parse('2026-12-25T12:00:00Z');
        expect(
            IsUpcomingEventOrderLineRow(
                { ServicePeriodStart: '2024-03-10', ServicePeriodEnd: '2024-03-12' },
                fixedNowMs
            )
        ).toBe(false);
        expect(
            IsUpcomingEventOrderLineRow(
                { ServicePeriodStart: '2024-03-10', ServicePeriodEnd: null },
                fixedNowMs
            )
        ).toBe(false);
        expect(
            IsUpcomingEventOrderLineRow(
                { ServicePeriodStart: '2027-05-10', ServicePeriodEnd: '2027-05-12' },
                fixedNowMs
            )
        ).toBe(true);
        expect(
            IsUpcomingEventOrderLineRow(
                { ServicePeriodStart: '2027-05-10', ServicePeriodEnd: null },
                fixedNowMs
            )
        ).toBe(true);
        expect(IsUpcomingEventOrderLineRow({}, fixedNowMs)).toBe(false);

        // Engine Stage 2: past-only registration MUST NOT appear or count as Upcoming Events (1)
        const stage2EventFilters: string[] = [];
        let stage = 0;
        const pastOnlyRunner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                stage += 1;
                if (stage === 1) {
                    return params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [{ ID: 'person-past-event-1', DisplayName: 'Henri Dubois' }],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                }
                return params.map((p) => {
                    if (p.EntityName === 'MJ_BizApps_Orders: Event Order Lines') {
                        stage2EventFilters.push(String(p.ExtraFilter ?? ''));
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'event-past-2024',
                                    Description: 'ICF Summit 2024 — Paris',
                                    TicketTier: 'Attendee',
                                    AttendanceStatus: 'Attended',
                                    ServicePeriodStart: '2024-04-01',
                                    ServicePeriodEnd: '2024-04-03',
                                    BadgeName: 'Henri Dubois',
                                },
                            ],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                });
            },
        };

        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-events'],
            ViewRunner: pastOnlyRunner,
        });
        const pastPayload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        expect(stage2EventFilters.length).toBe(1);
        expect(stage2EventFilters[0]).toContain('ServicePeriodEnd >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE)');
        const pastEventsFacet = pastPayload.Matches[0].Facets.find(
            (f) => f.HeaderTitle === 'Upcoming Events'
        );
        expect(pastEventsFacet).toBeDefined();
        expect(pastEventsFacet?.Items).toEqual([]);
        expect(pastEventsFacet?.TotalCount).toBe(0);

        // Mixed past + future rows: only the future row survives
        stage = 0;
        const mixedRunner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                stage += 1;
                if (stage === 1) {
                    return params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [{ ID: 'person-mixed-event-1', DisplayName: 'Henri Dubois' }],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                }
                return params.map((p) => {
                    if (p.EntityName === 'MJ_BizApps_Orders: Event Order Lines') {
                        return {
                            Success: true,
                            TotalRowCount: 2,
                            Results: [
                                {
                                    ID: 'event-past-2024',
                                    Description: 'ICF Summit 2024 — Paris',
                                    TicketTier: 'Attendee',
                                    AttendanceStatus: 'Attended',
                                    ServicePeriodStart: '2024-04-01',
                                    ServicePeriodEnd: '2024-04-03',
                                },
                                {
                                    ID: 'event-future-2028',
                                    Description: 'ICF Summit 2028 — Geneva',
                                    TicketTier: 'VIP Speaker',
                                    AttendanceStatus: 'Registered',
                                    ServicePeriodStart: '2028-06-15',
                                    ServicePeriodEnd: '2028-06-17',
                                },
                            ],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                });
            },
        };

        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-events'],
            ViewRunner: mixedRunner,
        });
        const mixedPayload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        const mixedEventsFacet = mixedPayload.Matches[0].Facets.find(
            (f) => f.HeaderTitle === 'Upcoming Events'
        );
        expect(mixedEventsFacet?.Items.map((i) => i.RecordID)).toEqual(['event-future-2028']);
        expect(mixedEventsFacet?.TotalCount).toBe(1);
    });

    it('Cycle 2 F-4: GetQuickActionsForContext dedupes on (ProviderKey, ActionKey) and attaches owning ProviderKey without dropping colliding keys across providers', () => {
        class AlphaCollisionProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'provider-alpha';
            public readonly OpenAppSlug = 'alpha-app';
            public readonly FriendlyName = 'Alpha App';
            public readonly FriendlyDescription = 'Alpha provider';
            public readonly DisplayName = 'Alpha';
            public readonly Priority = 15;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'Alpha Rule',
                        UrlPattern: '*://*.example.com/*',
                        Signals: [{ Source: 'HostnameRoot' }],
                        TargetEntityName: 'MJ_BizApps_Common: Organizations',
                        LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
                    },
                ];
            }
            public override GetQuickActions(): ExtensionQuickAction[] {
                return [
                    {
                        ActionKey: 'open',
                        Label: 'Open in Alpha',
                        Icon: 'fa-solid fa-up-right-from-square',
                        Tone: 'Secondary',
                        Execute: () => {},
                    },
                    {
                        // Duplicate within the same provider MUST still be deduped
                        ActionKey: 'open',
                        Label: 'Duplicate Alpha Open',
                        Icon: 'fa-solid fa-up-right-from-square',
                        Tone: 'Secondary',
                        Execute: () => {},
                    },
                ];
            }
        }

        class BetaCollisionProvider extends BaseExtensionContextProvider {
            public readonly ProviderKey = 'provider-beta';
            public readonly OpenAppSlug = 'beta-app';
            public readonly FriendlyName = 'Beta App';
            public readonly FriendlyDescription = 'Beta provider';
            public readonly DisplayName = 'Beta';
            public readonly Priority = 20;
            public override GetContextRules(): BrowserContextRuleSpec[] {
                return [
                    {
                        Name: 'Beta Rule',
                        UrlPattern: '*://*.example.com/*',
                        Signals: [{ Source: 'HostnameRoot' }],
                        TargetEntityName: 'MJ_BizApps_Common: Organizations',
                        LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
                    },
                ];
            }
            public override GetQuickActions(): ExtensionQuickAction[] {
                return [
                    {
                        ActionKey: 'open',
                        Label: 'Open in Beta',
                        Icon: 'fa-solid fa-arrow-up-right-from-square',
                        Tone: 'Secondary',
                        Execute: () => {},
                    },
                ];
            }
        }

        const registry = ExtensionContextProviderRegistry.Instance;
        registry.RegisterProvider(new AlphaCollisionProvider());
        registry.RegisterProvider(new BetaCollisionProvider());

        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['provider-alpha', 'provider-beta'],
            ExactProviderKeys: true,
        });

        const snap = createPageSnapshot({
            Url: 'https://portal.example.com/accounts/1',
            Hostname: 'portal.example.com',
        });
        const actions = engine.GetQuickActionsForContext(snap, null);
        expect(actions.length).toBe(2);
        expect(actions.map((a) => ({ ProviderKey: a.ProviderKey, ActionKey: a.ActionKey, Label: a.Label }))).toEqual([
            { ProviderKey: 'provider-alpha', ActionKey: 'open', Label: 'Open in Alpha' },
            { ProviderKey: 'provider-beta', ActionKey: 'open', Label: 'Open in Beta' },
        ]);
        expect(BuildProviderQuickActionCompositeKey(actions[0].ProviderKey, actions[0].ActionKey)).toBe(
            'provider-alpha::open'
        );
        expect(BuildProviderQuickActionCompositeKey(actions[1].ProviderKey, actions[1].ActionKey)).toBe(
            'provider-beta::open'
        );
    });

    it('Cycle 3 F-1: retains same-day events across serialized T00:00:00.000Z, midnight-UTC Date, null end, and last day of multi-day events', async () => {
        const eventsProvider = new EventsRegistrationsFacetProvider();
        const facetSpec = eventsProvider.GetEntityFacets()[0];
        expect(facetSpec.ExtraFilter).toBe(
            '(ServicePeriodEnd >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE) OR (ServicePeriodEnd IS NULL AND ServicePeriodStart >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE)))'
        );

        const nowMidDayMs = Date.parse('2026-12-25T15:00:00.000Z');
        // 1. JSON-serialized DATE column (`T00:00:00.000Z`) happening today
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: '2026-12-25T00:00:00.000Z',
                    ServicePeriodEnd: '2026-12-25T00:00:00.000Z',
                },
                nowMidDayMs
            )
        ).toBe(true);
        // 2. Midnight-UTC Date object happening today
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: new Date('2026-12-25T00:00:00.000Z'),
                    ServicePeriodEnd: new Date('2026-12-25T00:00:00.000Z'),
                },
                nowMidDayMs
            )
        ).toBe(true);
        // 3. Single-day event happening today with null ServicePeriodEnd
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: '2026-12-25T00:00:00.000Z',
                    ServicePeriodEnd: null,
                },
                nowMidDayMs
            )
        ).toBe(true);
        // 4. Last day of a multi-day event ending today
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: '2026-12-23T00:00:00.000Z',
                    ServicePeriodEnd: '2026-12-25T00:00:00.000Z',
                },
                nowMidDayMs
            )
        ).toBe(true);
        // 5. Event that ended yesterday (midnight UTC) is still excluded
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: '2026-12-22T00:00:00.000Z',
                    ServicePeriodEnd: '2026-12-24T00:00:00.000Z',
                },
                nowMidDayMs
            )
        ).toBe(false);
        // 6. Explicit non-midnight timestamp that already passed earlier today is excluded
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: '2026-12-25T08:00:00.000Z',
                    ServicePeriodEnd: '2026-12-25T10:00:00.000Z',
                },
                nowMidDayMs
            )
        ).toBe(false);

        // End-to-end Stage 2 braiding retains today's serialized DATE event
        const todayIsoDate = new Date().toISOString().slice(0, 10);
        const todayMidnightIso = `${todayIsoDate}T00:00:00.000Z`;
        let stage = 0;
        const todayRunner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                stage += 1;
                if (stage === 1) {
                    return params.map((p) =>
                        p.EntityName === 'MJ_BizApps_Common: People'
                            ? {
                                  Success: true,
                                  TotalRowCount: 1,
                                  Results: [{ ID: 'person-today-event', DisplayName: 'Henri Dubois' }],
                              }
                            : { Success: true, TotalRowCount: 0, Results: [] }
                    );
                }
                return params.map((p) =>
                    p.EntityName === 'MJ_BizApps_Orders: Event Order Lines'
                        ? {
                              Success: true,
                              TotalRowCount: 1,
                              Results: [
                                  {
                                      ID: 'event-today-1',
                                      Description: 'Annual Artisan Cheese Forum — Day 3',
                                      TicketTier: 'Speaker',
                                      AttendanceStatus: 'Checked In',
                                      ServicePeriodStart: todayMidnightIso,
                                      ServicePeriodEnd: todayMidnightIso,
                                  },
                              ],
                          }
                        : { Success: true, TotalRowCount: 0, Results: [] }
                );
            },
        };
        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-events'],
            ViewRunner: todayRunner,
        });
        const payload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        const eventsFacet = payload.Matches[0].Facets.find((f) => f.HeaderTitle === 'Upcoming Events');
        expect(eventsFacet?.Items.map((i) => i.RecordID)).toEqual(['event-today-1']);
        expect(eventsFacet?.TotalCount).toBe(1);
    });

    it('Cycle 3 F-3: formats ISO date/timestamp and currency facet fields in UTC without leaking raw ISO strings or bare numbers', async () => {
        expect(FormatBrowserFacetFieldValue('2027-01-31T00:00:00.000Z', 'date')).toBe('Jan 31, 2027');
        expect(FormatBrowserFacetFieldValue('2027-01-31', 'date')).toBe('Jan 31, 2027');
        expect(FormatBrowserFacetFieldValue(new Date('2027-01-31T00:00:00.000Z'), 'date')).toBe(
            'Jan 31, 2027'
        );
        expect(FormatBrowserFacetFieldValue(45000, 'currency')).toBe('$45,000');
        expect(FormatBrowserFacetFieldValue('45000.5', 'currency')).toBe('$45,000.50');
        expect(FormatBrowserFacetFieldValue(45000, 'currency', 'Amount', { CurrencyCode: 'EUR' })).toBe(
            '€45,000'
        );
        expect(FormatBrowserFacetFieldValue('$28,000', 'currency')).toBe('$28,000');

        let stage = 0;
        const runner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                stage += 1;
                if (stage === 1) {
                    return params.map((p) =>
                        p.EntityName === 'MJ_BizApps_Common: Organizations'
                            ? {
                                  Success: true,
                                  TotalRowCount: 1,
                                  Results: [
                                      {
                                          ID: 'org-format-1',
                                          Name: 'Fromagerie Saint-Clair',
                                          WebsiteDomain: 'fromageriesaintclair.fr',
                                      },
                                  ],
                              }
                            : { Success: true, TotalRowCount: 0, Results: [] }
                    );
                }
                return params.map((p) => {
                    if (p.EntityName === 'MJ_BizApps_Orders: Subscriptions') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'sub-1',
                                    Product: 'Enterprise Guild Membership',
                                    EndDate: '2027-01-31T00:00:00.000Z',
                                    Status: 'Active',
                                    SubscriptionType: 'Annual',
                                    AutoRenew: true,
                                },
                            ],
                        };
                    }
                    if (p.EntityName === 'MJ_BizApps_Sales: Deals') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: 'deal-1',
                                    Name: 'Q1 Expansion',
                                    PipelineStage: 'Negotiation',
                                    Amount: 45000,
                                    ExpectedCloseDate: '2027-03-15T00:00:00.000Z',
                                    DealStatusType: 'Open',
                                },
                            ],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                });
            },
        };

        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org', 'bizapps-sales'],
            ViewRunner: runner,
        });
        const payload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://fromageriesaintclair.fr/about',
                Title: 'Fromagerie Saint-Clair',
                Hostname: 'fromageriesaintclair.fr',
            })
        );
        const subsFacet = payload.Matches[0].Facets.find(
            (f) => f.HeaderTitle === 'Subscriptions & Renewal Health'
        );
        const dealsFacet = payload.Matches[0].Facets.find((f) => f.HeaderTitle === 'Deals');

        expect(subsFacet?.Items[0]?.Subtitle).toBe('Jan 31, 2027');
        expect(subsFacet?.Items[0]?.Subtitle).not.toContain('T00:00:00');
        expect(dealsFacet?.Items[0]?.Badge).toBe('$45,000');
        expect(dealsFacet?.Items[0]?.SummaryValues['ExpectedCloseDate']).toBe('Mar 15, 2027');
    });

    it('Cycle 4 F-1: does not assume USD when a Deal row has a non-null CurrencyID without an ISO CurrencyCode, while keeping USD fallback for null CurrencyID', async () => {
        const eurCurrencyId = 'e2b6a1c0-1111-4222-8333-444444444444';

        // Direct formatter tests using the real MJ_BizApps_Sales: Deals row shape (CurrencyID only)
        expect(
            FormatBrowserFacetFieldValue(45000, 'currency', 'Amount', {
                Amount: 45000,
                CurrencyID: eurCurrencyId,
            })
        ).toBe('45,000');
        expect(
            FormatBrowserFacetFieldValue(45000.5, 'currency', 'Amount', {
                Amount: 45000.5,
                CurrencyID: eurCurrencyId,
            })
        ).toBe('45,000.50');
        expect(
            FormatBrowserFacetFieldValue(45000, 'currency', 'Amount', {
                Amount: 45000,
                CurrencyID: null,
            })
        ).toBe('$45,000');
        expect(
            FormatBrowserFacetFieldValue(45000, 'currency', 'Amount', {
                Amount: 45000,
                CurrencyID: eurCurrencyId,
                CurrencyCode: 'EUR',
            })
        ).toBe('€45,000');
        expect(
            FormatBrowserFacetFieldValue(45000, 'currency', 'Amount', {
                Amount: 45000,
                Currency: 'Euro',
            })
        ).toBe('45,000');

        // Engine Stage 2 braiding path with real Deals rows (CurrencyID only vs CurrencyID: null)
        let stage = 0;
        const runner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                stage += 1;
                if (stage === 1) {
                    return params.map((p) =>
                        p.EntityName === 'MJ_BizApps_Common: Organizations'
                            ? {
                                  Success: true,
                                  TotalRowCount: 1,
                                  Results: [
                                      {
                                          ID: 'org-currency-1',
                                          Name: 'Fromagerie Saint-Clair',
                                          WebsiteDomain: 'fromageriesaintclair.fr',
                                      },
                                  ],
                              }
                            : { Success: true, TotalRowCount: 0, Results: [] }
                    );
                }
                return params.map((p) => {
                    if (p.EntityName === 'MJ_BizApps_Sales: Deals') {
                        return {
                            Success: true,
                            TotalRowCount: 2,
                            Results: [
                                {
                                    ID: 'deal-eur-id-only',
                                    Name: 'Paris Distribution Expansion',
                                    PipelineStage: 'Proposal',
                                    Amount: 45000,
                                    CurrencyID: eurCurrencyId,
                                    ExpectedCloseDate: '2027-04-01T00:00:00.000Z',
                                },
                                {
                                    ID: 'deal-null-currency',
                                    Name: 'US Default Deal',
                                    PipelineStage: 'Negotiation',
                                    Amount: 12000,
                                    CurrencyID: null,
                                    ExpectedCloseDate: '2027-05-01T00:00:00.000Z',
                                },
                            ],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                });
            },
        };

        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org', 'bizapps-sales'],
            ViewRunner: runner,
        });
        const payload = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://fromageriesaintclair.fr/',
                Title: 'Fromagerie Saint-Clair',
                Hostname: 'fromageriesaintclair.fr',
            })
        );
        const dealsFacet = payload.Matches[0].Facets.find((f) => f.HeaderTitle === 'Deals');
        expect(dealsFacet?.Items.length).toBe(2);
        expect(dealsFacet?.Items[0]?.Badge).toBe('45,000');
        expect(dealsFacet?.Items[0]?.Badge).not.toContain('$');
        expect(dealsFacet?.Items[1]?.Badge).toBe('$12,000');
    });

    it('Cycle 4 F-3: keeps same-day events upcoming through local evening hours in western non-UTC time zones and widens SQL ExtraFilter by one day', () => {
        const eventsProvider = new EventsRegistrationsFacetProvider();
        const facetSpec = eventsProvider.GetEntityFacets()[0];
        expect(facetSpec.ExtraFilter).toContain(
            'CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE)'
        );

        // 18:30 Chicago time on Dec 25, 2026 = 00:30 UTC on Dec 26, 2026
        const chicagoEveningMs = Date.parse('2026-12-26T00:30:00.000Z');
        // 17:00 Los Angeles time on Dec 25, 2026 = 01:00 UTC on Dec 26, 2026
        const laEveningMs = Date.parse('2026-12-26T01:00:00.000Z');
        // 00:01 Los Angeles time on Dec 26, 2026 = 08:01 UTC on Dec 26, 2026
        const laNextMorningMs = Date.parse('2026-12-26T08:01:00.000Z');
        // 01:00 Tokyo time on Dec 26, 2026 = 16:00 UTC on Dec 25, 2026
        const tokyoNextDayMs = Date.parse('2026-12-25T16:00:00.000Z');

        const dec25DateOnly = {
            ServicePeriodStart: '2026-12-25',
            ServicePeriodEnd: '2026-12-25',
        };
        const dec25MidnightUtcIso = {
            ServicePeriodStart: '2026-12-25T00:00:00.000Z',
            ServicePeriodEnd: '2026-12-25T00:00:00.000Z',
        };
        const dec25MidnightUtcDate = {
            ServicePeriodStart: new Date('2026-12-25T00:00:00.000Z'),
            ServicePeriodEnd: new Date('2026-12-25T00:00:00.000Z'),
        };
        const dec25NullEnd = {
            ServicePeriodStart: '2026-12-25T00:00:00.000Z',
            ServicePeriodEnd: null,
        };
        const dec24Event = {
            ServicePeriodStart: '2026-12-24T00:00:00.000Z',
            ServicePeriodEnd: '2026-12-24T00:00:00.000Z',
        };

        // Chicago 18:30 on Dec 25: Dec 25 events stay upcoming; Dec 24 is past
        expect(IsUpcomingEventOrderLineRow(dec25DateOnly, chicagoEveningMs, 'America/Chicago')).toBe(true);
        expect(IsUpcomingEventOrderLineRow(dec25MidnightUtcIso, chicagoEveningMs, 'America/Chicago')).toBe(true);
        expect(IsUpcomingEventOrderLineRow(dec25MidnightUtcDate, chicagoEveningMs, 'America/Chicago')).toBe(true);
        expect(IsUpcomingEventOrderLineRow(dec25NullEnd, chicagoEveningMs, 'America/Chicago')).toBe(true);
        expect(IsUpcomingEventOrderLineRow(dec24Event, chicagoEveningMs, 'America/Chicago')).toBe(false);

        // Los Angeles 17:00 on Dec 25: Dec 25 events stay upcoming
        expect(IsUpcomingEventOrderLineRow(dec25DateOnly, laEveningMs, 'America/Los_Angeles')).toBe(true);
        expect(IsUpcomingEventOrderLineRow(dec25MidnightUtcIso, laEveningMs, 'America/Los_Angeles')).toBe(true);

        // Los Angeles 00:01 on Dec 26: Dec 25 events are now past
        expect(IsUpcomingEventOrderLineRow(dec25DateOnly, laNextMorningMs, 'America/Los_Angeles')).toBe(false);
        expect(IsUpcomingEventOrderLineRow(dec25MidnightUtcIso, laNextMorningMs, 'America/Los_Angeles')).toBe(false);

        // Tokyo 01:00 on Dec 26: Dec 25 event is already past even though UTC is still Dec 25
        expect(IsUpcomingEventOrderLineRow(dec25MidnightUtcIso, tokyoNextDayMs, 'Asia/Tokyo')).toBe(false);

        // Explicit non-midnight timestamps still compare exact epoch instant regardless of time zone
        expect(
            IsUpcomingEventOrderLineRow(
                {
                    ServicePeriodStart: '2026-12-25T08:00:00.000Z',
                    ServicePeriodEnd: '2026-12-25T10:00:00.000Z',
                },
                Date.parse('2026-12-25T15:00:00.000Z'),
                'America/Chicago'
            )
        ).toBe(false);
    });

    it('Cycle 8 F-1: resolves Upcoming Events titles from MJ_BizApps_Orders: Event Products via batched ProductID lookup, never rendering raw GUIDs or checkout-style "Name (email)" descriptions', async () => {
        const engine = BrowserContextEngine.Instance;
        const eventProductLookupQueries: RunViewParams[] = [];
        const prodIdResolved = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const prodIdMissing = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
        const lineUuidNullDesc = '11111111-1111-4111-8111-111111111111';
        const lineUuidCheckoutDesc = '22222222-2222-4222-8222-222222222222';
        const lineUuidUnresolved = '33333333-3333-4333-8333-333333333333';

        const runner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) => {
                return params.map((p) => {
                    if (p.EntityName === 'MJ_BizApps_Common: People') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: 'person-events-1', DisplayName: 'Jane Doe' }],
                        };
                    }
                    if (p.EntityName === 'MJ_BizApps_Orders: Event Order Lines') {
                        return {
                            Success: true,
                            TotalRowCount: 3,
                            Results: [
                                {
                                    ID: lineUuidNullDesc,
                                    ProductID: prodIdResolved,
                                    Description: null,
                                    TicketTier: 'VIP Pass',
                                    AttendanceStatus: 'Registered',
                                    ServicePeriodStart: '2028-06-15',
                                    ServicePeriodEnd: '2028-06-17',
                                },
                                {
                                    ID: lineUuidCheckoutDesc,
                                    ProductID: prodIdResolved.toUpperCase(),
                                    Description: 'Jane Doe (jane@x.com)',
                                    TicketTier: 'Speaker',
                                    AttendanceStatus: 'Registered',
                                    ServicePeriodStart: '2028-06-15',
                                    ServicePeriodEnd: '2028-06-17',
                                },
                                {
                                    ID: lineUuidUnresolved,
                                    ProductID: prodIdMissing,
                                    Description: 'Jane Doe (jane@x.com)',
                                    TicketTier: 'General',
                                    AttendanceStatus: 'Registered',
                                    ServicePeriodStart: '2028-07-01',
                                    ServicePeriodEnd: '2028-07-02',
                                },
                            ],
                        };
                    }
                    if (p.EntityName === 'MJ_BizApps_Orders: Event Products') {
                        eventProductLookupQueries.push(p);
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                {
                                    ID: prodIdResolved,
                                    Name: 'ICF Summit 2028 — Lyon',
                                },
                            ],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                });
            },
        };

        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-events'],
            ViewRunner: runner,
        });

        const payload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        const eventsFacet = payload.Matches[0]?.Facets.find((f) => f.HeaderTitle === 'Upcoming Events');
        expect(eventsFacet).toBeDefined();
        expect(eventProductLookupQueries.length).toBe(1);
        expect(eventProductLookupQueries[0].ExtraFilter).toContain(prodIdResolved);
        expect(eventProductLookupQueries[0].ExtraFilter).toContain(prodIdMissing);

        expect(eventsFacet?.Items.length).toBe(3);
        // 1. Null Description resolves real Event Products Name (never UUID!)
        expect(eventsFacet?.Items[0].Title).toBe('ICF Summit 2028 — Lyon');
        expect(eventsFacet?.Items[0].Title).not.toBe(lineUuidNullDesc);
        // 2. Checkout-style "Jane Doe (jane@x.com)" Description still resolves real Event Products Name (case-insensitive GUID match)
        expect(eventsFacet?.Items[1].Title).toBe('ICF Summit 2028 — Lyon');
        expect(eventsFacet?.Items[1].Title).not.toContain('jane@x.com');
        // 3. Unresolvable ProductID degrades to plain fallback label "Event registration" (never raw UUID or attendee email!)
        expect(eventsFacet?.Items[2].Title).toBe('Event registration');
        expect(eventsFacet?.Items[2].Title).not.toBe(lineUuidUnresolved);
        expect(eventsFacet?.Items[2].Title).not.toContain('jane@x.com');
    });

    it('Cycle 8 F-2: over-fetches Stage 2 rows when RowFilter is configured so 5 lines that ended yesterday do not crowd out a future upcoming event', async () => {
        const engine = BrowserContextEngine.Instance;
        const yesterdayIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const nextMonthIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const futureProdId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
        let requestedMaxRows = 0;

        const allDbRows = [
            ...Array.from({ length: 5 }, (_, i) => ({
                ID: `past-yesterday-${i + 1}`,
                ProductID: `past-prod-${i + 1}`,
                Description: `Attendee (${i + 1}@x.com)`,
                TicketTier: 'Standard',
                AttendanceStatus: 'Attended',
                ServicePeriodStart: yesterdayIso,
                ServicePeriodEnd: yesterdayIso,
            })),
            {
                ID: 'future-next-month-1',
                ProductID: futureProdId,
                Description: 'Henri Dubois (henri@x.com)',
                TicketTier: 'VIP Speaker',
                AttendanceStatus: 'Registered',
                ServicePeriodStart: nextMonthIso,
                ServicePeriodEnd: nextMonthIso,
            },
        ];

        const runner: IBrowserEntityViewRunner = {
            RunViews: async (params: RunViewParams[]) =>
                params.map((p) => {
                    if (p.EntityName === 'MJ_BizApps_Common: People') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: 'person-overfetch-1', DisplayName: 'Henri Dubois' }],
                        };
                    }
                    if (p.EntityName === 'MJ_BizApps_Orders: Event Order Lines') {
                        requestedMaxRows = p.MaxRows ?? 0;
                        // Simulate SQL enforcing TOP(MaxRows) ordered by ServicePeriodStart ASC
                        const sliced = allDbRows.slice(0, requestedMaxRows);
                        return {
                            Success: true,
                            TotalRowCount: allDbRows.length,
                            Results: sliced,
                        };
                    }
                    if (p.EntityName === 'MJ_BizApps_Orders: Event Products') {
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: futureProdId, Name: 'Next Month Leadership Forum' }],
                        };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }),
        };

        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'bizapps-events'],
            ViewRunner: runner,
        });

        const payload = await engine.ResolveBraidedContext(createPageSnapshot({}));
        // Over-fetch must request strictly more than MaxRecords (5) when RowFilter is present
        expect(requestedMaxRows).toBeGreaterThan(5);
        const eventsFacet = payload.Matches[0]?.Facets.find((f) => f.HeaderTitle === 'Upcoming Events');
        expect(eventsFacet).toBeDefined();
        expect(eventsFacet?.Items.length).toBe(1);
        expect(eventsFacet?.TotalCount).toBe(1);
        expect(eventsFacet?.Items[0].RecordID).toBe('future-next-month-1');
        expect(eventsFacet?.Items[0].Title).toBe('Next Month Leadership Forum');
    });

    it('Cycle 2 F-1: derives registrable domains via Public Suffix List (.co.za, .org.au, .com.sg, .ac.uk), fails closed on bare suffixes/IPs, and avoids cross-org collisions or false ambiguity', async () => {
        // 1. Direct ExtractRegistrableDomain assertions on multi-part public suffixes & fail-closed inputs
        expect(ExtractRegistrableDomain('https://www.acme.co.za/about')).toBe('acme.co.za');
        expect(ExtractRegistrableDomain('https://asae.org.au/members')).toBe('asae.org.au');
        expect(ExtractRegistrableDomain('https://portal.x.com.sg/login')).toBe('x.com.sg');
        expect(ExtractRegistrableDomain('https://www.ox.ac.uk/admissions')).toBe('ox.ac.uk');
        expect(ExtractRegistrableDomain('https://www.acme.co.za./team')).toBe('acme.co.za');

        // Bare public suffixes, TLDs, localhost, and IP literals MUST return '' (fail closed)
        expect(ExtractRegistrableDomain('https://co.za/')).toBe('');
        expect(ExtractRegistrableDomain('co.za')).toBe('');
        expect(ExtractRegistrableDomain('org.au')).toBe('');
        expect(ExtractRegistrableDomain('com.sg')).toBe('');
        expect(ExtractRegistrableDomain('ac.uk')).toBe('');
        expect(ExtractRegistrableDomain('com')).toBe('');
        expect(ExtractRegistrableDomain('http://localhost:4201/')).toBe('');
        expect(ExtractRegistrableDomain('http://127.0.0.1:4000/graphql')).toBe('');
        expect(ExtractRegistrableDomain('http://[::1]:4000/')).toBe('');

        const suffixCases = [
            {
                suffix: 'co.za',
                orgA: { ID: 'org-za-1', Name: 'Acme SA', Website: 'https://www.acme.co.za', WebsiteDomain: 'acme.co.za' },
                orgB: { ID: 'org-za-2', Name: 'Bank SA', Website: 'https://www.bank.co.za', WebsiteDomain: 'bank.co.za' },
                visitOwnUrl: 'https://www.acme.co.za/team',
                visitUnrelatedUrl: 'https://www.unrelated-bank.co.za/',
                expectedOwnDomain: 'acme.co.za',
                expectedUnrelatedDomain: 'unrelated-bank.co.za',
            },
            {
                suffix: 'org.au',
                orgA: { ID: 'org-au-1', Name: 'ASAE Australia', Website: 'https://asae.org.au', WebsiteDomain: 'asae.org.au' },
                orgB: { ID: 'org-au-2', Name: 'Red Cross AU', Website: 'https://redcross.org.au', WebsiteDomain: 'redcross.org.au' },
                visitOwnUrl: 'https://portal.asae.org.au/events',
                visitUnrelatedUrl: 'https://www.unrelated-charity.org.au/',
                expectedOwnDomain: 'asae.org.au',
                expectedUnrelatedDomain: 'unrelated-charity.org.au',
            },
            {
                suffix: 'com.sg',
                orgA: { ID: 'org-sg-1', Name: 'X Singapore', Website: 'https://x.com.sg', WebsiteDomain: 'x.com.sg' },
                orgB: { ID: 'org-sg-2', Name: 'SingTel Corp', Website: 'https://singtel.com.sg', WebsiteDomain: 'singtel.com.sg' },
                visitOwnUrl: 'https://www.x.com.sg/products',
                visitUnrelatedUrl: 'https://www.unrelated-corp.com.sg/',
                expectedOwnDomain: 'x.com.sg',
                expectedUnrelatedDomain: 'unrelated-corp.com.sg',
            },
            {
                suffix: 'ac.uk',
                orgA: { ID: 'org-uk-1', Name: 'University of Oxford', Website: 'https://www.ox.ac.uk', WebsiteDomain: 'ox.ac.uk' },
                orgB: { ID: 'org-uk-2', Name: 'University of Cambridge', Website: 'https://www.cam.ac.uk', WebsiteDomain: 'cam.ac.uk' },
                visitOwnUrl: 'https://www.ox.ac.uk/research',
                visitUnrelatedUrl: 'https://www.imperial.ac.uk/',
                expectedOwnDomain: 'ox.ac.uk',
                expectedUnrelatedDomain: 'imperial.ac.uk',
            },
        ];

        const engine = BrowserContextEngine.Instance;

        for (const tc of suffixCases) {
            // (a) Single org in DB with Website only (exercising FallbackExactSignalMatch) -> unrelated site gives NO match
            const observedFiltersA: string[] = [];
            const fallbackOnlyRunner: IBrowserEntityViewRunner = {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        observedFiltersA.push(p.ExtraFilter ?? '');
                        if (p.ExtraFilter?.startsWith('WebsiteDomain =')) {
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }
                        // Return orgA on broad fallback LIKE even if DB had permissive matching
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: tc.orgA.ID, Name: tc.orgA.Name, Website: tc.orgA.Website }],
                        };
                    }),
            };
            engine.ConfigureFromProviders({
                EnabledProviderKeys: ['company-website-org'],
                ViewRunner: fallbackOnlyRunner,
            });
            const unrelatedRes = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: tc.visitUnrelatedUrl,
                    Hostname: new URL(tc.visitUnrelatedUrl).hostname,
                    Title: 'Unrelated Site',
                })
            );
            expect(observedFiltersA[0]).toBe(`WebsiteDomain = '${tc.expectedUnrelatedDomain}'`);
            expect(unrelatedRes.Matches).toEqual([]);
            expect(unrelatedRes.AmbiguousCandidates).toEqual([]);

            // (b) Correct site matches uniquely via fallback with 'identity' confidence
            const ownFallbackRes = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: tc.visitOwnUrl,
                    Hostname: new URL(tc.visitOwnUrl).hostname,
                    Title: tc.orgA.Name,
                })
            );
            expect(ownFallbackRes.Matches.length).toBe(1);
            expect(ownFallbackRes.Matches[0].Anchor.RecordID).toBe(tc.orgA.ID);
            expect(ownFallbackRes.Matches[0].Anchor.MatchConfidence).toBe('identity');
            expect(ownFallbackRes.AmbiguousCandidates).toEqual([]);

            // (c) Two orgs sharing the same multi-part public suffix -> primary WebsiteDomain lookup is unique, NOT ambiguous
            const observedFiltersC: string[] = [];
            const twoOrgRunner: IBrowserEntityViewRunner = {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        const filter = p.ExtraFilter ?? '';
                        observedFiltersC.push(filter);
                        if (filter === `WebsiteDomain = '${tc.orgA.WebsiteDomain}'`) {
                            return { Success: true, TotalRowCount: 1, Results: [tc.orgA] };
                        }
                        if (filter === `WebsiteDomain = '${tc.orgB.WebsiteDomain}'`) {
                            return { Success: true, TotalRowCount: 1, Results: [tc.orgB] };
                        }
                        // If a buggy caller ever queried WebsiteDomain = 'co.za', both rows would be returned
                        if (filter === `WebsiteDomain = '${tc.suffix}'`) {
                            return { Success: true, TotalRowCount: 2, Results: [tc.orgA, tc.orgB] };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            };
            engine.ConfigureFromProviders({
                EnabledProviderKeys: ['company-website-org'],
                ViewRunner: twoOrgRunner,
            });
            const uniquePrimaryRes = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: tc.visitOwnUrl,
                    Hostname: new URL(tc.visitOwnUrl).hostname,
                    Title: tc.orgA.Name,
                })
            );
            expect(observedFiltersC[0]).toBe(`WebsiteDomain = '${tc.expectedOwnDomain}'`);
            expect(uniquePrimaryRes.Matches.length).toBe(1);
            expect(uniquePrimaryRes.Matches[0].Anchor.RecordID).toBe(tc.orgA.ID);
            expect(uniquePrimaryRes.Matches[0].Anchor.MatchConfidence).toBe('identity');
            expect(uniquePrimaryRes.AmbiguousCandidates).toEqual([]);

            // (d) Visiting the bare public suffix itself (e.g. https://co.za/) builds ZERO queries and fails closed
            let bareSuffixCalls = 0;
            const bareSuffixRunner: IBrowserEntityViewRunner = {
                RunViews: async () => {
                    bareSuffixCalls += 1;
                    return [];
                },
            };
            engine.ConfigureFromProviders({
                EnabledProviderKeys: ['company-website-org'],
                ViewRunner: bareSuffixRunner,
            });
            const bareRes = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: `https://${tc.suffix}/`,
                    Hostname: tc.suffix,
                    Title: tc.suffix,
                })
            );
            expect(bareSuffixCalls).toBe(0);
            expect(bareRes.Matches).toEqual([]);
        }
    });

    it('Cycle 2 F-2: InboxCaptureProvider gates Share With Team quick action behind TeamSharingEnabled capability flag and LinkedIn Attach opens private mode', async () => {
        const inboxProvider = new InboxCaptureProvider();
        const snap = createPageSnapshot({
            Url: 'https://fromageriesaintclair.fr/',
            Hostname: 'fromageriesaintclair.fr',
        });

        // Default TeamSharingEnabled = false -> Share With Team quick action is omitted
        expect(inboxProvider.TeamSharingEnabled).toBe(false);
        expect(inboxProvider.IsTeamSharingAvailable).toBe(false);
        const defaultActions = inboxProvider.GetQuickActions({ Snapshot: snap, Match: null });
        expect(defaultActions.map((a) => a.ActionKey)).toEqual(['inbox-save-private']);

        // TeamSharingEnabled = true WITHOUT PersistSharedCapture -> fails closed (still omitted!)
        inboxProvider.TeamSharingEnabled = true;
        expect(inboxProvider.IsTeamSharingAvailable).toBe(false);
        const flagOnlyActions = inboxProvider.GetQuickActions({ Snapshot: snap, Match: null });
        expect(flagOnlyActions.map((a) => a.ActionKey)).toEqual(['inbox-save-private']);

        // When BOTH TeamSharingEnabled = true AND PersistSharedCapture is configured -> Share With Team is included
        inboxProvider.PersistSharedCapture = async () => ({ Success: true, RecordID: 'team-1' });
        expect(inboxProvider.IsTeamSharingAvailable).toBe(true);
        const enabledActions = inboxProvider.GetQuickActions({ Snapshot: snap, Match: null });
        expect(enabledActions.map((a) => a.ActionKey)).toEqual([
            'inbox-save-private',
            'inbox-share-team',
        ]);

        // LinkedInPersonContextProvider Attach action defaults to private mode (never dead-end shared)
        const linkedIn = new LinkedInPersonContextProvider();
        const openInboxSpy = vi.fn();
        const attachAction = linkedIn
            .GetQuickActions({
                Snapshot: createPageSnapshot({}),
                Match: {
                    Anchor: {
                        RuleName: 'LinkedIn',
                        EntityName: 'MJ_BizApps_Common: People',
                        RecordID: 'person-1',
                        RecordDisplayName: 'Henri Dubois',
                        RecordFields: {},
                        ExtractedPageSignals: {},
                        MatchConfidence: 'identity',
                    },
                    Facets: [],
                    FieldDiffs: [],
                },
            })
            .find((a) => a.ActionKey === 'attach');
        expect(attachAction).toBeDefined();
        await attachAction!.Execute({
            Snapshot: createPageSnapshot({}),
            Match: null,
            OpenPortalUrl: vi.fn(),
            OpenInboxCapture: openInboxSpy,
            LaunchPlaybook: vi.fn(),
        });
        expect(openInboxSpy).toHaveBeenCalledWith(
            expect.objectContaining({ Mode: 'private' })
        );
    });

    it('Cycle 3 F-1: skips uninstalled Stage 1 entities via ShouldQueryRule/ShouldQueryEntity and treats not-found-in-metadata as absent while keeping real LookupErrors', async () => {
        const engine = BrowserContextEngine.Instance;

        // (a) ShouldQueryRule + ShouldQueryEntity skips absent BizApps Common entities (0 queries)
        const queriedEntitiesA: string[] = [];
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person', 'company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    for (const p of params) {
                        queriedEntitiesA.push(p.EntityName ?? '');
                    }
                    return params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }));
                },
            },
        });
        const installedSetA = new Set<string>(['MJ: Users', 'MJ: Conversations']);
        const resNoCommon = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.acme.com/about',
                Hostname: 'www.acme.com',
                Title: 'Acme Corp',
            }),
            {
                ShouldQueryRule: (rule) => installedSetA.has(rule.TargetEntityName),
                ShouldQueryEntity: (entityName) => installedSetA.has(entityName),
                ShouldQueryFacet: (facet) => installedSetA.has(facet.FacetEntityName),
            }
        );
        expect(queriedEntitiesA).toEqual([]);
        expect(resNoCommon.LookupErrors).toEqual([]);
        expect(resNoCommon.Matches).toEqual([]);

        // (a2) When ONLY RelatedLookup.EntityName (Contact Methods) is absent, skip only related lookup
        const queriedEntitiesRelatedSkip: string[] = [];
        const installedPeopleOnly = new Set<string>(['MJ_BizApps_Common: People']);
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    for (const p of params) {
                        queriedEntitiesRelatedSkip.push(p.EntityName ?? '');
                    }
                    return params.map(() => ({
                        Success: true,
                        Results: [{ ID: 'person-only-1', DisplayName: 'Henri Dubois' }],
                        TotalRowCount: 1,
                    }));
                },
            },
        });
        const resPeopleOnly = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/henri-dubois',
                Hostname: 'www.linkedin.com',
            }),
            {
                ShouldQueryRule: (rule) => installedPeopleOnly.has(rule.TargetEntityName),
                ShouldQueryEntity: (entityName) => installedPeopleOnly.has(entityName),
            }
        );
        expect(queriedEntitiesRelatedSkip).toEqual(['MJ_BizApps_Common: People']);
        expect(resPeopleOnly.LookupErrors).toEqual([]);
        expect(resPeopleOnly.Matches.length).toBe(1);
        expect(resPeopleOnly.Matches[0].Anchor.RecordID).toBe('person-only-1');

        // (b) Before metadata loads: 'Entity ... not found in metadata' is NOT a LookupError,
        // and does NOT mask a custom rule returning 0 rows or 2 ambiguous rows
        expect(
            IsEntityNotFoundInMetadataError(
                'Entity MJ_BizApps_Common: Organizations not found in metadata'
            )
        ).toBe(true);
        expect(IsEntityNotFoundInMetadataError('Permission denied on table Organizations')).toBe(
            false
        );

        const customCrmRule: BrowserContextRuleSpec = {
            Name: 'Custom CRM Account -> Custom_CRM: Accounts',
            UrlPattern: '*://*/*',
            Signals: [{ Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'Custom_CRM: Accounts',
            LookupFilterTemplate: "Domain = '{{HostnameRoot}}'",
            RequireUniquePrimaryMatch: true,
            AllowCreateIfUnmatched: true,
            Priority: 60,
        };

        // b1: Custom rule returns 0 rows -> UnmatchedCandidate returned, 0 LookupErrors
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            AdditionalContextRules: [customCrmRule],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Organizations') {
                            return {
                                Success: false,
                                Results: [],
                                TotalRowCount: 0,
                                ErrorMessage:
                                    'Entity MJ_BizApps_Common: Organizations not found in metadata',
                            };
                        }
                        return { Success: true, Results: [], TotalRowCount: 0 };
                    }),
            },
        });
        const resCustomZero = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.acme.com/about',
                Hostname: 'www.acme.com',
                Title: 'Acme Corp',
            })
        );
        expect(resCustomZero.LookupErrors).toEqual([]);
        expect(resCustomZero.UnmatchedCandidates.length).toBe(1);
        expect(resCustomZero.UnmatchedCandidates[0].TargetEntityName).toBe('Custom_CRM: Accounts');

        // b2: Custom rule returns 2 ambiguous rows -> AmbiguousCandidates returned, 0 LookupErrors
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            AdditionalContextRules: [customCrmRule],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Organizations') {
                            return {
                                Success: false,
                                Results: [],
                                TotalRowCount: 0,
                                ErrorMessage:
                                    'Entity MJ_BizApps_Common: Organizations not found in metadata',
                            };
                        }
                        return {
                            Success: true,
                            Results: [
                                { ID: 'acct-1', Name: 'Acme North' },
                                { ID: 'acct-2', Name: 'Acme South' },
                            ],
                            TotalRowCount: 2,
                        };
                    }),
            },
        });
        const resCustomAmbig = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.acme.com/about',
                Hostname: 'www.acme.com',
                Title: 'Acme Corp',
            })
        );
        expect(resCustomAmbig.LookupErrors).toEqual([]);
        expect(resCustomAmbig.AmbiguousCandidates.length).toBe(1);
        expect(resCustomAmbig.AmbiguousCandidates[0].EntityName).toBe('Custom_CRM: Accounts');
        expect(resCustomAmbig.AmbiguousCandidates[0].CandidateCount).toBe(2);

        // b3: RelatedLookup returns 'not found in metadata' while primary People query returns 0 rows -> no LookupError
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: false,
                                Results: [],
                                TotalRowCount: 0,
                                ErrorMessage:
                                    'Entity MJ_BizApps_Common: Contact Methods not found in metadata',
                            };
                        }
                        return { Success: true, Results: [], TotalRowCount: 0 };
                    }),
            },
        });
        const resMissingRelated = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/henri-dubois',
                Hostname: 'www.linkedin.com',
            })
        );
        expect(resMissingRelated.LookupErrors).toEqual([]);
        expect(resMissingRelated.UnmatchedCandidates.length).toBe(1);

        // (c) Real SQL / permission failure still produces LookupError and suppresses UnmatchedCandidate
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map(() => ({
                        Success: false,
                        Results: [],
                        TotalRowCount: 0,
                        ErrorMessage: 'Permission denied reading MJ_BizApps_Common: Organizations',
                    })),
            },
        });
        const resRealErr = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.acme.com/about',
                Hostname: 'www.acme.com',
                Title: 'Acme Corp',
            })
        );
        expect(resRealErr.LookupErrors.length).toBe(1);
        expect(resRealErr.LookupErrors[0].ErrorMessage).toContain('Permission denied');
        expect(resRealErr.UnmatchedCandidates).toEqual([]);
    });

    it('Cycle 3 F-3: isolates throwing third-party providers across GetQuickActionsForContext, ConfigureFromProviders, and BuildMergedBraidingConfig so healthy providers still contribute', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            class ThrowingActionsProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'third-party-throwing-actions';
                public readonly OpenAppSlug = 'third-party-bad';
                public readonly FriendlyName = 'Bad Actions App';
                public readonly FriendlyDescription = 'Throws when Match is null';
                public readonly DisplayName = 'Bad Actions';
                public readonly Priority = 5;

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    return [];
                }
                public override GetUrlPatterns(): string[] {
                    return ['*://*/*'];
                }
                public override GetQuickActions(context: {
                    Snapshot: BrowserPageStateSnapshot;
                    Match: import('../index.js').BraidedEntityContextMatch | null;
                }): ExtensionQuickAction[] {
                    // Intentionally dereference null Match.Anchor on unmatched page
                    const id = context.Match!.Anchor.RecordID;
                    return [
                        {
                            ActionKey: `bad-${id}`,
                            Label: 'Never Reached',
                            Icon: 'fa-solid fa-bug',
                            Tone: 'Secondary',
                            Execute: () => {},
                        },
                    ];
                }
            }

            class ThrowingConfigProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'third-party-throwing-config';
                public readonly OpenAppSlug = 'third-party-broken-config';
                public readonly FriendlyName = 'Broken Config App';
                public readonly FriendlyDescription = 'Throws during startup config';
                public readonly DisplayName = 'Broken Config';
                public readonly Priority = 6;

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    throw new Error('Boom in GetContextRules');
                }
                public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                    throw new Error('Boom in GetEntityFacets');
                }
                public override GetCustomExtractor(): BaseBrowserPageExtractor | null {
                    throw new Error('Boom in GetCustomExtractor');
                }
                public override GetPlaybooks() {
                    throw new Error('Boom in GetPlaybooks');
                }
                public override MatchesUrl(): boolean {
                    throw new Error('Boom in MatchesUrl');
                }
            }

            const registry = ExtensionContextProviderRegistry.Instance;
            registry.RegisterProvider(new ThrowingActionsProvider());
            registry.RegisterProvider(new ThrowingConfigProvider());

            // 1. BuildMergedBraidingConfig & ConfigureFromProviders MUST NOT throw and MUST preserve healthy providers
            const merged = BrowserContextEngine.Instance.ConfigureFromProviders({
                EnabledProviderKeys: [
                    'third-party-throwing-actions',
                    'third-party-throwing-config',
                    'company-website-org',
                    'inbox-capture',
                ],
                ExactProviderKeys: true,
            });
            expect(merged.ContextRules.some((r) => r.TargetEntityName === 'MJ_BizApps_Common: Organizations')).toBe(
                true
            );
            expect(merged.EntityFacets.some((f) => f.CardTemplate.HeaderTitle === 'Key Contacts')).toBe(
                true
            );
            expect(
                BrowserContextEngine.Instance.GetContextRules().some(
                    (r) => r.TargetEntityName === 'MJ_BizApps_Common: Organizations'
                )
            ).toBe(true);
            expect(
                warnSpy.mock.calls.some((args) =>
                    String(args[0]).includes('third-party-throwing-config')
                )
            ).toBe(true);

            // 2. GetQuickActionsForContext with Match=null MUST NOT throw and MUST still return healthy InboxCaptureProvider actions
            warnSpy.mockClear();
            const actions = BrowserContextEngine.Instance.GetQuickActionsForContext(
                createPageSnapshot({
                    Url: 'https://www.acme.com/about',
                    Hostname: 'www.acme.com',
                }),
                null
            );
            expect(actions.some((a) => a.ActionKey === 'inbox-save-private')).toBe(true);
            expect(
                warnSpy.mock.calls.some((args) =>
                    String(args[0]).includes('third-party-throwing-actions')
                )
            ).toBe(true);
            expect(
                warnSpy.mock.calls.some((args) =>
                    String(args[0]).includes('third-party-throwing-config')
                )
            ).toBe(true);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('Cycle 4 F-1: isolates throwing provider Extract() and RowFilter() during ResolveBraidedContext so healthy matches and facets survive without exposing unfiltered rows', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            class BoomPageExtractor extends BaseBrowserPageExtractor {
                public override Extract(): ExtractedPageSignals {
                    throw new Error('boom extract');
                }
            }

            class ThrowingExtractorProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'third-party-throwing-extractor';
                public readonly OpenAppSlug = 'third-party-bad-extract';
                public readonly FriendlyName = 'Bad Extractor App';
                public readonly FriendlyDescription = 'Throws during Extract()';
                public readonly DisplayName = 'Bad Extractor';
                public readonly Priority = 5;

                private readonly badExtractor = new BoomPageExtractor();

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    return [
                        {
                            Name: 'Bad Extractor Wildcard Rule',
                            UrlPattern: '*://*/*',
                            Signals: [{ Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
                            TargetEntityName: 'Custom_Bad: Items',
                            LookupFilterTemplate: "Domain = '{{HostnameRoot}}'",
                            Priority: 5,
                        },
                    ];
                }

                public override GetCustomExtractor(): BaseBrowserPageExtractor {
                    return this.badExtractor;
                }
            }

            class ThrowingRowFilterFacetProvider extends BaseExtensionContextProvider {
                public readonly ProviderKey = 'third-party-throwing-rowfilter';
                public readonly OpenAppSlug = 'third-party-bad-facet';
                public readonly FriendlyName = 'Bad Facet App';
                public readonly FriendlyDescription = 'Throws during RowFilter()';
                public readonly DisplayName = 'Bad Facet';
                public readonly Priority = 45;

                public override GetContextRules(): BrowserContextRuleSpec[] {
                    return [];
                }

                public override GetEntityFacets(): BrowserEntityFacetSpec[] {
                    return [
                        {
                            AnchorEntityName: 'MJ_BizApps_Common: Organizations',
                            FacetEntityName: 'Custom_Bad: SecretRows',
                            ForeignKeyField: 'OrganizationID',
                            MaxRecords: 5,
                            ProviderKey: this.ProviderKey,
                            OpenAppSlug: this.OpenAppSlug,
                            RowFilter: (row) => {
                                // Intentionally dereference a missing nested property -> TypeError
                                const missing = row['MissingColumn'] as unknown as {
                                    NestedProp: string;
                                };
                                return missing.NestedProp.length > 0;
                            },
                            CardTemplate: {
                                HeaderTitle: 'Broken Filtered Facet',
                                Icon: 'fa-solid fa-triangle-exclamation',
                                TitleField: 'Name',
                            },
                        },
                    ];
                }
            }

            const registry = ExtensionContextProviderRegistry.Instance;
            registry.RegisterProvider(new ThrowingExtractorProvider());
            registry.RegisterProvider(new ThrowingRowFilterFacetProvider());

            const engine = BrowserContextEngine.Instance;
            engine.ConfigureFromProviders({
                EnabledProviderKeys: [
                    'third-party-throwing-extractor',
                    'third-party-throwing-rowfilter',
                    'company-website-org',
                ],
                ExactProviderKeys: true,
                ViewRunner: {
                    RunViews: async (params: RunViewParams[]) =>
                        params.map((p) => {
                            if (p.EntityName === 'MJ_BizApps_Common: Organizations') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'org-healthy-1',
                                            Name: 'Acme Corp',
                                            Website: 'https://www.acme.com',
                                        },
                                    ],
                                };
                            }
                            if (p.EntityName === 'MJ_BizApps_Common: People') {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'person-key-1',
                                            DisplayName: 'Jane Founder',
                                            Title: 'CEO',
                                        },
                                    ],
                                };
                            }
                            if (p.EntityName === 'Custom_Bad: SecretRows') {
                                return {
                                    Success: true,
                                    TotalRowCount: 2,
                                    Results: [
                                        { ID: 'secret-1', Name: 'Unfiltered Row Should Never Leak 1' },
                                        { ID: 'secret-2', Name: 'Unfiltered Row Should Never Leak 2' },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }),
                },
            });

            const res = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: 'https://www.acme.com/about',
                    Hostname: 'www.acme.com',
                    Title: 'Acme Corp',
                })
            );

            // 1. Healthy Organization match survives despite ThrowingExtractorProvider
            expect(res.Matches.length).toBe(1);
            expect(res.Matches[0].Anchor.EntityName).toBe('MJ_BizApps_Common: Organizations');
            expect(res.Matches[0].Anchor.RecordID).toBe('org-healthy-1');
            expect(res.LookupErrors.length).toBe(1);
            expect(res.LookupErrors[0].RuleName).toBe('Bad Extractor Wildcard Rule');
            expect(res.LookupErrors[0].EntityName).toBe('Custom_Bad: Items');

            // 2. Healthy Key Contacts facet survives with its row intact
            const keyContactsFacet = res.Matches[0].Facets.find(
                (f) => f.HeaderTitle === 'Key Contacts'
            );
            expect(keyContactsFacet).toBeDefined();
            expect(keyContactsFacet!.ErrorMessage).toBeUndefined();
            expect(keyContactsFacet!.Items.length).toBe(1);
            expect(keyContactsFacet!.Items[0].Title).toBe('Jane Founder');

            // 3. Throwing RowFilter facet returns ErrorMessage 'Unavailable' and 0 unfiltered rows
            const brokenFacet = res.Matches[0].Facets.find(
                (f) => f.HeaderTitle === 'Broken Filtered Facet'
            );
            expect(brokenFacet).toBeDefined();
            expect(brokenFacet!.ErrorMessage).toBe('Unavailable');
            expect(brokenFacet!.Items).toEqual([]);
            expect(brokenFacet!.TotalCount).toBe(0);

            // 4. Warnings were logged for both the bad extractor rule and bad RowFilter facet
            expect(
                warnSpy.mock.calls.some((args) =>
                    String(args[0]).includes('Bad Extractor Wildcard Rule')
                )
            ).toBe(true);
            expect(
                warnSpy.mock.calls.some((args) =>
                    String(args[0]).includes('Broken Filtered Facet')
                )
            ).toBe(true);

            // 5. When the throwing provider is the ONLY matching rule, ResolveBraidedContext fails closed
            //    with a safe LookupError instead of returning empty arrays (which would look like a confirmed non-match).
            engine.ConfigureFromProviders({
                EnabledProviderKeys: ['third-party-throwing-extractor'],
                ExactProviderKeys: true,
                ViewRunner: {
                    RunViews: async () => [],
                },
            });
            const onlyThrowingRes = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: 'https://www.acme.com/about',
                    Hostname: 'www.acme.com',
                    Title: 'Acme Corp',
                })
            );
            expect(onlyThrowingRes.Matches).toEqual([]);
            expect(onlyThrowingRes.UnmatchedCandidates).toEqual([]);
            expect(onlyThrowingRes.AmbiguousCandidates).toEqual([]);
            expect(onlyThrowingRes.TruncatedLookups).toEqual([]);
            expect(onlyThrowingRes.LookupErrors.length).toBe(1);
            expect(onlyThrowingRes.LookupErrors[0].RuleName).toBe('Bad Extractor Wildcard Rule');
            expect(onlyThrowingRes.LookupErrors[0].EntityName).toBe('Custom_Bad: Items');
            expect(onlyThrowingRes.LookupErrors[0].ErrorMessage.length).toBeGreaterThan(0);
            expect(onlyThrowingRes.LookupErrors[0].ErrorMessage).not.toContain('boom extract');
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('Cycle 9 F-2: surfaces AmbiguousCandidates instead of silently binding when two distinct People share the same LinkedIn handle in Contact Methods, while deduplicating duplicate rows for the same PersonID', async () => {
        const engine = BrowserContextEngine.Instance;

        // 1. Two distinct PersonIDs share the same /in/jane-doe LinkedIn handle (duplicate CRM contacts)
        //    Even if People also returned a single same-name row, PreferOverPrimary must surface ambiguity
        //    instead of binding Matches[0] or falling back to a name-only match.
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: '11111111-1111-1111-1111-111111111111',
                                        DisplayName: 'Jane Doe',
                                        Title: 'VP Marketing',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: true,
                                TotalRowCount: 2,
                                Results: [
                                    {
                                        ID: 'cm-jane-1',
                                        PersonID: '11111111-1111-1111-1111-111111111111',
                                        Person: 'Jane Doe (Acme)',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/jane-doe/',
                                    },
                                    {
                                        ID: 'cm-jane-2',
                                        PersonID: '22222222-2222-2222-2222-222222222222',
                                        Person: 'Jane Doe (Duplicate)',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://linkedin.com/in/jane-doe',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });

        const ambiguousHandleRes = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/jane-doe',
                Hostname: 'www.linkedin.com',
                Title: 'Jane Doe - VP Marketing | LinkedIn',
                OpenGraph: { 'og:title': 'Jane Doe - VP Marketing | LinkedIn' },
            })
        );
        expect(ambiguousHandleRes.Matches).toEqual([]);
        expect(ambiguousHandleRes.UnmatchedCandidates).toEqual([]);
        expect(ambiguousHandleRes.AmbiguousCandidates?.length).toBe(1);
        expect(ambiguousHandleRes.AmbiguousCandidates?.[0].EntityName).toBe(
            'MJ_BizApps_Common: People'
        );
        expect(ambiguousHandleRes.AmbiguousCandidates?.[0].CandidateCount).toBe(2);
        expect(ambiguousHandleRes.AmbiguousCandidates?.[0].CandidateDisplayNames).toEqual([
            'Jane Doe',
            'Jane Doe (Duplicate)',
        ]);

        // 2. Two Contact Methods rows pointing to the SAME PersonID (case-insensitive UUID) still
        //    deduplicate cleanly to a single confirmed identity match (no false ambiguity).
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                                        DisplayName: 'Jane Doe',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: true,
                                TotalRowCount: 2,
                                Results: [
                                    {
                                        ID: 'cm-same-1',
                                        PersonID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
                                        Person: 'Jane Doe',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://www.linkedin.com/in/jane-doe/',
                                    },
                                    {
                                        ID: 'cm-same-2',
                                        PersonID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                                        Person: 'Jane Doe',
                                        ContactType: 'LinkedIn',
                                        Value: 'https://linkedin.com/in/jane-doe',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });

        const samePersonRes = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/jane-doe',
                Hostname: 'www.linkedin.com',
                Title: 'Jane Doe - VP Marketing | LinkedIn',
                OpenGraph: { 'og:title': 'Jane Doe - VP Marketing | LinkedIn' },
            })
        );
        expect(samePersonRes.AmbiguousCandidates).toEqual([]);
        expect(samePersonRes.Matches.length).toBe(1);
        expect(samePersonRes.Matches[0].Anchor.MatchConfidence).toBe('identity');
        expect(samePersonRes.Matches[0].Anchor.RecordID.toLowerCase()).toBe(
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
        );
    });

    it('Cycle 2 F-1: CoachMarkPlaybookProvider.GetQuickActions strictly matches URL (no Start Guide on LinkedIn/Wikipedia/Entra; Start Guide on HubSpot & Azure Portal) while preserving Guide tab fallback', () => {
        const provider = new CoachMarkPlaybookProvider();
        const engine = BrowserContextEngine.Instance;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['coach-mark-playbooks'],
        });

        // Strict matching returns [] on unrelated sites, while GetPlaybooksForUrl preserves the Guide tab catalog fallback
        for (const unrelatedUrl of [
            'https://www.linkedin.com/in/henri-dubois',
            'https://en.wikipedia.org/wiki/X',
            'https://entra.microsoft.com/x',
            '',
        ]) {
            expect(provider.GetMatchingPlaybooksForUrl(unrelatedUrl)).toEqual([]);
            expect(provider.GetPlaybooksForUrl(unrelatedUrl).length).toBeGreaterThan(1);

            const snap = createPageSnapshot({
                Url: unrelatedUrl || 'https://example.com/',
                Hostname: unrelatedUrl ? new URL(unrelatedUrl).hostname : 'example.com',
            });
            if (unrelatedUrl) {
                expect(provider.GetQuickActions({ Snapshot: snap, Match: null })).toEqual([]);
                expect(engine.GetQuickActionsForContext(snap, null)).toEqual([]);
            }
        }

        // Strict matching succeeds on app.hubspot.com and emits Start Guide for hubspot-oauth-setup
        const hubspotSnap = createPageSnapshot({
            Url: 'https://app.hubspot.com/developer',
            Hostname: 'app.hubspot.com',
        });
        expect(provider.GetMatchingPlaybooksForUrl(hubspotSnap.Url).map((p) => p.Id)).toEqual([
            'hubspot-oauth-setup',
        ]);
        const hubspotActions = engine.GetQuickActionsForContext(hubspotSnap, null);
        expect(hubspotActions.map((a) => `${a.ActionKey}:${a.Label}`)).toEqual([
            'launch-playbook-hubspot-oauth-setup:Start Guide',
        ]);

        // Strict matching also succeeds on portal.azure.com for entra-id-oauth-setup
        const azureSnap = createPageSnapshot({
            Url: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
            Hostname: 'portal.azure.com',
        });
        expect(provider.GetMatchingPlaybooksForUrl(azureSnap.Url).map((p) => p.Id)).toEqual([
            'entra-id-oauth-setup',
        ]);
        const azureActions = engine.GetQuickActionsForContext(azureSnap, null);
        expect(azureActions.map((a) => `${a.ActionKey}:${a.Label}`)).toEqual([
            'launch-playbook-entra-id-oauth-setup:Start Guide',
        ]);
    });

    it('Cycle 3 F-1: bounds LinkedIn handle in SQL to avoid >25 prefix collisions and suppresses UnmatchedCandidate when TotalRowCount exceeds fetched rows', async () => {
        const engine = BrowserContextEngine.Instance;

        const matchesSqlLike = (value: string, pattern: string): boolean => {
            let regexSrc = '^';
            for (let i = 0; i < pattern.length; i++) {
                const ch = pattern[i];
                if (ch === '\\' && i + 1 < pattern.length) {
                    const next = pattern[++i];
                    regexSrc += next.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                } else if (ch === '%') {
                    regexSrc += '.*';
                } else if (ch === '_') {
                    regexSrc += '.';
                } else {
                    regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                }
            }
            regexSrc += '$';
            return new RegExp(regexSrc, 'i').test(value);
        };

        const evaluateContactMethodsFilter = (
            rows: Array<{
                ID: string;
                PersonID: string;
                Person: string;
                ContactType: string;
                Value: string;
            }>,
            extraFilter: string
        ) => {
            const typeMatch = extraFilter.match(/ContactType\s*=\s*'([^']+)'/i);
            const requiredType = typeMatch?.[1] ?? '';
            const likePatterns: Array<{ lowered: boolean; pattern: string }> = [];
            const likeRegex = /(LOWER\(\s*Value\s*\)|Value)\s+LIKE\s+'((?:[^']|'')*)'(?:\s+ESCAPE\s+'\\')?/gi;
            let m: RegExpExecArray | null = likeRegex.exec(extraFilter);
            while (m !== null) {
                likePatterns.push({
                    lowered: m[1].toUpperCase().startsWith('LOWER'),
                    pattern: m[2].replace(/''/g, "'"),
                });
                m = likeRegex.exec(extraFilter);
            }
            return rows.filter((row) => {
                if (requiredType && row.ContactType.toLowerCase() !== requiredType.toLowerCase()) {
                    return false;
                }
                return likePatterns.some(({ lowered, pattern }) =>
                    matchesSqlLike(lowered ? row.Value.toLowerCase() : row.Value, pattern)
                );
            });
        };

        // 1. 40 prefix-collision handles (/in/john-0 .. /in/john-39), plus a non-LinkedIn row with /in/john,
        //    plus the real LinkedIn /in/john row LAST (well past MaxRows: 25).
        const prefixCollisionRows = Array.from({ length: 40 }, (_, i) => ({
            ID: `cm-prefix-${i}`,
            PersonID: `person-john-${i}`,
            Person: `John Prefix ${i}`,
            ContactType: 'LinkedIn',
            Value: `https://www.linkedin.com/in/john-${i}`,
        }));

        const storedVariants: Array<{ label: string; value: string }> = [
            { label: 'exact', value: 'https://www.linkedin.com/in/john' },
            { label: 'trailing slash', value: 'https://www.linkedin.com/in/john/' },
            { label: 'query string', value: 'https://www.linkedin.com/in/john?trk=public_profile' },
            { label: 'hash fragment', value: 'https://www.linkedin.com/in/john#experience' },
        ];

        for (const variant of storedVariants) {
            const allRows = [
                ...prefixCollisionRows,
                {
                    ID: 'cm-wrong-contact-type',
                    PersonID: 'person-wrong-type',
                    Person: 'Wrong Type John',
                    ContactType: 'Website',
                    Value: variant.value,
                },
                {
                    ID: 'cm-real-john',
                    PersonID: 'person-real-john',
                    Person: 'Jonathan Real',
                    ContactType: 'LinkedIn',
                    Value: variant.value,
                },
            ];

            let capturedContactMethodsFilter = '';
            engine.ConfigureFromProviders({
                EnabledProviderKeys: ['linkedin-person'],
                ViewRunner: {
                    RunViews: async (params: RunViewParams[]) =>
                        params.map((p) => {
                            if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                capturedContactMethodsFilter = p.ExtraFilter ?? '';
                                const matched = evaluateContactMethodsFilter(
                                    allRows,
                                    capturedContactMethodsFilter
                                );
                                const maxRows = p.MaxRows ?? matched.length;
                                return {
                                    Success: true,
                                    TotalRowCount: matched.length,
                                    Results: matched.slice(0, maxRows),
                                };
                            }
                            if (
                                p.EntityName === 'MJ_BizApps_Common: People' &&
                                p.ExtraFilter?.includes('person-real-john')
                            ) {
                                return {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [
                                        {
                                            ID: 'person-real-john',
                                            DisplayName: 'Jonathan Real',
                                            Title: 'Principal Architect',
                                        },
                                    ],
                                };
                            }
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }),
                },
            });

            const res = await engine.ResolveBraidedContext(
                createPageSnapshot({
                    Url: 'https://www.linkedin.com/in/john',
                    Hostname: 'www.linkedin.com',
                    Title: 'John Doe - Principal Architect | LinkedIn',
                    OpenGraph: { 'og:title': 'John Doe - Principal Architect | LinkedIn' },
                })
            );

            // Filter wraps the bounded OR group inside ContactType = 'LinkedIn' AND (...)
            expect(capturedContactMethodsFilter).toContain("ContactType = 'LinkedIn' AND (");
            expect(capturedContactMethodsFilter).not.toContain("LIKE '%/in/john%'");
            expect(res.LookupErrors, `variant=${variant.label}`).toEqual([]);
            expect(res.AmbiguousCandidates, `variant=${variant.label}`).toEqual([]);
            expect(res.UnmatchedCandidates, `variant=${variant.label}`).toEqual([]);
            expect(res.Matches.map((m) => m.Anchor.RecordID), `variant=${variant.label}`).toEqual([
                'person-real-john',
            ]);
            expect(res.Matches[0].Anchor.MatchConfidence).toBe('identity');
        }

        // 2. Truncation safety net: when TotalRowCount exceeds Results.length on RelatedLookup and no
        //    exact match is found in the fetched page (e.g. 40 non-LinkedIn-host rows with /in/john),
        //    BrowserContextEngine MUST NOT emit an UnmatchedCandidate (never offer to create a duplicate).
        const truncatedRows = Array.from({ length: 25 }, (_, i) => ({
            ID: `cm-non-li-${i}`,
            PersonID: `person-other-host-${i}`,
            Person: `Other Host ${i}`,
            ContactType: 'LinkedIn',
            Value: `https://mirror-${i}.example.com/in/john`,
        }));
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['linkedin-person'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                            return {
                                Success: true,
                                TotalRowCount: 41,
                                Results: truncatedRows,
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const truncatedRes = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://www.linkedin.com/in/john',
                Hostname: 'www.linkedin.com',
                Title: 'John Doe | LinkedIn',
                OpenGraph: { 'og:title': 'John Doe | LinkedIn' },
            })
        );
        expect(truncatedRes.Matches).toEqual([]);
        expect(truncatedRes.AmbiguousCandidates).toEqual([]);
        expect(truncatedRes.LookupErrors).toEqual([]);
        expect(truncatedRes.UnmatchedCandidates).toEqual([]);
        expect(truncatedRes.TruncatedLookups).toEqual([
            {
                RuleName: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
                EntityName: 'MJ_BizApps_Common: Contact Methods',
                ReturnedCount: 25,
                TotalRowCount: 41,
            },
        ]);

        // 3. Fallback truncation safety net: CompanyWebsiteOrgProvider fallback query returning
        //    TotalRowCount > Results.length with 0 exact domain matches also suppresses UnmatchedCandidate.
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (
                            p.EntityName === 'MJ_BizApps_Common: Organizations' &&
                            p.ExtraFilter?.includes('LIKE')
                        ) {
                            return {
                                Success: true,
                                TotalRowCount: 12,
                                Results: Array.from({ length: 5 }, (_, i) => ({
                                    ID: `org-false-${i}`,
                                    Name: `Other Org ${i}`,
                                    Website: `https://other-${i}.example.org/acme.com`,
                                })),
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const truncatedOrgRes = await engine.ResolveBraidedContext(
            createPageSnapshot({
                Url: 'https://acme.com/about',
                Hostname: 'acme.com',
                Title: 'Acme Corp — About',
                OpenGraph: { 'og:site_name': 'Acme Corp' },
            })
        );
        expect(truncatedOrgRes.Matches).toEqual([]);
        expect(truncatedOrgRes.LookupErrors).toEqual([]);
        expect(truncatedOrgRes.UnmatchedCandidates).toEqual([]);
        expect(truncatedOrgRes.TruncatedLookups).toEqual([
            {
                RuleName: 'Company Website -> MJ_BizApps_Common: Organizations',
                EntityName: 'MJ_BizApps_Common: Organizations',
                ReturnedCount: 5,
                TotalRowCount: 12,
            },
        ]);
    });

    it('Cycle 4 F-1: matches non-ASCII LinkedIn handles under case-sensitive PostgreSQL LIKE for both percent-encoded and decoded CRM values and page URLs', async () => {
        const engine = BrowserContextEngine.Instance;

        // Strict CASE-SENSITIVE SQL LIKE evaluator (PostgreSQL semantics — NO 'i' flag!)
        const matchesCaseSensitiveSqlLike = (value: string, pattern: string): boolean => {
            let regexSrc = '^';
            for (let i = 0; i < pattern.length; i++) {
                const ch = pattern[i];
                if (ch === '\\' && i + 1 < pattern.length) {
                    const next = pattern[++i];
                    regexSrc += next.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                } else if (ch === '%') {
                    regexSrc += '.*';
                } else if (ch === '_') {
                    regexSrc += '.';
                } else {
                    regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                }
            }
            regexSrc += '$';
            return new RegExp(regexSrc).test(value);
        };

        const evaluatePostgresContactMethodsFilter = (
            rows: Array<{
                ID: string;
                PersonID: string;
                Person: string;
                ContactType: string;
                Value: string;
            }>,
            extraFilter: string
        ) => {
            const typeMatch = extraFilter.match(/ContactType\s*=\s*'([^']+)'/);
            const requiredType = typeMatch?.[1] ?? '';
            const clauses: Array<{ lowered: boolean; pattern: string }> = [];
            const likeRegex = /(LOWER\(\s*Value\s*\)|Value)\s+LIKE\s+'((?:[^']|'')*)'(?:\s+ESCAPE\s+'\\')?/g;
            let m: RegExpExecArray | null = likeRegex.exec(extraFilter);
            while (m !== null) {
                clauses.push({
                    lowered: m[1].startsWith('LOWER'),
                    pattern: m[2].replace(/''/g, "'"),
                });
                m = likeRegex.exec(extraFilter);
            }
            expect(clauses.length).toBeGreaterThanOrEqual(8);
            return rows.filter((row) => {
                if (requiredType && row.ContactType !== requiredType) {
                    return false;
                }
                return clauses.some(({ lowered, pattern }) =>
                    matchesCaseSensitiveSqlLike(lowered ? row.Value.toLowerCase() : row.Value, pattern)
                );
            });
        };

        const pageUrls = [
            { label: 'percent-encoded Chrome page URL', url: 'https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa' },
            { label: 'decoded Unicode page URL', url: 'https://www.linkedin.com/in/josé-garcía' },
        ];

        const storedVariants = [
            { label: 'percent-encoded uppercase hex', value: 'https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa' },
            { label: 'percent-encoded lowercase hex', value: 'https://www.linkedin.com/in/jos%c3%a9-garc%c3%ada' },
            { label: 'percent-encoded mixed-case + trailing slash', value: 'https://www.linkedin.com/IN/Jos%C3%A9-Garc%C3%ADa/' },
            { label: 'percent-encoded + hash fragment', value: 'https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa#experience' },
            { label: 'decoded lowercase', value: 'https://www.linkedin.com/in/josé-garcía' },
            { label: 'decoded mixed-case + query', value: 'https://www.linkedin.com/in/José-García?trk=public_profile' },
        ];

        for (const page of pageUrls) {
            for (const stored of storedVariants) {
                const candidateRows = [
                    // Decoy 1: prefix collision with extra suffix
                    {
                        ID: 'cm-decoy-prefix',
                        PersonID: 'person-decoy-prefix',
                        Person: 'José García Jr.',
                        ContactType: 'LinkedIn',
                        Value: 'https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa-jr',
                    },
                    // Decoy 2: would falsely match if % in jos%c3%a9 were NOT escaped as \%
                    {
                        ID: 'cm-decoy-wildcard',
                        PersonID: 'person-decoy-wildcard',
                        Person: 'Wildcard Decoy',
                        ContactType: 'LinkedIn',
                        Value: 'https://www.linkedin.com/in/josXc3Xa9-garcXc3Xada',
                    },
                    // Real target row
                    {
                        ID: 'cm-real-jose',
                        PersonID: 'person-real-jose',
                        Person: 'José García',
                        ContactType: 'LinkedIn',
                        Value: stored.value,
                    },
                ];

                let capturedFilter = '';
                engine.ConfigureFromProviders({
                    EnabledProviderKeys: ['linkedin-person'],
                    ViewRunner: {
                        RunViews: async (params: RunViewParams[]) =>
                            params.map((p) => {
                                if (p.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                    capturedFilter = p.ExtraFilter ?? '';
                                    const matched = evaluatePostgresContactMethodsFilter(
                                        candidateRows,
                                        capturedFilter
                                    );
                                    return {
                                        Success: true,
                                        TotalRowCount: matched.length,
                                        Results: matched.slice(0, p.MaxRows ?? matched.length),
                                    };
                                }
                                if (
                                    p.EntityName === 'MJ_BizApps_Common: People' &&
                                    p.ExtraFilter?.includes('person-real-jose')
                                ) {
                                    return {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [
                                            {
                                                ID: 'person-real-jose',
                                                DisplayName: 'José García',
                                                Title: 'VP Engineering',
                                            },
                                        ],
                                    };
                                }
                                return { Success: true, TotalRowCount: 0, Results: [] };
                            }),
                    },
                });

                const res = await engine.ResolveBraidedContext(
                    createPageSnapshot({
                        Url: page.url,
                        Hostname: 'www.linkedin.com',
                        Title: 'José García - VP Engineering | LinkedIn',
                        OpenGraph: { 'og:title': 'José García - VP Engineering | LinkedIn' },
                    })
                );

                // Literal % in percent-encoded signal MUST be escaped for LIKE
                expect(capturedFilter).toContain('jos\\%c3\\%a9-garc\\%c3\\%ada');
                expect(capturedFilter).toContain("ESCAPE '\\'");
                expect(res.LookupErrors, `${page.label} vs ${stored.label}`).toEqual([]);
                expect(res.AmbiguousCandidates, `${page.label} vs ${stored.label}`).toEqual([]);
                expect(res.UnmatchedCandidates, `${page.label} vs ${stored.label}`).toEqual([]);
                expect(res.TruncatedLookups, `${page.label} vs ${stored.label}`).toEqual([]);
                expect(
                    res.Matches.map((m) => m.Anchor.RecordID),
                    `${page.label} vs ${stored.label}`
                ).toEqual(['person-real-jose']);
                expect(res.Matches[0].Anchor.MatchConfidence).toBe('identity');
            }
        }
    });

    it('Cycle 3 F-1: resolves single non-ID and composite primary keys via EntityInfo and RowPrimaryKeys, hydrates RelatedLookup targets without hardcoding ID, and maps non-ID/composite facet keys', async () => {
        const engine = BrowserContextEngine.Instance;
        const makeEntityInfo = (name: string, pkNames: string[]): EntityInfo =>
            ({
                Name: name,
                PrimaryKeys: pkNames.map((n) => ({ Name: n })),
                FirstPrimaryKey: { Name: pkNames[0] },
            }) as unknown as EntityInfo;

        const externalEntities = new Map<string, EntityInfo>([
            ['externalcrm: individuals', makeEntityInfo('ExternalCRM: Individuals', ['individual_id'])],
            ['externalcrm: order items', makeEntityInfo('ExternalCRM: Order Items', ['order_item_id'])],
            [
                'externalerp: order lines',
                makeEntityInfo('ExternalERP: Order Lines', ['OrderID', 'LineNo']),
            ],
            [
                'externalerp: line tickets',
                makeEntityInfo('ExternalERP: Line Tickets', ['TenantCode', 'TicketNumber']),
            ],
        ]);
        const resolveEntity = (name: string): EntityInfo | undefined =>
            externalEntities.get(name.trim().toLowerCase());

        // 1a. Single non-ID primary key via EntityInfo + non-ID facet key
        const singleRule: BrowserContextRuleSpec = {
            Name: 'ExternalCRM Individual',
            UrlPattern: '*://acme.example.com/*',
            Signals: [],
            TargetEntityName: 'ExternalCRM: Individuals',
            LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
            AllowCreateIfUnmatched: true,
        };
        const singleFacet: BrowserEntityFacetSpec = {
            AnchorEntityName: 'ExternalCRM: Individuals',
            FacetEntityName: 'ExternalCRM: Order Items',
            ForeignKeyField: 'IndividualID',
            CardTemplate: {
                HeaderTitle: 'Order Items',
                TitleField: 'ProductName',
            },
        };
        engine.Configure({
            ContextRules: [singleRule],
            EntityFacets: [singleFacet],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'ExternalCRM: Individuals') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [{ individual_id: '42', Name: 'Acme Individual' }],
                            };
                        }
                        if (p.EntityName === 'ExternalCRM: Order Items') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [{ order_item_id: 'oi-77', ProductName: 'Enterprise Plan' }],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });

        const singleSnap = createPageSnapshot({
            Url: 'https://acme.example.com/profile',
            Hostname: 'acme.example.com',
            Title: 'Acme Individual',
            OpenGraph: {},
        });
        const singleRes = await engine.ResolveBraidedContext(singleSnap, {
            ResolveEntityInfo: resolveEntity,
        });
        expect(singleRes.LookupErrors).toEqual([]);
        expect(singleRes.UnmatchedCandidates).toEqual([]);
        expect(singleRes.Matches.length).toBe(1);
        expect(singleRes.Matches[0].Anchor.RecordID).toBe('42');
        expect(singleRes.Matches[0].Facets.length).toBe(1);
        expect(singleRes.Matches[0].Facets[0].Items[0].RecordID).toBe('oi-77');

        // 1b. Single non-ID primary key via RowPrimaryKeys even without EntityInfo
        engine.Configure({
            ContextRules: [singleRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ individual_id: '42', Name: 'Acme Individual' }],
                        RowPrimaryKeys: [[{ FieldName: 'individual_id', Value: '42' }]],
                    },
                ],
            },
        });
        const rowPkRes = await engine.ResolveBraidedContext(singleSnap);
        expect(rowPkRes.LookupErrors).toEqual([]);
        expect(rowPkRes.UnmatchedCandidates).toEqual([]);
        expect(rowPkRes.Matches.length).toBe(1);
        expect(rowPkRes.Matches[0].Anchor.RecordID).toBe('42');

        // 1c. RelatedLookup target hydration builds `individual_id = '42'` (NOT hardcoded `ID =`)
        const capturedSingleHydrationFilters: string[] = [];
        const singleRelatedRule: BrowserContextRuleSpec = {
            ...singleRule,
            RelatedLookup: {
                EntityName: 'ExternalCRM: Individual Aliases',
                FilterTemplate: "Domain = '{{HostnameRoot}}'",
                AnchorIdField: 'IndividualID',
                PreferOverPrimary: true,
            },
        };
        let singleHydrationStage = 0;
        engine.Configure({
            ContextRules: [singleRelatedRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    singleHydrationStage += 1;
                    if (singleHydrationStage === 1) {
                        return params.map((p) =>
                            p.EntityName === 'ExternalCRM: Individual Aliases'
                                ? {
                                      Success: true,
                                      TotalRowCount: 1,
                                      Results: [{ AliasKey: 'a1', IndividualID: '42' }],
                                  }
                                : { Success: true, TotalRowCount: 0, Results: [] }
                        );
                    }
                    return params.map((p) => {
                        capturedSingleHydrationFilters.push(String(p.ExtraFilter ?? ''));
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ individual_id: '42', Name: 'Hydrated Non-ID Individual' }],
                        };
                    });
                },
            },
        });
        const hydratedSingle = await engine.ResolveBraidedContext(singleSnap, {
            ResolveEntityInfo: resolveEntity,
        });
        expect(capturedSingleHydrationFilters).toEqual(["individual_id = '42'"]);
        expect(hydratedSingle.Matches.length).toBe(1);
        expect(hydratedSingle.Matches[0].Anchor.RecordID).toBe('42');
        expect(hydratedSingle.Matches[0].Anchor.RecordDisplayName).toBe('Hydrated Non-ID Individual');

        // 2a. Composite primary key via EntityInfo + composite facet key + composite target hydration
        const compositeRule: BrowserContextRuleSpec = {
            Name: 'ExternalERP Order Line',
            UrlPattern: '*://erp.example.com/*',
            Signals: [],
            TargetEntityName: 'ExternalERP: Order Lines',
            LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
            AllowCreateIfUnmatched: true,
        };
        const compositeFacet: BrowserEntityFacetSpec = {
            AnchorEntityName: 'ExternalERP: Order Lines',
            FacetEntityName: 'ExternalERP: Line Tickets',
            ForeignKeyField: 'OrderLineKey',
            CardTemplate: {
                HeaderTitle: 'Line Tickets',
                TitleField: 'Summary',
            },
        };
        engine.Configure({
            ContextRules: [compositeRule],
            EntityFacets: [compositeFacet],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'ExternalERP: Order Lines') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [{ OrderID: 'ORD-100', LineNo: 2, Name: 'Widget Line' }],
                            };
                        }
                        if (p.EntityName === 'ExternalERP: Line Tickets') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        TenantCode: 'ACME',
                                        TicketNumber: 9001,
                                        Summary: 'Shipping Delay',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });
        const erpSnap = createPageSnapshot({
            Url: 'https://erp.example.com/order/100/2',
            Hostname: 'erp.example.com',
            Title: 'Widget Line',
            OpenGraph: {},
        });
        const compositeRes = await engine.ResolveBraidedContext(erpSnap, {
            ResolveEntityInfo: resolveEntity,
        });
        expect(compositeRes.LookupErrors).toEqual([]);
        expect(compositeRes.UnmatchedCandidates).toEqual([]);
        expect(compositeRes.Matches.length).toBe(1);
        expect(compositeRes.Matches[0].Anchor.RecordID).toBe('OrderID|ORD-100||LineNo|2');
        expect(compositeRes.Matches[0].Facets[0].Items[0].RecordID).toBe(
            'TenantCode|ACME||TicketNumber|9001'
        );

        // 2b. Composite RelatedLookup hydration uses CompositeKey.ToWhereClause() (NOT `ID =`)
        const capturedCompositeHydrationFilters: string[] = [];
        let compositeHydrationStage = 0;
        engine.Configure({
            ContextRules: [
                {
                    ...compositeRule,
                    RelatedLookup: {
                        EntityName: 'ExternalERP: Line CrossRefs',
                        FilterTemplate: "Domain = '{{HostnameRoot}}'",
                        AnchorIdField: 'OrderLineKey',
                        PreferOverPrimary: true,
                    },
                },
            ],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    compositeHydrationStage += 1;
                    if (compositeHydrationStage === 1) {
                        return params.map((p) =>
                            p.EntityName === 'ExternalERP: Line CrossRefs'
                                ? {
                                      Success: true,
                                      TotalRowCount: 1,
                                      Results: [
                                          {
                                              RefKey: 'r1',
                                              OrderLineKey: 'OrderID|ORD-100||LineNo|2',
                                          },
                                      ],
                                  }
                                : { Success: true, TotalRowCount: 0, Results: [] }
                        );
                    }
                    return params.map((p) => {
                        capturedCompositeHydrationFilters.push(String(p.ExtraFilter ?? ''));
                        return {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                { OrderID: 'ORD-100', LineNo: 2, Name: 'Hydrated Composite Line' },
                            ],
                        };
                    });
                },
            },
        });
        const hydratedComposite = await engine.ResolveBraidedContext(erpSnap, {
            ResolveEntityInfo: resolveEntity,
        });
        expect(capturedCompositeHydrationFilters).toEqual(["OrderID='ORD-100' AND LineNo='2'"]);
        expect(hydratedComposite.Matches.length).toBe(1);
        expect(hydratedComposite.Matches[0].Anchor.RecordID).toBe('OrderID|ORD-100||LineNo|2');
        expect(hydratedComposite.Matches[0].Anchor.RecordDisplayName).toBe(
            'Hydrated Composite Line'
        );
    });

    it('Cycle 3 F-1: fails closed with LookupError and never emits UnmatchedCandidate when lookup returns rows with unresolvable primary keys', async () => {
        const engine = BrowserContextEngine.Instance;
        const rule: BrowserContextRuleSpec = {
            Name: 'ExternalCRM Individual',
            UrlPattern: '*://acme.example.com/*',
            Signals: [],
            TargetEntityName: 'ExternalCRM: Individuals',
            LookupFilterTemplate: "Name = '{{HostnameRoot}}'",
            AllowCreateIfUnmatched: true,
        };
        const snap = createPageSnapshot({
            Url: 'https://acme.example.com/profile',
            Hostname: 'acme.example.com',
            Title: 'Acme',
            OpenGraph: {},
        });

        // Case 1: Row has non-ID column `individual_id`, no EntityInfo and no RowPrimaryKeys ->
        // MUST fail closed with LookupError and NEVER emit UnmatchedCandidate
        engine.Configure({
            ContextRules: [rule],
            EntityFacets: [],
            MetadataProvider: null,
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ individual_id: '42', Name: 'Acme' }],
                    },
                ],
            },
        });
        const noMetaRes = await engine.ResolveBraidedContext(snap);
        expect(noMetaRes.Matches).toEqual([]);
        expect(noMetaRes.UnmatchedCandidates).toEqual([]);
        expect(noMetaRes.LookupErrors.length).toBe(1);
        expect(noMetaRes.LookupErrors[0].EntityName).toBe('ExternalCRM: Individuals');

        // Case 2: EntityInfo explicitly declares PK `individual_id`, row only contains `ID` ->
        // ResolveRecordKeyFromRow returns null and engine fails closed (never falls back to wrong column)
        const declaredPkEntity = {
            Name: 'ExternalCRM: Individuals',
            PrimaryKeys: [{ Name: 'individual_id' }],
            FirstPrimaryKey: { Name: 'individual_id' },
        } as unknown as EntityInfo;
        expect(ResolveRecordKeyFromRow({ ID: '999', Name: 'Acme' }, declaredPkEntity)).toBeNull();

        engine.Configure({
            ContextRules: [rule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: '999', Name: 'Acme' }],
                    },
                ],
            },
        });
        const missingDeclaredPkRes = await engine.ResolveBraidedContext(snap, {
            ResolveEntityInfo: () => declaredPkEntity,
        });
        expect(missingDeclaredPkRes.Matches).toEqual([]);
        expect(missingDeclaredPkRes.UnmatchedCandidates).toEqual([]);
        expect(missingDeclaredPkRes.LookupErrors.length).toBe(1);
    });

    it('Cycle 4 F-2: honors FallbackMatchConfidence and RequireUniquePrimaryMatch across primary and fallback passes', async () => {
        const engine = BrowserContextEngine.Instance;
        const rule: BrowserContextRuleSpec = {
            Name: 'CustomCRM Account Lookup',
            UrlPattern: '*://*/*',
            Signals: [{ Key: 'OrgTitle', Source: 'OpenGraph', SelectorOrPattern: 'site_name' }],
            TargetEntityName: 'CustomCRM: Accounts',
            LookupFilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
            FallbackLookupFilterTemplate: "Name = '{{OrgTitle}}'",
            PrimaryMatchConfidence: 'identity',
            FallbackMatchConfidence: 'name-only',
            RequireUniquePrimaryMatch: true,
            AllowCreateIfUnmatched: true,
        };
        const snap = createPageSnapshot({
            Url: 'https://www.acme.com/',
            Hostname: 'www.acme.com',
            Title: 'Acme',
            OpenGraph: { site_name: 'Acme' },
        });

        // 1. Two primary rows -> AmbiguousCandidates, never arbitrarily binds Matches[0]
        engine.Configure({
            ContextRules: [rule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 2,
                        Results: [
                            { ID: 'acct-1', Name: 'Acme One', WebsiteDomain: 'acme.com' },
                            { ID: 'acct-2', Name: 'Acme Two', WebsiteDomain: 'acme.com' },
                        ],
                    },
                ],
            },
        });
        const twoPrimary = await engine.ResolveBraidedContext(snap);
        expect(twoPrimary.Matches).toEqual([]);
        expect(twoPrimary.AmbiguousCandidates?.length).toBe(1);
        expect(twoPrimary.AmbiguousCandidates?.[0].CandidateCount).toBe(2);

        // 2. Zero primary rows + two fallback rows -> AmbiguousCandidates
        let callIdx = 0;
        engine.Configure({
            ContextRules: [rule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => {
                    callIdx += 1;
                    if (callIdx === 1) {
                        return [{ Success: true, TotalRowCount: 0, Results: [] }];
                    }
                    return [
                        {
                            Success: true,
                            TotalRowCount: 2,
                            Results: [
                                { ID: 'acct-p', Name: 'Acme', WebsiteDomain: 'acme-plumbing.com' },
                                { ID: 'acct-i', Name: 'Acme', WebsiteDomain: 'acme.io' },
                            ],
                        },
                    ];
                },
            },
        });
        const twoFallback = await engine.ResolveBraidedContext(snap);
        expect(twoFallback.Matches).toEqual([]);
        expect(twoFallback.AmbiguousCandidates?.length).toBe(1);
        expect(twoFallback.AmbiguousCandidates?.[0].CandidateCount).toBe(2);

        // 3. Zero primary rows + one fallback row -> MatchConfidence: 'name-only'
        callIdx = 0;
        engine.Configure({
            ContextRules: [rule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => {
                    callIdx += 1;
                    if (callIdx === 1) {
                        return [{ Success: true, TotalRowCount: 0, Results: [] }];
                    }
                    return [
                        {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                { ID: 'acct-p', Name: 'Acme', WebsiteDomain: 'acme-plumbing.com' },
                            ],
                        },
                    ];
                },
            },
        });
        const oneFallback = await engine.ResolveBraidedContext(snap);
        expect(oneFallback.AmbiguousCandidates).toEqual([]);
        expect(oneFallback.Matches.length).toBe(1);
        expect(oneFallback.Matches[0].Anchor.RecordID).toBe('acct-p');
        expect(oneFallback.Matches[0].Anchor.MatchConfidence).toBe('name-only');
    });

    it('Cycle 5 F-2: floors MaxRows to >= 2 when RequireUniquePrimaryMatch is true and refuses to auto-bind a single surviving row from a truncated primary or fallback result', async () => {
        const engine = BrowserContextEngine.Instance;
        const snap = createPageSnapshot({
            Url: 'https://www.acme.com/',
            Hostname: 'www.acme.com',
            Title: 'Acme',
            OpenGraph: { 'og:site_name': 'Acme' },
        });

        // 1. Primary pass with MaxRows: 1 + RequireUniquePrimaryMatch: true -> requests MaxRows >= 2
        const primaryRuleMax1: BrowserContextRuleSpec = {
            Name: 'CustomCRM Account MaxRows 1',
            UrlPattern: '*://*/*',
            Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'CustomCRM: Accounts',
            LookupFilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
            FallbackLookupFilterTemplate: "Name = '{{OrgTitle}}'",
            RequireUniquePrimaryMatch: true,
            MaxRows: 1,
            AllowCreateIfUnmatched: true,
            Priority: 10,
        };

        const duplicateAccounts = [
            { ID: 'acct-1', Name: 'Acme US', WebsiteDomain: 'acme.com' },
            { ID: 'acct-2', Name: 'Acme EMEA', WebsiteDomain: 'acme.com' },
        ];
        const observedPrimaryMaxRows: number[] = [];
        engine.Configure({
            ContextRules: [primaryRuleMax1],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        observedPrimaryMaxRows.push(p.MaxRows ?? 0);
                        const slice = duplicateAccounts.slice(0, p.MaxRows ?? duplicateAccounts.length);
                        return {
                            Success: true,
                            TotalRowCount: duplicateAccounts.length,
                            Results: slice,
                        };
                    }),
            },
        });
        const primaryDupRes = await engine.ResolveBraidedContext(snap);
        expect(observedPrimaryMaxRows).toEqual([2]);
        expect(primaryDupRes.Matches).toEqual([]);
        expect(primaryDupRes.AmbiguousCandidates?.length).toBe(1);
        expect(primaryDupRes.AmbiguousCandidates?.[0].CandidateCount).toBe(2);
        expect(primaryDupRes.TruncatedLookups).toEqual([]);

        // 2. Fallback pass with MaxRows: 1 + RequireUniquePrimaryMatch: true -> requests MaxRows >= 2
        const observedFallbackMaxRows: number[] = [];
        let pass = 0;
        engine.Configure({
            ContextRules: [primaryRuleMax1],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    pass += 1;
                    return params.map((p) => {
                        observedFallbackMaxRows.push(p.MaxRows ?? 0);
                        if (pass === 1) {
                            return { Success: true, TotalRowCount: 0, Results: [] };
                        }
                        const slice = duplicateAccounts.slice(0, p.MaxRows ?? duplicateAccounts.length);
                        return {
                            Success: true,
                            TotalRowCount: duplicateAccounts.length,
                            Results: slice,
                        };
                    });
                },
            },
        });
        const fallbackDupRes = await engine.ResolveBraidedContext(snap);
        expect(observedFallbackMaxRows).toEqual([2, 2]);
        expect(fallbackDupRes.Matches).toEqual([]);
        expect(fallbackDupRes.AmbiguousCandidates?.length).toBe(1);
        expect(fallbackDupRes.AmbiguousCandidates?.[0].CandidateCount).toBe(2);

        // 3. Truncated single-row response WITHOUT ExactSignalMatch -> Ambiguous (never auto-binds!) in primary & fallback
        engine.Configure({
            ContextRules: [primaryRuleMax1],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 3,
                        Results: [{ ID: 'acct-1', Name: 'Acme US', WebsiteDomain: 'acme.com' }],
                    },
                ],
            },
        });
        const truncatedPrimaryNoPostFilter = await engine.ResolveBraidedContext(snap);
        expect(truncatedPrimaryNoPostFilter.Matches).toEqual([]);
        expect(truncatedPrimaryNoPostFilter.AmbiguousCandidates?.length).toBe(1);
        expect(truncatedPrimaryNoPostFilter.AmbiguousCandidates?.[0].CandidateCount).toBe(3);

        pass = 0;
        engine.Configure({
            ContextRules: [primaryRuleMax1],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => {
                    pass += 1;
                    if (pass === 1) {
                        return [{ Success: true, TotalRowCount: 0, Results: [] }];
                    }
                    return [
                        {
                            Success: true,
                            TotalRowCount: 2,
                            Results: [{ ID: 'acct-fb-1', Name: 'Acme', WebsiteDomain: 'acme.io' }],
                        },
                    ];
                },
            },
        });
        const truncatedFallbackNoPostFilter = await engine.ResolveBraidedContext(snap);
        expect(truncatedFallbackNoPostFilter.Matches).toEqual([]);
        expect(truncatedFallbackNoPostFilter.AmbiguousCandidates?.length).toBe(1);
        expect(truncatedFallbackNoPostFilter.AmbiguousCandidates?.[0].CandidateCount).toBe(2);

        // 4. Truncated single surviving row WITH ExactSignalMatch -> TruncatedLookups (never auto-binds!) in primary & fallback
        const exactPostFilterRule: BrowserContextRuleSpec = {
            ...primaryRuleMax1,
            LookupFilterTemplate: "Website LIKE '%{{HostnameRoot}}%'",
            ExactSignalMatch: {
                Field: 'Website',
                SignalKey: 'HostnameRoot',
                Normalizer: 'RegistrableDomain',
            },
            FallbackLookupFilterTemplate: "Website LIKE '%{{HostnameRoot}}%'",
            FallbackExactSignalMatch: {
                Field: 'Website',
                SignalKey: 'HostnameRoot',
                Normalizer: 'RegistrableDomain',
            },
        };
        engine.Configure({
            ContextRules: [exactPostFilterRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 5,
                        Results: [
                            { ID: 'acct-exact-1', Name: 'Acme', Website: 'https://www.acme.com' },
                            { ID: 'acct-other-1', Name: 'SuperAcme', Website: 'https://superacme.com' },
                        ],
                    },
                ],
            },
        });
        const truncatedPrimaryWithPostFilter = await engine.ResolveBraidedContext(snap);
        expect(truncatedPrimaryWithPostFilter.Matches).toEqual([]);
        expect(truncatedPrimaryWithPostFilter.AmbiguousCandidates).toEqual([]);
        expect(truncatedPrimaryWithPostFilter.UnmatchedCandidates).toEqual([]);
        expect(truncatedPrimaryWithPostFilter.TruncatedLookups).toEqual([
            {
                RuleName: 'CustomCRM Account MaxRows 1',
                EntityName: 'CustomCRM: Accounts',
                ReturnedCount: 2,
                TotalRowCount: 5,
            },
        ]);

        pass = 0;
        engine.Configure({
            ContextRules: [exactPostFilterRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => {
                    pass += 1;
                    if (pass === 1) {
                        return [{ Success: true, TotalRowCount: 0, Results: [] }];
                    }
                    return [
                        {
                            Success: true,
                            TotalRowCount: 4,
                            Results: [
                                { ID: 'acct-fb-exact', Name: 'Acme', Website: 'https://www.acme.com' },
                            ],
                        },
                    ];
                },
            },
        });
        const truncatedFallbackWithPostFilter = await engine.ResolveBraidedContext(snap);
        expect(truncatedFallbackWithPostFilter.Matches).toEqual([]);
        expect(truncatedFallbackWithPostFilter.UnmatchedCandidates).toEqual([]);
        expect(truncatedFallbackWithPostFilter.TruncatedLookups).toEqual([
            {
                RuleName: 'CustomCRM Account MaxRows 1',
                EntityName: 'CustomCRM: Accounts',
                ReturnedCount: 1,
                TotalRowCount: 4,
            },
        ]);
    });

    it('Cycle 2 F-1: resolves ExactSignalMatch fields case-insensitively, fails closed with LookupError when the compared column is missing, preserves superacme.com substring rejection, and matches compound OR filters with null Website', async () => {
        const engine = BrowserContextEngine.Instance;
        const acmeSnap = createPageSnapshot({
            Url: 'https://www.acme.com/',
            Hostname: 'www.acme.com',
            Title: 'Acme Corp',
            OpenGraph: { 'og:site_name': 'Acme Corp' },
        });

        // 1. Case-variant ExactSignalMatch field ('website' vs row key 'Website') -> matches in primary & fallback
        const caseVariantPrimaryRule: BrowserContextRuleSpec = {
            Name: 'CustomCRM Accounts Lowercase Website',
            UrlPattern: '*://*/*',
            Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'CustomCRM: Accounts',
            LookupFilterTemplate: "website LIKE '%{{HostnameRoot}}%'",
            ExactSignalMatch: {
                Field: 'website',
                SignalKey: 'HostnameRoot',
                Normalizer: 'RegistrableDomain',
            },
            RequireUniquePrimaryMatch: true,
            AllowCreateIfUnmatched: true,
            Priority: 10,
        };
        engine.Configure({
            ContextRules: [caseVariantPrimaryRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'a1', Name: 'Acme', Website: 'https://acme.com' }],
                    },
                ],
            },
        });
        const caseMatch = await engine.ResolveBraidedContext(acmeSnap);
        expect(caseMatch.LookupErrors).toEqual([]);
        expect(caseMatch.UnmatchedCandidates).toEqual([]);
        expect(caseMatch.Matches.length).toBe(1);
        expect(caseMatch.Matches[0].Anchor.RecordID).toBe('a1');

        // 2. superacme.com substring collision MUST still be rejected when Website column is present
        engine.Configure({
            ContextRules: [caseVariantPrimaryRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'a-super', Name: 'SuperAcme', Website: 'https://superacme.com' }],
                    },
                ],
            },
        });
        const superAcmeRes = await engine.ResolveBraidedContext(acmeSnap);
        expect(superAcmeRes.Matches).toEqual([]);
        expect(superAcmeRes.LookupErrors).toEqual([]);
        expect(superAcmeRes.UnmatchedCandidates.length).toBe(1);

        // 3. Missing compared column on returned row -> LookupError (never UnmatchedCandidate!) in primary pass
        engine.Configure({
            ContextRules: [caseVariantPrimaryRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'a1', Name: 'Acme' }],
                    },
                ],
            },
        });
        const missingColPrimary = await engine.ResolveBraidedContext(acmeSnap);
        expect(missingColPrimary.Matches).toEqual([]);
        expect(missingColPrimary.UnmatchedCandidates).toEqual([]);
        expect(missingColPrimary.LookupErrors?.length).toBe(1);
        expect(missingColPrimary.LookupErrors?.[0].EntityName).toBe('CustomCRM: Accounts');
        expect(missingColPrimary.LookupErrors?.[0].ErrorMessage).toContain('website');

        // 4. Missing compared column in fallback pass -> LookupError (never UnmatchedCandidate!)
        const fallbackCaseRule: BrowserContextRuleSpec = {
            Name: 'CustomCRM Accounts Fallback Lowercase Website',
            UrlPattern: '*://*/*',
            Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'CustomCRM: Accounts',
            LookupFilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
            FallbackLookupFilterTemplate: "website LIKE '%{{HostnameRoot}}%'",
            FallbackExactSignalMatch: {
                Field: 'website',
                SignalKey: 'HostnameRoot',
                Normalizer: 'RegistrableDomain',
            },
            RequireUniquePrimaryMatch: true,
            AllowCreateIfUnmatched: true,
            Priority: 10,
        };
        let pass = 0;
        engine.Configure({
            ContextRules: [fallbackCaseRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => {
                    pass += 1;
                    if (pass === 1) {
                        return [{ Success: true, TotalRowCount: 0, Results: [] }];
                    }
                    return [{ Success: true, TotalRowCount: 1, Results: [{ ID: 'a-fb', Name: 'Acme' }] }];
                },
            },
        });
        const missingColFallback = await engine.ResolveBraidedContext(acmeSnap);
        expect(missingColFallback.Matches).toEqual([]);
        expect(missingColFallback.UnmatchedCandidates).toEqual([]);
        expect(missingColFallback.LookupErrors?.length).toBe(1);
        expect(missingColFallback.LookupErrors?.[0].EntityName).toBe('CustomCRM: Accounts');

        // 5. Fallback case-variant column ('website' vs 'Website') -> matches cleanly
        pass = 0;
        engine.Configure({
            ContextRules: [fallbackCaseRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => {
                    pass += 1;
                    if (pass === 1) {
                        return [{ Success: true, TotalRowCount: 0, Results: [] }];
                    }
                    return [
                        {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: 'a-fb', Name: 'Acme', Website: 'https://acme.com' }],
                        },
                    ];
                },
            },
        });
        const fallbackCaseMatch = await engine.ResolveBraidedContext(acmeSnap);
        expect(fallbackCaseMatch.LookupErrors).toEqual([]);
        expect(fallbackCaseMatch.Matches.length).toBe(1);
        expect(fallbackCaseMatch.Matches[0].Anchor.RecordID).toBe('a-fb');

        // 6. Compound OR filter without single-column ExactSignalMatch preserves valid match when Website is null
        const compoundOrRule: BrowserContextRuleSpec = {
            Name: 'CustomCRM Accounts Compound OR',
            UrlPattern: '*://*/*',
            Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'CustomCRM: Accounts',
            LookupFilterTemplate: "Domain = '{{HostnameRoot}}' OR Website LIKE '%{{HostnameRoot}}%'",
            PrimaryMatchConfidence: 'name-only',
            RequireUniquePrimaryMatch: true,
            AllowCreateIfUnmatched: true,
            Priority: 10,
        };
        engine.Configure({
            ContextRules: [compoundOrRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'a1', Domain: 'acme.com', Website: null }],
                    },
                ],
            },
        });
        const compoundOrMatch = await engine.ResolveBraidedContext(acmeSnap);
        expect(compoundOrMatch.LookupErrors).toEqual([]);
        expect(compoundOrMatch.UnmatchedCandidates).toEqual([]);
        expect(compoundOrMatch.Matches.length).toBe(1);
        expect(compoundOrMatch.Matches[0].Anchor.RecordID).toBe('a1');
        expect(compoundOrMatch.Matches[0].Anchor.MatchConfidence).toBe('name-only');
    });

    it('Cycle 3 F-1: handles comma, semicolon, and slash-separated multi-value domain columns, fails closed on annotated unparseable values on primary & fallback paths, and preserves clean mismatch rejection', async () => {
        const engine = BrowserContextEngine.Instance;
        const acmeSnap = createPageSnapshot({
            Url: 'https://www.acme.com/',
            Hostname: 'www.acme.com',
            Title: 'Acme Corp',
            OpenGraph: { 'og:site_name': 'Acme Corp' },
        });

        const primaryDomainsRule: BrowserContextRuleSpec = {
            Name: 'CustomCRM Accounts Multi-Value Domains',
            UrlPattern: '*://*/*',
            Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
            TargetEntityName: 'CustomCRM: Accounts',
            LookupFilterTemplate: "Domains LIKE '%{{HostnameRoot}}%'",
            ExactSignalMatch: {
                Field: 'Domains',
                SignalKey: 'HostnameRoot',
                Normalizer: 'RegistrableDomain',
            },
            RequireUniquePrimaryMatch: true,
            AllowCreateIfUnmatched: true,
            Priority: 20,
        };

        // 1. Primary path: comma, semicolon, and slash-separated values match Acme exactly (zero LookupErrors, zero UnmatchedCandidates)
        for (const delimitedValue of [
            'acme.com,acme.io',
            'acme.com; acme.io',
            'https://www.acme.com / https://www.acme.io',
        ]) {
            engine.Configure({
                ContextRules: [primaryDomainsRule],
                EntityFacets: [],
                ViewRunner: {
                    RunViews: async () => [
                        {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: 'acct-delim-1', Name: 'Acme Corp', Domains: delimitedValue }],
                        },
                    ],
                },
            });
            const res = await engine.ResolveBraidedContext(acmeSnap);
            expect(res.LookupErrors, delimitedValue).toEqual([]);
            expect(res.UnmatchedCandidates, delimitedValue).toEqual([]);
            expect(res.Matches.length, delimitedValue).toBe(1);
            expect(res.Matches[0].Anchor.RecordID, delimitedValue).toBe('acct-delim-1');
        }

        // 2. Primary path: annotated / unparseable value ('acme.com (main)') fails closed with LookupError and zero UnmatchedCandidates
        engine.Configure({
            ContextRules: [primaryDomainsRule],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async () => [
                    {
                        Success: true,
                        TotalRowCount: 1,
                        Results: [{ ID: 'acct-annot-1', Name: 'Acme Corp', Domains: 'acme.com (main)' }],
                    },
                ],
            },
        });
        const annotatedPrimary = await engine.ResolveBraidedContext(acmeSnap);
        expect(annotatedPrimary.Matches).toEqual([]);
        expect(annotatedPrimary.UnmatchedCandidates).toEqual([]);
        expect(annotatedPrimary.LookupErrors?.length).toBe(1);
        expect(annotatedPrimary.LookupErrors?.[0].EntityName).toBe('CustomCRM: Accounts');

        // 3. Primary path: clean mismatch (single or multi-value different domains) is still rejected as unmatched (not LookupError)
        for (const nonMatchingValue of [
            'superacme.com',
            'superacme.com, otheracme.io',
            'https://www.superacme.com/search?tags=a,b',
        ]) {
            engine.Configure({
                ContextRules: [primaryDomainsRule],
                EntityFacets: [],
                ViewRunner: {
                    RunViews: async () => [
                        {
                            Success: true,
                            TotalRowCount: 1,
                            Results: [
                                { ID: 'acct-other-1', Name: 'SuperAcme', Domains: nonMatchingValue },
                            ],
                        },
                    ],
                },
            });
            const mismatchRes = await engine.ResolveBraidedContext(acmeSnap);
            expect(mismatchRes.Matches, nonMatchingValue).toEqual([]);
            expect(mismatchRes.LookupErrors, nonMatchingValue).toEqual([]);
            expect(mismatchRes.UnmatchedCandidates.length, nonMatchingValue).toBe(1);
        }

        // 4. Built-in CompanyWebsiteOrgProvider fallback path on Website: comma, semicolon, slash-separated match cleanly;
        //    annotated 'acme.com (main)' fails closed with LookupError & zero UnmatchedCandidates; superacme.com stays rejected.
        for (const fallbackDelimited of [
            'acme.com,acme.io',
            'acme.com; acme.io',
            'https://www.acme.com / https://www.acme.io',
        ]) {
            let pass = 0;
            engine.ConfigureFromProviders({
                EnabledProviderKeys: ['company-website-org'],
                ViewRunner: {
                    RunViews: async (params: RunViewParams[]) => {
                        pass += 1;
                        if (pass === 1) {
                            return params.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }));
                        }
                        return params.map((p) =>
                            p.EntityName === 'MJ_BizApps_Common: Organizations'
                                ? {
                                      Success: true,
                                      TotalRowCount: 1,
                                      Results: [
                                          {
                                              ID: 'org-fb-delim',
                                              Name: 'Acme Corp',
                                              Website: fallbackDelimited,
                                          },
                                      ],
                                  }
                                : { Success: true, TotalRowCount: 0, Results: [] }
                        );
                    },
                },
            });
            const fbRes = await engine.ResolveBraidedContext(acmeSnap);
            expect(fbRes.LookupErrors, fallbackDelimited).toEqual([]);
            expect(fbRes.UnmatchedCandidates, fallbackDelimited).toEqual([]);
            expect(fbRes.Matches.length, fallbackDelimited).toBe(1);
            expect(fbRes.Matches[0].Anchor.RecordID, fallbackDelimited).toBe('org-fb-delim');
        }

        let fbPass = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    fbPass += 1;
                    if (fbPass === 1) {
                        return params.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }));
                    }
                    return params.map((p) =>
                        p.EntityName === 'MJ_BizApps_Common: Organizations'
                            ? {
                                  Success: true,
                                  TotalRowCount: 1,
                                  Results: [
                                      {
                                          ID: 'org-fb-annot',
                                          Name: 'Acme Corp',
                                          Website: 'acme.com (main)',
                                      },
                                  ],
                              }
                            : { Success: true, TotalRowCount: 0, Results: [] }
                    );
                },
            },
        });
        const annotatedFallback = await engine.ResolveBraidedContext(acmeSnap);
        expect(annotatedFallback.Matches).toEqual([]);
        expect(annotatedFallback.UnmatchedCandidates).toEqual([]);
        expect(annotatedFallback.LookupErrors?.length).toBe(1);
        expect(annotatedFallback.LookupErrors?.[0].EntityName).toBe(
            'MJ_BizApps_Common: Organizations'
        );

        fbPass = 0;
        engine.ConfigureFromProviders({
            EnabledProviderKeys: ['company-website-org'],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) => {
                    fbPass += 1;
                    if (fbPass === 1) {
                        return params.map(() => ({ Success: true, TotalRowCount: 0, Results: [] }));
                    }
                    return params.map((p) =>
                        p.EntityName === 'MJ_BizApps_Common: Organizations'
                            ? {
                                  Success: true,
                                  TotalRowCount: 1,
                                  Results: [
                                      {
                                          ID: 'org-fb-super',
                                          Name: 'SuperAcme',
                                          Website: 'https://superacme.com',
                                      },
                                  ],
                              }
                            : { Success: true, TotalRowCount: 0, Results: [] }
                    );
                },
            },
        });
        const cleanMismatchFallback = await engine.ResolveBraidedContext(acmeSnap);
        expect(cleanMismatchFallback.Matches).toEqual([]);
        expect(cleanMismatchFallback.LookupErrors).toEqual([]);
        expect(cleanMismatchFallback.UnmatchedCandidates.length).toBe(1);
    });

    it('Cycle 3 F-2: ranks exact identity matches ahead of higher-priority name-only matches while keeping priority order within each tier', async () => {
        const engine = BrowserContextEngine.Instance;
        const acmeSnap = createPageSnapshot({
            Url: 'https://www.acme.com/',
            Hostname: 'www.acme.com',
            Title: 'Acme Corp',
            OpenGraph: { 'og:site_name': 'Acme Corp' },
        });

        engine.Configure({
            ContextRules: [
                {
                    Name: 'Dynamic Priority 40 Compound LIKE',
                    UrlPattern: '*://*/*',
                    Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
                    TargetEntityName: 'CustomCRM: Accounts',
                    LookupFilterTemplate:
                        "Website LIKE '%{{HostnameRoot}}%' OR Notes LIKE '%{{HostnameRoot}}%'",
                    PrimaryMatchConfidence: 'name-only',
                    RequireUniquePrimaryMatch: true,
                    Priority: 40,
                },
                {
                    Name: 'Built-in Priority 50 Exact Org',
                    UrlPattern: '*://*/*',
                    Signals: [{ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' }],
                    TargetEntityName: 'MJ_BizApps_Common: Organizations',
                    LookupFilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
                    PrimaryMatchConfidence: 'identity',
                    RequireUniquePrimaryMatch: true,
                    Priority: 50,
                },
            ],
            EntityFacets: [],
            ViewRunner: {
                RunViews: async (params: RunViewParams[]) =>
                    params.map((p) => {
                        if (p.EntityName === 'CustomCRM: Accounts') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'acct-superacme',
                                        Name: 'SuperAcme',
                                        Website: 'https://superacme.com',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'MJ_BizApps_Common: Organizations') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'org-acme-exact',
                                        Name: 'Acme Corp',
                                        WebsiteDomain: 'acme.com',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }),
            },
        });

        const res = await engine.ResolveBraidedContext(acmeSnap);
        expect(res.Matches.length).toBe(2);
        expect(res.Matches[0].Anchor.RecordID).toBe('org-acme-exact');
        expect(res.Matches[0].Anchor.MatchConfidence).toBe('identity');
        expect(res.Matches[1].Anchor.RecordID).toBe('acct-superacme');
        expect(res.Matches[1].Anchor.MatchConfidence).toBe('name-only');
    });
});
