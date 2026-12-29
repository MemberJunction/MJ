import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icons } from '@/components/Icon';
import { useArtifact } from '@/hooks/useConversations';
import type { ArtifactSource } from '@/data/services/artifacts';
import { ArtifactContentView } from '@/artifacts/ArtifactContentView';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Horizontal padding applied by the scroll body, used to size charts. */
const BODY_PADDING = 16;

/**
 * Single-artifact detail screen.
 *
 * Route: `/artifact/:id` (Expo Router, `app/artifact/[id].tsx`).
 * The `id` route param is the conversation artifact's ID.
 * Purpose: render one MJ conversation artifact, dispatching on its classified
 * content kind:
 *   json-table → key/value cards per row
 *   json       → pretty-printed JSON
 *   markdown   → lightweight markdown (headings/bold/bullets)
 *   html       → native HTML renderer (headings/lists/tables/links/…)
 *   chart      → custom SVG chart (bar/line/pie)
 *   code       → syntax-highlighted monospace (zero-dependency tokenizer)
 *   text       → plain
 * Interactive components execute inside the sandboxed P7 `DomComponentHost`
 * WebView (or native RN primitives when eligible).
 * Data: `useArtifact(id)` -> artifacts service `LoadArtifact()`, which uses
 * `Metadata.GetEntityObject('MJ: Conversation Artifacts')` for the header and a
 * `RunView` over `MJ: Conversation Artifact Versions` to read the latest
 * version's `Content` (then classifies it into the `kind` above). Header shows
 * type name and version (`vN of M`).
 * Interactions: back chevron and "Back to conversation" -> `router.back()`; mic
 * button -> `/voice-mode`.
 * Mockup: `plans/mobile-app-react-native/html/artifact-detail.html`.
 */
export default function ArtifactDetailScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { id, source } = useLocalSearchParams<{ id: string; source?: string }>();
    const artifactSource: ArtifactSource | undefined =
        source === 'artifact' || source === 'conversation-artifact' ? source : undefined;
    const { artifact, loading, error } = useArtifact(id, artifactSource);

    return (
        <SafeAreaView style={styles.safe} edges={['top']}>
            <View style={styles.header}>
                <Pressable hitSlop={8} style={styles.iconBtn} onPress={() => router.back()}>
                    <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                </Pressable>
                <View style={styles.headerCenter}>
                    <Text numberOfLines={1} style={styles.headerTitle}>{artifact?.name ?? 'Artifact'}</Text>
                    <Text style={styles.headerSub}>
                        {artifact ? `${artifact.TypeName} · v${artifact.Version}${artifact.VersionCount > 1 ? ` of ${artifact.VersionCount}` : ''}` : 'Loading…'}
                    </Text>
                </View>
                <View style={styles.iconBtn} />
            </View>

            {loading && !artifact ? (
                <View style={styles.loadingBlock}><ActivityIndicator color={Colors.brand} /></View>
            ) : error ? (
                <View style={styles.loadingBlock}><Text style={styles.errorText}>{error.message}</Text></View>
            ) : !artifact ? (
                <View style={styles.loadingBlock}><Text style={styles.errorText}>Artifact not found.</Text></View>
            ) : (
                <ScrollView contentContainerStyle={styles.body}>
                    {artifact.description ? <Text style={styles.description}>{artifact.description}</Text> : null}
                    <ArtifactContentView artifact={artifact} />
                </ScrollView>
            )}

            {artifact ? (
                <View style={styles.bottomBar}>
                    <Pressable style={styles.backBtn} onPress={() => router.back()}>
                        <Icons.ChevronLeft size={16} color={Colors.inverse} strokeWidth={2.2} />
                        <Text style={styles.backBtnText}>
                            {artifactSource === 'artifact' ? 'Back to artifacts' : 'Back to conversation'}
                        </Text>
                    </Pressable>
                    <Pressable style={styles.micBtn} onPress={() => router.push('/voice-mode')}>
                        <Icons.Mic size={18} color={Colors.inverse} strokeWidth={2.2} />
                    </Pressable>
                </View>
            ) : null}
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    header: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.line2 },
    iconBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
    headerCenter: { flex: 1, alignItems: 'center' },
    headerTitle: { fontSize: 15, fontWeight: Type.semibold, color: Colors.ink, maxWidth: 240 },
    headerSub: { fontSize: 11, color: Colors.ink3, marginTop: 1 },
    loadingBlock: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center' },
    body: { padding: 16, paddingBottom: 100 },
    description: { fontSize: 14, color: Colors.ink2, lineHeight: 21, marginBottom: 14 },

    cards: { gap: 6 },
    recordCard: { backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, borderRadius: Radius.lg, padding: 14, marginBottom: 6, ...Shadow.card },
    cell: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 3 },
    cellKey: { fontSize: 12, color: Colors.ink3, flexShrink: 0, maxWidth: '45%' },
    cellVal: { fontSize: 13, color: Colors.ink, fontWeight: Type.medium, textAlign: 'right', flex: 1 },

    code: { fontFamily: 'Menlo', fontSize: 12.5, color: Colors.ink, backgroundColor: Colors.surface2, padding: 14, borderRadius: Radius.lg, lineHeight: 18 },
    codeScroll: { backgroundColor: Colors.surface2, borderRadius: Radius.lg },
    chartCard: { backgroundColor: Colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: Colors.line2, borderRadius: Radius.lg, padding: 14, ...Shadow.card },
    text: { fontSize: 15, color: Colors.ink, lineHeight: 23 },

    mdH: { color: Colors.ink, fontWeight: Type.bold, marginTop: 12, marginBottom: 4 },
    mdH1: { fontSize: 20, letterSpacing: -0.3 },
    mdH2: { fontSize: 16 },
    mdP: { fontSize: 15, color: Colors.ink, lineHeight: 23, marginBottom: 2 },
    mdBullet: { fontSize: 15, color: Colors.ink, lineHeight: 23, marginBottom: 2, paddingLeft: 4 },
    bold: { fontWeight: Type.semibold },

    bottomBar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 28, backgroundColor: Colors.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.line2 },
    backBtn: { flex: 1, height: 50, borderRadius: Radius.lg, backgroundColor: Colors.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
    backBtnText: { color: Colors.inverse, fontSize: 14.5, fontWeight: Type.semibold },
    micBtn: { width: 50, height: 50, borderRadius: Radius.lg, backgroundColor: Colors.brand, alignItems: 'center', justifyContent: 'center', ...Shadow.cardLarge },
});
