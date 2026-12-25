import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ExtensionBrandBuilder } from '../index.js';
import type { ExtensionBrandProfile } from '@memberjunction/browser-extension-core';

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
});
