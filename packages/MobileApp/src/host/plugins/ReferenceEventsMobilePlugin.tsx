import { useState, type ComponentType } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { RegisterClass } from '@memberjunction/global';
import { Icons } from '@/components/Icon';
import { BaseMobileResource, type MobileResourceProps } from '@/host/BaseMobileResource';
import {
    BaseMobileModulePlugin,
    type MobileDeepLinkHandler,
    type MobileHomeCardContribution,
    type MobileHomeCardProps,
    type MobileTabContribution,
} from '@/host/BaseMobileModulePlugin';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Module key enabled via `BrandManifest.capabilities.enabledModules: ['BizAppsEvents']`. */
export const BIZAPPS_EVENTS_MODULE_KEY = 'BizAppsEvents';

/** Driver class keys for the three association event surfaces. */
export const EVENTS_AGENDA_DRIVER_CLASS = 'EventsAgendaResource';
export const EVENTS_BADGE_DRIVER_CLASS = 'EventsBadgeResource';
export const EVENTS_CHECKIN_DRIVER_CLASS = 'EventsCheckInResource';

interface SummitSession {
    readonly SessionID: string;
    readonly TimeLabel: string;
    readonly Room: string;
    readonly Title: string;
    readonly Track: string;
}

const SUMMIT_AGENDA_SESSIONS: readonly SummitSession[] = [
    {
        SessionID: 'icf-keynote-01',
        TimeLabel: '09:00 AM',
        Room: 'Grand Ballroom A',
        Title: 'Opening Keynote: Coaching & AI Governance 2027',
        Track: 'Keynote',
    },
    {
        SessionID: 'icf-panel-02',
        TimeLabel: '11:00 AM',
        Room: 'Harbor Room 204',
        Title: 'Global Chapter Leadership Roundtable',
        Track: 'Leadership',
    },
    {
        SessionID: 'icf-workshop-03',
        TimeLabel: '02:00 PM',
        Room: 'Summit Lab 3',
        Title: 'Credentialing Renewal & CE Credit Clinic',
        Track: 'Credentials',
    },
];

function EventsAgendaScreen({ ApplicationName, RouteParams }: MobileResourceProps) {
    const styles = UseThemedStyles(createStyles);
    const selectedSessionId = RouteParams?.['sessionId']?.trim() || null;
    const matchedSession = selectedSessionId
        ? SUMMIT_AGENDA_SESSIONS.find(
              (s) => s.SessionID.toLowerCase() === selectedSessionId.toLowerCase(),
          ) ?? null
        : null;

    return (
        <ScrollView style={styles.screen} contentContainerStyle={styles.body} testID="events-agenda-screen">
            <Text style={styles.eyebrow}>ICF SUMMIT 2027 · {ApplicationName}</Text>
            <Text style={styles.heading}>Conference Agenda</Text>
            {selectedSessionId ? (
                <View style={styles.highlightBanner} testID="events-agenda-selected-session">
                    <Text style={styles.highlightBannerTitle}>
                        {matchedSession ? `Focused Session: ${matchedSession.Title}` : `Session: ${selectedSessionId}`}
                    </Text>
                    <Text style={styles.cardSub}>
                        {matchedSession
                            ? `${matchedSession.TimeLabel} · ${matchedSession.Room}`
                            : 'Opened via event deep link'}
                    </Text>
                </View>
            ) : null}
            {SUMMIT_AGENDA_SESSIONS.map((session) => {
                const isSelected =
                    selectedSessionId !== null &&
                    session.SessionID.toLowerCase() === selectedSessionId.toLowerCase();
                return (
                    <View
                        key={session.SessionID}
                        testID={`events-session-${session.SessionID}`}
                        style={[styles.card, isSelected && styles.cardSelected]}
                    >
                        <View style={styles.rowBetween}>
                            <Text style={styles.timeBadge}>{session.TimeLabel}</Text>
                            <Text style={styles.trackPill}>
                                {isSelected ? `${session.Track} · Selected` : session.Track}
                            </Text>
                        </View>
                        <Text style={styles.cardTitle}>{session.Title}</Text>
                        <Text style={styles.cardSub}>{session.Room}</Text>
                    </View>
                );
            })}
        </ScrollView>
    );
}

function EventsBadgeScreen({ ApplicationName }: MobileResourceProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={[styles.screen, styles.centered]} testID="events-badge-screen">
            <View style={styles.badgeCard}>
                <Text style={styles.eyebrow}>ICF SUMMIT 2027</Text>
                <Text style={styles.heading}>Attendee Badge QR</Text>
                <View style={styles.qrBox}>
                    <Icons.QrCode size={72} color={Colors.ink} strokeWidth={1.6} />
                </View>
                <Text style={styles.cardTitle}>Pass #ICF-2027-8841</Text>
                <Text style={styles.cardSub}>{ApplicationName} · Verified Member Credential</Text>
            </View>
        </View>
    );
}

function EventsCheckInScreen({ RouteParams }: MobileResourceProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [checkedIn, setCheckedIn] = useState(false);
    const checkInCode = RouteParams?.['code']?.trim() || null;

    return (
        <View style={[styles.screen, styles.centered]} testID="events-checkin-screen">
            <View style={styles.badgeCard}>
                <Icons.CheckCircle size={36} color={checkedIn ? Colors.positive : Colors.brand} />
                <Text style={styles.heading}>Session Check-In</Text>
                {checkInCode ? (
                    <View style={styles.codePill} testID="events-checkin-code">
                        <Text style={styles.codePillText}>Code: {checkInCode}</Text>
                    </View>
                ) : null}
                <Text style={styles.cardSub}>
                    {checkedIn
                        ? checkInCode
                            ? `Checked in with code ${checkInCode} · 1.5 CE credits recorded.`
                            : 'Checked in to Grand Ballroom A · 1.5 CE credits recorded.'
                        : checkInCode
                          ? `Tap below to confirm attendance using check-in code ${checkInCode}.`
                          : 'Tap below to confirm attendance for Opening Keynote.'}
                </Text>
                <Pressable
                    testID="events-checkin-button"
                    accessibilityRole="button"
                    onPress={() => setCheckedIn(true)}
                    style={[styles.primaryBtn, checkedIn && styles.primaryBtnDone]}
                >
                    <Text style={styles.primaryBtnText}>
                        {checkedIn ? 'Checked In' : 'Confirm Check-In'}
                    </Text>
                </Pressable>
            </View>
        </View>
    );
}

function EventsSummitHomeCard({ OnNavigate }: MobileHomeCardProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.card} testID="home-events-card">
            <View style={styles.rowBetween}>
                <View style={styles.inlineRow}>
                    <Icons.Calendar size={16} color={Colors.brand} />
                    <Text style={styles.cardTitle}>ICF Summit 2027</Text>
                </View>
                <Text style={styles.trackPill}>Live Event</Text>
            </View>
            <Text style={styles.cardSub}>Next: Opening Keynote at 09:00 AM · Grand Ballroom A</Text>
            <View style={styles.quickRow}>
                <Pressable style={styles.quickBtn} onPress={() => OnNavigate('/plugin/events-agenda')}>
                    <Text style={styles.quickBtnText}>Agenda</Text>
                </Pressable>
                <Pressable style={styles.quickBtn} onPress={() => OnNavigate('/plugin/events-badge')}>
                    <Text style={styles.quickBtnText}>Badge QR</Text>
                </Pressable>
                <Pressable style={styles.quickBtn} onPress={() => OnNavigate('/plugin/events-checkin')}>
                    <Text style={styles.quickBtnText}>Check-In</Text>
                </Pressable>
            </View>
        </View>
    );
}

/** Hosted Agenda surface for the reference `BizAppsEvents` OpenApp plugin. */
@RegisterClass(BaseMobileResource, EVENTS_AGENDA_DRIVER_CLASS)
export class EventsAgendaMobileResource extends BaseMobileResource {
    public get Component(): ComponentType<MobileResourceProps> {
        return EventsAgendaScreen;
    }

    public override get Title(): string | null {
        return 'Summit Agenda';
    }
}

/** Hosted Badge QR surface for the reference `BizAppsEvents` OpenApp plugin. */
@RegisterClass(BaseMobileResource, EVENTS_BADGE_DRIVER_CLASS)
export class EventsBadgeMobileResource extends BaseMobileResource {
    public get Component(): ComponentType<MobileResourceProps> {
        return EventsBadgeScreen;
    }

    public override get Title(): string | null {
        return 'Badge QR';
    }
}

/** Hosted Check-In surface for the reference `BizAppsEvents` OpenApp plugin. */
@RegisterClass(BaseMobileResource, EVENTS_CHECKIN_DRIVER_CLASS)
export class EventsCheckInMobileResource extends BaseMobileResource {
    public get Component(): ComponentType<MobileResourceProps> {
        return EventsCheckInScreen;
    }

    public override get Title(): string | null {
        return 'Check-In';
    }
}

/**
 * Reference custom OpenApp plugin (`ModuleKey: 'BizAppsEvents'`) proving that an association
 * Events app (e.g. `ICF Summit 2027` with Agenda, Badge QR, and Check-In) swaps tabs and
 * routes cleanly when `BrandManifest.capabilities.enabledModules` enables `'BizAppsEvents'`
 * with ZERO edits to shell chrome.
 */
@RegisterClass(BaseMobileModulePlugin, BIZAPPS_EVENTS_MODULE_KEY)
export class ReferenceEventsMobilePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return BIZAPPS_EVENTS_MODULE_KEY;
    }

    public get DisplayName(): string {
        return 'ICF Summit 2027';
    }

    public get ApplicationSlug(): string {
        return 'bizapps-events';
    }

    /** Dormant in default companion builds; activates when enabled via `BrandManifest.capabilities.enabledModules`. */
    public override get EnabledByDefault(): boolean {
        return false;
    }

    public override get TabContributions(): readonly MobileTabContribution[] {
        return [
            {
                RouteSlug: 'events-agenda',
                Label: 'Agenda',
                Icon: 'Calendar',
                Order: 10,
                ResourceDriverClass: EVENTS_AGENDA_DRIVER_CLASS,
            },
            {
                RouteSlug: 'events-badge',
                Label: 'Badge',
                Icon: 'QrCode',
                Order: 20,
                ResourceDriverClass: EVENTS_BADGE_DRIVER_CLASS,
            },
            {
                RouteSlug: 'events-checkin',
                Label: 'Check-In',
                Icon: 'CheckCircle',
                Order: 30,
                ResourceDriverClass: EVENTS_CHECKIN_DRIVER_CLASS,
            },
        ];
    }

    public override get HomeCardContributions(): readonly MobileHomeCardContribution[] {
        return [
            {
                CardID: 'bizapps-events-summit-card',
                Title: 'ICF Summit 2027',
                Priority: 5,
                Component: EventsSummitHomeCard,
            },
        ];
    }

    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'events/session/:sessionId',
                ResolveRoute: (params) => {
                    const sessionId = params['sessionId']?.trim();
                    if (!sessionId) return null;
                    return {
                        Route: '/plugin/[slug]',
                        Params: { slug: 'events-agenda', sessionId },
                        DriverClass: EVENTS_AGENDA_DRIVER_CLASS,
                    };
                },
            },
            {
                Pattern: 'events/badge',
                ResolveRoute: () => ({
                    Route: '/plugin/[slug]',
                    Params: { slug: 'events-badge' },
                    DriverClass: EVENTS_BADGE_DRIVER_CLASS,
                }),
            },
            {
                Pattern: 'events/checkin/:code',
                ResolveRoute: (params) => {
                    const code = params['code']?.trim();
                    if (!code) return null;
                    return {
                        Route: '/plugin/[slug]',
                        Params: { slug: 'events-checkin', code },
                        DriverClass: EVENTS_CHECKIN_DRIVER_CLASS,
                    };
                },
            },
        ];
    }
}

/** Tree-shaking guard ensuring `@RegisterClass` side effects execute in production bundles. */
export function LoadReferenceEventsMobilePlugin(): void {
    /* intentionally empty — preserves @RegisterClass registration */
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        screen: { flex: 1, backgroundColor: Colors.bg },
        body: { padding: Spacing.lg, gap: Spacing.sm },
        centered: { alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
        eyebrow: { fontSize: 11, fontWeight: Type.bold, letterSpacing: 1.2, color: Colors.brand },
        heading: { fontSize: 22, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.4 },
        card: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 6,
        },
        cardSelected: {
            borderWidth: 1.5,
            borderColor: Colors.brand,
        },
        highlightBanner: {
            backgroundColor: Colors.brandSoft,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.brand,
            padding: 12,
            gap: 3,
        },
        highlightBannerTitle: { fontSize: 13.5, fontWeight: Type.bold, color: Colors.brand },
        codePill: {
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        codePillText: { fontSize: 12.5, fontWeight: Type.bold, color: Colors.brand },
        badgeCard: {
            width: '100%',
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 20,
            alignItems: 'center',
            gap: 10,
        },
        qrBox: {
            width: 120,
            height: 120,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
            marginVertical: 6,
        },
        rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
        inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
        timeBadge: { fontSize: 12, fontWeight: Type.bold, color: Colors.brand },
        trackPill: {
            fontSize: 11,
            fontWeight: Type.bold,
            color: Colors.ink2,
            backgroundColor: Colors.surface2,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
        },
        cardTitle: { fontSize: 15, fontWeight: Type.semibold, color: Colors.ink },
        cardSub: { fontSize: 13, color: Colors.ink3, textAlign: 'left' },
        quickRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
        quickBtn: {
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: Radius.md,
            backgroundColor: Colors.brandSoft,
        },
        quickBtnText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },
        primaryBtn: {
            marginTop: 6,
            paddingHorizontal: 20,
            paddingVertical: 11,
            borderRadius: Radius.lg,
            backgroundColor: Colors.brand,
        },
        primaryBtnDone: { backgroundColor: Colors.positive },
        primaryBtnText: { fontSize: 14, fontWeight: Type.bold, color: Colors.inverse },
    });
