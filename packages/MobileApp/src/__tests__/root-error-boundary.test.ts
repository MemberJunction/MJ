import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RootErrorBoundary } from '@/components/RootErrorBoundary';
import { CrashTelemetry, type ICrashTelemetryAdapter } from '@/telemetry/crash-telemetry';

describe('RootErrorBoundary', () => {
    beforeEach(() => {
        CrashTelemetry.Instance.SetAdapter(null);
    });

    it('computes error state in getDerivedStateFromError', () => {
        const err = new Error('widget exploded');
        const next = RootErrorBoundary.getDerivedStateFromError(err);
        expect(next).toEqual({
            HasError: true,
            Error: err,
        });
    });

    it('reports caught exceptions to CrashTelemetry in componentDidCatch', () => {
        const captureSpy = vi.fn();
        const adapter: ICrashTelemetryAdapter = {
            Name: 'test-adapter',
            CaptureException: captureSpy,
            CaptureMessage: vi.fn(),
            SetUser: vi.fn(),
            AddBreadcrumb: vi.fn(),
        };
        CrashTelemetry.Instance.SetAdapter(adapter);

        const boundary = new RootErrorBoundary({ BoundaryName: 'AppRoot' });
        const err = new Error('uncaught render crash');
        boundary.componentDidCatch(err, { componentStack: '\n  at BrokenScreen' });

        expect(captureSpy).toHaveBeenCalledTimes(1);
        expect(captureSpy).toHaveBeenCalledWith(err, {
            BoundaryName: 'AppRoot',
            ComponentStack: '\n  at BrokenScreen',
            Handled: true,
        });
    });

    it('renders children when healthy and recovery UI when HasError is true', () => {
        const child = React.createElement('Text', null, 'Healthy App');
        const healthy = new RootErrorBoundary({ children: child });
        const healthyTree = healthy.render() as React.ReactElement<{ children?: React.ReactNode }>;
        expect(healthyTree.props.children).toBe(child);

        const errored = new RootErrorBoundary({ children: child });
        errored.state = {
            HasError: true,
            Error: new Error('Something broke'),
            ResetCount: 0,
        };
        const recoveryTree = errored.render();
        expect(recoveryTree).toBeDefined();
        expect(JSON.stringify(recoveryTree)).toContain('Something went wrong');
        expect(JSON.stringify(recoveryTree)).toContain('Try again');
        expect(JSON.stringify(recoveryTree)).toContain('Reload app');
    });

    it('clears error state, increments ResetCount, and invokes OnReset when HandleReset is called', () => {
        const onReset = vi.fn();
        const boundary = new RootErrorBoundary({ OnReset: onReset });
        boundary.state = {
            HasError: true,
            Error: new Error('transient crash'),
            ResetCount: 1,
        };
        boundary.setState = vi.fn((updater) => {
            if (typeof updater === 'function') {
                const next = updater(boundary.state, boundary.props);
                if (next) boundary.state = { ...boundary.state, ...next };
            } else if (updater) {
                boundary.state = { ...boundary.state, ...updater };
            }
        }) as RootErrorBoundary['setState'];

        boundary.HandleReset();
        expect(boundary.state.HasError).toBe(false);
        expect(boundary.state.Error).toBeNull();
        expect(boundary.state.ResetCount).toBe(2);
        expect(onReset).toHaveBeenCalledTimes(1);
    });

    it('invokes custom OnReload and falls back to HandleReset when OnReload rejects', async () => {
        const onReloadOk = vi.fn(async () => undefined);
        const okBoundary = new RootErrorBoundary({ OnReload: onReloadOk });
        await okBoundary.HandleReload();
        expect(onReloadOk).toHaveBeenCalledTimes(1);

        const onReset = vi.fn();
        const failBoundary = new RootErrorBoundary({
            OnReload: async () => {
                throw new Error('reload unsupported in dev');
            },
            OnReset: onReset,
        });
        failBoundary.setState = vi.fn() as RootErrorBoundary['setState'];
        await failBoundary.HandleReload();
        expect(onReset).toHaveBeenCalledTimes(1);
    });
});
