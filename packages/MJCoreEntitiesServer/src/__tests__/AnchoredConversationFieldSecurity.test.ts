import { describe, it, expect } from 'vitest';
import { EntityInfo, FieldPermissionAccess, FieldSecuritySQLGate, IMetadataProvider, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { BuildCandidatePredicate, BuildConversationReadScope, BuildReadablePredicate } from '../custom/AnchoredConversationReadScope';

/**
 * The conversation read predicates name `MJ: Conversations` and `MJ: Projects` columns only through
 * their subquery aliases, so a field rule on `MJ: Conversation Details` does not refuse them.
 */

const READER_ROLE = 'B0000000-0000-4000-8000-000000000001';
const OTHER_ROLE = 'B0000000-0000-4000-8000-000000000002';
const CONVERSATIONS_ID = 'E0000000-0000-4000-8000-000000000002';
const DETAILS_ID = 'E0000000-0000-4000-8000-000000000003';
const PROJECTS_ID = 'E0000000-0000-4000-8000-000000000004';
const USER_ID = 'A1000000-0000-4000-8000-000000000001';

function entity(id: string, name: string, view: string, fields: string[], restricted: string[] = []): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: view.replace(/^vw/, ''),
        BaseView: view,
        IncludeInAPI: true,
        EnableFieldLevelSecurity: restricted.length > 0,
        Permissions: [READER_ROLE, OTHER_ROLE].map((RoleID) => ({ EntityID: id, RoleID, CanRead: true })),
        Fields: fields.map((field, i) => ({
            ID: `${id}-${field}`,
            EntityID: id,
            Sequence: i + 1,
            Name: field,
            Entity: name,
            Type: field.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
            IsPrimaryKey: field === 'ID',
            EntityFieldPermissions: (restricted.includes(field) ? [READER_ROLE] : [READER_ROLE, OTHER_ROLE]).map((RoleID) => ({
                ID: `${id}-${field}-${RoleID}`,
                EntityFieldID: `${id}-${field}`,
                RoleID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow
            }))
        }))
    });
}

const conversations = entity(CONVERSATIONS_ID, 'MJ: Conversations', 'vwConversations', [
    'ID', 'UserID', 'AnchorType', 'LinkedEntityID', 'LinkedRecordID', 'ProjectID', 'AdditionalData'
]);
// Message authors hidden from everyone but READER_ROLE.
const details = entity(DETAILS_ID, 'MJ: Conversation Details', 'vwConversationDetails', ['ID', 'ConversationID', 'UserID', 'Message'], ['UserID']);
const projects = entity(PROJECTS_ID, 'MJ: Projects', 'vwProjects', ['ID', 'OwnerUserID']);
const catalog = [conversations, details, projects];

const provider = {
    Entities: catalog,
    EntityByName: (name: string) => catalog.find((e) => e.Name === name)
} as unknown as IMetadataProvider;

function userWith(roleId: string): UserInfo {
    const user = new UserInfo();
    user.ID = USER_ID;
    user.Name = USER_ID;
    (user as unknown as Record<string, unknown>)['_UserRoles'] = [new UserRoleInfo({ UserID: USER_ID, RoleID: roleId, Role: `Role-${roleId}` })];
    return user;
}

const scope = BuildConversationReadScope(provider, 'details', {
    OwnerUserID: USER_ID,
    SharedConversationIds: ['C0000000-0000-4000-8000-000000000001'],
    SharedFolderIds: ['F0000000-0000-4000-8000-000000000001'],
    ReadableEntityIds: [CONVERSATIONS_ID],
    UnreadableEntityIds: [DETAILS_ID, PROJECTS_ID]
});

function violationFor(sql: string, dialect: 'sqlserver' | 'postgresql' = 'sqlserver', target: EntityInfo = details): string | null {
    const context = { User: userWith(OTHER_ROLE), Dialect: dialect, Catalog: catalog, TargetEntity: target };
    return FieldSecuritySQLGate.FindViolation(sql, context)?.Kind ?? null;
}

describe('Conversation read predicates and field security', () => {
    it('a detail read scoped to readable conversations passes a field rule on message authors', () => {
        expect(FieldSecuritySQLGate.CatalogHasDenialsForUser(catalog, userWith(OTHER_ROLE))).toBe(true);
        const candidates = BuildCandidatePredicate(provider, scope);
        const exact = BuildReadablePredicate(provider, scope, {
            Readable: ['C1000000-0000-4000-8000-000000000001'],
            Unreadable: ['C2000000-0000-4000-8000-000000000001', 'C3000000-0000-4000-8000-000000000001'],
            Complete: true
        });
        expect(violationFor(candidates)).toBeNull();
        expect(violationFor(`([Message] LIKE '%x%') AND (${exact})`)).toBeNull();
    });

    it('passes the readable-ID and candidate subqueries on both platforms and both entities', () => {
        const scan = { Readable: ['C1000000-0000-4000-8000-000000000001'], Unreadable: [], Complete: true };
        const pg = { ...provider, PlatformKey: 'postgresql' } as unknown as IMetadataProvider;
        for (const [platform, dialect] of [[provider, 'sqlserver'], [pg, 'postgresql']] as const) {
            for (const [kind, target, owner] of [
                ['details', details, USER_ID],
                ['conversations', conversations, USER_ID],
                ['details', details, null],
                ['conversations', conversations, null]
            ] as const) {
                const readableScope = BuildConversationReadScope(platform, kind, {
                    OwnerUserID: owner,
                    SharedConversationIds: ['C0000000-0000-4000-8000-000000000001'],
                    SharedFolderIds: [],
                    ReadableEntityIds: [CONVERSATIONS_ID],
                    UnreadableEntityIds: [DETAILS_ID, PROJECTS_ID]
                });
                const predicate = BuildReadablePredicate(platform, readableScope, scan);
                expect(predicate).toContain(dialect === 'postgresql' ? 'jsonb_array_elements_text' : 'LEFT HASH JOIN OPENJSON');
                if (dialect === 'sqlserver' && owner) {
                    expect(predicate).toContain('_mj_s.[ID] IS NOT NULL');
                }
                for (const sql of [predicate, BuildCandidatePredicate(platform, readableScope)]) {
                    expect([dialect, kind, owner, violationFor(sql, dialect, target)]).toEqual([dialect, kind, owner, null]);
                }
            }
        }
    });

    it('still refuses a detail filter that names the hidden field', () => {
        expect(violationFor(`([UserID] = '${USER_ID}') AND (${BuildCandidatePredicate(provider, scope)})`)).toBe('DeniedField');
    });

    it('would refuse the same subquery without its alias', () => {
        expect(violationFor(`[ConversationID] IN (SELECT [ID] FROM [__mj].[vwConversations] WHERE [UserID] = '${USER_ID}')`)).toBe('DeniedField');
    });
});
