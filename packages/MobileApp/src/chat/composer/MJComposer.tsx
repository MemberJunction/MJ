import { useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import type { MentionSuggestion } from '@memberjunction/conversations-runtime';
import { Icons } from '@/components/Icon';
import { AttachmentChip } from '@/components/AttachmentChip';
import { AttachmentPicker } from '@/components/AttachmentPicker';
import { ComposeMessageWithAttachment, type CapturedAttachment } from '@/data/services/attachments';
import { GetDefaultAgentId } from '@/data/preferences';
import {
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileChatColorPalette, type MobileColorPalette } from '@/theme/tokens';
import {
    FindActiveTrigger,
    ApplyMention,
    MentionedAgentId,
    SerializeDraft,
    type InsertedMention,
    type MentionTriggerChar,
} from '../mentions/trigger';
import { MentionSuggestions } from '../mentions/MentionSuggestions';
import { ChipText } from '../mentions/ChipText';
import {
    ResolveEnterAction,
    ShiftFromKeyEvent,
    useHardwareKeyboard,
    type EnterPolicy,
} from './enter-key';

/**
 * @fileoverview Sleek single-row 44px pill message composer shared by Chat Thread and
 * New Conversation screens (`[+]  Message <Agent>…  [🎤] [↑]`).
 *
 * Secondary toolbar actions (`Skills`, `Mention`, `Attach`, `Templates`, and optional
 * `Notetaker`) live inside an expandable `+` action tray popover that opens on tap and
 * collapses cleanly after selection, reclaiming ~60px of vertical height while keeping
 * smooth multiline auto-grow while typing.
 */

/** Compact single-row pill height (px) matching native ChatGPT / Claude / iMessage ergonomics. */
export const COMPOSER_PILL_HEIGHT_PX = 44; // Sleek single-row 44px pill when idle/reading

const COMPOSER_INPUT_MAX_HEIGHT_PX = 120; // Smooth multiline auto-grow ceiling before internal scrolling
const COMPOSER_BASE_HORIZONTAL_PADDING_PX = 10; // Base horizontal padding around pill in portrait
const COMPOSER_BOTTOM_SAFE_FLOOR_PX = 8; // Minimum bottom clearance below pill
const TRAY_MAX_HEIGHT_PORTRAIT_PX = 280; // Caps expanded action/templates tray in portrait so thread stays visible
const TRAY_MAX_HEIGHT_LANDSCAPE_PX = 148; // Keeps expanded tray compact inside 393pt landscape viewports
const TRAY_MIN_HEIGHT_PX = 88; // Ensures action pills remain comfortably scrollable on very short viewports
const TRAY_LANDSCAPE_RESERVED_CHROME_PX = 128; // Reserves 44px header + 44px pill + safe padding in landscape

/**
 * Computes the maximum height (px) of the expandable `+` action/templates tray so
 * it scrolls internally instead of pushing the composer pill or Send button offscreen.
 */
export function ComputeComposerTrayMaxHeight(viewportHeight: number, isLandscape: boolean): number {
    if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
        return isLandscape ? TRAY_MAX_HEIGHT_LANDSCAPE_PX : TRAY_MAX_HEIGHT_PORTRAIT_PX;
    }
    if (isLandscape) {
        return Math.max(
            TRAY_MIN_HEIGHT_PX,
            Math.min(
                TRAY_MAX_HEIGHT_LANDSCAPE_PX,
                Math.floor(viewportHeight * 0.36),
                Math.max(TRAY_MIN_HEIGHT_PX, viewportHeight - TRAY_LANDSCAPE_RESERVED_CHROME_PX),
            ),
        );
    }
    return Math.min(
        TRAY_MAX_HEIGHT_PORTRAIT_PX,
        Math.max(TRAY_MIN_HEIGHT_PX, Math.floor(viewportHeight * 0.36)),
    );
}

/** Quick prompt template offered inside the `+` → `Templates` composer action tray. */
export interface ComposerQuickTemplate {
    readonly ID: string;
    readonly Label: string;
    readonly Prompt: string;
}

/** Curated starter templates inserted into the composer from `+` → `Templates`. */
export const COMPOSER_QUICK_TEMPLATES: readonly ComposerQuickTemplate[] = [
    {
        ID: 'summarize',
        Label: 'Summarize',
        Prompt: 'Summarize the key takeaways and open questions.',
    },
    {
        ID: 'action-items',
        Label: 'Action items',
        Prompt: 'Extract clear action items with owners and next steps.',
    },
    {
        ID: 'analyze',
        Label: 'Analyze trends',
        Prompt: 'Analyze the key trends, anomalies, and drivers in this data.',
    },
    {
        ID: 'draft-reply',
        Label: 'Draft reply',
        Prompt: 'Draft a concise, executive-ready reply.',
    },
];

/**
 * Resolves the concise single-row composer placeholder (`Message <Agent>…` or explicit override).
 */
export function ResolveComposerPlaceholder(
    placeholder: string | undefined,
    agentName?: string | null,
): string {
    const explicit = placeholder?.trim();
    if (explicit) return explicit;
    const cleanAgent = agentName?.trim();
    if (cleanAgent) return `Message ${cleanAgent}…`;
    return 'Reply…';
}

/** What a host can configure. Feature switches mirror the Angular composer's inputs by name. */
export type MJComposerProps = {
    /** Called with the composed body and any pending attachment. */
    OnSend: (text: string, attachment: CapturedAttachment | null) => void;
    /** Disables input and sending — e.g. while a turn is in flight. */
    Disabled?: boolean;
    /** Conversation the voice launcher should join, when there is one. */
    ConversationID?: string;
    /** Active agent display name used for the default `Message <Agent>…` placeholder. */
    AgentName?: string | null;
    /** Explicit placeholder copy override. */
    Placeholder?: string;
    /** Enable `@` agent/people mentions. */
    EnableMentions?: boolean;
    /** Enable `#` record/query mentions. */
    EnableEntityMentions?: boolean;
    /** Enable `/` skill commands. */
    EnableSkillCommands?: boolean;
    /** Show the attachment action inside the `+` tray. */
    EnableAttachments?: boolean;
    /** Show the quick Templates action inside the `+` tray. */
    EnableTemplates?: boolean;
    /** Show the inline voice-call launcher `[🎤]`. */
    EnableRealtime?: boolean;
    /** Show the Notetaker capture launcher inside the `+` tray. */
    EnableNotetaker?: boolean;
    /** Apply bottom safe-area inset below the pill (e.g. on detail screens without a bottom tab bar). */
    IncludeBottomSafeArea?: boolean;
    /**
     * When Return sends instead of inserting a newline. Defaults to `hardware-keyboard`, which
     * matches the desktop composer wherever a real keyboard is attached without stranding a
     * soft-keyboard user who has no Shift+Enter to fall back on. See `enter-key.ts`.
     */
    SubmitOnEnter?: EnterPolicy;
};

/**
 * Single-row 44px pill message composer (`[+]  Message <Agent>…  [🎤] [↑]`) with an
 * expandable `+` action tray (`Skills`, `Mention`, `Attach`, `Templates`, `Notetaker`),
 * smooth multiline auto-grow, `@` / `#` / `/` trigger suggestions, and horizontal safe-area insets.
 */
export function MJComposer({
    OnSend,
    Disabled = false,
    ConversationID,
    AgentName = null,
    Placeholder,
    EnableMentions = true,
    EnableEntityMentions = true,
    EnableSkillCommands = true,
    EnableAttachments = true,
    EnableTemplates = true,
    EnableRealtime = true,
    EnableNotetaker = true,
    IncludeBottomSafeArea = false,
    SubmitOnEnter = 'hardware-keyboard',
}: MJComposerProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const [text, setText] = useState('');
    const [focused, setFocused] = useState(false);
    const [attachment, setAttachment] = useState<CapturedAttachment | null>(null);
    const [pickerVisible, setPickerVisible] = useState(false);
    const [actionTrayOpen, setActionTrayOpen] = useState(false);
    const [templatesOpen, setTemplatesOpen] = useState(false);
    // Caret position, tracked because a trigger is resolved against what is LEFT of the caret —
    // editing mid-message must filter on that, not on the whole line.
    const [caret, setCaret] = useState(0);
    // Set only when a mention insert needs to MOVE the caret, then released on the next selection
    // event so the field goes back to managing its own.
    const [pendingSelection, setPendingSelection] = useState<{ start: number; end: number } | undefined>(undefined);
    // The composer holds READABLE text; these carry the ids so it can be re-serialized on send.
    const [inserted, setInserted] = useState<InsertedMention[]>([]);
    const rawTrigger = FindActiveTrigger(text, caret);
    const triggerEnabled: Record<MentionTriggerChar, boolean> = {
        '@': EnableMentions,
        '#': EnableEntityMentions,
        '/': EnableSkillCommands,
    };
    const trigger = rawTrigger && triggerEnabled[rawTrigger.Trigger] ? rawTrigger : null;
    const targetAgentId =
        inserted.find((m) => m.Type === 'agent' && text.includes(`${m.Prefix}${m.Name}`))?.ID ??
        MentionedAgentId(text) ??
        GetDefaultAgentId() ??
        null;
    const canSend = (text.trim().length > 0 || attachment != null) && !Disabled;
    const [suggestions, setSuggestions] = useState<MentionSuggestion[]>([]);
    const hardwareKeyboard = useHardwareKeyboard();
    const suggestionsOpen = trigger != null && suggestions.length > 0;
    const hasTrayActions =
        EnableSkillCommands || EnableMentions || EnableAttachments || EnableTemplates || EnableNotetaker;

    const resolvedPlaceholder = ResolveComposerPlaceholder(Placeholder, AgentName);
    const horizPad = ComputeHorizontalSafePadding(viewport.Insets, COMPOSER_BASE_HORIZONTAL_PADDING_PX);
    const bottomPad = IncludeBottomSafeArea
        ? Math.max(viewport.Insets.bottom, COMPOSER_BOTTOM_SAFE_FLOOR_PX)
        : Platform.OS === 'ios'
          ? 8
          : 10;

    const enterAction = (shiftHeld: boolean | undefined) =>
        ResolveEnterAction({
            Policy: SubmitOnEnter,
            ShiftHeld: shiftHeld,
            HardwareKeyboard: hardwareKeyboard,
            SuggestionsOpen: suggestionsOpen,
            CanSend: canSend,
        });
    const enterSubmits = enterAction(undefined) !== 'newline';
    const enterHandledRef = useRef(false);

    const collapseTrays = () => {
        setActionTrayOpen(false);
        setTemplatesOpen(false);
    };

    const insertTrigger = (ch: string) => {
        collapseTrays();
        const needsSpace = text.length > 0 && !/\s$/.test(text);
        const next = `${text}${needsSpace ? ' ' : ''}${ch}`;
        setText(next);
        setCaret(next.length);
        setPendingSelection({ start: next.length, end: next.length });
    };

    const applyQuickTemplate = (prompt: string) => {
        collapseTrays();
        const needsSpace = text.length > 0 && !/\s$/.test(text);
        const next = `${text}${needsSpace ? ' ' : ''}${prompt}`;
        setText(next);
        setCaret(next.length);
        setPendingSelection({ start: next.length, end: next.length });
    };

    const selectSuggestion = (s: MentionSuggestion) => {
        if (!trigger) return;
        setInserted((prev) => [...prev, { Type: s.type, ID: s.id, Name: s.name, Prefix: trigger.Trigger }]);
        const next = ApplyMention(text, trigger, `${trigger.Trigger}${s.name}`);
        setText(next.Text);
        setCaret(next.Caret);
        setPendingSelection({ start: next.Caret, end: next.Caret });
    };

    const runEnter = (action: ReturnType<typeof enterAction>) => {
        if (action === 'select-suggestion') {
            const top = suggestions[0];
            if (top) selectSuggestion(top);
            return;
        }
        if (action === 'send') submit();
    };

    const submit = () => {
        if (!canSend) return;
        collapseTrays();
        const body = ComposeMessageWithAttachment(SerializeDraft(text, inserted), attachment);
        const pending = attachment;
        setText('');
        setInserted([]);
        setAttachment(null);
        OnSend(body, pending);
    };

    const showActionTray = actionTrayOpen && !trigger && hasTrayActions;
    const trayMaxHeight = ComputeComposerTrayMaxHeight(viewport.Height, viewport.IsLandscape);

    return (
        <View
            testID="composer-wrap"
            style={[
                styles.composerWrap,
                horizPad,
                { paddingBottom: bottomPad },
            ]}
        >
            <View style={viewport.IsLandscape ? styles.landscapeInner : undefined}>
                {trigger ? (
                    <MentionSuggestions
                        Trigger={trigger.Trigger}
                        Query={trigger.Query}
                        TargetAgentID={targetAgentId}
                        OnSelect={selectSuggestion}
                        OnResults={setSuggestions}
                    />
                ) : null}

                {showActionTray ? (
                    <View
                        style={[styles.actionTray, { maxHeight: trayMaxHeight }]}
                        testID="composer-action-tray"
                    >
                        <ScrollView
                            testID="composer-action-tray-scroll"
                            nestedScrollEnabled
                            keyboardShouldPersistTaps="handled"
                            showsVerticalScrollIndicator={false}
                            contentContainerStyle={styles.actionTrayScrollContent}
                        >
                            <View style={styles.actionTrayGrid}>
                                {EnableSkillCommands ? (
                                    <ComposerTrayButton
                                        TestID="composer-action-skills"
                                        Label="Skills"
                                        AccessibilityLabel="Skills"
                                        Icon={<Icons.Sparkle size={16} color={Colors.brand} strokeWidth={2} />}
                                        IconBg={Colors.brandSoft}
                                        Disabled={Disabled}
                                        OnPress={() => insertTrigger('/')}
                                    />
                                ) : null}
                                {EnableMentions ? (
                                    <ComposerTrayButton
                                        TestID="composer-action-mention"
                                        Label="Mention"
                                        AccessibilityLabel="Mention an agent"
                                        Icon={<Icons.AtSign size={16} color={Colors.brand} strokeWidth={2} />}
                                        IconBg={Colors.brandSoft}
                                        Disabled={Disabled}
                                        OnPress={() => insertTrigger('@')}
                                    />
                                ) : null}
                                {EnableAttachments ? (
                                    <ComposerTrayButton
                                        TestID="composer-action-attach"
                                        Label="Attach"
                                        AccessibilityLabel="Attach a file"
                                        Icon={<Icons.Paperclip size={16} color={Colors.positive} strokeWidth={2} />}
                                        IconBg={Colors.positiveSoft}
                                        Disabled={Disabled}
                                        OnPress={() => {
                                            collapseTrays();
                                            setPickerVisible(true);
                                        }}
                                    />
                                ) : null}
                                {EnableTemplates ? (
                                    <ComposerTrayButton
                                        TestID="composer-action-templates"
                                        Label="Templates"
                                        AccessibilityLabel="Prompt templates"
                                        Icon={<Icons.FileText size={16} color={Colors.warn} strokeWidth={2} />}
                                        IconBg={Colors.warnSoft}
                                        Active={templatesOpen}
                                        Disabled={Disabled}
                                        OnPress={() => {
                                            const next = !templatesOpen;
                                            if (next) Keyboard.dismiss();
                                            setTemplatesOpen(next);
                                        }}
                                    />
                                ) : null}
                                {EnableNotetaker ? (
                                    <ComposerTrayButton
                                        TestID="composer-action-notetaker"
                                        Label="Notetaker"
                                        AccessibilityLabel="Open Notetaker"
                                        Icon={<Icons.Bookmark size={16} color={Colors.ink2} strokeWidth={2} />}
                                        IconBg={Colors.surface2}
                                        Disabled={Disabled}
                                        OnPress={() => {
                                            collapseTrays();
                                            router.push({
                                                pathname: '/notetaker',
                                                params: ConversationID ? { conversationId: ConversationID } : {},
                                            });
                                        }}
                                    />
                                ) : null}
                            </View>

                            {templatesOpen ? (
                                <View style={styles.templatesList} testID="composer-templates-popover">
                                    {COMPOSER_QUICK_TEMPLATES.map((tpl, idx) => (
                                        <Pressable
                                            key={tpl.ID}
                                            testID={`composer-template-${tpl.ID}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={tpl.Label}
                                            style={({ pressed }) => [
                                                styles.templateRow,
                                                idx > 0 && styles.templateRowDivider,
                                                pressed && styles.actionBtnPressed,
                                            ]}
                                            onPress={() => applyQuickTemplate(tpl.Prompt)}
                                        >
                                            <Text style={styles.templateTitle}>{tpl.Label}</Text>
                                            <Text style={styles.templatePrompt} numberOfLines={1}>
                                                {tpl.Prompt}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                            ) : null}
                        </ScrollView>
                    </View>
                ) : null}

                <View
                    testID="composer-pill"
                    style={[styles.composerCard, focused && styles.composerCardFocused]}
                >
                    {attachment ? (
                        <View style={styles.attachRow}>
                            <AttachmentChip Attachment={attachment} OnRemove={() => setAttachment(null)} />
                        </View>
                    ) : null}

                    {/* Crisp single-row 44px pill: [+]  Message <Agent>…  [🎤] [↑] */}
                    <View style={styles.pillRow}>
                        {hasTrayActions ? (
                            <Pressable
                                testID="composer-actions-toggle"
                                style={({ pressed }) => [
                                    styles.plusBtn,
                                    actionTrayOpen && styles.plusBtnActive,
                                    pressed && styles.actionBtnPressed,
                                ]}
                                onPress={() => {
                                    const next = !actionTrayOpen;
                                    if (next) {
                                        Keyboard.dismiss();
                                    } else {
                                        setTemplatesOpen(false);
                                    }
                                    setActionTrayOpen(next);
                                }}
                                disabled={Disabled}
                                accessibilityRole="button"
                                accessibilityState={{ expanded: actionTrayOpen }}
                                accessibilityLabel={actionTrayOpen ? 'Close composer actions' : 'More actions'}
                            >
                                {actionTrayOpen ? (
                                    <Icons.X size={17} color={Colors.inverse} strokeWidth={2.3} />
                                ) : (
                                    <Icons.Plus size={18} color={Colors.ink2} strokeWidth={2.3} />
                                )}
                            </Pressable>
                        ) : null}

                        <TextInput
                            testID="composer-input"
                            placeholder={resolvedPlaceholder}
                            placeholderTextColor={Colors.ink3}
                            style={styles.composerInput}
                            multiline
                            value={Platform.OS === 'web' ? text : undefined}
                            onFocus={() => {
                                setFocused(true);
                                if (viewport.IsLandscape) {
                                    collapseTrays();
                                }
                            }}
                            onBlur={() => setFocused(false)}
                            onChangeText={(t) => {
                                const appended = t.length > text.length && t.startsWith(text);
                                setText(t);
                                if (appended || t.length < caret) setCaret(t.length);
                            }}
                            onSelectionChange={(e) => {
                                setCaret(e.nativeEvent.selection.end);
                                if (pendingSelection) setPendingSelection(undefined);
                            }}
                            selection={pendingSelection}
                            editable={!Disabled}
                            submitBehavior={enterSubmits ? 'submit' : 'newline'}
                            onSubmitEditing={() => {
                                if (enterHandledRef.current) {
                                    enterHandledRef.current = false;
                                    return;
                                }
                                runEnter(enterAction(undefined));
                            }}
                            onKeyPress={(e) => {
                                const shift = ShiftFromKeyEvent(e.nativeEvent);
                                if (e.nativeEvent.key !== 'Enter' || shift === undefined) return;
                                enterHandledRef.current = true;
                                runEnter(enterAction(shift));
                            }}
                        >
                            {Platform.OS === 'web' ? null : <ChipText Text={text} Mentions={inserted} />}
                        </TextInput>

                        {EnableRealtime ? (
                            <Pressable
                                testID="composer-voice-btn"
                                style={({ pressed }) => [styles.iconBtn, pressed && styles.actionBtnPressed]}
                                onPress={() => {
                                    collapseTrays();
                                    router.push({
                                        pathname: '/voice-mode',
                                        params: { conversationId: ConversationID },
                                    });
                                }}
                                disabled={Disabled}
                                accessibilityRole="button"
                                accessibilityLabel="Start a voice call"
                            >
                                <Icons.Mic size={18} color={Colors.ink2} strokeWidth={2} />
                            </Pressable>
                        ) : null}

                        <Pressable
                            testID="composer-send-btn"
                            style={({ pressed }) => [
                                styles.sendBtn,
                                !canSend && styles.sendBtnDisabled,
                                canSend && pressed && styles.sendBtnPressed,
                            ]}
                            onPress={submit}
                            disabled={!canSend}
                            accessibilityRole="button"
                            accessibilityLabel="Send"
                        >
                            <Icons.ArrowUp
                                size={17}
                                color={canSend ? Colors.inverse : Colors.ink3}
                                strokeWidth={2.5}
                            />
                        </Pressable>
                    </View>
                </View>
            </View>

            <AttachmentPicker
                Visible={pickerVisible}
                OnClose={() => setPickerVisible(false)}
                OnPicked={(a) => setAttachment(a)}
            />
        </View>
    );
}

function ComposerTrayButton({
    TestID,
    Label,
    AccessibilityLabel,
    Icon,
    IconBg,
    Active = false,
    Disabled = false,
    OnPress,
}: {
    readonly TestID: string;
    readonly Label: string;
    readonly AccessibilityLabel: string;
    readonly Icon: React.ReactNode;
    readonly IconBg: string;
    readonly Active?: boolean;
    readonly Disabled?: boolean;
    readonly OnPress: () => void;
}) {
    const styles = UseThemedStyles(createStyles);
    return (
        <Pressable
            testID={TestID}
            disabled={Disabled}
            accessibilityRole="button"
            accessibilityLabel={AccessibilityLabel}
            style={({ pressed }) => [
                styles.trayActionBtn,
                Active && styles.trayActionBtnActive,
                pressed && styles.actionBtnPressed,
            ]}
            onPress={OnPress}
        >
            <View style={[styles.trayActionIcon, { backgroundColor: IconBg }]}>{Icon}</View>
            <Text style={styles.trayActionLabel} numberOfLines={1}>
                {Label}
            </Text>
        </Pressable>
    );
}

const createStyles = (Colors: MobileColorPalette, ChatColors: MobileChatColorPalette) =>
    StyleSheet.create({
        composerWrap: {
            paddingTop: 6,
            backgroundColor: Colors.bg,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        landscapeInner: {
            width: '100%',
            maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX,
            alignSelf: 'center',
        },
        actionTray: {
            marginBottom: 8,
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            ...Shadow.cardLarge,
        },
        actionTrayScrollContent: {
            padding: 8,
            gap: 8,
        },
        actionTrayGrid: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 6,
        },
        trayActionBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: Radius.pill,
            backgroundColor: Colors.bg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        trayActionBtnActive: {
            borderColor: Colors.brand,
            backgroundColor: Colors.brandSoft,
        },
        trayActionIcon: {
            width: 24,
            height: 24,
            borderRadius: 12,
            alignItems: 'center',
            justifyContent: 'center',
        },
        trayActionLabel: {
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        templatesList: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
            paddingTop: 6,
        },
        templateRow: {
            paddingHorizontal: 8,
            paddingVertical: 7,
            borderRadius: Radius.md,
            gap: 2,
        },
        templateRowDivider: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        templateTitle: {
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        templatePrompt: {
            fontSize: 12,
            color: Colors.ink3,
        },
        composerCard: {
            backgroundColor: ChatColors.composerBg,
            borderRadius: 22,
            borderWidth: 1,
            borderColor: ChatColors.composerBorder,
            minHeight: COMPOSER_PILL_HEIGHT_PX,
            justifyContent: 'center',
            ...Shadow.card,
        },
        composerCardFocused: {
            borderColor: Colors.brand,
        },
        attachRow: {
            paddingHorizontal: 10,
            paddingTop: 8,
            paddingBottom: 2,
        },
        pillRow: {
            flexDirection: 'row',
            alignItems: 'flex-end',
            minHeight: COMPOSER_PILL_HEIGHT_PX - 2,
            paddingHorizontal: 5,
            paddingVertical: 4,
            gap: 4,
        },
        plusBtn: {
            width: 34,
            height: 34,
            borderRadius: 17,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        plusBtnActive: {
            backgroundColor: Colors.brand,
        },
        composerInput: {
            flex: 1,
            fontSize: 15,
            lineHeight: 20,
            color: Colors.ink,
            minHeight: 34,
            maxHeight: COMPOSER_INPUT_MAX_HEIGHT_PX,
            paddingHorizontal: 6,
            paddingTop: 7,
            paddingBottom: 7,
        },
        iconBtn: {
            width: 34,
            height: 34,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 17,
            flexShrink: 0,
        },
        actionBtnPressed: {
            opacity: 0.78,
        },
        sendBtn: {
            width: 34,
            height: 34,
            borderRadius: 17,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        sendBtnPressed: {
            opacity: 0.85,
        },
        sendBtnDisabled: {
            backgroundColor: Colors.surface2,
        },
    });
