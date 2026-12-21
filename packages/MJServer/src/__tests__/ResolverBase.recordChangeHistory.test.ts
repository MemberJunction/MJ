/**
 * History rows the generated resolvers read with direct SQL reach the API through
 * `MapFieldNamesToCodeNames`; the values of the target entity's encrypted fields come back masked.
 */
import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';

vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return { Config: vi.fn(), Encrypt: vi.fn(), Decrypt: vi.fn(), IsEncrypted: () => false, GetKeyByID: vi.fn() };
        },
    },
    IsEncryptionKeyUnavailable: () => false,
    ReportEncryptionKeyUnavailable: vi.fn(),
}));

import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';

const SECRETS_ID = 'E7000000-0000-0000-0000-000000000001';
const HISTORY_ID = 'E7000000-0000-0000-0000-000000000002';
const CLEAR = 'clear-marker-value';

function field(entityID: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { ID: `f-${entityID}-${name}`, EntityID: entityID, Name: name, Type: 'nvarchar', Length: -1, AllowsNull: true, Status: 'Active', ...extra };
}

const secrets = new EntityInfo({
    ID: SECRETS_ID, Name: 'Secrets', SchemaName: '__mj', BaseTable: 'Secret', BaseView: 'vwSecrets', Status: 'Active',
    EntityFields: [field(SECRETS_ID, 'Values', { Encrypt: true, EncryptionKeyID: 'k', AllowDecryptInAPI: true })],
});
const history = new EntityInfo({
    ID: HISTORY_ID, Name: 'MJ: Record Changes', SchemaName: '__mj', BaseTable: 'RecordChange', BaseView: 'vwRecordChanges', Status: 'Active',
    EntityFields: ['ID', 'EntityID', 'ChangesJSON', 'ChangesDescription', 'FullRecordJSON'].map(n => field(HISTORY_ID, n)),
});

class ProbeResolver extends ResolverBase {}

function mapRow(row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const user = new UserInfo(null, { ID: 'u-1', Name: 'Reader', Email: 'reader@example.test', IsActive: true, UserRoles: [] });
    const entities = [secrets, history];
    const provider = {
        EntityByName: (n: string) => entities.find(e => e.Name === n),
        EntityByID: (id: string) => entities.find(e => e.ID === id),
        Entities: entities,
    } as unknown as IMetadataProvider;
    return (new ProbeResolver() as unknown as {
        MapFieldNamesToCodeNames(
            n: string, r: Record<string, unknown>, u: UserInfo, p: IMetadataProvider, checked: boolean,
        ): Promise<Record<string, unknown>>;
    }).MapFieldNamesToCodeNames('MJ: Record Changes', row, user, provider, true);
}

describe('ResolverBase read path for Record Changes', () => {
    it('masks the encrypted field values a history row holds', async () => {
        const row = await mapRow({
            ID: 'rc-1',
            EntityID: SECRETS_ID,
            ChangesJSON: JSON.stringify({ Values: { field: 'Values', oldValue: 'a', newValue: CLEAR } }),
            ChangesDescription: `Values changed from a to ${CLEAR}`,
            FullRecordJSON: JSON.stringify({ Values: CLEAR }),
        });

        expect(JSON.stringify(row)).not.toContain(CLEAR);
        expect(JSON.parse(row.FullRecordJSON as string)).toEqual({ Values: ENCRYPTED_SENTINEL });
    });
});
