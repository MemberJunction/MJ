import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EntityInfo, EntityPermissionType, WellKnownUserSource } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

let mockAuthorizations: Array<{ Name: string; UserCanExecute: (u: unknown) => boolean }> = [];
let mockEntities: EntityInfo[] = [];

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        public get Authorizations() {
            return mockAuthorizations;
        }
        public get Entities() {
            return mockEntities;
        }
        public EntityByID(id: string) {
            return mockEntities.find((e) => e.ID.toLowerCase() === id.toLowerCase());
        }
    }
    class MockAuthorizationEvaluator {
        public UserCanExecuteWithAncestors(auth: { UserCanExecute: (u: unknown) => boolean }, user: unknown) {
            return auth.UserCanExecute(user);
        }
    }
    return {
        ...actual,
        Metadata: MockMetadata,
        AuthorizationEvaluator: MockAuthorizationEvaluator,
    };
});

vi.mock('@memberjunction/core-entities', () => {
    class StubRecordChangeEntity {
        public ContextCurrentUser: unknown = null;
        public EntityID: string = '';
        public Fields: Array<{ Name: string; Dirty: boolean; Value?: unknown; OldValue?: unknown }> = [];
        public EntityInfo = {
            Name: 'Record Changes',
            AllowUpdateAPI: true,
        };

        protected get ActiveUser(): unknown {
            return this.ContextCurrentUser;
        }

        public ThrowPermissionError(user: unknown, type: unknown, reason: unknown): void {
            throw new Error(`Permission denied for ${type}`);
        }

        /** The role-based Update check the subclass must still pass. */
        public static RoleAllowsUpdate = true;
        public CheckPermissions(type: unknown, throwError: boolean): boolean {
            if (!StubRecordChangeEntity.RoleAllowsUpdate && throwError) throw new Error('Role may not update');
            return StubRecordChangeEntity.RoleAllowsUpdate;
        }
    }

    return {
        MJRecordChangeEntity: StubRecordChangeEntity,
    };
});

vi.mock('../custom/RecordChangesReadSecurityHook', () => ({
    ClearPreservedOriginalRecordChangeFields: vi.fn(),
    EnforceRecordChangeDirectLoadVisibility: vi.fn().mockResolvedValue(true),
    GetPreservedOriginalRecordChangeFields: vi.fn().mockReturnValue(undefined),
}));

import { MJRecordChangeEntityServer } from '../custom/MJRecordChangeEntityServer.server';

describe('MJRecordChangeEntityServer.CheckPermissions', () => {
    let entity: MJRecordChangeEntityServer;
    let mockUser: { ID: string; Name: string };
    let annotateAuthAllowed: boolean;

    beforeEach(() => {
        mockUser = { ID: 'u-1', Name: 'Annotator' };
        annotateAuthAllowed = true;

        mockAuthorizations = [
            {
                Name: 'Record Changes: Annotate',
                UserCanExecute: () => annotateAuthAllowed,
            },
        ];

        entity = new MJRecordChangeEntityServer();
        (entity as unknown as { ContextCurrentUser: unknown }).ContextCurrentUser = mockUser;
    });

    it('allows update when only Comments is dirty and user holds Record Changes: Annotate', () => {
        entity.Fields = [
            { Name: 'Comments', Dirty: true },
            { Name: 'Source', Dirty: false },
            { Name: 'Status', Dirty: false },
        ];
        annotateAuthAllowed = true;

        const allowed = entity.CheckPermissions(EntityPermissionType.Update, false);
        expect(allowed).toBe(true);
    });

    it('still requires the role\'s Update permission from an Annotate holder', async () => {
        entity.Fields = [{ Name: 'Comments', Dirty: true }];
        annotateAuthAllowed = true;
        const { MJRecordChangeEntity } = await import('@memberjunction/core-entities');
        const stub = MJRecordChangeEntity as unknown as { RoleAllowsUpdate: boolean };
        stub.RoleAllowsUpdate = false;
        try {
            expect(entity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        } finally {
            stub.RoleAllowsUpdate = true;
        }
    });

    it('refuses update when Comments is dirty but user lacks Record Changes: Annotate', () => {
        entity.Fields = [
            { Name: 'Comments', Dirty: true },
            { Name: 'Source', Dirty: false },
        ];
        annotateAuthAllowed = false;

        expect(entity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => entity.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/Permission denied/i);
    });

    it('refuses update when a non-Comments field is also dirty', () => {
        entity.Fields = [
            { Name: 'Comments', Dirty: true },
            { Name: 'Source', Dirty: true },
        ];
        annotateAuthAllowed = true;

        expect(entity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => entity.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/cannot be modified/i);
    });

    it('refuses update when Comments is not dirty but other fields are dirty', () => {
        entity.Fields = [
            { Name: 'Comments', Dirty: false },
            { Name: 'FullRecordJSON', Dirty: true },
        ];
        annotateAuthAllowed = true;

        expect(entity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => entity.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/cannot be modified/i);
    });

    it('refuses update when no fields are dirty', () => {
        entity.Fields = [
            { Name: 'Comments', Dirty: false },
            { Name: 'Source', Dirty: false },
        ];
        annotateAuthAllowed = true;

        expect(entity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => entity.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/cannot be modified/i);
    });

    it('refuses update when AllowUpdateAPI is false', () => {
        entity.Fields = [{ Name: 'Comments', Dirty: true }];
        entity.EntityInfo.AllowUpdateAPI = false;

        expect(entity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => entity.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/Update API is disabled/i);
    });

    it('throws if no active user is set', () => {
        (entity as unknown as { ContextCurrentUser: unknown }).ContextCurrentUser = null;
        entity.Fields = [{ Name: 'Comments', Dirty: true }];

        expect(() => entity.CheckPermissions(EntityPermissionType.Update, false)).toThrow(/No user set/i);
    });

    it('delegates other permission types (Read, Delete, Create) to super.CheckPermissions', () => {
        Object.assign(entity, { Source: 'External', Type: 'Create' });
        expect(entity.CheckPermissions(EntityPermissionType.Read, false)).toBe(true);
        expect(entity.CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
        expect(entity.CheckPermissions(EntityPermissionType.Delete, false)).toBe(true);
    });
});

/**
 * An Internal `Create` record change is the platform's own record of who created a record, written
 * in SQL alongside each insert. Code trusts it (the form component guard reads who created a
 * component from one), so a caller may not create one through the API.
 */
describe('MJRecordChangeEntityServer — creating a record change', () => {
    function newChange(caller: unknown, source: string | null | undefined, type: string | null | undefined): MJRecordChangeEntityServer {
        const change = new MJRecordChangeEntityServer();
        Object.assign(change, { ContextCurrentUser: caller, IsSaved: false, Source: source, Type: type });
        return change;
    }

    const uiUser = { ID: 'u-ui', Name: 'Plain user', Type: 'User' };
    const owner = { ID: 'u-owner', Name: 'Owner', Type: 'Owner' };

    it('refuses an Internal Create record change created by a caller, a UI user or an Owner alike', () => {
        for (const caller of [uiUser, owner]) {
            const change = newChange(caller, 'Internal', 'Create');
            expect(change.CheckPermissions(EntityPermissionType.Create, false)).toBe(false);
            expect(() => change.CheckPermissions(EntityPermissionType.Create, true)).toThrow(/Source 'Internal' and Type 'Create'/);
        }
    });

    it('refuses an Internal Create record change written with other padding or casing', () => {
        for (const [source, type] of [['internal', 'Create'], ['Internal ', 'Create'], ['Internal', 'create'], ['Internal', 'Create '], [' INTERNAL', ' CREATE']]) {
            expect(newChange(uiUser, source, type).CheckPermissions(EntityPermissionType.Create, false)).toBe(false);
        }
    });

    it('refuses a missing Source or Type, which the database stores as Internal and Create', () => {
        const pairs: Array<[string | null | undefined, string | null | undefined]> = [
            [null, null], ['Internal', null], [null, 'Create'], [undefined, undefined],
        ];
        const allowed = pairs.map(([source, type]) => newChange(uiUser, source, type).CheckPermissions(EntityPermissionType.Create, false));
        expect(allowed).toEqual([false, false, false, false]);
    });

    it('leaves a missing Source or Type paired with a non-matching value to the role permission', () => {
        expect(newChange(uiUser, null, 'Snapshot').CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
        expect(newChange(uiUser, 'External', null).CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
    });

    it('leaves an Internal Snapshot record change, as version labels write, to the role permission', () => {
        expect(newChange(uiUser, 'Internal', 'Snapshot').CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
    });

    it('leaves an External record change to the role permission', () => {
        expect(newChange(uiUser, 'External', 'Create').CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
    });

    it('allows an Internal Create record change with no caller, a trusted server context', () => {
        expect(newChange(null, 'Internal', 'Create').CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
    });
});

describe('MJRecordChangeEntityServer — system-user encrypted field scrubbing', () => {
    const TARGET_ENTITY_ID = 'E3000000-0000-0000-0000-000000000001';
    const PARENT_ENTITY_ID = 'E3000000-0000-0000-0000-000000000002';
    const CHILD_ENTITY_ID = 'E3000000-0000-0000-0000-000000000003';
    const PLAIN_ENTITY_ID = 'E3000000-0000-0000-0000-000000000004';
    const SYSTEM_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'System', Type: 'User' };
    const OWNER_USER = { ID: '00000000-0000-0000-0000-000000000002', Name: 'Owner', Type: 'Owner' };

    function makeTargetEntity(): EntityInfo {
        return new EntityInfo({
            ID: TARGET_ENTITY_ID,
            Name: 'Integrations',
            SchemaName: 'dbo',
            BaseTable: 'Integration',
            BaseView: 'vwIntegrations',
            Fields: [
                { ID: 'f-id', EntityID: TARGET_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Integrations', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'f-name', EntityID: TARGET_ENTITY_ID, Sequence: 2, Name: 'Name', Entity: 'Integrations', Type: 'nvarchar' },
                { ID: 'f-token', EntityID: TARGET_ENTITY_ID, Sequence: 3, Name: 'AccessToken', Entity: 'Integrations', Type: 'nvarchar', Encrypt: true, EncryptionKeyID: 'key-1' },
            ],
        });
    }

    function makeScrubRecord(
        caller: unknown,
        fields: Array<{ Name: string; Dirty: boolean; Value?: unknown; OldValue?: unknown }>,
        entityId: string = TARGET_ENTITY_ID
    ): MJRecordChangeEntityServer {
        const change = new MJRecordChangeEntityServer();
        Object.assign(change, {
            ContextCurrentUser: caller,
            EntityID: entityId,
            Fields: fields,
        });
        return change;
    }

    beforeEach(() => {
        mockEntities = [
            makeTargetEntity(),
            new EntityInfo({
                ID: PLAIN_ENTITY_ID,
                Name: 'Projects',
                SchemaName: 'dbo',
                BaseTable: 'Project',
                BaseView: 'vwProjects',
                Fields: [
                    { ID: 'p-id', EntityID: PLAIN_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Projects', Type: 'uniqueidentifier', IsPrimaryKey: true },
                    { ID: 'p-title', EntityID: PLAIN_ENTITY_ID, Sequence: 2, Name: 'Title', Entity: 'Projects', Type: 'nvarchar' },
                ],
            }),
        ];
        mockAuthorizations = [
            {
                Name: 'Record Changes: Annotate',
                UserCanExecute: () => true,
            },
        ];
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_USER.ID)
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        mockEntities = [];
    });

    it('allows the system user to scrub encrypted plaintext to ENCRYPTED_SENTINEL in ChangesJSON, FullRecordJSON, and ChangesDescription', () => {
        const oldChanges = JSON.stringify({
            Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
            AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
        });
        const newChanges = JSON.stringify({
            Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
            AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
        });
        const oldFull = JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: 'new-plain' });
        const newFull = JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: ENCRYPTED_SENTINEL });

        const change = makeScrubRecord(SYSTEM_USER, [
            { Name: 'ChangesJSON', Dirty: true, OldValue: oldChanges, Value: newChanges },
            { Name: 'FullRecordJSON', Dirty: true, OldValue: oldFull, Value: newFull },
            {
                Name: 'ChangesDescription',
                Dirty: true,
                OldValue: 'Name changed from Alpha to Beta\nAccessToken changed from old-plain to new-plain',
                Value: `Name changed from Alpha to Beta\nAccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`,
            },
            { Name: 'RecordID', Dirty: false, OldValue: 'int-1', Value: 'int-1' },
        ]);

        expect(change.CheckPermissions(EntityPermissionType.Update, false)).toBe(true);
        expect(change.CheckPermissions(EntityPermissionType.Update, true)).toBe(true);
    });

    it('allows the system user to scrub only FullRecordJSON on a Create snapshot without touching ChangesDescription', () => {
        const oldFull = JSON.stringify({ ID: 'int-2', Name: 'Gamma', AccessToken: 'created-plain' });
        const newFull = JSON.stringify({ ID: 'int-2', Name: 'Gamma', AccessToken: ENCRYPTED_SENTINEL });

        const change = makeScrubRecord(SYSTEM_USER, [
            { Name: 'ChangesJSON', Dirty: false, OldValue: '', Value: '' },
            { Name: 'FullRecordJSON', Dirty: true, OldValue: oldFull, Value: newFull },
            { Name: 'ChangesDescription', Dirty: false, OldValue: 'Record Created', Value: 'Record Created' },
        ]);

        expect(change.CheckPermissions(EntityPermissionType.Update, false)).toBe(true);
    });

    it('allows the system user to scrub an encrypted field inherited from an IS-A parent entity', () => {
        const parent = new EntityInfo({
            ID: PARENT_ENTITY_ID,
            Name: 'Base Credentials',
            SchemaName: 'dbo',
            BaseTable: 'BaseCredential',
            BaseView: 'vwBaseCredentials',
            Fields: [
                { ID: 'bc-id', EntityID: PARENT_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Base Credentials', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'bc-sec', EntityID: PARENT_ENTITY_ID, Sequence: 2, Name: 'SecretValue', Entity: 'Base Credentials', Type: 'nvarchar', Encrypt: true, EncryptionKeyID: 'key-1' },
            ],
        });
        const child = new EntityInfo({
            ID: CHILD_ENTITY_ID,
            Name: 'API Credentials',
            SchemaName: 'dbo',
            BaseTable: 'APICredential',
            BaseView: 'vwAPICredentials',
            Fields: [
                { ID: 'ac-id', EntityID: CHILD_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'API Credentials', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'ac-label', EntityID: CHILD_ENTITY_ID, Sequence: 2, Name: 'Label', Entity: 'API Credentials', Type: 'nvarchar' },
            ],
        });
        vi.spyOn(child, 'ParentChain', 'get').mockReturnValue([parent]);
        mockEntities = [parent, child];

        const change = makeScrubRecord(
            SYSTEM_USER,
            [
                {
                    Name: 'FullRecordJSON',
                    Dirty: true,
                    OldValue: JSON.stringify({ ID: 'c-1', Label: 'Primary', SecretValue: 'plain-secret' }),
                    Value: JSON.stringify({ ID: 'c-1', Label: 'Primary', SecretValue: ENCRYPTED_SENTINEL }),
                },
            ],
            CHILD_ENTITY_ID
        );

        expect(change.CheckPermissions(EntityPermissionType.Update, false)).toBe(true);
    });

    it('refuses an Owner user with Record Changes: Annotate performing the exact same encrypted-field scrub', () => {
        const oldFull = JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: 'new-plain' });
        const newFull = JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: ENCRYPTED_SENTINEL });

        const change = makeScrubRecord(OWNER_USER, [
            { Name: 'FullRecordJSON', Dirty: true, OldValue: oldFull, Value: newFull },
        ]);

        expect(change.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => change.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/cannot be modified/i);
    });

    it('refuses the system user when a non-encrypted field in ChangesJSON or FullRecordJSON is modified', () => {
        const changeInChangesJSON = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'ChangesJSON',
                Dirty: true,
                OldValue: JSON.stringify({
                    Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
                    AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
                }),
                Value: JSON.stringify({
                    Name: { field: 'Name', oldValue: 'Tampered', newValue: 'Beta' },
                    AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
                }),
            },
        ]);
        const changeInFullRecordJSON = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'FullRecordJSON',
                Dirty: true,
                OldValue: JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: 'new-plain' }),
                Value: JSON.stringify({ ID: 'int-1', Name: 'Tampered', AccessToken: ENCRYPTED_SENTINEL }),
            },
        ]);

        expect(changeInChangesJSON.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => changeInChangesJSON.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/cannot be modified/i);
        expect(changeInFullRecordJSON.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(() => changeInFullRecordJSON.CheckPermissions(EntityPermissionType.Update, true)).toThrow(/cannot be modified/i);
    });

    it('refuses the system user when an encrypted field is replaced with a non-sentinel value', () => {
        const changeInChangesJSON = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'ChangesJSON',
                Dirty: true,
                OldValue: JSON.stringify({
                    AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
                }),
                Value: JSON.stringify({
                    AccessToken: { field: 'AccessToken', oldValue: 'not-the-sentinel', newValue: ENCRYPTED_SENTINEL },
                }),
            },
        ]);
        const changeInFullRecordJSON = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'FullRecordJSON',
                Dirty: true,
                OldValue: JSON.stringify({ ID: 'int-1', AccessToken: 'plain-val' }),
                Value: JSON.stringify({ ID: 'int-1', AccessToken: null }),
            },
        ]);

        expect(changeInChangesJSON.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(changeInFullRecordJSON.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
    });

    it('refuses the system user when a non-payload column such as RecordID is also dirty', () => {
        const change = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'FullRecordJSON',
                Dirty: true,
                OldValue: JSON.stringify({ ID: 'int-1', AccessToken: 'plain-val' }),
                Value: JSON.stringify({ ID: 'int-1', AccessToken: ENCRYPTED_SENTINEL }),
            },
            { Name: 'RecordID', Dirty: true, OldValue: 'int-1', Value: 'int-2' },
        ]);

        expect(change.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
    });

    it('refuses the system user when ChangesDescription is dirty without ChangesJSON being scrubbed', () => {
        const change = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'FullRecordJSON',
                Dirty: true,
                OldValue: JSON.stringify({ ID: 'int-1', AccessToken: 'plain-val' }),
                Value: JSON.stringify({ ID: 'int-1', AccessToken: ENCRYPTED_SENTINEL }),
            },
            { Name: 'ChangesDescription', Dirty: true, OldValue: 'Record Created', Value: 'Tampered description' },
        ]);

        expect(change.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
    });

    it('refuses the system user overwriting ciphertext or null in FullRecordJSON or rewriting an entity with no encrypted fields', () => {
        const overwriteCiphertext = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'FullRecordJSON',
                Dirty: true,
                OldValue: JSON.stringify({ ID: 'int-1', AccessToken: `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$ct$tag` }),
                Value: JSON.stringify({ ID: 'int-1', AccessToken: ENCRYPTED_SENTINEL }),
            },
        ]);
        const overwriteNull = makeScrubRecord(SYSTEM_USER, [
            {
                Name: 'FullRecordJSON',
                Dirty: true,
                OldValue: JSON.stringify({ ID: 'int-1', AccessToken: null }),
                Value: JSON.stringify({ ID: 'int-1', AccessToken: ENCRYPTED_SENTINEL }),
            },
        ]);
        const nonEncryptedEntity = makeScrubRecord(
            SYSTEM_USER,
            [
                {
                    Name: 'FullRecordJSON',
                    Dirty: true,
                    OldValue: JSON.stringify({ ID: 'p-1', Title: 'Alpha' }),
                    Value: JSON.stringify({ ID: 'p-1', Title: ENCRYPTED_SENTINEL }),
                },
            ],
            PLAIN_ENTITY_ID
        );

        expect(overwriteCiphertext.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(overwriteNull.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(nonEncryptedEntity.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
    });

    it('refuses the system user when ChangesDescription is null, arbitrary text, or still contains unscrubbed plaintext', () => {
        const oldChanges = JSON.stringify({
            Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
            AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
        });
        const newChanges = JSON.stringify({
            Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
            AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
        });
        const oldDesc = 'Name changed from Alpha to Beta\nAccessToken changed from old-plain to new-plain';

        const nullDescription = makeScrubRecord(SYSTEM_USER, [
            { Name: 'ChangesJSON', Dirty: true, OldValue: oldChanges, Value: newChanges },
            { Name: 'ChangesDescription', Dirty: true, OldValue: oldDesc, Value: null },
        ]);
        const arbitraryDescription = makeScrubRecord(SYSTEM_USER, [
            { Name: 'ChangesJSON', Dirty: true, OldValue: oldChanges, Value: newChanges },
            { Name: 'ChangesDescription', Dirty: true, OldValue: oldDesc, Value: 'Completely unrelated text' },
        ]);
        const unscrubbedDescription = makeScrubRecord(SYSTEM_USER, [
            { Name: 'ChangesJSON', Dirty: true, OldValue: oldChanges, Value: newChanges },
            { Name: 'ChangesDescription', Dirty: true, OldValue: oldDesc, Value: oldDesc },
        ]);

        expect(nullDescription.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(arbitraryDescription.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(unscrubbedDescription.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
    });
});
