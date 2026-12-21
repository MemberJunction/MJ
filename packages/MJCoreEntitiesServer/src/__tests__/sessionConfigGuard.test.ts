import { describe, it, expect } from 'vitest';
import {
    FindProtectedSessionConfigChanges,
    IsTrustedSessionConfigWriteActive,
    PROTECTED_SESSION_CONFIG_KEYS,
    RunWithTrustedSessionConfigWrites,
} from '../custom/sessionConfigGuard';

describe('sessionConfigGuard protected realtime policy keys', () => {
    it('includes toolPolicy, outputMode, and hostNarrowing in PROTECTED_SESSION_CONFIG_KEYS', () => {
        expect(PROTECTED_SESSION_CONFIG_KEYS).toContain('toolPolicy');
        expect(PROTECTED_SESSION_CONFIG_KEYS).toContain('outputMode');
        expect(PROTECTED_SESSION_CONFIG_KEYS).toContain('hostNarrowing');
    });

    it('detects client tamper attempts on toolPolicy, outputMode, and hostNarrowing', () => {
        const previous = JSON.stringify({
            toolPolicy: 'read-only',
            outputMode: 'listen-only',
            hostNarrowing: { Channels: { Only: ['cards'] }, OutputMode: 'listen-only', ToolPolicy: 'read-only' },
            uiTheme: 'dark',
        });

        // Benign client preference edit passes cleanly
        const benign = JSON.stringify({
            toolPolicy: 'read-only',
            outputMode: 'listen-only',
            hostNarrowing: { ToolPolicy: 'read-only', OutputMode: 'listen-only', Channels: { Only: ['cards'] } },
            uiTheme: 'light',
        });
        expect(FindProtectedSessionConfigChanges(previous, benign)).toEqual([]);

        // Widening toolPolicy or outputMode or removing hostNarrowing is flagged
        const tampered = JSON.stringify({
            toolPolicy: 'full',
            outputMode: 'audio-and-text',
            uiTheme: 'dark',
        });
        expect(FindProtectedSessionConfigChanges(previous, tampered)).toEqual([
            'toolPolicy',
            'outputMode',
            'hostNarrowing',
        ]);
    });

    it('tracks trusted write scope cleanly across async boundaries', async () => {
        expect(IsTrustedSessionConfigWriteActive()).toBe(false);
        const inside = await RunWithTrustedSessionConfigWrites(async () => {
            await Promise.resolve();
            return IsTrustedSessionConfigWriteActive();
        });
        expect(inside).toBe(true);
        expect(IsTrustedSessionConfigWriteActive()).toBe(false);
    });
});
