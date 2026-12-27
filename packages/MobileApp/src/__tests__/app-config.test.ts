import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ExpoConfig } from 'expo/config';
import { afterEach, describe, expect, it } from 'vitest';
import staticAppJson from '../../app.json';
import {
    DEFAULT_MOBILE_APP_NAME,
    DEFAULT_MOBILE_BUNDLE_ID,
    DEFAULT_MOBILE_URL_SCHEME,
    LoadMobileBrandConfig,
    ResolveMobileExpoConfig,
    ResolveUniversalLinkHosts,
    SanitizeUniversalLinkHost,
} from '../../app.config';

const baseExpoConfig = staticAppJson.expo as Partial<ExpoConfig>;

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('MobileApp dynamic app.config.ts (MJ_BRAND_CONFIG & ADR-4 Expo Updates)', () => {
    it('defaults cleanly to brand-neutral MemberJunction identity, production assets, omitted placeholder links, and fingerprint runtimeVersion', () => {
        const resolved = ResolveMobileExpoConfig(baseExpoConfig, {});
        expect(resolved.name).toBe(DEFAULT_MOBILE_APP_NAME);
        expect(resolved.slug).toBe('mj-mobile');
        expect(resolved.scheme).toBe(DEFAULT_MOBILE_URL_SCHEME);
        expect(resolved.icon).toBe('./assets/icon.png');
        expect(resolved.splash?.image).toBe('./assets/splash-icon.png');
        expect(resolved.android?.adaptiveIcon?.foregroundImage).toBe('./assets/adaptive-icon.png');
        expect(resolved.web?.favicon).toBe('./assets/favicon.png');
        expect(resolved.ios?.bundleIdentifier).toBe(DEFAULT_MOBILE_BUNDLE_ID);
        expect(resolved.android?.package).toBe(DEFAULT_MOBILE_BUNDLE_ID);
        expect(resolved.ios?.associatedDomains).toBeUndefined();
        expect(resolved.android?.intentFilters).toBeUndefined();
        expect(resolved.runtimeVersion).toEqual({ policy: 'fingerprint' });
        expect(resolved.updates?.requestHeaders).toEqual({ 'expo-channel-name': 'production' });
        expect(resolved.updates?.url).toBe('https://u.expo.dev/mj-mobile');
        const notifPlugin = resolved.plugins?.find(
            (p) => Array.isArray(p) && p[0] === 'expo-notifications'
        ) as [string, { icon?: string; color?: string }] | undefined;
        expect(notifPlugin?.[1]?.icon).toBe('./assets/notification-icon.png');
    });

    it('stamps Acme Member Hub identity, icons, associated domains, and channel from MJ_BRAND_CONFIG', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mobile-app-config-'));
        tempDirs.push(dir);

        const iconPath = path.join(dir, 'icon.png');
        const adaptivePath = path.join(dir, 'adaptive-icon.png');
        const splashPath = path.join(dir, 'splash-icon.png');
        const notifPath = path.join(dir, 'notification-icon.png');
        for (const p of [iconPath, adaptivePath, splashPath, notifPath]) {
            fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        }

        const stampedPath = path.join(dir, 'brand-stamped.json');
        fs.writeFileSync(
            stampedPath,
            JSON.stringify(
                {
                    schemaVersion: '1.0',
                    target: 'all',
                    slug: 'acme-member-hub',
                    displayName: 'Acme Member Hub',
                    brandKitId: null,
                    distributionTier: 'client-store',
                    api: {
                        defaultServerUrl: 'https://api.acme-assoc.org',
                        allowServerSwitching: false,
                        authDiscoveryMode: 'catalog',
                    },
                    identity: {
                        urlScheme: 'acmemembers',
                        associatedDomains: ['app.acme-assoc.org'],
                        ios: { bundleIdentifier: 'org.acmeassoc.members' },
                        android: { package: 'org.acmeassoc.members' },
                    },
                    assets: {
                        splashBackgroundColor: '#0F2A44',
                        mobile: {
                            iconPath,
                            adaptiveIconPath: adaptivePath,
                            splashIconPath: splashPath,
                            notificationIconPath: notifPath,
                            splashBackgroundColor: '#0F2A44',
                        },
                    },
                    themeFallback: {
                        primary: '#0F2A44',
                        accent: '#E86F3A',
                        neutralChroma: 0.025,
                        radius: 10,
                    },
                    capabilities: {
                        tabs: ['home', 'chats', 'apps', 'you'],
                        desktopControlEnabled: false,
                        realtimeVoiceEnabled: true,
                    },
                    updates: {
                        mobileChannel: 'acme-member-hub-prod',
                        easProjectId: '11111111-2222-3333-4444-555555555555',
                    },
                },
                null,
                2
            ),
            'utf8'
        );

        const resolved = ResolveMobileExpoConfig(baseExpoConfig, { MJ_BRAND_CONFIG: stampedPath });
        expect(resolved.name).toBe('Acme Member Hub');
        expect(resolved.slug).toBe('acme-member-hub');
        expect(resolved.scheme).toBe('acmemembers');
        expect(resolved.icon).toBe(iconPath);
        expect(resolved.splash?.image).toBe(splashPath);
        expect(resolved.splash?.backgroundColor).toBe('#0F2A44');
        expect(resolved.ios?.bundleIdentifier).toBe('org.acmeassoc.members');
        expect(resolved.ios?.associatedDomains).toEqual(['applinks:app.acme-assoc.org']);
        expect(resolved.ios?.infoPlist?.NSMicrophoneUsageDescription).toContain('Acme Member Hub');
        expect(resolved.android?.package).toBe('org.acmeassoc.members');
        expect(resolved.android?.adaptiveIcon?.foregroundImage).toBe(adaptivePath);
        expect(resolved.android?.intentFilters?.[0]?.data).toEqual([
            { scheme: 'https', host: 'app.acme-assoc.org', pathPrefix: '/' },
        ]);
        expect(resolved.runtimeVersion).toEqual({ policy: 'fingerprint' });
        expect(resolved.updates?.url).toBe('https://u.expo.dev/11111111-2222-3333-4444-555555555555');
        expect(resolved.updates?.requestHeaders).toEqual({
            'expo-channel-name': 'acme-member-hub-prod',
        });
        expect(resolved.extra?.eas).toEqual({ projectId: '11111111-2222-3333-4444-555555555555' });
        expect(resolved.extra?.mjBrand?.displayName).toBe('Acme Member Hub');
        expect(resolved.extra?.mjBrand?.api?.allowServerSwitching).toBe(false);

        // ADR-4: swappable to self-hosted Expo Updates endpoint via MJ_MOBILE_UPDATES_URL
        const selfHosted = ResolveMobileExpoConfig(baseExpoConfig, {
            MJ_BRAND_CONFIG: stampedPath,
            MJ_MOBILE_UPDATES_URL: 'https://ota.acme-assoc.org/api/manifest',
        });
        expect(selfHosted.updates?.url).toBe('https://ota.acme-assoc.org/api/manifest');
    });

    it('throws clear errors when MJ_BRAND_CONFIG points to a missing or malformed file', () => {
        expect(() => LoadMobileBrandConfig('/tmp/does-not-exist-brand-stamped.json')).toThrow(
            /MJ_BRAND_CONFIG file not found/
        );

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mobile-bad-brand-'));
        tempDirs.push(dir);
        const badPath = path.join(dir, 'bad.json');
        fs.writeFileSync(badPath, '{not json', 'utf8');
        expect(() => LoadMobileBrandConfig(badPath)).toThrow(/Failed to parse MJ_BRAND_CONFIG JSON/);
    });

    it('clears default associatedDomains/intentFilters when brand sets associatedDomains: [], stamps appleTeamId, accent color, and unstamped assets.logos', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mobile-brand-p2-'));
        tempDirs.push(dir);
        const configPath = path.join(dir, 'brand-app.config.json');
        fs.writeFileSync(
            configPath,
            JSON.stringify({
                slug: 'acme-member-hub',
                displayName: 'Acme Member Hub',
                identity: {
                    urlScheme: 'acmemembers',
                    associatedDomains: [],
                    ios: {
                        bundleIdentifier: 'org.acmeassoc.members',
                        appleTeamId: 'ACME123456',
                    },
                    android: { package: 'org.acmeassoc.members' },
                },
                assets: {
                    splashBackgroundColor: '#0F2A44',
                    logos: {
                        lightMarkURL: 'https://cdn.acme-assoc.org/mark-light.svg',
                    },
                },
                themeFallback: {
                    primary: '#0F2A44',
                    accent: '#E86F3A',
                },
                updates: {
                    mobileChannel: 'acme-prod',
                },
            }),
            'utf8'
        );

        const resolved = ResolveMobileExpoConfig(baseExpoConfig, { MJ_BRAND_CONFIG: configPath });
        expect(resolved.ios?.associatedDomains).toBeUndefined();
        expect(resolved.android?.intentFilters).toBeUndefined();
        expect(resolved.ios?.appleTeamId).toBe('ACME123456');
        expect(resolved.extra?.mjBrand?.logos).toEqual({
            lightMarkURL: 'https://cdn.acme-assoc.org/mark-light.svg',
        });
        const notifPlugin = resolved.plugins?.find(
            (p) => Array.isArray(p) && p[0] === 'expo-notifications'
        ) as [string, { color?: string }] | undefined;
        expect(notifPlugin?.[1]?.color).toBe('#E86F3A');
    });

    it('drives associatedDomains and intentFilters from EXPO_PUBLIC_UNIVERSAL_LINK_HOST and sanitizes hosts', () => {
        // Configured single host with scheme + path
        const single = ResolveMobileExpoConfig(baseExpoConfig, {
            EXPO_PUBLIC_UNIVERSAL_LINK_HOST: 'https://App.NorthStar.io/open?tab=home',
        });
        expect(single.ios?.associatedDomains).toEqual(['applinks:app.northstar.io']);
        expect(single.android?.intentFilters).toEqual([
            {
                action: 'VIEW',
                autoVerify: true,
                data: [{ scheme: 'https', host: 'app.northstar.io', pathPrefix: '/' }],
                category: ['BROWSABLE', 'DEFAULT'],
            },
        ]);

        // Comma-separated list with duplicates and a placeholder entry filtered out
        const multi = ResolveMobileExpoConfig(baseExpoConfig, {
            EXPO_PUBLIC_UNIVERSAL_LINK_HOST:
                'applinks:app.northstar.io, links.northstar.io, app.northstar.io, app.memberjunction.example',
        });
        expect(multi.ios?.associatedDomains).toEqual([
            'applinks:app.northstar.io',
            'applinks:links.northstar.io',
        ]);
        expect(multi.android?.intentFilters?.[0]?.data).toEqual([
            { scheme: 'https', host: 'app.northstar.io', pathPrefix: '/' },
            { scheme: 'https', host: 'links.northstar.io', pathPrefix: '/' },
        ]);

        // Placeholder-only env var omits Universal/App Links completely
        const placeholderOnly = ResolveMobileExpoConfig(baseExpoConfig, {
            EXPO_PUBLIC_UNIVERSAL_LINK_HOST: 'app.memberjunction.example',
        });
        expect(placeholderOnly.ios?.associatedDomains).toBeUndefined();
        expect(placeholderOnly.android?.intentFilters).toBeUndefined();

        // Env var overrides brand associatedDomains
        expect(
            ResolveUniversalLinkHosts(
                { EXPO_PUBLIC_UNIVERSAL_LINK_HOST: 'custom.northstar.io' },
                ['brand.acme-assoc.org'],
                ['app.memberjunction.example']
            )
        ).toEqual(['custom.northstar.io']);

        // Host sanitization edge cases
        expect(SanitizeUniversalLinkHost('  applinks:Portal.Acme.ORG/  ')).toBe('portal.acme.org');
        expect(SanitizeUniversalLinkHost('https://portal.acme.org/chat/123#top')).toBe('portal.acme.org');
        expect(SanitizeUniversalLinkHost('')).toBeNull();
        expect(SanitizeUniversalLinkHost('localhost')).toBeNull();
        expect(SanitizeUniversalLinkHost('app.memberjunction.example')).toBeNull();
        expect(SanitizeUniversalLinkHost('example.com')).toBeNull();
        expect(SanitizeUniversalLinkHost('sub.example.org')).toBeNull();
        expect(SanitizeUniversalLinkHost('dev.internal.test')).toBeNull();
        expect(SanitizeUniversalLinkHost('bad host.org')).toBeNull();
        expect(SanitizeUniversalLinkHost('*.acme.org')).toBeNull();
        expect(SanitizeUniversalLinkHost('portal.acme.org:8443')).toBeNull();
        expect(SanitizeUniversalLinkHost('user@portal.acme.org')).toBeNull();
        expect(SanitizeUniversalLinkHost('singlelabel')).toBeNull();
        expect(SanitizeUniversalLinkHost('-bad.acme.org')).toBeNull();
    });

    it('enforces Decision D2: Apple PrivacyInfo.xcprivacy manifest, branded NSFaceIDUsageDescription, Tier 1 vs Tier 3 store config, appleSignInEnabled, iosAppStoreId, enabledModules, and links', () => {
        // Default Tier 1 Container build includes Required Reason API privacyManifests, zero MJ Mobile leaks, and usesAppleSignIn omitted
        const defaultResolved = ResolveMobileExpoConfig(baseExpoConfig, {});
        expect(defaultResolved.ios?.privacyManifests).toEqual({
            NSPrivacyTracking: false,
            NSPrivacyTrackingDomains: [],
            NSPrivacyCollectedDataTypes: [],
            NSPrivacyAccessedAPITypes: [
                {
                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
                    NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
                },
                {
                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
                    NSPrivacyAccessedAPITypeReasons: ['C617.1'],
                },
                {
                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace',
                    NSPrivacyAccessedAPITypeReasons: ['E174.1'],
                },
                {
                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
                    NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
                },
            ],
        });
        expect(defaultResolved.ios?.usesAppleSignIn).toBeUndefined();
        expect(defaultResolved.ios?.infoPlist?.NSFaceIDUsageDescription).toBe(
            'MemberJunction uses Face ID to unlock the app.'
        );
        expect(JSON.stringify(defaultResolved)).not.toContain('MJ Mobile');
        expect(defaultResolved.extra?.mjBrand?.distributionTier).toBe('container');
        expect(defaultResolved.extra?.mjBrand?.api?.allowServerSwitching).toBe(true);

        // Tier 3 Client Store build (More Cheese — ICF) with Apple Sign In opted-in, iosAppStoreId, enabledModules, and legal links
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mobile-d2-'));
        tempDirs.push(dir);
        const mcPath = path.join(dir, 'more-cheese-stamped.json');
        fs.writeFileSync(
            mcPath,
            JSON.stringify({
                slug: 'more-cheese-icf',
                displayName: 'More Cheese — ICF',
                distributionTier: 'client-store',
                api: {
                    defaultServerUrl: 'https://api.morecheese.example/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                },
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: ['portal.morecheese.example'],
                    ios: {
                        bundleIdentifier: 'org.morecheese.icf',
                        appStoreId: '6501234567',
                    },
                    android: {
                        package: 'org.morecheese.icf',
                    },
                },
                capabilities: {
                    tabs: ['home', 'inbox', 'chats', 'apps', 'you'],
                    desktopControlEnabled: false,
                    realtimeVoiceEnabled: true,
                    appleSignInEnabled: true,
                    enabledModules: ['BizAppsEvents', 'MJChatVoice', 'MJInbox'],
                },
                links: {
                    privacyPolicyUrl: 'https://morecheese.example/privacy',
                    termsOfServiceUrl: 'https://morecheese.example/terms',
                    supportUrl: 'https://support.morecheese.example',
                },
                updates: {
                    mobileChannel: 'more-cheese-prod',
                },
            }),
            'utf8'
        );

        const mcResolved = ResolveMobileExpoConfig(baseExpoConfig, { MJ_BRAND_CONFIG: mcPath });
        expect(mcResolved.ios?.usesAppleSignIn).toBe(true);
        expect(mcResolved.ios?.privacyManifests?.NSPrivacyTracking).toBe(false);
        expect(mcResolved.ios?.privacyManifests?.NSPrivacyAccessedAPITypes).toHaveLength(4);
        expect(mcResolved.ios?.infoPlist?.NSFaceIDUsageDescription).toBe(
            'More Cheese — ICF uses Face ID to unlock the app.'
        );
        expect(JSON.stringify(mcResolved)).not.toContain('MJ Mobile');
        expect(mcResolved.extra?.mjBrand?.iosAppStoreId).toBe('6501234567');
        expect(mcResolved.extra?.mjBrand?.distributionTier).toBe('client-store');
        expect(mcResolved.extra?.mjBrand?.api?.allowServerSwitching).toBe(false);
        expect(mcResolved.extra?.mjBrand?.capabilities?.appleSignInEnabled).toBe(true);
        expect(mcResolved.extra?.mjBrand?.capabilities?.enabledModules).toEqual([
            'BizAppsEvents',
            'MJChatVoice',
            'MJInbox',
        ]);
        expect(mcResolved.extra?.mjBrand?.links).toEqual({
            privacyPolicyUrl: 'https://morecheese.example/privacy',
            termsOfServiceUrl: 'https://morecheese.example/terms',
            supportUrl: 'https://support.morecheese.example',
        });

        // Google Play compliance: READ_MEDIA_IMAGES must not be requested in static app.json or resolved config
        expect(baseExpoConfig.android?.permissions).not.toContain('android.permission.READ_MEDIA_IMAGES');
        expect(defaultResolved.android?.permissions).not.toContain('android.permission.READ_MEDIA_IMAGES');
        expect(baseExpoConfig.ios?.privacyManifests?.NSPrivacyTracking).toBe(false);
        expect(baseExpoConfig.ios?.privacyManifests?.NSPrivacyAccessedAPITypes).toHaveLength(4);
    });
});
