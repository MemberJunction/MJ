import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { ResolveDesktopExplorerUrl } from '@/components/home/desktop-handoff';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link DesktopHandoffBanner}. */
export interface DesktopHandoffBannerProps {
    readonly BrandDisplayName: string;
    readonly BrandExplorerUrl?: string | null;
    readonly WorkspaceExplorerUrl?: string | null;
    readonly StampedDefaultServerUrl?: string | null;
    readonly ActiveServerUrl?: string | null;
    readonly HasSwitchedServer?: boolean;
    readonly DeepLinkPath?: string | null;
    readonly OnOpenUrl?: (url: string) => Promise<void>;
}

/**
 * Compact "Continue on Desktop" handoff pill/banner on Mobile Home so users can seamlessly
 * open deep analytical views in Desktop Explorer using the active workspace's Explorer URL
 * (hiding cleanly after a Tier 1 server switch when the target workspace publishes no Explorer URL).
 */
export function DesktopHandoffBanner({
    BrandDisplayName,
    BrandExplorerUrl,
    WorkspaceExplorerUrl,
    StampedDefaultServerUrl,
    ActiveServerUrl,
    HasSwitchedServer,
    DeepLinkPath,
    OnOpenUrl,
}: DesktopHandoffBannerProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const targetUrl = ResolveDesktopExplorerUrl({
        BrandExplorerUrl,
        WorkspaceExplorerUrl,
        StampedDefaultServerUrl,
        ActiveServerUrl,
        HasSwitchedServer,
        DeepLinkPath,
    });

    if (!targetUrl) {
        return null;
    }

    const handlePress = () => {
        if (OnOpenUrl) {
            void OnOpenUrl(targetUrl);
            return;
        }
        void Linking.openURL(targetUrl);
    };

    return (
        <Pressable
            testID="home-continue-desktop-banner"
            accessibilityRole="link"
            accessibilityLabel={`Continue on Desktop in ${BrandDisplayName}`}
            onPress={handlePress}
            style={styles.banner}
        >
            <View style={styles.iconWrap}>
                <Icons.Monitor size={16} color={Colors.brand} strokeWidth={2.1} />
            </View>
            <View style={styles.body}>
                <Text style={styles.title}>Continue on Desktop</Text>
                <Text style={styles.sub} numberOfLines={1}>
                    Open full {BrandDisplayName} Explorer
                </Text>
            </View>
            <View style={styles.pill}>
                <Text style={styles.pillText}>Open</Text>
                <Icons.ExternalLink size={12} color={Colors.brand} strokeWidth={2.3} />
            </View>
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        banner: {
            marginTop: 18,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 11,
            paddingHorizontal: 13,
            paddingVertical: 11,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        iconWrap: {
            width: 34,
            height: 34,
            borderRadius: 10,
            backgroundColor: Colors.brandSoft,
            alignItems: 'center',
            justifyContent: 'center',
        },
        body: { flex: 1, gap: 1 },
        title: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        sub: { fontSize: 12, color: Colors.ink3 },
        pill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        pillText: { fontSize: 12, fontWeight: Type.bold, color: Colors.brand },
    });
