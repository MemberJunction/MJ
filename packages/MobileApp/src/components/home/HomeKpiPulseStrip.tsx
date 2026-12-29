import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import type { HomeKpiPulseItem, HomeKpiTone } from '@/components/home/kpi-pulse-model';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link HomeKpiPulseStrip}. */
export interface HomeKpiPulseStripProps {
    readonly Items: readonly HomeKpiPulseItem[];
    readonly OnSelectRoute: (route: string) => void;
}

function toneColor(tone: HomeKpiTone, Colors: MobileColorPalette): string {
    switch (tone) {
        case 'brand':
            return Colors.brand;
        case 'positive':
            return Colors.positive;
        case 'warn':
            return Colors.warn;
        case 'neutral':
        default:
            return Colors.ink2;
    }
}

/**
 * Compact 2-column responsive KPI pulse strip for Mobile Home.
 * Renders 2–4 high-signal numbers without ever mimicking a crammed desktop dashboard.
 */
export function HomeKpiPulseStrip({ Items, OnSelectRoute }: HomeKpiPulseStripProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    if (Items.length === 0) {
        return null;
    }

    return (
        <View style={styles.grid} testID="home-kpi-pulse-strip">
            {Items.map((item) => {
                const Glyph = Icons[item.Icon];
                const accent = toneColor(item.Tone, Colors);
                return (
                    <Pressable
                        key={item.ID}
                        testID={item.ID}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.Label}: ${item.FormattedValue}`}
                        onPress={() => OnSelectRoute(item.Route)}
                        style={styles.card}
                    >
                        <View style={styles.topRow}>
                            <Text style={styles.label} numberOfLines={1}>
                                {item.Label}
                            </Text>
                            <View style={styles.iconBadge}>
                                <Glyph size={14} color={accent} strokeWidth={2.2} />
                            </View>
                        </View>
                        <Text style={[styles.value, { color: accent }]}>{item.FormattedValue}</Text>
                        {item.DeltaHint ? (
                            <Text style={styles.hint} numberOfLines={1}>
                                {item.DeltaHint}
                            </Text>
                        ) : null}
                    </Pressable>
                );
            })}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        grid: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 10,
            marginTop: 18,
        },
        card: {
            flexBasis: '47%',
            flexGrow: 1,
            flexDirection: 'column',
            alignItems: 'stretch',
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            paddingHorizontal: 13,
            paddingVertical: 11,
            gap: 4,
            ...Shadow.card,
        },
        topRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
        },
        iconBadge: {
            width: 26,
            height: 26,
            borderRadius: 8,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        label: {
            fontSize: 12,
            fontWeight: Type.semibold,
            color: Colors.ink3,
            flex: 1,
        },
        value: {
            fontSize: 24,
            fontWeight: Type.bold,
            letterSpacing: -0.6,
        },
        hint: {
            fontSize: 11,
            color: Colors.ink3,
        },
    });
