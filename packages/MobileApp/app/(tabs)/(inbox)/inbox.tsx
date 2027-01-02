import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icons } from '@/components/Icon';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { MJ_INBOX_MODULE_KEY } from '@/host/plugins/MJInboxMobilePlugin';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import { useMJ } from '@/providers/mj-provider';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Unified Inbox route (`/inbox`), reachable from the Inbox tab (when enabled in
 * `extra.mjBrand.capabilities.tabs`), from Home, and from `inbox/:threadKey` deep links.
 * Strictly gated on whether `MJInbox` is enabled in the active brand manifest.
 */
export default function InboxRouteScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { stampedBrand } = useMJ();
    const params = useLocalSearchParams<{ threadKey?: string; notificationId?: string; openDetail?: string }>();
    const threadKey = typeof params.threadKey === 'string' ? params.threadKey : null;
    const notificationId = typeof params.notificationId === 'string' ? params.notificationId : null;
    const openDetail = params.openDetail === '1' || params.openDetail === 'true';

    const isInboxEnabled = useMemo(() => {
        const enabledPlugins = MobileModulePluginRegistry.Instance.ResolveEnabledPlugins(
            stampedBrand.Capabilities.EnabledModules ?? null,
        );
        return enabledPlugins.some(
            (plugin) => plugin.ModuleKey.toLowerCase() === MJ_INBOX_MODULE_KEY.toLowerCase(),
        );
    }, [stampedBrand.Capabilities.EnabledModules]);

    if (!isInboxEnabled) {
        return (
            <SafeAreaView style={styles.safe} edges={['top']}>
                <View style={styles.disabled} testID="inbox-module-disabled">
                    <Icons.Inbox size={28} color={Colors.ink3} />
                    <Text style={styles.disabledTitle}>Inbox is not enabled</Text>
                    <Text style={styles.disabledSub}>
                        This workspace configuration does not include the Unified Inbox module.
                    </Text>
                </View>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <MobileInboxScreen
                InitialThreadKey={threadKey}
                InitialNotificationId={notificationId}
                InitialOpenThreadDetail={openDetail}
                ShowHeader={true}
            />
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        disabled: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: Spacing.xxl,
            gap: 8,
        },
        disabledTitle: { fontSize: 17, fontWeight: Type.semibold, color: Colors.ink },
        disabledSub: { fontSize: 13.5, color: Colors.ink3, textAlign: 'center', lineHeight: 19 },
    });
