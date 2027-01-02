/**
 * @fileoverview Lightweight, 100% live-data Mobile Scheduling tab.
 *
 * Surfaces:
 * 1. User-owned published booking links from `'MJ: Scheduling Event Types'` with 1-tap
 *    Copy Link (`expo-clipboard`) and native Share (`Share.share`), Primary button leftmost.
 * 2. Live unified availability from `Inbox.GetUnifiedAvailability`
 *    (`InboxGetUnifiedAvailabilityOperation`): connected calendar account health pills,
 *    duration selector (15/30/45/60m), date switcher, and 1-tap copyable open meeting slots.
 * 3. Honest real empty states whenever the user has no connected calendars or booking links
 *    (ZERO demo or mock fixtures in production).
 *
 * Zero hardcoded hex colors — every color resolves via {@link UseTheme}.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Share, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
    AddCalendarDays,
    FormatCalendarDateKey,
    ParseCalendarDateKey,
} from '@memberjunction/calendar-core';
import { Icons } from '@/components/Icon';
import type {
    MobileAvailabilityAccount,
    MobileAvailabilitySlot,
    MobileSchedulingDurationMinutes,
    MobileSchedulingEventTypeItem,
} from '@/data/services/mobile-scheduling';
import {
    MobileSchedulingStore,
    UseMobileSchedulingStore,
} from '@/scheduling/scheduling-store';
import { CreateMobileSchedulingStyles } from '@/scheduling/mobile-scheduling-screen.styles';
import {
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import type { MobileColorPalette } from '@/theme/tokens';

const DURATION_OPTIONS: readonly MobileSchedulingDurationMinutes[] = [15, 30, 45, 60];
const COPY_FEEDBACK_RESET_MS = 2000; // clears "Copied" badge after 2 seconds

export interface MobileSchedulingScreenProps {
    /** Optional fixed clock for deterministic rendering / tests. */
    readonly FixedNow?: Date;
    /** Optional copy-link handler override (defaults to `expo-clipboard`). */
    readonly OnCopyLink?: (url: string, label: string) => Promise<void> | void;
    /** Optional share-link handler override (defaults to React Native `Share.share`). */
    readonly OnShareLink?: (item: MobileSchedulingEventTypeItem) => Promise<void> | void;
}

function formatHostModeLabel(mode: MobileSchedulingEventTypeItem['HostMode']): string {
    switch (mode) {
        case 'Collective':
            return 'Collective';
        case 'RoundRobin':
            return 'Round-Robin';
        case 'OneOnOne':
        default:
            return 'One-on-One';
    }
}

function resolveHealthDotColor(status: string, Colors: MobileColorPalette): string {
    const normalized = status.trim().toLowerCase();
    if (normalized === 'healthy') return Colors.positive;
    if (normalized === 'stale') return Colors.warn;
    return Colors.danger;
}

export function MobileSchedulingScreen({
    FixedNow,
    OnCopyLink,
    OnShareLink,
}: MobileSchedulingScreenProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(CreateMobileSchedulingStyles);
    const viewport = UseMobileViewport();
    const horizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const store = UseMobileSchedulingStore();

    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    useEffect(() => {
        if (!store.Loaded && !store.Loading) {
            void MobileSchedulingStore.Instance.Refresh();
        }
    }, [store.Loaded, store.Loading]);

    useEffect(() => {
        if (!copiedKey) return undefined;
        const timer = setTimeout(() => setCopiedKey(null), COPY_FEEDBACK_RESET_MS);
        return () => clearTimeout(timer);
    }, [copiedKey]);

    const handleCopyText = useCallback(
        async (key: string, text: string, label: string) => {
            try {
                if (OnCopyLink) {
                    await OnCopyLink(text, label);
                } else {
                    await Clipboard.setStringAsync(text);
                }
                setCopiedKey(key);
            } catch {
                // Clipboard write unavailable or rejected on device; avoid marking as copied.
            }
        },
        [OnCopyLink],
    );

    const handleShareLink = useCallback(
        async (item: MobileSchedulingEventTypeItem) => {
            if (!item.BookingUrl) return;
            if (OnShareLink) {
                try {
                    await OnShareLink(item);
                } catch {
                    // Caller-provided share handler failed or cancelled.
                }
                return;
            }
            try {
                await Share.share({
                    title: item.Name,
                    message: `Book "${item.Name}" (${item.DefaultDurationMinutes} min): ${item.BookingUrl}`,
                    url: item.BookingUrl,
                });
            } catch {
                // User cancelled share sheet or platform share unavailable.
            }
        },
        [OnShareLink],
    );

    const handleRefresh = useCallback(() => {
        void MobileSchedulingStore.Instance.Refresh();
    }, []);

    const formattedDateTitle = useMemo(() => {
        const d = ParseCalendarDateKey(store.DateIso);
        return d.toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
        });
    }, [store.DateIso]);

    return (
        <View style={styles.container} testID="mobile-scheduling-screen">
            <ScrollView
                style={styles.scroll}
                contentContainerStyle={[
                    styles.scrollContent,
                    horizPad,
                    { paddingBottom: Math.max(viewport.Insets.bottom + 24, 48) },
                ]}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    <RefreshControl
                        refreshing={store.Loading}
                        onRefresh={handleRefresh}
                        tintColor={Colors.brand}
                    />
                }
            >
                <View style={viewport.IsLandscape ? { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center', gap: 12 } : undefined}>
                <View style={styles.controlsCard} testID="scheduling-controls-card">
                    <View style={styles.dateRow}>
                        <View style={styles.dateLabelCol}>
                            <Text style={styles.dateTitle}>{formattedDateTitle}</Text>
                            <Text style={styles.dateSub}>
                                {store.TimeZone} · Live availability
                            </Text>
                        </View>
                        <View style={styles.dateNavRow}>
                            <Pressable
                                testID="scheduling-prev-day-btn"
                                accessibilityRole="button"
                                accessibilityLabel="Previous day"
                                onPress={() =>
                                    MobileSchedulingStore.Instance.SetDateIso(
                                        AddCalendarDays(store.DateIso, -1),
                                    )
                                }
                                style={styles.arrowBtn}
                            >
                                <Icons.ChevronLeft size={15} color={Colors.ink2} />
                            </Pressable>
                            <Pressable
                                testID="scheduling-today-btn"
                                accessibilityRole="button"
                                onPress={() =>
                                    MobileSchedulingStore.Instance.SetDateIso(
                                        FormatCalendarDateKey(FixedNow ?? new Date()),
                                    )
                                }
                                style={styles.todayBtn}
                            >
                                <Text style={styles.todayBtnText}>Today</Text>
                            </Pressable>
                            <Pressable
                                testID="scheduling-next-day-btn"
                                accessibilityRole="button"
                                accessibilityLabel="Next day"
                                onPress={() =>
                                    MobileSchedulingStore.Instance.SetDateIso(
                                        AddCalendarDays(store.DateIso, 1),
                                    )
                                }
                                style={styles.arrowBtn}
                            >
                                <Icons.ChevronRight size={15} color={Colors.ink2} />
                            </Pressable>
                        </View>
                    </View>

                    <View style={styles.durationRow} testID="scheduling-duration-row">
                        <Text style={styles.durationLabel}>Duration</Text>
                        {DURATION_OPTIONS.map((mins) => {
                            const active = store.DurationMinutes === mins;
                            return (
                                <Pressable
                                    key={mins}
                                    testID={`scheduling-duration-${mins}`}
                                    accessibilityRole="tab"
                                    accessibilityState={{ selected: active }}
                                    onPress={() =>
                                        MobileSchedulingStore.Instance.SetDurationMinutes(mins)
                                    }
                                    style={[
                                        styles.durationChip,
                                        active && styles.durationChipActive,
                                    ]}
                                >
                                    <Text
                                        style={[
                                            styles.durationChipText,
                                            active && styles.durationChipTextActive,
                                        ]}
                                    >
                                        {mins}m
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>

                {store.Error ? (
                    <View style={styles.errorCard} testID="scheduling-error-state">
                        <Icons.AlertTriangle size={16} color={Colors.danger} />
                        <Text style={styles.errorText}>{store.Error}</Text>
                        <Pressable
                            testID="scheduling-retry-btn"
                            accessibilityRole="button"
                            onPress={handleRefresh}
                            style={styles.retryBtn}
                        >
                            <Text style={styles.retryBtnText}>Retry</Text>
                        </Pressable>
                    </View>
                ) : null}

                {!store.Loaded && store.Loading ? (
                    <View style={styles.emptyCard} testID="scheduling-loading-state">
                        <Icons.Clock size={24} color={Colors.ink3} />
                        <Text style={styles.emptyTitle}>Loading live availability…</Text>
                    </View>
                ) : (
                    <>
                        {/* Section 1: Real Published Booking Links (`MJ: Scheduling Event Types`) */}
                        <View style={styles.section} testID="scheduling-booking-links-section">
                            <View style={styles.sectionHeader}>
                                <Text style={styles.sectionTitle}>Booking Links</Text>
                                <Text style={styles.sectionBadge}>
                                    {store.EventTypes.length}{' '}
                                    {store.EventTypes.length === 1 ? 'link' : 'links'}
                                </Text>
                            </View>

                            {store.EventTypes.length === 0 ? (
                                <View
                                    style={styles.emptyCard}
                                    testID="scheduling-links-empty-state"
                                >
                                    <Icons.ExternalLink size={22} color={Colors.ink3} />
                                    <Text style={styles.emptyTitle}>No booking links yet</Text>
                                    <Text style={styles.emptySub}>
                                        Publish a scheduling event type in MJ Explorer to copy or
                                        share your live /book link from mobile.
                                    </Text>
                                </View>
                            ) : (
                                store.EventTypes.map((item) => {
                                    const isCopied = copiedKey === `link:${item.ID}`;
                                    return (
                                        <View
                                            key={item.ID}
                                            style={styles.linkCard}
                                            testID={`scheduling-event-type-${item.EventSlug}`}
                                        >
                                            <View style={styles.linkHeader}>
                                                <Text style={styles.linkName} numberOfLines={1}>
                                                    {item.Name}
                                                </Text>
                                                <View style={styles.durationPill}>
                                                    <Text style={styles.durationPillText}>
                                                        {item.DefaultDurationMinutes} min
                                                    </Text>
                                                </View>
                                            </View>
                                            {item.Description ? (
                                                <Text style={styles.linkDesc} numberOfLines={2}>
                                                    {item.Description}
                                                </Text>
                                            ) : null}
                                            <View style={styles.linkMetaRow}>
                                                <Text style={styles.linkMetaText}>
                                                    {formatHostModeLabel(item.HostMode)} ·{' '}
                                                    {item.LocationMode}
                                                </Text>
                                                <Text style={styles.linkPathText} numberOfLines={1}>
                                                    {item.BookingPath}
                                                </Text>
                                            </View>
                                            {/* Primary action button (Copy Link) is ALWAYS leftmost; hidden unless explicit public base URL is configured */}
                                            {item.BookingUrl ? (
                                                <View style={styles.linkActions}>
                                                    <Pressable
                                                        testID={`scheduling-copy-link-${item.EventSlug}`}
                                                        accessibilityRole="button"
                                                        onPress={() =>
                                                            void handleCopyText(
                                                                `link:${item.ID}`,
                                                                item.BookingUrl!,
                                                                item.Name,
                                                            )
                                                        }
                                                        style={styles.primaryBtn}
                                                    >
                                                        {isCopied ? (
                                                            <Icons.Check
                                                                size={13}
                                                                color={Colors.inverse}
                                                            />
                                                        ) : (
                                                            <Icons.Copy
                                                                size={13}
                                                                color={Colors.inverse}
                                                            />
                                                        )}
                                                        <Text style={styles.primaryBtnText}>
                                                            {isCopied ? 'Copied' : 'Copy Link'}
                                                        </Text>
                                                    </Pressable>
                                                    <Pressable
                                                        testID={`scheduling-share-link-${item.EventSlug}`}
                                                        accessibilityRole="button"
                                                        onPress={() => void handleShareLink(item)}
                                                        style={styles.secondaryBtn}
                                                    >
                                                        <Icons.ExternalLink
                                                            size={13}
                                                            color={Colors.ink}
                                                        />
                                                        <Text style={styles.secondaryBtnText}>
                                                            Share
                                                        </Text>
                                                    </Pressable>
                                                </View>
                                            ) : (
                                                <Text
                                                    style={styles.linkUnconfiguredText}
                                                    testID={`scheduling-link-unconfigured-${item.EventSlug}`}
                                                >
                                                    Public booking URL not configured — set
                                                    EXPO_PUBLIC_MJ_API_BASE_URL to copy or share.
                                                </Text>
                                            )}
                                        </View>
                                    );
                                })
                            )}
                        </View>

                        {/* Section 2: Live Unified Availability (`InboxGetUnifiedAvailabilityOperation`) */}
                        <View style={styles.section} testID="scheduling-availability-section">
                            <View style={styles.sectionHeader}>
                                <Text style={styles.sectionTitle}>Open Time Slots</Text>
                                <Text style={styles.sectionBadge}>
                                    {store.Accounts.length}{' '}
                                    {store.Accounts.length === 1 ? 'calendar' : 'calendars'}
                                </Text>
                            </View>

                            {store.Accounts.length > 0 ? (
                                <ScrollView
                                    horizontal
                                    showsHorizontalScrollIndicator={false}
                                    style={styles.accountRail}
                                    contentContainerStyle={styles.accountRailContent}
                                >
                                    {store.Accounts.map((acc: MobileAvailabilityAccount) => (
                                        <View
                                            key={acc.ID}
                                            style={styles.accountChip}
                                            testID={`scheduling-account-${acc.ID}`}
                                        >
                                            <View
                                                style={[
                                                    styles.accountDot,
                                                    {
                                                        backgroundColor: resolveHealthDotColor(
                                                            acc.HealthStatus,
                                                            Colors,
                                                        ),
                                                    },
                                                ]}
                                            />
                                            <Text style={styles.accountName} numberOfLines={1}>
                                                {acc.DisplayName}
                                            </Text>
                                        </View>
                                    ))}
                                </ScrollView>
                            ) : null}

                            {store.Accounts.length === 0 && store.RecommendedSlots.length === 0 ? (
                                <View
                                    style={styles.emptyCard}
                                    testID="scheduling-availability-empty-state"
                                >
                                    <Icons.Calendar size={22} color={Colors.ink3} />
                                    <Text style={styles.emptyTitle}>No connected calendars</Text>
                                    <Text style={styles.emptySub}>
                                        Connect a calendar account in MJ Explorer to compute live
                                        cross-calendar availability and open meeting slots.
                                    </Text>
                                </View>
                            ) : store.RecommendedSlots.length === 0 ? (
                                <View
                                    style={styles.emptyCard}
                                    testID="scheduling-slots-empty-state"
                                >
                                    <Icons.Clock size={22} color={Colors.ink3} />
                                    <Text style={styles.emptyTitle}>No open slots on this day</Text>
                                    <Text style={styles.emptySub}>
                                        Try a shorter meeting duration or check the next business
                                        day.
                                    </Text>
                                </View>
                            ) : (
                                store.RecommendedSlots.map(
                                    (slot: MobileAvailabilitySlot, idx: number) => {
                                        const slotKey = `slot:${slot.StartIso}`;
                                        const isCopied = copiedKey === slotKey;
                                        return (
                                            <Pressable
                                                key={`${slot.StartIso}-${idx}`}
                                                testID={`scheduling-slot-${idx}`}
                                                accessibilityRole="button"
                                                onPress={() =>
                                                    void handleCopyText(
                                                        slotKey,
                                                        `${slot.Label} (${store.TimeZone})`,
                                                        slot.Label,
                                                    )
                                                }
                                                style={styles.slotCard}
                                            >
                                                <View style={styles.slotBody}>
                                                    <Text style={styles.slotLabel}>
                                                        {slot.Label}
                                                    </Text>
                                                    <Text style={styles.slotNote} numberOfLines={1}>
                                                        {slot.Note ||
                                                            `${slot.DurationMinutes} min open window`}
                                                    </Text>
                                                </View>
                                                <View style={styles.slotCopyPill}>
                                                    {isCopied ? (
                                                        <Icons.Check
                                                            size={12}
                                                            color={Colors.brand}
                                                        />
                                                    ) : (
                                                        <Icons.Copy
                                                            size={12}
                                                            color={Colors.brand}
                                                        />
                                                    )}
                                                    <Text style={styles.slotCopyText}>
                                                        {isCopied ? 'Copied' : 'Copy'}
                                                    </Text>
                                                </View>
                                            </Pressable>
                                        );
                                    },
                                )
                            )}
                        </View>
                    </>
                )}
                </View>
            </ScrollView>
        </View>
    );
}
