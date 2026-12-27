/**
 * @fileoverview One-tap P18 update pill / mandatory store-upgrade banner for MobileApp.
 */

import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import { MobileUpdateHostAdapter } from './mobile-update-host-adapter';
import { UpdateBannerController, type UpdateBannerPresentation } from './update-banner-controller';

/** Props accepted by {@link UpdateBanner}. */
export interface UpdateBannerProps {
    /** Optional pre-configured adapter (defaults to a {@link MobileUpdateHostAdapter} instance). */
    Adapter?: MobileUpdateHostAdapter;
    /** When true (default), triggers a background `checkForUpdates()` on mount. */
    CheckOnMount?: boolean;
}

/**
 * Non-intrusive floating one-tap pill when an OTA update is `'ready-to-apply'`, or a
 * non-dismissible upgrade gate banner when `'store-upgrade-required'`.
 */
export function UpdateBanner({ Adapter, CheckOnMount = true }: UpdateBannerProps): React.ReactElement | null {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const adapter = useMemo(() => Adapter ?? new MobileUpdateHostAdapter(), [Adapter]);
    const controller = useMemo(
        () => new UpdateBannerController(adapter, adapter.CurrentSnapshot),
        [adapter],
    );
    const [presentation, setPresentation] = useState<UpdateBannerPresentation>(() =>
        controller.GetPresentation(),
    );

    useEffect(() => {
        setPresentation(controller.GetPresentation());
        const unsub = controller.Subscribe(setPresentation);
        if (CheckOnMount) {
            void controller.CheckForUpdates();
        }
        return () => {
            unsub();
            controller.Dispose();
        };
    }, [controller, CheckOnMount]);

    if (!presentation.Visible) {
        return null;
    }

    const isGate = presentation.Mode === 'store-gate';

    return (
        <View
            style={[styles.container, isGate ? styles.gateContainer : styles.pillContainer]}
            accessibilityRole="alert"
            accessibilityLabel={presentation.Title}
        >
            <View style={styles.textWrap}>
                <Text style={[styles.title, isGate && styles.gateTitle]}>{presentation.Title}</Text>
                <Text style={[styles.subtitle, isGate && styles.gateSubtitle]} numberOfLines={2}>
                    {presentation.Subtitle}
                </Text>
            </View>
            <Pressable
                style={[styles.actionBtn, isGate && styles.gateActionBtn]}
                accessibilityRole="button"
                accessibilityLabel={presentation.ActionLabel}
                disabled={presentation.IsApplying}
                onPress={() => void controller.TapApply()}
            >
                <Text style={styles.actionText}>
                    {presentation.IsApplying ? 'Applying…' : presentation.ActionLabel}
                </Text>
            </Pressable>
            {presentation.CanDismiss ? (
                <Pressable
                    style={styles.dismissBtn}
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss update notice"
                    hitSlop={8}
                    onPress={() => controller.Dismiss()}
                >
                    <Icons.X size={16} color={Colors.ink3} strokeWidth={2} />
                </Pressable>
            ) : null}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    container: {
        marginHorizontal: Spacing.lg,
        marginVertical: Spacing.sm,
        paddingVertical: Spacing.sm,
        paddingHorizontal: Spacing.md,
        borderRadius: Radius.lg,
        borderWidth: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        ...Shadow.card,
    },
    pillContainer: {
        backgroundColor: Colors.brandSoft,
        borderColor: Colors.brand,
    },
    gateContainer: {
        backgroundColor: Colors.warnSoft,
        borderColor: Colors.warn,
    },
    textWrap: {
        flex: 1,
        gap: 2,
    },
    title: {
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
    gateTitle: {
        color: Colors.ink,
    },
    subtitle: {
        fontSize: Type.caption,
        color: Colors.ink2,
        lineHeight: 16,
    },
    gateSubtitle: {
        color: Colors.ink,
    },
    actionBtn: {
        minHeight: 44,
        paddingHorizontal: Spacing.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
    },
    gateActionBtn: {
        backgroundColor: Colors.ink,
    },
    actionText: {
        fontSize: Type.caption,
        fontWeight: Type.semibold,
        color: Colors.inverse,
    },
    dismissBtn: {
        minWidth: 44,
        minHeight: 44,
        alignItems: 'center',
        justifyContent: 'center',
    },
});
