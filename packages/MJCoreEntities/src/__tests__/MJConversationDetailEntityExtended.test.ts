import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Owner gate on `MJ: Conversation Details`.
 *
 * Issue #4791: `currentUserMayWrite()` denies a non-owner correctly, but the old `RecordDenied()`
 * only mutated an EXISTING `LatestResult`. A brand-new record has none — nothing has been saved
 * yet — so the denial reason was silently dropped and every caller fell back to logging "unknown
 * error". These tests drive `Save()`/`Delete()` end to end and assert on `LatestResult`, the same
 * surface real callers read (see `data-access.md` → "BaseEntity Save/Delete Error Handling").
 */

const mocks = vi.hoisted(() => ({
    superSave: vi.fn(),
    superDelete: vi.fn(),
    logError: vi.fn(),
    getUserAvailableResources: vi.fn(),
    engineConfig: vi.fn(),
    loadAs: vi.fn(),
    getSystemUser: vi.fn(),
    systemUserID: 'server-1',
}));

/** `MJ: Resource Types.ID` for Conversations; grants under any other type must not count. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/core', () => {
    class BaseEntityResult {
        Success = false;
        Type: 'create' | 'update' | 'delete' = 'create';
        Message = '';
        Errors: unknown[] = [];
        StartedAt = new Date();
        EndedAt = new Date();
        get CompleteMessage(): string {
            return this.Message;
        }
    }
    return {
        BaseEntity: class {},
        BaseEntityResult,
        LogError: mocks.logError,
        WellKnownUserSource: {
            Instance: {
                GetSystemUser: mocks.getSystemUser,
                IsSystemUser: (user: { ID: string } | null | undefined) => !!user && user.ID === mocks.systemUserID,
            },
        },
    };
});

/** Shape of the mocked `BaseEntityResult` — mirrors the real class's public surface. */
type MockResultEntry = {
    Success: boolean;
    Type: 'create' | 'update' | 'delete';
    Message: string;
    CompleteMessage: string;
};

vi.mock('../generated/entity_subclasses', () => ({
    MJConversationDetailEntity: class {
        public ConversationID = 'conv-1';
        public Role: string | null = null;
        public UserID: string | null = null;
        public IsSaved = false;
        public ContextCurrentUser: { ID: string } | null = { ID: 'system-1' };
        public ProviderToUse: unknown = {
            ProviderType: 'Database',
            GetEntityObject: async (_name: string, user: { ID: string }) => ({
                UserID: 'anon-1',
                Load: async () => mocks.loadAs(user.ID),
            }),
        };
        public Fields: { Name: string; Dirty: boolean; OldValue?: unknown }[] = [];
        public TransactionGroup: unknown = null;
        public GetFieldByName(name: string) {
            return this.Fields.find((f) => f.Name.toLowerCase() === name.trim().toLowerCase()) ?? null;
        }

        public ResultHistory: MockResultEntry[] = [];
        public get LatestResult(): MockResultEntry | null {
            return this.ResultHistory[this.ResultHistory.length - 1] ?? null;
        }
        public RegisterResultHistoryEntry(r: MockResultEntry) {
            this.ResultHistory.push(r);
        }

        public async Save() {
            return mocks.superSave();
        }
        public async Delete() {
            return mocks.superDelete();
        }
    },
    MJConversationEntity: class {},
    MJResourcePermissionEntity: class {},
}));

vi.mock('../custom/ResourcePermissions/ResourcePermissionEngine', () => ({
    ResourcePermissionEngine: {
        GetProviderInstance: () => ({
            Config: mocks.engineConfig,
            GetUserAvailableResources: mocks.getUserAvailableResources,
        }),
    },
}));

type Harness = {
    ConversationID: string;
    Role: string | null;
    UserID: string | null;
    IsSaved: boolean;
    ContextCurrentUser: { ID: string } | null;
    Fields: { Name: string; Dirty: boolean; OldValue?: unknown }[];
    TransactionGroup: unknown;
    ResultHistory: MockResultEntry[];
    LatestResult: MockResultEntry | null;
    Save: () => Promise<boolean>;
    Delete: () => Promise<boolean>;
    CurrentUserMayWrite: () => Promise<boolean>;
};

async function makeEntity(): Promise<Harness> {
    const { MJConversationDetailEntityExtended } = await import('../custom/MJConversationDetailEntityExtended');
    // Constructed through a zero-arg alias — see MJDashboardEntityExtended.ownership.test.ts for
    // why: Vitest's typecheck pass statically resolves the real generated constructor's required
    // args, and a bare `new` against it fails typecheck as an unhandled source error even though
    // `vi.mock` replaces the module at runtime.
    const Ctor = MJConversationDetailEntityExtended as unknown as new () => Harness;
    return new Ctor();
}

describe('MJConversationDetailEntityExtended owner gate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.systemUserID = 'server-1';
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
        mocks.engineConfig.mockResolvedValue(undefined);
        mocks.getUserAvailableResources.mockReturnValue([]);
        mocks.loadAs.mockResolvedValue(true);
        mocks.getSystemUser.mockResolvedValue({ ID: 'server-1' });
    });

    it('records "You do not have access to this conversation." on a NEW record when a non-owner without a grant saves', async () => {
        const entity = await makeEntity();

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.LatestResult).not.toBeNull();
        expect(entity.LatestResult?.Success).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You do not have access to this conversation.');
        expect(entity.LatestResult?.Type).toBe('create');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('still lets the conversation owner save', async () => {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'anon-1' };

        const result = await entity.Save();

        expect(result).toBe(true);
        expect(entity.ResultHistory).toHaveLength(0);
    });

    it('records the denial on Delete too', async () => {
        const entity = await makeEntity();

        const result = await entity.Delete();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBeTruthy();
        expect(entity.LatestResult?.Type).toBe('delete');
    });

    it('appends a new entry rather than mutating an earlier successful one', async () => {
        const entity = await makeEntity();
        entity.ResultHistory.push({
            Success: true,
            Type: 'create',
            Message: 'earlier',
            CompleteMessage: 'earlier',
        });
        entity.IsSaved = true;

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.ResultHistory).toHaveLength(2);
        expect(entity.ResultHistory[0].Success).toBe(true);
        expect(entity.ResultHistory[0].Message).toBe('earlier');
        expect(entity.LatestResult?.Type).toBe('update');
    });

    it('fails closed and logs the operation, conversation and user when the permission check throws', async () => {
        mocks.engineConfig.mockRejectedValue(new Error('engine offline'));
        const entity = await makeEntity();

        const result = await entity.Delete();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('Unable to verify conversation permissions.');
        expect(mocks.logError).toHaveBeenCalledTimes(1);
        expect(mocks.logError).toHaveBeenCalledWith(
            'MJConversationDetailEntityExtended.currentUserMayWrite failed (delete on conversation conv-1, user system-1): engine offline'
        );
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });

    it('records the rating-field denial message for a non-owner', async () => {
        const entity = await makeEntity();
        entity.Fields = [{ Name: 'UserRating', Dirty: true }];

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe(
            'Only the conversation owner can set or change the rating and feedback on this message.'
        );
    });

    it('refuses a caller who cannot load the conversation when it exists', async () => {
        mocks.loadAs.mockImplementation(async (userId: string) => userId === 'server-1');
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'user-2' };

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You do not have access to this conversation.');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('leaves a save whose conversation is missing to the base save', async () => {
        mocks.loadAs.mockResolvedValue(false);
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'user-2' };

        const result = await entity.Save();

        expect(result).toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });


    it('refuses moving a saved message to another conversation, even for the owner', async () => {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'anon-1' };
        entity.IsSaved = true;
        entity.Fields = [{ Name: 'ConversationID', Dirty: true }];

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('A message cannot be moved to another conversation.');
        expect(entity.LatestResult?.Type).toBe('update');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('still lets the owner set the conversation on a new message', async () => {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'anon-1' };
        entity.Fields = [{ Name: 'ConversationID', Dirty: true }];

        expect(await entity.Save()).toBe(true);
    });

    it.each(['ID', 'conversationid ', 'UserRating', 'UserFeedback'])(
        'refuses a save whose %s comes from a transaction variable',
        async (fieldName) => {
            const entity = await makeEntity();
            entity.ContextCurrentUser = { ID: 'anon-1' };
            entity.Fields = [
                { Name: 'ID', Dirty: false },
                { Name: 'ConversationID', Dirty: false },
                { Name: 'UserRating', Dirty: false },
                { Name: 'UserFeedback', Dirty: false },
            ];
            entity.TransactionGroup = { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: fieldName }] };

            const result = await entity.Save();

            expect(result).toBe(false);
            expect(entity.LatestResult?.CompleteMessage).toBe(
                'A conversation message cannot take its values from a transaction variable.'
            );
            expect(mocks.superSave).not.toHaveBeenCalled();
        }
    );

    it('allows a transaction variable on other fields or other items', async () => {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'anon-1' };
        entity.Fields = [{ Name: 'HiddenToUser', Dirty: false }, { Name: 'ConversationID', Dirty: false }];
        entity.TransactionGroup = {
            Variables: [
                { EntityObject: entity, Type: 'Use', FieldName: 'HiddenToUser' },
                { EntityObject: entity, Type: 'Define', FieldName: 'ConversationID' },
                { EntityObject: {}, Type: 'Use', FieldName: 'ConversationID' },
            ],
        };

        expect(await entity.Save()).toBe(true);
    });

    describe('CurrentUserMayWrite', () => {
        it('allows the conversation owner, without saving', async () => {
            const entity = await makeEntity();
            entity.IsSaved = true;
            entity.ContextCurrentUser = { ID: 'anon-1' };

            expect(await entity.CurrentUserMayWrite()).toBe(true);
            expect(mocks.superSave).not.toHaveBeenCalled();
        });

        it('refuses a non-owner without a grant, without saving', async () => {
            const entity = await makeEntity();
            entity.IsSaved = true;
            entity.ContextCurrentUser = { ID: 'other-1' };

            expect(await entity.CurrentUserMayWrite()).toBe(false);
            expect(entity.LatestResult?.CompleteMessage).toBe('You do not have access to this conversation.');
            expect(mocks.superSave).not.toHaveBeenCalled();
        });

        it('allows a non-owner with an Edit grant', async () => {
            const entity = await makeEntity();
            entity.IsSaved = true;
            entity.ContextCurrentUser = { ID: 'other-1' };
            mocks.getUserAvailableResources.mockReturnValue([{ ResourceRecordID: 'conv-1', PermissionLevel: 'Edit' }]);

            expect(await entity.CurrentUserMayWrite()).toBe(true);
        });

        it('refuses a non-owner with a View grant', async () => {
            const entity = await makeEntity();
            entity.IsSaved = true;
            entity.ContextCurrentUser = { ID: 'other-1' };
            mocks.getUserAvailableResources.mockReturnValue([{ ResourceRecordID: 'conv-1', PermissionLevel: 'View' }]);

            expect(await entity.CurrentUserMayWrite()).toBe(false);
        });
    });
});

describe("MJConversationDetailEntityExtended: who a person's message is from", () => {
    const OWNER = 'anon-1';
    const GRANTEE = 'grantee-1';
    const SYSTEM = 'system-lookup';

    /** An Edit grant on `recordID`, answered only for the Conversations resource type, as the engine does. */
    function grantOn(recordID: string): void {
        mocks.getUserAvailableResources.mockImplementation((_user: unknown, resourceTypeID: string) =>
            resourceTypeID === CONVERSATIONS_RESOURCE_TYPE_ID ? [{ ResourceRecordID: recordID, PermissionLevel: 'Edit' }] : []
        );
    }

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
        mocks.engineConfig.mockResolvedValue(undefined);
        grantOn('conv-1');
        mocks.loadAs.mockReturnValue(true);
        mocks.systemUserID = SYSTEM;
        mocks.getSystemUser.mockResolvedValue({ ID: SYSTEM });
    });

    /** A person's message saved or deleted by `by`; saved ones carry `author` as the stored UserID. */
    async function message(by: string, opts: { saved?: boolean; author?: string | null; role?: string } = {}): Promise<Harness> {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: by };
        entity.Role = opts.role ?? 'User';
        entity.IsSaved = opts.saved ?? false;
        entity.UserID = opts.author ?? null;
        entity.Fields = [
            { Name: 'UserID', Dirty: false, OldValue: opts.saved ? opts.author ?? null : null },
            { Name: 'Role', Dirty: false, OldValue: opts.saved ? entity.Role : null },
            { Name: 'Message', Dirty: false, OldValue: 'before' },
        ];
        return entity;
    }
    const dirty = (entity: Harness, name: string) => {
        const field = entity.Fields.find((f) => f.Name === name);
        if (!field) throw new Error(`no field ${name}`);
        field.Dirty = true;
    };

    it('refuses a new message that names another person as its author', async () => {
        const entity = await message(GRANTEE, { author: OWNER });

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You can post a message only as yourself.');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it("fills in a grantee's own ID on a new message with no author", async () => {
        const entity = await message(GRANTEE);

        expect(await entity.Save()).toBe(true);
        expect(entity.UserID).toBe(GRANTEE);
    });

    it("leaves the owner's new message with no author", async () => {
        const entity = await message(OWNER);

        expect(await entity.Save()).toBe(true);
        expect(entity.UserID).toBeNull();
    });

    it('applies the same rules to a role spelled in another case or with spaces', async () => {
        const entity = await message(GRANTEE, { author: OWNER, role: ' user ' });

        expect(await entity.Save()).toBe(false);
    });

    it("puts back the caller's UserID when the save itself fails", async () => {
        mocks.superSave.mockResolvedValue(false);
        const entity = await message(GRANTEE);

        expect(await entity.Save()).toBe(false);
        expect(entity.UserID).toBeNull();
    });

    it("refuses a grantee changing the owner's message", async () => {
        const entity = await message(GRANTEE, { saved: true, author: null });
        dirty(entity, 'Message');

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('Only the person who wrote this message can change it.');
    });

    it("refuses the owner changing a grantee's message", async () => {
        const entity = await message(OWNER, { saved: true, author: GRANTEE });
        dirty(entity, 'Message');

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('Only the person who wrote this message can change it.');
    });

    it('lets the author change their own message, and the owner one with no author', async () => {
        const grantee = await message(GRANTEE, { saved: true, author: GRANTEE });
        dirty(grantee, 'Message');
        expect(await grantee.Save()).toBe(true);

        const owner = await message(OWNER, { saved: true, author: null });
        dirty(owner, 'Message');
        expect(await owner.Save()).toBe(true);
    });

    it('refuses the author handing their message to someone else', async () => {
        const entity = await message(GRANTEE, { saved: true, author: GRANTEE });
        entity.UserID = OWNER;
        dirty(entity, 'UserID');

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You can post a message only as yourself.');
    });

    it("refuses a role change to or from User, even by the owner", async () => {
        const fromUser = await message(OWNER, { saved: true, author: null });
        fromUser.Role = 'AI';
        dirty(fromUser, 'Role');
        expect(await fromUser.Save()).toBe(false);
        expect(fromUser.LatestResult?.CompleteMessage).toBe("A message's role cannot be changed.");

        const toUser = await message(OWNER, { saved: true, role: 'AI' });
        toUser.Role = 'User';
        dirty(toUser, 'Role');
        expect(await toUser.Save()).toBe(false);
    });

    it("leaves fields outside the authored ones, and agent replies, to the conversation rules", async () => {
        const reply = await message(GRANTEE, { saved: true, role: 'AI' });
        dirty(reply, 'Message');
        expect(await reply.Save()).toBe(true);

        const hidden = await message(GRANTEE, { saved: true, author: null });
        hidden.Fields.push({ Name: 'HiddenToUser', Dirty: true });
        expect(await hidden.Save()).toBe(true);
    });

    it("lets only the author or the conversation's owner delete a person's message", async () => {
        expect(await (await message(GRANTEE, { saved: true, author: null })).Delete()).toBe(false);
        expect(await (await message(GRANTEE, { saved: true, author: GRANTEE })).Delete()).toBe(true);
        expect(await (await message(OWNER, { saved: true, author: GRANTEE })).Delete()).toBe(true);
    });

    it('refuses a transaction variable on an authored field for a person, but not for the system user', async () => {
        const person = await message(GRANTEE);
        person.TransactionGroup = { Variables: [{ EntityObject: person, Type: 'Use', FieldName: 'Message' }] };
        expect(await person.Save()).toBe(false);
        expect(person.LatestResult?.CompleteMessage).toBe(
            'A conversation message cannot take its values from a transaction variable.'
        );

        const system = await message(SYSTEM);
        system.TransactionGroup = { Variables: [{ EntityObject: system, Type: 'Use', FieldName: 'Message' }] };
        expect(await system.Save()).toBe(true);
    });

    it('lets the system user write on behalf of a person, given access to the conversation', async () => {
        const entity = await message(SYSTEM, { author: OWNER });

        expect(await entity.Save()).toBe(true);
        expect(entity.UserID).toBe(OWNER);
    });

    it('still needs the system user to have access to the conversation', async () => {
        mocks.getUserAvailableResources.mockReturnValue([]);
        const entity = await message(SYSTEM, { author: OWNER });

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You do not have access to this conversation.');
    });

    it('counts only a grant on this conversation', async () => {
        grantOn('conv-2');
        const entity = await message(GRANTEE);

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You do not have access to this conversation.');
    });

    it('lets the owner post naming themself, as the chat input does', async () => {
        const entity = await message(OWNER, { author: OWNER.toUpperCase() });

        expect(await entity.Save()).toBe(true);
        expect(entity.UserID).toBe(OWNER.toUpperCase());
    });

    it("refuses the owner handing a message with no author to someone else", async () => {
        const entity = await message(OWNER, { saved: true, author: null });
        entity.UserID = GRANTEE;
        dirty(entity, 'UserID');

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You can post a message only as yourself.');
    });

    it('refuses the author clearing who wrote their message', async () => {
        const entity = await message(GRANTEE, { saved: true, author: GRANTEE });
        entity.UserID = null;
        dirty(entity, 'UserID');

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You can post a message only as yourself.');
    });

    it.each(['ArtifactID', 'ArtifactVersionID', 'MediaType', 'ParentID'])(
        "refuses a grantee changing %s on the owner's message",
        async (fieldName) => {
            const entity = await message(GRANTEE, { saved: true, author: null });
            entity.Fields.push({ Name: fieldName, Dirty: true });

            expect(await entity.Save()).toBe(false);
            expect(entity.LatestResult?.CompleteMessage).toBe('Only the person who wrote this message can change it.');
        }
    );

    it('applies the same rules when the conversation does not load and does not exist', async () => {
        mocks.loadAs.mockReturnValue(false);

        const named = await message(GRANTEE, { author: OWNER });
        expect(await named.Save()).toBe(false);
        expect(named.LatestResult?.CompleteMessage).toBe('You can post a message only as yourself.');

        const unnamed = await message(GRANTEE);
        expect(await unnamed.Save()).toBe(true);
        expect(unnamed.UserID).toBe(GRANTEE);
    });
});
