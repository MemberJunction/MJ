/**
 * @fileoverview Non-dismissible hard-update modal enforced when `GET /client-version-policy`
 * returns `forceUpdate: true` (`currentVersion < minSupportedVersion`).
 */

import { useCallback, useState } from 'react';
import { ActivityIndicator, Image, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { LockAwareModal } from '@/auth/LockAwareModal';
import type { MobileClientVersionPolicy } from '@/brand/runtime-brand-hydration';
import { Icons } from '@/components/Icon';
import { ResolveAppVersion } from '@/config/app-version';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import { ResolveDefaultMobileStoreUrl } from './mobile-update-host-adapter';

/** Props accepted by {@link HardUpdateModal}. */
export interface HardUpdateModalProps {
    /** Whether the mandatory update gate is active. */
    readonly Visible: boolean;
    /** Server-returned client version policy payload. */
    readonly Policy: MobileClientVersionPolicy | null;
    /** Currently installed app binary version (defaults to {@link ResolveAppVersion}). */
    readonly CurrentVersion?: string;
    /** Optional URL opener override for unit tests (defaults to `Linking.openURL`). */
    readonly OpenUrl?: (url: string) => Promise<void>;
    /**
     * Enables the "Use a different workspace" escape hatch strictly for Tier 1 Container builds
     * that have switched away from their stamped default server. Never enabled on Tier 3 builds.
     */
    readonly AllowWorkspaceReset?: boolean;
    /** Clears the Tier 1 server override and returns the user to the default workspace login screen. */
    readonly OnResetWorkspace?: () => Promise<void> | void;
}

const ALLOWED_STORE_SCHEMES = new Set(['https:', 'itms-apps:', 'market:']);
const MANUAL_STORE_UPDATE_COPY = 'Update link is unavailable. Please open your app store manually.';

function isAllowedStoreLink(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl.trim());
        const protocol = parsed.protocol.toLowerCase();
        if (ALLOWED_STORE_SCHEMES.has(protocol)) {
            return true;
        }
        return (
            protocol === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
        );
    } catch {
        return false;
    }
}

/**
 * Full-screen, non-dismissible hard-update gate blocking app usage until the user installs
 * the required native binary from the App Store or Google Play.
 */
export function HardUpdateModal({
    Visible,
    Policy,
    CurrentVersion,
    OpenUrl,
    AllowWorkspaceReset = false,
    OnResetWorkspace,
}: HardUpdateModalProps): React.ReactElement | null {
    const { Colors, BrandDisplayName, ActiveLogoUrl } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [linkError, setLinkError] = useState<string | null>(null);
    const [logoFailed, setLogoFailed] = useState(false);
    const [resettingWorkspace, setResettingWorkspace] = useState(false);

    const installedVersion = CurrentVersion?.trim() || ResolveAppVersion();
    const minVersion = Policy?.minSupportedVersion;
    const storeUrl = Policy?.updateUrl?.trim() || ResolveDefaultMobileStoreUrl();
    const hasStoreLink = storeUrl.length > 0 && isAllowedStoreLink(storeUrl);
    const releaseNotesUrl = Policy?.releaseNotesUrl;
    const storeLabel = Platform.OS === 'android' ? 'Update on Google Play' : 'Update on App Store';

    const message =
        Policy?.message ||
        (minVersion
            ? `${BrandDisplayName} v${minVersion} or newer is required to continue. You are currently running v${installedVersion}.`
            : `A newer version of ${BrandDisplayName} is required to continue.`);

    const openExternal = useCallback(
        async (targetUrl: string) => {
            setLinkError(null);
            if (!isAllowedStoreLink(targetUrl)) {
                setLinkError(MANUAL_STORE_UPDATE_COPY);
                return;
            }
            try {
                if (OpenUrl) {
                    await OpenUrl(targetUrl);
                } else {
                    await Linking.openURL(targetUrl);
                }
            } catch (err) {
                setLinkError(err instanceof Error ? err.message : 'Unable to open the app store link.');
            }
        },
        [OpenUrl],
    );

    const handleResetWorkspace = useCallback(async () => {
        if (!AllowWorkspaceReset || !OnResetWorkspace) {
            return;
        }
        setLinkError(null);
        setResettingWorkspace(true);
        try {
            await OnResetWorkspace();
        } catch (err) {
            setLinkError(err instanceof Error ? err.message : 'Unable to switch workspace.');
        } finally {
            setResettingWorkspace(false);
        }
    }, [AllowWorkspaceReset, OnResetWorkspace]);

    if (!Visible) {
        return null;
    }

    return (
        <LockAwareModal
            visible={Visible}
            animationType="fade"
            transparent={false}
            presentationStyle="fullScreen"
            onRequestClose={() => undefined}
        >
            <View style={styles.safe}>
                <View style={styles.card} accessibilityRole="alert" testID="hard-update-modal">
                    <View style={styles.logoWrap}>
                        {ActiveLogoUrl && !logoFailed ? (
                            <Image
                                source={{ uri: ActiveLogoUrl }}
                                style={styles.logoImg}
                                resizeMode="contain"
                                onError={() => setLogoFailed(true)}
                            />
                        ) : (
                            <Icons.ArrowUpCircle size={34} color={Colors.inverse} strokeWidth={2} />
                        )}
                    </View>

                    <Text style={styles.eyebrow}>{BrandDisplayName}</Text>
                    <Text style={styles.title}>Update Required</Text>
                    <Text style={styles.message}>{message}</Text>

                    <View style={styles.versionRow}>
                        <View style={styles.versionBadge}>
                            <Text style={styles.versionLabel}>Installed</Text>
                            <Text style={styles.versionValue}>v{installedVersion}</Text>
                        </View>
                        {minVersion ? (
                            <View style={styles.versionBadge}>
                                <Text style={styles.versionLabel}>Minimum Required</Text>
                                <Text style={styles.versionValue}>v{minVersion}</Text>
                            </View>
                        ) : null}
                    </View>

                    {hasStoreLink ? (
                        <Pressable
                            style={styles.primaryBtn}
                            accessibilityRole="button"
                            accessibilityLabel={storeLabel}
                            testID="hard-update-action-btn"
                            onPress={() => void openExternal(storeUrl)}
                        >
                            <Text style={styles.primaryBtnText}>{storeLabel}</Text>
                        </Pressable>
                    ) : (
                        <Text style={styles.manualStoreNote} testID="hard-update-manual-note">
                            {MANUAL_STORE_UPDATE_COPY}
                        </Text>
                    )}

                    {releaseNotesUrl ? (
                        <Pressable
                            style={styles.secondaryBtn}
                            accessibilityRole="link"
                            accessibilityLabel="View release notes"
                            testID="hard-update-notes-btn"
                            onPress={() => void openExternal(releaseNotesUrl)}
                        >
                            <Text style={styles.secondaryBtnText}>What's new</Text>
                        </Pressable>
                    ) : null}

                    {AllowWorkspaceReset && OnResetWorkspace ? (
                        <Pressable
                            style={[styles.resetWorkspaceBtn, resettingWorkspace && styles.disabledBtn]}
                            accessibilityRole="button"
                            accessibilityLabel="Use a different workspace"
                            testID="hard-update-switch-workspace-btn"
                            disabled={resettingWorkspace}
                            onPress={() => void handleResetWorkspace()}
                        >
                            {resettingWorkspace ? (
                                <ActivityIndicator color={Colors.ink} size="small" />
                            ) : (
                                <Text style={styles.resetWorkspaceBtnText}>Use a different workspace</Text>
                            )}
                        </Pressable>
                    ) : null}

                    {linkError ? <Text style={styles.errorText}>{linkError}</Text> : null}
                </View>
            </View>
        </LockAwareModal>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: {
        flex: 1,
        backgroundColor: Colors.bg,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: Spacing.xl,
        paddingVertical: 48,
    },
    card: {
        width: '100%',
        maxWidth: 400,
        backgroundColor: Colors.surface,
        borderRadius: Radius.xl,
        borderWidth: 1,
        borderColor: Colors.line2,
        padding: Spacing.xxl,
        alignItems: 'center',
        gap: Spacing.md,
        ...Shadow.cardLarge,
    },
    logoWrap: {
        width: 72,
        height: 72,
        borderRadius: Radius.xl,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: Spacing.xs,
    },
    logoImg: {
        width: 48,
        height: 48,
    },
    eyebrow: {
        fontSize: Type.caption,
        fontWeight: Type.semibold,
        color: Colors.ink3,
        textTransform: 'uppercase',
        letterSpacing: 0.8,
    },
    title: {
        fontSize: Type.heading,
        fontWeight: Type.bold,
        color: Colors.ink,
        textAlign: 'center',
    },
    message: {
        fontSize: Type.body,
        color: Colors.ink2,
        textAlign: 'center',
        lineHeight: 22,
    },
    versionRow: {
        flexDirection: 'row',
        gap: Spacing.sm,
        width: '100%',
        marginVertical: Spacing.xs,
    },
    versionBadge: {
        flex: 1,
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        borderWidth: 1,
        borderColor: Colors.line,
        paddingVertical: Spacing.sm,
        paddingHorizontal: Spacing.md,
        alignItems: 'center',
        gap: 2,
    },
    versionLabel: {
        fontSize: Type.caption,
        color: Colors.ink3,
    },
    versionValue: {
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
    primaryBtn: {
        width: '100%',
        minHeight: 48,
        borderRadius: Radius.lg,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: Spacing.lg,
        marginTop: Spacing.xs,
    },
    primaryBtnText: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.inverse,
    },
    secondaryBtn: {
        minHeight: 44,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: Spacing.md,
    },
    secondaryBtnText: {
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.brand,
    },
    resetWorkspaceBtn: {
        width: '100%',
        minHeight: 44,
        borderRadius: Radius.lg,
        backgroundColor: Colors.surface2,
        borderWidth: 1,
        borderColor: Colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: Spacing.md,
    },
    resetWorkspaceBtnText: {
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
    disabledBtn: {
        opacity: 0.5,
    },
    errorText: {
        fontSize: Type.caption,
        color: Colors.danger,
        textAlign: 'center',
    },
    manualStoreNote: {
        fontSize: Type.small,
        color: Colors.ink2,
        textAlign: 'center',
        lineHeight: 20,
        marginTop: Spacing.xs,
    },
});
