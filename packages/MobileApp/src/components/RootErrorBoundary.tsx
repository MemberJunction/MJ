/**
 * @fileoverview Root React ErrorBoundary for MJ Mobile.
 *
 * Catches uncaught render/lifecycle errors anywhere beneath the root shell, forwards
 * them to the pluggable {@link CrashTelemetry} hook, and presents a calm native recovery
 * screen with both in-place reset ("Try again") and full app reload ("Reload app").
 */

import * as React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CrashTelemetry } from '@/telemetry/crash-telemetry';
import { GetActiveMobileTheme } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Optional reload handler signature (defaults to `expo-updates` `reloadAsync` when available). */
export type ReloadAppFn = () => Promise<void> | void;

/** Props accepted by {@link RootErrorBoundary}. */
export interface RootErrorBoundaryProps {
    readonly children?: React.ReactNode; // case-violation-ok-legacy-back-compat: standard React children JSX prop
    /** Logical name reported in crash telemetry context (defaults to `'RootErrorBoundary'`). */
    readonly BoundaryName?: string;
    /** Optional callback invoked when the user taps "Try again". */
    readonly OnReset?: () => void;
    /** Optional reload override (primarily for tests or custom host reloaders). */
    readonly OnReload?: ReloadAppFn;
}

/** Internal state of {@link RootErrorBoundary}. */
export interface RootErrorBoundaryState {
    readonly HasError: boolean;
    readonly Error: Error | null;
    readonly ResetCount: number;
}

/**
 * Attempts a full JS reload via `expo-updates` when running in a compiled native binary.
 * Returns `true` if reload was initiated, or `false` when unavailable (e.g. dev client / tests).
 */
export async function TryReloadViaExpoUpdates(): Promise<boolean> {
    try {
        // Dynamic import category 2/3: `expo-updates` reload is optional and unavailable in Node tests / dev mode.
        const updates = await import('expo-updates');
        if (typeof updates.reloadAsync === 'function' && updates.isEnabled) {
            await updates.reloadAsync();
            return true;
        }
    } catch {
        // Fall back to in-place boundary reset when native reload is unavailable.
    }
    return false;
}

/**
 * Root React ErrorBoundary wrapping the mobile navigation shell.
 */
export class RootErrorBoundary extends React.Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
    public override state: RootErrorBoundaryState = {
        HasError: false,
        Error: null,
        ResetCount: 0,
    };

    public static getDerivedStateFromError(error: Error): Partial<RootErrorBoundaryState> {
        return {
            HasError: true,
            Error: error,
        };
    }

    public override componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
        CrashTelemetry.Instance.CaptureException(error, {
            BoundaryName: this.props.BoundaryName ?? 'RootErrorBoundary',
            ComponentStack: errorInfo.componentStack ?? undefined,
            Handled: true,
        });
    }

    /** Clears the caught error and remounts the child subtree cleanly. */
    public readonly HandleReset = (): void => {
        this.setState((prev) => ({
            HasError: false,
            Error: null,
            ResetCount: prev.ResetCount + 1,
        }));
        this.props.OnReset?.();
    };

    /** Attempts a full app reload via `expo-updates` (or custom `OnReload`), falling back to reset. */
    public readonly HandleReload = async (): Promise<void> => {
        if (this.props.OnReload) {
            try {
                await this.props.OnReload();
                return;
            } catch {
                this.HandleReset();
                return;
            }
        }
        const reloaded = await TryReloadViaExpoUpdates();
        if (!reloaded) {
            this.HandleReset();
        }
    };

    public override render(): React.ReactNode {
        if (!this.state.HasError) {
            return React.createElement(React.Fragment, { key: this.state.ResetCount }, this.props.children);
        }

        const errorMessage = this.state.Error?.message || 'An unexpected error interrupted this screen.';
        const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
        const styles = createStyles(GetActiveMobileTheme().Colors);

        return (
            <View style={styles.root} accessibilityRole="alert">
                <ScrollView contentContainerStyle={styles.scrollContent}>
                    <View style={styles.card}>
                        <View style={styles.badge}>
                            <Text style={styles.badgeText}>!</Text>
                        </View>
                        <Text style={styles.title}>Something went wrong</Text>
                        <Text style={styles.body}>
                            The app ran into an unexpected error. Your saved work is safe — try recovering this screen or reloading the app.
                        </Text>

                        {isDev ? (
                            <View style={styles.detailBox}>
                                <Text style={styles.detailLabel}>ERROR DETAILS</Text>
                                <Text style={styles.detailText} numberOfLines={6}>
                                    {errorMessage}
                                </Text>
                            </View>
                        ) : null}

                        <View style={styles.actions}>
                            <Pressable
                                style={styles.primaryBtn}
                                accessibilityRole="button"
                                accessibilityLabel="Try again"
                                onPress={this.HandleReset}
                            >
                                <Text style={styles.primaryBtnText}>Try again</Text>
                            </Pressable>
                            <Pressable
                                style={styles.secondaryBtn}
                                accessibilityRole="button"
                                accessibilityLabel="Reload app"
                                onPress={() => void this.HandleReload()}
                            >
                                <Text style={styles.secondaryBtnText}>Reload app</Text>
                            </Pressable>
                        </View>
                    </View>
                </ScrollView>
            </View>
        );
    }
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    root: {
        flex: 1,
        backgroundColor: Colors.bg,
    },
    scrollContent: {
        flexGrow: 1,
        justifyContent: 'center',
        padding: Spacing.xl,
    },
    card: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.xl,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        padding: Spacing.xxl,
        alignItems: 'center',
        gap: Spacing.md,
        ...Shadow.cardLarge,
    },
    badge: {
        width: 48,
        height: 48,
        borderRadius: Radius.pill,
        backgroundColor: Colors.dangerSoft,
        alignItems: 'center',
        justifyContent: 'center',
    },
    badgeText: {
        fontSize: 22,
        fontWeight: Type.bold,
        color: Colors.danger,
    },
    title: {
        fontSize: Type.heading,
        fontWeight: Type.bold,
        color: Colors.ink,
        textAlign: 'center',
    },
    body: {
        fontSize: Type.body,
        color: Colors.ink2,
        textAlign: 'center',
        lineHeight: 21,
    },
    detailBox: {
        width: '100%',
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        padding: Spacing.md,
        gap: Spacing.xs,
    },
    detailLabel: {
        fontSize: Type.caption,
        fontWeight: Type.bold,
        color: Colors.ink3,
        letterSpacing: 1,
    },
    detailText: {
        fontSize: Type.small,
        color: Colors.danger,
        lineHeight: 18,
    },
    actions: {
        width: '100%',
        gap: Spacing.sm,
        marginTop: Spacing.sm,
    },
    primaryBtn: {
        minHeight: 48,
        borderRadius: Radius.lg,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: Spacing.lg,
    },
    primaryBtnText: {
        fontSize: Type.bodyLarge,
        fontWeight: Type.semibold,
        color: Colors.inverse,
    },
    secondaryBtn: {
        minHeight: 46,
        borderRadius: Radius.lg,
        backgroundColor: Colors.surface2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: Spacing.lg,
    },
    secondaryBtnText: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
});
