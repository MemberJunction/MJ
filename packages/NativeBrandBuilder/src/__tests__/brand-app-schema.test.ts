import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    LoadNativeBrandConfigFromFile,
    NATIVE_BRAND_SCHEMA_ID,
    NormalizeAssociatedDomain,
    ValidateBrandAssetPath,
    ValidateNativeBrandConfig,
    ValidateNativeBrandConfigSafe,
} from '../BrandAppSchema.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..', '..');
const exampleConfigPath = path.join(pkgRoot, 'examples', 'acme-member-hub', 'brand-app.config.json');
const schemaFilePath = path.join(pkgRoot, 'schemas', 'native-brand-app.v1.schema.json');

describe('BrandAppSchema (native-brand-app.v1.schema.json)', () => {
    it('ships a valid JSON Schema file matching the canonical $id and required fields', () => {
        const schema = JSON.parse(fs.readFileSync(schemaFilePath, 'utf8')) as {
            $id: string;
            required: string[];
            properties: Record<string, unknown>;
        };
        expect(schema.$id).toBe(NATIVE_BRAND_SCHEMA_ID);
        expect(schema.required).toEqual([
            'slug',
            'displayName',
            'api',
            'identity',
            'assets',
            'themeFallback',
            'capabilities',
            'updates',
        ]);
        expect(schema.properties).toHaveProperty('openApps');
        expect(schema.properties).toHaveProperty('distributionTier');
    });

    it('loads and validates the brand-neutral acme-member-hub example config', () => {
        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        expect(loaded.Config.slug).toBe('acme-member-hub');
        expect(loaded.Config.displayName).toBe('Acme Member Hub');
        expect(loaded.Config.distributionTier).toBe('client-store');
        expect(loaded.Config.identity.urlScheme).toBe('acmemembers');
        expect(loaded.Config.identity.associatedDomains).toEqual(['app.acme-assoc.org']);
        expect(loaded.Config.identity.ios.bundleIdentifier).toBe('org.acmeassoc.members');
        expect(loaded.Config.identity.android.package).toBe('org.acmeassoc.members');
        expect(loaded.Config.identity.desktop.appId).toBe('org.acmeassoc.desktop');
        expect(loaded.Config.updates.mobileChannel).toBe('acme-member-hub-prod');
        expect(loaded.Config.updates.desktopFeedUrl).toBe('https://updates.acme-assoc.org/desktop');
    });

    it('normalizes associatedDomains with optional applinks: prefix and rejects malformed hostnames', () => {
        expect(NormalizeAssociatedDomain('applinks:App.Acme-Assoc.ORG')).toBe('app.acme-assoc.org');
        expect(NormalizeAssociatedDomain('portal.northstar-ops.example')).toBe('portal.northstar-ops.example');
        expect(() => NormalizeAssociatedDomain('https://app.acme-assoc.org')).toThrow(/Invalid associated domain/);
        expect(() => NormalizeAssociatedDomain('not a host')).toThrow(/Invalid associated domain/);
        expect(() => NormalizeAssociatedDomain('localhost')).toThrow(/Invalid associated domain/);
    });

    it('validates asset paths for .svg/.png extensions and rejects traversal, absolute, unsupported, or null-byte paths', () => {
        expect(ValidateBrandAssetPath('./icon.svg', 'assets.iconSourceSvgOrPng')).toBe('./icon.svg');
        expect(ValidateBrandAssetPath('./icon-1024.png', 'assets.iconSourceSvgOrPng')).toBe('./icon-1024.png');
        expect(() => ValidateBrandAssetPath('./icon.jpg', 'assets.iconSourceSvgOrPng')).toThrow(/\.svg or \.png/);
        expect(() => ValidateBrandAssetPath('./icon.png\0.svg', 'assets.iconSourceSvgOrPng')).toThrow(/null bytes/);
        expect(() => ValidateBrandAssetPath('../../outside.png', 'assets.iconSourceSvgOrPng')).toThrow(/path traversal/);
        expect(() => ValidateBrandAssetPath('/abs/path/icon.png', 'assets.iconSourceSvgOrPng')).toThrow(/path traversal/);
        expect(() => ValidateBrandAssetPath('assets\\icon.png', 'assets.iconSourceSvgOrPng')).toThrow(/path traversal/);
    });

    it('defaults distributionTier to client-store and supports openApps and self-hosted mobileUpdateUrl', () => {
        const base = JSON.parse(fs.readFileSync(exampleConfigPath, 'utf8')) as Record<string, unknown>;
        delete base.distributionTier;
        const validated = ValidateNativeBrandConfig({
            ...base,
            updates: {
                mobileChannel: 'acme-member-hub-staging',
                mobileUpdateUrl: 'https://ota.acme-assoc.org/api/manifest',
                desktopFeedUrl: 'https://updates.acme-assoc.org/desktop',
            },
            openApps: [
                {
                    packageName: '@acme-assoc/ng-member-directory',
                    moduleName: 'MemberDirectoryModule',
                    displayName: 'Member Directory',
                    routePath: 'member-directory',
                    enabled: true,
                },
            ],
        });
        expect(validated.distributionTier).toBe('client-store');
        expect(validated.updates.mobileUpdateUrl).toBe('https://ota.acme-assoc.org/api/manifest');
        expect(validated.openApps).toHaveLength(1);
        expect(validated.openApps?.[0]?.packageName).toBe('@acme-assoc/ng-member-directory');
    });

    it('rejects unknown top-level keys, invalid hex colors, bad bundle IDs, invalid schemes, and bad openApps names', () => {
        const base = JSON.parse(fs.readFileSync(exampleConfigPath, 'utf8')) as Record<string, unknown>;
        const badResult = ValidateNativeBrandConfigSafe({
            ...base,
            unexpectedExtraKey: true,
            distributionTier: 'invalid-tier',
            themeFallback: { primary: 'not-a-hex' },
            identity: {
                urlScheme: '123-bad-scheme://',
                associatedDomains: ['bad host'],
                ios: { bundleIdentifier: 'singleword' },
                android: { package: 'bad-dash.pkg' },
                desktop: { appId: 'nodot', productName: 'X' },
            },
            openApps: [{ packageName: 'INVALID PACKAGE!' }],
        });
        expect(badResult.Valid).toBe(false);
        expect(badResult.Config).toBeNull();
        expect(badResult.Errors.length).toBeGreaterThanOrEqual(6);
    });
});
