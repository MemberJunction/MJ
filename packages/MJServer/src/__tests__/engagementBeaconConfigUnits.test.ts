/**
 * Config contract for the public engagement beacon (`engagementBeacon` / MJ_ENGAGEMENT_BEACON_ENABLED).
 *
 * Pins the env-derived default (unset / blank keep the beacon on, the ParseBooleanEnv falsy set turns it
 * off), that an explicit `mj.config.cjs` value always overrides the env default, and the privacy-safe
 * defaults of the remaining fields (`requireOptInWhenJurisdictionUnknown: true`,
 * `returnVisitorKeyInResponse: false`). Uses the extracted units module so the suite stays off
 * config.ts's full dependency graph.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { EngagementBeaconEnabledDefault, EngagementBeaconSchema } from '../engagementBeaconConfigUnits.js';

const ENV_VAR = 'MJ_ENGAGEMENT_BEACON_ENABLED';

describe('EngagementBeaconEnabledDefault (MJ_ENGAGEMENT_BEACON_ENABLED)', () => {
    it('defaults to enabled when the variable is not set', () => {
        expect(EngagementBeaconEnabledDefault(undefined)).toBe(true);
        expect(EngagementBeaconEnabledDefault(null)).toBe(true);
    });

    it('treats a blank variable as unset, not as false', () => {
        expect(EngagementBeaconEnabledDefault('')).toBe(true);
        expect(EngagementBeaconEnabledDefault('   ')).toBe(true);
    });

    it.each(['true', 'TRUE', '1', 'yes', 'y', 'on', 't', ' true '])('%j keeps the beacon enabled', (value) => {
        expect(EngagementBeaconEnabledDefault(value)).toBe(true);
    });

    it.each(['false', 'FALSE', 'False', '0', 'no', 'off', ' false '])('%j disables the beacon', (value) => {
        expect(EngagementBeaconEnabledDefault(value)).toBe(false);
    });

    it('reads an unrecognised value as disabled (ParseBooleanEnv is an allow-list)', () => {
        expect(EngagementBeaconEnabledDefault('maybe')).toBe(false);
    });
});

describe('EngagementBeaconSchema', () => {
    const originalEnv = process.env[ENV_VAR];

    afterEach(() => {
        if (originalEnv === undefined) {
            delete process.env[ENV_VAR];
        } else {
            process.env[ENV_VAR] = originalEnv;
        }
    });

    it('ships privacy-safe defaults when the section is empty and the env var is unset', () => {
        delete process.env[ENV_VAR];
        expect(EngagementBeaconSchema.parse({})).toEqual({
            enabled: true,
            requireOptInWhenJurisdictionUnknown: true,
            cookieSameSite: 'Lax',
            secureCookies: true,
            returnVisitorKeyInResponse: false,
            trustProxyHeaders: false,
            trustCloudflareHeaders: false,
        });
    });

    it('applies the env default only when enabled is absent', () => {
        process.env[ENV_VAR] = 'off';
        expect(EngagementBeaconSchema.parse({}).enabled).toBe(false);
        process.env[ENV_VAR] = '';
        expect(EngagementBeaconSchema.parse({}).enabled).toBe(true);
    });

    it('lets an explicit config value override the env default in both directions', () => {
        process.env[ENV_VAR] = 'false';
        expect(EngagementBeaconSchema.parse({ enabled: true }).enabled).toBe(true);
        expect(EngagementBeaconSchema.parse({ enabled: 'true' }).enabled).toBe(true);
        process.env[ENV_VAR] = 'true';
        expect(EngagementBeaconSchema.parse({ enabled: false }).enabled).toBe(false);
        expect(EngagementBeaconSchema.parse({ enabled: 0 }).enabled).toBe(false);
    });

    it('honours explicit overrides of the remaining fields', () => {
        const parsed = EngagementBeaconSchema.parse({
            requireOptInWhenJurisdictionUnknown: false,
            returnVisitorKeyInResponse: 'true',
            cookieSameSite: 'None',
            secureCookies: '0',
            cookieDomain: '.example.com',
            trustProxyHeaders: 'true',
            trustCloudflareHeaders: '1',
            preflightAllowedOrigins: ['https://marketing.example.com'],
        });
        expect(parsed.requireOptInWhenJurisdictionUnknown).toBe(false);
        expect(parsed.returnVisitorKeyInResponse).toBe(true);
        expect(parsed.cookieSameSite).toBe('None');
        expect(parsed.secureCookies).toBe(false);
        expect(parsed.cookieDomain).toBe('.example.com');
        expect(parsed.trustProxyHeaders).toBe(true);
        expect(parsed.trustCloudflareHeaders).toBe(true);
        expect(parsed.preflightAllowedOrigins).toEqual(['https://marketing.example.com']);
    });
});
