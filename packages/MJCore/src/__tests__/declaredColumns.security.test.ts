/**
 * Who may read a declared column: it is hidden from a user closed to anything it reads, through any
 * number of links, and from everyone when what it reads cannot be known.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearPostRunViewProtectedEntities, ClearServerOnlyEntityFields, RegisterServerOnlyEntityFields, RegisterEntitySingleRecordReadChecker, ClearEntitySingleRecordReadCheckers, RegisterPostRunViewProtectedEntity } from '../generic/dataHooks';
import { FieldSecuritySQLGate } from '../generic/fieldSecuritySQLGate';
import { ImpersonationEntityPolicy } from '../generic/impersonationEntityPolicy';
import { GetIndexRestrictedFieldNames } from '../generic/indexRestrictedFields';
import type { UserInfo } from '../generic/securityInfo';
import { ADMIN_ROLE, FILTER_ID, SALES_ROLE, baseSpecs, buildUser, buildWorld, entityID, fieldOf, type Specs, type World } from './fixtures/declaredColumnFixtures';
import { EntityInfo } from '../generic/entityInfo';

const admin = buildUser(ADMIN_ROLE);
const sales = buildUser(SALES_ROLE);

function world(change: (specs: Specs) => void = () => {}): World {
    const specs = baseSpecs();
    change(specs);
    return buildWorld(specs);
}

function denied(w: World, entity: string, user: UserInfo): string[] {
    return [...w.Entity(entity).GetEffectiveDeniedReadFields(user)].sort();
}

/** What `sales` loses on the three linked entities. */
function linked(w: World, user: UserInfo = sales): Record<string, string[]> {
    return { Accounts: denied(w, 'Accounts', user), Contacts: denied(w, 'Contacts', user), Deals: denied(w, 'Deals', user) };
}

afterEach(() => {
    ClearPostRunViewProtectedEntities();
    ClearEntitySingleRecordReadCheckers();
    ClearServerOnlyEntityFields();
    ImpersonationEntityPolicy.Instance.Clear();
    vi.restoreAllMocks();
});

describe('declared columns: open sources', () => {
    it('hides nothing while every source is open', () => {
        const w = world();

        expect(linked(w)).toEqual({ Accounts: [], Contacts: [], Deals: [] });
        expect(denied(w, 'Skills', sales)).toEqual([]);
    });

    it('turns the second gate on only for entities with a declared column or a copy of one', () => {
        const w = world();

        expect(w.Entity('Deals').FieldLevelSecurityApplies).toBe(false);
        expect(w.Entity('Deals').EffectiveReadFieldSecurityApplies).toBe(true);
        expect(w.Entity('Agents').EffectiveReadFieldSecurityApplies).toBe(false);
    });
});

describe('IsReadRestrictable', () => {
    const restrictable = (w: World, entity: string): string[] =>
        w.Entity(entity).Fields.filter((f) => w.Entity(entity).IsReadRestrictable(f)).map((f) => f.Name);

    it('is true for declared columns, foreign-key names that copy one and IS-A copies, with field security off', () => {
        const w = world();

        expect(restrictable(w, 'Accounts')).toEqual(['Label']);
        expect(restrictable(w, 'Contacts')).toEqual(['Account', 'Card']);
        expect(restrictable(w, 'Skills')).toEqual(['Summary']);
        expect(restrictable(w, 'Cats')).toEqual(['Tag', 'Display', 'Greeting']);
        expect(restrictable(w, 'Kittens')).toEqual(['Tag']);
        expect(restrictable(w, 'Agents')).toEqual([]);
    });

    it('is true for a foreign-key name that copies a declared column but has no record of its own', () => {
        const w = world((s) => { delete fieldOf(s, 'Contacts', 'Account').Sources; });

        expect(restrictable(w, 'Contacts')).toContain('Account');
    });

    it('is true for a field with field permissions', () => {
        const w = world((s) => { fieldOf(s, 'Agents', 'Name').DeniedToSales = true; });

        expect(w.Entity('Agents').IsReadRestrictable(w.Entity('Agents').FieldByName('Name')!)).toBe(true);
    });
});

describe('declared columns: each closed source, followed through three linked entities', () => {
    it('a denied field on the own entity, with field security off on every entity that links to it', () => {
        const w = world((s) => { fieldOf(s, 'Accounts', 'City').DeniedToSales = true; });

        expect(linked(w)).toEqual({ Accounts: ['city', 'label'], Contacts: ['account', 'card'], Deals: ['contact'] });
    });

    it('a related entity the user cannot read', () => {
        const w = world((s) => { s.Accounts.NoReadForSales = true; });

        expect(linked(w)).toEqual({ Accounts: [], Contacts: ['account', 'card'], Deals: ['contact'] });
    });

    it('a row filter on a related entity', () => {
        const w = world((s) => { s.Accounts.RowFilterForSales = true; });

        expect(linked(w)).toEqual({ Accounts: [], Contacts: ['account', 'card'], Deals: ['contact'] });
    });

    it.each([
        ['a post-view read hook', () => RegisterPostRunViewProtectedEntity('Accounts')],
        ['a single-record read checker', () => RegisterEntitySingleRecordReadChecker('Accounts', async () => true)],
    ])('a server-side record check (%s) on a related entity', (_label, register) => {
        register();
        const w = world();

        expect(linked(w, admin).Contacts).toEqual(['account', 'card']);
    });

    it('a denied field on a related entity', () => {
        const w = world((s) => {
            fieldOf(s, 'Contacts', 'Title').DeniedToSales = true;
        });

        expect(denied(w, 'Deals', sales)).toEqual(['contact']);
        expect(denied(w, 'Deals', admin)).toEqual([]);
    });

    describe('other records of the own entity', () => {
        const readsOtherRows = (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Sources = [{ Entity: 'Accounts', Field: 'Name' }, { Entity: 'Accounts', Field: 'City', OtherRows: true }]; };

        it('need a user who may read every record', () => {
            const w = world((s) => { readsOtherRows(s); s.Accounts.RowFilterForSales = true; });

            expect(linked(w)).toEqual({ Accounts: ['label'], Contacts: ['account', 'card'], Deals: ['contact'] });
            expect(linked(w, admin)).toEqual({ Accounts: [], Contacts: [], Deals: [] });
        });

        it('hide nothing from a user with no row filter, and a row filter hides nothing when only the own record is read', () => {
            expect(denied(world(readsOtherRows), 'Accounts', sales)).toEqual([]);
            expect(denied(world((s) => { s.Accounts.RowFilterForSales = true; }), 'Accounts', sales)).toEqual([]);
        });

        it('make the entity a reader of itself, so its cached rows are dropped when one record changes', () => {
            expect(world(readsOtherRows).Entity('Accounts').DeclaredColumnDependents.map((e) => e.Name).sort()).toEqual(['Accounts', 'Contacts', 'Deals']);
        });

        it('are not a foreign key to the subject of the record', () => {
            const w = world((s) => { fieldOf(s, 'Contacts', 'Card').Sources = [{ Entity: 'Contacts', Field: 'Account', OtherRows: true }, { Entity: 'Contacts', Field: 'Title' }]; });

            expect(w.Entity('Contacts').RecordNameSubjectField).toBeNull();
        });

        it("follow the parent's rule and the child's in an IS-A child", () => {
            const w = world((s) => {
                fieldOf(s, 'Pets', 'Tag').Sources = [{ Entity: 'Pets', Field: 'OwnerPhone', OtherRows: true }];
                fieldOf(s, 'Kittens', 'OwnerPhone').DeniedToSales = true;
            });

            expect(denied(w, 'Kittens', sales)).toEqual(['ownerphone', 'tag']);
            expect(denied(w, 'Pets', sales)).toEqual([]);
        });
    });

    it('an ordinary foreign-key name a declared column reads counts as reading the related entity', () => {
        const w = world((s) => { s.Agents.RowFilterForSales = true; });

        expect(denied(w, 'Skills', sales)).toEqual(['summary']);
    });

    it('an impersonation session kept out of a related entity', () => {
        ImpersonationEntityPolicy.Instance.Register({ IsImpersonated: (u) => u === sales, IsForbiddenEntity: (e) => e.Name === 'Accounts' });
        const w = world();

        expect(denied(w, 'Contacts', sales)).toEqual(['account', 'card']);
        expect(denied(w, 'Contacts', admin)).toEqual([]);
    });

    it('answers each user separately, with an allowed user asking first', () => {
        const w = world((s) => { s.Accounts.RowFilterForSales = true; });

        expect(denied(w, 'Deals', admin)).toEqual([]);
        expect(denied(w, 'Deals', sales)).toEqual(['contact']);
        expect(denied(w, 'Deals', admin)).toEqual([]);
    });

    it.each([
        ['a post-view read hook', () => RegisterPostRunViewProtectedEntity('Accounts')],
        ['a single-record read checker', () => RegisterEntitySingleRecordReadChecker('Accounts', async () => true)],
    ])('notices %s registered after the first answer', (_label, register) => {
        const w = world();
        expect(denied(w, 'Contacts', admin)).toEqual([]);

        register();

        expect(denied(w, 'Contacts', admin)).toEqual(['account', 'card']);
    });

    it('notices a change of role, API-key row filter and impersonation on the same user object, here and in the catalog profile', () => {
        const w = world((s) => { s.Accounts.RowFilterForSales = true; });
        const catalog = w.Provider.Entities;
        let role = ADMIN_ROLE;
        let impersonated = false;
        const user = buildUser(() => role);
        ImpersonationEntityPolicy.Instance.Register({ IsImpersonated: (u) => u === user && impersonated, IsForbiddenEntity: (e) => e.Name === 'Accounts' });
        const answers = () => [denied(w, 'Contacts', user).length > 0, FieldSecuritySQLGate.CatalogHasDenialsForUser(catalog, user), FieldSecuritySQLGate.CatalogDenialProfileKey(catalog, user) !== ''];
        const open = [false, false, false];
        const closed = [true, true, true];

        expect(answers()).toEqual(open);
        role = SALES_ROLE;
        expect(answers()).toEqual(closed);
        role = ADMIN_ROLE;
        expect(answers()).toEqual(open);
        user.APIKeyRowFilters = [{ EntityID: w.Entity('Accounts').ID, PermissionType: 'Read', FilterID: FILTER_ID }];
        expect(answers()).toEqual(closed);
        user.APIKeyRowFilters = undefined;
        expect(answers()).toEqual(open);
        impersonated = true;
        expect(answers()).toEqual(closed);
    });

    it('answers the single-field question the same way', () => {
        const w = world((s) => { s.Accounts.RowFilterForSales = true; });

        expect(w.Entity('Deals').IsFieldReadableByUser('Contact', sales)).toBe(false);
        expect(w.Entity('Deals').IsFieldReadableByUser('Stage', sales)).toBe(true);
    });
});

describe('declared columns that read an encrypted field', () => {
    const encrypted = (settings: { AllowDecryptInAPI?: boolean; SendEncryptedValue?: boolean }) =>
        world((s) => { fieldOf(s, 'Accounts', 'City').Encrypted = settings; });

    it.each([
        ['nothing', {}],
        // The expression can hold a value stored before the field was encrypted, which the field itself would not send.
        ['its ciphertext', { SendEncryptedValue: true }],
    ])('are hidden from everyone, through every link, when the API sends %s of the field', (_what, settings) => {
        const w = encrypted(settings);

        for (const user of [admin, sales]) {
            expect(linked(w, user)).toEqual({ Accounts: ['label'], Contacts: ['account', 'card'], Deals: ['contact'] });
        }
        expect(w.Entity('Accounts').IsFieldReadableByUser('City', sales)).toBe(true);
    });

    it('are shown when the API may decrypt the field', () => {
        expect(linked(encrypted({ AllowDecryptInAPI: true }))).toEqual({ Accounts: [], Contacts: [], Deals: [] });
    });

    it('are hidden when the field is encrypted on an IS-A parent only', () => {
        const w = world((s) => { fieldOf(s, 'Pets', 'OwnerPhone').Encrypted = {}; });

        expect(denied(w, 'Cats', admin)).toEqual(['greeting', 'tag']);
    });

    it('stay out of shared indexes', () => {
        expect([...GetIndexRestrictedFieldNames(encrypted({}).Entity('Accounts'))]).toEqual(['label']);
        expect([...GetIndexRestrictedFieldNames(encrypted({ AllowDecryptInAPI: true }).Entity('Accounts'))]).toEqual([]);
    });
});

describe('declared columns that read a server-only field', () => {
    it.each([
        ['outside', () => false],
        ['inside', () => true],
    ])('are hidden from everyone, through every link, %s a scope that may read the field itself', (_where, allowRead) => {
        RegisterServerOnlyEntityFields('Accounts', ['City'], allowRead);
        const w = world();

        for (const user of [admin, sales]) {
            expect(linked(w, user)).toEqual({ Accounts: ['label'], Contacts: ['account', 'card'], Deals: ['contact'] });
        }
    });

    it('follow a registration or a clearing made after the answer was first given', () => {
        const w = world();
        const open = { Accounts: [], Contacts: [], Deals: [] };
        expect(linked(w)).toEqual(open);

        RegisterServerOnlyEntityFields('Accounts', ['City']);
        expect(linked(w)).toEqual({ Accounts: ['label'], Contacts: ['account', 'card'], Deals: ['contact'] });

        ClearServerOnlyEntityFields();
        expect(linked(w)).toEqual(open);
    });

    it('stay out of shared indexes', () => {
        RegisterServerOnlyEntityFields('Accounts', ['City']);

        expect([...GetIndexRestrictedFieldNames(world().Entity('Accounts'))]).toEqual(['label']);
    });
});

describe('declared columns: hidden from everyone when what they read cannot be known', () => {
    const everyone = [admin, sales];

    it.each([
        ['a column NewColumns names has no record', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Sources = undefined; }],
        ['a record is not JSON', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Configuration = '{"DeclaredColumn": {'; }],
        ['a record has no source list', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Configuration = '{"DeclaredColumn":{}}'; }],
        ['a source has a blank field', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Sources = [{ Entity: 'Accounts', Field: ' ' }]; }],
        ['a source names an entity that is gone', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Sources = [{ Entity: 'Gone', Field: 'Name' }]; }],
        ['a source names a field that is gone', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Sources = [{ Entity: 'Accounts', Field: 'Renamed' }]; }],
        ['the records loop', (s: Specs) => { fieldOf(s, 'Accounts', 'Label').Sources = [{ Entity: 'Deals', Field: 'Contact' }]; }],
    ])('%s', (_label, change) => {
        const w = world(change);

        for (const user of everyone) {
            expect(linked(w, user)).toEqual({ Accounts: ['label'], Contacts: ['account', 'card'], Deals: ['contact'] });
        }
    });

    it('a foreign-key name that copies a declared column and has no record', () => {
        const w = world((s) => { fieldOf(s, 'Deals', 'Contact').Sources = undefined; });

        expect(linked(w, admin)).toEqual({ Accounts: [], Contacts: [], Deals: ['contact'] });
    });

    it('leaves an ordinary foreign-key name with no record alone', () => {
        const w = world((s) => { s.Agents.NoReadForSales = true; });

        expect(w.Entity('Skills').IsFieldReadableByUser('Agent', sales)).toBe(true);
    });

    it('an extra joined column that copies a declared column follows it, with no record of its own', () => {
        const w = world((s) => {
            s.Accounts.RowFilterForSales = true;
            fieldOf(s, 'Deals', 'ContactID').JoinFields = JSON.stringify({ fields: [{ field: 'Account' }] });
            s.Deals.Fields.push({ Name: 'ContactAccount', Virtual: true });
        });

        expect(denied(w, 'Deals', sales)).toEqual(['contact', 'contactaccount']);
    });
});

describe('declared columns: IS-A', () => {
    const phoneDenied = (s: Specs) => {
        fieldOf(s, 'Pets', 'OwnerPhone').DeniedToSales = true;
    };

    it('hides a parent computed column from a child and grandchild, whose own field security is off', () => {
        const w = world(phoneDenied);

        expect(w.Entity('Kittens').EnableFieldLevelSecurity).toBe(false);
        expect(denied(w, 'Kittens', sales)).toEqual(['ownerphone', 'tag']);
        expect(denied(w, 'Cats', sales)).toContain('tag');
        expect(denied(w, 'Kittens', admin)).toEqual([]);
    });

    it('applies the parent rules to a child declared column that reads an inherited field', () => {
        const w = world(phoneDenied);

        expect(denied(w, 'Cats', sales)).toContain('greeting');
    });

    it("leaves a child's own view column alone when the parent's view column of that name is hidden", () => {
        const w = world(phoneDenied);

        expect(denied(w, 'Pets', sales)).toContain('display');
        expect(denied(w, 'Cats', sales)).not.toContain('display');
    });
});

describe('ReadableNameField', () => {
    it('is the name field, or null for a user it is hidden from', () => {
        const w = world((s) => { s.Accounts.RowFilterForSales = true; });

        expect(w.Entity('Contacts').ReadableNameField(admin)?.Name).toBe('Card');
        expect(w.Entity('Contacts').ReadableNameField(sales)).toBeNull();
        expect(w.Entity('Accounts').ReadableNameField(sales)?.Name).toBe('Label');
        expect(w.Entity('Deals').ReadableNameField(sales)).toBeNull();
    });
});

describe('record-name subject field', () => {
    it('is the first foreign key the declared name reads, and null when the name reads only own columns or is not declared', () => {
        const world = buildWorld(baseSpecs());

        expect(world.Entity('Contacts').RecordNameSubjectField?.Name).toBe('AccountID');
        expect(world.Entity('Accounts').RecordNameSubjectField).toBeNull();
        expect(world.Entity('Agents').RecordNameSubjectField).toBeNull();
    });

    it('finds the foreign key for a source named on the related entity', () => {
        const specs = baseSpecs();
        fieldOf(specs, 'Contacts', 'Card').Sources = [{ Entity: 'Accounts', Field: 'City' }];

        expect(buildWorld(specs).Entity('Contacts').RecordNameSubjectField?.Name).toBe('AccountID');
    });
});

describe('declared columns: derived indexes and dependents', () => {
    it('keeps a column that reads across a join out of shared indexes, and one that reads only open fields in', () => {
        const w = world();

        expect([...GetIndexRestrictedFieldNames(w.Entity('Accounts'))]).toEqual([]);
        expect([...GetIndexRestrictedFieldNames(w.Entity('Deals'))]).toEqual(['contact']);
    });

    it('keeps a column that reads a restricted field of its own record out of shared indexes', () => {
        const w = world((s) => { fieldOf(s, 'Accounts', 'City').DeniedToSales = true; });

        expect([...GetIndexRestrictedFieldNames(w.Entity('Accounts'))].sort()).toEqual(['city', 'label']);
    });

    it('lists every entity whose declared columns read an entity, through any number of links', () => {
        const w = world();

        expect(w.Entity('Accounts').DeclaredColumnDependents.map((e) => e.Name).sort()).toEqual(['Contacts', 'Deals']);
        expect(w.Entity('Agents').DeclaredColumnDependents.map((e) => e.Name)).toEqual(['Skills']);
        expect(w.Entity('Deals').DeclaredColumnDependents).toEqual([]);
    });

    it('picks up a rule changed in place once the field-security cache is invalidated', () => {
        const w = world((s) => { fieldOf(s, 'Accounts', 'City').DeniedToSales = true; });
        expect(denied(w, 'Deals', sales)).toEqual(['contact']);

        const city = w.Entity('Accounts').FieldByName('City');
        city?.FieldPermissions.forEach((p) => { p.ReadAccess = 'Allow'; });
        w.Entity('Accounts').InvalidateFieldSecurityCache();

        expect(denied(w, 'Deals', sales)).toEqual([]);
    });
});

describe('asking whether a declared column applies does not build the fields of unrelated entities', () => {
    /** A foreign key to a plain entity: nothing here can be a declared column or a copy of one. */
    const withPlainLink = (s: Specs) => {
        delete s.Skills; // it declares a column from `Agents`, which would have to be read
        s.Tasks = { Name: 'Tasks', Fields: [{ Name: 'AgentID', To: 'Agents', NameMap: 'Agent' }, { Name: 'Agent', Virtual: true }] };
    };

    it('leaves them deferred, across a sweep of the whole catalog', () => {
        const w = world(withPlainLink);

        const applies = w.Provider.Entities.filter((e) => e.EffectiveReadFieldSecurityApplies).map((e) => e.Name);

        expect(applies).not.toContain('Agents');
        expect(applies).not.toContain('Tasks');
        expect([w.Entity('Agents').IsFieldsLoaded, w.Entity('Tasks').IsFieldsLoaded]).toEqual([false, false]);
    });

    it.each([
        ['a foreign-key name with no record of its own', 'Deals', (s: Specs) => { fieldOf(s, 'Deals', 'Contact').Sources = undefined; }],
        ['an extra joined column', 'Notes', (s: Specs) => {
            s.Notes = {
                Name: 'Notes',
                Fields: [
                    { Name: 'AccountID', To: 'Accounts', JoinFields: JSON.stringify({ mode: 'extend', fields: [{ field: 'Label', alias: 'AccountLabel' }] }) },
                    { Name: 'AccountLabel', Virtual: true },
                ],
            };
        }],
        ['an IS-A copy, two levels down', 'Kittens', () => {}],
    ])('still finds %s', (_how, entity, change) => {
        const w = world((s) => { change(s); });

        expect(w.Entity(entity).EffectiveReadFieldSecurityApplies).toBe(true);
    });
});

describe('the early answer reads stored field rows as built fields read them', () => {
    const sources = '"Sources":[{"Entity":"Accounts","Field":"City"}]';
    /** Only the field's record leads to the column: no `NewColumns` entry. */
    const recordOnly = (configuration: string) => world((s) => {
        s.Accounts.NewColumns = undefined;
        fieldOf(s, 'Accounts', 'Label').Configuration = configuration;
    });

    it.each([
        ['a record', `{"DeclaredColumn":{${sources}}}`, true],
        ['a key written with a unicode escape', `{"Declared\\u0043olumn":{${sources}}}`, true],
        ['an escaped key over an unreadable record', '{"\\u0044eclaredColumn":{}}', true],
        ['unreadable text that names the key', '{"DeclaredColumn":', true],
        ['unreadable text with only an escaped key', '{"\\u0044eclaredColumn":', false],
        ['another key, with an escape', '{"Other":"\\u0041"}', false],
        ['another casing of the key', `{"declaredColumn":{${sources}}}`, false],
        ['blank text', '', false],
        ['JSON null', 'null', false],
    ])('%s', (_what, configuration, declared) => {
        const deferred = recordOnly(configuration).Entity('Accounts');
        const built = recordOnly(configuration).Entity('Accounts');
        expect(built.Fields.length).toBeGreaterThan(0);

        expect([deferred.HasDeclaredColumns, built.HasDeclaredColumns]).toEqual([declared, declared]);
    });

    /** An entity built from rows as given, added to the world's provider when `listed`. */
    function entityOf(w: World, fields: Array<Record<string, unknown> | null>, listed = true): EntityInfo {
        const entity = new EntityInfo({ ID: 'a1000000-0000-0000-0000-000000000099', Name: 'Extra', Fields: fields }, w.Provider);
        if (listed) {
            w.Provider.Entities.push(entity);
        }
        return entity;
    }
    const row = (extra: Record<string, unknown>) => ({ ID: 'f9', Name: 'Label', ...extra });

    it('finds a record stored under the backing property name', () => {
        const entity = entityOf(world(), [row({ _configuration: `{"DeclaredColumn":{${sources}}}` })]);

        expect(entity.HasDeclaredColumns).toBe(true);
    });

    it('skips a null row instead of failing the sweep for every entity', () => {
        const w = world();
        entityOf(w, [null, row({})]);

        expect(w.Entity('Agents').HasDeclaredColumns).toBe(false);
    });

    it('matches a related entity ID whatever its casing', () => {
        const entity = entityOf(world(), [
            { ID: 'f8', Name: 'AccountID', RelatedEntityID: entityID('Accounts').toUpperCase(), RelatedEntityNameFieldMap: 'Account' },
            { ID: 'f9', Name: 'Account', IsVirtual: true },
        ]);

        expect(entity.HasDeclaredColumns).toBe(true);
    });

    it('does not answer early for an entity outside the provider\'s list', () => {
        const entity = entityOf(world(), [row({ Configuration: `{"DeclaredColumn":{${sources}}}` })], false);

        expect(entity.HasDeclaredColumns).toBe(true);
    });

    it('does not answer early for an entity with no provider', () => {
        const entity = new EntityInfo({ ID: 'a1000000-0000-0000-0000-000000000098', Name: 'Loose', Fields: [row({ Configuration: `{"DeclaredColumn":{${sources}}}` })] });

        expect(entity.HasDeclaredColumns).toBe(true);
    });

    it('follows no foreign key whose name map is empty, deferred or built', () => {
        const fields = [{ ID: 'f8', Name: 'AccountID', RelatedEntityID: entityID('Accounts'), RelatedEntityNameFieldMap: '' }, row({ IsVirtual: true })];
        const deferred = entityOf(world(), fields);
        const built = entityOf(world(), fields);
        expect(built.Fields.length).toBe(2);

        expect([deferred.HasDeclaredColumns, built.HasDeclaredColumns]).toEqual([false, false]);
    });

    it('answers again after metadata is changed in place and the cache is invalidated', () => {
        const w = world((s) => {
            delete s.Skills;
            s.Tasks = { Name: 'Tasks', Fields: [{ Name: 'AgentID', To: 'Agents', NameMap: 'Agent' }, { Name: 'Agent', Virtual: true }] };
        });
        expect(w.Entity('Tasks').HasDeclaredColumns).toBe(false);

        const name = w.Entity('Agents').Fields.find((f) => f.Name === 'Name');
        if (name) {
            name.Configuration = `{"DeclaredColumn":{"Sources":[{"Entity":"Agents","Field":"ID"}]}}`;
        }
        w.Entity('Agents').InvalidateFieldSecurityCache();

        expect(w.Entity('Tasks').HasDeclaredColumns).toBe(true);
    });

    it('answers for an entity added to the list after the first question', () => {
        const w = world();
        expect(w.Entity('Agents').HasDeclaredColumns).toBe(false);

        const entity = entityOf(w, [row({ Configuration: `{"DeclaredColumn":{${sources}}}` })]);

        expect(entity.HasDeclaredColumns).toBe(true);
    });
});
