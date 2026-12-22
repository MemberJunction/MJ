import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CrashTelemetry,
    NoopCrashTelemetryAdapter,
    NormalizeCrashError,
    type CrashBreadcrumb,
    type CrashContext,
    type CrashSeverity,
    type CrashTelemetryUser,
    type ICrashTelemetryAdapter,
} from '@/telemetry/crash-telemetry';

describe('CrashTelemetry', () => {
    beforeEach(() => {
        CrashTelemetry.Instance.SetAdapter(null);
    });

    it('defaults to the no-op adapter and safely absorbs calls', () => {
        expect(CrashTelemetry.Instance.GetAdapter()).toBeInstanceOf(NoopCrashTelemetryAdapter);
        expect(CrashTelemetry.Instance.GetAdapter().Name).toBe('noop');

        expect(() => {
            CrashTelemetry.Instance.CaptureException(new Error('boom'), { BoundaryName: 'RootLayout' });
            CrashTelemetry.Instance.CaptureMessage('hello', 'info');
            CrashTelemetry.Instance.SetUser({ Id: 'u-1', Name: 'Alex Rivera' });
            CrashTelemetry.Instance.AddBreadcrumb({ Category: 'nav', Message: 'opened chats' });
        }).not.toThrow();
    });

    it('forwards exceptions, messages, user context, and breadcrumbs to a plugged-in adapter', () => {
        const capturedExceptions: Array<{ error: Error; context?: CrashContext }> = [];
        const capturedMessages: Array<{ message: string; severity?: CrashSeverity; context?: CrashContext }> = [];
        const users: Array<CrashTelemetryUser | null> = [];
        const breadcrumbs: CrashBreadcrumb[] = [];

        const mockAdapter: ICrashTelemetryAdapter = {
            Name: 'mock-sentry',
            CaptureException: (error, context) => capturedExceptions.push({ error, context }),
            CaptureMessage: (message, severity, context) => capturedMessages.push({ message, severity, context }),
            SetUser: (user) => users.push(user),
            AddBreadcrumb: (crumb) => breadcrumbs.push(crumb),
        };

        CrashTelemetry.Instance.SetAdapter(mockAdapter);
        expect(CrashTelemetry.Instance.GetAdapter().Name).toBe('mock-sentry');

        const err = new Error('render failure');
        CrashTelemetry.Instance.CaptureException(err, {
            BoundaryName: 'RootLayout',
            ComponentStack: '\n  at ProfileScreen',
            Handled: true,
        });
        expect(capturedExceptions).toHaveLength(1);
        expect(capturedExceptions[0].error).toBe(err);
        expect(capturedExceptions[0].context?.BoundaryName).toBe('RootLayout');

        CrashTelemetry.Instance.CaptureMessage('quota warning', 'warning', { Screen: 'chat' });
        expect(capturedMessages).toEqual([
            { message: 'quota warning', severity: 'warning', context: { Screen: 'chat' } },
        ]);

        CrashTelemetry.Instance.SetUser({ Id: 'user-42', Email: 'alex.rivera@northstar-demo.example' });
        CrashTelemetry.Instance.SetUser(null);
        expect(users).toEqual([
            { Id: 'user-42', Email: 'alex.rivera@northstar-demo.example' },
            null,
        ]);

        CrashTelemetry.Instance.AddBreadcrumb({ Category: 'ui', Message: 'tapped retry' });
        expect(breadcrumbs).toHaveLength(1);
        expect(breadcrumbs[0].Category).toBe('ui');
        expect(typeof breadcrumbs[0].TimestampMs).toBe('number');
    });

    it('isolates adapter failures so telemetry errors never throw into the app', () => {
        const brokenAdapter: ICrashTelemetryAdapter = {
            Name: 'broken',
            CaptureException: vi.fn(() => {
                throw new Error('network down');
            }),
            CaptureMessage: vi.fn(() => {
                throw new Error('network down');
            }),
            SetUser: vi.fn(() => {
                throw new Error('network down');
            }),
            AddBreadcrumb: vi.fn(() => {
                throw new Error('network down');
            }),
        };

        CrashTelemetry.Instance.SetAdapter(brokenAdapter);
        expect(() => CrashTelemetry.Instance.CaptureException(new Error('orig'))).not.toThrow();
        expect(() => CrashTelemetry.Instance.CaptureMessage('msg')).not.toThrow();
        expect(() => CrashTelemetry.Instance.SetUser({ Id: 'u1' })).not.toThrow();
        expect(() => CrashTelemetry.Instance.AddBreadcrumb({ Category: 'c', Message: 'm' })).not.toThrow();
    });

    it('normalizes non-Error thrown values into standard Error instances', () => {
        const existing = new Error('real');
        expect(NormalizeCrashError(existing)).toBe(existing);
        expect(NormalizeCrashError('plain failure').message).toBe('plain failure');
        expect(NormalizeCrashError({ message: 'object failure' }).message).toBe('object failure');
        expect(NormalizeCrashError({ code: 500 }).message).toBe('{"code":500}');
        expect(NormalizeCrashError(null).message).toBe('Unknown error');
    });
});
