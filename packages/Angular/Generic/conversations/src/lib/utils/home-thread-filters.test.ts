import { describe, it, expect } from 'vitest';
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    type MJConversationDetailEntity,
} from '@memberjunction/core-entities';
import {
    ExtractSourceContextHint,
    FilterMessagesBySourceMode,
    HasInteractiveChatMessages,
    HasMixedMessageSources,
    HasProactiveMessages,
    ResolveMessageSourceBadge,
} from './home-thread-filters';

function makeMsg(
    id: string,
    sourceTypeId: string | null,
    message: string,
    sourceType?: string | null
): MJConversationDetailEntity {
    return {
        ID: id,
        SourceTypeID: sourceTypeId,
        SourceType: sourceType ?? null,
        Message: message,
    } as unknown as MJConversationDetailEntity;
}

describe('home-thread-filters', () => {
    const chatMsg = makeMsg('m-1', null, 'Hey Pepper, how is my morning looking?');
    const routineMsg = makeMsg('m-2', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.ROUTINE, 'Run routine "Morning Brief"');
    const wakeMsg = makeMsg('m-3', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE, '[AgentWake:inbox-triage] Resume workstream');
    const emailMsg = makeMsg('m-4', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL, 'From: alice@example.com\nSubject: Q4 numbers');
    const smsMsg = makeMsg('m-5', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS, 'Running 10 minutes late');

    const all = [chatMsg, routineMsg, wakeMsg, emailMsg, smsMsg];

    it('filters messages into all, chats-only, and proactive-only buckets', () => {
        expect(FilterMessagesBySourceMode(all, 'all').map((m) => m.ID)).toEqual(['m-1', 'm-2', 'm-3', 'm-4', 'm-5']);
        expect(FilterMessagesBySourceMode(all, 'chats').map((m) => m.ID)).toEqual(['m-1']);
        expect(FilterMessagesBySourceMode(all, 'proactive').map((m) => m.ID)).toEqual(['m-2', 'm-3', 'm-4', 'm-5']);
    });

    it('detects whether a thread has any proactive turns', () => {
        expect(HasProactiveMessages([chatMsg])).toBe(false);
        expect(HasProactiveMessages(all)).toBe(true);
    });

    it('detects interactive turns and mixed-source threads accurately', () => {
        expect(HasInteractiveChatMessages([])).toBe(false);
        expect(HasInteractiveChatMessages([routineMsg, wakeMsg])).toBe(false);
        expect(HasInteractiveChatMessages([chatMsg])).toBe(true);
        expect(HasInteractiveChatMessages(all)).toBe(true);

        expect(HasMixedMessageSources([])).toBe(false);
        expect(HasMixedMessageSources([chatMsg])).toBe(false);
        expect(HasMixedMessageSources([routineMsg, wakeMsg])).toBe(false);
        expect(HasMixedMessageSources([chatMsg, routineMsg])).toBe(true);
        expect(HasMixedMessageSources(all)).toBe(true);
    });

    it('resolves provenance badges with built-in icon/name fallback and context hints', () => {
        expect(ResolveMessageSourceBadge(chatMsg)).toBeNull();

        const wakeBadge = ResolveMessageSourceBadge(wakeMsg);
        expect(wakeBadge).toEqual({
            SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE,
            Name: 'Wake',
            IconClass: 'fa-solid fa-bell',
            ContextDetail: 'inbox-triage',
        });

        const emailBadge = ResolveMessageSourceBadge(emailMsg);
        expect(emailBadge).toEqual({
            SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL,
            Name: 'Email',
            IconClass: 'fa-solid fa-envelope',
            ContextDetail: 'alice@example.com',
        });

        const smsBadge = ResolveMessageSourceBadge(smsMsg);
        expect(smsBadge).toEqual({
            SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
            Name: 'SMS',
            IconClass: 'fa-solid fa-comment-sms',
            ContextDetail: null,
        });
    });

    it('extracts wake reason hints cleanly in linear time', () => {
        expect(ExtractSourceContextHint('Scheduled wake: Check PR #7139 CI status')).toBe('Check PR #7139 CI status');
        expect(ExtractSourceContextHint('')).toBeNull();
        expect(ExtractSourceContextHint(null)).toBeNull();
    });
});
