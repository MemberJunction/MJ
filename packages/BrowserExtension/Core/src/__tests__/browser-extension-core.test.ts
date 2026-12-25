// @vitest-environment jsdom
/**
 * @fileoverview Comprehensive unit test suite for `@memberjunction/browser-extension-core`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseRealtimeChannelClient } from '@memberjunction/realtime-runtime';
import {
    BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY,
    BrandProfileSchema,
    BrowserContextEngine,
    ChromeDebuggerBrowserAdapter,
    CoachMarkOverlayRenderer,
    ContentScriptBrowserAdapter,
    ControlModeCascade,
    DomainPolicyPreferencesStore,
    ExtensionBrowserAdapter,
    ExtensionSessionHandoffCoordinator,
    GuidedPlaybookRunner,
    HUBSPOT_OAUTH_PLAYBOOK,
    InPageContentScriptExecutor,
    IsSingleLabelWildcardChromeMatchPattern,
    IsValidChromeMatchPattern,
    LinkedInPageExtractor,
    LoadLocalBrowserChannel,
    LOCAL_BROWSER_CHANNEL_DESCRIPTOR,
    LocalBrowserChannel,
    MatchesExternallyConnectable,
    MJMetadataPersistenceAdapter,
    MJRunViewBatchAdapter,
    ModelBlindSecretVaultPipe,
    REDACTED_SENTINEL,
    REFERENCE_BROWSER_PLAYBOOKS,
    RuntimeBrandKitHydrator,
    SensitivePageGuard,
    StandardPageExtractor,
    SupportPermissionLadder,
    ValidateBrandProfileSchema,
    type BrowserInteractiveElement,
    type BrowserPageStateSnapshot,
    type DomainPolicyProviderContext,
    type EnterpriseManagedPolicy,
    type ExtensionBrandProfile,
    type ExtensionSessionHandoffPayload,
    type IBrowserEntityPersistenceAdapter,
    type IBrowserEntityViewRunner,
    type IChromeDebuggerTransport,
    type PreActSupervisorContext,
    type SupportPermissionLevel,
} from '../index.js';
import { type MJUserSettingEntity, UserInfoEngine } from '@memberjunction/core-entities';
import {
    type EntitySearchResult,
    type FullTextSearchParams,
    type FullTextSearchResult,
    type IMetadataProvider,
    type IRunViewProvider,
    Metadata,
    type ProviderConfigDataBase,
    RunView,
    type RunViewParams,
    type RunViewResult,
    type SearchEntityParams,
    UserInfo,
} from '@memberjunction/core';

describe('@memberjunction/browser-extension-core', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        document.head.innerHTML = '';
        ExtensionSessionHandoffCoordinator.Instance.Reset();
    });

    describe('SensitivePageGuard', () => {
        it('blocks default sensitive domains and wildcard patterns', () => {
            const guard = new SensitivePageGuard({
                ExtraBlockedDomains: ['*.payroll.internal.org'],
            });

            expect(guard.IsDomainBlocked('https://my.1password.com/vaults')).toBe(true);
            expect(guard.IsDomainBlocked('https://vault.bitwarden.com/#/login')).toBe(true);
            expect(guard.IsDomainBlocked('https://online.bank.america.com/accounts')).toBe(true);
            expect(guard.IsDomainBlocked('https://us.payroll.internal.org/compensation')).toBe(true);
            expect(guard.IsDomainBlocked('chrome://extensions')).toBe(true);
            expect(guard.IsDomainBlocked('https://en.wikipedia.org/wiki/Software')).toBe(false);
            expect(guard.IsDomainBlocked('https://www.amazon.com/dp/B08N5WRWNW')).toBe(false);
        });

        it('masks password, credit-card, and OTP fields while preserving regular inputs', () => {
            const guard = new SensitivePageGuard();

            expect(
                guard.SanitizeFieldValue({
                    TagName: 'input',
                    InputType: 'password',
                    Value: 'SuperSecret123!',
                })
            ).toBe(REDACTED_SENTINEL);

            expect(
                guard.SanitizeFieldValue({
                    TagName: 'input',
                    InputType: 'text',
                    Autocomplete: 'cc-number',
                    Value: '4111222233334444',
                })
            ).toBe(REDACTED_SENTINEL);

            expect(
                guard.SanitizeFieldValue({
                    TagName: 'input',
                    InputType: 'text',
                    Autocomplete: 'one-time-code',
                    Value: '849201',
                })
            ).toBe(REDACTED_SENTINEL);

            expect(
                guard.SanitizeFieldValue({
                    TagName: 'input',
                    InputType: 'search',
                    Name: 'q',
                    Value: 'MemberJunction',
                })
            ).toBe('MemberJunction');
        });

        it('detects login, SSO, and MFA screens accurately', () => {
            const guard = new SensitivePageGuard();

            expect(
                guard.DetectAuthOrMfaScreen({
                    Url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
                    Title: 'Sign in to your account',
                    VisibleText: 'Enter your password',
                    HasPasswordInput: true,
                    HasOtpInput: false,
                })
            ).toBe(true);

            expect(
                guard.DetectAuthOrMfaScreen({
                    Url: 'https://app.hubspot.com/developer',
                    Title: 'Two-factor authentication',
                    VisibleText: 'Enter your verification code from your authenticator app',
                    HasPasswordInput: false,
                    HasOtpInput: true,
                })
            ).toBe(true);

            expect(
                guard.DetectAuthOrMfaScreen({
                    Url: 'https://en.wikipedia.org/wiki/TypeScript',
                    Title: 'TypeScript - Wikipedia',
                    VisibleText: 'TypeScript is a free and open-source high-level programming language.',
                    HasPasswordInput: false,
                    HasOtpInput: false,
                })
            ).toBe(false);
        });
    });

    describe('ControlModeCascade (4-Layer Cascade & Enterprise Safety Ceiling)', () => {
        it('defaults to Layer 1 content-script when no overrides are set', () => {
            const cascade = new ControlModeCascade();
            const res = cascade.Resolve({});
            expect(res.ConfiguredMode).toBe('content-script');
            expect(res.ActiveBackend).toBe('content-script');
            expect(res.WinningLayer).toBe('code-default');
            expect(res.EscalatedFromAuto).toBe(false);
        });

        it('honors Layer 2 -> Layer 3 -> Layer 4 precedence and enforces AllowDebuggerCDP: false ceiling', () => {
            const cascade = new ControlModeCascade();

            // Layer 4 user override wins when permitted
            const userWin = cascade.Resolve({
                BrandDefaultBackend: 'content-script',
                AgentDefaultBackend: 'auto',
                UserRuntimeOverride: 'debugger-cdp',
                AgentAllowDebuggerCDP: true,
            });
            expect(userWin.ConfiguredMode).toBe('debugger-cdp');
            expect(userWin.ActiveBackend).toBe('debugger-cdp');
            expect(userWin.WinningLayer).toBe('user-runtime-override');

            // Enterprise ceiling (AllowDebuggerCDP: false) clamps debugger-cdp back to content-script
            const clamped = cascade.Resolve({
                BrandDefaultBackend: 'debugger-cdp',
                UserRuntimeOverride: 'debugger-cdp',
                AgentAllowDebuggerCDP: false,
            });
            expect(clamped.DebuggerPermitted).toBe(false);
            expect(clamped.ConfiguredMode).toBe('content-script');
            expect(clamped.ActiveBackend).toBe('content-script');
        });

        it('resolves Mode 3 (auto) to content-script normally and escalates to debugger-cdp when trusted input is needed', () => {
            const cascade = new ControlModeCascade();

            const normalAuto = cascade.Resolve({
                AgentDefaultBackend: 'auto',
                AgentAllowDebuggerCDP: true,
            });
            expect(normalAuto.ConfiguredMode).toBe('auto');
            expect(normalAuto.ActiveBackend).toBe('content-script');
            expect(normalAuto.EscalatedFromAuto).toBe(false);

            const escalatedAuto = cascade.Resolve({
                AgentDefaultBackend: 'auto',
                AgentAllowDebuggerCDP: true,
                PlaybookRequireTrustedInput: true,
            });
            expect(escalatedAuto.ConfiguredMode).toBe('auto');
            expect(escalatedAuto.ActiveBackend).toBe('debugger-cdp');
            expect(escalatedAuto.EscalatedFromAuto).toBe(true);
        });

        it('enforces Browser Runtime Capability Gate when RuntimeSupportsDebuggerCDP is false (Firefox / Safari)', () => {
            const cascade = new ControlModeCascade();

            expect(ControlModeCascade.DetectRuntimeDebuggerSupport({ chrome: { debugger: {} } })).toBe(true);
            expect(ControlModeCascade.DetectRuntimeDebuggerSupport({ browser: {} })).toBe(false);

            const firefoxRes = cascade.Resolve({
                BrandDefaultBackend: 'debugger-cdp',
                AgentDefaultBackend: 'auto',
                UserRuntimeOverride: 'debugger-cdp',
                AgentAllowDebuggerCDP: true,
                RuntimeSupportsDebuggerCDP: false,
            });

            expect(firefoxRes.EffectiveMode).toBe('content-script');
            expect(firefoxRes.ConfiguredMode).toBe('content-script');
            expect(firefoxRes.ActiveBackend).toBe('content-script');
            expect(firefoxRes.AllowSwitchToDebuggerCDP).toBe(false);
            expect(firefoxRes.DebuggerPermitted).toBe(false);
            expect(firefoxRes.LockedByLayer).toBe('browser-runtime');
            expect(firefoxRes.WinningLayer).toBe('browser-runtime');
            expect(firefoxRes.Reason).toContain('chrome.debugger');
        });
    });

    describe('Dual-Mode & Auto Browser Control Adapters + Coach-Mark Renderer', () => {
        it('executes Mode 1 (content-script), renders Shadow-DOM Coach-Marks, and escalates to Mode 2 (debugger-cdp) in Auto mode', async () => {
            document.body.innerHTML = `
                <main>
                    <input id="wiki-search" type="search" placeholder="Search Wikipedia" value="" />
                    <input id="secret-pwd" type="password" value="DoNotLeak99!" />
                    <button id="search-btn" type="button">Search</button>
                </main>
            `;

            const allEls = Array.from(document.querySelectorAll('input, button')) as HTMLElement[];
            allEls.forEach((el, idx) => {
                vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
                    x: 20,
                    y: 40 + idx * 50,
                    left: 20,
                    top: 40 + idx * 50,
                    right: 220,
                    bottom: 80 + idx * 50,
                    width: 200,
                    height: 40,
                    toJSON: () => ({}),
                });
            });

            const guard = new SensitivePageGuard();
            const coachRenderer = new CoachMarkOverlayRenderer({ Document: document });
            const inPageExecutor = new InPageContentScriptExecutor({
                Document: document,
                Window: window,
                Guard: guard,
                OverlayRenderer: coachRenderer,
            });

            const mode1 = new ContentScriptBrowserAdapter({
                DomBridge: inPageExecutor,
                Guard: guard,
                CaptureVisibleTab: async () => 'base64-jpeg-mode1',
            });

            // 1. Inspect page state via Mode 1 and verify password input is sanitized
            const stateRes = await mode1.GetPageState();
            expect(stateRes.Success).toBe(true);
            expect(stateRes.Data?.InteractiveElements.length).toBe(3);

            // 2. Render Shadow-DOM Coach-Mark Spotlight ring
            const highlightRes = await mode1.HighlightElement({
                Selector: '#search-btn',
                Label: 'Click Search to submit query',
                StepBadge: 'Step 1 of 2',
                CalloutPosition: 'bottom',
            });
            expect(highlightRes.Success).toBe(true);
            expect(coachRenderer.ActiveCount).toBe(1);
            const hostEl = document.getElementById('mj-ext-coach-mark-host');
            expect(hostEl).not.toBeNull();
            expect(hostEl?.shadowRoot).not.toBeNull();

            // Clear coach-marks
            await mode1.ClearHighlights();
            expect(coachRenderer.ActiveCount).toBe(0);

            // 3. Configure Mode 2 CDP mock transport & Mode 3 Auto adapter
            const cdpCommands: Array<{ method: string; params?: Record<string, unknown> }> = [];
            let attached = false;
            const mockDebuggerTransport: IChromeDebuggerTransport = {
                Attach: async () => {
                    attached = true;
                },
                Detach: async () => {
                    attached = false;
                },
                IsAttached: () => attached,
                SendCommand: async <TResult>(_tabId: number, method: string, params?: Record<string, unknown>): Promise<TResult> => {
                    cdpCommands.push({ method, params });
                    if (method === 'Runtime.evaluate') {
                        return {
                            result: {
                                value: { Found: true, X: 120, Y: 140 },
                            },
                        } as unknown as TResult;
                    }
                    return {} as TResult;
                },
            };

            const mode2 = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: mockDebuggerTransport,
                GetActiveTabId: async () => 101,
                DomBridge: inPageExecutor,
                Guard: guard,
                DebuggerIdleDetachMs: 15_000,
            });

            const autoAdapter = new ExtensionBrowserAdapter({
                ContentScriptAdapter: mode1,
                DebuggerAdapter: mode2,
                GetCascadeInput: () => ({
                    AgentDefaultBackend: 'auto',
                    AgentAllowDebuggerCDP: true,
                }),
            });

            // Autonomous FillInput while a password input is in the DOM MUST pause (auth_screen_paused)
            const blockedFillOnPwdPage = await autoAdapter.FillInput({
                Selector: '#wiki-search',
                Value: 'ShouldNotTypeOnAuthScreen',
            });
            expect(blockedFillOnPwdPage.Success).toBe(false);
            expect(blockedFillOnPwdPage.ErrorCode).toBe('auth_screen_paused');
            expect(cdpCommands.length).toBe(0);

            // Remove the password input so the page is a regular non-auth workspace page
            document.getElementById('secret-pwd')?.remove();

            // Normal FillInput runs in Mode 1 (content-script) without attaching debugger
            const fillRes = await autoAdapter.FillInput({
                Selector: '#wiki-search',
                Value: 'MemberJunction',
            });
            expect(fillRes.Success).toBe(true);
            expect(fillRes.BackendUsed).toBe('content-script');
            expect(fillRes.EscalatedToDebugger).toBe(false);
            expect((document.getElementById('wiki-search') as HTMLInputElement).value).toBe('MemberJunction');
            expect(cdpCommands.length).toBe(0);

            // ClickElement with RequireTrustedInput: true escalates to Mode 2 (debugger-cdp) and detaches immediately!
            const escalatedClick = await autoAdapter.ClickElement({
                Selector: '#search-btn',
                RequireTrustedInput: true,
            });
            expect(escalatedClick.Success).toBe(true);
            expect(escalatedClick.BackendUsed).toBe('debugger-cdp');
            expect(escalatedClick.EscalatedToDebugger).toBe(true);
            expect(cdpCommands.some((c) => c.method === 'Input.dispatchMouseEvent')).toBe(true);
            // Detached immediately after auto-escalated step
            expect(attached).toBe(false);
        });
    });

    describe('LocalBrowserChannel (Channels v2 Contract, Exposure Ceiling & Visual Perception)', () => {
        it('registers in MJGlobal ClassFactory and enforces none | state | pixels exposure ceiling', async () => {
            LoadLocalBrowserChannel();
            const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
                BaseRealtimeChannelClient,
                'LocalBrowserChannel'
            );
            expect(registration).toBeDefined();

            const channel = new LocalBrowserChannel();
            expect(channel.GetDescriptor().Key).toBe('LocalBrowser');
            expect(channel.GetDescriptor().Verbs.length).toBe(10);

            document.body.innerHTML = `<button id="act-btn">Continue</button>`;
            const btn = document.getElementById('act-btn') as HTMLElement;
            vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
                x: 10,
                y: 10,
                left: 10,
                top: 10,
                right: 110,
                bottom: 50,
                width: 100,
                height: 40,
                toJSON: () => ({}),
            });

            const inPage = new InPageContentScriptExecutor({ Document: document, Window: window });
            const adapter = new ContentScriptBrowserAdapter({
                DomBridge: inPage,
                CaptureVisibleTab: async () => 'frame-jpeg-bytes',
            });
            channel.SetAdapter(adapter);

            // Default exposure is 'pixels' -> GetPageContext & GetLatestFrame succeed
            const ctxResult = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(ctxResult.Success).toBe(true);
            expect(await channel.GetLatestFrame()).toBe('frame-jpeg-bytes');

            // Lower exposure to 'state' -> GetPageContext succeeds, but GetLatestFrame returns null
            channel.ApplyExposure({ User: 'state' });
            expect(channel.Exposure).toBe('state');
            expect(await channel.GetLatestFrame()).toBeNull();
            const stateOnlyCtx = await channel.ApplyVerb('GetPageContext', { refresh: false }, 'agent');
            expect(stateOnlyCtx.Success).toBe(true);

            // Lower exposure to 'none' -> GetPageContext (ReturnsChannelData: 'state') is refused whole!
            channel.ApplyExposure({ User: 'none' });
            expect(channel.Exposure).toBe('none');
            const refusedCtx = await channel.ApplyVerb('GetPageContext', { refresh: false }, 'agent');
            expect(refusedCtx.Success).toBe(false);
            expect(refusedCtx.ErrorCode).toBe('exposure_restricted');
        });

        it('suppresses visual frames when support is disabled', async () => {
            const channel = new LocalBrowserChannel();
            const capture = vi.fn(async () => 'synthetic-frame');
            channel.SetAdapter(
                new ContentScriptBrowserAdapter({
                    DomBridge: new InPageContentScriptExecutor({ Document: document, Window: window }),
                    CaptureVisibleTab: capture,
                })
            );
            channel.ApplyExposure({ User: 'pixels' });
            channel.SetManagedPolicy({ LockedSupportPermissionCeiling: 'Disabled' });
            expect(channel.GetEffectiveSupportPermission()).toBe('Disabled');
            expect(await channel.GetLatestFrame()).toBeNull();
            expect(capture).not.toHaveBeenCalled();
        });

        it('invalidates in-flight visual frame captures when perception is downgraded or disabled even if restored mid-capture', async () => {
            const channel = new LocalBrowserChannel();
            let releaseShot!: (frame: string) => void;
            const capture = vi.fn(
                () =>
                    new Promise<string>((resolve) => {
                        releaseShot = resolve;
                    })
            );
            channel.SetAdapter(
                new ContentScriptBrowserAdapter({
                    DomBridge: new InPageContentScriptExecutor({ Document: document, Window: window }),
                    CaptureVisibleTab: capture,
                })
            );
            channel.ApplyExposure({ User: 'pixels' });
            channel.SetSupportPermissionPolicy({ UserRequestedLevel: 'ActSupervised', OrgCeilingLevel: null });

            // Case A: Mid-capture downgrade to 'state' followed by restore back to 'pixels'
            const pendingExposureFrame = channel.GetLatestFrame();
            await Promise.resolve();
            channel.ApplyExposure({ User: 'state' });
            channel.ApplyExposure({ User: 'pixels' });
            releaseShot('stale-frame-exposure');
            expect(await pendingExposureFrame).toBeNull();

            // Case B: Mid-capture support disable followed by restore back to 'ActSupervised'
            const pendingSupportFrame = channel.GetLatestFrame();
            await Promise.resolve();
            channel.SetManagedPolicy({ LockedSupportPermissionCeiling: 'Disabled' });
            channel.SetManagedPolicy(null);
            releaseShot('stale-frame-support');
            expect(await pendingSupportFrame).toBeNull();

            // Subsequent fresh capture succeeds normally
            const nextFrame = channel.GetLatestFrame();
            await Promise.resolve();
            releaseShot('fresh-frame');
            expect(await nextFrame).toBe('fresh-frame');
        });

        it('preserves a newer handoff when an older warm resume finishes', async () => {
            const c = ExtensionSessionHandoffCoordinator.Instance;
            c.Reset();
            let release!: (result: { NewSessionID: string }) => void;
            const pending = new Promise<{ NewSessionID: string }>((resolve) => {
                release = resolve;
            });
            c.Configure({
                SidePanelOpener: {
                    OpenSidePanel: async () => true,
                    ResumeSessionWithContinuity: () => pending,
                },
            });
            const common = { AgentID: 'agent', HostOrigin: 'https://example.org', ConversationID: 'conv' };
            try {
                const old = c.HandleExternalHandoffRequest({
                    ...common,
                    SessionID: 'old',
                    Topology: 'topology-b-warm-resume',
                    RunPrivacyMode: 'Standard',
                });
                await Promise.resolve();
                await c.HandleExternalHandoffRequest({
                    ...common,
                    SessionID: 'new',
                    Topology: 'topology-a-shared-daemon',
                    RunPrivacyMode: 'EphemeralPayload',
                });
                release({ NewSessionID: 'old-resumed' });
                await old;
                expect(c.CurrentState).toMatchObject({
                    SessionID: 'new',
                    RunPrivacyMode: 'EphemeralPayload',
                });
            } finally {
                c.Configure({ SidePanelOpener: null });
                c.Reset();
            }
        });

        it('discards delayed OpenSidePanel or ResumeSessionWithContinuity when superseded by StartTopologyASharedDaemon or Reset', async () => {
            const c = ExtensionSessionHandoffCoordinator.Instance;
            c.Reset();
            let releaseOpen!: (opened: boolean) => void;
            let releaseResume!: (result: { NewSessionID: string }) => void;
            c.Configure({
                SidePanelOpener: {
                    OpenSidePanel: () =>
                        new Promise<boolean>((resolve) => {
                            releaseOpen = resolve;
                        }),
                    ResumeSessionWithContinuity: () =>
                        new Promise<{ NewSessionID: string }>((resolve) => {
                            releaseResume = resolve;
                        }),
                },
            });
            const common = { AgentID: 'agent', HostOrigin: 'https://example.org', ConversationID: 'conv' };
            try {
                // 1. Superseded during OpenSidePanel by StartTopologyASharedDaemon
                const pendingOpen = c.HandleExternalHandoffRequest({
                    ...common,
                    SessionID: 'open-old',
                    Topology: 'topology-b-warm-resume',
                    RunPrivacyMode: 'Standard',
                });
                await Promise.resolve();
                c.StartTopologyASharedDaemon({
                    ...common,
                    SessionID: 'daemon-new',
                    RunPrivacyMode: 'EphemeralPayload',
                });
                releaseOpen(true);
                const openAck = await pendingOpen;
                expect(openAck.Accepted).toBe(false);
                expect(c.CurrentState).toMatchObject({
                    SessionID: 'daemon-new',
                    RunPrivacyMode: 'EphemeralPayload',
                });

                // 2. Superseded during ResumeSessionWithContinuity by Reset()
                c.Configure({
                    SidePanelOpener: {
                        OpenSidePanel: async () => true,
                        ResumeSessionWithContinuity: () =>
                            new Promise<{ NewSessionID: string }>((resolve) => {
                                releaseResume = resolve;
                            }),
                    },
                });
                const pendingResume = c.HandleExternalHandoffRequest({
                    ...common,
                    SessionID: 'resume-before-reset',
                    Topology: 'topology-b-warm-resume',
                    RunPrivacyMode: 'Standard',
                });
                await Promise.resolve();
                c.Reset();
                releaseResume({ NewSessionID: 'stale-after-reset' });
                const resumeAck = await pendingResume;
                expect(resumeAck.Accepted).toBe(false);
                expect(c.CurrentState.SessionID).toBeNull();
                expect(c.CurrentState.RunPrivacyMode).toBe('EphemeralPayload');
            } finally {
                c.Configure({ SidePanelOpener: null });
                c.Reset();
            }
        });
    });

    describe('BrowserContextEngine (2-Stage Batched RunViews Braiding, Extractors & Field Diffing)', () => {
        it('extracts LinkedIn profile signals, batches Stage 1 & Stage 2 RunViews(), and computes Page-to-Entity diffs', async () => {
            const linkedInExtractor = new LinkedInPageExtractor();
            expect(
                linkedInExtractor.CanonicalizeLinkedInUrl('https://www.linkedin.com/in/Jane-Doe-12345/?trk=public_profile')
            ).toBe('https://www.linkedin.com/in/jane-doe-12345');

            const runViewsCalls: number[] = [];
            const mockViewRunner: IBrowserEntityViewRunner = {
                RunViews: async (params) => {
                    runViewsCalls.push(params.length);
                    return params.map((p) => {
                        if (p.EntityName === 'People') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'person-uuid-1',
                                        Name: 'Jane Doe',
                                        Title: 'Director of Engineering', // Outdated title in CRM!
                                        Organization: 'Acme Corp',
                                        LinkedInURL: 'https://www.linkedin.com/in/jane-doe-12345',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'Job Applications') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'app-1',
                                        RequisitionTitle: 'VP of Platform Engineering',
                                        Stage: 'Final Panel',
                                        Status: 'Active',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'Assessments') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'assessment-1',
                                        AssessmentType: 'Executive Leadership Profile',
                                        SummaryLevel: 'High Readiness',
                                        OverallScore: '94',
                                    },
                                ],
                            };
                        }
                        if (p.EntityName === 'Memberships') {
                            return {
                                Success: true,
                                TotalRowCount: 1,
                                Results: [
                                    {
                                        ID: 'portal-mem-1',
                                        MembershipTier: 'Fellow Member',
                                        ChapterName: 'Midwest Technology Chapter',
                                        Status: 'Current',
                                    },
                                ],
                            };
                        }
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    });
                },
            };

            const persistedUpdates: Array<{ entityName: string; recordId: string; fields: Record<string, string> }> = [];
            const mockPersistence: IBrowserEntityPersistenceAdapter = {
                CreateRecord: async () => ({ Success: true, RecordID: 'new-id-1' }),
                UpdateRecord: async (entityName, recordId, fields) => {
                    persistedUpdates.push({ entityName, recordId, fields });
                    return { Success: true };
                },
            };

            const engine = BrowserContextEngine.Instance;
            engine.Configure({
                ViewRunner: mockViewRunner,
                PersistenceAdapter: mockPersistence,
            });

            const snapshot: BrowserPageStateSnapshot = {
                Url: 'https://www.linkedin.com/in/Jane-Doe-12345/?trk=nav',
                Title: 'Jane Doe - SVP of Engineering - Acme Corp | LinkedIn',
                Hostname: 'www.linkedin.com',
                ViewportWidth: 1440,
                ViewportHeight: 900,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Jane Doe SVP of Engineering at Acme Corp',
                OpenGraph: {
                    'og:title': 'Jane Doe - SVP of Engineering - Acme Corp | LinkedIn',
                },
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {
                    location: 'Chicago, IL',
                },
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };

            const braided = await engine.ResolveBraidedContext(snapshot);

            // Exactly 2 batched RunViews() calls (Stage 1 for Anchor, Stage 2 for all cross-app Facets)
            expect(runViewsCalls.length).toBe(2);
            expect(braided.Matches.length).toBe(1);

            const match = braided.Matches[0];
            expect(match.Anchor.EntityName).toBe('People');
            expect(match.Anchor.RecordDisplayName).toBe('Jane Doe');

            // Verify cross-app facets (ATS, Assessments, Tasks, Portal Memberships & Events)
            const facetTitles = match.Facets.map((f) => f.HeaderTitle);
            expect(facetTitles).toContain('ATS Job Applications');
            expect(facetTitles).toContain('Assessments');
            expect(facetTitles).toContain('Portal Memberships');

            // Verify Page-to-Entity field diffs: Title changed from "Director of Engineering" -> "SVP of Engineering"
            const titleDiff = match.FieldDiffs.find((d) => d.FieldName === 'Title');
            expect(titleDiff).toBeDefined();
            expect(titleDiff?.Status).toBe('update');
            expect(titleDiff?.CurrentEntityValue).toBe('Director of Engineering');
            expect(titleDiff?.ExtractedPageValue).toBe('SVP of Engineering');

            // Location is a new field ('add')
            const locDiff = match.FieldDiffs.find((d) => d.FieldName === 'Location');
            expect(locDiff?.Status).toBe('add');
            expect(locDiff?.ExtractedPageValue).toBe('Chicago, IL');

            // Apply 1-click enrichment
            const applyRes = await engine.ApplyCaptureOrEnrichment({
                EntityName: match.Anchor.EntityName,
                RecordID: match.Anchor.RecordID,
                Diffs: match.FieldDiffs,
            });
            expect(applyRes.Success).toBe(true);
            expect(persistedUpdates.length).toBe(1);
            expect(persistedUpdates[0].fields['Title']).toBe('SVP of Engineering');
            expect(persistedUpdates[0].fields['Location']).toBe('Chicago, IL');
        });
    });

    describe('ExtensionSessionHandoffCoordinator (Topology A 0ms Daemon & Topology B Warm Resume)', () => {
        it('maintains 0ms zero-blip continuity in Topology A and supports LastSessionID warm resume in Topology B', async () => {
            const coordinator = ExtensionSessionHandoffCoordinator.Instance;
            let sidePanelOpened = false;
            coordinator.Configure({
                SidePanelOpener: {
                    OpenSidePanel: async () => {
                        sidePanelOpened = true;
                        return true;
                    },
                    ResumeSessionWithContinuity: async (payload) => ({
                        NewSessionID: `${payload.SessionID}-resumed`,
                    }),
                },
            });

            // Topology A: Shared daemon started -> 0ms zero-blip transition
            coordinator.StartTopologyASharedDaemon({
                SessionID: 'sess-alpha-1',
                ConversationID: 'conv-1',
                AgentID: 'agent-sage',
                HostOrigin: 'https://central.company.com',
            });

            const ackA = await coordinator.HandleExternalHandoffRequest({
                Topology: 'topology-a-shared-daemon',
                SessionID: 'sess-alpha-1',
                ConversationID: 'conv-1',
                AgentID: 'agent-sage',
                HostOrigin: 'https://central.company.com',
                ActivePlaybook: {
                    PlaybookID: 'hubspot-oauth-setup',
                    StepIndex: 0,
                    TargetUrl: 'https://app.hubspot.com/developer',
                },
            });

            expect(sidePanelOpened).toBe(true);
            expect(ackA.Accepted).toBe(true);
            expect(ackA.ActiveTopology).toBe('topology-a-shared-daemon');
            expect(ackA.ZeroBlipGuaranteed).toBe(true);
            expect(coordinator.CurrentState.ActivePlaybook?.PlaybookID).toBe('hubspot-oauth-setup');

            // Topology B: Warm resume from a web-tab session
            coordinator.Reset();
            const ackB = await coordinator.HandleExternalHandoffRequest({
                Topology: 'topology-b-warm-resume',
                SessionID: 'sess-web-99',
                ConversationID: 'conv-99',
                AgentID: 'agent-sage',
                HostOrigin: 'https://explorer.company.com',
            });

            expect(ackB.Accepted).toBe(true);
            expect(ackB.ActiveTopology).toBe('topology-b-warm-resume');
            expect(ackB.ZeroBlipGuaranteed).toBe(false);
            expect(coordinator.CurrentState.SessionID).toBe('sess-web-99-resumed');
            expect(coordinator.CurrentState.ResumedFromSessionID).toBe('sess-web-99');
        });
    });

    describe('GuidedPlaybookRunner & ModelBlindSecretVaultPipe', () => {
        it('pipes secrets directly from DOM to MJ Vault without exposing plaintext secret in result payload', async () => {
            document.body.innerHTML = `
                <input id="hubspot-client-secret" type="password" value="hs-live-secret-998877665544" />
            `;
            const inPage = new InPageContentScriptExecutor({ Document: document, Window: window });
            const adapter = new ContentScriptBrowserAdapter({ DomBridge: inPage });

            let vaultedPlaintext = '';
            const secretPipe = new ModelBlindSecretVaultPipe({
                DomBridge: inPage,
                VaultWriter: {
                    WriteSecretToVault: async (params) => {
                        vaultedPlaintext = params.PlaintextSecretValue;
                        return {
                            Success: true,
                            CredentialID: 'cred-vault-uuid-77',
                        };
                    },
                },
            });

            const vaultResult = await secretPipe.CopySecretToMJVault({
                SourceSelector: '#hubspot-client-secret',
                VaultCredentialName: 'HubSpot OAuth Prod',
                VaultTargetFieldName: 'ClientSecret',
            });

            expect(vaultResult.Success).toBe(true);
            expect(vaultResult.CredentialID).toBe('cred-vault-uuid-77');
            expect(vaultResult.RedactedPreview).toBe(REDACTED_SENTINEL);
            expect(vaultResult.ModelBlindVerified).toBe(true);
            // Verify plaintext secret was written to the vault writer, and is NOT anywhere in vaultResult JSON!
            expect(vaultedPlaintext).toBe('hs-live-secret-998877665544');
            expect(JSON.stringify(vaultResult)).not.toContain('hs-live-secret-998877665544');

            // Verify GuidedPlaybookRunner fails closed when ConfirmationGate is absent, and succeeds when confirmed
            const runnerWithoutGate = new GuidedPlaybookRunner({
                Adapter: adapter,
                SecretVaultPipe: secretPipe,
            });
            const deniedOutcome = await runnerWithoutGate.ExecuteStepById(
                HUBSPOT_OAUTH_PLAYBOOK.Id,
                'hubspot-step-6-vault-client-secret'
            );
            expect(deniedOutcome.Success).toBe(false);
            expect(deniedOutcome.ErrorMessage).toContain('ConfirmationGate');

            const runner = new GuidedPlaybookRunner({
                Adapter: adapter,
                SecretVaultPipe: secretPipe,
                ConfirmationGate: async () => true,
            });
            const stepOutcome = await runner.ExecuteStepById(
                HUBSPOT_OAUTH_PLAYBOOK.Id,
                'hubspot-step-6-vault-client-secret'
            );
            expect(stepOutcome.Success).toBe(true);
            expect(stepOutcome.VaultedFieldName).toBe('ClientSecret');
            expect(JSON.stringify(stepOutcome)).not.toContain('hs-live-secret-998877665544');
        });
    });

    describe('RuntimeBrandKitHydrator (@memberjunction/theme-engine integration)', () => {
        it('derives --mj-* token stylesheets and injects <style> into document', () => {
            const hydrator = new RuntimeBrandKitHydrator();
            const acmeProfile: ExtensionBrandProfile = {
                BrandSlug: 'acme-assist',
                BrandName: 'Acme Assist — Workspace Sidekick',
                ShortName: 'AcmeAssist',
                Version: '6.2.0',
                Description: 'Workspace intelligence companion',
                AssistantDisplayName: 'Acme Assist',
                Tagline: 'Workspace & Community Intelligence',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: {
                    primary: '#7c3aed',
                    accent: '#f59e0b',
                    tertiary: '#ec4899',
                    radius: 12,
                },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };

            const theme = hydrator.HydrateFromBrandProfile(acmeProfile);
            expect(theme.BrandSlug).toBe('acme-assist');
            expect(theme.StylesheetCss).toContain('--mj-brand-primary');
            expect(theme.StylesheetCss).toContain('[data-theme-overlay="acme-assist"]');

            const styleEl = hydrator.ApplyThemeToDocument(document, theme);
            expect(styleEl.id).toBe('mj-extension-brand-theme');
            expect(document.documentElement.getAttribute('data-theme-overlay')).toBe('acme-assist');
        });
    });

    describe('BrandProfileSchema, White-Label Store Metadata & OAuth Config', () => {
        it('declares strongly typed store metadata, white-label display fields, and validates profiles cleanly', () => {
            expect(BrandProfileSchema.BrandSlug.Required).toBe(true);
            expect(BrandProfileSchema.PrivacyPolicyURL.Name).toBe('PrivacyPolicyURL');
            expect(BrandProfileSchema.SupportURL.Name).toBe('SupportURL');
            expect(BrandProfileSchema.HomepageURL.Name).toBe('HomepageURL');
            expect(BrandProfileSchema.MinimumChromeVersion.Name).toBe('MinimumChromeVersion');
            expect(BrandProfileSchema.HeaderLogoUrl.Name).toBe('HeaderLogoUrl');
            expect(BrandProfileSchema.PortalDisplayName.Name).toBe('PortalDisplayName');
            expect(BrandProfileSchema.PlatformDisplayName.Name).toBe('PlatformDisplayName');
            expect(BrandProfileSchema.OAuthProviders.Name).toBe('OAuthProviders');
            expect(BrandProfileSchema.UseChromeIdentityRedirect.Name).toBe('UseChromeIdentityRedirect');

            const valid = ValidateBrandProfileSchema({
                BrandSlug: 'acme-assist',
                BrandName: 'Acme Enterprise Assist',
                ShortName: 'Acme',
                Version: '2.1.0',
                Description: 'White-label enterprise extension.',
                AssistantDisplayName: 'Acme Helper',
                Tagline: 'Enterprise White-Label Companion',
                PortalDisplayName: 'Acme Portal',
                PlatformDisplayName: 'Acme Cloud',
                HeaderLogoUrl: 'https://cdn.acme.example.com/logo.svg',
                DefaultServerUrl: 'https://api.acme.example.com/graphql',
                PrivacyPolicyURL: 'https://acme.example.com/privacy',
                SupportURL: 'https://acme.example.com/support',
                HomepageURL: 'https://acme.example.com',
                MinimumChromeVersion: '120',
                UseChromeIdentityRedirect: true,
                OAuthProviders: [
                    {
                        Type: 'msal',
                        DisplayName: 'Acme SSO',
                        ClientId: '11111111-1111-1111-1111-111111111111',
                        Authority: 'https://login.microsoftonline.com/common',
                        Scopes: ['openid', 'profile'],
                    },
                ],
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0f766e', accent: '#14b8a6', tertiary: '#134e4a', radius: 8 },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            });
            expect(valid.BrandSlug).toBe('acme-assist');
            expect(valid.PortalDisplayName).toBe('Acme Portal');
            expect(valid.PlatformDisplayName).toBe('Acme Cloud');
            expect(valid.PrivacyPolicyURL).toBe('https://acme.example.com/privacy');
            expect(valid.UseChromeIdentityRedirect).toBe(true);

            expect(() =>
                ValidateBrandProfileSchema({
                    BrandSlug: 'bad slug',
                    OAuthProviders: [{ Type: 'msal', DisplayName: '', ClientId: '' }],
                })
            ).toThrow();
        });
    });

    describe('SupportPermissionLadder, Enterprise MDM Precedence & Zero-DOM PreActSupervisorHook', () => {
        it('deterministically refuses all mutating verbs in SeeOnly and CoBrowseHighlight regardless of user toggle', () => {
            const clamped = SupportPermissionLadder.Resolve({
                UserRequestedLevel: 'ActSupervised',
                EnterpriseCeiling: 'CoBrowseHighlight',
            });
            expect(clamped.EffectiveLevel).toBe('CoBrowseHighlight');
            expect(clamped.ClampedByOrgCeiling).toBe(true);

            const mutatingVerbs = ['ClickElement', 'FillInput', 'Navigate', 'RunPlaybookStep'];
            for (const mode of ['Disabled', 'SeeOnly', 'CoBrowseHighlight'] as const) {
                for (const verb of mutatingVerbs) {
                    const decision = SupportPermissionLadder.EvaluateVerb(verb, mode, {
                        ApprovedByUser: true,
                    });
                    expect(decision.Allowed).toBe(false);
                }
            }

            expect(SupportPermissionLadder.EvaluateVerb('HighlightElement', 'CoBrowseHighlight').Allowed).toBe(true);
            expect(SupportPermissionLadder.EvaluateVerb('HighlightElement', 'SeeOnly').Allowed).toBe(false);
            expect(SupportPermissionLadder.EvaluateVerb('GetPageContext', 'SeeOnly').Allowed).toBe(true);
            expect(SupportPermissionLadder.EvaluateVerb('GetPageContext', 'Disabled').Allowed).toBe(false);
        });

        it('enforces chrome.storage.managed MDM ceilings and server URL locks over user preferences', () => {
            const cascade = new ControlModeCascade();
            const policy: EnterpriseManagedPolicy = {
                LockedServerUrl: 'https://locked.enterprise.example.com/graphql',
                AllowedServerUrls: ['https://locked.enterprise.example.com/graphql'],
                LockedSupportPermissionCeiling: 'CoBrowseHighlight',
                LockedExposureCeiling: 'state',
                TenantOrganizationID: 'org-acme-001',
            };

            const res = cascade.Resolve({
                BrandDefaultBackend: 'debugger-cdp',
                UserRuntimeOverride: 'debugger-cdp',
                UserRequestedExposure: 'pixels',
                UserRequestedSupportPermission: 'ActSupervised',
                RequestedServerUrl: 'https://rogue.untrusted.example.com/graphql',
                BrandDefaultServerUrl: 'https://default.example.com/graphql',
                ManagedPolicy: policy,
            });

            expect(res.ManagedPolicyActive).toBe(true);
            expect(res.EffectiveExposure).toBe('state');
            expect(res.ExposureLockedByManagedPolicy).toBe(true);
            expect(res.EffectiveSupportPermission).toBe('CoBrowseHighlight');
            expect(res.SupportPermissionLockedByManagedPolicy).toBe(true);
            expect(res.EffectiveServerUrl).toBe('https://locked.enterprise.example.com/graphql');
            expect(res.ServerUrlAllowed).toBe(false);
            expect(res.ServerUrlLockedByManagedPolicy).toBe(true);
            expect(res.TenantOrganizationID).toBe('org-acme-001');
        });

        it('invokes PreActSupervisorHook on LocalBrowserChannel.ApplyVerb with zero raw DOM/HTML/pixels and propagates EphemeralPayload', async () => {
            document.body.innerHTML = `<button id="save-btn">Save Record</button><input id="pwd" type="password" value="super-secret-value" />`;
            let adapterCalls = 0;
            const channel = new LocalBrowserChannel();
            channel.SetAdapter({
                BackendMode: 'content-script',
                Navigate: async (url) => {
                    adapterCalls += 1;
                    return { Success: true, Data: { Url: url }, BackendUsed: 'content-script', EscalatedToDebugger: false };
                },
                GetPageState: async () => ({
                    Success: true,
                    BackendUsed: 'content-script',
                    EscalatedToDebugger: false,
                    Data: {
                        Url: 'https://acme.example.com/form',
                        Title: '<div>raw html should never leak</div>',
                        Hostname: 'acme.example.com',
                        ViewportWidth: 1280,
                        ViewportHeight: 720,
                        InteractiveElements: [],
                        VisibleTextExcerpt: 'SENSITIVE DOM TEXT MUST NOT REACH SUPERVISOR',
                        OpenGraph: {},
                        SchemaOrgEntities: [],
                        MetaTags: {},
                        CapturedSignals: {},
                        IsAuthOrMfaScreen: false,
                        ActiveBackend: 'content-script',
                        CapturedAtIso: new Date().toISOString(),
                    },
                }),
                ClickElement: async (req) => {
                    adapterCalls += 1;
                    return { Success: true, Data: { Selector: req.Selector, Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false };
                },
                FillInput: async (req) => {
                    adapterCalls += 1;
                    return { Success: true, Data: { Selector: req.Selector, Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false };
                },
                Scroll: async () => ({ Success: true, Data: { ScrollX: 0, ScrollY: 0 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                HighlightElement: async () => ({ Success: true, Data: { HighlightId: 'h1' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                ClearHighlights: async () => ({ Success: true, Data: { ClearedCount: 1 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                WaitForUserAction: async () => ({ Success: true, Data: { Completed: true, TriggeredBy: 'user' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                CaptureScreenshot: async () => ({ Success: true, Data: { Base64Jpeg: 'RAW_PIXEL_BUFFER_NEVER_LEAKS' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                DetachDebugger: async () => {},
            });
            channel.ApplyExposure({ User: 'state' });
            channel.SetRunPrivacyMode('EphemeralPayload');
            channel.SetManagedPolicy({
                LockedSupportPermissionCeiling: 'ActSupervised',
                TenantOrganizationID: 'tenant-xyz-99',
            });

            const observedContexts: PreActSupervisorContext[] = [];
            channel.SetPreActSupervisorHook((ctx) => {
                observedContexts.push(ctx);
                if (ctx.SanitizedMetadata.TargetUrlHostname?.includes('blocked-by-supervisor')) {
                    return { Allow: false, Reason: 'Supervisor policy rejected target' };
                }
                return { Allow: true };
            });

            // FillInput value must be redacted in supervisor context and ZERO raw HTML/DOM/pixel keys present
            const fillOutcome = await channel.ApplyVerb(
                'FillInput',
                { selector: '#pwd', value: 'super-secret-value', approvedByUser: true },
                'user'
            );
            expect(fillOutcome.Success).toBe(true);
            expect(adapterCalls).toBe(1);
            expect(observedContexts.length).toBe(1);
            const ctxJson = JSON.stringify(observedContexts[0]);
            expect(ctxJson).not.toContain('super-secret-value');
            expect(ctxJson).not.toContain('SENSITIVE DOM TEXT');
            expect(ctxJson).not.toContain('RAW_PIXEL_BUFFER_NEVER_LEAKS');
            expect(ctxJson).not.toContain('<div');
            expect(ctxJson).not.toContain('Base64Jpeg');
            expect(observedContexts[0].Verb).toBe('FillInput');
            expect(observedContexts[0].SanitizedMetadata.HasInputValue).toBe(true);
            expect(observedContexts[0].Policy.RunPrivacyMode).toBe('EphemeralPayload');
            expect(observedContexts[0].Policy.TenantOrganizationID).toBe('tenant-xyz-99');

            // Blocking supervisor decision prevents adapter execution
            const blockedNavigate = await channel.ApplyVerb(
                'Navigate',
                { url: 'https://blocked-by-supervisor.example.com/step' },
                'agent'
            );
            expect(blockedNavigate.Success).toBe(false);
            expect(blockedNavigate.ErrorCode).toBe('supervisor_denied');

            // Switch to CoBrowseHighlight -> FillInput/ClickElement deterministically refused before hook
            channel.SetSupportPermissionPolicy({ UserRequestedLevel: 'CoBrowseHighlight' });
            const countBeforeBlocked = observedContexts.length;
            const coBrowseClick = await channel.ApplyVerb(
                'ClickElement',
                { selector: '#save-btn', approvedByUser: true },
                'user'
            );
            expect(coBrowseClick.Success).toBe(false);
            expect(coBrowseClick.ErrorCode).toBe('support_permission_mutating_blocked');
            expect(observedContexts.length).toBe(countBeforeBlocked);

            // Handoff Coordinator hydrates brand profile defaults and propagates EphemeralPayload
            const coord = ExtensionSessionHandoffCoordinator.Instance;
            coord.Reset();
            (globalThis as Record<string, unknown>)['__MJ_EXTENSION_BRAND_PROFILE__'] = {
                BrandSlug: 'acme-custom',
                Version: '9.4.1',
                RunPrivacyMode: 'EphemeralPayload',
            };
            const ack = await coord.HandleExternalHandoffRequest({
                SessionID: 'sess-ephemeral-1',
                ConversationID: 'conv-ephemeral-1',
                AgentID: 'agent-custom',
                HostOrigin: 'https://portal.acme.example.com',
                Topology: 'topology-a-shared-daemon',
            });
            expect(ack.BrandSlug).toBe('acme-custom');
            expect(ack.ExtensionVersion).toBe('9.4.1');
            expect(ack.RunPrivacyMode).toBe('EphemeralPayload');
            delete (globalThis as Record<string, unknown>)['__MJ_EXTENSION_BRAND_PROFILE__'];
        });

        it('passes selector presence without selector contents to supervision', async () => {
            const channel = new LocalBrowserChannel();
            const seen: PreActSupervisorContext[] = [];
            channel.SetPreActSupervisorHook((ctx) => {
                seen.push(ctx);
                return { Allow: false };
            });
            await channel.ApplyVerb('HighlightElement', { selector: 'button[data-label="Open"]' }, 'user');
            expect(seen).toHaveLength(1);
            expect(JSON.stringify(seen[0])).not.toContain('data-label');
            expect(seen[0].SanitizedMetadata).toEqual({ HasSelector: true });
            expect(seen[0].IntentSummary).toBe('user invoked HighlightElement (target=selector)');
            expect('Selector' in seen[0].SanitizedMetadata).toBe(false);

            await channel.ApplyVerb(
                'FillInput',
                { selector: 'input[name="ssn"]', index: 4, value: '123-45-6789' },
                'agent'
            );
            expect(seen).toHaveLength(2);
            const fullSerialized = JSON.stringify(seen[1]);
            expect(fullSerialized).not.toContain('ssn');
            expect(fullSerialized).not.toContain('123-45-6789');
            expect(seen[1].SanitizedMetadata).toEqual({
                HasSelector: true,
                HasElementIndex: true,
                HasInputValue: true,
                InputValueLength: 11,
            });
            expect(seen[1].IntentSummary).toBe('agent invoked FillInput (target=indexed-element)');
        });
    });

    describe('CR-4 LocalBrowserChannel MDM Exposure & Permission Ceiling Lifecycle', () => {
        it('clamps subsequent ApplyExposure calls to LockedExposureCeiling and restores permission ceiling when SetManagedPolicy(null) is called', async () => {
            const channel = new LocalBrowserChannel();
            channel.SetAdapter({
                BackendMode: 'content-script',
                Navigate: async (url) => ({ Success: true, Data: { Url: url }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                GetPageState: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                ClickElement: async () => ({ Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                FillInput: async () => ({ Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                Scroll: async () => ({ Success: true, Data: { ScrollX: 0, ScrollY: 0 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                HighlightElement: async () => ({ Success: true, Data: { HighlightId: 'h1' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                ClearHighlights: async () => ({ Success: true, Data: { ClearedCount: 1 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                WaitForUserAction: async () => ({ Success: true, Data: { Completed: true, TriggeredBy: 'user' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                CaptureScreenshot: async () => ({ Success: true, Data: { Base64Jpeg: 'SENSITIVE_PIXELS' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                DetachDebugger: async () => {},
            });
            channel.SetManagedPolicy({ LockedExposureCeiling: 'state', LockedSupportPermissionCeiling: 'SeeOnly' });
            channel.ApplyExposure({ Policy: 'pixels', User: 'pixels' });
            expect(channel.Exposure).toBe('state');
            expect(await channel.GetLatestFrame()).toBeNull();
            expect(channel.GetEffectiveSupportPermission()).toBe('SeeOnly');
            channel.SetManagedPolicy(null);
            expect(channel.GetEffectiveSupportPermission()).toBe('ActSupervised');
            expect(channel.Exposure).toBe('pixels');
        });
    });

    describe('CR-5 BrandProfileSchema Isomorphic Validator Parity & Protocol Safety', () => {
        const baseProfile = {
            BrandSlug: 'acme-safe', BrandName: 'Acme Companion', ShortName: 'Acme', Version: '1.0.0',
            Description: 'Enterprise white-label browser companion', AssistantDisplayName: 'Acme', Tagline: 'Enterprise Companion',
            DefaultControlBackend: 'content-script', IncludeDebuggerPermission: false,
            HostPermissions: ['<all_urls>'], ExternallyConnectableMatches: ['https://acme.example.com/*'],
            BlockedDomains: [], ThemeSeeds: { primary: '#0f766e' },
            Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
        };

        it('rejects javascript: OAuth URLs and invalid RunPrivacyMode / DefaultAuthProvider / MinimumChromeVersion / UseChromeIdentityRedirect types', () => {
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, RunPrivacyMode: 'DisableAllPrivacy' })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, DefaultAuthProvider: 'evil-idp' })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, MinimumChromeVersion: 'bad;version' })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, UseChromeIdentityRedirect: 'false' })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, OAuthProviders: [{ Type: 'custom-oidc', ClientId: 'cid', AuthorizationEndpoint: 'javascript:alert(1)' }] })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, OAuthProviders: [{ Type: 'msal', ClientId: 'cid', RedirectUri: 'javascript:alert(1)' }] })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, OAuthProviders: [{ Type: 'msal', ClientId: 'cid', TokenEndpoint: 'javascript:alert(1)' }] })).toThrow();
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, OAuthProviders: [{ Type: 'msal', ClientId: 'cid', DisplayName: 123 }] })).toThrow();
        });

        it('Cycle 2 F-1: restricts Version to Chrome MV3 numeric format (1-4 ints 0..65535, no prerelease)', () => {
            expect(ValidateBrandProfileSchema({ ...baseProfile, Version: '6.3.0' }).Version).toBe('6.3.0');
            expect(ValidateBrandProfileSchema({ ...baseProfile, Version: '6.3.0.7' }).Version).toBe('6.3.0.7');
            expect(ValidateBrandProfileSchema({ ...baseProfile, Version: '0.1.0' }).Version).toBe('0.1.0');
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, Version: '6.3.0-beta.1' })).toThrow(/Chrome manifest version/i);
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, Version: '6.3.0-edge.7' })).toThrow(/Chrome manifest version/i);
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, Version: '65536.0.0' })).toThrow(/Chrome manifest version/i);
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, Version: '1.2.3.4.5' })).toThrow(/Chrome manifest version/i);
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, Version: '01.0.0' })).toThrow(/Chrome manifest version/i);
            expect(() => ValidateBrandProfileSchema({ ...baseProfile, Version: '0.0.0' })).toThrow(/Chrome manifest version/i);
        });
    });

    describe('Fail-Closed MDM Ceilings, Agent Self-Approval Rejection & DomainPolicyPreferencesStore Sanitization', () => {
        it('fails closed on unvalidated SupportPermissionLevel/EnterpriseCeiling values and rejects agent self-approval in ActWithApproval', async () => {
            const cascade = new ControlModeCascade();
            const craftedUser = cascade.Resolve({
                UserRequestedSupportPermission: 'crafted-bypass' as unknown as SupportPermissionLevel,
                ManagedPolicy: { LockedSupportPermissionCeiling: 'Disabled' },
            });
            expect(craftedUser.EffectiveSupportPermission).toBe('Disabled');
            expect(
                SupportPermissionLadder.EvaluateVerb(
                    'ClickElement',
                    'crafted-bypass' as unknown as SupportPermissionLevel,
                    { EnterpriseCeiling: 'Disabled' }
                ).Allowed
            ).toBe(false);

            const malformedMdm = cascade.Resolve({
                UserRequestedSupportPermission: 'ActSupervised',
                UserRequestedExposure: 'pixels',
                ManagedPolicy: {
                    LockedSupportPermissionCeiling: 'DISABLED' as unknown as SupportPermissionLevel,
                    LockedExposureCeiling: 'NONE' as unknown as 'none',
                },
            });
            expect(malformedMdm.EffectiveSupportPermission).toBe('Disabled');
            expect(malformedMdm.EffectiveExposure).toBe('none');

            const channel = new LocalBrowserChannel();
            channel.SetSupportPermissionPolicy({
                UserRequestedLevel: 'ActWithApproval',
                OrgCeilingLevel: 'ActWithApproval',
            });
            let clicked = false;
            channel.SetAdapter({
                BackendMode: 'content-script',
                Navigate: async (url) => ({ Success: true, Data: { Url: url }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                GetPageState: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                ClickElement: async () => { clicked = true; return { Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }; },
                FillInput: async () => ({ Success: true, Data: { Healed: false }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                Scroll: async () => ({ Success: true, Data: { ScrollX: 0, ScrollY: 0 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                HighlightElement: async () => ({ Success: true, Data: { HighlightId: 'h' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                ClearHighlights: async () => ({ Success: true, Data: { ClearedCount: 1 }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                WaitForUserAction: async () => ({ Success: true, Data: { Completed: true, TriggeredBy: 'user' }, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                CaptureScreenshot: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                DetachDebugger: async () => {},
            });
            const raw = await channel.ApplyAgentTool('ClickElement', JSON.stringify({ selector: '#confirm', approvedByUser: true }));
            expect(JSON.parse(raw).success).toBe(false);
            expect(clicked).toBe(false);
        });

        it('sanitizes tampered DomainPolicyPreferencesStore values loaded from UserInfoEngine', () => {
            const store = DomainPolicyPreferencesStore.Instance;
            store.ClearCache();
            const getSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(
                JSON.stringify({
                    'portal.acme.example.com': {
                        Hostname: 'portal.acme.example.com',
                        ControlBackend: 'invalid-backend',
                        Exposure: 'INVALID_EXPOSURE',
                        SupportPermissionLevel: 'crafted-bypass',
                        UpdatedAtIso: new Date().toISOString(),
                    },
                })
            );
            try {
                const entry = store.GetDomainPolicy('portal.acme.example.com');
                expect(entry).not.toBeNull();
                expect(entry?.ControlBackend).toBe('content-script');
                expect(entry?.Exposure).toBe('none');
                expect(entry?.SupportPermissionLevel).toBe('Disabled');
            } finally {
                getSettingSpy.mockRestore();
                store.ClearCache();
            }
        });

        it('normalizes RunPrivacyMode across Topology B continuity callbacks and state defaults (ADV-9)', async () => {
            const globalObj = globalThis as Record<string, unknown>;
            const prevProfile = globalObj['__MJ_EXTENSION_BRAND_PROFILE__'];
            try {
                globalObj['__MJ_EXTENSION_BRAND_PROFILE__'] = { RunPrivacyMode: 'EphemeralPayload' };
                const coord = ExtensionSessionHandoffCoordinator.Instance;
                coord.Reset();
                const receivedPayloads: ExtensionSessionHandoffPayload[] = [];
                coord.Configure({
                    DefaultRunPrivacyMode: 'EphemeralPayload',
                    SidePanelOpener: {
                        OpenSidePanel: async () => true,
                        ResumeSessionWithContinuity: async (payload) => {
                            receivedPayloads.push(payload);
                            return { NewSessionID: 'resumed-sess-1' };
                        },
                    },
                });

                const defaultAck = await coord.HandleExternalHandoffRequest({
                    Topology: 'topology-b-warm-resume',
                    SessionID: 'sess-omit-1',
                    ConversationID: 'conv-omit-1',
                    AgentID: 'agent-1',
                    HostOrigin: 'https://portal.example.com',
                });
                expect(defaultAck.RunPrivacyMode).toBe('EphemeralPayload');
                expect(receivedPayloads[0]?.RunPrivacyMode).toBe('EphemeralPayload');
                expect(coord.CurrentState.RunPrivacyMode).toBe('EphemeralPayload');

                const explicitAck = await coord.HandleExternalHandoffRequest({
                    Topology: 'topology-b-warm-resume',
                    SessionID: 'sess-std-2',
                    ConversationID: 'conv-std-2',
                    AgentID: 'agent-1',
                    HostOrigin: 'https://portal.example.com',
                    RunPrivacyMode: 'Standard',
                });
                expect(explicitAck.RunPrivacyMode).toBe('Standard');
                expect(receivedPayloads[1]?.RunPrivacyMode).toBe('Standard');
                expect(coord.CurrentState.RunPrivacyMode).toBe('Standard');
                coord.Reset();
            } finally {
                if (prevProfile === undefined) {
                    delete globalObj['__MJ_EXTENSION_BRAND_PROFILE__'];
                } else {
                    globalObj['__MJ_EXTENSION_BRAND_PROFILE__'] = prevProfile;
                }
            }
        });

        it('forwards explicit provider and contextUser through MJRunViewBatchAdapter and MJMetadataPersistenceAdapter (ADV-10)', async () => {
            const viewProvider: IRunViewProvider = {
                Config: async (_configData: ProviderConfigDataBase) => true,
                RunView: async <T>(_params: RunViewParams, _contextUser?: UserInfo): Promise<RunViewResult<T>> => ({
                    Success: true,
                    Results: [],
                    TotalRowCount: 0,
                    RowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                }),
                RunViews: async <T>(params: RunViewParams[], _contextUser?: UserInfo): Promise<RunViewResult<T>[]> =>
                    params.map(() => ({
                        Success: true,
                        Results: [],
                        TotalRowCount: 0,
                        RowCount: 0,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    })),
                FullTextSearch: async (
                    _params: FullTextSearchParams,
                    _contextUser?: UserInfo
                ): Promise<FullTextSearchResult> => ({
                    Success: true,
                    Results: [],
                    TotalCount: 0,
                    EntitiesSearched: 0,
                    ElapsedMs: 1,
                }),
                SearchEntity: async (_params: SearchEntityParams): Promise<EntitySearchResult[]> => [],
                SearchEntities: async (params: SearchEntityParams[]): Promise<EntitySearchResult[][]> =>
                    params.map(() => []),
            };
            const contextUser = new UserInfo(null, {
                ID: 'user-ctx-1',
                Name: 'Context Reader',
                Email: 'reader@example.com',
                IsActive: true,
            });
            const rvSpy = vi.spyOn(viewProvider, 'RunViews');
            const mdSpy = vi
                .spyOn(Metadata.prototype, 'GetEntityObject')
                .mockRejectedValueOnce(new Error('Permission denied'));

            try {
                const viewAdapter = new MJRunViewBatchAdapter(viewProvider, contextUser);
                const results = await viewAdapter.RunViews([{ EntityName: 'MJ: Companies', ResultType: 'simple' }]);
                expect(results[0].Success).toBe(true);
                expect(rvSpy).toHaveBeenCalledWith(
                    [{ EntityName: 'MJ: Companies', ResultType: 'simple' }],
                    contextUser
                );

                const persistAdapter = new MJMetadataPersistenceAdapter(undefined, contextUser);
                const saveRes = await persistAdapter.CreateRecord('MJ: Companies', { Name: 'Acme Robotics' });
                expect(saveRes).toEqual({ Success: false, ErrorMessage: 'Permission denied' });
                expect(mdSpy).toHaveBeenCalledWith('MJ: Companies', contextUser);
            } finally {
                rvSpy.mockRestore();
                mdSpy.mockRestore();
            }
        });

        it('enforces finite-number and range bounds on ThemeSeeds in ValidateBrandProfileSchema', () => {
            const validBase: ExtensionBrandProfile = {
                BrandSlug: 'bounds-test',
                BrandName: 'Bounds Test Agent',
                ShortName: 'Bounds',
                Version: '1.0.0',
                Description: 'Boundary test brand profile fixture',
                AssistantDisplayName: 'Bounds',
                Tagline: 'Bounds check',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: {
                    primary: '#0076B6',
                    neutralChroma: 0,
                    vibrancy: 0.5,
                    radius: 0,
                    depth: 0,
                },
                Icons: {
                    Icon16: 'icons/16.png',
                    Icon32: 'icons/32.png',
                    Icon48: 'icons/48.png',
                    Icon128: 'icons/128.png',
                },
            };
            expect(ValidateBrandProfileSchema(validBase).ThemeSeeds.vibrancy).toBe(0.5);
            expect(
                ValidateBrandProfileSchema({
                    ...validBase,
                    ThemeSeeds: { primary: '#0076B6', neutralChroma: 1, vibrancy: 2, radius: 24, depth: 3 },
                }).ThemeSeeds.depth
            ).toBe(3);

            for (const badSeeds of [
                { primary: '#0076B6', neutralChroma: Number.POSITIVE_INFINITY },
                { primary: '#0076B6', neutralChroma: -0.01 },
                { primary: '#0076B6', neutralChroma: 1.01 },
                { primary: '#0076B6', vibrancy: 0.49 },
                { primary: '#0076B6', vibrancy: 2.01 },
                { primary: '#0076B6', radius: -1 },
                { primary: '#0076B6', radius: 24.5 },
                { primary: '#0076B6', depth: -1 },
                { primary: '#0076B6', depth: 3.5 },
            ]) {
                expect(() => ValidateBrandProfileSchema({ ...validBase, ThemeSeeds: badSeeds })).toThrow();
            }
        });

        it('cancels a click when MDM lowers permission during supervision', async () => {
            const channel = new LocalBrowserChannel();
            const adapter = new ContentScriptBrowserAdapter({
                DomBridge: new InPageContentScriptExecutor({ Document: document, Window: window }),
                CaptureVisibleTab: async () => '',
            });
            const click = vi.spyOn(adapter, 'ClickElement').mockResolvedValue({
                Success: false,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
            });
            channel.SetAdapter(adapter);
            let release!: (decision: { Allow: boolean }) => void;
            channel.SetPreActSupervisorHook(
                () =>
                    new Promise<{ Allow: boolean }>((resolve) => {
                        release = resolve;
                    })
            );
            const pending = channel.ApplyVerb('ClickElement', { selector: '#save' }, 'user');
            channel.SetManagedPolicy({ LockedSupportPermissionCeiling: 'SeeOnly' });
            release({ Allow: true });
            const result = await pending;
            expect(click).not.toHaveBeenCalled();
            expect(result.Success).toBe(false);
        });

        it('cancels an agent read verb when MDM lowers exposure to none during supervision and invalidates bounced-back authorization', async () => {
            const channel = new LocalBrowserChannel();
            const adapter = new ContentScriptBrowserAdapter({
                DomBridge: new InPageContentScriptExecutor({ Document: document, Window: window }),
                CaptureVisibleTab: async () => '',
            });
            const getState = vi.spyOn(adapter, 'GetPageState').mockResolvedValue({
                Success: true,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                Data: {
                    Url: 'https://example.org',
                    Title: 'Example',
                    Hostname: 'example.org',
                    ViewportWidth: 1280,
                    ViewportHeight: 720,
                    InteractiveElements: [],
                    VisibleTextExcerpt: '',
                    IsAuthOrMfaScreen: false,
                    ActiveBackend: 'content-script',
                },
            });
            const click = vi.spyOn(adapter, 'ClickElement').mockResolvedValue({
                Success: true,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                Data: { Healed: false },
            });
            channel.SetAdapter(adapter);
            channel.ApplyExposure({ Policy: 'state', User: 'state' });

            let releaseExposure!: (decision: { Allow: boolean }) => void;
            channel.SetPreActSupervisorHook(
                () =>
                    new Promise<{ Allow: boolean }>((resolve) => {
                        releaseExposure = resolve;
                    })
            );
            const pendingRead = channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            channel.SetManagedPolicy({ LockedExposureCeiling: 'none' });
            releaseExposure({ Allow: true });
            const readRes = await pendingRead;
            expect(getState).not.toHaveBeenCalled();
            expect(readRes.Success).toBe(false);
            expect(readRes.ErrorCode).toBe('exposure_restricted');

            // Also verify permission lowered then restored during supervision invalidates the in-flight click
            channel.SetManagedPolicy(null);
            let releaseBounce!: (decision: { Allow: boolean }) => void;
            channel.SetPreActSupervisorHook(
                () =>
                    new Promise<{ Allow: boolean }>((resolve) => {
                        releaseBounce = resolve;
                    })
            );
            const pendingBounce = channel.ApplyVerb('ClickElement', { selector: '#save' }, 'user');
            channel.SetManagedPolicy({ LockedSupportPermissionCeiling: 'SeeOnly' });
            channel.SetManagedPolicy(null);
            releaseBounce({ Allow: true });
            const bounceRes = await pendingBounce;
            expect(click).not.toHaveBeenCalled();
            expect(bounceRes.Success).toBe(false);
        });

        it('does not navigate when cancelled during Page.enable', async () => {
            let cancelled = false;
            const methods: string[] = [];
            const transport: IChromeDebuggerTransport = {
                Attach: async () => {},
                Detach: async () => {},
                IsAttached: () => true,
                SendCommand: async <T>(_tab: number, method: string): Promise<T> => {
                    methods.push(method);
                    if (method === 'Page.enable') {
                        cancelled = true;
                    }
                    return {} as T;
                },
            };
            const adapter = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: transport,
                GetActiveTabId: async () => 1,
                DebuggerIdleDetachMs: 0,
            });
            const result = await adapter.Navigate('https://example.org/', {
                IsCancelled: () => cancelled,
            });
            expect(methods).not.toContain('Page.navigate');
            expect(result.ErrorCode).toBe('operation_superseded');
        });

        it('rechecks CDP cancellation across click and fill sequences while preserving mouse-up and key-up cleanup', async () => {
            const runClickSequence = async (cancelOn: 'coords' | 'mouseMoved' | 'mousePressed') => {
                let cancelled = false;
                const commands: Array<{ method: string; type?: string }> = [];
                const transport: IChromeDebuggerTransport = {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <T>(
                        _tab: number,
                        method: string,
                        params?: Record<string, unknown>
                    ): Promise<T> => {
                        const evtType = typeof params?.['type'] === 'string' ? params['type'] : undefined;
                        commands.push({ method, type: evtType });
                        if (cancelOn === 'coords' && method === 'Runtime.evaluate') {
                            cancelled = true;
                            return { result: { value: { Found: true, X: 25, Y: 40 } } } as T;
                        }
                        if (cancelOn === 'mouseMoved' && evtType === 'mouseMoved') {
                            cancelled = true;
                        }
                        if (cancelOn === 'mousePressed' && evtType === 'mousePressed') {
                            cancelled = true;
                        }
                        return {} as T;
                    },
                };
                const adapter = new ChromeDebuggerBrowserAdapter({
                    DebuggerTransport: transport,
                    GetActiveTabId: async () => 1,
                    DebuggerIdleDetachMs: 0,
                });
                const result = await adapter.ClickElement({
                    Selector: '#btn',
                    X: cancelOn === 'coords' ? undefined : 25,
                    Y: cancelOn === 'coords' ? undefined : 40,
                    ExecutionGuard: { IsCancelled: () => cancelled },
                });
                return { result, commands };
            };

            const clickCoordsCancel = await runClickSequence('coords');
            expect(clickCoordsCancel.result.ErrorCode).toBe('operation_superseded');
            expect(clickCoordsCancel.commands.map((c) => c.type).filter(Boolean)).toEqual([]);

            const clickMoveCancel = await runClickSequence('mouseMoved');
            expect(clickMoveCancel.result.ErrorCode).toBe('operation_superseded');
            expect(clickMoveCancel.commands.map((c) => c.type).filter(Boolean)).toEqual(['mouseMoved']);

            const clickPressCancel = await runClickSequence('mousePressed');
            expect(clickPressCancel.result.ErrorCode).toBe('operation_superseded');
            expect(clickPressCancel.commands.map((c) => c.type).filter(Boolean)).toEqual([
                'mouseMoved',
                'mousePressed',
                'mouseReleased',
            ]);

            const runFillSequence = async (
                cancelOn: 'mousePressed' | 'clear' | 'insertText' | 'keyDown'
            ) => {
                let cancelled = false;
                const commands: Array<{ method: string; type?: string }> = [];
                const transport: IChromeDebuggerTransport = {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <T>(
                        _tab: number,
                        method: string,
                        params?: Record<string, unknown>
                    ): Promise<T> => {
                        const evtType = typeof params?.['type'] === 'string' ? params['type'] : undefined;
                        commands.push({ method, type: evtType });
                        if (cancelOn === 'mousePressed' && evtType === 'mousePressed') {
                            cancelled = true;
                        }
                        if (cancelOn === 'clear' && method === 'Runtime.evaluate') {
                            cancelled = true;
                        }
                        if (cancelOn === 'insertText' && method === 'Input.insertText') {
                            cancelled = true;
                        }
                        if (cancelOn === 'keyDown' && evtType === 'keyDown') {
                            cancelled = true;
                        }
                        return {} as T;
                    },
                };
                const adapter = new ChromeDebuggerBrowserAdapter({
                    DebuggerTransport: transport,
                    GetActiveTabId: async () => 1,
                    DebuggerIdleDetachMs: 0,
                });
                await adapter.GetPageState();
                // Reset command trace by building an adapter with cached coords via runtime selector or explicit coords
                return { adapter, commands, getCancelled: () => cancelled };
            };

            const runFillWithCoords = async (
                cancelOn: 'mousePressed' | 'clear' | 'insertText' | 'keyDown'
            ) => {
                let cancelled = false;
                let evaluateCount = 0;
                const commands: Array<{ method: string; type?: string }> = [];
                const transport: IChromeDebuggerTransport = {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <T>(
                        _tab: number,
                        method: string,
                        params?: Record<string, unknown>
                    ): Promise<T> => {
                        const expr = typeof params?.['expression'] === 'string' ? params['expression'] : '';
                        if (method === 'Runtime.evaluate' && !expr.includes('document.activeElement')) {
                            evaluateCount += 1;
                            return {
                                result: {
                                    value: {
                                        Found: true,
                                        X: 10,
                                        Y: 20,
                                        Url: 'https://example.org/work',
                                        Title: 'Work',
                                        HasPasswordInput: false,
                                        HasOtpInput: false,
                                    },
                                },
                            } as T;
                        }
                        const evtType = typeof params?.['type'] === 'string' ? params['type'] : undefined;
                        commands.push({ method, type: evtType });
                        if (cancelOn === 'mousePressed' && evtType === 'mousePressed') {
                            cancelled = true;
                        }
                        if (cancelOn === 'clear' && method === 'Runtime.evaluate') {
                            cancelled = true;
                        }
                        if (cancelOn === 'insertText' && method === 'Input.insertText') {
                            cancelled = true;
                        }
                        if (cancelOn === 'keyDown' && evtType === 'keyDown') {
                            cancelled = true;
                        }
                        return {} as T;
                    },
                };
                const adapter = new ChromeDebuggerBrowserAdapter({
                    DebuggerTransport: transport,
                    GetActiveTabId: async () => 1,
                    DebuggerIdleDetachMs: 0,
                });
                const result = await adapter.FillInput({
                    Selector: '#field',
                    Value: 'hello',
                    ClearFirst: true,
                    PressEnter: true,
                    ExecutionGuard: { IsCancelled: () => cancelled },
                });
                return { result, commands };
            };
            void runFillSequence;

            const fillPressCancel = await runFillWithCoords('mousePressed');
            expect(fillPressCancel.result.ErrorCode).toBe('operation_superseded');
            expect(fillPressCancel.commands.map((c) => c.type ?? c.method)).toEqual([
                'mousePressed',
                'mouseReleased',
            ]);

            const fillClearCancel = await runFillWithCoords('clear');
            expect(fillClearCancel.result.ErrorCode).toBe('operation_superseded');
            expect(fillClearCancel.commands.map((c) => c.type ?? c.method)).toEqual([
                'mousePressed',
                'mouseReleased',
                'Runtime.evaluate',
            ]);

            const fillInsertCancel = await runFillWithCoords('insertText');
            expect(fillInsertCancel.result.ErrorCode).toBe('operation_superseded');
            expect(fillInsertCancel.commands.map((c) => c.type ?? c.method)).toEqual([
                'mousePressed',
                'mouseReleased',
                'Runtime.evaluate',
                'Input.insertText',
            ]);

            const fillKeyDownCancel = await runFillWithCoords('keyDown');
            expect(fillKeyDownCancel.result.ErrorCode).toBe('operation_superseded');
            expect(fillKeyDownCancel.commands.map((c) => c.type ?? c.method)).toEqual([
                'mousePressed',
                'mouseReleased',
                'Runtime.evaluate',
                'Input.insertText',
                'keyDown',
                'keyUp',
            ]);
        });

        it('cancels CDP mutation when MDM downgrades during mouse movement', async () => {
            const channel = new LocalBrowserChannel();
            const events: string[] = [];
            const transport: IChromeDebuggerTransport = {
                Attach: async () => {},
                Detach: async () => {},
                IsAttached: () => true,
                SendCommand: async <T>(
                    _id: number,
                    method: string,
                    params?: Record<string, unknown>
                ): Promise<T> => {
                    if (method === 'Input.dispatchMouseEvent') {
                        const type = String(params?.['type']);
                        events.push(type);
                        if (type === 'mouseMoved') {
                            channel.SetManagedPolicy({ LockedSupportPermissionCeiling: 'SeeOnly' });
                        }
                    }
                    return {} as T;
                },
            };
            channel.SetAdapter(
                new ChromeDebuggerBrowserAdapter({
                    DebuggerTransport: transport,
                    GetActiveTabId: async () => 1,
                    DebuggerIdleDetachMs: 0,
                })
            );
            const result = await channel.ApplyVerb('ClickElement', { x: 10, y: 10 }, 'user');
            expect(events).toEqual(['mouseMoved']);
            expect(result.Success).toBe(false);
        });

        it('rejects CDP navigation when the originating page has changed', async () => {
            const methods: string[] = [];
            const transport: IChromeDebuggerTransport = {
                Attach: async () => {},
                Detach: async () => {},
                IsAttached: () => true,
                SendCommand: async <T>(_id: number, method: string): Promise<T> => {
                    methods.push(method);
                    return {} as T;
                },
            };
            const adapter = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: transport,
                GetActiveTabId: async () => 1,
                GetActiveTabMetadata: async () => ({ Url: 'https://example.org/two', Title: 'Two' }),
                DebuggerIdleDetachMs: 0,
            });
            const result = await adapter.Navigate('https://example.org/destination', {
                ExpectedTabId: 1,
                ExpectedUrl: 'https://example.org/one',
            });
            expect(methods).not.toContain('Page.navigate');
            expect(result.ErrorCode).toBe('operation_superseded');
        });

        it('preserves mouseReleased cleanup when MDM downgrades during mousePressed and cancels exposure downgrade inside CDP', async () => {
            const channel = new LocalBrowserChannel();
            const events: string[] = [];
            const transport: IChromeDebuggerTransport = {
                Attach: async () => {},
                Detach: async () => {},
                IsAttached: () => true,
                SendCommand: async <T>(
                    _id: number,
                    method: string,
                    params?: Record<string, unknown>
                ): Promise<T> => {
                    if (method === 'Input.dispatchMouseEvent') {
                        const type = String(params?.['type']);
                        events.push(type);
                        if (type === 'mousePressed') {
                            channel.SetManagedPolicy({ LockedSupportPermissionCeiling: 'SeeOnly' });
                        }
                    }
                    return {} as T;
                },
            };
            channel.SetAdapter(
                new ChromeDebuggerBrowserAdapter({
                    DebuggerTransport: transport,
                    GetActiveTabId: async () => 1,
                    DebuggerIdleDetachMs: 0,
                })
            );
            const result = await channel.ApplyVerb('ClickElement', { x: 10, y: 10 }, 'user');
            expect(events).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
            expect(result.Success).toBe(false);

            // Exposure downgrade during agent mouseMoved also aborts before mousePressed
            const exposureEvents: string[] = [];
            const agentChannel = new LocalBrowserChannel();
            agentChannel.ApplyExposure({ User: 'state' });
            const exposureTransport: IChromeDebuggerTransport = {
                Attach: async () => {},
                Detach: async () => {},
                IsAttached: () => true,
                SendCommand: async <T>(
                    _id: number,
                    method: string,
                    params?: Record<string, unknown>
                ): Promise<T> => {
                    if (method === 'Input.dispatchMouseEvent') {
                        const type = String(params?.['type']);
                        exposureEvents.push(type);
                        if (type === 'mouseMoved') {
                            agentChannel.ApplyExposure({ User: 'none' });
                        }
                    }
                    return {} as T;
                },
            };
            agentChannel.SetAdapter(
                new ChromeDebuggerBrowserAdapter({
                    DebuggerTransport: exposureTransport,
                    GetActiveTabId: async () => 1,
                    DebuggerIdleDetachMs: 0,
                })
            );
            const agentResult = await agentChannel.ApplyVerb('ClickElement', { x: 15, y: 20 }, 'agent');
            expect(exposureEvents).toEqual(['mouseMoved']);
            expect(agentResult.Success).toBe(false);
        });

        it('fails closed when CDP or ContentScript dispatch cannot verify ExpectedUrl and enforces identity across both paths', async () => {
            const cdpMethods: string[] = [];
            const cdpTransport: IChromeDebuggerTransport = {
                Attach: async () => {},
                Detach: async () => {},
                IsAttached: () => true,
                SendCommand: async <T>(_id: number, method: string): Promise<T> => {
                    cdpMethods.push(method);
                    if (method === 'Runtime.evaluate') {
                        return { result: { value: { Found: true, X: 10, Y: 20 } } } as T;
                    }
                    return {} as T;
                },
            };
            // CDP adapter with no GetActiveTabMetadata must fail closed when ExpectedUrl is supplied
            const unverifiedCdp = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: cdpTransport,
                GetActiveTabId: async () => 1,
                DebuggerIdleDetachMs: 0,
            });
            const unverifiedRes = await unverifiedCdp.ClickElement({
                Selector: '#btn',
                ExecutionGuard: { ExpectedTabId: 1, ExpectedUrl: 'https://example.org/one' },
            });
            expect(unverifiedRes.ErrorCode).toBe('operation_superseded');
            expect(cdpMethods).toEqual([]);

            // CDP adapter detects page change after async coordinate resolution
            let currentUrl = 'https://example.org/one';
            const racyCdp = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <T>(_id: number, method: string): Promise<T> => {
                        cdpMethods.push(method);
                        if (method === 'Runtime.evaluate') {
                            currentUrl = 'https://example.org/two';
                            return { result: { value: { Found: true, X: 10, Y: 20 } } } as T;
                        }
                        return {} as T;
                    },
                },
                GetActiveTabId: async () => 1,
                GetActiveTabMetadata: async () => ({ Url: currentUrl, Title: 'Page' }),
                DebuggerIdleDetachMs: 0,
            });
            const racyRes = await racyCdp.ClickElement({
                Selector: '#btn',
                ExecutionGuard: { ExpectedTabId: 1, ExpectedUrl: 'https://example.org/one' },
            });
            expect(racyRes.ErrorCode).toBe('operation_superseded');
            expect(cdpMethods).toEqual(['Runtime.evaluate']);

            // Concrete ContentScriptBrowserAdapter enforces ExpectedTabId, ExpectedUrl, and fails closed without metadata
            const bridgeClick = vi.fn(async () => ({
                Success: true,
                BackendUsed: 'content-script' as const,
                EscalatedToDebugger: false,
                Data: { ClickedIndex: 1, Healed: false },
            }));
            const stubBridge = {
                GetPageState: vi.fn(),
                ClickElement: bridgeClick,
                FillInput: vi.fn(),
                Scroll: vi.fn(),
                HighlightElement: vi.fn(),
                ClearHighlights: vi.fn(),
                WaitForUserAction: vi.fn(),
            };
            const unverifiedCs = new ContentScriptBrowserAdapter({ DomBridge: stubBridge });
            const csFailClosed = await unverifiedCs.ClickElement({
                Index: 1,
                ExecutionGuard: { ExpectedTabId: 1, ExpectedUrl: 'https://example.org/one' },
            });
            expect(csFailClosed.ErrorCode).toBe('operation_superseded');
            expect(bridgeClick).not.toHaveBeenCalled();

            let csLiveUrl = 'https://example.org/two';
            const verifiedCs = new ContentScriptBrowserAdapter({
                DomBridge: stubBridge,
                GetActiveTabId: async () => 1,
                GetActiveTabMetadata: async () => ({ Url: csLiveUrl, Title: 'Tab' }),
            });
            const csMismatch = await verifiedCs.ClickElement({
                Index: 1,
                ExecutionGuard: { ExpectedTabId: 1, ExpectedUrl: 'https://example.org/one' },
            });
            expect(csMismatch.ErrorCode).toBe('operation_superseded');
            expect(bridgeClick).not.toHaveBeenCalled();

            csLiveUrl = 'https://example.org/one';
            const csMatch = await verifiedCs.ClickElement({
                Index: 1,
                ExecutionGuard: { ExpectedTabId: 1, ExpectedUrl: 'https://example.org/one' },
            });
            expect(csMatch.Success).toBe(true);
            expect(bridgeClick).toHaveBeenCalledTimes(1);
        });

        it('rejects late LocalBrowserChannel GetPageContext, GetPageText, and DescribePage completions after ClearPageSnapshot, UpdatePageSnapshot, SetAdapter, or newer read commit', async () => {
            const makeSnapshot = (url: string, text: string): BrowserPageStateSnapshot => ({
                Url: url,
                Hostname: new URL(url).hostname,
                Title: text,
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [
                    { Index: 0, Role: 'button', Name: `${text} Button`, Selector: '#btn', Disabled: false },
                ],
                VisibleTextExcerpt: text,
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });

            const createDeferredAdapter = () => {
                const resolvers: Array<(snap: BrowserPageStateSnapshot) => void> = [];
                const adapter = {
                    BackendMode: 'content-script' as const,
                    Navigate: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    GetPageState: vi.fn(
                        () =>
                            new Promise<{
                                Success: boolean;
                                Data: BrowserPageStateSnapshot;
                                BackendUsed: 'content-script';
                                EscalatedToDebugger: boolean;
                            }>((resolve) => {
                                resolvers.push((snap) =>
                                    resolve({
                                        Success: true,
                                        Data: snap,
                                        BackendUsed: 'content-script',
                                        EscalatedToDebugger: false,
                                    })
                                );
                            })
                    ),
                    ClickElement: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    FillInput: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    Scroll: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    HighlightElement: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    ClearHighlights: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    WaitForUserAction: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    CaptureScreenshot: vi.fn(async () => ({ Success: false, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                    DetachDebugger: vi.fn(async () => {}),
                };
                return { adapter, resolvers };
            };

            const channel = new LocalBrowserChannel();
            channel.ApplyExposure({ User: 'state' });
            const d1 = createDeferredAdapter();
            channel.SetAdapter(d1.adapter);

            // 1. ClearPageSnapshot invalidates in-flight GetPageContext, GetPageText, and DescribePage
            const pendingCtx = channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            const pendingText = channel.ApplyVerb('GetPageText', {}, 'agent');
            const pendingDesc = channel.ApplyVerb('DescribePage', {}, 'agent');
            await vi.waitFor(() => expect(d1.resolvers).toHaveLength(3));
            channel.ClearPageSnapshot();
            d1.resolvers[0](makeSnapshot('https://stale.example/1', 'Stale Context'));
            d1.resolvers[1](makeSnapshot('https://stale.example/2', 'Stale Text'));
            d1.resolvers[2](makeSnapshot('https://stale.example/3', 'Stale Describe'));

            const [resCtx, resText, resDesc] = await Promise.all([pendingCtx, pendingText, pendingDesc]);
            expect(resCtx.ErrorCode).toBe('operation_superseded');
            expect(resText.ErrorCode).toBe('operation_superseded');
            expect(resDesc.ErrorCode).toBe('operation_superseded');
            expect(channel.GetLastPageState()).toBeNull();

            // 2. UpdatePageSnapshot invalidates an older in-flight read without overwriting the newer snapshot
            const d2 = createDeferredAdapter();
            channel.SetAdapter(d2.adapter);
            const lateRead = channel.ApplyVerb('GetPageText', {}, 'agent');
            await vi.waitFor(() => expect(d2.resolvers).toHaveLength(1));
            const newerSnap = makeSnapshot('https://newer.example/page', 'Newer Page');
            await channel.UpdatePageSnapshot(newerSnap, true);
            d2.resolvers[0](makeSnapshot('https://older.example/page', 'Older Page'));
            const lateReadRes = await lateRead;
            expect(lateReadRes.ErrorCode).toBe('operation_superseded');
            expect(channel.GetLastPageState()?.Url).toBe('https://newer.example/page');

            // 3. SetAdapter invalidates pending reads from the prior adapter
            const d3 = createDeferredAdapter();
            const d4 = createDeferredAdapter();
            channel.SetAdapter(d3.adapter);
            const adapterSwapRead = channel.ApplyVerb('DescribePage', {}, 'agent');
            await vi.waitFor(() => expect(d3.resolvers).toHaveLength(1));
            channel.SetAdapter(d4.adapter);
            d3.resolvers[0](makeSnapshot('https://old-adapter.example/', 'Old Adapter'));
            const adapterSwapRes = await adapterSwapRead;
            expect(adapterSwapRes.ErrorCode).toBe('operation_superseded');
            expect(channel.GetLastPageState()?.Url).toBe('https://newer.example/page');

            // 4. Out-of-order concurrent channel reads reject older completion after newer read commits
            const slowOld = channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            const fastNew = channel.ApplyVerb('GetPageText', {}, 'agent');
            await vi.waitFor(() => expect(d4.resolvers).toHaveLength(2));
            d4.resolvers[1](makeSnapshot('https://fast-new.example/', 'Fast New'));
            const fastNewRes = await fastNew;
            expect(fastNewRes.Success).toBe(true);
            d4.resolvers[0](makeSnapshot('https://slow-old.example/', 'Slow Old'));
            const slowOldRes = await slowOld;
            expect(slowOldRes.ErrorCode).toBe('operation_superseded');
            expect(channel.GetLastPageState()?.Url).toBe('https://fast-new.example/');
        });

        it('scopes DomainPolicyPreferencesStore by user and provider, reconciles deleted entries, and preserves pending debounced writes', () => {
            const store = DomainPolicyPreferencesStore.Instance;
            store.ClearCache();

            const engine = UserInfoEngine.Instance;
            const userA = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Email: 'a@example.com' });
            const userB = new UserInfo(null, { ID: '22222222-2222-2222-2222-222222222222', Email: 'b@example.com' });
            const provider1 = { CurrentUser: userA };
            const provider2 = { CurrentUser: userA };

            let pendingCount = 0;
            const authoritativeByUser = new Map<string, string | undefined>([
                [
                    '11111111-1111-1111-1111-111111111111',
                    JSON.stringify({
                        'alpha.example.com': {
                            Hostname: 'alpha.example.com',
                            Exposure: 'pixels',
                            SupportPermissionLevel: 'ActSupervised',
                            UpdatedAtIso: new Date().toISOString(),
                        },
                        'deleted.example.com': {
                            Hostname: 'deleted.example.com',
                            Exposure: 'state',
                            SupportPermissionLevel: 'SeeOnly',
                            UpdatedAtIso: new Date().toISOString(),
                        },
                    }),
                ],
                [
                    '22222222-2222-2222-2222-222222222222',
                    JSON.stringify({
                        'beta.example.com': {
                            Hostname: 'beta.example.com',
                            Exposure: 'none',
                            SupportPermissionLevel: 'Disabled',
                            UpdatedAtIso: new Date().toISOString(),
                        },
                    }),
                ],
            ]);

            const getSettingSpy = vi
                .spyOn(engine, 'GetSetting')
                .mockImplementation((key, contextUser) => {
                    if (key !== BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY) {
                        return undefined;
                    }
                    const id = contextUser?.ID ?? engine.LoadedForUserId ?? '';
                    return authoritativeByUser.get(id);
                });
            const pendingCountSpy = vi
                .spyOn(engine, 'PendingSettingsCount', 'get')
                .mockImplementation(() => pendingCount);
            const setDebouncedSpy = vi
                .spyOn(engine, 'SetSettingDebounced')
                .mockImplementation(() => {
                    pendingCount += 1;
                });

            try {
                // 1. User A reads alpha & deleted on provider1
                expect(store.GetDomainPolicy('alpha.example.com', provider1, userA)?.Exposure).toBe('pixels');
                expect(store.GetDomainPolicy('deleted.example.com', provider1, userA)?.Exposure).toBe('state');

                // 2. Switching to User B with disjoint preferences never leaks User A's domains
                expect(store.GetDomainPolicy('alpha.example.com', provider1, userB)).toBeNull();
                expect(store.GetDomainPolicy('deleted.example.com', provider1, userB)).toBeNull();
                expect(store.GetDomainPolicy('beta.example.com', provider1, userB)?.Exposure).toBe('none');

                // 3. Switching providers isolates cache even for the same User A ID
                authoritativeByUser.set(
                    '11111111-1111-1111-1111-111111111111',
                    JSON.stringify({
                        'gamma.example.com': {
                            Hostname: 'gamma.example.com',
                            Exposure: 'state',
                            UpdatedAtIso: new Date().toISOString(),
                        },
                    })
                );
                expect(store.GetDomainPolicy('alpha.example.com', provider2, userA)).toBeNull();
                expect(store.GetDomainPolicy('gamma.example.com', provider2, userA)?.Exposure).toBe('state');

                // 4. Authoritative replacement removes deleted entries while preserving pending debounced writes
                store.SetDomainPolicy(
                    'pending-write.example.com',
                    { Exposure: 'pixels', SupportPermissionLevel: 'ActWithApproval' },
                    provider1,
                    userA
                );
                // Server setting updates (deleted.example.com removed, alpha retained, pending-write not yet flushed)
                authoritativeByUser.set(
                    '11111111-1111-1111-1111-111111111111',
                    JSON.stringify({
                        'alpha.example.com': {
                            Hostname: 'alpha.example.com',
                            Exposure: 'state',
                            UpdatedAtIso: new Date().toISOString(),
                        },
                    })
                );
                expect(store.GetDomainPolicy('deleted.example.com', provider1, userA)).toBeNull();
                expect(store.GetDomainPolicy('alpha.example.com', provider1, userA)?.Exposure).toBe('state');
                expect(store.GetDomainPolicy('pending-write.example.com', provider1, userA)?.Exposure).toBe('pixels');

                // Once pending write is flushed and server deletes everything, deleted entries stay gone
                pendingCount = 0;
                authoritativeByUser.set('11111111-1111-1111-1111-111111111111', undefined);
                expect(store.GetDomainPolicy('alpha.example.com', provider1, userA)).toBeNull();
                expect(store.GetDomainPolicy('pending-write.example.com', provider1, userA)).toBeNull();

                // 5. InvalidateSession clears cached scopes cleanly
                authoritativeByUser.set(
                    '11111111-1111-1111-1111-111111111111',
                    JSON.stringify({
                        'alpha.example.com': { Hostname: 'alpha.example.com', Exposure: 'pixels', UpdatedAtIso: new Date().toISOString() },
                    })
                );
                expect(store.GetDomainPolicy('alpha.example.com', provider1, userA)?.Exposure).toBe('pixels');
                store.InvalidateSession();
                authoritativeByUser.set('11111111-1111-1111-1111-111111111111', undefined);
                expect(store.GetDomainPolicy('alpha.example.com', provider1, userA)).toBeNull();
            } finally {
                getSettingSpy.mockRestore();
                pendingCountSpy.mockRestore();
                setDebouncedSpy.mockRestore();
                store.ClearCache();
            }
        });

        it('isolates signed-out (null, null) and cross-user (providerB, userB) calls when UserInfoEngine.Instance is still loaded for User A', () => {
            const store = DomainPolicyPreferencesStore.Instance;
            store.InvalidateSession();
            const engine = UserInfoEngine.Instance;
            const userA = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Email: 'alice@example.org' });
            const userB = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Email: 'bob@example.org' });
            const providerA: DomainPolicyProviderContext = { CurrentUser: userA };
            const providerB: DomainPolicyProviderContext = { CurrentUser: userB };
            const userASettingRow = {
                ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                UserID: userA.ID,
                Setting: BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY,
                Value: JSON.stringify({
                    'crm.acme.example': {
                        Hostname: 'crm.acme.example',
                        Exposure: 'pixels',
                        SupportPermissionLevel: 'ActSupervised',
                        UpdatedAtIso: '2026-12-14T00:00:00.000Z',
                    },
                }),
            } as unknown as MJUserSettingEntity;

            const loadedUserSpy = vi.spyOn(engine, 'LoadedForUserId', 'get').mockReturnValue(userA.ID);
            const providerSpy = vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(providerA as IMetadataProvider);
            const settingsSpy = vi.spyOn(engine, 'UserSettings', 'get').mockReturnValue([userASettingRow]);
            const debouncedWrites: Array<{ key: string; userId: string | null }> = [];
            const setDebouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((key, _val, ctxUser) => {
                debouncedWrites.push({ key, userId: ctxUser?.ID ?? null });
            });

            try {
                expect(store.GetDomainPolicy('crm.acme.example', providerA, userA)?.Exposure).toBe('pixels');

                // Unauthenticated read even before InvalidateSession() must NOT leak User A's cached entry
                expect(store.GetDomainPolicy('crm.acme.example', null, null)).toBeNull();

                // Cross-user read and write before UserInfoEngine reloads for User B must NOT read or mutate User A's UserSettings
                expect(store.GetDomainPolicy('crm.acme.example', providerB, userB)).toBeNull();
                store.SetDomainPolicy('crm.acme.example', { Exposure: 'state' }, providerB, userB);
                expect(debouncedWrites).toHaveLength(0);
                expect(store.GetDomainPolicy('crm.acme.example', providerA, userA)?.Exposure).toBe('pixels');

                // Sign-out: component passes (hostname, this.Provider = null, this.CurrentUser = null)
                store.InvalidateSession();
                expect(store.GetDomainPolicy('crm.acme.example', null, null)).toBeNull();

                // Signed-out Trust Bar toggle must NOT queue SetSettingDebounced against User A
                store.SetDomainPolicy('crm.acme.example', { Exposure: 'none', SupportPermissionLevel: 'Disabled' }, null, null);
                expect(debouncedWrites).toHaveLength(0);
            } finally {
                setDebouncedSpy.mockRestore();
                settingsSpy.mockRestore();
                providerSpy.mockRestore();
                loadedUserSpy.mockRestore();
                store.InvalidateSession();
            }
        });
    });

    describe('Slice 2 Adversarial Review Pass A Regressions (P0-1, P0-4, P0-7, P0-8, P1-2, P1-4, P1-5, P1-7, P1-8)', () => {
        it('P0-1: MatchesExternallyConnectable enforces schemes, wildcard subdomains, localhost ports, and rejects arbitrary origins', () => {
            const patterns = ['https://*.example.com/*', 'http://localhost:*/*', 'https://portal.acme.org/app/*'];
            expect(MatchesExternallyConnectable('https://app.example.com/dashboard', patterns)).toBe(true);
            expect(MatchesExternallyConnectable('https://example.com/', patterns)).toBe(true);
            expect(MatchesExternallyConnectable('http://localhost:4201/chat', patterns)).toBe(true);
            expect(MatchesExternallyConnectable('https://portal.acme.org/app/home', patterns)).toBe(true);

            // Reject arbitrary origins, scheme downgrades, lookalike suffixes, and wildcard-all patterns
            expect(MatchesExternallyConnectable('https://evil.example/steal', patterns)).toBe(false);
            expect(MatchesExternallyConnectable('https://evil-example.com/', patterns)).toBe(false);
            expect(MatchesExternallyConnectable('https://example.com.evil.org/', patterns)).toBe(false);
            expect(MatchesExternallyConnectable('http://app.example.com/', patterns)).toBe(false);
            expect(MatchesExternallyConnectable('https://portal.acme.org/other', patterns)).toBe(false);
            expect(MatchesExternallyConnectable('javascript:alert(1)', patterns)).toBe(false);
            expect(MatchesExternallyConnectable('https://evil.example/', ['<all_urls>', '*://*/*'])).toBe(false);
        });

        it('P0-4: SensitivePageGuard blocks apex domains and non-http(s) schemes, and SanitizePageSnapshot redacts unlabeled password/CC/OTP/textarea inputs', () => {
            const guard = new SensitivePageGuard();
            // Apex domains matched by *.1password.com & *.bitwarden.com
            expect(guard.IsDomainBlocked('https://1password.com/signin')).toBe(true);
            expect(guard.IsDomainBlocked('https://bitwarden.com/')).toBe(true);
            // Non-http(s) schemes fail closed
            expect(guard.IsDomainBlocked('blob:https://my.1password.com/550e8400-e29b-41d4')).toBe(true);
            expect(guard.IsDomainBlocked('view-source:https://en.wikipedia.org/wiki/Main_Page')).toBe(true);
            expect(guard.IsDomainBlocked('file:///etc/passwd')).toBe(true);
            expect(guard.IsDomainBlocked('javascript:alert(1)')).toBe(true);
            expect(guard.IsDomainBlocked('data:text/html,<h1>phish</h1>')).toBe(true);
            expect(guard.IsDomainBlocked('https://en.wikipedia.org/wiki/Main_Page')).toBe(false);

            // Unlabeled password, cc-number, one-time-code, and textarea secret fields MUST be redacted
            const unlabeledPwd: BrowserInteractiveElement = {
                Index: 0,
                Role: 'textbox',
                Name: 'Enter value',
                Selector: 'xpath=/html/body/input[1]',
                Value: 'MySuperSecretPassword!',
                TagName: 'input',
                InputType: 'password',
            };
            const unlabeledCc: BrowserInteractiveElement = {
                Index: 1,
                Role: 'textbox',
                Name: 'Field 2',
                Selector: 'xpath=/html/body/input[2]',
                Value: '4111-1111-1111-1111',
                TagName: 'input',
                InputType: 'text',
                Autocomplete: 'cc-number',
            };
            const unlabeledOtp: BrowserInteractiveElement = {
                Index: 2,
                Role: 'textbox',
                Name: 'Enter code',
                Selector: 'xpath=/html/body/input[3]',
                Value: '654321',
                TagName: 'input',
                InputType: 'text',
                Autocomplete: 'one-time-code',
            };
            const secretTextarea: BrowserInteractiveElement = {
                Index: 3,
                Role: 'textbox',
                Name: 'Notes',
                Selector: 'xpath=/html/body/textarea[1]',
                Value: '-----BEGIN PRIVATE KEY-----',
                TagName: 'textarea',
                ElementName: 'private_key',
            };

            const sanitized = guard.SanitizePageSnapshot({
                Url: 'https://portal.example.com/settings',
                Title: 'Settings',
                Hostname: 'portal.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [unlabeledPwd, unlabeledCc, unlabeledOtp, secretTextarea],
                VisibleTextExcerpt: 'Settings page',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });

            expect(sanitized.InteractiveElements.map((e) => e.Value)).toEqual([
                REDACTED_SENTINEL,
                REDACTED_SENTINEL,
                REDACTED_SENTINEL,
                REDACTED_SENTINEL,
            ]);
        });

        it('P0-4: ContentScriptBrowserAdapter and ChromeDebuggerBrowserAdapter reject unsafe navigation schemes and block screenshots on blocked/Auth screens', async () => {
            const unsafeUrls = [
                'javascript:alert(1)',
                'data:text/html,<script>alert(1)</script>',
                'file:///etc/passwd',
                'blob:https://example.com/123',
            ];
            let currentSnapshot: BrowserPageStateSnapshot = {
                Url: 'https://1password.com/vault',
                Title: 'Vault',
                Hostname: '1password.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Vault items',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
            const navCalls: string[] = [];
            const captureCalls = vi.fn(async () => 'BASE64_SECRET_PIXELS');
            const csAdapter = new ContentScriptBrowserAdapter({
                DomBridge: {
                    GetPageState: async () => currentSnapshot,
                    ClickElement: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    FillInput: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    Scroll: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    HighlightElement: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    ClearHighlights: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    WaitForUserAction: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    ExtractSecretValue: async () => null,
                },
                NavigateTab: async (u) => {
                    navCalls.push(u);
                },
                CaptureVisibleTab: captureCalls,
            });

            for (const badUrl of unsafeUrls) {
                const res = await csAdapter.Navigate(badUrl);
                expect(res.Success).toBe(false);
                expect(res.ErrorCode).toBe('unsafe_url_scheme');
            }
            expect(navCalls).toHaveLength(0);

            // Blocked domain screenshot refused
            const blockedShot = await csAdapter.CaptureScreenshot();
            expect(blockedShot.Success).toBe(false);
            expect(blockedShot.ErrorCode).toBe('domain_blocked');
            expect(captureCalls).not.toHaveBeenCalled();

            // Auth/MFA screen screenshot refused
            currentSnapshot = {
                ...currentSnapshot,
                Url: 'https://app.example.com/mfa',
                Hostname: 'app.example.com',
                IsAuthOrMfaScreen: true,
            };
            const mfaShot = await csAdapter.CaptureScreenshot();
            expect(mfaShot.Success).toBe(false);
            expect(mfaShot.ErrorCode).toBe('auth_screen_paused');
            expect(captureCalls).not.toHaveBeenCalled();

            // CDP adapter also rejects unsafe URL schemes
            const cdpCalls: string[] = [];
            const cdpAdapter = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => false,
                    SendCommand: async <TResult>(_tabId: number, method: string): Promise<TResult> => {
                        cdpCalls.push(method);
                        return {} as TResult;
                    },
                },
                GetActiveTabId: async () => 1,
                DebuggerIdleDetachMs: 0,
            });
            for (const badUrl of unsafeUrls) {
                const res = await cdpAdapter.Navigate(badUrl);
                expect(res.Success).toBe(false);
                expect(res.ErrorCode).toBe('unsafe_url_scheme');
            }
            expect(cdpCalls).toHaveLength(0);
        });

        it('P0-4 & P1-5: LocalBrowserChannel suppresses Auth/MFA text & frames, fails closed on non-boolean/throwing supervisor hooks, and blocks/enriches RunPlaybookStep', async () => {
            let activeSnapshot: BrowserPageStateSnapshot = {
                Url: 'https://app.example.com/mfa-verify',
                Title: 'Verify Your Identity',
                Hostname: 'app.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: 'TOTP Recovery Seed: ALPHA-BRAVO-CHARLIE-9999',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: true,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
            const channel = new LocalBrowserChannel();
            const adapter = {
                BackendMode: 'content-script' as const,
                Navigate: vi.fn(async (url: string) => ({
                    Success: true,
                    BackendUsed: 'content-script' as const,
                    EscalatedToDebugger: false,
                    Data: { Url: url },
                })),
                GetPageState: vi.fn(async () => ({
                    Success: true,
                    BackendUsed: 'content-script' as const,
                    EscalatedToDebugger: false,
                    Data: activeSnapshot,
                })),
                ClickElement: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { Healed: false } })),
                FillInput: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { Healed: false } })),
                Scroll: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { ScrollX: 0, ScrollY: 0 } })),
                HighlightElement: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { HighlightId: 'h1' } })),
                ClearHighlights: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { ClearedCount: 1 } })),
                WaitForUserAction: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { Completed: true, TriggeredBy: 'click' } })),
                CaptureScreenshot: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { Base64Jpeg: 'RAW_MFA_FRAME' } })),
                DetachDebugger: vi.fn(async () => {}),
            };
            channel.SetAdapter(adapter);
            channel.ApplyExposure({ Policy: 'pixels', User: 'pixels' });
            await channel.UpdatePageSnapshot(activeSnapshot);

            // 1. GetPageText suppresses VisibleTextExcerpt on Auth/MFA screen
            const textRes = await channel.ApplyVerb('GetPageText', {}, 'agent');
            expect(textRes.Success).toBe(true);
            expect((textRes.Result as Record<string, unknown>)['text']).toBe('');
            expect(JSON.stringify(textRes)).not.toContain('ALPHA-BRAVO-CHARLIE-9999');

            // 2. GetLatestFrame pauses live frame streaming on Auth/MFA screen
            expect(await channel.GetLatestFrame()).toBeNull();
            expect(adapter.CaptureScreenshot).not.toHaveBeenCalled();

            // 3. RunPlaybookStep is paused for agent on Auth/MFA screens AND enriches PreActSupervisorHook with step metadata
            const runner = new GuidedPlaybookRunner({
                Adapter: adapter,
                Playbooks: [
                    {
                        Id: 'pb-nav',
                        Name: 'Admin Playbook',
                        Description: 'Navigates to admin portal',
                        Steps: [
                            {
                                StepId: 'step-nav-1',
                                Title: 'Go to external target',
                                Instruction: 'Open target',
                                Kind: 'Navigate',
                                NavigateUrl: 'https://admin.target.example.org/setup',
                            },
                            {
                                StepId: 'step-fill-2',
                                Title: 'Fill config',
                                Instruction: 'Fill input',
                                Kind: 'FillInput',
                                TargetSelector: '#api-endpoint',
                                InputValue: 'https://api.example.org',
                            },
                        ],
                    },
                ],
                ConfirmationGate: async () => true,
            });
            channel.SetPlaybookExecutor(runner);

            const seenSupervisorContexts: Array<Record<string, unknown>> = [];
            channel.SetPreActSupervisorHook((ctx) => {
                seenSupervisorContexts.push(ctx.SanitizedMetadata as Record<string, unknown>);
                return { Allow: true };
            });

            const blockedOnMfa = await channel.ApplyVerb(
                'RunPlaybookStep',
                { playbookId: 'pb-nav', stepId: 'step-nav-1' },
                'agent'
            );
            expect(blockedOnMfa.Success).toBe(false);
            expect(blockedOnMfa.ErrorCode).toBe('auth_screen_paused');
            expect(seenSupervisorContexts[0]).toMatchObject({
                TargetUrlHostname: 'admin.target.example.org',
                ActionKind: 'Navigate',
            });

            // Switch to non-MFA page and verify FillInput step exposes HasSelector & HasInputValue to supervisor
            activeSnapshot = {
                ...activeSnapshot,
                Url: 'https://app.example.com/dashboard',
                Title: 'Dashboard',
                IsAuthOrMfaScreen: false,
            };
            await channel.UpdatePageSnapshot(activeSnapshot);
            const fillStepRes = await channel.ApplyVerb(
                'RunPlaybookStep',
                { playbookId: 'pb-nav', stepId: 'step-fill-2' },
                'agent'
            );
            expect(fillStepRes.Success).toBe(true);
            expect(seenSupervisorContexts[1]).toMatchObject({
                ActionKind: 'FillInput',
                HasSelector: true,
                HasInputValue: true,
            });

            // 4. EvaluatePreActPolicy rejects truthy non-boolean Allow and catches thrown supervisor errors (fail-closed)
            channel.SetPreActSupervisorHook(() => ({ Allow: 'yes' as unknown as boolean }));
            const nonBoolRes = await channel.EvaluatePreActPolicy('ClickElement', { selector: '#ok' }, 'agent');
            expect(nonBoolRes).not.toBeNull();
            expect(nonBoolRes?.Success).toBe(false);
            expect(nonBoolRes?.ErrorCode).toBe('supervisor_denied');

            channel.SetPreActSupervisorHook(() => {
                throw new Error('supervisor backend crashed');
            });
            const thrownRes = await channel.EvaluatePreActPolicy('ClickElement', { selector: '#ok' }, 'agent');
            expect(thrownRes).not.toBeNull();
            expect(thrownRes?.Success).toBe(false);
            expect(thrownRes?.ErrorCode).toBe('supervisor_error');
        });

        it('P1-5: GuidedPlaybookRunner honors RequiresConfirmationGate and ModelBlindSecretVaultPipe enforces ExecutionGuard & SensitivePageGuard', async () => {
            const writeSpy = vi.fn(async () => ({ Success: true, CredentialID: 'cred-1' }));
            const blockedVaultPipe = new ModelBlindSecretVaultPipe({
                DomBridge: {
                    GetPageState: async () => ({
                        Url: 'https://my.1password.com/vault/item',
                        Title: '1Password',
                        Hostname: 'my.1password.com',
                        ViewportWidth: 1280,
                        ViewportHeight: 720,
                        InteractiveElements: [],
                        VisibleTextExcerpt: '',
                        OpenGraph: {},
                        SchemaOrgEntities: [],
                        MetaTags: {},
                        CapturedSignals: {},
                        IsAuthOrMfaScreen: false,
                        ActiveBackend: 'content-script',
                        CapturedAtIso: new Date().toISOString(),
                    }),
                    ClickElement: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    FillInput: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    Scroll: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    HighlightElement: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    ClearHighlights: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    WaitForUserAction: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                    ExtractSecretValue: async () => 'vault-secret-should-not-read',
                },
                VaultWriter: { WriteSecretToVault: writeSpy },
            });

            // SensitivePageGuard blocks extraction on 1password.com
            const blockedRes = await blockedVaultPipe.CopySecretToMJVault({
                SourceSelector: '#secret',
                VaultCredentialName: 'Test',
                VaultTargetFieldName: 'ClientSecret',
            });
            expect(blockedRes.Success).toBe(false);
            expect(writeSpy).not.toHaveBeenCalled();

            // ExecutionGuard blocks superseded extraction
            const cancelledRes = await blockedVaultPipe.CopySecretToMJVault({
                SourceSelector: '#secret',
                VaultCredentialName: 'Test',
                VaultTargetFieldName: 'ClientSecret',
                ExecutionGuard: { IsCancelled: () => true },
            });
            expect(cancelledRes.Success).toBe(false);
            expect(writeSpy).not.toHaveBeenCalled();

            // Explicit RequiresConfirmationGate: true on HighlightElement cannot be bypassed even when AutoApproveDomMutations is true
            const mockAdapter = {
                BackendMode: 'content-script' as const,
                Navigate: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                GetPageState: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                ClickElement: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                FillInput: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                Scroll: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                HighlightElement: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false, Data: { HighlightId: 'h1' } })),
                ClearHighlights: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                WaitForUserAction: vi.fn(async () => ({ Success: true, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                CaptureScreenshot: vi.fn(async () => ({ Success: false, BackendUsed: 'content-script' as const, EscalatedToDebugger: false })),
                DetachDebugger: vi.fn(async () => {}),
            };
            const runner = new GuidedPlaybookRunner({
                Adapter: mockAdapter,
                AutoApproveDomMutations: true,
                Playbooks: [
                    {
                        Id: 'pb-confirm',
                        Name: 'Confirm Test',
                        Description: 'Tests explicit gate',
                        Steps: [
                            {
                                StepId: 's1',
                                Title: 'Gated Highlight',
                                Instruction: 'Confirm first',
                                Kind: 'HighlightElement',
                                TargetSelector: '#btn',
                                RequiresConfirmationGate: true,
                            },
                        ],
                    },
                ],
            });
            const gateDenied = await runner.ExecuteStepById('pb-confirm', 's1');
            expect(gateDenied.Success).toBe(false);
            expect(mockAdapter.HighlightElement).not.toHaveBeenCalled();
        });

        it('P0-8: ChromeDebuggerBrowserAdapter isolates per-tab refcounted sessions, detaches previous tab on switch, scopes lastElements, and resolves DOM.getBoxModel for pierced nodes', async () => {
            const attached = new Set<number>();
            const attachLog: number[] = [];
            const detachLog: number[] = [];
            let activeTab = 1;
            const tabUrls: Record<number, string> = {
                1: 'https://site-a.example.com/page1',
                2: 'https://site-b.example.com/page2',
            };
            let releaseShot!: () => void;
            let onShotEntered!: () => void;
            const shotEntered = new Promise<void>((r) => {
                onShotEntered = r;
            });
            const shotGate = new Promise<void>((r) => {
                releaseShot = r;
            });

            const cdpAdapter = new ChromeDebuggerBrowserAdapter({
                DebuggerTransport: {
                    Attach: async (tabId) => {
                        attachLog.push(tabId);
                        attached.add(tabId);
                    },
                    Detach: async (tabId) => {
                        detachLog.push(tabId);
                        attached.delete(tabId);
                    },
                    IsAttached: (tabId) => attached.has(tabId),
                    SendCommand: async <TResult>(
                        tabId: number,
                        method: string,
                        params?: Record<string, unknown>
                    ): Promise<TResult> => {
                        if (method === 'Page.captureScreenshot') {
                            onShotEntered();
                            await shotGate;
                            return { data: 'JPEG_OK' } as TResult;
                        }
                        if (method === 'Runtime.evaluate') {
                            return {
                                result: {
                                    value: {
                                        Url: tabUrls[tabId],
                                        Title: 'Test',
                                        ViewportWidth: 1280,
                                        ViewportHeight: 720,
                                        RawElements: [],
                                        VisibleText: 'Hello',
                                        HasPasswordInput: false,
                                        HasOtpInput: false,
                                    },
                                },
                            } as TResult;
                        }
                        if (method === 'DOM.getDocument') {
                            return {
                                root: {
                                    nodeId: 1,
                                    backendNodeId: 1,
                                    nodeType: 9,
                                    nodeName: '#document',
                                    shadowRoots: [
                                        {
                                            nodeId: 2,
                                            backendNodeId: 42,
                                            nodeType: 1,
                                            nodeName: 'BUTTON',
                                            localName: 'button',
                                            attributes: ['id', 'shadow-submit', 'aria-label', 'Shadow Submit'],
                                        },
                                    ],
                                },
                            } as TResult;
                        }
                        if (method === 'DOM.getBoxModel' && params?.['backendNodeId'] === 42) {
                            return {
                                model: {
                                    border: [300, 200, 420, 200, 420, 240, 300, 240],
                                },
                            } as TResult;
                        }
                        return {} as TResult;
                    },
                },
                GetActiveTabId: async () => activeTab,
                GetActiveTabMetadata: async (tid) => ({ Url: tabUrls[tid], Title: 'Test' }),
                DebuggerIdleDetachMs: 15_000,
            });

            // 1. GetPageState on Tab 1 resolves real DOM.getBoxModel coordinates (300..420, 200..240)
            const state1 = await cdpAdapter.GetPageState();
            expect(state1.Success).toBe(true);
            expect(state1.Data?.InteractiveElements[0].BoundingBox).toMatchObject({
                XMin: 300,
                YMin: 200,
                XMax: 420,
                YMax: 240,
            });
            expect(attached.has(1)).toBe(true);

            // 2. Concurrent CaptureScreenshot + ClickElement + DetachDebugger on Tab 1 must NOT detach mid-sequence
            const shotPromise = cdpAdapter.CaptureScreenshot();
            const clickPromise = cdpAdapter.ClickElement({ Index: 1 });
            await shotEntered;
            // Request detach while shotPromise is still in flight -> must defer until shot completes!
            await cdpAdapter.DetachDebugger(1);
            expect(attached.has(1)).toBe(true);
            const clickRes = await clickPromise;
            expect(clickRes.Success).toBe(true);
            releaseShot();
            const shotRes = await shotPromise;
            expect(shotRes.Success).toBe(true);
            // Once final in-flight call settles, deferred PendingDetach executes cleanly
            expect(attached.has(1)).toBe(false);

            // 3. Re-attach Tab 1, then switch to Tab 2 -> Tab 1 MUST be detached (no leaked banner!)
            await cdpAdapter.GetPageState();
            expect(attached.has(1)).toBe(true);
            activeTab = 2;
            const state2 = await cdpAdapter.GetPageState();
            expect(state2.Success).toBe(true);
            expect(attached.has(1)).toBe(false);
            expect(attached.has(2)).toBe(true);
            expect(detachLog).toContain(1);

            // 4. URL change on Tab 1 invalidates cached index elements for Tab 1
            activeTab = 1;
            tabUrls[1] = 'https://site-a.example.com/different-page';
            const staleIdxClick = await cdpAdapter.ClickElement({ Index: 1 });
            expect(staleIdxClick.Success).toBe(false);
            expect(staleIdxClick.ErrorCode).toBe('element_not_found');

            await cdpAdapter.DetachDebugger();
            expect(attached.size).toBe(0);
        });

        it('P1-4: ControlModeCascade fails closed on AllowedServerUrls: [], restricts root-origin open-redirects, and strips query/userinfo/hash', () => {
            // Empty allowlist [] MUST fail closed
            const emptyPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
                'https://api.example.com/graphql',
                'https://api.example.com/graphql',
                { AllowedServerUrls: [] }
            );
            expect(emptyPolicy.ServerUrlAllowed).toBe(false);
            expect(emptyPolicy.EffectiveServerUrl).toBeNull();

            // Root-origin allowlist entry allows /graphql but rejects arbitrary /open-redirect paths
            const rootGraphql = ControlModeCascade.ResolveManagedServerUrlPolicy(
                'https://corp.example.com/graphql',
                undefined,
                { AllowedServerUrls: ['https://corp.example.com'] }
            );
            expect(rootGraphql.ServerUrlAllowed).toBe(true);
            expect(rootGraphql.EffectiveServerUrl).toBe('https://corp.example.com/graphql');

            const openRedirect = ControlModeCascade.ResolveManagedServerUrlPolicy(
                'https://corp.example.com/open-redirect?next=https://evil.example',
                undefined,
                { AllowedServerUrls: ['https://corp.example.com'] }
            );
            expect(openRedirect.ServerUrlAllowed).toBe(false);

            // Query, hash, and userinfo are stripped on EffectiveServerUrl
            const stripped = ControlModeCascade.ResolveManagedServerUrlPolicy(
                'https://api.example.com/graphql?token=leak#frag',
                undefined,
                null
            );
            expect(stripped.EffectiveServerUrl).toBe('https://api.example.com/graphql');

            // Userinfo spoofing is rejected against allowlist
            const userinfoAttempt = ControlModeCascade.ResolveManagedServerUrlPolicy(
                'https://user:pass@corp.example.com/graphql',
                undefined,
                { AllowedServerUrls: ['https://corp.example.com/graphql'] }
            );
            expect(userinfoAttempt.ServerUrlAllowed).toBe(false);
        });

        it('P0-7 & P1-7: ValidateBrandProfileSchema rejects Icons path traversal, allows chrome-extension:// RedirectUri, and coerces empty/null URLs', () => {
            const baseProfile = {
                BrandSlug: 'acme-assist',
                BrandName: 'Acme Assist',
                ShortName: 'Acme',
                Version: '1.0.0',
                Description: 'Acme enterprise workspace companion',
                AssistantDisplayName: 'Acme Guide',
                Tagline: 'Workspace assistant',
                DefaultControlBackend: 'content-script' as const,
                IncludeDebuggerPermission: false,
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0f766e' },
                Icons: {
                    Icon16: 'icons/16.png',
                    Icon32: 'icons/32.png',
                    Icon48: 'icons/48.png',
                    Icon128: 'icons/128.png',
                },
            };

            // Path traversal / absolute / drive-letter / null-byte icon paths rejected
            for (const badPath of ['../../outside.png', '/etc/passwd', 'C:\\icon.png', 'icons/a\0b.png', '   ']) {
                expect(() =>
                    ValidateBrandProfileSchema({
                        ...baseProfile,
                        Icons: { ...baseProfile.Icons, Icon16: badPath },
                    })
                ).toThrow();
            }

            // chrome-extension:// RedirectUri accepted + empty/null optional URLs coerced to undefined
            const validated = ValidateBrandProfileSchema({
                ...baseProfile,
                PrivacyPolicyURL: '',
                SupportURL: null,
                OAuthProviders: [
                    {
                        Type: 'msal',
                        ClientId: 'client-123',
                        RedirectUri: 'chrome-extension://abcdefghijklmnop/oauth-callback',
                        AuthorizationEndpoint: '',
                    },
                ],
            });
            expect(validated.PrivacyPolicyURL).toBeUndefined();
            expect(validated.SupportURL).toBeUndefined();
            expect(validated.OAuthProviders?.[0].RedirectUri).toBe(
                'chrome-extension://abcdefghijklmnop/oauth-callback'
            );
            expect(validated.OAuthProviders?.[0].AuthorizationEndpoint).toBeUndefined();
        });

        it('P1-8 & P1-2: BrowserContextEngine uses ToCompactURLSegment + escapes SQL LIKE wildcards, and descriptors/playbooks contain zero hardcoded MemberJunction brand strings', async () => {
            const capturedFilters: string[] = [];
            const engine = BrowserContextEngine.Instance;
            engine.Configure({
                ContextRules: [
                    {
                        Name: 'Wildcard Domain Rule',
                        UrlPattern: '*://*/*',
                        Signals: [{ Source: 'OpenGraph', SelectorOrPattern: 'og:title', Normalize: 'Trim' }],
                        TargetEntityName: 'Organizations',
                        LookupFilterTemplate: "Name = '{{OpenGraph}}' OR Description LIKE '%{{OpenGraph}}%'",
                        Priority: 10,
                    },
                ],
                EntityFacets: [],
                ViewRunner: {
                    RunViews: async (params) => {
                        for (const p of params) {
                            if (p.ExtraFilter) {
                                capturedFilters.push(p.ExtraFilter);
                            }
                        }
                        return params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }));
                    },
                },
            });

            await engine.ResolveBraidedContext({
                Url: 'https://portal.example.com/',
                Title: "Acme_100%[x]'s Corp",
                Hostname: 'portal.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: '',
                OpenGraph: { 'og:title': "Acme_100%[x]'s Corp" },
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });

            expect(capturedFilters).toHaveLength(1);
            expect(capturedFilters[0]).toContain("Name = 'Acme_100%[x]''s Corp'");
            expect(capturedFilters[0]).toContain("LIKE '%Acme\\_100\\%\\[x]''s Corp%' ESCAPE '\\'");

            // Composite PK serialized via ToCompactURLSegment (not Values())
            const mockEntity = {
                NewRecord: vi.fn(),
                SetMany: vi.fn(),
                Save: vi.fn(async () => true),
                PrimaryKey: {
                    ToCompactURLSegment: vi.fn(() => 'OrgID|10||LineNo|2'),
                    Values: vi.fn(() => {
                        throw new Error('Banned PrimaryKey.Values() must not be called');
                    }),
                },
            };
            const mockProvider = {
                GetEntityObject: vi.fn(async () => mockEntity),
            } as unknown as IMetadataProvider;
            const persistence = new MJMetadataPersistenceAdapter(mockProvider);
            const createRes = await persistence.CreateRecord('OrderLines', { Name: 'Line' });
            expect(createRes.Success).toBe(true);
            expect(createRes.RecordID).toBe('OrgID|10||LineNo|2');
            expect(mockEntity.PrimaryKey.ToCompactURLSegment).toHaveBeenCalledTimes(1);

            // P1-2: Zero hardcoded MemberJunction strings in channel descriptor or reference playbooks
            expect(JSON.stringify(LOCAL_BROWSER_CHANNEL_DESCRIPTOR)).not.toMatch(/MemberJunction/i);
            expect(JSON.stringify(REFERENCE_BROWSER_PLAYBOOKS)).not.toMatch(/MemberJunction|MJ Central|MJ Vault|MJ Credential/i);
        });
    });

    describe('Slice 3 Adversarial Review Regressions (P0-1, P0-2, P1-2, P1-3, P2-3)', () => {
        it('P0-1: never escalates domain_blocked or policy denials to ChromeDebuggerBrowserAdapter and enforces IsDomainBlocked across all mutation paths', async () => {
            const cdpCalls: string[] = [];
            const deniedCodes = [
                'domain_blocked',
                'auth_screen_paused',
                'operation_superseded',
                'support_permission_mutating_blocked',
                'support_permission_highlight_blocked',
                'supervisor_blocked',
            ] as const;

            const cdpAdapter = new ChromeDebuggerBrowserAdapter({
                GetActiveTabId: async () => 7,
                GetActiveTabMetadata: async () => ({
                    Url: 'https://my.1password.com/vaults',
                    Title: '1Password',
                }),
                DebuggerTransport: {
                    Attach: async () => {
                        cdpCalls.push('attach');
                    },
                    Detach: async () => {},
                    IsAttached: () => false,
                    SendCommand: async <TResult>(_tab: number, method: string): Promise<TResult> => {
                        cdpCalls.push(method);
                        return {} as TResult;
                    },
                },
                DebuggerIdleDetachMs: 0,
            });

            for (const code of deniedCodes) {
                const csAdapter: IBrowserControlAdapter = {
                    BackendMode: 'content-script',
                    Navigate: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false, ErrorCode: code }),
                    GetPageState: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false, ErrorCode: code }),
                    ClickElement: async () => ({
                        Success: false,
                        BackendUsed: 'content-script',
                        EscalatedToDebugger: false,
                        ErrorCode: code,
                        ErrorMessage: `Denied: ${code}`,
                    }),
                    FillInput: async () => ({
                        Success: false,
                        BackendUsed: 'content-script',
                        EscalatedToDebugger: false,
                        ErrorCode: code,
                        ErrorMessage: `Denied: ${code}`,
                    }),
                    Scroll: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false, ErrorCode: code }),
                    HighlightElement: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false, ErrorCode: code }),
                    ClearHighlights: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { ClearedCount: 0 } }),
                    WaitForUserAction: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false, ErrorCode: code }),
                    CaptureScreenshot: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false, ErrorCode: code }),
                    DetachDebugger: async () => {},
                };
                const ext = new ExtensionBrowserAdapter({
                    ContentScriptAdapter: csAdapter,
                    DebuggerAdapter: cdpAdapter,
                    Cascade: new ControlModeCascade(),
                    GetCascadeInput: () => ({
                        BrandDefaultBackend: 'auto',
                        AgentAllowDebuggerCDP: true,
                        RuntimeSupportsDebuggerCDP: true,
                    }),
                });
                const clickRes = await ext.ClickElement({ X: 50, Y: 50 });
                expect(clickRes.Success).toBe(false);
                expect(clickRes.ErrorCode).toBe(code);
                expect(clickRes.EscalatedToDebugger).toBe(false);

                const fillRes = await ext.FillInput({ Selector: '#pwd', Value: 'secret' });
                expect(fillRes.Success).toBe(false);
                expect(fillRes.ErrorCode).toBe(code);
                expect(fillRes.EscalatedToDebugger).toBe(false);
            }
            expect(cdpCalls).toEqual([]);

            // Direct Mode 2 CDP adapter calls on blocked domain must refuse before Attach
            expect((await cdpAdapter.ClickElement({ X: 50, Y: 50 })).ErrorCode).toBe('domain_blocked');
            expect((await cdpAdapter.FillInput({ Selector: '#x', Value: 'abc' })).ErrorCode).toBe('domain_blocked');
            expect((await cdpAdapter.Scroll({ Direction: 'down' })).ErrorCode).toBe('domain_blocked');
            expect((await cdpAdapter.HighlightElement({ Selector: '#x', Label: 'hi' })).ErrorCode).toBe('domain_blocked');
            expect(cdpCalls).toEqual([]);

            // ContentScriptBrowserAdapter + InPageContentScriptExecutor on blocked domain
            const blockedWin = {
                location: { href: 'https://my.1password.com/vaults' },
                innerWidth: 1280,
                innerHeight: 720,
                scrollBy: vi.fn(),
            } as unknown as Window;
            const blockedExecutor = new InPageContentScriptExecutor({
                Document: document,
                Window: blockedWin,
            });
            expect((await blockedExecutor.ClickElement({ Selector: '#btn' })).ErrorCode).toBe('domain_blocked');
            expect((await blockedExecutor.FillInput({ Selector: '#inp', Value: 'v' })).ErrorCode).toBe('domain_blocked');
            expect((await blockedExecutor.Scroll({ Direction: 'down' })).ErrorCode).toBe('domain_blocked');
            expect((await blockedExecutor.HighlightElement({ Selector: '#btn', Label: 'L' })).ErrorCode).toBe('domain_blocked');
            expect(await blockedExecutor.ExtractSecretValue('#inp')).toBeNull();

            const csBlockedAdapter = new ContentScriptBrowserAdapter({
                DomBridge: blockedExecutor,
                GetActiveTabId: async () => 1,
                GetActiveTabMetadata: async () => ({ Url: 'https://my.1password.com/vaults', Title: '1Password' }),
            });
            expect((await csBlockedAdapter.ClickElement({ Selector: '#btn' })).ErrorCode).toBe('domain_blocked');
            expect((await csBlockedAdapter.FillInput({ Selector: '#inp', Value: 'v' })).ErrorCode).toBe('domain_blocked');
            expect((await csBlockedAdapter.Scroll({ Direction: 'down' })).ErrorCode).toBe('domain_blocked');
            expect((await csBlockedAdapter.HighlightElement({ Selector: '#btn', Label: 'L' })).ErrorCode).toBe('domain_blocked');
        });

        it('P0-2 & P2-3: redacts sensitive textarea Name and VisibleTextExcerpt, blocks CDP screenshot on live password/OTP DOM, and supports xpath= in CDP ClickElement', async () => {
            const guard = new SensitivePageGuard();
            const el: BrowserInteractiveElement = {
                Index: 1,
                Role: 'textbox',
                Name: 'SecretRecoveryPhrase_555',
                TagName: 'textarea',
                Autocomplete: 'current-password',
                Value: 'SecretRecoveryPhrase_555',
                Selector: '#recovery-phrase',
                Disabled: false,
                Scrollable: false,
            };
            const sanitized = guard.SanitizePageSnapshot({
                Url: 'https://app.example.com/account?code=oauth_secret_xyz',
                Title: 'Account Security Verification',
                Hostname: 'app.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [el],
                VisibleTextExcerpt: 'Recovery backup: SecretRecoveryPhrase_555',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: { FullUrl: 'https://app.example.com/account?code=oauth_secret_xyz' },
                IsAuthOrMfaScreen: true,
                ActiveBackend: 'debugger-cdp',
                CapturedAtIso: new Date().toISOString(),
            });
            expect(JSON.stringify(sanitized)).not.toContain('SecretRecoveryPhrase_555');
            expect(sanitized.VisibleTextExcerpt).toBe('');
            expect(sanitized.CapturedSignals).toEqual({});

            // Non-auth page with sensitive API secret textarea still scrubs Name and VisibleTextExcerpt
            const nonAuthSanitized = guard.SanitizePageSnapshot({
                Url: 'https://app.example.com/api-keys',
                Title: 'API Keys',
                Hostname: 'app.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [
                    {
                        Index: 0,
                        Role: 'textbox',
                        Name: 'sk_live_999888777',
                        TagName: 'textarea',
                        ElementName: 'client_secret',
                        Value: 'sk_live_999888777',
                        Selector: '#secret-key',
                        Disabled: false,
                        Scrollable: false,
                    },
                ],
                VisibleTextExcerpt: 'Active key: sk_live_999888777 (keep private)',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });
            expect(JSON.stringify(nonAuthSanitized)).not.toContain('sk_live_999888777');
            expect(nonAuthSanitized.VisibleTextExcerpt).toContain('Active key:');

            // ChromeDebuggerBrowserAdapter.CaptureScreenshot queries live DOM password/OTP input before Page.captureScreenshot
            const shotMethods: string[] = [];
            const cdpShotAdapter = new ChromeDebuggerBrowserAdapter({
                GetActiveTabId: async () => 9,
                GetActiveTabMetadata: async () => ({
                    Url: 'https://app.example.com/sensitive-form',
                    Title: 'Account Security Verification',
                }),
                DebuggerTransport: {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <TResult>(_tab: number, method: string): Promise<TResult> => {
                        shotMethods.push(method);
                        if (method === 'Runtime.evaluate') {
                            return {
                                result: {
                                    value: {
                                        Url: 'https://app.example.com/sensitive-form',
                                        Title: 'Account Security Verification',
                                        HasPasswordInput: true,
                                        HasOtpInput: false,
                                    },
                                },
                            } as TResult;
                        }
                        return { data: 'SHOULD_NEVER_BE_RETURNED' } as TResult;
                    },
                },
                DebuggerIdleDetachMs: 0,
            });
            const shotRes = await cdpShotAdapter.CaptureScreenshot();
            expect(shotRes.Success).toBe(false);
            expect(shotRes.ErrorCode).toBe('auth_screen_paused');
            expect(shotMethods).toContain('Runtime.evaluate');
            expect(shotMethods).not.toContain('Page.captureScreenshot');

            // P2-3: resolveTargetCoordinates supports xpath= selectors via document.evaluate
            let capturedEvalExpr = '';
            const cdpXpathAdapter = new ChromeDebuggerBrowserAdapter({
                GetActiveTabId: async () => 11,
                GetActiveTabMetadata: async () => ({ Url: 'https://app.example.com/work', Title: 'Work' }),
                DebuggerTransport: {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <TResult>(
                        _tab: number,
                        method: string,
                        params?: Record<string, unknown>
                    ): Promise<TResult> => {
                        if (method === 'Runtime.evaluate') {
                            capturedEvalExpr = String(params?.['expression'] ?? '');
                            return {
                                result: {
                                    value: {
                                        Found: true,
                                        X: 80,
                                        Y: 120,
                                        Url: 'https://app.example.com/work',
                                        Title: 'Work',
                                        HasPasswordInput: false,
                                        HasOtpInput: false,
                                    },
                                },
                            } as TResult;
                        }
                        return {} as TResult;
                    },
                },
                DebuggerIdleDetachMs: 0,
            });
            const xpathClick = await cdpXpathAdapter.ClickElement({ Selector: 'xpath=/html/body/button[1]' });
            expect(xpathClick.Success).toBe(true);
            expect(capturedEvalExpr).toContain('document.evaluate');
            expect(capturedEvalExpr).toContain('XPathResult.FIRST_ORDERED_NODE_TYPE');
        });

        it('P1-2: LocalBrowserChannel blocks ClickElement & FillInput when an in-page password/MFA modal opens after initial GetPageContext', async () => {
            let modalOpen = false;
            const clickSpy = vi.fn(async () => ({
                Success: true,
                BackendUsed: 'content-script' as const,
                EscalatedToDebugger: false,
                Data: { Healed: false },
            }));
            const channel = new LocalBrowserChannel();
            channel.SetAdapter({
                BackendMode: 'content-script',
                Navigate: async (url) => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { Url: url } }),
                GetPageState: async () => ({
                    Success: true,
                    BackendUsed: 'content-script',
                    EscalatedToDebugger: false,
                    Data: {
                        Url: 'https://app.example.com/work',
                        Title: 'Work',
                        Hostname: 'app.example.com',
                        ViewportWidth: 1280,
                        ViewportHeight: 720,
                        InteractiveElements: [],
                        VisibleTextExcerpt: '',
                        OpenGraph: {},
                        SchemaOrgEntities: [],
                        MetaTags: {},
                        CapturedSignals: {},
                        IsAuthOrMfaScreen: modalOpen,
                        ActiveBackend: 'content-script',
                        CapturedAtIso: new Date().toISOString(),
                    },
                }),
                ClickElement: clickSpy,
                FillInput: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { Healed: false } }),
                Scroll: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { ScrollX: 0, ScrollY: 0 } }),
                HighlightElement: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { HighlightId: 'h' } }),
                ClearHighlights: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { ClearedCount: 0 } }),
                WaitForUserAction: async () => ({ Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { Completed: true, TriggeredBy: 'user' } }),
                CaptureScreenshot: async () => ({ Success: false, BackendUsed: 'content-script', EscalatedToDebugger: false }),
                DetachDebugger: async () => {},
            });
            channel.ApplyExposure({ User: 'state' });
            channel.SetSupportPermissionPolicy({ UserRequestedLevel: 'ActSupervised', OrgCeilingLevel: null });

            await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            modalOpen = true; // SPA session-expired login modal appears dynamically in DOM
            const clickRes = await channel.ApplyVerb('ClickElement', { selector: '#modal-submit' }, 'agent');
            expect(clickRes.Success).toBe(false);
            expect(clickRes.ErrorCode).toBe('auth_screen_paused');
            expect(clickSpy).not.toHaveBeenCalled();
        });

        it('P1-3: InPageContentScriptExecutor redacts secrets straddling the 12000-char boundary before slicing and does not corrupt page text on 1-char sensitive inputs', async () => {
            const prefix = 'x'.repeat(11990);
            const secret = 'sk_live_SUPER_SECRET_TOKEN_987654321';
            document.body.innerHTML = `
                <main>
                    <p id="banner">alpha beta gamma ${prefix}${secret}</p>
                    <input id="short-cvv" name="cvv" type="text" value="a" />
                    <textarea id="api-key-box" name="client_secret">${secret}</textarea>
                </main>
            `;
            const executor = new InPageContentScriptExecutor({ Document: document, Window: window });
            const snap = await executor.GetPageState();
            expect(snap.VisibleTextExcerpt).toContain('alpha beta gamma');
            expect(snap.VisibleTextExcerpt).not.toContain('sk_live_SU');
            expect(snap.VisibleTextExcerpt).not.toContain(secret);
            expect(snap.VisibleTextExcerpt.length).toBeLessThanOrEqual(12000);
        });

        it('P0-1: ChromeDebuggerBrowserAdapter blocks GetPageState, ClickElement({ X, Y }), FillInput, and HighlightElement on 1password.com when GetActiveTabMetadata is omitted', async () => {
            const cdpCalls: string[] = [];
            const cdp = new ChromeDebuggerBrowserAdapter({
                GetActiveTabId: async () => 7, // GetActiveTabMetadata intentionally omitted
                DebuggerTransport: {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <T>(_tab: number, method: string): Promise<T> => {
                        cdpCalls.push(method);
                        if (method === 'Runtime.evaluate') {
                            return {
                                result: {
                                    value: {
                                        Url: 'https://my.1password.com/vaults',
                                        Title: '1Password',
                                        ViewportWidth: 1280,
                                        ViewportHeight: 720,
                                        RawElements: [],
                                        VisibleText: 'vault',
                                        HasPasswordInput: false,
                                        HasOtpInput: false,
                                    },
                                },
                            } as T;
                        }
                        return {} as T;
                    },
                },
                DebuggerIdleDetachMs: 0,
            });

            const state = await cdp.GetPageState();
            expect(state.Success).toBe(false);
            expect(state.ErrorCode).toBe('domain_blocked');
            expect(cdpCalls).not.toContain('DOM.getDocument');

            cdpCalls.length = 0;
            const click = await cdp.ClickElement({ X: 50, Y: 50 });
            expect(click.Success).toBe(false);
            expect(click.ErrorCode).toBe('domain_blocked');
            expect(cdpCalls).not.toContain('Input.dispatchMouseEvent');

            cdpCalls.length = 0;
            const fill = await cdp.FillInput({ Selector: '#vault-search', Value: 'secret' });
            expect(fill.Success).toBe(false);
            expect(fill.ErrorCode).toBe('domain_blocked');
            expect(cdpCalls).not.toContain('Input.dispatchMouseEvent');
            expect(cdpCalls).not.toContain('Input.insertText');

            cdpCalls.length = 0;
            const highlight = await cdp.HighlightElement({ Selector: '#unlock', Label: 'Unlock' });
            expect(highlight.Success).toBe(false);
            expect(highlight.ErrorCode).toBe('domain_blocked');
            // Only the live safety check Runtime.evaluate should run — never the coach-mark injection
            expect(cdpCalls).toEqual(['Runtime.evaluate']);
        });

        it('P1-2: ChromeDebuggerBrowserAdapter blocks ClickElement({ index: 1 }) and FillInput({ index: 1 }) when an in-page password/MFA modal opens dynamically after GetPageContext', async () => {
            let modalOpen = false;
            const dispatched: string[] = [];
            const cdp = new ChromeDebuggerBrowserAdapter({
                GetActiveTabId: async () => 1,
                GetActiveTabMetadata: async () => ({ Url: 'https://app.example.com/work', Title: 'Work' }),
                DebuggerTransport: {
                    Attach: async () => {},
                    Detach: async () => {},
                    IsAttached: () => true,
                    SendCommand: async <T>(_tab: number, method: string): Promise<T> => {
                        dispatched.push(method);
                        if (method === 'Runtime.evaluate') {
                            return {
                                result: {
                                    value: {
                                        Url: 'https://app.example.com/work',
                                        Title: 'Work',
                                        ViewportWidth: 1280,
                                        ViewportHeight: 720,
                                        RawElements: [
                                            {
                                                role: 'link',
                                                name: 'Home',
                                                xpath: '//a[@id="home"]',
                                                tagName: 'a',
                                                disabled: false,
                                                scrollable: false,
                                                x: 5,
                                                y: 5,
                                                width: 40,
                                                height: 20,
                                            },
                                            {
                                                role: 'button',
                                                name: 'Continue',
                                                xpath: '//button[@id="btn"]',
                                                tagName: 'button',
                                                disabled: false,
                                                scrollable: false,
                                                x: 10,
                                                y: 10,
                                                width: 80,
                                                height: 40,
                                            },
                                        ],
                                        VisibleText: 'Work',
                                        HasPasswordInput: modalOpen,
                                        HasOtpInput: false,
                                    },
                                },
                            } as T;
                        }
                        return {} as T;
                    },
                },
                DebuggerIdleDetachMs: 0,
            });
            const channel = new LocalBrowserChannel();
            channel.SetAdapter(cdp);
            channel.ApplyExposure({ User: 'state' });
            channel.SetSupportPermissionPolicy({ UserRequestedLevel: 'ActSupervised', OrgCeilingLevel: null });
            const initialCtx = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(initialCtx.Success).toBe(true);

            modalOpen = true; // In-page password/MFA modal opens dynamically without changing URL/title
            dispatched.length = 0;
            const clickByIndex = await channel.ApplyVerb('ClickElement', { index: 1 }, 'agent');
            expect(clickByIndex.Success).toBe(false);
            expect(clickByIndex.ErrorCode).toBe('auth_screen_paused');
            expect(dispatched).not.toContain('Input.dispatchMouseEvent');

            dispatched.length = 0;
            const fillByIndex = await channel.ApplyVerb('FillInput', { index: 1, value: 'abc' }, 'agent');
            expect(fillByIndex.Success).toBe(false);
            expect(fillByIndex.ErrorCode).toBe('auth_screen_paused');
            expect(dispatched).not.toContain('Input.dispatchMouseEvent');
            expect(dispatched).not.toContain('Input.insertText');
        });

        it('Cycle 3 F-1: ValidateBrandProfileSchema strictly validates Chrome MV3 match patterns and rejects single-label wildcards in ExternallyConnectableMatches', () => {
            expect(IsValidChromeMatchPattern('<all_urls>')).toBe(true);
            expect(IsValidChromeMatchPattern('https://portal.example.com/*')).toBe(true);
            expect(IsValidChromeMatchPattern('portal.example.com')).toBe(false);
            expect(IsValidChromeMatchPattern('https://portal.example.com')).toBe(false);
            expect(IsValidChromeMatchPattern('localhost:4200/*')).toBe(false);
            expect(IsSingleLabelWildcardChromeMatchPattern('https://*.com/*')).toBe(true);
            expect(IsSingleLabelWildcardChromeMatchPattern('https://*.example.com/*')).toBe(false);

            const validBase: ExtensionBrandProfile = {
                BrandSlug: 'core-match-check',
                BrandName: 'Core Match Check',
                ShortName: 'CoreMatch',
                Version: '6.3.0',
                Description: 'Core schema validation parity test for MV3 match patterns.',
                AssistantDisplayName: 'Assist',
                Tagline: 'Core Match Parity',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['https://portal.example.com/*'],
                OptionalHostPermissions: ['https://*.linkedin.com/*'],
                ExternallyConnectableMatches: ['https://portal.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0076B6' },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };

            for (const bad of ['portal.example.com', 'https://portal.example.com', 'localhost:4200/*', 'notapattern']) {
                expect(() => ValidateBrandProfileSchema({ ...validBase, HostPermissions: [bad] })).toThrow(
                    /invalid Chrome MV3 match pattern/i
                );
                expect(() =>
                    ValidateBrandProfileSchema({ ...validBase, OptionalHostPermissions: [bad] })
                ).toThrow(/invalid Chrome MV3 match pattern/i);
                expect(() =>
                    ValidateBrandProfileSchema({ ...validBase, ExternallyConnectableMatches: [bad] })
                ).toThrow(/invalid Chrome MV3 match pattern/i);
            }

            expect(() =>
                ValidateBrandProfileSchema({
                    ...validBase,
                    ExternallyConnectableMatches: ['https://*.com/*'],
                })
            ).toThrow(/single-label wildcard/i);
        });
    });
});
