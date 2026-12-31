/**
 * Write rules of the four three-way permission entities (AI agent, AI skill, MCP server
 * connection and file storage account permissions):
 *
 * - a new row naming only a user or only a role is saved with that `Type`;
 * - a saved row cannot be moved to a different parent record;
 * - on MCP connections and storage accounts, a user who manages grants through their own grant
 *   may only hand out flags they hold, may not touch a wider grant, and may not touch `Everyone`.
 *
 * The generated base classes are replaced with stand-ins whose fields are real `EntityField`
 * objects, so "was this written", "is it dirty" and "is it still the column default" behave as on
 * a real record. The stand-in `Save()`/`Delete()` only record that the write would have happened.
 * Database reads go through a stubbed `RunView`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';

const writes = vi.hoisted(() => [] as Array<{ Entity: string; Op: 'save' | 'delete' }>);

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/core-entities', async () => {
    const core = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    type FieldDef = { Name: string; Type: string; DefaultValue?: string };
    const grantee: FieldDef[] = [
        { Name: 'ID', Type: 'uniqueidentifier' },
        { Name: 'Type', Type: 'nvarchar', DefaultValue: 'Role' },
        { Name: 'UserID', Type: 'uniqueidentifier' },
        { Name: 'RoleID', Type: 'uniqueidentifier' },
    ];
    const flag = (name: string): FieldDef => ({ Name: name, Type: 'bit', DefaultValue: '0' });

    function makeBase(entityName: string, defs: FieldDef[]) {
        class StandIn {
            public IsSaved = false;
            public ContextCurrentUser: UserInfo | undefined = undefined;
            public ProviderToUse: object = { Entities: [], GetEntityObject: () => null };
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
            /** Marks the current values as loaded, as a load from the database does. */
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
            public async Save(): Promise<boolean> {
                writes.push({ Entity: entityName, Op: 'save' });
                return true;
            }
            public async Delete(): Promise<boolean> {
                writes.push({ Entity: entityName, Op: 'delete' });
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
        MJAIAgentPermissionEntity: makeBase('MJ: AI Agent Permissions', [
            ...grantee, { Name: 'AgentID', Type: 'uniqueidentifier' }, flag('CanView'), flag('CanRun'), flag('CanEdit'), flag('CanDelete'), flag('CanInstantiate'),
        ]),
        MJAISkillPermissionEntity: makeBase('MJ: AI Skill Permissions', [
            ...grantee, { Name: 'SkillID', Type: 'uniqueidentifier' }, flag('CanView'), flag('CanRun'), flag('CanEdit'), flag('CanDelete'),
        ]),
        MJMCPServerConnectionPermissionEntity: makeBase('MJ: MCP Server Connection Permissions', [
            ...grantee, { Name: 'MCPServerConnectionID', Type: 'uniqueidentifier' }, flag('CanExecute'), flag('CanModify'), flag('CanViewCredentials'),
        ]),
        MJFileStorageAccountPermissionEntity: makeBase('MJ: File Storage Account Permissions', [
            ...grantee, { Name: 'FileStorageAccountID', Type: 'uniqueidentifier' }, flag('CanRead'), flag('CanWrite'),
        ]),
    };
});

import { MJAIAgentPermissionEntityServer } from '../custom/MJAIAgentPermissionEntityServer.server';
import { MJAISkillPermissionEntityServer } from '../custom/MJAISkillPermissionEntityServer.server';
import { MJMCPServerConnectionPermissionEntityServer } from '../custom/MJMCPServerConnectionPermissionEntityServer.server';
import { MJFileStorageAccountPermissionEntityServer } from '../custom/MJFileStorageAccountPermissionEntityServer.server';

const ALICE = 'a1000000-0000-4000-8000-000000000001';
const BOB = 'a1000000-0000-4000-8000-000000000002';
const SALES_ROLE = 'a2000000-0000-4000-8000-000000000001';
const PARENT_A = 'a3000000-0000-4000-8000-00000000000a';
const PARENT_B = 'a3000000-0000-4000-8000-00000000000b';

const alice = new UserInfo(undefined, { ID: ALICE, Name: 'Alice', Type: 'User', UserRoles: [] });
const owner = new UserInfo(undefined, { ID: 'a1000000-0000-4000-8000-0000000000aa', Name: 'Owner', Type: 'Owner', UserRoles: [] });
const systemUser = new UserInfo(undefined, { ID: 'a1000000-0000-4000-8000-0000000000ff', Name: 'System', Type: 'Owner', UserRoles: [] });

type Row = Record<string, unknown>;

/** Rows the stubbed database returns, by entity name. */
let tables: Record<string, Row[]> = {};

function filterRows(entityName: string, extraFilter: string): Row[] {
    const match = extraFilter.match(/^(\w+) = '([^']+)'$/);
    const rows = tables[entityName] ?? [];
    return match ? rows.filter((r) => String(r[match[1]]).toLowerCase() === match[2].toLowerCase()) : rows;
}

beforeEach(() => {
    writes.length = 0;
    tables = {};
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: async (params: { EntityName: string; ExtraFilter?: string }) => ({
            Success: true,
            Results: filterRows(params.EntityName, params.ExtraFilter ?? ''),
        }),
    } as unknown as RunView);
});

afterEach(() => {
    vi.restoreAllMocks();
});

type StandInMembers = { MarkLoaded(): void; LatestResult?: { Message: string } };

function asStandIn<T>(entity: T): T & StandInMembers {
    return entity as T & StandInMembers;
}

describe('a new grant that names only its grantee', () => {
    it('is saved as a User grant when a client sends Type at its default with only UserID', async () => {
        const perm = asStandIn(new MJAIAgentPermissionEntityServer());
        perm.ContextCurrentUser = owner;
        perm.AgentID = PARENT_A;
        perm.Type = 'Role'; // a client record starts with the column default and sends every field
        perm.UserID = BOB;

        expect(await perm.Save()).toBe(true);
        expect(perm.Type).toBe('User');
        expect(perm.Validate().Success).toBe(true);
    });

    it('is saved as a User grant when Type was never written', async () => {
        const perm = asStandIn(new MJAISkillPermissionEntityServer());
        perm.ContextCurrentUser = owner;
        perm.SkillID = PARENT_A;
        perm.UserID = BOB;

        expect(await perm.Save()).toBe(true);
        expect(perm.Type).toBe('User');
    });

    it('stays a Role grant when only RoleID is set', async () => {
        const perm = asStandIn(new MJMCPServerConnectionPermissionEntityServer());
        perm.ContextCurrentUser = owner;
        perm.MCPServerConnectionID = PARENT_A;
        perm.RoleID = SALES_ROLE;

        expect(await perm.Save()).toBe(true);
        expect(perm.Type).toBe('Role');
    });

    it('never turns a chosen Type into another one, and never derives Everyone', async () => {
        const everyoneWithUser = asStandIn(new MJFileStorageAccountPermissionEntityServer());
        everyoneWithUser.ContextCurrentUser = owner;
        everyoneWithUser.FileStorageAccountID = PARENT_A;
        everyoneWithUser.Type = 'Everyone';
        everyoneWithUser.UserID = BOB;
        await everyoneWithUser.Save();
        expect(everyoneWithUser.Type).toBe('Everyone');

        const neither = asStandIn(new MJAIAgentPermissionEntityServer());
        neither.ContextCurrentUser = owner;
        neither.AgentID = PARENT_A;
        await neither.Save();
        expect(neither.Type).toBe('Role');
    });

    it('leaves a saved row alone', async () => {
        const perm = asStandIn(new MJAIAgentPermissionEntityServer());
        perm.ContextCurrentUser = owner;
        perm.AgentID = PARENT_A;
        perm.Type = 'Role';
        perm.UserID = BOB;
        perm.MarkLoaded();

        await perm.Save();
        expect(perm.Type).toBe('Role');
    });
});

describe('moving a saved grant to another record', () => {
    beforeEach(() => {
        // Alice owns agent/skill B and manages MCP connection / storage account B, but not A.
        tables['MJ: AI Agents'] = [{ ID: PARENT_A, OwnerUserID: BOB }, { ID: PARENT_B, OwnerUserID: ALICE }];
        tables['MJ: AI Skills'] = [{ ID: PARENT_A, CreatedByUserID: BOB }, { ID: PARENT_B, CreatedByUserID: ALICE }];
        tables['MJ: MCP Server Connection Permissions'] = [
            { ID: 'm-b', MCPServerConnectionID: PARENT_B, Type: 'User', UserID: ALICE, RoleID: null, CanExecute: true, CanModify: true, CanViewCredentials: true },
        ];
        tables['MJ: File Storage Account Permissions'] = [
            { ID: 's-b', FileStorageAccountID: PARENT_B, Type: 'User', UserID: ALICE, RoleID: null, CanRead: true, CanWrite: true },
        ];
    });

    const cases = [
        { Label: 'AI agent', Make: () => new MJAIAgentPermissionEntityServer(), Parent: 'AgentID' },
        { Label: 'AI skill', Make: () => new MJAISkillPermissionEntityServer(), Parent: 'SkillID' },
        { Label: 'MCP server connection', Make: () => new MJMCPServerConnectionPermissionEntityServer(), Parent: 'MCPServerConnectionID' },
        { Label: 'file storage account', Make: () => new MJFileStorageAccountPermissionEntityServer(), Parent: 'FileStorageAccountID' },
    ] as const;

    /** A grant for Bob on record A, loaded by Alice and pointed at record B. */
    function movedGrant(make: () => object, parentColumn: string): StandInMembers & { Save(): Promise<boolean>; Delete(): Promise<boolean> } {
        const perm = make() as Record<string, unknown> & StandInMembers & { Save(): Promise<boolean>; Delete(): Promise<boolean> };
        perm.ID = 'a4000000-0000-4000-8000-000000000001';
        perm[parentColumn] = PARENT_A;
        perm.Type = 'User';
        perm.UserID = BOB;
        perm.MarkLoaded();
        perm.ContextCurrentUser = alice;
        perm[parentColumn] = PARENT_B;
        return perm;
    }

    it.each(cases)('refuses saving a $Label grant moved to another record', async ({ Make, Parent }) => {
        const perm = movedGrant(Make, Parent);

        expect(await perm.Save()).toBe(false);
        expect(writes).toEqual([]);
        expect(perm.LatestResult?.Message).toMatch(/cannot be moved to a different record/);
    });

    it.each(cases)('refuses deleting a $Label grant after pointing it at another record', async ({ Make, Parent }) => {
        const perm = movedGrant(Make, Parent);

        expect(await perm.Delete()).toBe(false);
        expect(writes).toEqual([]);
    });
});

describe('grants managed by holders of CanModify on an MCP server connection', () => {
    const ownGrant = { ID: 'm-own', MCPServerConnectionID: PARENT_A, Type: 'User', UserID: ALICE, RoleID: null, CanExecute: true, CanModify: true, CanViewCredentials: false };
    const bobsWideGrant = { ID: 'm-bob', MCPServerConnectionID: PARENT_A, Type: 'User', UserID: BOB, RoleID: null, CanExecute: true, CanModify: true, CanViewCredentials: true };
    const everyoneGrant = { ID: 'm-all', MCPServerConnectionID: PARENT_A, Type: 'Everyone', UserID: null, RoleID: null, CanExecute: true, CanModify: false, CanViewCredentials: false };

    beforeEach(() => {
        tables['MJ: MCP Server Connection Permissions'] = [ownGrant, bobsWideGrant, everyoneGrant];
    });

    function newGrant(values: Row, user: UserInfo = alice): MJMCPServerConnectionPermissionEntityServer & StandInMembers {
        const perm = asStandIn(new MJMCPServerConnectionPermissionEntityServer());
        perm.ContextCurrentUser = user;
        perm.MCPServerConnectionID = PARENT_A;
        Object.assign(perm, values);
        return perm;
    }

    function loadedGrant(row: Row, user: UserInfo = alice): MJMCPServerConnectionPermissionEntityServer & StandInMembers {
        const perm = asStandIn(new MJMCPServerConnectionPermissionEntityServer());
        Object.assign(perm, row);
        perm.MarkLoaded();
        perm.ContextCurrentUser = user;
        return perm;
    }

    it('refuses granting a flag the manager does not hold, even to themselves', async () => {
        const perm = newGrant({ Type: 'User', UserID: ALICE, CanViewCredentials: true });

        expect(await perm.Save()).toBe(false);
        expect(perm.LatestResult?.Message).toMatch(/do not hold CanViewCredentials/);
        expect(writes).toEqual([]);
    });

    it('refuses creating a grant for Everyone', async () => {
        const perm = newGrant({ Type: 'Everyone', CanExecute: true });

        expect(await perm.Save()).toBe(false);
        expect(perm.LatestResult?.Message).toMatch(/Only an Owner/);
    });

    it('refuses changing or deleting the Everyone grant', async () => {
        const perm = loadedGrant(everyoneGrant);
        perm.CanExecute = false;

        expect(await perm.Save()).toBe(false);
        expect(await loadedGrant(everyoneGrant).Delete()).toBe(false);
        expect(writes).toEqual([]);
    });

    it('refuses deleting or narrowing a grant wider than the manager holds', async () => {
        expect(await loadedGrant(bobsWideGrant).Delete()).toBe(false);

        const narrowed = loadedGrant(bobsWideGrant);
        narrowed.CanViewCredentials = false;
        expect(await narrowed.Save()).toBe(false);
        expect(writes).toEqual([]);
    });

    it('refuses raising the manager\'s own grant', async () => {
        const perm = loadedGrant(ownGrant);
        perm.CanViewCredentials = true;

        expect(await perm.Save()).toBe(false);
    });

    it('allows granting flags the manager holds to another user', async () => {
        const perm = newGrant({ Type: 'User', UserID: BOB, CanExecute: true, CanModify: true });

        expect(await perm.Save()).toBe(true);
        expect(writes).toEqual([{ Entity: 'MJ: MCP Server Connection Permissions', Op: 'save' }]);
    });

    it('refuses a user who holds no CanModify grant of their own', async () => {
        tables['MJ: MCP Server Connection Permissions'] = [everyoneGrant];
        const perm = newGrant({ Type: 'User', UserID: BOB, CanExecute: true });

        expect(await perm.Save()).toBe(false);
        expect(perm.LatestResult?.Message).toMatch(/do not have permission to modify access grants/);
    });

    it('lets an Owner create a grant for Everyone with any flags', async () => {
        const perm = newGrant({ Type: 'Everyone', CanExecute: true, CanViewCredentials: true }, owner);

        expect(await perm.Save()).toBe(true);
    });
});

describe('grants managed by holders of CanWrite on a file storage account', () => {
    const writerOnly = { ID: 's-own', FileStorageAccountID: PARENT_A, Type: 'User', UserID: ALICE, RoleID: null, CanRead: false, CanWrite: true };
    const bobsGrant = { ID: 's-bob', FileStorageAccountID: PARENT_A, Type: 'User', UserID: BOB, RoleID: null, CanRead: true, CanWrite: true };
    const salesReadGrant = { ID: 's-sales', FileStorageAccountID: PARENT_A, Type: 'Role', UserID: null, RoleID: SALES_ROLE, CanRead: true, CanWrite: false };

    function loadedGrant(row: Row): MJFileStorageAccountPermissionEntityServer & StandInMembers {
        const perm = asStandIn(new MJFileStorageAccountPermissionEntityServer());
        Object.assign(perm, row);
        perm.MarkLoaded();
        perm.ContextCurrentUser = alice;
        return perm;
    }

    it('refuses a CanWrite holder granting Everyone read access', async () => {
        tables['MJ: File Storage Account Permissions'] = [writerOnly];
        const perm = asStandIn(new MJFileStorageAccountPermissionEntityServer());
        perm.ContextCurrentUser = alice;
        perm.FileStorageAccountID = PARENT_A;
        perm.Type = 'Everyone';
        perm.CanRead = true;

        expect(await perm.Save()).toBe(false);
        expect(writes).toEqual([]);
    });

    it('refuses a CanWrite holder deleting another user\'s grant that also gives CanRead', async () => {
        tables['MJ: File Storage Account Permissions'] = [writerOnly, bobsGrant];

        expect(await loadedGrant(bobsGrant).Delete()).toBe(false);
        expect(writes).toEqual([]);
    });

    it('allows a holder of CanRead and CanWrite to delete a read grant', async () => {
        tables['MJ: File Storage Account Permissions'] = [{ ...writerOnly, CanRead: true }, salesReadGrant];

        expect(await loadedGrant(salesReadGrant).Delete()).toBe(true);
        expect(writes).toEqual([{ Entity: 'MJ: File Storage Account Permissions', Op: 'delete' }]);
    });
});

describe('reading the grants a write depends on', () => {
    const ownGrant = { ID: 'm-own', MCPServerConnectionID: PARENT_A, Type: 'User', UserID: ALICE, RoleID: null, CanExecute: true, CanModify: true, CanViewCredentials: true };

    function managerGrant(values: Row): MJMCPServerConnectionPermissionEntityServer & StandInMembers {
        const perm = asStandIn(new MJMCPServerConnectionPermissionEntityServer());
        perm.ContextCurrentUser = alice;
        perm.MCPServerConnectionID = PARENT_A;
        Object.assign(perm, values);
        return perm;
    }

    it('refuses the change when the grants on the record cannot be read', async () => {
        tables['MJ: MCP Server Connection Permissions'] = [ownGrant];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            // A failed read may still carry rows; none of them may be trusted.
            RunView: async () => ({ Success: false, Results: [ownGrant], ErrorMessage: 'connection lost' }),
        } as unknown as RunView);

        const perm = managerGrant({ Type: 'User', UserID: BOB, CanExecute: true });
        expect(await perm.Save()).toBe(false);
        expect(perm.LatestResult?.Message).toMatch(/do not have permission to modify access grants/);
        expect(writes).toEqual([]);
    });

    it('refuses changing or deleting a grant that is no longer stored', async () => {
        tables['MJ: MCP Server Connection Permissions'] = [ownGrant];
        const gone = { ID: 'm-gone', MCPServerConnectionID: PARENT_A, Type: 'User', UserID: BOB, RoleID: null, CanExecute: true, CanModify: false, CanViewCredentials: false };

        const changed = asStandIn(new MJMCPServerConnectionPermissionEntityServer());
        Object.assign(changed, gone);
        changed.MarkLoaded();
        changed.ContextCurrentUser = alice;
        changed.CanExecute = false;
        expect(await changed.Save()).toBe(false);

        const deleted = asStandIn(new MJMCPServerConnectionPermissionEntityServer());
        Object.assign(deleted, gone);
        deleted.MarkLoaded();
        deleted.ContextCurrentUser = alice;
        expect(await deleted.Delete()).toBe(false);
        expect(writes).toEqual([]);
    });

    it('does not make everyone a manager through an Everyone grant that carries the manage flag', async () => {
        tables['MJ: MCP Server Connection Permissions'] = [
            { ID: 'm-all', MCPServerConnectionID: PARENT_A, Type: 'Everyone', UserID: null, RoleID: null, CanExecute: true, CanModify: true, CanViewCredentials: false },
        ];
        tables['MJ: File Storage Account Permissions'] = [
            { ID: 's-all', FileStorageAccountID: PARENT_A, Type: 'Everyone', UserID: null, RoleID: null, CanRead: true, CanWrite: true },
        ];

        const mcp = managerGrant({ Type: 'User', UserID: BOB, CanExecute: true });
        expect(await mcp.Save()).toBe(false);

        const storage = asStandIn(new MJFileStorageAccountPermissionEntityServer());
        storage.ContextCurrentUser = alice;
        storage.FileStorageAccountID = PARENT_A;
        storage.Type = 'User';
        storage.UserID = BOB;
        storage.CanRead = true;
        expect(await storage.Save()).toBe(false);
        expect(writes).toEqual([]);
    });
});

describe('who manages the grants of an owned agent or skill', () => {
    beforeEach(() => {
        tables['MJ: AI Agents'] = [{ ID: PARENT_A, OwnerUserID: BOB }, { ID: PARENT_B, OwnerUserID: ALICE }];
        tables['MJ: AI Skills'] = [{ ID: PARENT_A, CreatedByUserID: BOB }, { ID: PARENT_B, CreatedByUserID: ALICE }];
    });

    it.each([
        { Label: 'agent', Make: () => new MJAIAgentPermissionEntityServer(), Parent: 'AgentID' },
        { Label: 'skill', Make: () => new MJAISkillPermissionEntityServer(), Parent: 'SkillID' },
    ] as const)('lets only the owner of the $Label manage its grants', async ({ Make, Parent }) => {
        const grantFor = (parentId: string) => {
            const perm = Make() as object as Record<string, unknown> & StandInMembers & { Save(): Promise<boolean>; ContextCurrentUser: UserInfo | undefined };
            perm.ContextCurrentUser = alice;
            perm[Parent] = parentId;
            perm.Type = 'User';
            perm.UserID = BOB;
            perm.CanView = true;
            return perm;
        };

        const onBobs = grantFor(PARENT_A);
        expect(await onBobs.Save()).toBe(false);
        expect(onBobs.LatestResult?.Message).toMatch(/do not have permission to modify access grants/);
        expect(writes).toEqual([]);

        expect(await grantFor(PARENT_B).Save()).toBe(true);
        expect(writes).toHaveLength(1);
    });
});
