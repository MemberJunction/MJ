/**
 * @fileoverview Post-session summary and action-items review sheet for Mobile Notetaker.
 * Provides interactive action-item checkboxes, add-action-item input, Copy summary,
 * and Save to conversation actions.
 */

import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { LockAwareModal } from '@/auth/LockAwareModal';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { ControlHeights, Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import {
    FormatElapsedDuration,
    type NotetakerSessionSummary,
    type NotetakerUISnapshot,
} from './notetaker-session-state';

/** Props for {@link NotetakerSummarySheet}. */
export interface NotetakerSummarySheetProps {
    Visible: boolean;
    Summary: NotetakerSessionSummary | null;
    CopyFeedback: NotetakerUISnapshot['CopyFeedback'];
    SaveFeedback: NotetakerUISnapshot['SaveFeedback'];
    SaveError: string | null;
    DraftActionItem: string;
    OnChangeDraftActionItem: (value: string) => void;
    OnAddActionItem: () => void;
    OnToggleActionItem: (id: string) => void;
    OnCopySummary: () => void;
    OnSaveToConversation: () => void;
    OnDismiss: () => void;
}

/** Review sheet displayed after stopping a Notetaker capture session. */
export function NotetakerSummarySheet({
    Visible,
    Summary,
    CopyFeedback,
    SaveFeedback,
    SaveError,
    DraftActionItem,
    OnChangeDraftActionItem,
    OnAddActionItem,
    OnToggleActionItem,
    OnCopySummary,
    OnSaveToConversation,
    OnDismiss,
}: NotetakerSummarySheetProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    if (!Visible || !Summary) {
        return null;
    }

    const canAddAction = DraftActionItem.trim().length > 0;
    const isSaving = SaveFeedback === 'saving';
    const saveLabel =
        SaveFeedback === 'saved'
            ? 'Saved to chat'
            : SaveFeedback === 'saving'
              ? 'Saving…'
              : 'Save to conversation';
    const copyLabel =
        CopyFeedback === 'copied' ? 'Copied' : CopyFeedback === 'failed' ? 'Copy failed' : 'Copy summary';

    return (
        <LockAwareModal visible={Visible} transparent animationType="slide" onRequestClose={OnDismiss}>
            <KeyboardAvoidingView style={styles.keyboardAvoid} behavior="padding">
                <View style={styles.backdrop}>
                <View style={styles.sheet}>
                    <View style={styles.header}>
                        <View style={styles.headerBody}>
                            <Text style={styles.eyebrow}>SESSION SUMMARY</Text>
                            <Text style={styles.title} numberOfLines={2}>{Summary.Title}</Text>
                        </View>
                        <Pressable
                            style={styles.closeBtn}
                            onPress={OnDismiss}
                            accessibilityRole="button"
                            accessibilityLabel="Close summary"
                        >
                            <Icons.X size={18} color={Colors.ink2} strokeWidth={2.2} />
                        </Pressable>
                    </View>

                    <View style={styles.statsRow}>
                        <StatPill Label="Duration" Value={FormatElapsedDuration(Summary.DurationMs)} />
                        <StatPill Label="Entries" Value={String(Summary.EntryCount)} />
                        <StatPill Label="Bookmarks" Value={String(Summary.BookmarkCount)} />
                    </View>

                    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
                        <View style={styles.disclosureBadge}>
                            <Icons.Check size={14} color={Colors.positive} strokeWidth={2.4} />
                            <Text style={styles.disclosureText}>{Summary.DisclosureMethod}</Text>
                        </View>

                        {Summary.KeyPoints.length > 0 ? (
                            <View style={styles.section}>
                                <Text style={styles.sectionTitle}>Highlights</Text>
                                {Summary.KeyPoints.map((point, idx) => (
                                    <Text key={`${Summary.SessionId}-kp-${idx}`} style={styles.bulletText}>
                                        • {point}
                                    </Text>
                                ))}
                            </View>
                        ) : null}

                        <View style={styles.section}>
                            <Text style={styles.sectionTitle}>Action items</Text>
                            {Summary.ActionItems.length === 0 ? (
                                <Text style={styles.emptyText}>
                                    No action items captured yet. Add one below before saving.
                                </Text>
                            ) : (
                                Summary.ActionItems.map((item) => (
                                    <Pressable
                                        key={item.Id}
                                        style={styles.actionRow}
                                        onPress={() => OnToggleActionItem(item.Id)}
                                        accessibilityRole="checkbox"
                                        accessibilityLabel={item.Text}
                                        accessibilityState={{ checked: item.Completed }}
                                    >
                                        <View style={[styles.checkbox, item.Completed && styles.checkboxChecked]}>
                                            {item.Completed ? (
                                                <Icons.Check size={13} color={Colors.inverse} strokeWidth={2.6} />
                                            ) : null}
                                        </View>
                                        <Text
                                            style={[
                                                styles.actionText,
                                                item.Completed && styles.actionTextDone,
                                            ]}
                                        >
                                            {item.Text}
                                        </Text>
                                    </Pressable>
                                ))
                            )}

                            <View style={styles.addRow}>
                                <TextInput
                                    testID="notetaker-add-action-input"
                                    style={styles.addInput}
                                    value={DraftActionItem}
                                    onChangeText={OnChangeDraftActionItem}
                                    placeholder="Add action item…"
                                    placeholderTextColor={Colors.ink3}
                                    returnKeyType="done"
                                    onSubmitEditing={OnAddActionItem}
                                    accessibilityLabel="New action item"
                                />
                                <Pressable
                                    style={[styles.addBtn, !canAddAction && styles.btnDisabled]}
                                    onPress={OnAddActionItem}
                                    disabled={!canAddAction}
                                    accessibilityRole="button"
                                    accessibilityLabel="Add action item"
                                    accessibilityState={{ disabled: !canAddAction }}
                                >
                                    <Icons.Plus size={18} color={Colors.inverse} strokeWidth={2.4} />
                                </Pressable>
                            </View>
                        </View>

                        {SaveError ? <Text style={styles.errorText}>{SaveError}</Text> : null}
                    </ScrollView>

                    <View style={styles.footer}>
                        <Pressable
                            testID="notetaker-copy-summary-button"
                            style={styles.secondaryBtn}
                            onPress={OnCopySummary}
                            accessibilityRole="button"
                            accessibilityLabel={copyLabel}
                        >
                            {CopyFeedback === 'copied' ? (
                                <Icons.Check size={16} color={Colors.positive} strokeWidth={2.4} />
                            ) : (
                                <Icons.Copy size={16} color={Colors.ink} strokeWidth={2.1} />
                            )}
                            <Text style={[styles.secondaryBtnText, CopyFeedback === 'copied' && { color: Colors.positive }]}>
                                {copyLabel}
                            </Text>
                        </Pressable>

                        <Pressable
                            testID="notetaker-save-conversation-button"
                            style={[styles.primaryBtn, (isSaving || SaveFeedback === 'saved') && styles.btnDisabled]}
                            onPress={OnSaveToConversation}
                            disabled={isSaving || SaveFeedback === 'saved'}
                            accessibilityRole="button"
                            accessibilityLabel={saveLabel}
                            accessibilityState={{ busy: isSaving, disabled: isSaving || SaveFeedback === 'saved' }}
                        >
                            {isSaving ? (
                                <ActivityIndicator size="small" color={Colors.inverse} />
                            ) : (
                                <Icons.Send size={16} color={Colors.inverse} strokeWidth={2.2} />
                            )}
                            <Text style={styles.primaryBtnText}>{saveLabel}</Text>
                        </Pressable>
                    </View>
                </View>
                </View>
            </KeyboardAvoidingView>
        </LockAwareModal>
    );
}

function StatPill({ Label, Value }: { Label: string; Value: string }) {
    const styles = UseThemedStyles(createStyles);
    return (
        <View style={styles.statPill}>
            <Text style={styles.statValue}>{Value}</Text>
            <Text style={styles.statLabel}>{Label.toUpperCase()}</Text>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    keyboardAvoid: {
        flex: 1,
    },
    backdrop: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.45)',
        justifyContent: 'flex-end',
    },
    sheet: {
        backgroundColor: Colors.surface,
        borderTopLeftRadius: Radius.xxl,
        borderTopRightRadius: Radius.xxl,
        padding: Spacing.lg,
        maxHeight: '88%',
        gap: Spacing.md,
        ...Shadow.cardLarge,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: Spacing.md,
    },
    headerBody: {
        flex: 1,
        gap: 2,
    },
    eyebrow: {
        fontSize: Type.caption,
        fontWeight: Type.bold,
        letterSpacing: 1.2,
        color: Colors.brand,
    },
    title: {
        fontSize: Type.title,
        fontWeight: Type.bold,
        color: Colors.ink,
    },
    closeBtn: {
        width: 36,
        height: 36,
        borderRadius: Radius.pill,
        backgroundColor: Colors.surface2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    statsRow: {
        flexDirection: 'row',
        gap: Spacing.sm,
    },
    statPill: {
        flex: 1,
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        paddingVertical: Spacing.sm,
        paddingHorizontal: Spacing.md,
        alignItems: 'center',
    },
    statValue: {
        fontSize: Type.bodyLarge,
        fontWeight: Type.bold,
        color: Colors.ink,
        fontVariant: ['tabular-nums'],
    },
    statLabel: {
        fontSize: Type.caption,
        color: Colors.ink3,
        fontWeight: Type.semibold,
        letterSpacing: 0.6,
        marginTop: 2,
    },
    scroll: {
        flexShrink: 1,
    },
    scrollContent: {
        gap: Spacing.lg,
        paddingBottom: Spacing.sm,
    },
    disclosureBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.xs,
        backgroundColor: Colors.positiveSoft,
        borderRadius: Radius.md,
        paddingHorizontal: Spacing.md,
        paddingVertical: Spacing.sm,
    },
    disclosureText: {
        fontSize: Type.small,
        fontWeight: Type.medium,
        color: Colors.positive,
        flex: 1,
    },
    section: {
        gap: Spacing.sm,
    },
    sectionTitle: {
        fontSize: Type.small,
        fontWeight: Type.bold,
        letterSpacing: 0.8,
        textTransform: 'uppercase',
        color: Colors.ink3,
    },
    bulletText: {
        fontSize: Type.body,
        color: Colors.ink2,
        lineHeight: 20,
    },
    emptyText: {
        fontSize: Type.small,
        color: Colors.ink3,
        lineHeight: 19,
    },
    actionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        padding: Spacing.md,
    },
    checkbox: {
        width: 22,
        height: 22,
        borderRadius: Radius.sm,
        borderWidth: 1.5,
        borderColor: Colors.line3,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: Colors.surface,
    },
    checkboxChecked: {
        backgroundColor: Colors.brand,
        borderColor: Colors.brand,
    },
    actionText: {
        flex: 1,
        fontSize: Type.body,
        color: Colors.ink,
        lineHeight: 20,
    },
    actionTextDone: {
        color: Colors.ink3,
        textDecorationLine: 'line-through',
    },
    addRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
    },
    addInput: {
        flex: 1,
        height: ControlHeights.Coarse.sm,
        backgroundColor: Colors.surface2,
        borderRadius: Radius.md,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        paddingHorizontal: Spacing.md,
        fontSize: Type.body,
        color: Colors.ink,
    },
    addBtn: {
        width: ControlHeights.Coarse.sm,
        height: ControlHeights.Coarse.sm,
        borderRadius: Radius.md,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
    },
    errorText: {
        fontSize: Type.small,
        color: Colors.danger,
        lineHeight: 18,
    },
    footer: {
        flexDirection: 'row',
        gap: Spacing.sm,
        paddingTop: Spacing.xs,
    },
    secondaryBtn: {
        flex: 1,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.surface2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.xs,
    },
    secondaryBtnText: {
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
    primaryBtn: {
        flex: 1.3,
        height: ControlHeights.Coarse.md,
        borderRadius: Radius.md,
        backgroundColor: Colors.brand,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.xs,
    },
    primaryBtnText: {
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.inverse,
    },
    btnDisabled: {
        opacity: 0.55,
    },
});
