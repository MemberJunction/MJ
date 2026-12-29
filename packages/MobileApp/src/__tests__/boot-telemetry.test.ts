import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'ios' },
}));
vi.mock('expo-constants', () => ({
    default: { expoConfig: { version: '6.3.0' } },
}));

import { ResolveMobileEnv } from '@/config/env';
import {
    BuildTelemetryEnvRecord,
    ConfigureMobileTelemetry,
    SetTelemetryAuthTokenProvider,
} from '@/telemetry/boot-telemetry';
import {
    CompositeCrashTelemetryAdapter,
    CrashTelemetry,
    NoopCrashTelemetryAdapter,
} from '@/telemetry/crash-telemetry';
import { HttpTelemetrySink } from '@/telemetry/http-telemetry-sink';
import { MjApiTelemetrySink } from '@/telemetry/mjapi-telemetry-sink';

describe('boot telemetry wiring (F-3)', () => {
    beforeEach(() => {
        CrashTelemetry.Instance.SetAdapter(null);
        SetTelemetryAuthTokenProvider(null);
    });

    it('builds env record strictly from resolved MobileEnvConfig values', () => {
        const resolved = ResolveMobileEnv({
            EXPO_PUBLIC_TELEMETRY_ENDPOINT: 'https://telemetry.acme.org/ingest',
            EXPO_PUBLIC_TELEMETRY_FORMAT: 'otlp',
            EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/mj-api',
            EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: 'true',
            EXPO_PUBLIC_MJ_TELEMETRY_PATH: '/custom/client-errors',
        });

        expect(BuildTelemetryEnvRecord(resolved)).toEqual({
            EXPO_PUBLIC_TELEMETRY_ENDPOINT: 'https://telemetry.acme.org/ingest',
            EXPO_PUBLIC_TELEMETRY_FORMAT: 'otlp',
            EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/mj-api',
            EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: 'true',
            EXPO_PUBLIC_MJ_TELEMETRY_PATH: '/custom/client-errors',
        });
    });

    it('keeps NoopCrashTelemetryAdapter when no telemetry endpoints are configured', () => {
        const adapter = ConfigureMobileTelemetry({
            Env: ResolveMobileEnv({}),
            AppVersion: '6.3.0',
            Platform: 'ios',
            Environment: 'production',
        });
        expect(adapter).toBeInstanceOf(NoopCrashTelemetryAdapter);
        expect(CrashTelemetry.Instance.GetAdapter()).toBeInstanceOf(NoopCrashTelemetryAdapter);
    });

    it('activates HttpTelemetrySink when EXPO_PUBLIC_TELEMETRY_ENDPOINT is configured', () => {
        const adapter = ConfigureMobileTelemetry({
            Env: ResolveMobileEnv({
                EXPO_PUBLIC_TELEMETRY_ENDPOINT: 'https://telemetry.acme.org/v1/events',
                EXPO_PUBLIC_TELEMETRY_FORMAT: 'otlp',
            }),
            AppVersion: '6.3.0',
            Platform: 'ios',
            Environment: 'production',
        });
        expect(adapter).toBeInstanceOf(HttpTelemetrySink);
        expect((adapter as HttpTelemetrySink).GetEndpointUrl()).toBe('https://telemetry.acme.org/v1/events');
        expect(CrashTelemetry.Instance.GetAdapter()).toBe(adapter);
        adapter.Dispose?.();
    });

    it('keeps MjApiTelemetrySink disabled when only EXPO_PUBLIC_MJ_API_BASE_URL is set (opt-in F-9)', () => {
        const baseOnly = ConfigureMobileTelemetry({
            Env: ResolveMobileEnv({
                EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/api',
            }),
            AppVersion: '6.3.0',
            Platform: 'android',
            Environment: 'production',
        });
        expect(baseOnly).toBeInstanceOf(NoopCrashTelemetryAdapter);
    });

    it('activates MjApiTelemetrySink only when opted in and Composite when both sinks are configured (F-9)', () => {
        const mjOptIn = ConfigureMobileTelemetry({
            Env: ResolveMobileEnv({
                EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/api',
                EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: 'true',
            }),
            AppVersion: '6.3.0',
            Platform: 'android',
            Environment: 'production',
        });
        expect(mjOptIn).toBeInstanceOf(MjApiTelemetrySink);
        expect((mjOptIn as MjApiTelemetrySink).GetEndpointUrl()).toBe(
            'https://api.acme.org/api/telemetry/client-errors',
        );
        mjOptIn.Dispose?.();

        const mjExplicitPath = ConfigureMobileTelemetry({
            Env: ResolveMobileEnv({
                EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/api',
                EXPO_PUBLIC_MJ_TELEMETRY_PATH: '/ops/client-errors',
            }),
            AppVersion: '6.3.0',
            Platform: 'ios',
            Environment: 'production',
        });
        expect(mjExplicitPath).toBeInstanceOf(MjApiTelemetrySink);
        expect((mjExplicitPath as MjApiTelemetrySink).GetEndpointUrl()).toBe(
            'https://api.acme.org/api/ops/client-errors',
        );
        mjExplicitPath.Dispose?.();

        const both = ConfigureMobileTelemetry({
            Env: ResolveMobileEnv({
                EXPO_PUBLIC_TELEMETRY_ENDPOINT: 'https://telemetry.acme.org/v1/events',
                EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/api',
                EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: 'true',
            }),
            AppVersion: '6.3.0',
            Platform: 'ios',
            Environment: 'production',
        });
        expect(both).toBeInstanceOf(CompositeCrashTelemetryAdapter);
        expect(both.Name).toBe('composite(http,mjapi)');
        both.Dispose?.();
    });
});
