/**
 * Creating an MCP server connection or a file storage account also writes a grant giving the
 * creator full access. The record and the grant are saved together: when the grant cannot be
 * written the create fails, the transaction is rolled back, and the reason is on the entity.
 *
 * The generated base classes are replaced with stand-ins whose `Save()` records the write; the
 * provider is a stand-in with an entity transaction the tests can observe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, WellKnownUserSource } from '@memberjunction/core';

const log = vi.hoisted(() => [] as string[]);

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/core-entities', () => {
    class RecordStandIn {
        public ID = 'c1000000-0000-4000-8000-000000000001';
        public IsSaved = false;
        public ContextCurrentUser: unknown = undefined;
        public ProviderToUse: unknown = undefined;
        public TransactionGroup: unknown = null;
        public LatestResult: { Message: string; CompleteMessage: string } | undefined = undefined;
        public RegisterResultHistoryEntry(result: { Message: string }): void {
            this.LatestResult = { Message: result.Message, CompleteMessage: result.Message };
        }
        public async Save(): Promise<boolean> {
            log.push('record saved');
            return true;
        }
    }
    class PermissionStandIn {}
    return {
        MJMCPServerConnectionEntity: class extends RecordStandIn {},
        MJFileStorageAccountEntity: class extends RecordStandIn {},
        MJMCPServerConnectionPermissionEntity: PermissionStandIn,
        MJFileStorageAccountPermissionEntity: PermissionStandIn,
    };
});

import { MJMCPServerConnectionEntityServer } from '../custom/MJMCPServerConnectionEntityServer.server';
import { MJFileStorageAccountEntityServer } from '../custom/MJFileStorageAccountEntityServer.server';

const creator = new UserInfo(undefined, { ID: 'c2000000-0000-4000-8000-000000000001', Name: 'Creator', Type: 'User', UserRoles: [] });
const systemUser = new UserInfo(undefined, { ID: 'c2000000-0000-4000-8000-0000000000ff', Name: 'System', Type: 'Owner', UserRoles: [] });

/** The grant row the provider hands out; `SaveResult` decides whether its save succeeds. */
class GrantStandIn {
    public static SaveResult = true;
    public TransactionGroup: unknown = null;
    public LatestResult = { CompleteMessage: 'UserID: the grantee does not exist' };
    public Values: Record<string, unknown> = {};
    public NewRecord(): boolean {
        return true;
    }
    public async Save(): Promise<boolean> {
        log.push(GrantStandIn.SaveResult ? 'grant saved' : 'grant refused');
        return GrantStandIn.SaveResult;
    }
}

let grants: GrantStandIn[] = [];

function makeProvider() {
    return {
        Entities: [],
        SupportsEntityTransactions: true,
        BeginEntityTransaction: vi.fn(async () => ({
            IsNested: false,
            Commit: async () => { log.push('commit'); },
            Rollback: async () => { log.push('rollback'); },
        })),
        GetEntityObject: vi.fn(async () => {
            const grant = new GrantStandIn();
            grants.push(grant);
            return new Proxy(grant, {
                set(target, prop, value) {
                    if (prop in target) {
                        Reflect.set(target, prop, value);
                    } else {
                        target.Values[String(prop)] = value;
                    }
                    return true;
                },
            });
        }),
    };
}

type RecordUnderTest = { ContextCurrentUser: unknown; ProviderToUse: unknown; TransactionGroup: unknown; IsSaved: boolean; Save(): Promise<boolean>; LatestResult?: { Message: string } };

function makeRecord(kind: 'mcp' | 'storage', user: UserInfo): RecordUnderTest {
    const record = (kind === 'mcp' ? new MJMCPServerConnectionEntityServer() : new MJFileStorageAccountEntityServer()) as unknown as RecordUnderTest;
    record.ContextCurrentUser = user;
    record.ProviderToUse = makeProvider();
    return record;
}

beforeEach(() => {
    log.length = 0;
    grants = [];
    GrantStandIn.SaveResult = true;
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u === systemUser);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe.each([
    { Kind: 'mcp' as const, Label: 'MCP server connection', Flags: { CanExecute: true, CanModify: true, CanViewCredentials: true } },
    { Kind: 'storage' as const, Label: 'file storage account', Flags: { CanRead: true, CanWrite: true } },
])('creating a $Label', ({ Kind, Label, Flags }) => {
    it('saves the record and the creator grant in one transaction', async () => {
        const record = makeRecord(Kind, creator);

        expect(await record.Save()).toBe(true);
        expect(log).toEqual(['record saved', 'grant saved', 'commit']);
        expect(grants[0].Values).toMatchObject({ Type: 'User', UserID: creator.ID, RoleID: null, ...Flags });
    });

    it('fails the create and rolls it back when the creator grant cannot be saved', async () => {
        GrantStandIn.SaveResult = false;
        const record = makeRecord(Kind, creator);

        expect(await record.Save()).toBe(false);
        expect(log).toEqual(['record saved', 'grant refused', 'rollback']);
        expect(record.LatestResult?.Message).toContain(`The ${Label} was not created`);
        expect(record.LatestResult?.Message).toContain('UserID: the grantee does not exist');
    });

    it('queues the grant in the caller\'s transaction group', async () => {
        const group = { CancelPendingTransaction: vi.fn() };
        const record = makeRecord(Kind, creator);
        record.TransactionGroup = group;

        expect(await record.Save()).toBe(true);
        expect(grants[0].TransactionGroup).toBe(group);
    });

    it('takes the queued record back out of the group when the grant is refused', async () => {
        GrantStandIn.SaveResult = false;
        const group = { CancelPendingTransaction: vi.fn() };
        const record = makeRecord(Kind, creator);
        record.TransactionGroup = group;

        expect(await record.Save()).toBe(false);
        expect(group.CancelPendingTransaction).toHaveBeenCalledWith(record);
    });

    it('writes no grant for a record created by the system user', async () => {
        const record = makeRecord(Kind, systemUser);

        expect(await record.Save()).toBe(true);
        expect(log).toEqual(['record saved']);
        expect(grants).toEqual([]);
    });
});
