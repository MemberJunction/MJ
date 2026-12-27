import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
    ClearPendingChatHandoff,
    ConsumePendingChatHandoff,
    SetPendingChatHandoff,
} from '@/data/pending-chat-handoff';

beforeEach(() => {
    ClearPendingChatHandoff();
});

describe('pending-chat-handoff (in-memory one-time handoff)', () => {
    it('consumes a matching conversation handoff exactly once (case-insensitive UUID match)', () => {
        const convId = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
        SetPendingChatHandoff(convId, 'Hello agent', null);

        expect(ConsumePendingChatHandoff('11111111-2222-3333-4444-555555555555')).toBeNull();

        const first = ConsumePendingChatHandoff(convId.toLowerCase());
        expect(first).toEqual({
            ConversationId: convId,
            Prompt: 'Hello agent',
            Attachment: null,
        });

        expect(ConsumePendingChatHandoff(convId)).toBeNull();
    });

    it('clears staged handoff on ClearPendingChatHandoff()', () => {
        const convId = '11111111-2222-3333-4444-555555555555';
        SetPendingChatHandoff(convId, 'Draft message', null);
        ClearPendingChatHandoff();
        expect(ConsumePendingChatHandoff(convId)).toBeNull();
    });

    it('keeps autosendAttachment out of URL query params and gates /devchat behind __DEV__', () => {
        const appDir = join(__dirname, '..', '..', 'app');
        const chatSource = readFileSync(join(appDir, '(tabs)', '(chats)', 'chat', '[id].tsx'), 'utf8');
        const newConvSource = readFileSync(join(appDir, 'new-conversation.tsx'), 'utf8');
        const devChatSource = readFileSync(join(appDir, 'devchat.tsx'), 'utf8');

        expect(chatSource).not.toContain('autosendAttachment');
        expect(chatSource).toContain('ConsumePendingChatHandoff');
        expect(newConvSource).not.toContain('autosendAttachment');
        expect(newConvSource).toContain('SetPendingChatHandoff');
        expect(devChatSource).toContain('__DEV__');
        expect(devChatSource).toContain('<Redirect href="/" />');
    });
});
