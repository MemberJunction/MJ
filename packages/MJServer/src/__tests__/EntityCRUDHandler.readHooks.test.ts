/**
 * The REST entity reads, updates and deletes by ID run the read hooks of the record's entity: a
 * record the hooks remove for the caller is answered as a record that does not exist, and no value
 * of it is returned or changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetEntityObject } = vi.hoisted(() => ({ mockGetEntityObject: vi.fn() }));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        public GetEntityObject(entityName: string, contextUser?: unknown): Promise<unknown> {
            return mockGetEntityObject(entityName, contextUser);
        }
    }
    return { ...actual, Metadata: MockMetadata, LogError: vi.fn() };
});

import {
    ClearAllDataHooks,
    EntityDeleteOptions,
    PostRunViewHook,
    RegisterDataHook,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import { EntityCRUDHandler } from '../rest/EntityCRUDHandler.js';

const ENTITY_NAME = 'Hooked Customers';

function makeEntity(entityName: string) {
    return {
        CheckPermissions: vi.fn(() => true),
        Set: vi.fn(),
        Validate: vi.fn(() => ({ Success: true, Errors: [] })),
        Save: vi.fn(async () => true),
        Delete: vi.fn(async () => true),
        InnerLoad: vi.fn(async () => true),
        GetDataObject: vi.fn(async () => ({ ID: 'row-1', Name: 'marker' })),
        Dirty: true,
        LatestResult: { Message: '' },
        EntityInfo: { Name: entityName, PrimaryKeys: [{ Name: 'ID' }] },
    };
}

/** A read hook that removes every row of the hooked entity from view reads. */
const hideAll: PostRunViewHook = async (params: RunViewParams, results: RunViewResult): Promise<RunViewResult> =>
    params.EntityName === ENTITY_NAME ? { ...results, Results: [], RowCount: 0, TotalRowCount: 0 } : results;

const user = { ID: 'user-1', Name: 'Tester' } as unknown as UserInfo;
let entity: ReturnType<typeof makeEntity>;

describe('EntityCRUDHandler on an entity guarded by read hooks', () => {
    beforeEach(() => {
        entity = makeEntity(ENTITY_NAME);
        mockGetEntityObject.mockImplementation(async () => entity);
        RegisterDataHook('PostRunView', hideAll);
    });

    afterEach(() => {
        ClearAllDataHooks();
    });

    it('returns the not-found error for a record that the read hooks remove', async () => {
        const result = await EntityCRUDHandler.getEntity(ENTITY_NAME, 'row-1', null, user);

        expect(result.success).toBe(false);
        expect(result.error).toBe(`${ENTITY_NAME} with ID row-1 not found`);
        expect(result.entity).toBeUndefined();
    });

    it('returns not-found without saving when the read hooks remove the record', async () => {
        const result = await EntityCRUDHandler.updateEntity(ENTITY_NAME, 'row-1', { Name: 'X' }, user);

        expect(result.success).toBe(false);
        expect(result.error).toBe(`${ENTITY_NAME} with ID row-1 not found`);
        expect(entity.Set).not.toHaveBeenCalled();
        expect(entity.Save).not.toHaveBeenCalled();
    });

    it('returns not-found without deleting when the read hooks remove the record', async () => {
        const result = await EntityCRUDHandler.deleteEntity(ENTITY_NAME, 'row-1', new EntityDeleteOptions(), user);

        expect(result.success).toBe(false);
        expect(result.error).toBe(`${ENTITY_NAME} with ID row-1 not found`);
        expect(entity.Delete).not.toHaveBeenCalled();
    });

    it('returns a record of another entity that the read hooks keep', async () => {
        entity = makeEntity('Plain Customers');
        const result = await EntityCRUDHandler.getEntity('Plain Customers', 'row-1', null, user);

        expect(result.success).toBe(true);
        expect(result.entity).toEqual({ ID: 'row-1', Name: 'marker' });
    });
});
