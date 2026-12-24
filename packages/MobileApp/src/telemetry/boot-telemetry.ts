/**
 * @fileoverview Boot-time crash telemetry initialization for MJ Mobile.
 *
 * Bridges the statically inlined `Env` values (`src/config/env.ts`) into
 * {@link CrashTelemetry.ConfigureFromEnv} so release builds never depend on
 * dynamic `process.env` object lookups that Expo/Metro cannot inline.
 */

import { Platform } from 'react-native';
import { ResolveAppVersion } from '@/config/app-version';
import { Env, type MobileEnvConfig } from '@/config/env';
import { CrashTelemetry, type ICrashTelemetryAdapter } from './crash-telemetry';

/** Callback supplying the active Bearer token for authenticated MJAPI telemetry posts. */
export type TelemetryAuthTokenGetter = () => Promise<string | null> | string | null;

let activeAuthTokenProvider: TelemetryAuthTokenGetter | null = null;

/**
 * Registers or clears the active auth token provider used by {@link MjApiTelemetrySink}.
 * Calling this on sign-in / sign-out keeps the already-booted sink synchronized without
 * tearing down buffered crash events.
 */
export function SetTelemetryAuthTokenProvider(provider: TelemetryAuthTokenGetter | null): void {
    activeAuthTokenProvider = provider;
}

/**
 * Builds the `EXPO_PUBLIC_*` record passed to {@link CrashTelemetry.ConfigureFromEnv}
 * from a resolved {@link MobileEnvConfig} (which uses static `process.env.EXPO_PUBLIC_*`
 * reads that Expo inlines into release bundles).
 */
export function BuildTelemetryEnvRecord(
    envConfig: MobileEnvConfig,
): Readonly<Record<string, string | undefined>> {
    return {
        EXPO_PUBLIC_TELEMETRY_ENDPOINT: envConfig.TelemetryEndpoint || undefined,
        EXPO_PUBLIC_TELEMETRY_FORMAT: envConfig.TelemetryFormat,
        EXPO_PUBLIC_MJ_API_BASE_URL: envConfig.MjApiBaseUrl || undefined,
        EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: envConfig.TelemetryMjApiEnabled || undefined,
        EXPO_PUBLIC_MJ_TELEMETRY_PATH: envConfig.TelemetryPath || undefined,
    };
}

/** Options accepted by {@link ConfigureMobileTelemetry}. */
export interface ConfigureMobileTelemetryOptions {
    readonly Env?: MobileEnvConfig;
    readonly AppVersion?: string;
    readonly Platform?: string;
    readonly Environment?: string;
    readonly GetAuthToken?: TelemetryAuthTokenGetter;
}

/**
 * Configures {@link CrashTelemetry.Instance} at app boot before {@link RootErrorBoundary}
 * mounts. Keeps {@link NoopCrashTelemetryAdapter} when neither
 * `EXPO_PUBLIC_TELEMETRY_ENDPOINT` nor opt-in MJAPI telemetry
 * (`EXPO_PUBLIC_MJ_API_BASE_URL` + `EXPO_PUBLIC_MJ_TELEMETRY_ENABLED=true` or
 * `EXPO_PUBLIC_MJ_TELEMETRY_PATH`) is configured.
 */
export function ConfigureMobileTelemetry(
    options?: ConfigureMobileTelemetryOptions,
): ICrashTelemetryAdapter {
    const resolvedEnv = options?.Env ?? Env;
    const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
    const getAuthToken: TelemetryAuthTokenGetter =
        options?.GetAuthToken ?? (() => (activeAuthTokenProvider ? activeAuthTokenProvider() : null));

    return CrashTelemetry.Instance.ConfigureFromEnv(BuildTelemetryEnvRecord(resolvedEnv), {
        AppVersion: options?.AppVersion ?? ResolveAppVersion(),
        Platform: options?.Platform ?? Platform?.OS ?? 'unknown',
        Environment: options?.Environment ?? (isDev ? 'development' : 'production'),
        GetAuthToken: getAuthToken,
    });
}
