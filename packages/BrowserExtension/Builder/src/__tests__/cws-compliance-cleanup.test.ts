import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ExtensionBrandBuilder } from '../index.js';
import {
    BrowserContextEngine,
    REDACTED_SENTINEL,
    type BrowserPageStateSnapshot,
    type ExtensionBrandProfile,
} from '@memberjunction/browser-extension-core';

const PUBLIC_CWS_PROFILE: ExtensionBrandProfile = {
    BrandSlug: 'acme-cws',
    BrandName: 'Acme Workspace Companion',
    ShortName: 'Acme',
    Version: '6.3.0',
    Description: 'Enterprise AI browser companion built for Chrome Web Store public distribution.',
    AssistantDisplayName: 'Acme Assist',
    Tagline: 'Workspace Assistant',
    DefaultServerUrl: 'https://api.acme.example.com/graphql',
    DefaultPortalUrl: 'https://portal.acme.example.com',
    PrivacyPolicyURL: 'https://acme.example.com/privacy',
    SupportURL: 'https://acme.example.com/support',
    HomepageURL: 'https://acme.example.com',
    DistributionFlavor: 'public-cws',
    DefaultControlBackend: 'content-script',
    IncludeDebuggerPermission: false,
    IncludeOffscreenPermission: false,
    HostPermissions: ['https://portal.acme.example.com/*'],
    OptionalHostPermissions: ['https://*/*'],
    ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
    BlockedDomains: ['*.1password.com'],
    ThemeSeeds: { primary: '#2563EB', accent: '#6366F1', radius: 8 },
    Icons: {
        Icon16: 'icons/icon-16.png',
        Icon32: 'icons/icon-32.png',
        Icon48: 'icons/icon-48.png',
        Icon128: 'icons/icon-128.png',
    },
};

function runContentScriptOnUrl(scriptSource: string, href: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    const docEl = {
        getAttribute: (name: string) => attrs[name] ?? null,
        setAttribute: (name: string, val: string) => {
            attrs[name] = val;
        },
        removeAttribute: (name: string) => {
            delete attrs[name];
        },
    };
    const win: Record<string, unknown> = {
        location: { href, origin: new URL(href).origin, hostname: new URL(href).hostname },
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: () => {},
    };
    win['top'] = win;
    const sandbox = {
        window: win,
        document: {
            documentElement: docEl,
            body: { innerText: 'Test Page' },
            title: 'Test Page',
            querySelectorAll: () => [],
            querySelector: () => null,
            addEventListener: () => {},
            dispatchEvent: () => true,
        },
        chrome: {
            runtime: {
                onMessage: { addListener: () => {} },
                sendMessage: async () => ({}),
            },
        },
        URL,
        CustomEvent: class {
            public constructor(public readonly type: string, public readonly init?: unknown) {}
        },
        console,
    };
    vm.runInNewContext(scriptSource, sandbox);
    return attrs;
}

describe('CS4 CWS Compliance Cleanup & Theme HTML Stamping', () => {
    it('strips data-mj-extension-* attributes on arbitrary third-party websites while preserving handshake on ExternallyConnectableMatches', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cws-dom-leak-'));
        try {
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: PUBLIC_CWS_PROFILE,
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                ProductionStoreMode: true,
                CreateZipArchive: false,
            });
            const contentScript = fs.readFileSync(
                path.join(built.UnpackedDir, 'content-script.js'),
                'utf8'
            );

            // Third-party site MUST NOT receive any data-mj-extension-* attributes
            const thirdPartyAttrs = runContentScriptOnUrl(
                contentScript,
                'https://www.linkedin.com/in/henri-dubois'
            );
            expect(thirdPartyAttrs['data-mj-extension-content-script']).toBeUndefined();
            expect(thirdPartyAttrs['data-mj-extension-brand']).toBeUndefined();
            expect(thirdPartyAttrs['data-mj-extension-assistant']).toBeUndefined();

            // Authorized portal origin matching ExternallyConnectableMatches DOES receive handshake attributes
            const portalAttrs = runContentScriptOnUrl(
                contentScript,
                'https://portal.acme.example.com/app/home'
            );
            expect(portalAttrs['data-mj-extension-content-script']).toBe('ready');
            expect(portalAttrs['data-mj-extension-brand']).toBe('acme-cws');
            expect(portalAttrs['data-mj-extension-assistant']).toBe('Acme Assist');
        } finally {
            fs.rmSync(outDir, { recursive: true, force: true });
        }
    });

    it('omits hardcoded data-theme="light" in stamped HTML and enforces clean CWS ProductionStoreMode manifest', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cws-theme-html-'));
        try {
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: PUBLIC_CWS_PROFILE,
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                ProductionStoreMode: true,
                CreateZipArchive: false,
            });

            const sidepanelHtml = fs.readFileSync(
                path.join(built.UnpackedDir, 'sidepanel.html'),
                'utf8'
            );
            expect(sidepanelHtml).not.toContain('data-theme="light"');
            expect(sidepanelHtml).toContain('<meta name="color-scheme" content="light dark" />');

            const micHtml = fs.readFileSync(
                path.join(built.UnpackedDir, 'mic-permission.html'),
                'utf8'
            );
            expect(micHtml).not.toContain('data-theme="light"');
            expect(micHtml).toContain('<meta name="color-scheme" content="light dark" />');

            // Manifest CWS hygiene
            expect(built.Manifest.permissions).not.toContain('offscreen');
            expect(built.Manifest.permissions).not.toContain('debugger');
            expect(built.Manifest.optional_permissions).toBeUndefined();
            expect(JSON.stringify(built.Manifest)).not.toMatch(/localhost|127\.0\.0\.1/i);
        } finally {
            fs.rmSync(outDir, { recursive: true, force: true });
        }
    });

    it('Cycle 7 F-3: generated content script captures css-text and css-attr selectors for MJ_CS_GET_PAGE_STATE while redacting sensitive inputs and auth/MFA screens', async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cws-css-signals-'));
        try {
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: PUBLIC_CWS_PROFILE,
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                ProductionStoreMode: true,
                CreateZipArchive: false,
            });
            const contentScript = fs.readFileSync(
                path.join(built.UnpackedDir, 'content-script.js'),
                'utf8'
            );

            const executeGetPageState = (options: {
                href: string;
                isAuthPage?: boolean;
                payload: Record<string, unknown>;
            }): BrowserPageStateSnapshot => {
                type MsgHandler = (
                    msg: { Type: string; Payload?: Record<string, unknown> },
                    sender: unknown,
                    sendResponse: (resp: unknown) => void
                ) => void;
                let registeredListener: MsgHandler | null = null;
                const attrs: Record<string, string> = {};
                const docEl = {
                    getAttribute: (name: string) => attrs[name] ?? null,
                    setAttribute: (name: string, val: string) => {
                        attrs[name] = val;
                    },
                    removeAttribute: (name: string) => {
                        delete attrs[name];
                    },
                };
                const makeEl = (spec: {
                    tagName: string;
                    text?: string;
                    value?: string;
                    attrs?: Record<string, string>;
                    hidden?: boolean;
                }) => ({
                    tagName: spec.tagName.toUpperCase(),
                    type: spec.attrs?.['type'] ?? '',
                    id: spec.attrs?.['id'] ?? '',
                    name: spec.attrs?.['name'] ?? '',
                    value: spec.value ?? '',
                    innerText: spec.text ?? '',
                    textContent: spec.text ?? '',
                    hidden: Boolean(spec.hidden),
                    getAttribute: (k: string) => spec.attrs?.[k] ?? null,
                    hasAttribute: (k: string) => Boolean(spec.attrs && k in spec.attrs),
                    closest: () => null,
                    querySelectorAll: () => [],
                    matches: () => false,
                });

                const titleEl = makeEl({ tagName: 'h1', text: 'Acme Enterprise Account' });
                const recordLinkEl = makeEl({
                    tagName: 'a',
                    text: 'View Account',
                    attrs: { 'data-account-key': 'ACCT-7742' },
                });
                const passwordEl = makeEl({
                    tagName: 'input',
                    value: 'SuperSecretPass99!',
                    attrs: { type: 'password', autocomplete: 'current-password', name: 'pwd' },
                    hidden: !options.isAuthPage,
                });
                const leakBannerEl = makeEl({
                    tagName: 'div',
                    text: 'Token preview: SuperSecretPass99! active',
                });

                const selectorMap: Record<string, unknown> = {
                    'h1.crm-account-title': titleEl,
                    'a.crm-record-link': recordLinkEl,
                    'input[type="password"]': passwordEl,
                    '.secret-echo-banner': leakBannerEl,
                };

                const win: Record<string, unknown> = {
                    location: {
                        href: options.href,
                        origin: new URL(options.href).origin,
                        hostname: new URL(options.href).hostname,
                    },
                    innerWidth: 1280,
                    innerHeight: 800,
                    addEventListener: () => {},
                    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
                };
                win['top'] = win;
                const sandbox = {
                    window: win,
                    document: {
                        documentElement: docEl,
                        body: { innerText: 'Acme Enterprise Account' },
                        title: options.isAuthPage ? 'Sign in to CRM' : 'Acme CRM - Account',
                        querySelector: (sel: string) => selectorMap[sel] ?? null,
                        querySelectorAll: (sel: string) => {
                            if (sel === 'input, textarea') {
                                return [passwordEl];
                            }
                            if (options.isAuthPage && sel.includes('input[type="password"]')) {
                                return [passwordEl];
                            }
                            return [];
                        },
                        addEventListener: () => {},
                        dispatchEvent: () => true,
                    },
                    chrome: {
                        runtime: {
                            onMessage: {
                                addListener: (fn: MsgHandler) => {
                                    registeredListener = fn;
                                },
                            },
                            sendMessage: async () => ({}),
                        },
                    },
                    URL,
                    CustomEvent: class {
                        public constructor(public readonly type: string, public readonly init?: unknown) {}
                    },
                    console,
                };
                vm.runInNewContext(contentScript, sandbox);
                expect(registeredListener).not.toBeNull();
                let capturedResp: unknown = null;
                registeredListener!(
                    { Type: 'MJ_CS_GET_PAGE_STATE', Payload: options.payload },
                    {},
                    (resp) => {
                        capturedResp = resp;
                    }
                );
                return capturedResp as BrowserPageStateSnapshot;
            };

            const selectorsJson = JSON.stringify([
                { Source: 'DomCssSelector', Selector: 'h1.crm-account-title', Key: 'accountTitle' },
                {
                    Source: 'DomCssSelector',
                    Selector: 'a.crm-record-link',
                    Attribute: 'data-account-key',
                    Key: 'accountKey',
                },
                { Source: 'DomCssSelector', Selector: 'input[type="password"]', Key: 'leakedPwd' },
                { Source: 'DomCssSelector', Selector: '.secret-echo-banner', Key: 'echoBanner' },
            ]);

            // 1. Normal CRM page: css-text and css-attr resolve end-to-end through BrowserContextEngine;
            //    password input is skipped and echoed secret values are redacted.
            const snap = executeGetPageState({
                href: 'https://crm.example.com/accounts/7742',
                isAuthPage: false,
                payload: { SignalSelectorsJson: selectorsJson },
            });
            expect(snap.CapturedSignals['h1.crm-account-title']).toBe('Acme Enterprise Account');
            expect(snap.CapturedSignals['a.crm-record-link@data-account-key']).toBe('ACCT-7742');
            expect(snap.CapturedSignals['input[type="password"]']).toBeUndefined();
            expect(snap.CapturedSignals['leakedPwd']).toBeUndefined();
            expect(snap.CapturedSignals['.secret-echo-banner']).not.toContain('SuperSecretPass99!');
            expect(snap.CapturedSignals['.secret-echo-banner']).toContain(REDACTED_SENTINEL);

            const capturedFilters: string[] = [];
            const engine = BrowserContextEngine.Instance;
            engine.Configure({
                ContextRules: [
                    {
                        Name: 'CRM CSS Rule',
                        UrlPattern: '*://crm.example.com/accounts/*',
                        Signals: [
                            { Key: 'accountTitle', Source: 'DomCssSelector', SelectorOrPattern: 'h1.crm-account-title' },
                            {
                                Key: 'accountKey',
                                Source: 'DomCssSelector',
                                SelectorOrPattern: 'a.crm-record-link',
                                Attribute: 'data-account-key',
                            },
                        ],
                        TargetEntityName: 'MJ_BizApps_Common: Organizations',
                        LookupFilterTemplate: "Name = '{{accountTitle}}' AND ExternalKey = '{{accountKey}}'",
                    },
                ],
                EntityFacets: [],
                ViewRunner: {
                    RunViews: async (params) => {
                        for (const p of params) {
                            if (typeof p.ExtraFilter === 'string') {
                                capturedFilters.push(p.ExtraFilter);
                            }
                        }
                        return params.map(() => ({
                            Success: true,
                            TotalRowCount: 1,
                            Results: [{ ID: 'org-7742', Name: 'Acme Enterprise Account' }],
                        }));
                    },
                },
            });
            const braided = await engine.ResolveBraidedContext(snap);
            expect(braided.Matches.length).toBe(1);
            expect(capturedFilters).toEqual([
                "Name = 'Acme Enterprise Account' AND ExternalKey = 'ACCT-7742'",
            ]);

            // 2. Auth/MFA screen: MUST return empty CapturedSignals even when CSS selectors are requested
            const authSnap = executeGetPageState({
                href: 'https://crm.example.com/signin',
                isAuthPage: true,
                payload: { SignalSelectorsJson: selectorsJson },
            });
            expect(authSnap.IsAuthOrMfaScreen).toBe(true);
            expect(authSnap.CapturedSignals).toEqual({});
        } finally {
            fs.rmSync(outDir, { recursive: true, force: true });
        }
    });
});
