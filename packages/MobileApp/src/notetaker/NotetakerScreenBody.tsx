/**
 * @fileoverview Composable body for the Mobile Notetaker screen, keeping all state
 * passed in as props so unit tests can assert every UI state transition without a native renderer.
 */

import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import type { MobileNotetakerDisclosureMethod } from './MobileNotetakerController';
import {
    IsNotetakerCaptureActive,
    NOTETAKER_DISCLOSURE_METHODS,
    type NotetakerUISnapshot,
} from './notetaker-session-state';
import { NotetakerCaptureBar } from './NotetakerCaptureBar';
import { NotetakerTranscriptStream } from './NotetakerTranscriptStream';
import { NotetakerSummarySheet } from './NotetakerSummarySheet';

/** Props for {@link NotetakerScreenBody}. */
export interface NotetakerScreenBodyProps {
    Snapshot: NotetakerUISnapshot;
    Title: string;
    OnChangeTitle: (value: string) => void;
    DisclosureMethod: MobileNotetakerDisclosureMethod;
    OnSelectDisclosureMethod: (method: MobileNotetakerDisclosureMethod) => void;
    DisclosureNoticeText: string;
    OnChangeDisclosureNoticeText: (value: string) => void;
    DisclosureConfirmed: boolean;
    OnToggleDisclosureConfirmed: () => void;
    DraftNote: string;
    OnChangeDraftNote: (value: string) => void;
    DraftActionItem: string;
    OnChangeDraftActionItem: (value: string) => void;
    OnStart: () => void;
    OnPause: () => void;
    OnResume: () => void;
    OnStop: () => void;
    OnBookmark: () => void;
    OnAddNote: () => void;
    OnDismissError: () => void;
    OnToggleActionItem: (id: string) => void;
    OnAddActionItem: () => void;
    OnCopySummary: () => void;
    OnSaveToConversation: () => void;
    OnDismissSummary: () => void;
    OnReopenSummary: () => void;
    /** When true, collapses secondary capture-bar rows so the composer stays visible above the keyboard. */
    KeyboardVisible?: boolean;
}

/** Main Notetaker screen body composing disclosure setup, capture controls, live stream, and summary sheet. */
export function NotetakerScreenBody(props: NotetakerScreenBodyProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { Snapshot } = props;
    const isActive = IsNotetakerCaptureActive(Snapshot.ControlState.Status);
    const canStart = props.DisclosureConfirmed && props.DisclosureNoticeText.trim().length > 0;

    const errorBanner = Snapshot.ErrorMessage ? (
        <View style={styles.errorBanner} accessibilityRole="alert">
            <Text style={styles.errorText}>{Snapshot.ErrorMessage}</Text>
            <Pressable
                hitSlop={8}
                onPress={props.OnDismissError}
                accessibilityRole="button"
                accessibilityLabel="Dismiss error"
            >
                <Icons.X size={16} color={Colors.danger} strokeWidth={2.2} />
            </Pressable>
        </View>
    ) : null;

    const captureBar = (
        <NotetakerCaptureBar
            ControlState={Snapshot.ControlState}
            ElapsedLabel={Snapshot.ElapsedLabel}
            IsBusy={Snapshot.IsBusy}
            CanStart={canStart}
            Compact={isActive && Boolean(props.KeyboardVisible)}
            OnStart={props.OnStart}
            OnPause={props.OnPause}
            OnResume={props.OnResume}
            OnBookmark={props.OnBookmark}
            OnStop={props.OnStop}
        />
    );

    const transcriptStream = (
        <NotetakerTranscriptStream
            Entries={Snapshot.Entries}
            IsActive={isActive}
            DraftNote={props.DraftNote}
            OnChangeDraftNote={props.OnChangeDraftNote}
            OnAddNote={props.OnAddNote}
            OnAddBookmark={props.OnBookmark}
        />
    );

    return (
        <View style={styles.bodyRoot}>
            {!isActive ? (
                <ScrollView
                    testID="notetaker-idle-scroll"
                    style={styles.idleScroll}
                    contentContainerStyle={styles.body}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    {errorBanner}
                    {captureBar}
                    <DisclosureSetupCard
                        Title={props.Title}
                        OnChangeTitle={props.OnChangeTitle}
                        DisclosureMethod={props.DisclosureMethod}
                        OnSelectDisclosureMethod={props.OnSelectDisclosureMethod}
                        DisclosureNoticeText={props.DisclosureNoticeText}
                        OnChangeDisclosureNoticeText={props.OnChangeDisclosureNoticeText}
                        DisclosureConfirmed={props.DisclosureConfirmed}
                        OnToggleDisclosureConfirmed={props.OnToggleDisclosureConfirmed}
                    />
                    {Snapshot.Summary && !Snapshot.SummaryVisible ? (
                        <Pressable
                            testID="notetaker-view-summary-button"
                            style={styles.summaryBanner}
                            onPress={props.OnReopenSummary}
                            accessibilityRole="button"
                            accessibilityLabel="Review last session summary"
                        >
                            <Icons.FileText size={16} color={Colors.brand} strokeWidth={2.1} />
                            <Text style={styles.summaryBannerText}>
                                Review summary · {Snapshot.Summary.Title}
                            </Text>
                            <Icons.ChevronRight size={16} color={Colors.brand} strokeWidth={2.1} />
                        </Pressable>
                    ) : null}
                    {transcriptStream}
                </ScrollView>
            ) : (
                <View style={styles.activeBody}>
                    {errorBanner}
                    {captureBar}
                    {transcriptStream}
                </View>
            )}

            <NotetakerSummarySheet
                Visible={Snapshot.SummaryVisible}
                Summary={Snapshot.Summary}
                CopyFeedback={Snapshot.CopyFeedback}
                SaveFeedback={Snapshot.SaveFeedback}
                SaveError={Snapshot.SaveError}
                DraftActionItem={props.DraftActionItem}
                OnChangeDraftActionItem={props.OnChangeDraftActionItem}
                OnAddActionItem={props.OnAddActionItem}
                OnToggleActionItem={props.OnToggleActionItem}
                OnCopySummary={props.OnCopySummary}
                OnSaveToConversation={props.OnSaveToConversation}
                OnDismiss={props.OnDismissSummary}
            />
        </View>
    );
}

function DisclosureSetupCard({
    Title,
    OnChangeTitle,
    DisclosureMethod,
    OnSelectDisclosureMethod,
    DisclosureNoticeText,
    OnChangeDisclosureNoticeText,
    DisclosureConfirmed,
    OnToggleDisclosureConfirmed,
}: {
    Title: string;
    OnChangeTitle: (value: string) => void;
    DisclosureMethod: MobileNotetakerDisclosureMethod;
    OnSelectDisclosureMethod: (method: MobileNotetakerDisclosureMethod) => void;
    DisclosureNoticeText: string;
    OnChangeDisclosureNoticeText: (value: string) => void;
    DisclosureConfirmed: boolean;
    OnToggleDisclosureConfirmed: () => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    return (
        <View style={styles.setupCard}>
            <Text style={styles.setupLabel}>SESSION &amp; DISCLOSURE</Text>
            <TextInput
                testID="notetaker-title-input"
                style={styles.input}
                value={Title}
                onChangeText={OnChangeTitle}
                placeholder="Meeting title"
                placeholderTextColor={Colors.ink3}
                accessibilityLabel="Meeting title"
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.methodRow}>
                {NOTETAKER_DISCLOSURE_METHODS.map((method) => {
                    const selected = method === DisclosureMethod;
                    return (
                        <Pressable
                            key={method}
                            style={[styles.methodChip, selected && styles.methodChipActive]}
                            onPress={() => OnSelectDisclosureMethod(method)}
                            accessibilityRole="radio"
                            accessibilityLabel={method}
                            accessibilityState={{ selected }}
                        >
                            <Text style={[styles.methodChipText, selected && styles.methodChipTextActive]}>
                                {method}
                            </Text>
                        </Pressable>
                    );
                })}
            </ScrollView>
            <TextInput
                testID="notetaker-disclosure-input"
                style={[styles.input, styles.noticeInput]}
                value={DisclosureNoticeText}
                onChangeText={OnChangeDisclosureNoticeText}
                placeholder="Participant disclosure notice"
                placeholderTextColor={Colors.ink3}
                multiline
                accessibilityLabel="Disclosure notice text"
            />
            <Pressable
                testID="notetaker-disclosure-confirm"
                style={styles.confirmRow}
                onPress={OnToggleDisclosureConfirmed}
                accessibilityRole="checkbox"
                accessibilityLabel="Confirm participants have been notified"
                accessibilityState={{ checked: DisclosureConfirmed }}
            >
                <View style={[styles.checkbox, DisclosureConfirmed && styles.checkboxChecked]}>
                    {DisclosureConfirmed ? <Icons.Check size={13} color={Colors.inverse} strokeWidth={2.6} /> : null}
                </View>
                <Text style={styles.confirmText}>
                    I confirm participants have been informed that meeting notes are being taken.
                </Text>
            </Pressable>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    bodyRoot: {
        flex: 1,
        minHeight: 0,
    },
    idleScroll: {
        flex: 1,
    },
    body: {
        flexGrow: 1,
        padding: Spacing.md,
        gap: Spacing.md,
    },
    activeBody: {
        flex: 1,
        minHeight: 0,
        padding: Spacing.md,
        gap: Spacing.sm,
    },
    errorBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        backgroundColor: Colors.dangerSoft,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.danger,
        borderRadius: Radius.md,
        paddingHorizontal: Spacing.md,
        paddingVertical: Spacing.sm,
    },
    errorText: {
        flex: 1,
        fontSize: Type.small,
        color: Colors.danger,
        lineHeight: 18,
    },
    setupCard: {
        backgroundColor: Colors.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.lg,
        padding: Spacing.md,
        gap: Spacing.sm,
    },
    setupLabel: {
        fontSize: Type.caption,
        fontWeight: Type.bold,
        letterSpacing: 1.1,
        color: Colors.ink3,
    },
    input: {
        backgroundColor: Colors.surface2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
        borderRadius: Radius.md,
        paddingHorizontal: Spacing.md,
        paddingVertical: Spacing.sm,
        fontSize: Type.body,
        color: Colors.ink,
    },
    noticeInput: {
        minHeight: 54,
        textAlignVertical: 'top',
    },
    methodRow: {
        gap: Spacing.xs,
    },
    methodChip: {
        paddingHorizontal: Spacing.md,
        paddingVertical: Spacing.xs,
        borderRadius: Radius.pill,
        backgroundColor: Colors.surface2,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: Colors.line2,
    },
    methodChipActive: {
        backgroundColor: Colors.brandSoft,
        borderColor: Colors.brand,
    },
    methodChipText: {
        fontSize: Type.caption,
        fontWeight: Type.medium,
        color: Colors.ink2,
    },
    methodChipTextActive: {
        color: Colors.brand,
        fontWeight: Type.semibold,
    },
    confirmRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        paddingTop: 2,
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
    confirmText: {
        flex: 1,
        fontSize: Type.small,
        color: Colors.ink2,
        lineHeight: 18,
    },
    summaryBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        backgroundColor: Colors.brandSoft,
        borderRadius: Radius.md,
        paddingHorizontal: Spacing.md,
        paddingVertical: Spacing.sm,
    },
    summaryBannerText: {
        flex: 1,
        fontSize: Type.small,
        fontWeight: Type.semibold,
        color: Colors.brand,
    },
});
