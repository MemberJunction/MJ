/**
 * @fileoverview Accessible session control bar for the Mobile Notetaker screen (typed notes).
 * Shows session status indicator, elapsed timer, optional queued shard badge (only surfaced
 * when a native encrypted shard store is linked), and start / pause / resume / bookmark / end controls.
 *
 * Audio microphone capture and live transcription are NOT wired in this Expo build; this UI is
 * intentionally labeled for typed note-taking with an explicit on-screen notice.
 */

import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { ControlHeights, Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import type { MobileBackgroundControlsState } from './MobileNotetakerController';
import { GetNotetakerStatusLabel, IsNotetakerCaptureActive } from './notetaker-session-state';

/** Props for {@link NotetakerCaptureBar}. */
export interface NotetakerCaptureBarProps {
    ControlState: MobileBackgroundControlsState;
    ElapsedLabel: string;
    IsBusy: boolean;
    CanStart: boolean;
    OnStart: () => void;
    OnPause: () => void;
    OnResume: () => void;
    OnBookmark: () => void;
    OnStop: () => void;
    OnSyncQueue?: () => void;
}

/** Capture control bar: status pill, live clock, offline queue badge, and transport buttons. */
export function NotetakerCaptureBar({
    ControlState,
    ElapsedLabel,
    IsBusy,
    CanStart,
    OnStart,
    OnPause,
    OnResume,
    OnBookmark,
    OnStop,
    OnSyncQueue,
}: NotetakerCaptureBarProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { Status, QueuedOfflineShards, BookmarkCount } = ControlState;
    const isActive = IsNotetakerCaptureActive(Status);
    const isRecording = Status === 'recording';
    const isPaused = Status === 'paused';
    const statusLabel = GetNotetakerStatusLabel(Status);
    const dotColor = isRecording ? Colors.brand : isPaused ? Colors.warn : Colors.positive;
    const pillBg = isRecording ? Colors.brandSoft : isPaused ? Colors.warnSoft : Colors.positiveSoft;

    return (
        <View style={styles.card}>
            <View style={styles.topRow}>
                <View
                    style={[styles.statusPill, { backgroundColor: pillBg }]}
                    accessibilityRole="text"
                    accessibilityLabel={`Session status: ${statusLabel}`}
                >
                    <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
                    <Text style={[styles.statusText, { color: dotColor }]}>{statusLabel.toUpperCase()}</Text>
                </View>

                <Text
                    style={styles.timer}
                    accessibilityRole="text"
                    accessibilityLabel={`Elapsed time ${ElapsedLabel}`}
                >
                    {ElapsedLabel}
                </Text>
            </View>

            <View style={styles.metaRow}>
                <Text style={styles.metaText}>
                    {BookmarkCount} bookmark{BookmarkCount === 1 ? '' : 's'}
                </Text>
                {QueuedOfflineShards > 0 ? (
                    <Pressable
                        style={styles.queueBadge}
                        onPress={OnSyncQueue}
                        disabled={IsBusy || !OnSyncQueue}
                        accessibilityRole="button"
                        accessibilityLabel={`Sync ${QueuedOfflineShards} queued offline shard${QueuedOfflineShards === 1 ? '' : 's'}`}
                    >
                        <Icons.Refresh size={13} color={Colors.warn} strokeWidth={2.2} />
                        <Text style={styles.queueBadgeText}>
                            {QueuedOfflineShards} queued
                        </Text>
                    </Pressable>
                ) : null}
            </View>

            <View style={styles.controlsRow}>
                {!isActive ? (
                    <Pressable
                        testID="notetaker-start-button"
                        style={[styles.primaryBtn, (!CanStart || IsBusy) && styles.btnDisabled]}
                        onPress={OnStart}
                        disabled={!CanStart || IsBusy}
                        accessibilityRole="button"
                        accessibilityLabel="Start note session"
                        accessibilityState={{ disabled: !CanStart || IsBusy, busy: IsBusy }}
                    >
                        {IsBusy ? (
                            <ActivityIndicator size="small" color={Colors.inverse} />
                        ) : (
                            <>
                                <Icons.FileText size={18} color={Colors.inverse} strokeWidth={2.2} />
                                <Text style={styles.primaryBtnText}>Start note session</Text>
                            </>
                        )}
                    </Pressable>
                ) : (
                    <>
                        {isRecording ? (
                            <Pressable
                                testID="notetaker-pause-button"
                                style={[styles.secondaryBtn, IsBusy && styles.btnDisabled]}
                                onPress={OnPause}
                                disabled={IsBusy}
                                accessibilityRole="button"
                                accessibilityLabel="Pause note session"
                                accessibilityState={{ disabled: IsBusy, busy: IsBusy }}
                            >
                                <Icons.Pause size={18} color={Colors.ink} strokeWidth={2.2} />
                                <Text style={styles.secondaryBtnText}>Pause</Text>
                            </Pressable>
                        ) : (
                            <Pressable
                                testID="notetaker-resume-button"
                                style={[styles.secondaryBtn, IsBusy && styles.btnDisabled]}
                                onPress={OnResume}
                                disabled={IsBusy}
                                accessibilityRole="button"
                                accessibilityLabel="Resume note session"
                                accessibilityState={{ disabled: IsBusy, busy: IsBusy }}
                            >
                                <Icons.Play size={18} color={Colors.brand} strokeWidth={2.2} />
                                <Text style={[styles.secondaryBtnText, { color: Colors.brand }]}>Resume</Text>
                            </Pressable>
                        )}

                        <Pressable
                            testID="notetaker-bookmark-button"
                            style={[styles.iconActionBtn, IsBusy && styles.btnDisabled]}
                            onPress={OnBookmark}
                            disabled={IsBusy}
                            accessibilityRole="button"
                            accessibilityLabel="Add bookmark"
                            accessibilityState={{ disabled: IsBusy }}
                        >
                            <Icons.Bookmark size={18} color={Colors.brand} strokeWidth={2.1} />
                        </Pressable>

                        <Pressable
                            testID="notetaker-stop-button"
                            style={[styles.stopBtn, IsBusy && styles.btnDisabled]}
                            onPress={OnStop}
                            disabled={IsBusy}
                            accessibilityRole="button"
                            accessibilityLabel="End note session"
                            accessibilityState={{ disabled: IsBusy, busy: IsBusy }}
                        >
                            {IsBusy ? (
                                <ActivityIndicator size="small" color={Colors.inverse} />
                            ) : (
                                <>
                                    <Icons.Square size={15} color={Colors.inverse} strokeWidth={2.4} />
                                    <Text style={styles.stopBtnText}>End</Text>
                                </>
                            )}
                        </Pressable>
                    </>
                )}
            </View>

            <Text
                testID="notetaker-audio-notice"
                style={styles.audioNotice}
                accessibilityRole="text"
            >
                Typed notes only — audio is not recorded or transcribed in this build.
            </Text>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    card: {
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.lg,
        padding: Spacing.lg,
        gap: Spacing.md,
        ...Shadow.card,
    },
    topRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.xs,
        paddingHorizontal: Spacing.md,
        paddingVertical: Spacing.xs,
        borderRadius: Radius.pill,
    },
    statusDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statusText: {
        fontSize: Type.caption,
        fontWeight: Type.bold,
        letterSpacing: 0.8,
    },
    timer: {
        fontSize: Type.title,
        fontWeight: Type.bold,
        color: Colors.ink,
        fontVariant: ['tabular-nums'],
    },
    metaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    metaText: {
        fontSize: Type.small,
        color: Colors.ink3,
        fontWeight: Type.medium,
    },
    queueBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.xs,
        paddingHorizontal: Spacing.sm,
        paddingVertical: Spacing.xs,
        borderRadius: Radius.pill,
        backgroundColor: Colors.warnSoft,
    },
    queueBadgeText: {
        fontSize: Type.caption,
        fontWeight: Type.semibold,
        color: Colors.warn,
    },
    controlsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
    },
    primaryBtn: {
        flex: 1,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.brand,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.sm,
    },
    primaryBtnText: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.inverse,
    },
    secondaryBtn: {
        flex: 1,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.surface2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.sm,
    },
    secondaryBtnText: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
    iconActionBtn: {
        width: ControlHeights.Coarse.md,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.brandSoft,
        alignItems: 'center',
        justifyContent: 'center',
    },
    stopBtn: {
        flex: 1,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.danger,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.sm,
    },
    stopBtnText: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.inverse,
    },
    btnDisabled: {
        opacity: 0.55,
    },
    audioNotice: {
        fontSize: Type.caption,
        color: Colors.ink3,
        lineHeight: 16,
    },
});
