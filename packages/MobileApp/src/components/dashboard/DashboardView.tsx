import { useMemo, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { DashboardPartCard } from '@/dashboards/DashboardPartRenderers';
import { useDashboard } from '@/hooks/useExplorer';
import { ComputeHorizontalSafePadding, UseMobileViewport } from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Type, type MobileColorPalette } from '@/theme/tokens';

/** Breakpoint (dp) at which dashboards switch from single-column phone stack to 2-column tablet grid. */
const TABLET_BREAKPOINT_DP = 768; // Matches standard iPad / Android tablet compact-to-regular width threshold

/**
 * @fileoverview Renders one MJ dashboard, chrome-free, so more than one surface can host it.
 *
 * `View`, `Query`, `Artifact`, and spec-backed `Component` parts render natively or via the
 * sandboxed `DomComponentHost` (`DashboardPartCard`). Only genuinely desktop-only compiled Angular
 * code widgets, WebURL embeds, and unknown custom panels show a graceful desktop fallback.
 */

/** What a host needs to draw its own header for the dashboard being rendered. */
export type DashboardHeaderState = {
    /** The dashboard's name, or a placeholder while it loads. */
    Name: string;
    /** Part count and last-updated date, pre-formatted. */
    Subtitle: string;
};

/**
 * Renders a dashboard's parts, stacked for a phone or laid out in a 2-column grid on tablets.
 */
export function DashboardView({
    id,
    renderHeader,
}: {
    id: string;
    renderHeader?: (state: DashboardHeaderState) => ReactNode;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const isTablet = viewport.Width >= TABLET_BREAKPOINT_DP;
    const { dashboard, loading, error } = useDashboard(id);
    const bodyHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);
    const noticeHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);

    const subtitle = useMemo(() => {
        if (!dashboard) return 'Loading…';
        const count = `${dashboard.Parts.length} part${dashboard.Parts.length === 1 ? '' : 's'}`;
        const when = dashboard.updatedAt ? ` · updated ${dashboard.updatedAt.toLocaleDateString()}` : '';
        return `${count}${when}`;
    }, [dashboard]);

    return (
        <>
            {renderHeader?.({ Name: dashboard?.name ?? 'Dashboard', Subtitle: subtitle })}

            {dashboard && dashboard.DesktopOnlyCount > 0 ? (
                <View
                    style={[
                        styles.notice,
                        { marginLeft: noticeHorizPad.paddingLeft, marginRight: noticeHorizPad.paddingRight },
                    ]}
                >
                    <View style={{ marginTop: 1 }}>
                        <Icons.Sparkle size={14} color={Colors.warn} strokeWidth={2.2} />
                    </View>
                    <Text style={styles.noticeText}>
                        Some custom desktop parts in this dashboard are best viewed in the web app.
                    </Text>
                </View>
            ) : null}

            {loading && !dashboard ? (
                <View style={styles.loadingBlock}><ActivityIndicator color={Colors.brand} /></View>
            ) : error ? (
                <View style={styles.loadingBlock}><Text style={styles.errorText}>{error.message}</Text></View>
            ) : !dashboard ? (
                <View style={styles.loadingBlock}><Text style={styles.errorText}>Dashboard not found.</Text></View>
            ) : dashboard.Parts.length === 0 ? (
                <View style={styles.loadingBlock}>
                    <View style={styles.emptyIcon}>
                        <Icons.Sparkle size={22} color={Colors.brand} strokeWidth={2} />
                    </View>
                    <Text style={styles.emptyTitle}>Desktop code dashboard</Text>
                    <Text style={styles.emptyBody}>
                        This dashboard is implemented as a custom Angular desktop experience with no
                        portable panels. Open it in the MemberJunction web app for the full view.
                    </Text>
                </View>
            ) : (
                <ScrollView
                    contentContainerStyle={[
                        styles.body,
                        isTablet && styles.bodyTablet,
                        bodyHorizPad,
                        { paddingBottom: Math.max(viewport.Insets.bottom + 20, 40) },
                    ]}
                >
                    {dashboard.Parts.map((part) => {
                        const isWidePart = isTablet && (part.ColSpan ?? 0) >= 8;
                        return (
                            <View
                                key={part.id}
                                style={isTablet ? (isWidePart ? styles.tabletFullCell : styles.tabletHalfCell) : undefined}
                            >
                                <DashboardPartCard Part={part} DashboardId={id} IsTablet={isTablet} />
                            </View>
                        );
                    })}
                </ScrollView>
            )}
        </>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    notice: {
        flexDirection: 'row',
        gap: 10,
        alignItems: 'flex-start',
        margin: 16,
        marginBottom: 0,
        padding: 12,
        backgroundColor: Colors.warnSoft,
        borderWidth: 1,
        borderColor: Colors.warn,
        borderRadius: 12,
    },
    noticeText: { flex: 1, fontSize: 12.5, color: Colors.warn, lineHeight: 17 },

    loadingBlock: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center' },
    emptyIcon: {
        width: 52,
        height: 52,
        borderRadius: 26,
        backgroundColor: Colors.brandSoft,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 14,
    },
    emptyTitle: { fontSize: 16, fontWeight: Type.semibold, color: Colors.ink, marginBottom: 6 },
    emptyBody: { fontSize: 13, color: Colors.ink3, textAlign: 'center', lineHeight: 19, maxWidth: 300 },

    body: { padding: 14, paddingBottom: 40 },
    bodyTablet: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    tabletHalfCell: { width: '48.8%' },
    tabletFullCell: { width: '100%' },
});
