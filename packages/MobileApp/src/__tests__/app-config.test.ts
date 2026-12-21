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
    it('defaults cleanly to brand-neutral MemberJunction identity and fingerprint runtimeVersion when MJ_BRAND_CONFIG is unset', () => {
        const resolved = ResolveMobileExpoConfig(baseExpoConfig, {});
        expect(resolved.name).toBe(DEFAULT_MOBILE_APP_NAME);
        expect(resolved.slug).toBe('mj-mobile');
        expect(resolved.scheme).toBe(DEFAULT_MOBILE_URL_SCHEME);
        expect(resolved.ios?.bundleIdentifier).toBe(DEFAULT_MOBILE_BUNDLE_ID);
        expect(resolved.android?.package).toBe(DEFAULT_MOBILE_BUNDLE_ID);
        expect(resolved.runtimeVersion).toEqual({ policy: 'fingerprint' });
        expect(resolved.updates?.requestHeaders).toEqual({ 'expo-channel-name': 'production' });
        expect(resolved.updates?.url).toBe('https://u.expo.dev/mj-mobile');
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
});
