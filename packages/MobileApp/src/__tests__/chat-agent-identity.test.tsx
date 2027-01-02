import { createRequire } from 'node:module';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import ChatThreadScreen from '../../app/(tabs)/(chats)/chat/[id]';
import { AgentAvatar } from '@/components/AgentAvatar';
import { AdaptAgentRef } from '@/data/adapt';

const pepper = vi.hoisted(() => ({
    id: 'pepper', name: 'Pepper', LogoURL: 'https://example.org/pepper.png', IconClass: 'fa-solid fa-robot',
}));

vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ id: 'new-chat' }), router: {} }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', Path: 'Path', Circle: 'Circle', Rect: 'Rect', Polyline: 'Polyline' }));
vi.mock('@/providers/mj-provider', () => ({ UseMJ: () => ({}) }));
vi.mock('@/data/services/attachments', () => ({}));
vi.mock('@/data/services/attachment-upload-service', () => ({}));
vi.mock('@/data/preferences', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/data/preferences')>();
    return {
        ...actual,
        GetDefaultAgentId: () => undefined,
        GetDefaultAgentName: () => undefined,
    };
});
vi.mock('@/data/pending-chat-handoff', () => ({ ConsumePendingChatHandoff: () => ({ Prompt: 'Hello', Attachment: null }) }));
vi.mock('@/hooks/useConversations', () => ({
    useConversation: () => ({ Data: { Conversation: { ID: 'new-chat', Name: 'Hello' }, Messages: [], Artifacts: [] } }),
    useConversations: () => ({}),
}));
vi.mock('@/hooks/useConversationStreaming', () => ({
    UseConversationStreaming: () => ({ ProgressMessage: 'Pepper is thinking…', StreamedText: 'Hello' }),
}));
vi.mock('@/data/services/agents', () => ({
    GetCachedTargetAgent: () => null,
    GetThinkingAgent: () => null,
    ResolveTargetAgent: async () => pepper,
    SendMessage: () => new Promise(() => {}),
}));
vi.mock('@/chat/composer/MJComposer', () => ({ MJComposer: 'Composer' }));
vi.mock('@/chat/progress/AgentProgressCard', () => ({ AgentProgressCard: 'Progress' }));
vi.mock('@/chat/realtime/RealtimeSessionCard', () => ({ MJRealtimeSessionCard: 'Session' }));
vi.mock('@/chat/artifacts/ArtifactMessageCard', () => ({ ArtifactMessageCard: 'Artifact' }));
vi.mock('@/chat/commands/ActionableCommandsBar', () => ({ ActionableCommandsBar: 'Commands' }));
vi.mock('@/artifacts/MobileArtifactViewer', () => ({ MobileArtifactViewerModal: 'Viewer' }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'Markdown' }));

// Use Expo Router's renderer, matching the other native component suites.
interface RenderTree {
    root: {
        findAllByType(type: 'Image'): { props: { source: { uri: string } } }[];
        findAllByType(type: string): { children: string[] }[];
        findByType(type: string): { props: { onError(): void } };
    };
    update(element: ReactElement): void;
    unmount(): void;
}
const local = createRequire(import.meta.url);
const router = createRequire(local.resolve('expo-router/package.json'));
const testing = createRequire(router.resolve('@testing-library/react-native/package.json'));
const { create, act } = testing('react-test-renderer') as {
    create(element: ReactElement): RenderTree;
    act(callback: () => void): Promise<void>;
};

describe('mobile chat agent identity', () => {
    it('shows Pepper in the header and live reply before the first detail exists', async () => {
        let tree!: RenderTree;
        await act(() => { tree = create(<ChatThreadScreen />); });
        const labels = tree.root.findAllByType('Text').map(node => node.children.join(''));
        expect(labels).toContain('Pepper · 0 messages');
        expect(labels).toContain('Pepper');
        expect(labels).toContain('Live');
        expect(labels.join(' ')).not.toMatch(/Assistant|No agent yet/);
        expect(tree.root.findAllByType('Image').map(node => node.props.source.uri)).toEqual([pepper.LogoURL, pepper.LogoURL]);
        await act(() => tree.unmount());
    });

    it('falls back to an icon on load failure and an initial for unsafe or missing logos', async () => {
        const agent = AdaptAgentRef(pepper.id, pepper.name, undefined, pepper);
        let tree!: RenderTree;
        await act(() => { tree = create(<AgentAvatar agent={agent} size={26} />); });
        expect(tree.root.findAllByType('Image')).toHaveLength(1);
        await act(() => tree.root.findByType('Image').props.onError());
        expect(tree.root.findAllByType('Image')).toHaveLength(0);
        expect(tree.root.findAllByType('Svg')).toHaveLength(1);
        for (const LogoURL of [null, 'http://example.org/unsafe.png', 'file:///tmp/logo.png']) {
            await act(() => tree.update(<AgentAvatar agent={{ ...agent, LogoURL, IconClass: null }} size={26} />));
            expect(tree.root.findAllByType('Image')).toHaveLength(0);
            expect(tree.root.findAllByType('Text')[0].children).toEqual(['P']);
        }
        await act(() => tree.update(<AgentAvatar agent={{ ...agent, LogoURL: 'data:image/png;base64,iVBORw0KGgo=' }} size={26} />));
        expect(tree.root.findAllByType('Image')).toHaveLength(1);
        await act(() => tree.unmount());
    });
});
