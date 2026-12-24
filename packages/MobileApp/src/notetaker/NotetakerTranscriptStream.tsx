/**
 * @fileoverview Timestamped session notes and bookmarks stream with author/timestamp pills
 * and an inline quick-note / bookmark entry composer.
 */

import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { ControlHeights, Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import { FormatElapsedDuration, type NotetakerTranscriptEntry } from './notetaker-session-state';

/** Props for {@link NotetakerTranscriptStream}. */
export interface NotetakerTranscriptStreamProps {
    Entries: readonly NotetakerTranscriptEntry[];
    IsActive: boolean;
    DraftNote: string;
    OnChangeDraftNote: (value: string) => void;
    OnAddNote: () => void;
    OnAddBookmark: () => void;
}

/** Renders timestamped session notes and bookmarks with author/timestamp pills plus quick note input. */
export function NotetakerTranscriptStream({
    Entries,
    IsActive,
    DraftNote,
    OnChangeDraftNote,
    OnAddNote,
    OnAddBookmark,
}: NotetakerTranscriptStreamProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const hasDraft = DraftNote.trim().length > 0;

    return (
        <View style={styles.container}>
            <View style={styles.headerRow}>
                <Text style={styles.sectionLabel}>SESSION NOTES</Text>
                <Text style={styles.countText}>
                    {Entries.length} item{Entries.length === 1 ? '' : 's'}
                </Text>
            </View>

            <View testID="notetaker-stream-card" style={styles.streamCard}>
                {Entries.length === 0 ? (
                    <ScrollView
                        testID="notetaker-empty-scroll"
                        style={styles.scroll}
                        contentContainerStyle={styles.emptyState}
                        keyboardShouldPersistTaps="handled"
                    >
                        <Icons.FileText size={22} color={Colors.ink3} strokeWidth={1.8} />
                        <Text style={styles.emptyTitle}>
                            {IsActive ? 'Ready for notes & bookmarks' : 'No notes added yet'}
                        </Text>
                        <Text style={styles.emptyBody}>
                            {IsActive
                                ? 'Type a note below or tap Bookmark to anchor a key moment to the session timer. Audio is not recorded.'
                                : 'Confirm disclosure and start a note session to add timestamped meeting notes. Audio is not recorded.'}
                        </Text>
                    </ScrollView>
                ) : (
                    <ScrollView
                        style={styles.scroll}
                        contentContainerStyle={styles.listContent}
                        keyboardShouldPersistTaps="handled"
                    >
                        {Entries.map((entry) => {
                            const isBookmark = entry.Kind === 'bookmark';
                            const timestamp = FormatElapsedDuration(entry.OffsetMs);
                            return (
                                <View
                                    key={entry.Id}
                                    style={[styles.entryRow, isBookmark && styles.bookmarkRow]}
                                    accessibilityRole="text"
                                    accessibilityLabel={`${entry.Speaker} at ${timestamp}: ${entry.Text}`}
                                >
                                    <View style={styles.pillRow}>
                                        <View style={[styles.speakerPill, isBookmark && styles.bookmarkPill]}>
                                            {isBookmark ? (
                                                <Icons.Bookmark size={11} color={Colors.brand} strokeWidth={2.2} />
                                            ) : null}
                                            <Text style={[styles.speakerText, isBookmark && styles.bookmarkPillText]}>
                                                {entry.Speaker}
                                            </Text>
                                        </View>
                                        <View style={styles.timePill}>
                                            <Text style={styles.timeText}>{timestamp}</Text>
                                        </View>
                                    </View>
                                    <Text style={styles.entryText}>{entry.Text}</Text>
                                </View>
                            );
                        })}
                    </ScrollView>
                )}
            </View>

            {IsActive ? (
                <View style={styles.composerRow}>
                    <TextInput
                        testID="notetaker-note-input"
                        style={styles.noteInput}
                        value={DraftNote}
                        onChangeText={OnChangeDraftNote}
                        placeholder="Add note or TODO: action item…"
                        placeholderTextColor={Colors.ink3}
                        returnKeyType="done"
                        onSubmitEditing={OnAddNote}
                        accessibilityLabel="Note text"
                    />
                    <Pressable
                        testID="notetaker-add-note-button"
                        style={[styles.actionBtn, !hasDraft && styles.actionBtnDisabled]}
                        onPress={OnAddNote}
                        disabled={!hasDraft}
                        accessibilityRole="button"
                        accessibilityLabel="Add note"
                        accessibilityState={{ disabled: !hasDraft }}
                    >
                        <Icons.Plus size={18} color={hasDraft ? Colors.inverse : Colors.ink3} strokeWidth={2.4} />
                    </Pressable>
                    <Pressable
                        testID="notetaker-pin-bookmark-button"
                        style={styles.bookmarkBtn}
                        onPress={OnAddBookmark}
                        accessibilityRole="button"
                        accessibilityLabel="Bookmark current moment"
                    >
                        <Icons.Bookmark size={18} color={Colors.brand} strokeWidth={2.1} />
                    </Pressable>
                </View>
            ) : null}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    container: {
        flex: 1,
        minHeight: 0,
        gap: Spacing.sm,
    },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 2,
    },
    sectionLabel: {
        fontSize: Type.caption,
        fontWeight: Type.bold,
        letterSpacing: 1.1,
        color: Colors.ink3,
    },
    countText: {
        fontSize: Type.caption,
        color: Colors.ink3,
        fontWeight: Type.medium,
    },
    streamCard: {
        flex: 1,
        flexShrink: 1,
        minHeight: 0,
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.lg,
        overflow: 'hidden',
        ...Shadow.card,
    },
    scroll: {
        flex: 1,
    },
    listContent: {
        padding: Spacing.md,
        gap: Spacing.sm,
    },
    emptyState: {
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: Spacing.lg,
        gap: Spacing.sm,
    },
    emptyTitle: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.ink,
        textAlign: 'center',
    },
    emptyBody: {
        fontSize: Type.small,
        color: Colors.ink3,
        textAlign: 'center',
        lineHeight: 19,
        maxWidth: 260,
    },
    entryRow: {
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        padding: Spacing.md,
        gap: Spacing.xs,
    },
    bookmarkRow: {
        backgroundColor: Colors.brandSoft,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.brand,
    },
    pillRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.xs,
    },
    speakerPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: Colors.surface,
        paddingHorizontal: Spacing.sm,
        paddingVertical: 2,
        borderRadius: Radius.pill,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
    },
    bookmarkPill: {
        borderColor: Colors.brand,
    },
    speakerText: {
        fontSize: Type.caption,
        fontWeight: Type.semibold,
        color: Colors.ink2,
    },
    bookmarkPillText: {
        color: Colors.brand,
    },
    timePill: {
        backgroundColor: Colors.surface,
        paddingHorizontal: Spacing.sm,
        paddingVertical: 2,
        borderRadius: Radius.pill,
    },
    timeText: {
        fontSize: Type.caption,
        color: Colors.ink3,
        fontVariant: ['tabular-nums'],
        fontWeight: Type.medium,
    },
    entryText: {
        fontSize: Type.body,
        color: Colors.ink,
        lineHeight: 20,
    },
    composerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
    },
    noteInput: {
        flex: 1,
        height: ControlHeights.Coarse.md,
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.md,
        paddingHorizontal: Spacing.md,
        fontSize: Type.body,
        color: Colors.ink,
    },
    actionBtn: {
        width: ControlHeights.Coarse.md,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
    },
    actionBtnDisabled: {
        backgroundColor: Colors.line2,
    },
    bookmarkBtn: {
        width: ControlHeights.Coarse.md,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.brandSoft,
        alignItems: 'center',
        justifyContent: 'center',
    },
});
