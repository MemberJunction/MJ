import { router } from 'expo-router';
import { useState } from 'react';
import {
    KeyboardAvoidingView, Pressable,
    ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MJChatEmptyStateDefault } from '@/chat/slots/defaults';
import { MentionsToPlainText } from '@/data/mention-display';
import { MJComposer } from '@/chat/composer/MJComposer';
import { Icons } from '@/components/Icon';
import { CreateConversation } from '@/data/services/agents';
import { SetPendingChatHandoff } from '@/data/pending-chat-handoff';
import type { CapturedAttachment } from '@/data/services/attachments';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Type, type MobileColorPalette } from '@/theme/tokens';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';

/**
 * New conversation composer — the "start a chat" launcher.
 *
 * Route: `/new-conversation` (Expo Router, `app/new-conversation.tsx`).
 * Purpose: let the user compose their first message (free-form, a starter
 *   prompt, or an `@agent`-addressed prompt), create the MJ conversation, then
 *   hand off to the chat thread which actually runs the send.
 * Data: `useAgents()` (available agents for the `@mention` rail, MJ `AI Agents`);
 *   `CreateConversation(title)` (`@/data/services/agents`) creates the
 *   `Conversations` record — the title is derived from the first ~6 words of the
 *   message.
 * Interactions: type a message and Send; tap a suggestion to prefill; tap an
 *   agent pill to prepend `@AgentName`; mic -> `/voice-mode`. On create it
 *   `router.replace`s to `/chat/[id]?autosend=<text>` so the first message gets
 *   the same working-indicator + reply-polling UX as in-thread sends.
 * Mockup: `plans/mobile-app-react-native/html/new-conversation.html`.
 */
/**
 * Starter prompts, in the `Title — description` shape the empty state splits on.
 *
 * Deliberately the same FOUR the web offers, phrased the same way, so the first thing a user sees
 * is the first thing they saw on the desktop.
 */
const STARTER_PROMPTS = [
    'Search files — Search my files and documents for related information',
    'Search everything — Search everything in my system across all sources',
    'Research compiler — Create an agent to research a topic end to end',
    'Data quality — Analyze my data and find gaps or inconsistencies',
];

export default function NewConversationScreen() {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);
    const bodyHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 0);

    /**
     * Creates the conversation and hands the first message to the thread.
     *
     * The composer has already composed the body (including any attachment note) and serialized
     * its mentions, so this takes the finished string rather than reaching into composer state —
     * which is what lets the two screens share one composer.
     */
    const submit = async (body: string, attached: CapturedAttachment | null = null) => {
        if (!body.trim() || busy) return;
        setBusy(true);
        setError(null);
        try {
            // Title from the first ~6 words of the prompt — of the READABLE prompt. `body` is the
            // wire format, so a message that opens with a mention would otherwise name the
            // conversation `@{"type":"agent","id":"55…` and show that in the thread header and the
            // conversation list. Same conversion the thread applies to message text.
            const title = MentionsToPlainText(body).split(/\s+/).slice(0, 6).join(' ');
            const conv = await CreateConversation(title);
            if (!conv) {
                setError('Could not create the conversation.');
                return;
            }
            // Stage the first message + attachment in process memory rather than URL query params
            // so external deep links can never trigger unconfirmed prompts or file uploads.
            SetPendingChatHandoff(conv.id, body, attached);
            router.replace({
                pathname: '/chat/[id]',
                params: {
                    id: conv.id,
                },
            });
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
            <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
                <View style={[styles.header, viewport.IsLandscape && styles.headerLandscape, headerHorizPad]}>
                    <Pressable hitSlop={8} style={styles.iconBtn} onPress={() => router.back()}>
                        <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                    </Pressable>
                    <Text style={styles.title}>New conversation</Text>
                    <View style={styles.iconBtn} />
                </View>

                <ScrollView
                    contentContainerStyle={[styles.content, bodyHorizPad]}
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                >
                    <View style={viewport.IsLandscape ? styles.landscapeInner : undefined}>
                    {/*
                      * The SAME empty state the chat thread renders, so starting a conversation
                      * looks identical wherever you start it — and so a host that replaces the
                      * `emptyState` slot changes both.
                      */}
                    <MJChatEmptyStateDefault
                        Greeting="Welcome to Conversations"
                        Subtext="Start a new conversation by typing a message below, or choose a suggested prompt to get started."
                        SuggestedPrompts={STARTER_PROMPTS}
                        OnPromptSelected={(p) => void submit(p)}
                    />
                    {error ? <Text style={styles.errorText}>{error}</Text> : null}
                    </View>
                </ScrollView>

                {/*
                  * The SAME composer the chat thread uses. This screen previously had its own plain
                  * TextInput — under copy that told the user to "address a specific agent with @",
                  * which did nothing here because the triggers lived only in the other copy.
                  */}
                <MJComposer
                    OnSend={(body, att) => void submit(body, att)}
                    Disabled={busy}
                    Placeholder="Ask anything — your agent will route it…"
                />
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    header: { height: 56, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.line2 },
    headerLandscape: { height: COMPACT_HEADER_HEIGHT_PX },
    iconBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
    title: { flex: 1, textAlign: 'center', fontSize: Type.body, fontWeight: Type.semibold, color: Colors.ink },
    content: { paddingBottom: 24 },
    landscapeInner: { width: '100%', maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX, alignSelf: 'center' },
    errorText: { color: Colors.danger, fontSize: 13, paddingHorizontal: 22, paddingTop: 10 },
});
