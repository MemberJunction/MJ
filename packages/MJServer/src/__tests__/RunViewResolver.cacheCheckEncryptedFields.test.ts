// ResolverBase pulls in type-graphql decorators, which need the Reflect.metadata polyfill first.
import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';

/**
 * `RunViewsWithCacheCheck` sends the rows of every view that is out of date, either the full set
 * (`stale`) or the changed rows (`differential`). Both go out with the same encrypted-field rule
 * as the other RunView resolvers.
 */

vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return {
                Config: vi.fn().mockResolvedValue(undefined),
                Encrypt: vi.fn(),
                Decrypt: vi.fn(),
                GetKeyByID: vi.fn().mockReturnValue({ Marker: '$ENC$' }),
            };
        },
    },
    IsEncryptionKeyUnavailable: () => false,
    ReportEncryptionKeyUnavailable: vi.fn(),
}));

import { EntityInfo, UserInfo } from '@memberjunction/core';
import type { DatabaseProviderBase, RunViewWithCacheCheckResult } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { RunDynamicViewInput, RunViewResolver, RunViewWithCacheCheckInput } from '../generic/RunViewResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const ENTITY_ID = 'ent-servers-001';
const ENTITY_NAME = 'Servers';
const CLEAR_MARKER = 'clear-marker-value';
const USER = new UserInfo(null, { ID: 'u-1', Name: 'Reader', Email: 'reader@example.test', IsActive: true, UserRoles: [] });

function field(name: string, sequence: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ID: `f-${name}`,
        EntityID: ENTITY_ID,
        Sequence: sequence,
        Name: name,
        Type: 'nvarchar',
        Length: -1,
        AllowsNull: true,
        Status: 'Active',
        ...extra,
    };
}

function serversEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: ENTITY_NAME,
        SchemaName: '__mj',
        BaseTable: 'Server',
        BaseView: 'vwServers',
        Status: 'Active',
        EntityFields: [
            field('ID', 1, { Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true }),
            field('Name', 2),
            field('Secret', 3, { Encrypt: true, EncryptionKeyID: 'k-1', AllowDecryptInAPI: false, SendEncryptedValue: false }),
        ],
    });
}

function fakeProvider(result: RunViewWithCacheCheckResult): DatabaseProviderBase {
    const info = serversEntity();
    return {
        Entities: [info],
        EntityByName: (name: string) => (name === ENTITY_NAME ? info : undefined),
        RunViewsWithCacheCheck: async () => ({ success: true, results: [result] }),
    } as unknown as DatabaseProviderBase;
}

function context(provider: DatabaseProviderBase): AppContext {
    const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
    return { providers: [{ type: 'Read-Only', provider }], userPayload } as unknown as AppContext;
}

function input(): RunViewWithCacheCheckInput[] {
    const params = Object.assign(new RunDynamicViewInput(), { EntityName: ENTITY_NAME });
    return [Object.assign(new RunViewWithCacheCheckInput(), { params })];
}

function providerRow(): Record<string, unknown> {
    return { ID: 'r-1', Name: 'Server one', Secret: CLEAR_MARKER };
}

describe('RunViewsWithCacheCheck encrypted fields', () => {
    it('masks an encrypted field that the API may not decrypt in stale rows', async () => {
        const row = providerRow();
        const provider = fakeProvider({ viewIndex: 0, status: 'stale', results: [row], maxUpdatedAt: '', rowCount: 1 });

        const output = await new RunViewResolver().RunViewsWithCacheCheck(input(), context(provider));

        expect(output.success).toBe(true);
        const data = JSON.parse(output.results[0].Results![0].Data);
        expect(data.Secret).toBe(ENCRYPTED_SENTINEL);
        expect(data.Name).toBe('Server one');
        expect(row.Secret).toBe(CLEAR_MARKER);
    });

    it('masks an encrypted field that the API may not decrypt in differential rows', async () => {
        const row = providerRow();
        const provider = fakeProvider({
            viewIndex: 0,
            status: 'differential',
            differentialData: { updatedRows: [row], deletedRecordIDs: [] },
            maxUpdatedAt: '',
            rowCount: 1,
        });

        const output = await new RunViewResolver().RunViewsWithCacheCheck(input(), context(provider));

        expect(output.success).toBe(true);
        const data = JSON.parse(output.results[0].differentialData!.updatedRows[0].Data);
        expect(data.Secret).toBe(ENCRYPTED_SENTINEL);
        expect(data.Name).toBe('Server one');
        expect(row.Secret).toBe(CLEAR_MARKER);
    });
});
