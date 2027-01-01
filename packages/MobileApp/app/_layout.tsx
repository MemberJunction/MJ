import '@/polyfills';
import { LogBox } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MJProviderRoot } from '@/providers/mj-provider';
import { AppLockGate } from '@/auth/AppLockGate';
import { BootGate } from '@/boot/BootGate';
import { OfflineQueueBoot } from '@/hooks/useOfflineQueue';
import { PushNotificationsBoot } from '@/hooks/usePushRegistration';
import { RegisterBackgroundNotificationSyncTask } from '@/data/services/background-notification-task';
import { CompanionStoresLifecycleBoot } from '@/host/companion-lifecycle-boot';
import { PluginDeepLinkReplayBoot, PluginDeepLinksBoot } from '@/navigation/plugin-deep-link-dispatcher';
import { LoadHostedMobileResources } from '@/host/registry';
import { LoadMobileArtifactRenderers } from '@/artifacts/renderers';
import { RootErrorBoundary } from '@/components/RootErrorBoundary';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { ConfigureMobileTelemetry } from '@/telemetry/boot-telemetry';
import { ThemeProvider, UseTheme } from '@/theme/ThemeContext';
import { UpdateBanner } from '@/updates';

// Configure crash telemetry sinks from resolved Env BEFORE RootErrorBoundary can mount or capture.
ConfigureMobileTelemetry();

// Register the module-scope background notification sync task (`expo-task-manager` + `expo-notifications`)
// so silent cross-device badge & lock-screen dismissal runs even when the app is backgrounded or killed.
void RegisterBackgroundNotificationSyncTask();

// Hosted application surfaces register via `@RegisterClass` module side effects, which a bundler
// will eliminate unless something references them. This call is that reference — see
// `src/host/registry.ts` for why a native host needs a build-time manifest at all.
LoadHostedMobileResources();
// Artifact renderers register the same way and for the same reason — see the file's header.
LoadMobileArtifactRenderers();

// Suppress non-actionable startup LogBox notification toasts that sit directly over the
// bottom tab bar and swallow taps; warnings still log to Metro's terminal output.
LogBox.ignoreAllLogs(true);

/**
 * Inner root shell reading the active reactive ThemeEngine palette so the root container,
 * native `StatusBar`, and Expo Router stack background respond immediately to light/dark switches.
 */
function RootShell() {
    const { Colors, IsDark } = UseTheme();

    return (
        <GestureHandlerRootView style={{ flex: 1, backgroundColor: Colors.bg }}>
            <SafeAreaProvider>
                <MJProviderRoot>
                    <StatusBar style={IsDark ? 'light' : 'dark'} />
                    <PushNotificationsBoot />
                    <PluginDeepLinksBoot DeferReplay={true} />
                    <CompanionStoresLifecycleBoot />
                    <OfflineQueueBoot />
                    <AppLockGate>
                        {/*
                          * BootGate wraps the shell rather than sitting in it as a route so cold
                          * launches never race the user's first tab press.
                          */}
                        <BootGate>
                            <UpdateBanner />
                            <Stack
                                screenOptions={{
                                    headerShown: false,
                                    contentStyle: { backgroundColor: Colors.bg },
                                    animation: 'slide_from_right',
                                }}
                            />
                            <PluginDeepLinkReplayBoot />
                        </BootGate>
                    </AppLockGate>
                </MJProviderRoot>
            </SafeAreaProvider>
        </GestureHandlerRootView>
    );
}

/**
 * Root layout — the app's navigation shell (Expo Router).
 *
 * Mounts {@link RootErrorBoundary}, {@link ThemeProvider} (`@memberjunction/theme-engine`),
 * {@link MJProviderRoot} (with `MMKVStorageProvider` + `UserInfoEngine` pref sync),
 * dynamic {@link StatusBar}, {@link PushNotificationsBoot} (registration + tap deep links),
 * global {@link OfflineQueueBoot}, {@link AppLockGate}, and {@link BootGate}.
 */
export default function RootLayout() {
    const initialBrand = ReadExpoStampedMobileBrandConfig();
    return (
        <RootErrorBoundary BoundaryName="RootLayout">
            <ThemeProvider InitialBrand={initialBrand}>
                <RootShell />
            </ThemeProvider>
        </RootErrorBoundary>
    );
}
