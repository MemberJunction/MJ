/**
 * Unit tests verifying A19 compliance for `ExecuteArtifactCommentTool`:
 * - When `context.agentName` is set (`Role === 'AI'`), `MarkServerAuthoredReply()` is called BEFORE `Save()`
 *   on both `reply_comment` and `resolve_comment` resolution notes.
 * - When `context.agentName` is unset (`Role === 'User'`), `MarkServerAuthoredReply()` is NOT called.
 * - When saving a resolution note fails in `resolve_comment`, the tool returns failure and does not
 *   call `SetConversationResolved`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    ConversationEngine,
} from '@memberjunction/core-entities';
import { ExecuteArtifactCommentTool } from '../artifact-tools/artifact-comment-suggestion-helper';

interface RecordedDetail {
    ID: string;
    ConversationID: string;
    UserID: string;
    Role: string;
    Message: string;
    LatestResult: { CompleteMessage?: string; Message?: string } | null;
    CallOrder: string[];
    MarkedBeforeSave: boolean;
    NewRecord: ReturnType<typeof vi.fn>;
    MarkServerAuthoredReply: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
}

function makeFakeDetail(saveResult = true, errorMessage?: string): RecordedDetail {
    const callOrder: string[] = [];
    let marked = false;
    const detail: RecordedDetail = {
        ID: 'detail-1',
        ConversationID: '',
        UserID: '',
        Role: '',
        Message: '',
        LatestResult: errorMessage ? { CompleteMessage: errorMessage } : null,
        CallOrder: callOrder,
        MarkedBeforeSave: false,
        NewRecord: vi.fn(() => {
            callOrder.push('NewRecord');
        }),
        MarkServerAuthoredReply: vi.fn(() => {
            marked = true;
            callOrder.push('MarkServerAuthoredReply');
        }),
        Save: vi.fn(async () => {
            detail.MarkedBeforeSave = marked;
            callOrder.push('Save');
            return saveResult;
        }),
    };
    return detail;
}

const USER = { ID: 'user-1', Name: 'Alice' } as unknown as UserInfo;
const THREAD = { ID: 'thread-1', UserID: 'user-1' };

function makeProvider(detail: RecordedDetail): IMetadataProvider {
    return {
        EntityByName: vi.fn((name: string) => (name === 'MJ: Artifacts' ? { ID: 'ent-artifacts' } : undefined)),
        GetEntityObject: vi.fn(async () => detail),
    } as unknown as IMetadataProvider;
}

describe('ExecuteArtifactCommentTool — A19 MarkServerAuthoredReply', () => {
    let setResolvedSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
        } as never);
        vi.spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations').mockResolvedValue([THREAD] as never);
        setResolvedSpy = vi
            .spyOn(ConversationEngine.Instance, 'SetConversationResolved')
            .mockResolvedValue(THREAD as never);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('reply_comment marks the detail as server-authored BEFORE Save when agentName is set', async () => {
        const detail = makeFakeDetail(true);
        const result = await ExecuteArtifactCommentTool({
            toolName: 'reply_comment',
            domain: 'document',
            input: { threadId: 'thread-1', body: 'Updated paragraph 2.' },
            context: {
                artifactId: 'art-1',
                contextUser: USER,
                provider: makeProvider(detail),
                agentName: 'Editorial Agent',
            },
        });

        expect(result.success).toBe(true);
        expect(detail.Role).toBe('AI');
        expect(detail.MarkServerAuthoredReply).toHaveBeenCalledTimes(1);
        expect(detail.MarkedBeforeSave).toBe(true);
        expect(detail.CallOrder).toEqual(['NewRecord', 'MarkServerAuthoredReply', 'Save']);
        expect(detail.Message).toBe('Updated paragraph 2.');
    });

    it('reply_comment does NOT call MarkServerAuthoredReply when agentName is unset (User role)', async () => {
        const detail = makeFakeDetail(true);
        const result = await ExecuteArtifactCommentTool({
            toolName: 'reply_comment',
            domain: 'document',
            input: { threadId: 'thread-1', body: 'Looks good to me.' },
            context: {
                artifactId: 'art-1',
                contextUser: USER,
                provider: makeProvider(detail),
            },
        });

        expect(result.success).toBe(true);
        expect(detail.Role).toBe('User');
        expect(detail.MarkServerAuthoredReply).not.toHaveBeenCalled();
        expect(detail.MarkedBeforeSave).toBe(false);
        expect(detail.CallOrder).toEqual(['NewRecord', 'Save']);
    });

    it('resolve_comment marks the resolution note as server-authored BEFORE Save when agentName is set', async () => {
        const detail = makeFakeDetail(true);
        const result = await ExecuteArtifactCommentTool({
            toolName: 'resolve_comment',
            domain: 'document',
            input: { threadId: 'thread-1', resolved: true, resolutionNote: 'Applied requested edit.' },
            context: {
                artifactId: 'art-1',
                contextUser: USER,
                provider: makeProvider(detail),
                agentName: 'Editorial Agent',
            },
        });

        expect(result.success).toBe(true);
        expect(detail.Role).toBe('AI');
        expect(detail.MarkServerAuthoredReply).toHaveBeenCalledTimes(1);
        expect(detail.MarkedBeforeSave).toBe(true);
        expect(detail.CallOrder).toEqual(['NewRecord', 'MarkServerAuthoredReply', 'Save']);
        expect(setResolvedSpy).toHaveBeenCalledWith('thread-1', true, USER, expect.anything());
    });

    it('resolve_comment does NOT call MarkServerAuthoredReply for a User resolution note', async () => {
        const detail = makeFakeDetail(true);
        const result = await ExecuteArtifactCommentTool({
            toolName: 'resolve_comment',
            domain: 'document',
            input: { threadId: 'thread-1', resolved: true, resolutionNote: 'Resolved manually.' },
            context: {
                artifactId: 'art-1',
                contextUser: USER,
                provider: makeProvider(detail),
            },
        });

        expect(result.success).toBe(true);
        expect(detail.Role).toBe('User');
        expect(detail.MarkServerAuthoredReply).not.toHaveBeenCalled();
        expect(detail.MarkedBeforeSave).toBe(false);
        expect(setResolvedSpy).toHaveBeenCalledWith('thread-1', true, USER, expect.anything());
    });

    it('resolve_comment returns failure and skips SetConversationResolved when note save fails', async () => {
        const detail = makeFakeDetail(false, 'Gate rejected reply');
        const result = await ExecuteArtifactCommentTool({
            toolName: 'resolve_comment',
            domain: 'document',
            input: { threadId: 'thread-1', resolved: true, resolutionNote: 'Note that fails' },
            context: {
                artifactId: 'art-1',
                contextUser: USER,
                provider: makeProvider(detail),
                agentName: 'Editorial Agent',
            },
        });

        expect(result.success).toBe(false);
        expect(result.errorMessage).toBe('Gate rejected reply');
        expect(setResolvedSpy).not.toHaveBeenCalled();
    });
});
