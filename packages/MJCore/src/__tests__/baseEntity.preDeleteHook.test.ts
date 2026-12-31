import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { ClearAllDataHooks, RegisterDataHook, type PreDeleteHook } from '../generic/dataHooks';
import { EntityInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { UserInfo } from '../generic/securityInfo';
import { ALL_ENTITY_DATA, PRODUCT_ENTITY_ID, MOCK_ROLE_ID } from './mocks/MockEntityData';

class DeleteHookTestEntity extends BaseEntity {
    public SetTestProvider(provider: unknown): void {
        (this as unknown as { _provider: unknown })._provider = provider;
    }
    public SetTestEverSaved(everSaved: boolean): void {
        (this as unknown as { _everSaved: boolean })._everSaved = everSaved;
    }
}

let entities: EntityInfo[];
let productEntityInfo: EntityInfo;
let mockUser: UserInfo;

function createMockUser(): UserInfo {
    return new UserInfo(null, {
        ID: 'user-predelete-001',
        Name: 'Test User',
        Email: 'test@example.com',
        FirstName: 'Test',
        LastName: 'User',
        IsActive: true,
        UserRoles: [{ UserID: 'user-predelete-001', RoleID: MOCK_ROLE_ID, Role: 'Test Role' }],
    });
}

function makeSavedEntity() {
    const deleteSpy = vi.fn().mockResolvedValue(true);
    const mockProvider = {
        Delete: deleteSpy,
        Entities: entities,
        CurrentUser: mockUser,
        LocalCache: null,
        TransactionDepth: 0,
    };
    const entity = new DeleteHookTestEntity(productEntityInfo);
    entity.ContextCurrentUser = mockUser;
    entity.SetTestProvider(mockProvider);
    entity.SetTestEverSaved(true);
    entity.Set('ID', '11111111-1111-4111-8111-111111111111');
    return { entity, deleteSpy };
}

beforeAll(() => {
    entities = ALL_ENTITY_DATA.map(d => new EntityInfo(d));
    mockUser = createMockUser();
    Metadata.Provider = {
        Entities: entities,
        CurrentUser: mockUser,
    } as unknown as ProviderBase;
    productEntityInfo = entities.find(e => e.ID === PRODUCT_ENTITY_ID)!;
});

afterEach(() => {
    ClearAllDataHooks();
});

afterAll(() => {
    ClearAllDataHooks();
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('BaseEntity.Delete PreDelete data hook', () => {
    it('refuses Delete before hitting the provider when a PreDelete hook returns false', async () => {
        const hook = vi.fn<PreDeleteHook>(() => false);
        RegisterDataHook('PreDelete', hook);
        const { entity, deleteSpy } = makeSavedEntity();

        expect(await entity.Delete()).toBe(false);
        expect(hook).toHaveBeenCalledTimes(1);
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('Delete rejected by pre-delete hook');
    });

    it('refuses Delete with the hook message when a PreDelete hook returns a string', async () => {
        const hook = vi.fn<PreDeleteHook>(() => 'Tenant mismatch on delete');
        RegisterDataHook('PreDelete', hook);
        const { entity, deleteSpy } = makeSavedEntity();

        expect(await entity.Delete()).toBe(false);
        expect(hook).toHaveBeenCalledTimes(1);
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('Tenant mismatch on delete');
    });

    it('proceeds to provider.Delete when PreDelete hooks return true', async () => {
        const hook = vi.fn<PreDeleteHook>(() => true);
        RegisterDataHook('PreDelete', hook);
        const { entity, deleteSpy } = makeSavedEntity();

        expect(await entity.Delete()).toBe(true);
        expect(hook).toHaveBeenCalledTimes(1);
        expect(deleteSpy).toHaveBeenCalledTimes(1);
    });
});
