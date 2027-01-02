import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Icons } from '@/components/Icon';
import type { ArtifactSource } from '@/data/services/artifacts';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * @fileoverview The artifact card that sits under the assistant turn that produced it.
 *
 * Shows a recognizable type icon, artifact name, crisp type badge (e.g. `User View`,
 * `Report`, `Chart`, `JSON`, `HTML`, `Component`, `Markdown`), and a version chip (`v1`, `v2`).
 * Tapping invokes `OnPress` (opening the full-screen Mobile Artifact Viewer sheet in chat)
 * or navigates to `/artifact/[id]` when no callback is provided.
 */

/** Icon and tint for an artifact type, so the card is recognizable before the label is read. */
export function ArtifactCardAppearance(
    typeName: string | null | undefined,
    Colors: MobileColorPalette,
): { Icon: keyof typeof Icons; Tint: string } {
    const t = (typeName ?? '').toLowerCase();
    if (t.includes('user view') || t === 'view') {
        return { Icon: 'Grid', Tint: Colors.brand };
    }
    if (t.includes('chart') || t.includes('graph') || t.includes('dashboard')) {
        return { Icon: 'Sparkle', Tint: Colors.agentResearch };
    }
    if (t.includes('image') || t.includes('svg')) {
        return { Icon: 'Image', Tint: Colors.agentResearch };
    }
    if (t.includes('data') || t.includes('csv') || t.includes('excel') || t.includes('spreadsheet')) {
        return { Icon: 'Database', Tint: Colors.agentForecaster };
    }
    if (
        t.includes('sql') ||
        t.includes('json') ||
        t.includes('xml') ||
        t.includes('code') ||
        t.includes('script') ||
        t.includes('python') ||
        t.includes('java')
    ) {
        return { Icon: 'Sliders', Tint: Colors.agentAnalyst };
    }
    if (t.includes('html')) {
        return { Icon: 'Monitor', Tint: Colors.agentEmailDrafter };
    }
    if (t.includes('component')) {
        return { Icon: 'Sparkle', Tint: Colors.agentEmailDrafter };
    }
    return { Icon: 'FileText', Tint: Colors.brand };
}

/** What the card shows. */
export type ArtifactMessageCardProps = {
    /** Artifact record ID (`MJ: Artifacts.ID` or legacy `MJ: Conversation Artifacts.ID`). */
    ArtifactID: string;
    /** Optional specific version ID to open. */
    ArtifactVersionID?: string | null;
    /** Backing entity source (`'artifact'` vs legacy `'conversation-artifact'`). */
    Source?: ArtifactSource;
    /** Display name, when the conversation's artifact list supplied one. */
    Name?: string | null;
    /** Artifact type name, e.g. "User View", "Data", "Report", "Chart", "JSON", "HTML", "Component", "Markdown". */
    TypeName?: string | null;
    /** Version number (defaults to 1). */
    Version?: number | null;
    /** Optional custom tap handler (e.g. open the in-chat full-screen Artifact Viewer modal). */
    OnPress?: () => void;
};

/**
 * Renders one artifact as a crisp, tap-to-open card with type badge and version chip.
 */
export function ArtifactMessageCard({
    ArtifactID,
    ArtifactVersionID,
    Source,
    Name,
    TypeName,
    Version,
    OnPress,
}: ArtifactMessageCardProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { Icon, Tint } = ArtifactCardAppearance(TypeName, Colors);
    const Glyph = Icons[Icon];
    const title = Name?.trim() || TypeName?.trim() || 'Artifact';
    const badgeLabel = TypeName?.trim() || 'Artifact';
    const versionNumber = typeof Version === 'number' && Version > 0 ? Version : 1;

    const handlePress = () => {
        if (OnPress) {
            OnPress();
            return;
        }
        router.push({
            pathname: '/artifact/[id]',
            params: {
                id: ArtifactID,
                ...(Source ? { source: Source } : {}),
                ...(ArtifactVersionID ? { versionId: ArtifactVersionID } : {}),
            },
        });
    };

    return (
        <Pressable
            testID={`artifact-card-${ArtifactID}`}
            style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
            accessibilityRole="button"
            accessibilityLabel={`Open artifact ${title}`}
            onPress={handlePress}
        >
            <View style={[styles.icon, { backgroundColor: Tint }]}>
                <Glyph size={16} color={Colors.inverse} strokeWidth={2.1} />
            </View>
            <View style={styles.body}>
                <Text style={styles.title} numberOfLines={1}>
                    {title}
                </Text>
                <View style={styles.metaRow}>
                    <View style={styles.typeBadge}>
                        <Text style={styles.typeBadgeText} numberOfLines={1}>
                            {badgeLabel}
                        </Text>
                    </View>
                    <View style={styles.versionChip}>
                        <Text style={styles.versionChipText}>v{versionNumber}</Text>
                    </View>
                </View>
            </View>
            <Icons.ChevronRight size={17} color={Colors.ink3} strokeWidth={2} />
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        card: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 11,
            marginTop: 10,
            paddingVertical: 10,
            paddingHorizontal: 12,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            ...Shadow.card,
        },
        cardPressed: {
            opacity: 0.82,
        },
        icon: {
            width: 34,
            height: 34,
            borderRadius: 10,
            alignItems: 'center',
            justifyContent: 'center',
        },
        body: {
            flex: 1,
            gap: 4,
        },
        title: {
            fontSize: 14,
            fontWeight: Type.semibold,
            color: Colors.ink,
            letterSpacing: -0.1,
        },
        metaRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
        },
        typeBadge: {
            backgroundColor: Colors.brandSoft,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
        },
        typeBadgeText: {
            fontSize: 11,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
        versionChip: {
            backgroundColor: Colors.surface2,
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        versionChipText: {
            fontSize: 10.5,
            fontWeight: Type.semibold,
            color: Colors.ink3,
        },
    });
