/**
 * Comments that quote or anchor to a declared column, with field security off on the entity they
 * are about. A declared column is hidden from a user who may not read what it is built from, so such a
 * comment must be marked for it, and an author who may not see the column must learn nothing.
 *
 * - `Accounts` has field security: `City` is denied to the sales role. It declares `Label`.
 * - `Contacts` has none. `Account` copies `Label` through a foreign key; `Card` is declared from it.
 * - `Pets` has field security: `OwnerPhone` is denied to sales. `Tag` is a computed column that reads it.
 * - `Cats` is an IS-A child of `Pets`, with a copy of `Tag`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    FieldPermissionAccess,
    IMetadataProvider,
    RunView,
    RunViewParams,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { IsConversationHiddenByFieldSecurity, type ConversationAnchorMetadata, type MJConversationEntity } from '@memberjunction/core-entities';
import { InspectAndStampRestrictedFieldsForComment, RegisterRestrictedFieldLLMClassifier } from '../custom/RestrictedFieldCommentClassifier';
import { MJConversationDetailEntityServer } from '../custom/MJConversationDetailEntityServer.server';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';

const ADMIN_ROLE = 'b1000000-0000-0000-0000-000000000001';
const SALES_ROLE = 'b1000000-0000-0000-0000-000000000002';
const ACCOUNTS = 'a1000000-0000-0000-0000-000000000001';
const CONTACTS = 'a1000000-0000-0000-0000-000000000002';
const PETS = 'a1000000-0000-0000-0000-000000000003';
const CATS = 'a1000000-0000-0000-0000-000000000004';
const REFUSED = 'You do not have permission to comment on restricted fields.';

type FieldSpec = Record<string, unknown> & { Name: string; Sources?: Array<{ Entity: string; Field: string }>; DeniedToSales?: boolean };

const ROWS: Record<string, Record<string, unknown>> = {
    Contacts: { ID: 'c-1', AccountID: 'acc-1', Account: 'Acme (Boston)', Title: 'Buyer', 'Full Card': 'Acme (Boston) / Buyer' },
    Cats: { ID: 'p-1', OwnerPhone: '555-0100', Color: 'Tabby', Tag: 'tel:555-0100' }
};

function buildEntity(id: string, name: string, fields: FieldSpec[], provider: IMetadataProvider, extra: Record<string, unknown> = {}): EntityInfo {
    const secured = fields.some((f) => f.DeniedToSales);
    return new EntityInfo({
        ID: id, Name: name, SchemaName: 'x', BaseTable: name, BaseView: `vw${name}`,
        EnableFieldLevelSecurity: secured,
        Permissions: [ADMIN_ROLE, SALES_ROLE].map((RoleID) => ({ ID: `${id}-${RoleID}`, EntityID: id, RoleID, CanRead: true, Type: 'Allow' })),
        Fields: [{ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }, ...fields].map(({ Sources, DeniedToSales, ...f }: FieldSpec, i) => ({
            ID: `${id}-f${i}`, EntityID: id, Sequence: i + 1, Type: 'nvarchar', CodeName: f.Name.replace(/ /g, '_'), ...f,
            Configuration: Sources ? JSON.stringify({ DeclaredColumn: { DeclaredIn: 'Metadata', Sources } }) : null,
            EntityFieldPermissions: !secured ? [] : [ADMIN_ROLE, SALES_ROLE].map((RoleID) => ({
                ID: `${id}-f${i}-${RoleID}`, EntityFieldID: `${id}-f${i}`, RoleID,
                ReadAccess: DeniedToSales && RoleID === SALES_ROLE ? FieldPermissionAccess.Deny : FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess
            }))
        })),
        ...extra
    }, provider);
}

function buildProvider(): IMetadataProvider {
    const entities: EntityInfo[] = [];
    const provider = {
        ProviderType: 'Database',
        Entities: entities,
        EntityByID: (id: string) => entities.find((e) => e.ID === id.toLowerCase()),
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase())
    } as unknown as IMetadataProvider;
    const declares = (Name: string) => JSON.stringify({ AdditionalSchemaInfo: { NewColumns: [{ Name, Expressions: [{ Platform: 'sqlserver', SQL: "''" }] }] } });
    entities.push(
        buildEntity(ACCOUNTS, 'Accounts', [
            { Name: 'Name' }, { Name: 'City', DeniedToSales: true },
            { Name: 'Label', IsVirtual: true, IsNameField: true, Sources: [{ Entity: 'Accounts', Field: 'Name' }, { Entity: 'Accounts', Field: 'City' }] }
        ], provider, { Configuration: declares('Label') }),
        buildEntity(CONTACTS, 'Contacts', [
            { Name: 'AccountID', Type: 'uniqueidentifier', RelatedEntityID: ACCOUNTS, RelatedEntityFieldName: 'ID', RelatedEntityNameFieldMap: 'Account' },
            { Name: 'Account', IsVirtual: true, Sources: [{ Entity: 'Accounts', Field: 'Label' }] },
            { Name: 'Title' },
            { Name: 'Full Card', IsVirtual: true, Sources: [{ Entity: 'Contacts', Field: 'Account' }, { Entity: 'Contacts', Field: 'Title' }] }
        ], provider, { Configuration: declares('Full Card') }),
        buildEntity(PETS, 'Pets', [
            { Name: 'OwnerPhone', DeniedToSales: true }, { Name: 'Color' },
            { Name: 'Tag', IsVirtual: true, IsComputed: true, Sources: [{ Entity: 'Pets', Field: 'OwnerPhone' }] }
        ], provider),
        buildEntity(CATS, 'Cats', [
            { Name: 'OwnerPhone', IsVirtual: true }, { Name: 'Color', IsVirtual: true }, { Name: 'Tag', IsVirtual: true }
        ], provider, { ParentID: PETS })
    );
    return provider;
}

function buildUser(id: string, roleID: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    Object.defineProperty(user, 'UserRoles', { get: () => [new UserRoleInfo({ UserID: id, RoleID: roleID, Role: roleID })] });
    return user;
}

const admin = buildUser('user-admin', ADMIN_ROLE);
const sales = buildUser('user-sales', SALES_ROLE);
let systemUser: UserInfo;
let provider: IMetadataProvider;
let readers: string[];

/** As the server's RunView: a column the user may not read is left out, and a selected one comes back under its CodeName. */
function runViewAs(params: RunViewParams, user: UserInfo) {
    readers.push(user.ID);
    const entity = provider.EntityByName(params.EntityName ?? '')!;
    if (!entity.GetUserPermisions(user).CanRead) {
        return { Success: false, Results: [], ErrorMessage: `User ${user.ID} does not have read permissions on ${entity.Name}` };
    }
    const row: Record<string, unknown> = {};
    for (const name of params.Fields ?? []) {
        if (entity.IsFieldReadableByUser(name, user)) {
            row[entity.FieldByName(name)!.CodeName] = ROWS[entity.Name][name];
        }
    }
    return { Success: true, Results: [row], ErrorMessage: '' };
}

function conversation(entityID: string, anchor: Partial<Pick<MJConversationEntity, 'AnchorType' | 'AnchorKey'>> = {}): MJConversationEntity {
    return {
        ID: 'conv-1', IsSaved: true, LinkedEntityID: entityID, LinkedRecordID: 'c-1', AnchorType: 'Record', AnchorKey: null,
        AnchorMetadata: null, AnchorMetadataObject: {}, Save: vi.fn().mockResolvedValue(true), Load: vi.fn().mockResolvedValue(true), ...anchor
    } as unknown as MJConversationEntity;
}

function entityOf(entityID: string): EntityInfo {
    return provider.EntityByID(entityID)!;
}

function inspect(author: UserInfo, conv: MJConversationEntity, text: string) {
    return InspectAndStampRestrictedFieldsForComment({
        Provider: provider, ContextUser: author, Conversation: conv, EntityInfo: entityOf(conv.LinkedEntityID!), MessageText: text
    });
}

function hiddenFrom(user: UserInfo, conv: Pick<MJConversationEntity, 'LinkedEntityID' | 'AnchorType' | 'AnchorKey' | 'AnchorMetadataObject'>): boolean {
    return IsConversationHiddenByFieldSecurity(entityOf(conv.LinkedEntityID!), user, conv.AnchorType, conv.AnchorKey, conv.AnchorMetadataObject);
}

beforeEach(() => {
    provider = buildProvider();
    systemUser = buildUser('user-system', ADMIN_ROLE);
    readers = [];
    RegisterRestrictedFieldLLMClassifier(async () => []);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockImplementation(async () => systemUser);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: async (params: RunViewParams, user: UserInfo) => runViewAs(params, user)
    } as unknown as RunView);
});

afterEach(() => {
    RegisterRestrictedFieldLLMClassifier(null);
    vi.restoreAllMocks();
});

describe('a comment that quotes a declared column', () => {
    it.each([
        ['the value of a declared column', CONTACTS, 'Is acme (boston) / buyer still right?', ['Account', 'Full Card']],
        ['the value of a foreign-key name that copies one', CONTACTS, 'We lost ACME (Boston) last year.', ['Account']],
        ['the value of an IS-A child\'s copy of its parent\'s column', CATS, 'Call tel:555-0100 first.', ['Tag']]
    ])('is marked and hidden only from a reader who may not see it: %s', async (_case, entityID, text, expected) => {
        const conv = conversation(entityID);
        expect(entityOf(entityID).EnableFieldLevelSecurity).toBe(false);

        const result = await inspect(admin, conv, text);

        expect(result.Allowed).toBe(true);
        expect(conv.AnchorMetadataObject?.restrictedFields).toEqual(expected);
        expect(conv.Save).toHaveBeenCalledTimes(1);
        expect(hiddenFrom(sales, conv)).toBe(true);
        expect(hiddenFrom(admin, conv)).toBe(false);
    });

    it.each([
        ['is about an ordinary field', 'The title should not be Buyer.'],
        ['only has the name of a declared column, often an everyday word', 'The account is two weeks late.']
    ])('leaves a comment visible to everyone when it %s', async (_case, text) => {
        const conv = conversation(CONTACTS);

        await inspect(admin, conv, text);

        expect(conv.AnchorMetadataObject).toEqual({});
        expect(hiddenFrom(sales, conv)).toBe(false);
    });

    it('is inspected when the message is saved', async () => {
        const conv = conversation(CONTACTS);
        const detail = {
            IsSaved: false, ConversationID: 'conv-1', Message: 'We lost Acme (Boston) last year.', ContextCurrentUser: admin,
            ProviderToUse: Object.assign(provider, { GetEntityObject: vi.fn().mockResolvedValue(conv) })
        };

        const refusal = await MJConversationDetailEntityServer.prototype.CheckAndStampAnchoredRestrictedFields.call(
            detail as unknown as MJConversationDetailEntityServer
        );

        expect(refusal).toBeNull();
        expect(conv.AnchorMetadataObject?.restrictedFields).toEqual(['Account']);
    });
});

describe('an author who may not see the declared column', () => {
    it.each([
        ['a declared column', CONTACTS, 'Is it Acme (Boston) / Buyer?', 'Is it Zenith (Paris) / Clerk?'],
        ['an IS-A child\'s copy', CATS, 'Is it tel:555-0100?', 'Is it tel:555-0199?']
    ])('gets the same answer for a right and a wrong guess at %s', async (_case, entityID, right, wrong) => {
        const rightThread = conversation(entityID);
        const wrongThread = conversation(entityID);

        const rightAnswer = await inspect(sales, rightThread, right);
        const wrongAnswer = await inspect(sales, wrongThread, wrong);

        expect(rightAnswer).toEqual({ Allowed: true, Reason: null, DetectedFields: [], AuthorDeniedFields: [] });
        expect(wrongAnswer).toEqual(rightAnswer);
        expect(rightThread.AnchorMetadataObject).toEqual(wrongThread.AnchorMetadataObject);
        expect(readers).toEqual([]);
    });

    it('may use the column\'s name as an everyday word', async () => {
        const conv = conversation(CONTACTS);

        expect((await inspect(sales, conv, 'The account is two weeks late.')).Allowed).toBe(true);
        expect(hiddenFrom(sales, conv)).toBe(false);
    });

    it('is refused when the classifier says the comment is about the column', async () => {
        RegisterRestrictedFieldLLMClassifier(async () => ['Account']);

        const result = await inspect(sales, conversation(CONTACTS), 'Which company is this?');

        expect([result.Allowed, result.Reason]).toEqual([false, REFUSED]);
    });
});

describe('reading the values to compare', () => {
    it.each([
        ['a column', SALES_ROLE],
        ['the entity', 'b1000000-0000-0000-0000-000000000009']
    ])('reads as the author, also when the system user may not read %s', async (_case, systemRole) => {
        systemUser = buildUser('user-system', systemRole);
        const conv = conversation(CONTACTS);

        await inspect(admin, conv, 'We lost Acme (Boston) last year.');

        expect(readers).toEqual([admin.ID]);
        expect(conv.AnchorMetadataObject?.restrictedFields).toEqual(['Account']);
    });

    it('refuses the comment when the read fails', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({ Success: false, Results: [], ErrorMessage: 'connection lost' })
        } as unknown as RunView);
        const conv = conversation(CONTACTS);

        await expect(inspect(admin, conv, 'We lost Acme (Boston) last year.')).rejects.toThrow('connection lost');
        expect(conv.Save).not.toHaveBeenCalled();
    });
});

describe('a thread anchored to a field', () => {
    async function anchorTo(entityID: string, key: string, metadata: ConversationAnchorMetadata) {
        const thread = {
            ...conversation(entityID, { AnchorType: 'Field', AnchorKey: key }), AnchorMetadataObject: metadata, ProviderToUse: provider, ContextCurrentUser: admin
        };
        const prototype = MJConversationEntityServer.prototype as unknown as { checkAnchoredConversationAccessAndStampMetadata(this: unknown): Promise<string | null> };
        expect(await prototype.checkAnchoredConversationAccessAndStampMetadata.call(thread)).toBeNull();
        return thread;
    }

    it.each([
        ['a declared column', CONTACTS, 'full card', 'Full Card'],
        ['a foreign-key name that copies one', CONTACTS, 'Account', 'Account'],
        ['an IS-A child\'s copy', CATS, 'Tag', 'Tag']
    ])('is marked and stores no quotedValue: %s', async (_case, entityID, key, name) => {
        const thread = await anchorTo(entityID, key, { fieldName: key, quotedValue: 'secret' });

        expect(thread.AnchorMetadataObject).toEqual({ fieldName: key, restrictedFields: [name] });
        expect(hiddenFrom(sales, thread)).toBe(true);
        expect(hiddenFrom(admin, thread)).toBe(false);
    });

    it('keeps the quotedValue of an ordinary field, unmarked', async () => {
        const thread = await anchorTo(CONTACTS, 'Title', { fieldName: 'Title', quotedValue: 'Buyer' });

        expect(thread.AnchorMetadataObject).toEqual({ fieldName: 'Title', quotedValue: 'Buyer' });
        expect(hiddenFrom(sales, thread)).toBe(false);
    });
});
