import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Conversation permission check on `MJ: Conversation Details`.
 *
 * Drives `Save()`/`Delete()` end to end and asserts on `LatestResult`, the surface callers
 * read to learn why a write was refused.
 */

const mocks = vi.hoisted(() => ({
    superSave: vi.fn(),
    superDelete: vi.fn(),
    logError: vi.fn(),
    getUserAvailableResources: vi.fn(),
    engineConfig: vi.fn(),
    loadAs: vi.fn(),
    systemUserLookup: vi.fn(),
}));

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
    return { BaseEntity: class {}, BaseEntityResult, LogError: mocks.logError, GetSystemUserLookup: () => mocks.systemUserLookup };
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
        public IsSaved = false;
        public ContextCurrentUser: { ID: string } | null = { ID: 'system-1' };
        public ProviderToUse: unknown = {
            ProviderType: 'Database',
            GetEntityObject: async (_name: string, user: { ID: string }) => ({
                UserID: 'anon-1',
                Load: async () => mocks.loadAs(user.ID),
            }),
        };
        public Fields: { Name: string; Dirty: boolean }[] = [];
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
    IsSaved: boolean;
    ContextCurrentUser: { ID: string } | null;
    Fields: { Name: string; Dirty: boolean }[];
    TransactionGroup: unknown;
    ResultHistory: MockResultEntry[];
    LatestResult: MockResultEntry | null;
    Save: () => Promise<boolean>;
    Delete: () => Promise<boolean>;
};

async function makeEntity(): Promise<Harness> {
    const { MJConversationDetailEntityExtended } = await import('../custom/MJConversationDetailEntityExtended');
    // Constructed through a zero-arg alias: the real generated constructor takes arguments,
    // but `vi.mock` replaces the module at runtime.
    const Ctor = MJConversationDetailEntityExtended as unknown as new () => Harness;
    return new Ctor();
}

describe('MJConversationDetailEntityExtended conversation permission check', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
        mocks.engineConfig.mockResolvedValue(undefined);
        mocks.getUserAvailableResources.mockReturnValue([]);
        mocks.loadAs.mockReturnValue(true);
        mocks.systemUserLookup.mockReturnValue({ ID: 'system-lookup' });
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

    it('records the rating-field denial message for a non-owner', async () => {
        const entity = await makeEntity();
        entity.Fields = [{ Name: 'UserRating', Dirty: true }];

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe(
            'Only the conversation owner can set or change the rating and feedback on this message.'
        );
    });

    it('refuses a save to a conversation the user cannot read but that exists', async () => {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'other-1' };
        mocks.loadAs.mockImplementation((userId: string) => userId === 'system-lookup');

        const result = await entity.Save();

        expect(result).toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toBe('You do not have access to this conversation.');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('leaves a save to a missing conversation to the database', async () => {
        const entity = await makeEntity();
        entity.ContextCurrentUser = { ID: 'other-1' };
        mocks.loadAs.mockReturnValue(false);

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
        entity.Fields = [{ Name: 'Message', Dirty: false }, { Name: 'ConversationID', Dirty: false }];
        entity.TransactionGroup = {
            Variables: [
                { EntityObject: entity, Type: 'Use', FieldName: 'Message' },
                { EntityObject: entity, Type: 'Define', FieldName: 'ConversationID' },
                { EntityObject: {}, Type: 'Use', FieldName: 'ConversationID' },
            ],
        };

        expect(await entity.Save()).toBe(true);
    });
});
