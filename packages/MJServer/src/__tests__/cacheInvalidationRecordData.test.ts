// The gate lives beside the subscription it protects, and that module carries type-graphql
// decorators — so the metadata shim has to be in place before it is imported.
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigureRecordDataBroadcast,
  MayBroadcastRecordData,
  ReadIsRowFiltered,
  ShapeCacheInvalidationEvent,
} from '../generic/CacheInvalidationResolver.js';
import { EntityInfo, IMetadataProvider, Metadata } from '@memberjunction/core';
import { DeclaredNotesEntityInit, EMPLOYEES_ENTITY_ID, EmployeeEntity, EncryptedNotesEntityInit, ManagerEntityInit } from './fieldSecurityFixtures.js';

/**
 * The cache-invalidation subscription is delivered to every connected client with no per-user
 * filter, so anything `MayBroadcastRecordData` lets through is readable by every signed-in session
 * regardless of row-level security or any tenant scoping a consumer applies on the read path.
 *
 * The important case is the DEFAULT: an untouched deployment must broadcast no row data at all,
 * because that is the configuration everyone upgrades into.
 */
describe('MayBroadcastRecordData', () => {
  afterEach(() => ConfigureRecordDataBroadcast([]));

  it('broadcasts nothing before anything has configured it', () => {
    // No ConfigureRecordDataBroadcast call at all — the state a process starts in, and the state it
    // stays in if bootstrap ever stops calling it. Failing closed there is the whole point.
    expect(MayBroadcastRecordData('Users')).toBe(false);
    expect(MayBroadcastRecordData('AI Models')).toBe(false);
  });

  it('broadcasts nothing when the deployment has not opted in', () => {
    ConfigureRecordDataBroadcast([]);
    expect(MayBroadcastRecordData('Users')).toBe(false);
  });

  it('broadcasts nothing when the config value is absent', () => {
    ConfigureRecordDataBroadcast(undefined);
    expect(MayBroadcastRecordData('Users')).toBe(false);
  });

  it('allows exactly the entities named, and no others', () => {
    ConfigureRecordDataBroadcast(['AI Models']);
    expect(MayBroadcastRecordData('AI Models')).toBe(true);
    expect(MayBroadcastRecordData('Users')).toBe(false);
    expect(MayBroadcastRecordData('AI Model Vendors')).toBe(false);
    // The allowlisted name as a SUBSTRING of another entity must not carry it in. Written this way
    // deliberately: 'AI Model Vendors' above does not contain 'AI Models', so it passes against a
    // loose `includes` match too and proves nothing — a substring mutation survived it.
    expect(MayBroadcastRecordData('Archived AI Models 2024')).toBe(false);
    // ...and the reverse direction, where the entity name is a substring of the allowlisted one.
    expect(MayBroadcastRecordData('AI Model')).toBe(false);
  });

  it('matches entity names case- and whitespace-insensitively', () => {
    ConfigureRecordDataBroadcast(['  ai models  ']);
    expect(MayBroadcastRecordData('AI Models')).toBe(true);
  });

  it("restores the previous broadcast-everything behaviour only on an explicit '*'", () => {
    ConfigureRecordDataBroadcast(['*']);
    expect(MayBroadcastRecordData('Users')).toBe(true);
    expect(MayBroadcastRecordData('Organization Person Roles')).toBe(true);
  });
});

/**
 * An entity under field-level security never broadcasts its row, whatever the allowlist says.
 *
 * The event reaches every signed-in session that may read the entity, with no per-user
 * projection, so a row of an entity whose fields are restricted per role would hand every
 * session the columns it may not read. The check is the IS-A-aware one: a child whose parent has
 * field security carries the parent's restricted fields as its own.
 */
describe('MayBroadcastRecordData: entities under field-level security', () => {
  afterEach(() => ConfigureRecordDataBroadcast([]));

  it("REGRESSION: refuses an FLS entity even under an explicit '*'", () => {
    ConfigureRecordDataBroadcast(['*']);
    expect(MayBroadcastRecordData('Employees', EmployeeEntity(true))).toBe(false);
  });

  it('REGRESSION: refuses an FLS entity that is named in the allowlist', () => {
    ConfigureRecordDataBroadcast(['Employees']);
    expect(MayBroadcastRecordData('Employees', EmployeeEntity(true))).toBe(false);
  });

  it('still allows the same entity with field security off', () => {
    ConfigureRecordDataBroadcast(['Employees']);
    expect(MayBroadcastRecordData('Employees', EmployeeEntity(false))).toBe(true);
  });

  it('refuses an entity with a declared column, which some reader can be denied, though its own field security is off', () => {
    ConfigureRecordDataBroadcast(['*', 'Employees']);
    const declared = new EntityInfo(DeclaredNotesEntityInit());
    expect(declared.FieldLevelSecurityApplies).toBe(false);
    expect(MayBroadcastRecordData('Employees', declared)).toBe(false);
  });

  it("REGRESSION: refuses MJ: Record Changes under '*', with or without its metadata", () => {
    // A Record Change row carries other entities' values in ChangesJSON / FullRecordJSON, and its
    // own FieldLevelSecurityApplies is false; the per-row projection never runs on this push.
    ConfigureRecordDataBroadcast(['*']);
    const recordChanges = new EntityInfo({ ID: 'rc', Name: 'MJ: Record Changes', SchemaName: '__mj', BaseTable: 'RecordChange', BaseView: 'vwRecordChanges', Fields: [] });
    expect(recordChanges.FieldLevelSecurityApplies).toBe(false);
    expect(MayBroadcastRecordData('MJ: Record Changes', recordChanges)).toBe(false);
    expect(MayBroadcastRecordData('MJ: Record Changes')).toBe(false);
    expect(MayBroadcastRecordData(' mj: record changes ')).toBe(false);
  });

  it('REGRESSION: refuses MJ: Record Changes even when named in the allowlist', () => {
    ConfigureRecordDataBroadcast(['MJ: Record Changes']);
    expect(MayBroadcastRecordData('MJ: Record Changes')).toBe(false);
  });
});

/**
 * A row read in this process holds encrypted fields decrypted, and this push has no per-user
 * projection to mask them, so an entity with a field the API may not decrypt never broadcasts its row.
 */
describe('MayBroadcastRecordData: entities with an encrypted field the API may not decrypt', () => {
  const previous = Metadata.Provider;
  afterEach(() => {
    ConfigureRecordDataBroadcast([]);
    Metadata.Provider = previous;
  });

  it.each([['*'], ['Employees']])("refuses the entity with '%s' in the allowlist", (allowed) => {
    ConfigureRecordDataBroadcast([allowed]);
    expect(MayBroadcastRecordData('Employees', new EntityInfo(EncryptedNotesEntityInit()))).toBe(false);
  });

  it('refuses an entity that inherits the field, with or without its metadata', () => {
    const parent = new EntityInfo(EncryptedNotesEntityInit());
    const child = new EntityInfo(ManagerEntityInit());
    const provider: Partial<IMetadataProvider> = {
      Entities: [parent, child],
      EntityByID: (id: string) => (id === EMPLOYEES_ENTITY_ID ? parent : child),
      EntityByName: (name: string) => (name === 'Managers' ? child : parent),
    };
    Metadata.Provider = provider as IMetadataProvider;
    ConfigureRecordDataBroadcast(['*']);
    expect(MayBroadcastRecordData('Managers', child)).toBe(false);
    expect(MayBroadcastRecordData('Managers')).toBe(false);
  });

  it('still allows an entity whose encrypted field the API may decrypt', () => {
    ConfigureRecordDataBroadcast(['Employees']);
    expect(MayBroadcastRecordData('Employees', new EntityInfo(EncryptedNotesEntityInit(true)))).toBe(true);
  });
});

/**
 * Importing this module must not drag server config loading in with it.
 *
 * The first version of this change read `configInfo` at module scope. `config.ts` runs
 * `loadConfig()` on import, so every test that touched the resolver — directly or through
 * ResolverBase — died at import with "Configuration validation failed". CI caught it; this keeps
 * it caught.
 */
describe('CacheInvalidationResolver module surface', () => {
  it('imports without any server configuration present', async () => {
    await expect(import('../generic/CacheInvalidationResolver.js')).resolves.toBeDefined();
  });
});

/**
 * The allowlist is normalised where it enters, not where it is compared.
 *
 * Raised in review: the wildcard was matched raw while entity names were trimmed and lowercased,
 * so a hand-edited `[' * ']` matched neither branch and silently opted nothing in — a config that
 * reads as "broadcast everything" while the gate stayed fully closed.
 */
describe('allowlist normalisation', () => {
  afterEach(() => ConfigureRecordDataBroadcast([]));

  it("honours a wildcard written with surrounding whitespace", () => {
    ConfigureRecordDataBroadcast([' * ']);
    expect(MayBroadcastRecordData('Users')).toBe(true);
  });

  it('ignores blank entries rather than letting one match something', () => {
    ConfigureRecordDataBroadcast(['', '   ']);
    expect(MayBroadcastRecordData('Users')).toBe(false);
    // A blank entry must not become a wildcard by accident either.
    expect(MayBroadcastRecordData('')).toBe(false);
  });

  it('still matches a normal name written with odd casing and padding', () => {
    ConfigureRecordDataBroadcast(['  AI MODELS  ']);
    expect(MayBroadcastRecordData('ai models')).toBe(true);
    expect(MayBroadcastRecordData('Users')).toBe(false);
  });
});

/**
 * Entity-level delivery filtering, raised in review.
 *
 * An event for an entity a session cannot read at all tells that session the record exists, its
 * stable key and when it changed — and the session could never have read it, so withholding costs
 * nothing. This does NOT close the row-level case: two sessions that both hold read permission on
 * an entity still see each other's keys. That is tracked separately and deliberately not faked
 * green here.
 */
describe('cacheInvalidationFilter', () => {
  const event = (entityName: string) => ({
    entityName,
    primaryKeyValues: '[{"FieldName":"ID","Value":"r1"}]',
    action: 'save',
    sourceServerId: 's1',
    timestamp: new Date(),
  });
  const session = (userRecord: unknown) => ({ userPayload: { userRecord } });

  const withEntities = async (entities: Array<{ Name: string; CanRead: boolean }>) => {
    vi.resetModules();
    vi.doMock('@memberjunction/core', () => ({
      Metadata: class {
        get Entities() {
          return entities.map((e) => ({
            Name: e.Name,
            GetUserPermisions: () => ({ CanRead: e.CanRead }),
          }));
        }
        // The real one is case-insensitive and trims — the filter relies on that, so the mock does too.
        EntityByName(name: string) {
          const key = name.trim().toLowerCase();
          return this.Entities.find((e) => e.Name.toLowerCase() === key);
        }
      },
    }));
    return (await import('../generic/CacheInvalidationResolver.js')).cacheInvalidationFilter;
  };

  afterEach(() => vi.doUnmock('@memberjunction/core'));

  it('delivers an event for an entity the session may read', async () => {
    const filter = await withEntities([{ Name: 'AI Models', CanRead: true }]);
    expect(filter({ payload: event('AI Models') as never, context: session({ ID: 'u1' }) })).toBe(true);
  });

  it('withholds an event for an entity the session may NOT read', async () => {
    const filter = await withEntities([{ Name: 'Users', CanRead: false }]);
    expect(filter({ payload: event('Users') as never, context: session({ ID: 'u1' }) })).toBe(false);
  });

  it('fails closed when the connection carries no user', async () => {
    // onConnect rejects a socket whose token does not validate, so this should not arise — and it
    // is the case least deserving of an unfiltered firehose if it does.
    const filter = await withEntities([{ Name: 'AI Models', CanRead: true }]);
    expect(filter({ payload: event('AI Models') as never, context: undefined })).toBe(false);
    expect(filter({ payload: event('AI Models') as never, context: session(undefined) })).toBe(false);
  });

  it('delivers when the entity is unknown to this server, rather than silently going stale', async () => {
    // Deliberately the opposite choice: a name absent from metadata cannot be permission-checked,
    // and withholding would stop invalidating a legitimately cacheable entity — a correctness bug
    // in place of a disclosure one.
    const filter = await withEntities([{ Name: 'AI Models', CanRead: true }]);
    expect(filter({ payload: event('Some Entity This Server Never Heard Of') as never, context: session({ ID: 'u1' }) })).toBe(true);
  });

  it('withholds an event with no entity name', async () => {
    const filter = await withEntities([{ Name: 'AI Models', CanRead: true }]);
    expect(filter({ payload: { ...event(''), entityName: '' } as never, context: session({ ID: 'u1' }) })).toBe(false);
  });
});

/**
 * Row-level narrowing (MJ#5241): a subscriber who reads the entity only through a row-level security filter learns that a
 * row changed, not which one; a subscriber with an unfiltered read keeps the key; a subscriber with no read is the entity-level
 * filter's business and gets nothing here to shape.
 */
describe('ReadIsRowFiltered and ShapeCacheInvalidationEvent', () => {
  const FILTERED_ROLE = 'role-participant';
  const OPEN_ROLE = 'role-staff';
  const entity = {
    Permissions: [
      { RoleID: FILTERED_ROLE, CanRead: true, Type: 'Allow', ReadRLSFilterID: 'filter-1' },
      { RoleID: OPEN_ROLE, CanRead: true, Type: 'Allow', ReadRLSFilterID: null },
      { RoleID: 'role-denied', CanRead: true, Type: 'Deny', ReadRLSFilterID: null },
    ],
  };
  const payload = {
    entityName: 'Spaces',
    primaryKeyValues: 'ID|abc',
    action: 'save',
    sourceServerId: 'srv',
    timestamp: new Date('2026-10-07T00:00:00Z'),
    originSessionId: 'sess',
    recordData: '{"Name":"x"}',
  };

  it('is row-filtered when every read the user holds carries a filter', () => {
    expect(ReadIsRowFiltered(entity, { UserRoles: [{ RoleID: FILTERED_ROLE }] })).toBe(true);
  });

  it('is not row-filtered when any read the user holds is unfiltered, whichever role brings it', () => {
    expect(ReadIsRowFiltered(entity, { UserRoles: [{ RoleID: OPEN_ROLE }] })).toBe(false);
    expect(ReadIsRowFiltered(entity, { UserRoles: [{ RoleID: FILTERED_ROLE }, { RoleID: OPEN_ROLE }] })).toBe(false);
  });

  it('is not row-filtered when the user holds no read at all (the entity-level filter owns that case), and a Deny row grants nothing', () => {
    expect(ReadIsRowFiltered(entity, { UserRoles: [{ RoleID: 'role-stranger' }] })).toBe(false);
    expect(ReadIsRowFiltered(entity, { UserRoles: [{ RoleID: 'role-denied' }] })).toBe(false);
    expect(ReadIsRowFiltered(entity, { UserRoles: null })).toBe(false);
  });

  it('matches role ids without regard to case or whitespace', () => {
    expect(ReadIsRowFiltered(entity, { UserRoles: [{ RoleID: ` ${FILTERED_ROLE.toUpperCase()} ` }] })).toBe(true);
  });

  it('withholds the key and the row from a row-filtered subscriber, and keeps the rest of the event', () => {
    const shaped = ShapeCacheInvalidationEvent(payload, { UserRoles: [{ RoleID: FILTERED_ROLE }] }, entity);
    expect(shaped.PrimaryKeyValues).toBeUndefined();
    expect(shaped.RecordData).toBeUndefined();
    expect(shaped.EntityName).toBe('Spaces');
    expect(shaped.Action).toBe('save');
    expect(shaped.SourceServerID).toBe('srv');
    expect(shaped.OriginSessionID).toBe('sess');
  });

  it('delivers the event whole to an unfiltered reader, and when the entity or the user is unknown', () => {
    expect(ShapeCacheInvalidationEvent(payload, { UserRoles: [{ RoleID: OPEN_ROLE }] }, entity).PrimaryKeyValues).toBe('ID|abc');
    expect(ShapeCacheInvalidationEvent(payload, { UserRoles: [{ RoleID: OPEN_ROLE }] }, entity).RecordData).toBe('{"Name":"x"}');
    expect(ShapeCacheInvalidationEvent(payload, { UserRoles: [{ RoleID: FILTERED_ROLE }] }, null).PrimaryKeyValues).toBe('ID|abc');
    expect(ShapeCacheInvalidationEvent(payload, undefined, entity).PrimaryKeyValues).toBe('ID|abc');
  });
});
