import { describe, expect, it } from 'vitest';
import { BaseEntity } from '../generic/baseEntity.js';
import { DatabaseProviderBase } from '../generic/databaseProviderBase.js';
import { EntityInfo, EntityPermissionType, EntityUserPermissionInfo } from '../generic/entityInfo.js';
import { EntitySaveOptions, ProviderType } from '../generic/interfaces.js';
import { UserInfo } from '../generic/securityInfo.js';

interface MinimalSaveProvider {
  ProviderType: ProviderType;
  Save: DatabaseProviderBase['Save'];
}

function makeUserPermissionInfo(
  info: EntityInfo,
  user: UserInfo,
  flags: { canRead: boolean; canCreate: boolean; canUpdate: boolean; canDelete: boolean },
): EntityUserPermissionInfo {
  const perms = new EntityUserPermissionInfo();
  perms.ID = 'perm-1';
  perms.Entity = info;
  perms.User = user;
  perms.CanRead = flags.canRead;
  perms.CanCreate = flags.canCreate;
  perms.CanUpdate = flags.canUpdate;
  perms.CanDelete = flags.canDelete;
  return perms;
}

function makeEntityInfo(opts: {
  allowCreateAPI: boolean;
  allowUpdateAPI: boolean;
  virtualEntity?: boolean;
  canCreate: boolean;
  canUpdate: boolean;
}): EntityInfo {
  const info = Object.create(EntityInfo.prototype) as EntityInfo;
  Object.assign(info, {
    ID: 'ent-1',
    Name: 'MJ: Engagement Events',
    AllowCreateAPI: opts.allowCreateAPI,
    AllowUpdateAPI: opts.allowUpdateAPI,
    AllowDeleteAPI: false,
    IncludeInAPI: true,
    VirtualEntity: opts.virtualEntity ?? false,
    ExternalDataSourceID: null,
  });
  info.GetUserRolePermissions = (user: UserInfo): EntityUserPermissionInfo =>
    makeUserPermissionInfo(info, user, {
      canRead: true,
      canCreate: opts.canCreate,
      canUpdate: opts.canUpdate,
      canDelete: false,
    });
  info.GetUserPermisions = (user: UserInfo): EntityUserPermissionInfo =>
    makeUserPermissionInfo(info, user, {
      canRead: true,
      canCreate: opts.allowCreateAPI && opts.canCreate,
      canUpdate: opts.allowUpdateAPI && opts.canUpdate,
      canDelete: false,
    });
  return info;
}

function makeFakeEntity(info: EntityInfo, isSaved: boolean): BaseEntity {
  const entity = Object.create(BaseEntity.prototype) as BaseEntity & {
    EntityInfo: EntityInfo;
    IsSaved: boolean;
    Dirty: boolean;
    TransactionGroup: null;
    RegisterTransactionPreprocessing: () => void;
    RegisterResultHistoryEntry: () => void;
    Fields: never[];
  };
  Object.defineProperty(entity, 'EntityInfo', { value: info, configurable: true });
  Object.defineProperty(entity, 'IsSaved', { value: isSaved, configurable: true });
  Object.defineProperty(entity, 'Dirty', { value: false, configurable: true });
  Object.defineProperty(entity, 'TransactionGroup', { value: null, configurable: true });
  Object.defineProperty(entity, 'Fields', { value: [], configurable: true });
  entity.RegisterTransactionPreprocessing = () => undefined;
  entity.RegisterResultHistoryEntry = () => undefined;
  return entity;
}

function makeProvider(providerType: ProviderType): MinimalSaveProvider {
  const provider = Object.create(DatabaseProviderBase.prototype) as MinimalSaveProvider;
  Object.defineProperty(provider, 'Entities', {
    get: () => [],
    configurable: true,
  });
  Object.defineProperty(provider, 'ProviderType', {
    get: () => providerType,
    configurable: true,
  });
  return provider;
}

function makeUser(): UserInfo {
  const user = Object.create(UserInfo.prototype) as UserInfo;
  Object.assign(user, { ID: 'user-1', Name: 'Developer User', Email: 'dev@example.com' });
  return user;
}

describe('DatabaseProviderBase.Save AllowServerInternalCreate / AllowServerInternalUpdate gates', () => {
  it('blocks Create on AllowCreateAPI=false without AllowServerInternalCreate', async () => {
    const provider = makeProvider(ProviderType.Database);
    const entity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: true, canCreate: true, canUpdate: true }),
      false,
    );
    await expect(provider.Save(entity, makeUser(), new EntitySaveOptions())).rejects.toThrow(
      'CREATE not allowed for entity MJ: Engagement Events',
    );
  });

  it('permits Create on AllowCreateAPI=false with AllowServerInternalCreate on Database provider when user has role CanCreate', async () => {
    const provider = makeProvider(ProviderType.Database);
    const entity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: true, canCreate: true, canUpdate: true }),
      false,
    );
    const opts = new EntitySaveOptions();
    opts.AllowServerInternalCreate = true;
    // Dirty === false returns cleanly (`entity.GetAll()`) after passing the AllowCreateAPI gate (no SQL needed).
    await expect(provider.Save(entity, makeUser(), opts)).resolves.toEqual({});
  });

  it('still blocks Create when user lacks role CanCreate, entity is Virtual, or provider is Network', async () => {
    const opts = new EntitySaveOptions();
    opts.AllowServerInternalCreate = true;

    const dbProvider = makeProvider(ProviderType.Database);
    const deniedUserEntity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: true, canCreate: false, canUpdate: true }),
      false,
    );
    await expect(dbProvider.Save(deniedUserEntity, makeUser(), opts)).rejects.toThrow('CREATE not allowed');

    const virtualEntity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: true, virtualEntity: true, canCreate: true, canUpdate: true }),
      false,
    );
    await expect(dbProvider.Save(virtualEntity, makeUser(), opts)).rejects.toThrow('CREATE not allowed');

    const netProvider = makeProvider(ProviderType.Network);
    const normalEntity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: true, canCreate: true, canUpdate: true }),
      false,
    );
    await expect(netProvider.Save(normalEntity, makeUser(), opts)).rejects.toThrow('CREATE not allowed');
  });

  it('mirrors the exact same server-internal Database+role+non-virtual gate for AllowUpdateAPI=false', async () => {
    const dbProvider = makeProvider(ProviderType.Database);
    const entity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: false, canCreate: true, canUpdate: true }),
      true,
    );
    await expect(dbProvider.Save(entity, makeUser(), new EntitySaveOptions())).rejects.toThrow('UPDATE not allowed');

    const opts = new EntitySaveOptions();
    opts.AllowServerInternalUpdate = true;
    await expect(dbProvider.Save(entity, makeUser(), opts)).resolves.toEqual({});

    const deniedEntity = makeFakeEntity(
      makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: false, canCreate: true, canUpdate: false }),
      true,
    );
    await expect(dbProvider.Save(deniedEntity, makeUser(), opts)).rejects.toThrow('UPDATE not allowed');

    const netProvider = makeProvider(ProviderType.Network);
    await expect(netProvider.Save(entity, makeUser(), opts)).rejects.toThrow('UPDATE not allowed');
  });

  it('keeps BaseEntity.CheckPermissions strictly consistent for AllowServerInternalCreate', () => {
    const info = makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: false, canCreate: true, canUpdate: false });
    const entity = makeFakeEntity(info, false);
    const dbProvider = makeProvider(ProviderType.Database);
    Object.defineProperty(entity, 'ProviderToUse', { value: dbProvider, configurable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: makeUser(), configurable: true });

    expect(entity.CheckPermissions(EntityPermissionType.Create, false)).toBe(false);
    const opts = new EntitySaveOptions();
    opts.AllowServerInternalCreate = true;
    expect(entity.CheckPermissions(EntityPermissionType.Create, false, opts)).toBe(true);
    expect(entity.CheckPermissions(EntityPermissionType.Update, false, opts)).toBe(false);
  });

  it('rejects untyped providers exposing ExecuteSQL without explicit ProviderType.Database in BaseEntity.CheckPermissions (Astra Round 4 M1)', () => {
    const info = makeEntityInfo({ allowCreateAPI: false, allowUpdateAPI: false, canCreate: true, canUpdate: true });
    const entity = makeFakeEntity(info, false);
    const untypedProviderWithExecuteSql = {
      ExecuteSQL: async (): Promise<unknown[]> => [],
    };
    Object.defineProperty(entity, 'ProviderToUse', { value: untypedProviderWithExecuteSql, configurable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: makeUser(), configurable: true });

    const createOpts = new EntitySaveOptions();
    createOpts.AllowServerInternalCreate = true;
    const updateOpts = new EntitySaveOptions();
    updateOpts.AllowServerInternalUpdate = true;

    expect(entity.CheckPermissions(EntityPermissionType.Create, false, createOpts)).toBe(false);
    expect(entity.CheckPermissions(EntityPermissionType.Update, false, updateOpts)).toBe(false);

    // Network provider that also exposes ExecuteSQL must remain rejected as well
    const networkProviderWithExecuteSql = {
      ProviderType: ProviderType.Network,
      ExecuteSQL: async (): Promise<unknown[]> => [],
    };
    Object.defineProperty(entity, 'ProviderToUse', { value: networkProviderWithExecuteSql, configurable: true });
    expect(entity.CheckPermissions(EntityPermissionType.Create, false, createOpts)).toBe(false);
    expect(entity.CheckPermissions(EntityPermissionType.Update, false, updateOpts)).toBe(false);
  });
});
