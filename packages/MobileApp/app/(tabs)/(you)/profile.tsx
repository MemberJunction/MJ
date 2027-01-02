import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { useMMKVBoolean, useMMKVString } from 'react-native-mmkv';
import { Metadata } from '@memberjunction/core';
import { Icons } from '@/components/Icon';
import { useMJ } from '@/providers/mj-provider';
import { AgentPicker } from '@/components/AgentPicker';
import { Env } from '@/config/env';
import { FormatAppVersionFooter } from '@/config/app-version';
import {
    ResolveActiveWorkspaceUrl,
    ResolveProfileDisplayName,
    ResolveProfileInitials,
} from '@/config/profile-identity';
import {
    PrefsStorage,
    PrefKeys,
    APPEARANCE_LABEL,
    GetShowChatThreadSwitcher,
    SetDefaultAgent,
    SetShowChatThreadSwitcher,
    SetVoiceResponses,
} from '@/data/preferences';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { IsBiometricAvailable } from '@/auth/biometric';
import { RegisterForPushNotifications, UnregisterDeviceToken } from '@/data/services/notifications';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

function formatConnectionStatus(status: ReturnType<typeof useMJ>['status']): string {
    switch (status) {
        case 'ready':
            return 'Connected';
        case 'loading':
            return 'Connecting…';
        case 'error':
            return 'Connection error';
        case 'no-token':
        default:
            return 'Signed out';
    }
}

/**
 * Profile & settings screen.
 *
 * Route: `/profile` (Expo Router, `app/(tabs)/(you)/profile.tsx`).
 * Displays the signed-in user's identity, reactive ThemeEngine appearance toggle,
 * UserInfoEngine-synced preferences (default agent, appearance, voice responses),
 * device push & Face ID toggles, live connected workspace details, and sign-out.
 * Voice responses controls live spoken agent audio output in LiveKit calls.
 */
export default function ProfileScreen() {
    const { Colors, Appearance, SetAppearance, CycleAppearance, BrandDisplayName } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const { signOut, authMethod, status, activeServerUrl } = useMJ();
    const [agentPickerOpen, setAgentPickerOpen] = useState(false);

    // Reactive preferences — synced with UserInfoEngine (`MJ: User Settings`) via preferences.ts.
    const [defaultAgentName] = useMMKVString(PrefKeys.defaultAgentName, PrefsStorage);
    const [voiceOnRaw] = useMMKVBoolean(PrefKeys.voiceResponses, PrefsStorage);
    const voiceOn = voiceOnRaw ?? true;
    const [showThreadSwitcherRaw] = useMMKVBoolean(PrefKeys.showChatThreadSwitcher, PrefsStorage);
    const showThreadSwitcher = showThreadSwitcherRaw ?? GetShowChatThreadSwitcher();
    const [pushOn, setPushOn] = useMMKVBoolean(PrefKeys.pushNotifications, PrefsStorage);
    const [faceIdOn, setFaceIdOn] = useMMKVBoolean(PrefKeys.faceIdLock, PrefsStorage);
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 18);
    const scrollHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);

    // Face ID app lock — usable only when biometrics hardware is present and enrolled.
    const [biometricAvailable, setBiometricAvailable] = useState(false);
    useEffect(() => {
        let active = true;
        void IsBiometricAvailable().then((ok) => {
            if (active) setBiometricAvailable(ok);
        });
        return () => {
            active = false;
        };
    }, []);

    const handleFaceIdToggle = () => {
        if (!biometricAvailable) return;
        setFaceIdOn(!faceIdOn);
    };

    // Push notifications — registers/deactivates device row in `MJ: User Push Devices`.
    const handlePushToggle = async () => {
        if (pushOn) {
            setPushOn(false);
            await UnregisterDeviceToken();
            return;
        }
        const result = await RegisterForPushNotifications();
        setPushOn(result.granted);
    };

    const user = useMemo(() => {
        if (status !== 'ready') return null;
        return new Metadata().CurrentUser ?? null;  // global-provider-ok: single-provider mobile client
    }, [status]);

    const displayName = ResolveProfileDisplayName(user, BrandDisplayName);
    const email = user?.Email || '—';
    const title = user?.Title || 'Member';
    const initials = ResolveProfileInitials(user, BrandDisplayName);
    const workspaceUrl = ResolveActiveWorkspaceUrl(activeServerUrl, Env.graphqlUrl);
    const connectionLabel = formatConnectionStatus(status);

    const handleWorkspacePress = () => {
        Alert.alert(
            'Connected workspace',
            `Endpoint: ${workspaceUrl}\nStatus: ${connectionLabel}${authMethod ? `\nAuth: ${authMethod}` : ''}`,
            [
                {
                    text: 'Copy API URL',
                    onPress: () => {
                        void Clipboard.setStringAsync(workspaceUrl);
                    },
                },
                { text: 'OK', style: 'cancel' },
            ],
        );
    };

    const handleSignOut = async () => {
        await signOut();
        router.replace('/login');
    };

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View
                testID="profile-header"
                style={[
                    styles.header,
                    viewport.IsLandscape && styles.headerLandscape,
                    headerHorizPad,
                ]}
            >
                <Text style={[styles.title, viewport.IsLandscape && styles.titleLandscape]} numberOfLines={1}>
                    Profile &amp; settings
                </Text>
                <Text style={styles.headerSub} numberOfLines={1}>
                    {connectionLabel} · {BrandDisplayName}
                </Text>
            </View>

            <ScrollView
                style={styles.body}
                contentContainerStyle={[styles.scrollContent, scrollHorizPad]}
                showsVerticalScrollIndicator={false}
            >
                <View style={viewport.IsLandscape ? styles.landscapeColumn : undefined}>
                <View style={styles.profileCard}>
                    <View style={styles.avBig}><Text style={styles.avBigText}>{initials}</Text></View>
                    <Text style={styles.name}>{displayName}</Text>
                    <Text style={styles.email}>{email}</Text>
                    <View style={styles.orgPill}>
                        <View style={styles.orgDot} />
                        <Text style={styles.orgText}>{title}</Text>
                    </View>
                </View>

                <Text style={styles.sectionLabel}>PREFERENCES</Text>
                <View style={styles.group}>
                    <SettingRow
                        first
                        icon={<Icons.Sparkle size={16} color={Colors.brand} strokeWidth={2} />}
                        label="Default agent"
                        sub="Who answers when you don't @mention"
                        value={defaultAgentName || 'Auto'}
                        onPress={() => setAgentPickerOpen(true)}
                    />
                    <View style={styles.appearanceBlock}>
                        <Pressable
                            testID="setting-appearance"
                            style={styles.appearanceHeader}
                            onPress={() => CycleAppearance()}
                        >
                            <View style={styles.rowIcon}>
                                <Icons.Sliders size={16} color={Colors.brand} strokeWidth={2} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={styles.rowLabel}>Appearance</Text>
                                <Text style={styles.rowSub}>Theme palette for light &amp; dark mode</Text>
                            </View>
                            <Text style={styles.rowValue}>{APPEARANCE_LABEL[Appearance]}</Text>
                        </Pressable>
                        <View style={styles.segmentTrack}>
                            {(['system', 'light', 'dark'] as const).map((mode) => {
                                const selected = Appearance === mode;
                                return (
                                    <Pressable
                                        key={mode}
                                        accessibilityRole="button"
                                        accessibilityState={{ selected }}
                                        style={[styles.segmentPill, selected && styles.segmentPillActive]}
                                        onPress={() => SetAppearance(mode)}
                                    >
                                        <Text style={[styles.segmentText, selected && styles.segmentTextActive]}>
                                            {APPEARANCE_LABEL[mode]}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>
                    <ToggleRow
                        testID="setting-chat-thread-switcher"
                        icon={<Icons.MessageSquare size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Show quick thread switcher in Chat"
                        sub="Recent thread pills below Chat header in portrait"
                        value={showThreadSwitcher}
                        onToggle={() => SetShowChatThreadSwitcher(!showThreadSwitcher)}
                    />
                    <ToggleRow
                        icon={<Icons.Mic size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Voice responses"
                        sub="Speak agent replies aloud"
                        value={voiceOn}
                        onToggle={() => SetVoiceResponses(!voiceOn)}
                    />
                    <ToggleRow
                        icon={<Icons.Plus size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Push notifications"
                        sub="Approvals · agent completion · alerts"
                        value={!!pushOn}
                        onToggle={() => void handlePushToggle()}
                    />
                </View>

                <Text style={styles.sectionLabel}>ACCOUNT</Text>
                <View style={styles.group}>
                    <ToggleRow
                        first
                        icon={<Icons.Shield size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Face ID app lock"
                        sub={biometricAvailable ? 'Lock when app goes to background' : 'Not available on this device'}
                        value={!!faceIdOn && biometricAvailable}
                        disabled={!biometricAvailable}
                        onToggle={handleFaceIdToggle}
                    />
                    <SettingRow
                        icon={<Icons.Server size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Connected workspace"
                        sub={workspaceUrl}
                        value={connectionLabel}
                        onPress={handleWorkspacePress}
                    />
                </View>

                <Pressable style={({ pressed }) => [styles.signOut, pressed && styles.rowPressed]} onPress={handleSignOut}>
                    <Text style={styles.signOutText}>Sign out</Text>
                </Pressable>

                <Text style={styles.versionFooter}>
                    {FormatAppVersionFooter(authMethod, { BrandDisplayName })}
                </Text>
                </View>
            </ScrollView>

            <AgentPicker
                Visible={agentPickerOpen}
                Title="Default agent"
                Subtitle="Answers when you don't @mention anyone."
                SelectedName={defaultAgentName}
                OnClose={() => setAgentPickerOpen(false)}
                OnSelect={({ ID, Name }) => {
                    SetDefaultAgent(ID, Name);
                    setAgentPickerOpen(false);
                }}
            />
        </SafeAreaView>
    );
}

function SettingRow({ icon, label, sub, value, arrow, onPress, testID, first }: {
    icon: React.ReactNode;
    label: string;
    sub?: string;
    value?: string;
    arrow?: boolean;
    onPress?: () => void;
    testID?: string;
    first?: boolean;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable
            testID={testID}
            style={({ pressed }) => [styles.row, !first && styles.rowDivider, pressed && styles.rowPressed]}
            onPress={onPress}
            disabled={!onPress}
        >
            <View style={styles.rowIcon}>{icon}</View>
            <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>{label}</Text>
                {sub ? <Text style={styles.rowSub} numberOfLines={1}>{sub}</Text> : null}
            </View>
            {value ? <Text style={styles.rowValue}>{value}</Text> : null}
            {(value || arrow) && onPress ? <Icons.ChevronRight size={14} color={Colors.ink3} strokeWidth={2} /> : null}
        </Pressable>
    );
}

function ToggleRow({ icon, label, sub, value, onToggle, disabled, first, testID }: {
    icon: React.ReactNode;
    label: string;
    sub?: string;
    value: boolean;
    onToggle: () => void;
    disabled?: boolean;
    first?: boolean;
    testID?: string;
}) {
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="switch"
            accessibilityLabel={label}
            accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
            style={({ pressed }) => [
                styles.row,
                !first && styles.rowDivider,
                disabled && styles.rowDisabled,
                pressed && !disabled && styles.rowPressed,
            ]}
            onPress={onToggle}
            disabled={disabled}
        >
            <View style={styles.rowIcon}>{icon}</View>
            <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>{label}</Text>
                {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
            </View>
            <View style={[styles.toggle, !value && styles.toggleOff]}>
                <View style={[styles.toggleKnob, !value && styles.toggleKnobOff]} />
            </View>
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.surface },
    body: { flex: 1, backgroundColor: Colors.bg },
    scrollContent: { paddingTop: 14, paddingBottom: 36 },
    landscapeColumn: { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center' },
    header: {
        paddingTop: 10,
        paddingBottom: 12,
        backgroundColor: Colors.surface,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: Colors.line2,
    },
    headerLandscape: {
        height: COMPACT_HEADER_HEIGHT_PX,
        paddingTop: 0,
        paddingBottom: 0,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
    },
    title: { fontSize: 22, fontWeight: Type.bold, letterSpacing: -0.4, color: Colors.ink },
    titleLandscape: { fontSize: 17 },
    headerSub: { fontSize: 12.5, color: Colors.ink3, marginTop: 2 },

    profileCard: {
        alignItems: 'center',
        paddingVertical: 22,
        paddingHorizontal: 20,
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        ...Shadow.card,
    },
    avBig: {
        width: 74,
        height: 74,
        borderRadius: 37,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
        ...Shadow.cardLarge,
    },
    avBigText: { color: Colors.inverse, fontSize: 28, fontWeight: '700' },
    name: { fontSize: 21, fontWeight: '700', letterSpacing: -0.4, marginTop: 12, color: Colors.ink },
    email: { fontSize: 13.5, color: Colors.ink2, marginTop: 3 },
    orgPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginTop: 12,
        paddingHorizontal: 12,
        paddingVertical: 5,
        backgroundColor: Colors.bg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: 999,
    },
    orgDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: Colors.positive },
    orgText: { fontSize: 12, color: Colors.ink2, fontWeight: Type.semibold },

    sectionLabel: { paddingHorizontal: 4, paddingTop: 20, paddingBottom: 8, fontSize: 11.5, fontWeight: '700', color: Colors.ink3, letterSpacing: 1.3 },
    group: {
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.lg,
        ...Shadow.card,
        overflow: 'hidden',
    },

    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, paddingHorizontal: 14 },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2 },
    rowPressed: { backgroundColor: Colors.surface2 },
    rowDisabled: { opacity: 0.5 },
    rowIcon: { width: 32, height: 32, borderRadius: 9, backgroundColor: Colors.surface2, alignItems: 'center', justifyContent: 'center' },
    rowLabel: { fontSize: 14.5, fontWeight: Type.medium, color: Colors.ink },
    rowSub: { fontSize: 12, color: Colors.ink3, marginTop: 1 },
    rowValue: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink2 },

    appearanceBlock: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: Colors.line2,
        paddingVertical: 13,
        paddingHorizontal: 14,
        gap: 10,
    },
    appearanceHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    segmentTrack: {
        flexDirection: 'row',
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        padding: 3,
        gap: 3,
    },
    segmentPill: {
        flex: 1,
        paddingVertical: 7,
        borderRadius: Radius.sm,
        alignItems: 'center',
        justifyContent: 'center',
    },
    segmentPillActive: {
        backgroundColor: Colors.brand,
        ...Shadow.card,
    },
    segmentText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
    segmentTextActive: { color: Colors.inverse },

    toggle: { width: 44, height: 26, borderRadius: 13, backgroundColor: Colors.brand, padding: 2 },
    toggleOff: { backgroundColor: Colors.line3 },
    toggleKnob: { width: 22, height: 22, borderRadius: 11, backgroundColor: Colors.inverse, alignSelf: 'flex-end', ...Shadow.card },
    toggleKnobOff: { alignSelf: 'flex-start' },

    signOut: {
        marginTop: 22,
        marginBottom: 12,
        padding: 14,
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.lg,
        alignItems: 'center',
        ...Shadow.card,
    },
    signOutText: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.danger },

    versionFooter: { textAlign: 'center', fontSize: 11.5, color: Colors.ink3, marginTop: 4 },
});
