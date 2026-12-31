/**
 * Deleting a file storage account or an AI skill also deletes the permission rows that reference
 * it, in one transaction. The foreign keys from those rows do not cascade, so without this a
 * record carrying any grant could not be deleted — not by an Owner, not by a Developer deleting
 * the account they just created, and not by a Developer deleting an account whose `Everyone` grant
 * they are not allowed to remove themselves.
 *
 * The real server classes run: the account and skill classes, and the permission classes with
 * their write guards. The generated base classes are replaced with stand-ins whose fields are real
 * `EntityField` objects and whose `Save()`/`Delete()` write to an in-memory table set that behaves
 * like the database: a record is refused while a permission row still references it, and a
 * rollback restores the tables. Database reads go through a stubbed `RunView`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';

type Row = Record<string, string | boolean | null>;

const db = vi.hoisted(() => ({
    tables: {} as Record<string, Array<Record<string, string | boolean | null>>>,
    log: [] as string[],
    /** Users whose entity-level permission allows deleting the parent records. */
    deleters: new Set<string>(),
    /** When set, the parent record's own delete is refused for this reason. */
    refuseRecordDelete: null as string | null,
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/core-entities', async () => {
    const core = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    type FieldDef = { Name: string; Type: string; DefaultValue?: string };
    const flag = (name: string): FieldDef => ({ Name: name, Type: 'bit', DefaultValue: '0' });
    const grantee: FieldDef[] = [
        { Name: 'ID', Type: 'uniqueidentifier' },
        { Name: 'Type', Type: 'nvarchar', DefaultValue: 'Role' },
        { Name: 'UserID', Type: 'uniqueidentifier' },
        { Name: 'RoleID', Type: 'uniqueidentifier' },
    ];
    /** Child tables that reference each parent table, by parent table and child column. */
    const references: Record<string, Array<{ Table: string; Column: string }>> = {
        'MJ: File Storage Accounts': [{ Table: 'MJ: File Storage Account Permissions', Column: 'FileStorageAccountID' }],
        'MJ: AI Skills': [{ Table: 'MJ: AI Skill Permissions', Column: 'SkillID' }],
    };

    function makeBase(entityName: string, defs: FieldDef[]) {
        class StandIn {
            public IsSaved = false;
            public ContextCurrentUser: UserInfo | undefined = undefined;
            public ProviderToUse: object = {};
            public TransactionGroup: { Queue: string[]; CancelPendingTransaction(e: object): boolean } | null = null;
            public LatestResult: { Message: string; CompleteMessage: string } | undefined = undefined;
            private readonly fields = new Map<string, InstanceType<typeof core.EntityField>>();
            constructor() {
                for (const def of defs) {
                    this.fields.set(def.Name, new core.EntityField(new core.EntityFieldInfo({ ...def, Entity: entityName, AllowUpdateAPI: true })));
                }
            }
            public GetFieldByName(name: string) {
                return this.fields.get(name) ?? null;
            }
            public MarkLoaded(): void {
                this.IsSaved = true;
                this.fields.forEach((f) => f.ResetOldValue());
            }
            public RegisterResultHistoryEntry(result: { Message: string }): void {
                this.LatestResult = { Message: result.Message, CompleteMessage: result.Message };
            }
            public Validate() {
                const r = new core.ValidationResult();
                r.Success = true;
                return r;
            }
            public CheckPermissions(): boolean {
                const user = this.ContextCurrentUser;
                return !!user && (references[entityName] ? db.deleters.has(user.ID) : true);
            }
            public async Save(): Promise<boolean> {
                return true;
            }
            public async Delete(): Promise<boolean> {
                const id = String(this.GetFieldByName('ID')!.Value);
                if (this.TransactionGroup) {
                    this.TransactionGroup.Queue.push(`${entityName} ${id}`);
                    return true;
                }
                return this.deleteNow(id);
            }
            private deleteNow(id: string): boolean {
                if (!this.CheckPermissions()) {
                    this.RegisterResultHistoryEntry({ Message: `Delete permission denied for ${entityName}` });
                    return false;
                }
                if (references[entityName] && db.refuseRecordDelete) {
                    this.RegisterResultHistoryEntry({ Message: db.refuseRecordDelete });
                    return false;
                }
                const blocking = (references[entityName] ?? []).find((ref) =>
                    (db.tables[ref.Table] ?? []).some((r) => String(r[ref.Column]).toLowerCase() === id.toLowerCase()),
                );
                if (blocking) {
                    this.RegisterResultHistoryEntry({ Message: `The DELETE statement conflicted with the REFERENCE constraint on ${blocking.Table}` });
                    return false;
                }
                db.tables[entityName] = (db.tables[entityName] ?? []).filter((r) => String(r.ID).toLowerCase() !== id.toLowerCase());
                db.log.push(`deleted ${entityName} ${id}`);
                return true;
            }
        }
        for (const def of defs) {
            Object.defineProperty(StandIn.prototype, def.Name, {
                get(this: StandIn) {
                    return this.GetFieldByName(def.Name)!.Value;
                },
                set(this: StandIn, value: unknown) {
                    this.GetFieldByName(def.Name)!.Value = value;
                },
            });
        }
        return StandIn;
    }

    return {
        MJFileStorageAccountEntity: makeBase('MJ: File Storage Accounts', [{ Name: 'ID', Type: 'uniqueidentifier' }]),
        MJAISkillEntity: makeBase('MJ: AI Skills', [{ Name: 'ID', Type: 'uniqueidentifier' }, { Name: 'CreatedByUserID', Type: 'uniqueidentifier' }]),
        MJFileStorageAccountPermissionEntity: makeBase('MJ: File Storage Account Permissions', [
            ...grantee, { Name: 'FileStorageAccountID', Type: 'uniqueidentifier' }, flag('CanRead'), flag('CanWrite'),
        ]),
        MJAISkillPermissionEntity: makeBase('MJ: AI Skill Permissions', [
            ...grantee, { Name: 'SkillID', Type: 'uniqueidentifier' }, flag('CanView'), flag('CanRun'), flag('CanEdit'), flag('CanDelete'),
        ]),
    };
});

import { MJFileStorageAccountEntityServer } from '../custom/MJFileStorageAccountEntityServer.server';
import { MJAISkillEntityServer } from '../custom/MJAISkillEntityServer.server';
import { MJFileStorageAccountPermissionEntityServer } from '../custom/MJFileStorageAccountPermissionEntityServer.server';
import { MJAISkillPermissionEntityServer } from '../custom/MJAISkillPermissionEntityServer.server';

const ACCOUNT = 'd3000000-0000-4000-8000-000000000001';
const SKILL = 'd3000000-0000-4000-8000-000000000002';
const DEV_ROLE = 'd2000000-0000-4000-8000-000000000001';

const owner = new UserInfo(undefined, { ID: 'd1000000-0000-4000-8000-0000000000aa', Name: 'Owner', Type: 'Owner', UserRoles: [] });
const developer = new UserInfo(undefined, { ID: 'd1000000-0000-4000-8000-000000000001', Name: 'Dev', Type: 'User', UserRoles: [] });
const bob = new UserInfo(undefined, { ID: 'd1000000-0000-4000-8000-000000000002', Name: 'Bob', Type: 'User', UserRoles: [] });
const systemUser = new UserInfo(undefined, { ID: 'd1000000-0000-4000-8000-0000000000ff', Name: 'System', Type: 'Owner', UserRoles: [] });

const STORAGE_PERMS = 'MJ: File Storage Account Permissions';
const SKILL_PERMS = 'MJ: AI Skill Permissions';

type Loadable = { MarkLoaded(): void; ContextCurrentUser: UserInfo | undefined; ProviderToUse: object; LatestResult?: { Message: string } };

/** Builds a loaded permission entity for a stored row, as `RunView` with `entity_object` does. */
function loadPermission(entityName: string, row: Row, user: UserInfo, provider: object): object {
    const perm = (entityName === STORAGE_PERMS ? new MJFileStorageAccountPermissionEntityServer() : new MJAISkillPermissionEntityServer()) as object as Loadable;
    Object.assign(perm, row);
    perm.MarkLoaded();
    perm.ContextCurrentUser = user;
    perm.ProviderToUse = provider;
    return perm;
}

function makeProvider() {
    const provider = {
        Entities: [],
        SupportsEntityTransactions: true,
        GetEntityObject: vi.fn(),
        BeginEntityTransaction: vi.fn(async () => {
            const snapshot = JSON.stringify(db.tables);
            db.log.push('begin');
            return {
                IsNested: false,
                Commit: async () => { db.log.push('commit'); },
                Rollback: async () => {
                    db.tables = JSON.parse(snapshot);
                    db.log.push('rollback');
                },
            };
        }),
    };
    return provider;
}

let provider: ReturnType<typeof makeProvider>;

function stubRunView(): void {
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }, user: UserInfo) => {
            const match = (params.ExtraFilter ?? '').match(/^(\w+) = '([^']+)'$/);
            const rows = (db.tables[params.EntityName] ?? []).filter(
                (r) => !match || String(r[match[1]]).toLowerCase() === match[2].toLowerCase(),
            );
            const results = params.ResultType === 'entity_object' ? rows.map((r) => loadPermission(params.EntityName, r, user, provider)) : rows;
            return { Success: true, Results: results };
        },
    } as unknown as RunView);
}

beforeEach(() => {
    db.tables = {};
    db.log = [];
    db.deleters = new Set([owner.ID, developer.ID]);
    db.refuseRecordDelete = null;
    provider = makeProvider();
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === systemUser.ID);
    stubRunView();
});

afterEach(() => {
    vi.restoreAllMocks();
});

function storageGrant(id: string, values: Row): Row {
    return { ID: id, FileStorageAccountID: ACCOUNT, Type: 'User', UserID: null, RoleID: null, CanRead: true, CanWrite: false, ...values };
}

function skillGrant(id: string, values: Row): Row {
    return { ID: id, SkillID: SKILL, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false, ...values };
}

type Deletable = Loadable & { Delete(): Promise<boolean>; TransactionGroup: { Queue: string[]; CancelPendingTransaction(e: object): boolean } | null };

function loadedRecord(kind: 'storage' | 'skill', user: UserInfo): Deletable {
    const record = (kind === 'storage' ? new MJFileStorageAccountEntityServer() : new MJAISkillEntityServer()) as object as Deletable & { ID: string };
    record.ID = kind === 'storage' ? ACCOUNT : SKILL;
    record.MarkLoaded();
    record.ContextCurrentUser = user;
    record.ProviderToUse = provider;
    return record;
}

function seed(storageRows: Row[], skillRows: Row[] = []): void {
    db.tables['MJ: File Storage Accounts'] = [{ ID: ACCOUNT }];
    db.tables['MJ: AI Skills'] = [{ ID: SKILL, CreatedByUserID: bob.ID }];
    db.tables[STORAGE_PERMS] = storageRows;
    db.tables[SKILL_PERMS] = skillRows;
}

describe('deleting a record that carries grants', () => {
    it('lets an Owner delete a storage account with a creator grant', async () => {
        seed([storageGrant('g-creator', { UserID: bob.ID, CanWrite: true })]);

        expect(await loadedRecord('storage', owner).Delete()).toBe(true);
        expect(db.tables['MJ: File Storage Accounts']).toEqual([]);
        expect(db.tables[STORAGE_PERMS]).toEqual([]);
        expect(db.log).toEqual(['begin', `deleted ${STORAGE_PERMS} g-creator`, `deleted MJ: File Storage Accounts ${ACCOUNT}`, 'commit']);
    });

    it('lets an Owner delete a skill with an Everyone grant and a role grant', async () => {
        seed([], [skillGrant('k-all', {}), skillGrant('k-role', { Type: 'Role', RoleID: DEV_ROLE, CanEdit: true })]);

        const skill = loadedRecord('skill', owner);
        expect(await skill.Delete()).toBe(true);
        expect(db.tables['MJ: AI Skills']).toEqual([]);
        expect(db.tables[SKILL_PERMS]).toEqual([]);
    });

    it('lets a Developer delete the storage account they just created', async () => {
        seed([storageGrant('g-own', { UserID: developer.ID, CanWrite: true })]);

        expect(await loadedRecord('storage', developer).Delete()).toBe(true);
        expect(db.tables['MJ: File Storage Accounts']).toEqual([]);
    });

    it('lets a Developer delete an upgraded account carrying an Everyone grant they cannot remove themselves', async () => {
        seed([storageGrant('g-all', { Type: 'Everyone', CanRead: true, CanWrite: true })]);

        expect(await loadedRecord('storage', developer).Delete()).toBe(true);
        expect(db.tables[STORAGE_PERMS]).toEqual([]);
    });

    it('lets a Developer delete their shared account, whatever order the grants come back in', async () => {
        seed([
            storageGrant('g-own', { UserID: developer.ID, CanWrite: true }),
            storageGrant('g-bob', { UserID: bob.ID, CanWrite: true }),
            storageGrant('g-role', { Type: 'Role', RoleID: DEV_ROLE }),
        ]);

        expect(await loadedRecord('storage', developer).Delete()).toBe(true);
        expect(db.tables[STORAGE_PERMS]).toEqual([]);
        expect(db.tables['MJ: File Storage Accounts']).toEqual([]);
    });
});

describe('when the record itself may not be deleted', () => {
    it('touches no grant when the caller lacks delete permission on the record', async () => {
        seed([storageGrant('g-bob', { UserID: bob.ID, CanWrite: true })]);

        const record = loadedRecord('storage', bob);
        expect(await record.Delete()).toBe(false);
        expect(record.LatestResult?.Message).toMatch(/Delete permission denied/);
        expect(db.tables[STORAGE_PERMS]).toHaveLength(1);
        expect(db.log).toEqual([]);
    });

    it('rolls the grant deletes back when the record delete is refused', async () => {
        seed([], [skillGrant('k-all', {})]);
        db.refuseRecordDelete = 'The skill is still referenced by an agent';

        const skill = loadedRecord('skill', owner);
        expect(await skill.Delete()).toBe(false);
        expect(skill.LatestResult?.Message).toBe('The skill is still referenced by an agent');
        expect(db.tables[SKILL_PERMS]).toHaveLength(1);
        expect(db.tables['MJ: AI Skills']).toHaveLength(1);
        expect(db.log.at(-1)).toBe('rollback');
    });
});

describe('inside a transaction group', () => {
    it('queues the grant deletes in the same group ahead of the record', async () => {
        seed([storageGrant('g-own', { UserID: developer.ID, CanWrite: true }), storageGrant('g-all', { Type: 'Everyone' })]);
        const group = { Queue: [] as string[], CancelPendingTransaction: vi.fn(() => true) };
        const record = loadedRecord('storage', developer);
        record.TransactionGroup = group;

        expect(await record.Delete()).toBe(true);
        expect(group.Queue).toEqual([`${STORAGE_PERMS} g-own`, `${STORAGE_PERMS} g-all`, `MJ: File Storage Accounts ${ACCOUNT}`]);
    });
});
