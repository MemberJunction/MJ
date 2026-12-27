import { MobileConversationsScreen } from '@/chat/MobileConversationsScreen';

/**
 * Conversation list route — renders {@link MobileConversationsScreen} with full tab chrome.
 */
export default function ConversationsScreen() {
    return <MobileConversationsScreen ShowHeader={true} ShowFooterNav={true} />;
}
