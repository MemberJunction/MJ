import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StyleSheet } from 'react-native';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import { UseThemedStyles } from '@/theme/ThemeContext';
import type { MobileColorPalette } from '@/theme/tokens';

/**
 * Unified Inbox route (`/inbox`), reachable from the Inbox tab (when enabled in
 * `extra.mjBrand.capabilities.tabs`), from Home, and from `inbox/:threadKey` deep links.
 */
export default function InboxRouteScreen() {
    const styles = UseThemedStyles(createStyles);
    const params = useLocalSearchParams<{ threadKey?: string }>();
    const threadKey = typeof params.threadKey === 'string' ? params.threadKey : null;

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <MobileInboxScreen InitialThreadKey={threadKey} ShowHeader={true} />
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
    });
