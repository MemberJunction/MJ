/**
 * Declared columns at the read decisions of the inbox server. A declared column is hidden from a user
 * who may not read something it is made from, though the entity's own field security is off.
 */
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, RunView, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { InboxService } from '../engine/inbox-service.js';
import { SaveInboxUserView } from '../engine/inbox-user-views.js';
import { GetInboxSemanticVectorService } from '../search/inbox-semantic-search.js';
import { DeterministicT0Resolver, DiscoverEmailTargetsFromMetadata, type DeterministicT0BatchCache } from '../registries/base-entity-resolver.js';
import { CreatePrincipalContext } from '../registries/base-agent-extension.js';
import { HasReadableConversationScopeFields } from '../registries/collaboration-scope-guard.js';

const READER_ROLE = 'b1000000-0000-4000-8000-000000000002';
const reader = new UserInfo(null, {
  ID: 'c1000000-0000-4000-8000-000000000001', Name: 'Reader', Email: 'reader@example.com', Type: 'User', IsActive: true,
  UserRoles: [{ UserID: 'c1000000-0000-4000-8000-000000000001', RoleID: READER_ROLE, Role: 'Reader' }],
});

/**
 * An entity whose own field security is off, with a declared column that reads `Vault.Secret`. Only
 * `Vault` closes that field to the reader, so only the effective members hide the declared column.
 */
function declaredWorld(name: string, columns: Array<Record<string, unknown> & { Name: string }>, declared: string): { Provider: IMetadataProvider; Entity: EntityInfo } {
  const entities: EntityInfo[] = [];
  const provider = {
    Entities: entities, CurrentUser: reader,
    EntityByName: (n: string) => entities.find(e => e.Name.toLowerCase() === n.trim().toLowerCase()),
    EntityByID: (id: string) => entities.find(e => UUIDsEqual(e.ID, id)),
  } as unknown as IMetadataProvider;
  const add = (ID: string, Name: string, secured: boolean, fields: Array<Record<string, unknown> & { Name: string }>) => {
    entities.push(new EntityInfo({
      ID, Name, SchemaName: 'x', BaseTable: Name, BaseView: `vw${Name}`, Status: 'Active', IncludeInAPI: true, EnableFieldLevelSecurity: secured,
      Permissions: [{ ID: `${ID}-p`, EntityID: ID, RoleID: READER_ROLE, CanRead: true, CanCreate: true, CanUpdate: true, Type: 'Allow' }],
      Fields: [{ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }, ...fields].map((f, i) => ({
        ID: `${ID.slice(0, -2)}${10 + i}`, EntityID: ID, Sequence: i + 1, Type: 'nvarchar', CodeName: f.Name, ...f,
        EntityFieldPermissions: secured ? [{
          ID: `${ID}-fp${i}`, EntityFieldID: `${ID.slice(0, -2)}${10 + i}`, RoleID: READER_ROLE,
          ReadAccess: f.Name === 'Secret' ? FieldPermissionAccess.Deny : FieldPermissionAccess.Allow,
          UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess,
        }] : [],
      })),
    }, provider));
  };
  const Configuration = JSON.stringify({ DeclaredColumn: { DeclaredIn: 'Metadata', Sources: [{ Entity: 'Vault', Field: 'Secret' }] } });
  add('a1000000-0000-4000-8000-000000000100', name, false, columns.map(c => (c.Name === declared ? { ...c, IsVirtual: true, Configuration } : c)));
  add('a1000000-0000-4000-8000-000000000200', 'Vault', true, [{ Name: 'Secret' }]);
  return { Provider: provider, Entity: entities[0] };
}

const principal = CreatePrincipalContext(reader);
const contacts = (declared: string) =>
  declaredWorld(
    'Contacts',
    [
      { Name: 'Name', IsNameField: true, DefaultInView: true },
      { Name: 'Email', ExtendedType: 'Email', DefaultInView: true },
      { Name: 'WorkEmail', ExtendedType: 'Email', DefaultInView: true },
    ],
    declared,
  );
const row = { ID: 'd1000000-0000-4000-8000-000000000001', Name: 'Hidden Name', Email: 'ann@acme.org', WorkEmail: 'hidden@acme.org' };

/** Private members of the service these tests drive or replace. */
type ServiceInternals = Record<
  'canReadEntity' | 'evaluateAgentListScope' | 'loadSharedAccountPartition' | 'loadInactiveAccountIds' | 'loadVerifiedCachedAccountIds' | 'loadActivePersonalAccountIdsForSemanticSearch' | 'queryPartitionedThreads',
  () => unknown
> & {
  getDeniedReadFields(p: IMetadataProvider, u: UserInfo, entity: string): Set<string>;
  computeSourceManifestHash(entityID: string, recordID: string, fields: Record<string, unknown> | undefined): string;
  isSourceManifestRevokedOrStale(p: IMetadataProvider, u: UserInfo, manifest: unknown): Promise<boolean>;
};

function service(): { Service: InboxService; Internals: ServiceInternals; Query: MockInstance } {
  const svc = new InboxService({ HmacSecret: 'test-declared-columns-secret' });
  const internals = svc as unknown as ServiceInternals;
  vi.spyOn(internals, 'canReadEntity').mockReturnValue(true);
  vi.spyOn(internals, 'evaluateAgentListScope').mockResolvedValue({ Status: 'ok', AllowedAccountIDs: null });
  vi.spyOn(internals, 'loadSharedAccountPartition').mockResolvedValue({ AuthorizedIDs: [], UnauthorizedIDs: [], AllIDs: [] });
  vi.spyOn(internals, 'loadInactiveAccountIds').mockResolvedValue(new UUIDSet());
  vi.spyOn(internals, 'loadVerifiedCachedAccountIds').mockResolvedValue(new UUIDSet(['c1000000-0000-4000-8000-000000000001']));
  vi.spyOn(internals, 'loadActivePersonalAccountIdsForSemanticSearch').mockResolvedValue([]);
  return { Service: svc, Internals: internals, Query: vi.spyOn(internals, 'queryPartitionedThreads').mockResolvedValue({ Threads: [], TotalCount: 0 }) };
}

function stubRunView(results: object[] = []): void {
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
    RunView: async () => ({ Success: true, Results: results }),
    RunViews: async (all: object[]) => all.map(() => ({ Success: true, Results: results })),
  } as unknown as RunView);
}

afterEach(() => vi.restoreAllMocks());

describe('inbox server: hidden declared columns', () => {
  it('the fixture hides the column through the effective set only', () => {
    const { Entity } = contacts('Name');
    expect(Entity.FieldLevelSecurityApplies).toBe(false);
    expect(Entity.GetDeniedReadFields(reader).size).toBe(0);
    expect([...Entity.GetEffectiveDeniedReadFields(reader)]).toEqual(['name']);
  });

  it('conversation scope fields count as unreadable', () => {
    const scope = (declared: string) =>
      HasReadableConversationScopeFields(
        declaredWorld('MJ: Conversations', [{ Name: 'ApplicationScope' }, { Name: 'Title' }], declared).Provider,
        reader,
      );
    expect(scope('Title')).toBe(true);
    expect(scope('ApplicationScope')).toBe(false);
  });

  it('email discovery neither matches on nor shows them', () => {
    const targets = (declared: string) => DiscoverEmailTargetsFromMetadata(contacts(declared).Provider, principal).find((t) => t.EntityName === 'Contacts');
    expect(targets('WorkEmail')?.EmailFields).toEqual(['Email']);
    expect(targets('Name')?.DisplayField).not.toBe('Name');
  });

  it('a verified record comes back without them', async () => {
    const { Provider, Entity } = contacts('Name');
    Object.assign(Provider, { RunView: async () => ({ Success: true, Results: [row] }) });
    const access = await new DeterministicT0Resolver().VerifyLiveRecordAccess(Provider, principal, Entity.ID, row.ID);
    expect(access.Allowed).toBe(true);
    expect(access.ResolvedName).toBeNull();
    expect(JSON.stringify(access)).not.toContain('Hidden Name');
    expect(access.Fields).toMatchObject({ Email: 'ann@acme.org' });
  });

  it('a sender is not matched on one', async () => {
    const lookup = async (declared: string): Promise<string> => {
      const { Provider } = contacts(declared);
      const queries: string[] = [];
      const answer = (params: RunViewParams) => {
        queries.push(JSON.stringify([params.ExtraFilter, params.Fields]));
        return { Success: true, Results: [] };
      };
      Object.assign(Provider, { RunView: async (p: RunViewParams) => answer(p), RunViews: async (all: RunViewParams[]) => all.map(answer) });
      await new DeterministicT0Resolver().ResolveCandidates(
        Provider, principal, 'Hello', 'test-declared-columns-secret', [], [{ EntityName: 'Contacts', DisplayField: 'Name' }], undefined,
        { SenderAddress: 'ann@acme.org', SenderName: 'Ann' },
      );
      return queries.join();
    };
    expect(await lookup('Email')).toContain('WorkEmail');
    expect(await lookup('WorkEmail')).not.toContain('WorkEmail');
  });

  it('rows kept for later messages of the batch do not carry one', async () => {
    const { Provider } = contacts('WorkEmail');
    const answer = () => ({ Success: true, Results: [row] });
    Object.assign(Provider, { RunView: async () => answer(), RunViews: async (all: RunViewParams[]) => all.map(answer) });
    const cache: DeterministicT0BatchCache = new Map();
    await new DeterministicT0Resolver().ResolveCandidates(
      Provider, principal, 'Hello', 'test-declared-columns-secret', [], [{ EntityName: 'Contacts', DisplayField: 'Name' }], cache,
      { SenderAddress: 'ann@acme.org', SenderName: 'Ann' },
    );
    const kept = JSON.stringify([...cache.values()]);
    expect(kept).toContain('ann@acme.org');
    expect(kept).not.toContain('hidden@acme.org');
  });

  it('a custom view may not filter on one', async () => {
    const save = async (declared: string) => {
      const { Provider } = declaredWorld('MJ: Inbox Threads', [{ Name: 'Subject' }, { Name: 'Snippet' }], declared);
      const byName = Provider.EntityByName.bind(Provider);
      Provider.EntityByName = (n: string) => (n === 'MJ: User Views' ? byName('Vault') : byName(n));
      Object.assign(Provider, { GetEntityObject: async () => ({ Save: async () => true, ID: 'v1' }) });
      return SaveInboxUserView(Provider, reader, {
        Name: 'Mine',
        FilterSpec: { Logic: 'and', Filters: [{ Field: 'Subject', Operator: 'contains', Value: 'x' }] },
      } as unknown as Parameters<typeof SaveInboxUserView>[2]);
    };
    expect((await save('Snippet')).Success).toBe(true);
    expect((await save('Subject')).Success).toBe(false);
  });

  it('the thread list does not sort on one', async () => {
    const sort = async (declared: string): Promise<string> => {
      stubRunView();
      const { Service, Query } = service();
      const { Provider } = declaredWorld('MJ: Inbox Threads', [{ Name: 'Subject' }, { Name: 'Snippet' }], declared);
      await Service.ListThreads(Provider, reader, { OrderBy: 'Subject ASC' });
      return JSON.stringify(Query.mock.calls);
    };
    expect(await sort('Snippet')).toContain('LOWER(Subject) ASC');
    expect(await sort('Subject')).not.toContain('LOWER(Subject)');
  });

  it('semantic search does not run for a reader closed to the message body', async () => {
    const search = async (declared: string) => {
      stubRunView();
      const semantic = GetInboxSemanticVectorService();
      vi.spyOn(semantic, 'EnsureAutoConfigured').mockResolvedValue(true);
      vi.spyOn(semantic, 'IsConfigured', 'get').mockReturnValue(true);
      const run = vi.spyOn(semantic, 'SearchPreFiltered').mockResolvedValue([]);
      run.mockClear();
      const { Provider } = declaredWorld('MJ: Inbox Messages', [{ Name: 'BodyPlainText' }, { Name: 'SenderName' }], declared);
      await service().Service.Search(Provider, reader, { Query: 'budget' });
      return run.mock.calls.length;
    };
    expect(await search('SenderName')).toBe(1);
    expect(await search('BodyPlainText')).toBe(0);
  });

  it('generated prose that may rest on one is withdrawn', async () => {
    // The entry names no fields, and its hash matches what the reader sees now: only the hidden column can withdraw it.
    const withdrawn = async (declared: string) => {
      const { Provider, Entity } = contacts(declared);
      Object.assign(Provider, { RunView: async () => ({ Success: true, Results: [row] }) });
      const { Internals } = service();
      const { Fields } = await new DeterministicT0Resolver().VerifyLiveRecordAccess(Provider, principal, Entity.ID, row.ID);
      const SourceHash = Internals.computeSourceManifestHash(Entity.ID, row.ID, Fields);
      return Internals.isSourceManifestRevokedOrStale(Provider, reader, [{ EntityID: Entity.ID, RecordID: row.ID, SourceHash }]);
    };
    expect(await withdrawn('none')).toBe(false);
    expect(await withdrawn('Name')).toBe(true);
  });

  it('the shared lookup of denied fields includes them', () => {
    expect([...service().Internals.getDeniedReadFields(contacts('Name').Provider, reader, 'Contacts')]).toEqual(['name']);
  });
});
