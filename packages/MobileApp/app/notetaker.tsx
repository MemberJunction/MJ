/**
 * @fileoverview Mobile Notetaker route wired directly to {@link MobileNotetakerController}
 * via {@link NotetakerSessionPresenter}.
 *
 * Route: `/notetaker` (optional params: `conversationId`, `title`).
 */

import { useEffect, useRef, useState } from 'react';
import { router, Stack, useLocalSearchParams, useNavigation } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Alert, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icons } from '@/components/Icon';
import { CreateConversation, SaveConversationNote } from '@/data/services/agents';
import { CreateMobileNotetakerController } from '@/notetaker/mobile-notetaker-runtime';
import type { MobileNotetakerDisclosureMethod } from '@/notetaker/MobileNotetakerController';
import { NotetakerScreenBody } from '@/notetaker/NotetakerScreenBody';
import {
    CreateBeforeRemoveGuard,
    CreateIdleControlsState,
    CreateNotetakerConversationSaver,
    DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
    GetNotetakerStatusLabel,
    HasUnsavedNotetakerSession,
    NotetakerSessionPresenter,
    type NotetakerConversationSaver,
    type NotetakerUISnapshot,
} from '@/notetaker/notetaker-session-state';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Type, type MobileColorPalette } from '@/theme/tokens';

function createInitialSnapshot(): NotetakerUISnapshot {
    const idle = CreateIdleControlsState();
    return {
        ControlState: idle,
        Entries: [],
        Summary: null,
        SummaryVisible: false,
        IsBusy: false,
        ErrorMessage: null,
        StatusLabel: GetNotetakerStatusLabel(idle.Status),
        ElapsedLabel: '00:00',
        CopyFeedback: 'idle',
        SaveFeedback: 'idle',
        SaveError: null,
    };
}

/** Full-screen modal mode for live meeting notes, bookmarks, and post-session review. */
export default function NotetakerScreen() {
    const { conversationId, title: initialTitle } = useLocalSearchParams<{
        conversationId?: string;
        title?: string;
    }>();
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    const [snapshot, setSnapshot] = useState<NotetakerUISnapshot>(createInitialSnapshot);
    const [title, setTitle] = useState(initialTitle?.trim() || 'Meeting Notes');
    const [disclosureMethod, setDisclosureMethod] = useState<MobileNotetakerDisclosureMethod>('In-Person Written Notice');
    const [disclosureNoticeText, setDisclosureNoticeText] = useState(DEFAULT_NOTETAKER_DISCLOSURE_TEXT);
    const [disclosureConfirmed, setDisclosureConfirmed] = useState(false);
    const [draftNote, setDraftNote] = useState('');
    const [draftActionItem, setDraftActionItem] = useState('');
    const [keyboardVisible, setKeyboardVisible] = useState(false);

    const navigation = useNavigation();
    const presenterRef = useRef<NotetakerSessionPresenter | null>(null);
    const snapshotRef = useRef<NotetakerUISnapshot>(snapshot);
    snapshotRef.current = snapshot;
    const allowLeaveRef = useRef(false);
    const conversationSaverRef = useRef<NotetakerConversationSaver | null>(null);
    if (!conversationSaverRef.current) {
        conversationSaverRef.current = CreateNotetakerConversationSaver({
            InitialConversationId: conversationId,
            CreateConversation,
            SaveConversationNote,
        });
    }

    useEffect(() => {
        conversationSaverRef.current?.SyncRouteConversationId(conversationId);
    }, [conversationId]);

    useEffect(() => {
        if (typeof Keyboard?.addListener !== 'function') {
            return undefined;
        }
        const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
        const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
        const showSub = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
        const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
        return () => {
            showSub.remove();
            hideSub.remove();
        };
    }, []);

    useEffect(() => {
        const controller = CreateMobileNotetakerController();
        const presenter = new NotetakerSessionPresenter({
            Controller: controller,
            OnListener: setSnapshot,
            CopyText: async (text) => {
                await Clipboard.setStringAsync(text);
            },
            ConfirmOverwrite: () =>
                new Promise<boolean>((resolve) => {
                    let settled = false;
                    const settle = (value: boolean) => {
                        if (settled) return;
                        settled = true;
                        resolve(value);
                    };
                    Alert.alert(
                        'Start a new note session?',
                        'Starting a new session will clear your previous unsaved notes and summary.',
                        [
                            { text: 'Cancel', style: 'cancel', onPress: () => settle(false) },
                            { text: 'Start new', style: 'destructive', onPress: () => settle(true) },
                        ],
                        { cancelable: true, onDismiss: () => settle(false) },
                    );
                }),
            OnSessionStarted: () => {
                conversationSaverRef.current?.ResetForNewSession();
            },
            SaveToConversation: (markdown, summary) => {
                const saver = conversationSaverRef.current;
                if (!saver) {
                    throw new Error('Conversation saver is not initialized.');
                }
                return saver.Save(markdown, summary);
            },
        });
        presenterRef.current = presenter;
        setSnapshot(presenter.GetSnapshot());

        return () => {
            presenterRef.current = null;
            void presenter.Dispose();
        };
    }, []);

    useEffect(() => {
        const guard = CreateBeforeRemoveGuard({
            GetSnapshot: () => snapshotRef.current,
            IsLeaveAllowed: () => allowLeaveRef.current,
            AllowLeave: () => {
                allowLeaveRef.current = true;
            },
            Dispatch: (action: Parameters<typeof navigation.dispatch>[0]) => {
                navigation.dispatch(action);
            },
            ConfirmDiscard: (copy, onConfirm) => {
                Alert.alert(
                    copy.Title,
                    copy.Message,
                    [
                        { text: 'Keep editing', style: 'cancel' },
                        { text: 'Discard', style: 'destructive', onPress: onConfirm },
                    ],
                    { cancelable: true },
                );
            },
        });
        return navigation.addListener('beforeRemove', guard);
    }, [navigation]);

    const handleAddNote = () => {
        const trimmed = draftNote.trim();
        if (!trimmed) return;
        presenterRef.current?.AppendEntry({
            Speaker: 'You',
            Text: trimmed,
            Kind: 'note',
        });
        setDraftNote('');
    };

    const handleBookmark = () => {
        const noteLine = draftNote.trim() || 'Quick bookmark';
        void presenterRef.current?.AddBookmark(noteLine);
        if (draftNote.trim()) {
            setDraftNote('');
        }
    };

    const handleAddActionItem = () => {
        const trimmed = draftActionItem.trim();
        if (!trimmed) return;
        presenterRef.current?.AddActionItem(trimmed);
        setDraftActionItem('');
    };

    const hasUnsaved = HasUnsavedNotetakerSession(snapshot);

    return (
        <>
            <Stack.Screen options={{ gestureEnabled: !hasUnsaved }} />
            <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
            <KeyboardAvoidingView style={styles.flex} behavior="padding">
                <View style={styles.header}>
                    <Pressable
                        hitSlop={8}
                        style={styles.iconBtn}
                        accessibilityRole="button"
                        accessibilityLabel="Back"
                        onPress={() => router.back()}
                    >
                        <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                    </Pressable>
                    <View style={styles.headerCenter}>
                        <Text style={styles.headerTitle} numberOfLines={1}>Notetaker</Text>
                        <Text style={styles.headerSub} numberOfLines={1}>
                            {conversationId
                                ? 'Linked to conversation · audio not recorded'
                                : 'Typed notes only · audio not recorded'}
                        </Text>
                    </View>
                    <View style={styles.iconBtn} />
                </View>

                <NotetakerScreenBody
                    Snapshot={snapshot}
                    Title={title}
                    OnChangeTitle={setTitle}
                    DisclosureMethod={disclosureMethod}
                    OnSelectDisclosureMethod={setDisclosureMethod}
                    DisclosureNoticeText={disclosureNoticeText}
                    OnChangeDisclosureNoticeText={setDisclosureNoticeText}
                    DisclosureConfirmed={disclosureConfirmed}
                    OnToggleDisclosureConfirmed={() => setDisclosureConfirmed((prev) => !prev)}
                    DraftNote={draftNote}
                    OnChangeDraftNote={setDraftNote}
                    DraftActionItem={draftActionItem}
                    OnChangeDraftActionItem={setDraftActionItem}
                    OnStart={() => {
                        void presenterRef.current?.Start({
                            Title: title,
                            DisclosureMethod: disclosureMethod,
                            DisclosureNoticeText: disclosureNoticeText,
                            Confirmed: disclosureConfirmed,
                        });
                    }}
                    OnPause={() => void presenterRef.current?.Pause()}
                    OnResume={() => void presenterRef.current?.Resume()}
                    OnStop={() => void presenterRef.current?.Stop()}
                    OnBookmark={handleBookmark}
                    OnAddNote={handleAddNote}
                    OnDismissError={() => presenterRef.current?.DismissError()}
                    OnToggleActionItem={(id) => presenterRef.current?.ToggleActionItem(id)}
                    OnAddActionItem={handleAddActionItem}
                    OnCopySummary={() => void presenterRef.current?.CopySummary()}
                    OnSaveToConversation={() => void presenterRef.current?.SaveSummaryToConversation()}
                    OnDismissSummary={() => presenterRef.current?.DismissSummary()}
                    OnReopenSummary={() => presenterRef.current?.ReopenSummary()}
                    KeyboardVisible={keyboardVisible}
                />
            </KeyboardAvoidingView>
            </SafeAreaView>
        </>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    flex: { flex: 1 },
    header: {
        height: 56,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: Colors.line2,
    },
    iconBtn: {
        width: 38,
        height: 38,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: Radius.md,
    },
    headerCenter: {
        flex: 1,
        alignItems: 'center',
    },
    headerTitle: {
        fontSize: Type.body,
        fontWeight: Type.semibold,
        color: Colors.ink,
    },
    headerSub: {
        fontSize: Type.caption,
        color: Colors.ink3,
        marginTop: 1,
    },
});
