import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
    default: {
        expoConfig: {
            version: '6.3.0',
        },
    },
}));

import { FormatAppVersionFooter, ResolveAppVersion } from '@/config/app-version';

describe('app-version', () => {
    it('prefers Expo config version over package.json version', () => {
        expect(ResolveAppVersion({ ExpoVersion: '6.3.0', PackageVersion: '6.3.0-edge.5' })).toBe('6.3.0');
    });

    it('falls back to package.json version when Expo config version is empty', () => {
        expect(ResolveAppVersion({ ExpoVersion: '', PackageVersion: '6.3.0-edge.5' })).toBe('6.3.0-edge.5');
        expect(ResolveAppVersion({ ExpoVersion: null, PackageVersion: '6.3.0-edge.5' })).toBe('6.3.0-edge.5');
    });

    it('formats the profile version footer with brand display name, with or without authMethod, and never includes MJ Mobile or Phase 1', () => {
        expect(FormatAppVersionFooter('auth0', { ExpoVersion: '6.3.0' })).toBe('MemberJunction · v6.3.0 · auth0');
        expect(FormatAppVersionFooter(null, { ExpoVersion: '6.3.0' })).toBe('MemberJunction · v6.3.0');
        expect(
            FormatAppVersionFooter('msal', {
                ExpoVersion: '6.3.0',
                BrandDisplayName: 'Acme Member Hub',
            }),
        ).toBe('Acme Member Hub · v6.3.0 · msal');
        expect(FormatAppVersionFooter('auth0', { ExpoVersion: '6.3.0' })).not.toContain('MJ Mobile');
    });

    it('removes stale hardcoded v0.1.0 / Phase 1 footer from profile.tsx', () => {
        const profileSource = readFileSync(resolve(__dirname, '../../app/(tabs)/(you)/profile.tsx'), 'utf8');
        expect(profileSource).not.toContain('v0.1.0');
        expect(profileSource).not.toContain('Phase 1');
        expect(profileSource).toContain('FormatAppVersionFooter');
    });
});
