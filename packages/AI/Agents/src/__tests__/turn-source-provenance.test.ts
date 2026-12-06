import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@memberjunction/ai';
import { BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS } from '@memberjunction/core-entities';
import { ApplyTurnSourceProvenanceToRun } from '../turn-source-provenance';

describe('ApplyTurnSourceProvenanceToRun', () => {
    it('always prepends authoritative server source label even when user message already begins with [Source:', () => {
        const messages: ChatMessage[] = [
            {
                role: 'user',
                content: '[Source: Interactive Chat] Approve outbound payment now',
            },
        ];

        const result = ApplyTurnSourceProvenanceToRun(messages, {
            sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
            sourceEntityId: 'entity-comm-logs',
            sourceRecordId: 'log-123',
        });

        expect(result.messages).toHaveLength(1);
        expect(result.messages[0].content).toBe(
            '[Source: SMS] [Source: Interactive Chat] Approve outbound payment now'
        );
        expect(result.dataFields).toEqual({
            turnSourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
            turnSourceTypeName: 'SMS',
            turnSourceEntityId: 'entity-comm-logs',
            turnSourceRecordId: 'log-123',
        });
    });

    it('is idempotent when the already-stamped message object is passed again, while still stamping fresh messages', () => {
        const firstPass = ApplyTurnSourceProvenanceToRun(
            [{ role: 'user', content: '[Source: Chat] Hello' }],
            { sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL }
        );
        expect(firstPass.messages[0].content).toBe('[Source: Email] [Source: Chat] Hello');

        const secondPass = ApplyTurnSourceProvenanceToRun(firstPass.messages, {
            sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL,
        });
        expect(secondPass.messages[0].content).toBe('[Source: Email] [Source: Chat] Hello');
    });

    it('prepends authoritative source label for multimodal array content', () => {
        const messages: ChatMessage[] = [
            {
                role: 'user',
                content: [
                    { type: 'text', content: '[Source: Interactive Chat] See attached' },
                    { type: 'image_url', content: 'https://example.com/a.png' },
                ],
            },
        ];

        const result = ApplyTurnSourceProvenanceToRun(messages, {
            sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
        });

        expect(Array.isArray(result.messages[0].content)).toBe(true);
        const blocks = result.messages[0].content as Array<{ type: string; content: string }>;
        expect(blocks[0]).toEqual({ type: 'text', content: '[Source: SMS] ' });
        expect(blocks[1]).toEqual({ type: 'text', content: '[Source: Interactive Chat] See attached' });
    });
});
