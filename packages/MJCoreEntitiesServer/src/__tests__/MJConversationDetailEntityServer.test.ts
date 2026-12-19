/**
 * Unit tests for MJConversationDetailEntityServer.ShouldFlagOriginalMessageChanged —
 * the edit-detection predicate behind the OriginalMessageChanged flag (the edit signal
 * for cross-turn conversation compaction, plans/agent-conversation-compaction.md §6).
 *
 * The predicate must fire ONLY for genuine message edits on existing records, and never
 * for the framework's own Message rewrites (new-row inserts, agent progress updates on
 * In-Progress rows, the finalization save that transitions Status alongside Message).
 *
 * Also checks that a server-side save or delete goes through the conversation's
 * permission check.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity, BaseEntityResult } from '@memberjunction/core';
import { MJConversationDetailEntity, ResourcePermissionEngine } from '@memberjunction/core-entities';
import { MJConversationDetailEntityServer } from '../custom/MJConversationDetailEntityServer.server';

type FieldStub = { Dirty: boolean; OldValue?: unknown } | undefined;

/** Minimal structural stand-in for the BaseEntity surface the predicate reads. */
function invokePredicate(opts: {
    isSaved: boolean;
    message: FieldStub;
    status?: FieldStub;
    statusValue?: string;
}): boolean {
    const stub = {
        IsSaved: opts.isSaved,
        Status: opts.statusValue ?? 'Complete',
        GetFieldByName(name: string): FieldStub {
            if (name === 'Message') return opts.message;
            if (name === 'Status') return opts.status ?? { Dirty: false };
            return undefined;
        },
    };
    return MJConversationDetailEntityServer.prototype.ShouldFlagOriginalMessageChanged.call(
        stub as unknown as MJConversationDetailEntityServer
    );
}

describe('MJConversationDetailEntityServer.ShouldFlagOriginalMessageChanged', () => {
    it('flags a genuine message edit on an existing, completed record', () => {
        expect(invokePredicate({
            isSaved: true,
            message: { Dirty: true, OldValue: 'original text' },
        })).toBe(true);
    });

    it('never flags new records (covers the agent-response placeholder INSERT)', () => {
        expect(invokePredicate({
            isSaved: false,
            message: { Dirty: true, OldValue: undefined },
        })).toBe(false);
    });

    it('never flags when Message is clean or has no prior value', () => {
        expect(invokePredicate({ isSaved: true, message: { Dirty: false, OldValue: 'x' } })).toBe(false);
        expect(invokePredicate({ isSaved: true, message: { Dirty: true, OldValue: undefined } })).toBe(false);
        expect(invokePredicate({ isSaved: true, message: undefined })).toBe(false);
    });

    it('never flags agent progress updates (Message rewrites while In-Progress)', () => {
        expect(invokePredicate({
            isSaved: true,
            message: { Dirty: true, OldValue: '⏳ Starting...' },
            statusValue: 'In-Progress',
        })).toBe(false);
    });

    it('never flags the finalization save (Message + Status transition together)', () => {
        expect(invokePredicate({
            isSaved: true,
            message: { Dirty: true, OldValue: 'progress text' },
            status: { Dirty: true, OldValue: 'In-Progress' },
            statusValue: 'Complete',
        })).toBe(false);
    });

    it('flags an edit to an Error-status message (only In-Progress is lifecycle-exempt)', () => {
        expect(invokePredicate({
            isSaved: true,
            message: { Dirty: true, OldValue: 'failed text' },
            statusValue: 'Error',
        })).toBe(true);
    });
});

const OWNER_ID = 'owner-user';
const OTHER_ID = 'other-user';

type DetailHarness = MJConversationDetailEntityServer & {
    results: BaseEntityResult[];
    OriginalMessageChanged: boolean;
};

/**
 * Builds a server-class instance on top of its real prototype chain, with only the
 * BaseEntity state the save path reads replaced by plain properties. The conversation
 * it belongs to is owned by OWNER_ID; `userID` is the user doing the save.
 */
function makeDetail(opts: { userID: string; isSaved?: boolean; messageEdited?: boolean }): DetailHarness {
    const detail = Object.create(MJConversationDetailEntityServer.prototype) as DetailHarness;
    const conversation = { UserID: OWNER_ID, Load: vi.fn().mockResolvedValue(true) };
    const provider = { ProviderType: 'Database', GetEntityObject: vi.fn().mockResolvedValue(conversation) };
    const messageField = { Dirty: !!opts.messageEdited, OldValue: opts.messageEdited ? 'original text' : undefined };
    const props: Record<string, unknown> = {
        results: [],
        ConversationID: 'conversation-1',
        Role: 'User',
        UserID: null,
        IsSaved: !!opts.isSaved,
        Status: 'Complete',
        OriginalMessageChanged: false,
        ContextCurrentUser: { ID: opts.userID },
        ProviderToUse: provider,
        Fields: [],
        GetFieldByName: (name: string) => (name === 'Message' ? messageField : { Dirty: false }),
    };
    for (const [key, value] of Object.entries(props)) {
        Object.defineProperty(detail, key, { value, writable: true, configurable: true });
    }
    Object.defineProperty(detail, 'LatestResult', { get: () => detail.results[detail.results.length - 1] });
    Object.defineProperty(detail, 'RegisterResultHistoryEntry', {
        value: (r: BaseEntityResult) => detail.results.push(r),
    });
    return detail;
}

describe('MJConversationDetailEntityServer conversation permission check', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(MJConversationDetailEntity.prototype, 'Delete').mockResolvedValue(true);
        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            GetUserAvailableResources: vi.fn().mockReturnValue([]),
        } as unknown as ResourcePermissionEngine);
    });

    it('refuses a new message from a user who does not own the conversation', async () => {
        const detail = makeDetail({ userID: OTHER_ID });

        expect(await detail.Save()).toBe(false);
        expect(detail.LatestResult?.Message).toBe('You do not have access to this conversation.');
        expect(BaseEntity.prototype.Save).not.toHaveBeenCalled();
    });

    it('refuses an edit from a user who does not own the conversation', async () => {
        const detail = makeDetail({ userID: OTHER_ID, isSaved: true, messageEdited: true });

        expect(await detail.Save()).toBe(false);
        expect(BaseEntity.prototype.Save).not.toHaveBeenCalled();
    });

    it('refuses a delete from a user who does not own the conversation', async () => {
        const detail = makeDetail({ userID: OTHER_ID, isSaved: true });

        expect(await detail.Delete()).toBe(false);
        expect(MJConversationDetailEntity.prototype.Delete).not.toHaveBeenCalled();
    });

    it("saves the conversation owner's new message", async () => {
        const detail = makeDetail({ userID: OWNER_ID });

        expect(await detail.Save()).toBe(true);
        expect(BaseEntity.prototype.Save).toHaveBeenCalledTimes(1);
    });

    it("still flags the owner's edit as changed when saving it", async () => {
        const detail = makeDetail({ userID: OWNER_ID, isSaved: true, messageEdited: true });

        expect(await detail.Save()).toBe(true);
        expect(detail.OriginalMessageChanged).toBe(true);
    });
});
