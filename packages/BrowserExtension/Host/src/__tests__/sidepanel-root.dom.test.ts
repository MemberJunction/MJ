import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ExtensionBrandProfile } from '@memberjunction/browser-extension-core';
import { ExtensionSidePanelController } from '../sidepanel-bootstrap.js';

const SIDEPANEL_ROOT_PATH = path.resolve(
    __dirname,
    '../../sidepanel-app/sidepanel-root.component.ts'
);

const WHITE_LABEL_PROFILE: ExtensionBrandProfile = {
    BrandSlug: 'acme-assist',
    BrandName: 'Acme Companion',
    ShortName: 'Acme',
    Version: '3.2.0',
    Description: 'White-label enterprise extension',
    AssistantDisplayName: 'Acme Guide',
    PortalDisplayName: 'Acme Portal',
    PlatformDisplayName: 'Acme Cloud',
    HeaderLogoUrl: 'https://cdn.acme.example.com/mark.svg',
    Tagline: 'Enterprise Workflows',
    DefaultServerUrl: 'https://api.acme.example.com/graphql',
    DefaultAuthProvider: 'msal',
    UseChromeIdentityRedirect: true,
    OAuthProviders: [
        {
            Type: 'msal',
            DisplayName: 'Acme Entra ID',
            ClientId: '11111111-2222-3333-4444-555555555555',
            Authority: 'https://login.microsoftonline.com/common',
            Scopes: ['openid', 'profile'],
        },
    ],
    RunPrivacyMode: 'EphemeralPayload',
    DefaultControlBackend: 'content-script',
    IncludeDebuggerPermission: false,
    HostPermissions: ['<all_urls>'],
    ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
    BlockedDomains: [],
    ThemeSeeds: {
        primary: '#0d9488',
        accent: '#2dd4bf',
        tertiary: '#134e4a',
        radius: 8,
    },
    Icons: {
        Icon16: 'icons/icon-16.png',
        Icon32: 'icons/icon-32.png',
        Icon48: 'icons/icon-48.png',
        Icon128: 'icons/icon-128.png',
    },
};

describe('Side Panel Root DOM, OAuth, MDM & Brandability Verification', () => {
    beforeEach(() => {
        document.body.innerHTML = `<div id="mj-extension-sidepanel-root"></div>`;
        document.head.innerHTML = '';
    });

    it('mounts ExtensionSidePanelController into DOM with --mj-* theme tokens and enforces MDM policy', () => {
        const controller = new ExtensionSidePanelController(WHITE_LABEL_PROFILE);
        controller.ApplyManagedPolicy({
            LockedServerUrl: 'https://mdm.acme.example.com/graphql',
            LockedSupportPermissionCeiling: 'SeeOnly',
            LockedExposureCeiling: 'state',
            TenantOrganizationID: 'tenant-acme-99',
        });

        const theme = controller.Mount(document);
        expect(theme.BrandSlug).toBe('acme-assist');
        expect(theme.StylesheetCss).toContain('--mj-brand-primary');

        const rootEl = document.getElementById('mj-extension-sidepanel-root');
        expect(rootEl?.getAttribute('data-brand-slug')).toBe('acme-assist');
        expect(rootEl?.getAttribute('data-assistant-name')).toBe('Acme Guide');
        expect(rootEl?.querySelector('.mj-sidepanel-assistant-name')?.textContent).toBe('Acme Guide');
        expect(rootEl?.querySelector('.mj-sidepanel-tagline')?.textContent).toBe('Enterprise Workflows');
    });

    it('verifies sidepanel-root.component.ts strips hardcoded dev OAuth, uses --mj-* tokens, parameterizes PortalDisplayName/PlatformDisplayName, and wires MDM + Permission Ladder + PreActSupervisorHook', () => {
        const source = fs.readFileSync(SIDEPANEL_ROOT_PATH, 'utf8');

        // REQ-2.1.1: Zero hardcoded dev OAuth/URLs; typed BrandProfile.OAuthProviders + chrome.identity.getRedirectURL() + /auth/providers discovery
        expect(source).not.toContain('bluecypress-dev.us.auth0.com');
        expect(source).not.toContain('DEFAULT_OAUTH_CONFIG');
        expect(source).not.toContain('http://localhost:4200');
        expect(source).toContain('UseChromeIdentityRedirect');
        expect(source).toContain('getRedirectURL');
        expect(source).toContain('/auth/providers');
        expect(source).toContain('EffectiveOAuthProviders');
        expect(source).toContain('AdditionalDiscoveredProviders');
        expect(source).toContain('data-discovered-provider');

        // REQ-2.1.3 & REQ-2.1.4: HeaderLogoUrl inside .mj-brand-mark, --mj-* CSS tokens only, parameterized display names, UserInfoEngine persistence
        expect(source).toContain('.mj-brand-mark');
        expect(source).toContain('HeaderLogoUrl');
        expect(source).toContain('PortalDisplayName');
        expect(source).toContain('PlatformDisplayName');
        expect(source).toContain('DomainPolicyPreferencesStore');

        // Template & style sections must have zero raw hex/rgba color literals
        const styleMatch = source.match(/styles:\s*\[\s*`([\s\S]*?)`[\s,]*\]/);
        const styleBlock = styleMatch?.[1] ?? '';
        expect(styleBlock.length).toBeGreaterThan(200);
        expect(styleBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(styleBlock).not.toMatch(/\brgba?\s*\(/i);

        // REQ-2.1.5, REQ-2.1.6, REQ-2.1.7: MDM precedence, SupportPermissionLadder, PreActSupervisorHook, EphemeralPayload
        expect(source).toContain('chrome.storage.managed');
        expect(source).toContain('ResolveManagedServerUrlPolicy');
        expect(source).toContain('LockedSupportPermissionCeiling');
        expect(source).toContain('LockedExposureCeiling');
        expect(source).toContain('SupportPermissionLadder');
        expect(source).toContain('SetPreActSupervisorHook');
        expect(source).toContain('RunPrivacyMode');
        expect(source).toContain("'EphemeralPayload'");

        // CR-7: Zero unparameterized abbreviated 'MJ' UI badge or fallback strings
        expect(source).not.toContain('✓ MJ Linked');
        expect(source).not.toContain("'MJ Open App'");
        expect(source).not.toContain('in MJ`');
        expect(source).not.toContain("'MJ Live'");
        expect(source).not.toContain("'MJ User'");
    });
});
