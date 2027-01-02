/**
 * @fileoverview Calm collapsible Today / Up Next strip pinned above the
 * Mobile Unified Inbox feed. Consumes shared L0 `ComputeMyDaySummary` and
 * `ValidateSafeMeetingJoinUrl` from `@memberjunction/calendar-core`.
 * Primary Action Button (`Join`) is ALWAYS leftmost. Zero hardcoded colors.
 */

import { useEffect, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import {
    ComputeMyDaySummary,
    FormatCalendarDateKey,
    FormatJoinMeetingButtonLabel,
    ValidateSafeMeetingJoinUrl,
    type CalendarEventModel,
} from '@memberjunction/calendar-core';
import { Icons } from '@/components/Icon';
import { ComputeHorizontalSafePadding, UseMobileViewport } from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

const LIVE_STRIP_TICK_MS = 30_000; // 30s tick so Up Next / Happening Now stay accurate

export interface MobileInboxTodayStripProps {
    readonly Events: readonly CalendarEventModel[];
    readonly FixedNow?: Date;
    readonly OnOpenCalendar: (dateKey?: string, eventID?: string) => void;
    readonly OnJoinMeeting?: (url: string, event: CalendarEventModel) => void;
}

function formatClockRange(evt: CalendarEventModel): string {
    if (evt.IsAllDay) return 'All Day';
    const s = new Date(evt.StartIso);
    const e = new Date(evt.EndIso);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return '';
    return `${s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} – ${e.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

export function MobileInboxTodayStrip({
    Events,
    FixedNow,
    OnOpenCalendar,
    OnJoinMeeting,
}: MobileInboxTodayStripProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const horizPad = ComputeHorizontalSafePadding(viewport.Insets, Spacing.lg);

    const [clockNow, setClockNow] = useState<Date>(() => FixedNow ?? new Date());
    useEffect(() => {
        if (FixedNow) {
            setClockNow(FixedNow);
            return undefined;
        }
        setClockNow(new Date());
        const timer = setInterval(() => setClockNow(new Date()), LIVE_STRIP_TICK_MS);
        return () => clearInterval(timer);
    }, [FixedNow]);

    if (Events.length === 0) return null;

    const now = FixedNow ?? clockNow;
    const todayKey = FormatCalendarDateKey(now);
    const summary = ComputeMyDaySummary(Events, todayKey, now);
    const spotlight = summary.CurrentEvent ?? summary.UpNextEvent ?? summary.LaterTodayEvents[0] ?? null;

    if (!spotlight && summary.TotalTodayCount === 0) return null;

    const safeJoin = spotlight ? ValidateSafeMeetingJoinUrl(spotlight.OnlineMeetingUrl) : null;
    const statusText = summary.CurrentEvent
        ? 'HAPPENING NOW'
        : summary.MinutesUntilUpNext != null
          ? `UP NEXT · IN ${summary.MinutesUntilUpNext} MIN`
          : `TODAY · ${summary.TotalTodayCount} MEETINGS`;

    return (
        <View
            style={[
                styles.strip,
                { marginLeft: horizPad.paddingLeft, marginRight: horizPad.paddingRight },
            ]}
            testID="inbox-today-calendar-strip"
        >
            <Pressable
                style={styles.leftCol}
                accessibilityRole="button"
                onPress={() => OnOpenCalendar(todayKey, spotlight?.ID)}
                testID="inbox-today-strip-open-btn"
            >
                <View style={styles.kickerRow}>
                    <Icons.Calendar size={12} color={Colors.brand} />
                    <Text style={styles.kicker}>{statusText}</Text>
                </View>
                {spotlight ? (
                    <>
                        <Text style={styles.subject} numberOfLines={1}>
                            {spotlight.Subject}
                        </Text>
                        <Text style={styles.time} numberOfLines={1}>
                            {formatClockRange(spotlight)}
                            {spotlight.Location ? ` · ${spotlight.Location}` : ''}
                        </Text>
                    </>
                ) : (
                    <Text style={styles.subject}>View Today&apos;s Agenda</Text>
                )}
            </Pressable>

            <View style={styles.rightActions}>
                {safeJoin && spotlight ? (
                    <Pressable
                        testID="inbox-today-strip-join-btn"
                        accessibilityRole="button"
                        onPress={() => {
                            if (OnJoinMeeting) OnJoinMeeting(safeJoin, spotlight);
                            else void Linking.openURL(safeJoin);
                        }}
                        style={styles.joinBtn}
                    >
                        <Icons.Video size={13} color={Colors.inverse} />
                        <Text style={styles.joinBtnText}>
                            {FormatJoinMeetingButtonLabel(spotlight.OnlineMeetingProvider)}
                        </Text>
                    </Pressable>
                ) : null}
                <Pressable
                    testID="inbox-today-strip-calendar-btn"
                    accessibilityRole="button"
                    onPress={() => OnOpenCalendar(todayKey)}
                    style={styles.calLinkBtn}
                >
                    <Text style={styles.calLinkText}>Calendar</Text>
                    <Icons.ChevronRight size={13} color={Colors.brand} />
                </Pressable>
            </View>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        strip: {
            marginHorizontal: Spacing.lg,
            marginBottom: Spacing.sm,
            paddingHorizontal: Spacing.md,
            paddingVertical: 10,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: Spacing.sm,
        },
        leftCol: { flex: 1, gap: 2 },
        kickerRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
        kicker: {
            fontSize: 10.5,
            fontWeight: Type.bold,
            color: Colors.brand,
            letterSpacing: 0.4,
        },
        subject: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        time: { fontSize: 12, color: Colors.ink3 },
        rightActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        joinBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            backgroundColor: Colors.brand,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.pill,
        },
        joinBtnText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.inverse },
        calLinkBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            paddingHorizontal: 8,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        calLinkText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.brand },
    });
