/**
 * @fileoverview Comprehensive 4-Brand Live Playwright Chromium (`--load-extension`) E2E Verification Suite.
 *
 * Uses real Playwright Chromium (`chromium.launchPersistentContext` with `--headless=new`,
 * `--disable-extensions-except`, `--load-extension`) and 100% deterministic local HTTP fixtures
 * (zero external internet dependency) to verify all 4 generic open-source test brands:
 * - `mj-copilot` (stamped from repo `metadata/`, `ApplicationName: "Data Explorer"`)
 * - `acme-assist` (multi-tenant metadata fixture)
 * - `northwind-portal` (multi-tenant metadata fixture)
 * - `contoso-ops` (multi-tenant metadata fixture)
 *
 * Covers:
 * 1. 4-brand metadata stamping, valid manifest/schema/config/theme/script bundle, and real rasterized
 *    16x16, 32x32, 48x48, 128x128 PNG icons with distinct per-brand pixel payloads.
 * 2. Live Chromium `--load-extension` MV3 service worker registration, native standalone Angular 21
 *    `<mj-extension-sidepanel-app>` mount (zero `<iframe>`, zero `<mj-shell>`), zero `pageerror`,
 *    zero `console.error`, and zero CSP `securitypolicyviolation` events.
 * 3. Zero case-insensitive `"MemberJunction"` string leaks across rendered DOM + all stamped bundle
 *    artifacts for white-label brands (`acme-assist`, `northwind-portal`, `contoso-ops`), while
 *    confirming `mj-copilot` renders its canonical MemberJunction branding.
 * 4. `SeeOnly` mutating-verb refusal across `SupportPermissionLadder`, `LocalBrowserChannel`, and the
 *    live extension sidepanel tool-bridge path, while read-only inspection succeeds.
 * 5. Zero-DOM `PreActSupervisorHook` invariant (only safe metadata crosses the boundary; deny verdict
 *    and thrown errors both fail closed before any DOM mutation).
 * 6. Live Chromium MDM `chrome.storage.managed` lock precedence (ceilings, locked server URL, and
 *    malformed-policy fail-closed behavior).
 * 7. Live MV3 Content Script `SensitivePageGuard` redaction (labeled & unlabeled passwords, cc-number,
 *    OTP, secret textarea, Auth/MFA suppression) and blocked-domain enforcement (`1password.com`,
 *    `my.1password.com`, `blob:https://my.1password.com/...`, plus live blocked-host content script).
 * 8. Multi-viewport responsiveness (`360x780`, `440x900`, `768x900`), live `--mj-*` CSS custom
 *    properties differentiating all 4 brands, and static zero-hardcoded-color design-token verification.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import {
    LocalBrowserChannel,
    REDACTED_SENTINEL,
    SensitivePageGuard,
    SupportPermissionLadder,
    type BrowserClickRequest,
    type BrowserCoachMarkRequest,
    type BrowserExecutionGuard,
    type BrowserFillInputRequest,
    type BrowserOperationResult,
    type BrowserPageStateSnapshot,
    type BrowserScrollRequest,
    type BrowserWaitForActionRequest,
    type IBrowserControlAdapter,
    type PreActSupervisorContext,
    type PreActSupervisorHook,
} from '@memberjunction/browser-extension-core';
import {
    ExtensionBrandBuilder,
    ParsePngDimensions,
    type BuildFromMetadataResult,
} from '../index.js';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const REPO_METADATA_DIR = path.join(REPO_ROOT, 'metadata');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXPECTED_ICON_SIZES = [16, 32, 48, 128] as const;

const hasPlaywrightChromium = (() => {
    try {
        const execPath = chromium.executablePath();
        return Boolean(execPath && fs.existsSync(execPath));
    } catch {
        return false;
    }
})();
const e2eRequired = process.env.MJ_EXTENSION_E2E_REQUIRED === '1';
const skipChromiumTests = !hasPlaywrightChromium && !e2eRequired;

type FourBrandSlug = 'mj-copilot' | 'acme-assist' | 'northwind-portal' | 'contoso-ops';

interface BrandTestSpec {
    Slug: FourBrandSlug;
    ApplicationName: string;
    UseRepoMetadata: boolean;
    IsWhiteLabel: boolean;
    ExpectedTitle: string;
    ExpectedAssistantName: string;
    ExpectedTagline: string;
    ExpectedPrimaryHex: string;
    ExpectedPlatformName: string;
}

const FOUR_BRAND_SPECS: readonly BrandTestSpec[] = [
    {
        Slug: 'mj-copilot',
        ApplicationName: 'Data Explorer',
        UseRepoMetadata: true,
        IsWhiteLabel: false,
        ExpectedTitle: 'MemberJunction Agent',
        ExpectedAssistantName: 'MJ Agent',
        ExpectedTagline: 'MemberJunction Agent',
        ExpectedPrimaryHex: '#0076B6',
        ExpectedPlatformName: 'MemberJunction',
    },
    {
        Slug: 'acme-assist',
        ApplicationName: 'Acme Assist',
        UseRepoMetadata: false,
        IsWhiteLabel: true,
        ExpectedTitle: 'Acme Assist — Workspace',
        ExpectedAssistantName: 'Acme Assist',
        ExpectedTagline: 'Enterprise Support Intelligence',
        ExpectedPrimaryHex: '#7c3aed',
        ExpectedPlatformName: 'Acme Cloud',
    },
    {
        Slug: 'northwind-portal',
        ApplicationName: 'Northwind Portal',
        UseRepoMetadata: false,
        IsWhiteLabel: true,
        ExpectedTitle: 'Northwind — Ops Companion',
        ExpectedAssistantName: 'Northwind',
        ExpectedTagline: 'Operations Workflow Companion',
        ExpectedPrimaryHex: '#0f766e',
        ExpectedPlatformName: 'Northwind Cloud',
    },
    {
        Slug: 'contoso-ops',
        ApplicationName: 'Contoso Ops',
        UseRepoMetadata: false,
        IsWhiteLabel: true,
        ExpectedTitle: 'Contoso Ops — Field Console',
        ExpectedAssistantName: 'Contoso Ops',
        ExpectedTagline: 'Field Operations Co-Browse',
        ExpectedPrimaryHex: '#c2410c',
        ExpectedPlatformName: 'Contoso Ops Cloud',
    },
];

interface LocalFixtureServerHandle {
    Server: http.Server;
    Port: number;
    BaseUrl: string;
    LocalhostBaseUrl: string;
    Close: () => Promise<void>;
}

interface ExtensionChromeHandle {
    Context: BrowserContext;
    ExtensionId: string;
    Close: () => Promise<void>;
}

interface MdmShimPayload {
    LockedServerUrl?: string | number;
    AllowedServerUrls?: string[] | string;
    LockedSupportPermissionCeiling?: string;
    LockedExposureCeiling?: string;
    TenantOrganizationID?: string;
}

interface SidePanelToolBridgeResult {
    Success?: boolean;
    ErrorCode?: string;
    ErrorMessage?: string;
    Url?: string;
    Title?: string;
    InteractiveElements?: Array<{ Index: number; Name?: string; Value?: string }>;
}

interface ContentScriptMessageResponse {
    Success?: boolean;
    ErrorCode?: string;
    ErrorMessage?: string;
    Url?: string;
    Title?: string;
    Hostname?: string;
    VisibleTextExcerpt?: string;
    IsAuthOrMfaScreen?: boolean;
    InteractiveElements?: Array<{
        Index: number;
        Role: string;
        Name?: string;
        Value?: string;
        TagName?: string;
        InputType?: string;
        Autocomplete?: string;
        ElementId?: string;
    }>;
}

function createMultiTenantMetadataFixture(rootDir: string): string {
    const metadataDir = path.join(rootDir, 'multi-tenant-metadata');
    const brandKitsDir = path.join(metadataDir, 'brand-kits');
    const appSettingsDir = path.join(metadataDir, 'app-agent-settings');
    fs.mkdirSync(brandKitsDir, { recursive: true });
    fs.mkdirSync(appSettingsDir, { recursive: true });

    fs.writeFileSync(
        path.join(brandKitsDir, '.brand-kits.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'Acme Assist Brand',
                        Description: 'Acme Cloud support intelligence brand kit.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#7c3aed' },
                                { Name: 'Accent', Value: '#ec4899' },
                                { Name: 'Navy', Value: '#3b0764' },
                            ],
                            Typography: [
                                { Role: 'Headline', FontFamily: 'Plus Jakarta Sans, sans-serif' },
                                { Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' },
                                { Role: 'Data', FontFamily: 'Fira Code, monospace' },
                            ],
                        },
                    },
                    primaryKey: { ID: '11111111-2222-4333-8444-555555555555' },
                },
                {
                    fields: {
                        Name: 'Northwind Portal Brand',
                        Description: 'Northwind Cloud operations companion brand kit.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#0f766e' },
                                { Name: 'Accent', Value: '#14b8a6' },
                                { Name: 'Navy', Value: '#134e4a' },
                            ],
                            Typography: [
                                { Role: 'Headline', FontFamily: 'DM Sans, sans-serif' },
                                { Role: 'Body', FontFamily: 'DM Sans, sans-serif' },
                                { Role: 'Data', FontFamily: 'JetBrains Mono, monospace' },
                            ],
                        },
                    },
                    primaryKey: { ID: '22222222-3333-4444-8555-666666666666' },
                },
                {
                    fields: {
                        Name: 'Contoso Ops Brand',
                        Description: 'Contoso Ops Cloud field operations brand kit.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#c2410c' },
                                { Name: 'Accent', Value: '#f59e0b' },
                                { Name: 'Navy', Value: '#7c2d12' },
                            ],
                            Typography: [
                                { Role: 'Headline', FontFamily: 'IBM Plex Sans, sans-serif' },
                                { Role: 'Body', FontFamily: 'IBM Plex Sans, sans-serif' },
                                { Role: 'Data', FontFamily: 'IBM Plex Mono, monospace' },
                            ],
                        },
                    },
                    primaryKey: { ID: '33333333-4444-4555-8666-777777777777' },
                },
            ],
            null,
            2
        ),
        'utf8'
    );

    fs.writeFileSync(
        path.join(appSettingsDir, '.multi-tenant-apps.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'Acme Assist',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'acme-assist',
                                ExtensionName: 'Acme Assist — Workspace',
                                ShortName: 'AcmeAssist',
                                Description:
                                    'Workspace intelligence assistant for customer support and account operations.',
                                Version: '6.3.0',
                                AssistantDisplayName: 'Acme Assist',
                                AgentTabLabel: 'Assist',
                                SidePanelHeaderTitle: 'Acme Assist — Workspace',
                                Tagline: 'Enterprise Support Intelligence',
                                PlatformDisplayName: 'Acme Cloud',
                                PortalDisplayName: 'Acme Portal',
                                HeaderLogoUrl: 'icons/icon-32.png',
                                DefaultPortalUrl: 'https://portal.acme.example.com',
                                DefaultServerUrl: 'https://api.acme.example.com/graphql',
                                DefaultAuthProvider: 'msal',
                                OAuthProviders: [
                                    {
                                        Type: 'msal',
                                        DisplayName: 'Acme SSO',
                                        ClientId: 'aaaa1111-2222-4333-8444-555555555555',
                                        Authority: 'https://login.microsoftonline.com/common',
                                        Scopes: ['openid', 'profile', 'email'],
                                    },
                                ],
                                DefaultControlBackend: 'content-script',
                                AllowDebuggerCDP: false,
                                ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                                BlockedDomains: ['*.1password.com', '*.vault.acme.example.com'],
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Acme Assist Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Acme Assist' },
                },
                {
                    fields: {
                        Name: 'Northwind Portal',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'northwind-portal',
                                ExtensionName: 'Northwind Portal — Operations',
                                ShortName: 'Northwind',
                                Description:
                                    'Operations workflow companion delivering contextual records and guided actions.',
                                Version: '6.3.0',
                                AssistantDisplayName: 'Northwind',
                                AgentTabLabel: 'Companion',
                                SidePanelHeaderTitle: 'Northwind — Ops Companion',
                                Tagline: 'Operations Workflow Companion',
                                PlatformDisplayName: 'Northwind Cloud',
                                PortalDisplayName: 'Northwind Hub',
                                HeaderLogoUrl: 'icons/icon-32.png',
                                DefaultPortalUrl: 'https://hub.northwind.example.com',
                                DefaultServerUrl: 'https://api.northwind.example.com/graphql',
                                DefaultAuthProvider: 'okta',
                                OAuthProviders: [
                                    {
                                        Type: 'okta',
                                        DisplayName: 'Northwind Okta',
                                        ClientId: 'nw-okta-client-01',
                                        Issuer: 'https://id.northwind.example.com/oauth2/default',
                                        Scopes: ['openid', 'profile'],
                                    },
                                ],
                                DefaultControlBackend: 'auto',
                                AllowDebuggerCDP: true,
                                ExternallyConnectableMatches: ['https://hub.northwind.example.com/*'],
                                BlockedDomains: ['*.1password.com', '*.payroll.northwind.example.com'],
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Northwind Portal Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Northwind Portal' },
                },
                {
                    fields: {
                        Name: 'Contoso Ops',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'contoso-ops',
                                ExtensionName: 'Contoso Ops — Field Console',
                                ShortName: 'ContosoOps',
                                Description:
                                    'Field operations co-browse assistant for incident triage and service playbooks.',
                                Version: '6.3.0',
                                AssistantDisplayName: 'Contoso Ops',
                                AgentTabLabel: 'Ops Agent',
                                SidePanelHeaderTitle: 'Contoso Ops — Field Console',
                                Tagline: 'Field Operations Co-Browse',
                                PlatformDisplayName: 'Contoso Ops Cloud',
                                PortalDisplayName: 'Contoso Console',
                                HeaderLogoUrl: 'icons/icon-32.png',
                                DefaultPortalUrl: 'https://console.contoso.example.com',
                                DefaultServerUrl: 'https://api.contoso.example.com/graphql',
                                DefaultAuthProvider: 'cognito',
                                OAuthProviders: [
                                    {
                                        Type: 'cognito',
                                        DisplayName: 'Contoso Cognito',
                                        ClientId: 'contoso-cognito-client-99',
                                        Domain: 'auth.contoso.example.com',
                                        Scopes: ['openid', 'email'],
                                    },
                                ],
                                DefaultControlBackend: 'content-script',
                                AllowDebuggerCDP: false,
                                ExternallyConnectableMatches: ['https://console.contoso.example.com/*'],
                                BlockedDomains: ['*.1password.com', 'localhost'],
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Contoso Ops Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Contoso Ops' },
                },
            ],
            null,
            2
        ),
        'utf8'
    );

    return metadataDir;
}

async function startLocalFixtureServer(): Promise<LocalFixtureServerHandle> {
    const server = http.createServer((req, rsp) => {
        const cleanPath = (req.url ?? '/').split('?')[0];
        if (cleanPath === '/workspace') {
            rsp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            rsp.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Acme Account Workspace</title>
  <meta property="og:site_name" content="Acme Manufacturing" />
</head>
<body>
  <main style="min-height: 1800px;">
    <h1>Acme Manufacturing Account</h1>
    <p>Active enterprise workspace with deterministic local fixtures.</p>
    <label for="customer-note">Customer Note</label>
    <input id="customer-note" type="text" value="Initial note" />
    <label for="priority-select">Priority</label>
    <select id="priority-select">
      <option value="low">Low</option>
      <option value="high">High</option>
    </select>
    <button id="save-action-btn" type="button" onclick="document.body.dataset.clicked='true'">Save Account</button>
  </main>
</body>
</html>`);
            return;
        }

        if (cleanPath === '/sensitive-form') {
            rsp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            rsp.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Account Security Verification</title>
</head>
<body>
  <main>
    <h1>Security &amp; Billing Credentials</h1>
    <p>Confidential security notice: visible text should be suppressed on auth screens.</p>
    <form>
      <label for="pwd-labeled">Account Password</label>
      <input id="pwd-labeled" type="password" value="SecretPassLabeled_111" />

      <input type="password" value="SecretPassUnlabeled_222" />

      <label for="cc-field">Card Number</label>
      <input id="cc-field" type="text" autocomplete="cc-number" value="4111222233334444" />

      <label for="otp-field">Verification Code</label>
      <input id="otp-field" type="text" autocomplete="one-time-code" value="847291" />

      <textarea autocomplete="current-password">SecretRecoveryPhrase_555</textarea>

      <label for="public-note">Public Reference</label>
      <input id="public-note" type="text" value="HelloPublicWorld" />

      <button id="submit-secret-btn" type="submit">Continue</button>
    </form>
  </main>
</body>
</html>`);
            return;
        }

        if (cleanPath === '/checkout-cc-only') {
            rsp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            rsp.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Order Checkout</title>
</head>
<body>
  <main>
    <h1>Order Summary</h1>
    <p>Total due today: $42.00</p>
    <label for="checkout-cc">Payment Card</label>
    <input id="checkout-cc" type="text" autocomplete="cc-number" value="4532015112830366" />
    <label for="order-ref">Order Reference</label>
    <input id="order-ref" type="text" value="ORD-2026-0099" />
  </main>
</body>
</html>`);
            return;
        }

        if (cleanPath === '/login') {
            rsp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            rsp.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Sign In — Verify Your Identity</title>
</head>
<body>
  <main>
    <h1>Two-Factor Authentication</h1>
    <p>Confidential MFA token guidance 998877</p>
    <input id="mfa-code" type="text" autocomplete="one-time-code" value="654321" />
    <button id="mfa-verify" type="button" onclick="document.body.dataset.mfaClicked='true'">Verify</button>
  </main>
</body>
</html>`);
            return;
        }

        if (cleanPath === '/blocked-host') {
            rsp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            rsp.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Restricted Vault Page</title>
</head>
<body>
  <main>
    <h1>Private Vault Secrets</h1>
    <p>VAULT_MASTER_SECRET_SHOULD_NEVER_EXFILTRATE</p>
    <button id="vault-btn" type="button">Unlock</button>
  </main>
</body>
</html>`);
            return;
        }

        rsp.writeHead(404, { 'Content-Type': 'text/plain' });
        rsp.end('Not Found');
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('Failed to bind local fixture HTTP server port.');
    }

    return {
        Server: server,
        Port: address.port,
        BaseUrl: `http://127.0.0.1:${address.port}`,
        LocalhostBaseUrl: `http://localhost:${address.port}`,
        Close: () =>
            new Promise<void>((resolve) => {
                server.close(() => resolve());
            }),
    };
}

async function launchChromiumWithExtension(unpackedDir: string): Promise<ExtensionChromeHandle> {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-chrome-profile-'));
    let context: BrowserContext | null = null;
    try {
        context = await chromium.launchPersistentContext(userDataDir, {
            channel: 'chromium',
            headless: true,
            viewport: { width: 440, height: 900 },
            args: [
                '--headless=new',
                `--disable-extensions-except=${unpackedDir}`,
                `--load-extension=${unpackedDir}`,
            ],
        });

        let sw = context.serviceWorkers()[0];
        if (!sw) {
            sw = await context.waitForEvent('serviceworker', { timeout: 20000 });
        }
        const extensionId = new URL(sw.url()).host;
        const activeContext = context;

        return {
            Context: activeContext,
            ExtensionId: extensionId,
            Close: async () => {
                try {
                    await activeContext.close();
                } finally {
                    fs.rmSync(userDataDir, { recursive: true, force: true });
                }
            },
        };
    } catch (err) {
        if (context) {
            await context.close().catch(() => undefined);
        }
        fs.rmSync(userDataDir, { recursive: true, force: true });
        throw err;
    }
}

async function activateWebTabViaServiceWorker(
    context: BrowserContext,
    targetUrl: string
): Promise<void> {
    let sw = context.serviceWorkers()[0];
    if (!sw) {
        sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    }
    await sw.evaluate(async (url: string) => {
        interface SwTabsApi {
            tabs: {
                query: (q: Record<string, never>) => Promise<Array<{ id?: number; url?: string }>>;
                update: (tabId: number, props: { active: boolean }) => Promise<unknown>;
            };
        }
        const chromeApi = (globalThis as { chrome?: SwTabsApi }).chrome;
        const tabs = (await chromeApi?.tabs.query({})) ?? [];
        const target =
            tabs.find((t) => t.url === url) ??
            tabs.find((t) => typeof t.url === 'string' && t.url.split('#')[0] === url.split('#')[0]);
        if (target?.id !== undefined) {
            await chromeApi?.tabs.update(target.id, { active: true });
        }
    }, targetUrl);
}

async function dispatchSidePanelToolCommand(
    sidePanelPage: Page,
    commandType: string,
    commandPayload: Record<string, string | number | boolean> = {}
): Promise<SidePanelToolBridgeResult> {
    return sidePanelPage.evaluate(
        ({ cmdType, payload }) =>
            new Promise<SidePanelToolBridgeResult>((resolve) => {
                const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
                const onResponse = (ev: Event): void => {
                    const custom = ev as CustomEvent<{
                        RequestId?: string;
                        Result?: SidePanelToolBridgeResult;
                    }>;
                    if (custom.detail?.RequestId === reqId) {
                        document.removeEventListener('mj-ext-response', onResponse);
                        resolve(custom.detail.Result ?? {});
                    }
                };
                document.addEventListener('mj-ext-response', onResponse);
                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                            RequestId: reqId,
                            Payload: {
                                CommandType: cmdType,
                                CommandPayload: payload,
                            },
                        },
                    })
                );
            }),
        { cmdType: commandType, payload: commandPayload }
    );
}

async function sendContentScriptCommandViaServiceWorker<TResponse>(
    context: BrowserContext,
    targetUrl: string,
    commandType: string,
    payload: Record<string, string | number | boolean> = {}
): Promise<TResponse> {
    let sw = context.serviceWorkers()[0];
    if (!sw) {
        sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    }
    return sw.evaluate(
        async ({ url, cmdType, cmdPayload }) => {
            interface SwChromeApi {
                tabs: {
                    query: (q: Record<string, never>) => Promise<Array<{ id?: number; url?: string }>>;
                    sendMessage: (
                        tabId: number,
                        message: Record<string, unknown>,
                        options: { frameId: number }
                    ) => Promise<TResponse>;
                };
            }
            const chromeApi = (globalThis as { chrome?: SwChromeApi }).chrome;
            if (!chromeApi?.tabs) {
                throw new Error('chrome.tabs API unavailable in MV3 service worker.');
            }
            const tabs = await chromeApi.tabs.query({});
            const matched =
                tabs.find((t) => t.url === url) ??
                tabs.find((t) => typeof t.url === 'string' && t.url.split('#')[0] === url.split('#')[0]);
            if (!matched?.id) {
                throw new Error(
                    `No extension tab matched "${url}". Active tabs: [${tabs.map((t) => t.url).join(', ')}]`
                );
            }
            return chromeApi.tabs.sendMessage(
                matched.id,
                { Type: cmdType, Payload: cmdPayload },
                { frameId: 0 }
            );
        },
        { url: targetUrl, cmdType: commandType, cmdPayload: payload }
    );
}

async function waitForContentScriptReady(
    context: BrowserContext,
    page: Page,
    timeoutMs = 15000
): Promise<{ Installed: boolean; BrandSlug: string }> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown = null;
    while (Date.now() < deadline) {
        try {
            const res = await sendContentScriptCommandViaServiceWorker<{
                Installed?: boolean;
                BrandSlug?: string;
            }>(context, page.url(), 'MJ_EXT_PING');
            if (res?.Installed) {
                return { Installed: true, BrandSlug: String(res.BrandSlug ?? '') };
            }
        } catch (err) {
            lastError = err;
        }
        await page.waitForTimeout(150);
    }
    throw new Error(
        `Timed out waiting for content script MJ_EXT_PING on "${page.url()}": ${String(lastError)}`
    );
}

async function attachCspAndErrorTrackers(page: Page): Promise<{
    PageErrors: string[];
    ConsoleErrors: string[];
    ReadCspViolations: () => Promise<string[]>;
}> {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    await page.addInitScript(() => {
        const win = window as Window & { __mjCspViolations?: string[] };
        win.__mjCspViolations = [];
        document.addEventListener('securitypolicyviolation', (ev) => {
            win.__mjCspViolations?.push(
                `${ev.violatedDirective}::${ev.blockedURI || 'inline'}`
            );
        });
    });

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            consoleErrors.push(msg.text());
        }
    });

    return {
        PageErrors: pageErrors,
        ConsoleErrors: consoleErrors,
        ReadCspViolations: async () =>
            page.evaluate(() => {
                const win = window as Window & { __mjCspViolations?: string[] };
                return win.__mjCspViolations ?? [];
            }),
    };
}

async function installManagedPolicyShim(page: Page, policy: MdmShimPayload): Promise<void> {
    await page.addInitScript((managedItems: MdmShimPayload) => {
        interface StorageManagedArea {
            get: (
                keys?: string | string[] | Record<string, unknown> | null,
                callback?: (items: Record<string, unknown>) => void
            ) => Promise<Record<string, unknown>> | void;
        }
        interface ChromeWithStorage {
            storage?: {
                managed?: StorageManagedArea;
                local?: Record<string, unknown>;
                onChanged?: {
                    addListener: (cb: (changes: Record<string, unknown>, area: string) => void) => void;
                };
            };
        }
        const g = globalThis as { chrome?: ChromeWithStorage };
        if (!g.chrome?.storage) {
            return;
        }
        const resolveManagedSubset = (
            keys?: string | string[] | Record<string, unknown> | null
        ): Record<string, unknown> => {
            const all = { ...managedItems } as Record<string, unknown>;
            if (keys === null || keys === undefined) {
                return all;
            }
            if (typeof keys === 'string') {
                return keys in all ? { [keys]: all[keys] } : {};
            }
            if (Array.isArray(keys)) {
                const subset: Record<string, unknown> = {};
                for (const k of keys) {
                    if (k in all) {
                        subset[k] = all[k];
                    }
                }
                return subset;
            }
            const withDefaults: Record<string, unknown> = { ...keys };
            for (const k of Object.keys(keys)) {
                if (k in all) {
                    withDefaults[k] = all[k];
                }
            }
            return withDefaults;
        };
        const fakeManaged: StorageManagedArea = {
            get: (keys, callback) => {
                const result = resolveManagedSubset(keys);
                if (typeof callback === 'function') {
                    callback(result);
                    return;
                }
                return Promise.resolve(result);
            },
        };
        try {
            Object.defineProperty(g.chrome.storage, 'managed', {
                value: fakeManaged,
                configurable: true,
                writable: true,
            });
        } catch {
            // Fallback: wrap chrome.storage with a proxy overriding only `.managed`
            const originalStorage = g.chrome.storage;
            const proxiedStorage = new Proxy(originalStorage, {
                get(target, prop, receiver) {
                    if (prop === 'managed') {
                        return fakeManaged;
                    }
                    const value = Reflect.get(target, prop, receiver);
                    return typeof value === 'function' ? value.bind(target) : value;
                },
            });
            Object.defineProperty(g.chrome, 'storage', {
                value: proxiedStorage,
                configurable: true,
                writable: true,
            });
        }
    }, policy);
}

function findIdatPayloadLength(pngBuffer: Buffer): number {
    let offset = 8; // Skip 8-byte PNG signature
    let totalIdatBytes = 0;
    while (offset + 12 <= pngBuffer.length) {
        const chunkLen = pngBuffer.readUInt32BE(offset);
        const chunkType = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
        if (chunkType === 'IDAT') {
            totalIdatBytes += chunkLen;
        }
        offset += 12 + chunkLen;
    }
    return totalIdatBytes;
}

function createMockControlAdapter(options: {
    Snapshot: BrowserPageStateSnapshot;
    OnMutate: (verb: string) => void;
}): IBrowserControlAdapter {
    return {
        BackendMode: 'content-script',
        Navigate: async (url: string, _guard?: BrowserExecutionGuard): Promise<BrowserOperationResult<{ Url: string }>> => {
            options.OnMutate('Navigate');
            return { Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { Url: url } };
        },
        GetPageState: async (): Promise<BrowserOperationResult<BrowserPageStateSnapshot>> => ({
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: options.Snapshot,
        }),
        ClickElement: async (
            req: BrowserClickRequest
        ): Promise<BrowserOperationResult<{ ClickedIndex?: number; Selector?: string; Healed: boolean }>> => {
            options.OnMutate('ClickElement');
            return {
                Success: true,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                Data: { ClickedIndex: req.Index, Selector: req.Selector, Healed: false },
            };
        },
        FillInput: async (
            req: BrowserFillInputRequest
        ): Promise<BrowserOperationResult<{ FilledIndex?: number; Selector?: string; Healed: boolean }>> => {
            options.OnMutate('FillInput');
            return {
                Success: true,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                Data: { FilledIndex: req.Index, Selector: req.Selector, Healed: false },
            };
        },
        Scroll: async (
            _req: BrowserScrollRequest
        ): Promise<BrowserOperationResult<{ ScrollX: number; ScrollY: number }>> => {
            options.OnMutate('Scroll');
            return {
                Success: true,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                Data: { ScrollX: 0, ScrollY: 200 },
            };
        },
        HighlightElement: async (
            _req: BrowserCoachMarkRequest
        ): Promise<BrowserOperationResult<{ HighlightId: string }>> => ({
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: { HighlightId: 'hl-1' },
        }),
        ClearHighlights: async (): Promise<BrowserOperationResult<{ ClearedCount: number }>> => ({
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: { ClearedCount: 1 },
        }),
        WaitForUserAction: async (
            req: BrowserWaitForActionRequest
        ): Promise<BrowserOperationResult<{ Completed: boolean; TriggeredBy: string }>> => ({
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: { Completed: true, TriggeredBy: req.ActionKind },
        }),
        CaptureScreenshot: async (): Promise<BrowserOperationResult<{ Base64Jpeg: string }>> => ({
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: { Base64Jpeg: 'dGVzdA==' },
        }),
        DetachDebugger: async (): Promise<void> => {},
    };
}

describe('4-Brand Live Playwright Chromium (--load-extension) E2E Verification', () => {
    let buildRootDir = '';
    let multiTenantMetadataDir = '';
    let fixtureServer: LocalFixtureServerHandle | null = null;
    const builtBrands = new Map<FourBrandSlug, BuildFromMetadataResult>();

    beforeAll(async () => {
        buildRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-4brand-e2e-'));
        multiTenantMetadataDir = createMultiTenantMetadataFixture(buildRootDir);
        const builder = new ExtensionBrandBuilder();

        for (const spec of FOUR_BRAND_SPECS) {
            const built = builder.BuildFromMetadata({
                MetadataDir: spec.UseRepoMetadata ? REPO_METADATA_DIR : multiTenantMetadataDir,
                ApplicationName: spec.ApplicationName,
                TargetBrowsers: ['chrome'],
                OutputRootDir: buildRootDir,
                CreateZipArchive: false,
            });
            builtBrands.set(spec.Slug, built);
        }

        fixtureServer = await startLocalFixtureServer();
    }, 60000);

    afterAll(async () => {
        if (fixtureServer) {
            await fixtureServer.Close();
        }
        if (buildRootDir && fs.existsSync(buildRootDir)) {
            fs.rmSync(buildRootDir, { recursive: true, force: true });
        }
    });

    it('stamps all 4 brands with valid MV3 artifacts and distinct real rasterized 16/32/48/128 PNG icons', () => {
        const requiredFiles = [
            'managed-schema.json',
            'manifest.json',
            'brand-config.json',
            'brand-config.js',
            'brand-theme.css',
            'sidepanel.html',
            'offscreen.html',
            'mic-permission.html',
            'service-worker.js',
            'content-script.js',
        ];

        const pngBuffersBySize = new Map<number, Map<FourBrandSlug, Buffer>>();
        for (const size of EXPECTED_ICON_SIZES) {
            pngBuffersBySize.set(size, new Map<FourBrandSlug, Buffer>());
        }

        for (const spec of FOUR_BRAND_SPECS) {
            const built = builtBrands.get(spec.Slug);
            expect(built).toBeDefined();
            const unpackedDir = built!.PrimaryResult.UnpackedDir;

            for (const relFile of requiredFiles) {
                const fullPath = path.join(unpackedDir, relFile);
                expect(fs.existsSync(fullPath), `${spec.Slug} missing ${relFile}`).toBe(true);
                expect(fs.statSync(fullPath).size, `${spec.Slug} empty ${relFile}`).toBeGreaterThan(20);
            }

            // Validate parsed JSON artifacts
            const manifest = JSON.parse(
                fs.readFileSync(path.join(unpackedDir, 'manifest.json'), 'utf8')
            ) as { manifest_version: number; name: string; storage?: { managed_schema?: string } };
            expect(manifest.manifest_version).toBe(3);
            expect(manifest.storage?.managed_schema).toBe('managed-schema.json');

            const managedSchema = JSON.parse(
                fs.readFileSync(path.join(unpackedDir, 'managed-schema.json'), 'utf8')
            ) as { type: string; properties: Record<string, { type: string }> };
            expect(managedSchema.type).toBe('object');
            expect(Object.keys(managedSchema.properties)).toEqual(
                expect.arrayContaining([
                    'LockedServerUrl',
                    'AllowedServerUrls',
                    'LockedSupportPermissionCeiling',
                    'LockedExposureCeiling',
                    'TenantOrganizationID',
                ])
            );

            const brandConfig = JSON.parse(
                fs.readFileSync(path.join(unpackedDir, 'brand-config.json'), 'utf8')
            ) as { BrandSlug: string; AssistantDisplayName: string; Tagline: string; PlatformDisplayName: string };
            expect(brandConfig.BrandSlug).toBe(spec.Slug);
            expect(brandConfig.AssistantDisplayName).toBe(spec.ExpectedAssistantName);
            expect(brandConfig.Tagline).toBe(spec.ExpectedTagline);
            expect(brandConfig.PlatformDisplayName).toBe(spec.ExpectedPlatformName);

            // Validate real rasterized PNG icons at 16, 32, 48, 128
            for (const size of EXPECTED_ICON_SIZES) {
                const iconPath = path.join(unpackedDir, 'icons', `icon-${size}.png`);
                expect(fs.existsSync(iconPath), `${spec.Slug} missing icon-${size}.png`).toBe(true);
                const buf = fs.readFileSync(iconPath);
                expect(buf.length).toBeGreaterThanOrEqual(33);
                expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
                expect(buf.readUInt32BE(8)).toBe(13);
                expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
                const dims = ParsePngDimensions(buf);
                expect(dims).toEqual({ Width: size, Height: size });
                expect(findIdatPayloadLength(buf)).toBeGreaterThan(16);
                pngBuffersBySize.get(size)!.set(spec.Slug, buf);
            }
        }

        // Every pair of differently-colored brands must have distinct PNG pixel bytes at every size
        for (const size of EXPECTED_ICON_SIZES) {
            const byBrand = pngBuffersBySize.get(size)!;
            const slugs = FOUR_BRAND_SPECS.map((s) => s.Slug);
            for (let i = 0; i < slugs.length; i++) {
                for (let j = i + 1; j < slugs.length; j++) {
                    const bufA = byBrand.get(slugs[i])!;
                    const bufB = byBrand.get(slugs[j])!;
                    expect(
                        bufA.equals(bufB),
                        `Expected distinct ${size}x${size} PNG bytes for ${slugs[i]} vs ${slugs[j]}`
                    ).toBe(false);
                }
            }
        }
    });

    it.skipIf(skipChromiumTests)(
        'boots all 4 brands in live Chromium (--load-extension), verifies zero CSP/console errors, zero white-label MemberJunction leaks across ALL stamped files, distinct --mj-* tokens, and dual-viewport responsiveness with populated dossier & open drawers',
        async () => {
            const observedPrimaryTokens = new Map<FourBrandSlug, string>();
            const binaryExtensions = new Set(['.png', '.woff2', '.ttf', '.ico', '.svg', '.map']);
            const viewports = [
                { width: 360, height: 780 },
                { width: 440, height: 900 },
                { width: 768, height: 900 },
            ];

            for (const spec of FOUR_BRAND_SPECS) {
                const built = builtBrands.get(spec.Slug)!;
                const unpackedDir = built.PrimaryResult.UnpackedDir;

                // Full recursive static white-label artifact leak audit across EVERY stamped text file
                const recursiveEntries = fs.readdirSync(unpackedDir, { recursive: true }) as string[];
                const scannedStampedFiles: string[] = [];
                for (const relPath of recursiveEntries) {
                    const fullPath = path.join(unpackedDir, relPath);
                    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
                        continue;
                    }
                    const ext = path.extname(relPath).toLowerCase();
                    if (binaryExtensions.has(ext)) {
                        continue;
                    }
                    const baseName = path.basename(relPath);
                    // Exclude pre-compiled Angular runtime bundles containing @memberjunction/* library internals
                    if (
                        baseName === 'main.js' ||
                        baseName === 'polyfills.js' ||
                        /^chunk-[A-Z0-9]+\.js$/i.test(baseName)
                    ) {
                        continue;
                    }
                    scannedStampedFiles.push(relPath);
                    if (spec.IsWhiteLabel) {
                        const content = fs.readFileSync(fullPath, 'utf8');
                        expect(
                            /memberjunction/i.test(content),
                            `White-label brand "${spec.Slug}" leaked "MemberJunction" in ${relPath}`
                        ).toBe(false);
                    }
                }
                for (const mustScan of [
                    'manifest.json',
                    'brand-config.json',
                    'brand-config.js',
                    'managed-schema.json',
                    'brand-theme.css',
                    'sidepanel.html',
                    'offscreen.html',
                    'mic-permission.html',
                    'service-worker.js',
                    'content-script.js',
                    'offscreen-audio.js',
                    'mj-audio-worklets.js',
                    'mic-permission.js',
                ]) {
                    expect(
                        scannedStampedFiles,
                        `${spec.Slug} recursive scan should cover ${mustScan}`
                    ).toContain(mustScan);
                }
                if (!spec.IsWhiteLabel) {
                    const manifestStr = fs.readFileSync(path.join(unpackedDir, 'manifest.json'), 'utf8');
                    expect(manifestStr).toContain('MemberJunction');
                }

                const chromeHandle = await launchChromiumWithExtension(unpackedDir);
                try {
                    expect(chromeHandle.ExtensionId.length).toBeGreaterThan(10);

                    // Open a real /workspace web tab so the sidepanel scans and populates PageDossier
                    const webPage = await chromeHandle.Context.newPage();
                    await webPage.goto(`${fixtureServer!.BaseUrl}/workspace`, {
                        waitUntil: 'domcontentloaded',
                    });
                    const pingRes = await waitForContentScriptReady(chromeHandle.Context, webPage, 15000);
                    expect(pingRes.BrandSlug).toBe(spec.Slug);
                    // CWS compliance: non-portal third-party origins must NOT have data-mj-extension-* attributes stamped on <html>
                    expect(await webPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();
                    expect(await webPage.getAttribute('html', 'data-mj-extension-brand')).toBeNull();

                    const page = await chromeHandle.Context.newPage();
                    const trackers = await attachCspAndErrorTrackers(page);

                    // Deterministically fulfill /auth/providers and /auth/login-screen discovery probes so offline runs emit 0 network console errors
                    await page.route('**/auth/providers', async (route) => {
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: '[]',
                        });
                    });
                    await page.route(/\/auth\/login-screen(\?|$)/, async (route) => {
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: '{}',
                        });
                    });

                    await page.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                        waitUntil: 'domcontentloaded',
                    });
                    await page.waitForSelector('mj-extension-sidepanel-app', { timeout: 15000 });
                    await page.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                        timeout: 15000,
                    });

                    const setDrawerState = async (
                        drawerSelector: string,
                        toggleSelector: string,
                        desiredOpen: boolean
                    ): Promise<void> => {
                        const isOpen = await page.locator(drawerSelector).isVisible();
                        if (isOpen !== desiredOpen) {
                            await page.click(toggleSelector);
                            if (desiredOpen) {
                                await page.waitForSelector(drawerSelector, { state: 'visible', timeout: 5000 });
                            } else {
                                await page.waitForSelector(drawerSelector, { state: 'hidden', timeout: 5000 });
                            }
                        }
                    };

                    // Activate the /workspace tab and trigger a real ScanActiveTab() so PageDossier is populated
                    await activateWebTabViaServiceWorker(chromeHandle.Context, webPage.url());
                    await setDrawerState('#mj-settings-drawer', '#mj-btn-toggle-settings', true);
                    await page.click('#mj-btn-scan-tab');
                    await setDrawerState('#mj-settings-drawer', '#mj-btn-toggle-settings', false);
                    await setDrawerState('#mj-auth-drawer', '#mj-btn-toggle-auth', false);
                    await page.waitForSelector('.mj-entity-hero', { timeout: 10000 });
                    const entityName = await page.locator('.mj-entity-name').first().textContent();
                    expect(entityName ?? '').toContain('Acme');

                    // Verify standalone Angular 21 mount (zero <iframe>, zero <mj-shell>) + brand identity
                    const bootMetrics = await page.evaluate(() => {
                        const root = document.querySelector('mj-extension-sidepanel-app');
                        const titleEl = document.querySelector('.mj-sidepanel-title');
                        const taglineEl = document.querySelector('.mj-sidepanel-tagline');
                        const cs = getComputedStyle(document.documentElement);
                        return {
                            docTitle: document.title,
                            rootHtmlLen: root?.innerHTML.length ?? 0,
                            iframeCount: document.querySelectorAll('iframe').length,
                            mjShellCount: document.querySelectorAll('mj-shell').length,
                            headerTitle: titleEl?.textContent?.trim() ?? '',
                            tagline: taglineEl?.textContent?.trim() ?? '',
                            tokens: {
                                brandPrimary: cs.getPropertyValue('--mj-brand-primary').trim(),
                                brandOnPrimary: cs.getPropertyValue('--mj-brand-on-primary').trim(),
                                bgPage: cs.getPropertyValue('--mj-bg-page').trim(),
                                bgSurface: cs.getPropertyValue('--mj-bg-surface').trim(),
                                textPrimary: cs.getPropertyValue('--mj-text-primary').trim(),
                                borderDefault: cs.getPropertyValue('--mj-border-default').trim(),
                                fontFamily: cs.getPropertyValue('--mj-font-family').trim(),
                            },
                        };
                    });

                    expect(bootMetrics.rootHtmlLen).toBeGreaterThan(1000);
                    expect(bootMetrics.iframeCount).toBe(0);
                    expect(bootMetrics.mjShellCount).toBe(0);
                    expect(bootMetrics.docTitle).toBe(spec.ExpectedTitle);
                    expect(bootMetrics.headerTitle).toBe(spec.ExpectedAssistantName);
                    expect(bootMetrics.tagline).toContain('127.0.0.1');

                    // Verify all required --mj-* semantic CSS custom properties are populated
                    expect(bootMetrics.tokens.brandPrimary.length).toBeGreaterThan(0);
                    expect(bootMetrics.tokens.brandOnPrimary.length).toBeGreaterThan(0);
                    expect(bootMetrics.tokens.bgPage.length).toBeGreaterThan(0);
                    expect(bootMetrics.tokens.bgSurface.length).toBeGreaterThan(0);
                    expect(bootMetrics.tokens.textPrimary.length).toBeGreaterThan(0);
                    expect(bootMetrics.tokens.borderDefault.length).toBeGreaterThan(0);
                    expect(bootMetrics.tokens.fontFamily.length).toBeGreaterThan(0);
                    observedPrimaryTokens.set(spec.Slug, bootMetrics.tokens.brandPrimary);

                    // Audit rendered DOM text, title, aria-labels, and controls across all tabs + drawers
                    await setDrawerState('#mj-auth-drawer', '#mj-btn-toggle-auth', true);
                    const authDrawerText = await page.evaluate(() => document.body.innerText);
                    await setDrawerState('#mj-settings-drawer', '#mj-btn-toggle-settings', true);
                    const domAudit = await page.evaluate(() => {
                        const ariaLabels = Array.from(document.querySelectorAll('[aria-label]')).map(
                            (el) => el.getAttribute('aria-label') ?? ''
                        );
                        const titles = Array.from(document.querySelectorAll('[title]')).map(
                            (el) => el.getAttribute('title') ?? ''
                        );
                        const placeholders = Array.from(document.querySelectorAll('[placeholder]')).map(
                            (el) => el.getAttribute('placeholder') ?? ''
                        );
                        return {
                            docTitle: document.title,
                            bodyText: document.body.innerText,
                            ariaLabels,
                            titles,
                            placeholders,
                        };
                    });

                    await page.click('[data-tab="chat"]');
                    const chatTabText = await page.evaluate(() => document.body.innerText);
                    await page.click('[data-tab="guide"]');
                    const actionsTabText = await page.evaluate(() => document.body.innerText);
                    await page.click('[data-tab="overview"]');
                    await setDrawerState('#mj-settings-drawer', '#mj-btn-toggle-settings', false);
                    await setDrawerState('#mj-auth-drawer', '#mj-btn-toggle-auth', false);
                    await page.waitForSelector('.mj-entity-hero', { timeout: 10000 });

                    const combinedVisibleStrings = [
                        domAudit.docTitle,
                        domAudit.bodyText,
                        authDrawerText,
                        chatTabText,
                        actionsTabText,
                        ...domAudit.ariaLabels,
                        ...domAudit.titles,
                        ...domAudit.placeholders,
                    ].join('\n');

                    if (spec.IsWhiteLabel) {
                        expect(
                            /memberjunction/i.test(combinedVisibleStrings),
                            `White-label brand "${spec.Slug}" leaked "MemberJunction" in rendered DOM`
                        ).toBe(false);
                    } else {
                        expect(domAudit.docTitle).toContain('MemberJunction');
                        expect(combinedVisibleStrings).toContain('MemberJunction');
                    }

                    // Multi-viewport responsiveness assertions: 360x780, 440x900, 768x900
                    // Verified with populated PageDossier AND with Settings + Auth drawers open!
                    for (const vp of viewports) {
                        await page.setViewportSize(vp);

                        // 1. Populated /workspace PageDossier state
                        const layoutMetrics = await page.evaluate(() => {
                            const header = document.querySelector('.mj-sidepanel-header')?.getBoundingClientRect();
                            const brandMark = document.querySelector('.mj-brand-mark')?.getBoundingClientRect();
                            const brandTitle = document.querySelector('.mj-sidepanel-title')?.getBoundingClientRect();
                            const navTabs = document.querySelector('.mj-nav-tabs')?.getBoundingClientRect();
                            const mainView = document.querySelector('main.mj-main-viewport')?.getBoundingClientRect();
                            const dossierHero = document.querySelector('.mj-entity-hero')?.getBoundingClientRect();
                            return {
                                innerWidth: window.innerWidth,
                                scrollWidth: document.documentElement.scrollWidth,
                                header: header ? { left: header.left, right: header.right, width: header.width, height: header.height } : null,
                                brandMark: brandMark ? { left: brandMark.left, right: brandMark.right, width: brandMark.width, height: brandMark.height } : null,
                                brandTitle: brandTitle ? { left: brandTitle.left, right: brandTitle.right, width: brandTitle.width, height: brandTitle.height } : null,
                                navTabs: navTabs ? { left: navTabs.left, right: navTabs.right, width: navTabs.width, height: navTabs.height } : null,
                                mainView: mainView ? { left: mainView.left, right: mainView.right, width: mainView.width, height: mainView.height } : null,
                                dossierHero: dossierHero ? { left: dossierHero.left, right: dossierHero.right, width: dossierHero.width, height: dossierHero.height } : null,
                            };
                        });

                        expect(
                            layoutMetrics.scrollWidth,
                            `${spec.Slug} horizontal overflow at ${vp.width}x${vp.height} (dossier)`
                        ).toBeLessThanOrEqual(layoutMetrics.innerWidth + 1);

                        for (const [name, box] of Object.entries({
                            header: layoutMetrics.header,
                            brandMark: layoutMetrics.brandMark,
                            brandTitle: layoutMetrics.brandTitle,
                            navTabs: layoutMetrics.navTabs,
                            mainView: layoutMetrics.mainView,
                            dossierHero: layoutMetrics.dossierHero,
                        })) {
                            expect(box, `${spec.Slug} missing ${name} box at ${vp.width}x${vp.height}`).not.toBeNull();
                            expect(box!.width).toBeGreaterThan(0);
                            expect(box!.height).toBeGreaterThan(0);
                            expect(box!.left).toBeGreaterThanOrEqual(-1);
                            expect(box!.right).toBeLessThanOrEqual(layoutMetrics.innerWidth + 1);
                        }

                        // 2. Settings drawer open (verify .mj-drawer-header & trust controls visible, non-clipped, zero overflow)
                        await setDrawerState('#mj-settings-drawer', '#mj-btn-toggle-settings', true);
                        const settingsMetrics = await page.evaluate(() => {
                            const drawer = document.querySelector('#mj-settings-drawer')?.getBoundingClientRect();
                            const drawerHeader = document.querySelector('#mj-settings-drawer .mj-drawer-header')?.getBoundingClientRect();
                            const permSelect = document.querySelector('#mj-select-support-permission')?.getBoundingClientRect();
                            return {
                                innerWidth: window.innerWidth,
                                scrollWidth: document.documentElement.scrollWidth,
                                drawer: drawer ? { left: drawer.left, right: drawer.right, width: drawer.width, height: drawer.height } : null,
                                drawerHeader: drawerHeader ? { left: drawerHeader.left, right: drawerHeader.right, width: drawerHeader.width, height: drawerHeader.height } : null,
                                permSelect: permSelect ? { left: permSelect.left, right: permSelect.right, width: permSelect.width, height: permSelect.height } : null,
                            };
                        });
                        expect(
                            settingsMetrics.scrollWidth,
                            `${spec.Slug} horizontal overflow at ${vp.width}x${vp.height} (settings drawer)`
                        ).toBeLessThanOrEqual(settingsMetrics.innerWidth + 1);
                        for (const [name, box] of Object.entries({
                            drawer: settingsMetrics.drawer,
                            drawerHeader: settingsMetrics.drawerHeader,
                            permSelect: settingsMetrics.permSelect,
                        })) {
                            expect(box, `${spec.Slug} missing settings ${name} at ${vp.width}x${vp.height}`).not.toBeNull();
                            expect(box!.width).toBeGreaterThan(0);
                            expect(box!.height).toBeGreaterThan(0);
                            expect(box!.left).toBeGreaterThanOrEqual(-1);
                            expect(box!.right).toBeLessThanOrEqual(settingsMetrics.innerWidth + 1);
                        }

                        // 3. Auth drawer open (verify .mj-drawer-header & auth controls visible, non-clipped, zero overflow)
                        await setDrawerState('#mj-auth-drawer', '#mj-btn-toggle-auth', true);
                        const authMetrics = await page.evaluate(() => {
                            const drawer = document.querySelector('#mj-auth-drawer')?.getBoundingClientRect();
                            const drawerHeader = document.querySelector('#mj-auth-drawer .mj-drawer-header')?.getBoundingClientRect();
                            return {
                                innerWidth: window.innerWidth,
                                scrollWidth: document.documentElement.scrollWidth,
                                drawer: drawer ? { left: drawer.left, right: drawer.right, width: drawer.width, height: drawer.height } : null,
                                drawerHeader: drawerHeader ? { left: drawerHeader.left, right: drawerHeader.right, width: drawerHeader.width, height: drawerHeader.height } : null,
                            };
                        });
                        expect(
                            authMetrics.scrollWidth,
                            `${spec.Slug} horizontal overflow at ${vp.width}x${vp.height} (auth drawer)`
                        ).toBeLessThanOrEqual(authMetrics.innerWidth + 1);
                        for (const [name, box] of Object.entries({
                            drawer: authMetrics.drawer,
                            drawerHeader: authMetrics.drawerHeader,
                        })) {
                            expect(box, `${spec.Slug} missing auth ${name} at ${vp.width}x${vp.height}`).not.toBeNull();
                            expect(box!.width).toBeGreaterThan(0);
                            expect(box!.height).toBeGreaterThan(0);
                            expect(box!.left).toBeGreaterThanOrEqual(-1);
                            expect(box!.right).toBeLessThanOrEqual(authMetrics.innerWidth + 1);
                        }
                        await setDrawerState('#mj-auth-drawer', '#mj-btn-toggle-auth', false);
                    }

                    // Zero runtime errors or CSP violations
                    expect(trackers.PageErrors).toEqual([]);
                    expect(trackers.ConsoleErrors).toEqual([]);
                    expect(await trackers.ReadCspViolations()).toEqual([]);

                    await page.close();
                    await webPage.close();
                } finally {
                    await chromeHandle.Close();
                }
            }

            // All 4 brands must derive distinct --mj-brand-primary values from their distinct Brand Kits
            expect(new Set(observedPrimaryTokens.values()).size).toBe(4);
        },
        120000
    );

    it.skipIf(skipChromiumTests)(
        'refuses mutating & highlight verbs under SeeOnly and succeeds under ActSupervised across SupportPermissionLadder, LocalBrowserChannel, and live extension sidepanel tool-bridge',
        async () => {
            // 1. SupportPermissionLadder direct matrix
            for (const mutatingVerb of ['ClickElement', 'FillInput', 'Scroll', 'PressKey', 'SelectOption', 'Navigate']) {
                const decision = SupportPermissionLadder.EvaluateVerb(mutatingVerb, 'SeeOnly');
                expect(decision.Allowed, `Expected SeeOnly to refuse ${mutatingVerb}`).toBe(false);
                expect(decision.ErrorCode).toBe('support_permission_mutating_blocked');
            }
            for (const highlightVerb of ['HighlightElement', 'ClearHighlights']) {
                const decision = SupportPermissionLadder.EvaluateVerb(highlightVerb, 'SeeOnly');
                expect(decision.Allowed, `Expected SeeOnly to refuse ${highlightVerb}`).toBe(false);
                expect(decision.ErrorCode).toBe('support_permission_highlight_blocked');
            }
            for (const readVerb of ['GetPageContext', 'GetPageText', 'DescribePage', 'GetActiveTabPageState', 'ReadPage']) {
                const decision = SupportPermissionLadder.EvaluateVerb(readVerb, 'SeeOnly');
                expect(decision.Allowed, `Expected SeeOnly to allow ${readVerb}`).toBe(true);
            }

            // 2. LocalBrowserChannel enforcement under SeeOnly
            const mutatedVerbs: string[] = [];
            const snapshot: BrowserPageStateSnapshot = {
                Url: `${fixtureServer!.BaseUrl}/workspace`,
                Title: 'Acme Account Workspace',
                Hostname: '127.0.0.1',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Acme Manufacturing Account',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
            const channel = new LocalBrowserChannel();
            channel.SetAdapter(
                createMockControlAdapter({
                    Snapshot: snapshot,
                    OnMutate: (verb) => mutatedVerbs.push(verb),
                })
            );
            channel.ApplyExposure({ User: 'state' });
            channel.SetSupportPermissionPolicy({ UserRequestedLevel: 'SeeOnly' });

            const readResult = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(readResult.Success).toBe(true);

            for (const [verb, args] of [
                ['ClickElement', { selector: '#save-action-btn' }],
                ['FillInput', { selector: '#customer-note', value: 'blocked' }],
                ['PressKey', { key: 'Enter' }],
                ['SelectOption', { selector: '#priority-select', value: 'high' }],
                ['Navigate', { url: `${fixtureServer!.BaseUrl}/checkout-cc-only` }],
            ] as const) {
                const res = await channel.ApplyVerb(verb, { ...args }, 'agent');
                expect(res.Success, `LocalBrowserChannel should refuse ${verb} in SeeOnly`).toBe(false);
                expect(res.ErrorCode).toBe('support_permission_mutating_blocked');
            }
            expect(mutatedVerbs).toEqual([]);

            // 3. Live Chromium extension sidepanel tool-bridge: refused in SeeOnly, succeeds in ActSupervised
            const unpackedDir = builtBrands.get('acme-assist')!.PrimaryResult.UnpackedDir;
            const chromeHandle = await launchChromiumWithExtension(unpackedDir);
            try {
                const webPage = await chromeHandle.Context.newPage();
                await webPage.goto(`${fixtureServer!.BaseUrl}/workspace`, { waitUntil: 'domcontentloaded' });
                await waitForContentScriptReady(chromeHandle.Context, webPage, 15000);
                expect(await webPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

                const sidePanelPage = await chromeHandle.Context.newPage();
                await sidePanelPage.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                    waitUntil: 'domcontentloaded',
                });
                await sidePanelPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                    timeout: 15000,
                });

                await activateWebTabViaServiceWorker(chromeHandle.Context, webPage.url());

                const setPermissionLevel = async (level: string): Promise<void> => {
                    await sidePanelPage.evaluate((lvl) => {
                        const permSelect = document.getElementById('mj-select-support-permission') as HTMLSelectElement | null;
                        if (!permSelect) {
                            throw new Error('Missing #mj-select-support-permission element');
                        }
                        permSelect.value = lvl;
                        permSelect.dispatchEvent(new Event('change', { bubbles: true }));
                    }, level);
                };

                await setPermissionLevel('SeeOnly');

                // Non-mutating read succeeds in SeeOnly
                const liveRead = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_GET_PAGE_STATE');
                expect(liveRead.Url).toContain('/workspace');
                expect(liveRead.Title).toBe('Acme Account Workspace');
                expect((liveRead.InteractiveElements ?? []).length).toBeGreaterThan(0);

                // Supported mutating and highlight commands MUST be deterministically refused in SeeOnly
                const blockedInSeeOnly: Array<{
                    Command: string;
                    Payload: Record<string, string | number | boolean>;
                    ExpectedCode: string;
                }> = [
                    {
                        Command: 'MJ_CS_CLICK_ELEMENT',
                        Payload: { Selector: '#save-action-btn' },
                        ExpectedCode: 'support_permission_mutating_blocked',
                    },
                    {
                        Command: 'MJ_CS_FILL_INPUT',
                        Payload: { Selector: '#customer-note', Value: 'Mutated' },
                        ExpectedCode: 'support_permission_mutating_blocked',
                    },
                    {
                        Command: 'MJ_CS_SCROLL',
                        Payload: { Direction: 'down', AmountPx: 250 },
                        ExpectedCode: 'support_permission_mutating_blocked',
                    },
                    {
                        Command: 'MJ_CS_NAVIGATE',
                        Payload: { Url: `${fixtureServer!.BaseUrl}/checkout-cc-only` },
                        ExpectedCode: 'support_permission_mutating_blocked',
                    },
                    {
                        Command: 'MJ_CS_HIGHLIGHT_ELEMENT',
                        Payload: { Selector: '#save-action-btn', Label: 'Step 1' },
                        ExpectedCode: 'support_permission_highlight_blocked',
                    },
                    {
                        Command: 'MJ_CS_CLEAR_HIGHLIGHTS',
                        Payload: {},
                        ExpectedCode: 'support_permission_highlight_blocked',
                    },
                ];

                for (const entry of blockedInSeeOnly) {
                    const res = await dispatchSidePanelToolCommand(sidePanelPage, entry.Command, entry.Payload);
                    expect(res.Success, `Sidepanel bridge should refuse ${entry.Command} in SeeOnly`).toBe(false);
                    expect(res.ErrorCode).toBe(entry.ExpectedCode);
                }

                // Confirm zero DOM mutation occurred on the live workspace tab under SeeOnly
                const postSeeOnlyState = await webPage.evaluate(() => ({
                    clicked: document.body.dataset.clicked ?? null,
                    noteValue: (document.getElementById('customer-note') as HTMLInputElement | null)?.value ?? '',
                    scrollY: window.scrollY,
                    hasHighlight: Boolean(document.getElementById('mj-ext-coach-mark-host')),
                    url: window.location.href,
                }));
                expect(postSeeOnlyState.clicked).toBeNull();
                expect(postSeeOnlyState.noteValue).toBe('Initial note');
                expect(postSeeOnlyState.scrollY).toBe(0);
                expect(postSeeOnlyState.hasHighlight).toBe(false);
                expect(postSeeOnlyState.url).toContain('/workspace');

                // Now switch to ActSupervised and prove all 5 real commands SUCCEED on the live workspace tab!
                await setPermissionLevel('ActSupervised');

                const hlRes = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_HIGHLIGHT_ELEMENT', {
                    Selector: '#save-action-btn',
                    Label: 'Click Save',
                });
                expect(hlRes.Success).not.toBe(false);
                expect(await webPage.evaluate(() => Boolean(document.getElementById('mj-ext-coach-mark-host')))).toBe(true);

                const clearHlRes = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_CLEAR_HIGHLIGHTS');
                expect(clearHlRes.Success).not.toBe(false);
                expect(await webPage.evaluate(() => Boolean(document.getElementById('mj-ext-coach-mark-host')))).toBe(false);

                const scrollRes = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_SCROLL', {
                    Direction: 'down',
                    AmountPx: 250,
                });
                expect(scrollRes.Success).toBe(true);
                expect(await webPage.evaluate(() => window.scrollY)).toBeGreaterThan(0);

                const fillRes = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_FILL_INPUT', {
                    Selector: '#customer-note',
                    Value: 'Updated via ActSupervised',
                });
                expect(fillRes.Success).not.toBe(false);

                const clickRes = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_CLICK_ELEMENT', {
                    Selector: '#save-action-btn',
                });
                expect(clickRes.Success).not.toBe(false);

                const postActState = await webPage.evaluate(() => ({
                    clicked: document.body.dataset.clicked ?? null,
                    noteValue: (document.getElementById('customer-note') as HTMLInputElement | null)?.value ?? '',
                }));
                expect(postActState.clicked).toBe('true');
                expect(postActState.noteValue).toBe('Updated via ActSupervised');

                await sidePanelPage.close();
                await webPage.close();
            } finally {
                await chromeHandle.Close();
            }
        },
        60000
    );

    it.skipIf(skipChromiumTests)(
        'enforces PreActSupervisorHook zero-DOM metadata contract, deny verdict, and fail-closed exception handling across LocalBrowserChannel AND live Chromium side panel',
        async () => {
            const mutatedVerbs: string[] = [];
            const rawDomSecret = '<div>TOP_SECRET_RAW_DOM_HTML_NODE</div>';
            const excerptSecret = 'VISIBLE_TEXT_EXCERPT_CONFIDENTIAL_999';
            const selectorSecret = '#ultra-secret-selector-xyz';
            const inputSecret = 'SuperSecretPayrollValue_4242';
            const labelSecret = 'ConfidentialLabelString_777';

            const snapshot: BrowserPageStateSnapshot = {
                Url: 'https://portal.acme.example.com/accounts/42',
                Title: 'Acme Portal',
                Hostname: 'portal.acme.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: `${rawDomSecret} ${excerptSecret}`,
                OpenGraph: { description: rawDomSecret },
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: { RawSnippet: excerptSecret },
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };

            const channel = new LocalBrowserChannel();
            channel.SetAdapter(
                createMockControlAdapter({
                    Snapshot: snapshot,
                    OnMutate: (verb) => mutatedVerbs.push(verb),
                })
            );
            channel.ApplyExposure({ User: 'state' });
            channel.SetManagedPolicy({
                TenantOrganizationID: 'tenant-acme-001',
            });
            channel.SetSupportPermissionPolicy({ UserRequestedLevel: 'ActSupervised' });
            await channel.UpdatePageSnapshot(snapshot);

            // 1. Allow verdict: verify zero-DOM metadata invariant
            const capturedContexts: PreActSupervisorContext[] = [];
            const allowSpy: PreActSupervisorHook = (ctx) => {
                capturedContexts.push(ctx);
                return { Allow: true };
            };
            channel.SetPreActSupervisorHook(allowSpy);

            const fillRes = await channel.ApplyVerb(
                'FillInput',
                {
                    selector: selectorSecret,
                    value: inputSecret,
                    label: labelSecret,
                    actionKind: 'fill',
                },
                'agent'
            );
            expect(fillRes.Success).toBe(true);
            expect(capturedContexts).toHaveLength(1);
            expect(mutatedVerbs).toEqual(['FillInput']);

            const ctx = capturedContexts[0];
            expect(ctx.Verb).toBe('FillInput');
            expect(ctx.IsMutating).toBe(true);
            expect(ctx.SanitizedMetadata.TargetUrlHostname).toBe('portal.acme.example.com');
            expect(ctx.SanitizedMetadata.HasSelector).toBe(true);
            expect(ctx.SanitizedMetadata.HasInputValue).toBe(true);
            expect(ctx.SanitizedMetadata.InputValueLength).toBe(inputSecret.length);
            expect(ctx.SanitizedMetadata.ActionKind).toBe('fill');
            expect(ctx.Policy.SupportPermissionLevel).toBe('ActSupervised');
            expect(ctx.Policy.TenantOrganizationID).toBe('tenant-acme-001');

            const serialized = JSON.stringify(ctx);
            expect(serialized).not.toContain(rawDomSecret);
            expect(serialized).not.toContain(excerptSecret);
            expect(serialized).not.toContain(selectorSecret);
            expect(serialized).not.toContain(inputSecret);
            expect(serialized).not.toContain(labelSecret);

            // 2. Deny verdict blocks execution before any DOM mutation
            mutatedVerbs.length = 0;
            channel.SetPreActSupervisorHook(() => ({
                Allow: false,
                Reason: 'Blocked by enterprise pre-act policy',
            }));
            const deniedRes = await channel.ApplyVerb(
                'ClickElement',
                { selector: '#delete-record' },
                'agent'
            );
            expect(deniedRes.Success).toBe(false);
            expect(deniedRes.ErrorCode).toBe('supervisor_denied');
            expect(deniedRes.Error).toContain('Blocked by enterprise pre-act policy');
            expect(mutatedVerbs).toEqual([]);

            // 3. Thrown exception fails closed with zero DOM mutation
            channel.SetPreActSupervisorHook(() => {
                throw new Error('Supervisor service unreachable');
            });
            const thrownRes = await channel.ApplyVerb(
                'Navigate',
                { url: 'https://portal.acme.example.com/settings' },
                'agent'
            );
            expect(thrownRes.Success).toBe(false);
            expect(mutatedVerbs).toEqual([]);

            // 4. Live Chromium Side Panel PreActSupervisorHook enforcement via real tool bridge
            const unpackedDir = builtBrands.get('acme-assist')!.PrimaryResult.UnpackedDir;
            const chromeHandle = await launchChromiumWithExtension(unpackedDir);
            try {
                const webPage = await chromeHandle.Context.newPage();
                await webPage.goto(`${fixtureServer!.BaseUrl}/workspace`, { waitUntil: 'domcontentloaded' });
                await waitForContentScriptReady(chromeHandle.Context, webPage, 15000);
                expect(await webPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

                const sidePanelPage = await chromeHandle.Context.newPage();
                await sidePanelPage.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                    waitUntil: 'domcontentloaded',
                });
                await sidePanelPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                    timeout: 15000,
                });

                await activateWebTabViaServiceWorker(chromeHandle.Context, webPage.url());
                await sidePanelPage.evaluate(() => {
                    const permSelect = document.getElementById('mj-select-support-permission') as HTMLSelectElement;
                    permSelect.value = 'ActSupervised';
                    permSelect.dispatchEvent(new Event('change', { bubbles: true }));
                });
                const initialScan = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_GET_PAGE_STATE');
                expect(initialScan.Url).toContain('/workspace');

                // Install live PreActSupervisorHook on the live Angular component via its host hook bridge
                await sidePanelPage.evaluate(() => {
                    interface LiveSupervisorHost {
                        __MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__?: (hook: (c: unknown) => unknown) => void;
                        __liveCapturedSupervisorContexts?: string[];
                    }
                    const win = window as unknown as LiveSupervisorHost;
                    if (typeof win.__MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__ !== 'function') {
                        throw new Error('Missing __MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__ on live sidepanel');
                    }
                    win.__liveCapturedSupervisorContexts = [];
                    win.__MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__((c: unknown) => {
                        win.__liveCapturedSupervisorContexts!.push(JSON.stringify(c));
                        return { Allow: false, Reason: 'Live Chromium supervisor denied click' };
                    });
                });

                const liveDeniedClick = await dispatchSidePanelToolCommand(sidePanelPage, 'MJ_CS_CLICK_ELEMENT', {
                    Selector: '#save-action-btn',
                });
                expect(liveDeniedClick.Success).toBe(false);
                expect(liveDeniedClick.ErrorCode).toBe('supervisor_denied');
                expect(liveDeniedClick.ErrorMessage).toContain('Live Chromium supervisor denied click');

                // Verify zero raw DOM/selector content crossed to the live supervisor AND zero DOM mutation occurred
                const liveCaptured = await sidePanelPage.evaluate(() => {
                    const win = window as unknown as { __liveCapturedSupervisorContexts?: string[] };
                    return win.__liveCapturedSupervisorContexts ?? [];
                });
                expect(liveCaptured.length).toBeGreaterThanOrEqual(1);
                expect(liveCaptured[0]).toContain('"Verb":"ClickElement"');
                expect(liveCaptured[0]).not.toContain('#save-action-btn');
                expect(liveCaptured[0]).not.toContain('Acme Manufacturing Account');
                expect(await webPage.evaluate(() => document.body.dataset.clicked ?? null)).toBeNull();

                await sidePanelPage.close();
                await webPage.close();
            } finally {
                await chromeHandle.Close();
            }
        },
        60000
    );

    it.skipIf(skipChromiumTests)(
        'enforces MDM chrome.storage.managed lock precedence, live runtime command blocking, split-origin portal handoff, and fail-closed malformed policy handling in live Chromium side panel',
        async () => {
            const unpackedDir = builtBrands.get('acme-assist')!.PrimaryResult.UnpackedDir;
            const chromeHandle = await launchChromiumWithExtension(unpackedDir);
            try {
                // Open a live /workspace tab so we can verify MDM runtime command enforcement
                const webPage = await chromeHandle.Context.newPage();
                await webPage.goto(`${fixtureServer!.BaseUrl}/workspace`, { waitUntil: 'domcontentloaded' });
                await waitForContentScriptReady(chromeHandle.Context, webPage, 15000);
                expect(await webPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

                // Case A: Strict valid enterprise managed policy (Exposure: none, SupportPermission: SeeOnly)
                const lockedPage = await chromeHandle.Context.newPage();
                await installManagedPolicyShim(lockedPage, {
                    LockedServerUrl: 'https://mdm-locked.acme.example.com/graphql',
                    AllowedServerUrls: ['https://mdm-locked.acme.example.com/graphql'],
                    LockedSupportPermissionCeiling: 'SeeOnly',
                    LockedExposureCeiling: 'none',
                    TenantOrganizationID: 'tenant-mdm-acme-42',
                });

                await lockedPage.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                    waitUntil: 'domcontentloaded',
                });
                await lockedPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                    timeout: 15000,
                });

                await lockedPage.click('#mj-btn-toggle-settings');
                await lockedPage.click('#mj-btn-toggle-auth');
                await lockedPage.click('#mj-auth-advanced-details summary');

                const mdmState = await lockedPage.evaluate(() => {
                    const mdmBadge = document.getElementById('mj-mdm-enforced-badge');
                    const permSelect = document.getElementById('mj-select-support-permission') as HTMLSelectElement | null;
                    const expSelect = document.getElementById('mj-select-exposure') as HTMLSelectElement | null;
                    const apiUrlInput = document.getElementById('mj-input-api-url') as HTMLInputElement | null;
                    const disabledPerms = permSelect
                        ? Array.from(permSelect.options).filter((o) => o.disabled).map((o) => o.value)
                        : [];
                    const disabledExposures = expSelect
                        ? Array.from(expSelect.options).filter((o) => o.disabled).map((o) => o.value)
                        : [];
                    return {
                        hasMdmBadge: Boolean(mdmBadge),
                        permissionValue: permSelect?.value ?? '',
                        exposureValue: expSelect?.value ?? '',
                        disabledPerms,
                        disabledExposures,
                        apiUrlValue: apiUrlInput?.value ?? '',
                        apiUrlDisabled: Boolean(apiUrlInput?.disabled),
                    };
                });

                expect(mdmState.hasMdmBadge).toBe(true);
                expect(mdmState.permissionValue).toBe('SeeOnly');
                expect(mdmState.exposureValue).toBe('none');
                expect(mdmState.disabledPerms).toEqual(
                    expect.arrayContaining(['CoBrowseHighlight', 'ActWithApproval', 'ActSupervised'])
                );
                expect(mdmState.disabledExposures).toEqual(expect.arrayContaining(['state', 'pixels']));
                expect(mdmState.apiUrlValue).toBe('https://mdm-locked.acme.example.com/graphql');
                expect(mdmState.apiUrlDisabled).toBe(true);

                // Attempt programmatic escalation via change event — must remain clamped to SeeOnly / none and locked URL
                const postEscalation = await lockedPage.evaluate(() => {
                    const permSelect = document.getElementById('mj-select-support-permission') as HTMLSelectElement;
                    const expSelect = document.getElementById('mj-select-exposure') as HTMLSelectElement;
                    const apiUrlInput = document.getElementById('mj-input-api-url') as HTMLInputElement;

                    permSelect.value = 'ActSupervised';
                    permSelect.dispatchEvent(new Event('change', { bubbles: true }));

                    expSelect.value = 'pixels';
                    expSelect.dispatchEvent(new Event('change', { bubbles: true }));

                    apiUrlInput.value = 'https://evil.example.com/graphql';
                    apiUrlInput.dispatchEvent(new Event('input', { bubbles: true }));

                    return {
                        permAfter: permSelect.value,
                        expAfter: expSelect.value,
                        urlAfter: apiUrlInput.value,
                    };
                });

                expect(postEscalation.permAfter).toBe('SeeOnly');
                expect(postEscalation.expAfter).toBe('none');
                expect(postEscalation.urlAfter).toBe('https://mdm-locked.acme.example.com/graphql');

                // Verify live runtime tool-bridge enforcement under MDM LockedExposureCeiling: 'none'
                await activateWebTabViaServiceWorker(chromeHandle.Context, webPage.url());
                const blockedReadUnderNone = await dispatchSidePanelToolCommand(lockedPage, 'MJ_CS_GET_PAGE_STATE');
                expect(blockedReadUnderNone.Success).toBe(false);
                expect(blockedReadUnderNone.ErrorCode).toBe('exposure_restricted');
                const blockedClickUnderNone = await dispatchSidePanelToolCommand(lockedPage, 'MJ_CS_CLICK_ELEMENT', {
                    Selector: '#save-action-btn',
                });
                expect(blockedClickUnderNone.Success).toBe(false);
                expect(blockedClickUnderNone.ErrorCode).toBe('exposure_restricted');
                await lockedPage.close();

                // Case B: Split-origin MDM (portal.acme.example.com -> LockedServerUrl: api.acme.example.com/graphql)
                // with LockedExposureCeiling: 'state', LockedSupportPermissionCeiling: 'SeeOnly'
                const splitOriginPage = await chromeHandle.Context.newPage();
                await installManagedPolicyShim(splitOriginPage, {
                    LockedServerUrl: 'https://api.acme.example.com/graphql',
                    LockedSupportPermissionCeiling: 'SeeOnly',
                    LockedExposureCeiling: 'state',
                    TenantOrganizationID: 'tenant-mdm-acme-split',
                });
                await splitOriginPage.route('https://api.acme.example.com/graphql', async (route) => {
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({ data: { __typename: 'Query' } }),
                    });
                });
                await splitOriginPage.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                    waitUntil: 'domcontentloaded',
                });
                await splitOriginPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                    timeout: 15000,
                });

                await activateWebTabViaServiceWorker(chromeHandle.Context, webPage.url());
                const allowedReadUnderMdmState = await dispatchSidePanelToolCommand(splitOriginPage, 'MJ_CS_GET_PAGE_STATE');
                expect(allowedReadUnderMdmState.Url).toContain('/workspace');
                const blockedClickUnderMdmSeeOnly = await dispatchSidePanelToolCommand(splitOriginPage, 'MJ_CS_CLICK_ELEMENT', {
                    Selector: '#save-action-btn',
                });
                expect(blockedClickUnderMdmSeeOnly.Success).toBe(false);
                expect(blockedClickUnderMdmSeeOnly.ErrorCode).toBe('support_permission_mutating_blocked');

                // Deliver split-origin portal handoff (Origin: portal.acme.example.com -> GraphQLUrl: api.acme.example.com/graphql)
                // via chrome.storage.local and verify the live MDM-locked sidepanel accepts it!
                const futureExp = Math.floor(Date.now() / 1000) + 3600;
                const splitJwt =
                    `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.` +
                    `${Buffer.from(JSON.stringify({ name: 'MDM Portal User', email: 'mdm@acme.example.com', exp: futureExp })).toString('base64url')}.sig`;
                await splitOriginPage.evaluate(async (jwt: string) => {
                    interface ChromeStorageLocal {
                        storage: {
                            local: {
                                set: (items: Record<string, unknown>) => Promise<void>;
                            };
                        };
                    }
                    const c = (globalThis as unknown as { chrome: ChromeStorageLocal }).chrome;
                    await c.storage.local.set({
                        mj_ext_handoff_session: {
                            SessionID: 'mdm-split-sess-1',
                            ConversationID: 'mdm-split-conv-1',
                            Origin: 'https://portal.acme.example.com',
                            GraphQLUrl: 'https://api.acme.example.com/graphql',
                            IdToken: jwt,
                            Committed: true,
                            HandoffGeneration: 99,
                        },
                    });
                }, splitJwt);

                await splitOriginPage.waitForFunction(
                    () => document.body.innerText.includes('MDM Portal User') || document.querySelector('#mj-btn-toggle-auth')?.getAttribute('title')?.includes('MDM Portal User'),
                    undefined,
                    { timeout: 10000 }
                );
                await splitOriginPage.close();

                // Case C: Malformed managed policy fails closed to Disabled / none
                const malformedPage = await chromeHandle.Context.newPage();
                await installManagedPolicyShim(malformedPage, {
                    LockedServerUrl: 98765,
                    AllowedServerUrls: 'not-an-array',
                    LockedSupportPermissionCeiling: 'SUPER_ADMIN_UNRESTRICTED',
                    LockedExposureCeiling: 'EVERYTHING_UNFILTERED',
                });

                await malformedPage.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                    waitUntil: 'domcontentloaded',
                });
                await malformedPage.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                    timeout: 15000,
                });
                await malformedPage.click('#mj-btn-toggle-settings');

                const malformedState = await malformedPage.evaluate(() => {
                    const permSelect = document.getElementById('mj-select-support-permission') as HTMLSelectElement | null;
                    const expSelect = document.getElementById('mj-select-exposure') as HTMLSelectElement | null;
                    return {
                        permissionValue: permSelect?.value ?? '',
                        exposureValue: expSelect?.value ?? '',
                    };
                });

                expect(malformedState.permissionValue).toBe('Disabled');
                expect(malformedState.exposureValue).toBe('none');
                await malformedPage.close();
                await webPage.close();
            } finally {
                await chromeHandle.Close();
            }
        },
        60000
    );

    it.skipIf(skipChromiumTests)(
        'enforces SensitivePageGuard redaction, live Auth/MFA click refusal, and blocked-domain suppression via real MV3 content script in Chromium',
        async () => {
        // 1. SensitivePageGuard domain blocking unit/policy checks (apex, subdomain, blob:, internal)
        const guard = new SensitivePageGuard();
        expect(guard.IsDomainBlocked('https://1password.com')).toBe(true);
        expect(guard.IsDomainBlocked('https://my.1password.com/vaults')).toBe(true);
        expect(guard.IsDomainBlocked('blob:https://my.1password.com/8f4c1234-abcd')).toBe(true);
        expect(guard.IsDomainBlocked('chrome://extensions')).toBe(true);
        expect(guard.IsDomainBlocked(`${fixtureServer!.BaseUrl}/workspace`)).toBe(false);

        // 2. Live MV3 content script on sensitive-form, checkout-cc-only, login MFA, and blocked-host
        //    (contoso-ops includes `localhost` in its BlockedDomains so we can test live blocked-domain suppression locally)
        const unpackedDir = builtBrands.get('contoso-ops')!.PrimaryResult.UnpackedDir;
        const chromeHandle = await launchChromiumWithExtension(unpackedDir);
        try {
            // 2a. Sensitive form with labeled + unlabeled password, cc-number, OTP, secret textarea
            const sensitivePage = await chromeHandle.Context.newPage();
            await sensitivePage.goto(`${fixtureServer!.BaseUrl}/sensitive-form`, { waitUntil: 'domcontentloaded' });
            await waitForContentScriptReady(chromeHandle.Context, sensitivePage, 15000);
            expect(await sensitivePage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            const sensitiveSnap = await sendContentScriptCommandViaServiceWorker<ContentScriptMessageResponse>(
                chromeHandle.Context,
                sensitivePage.url(),
                'MJ_CS_GET_PAGE_STATE'
            );

            expect(sensitiveSnap.IsAuthOrMfaScreen).toBe(true);
            expect(sensitiveSnap.VisibleTextExcerpt).toBe('');

            const elements = sensitiveSnap.InteractiveElements ?? [];
            const labeledPwd = elements.find((el) => el.ElementId === 'pwd-labeled');
            const unlabeledPwd = elements.find((el) => el.InputType === 'password' && !el.ElementId);
            const ccInput = elements.find((el) => el.ElementId === 'cc-field');
            const otpInput = elements.find((el) => el.ElementId === 'otp-field');
            const secretTextarea = elements.find((el) => el.TagName === 'textarea');
            const publicInput = elements.find((el) => el.ElementId === 'public-note');

            expect(labeledPwd?.Value).toBe(REDACTED_SENTINEL);
            expect(unlabeledPwd?.Value).toBe(REDACTED_SENTINEL);
            expect(ccInput?.Value).toBe(REDACTED_SENTINEL);
            expect(otpInput?.Value).toBe(REDACTED_SENTINEL);
            expect(secretTextarea?.Value).toBe(REDACTED_SENTINEL);
            expect(publicInput?.Value).toBe('HelloPublicWorld');

            const serializedSensitive = JSON.stringify(sensitiveSnap);
            for (const plaintextSecret of [
                'SecretPassLabeled_111',
                'SecretPassUnlabeled_222',
                '4111222233334444',
                '847291',
                'SecretRecoveryPhrase_555',
            ]) {
                expect(
                    serializedSensitive,
                    `SensitivePageGuard leaked plaintext secret "${plaintextSecret}"`
                ).not.toContain(plaintextSecret);
            }
            await sensitivePage.close();

            // 2b. Non-auth checkout page with cc-number: card is redacted while public text remains
            const checkoutPage = await chromeHandle.Context.newPage();
            await checkoutPage.goto(`${fixtureServer!.BaseUrl}/checkout-cc-only`, { waitUntil: 'domcontentloaded' });
            await waitForContentScriptReady(chromeHandle.Context, checkoutPage, 15000);
            expect(await checkoutPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            const checkoutSnap = await sendContentScriptCommandViaServiceWorker<ContentScriptMessageResponse>(
                chromeHandle.Context,
                checkoutPage.url(),
                'MJ_CS_GET_PAGE_STATE'
            );
            const checkoutCc = (checkoutSnap.InteractiveElements ?? []).find(
                (el) => el.ElementId === 'checkout-cc'
            );
            expect(checkoutCc?.Value).toBe(REDACTED_SENTINEL);
            expect(JSON.stringify(checkoutSnap)).not.toContain('4532015112830366');
            expect(checkoutSnap.VisibleTextExcerpt).toContain('Order Summary');
            await checkoutPage.close();

            // 2c. Auth/MFA screen suppresses VisibleTextExcerpt & CapturedSignals and refuses live MJ_CS_CLICK_ELEMENT in Chromium!
            const mfaPage = await chromeHandle.Context.newPage();
            await mfaPage.goto(`${fixtureServer!.BaseUrl}/login?code=oauth_secret_123`, {
                waitUntil: 'domcontentloaded',
            });
            await waitForContentScriptReady(chromeHandle.Context, mfaPage, 15000);
            expect(await mfaPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            const mfaSnap = await sendContentScriptCommandViaServiceWorker<ContentScriptMessageResponse>(
                chromeHandle.Context,
                mfaPage.url(),
                'MJ_CS_GET_PAGE_STATE'
            );
            expect(mfaSnap.IsAuthOrMfaScreen).toBe(true);
            expect(mfaSnap.VisibleTextExcerpt).toBe('');
            expect(JSON.stringify(mfaSnap)).not.toContain('654321');
            expect(JSON.stringify(mfaSnap)).not.toContain('998877');
            expect(JSON.stringify((mfaSnap as unknown as { CapturedSignals?: Record<string, unknown> }).CapturedSignals ?? {})).toBe('{}');

            // Live MV3 content script MUST refuse MJ_CS_CLICK_ELEMENT on the live /login tab with auth_screen_paused
            const liveMfaContentClick = await sendContentScriptCommandViaServiceWorker<ContentScriptMessageResponse>(
                chromeHandle.Context,
                mfaPage.url(),
                'MJ_CS_CLICK_ELEMENT',
                { Selector: '#mfa-verify' }
            );
            expect(liveMfaContentClick.Success).toBe(false);
            expect(liveMfaContentClick.ErrorCode).toBe('auth_screen_paused');
            expect(await mfaPage.evaluate(() => document.body.dataset.mfaClicked ?? null)).toBeNull();

            // Live Chromium sidepanel tool bridge in ActSupervised mode MUST also refuse MJ_CS_CLICK_ELEMENT on /login
            const mfaSidePanel = await chromeHandle.Context.newPage();
            await mfaSidePanel.goto(`chrome-extension://${chromeHandle.ExtensionId}/sidepanel.html`, {
                waitUntil: 'domcontentloaded',
            });
            await mfaSidePanel.waitForSelector('#mj-extension-sidepanel-root[data-ready="true"]', {
                timeout: 15000,
            });
            await activateWebTabViaServiceWorker(chromeHandle.Context, mfaPage.url());
            await mfaSidePanel.evaluate(() => {
                const permSelect = document.getElementById('mj-select-support-permission') as HTMLSelectElement;
                permSelect.value = 'ActSupervised';
                permSelect.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await dispatchSidePanelToolCommand(mfaSidePanel, 'MJ_CS_GET_PAGE_STATE');
            const liveSidePanelMfaClick = await dispatchSidePanelToolCommand(
                mfaSidePanel,
                'MJ_CS_CLICK_ELEMENT',
                { Selector: '#mfa-verify' }
            );
            expect(liveSidePanelMfaClick.Success).toBe(false);
            expect(liveSidePanelMfaClick.ErrorCode).toBe('auth_screen_paused');
            expect(await mfaPage.evaluate(() => document.body.dataset.mfaClicked ?? null)).toBeNull();
            await mfaSidePanel.close();
            await mfaPage.close();

            // 2d. Live blocked domain (`http://localhost:<port>/blocked-host` blocked by contoso-ops BlockedDomains)
            const blockedPage = await chromeHandle.Context.newPage();
            await blockedPage.goto(`${fixtureServer!.LocalhostBaseUrl}/blocked-host`, {
                waitUntil: 'domcontentloaded',
            });
            await waitForContentScriptReady(chromeHandle.Context, blockedPage, 15000);
            expect(await blockedPage.getAttribute('html', 'data-mj-extension-content-script')).toBeNull();

            const blockedRead = await sendContentScriptCommandViaServiceWorker<ContentScriptMessageResponse>(
                chromeHandle.Context,
                blockedPage.url(),
                'MJ_CS_GET_PAGE_STATE'
            );
            expect(blockedRead.Success).toBe(false);
            expect(blockedRead.ErrorCode).toBe('domain_blocked');
            expect(JSON.stringify(blockedRead)).not.toContain('VAULT_MASTER_SECRET_SHOULD_NEVER_EXFILTRATE');

            const blockedClick = await sendContentScriptCommandViaServiceWorker<ContentScriptMessageResponse>(
                chromeHandle.Context,
                blockedPage.url(),
                'MJ_CS_CLICK_ELEMENT',
                { Selector: '#vault-btn' }
            );
            expect(blockedClick.Success).toBe(false);
            expect(blockedClick.ErrorCode).toBe('domain_blocked');
            await blockedPage.close();
        } finally {
            await chromeHandle.Close();
        }
    }, 60000);

    it('contains zero hardcoded hex, rgb/rgba, hsl/hsla, or primitive --mj-color-* literals in Angular Generic, Side Panel components, and styles.scss', () => {
        const componentFiles = [
            path.join(REPO_ROOT, 'packages/BrowserExtension/Host/sidepanel-app/sidepanel-root.component.ts'),
            path.join(
                REPO_ROOT,
                'packages/Angular/Generic/browser-extension/src/lib/components/extension-side-panel.component.ts'
            ),
            path.join(
                REPO_ROOT,
                'packages/Angular/Generic/browser-extension/src/lib/components/braided-context-drawer.component.ts'
            ),
            path.join(
                REPO_ROOT,
                'packages/Angular/Generic/browser-extension/src/lib/components/playbook-stepper.component.ts'
            ),
            path.join(
                REPO_ROOT,
                'packages/Angular/Generic/browser-extension/src/lib/components/trust-perception-bar.component.ts'
            ),
        ];

        const assertCleanCss = (cssBlock: string, label: string): void => {
            expect(
                /#[0-9a-fA-F]{3,8}\b/.test(cssBlock),
                `Hardcoded hex color found in ${label}`
            ).toBe(false);
            expect(
                /\brgba?\s*\(/.test(cssBlock),
                `Hardcoded rgb/rgba color found in ${label}`
            ).toBe(false);
            expect(
                /\bhsla?\s*\(/.test(cssBlock),
                `Hardcoded hsl/hsla color found in ${label}`
            ).toBe(false);
            expect(
                /--mj-color-[a-z0-9-]+/i.test(cssBlock),
                `Primitive --mj-color-* token found in ${label}`
            ).toBe(false);
        };

        for (const filePath of componentFiles) {
            const source = fs.readFileSync(filePath, 'utf8');
            const stylesMatch = /styles\s*:\s*\[\s*`([\s\S]*?)`\s*,?\s*\]/m.exec(source);
            expect(stylesMatch, `Expected inline styles block in ${path.basename(filePath)}`).not.toBeNull();
            assertCleanCss(stylesMatch![1], `${path.basename(filePath)} inline styles`);
        }

        const stylesScssPath = path.join(REPO_ROOT, 'packages/BrowserExtension/Host/sidepanel-app/styles.scss');
        const stylesScss = fs.readFileSync(stylesScssPath, 'utf8');
        assertCleanCss(stylesScss, 'Host/sidepanel-app/styles.scss');
    });
});
