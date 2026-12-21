import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockConfigRef } = vi.hoisted(() => ({
    mockConfigRef: {
        current: {
            dbUsername: 'test-user',
            dbPassword: 'test-password',
            dbDatabase: 'test-db',
        } as Record<string, unknown>,
    },
}));

vi.mock('cosmiconfig', () => ({
    cosmiconfigSync: () => ({
        search: () => ({
            filepath: '/test/mj.config.cjs',
            isEmpty: false,
            config: mockConfigRef.current,
        }),
    }),
}));

import { IdentityVerificationConfigSchema, LoadConfig } from '../../config.js';

describe('IdentityVerificationConfigSchema rateLimits.redeem* validation', () => {
    beforeEach(() => {
        mockConfigRef.current = {
            dbUsername: 'test-user',
            dbPassword: 'test-password',
            dbDatabase: 'test-db',
        };
    });

    it('defaults redeemWindowMs to 60_000 and redeemPerIp to 30 when omitted', () => {
        const parsed = IdentityVerificationConfigSchema.safeParse({});
        expect(parsed.success).toBe(true);
        if (parsed.success) {
            expect(parsed.data.rateLimits.redeemWindowMs).toBe(60_000);
            expect(parsed.data.rateLimits.redeemPerIp).toBe(30);
        }
    });

    it('accepts positive integer bounds up to 2_147_483_647 ms for redeemWindowMs', () => {
        const parsed = IdentityVerificationConfigSchema.safeParse({
            rateLimits: { redeemWindowMs: 2_147_483_647, redeemPerIp: 1 },
        });
        expect(parsed.success).toBe(true);
        if (parsed.success) {
            expect(parsed.data.rateLimits.redeemWindowMs).toBe(2_147_483_647);
            expect(parsed.data.rateLimits.redeemPerIp).toBe(1);
        }
    });

    it('rejects zero, negative, fractional, empty, null, NaN, and Infinity for redeemPerIp and redeemWindowMs', () => {
        for (const bad of [0, -1, 0.5, 2.5, '', null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            const perIpResult = IdentityVerificationConfigSchema.safeParse({
                rateLimits: { redeemPerIp: bad },
            });
            expect(perIpResult.success, `redeemPerIp=${String(bad)} should fail`).toBe(false);
            if (!perIpResult.success) {
                expect(perIpResult.error.issues[0]?.path).toEqual(['rateLimits', 'redeemPerIp']);
            }

            const windowResult = IdentityVerificationConfigSchema.safeParse({
                rateLimits: { redeemWindowMs: bad },
            });
            expect(windowResult.success, `redeemWindowMs=${String(bad)} should fail`).toBe(false);
            if (!windowResult.success) {
                expect(windowResult.error.issues[0]?.path).toEqual(['rateLimits', 'redeemWindowMs']);
            }
        }

        const overflowWindow = IdentityVerificationConfigSchema.safeParse({
            rateLimits: { redeemWindowMs: 2_147_483_648 },
        });
        expect(overflowWindow.success).toBe(false);
        if (!overflowWindow.success) {
            expect(overflowWindow.error.issues[0]?.path).toEqual(['rateLimits', 'redeemWindowMs']);
        }
    });

    it('fails LoadConfig with the config key path when redeemPerIp or redeemWindowMs is invalid', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            mockConfigRef.current = {
                dbUsername: 'test-user',
                dbPassword: 'test-password',
                dbDatabase: 'test-db',
                realtime: {
                    identityVerification: {
                        enabled: true,
                        rateLimits: { redeemPerIp: 0 },
                    },
                },
            };
            expect(() => LoadConfig()).toThrow('Configuration validation failed');
            expect(errorSpy.mock.calls.flat().map(String).join('\n')).toContain('redeemPerIp');

            errorSpy.mockClear();
            mockConfigRef.current = {
                dbUsername: 'test-user',
                dbPassword: 'test-password',
                dbDatabase: 'test-db',
                realtime: {
                    identityVerification: {
                        enabled: true,
                        rateLimits: { redeemWindowMs: 2_147_483_648 },
                    },
                },
            };
            expect(() => LoadConfig()).toThrow('Configuration validation failed');
            expect(errorSpy.mock.calls.flat().map(String).join('\n')).toContain('redeemWindowMs');
        } finally {
            errorSpy.mockRestore();
            warnSpy.mockRestore();
        }
    });

    it('allows non-loopback http publicBaseUrl to parse at config load when verification is disabled (validated at runtime when enabled)', () => {
        const parsed = IdentityVerificationConfigSchema.safeParse({
            enabled: false,
            publicBaseUrl: 'http://mjapi.internal:4000',
        });
        expect(parsed.success).toBe(true);
        if (parsed.success) {
            expect(parsed.data.enabled).toBe(false);
            expect(parsed.data.publicBaseUrl).toBe('http://mjapi.internal:4000');
        }

        mockConfigRef.current = {
            dbUsername: 'test-user',
            dbPassword: 'test-password',
            dbDatabase: 'test-db',
            realtime: {
                identityVerification: {
                    enabled: false,
                    publicBaseUrl: 'http://mjapi.internal:4000',
                    rateLimits: { redeemPerIp: 30, redeemWindowMs: 60_000 },
                },
            },
        };
        const loaded = LoadConfig();
        expect(loaded.realtime.identityVerification.enabled).toBe(false);
        expect(loaded.realtime.identityVerification.publicBaseUrl).toBe('http://mjapi.internal:4000');
    });
});
