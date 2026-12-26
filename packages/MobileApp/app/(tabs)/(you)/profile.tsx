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
    PrefsStorage,
    PrefKeys,
    APPEARANCE_LABEL,
    SetDefaultAgent,
    SetVoiceResponses,
} from '@/data/preferences';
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
    const { Colors, Appearance, CycleAppearance } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { signOut, authMethod, status } = useMJ();
    const [agentPickerOpen, setAgentPickerOpen] = useState(false);

    // Reactive preferences — synced with UserInfoEngine (`MJ: User Settings`) via preferences.ts.
    const [defaultAgentName] = useMMKVString(PrefKeys.defaultAgentName, PrefsStorage);
    const [voiceOnRaw] = useMMKVBoolean(PrefKeys.voiceResponses, PrefsStorage);
    const voiceOn = voiceOnRaw ?? true;
    const [pushOn, setPushOn] = useMMKVBoolean(PrefKeys.pushNotifications, PrefsStorage);
    const [faceIdOn, setFaceIdOn] = useMMKVBoolean(PrefKeys.faceIdLock, PrefsStorage);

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

    const displayName = user?.Name || [user?.FirstName, user?.LastName].filter(Boolean).join(' ') || 'MJ User';
    const email = user?.Email || '—';
    const title = user?.Title || 'Member';
    const initials = (() => {
        const f = user?.FirstName?.charAt(0) ?? '';
        const l = user?.LastName?.charAt(0) ?? '';
        const fromName = (user?.Name ?? '').trim().charAt(0);
        return (f + l).toUpperCase() || fromName.toUpperCase() || 'MJ';
    })();
    const workspaceUrl = Env.graphqlUrl;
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
            <View style={styles.header}>
                <Pressable hitSlop={8} style={styles.iconBtn} onPress={() => router.back()}>
                    <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                </Pressable>
                <Text style={styles.title}>Profile & settings</Text>
                <View style={styles.iconBtn} />
            </View>

            <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
                <View style={styles.profileBlock}>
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
                        icon={<Icons.Sparkle size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Default agent"
                        sub="Who answers when you don't @mention"
                        value={defaultAgentName || 'Auto'}
                        onPress={() => setAgentPickerOpen(true)}
                    />
                    <SettingRow
                        testID="setting-appearance"
                        icon={<Icons.Sliders size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Appearance"
                        sub="Follows system or pins light / dark palette"
                        value={APPEARANCE_LABEL[Appearance]}
                        onPress={() => CycleAppearance()}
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
                        icon={<Icons.Pin size={16} color={Colors.ink2} />}
                        label="Face ID app lock"
                        sub={biometricAvailable ? 'Lock when app goes to background' : 'Not available on this device'}
                        value={!!faceIdOn && biometricAvailable}
                        disabled={!biometricAvailable}
                        onToggle={handleFaceIdToggle}
                    />
                    <SettingRow
                        icon={<Icons.Database size={16} color={Colors.ink2} strokeWidth={2} />}
                        label="Connected workspace"
                        sub={workspaceUrl}
                        value={connectionLabel}
                        onPress={handleWorkspacePress}
                    />
                </View>

                <Pressable style={styles.signOut} onPress={handleSignOut}>
                    <Text style={styles.signOutText}>Sign out</Text>
                </Pressable>

                <Text style={styles.versionFooter}>
                    {FormatAppVersionFooter(authMethod)}
                </Text>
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

function SettingRow({ icon, label, sub, value, arrow, onPress, testID }: {
    icon: React.ReactNode;
    label: string;
    sub?: string;
    value?: string;
    arrow?: boolean;
    onPress?: () => void;
    testID?: string;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable testID={testID} style={styles.row} onPress={onPress} disabled={!onPress}>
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

function ToggleRow({ icon, label, sub, value, onToggle, disabled }: {
    icon: React.ReactNode;
    label: string;
    sub?: string;
    value: boolean;
    onToggle: () => void;
    disabled?: boolean;
}) {
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable style={[styles.row, disabled && styles.rowDisabled]} onPress={onToggle} disabled={disabled}>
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
    safe: { flex: 1, backgroundColor: Colors.bg },
    header: { height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14 },
    iconBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
    title: { flex: 1, textAlign: 'center', fontSize: 15, fontWeight: Type.semibold, color: Colors.ink },

    profileBlock: { alignItems: 'center', paddingHorizontal: 24, paddingBottom: 18 },
    avBig: { width: 78, height: 78, borderRadius: 39, backgroundColor: Colors.warn, alignItems: 'center', justifyContent: 'center', ...Shadow.cardLarge },
    avBigText: { color: Colors.inverse, fontSize: 30, fontWeight: '700' },
    name: { fontSize: 22, fontWeight: '700', letterSpacing: -0.4, marginTop: 14, color: Colors.ink },
    email: { fontSize: 13.5, color: Colors.ink3, marginTop: 4 },
    orgPill: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12, paddingHorizontal: 11, paddingVertical: 6, backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, borderRadius: 999 },
    orgDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: Colors.brand },
    orgText: { fontSize: 12.5, color: Colors.ink2, fontWeight: Type.medium },

    sectionLabel: { paddingHorizontal: 22, paddingTop: 16, paddingBottom: 8, fontSize: 11, fontWeight: '700', color: Colors.ink3, letterSpacing: 1.4 },
    group: { backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, borderRadius: Radius.lg, marginHorizontal: 14, marginBottom: 12, ...Shadow.card, overflow: 'hidden' },

    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2 },
    rowDisabled: { opacity: 0.5 },
    rowIcon: { width: 30, height: 30, borderRadius: 8, backgroundColor: Colors.surface2, alignItems: 'center', justifyContent: 'center' },
    rowLabel: { fontSize: 14.5, fontWeight: Type.medium, color: Colors.ink },
    rowSub: { fontSize: 12, color: Colors.ink3, marginTop: 1 },
    rowValue: { fontSize: 13, color: Colors.ink3 },

    toggle: { width: 42, height: 26, borderRadius: 13, backgroundColor: Colors.brand, padding: 2 },
    toggleOff: { backgroundColor: Colors.line3 },
    toggleKnob: { width: 22, height: 22, borderRadius: 11, backgroundColor: Colors.surface, alignSelf: 'flex-end', ...Shadow.card },
    toggleKnobOff: { alignSelf: 'flex-start' },

    signOut: { margin: 14, padding: 14, backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, borderRadius: Radius.lg, alignItems: 'center' },
    signOutText: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.danger },

    versionFooter: { textAlign: 'center', fontSize: 11, color: Colors.ink3, marginTop: 8 },
});
