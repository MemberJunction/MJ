/**
 * Save/Delete-over-the-wire behavioral tests for the REAL GraphQLDataProvider.
 *
 * The entities are REAL BaseEntity instances over a real EntityInfo fixture, so
 * dirty-field tracking, ReadOnly rules, default values, and CodeName generation are
 * production behavior. Only graphql-request is faked (see ./support/graphQLWire.ts),
 * so every assertion is on the exact mutation document + variables the provider
 * would send to MJAPI, and on how the wire response is applied back to the result.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { EntityDeleteOptions, EntityInfo, EntitySaveOptions, IsConstraintViolation, IsUniqueViolation, TransactionItem, UserInfo } from '@memberjunction/core';
import { ValidationErrorInfo } from '@memberjunction/global';
import { GraphQLTransactionGroup } from '../graphQLTransactionGroup';
import { FakeGraphQLResponseError, GraphQLWire } from './support/graphQLWire';
import {
    BuildCustomerEntityInfo,
    BuildTestUser,
    CreateWireTestProvider,
    ResetGraphQLProviderSingleton,
    TestCustomerEntity,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

/** Narrow the last request's `input` variable to a record after a runtime shape check. */
function lastInputRecord(): Record<string, unknown> {
    const input = GraphQLWire.LastInput;
    expect(input).toBeTypeOf('object');
    return input as Record<string, unknown>;
}

const SIGNED_UP_AT_MS = 1_700_000_000_000;
const CREATED_AT = new Date('2026-01-01T00:00:00Z');
const UPDATED_AT = new Date('2026-02-01T00:00:00Z');

describe('GraphQLDataProvider Save/Delete wire behavior', () => {
    let provider: WireTestGraphQLProvider;
    let user: UserInfo;

    beforeEach(() => {
        GraphQLWire.Reset();
        provider = CreateWireTestProvider();
        provider.RegisterTestEntity(BuildCustomerEntityInfo());
        user = BuildTestUser(provider);
    });

    afterEach(() => {
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        ResetGraphQLProviderSingleton();
    });

    function newCustomer(): TestCustomerEntity {
        const entity = new TestCustomerEntity(BuildCustomerEntityInfo(), provider);
        entity.NewRecord();
        return entity;
    }

    function loadedCustomer(): TestCustomerEntity {
        const entity = new TestCustomerEntity(BuildCustomerEntityInfo(), provider);
        entity.LoadFromData({
            ID: 'CUST-0001',
            Name: 'Old Name',
            'First Name': null,
            Tier: 'Gold',
            IsActive: true,
            Age: 42,
            SignedUpAt: new Date(SIGNED_UP_AT_MS),
            Photo: null,
            __mj_CreatedAt: CREATED_AT,
            __mj_UpdatedAt: UPDATED_AT,
        });
        return entity;
    }

    /** Successful create/update response echoing typical server output. */
    function saveResponse(mutationName: string, values: Record<string, unknown>): Record<string, unknown> {
        return { [mutationName]: values };
    }

    describe('Save — create', () => {
        it('builds a Create mutation named for the schema-prefixed type with a full mapped selection set', async () => {
            const entity = newCustomer();
            entity.Set('Name', 'Acme');
            GraphQLWire.EnqueueResponse(saveResponse('CreateCRMCustomer', { ID: 'NEW-1', Name: 'Acme' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            expect(GraphQLWire.Requests).toHaveLength(1);
            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('mutation CreateCRMCustomer ($input: CreateCRMCustomerInput!)');
            expect(doc).toContain('CreateCRMCustomer(input: $input)');
            // The selection set asks for EVERY field back (mapped CodeNames) so the entity
            // can refresh itself from the server's post-save state
            for (const expected of ['ID', 'Name', 'First_Name', 'Tier', 'IsActive', 'Age', 'SignedUpAt', 'Photo', '_mj__CreatedAt', '_mj__UpdatedAt']) {
                expect(doc).toContain(expected);
            }
            expect(doc).not.toContain('__mj_CreatedAt');
        });

        it('sends only writable fields on create — primary key, read-only, and __mj_ fields are excluded', async () => {
            const entity = newCustomer();
            entity.Set('Name', 'Acme');
            GraphQLWire.EnqueueResponse(saveResponse('CreateCRMCustomer', { ID: 'NEW-1', Name: 'Acme' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            const input = lastInputRecord();
            expect(Object.keys(input).sort()).toEqual(['Age', 'First_Name', 'IsActive', 'Name', 'SignedUpAt', 'Tier']);
        });

        it('converts values per field type: Date → epoch ms, numeric string → number, boolean-ish → boolean', async () => {
            const entity = newCustomer();
            entity.Set('Name', 'Acme');
            entity.Set('Age', '42');
            entity.Set('SignedUpAt', new Date(SIGNED_UP_AT_MS));
            entity.Set('IsActive', '1');
            GraphQLWire.EnqueueResponse(saveResponse('CreateCRMCustomer', { ID: 'NEW-1' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            const input = lastInputRecord();
            expect(input['Age']).toBe(42);
            expect(input['SignedUpAt']).toBe(SIGNED_UP_AT_MS);
            expect(input['IsActive']).toBe(true);
        });

        it('backfills null non-nullable fields from DefaultValue, falling back to empty string', async () => {
            const entity = newCustomer();
            // Name: NOT NULL, no default, never set   → '' fallback
            // Tier: NOT NULL, default 'Standard' — explicitly nulled → default restored
            entity.Set('Tier', null);
            GraphQLWire.EnqueueResponse(saveResponse('CreateCRMCustomer', { ID: 'NEW-1' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            const input = lastInputRecord();
            expect(input['Name']).toBe('');
            expect(input['Tier']).toBe('Standard');
            // Nullable field left null passes through as null
            expect(input['First_Name']).toBeNull();
        });

        it('applies the wire response back: reverse-maps _mj__ fields into NewValues and marks the result successful', async () => {
            const entity = newCustomer();
            entity.Set('Name', 'Acme');
            GraphQLWire.EnqueueResponse(
                saveResponse('CreateCRMCustomer', {
                    ID: 'NEW-1',
                    Name: 'Acme',
                    First_Name: null,
                    Tier: 'Standard',
                    IsActive: true,
                    Age: null,
                    SignedUpAt: null,
                    Photo: null,
                    _mj__CreatedAt: 1_750_000_000_000,
                    _mj__UpdatedAt: 1_750_000_000_000,
                })
            );

            const newValues = await provider.Save(entity, user, new EntitySaveOptions());

            expect(newValues).toEqual({
                ID: 'NEW-1',
                Name: 'Acme',
                First_Name: null,
                Tier: 'Standard',
                IsActive: true,
                Age: null,
                SignedUpAt: null,
                Photo: null,
                __mj_CreatedAt: 1_750_000_000_000,
                __mj_UpdatedAt: 1_750_000_000_000,
            });
            expect(entity.LatestResult.Success).toBe(true);
            expect(entity.LatestResult.Type).toBe('create');
            expect(entity.LatestResult.NewValues).toEqual(newValues);
            // OriginalValues captured for every field by CodeName
            expect(entity.LatestResult.OriginalValues).toHaveLength(10);
        });

        it('omits untouched Deprecated/Disabled fields on Create without calling entity.Get on them, while still sending explicitly dirtied Deprecated fields', async () => {
            const entityId = 'A1B2C3D4-0000-4000-8000-000000000099';
            const detailEntityInfo = new EntityInfo({
                ID: entityId,
                Name: 'ConversationDetails',
                BaseTable: 'ConversationDetail',
                BaseView: 'vwConversationDetails',
                SchemaName: 'MJ',
                Status: 'Active',
                EntityFields: [
                    {
                        ID: `EF-${entityId}-1`,
                        EntityID: entityId,
                        Name: 'ID',
                        Type: 'uniqueidentifier',
                        IsPrimaryKey: true,
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 1,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-2`,
                        EntityID: entityId,
                        Name: 'Message',
                        Type: 'nvarchar',
                        AllowsNull: false,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 2,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-3`,
                        EntityID: entityId,
                        Name: 'ArtifactID',
                        Type: 'uniqueidentifier',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 3,
                        Status: 'Deprecated',
                    },
                    {
                        ID: `EF-${entityId}-4`,
                        EntityID: entityId,
                        Name: 'SuggestedResponses',
                        Type: 'nvarchar',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 4,
                        Status: 'Deprecated',
                    },
                ],
            });
            provider.RegisterTestEntity(detailEntityInfo);

            // Case 1: Create without touching Deprecated fields
            const detail1 = new TestCustomerEntity(detailEntityInfo, provider);
            detail1.NewRecord();
            detail1.Set('Message', 'Hello');
            const accessedFields1: string[] = [];
            const origGet1 = detail1.Get.bind(detail1);
            detail1.Get = (fieldName: string) => {
                accessedFields1.push(fieldName);
                return origGet1(fieldName);
            };

            GraphQLWire.EnqueueResponse(
                saveResponse('CreateMJConversationDetail', {
                    ID: 'DET-1',
                    Message: 'Hello',
                    ArtifactID: null,
                    SuggestedResponses: null,
                })
            );
            await provider.Save(detail1, user, new EntitySaveOptions());

            const input1 = lastInputRecord();
            expect(input1).toHaveProperty('Message', 'Hello');
            expect(input1).not.toHaveProperty('ArtifactID');
            expect(input1).not.toHaveProperty('SuggestedResponses');
            expect(accessedFields1).not.toContain('ArtifactID');
            expect(accessedFields1).not.toContain('SuggestedResponses');

            // Case 2: Create where caller explicitly dirties ArtifactID
            const detail2 = new TestCustomerEntity(detailEntityInfo, provider);
            detail2.NewRecord();
            detail2.Set('Message', 'With legacy artifact');
            detail2.Set('ArtifactID', 'ART-LEGACY-1');

            GraphQLWire.EnqueueResponse(
                saveResponse('CreateMJConversationDetail', {
                    ID: 'DET-2',
                    Message: 'With legacy artifact',
                    ArtifactID: 'ART-LEGACY-1',
                    SuggestedResponses: null,
                })
            );
            await provider.Save(detail2, user, new EntitySaveOptions());

            const input2 = lastInputRecord();
            expect(input2).toHaveProperty('Message', 'With legacy artifact');
            expect(input2).toHaveProperty('ArtifactID', 'ART-LEGACY-1');
            expect(input2).not.toHaveProperty('SuggestedResponses');
        });
    });

    describe('Save — update', () => {
        it('builds an Update mutation with a delta input and a selection set of every loaded non-binary field', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'New Name');
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001', Name: 'New Name' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('mutation UpdateCRMCustomer ($input: UpdateCRMCustomerInput!)');
            expect(doc).toContain('UpdateCRMCustomer(input: $input)');
            // The selection set requests PK, datestamps, the dirty field and every other loaded
            // non-binary field; only the binary Photo column stays out.
            for (const expected of ['ID', 'Name', '_mj__CreatedAt', '_mj__UpdatedAt', 'First_Name', 'Tier', 'IsActive', 'Age', 'SignedUpAt']) {
                expect(doc).toContain(expected);
            }
            expect(doc).not.toContain('Photo');

            const input = lastInputRecord();
            expect(input['ID']).toBe('CUST-0001');
            expect(input['Name']).toBe('New Name');
            // Clean fields are omitted from vars.input on delta update
            expect(input).not.toHaveProperty('Tier');
            expect(input).not.toHaveProperty('IsActive');
            expect(input).not.toHaveProperty('Age');
            expect(input).not.toHaveProperty('SignedUpAt');
            expect(input).not.toHaveProperty('First_Name');
            expect(Object.keys(input).sort()).toEqual(['ID', 'Name', 'OldValues___']);
            expect(entity.LatestResult.Type).toBe('update');
        });

        it('requests clean loaded writable fields in the Update selection set so a concurrent change to an untouched field reaches the entity', async () => {
            // Session B changed Tier to 'Platinum' after this entity was loaded. The server preserves
            // B's Tier on the non-overlapping save and returns the merged row; the client must ask
            // for Tier back or it keeps showing the stale 'Gold'.
            const entity = loadedCustomer();
            entity.Set('Name', 'New Name');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMCustomer', {
                    ID: 'CUST-0001',
                    Name: 'New Name',
                    Tier: 'Platinum',
                    _mj__CreatedAt: CREATED_AT.toISOString(),
                    _mj__UpdatedAt: new Date('2026-03-01T00:00:00Z').toISOString(),
                })
            );

            const savedValues = (await provider.Save(entity, user, new EntitySaveOptions())) as Record<string, unknown>;

            const doc = GraphQLWire.LastRequest.document;
            for (const loadedField of ['First_Name', 'Tier', 'IsActive', 'Age', 'SignedUpAt']) {
                expect(doc, `${loadedField} is loaded and readable, so the response must carry it`).toContain(loadedField);
            }
            // Binary columns stay out of the delta response: they are heavy and never merged concurrently.
            expect(doc).not.toContain('Photo');
            // The INPUT stays delta-only: only the primary key and the dirty field travel to the server.
            expect(Object.keys(lastInputRecord()).sort()).toEqual(['ID', 'Name', 'OldValues___']);
            expect(savedValues['Tier']).toBe('Platinum');
        });

        it('sends delta-only OldValues___ (PK + dirty writable fields) on a single-field update', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'New Name');
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001', Name: 'New Name' }));

            await provider.Save(entity, user, new EntitySaveOptions()); // SkipOldValuesCheck defaults to false

            const input = lastInputRecord();
            const oldValues = input['OldValues___'];
            expect(Array.isArray(oldValues)).toBe(true);
            expect(oldValues).toEqual([
                { Key: 'ID', Value: 'CUST-0001' },
                { Key: 'Name', Value: 'Old Name' },
            ]);
        });

        it('encodes dirty fields of every type into OldValues___ strings (null, boolean, number, Date) and excludes read-only fields', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'New Name');
            entity.Set('First Name', 'Ada');
            entity.Set('IsActive', false);
            entity.Set('Age', 43);
            entity.Set('SignedUpAt', new Date(SIGNED_UP_AT_MS + 60_000));
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001', Name: 'New Name' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            const input = lastInputRecord();
            const oldValues = input['OldValues___'] as Array<{ Key: string; Value: string | null }>;
            expect(oldValues).toEqual([
                { Key: 'ID', Value: 'CUST-0001' },
                { Key: 'Name', Value: 'Old Name' },                     // string old value
                { Key: 'First_Name', Value: null },                     // null stays null
                { Key: 'IsActive', Value: '1' },                        // boolean true → '1'
                { Key: 'Age', Value: '42' },                            // number → string
                { Key: 'SignedUpAt', Value: SIGNED_UP_AT_MS.toString() }, // Date → epoch-ms string
            ]);
            // Clean field (Tier) and read-only fields (Photo, _mj__CreatedAt, _mj__UpdatedAt) are NOT in OldValues___
            const keys = oldValues.map((kv) => kv.Key);
            expect(keys).not.toContain('Tier');
            expect(keys).not.toContain('Photo');
            expect(keys).not.toContain('_mj__CreatedAt');
            expect(keys).not.toContain('_mj__UpdatedAt');
        });

        it('20-field entity update: modifying 1 field sends ONLY PK + that 1 field in vars.input and OldValues___, while the selection set still requests the loaded fields', async () => {
            const entityId = 'A1B2C3D4-0000-4000-8000-000000000020';
            const twentyFields = [
                {
                    ID: `EF-${entityId}-1`,
                    EntityID: entityId,
                    Name: 'ID',
                    Type: 'uniqueidentifier',
                    IsPrimaryKey: true,
                    AllowsNull: false,
                    AllowUpdateAPI: false,
                    AutoIncrement: false,
                    IsVirtual: false,
                    Sequence: 1,
                    Status: 'Active',
                },
                {
                    ID: `EF-${entityId}-2`,
                    EntityID: entityId,
                    Name: 'Description',
                    Type: 'nvarchar',
                    AllowsNull: true,
                    AllowUpdateAPI: true,
                    AutoIncrement: false,
                    IsVirtual: false,
                    Sequence: 2,
                    Status: 'Active',
                },
            ];
            for (let i = 3; i <= 18; i++) {
                twentyFields.push({
                    ID: `EF-${entityId}-${i}`,
                    EntityID: entityId,
                    Name: `Field${i}`,
                    Type: 'nvarchar',
                    AllowsNull: true,
                    AllowUpdateAPI: true,
                    AutoIncrement: false,
                    IsVirtual: false,
                    Sequence: i,
                    Status: 'Active',
                });
            }
            // Add 1 virtual read-only field and 1 read-only timestamp field to bring total to 20
            twentyFields.push(
                {
                    ID: `EF-${entityId}-19`,
                    EntityID: entityId,
                    Name: 'OwnerName',
                    Type: 'nvarchar',
                    AllowsNull: true,
                    AllowUpdateAPI: false,
                    AutoIncrement: false,
                    IsVirtual: true,
                    Sequence: 19,
                    Status: 'Active',
                },
                {
                    ID: `EF-${entityId}-20`,
                    EntityID: entityId,
                    Name: '__mj_UpdatedAt',
                    Type: 'datetimeoffset',
                    AllowsNull: false,
                    AllowUpdateAPI: false,
                    AutoIncrement: false,
                    IsVirtual: false,
                    Sequence: 20,
                    Status: 'Active',
                }
            );
            const wideInfo = new EntityInfo({
                ID: entityId,
                Name: 'WideRecords',
                BaseTable: 'WideRecord',
                BaseView: 'vwWideRecords',
                SchemaName: 'CRM',
                Status: 'Active',
                EntityFields: twentyFields,
            });
            provider.RegisterTestEntity(wideInfo);

            const initialData: Record<string, unknown> = {
                ID: 'WIDE-001',
                Description: 'Initial description',
                OwnerName: 'Alice',
                __mj_UpdatedAt: UPDATED_AT,
            };
            for (let i = 3; i <= 18; i++) {
                initialData[`Field${i}`] = `Value-${i}`;
            }

            const wideEntity = new TestCustomerEntity(wideInfo, provider);
            wideEntity.LoadFromData(initialData);
            expect(wideEntity.Fields).toHaveLength(20);

            // Modify ONLY Description
            wideEntity.Set('Description', 'Updated description');
            const newUpdatedAt = new Date('2026-03-01T00:00:00Z');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMWideRecord', {
                    ID: 'WIDE-001',
                    Description: 'Updated description',
                    _mj__UpdatedAt: newUpdatedAt.toISOString(),
                })
            );

            const savedValues = (await provider.Save(wideEntity, user, new EntitySaveOptions())) as Record<string, unknown>;

            const input = lastInputRecord();
            expect(Object.keys(input).sort()).toEqual(['Description', 'ID', 'OldValues___']);
            expect(input['ID']).toBe('WIDE-001');
            expect(input['Description']).toBe('Updated description');
            expect(input['OldValues___']).toEqual([
                { Key: 'ID', Value: 'WIDE-001' },
                { Key: 'Description', Value: 'Initial description' },
            ]);

            // Selection set requests PK (ID), dirty field (Description), virtual/read-only field (OwnerName),
            // datestamp (_mj__UpdatedAt) and the 16 untouched loaded fields (Field3..Field18), so a
            // concurrent change to any of them comes back with the saved row.
            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('ID');
            expect(doc).toContain('Description');
            expect(doc).toContain('OwnerName');
            expect(doc).toContain('_mj__UpdatedAt');
            for (let i = 3; i <= 18; i++) {
                expect(doc).toContain(`Field${i}`);
            }

            // And Save() merges the delta response onto wideEntity.GetAll() so all 17 clean loaded fields remain present
            expect(savedValues['ID']).toBe('WIDE-001');
            expect(savedValues['Description']).toBe('Updated description');
            expect(savedValues['OwnerName']).toBe('Alice');
            for (let i = 3; i <= 18; i++) {
                expect(savedValues[`Field${i}`]).toBe(`Value-${i}`);
            }
        });

        it('includes computed/virtual/read-only fields (e.g., DisplayName) in Update selection set even when only a scalar field (FirstName) is dirty', async () => {
            const entityId = 'A1B2C3D4-0000-4000-8000-000000000022';
            const personEntityInfo = new EntityInfo({
                ID: entityId,
                Name: 'People',
                BaseTable: 'Person',
                BaseView: 'vwPeople',
                SchemaName: 'CRM',
                Status: 'Active',
                EntityFields: [
                    {
                        ID: `EF-${entityId}-1`,
                        EntityID: entityId,
                        Name: 'ID',
                        Type: 'uniqueidentifier',
                        IsPrimaryKey: true,
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 1,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-2`,
                        EntityID: entityId,
                        Name: 'FirstName',
                        Type: 'nvarchar',
                        AllowsNull: false,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 2,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-3`,
                        EntityID: entityId,
                        Name: 'LastName',
                        Type: 'nvarchar',
                        AllowsNull: false,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 3,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-4`,
                        EntityID: entityId,
                        Name: 'DisplayName',
                        Type: 'nvarchar',
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: true,
                        IsComputed: true,
                        Sequence: 4,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-5`,
                        EntityID: entityId,
                        Name: 'Notes',
                        Type: 'nvarchar',
                        Length: -1,
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 5,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-6`,
                        EntityID: entityId,
                        Name: '__mj_UpdatedAt',
                        Type: 'datetimeoffset',
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 6,
                        Status: 'Active',
                    },
                ],
            });
            provider.RegisterTestEntity(personEntityInfo);

            const person = new TestCustomerEntity(personEntityInfo, provider);
            person.LoadFromData({
                ID: '4FF5A9B0-008A-57E4-9DF6-002290210A26',
                FirstName: 'Quinny',
                LastName: 'Broadcast',
                DisplayName: 'Quinny Broadcast',
                Notes: 'Large untouched notes payload',
                __mj_UpdatedAt: UPDATED_AT,
            });

            // Change ONLY FirstName (a scalar field, not a foreign key)
            person.Set('FirstName', 'Quinton');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMPerson', {
                    ID: '4FF5A9B0-008A-57E4-9DF6-002290210A26',
                    FirstName: 'Quinton',
                    DisplayName: 'Quinton Broadcast',
                    _mj__UpdatedAt: UPDATED_AT.toISOString(),
                })
            );

            const savedValues = (await provider.Save(person, user, new EntitySaveOptions())) as Record<string, unknown>;

            const doc = GraphQLWire.LastRequest.document;
            // Selection set includes ID, dirty FirstName, computed/virtual DisplayName, and _mj__UpdatedAt
            expect(doc).toContain('ID');
            expect(doc).toContain('FirstName');
            expect(doc).toContain('DisplayName');
            expect(doc).toContain('_mj__UpdatedAt');
            // Untouched writable fields LastName and Notes are requested back but never sent as input
            expect(doc).toContain('LastName');
            expect(doc).toContain('Notes');

            const input = lastInputRecord();
            expect(Object.keys(input).sort()).toEqual(['FirstName', 'ID', 'OldValues___']);
            // Returned values have the updated DisplayName from the backend AND preserve untouched LastName/Notes
            expect(savedValues['FirstName']).toBe('Quinton');
            expect(savedValues['DisplayName']).toBe('Quinton Broadcast');
            expect(savedValues['LastName']).toBe('Broadcast');
            expect(savedValues['Notes']).toBe('Large untouched notes payload');
        });

        it('includes server-derived fields (WhereClause, SmartFilterWhereClause, SmartFilterExplanation) in UpdateMJUserView selection set when SmartFilterPrompt is modified', async () => {
            const entityId = 'A1B2C3D4-0000-4000-8000-000000000099';
            const userViewEntityInfo = new EntityInfo({
                ID: entityId,
                Name: 'MJ: User Views',
                BaseTable: 'UserView',
                BaseView: 'vwUserViews',
                SchemaName: '__mj',
                Status: 'Active',
                EntityFields: [
                    {
                        ID: `EF-${entityId}-1`,
                        EntityID: entityId,
                        Name: 'ID',
                        Type: 'uniqueidentifier',
                        IsPrimaryKey: true,
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 1,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-2`,
                        EntityID: entityId,
                        Name: 'Name',
                        Type: 'nvarchar',
                        AllowsNull: false,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 2,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-3`,
                        EntityID: entityId,
                        Name: 'SmartFilterEnabled',
                        Type: 'bit',
                        AllowsNull: false,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 3,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-4`,
                        EntityID: entityId,
                        Name: 'SmartFilterPrompt',
                        Type: 'nvarchar',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 4,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-5`,
                        EntityID: entityId,
                        Name: 'WhereClause',
                        Type: 'nvarchar',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 5,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-6`,
                        EntityID: entityId,
                        Name: 'SmartFilterWhereClause',
                        Type: 'nvarchar',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 6,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-7`,
                        EntityID: entityId,
                        Name: 'SmartFilterExplanation',
                        Type: 'nvarchar',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 7,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-8`,
                        EntityID: entityId,
                        Name: '__mj_UpdatedAt',
                        Type: 'datetimeoffset',
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 8,
                        Status: 'Active',
                    },
                ],
            });
            provider.RegisterTestEntity(userViewEntityInfo);

            const view = new TestCustomerEntity(userViewEntityInfo, provider);
            view.LoadFromData({
                ID: 'A014C770-33C8-42DC-9E6A-E420E4ABE067',
                Name: 'AI Agents — Active Agents',
                SmartFilterEnabled: true,
                SmartFilterPrompt: '',
                WhereClause: '',
                SmartFilterWhereClause: null,
                SmartFilterExplanation: null,
                __mj_UpdatedAt: UPDATED_AT,
            });

            // User enters a Smart Filter prompt on the client; WhereClause is generated server-side during MJUserViewEntityServer.Save()
            view.Set('SmartFilterPrompt', 'Starts with A, eh?');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateMJUserView', {
                    ID: 'A014C770-33C8-42DC-9E6A-E420E4ABE067',
                    SmartFilterPrompt: 'Starts with A, eh?',
                    WhereClause: "Name LIKE 'A%'",
                    SmartFilterWhereClause: "Name LIKE 'A%'",
                    SmartFilterExplanation: "Filtering for AI agents whose names begin with the letter 'A'.",
                    _mj__UpdatedAt: UPDATED_AT.toISOString(),
                })
            );

            const savedValues = (await provider.Save(view, user, new EntitySaveOptions())) as Record<string, unknown>;

            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('SmartFilterPrompt');
            expect(doc).toContain('WhereClause');
            expect(doc).toContain('SmartFilterWhereClause');
            expect(doc).toContain('SmartFilterExplanation');
            // The clean loaded Name is requested back too, but never sent as input.
            expect(doc).toContain('\n                    Name\n');

            const input = lastInputRecord();
            expect(Object.keys(input).sort()).toEqual(['ID', 'OldValues___', 'SmartFilterPrompt']);
            expect(savedValues['WhereClause']).toBe("Name LIKE 'A%'");
            expect(savedValues['SmartFilterWhereClause']).toBe("Name LIKE 'A%'");
            expect(savedValues['SmartFilterExplanation']).toBe("Filtering for AI agents whose names begin with the letter 'A'.");
        });

        it('includes virtual fields in the Update selection set when a foreign key field is dirty', async () => {
            const entityId = 'A1B2C3D4-0000-4000-8000-000000000021';
            const fkEntityInfo = new EntityInfo({
                ID: entityId,
                Name: 'Products',
                BaseTable: 'Product',
                BaseView: 'vwProducts',
                SchemaName: 'CRM',
                Status: 'Active',
                EntityFields: [
                    {
                        ID: `EF-${entityId}-1`,
                        EntityID: entityId,
                        Name: 'ID',
                        Type: 'uniqueidentifier',
                        IsPrimaryKey: true,
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 1,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-2`,
                        EntityID: entityId,
                        Name: 'Name',
                        Type: 'nvarchar',
                        AllowsNull: false,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 2,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-3`,
                        EntityID: entityId,
                        Name: 'CategoryID',
                        Type: 'uniqueidentifier',
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        AutoIncrement: false,
                        IsVirtual: false,
                        RelatedEntityID: 'CAT-ENTITY-ID',
                        Sequence: 3,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-4`,
                        EntityID: entityId,
                        Name: 'Category',
                        Type: 'nvarchar',
                        AllowsNull: true,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: true,
                        Sequence: 4,
                        Status: 'Active',
                    },
                    {
                        ID: `EF-${entityId}-5`,
                        EntityID: entityId,
                        Name: '__mj_UpdatedAt',
                        Type: 'datetimeoffset',
                        AllowsNull: false,
                        AllowUpdateAPI: false,
                        AutoIncrement: false,
                        IsVirtual: false,
                        Sequence: 5,
                        Status: 'Active',
                    },
                ],
            });
            provider.RegisterTestEntity(fkEntityInfo);

            const product = new TestCustomerEntity(fkEntityInfo, provider);
            product.LoadFromData({
                ID: 'PROD-1',
                Name: 'Widget',
                CategoryID: 'CAT-OLD',
                Category: 'Hardware',
                __mj_UpdatedAt: UPDATED_AT,
            });

            // Dirty the foreign key CategoryID
            product.Set('CategoryID', 'CAT-NEW');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMProduct', {
                    ID: 'PROD-1',
                    CategoryID: 'CAT-NEW',
                    Category: 'Electronics',
                    _mj__UpdatedAt: UPDATED_AT.toISOString(),
                })
            );

            const savedValues = (await provider.Save(product, user, new EntitySaveOptions())) as Record<string, unknown>;

            const doc = GraphQLWire.LastRequest.document;
            // Selection set includes PK, dirty FK (CategoryID), virtual joined display field (Category), and datestamp
            expect(doc).toContain('ID');
            expect(doc).toContain('CategoryID');
            expect(doc).toContain('Category');
            expect(doc).toContain('_mj__UpdatedAt');
            // The clean scalar field Name is requested back so a concurrent change to it is not lost
            expect(doc).toContain('\n                    Name\n');

            // Merged return values have refreshed Category AND preserved clean Name
            expect(savedValues['CategoryID']).toBe('CAT-NEW');
            expect(savedValues['Category']).toBe('Electronics');
            expect(savedValues['Name']).toBe('Widget');
        });

        it('preserves NotLoaded === true on unloaded fields while keeping clean loaded fields NotLoaded === false after delta Update', async () => {
            class PermissiveCustomerEntity extends TestCustomerEntity {
                public override CheckPermissions(): boolean {
                    return true;
                }
            }
            const entity = new PermissiveCustomerEntity(BuildCustomerEntityInfo(), provider);
            entity.ContextCurrentUser = user;
            // Partial load: Photo and Age are omitted from the source, so they start NotLoaded === true
            entity.LoadFromData({
                ID: 'CUST-0001',
                Name: 'Old Name',
                'First Name': 'Ada',
                Tier: 'Gold',
                IsActive: true,
                SignedUpAt: new Date(SIGNED_UP_AT_MS),
                __mj_CreatedAt: CREATED_AT,
                __mj_UpdatedAt: UPDATED_AT,
            });
            expect(entity.GetFieldByName('Photo').NotLoaded).toBe(true);
            expect(entity.GetFieldByName('Age').NotLoaded).toBe(true);
            expect(entity.GetFieldByName('Tier').NotLoaded).toBe(false);

            entity.Set('Name', 'Updated Name');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMCustomer', {
                    ID: 'CUST-0001',
                    Name: 'Updated Name',
                    _mj__CreatedAt: CREATED_AT.toISOString(),
                    _mj__UpdatedAt: new Date('2026-03-01T00:00:00Z').toISOString(),
                })
            );

            const saved = await entity.Save();
            expect(saved).toBe(true);
            // NotLoaded fields are never requested back; loaded ones are.
            const doc = GraphQLWire.LastRequest.document;
            expect(doc).not.toContain('Photo');
            expect(doc).not.toContain('Age');
            expect(doc).toContain('Tier');
            expect(entity.Get('Name')).toBe('Updated Name');
            expect(entity.Get('Tier')).toBe('Gold');
            expect(entity.Get('First Name')).toBe('Ada');
            expect(entity.GetFieldByName('Tier').NotLoaded).toBe(false);
            expect(entity.GetFieldByName('First Name').NotLoaded).toBe(false);
            expect(entity.GetFieldByName('Photo').NotLoaded).toBe(true);
            expect(entity.GetFieldByName('Age').NotLoaded).toBe(true);
        });

        it('requests ONLY PK and datestamps when SaveReturnMode is datestamps_only', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'Datestamps Only Update');
            const newUpdatedAt = new Date('2026-03-05T00:00:00Z');
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMCustomer', {
                    ID: 'CUST-0001',
                    _mj__CreatedAt: CREATED_AT.toISOString(),
                    _mj__UpdatedAt: newUpdatedAt.toISOString(),
                })
            );

            const options = new EntitySaveOptions();
            options.SaveReturnMode = 'datestamps_only';
            const savedValues = (await provider.Save(entity, user, options)) as Record<string, unknown>;

            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('ID');
            expect(doc).toContain('_mj__CreatedAt');
            expect(doc).toContain('_mj__UpdatedAt');
            // Even the dirty field Name is omitted from the selection set in datestamps_only mode
            expect(doc).not.toContain('\n                    Name\n');
            expect(doc).not.toContain('Tier');

            // Merged return values retain caller-set Name and clean Tier alongside updated timestamps
            expect(savedValues['Name']).toBe('Datestamps Only Update');
            expect(savedValues['Tier']).toBe('Gold');
        });

        it('includes __mj_CreatedByUserID and __mj_UpdatedByUserID in datestamps_only selection when entity defines them', async () => {
            const baseEntityInfo = BuildCustomerEntityInfo();
            const auditedEntityInfo = new EntityInfo({
                ...baseEntityInfo,
                Fields: [
                    ...baseEntityInfo.Fields,
                    {
                        ID: 'f-created-by',
                        EntityID: baseEntityInfo.ID,
                        Name: '__mj_CreatedByUserID',
                        Type: 'uniqueidentifier',
                        AllowsNull: true,
                        IsPrimaryKey: false,
                        IsVirtual: false,
                        AllowUpdateAPI: false,
                    },
                    {
                        ID: 'f-updated-by',
                        EntityID: baseEntityInfo.ID,
                        Name: '__mj_UpdatedByUserID',
                        Type: 'uniqueidentifier',
                        AllowsNull: true,
                        IsPrimaryKey: false,
                        IsVirtual: false,
                        AllowUpdateAPI: false,
                    },
                ],
            });
            provider.RegisterTestEntity(auditedEntityInfo);
            const entity = new TestCustomerEntity(auditedEntityInfo, provider);
            entity.LoadFromData({
                ID: 'CUST-0001',
                Name: 'Old Name',
                'First Name': null,
                Tier: 'Gold',
                IsActive: true,
                Age: 42,
                SignedUpAt: new Date(SIGNED_UP_AT_MS),
                Photo: null,
                __mj_CreatedAt: CREATED_AT,
                __mj_UpdatedAt: UPDATED_AT,
                __mj_CreatedByUserID: '11111111-1111-4111-8111-111111111111',
                __mj_UpdatedByUserID: '11111111-1111-4111-8111-111111111111',
            });
            entity.Set('Name', 'Audited Datestamps Update');

            const newUpdatedAt = new Date('2026-03-06T00:00:00Z');
            const editorId = '22222222-2222-4222-8222-222222222222';
            GraphQLWire.EnqueueResponse(
                saveResponse('UpdateCRMCustomer', {
                    ID: 'CUST-0001',
                    _mj__CreatedAt: CREATED_AT.toISOString(),
                    _mj__UpdatedAt: newUpdatedAt.toISOString(),
                    _mj__CreatedByUserID: '11111111-1111-4111-8111-111111111111',
                    _mj__UpdatedByUserID: editorId,
                })
            );

            const options = new EntitySaveOptions();
            options.SaveReturnMode = 'datestamps_only';
            const savedValues = (await provider.Save(entity, user, options)) as Record<string, unknown>;

            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('_mj__CreatedByUserID');
            expect(doc).toContain('_mj__UpdatedByUserID');
            expect(doc).not.toContain('\n                    Name\n');
            expect(savedValues['__mj_UpdatedByUserID']).toBe(editorId);
        });

        it('sends all loaded writable fields in input and OldValues___ and requests all readable fields when options.IgnoreDirtyState is true', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'New Name');
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001', Name: 'New Name' }));

            const options = new EntitySaveOptions();
            options.IgnoreDirtyState = true;
            await provider.Save(entity, user, options);

            const doc = GraphQLWire.LastRequest.document;
            for (const expected of ['ID', 'Name', 'First_Name', 'Tier', 'IsActive', 'Age', 'SignedUpAt', 'Photo', '_mj__CreatedAt', '_mj__UpdatedAt']) {
                expect(doc).toContain(expected);
            }

            const input = lastInputRecord();
            expect(Object.keys(input).sort()).toEqual([
                'Age',
                'First_Name',
                'ID',
                'IsActive',
                'Name',
                'OldValues___',
                'SignedUpAt',
                'Tier',
            ]);
            expect(input['ID']).toBe('CUST-0001');
            expect(input['Name']).toBe('New Name');
            expect(input['Tier']).toBe('Gold');
            expect(input['IsActive']).toBe(true);
            expect(input['Age']).toBe(42);
            expect(input['SignedUpAt']).toBe(SIGNED_UP_AT_MS);

            const oldValues = input['OldValues___'] as Array<{ Key: string; Value: string | null }>;
            expect(oldValues).toEqual([
                { Key: 'ID', Value: 'CUST-0001' },
                { Key: 'Name', Value: 'Old Name' },
                { Key: 'First_Name', Value: null },
                { Key: 'Tier', Value: 'Gold' },
                { Key: 'IsActive', Value: '1' },
                { Key: 'Age', Value: '42' },
                { Key: 'SignedUpAt', Value: SIGNED_UP_AT_MS.toString() },
            ]);
        });

        it('omits OldValues___ when SkipOldValuesCheck is true', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'New Name');
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001' }));

            const options = new EntitySaveOptions();
            options.SkipOldValuesCheck = true;
            await provider.Save(entity, user, options);

            expect(Object.prototype.hasOwnProperty.call(lastInputRecord(), 'OldValues___')).toBe(false);
        });

        it('mirrors the client-side RestoreContext onto the mutation input as RestoreContext___', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'Restored Name');
            entity.SetRestoreContext('CHANGE-123', 'undo bad edit');
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            expect(lastInputRecord()['RestoreContext___']).toEqual({
                SourceChangeID: 'CHANGE-123',
                Reason: 'undo bad edit',
            });

            // and absent when no restore context is set
            const plain = loadedCustomer();
            plain.Set('Name', 'Another');
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001' }));
            await provider.Save(plain, user, new EntitySaveOptions());
            expect(Object.prototype.hasOwnProperty.call(lastInputRecord(), 'RestoreContext___')).toBe(false);
        });

        it('never sends a clone context: clones run on the server, and a client-supplied one would forge lineage', async () => {
            const entity = loadedCustomer();
            entity.Set('Name', 'Cloned Name');
            entity.SetCloneContext({
                CloneLogID: 'CLONE-LOG-001',
                SourceEntityName: 'Customers',
                SourceRecordID: 'CUST-ORIG',
                RootEntityName: 'Customers',
                RootSourceRecordID: 'CUST-ORIG',
                RootTargetRecordID: 'CUST-0001',
                Depth: 0,
                Route: 'RootSave',
                FieldChangeSummary: [],
            });
            GraphQLWire.EnqueueResponse(saveResponse('UpdateCRMCustomer', { ID: 'CUST-0001' }));

            await provider.Save(entity, user, new EntitySaveOptions());

            expect(Object.prototype.hasOwnProperty.call(lastInputRecord(), 'CloneContext___')).toBe(false);
        });
    });

    describe('Save — short circuits and errors', () => {
        it('IsParentEntitySave returns current entity state without any wire call', async () => {
            const entity = loadedCustomer();
            const options = new EntitySaveOptions();
            options.IsParentEntitySave = true;

            const result = await provider.Save(entity, user, options);

            expect(GraphQLWire.Requests).toHaveLength(0);
            expect(result).toEqual(entity.GetAll());
            expect(entity.LatestResult.Success).toBe(true);
        });

        it('IsParentEntityDelete returns true without any wire call (MJ#4864)', async () => {
            const entity = loadedCustomer();
            const options = new EntityDeleteOptions();
            options.IsParentEntityDelete = true;

            const result = await provider.Delete(entity, options, user);

            expect(GraphQLWire.Requests).toHaveLength(0);
            expect(result).toBe(true);
            expect(entity.LatestResult?.Success).toBe(true);
            expect(entity.LatestResult?.Type).toBe('delete');
        });

        it('surfaces the first GraphQL error message into LatestResult and returns null', async () => {
            const entity = newCustomer();
            entity.Set('Name', 'Acme');
            GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Permission denied for Customers', 'FORBIDDEN'));

            const result = await provider.Save(entity, user, new EntitySaveOptions());

            expect(result).toBeNull();
            expect(entity.LatestResult.Success).toBe(false);
            expect(entity.LatestResult.Message).toBe('Permission denied for Customers');
        });

        it('treats a response without the mutation key as a failure', async () => {
            const entity = newCustomer();
            entity.Set('Name', 'Acme');
            GraphQLWire.EnqueueResponse({ SomethingElse: {} });

            const result = await provider.Save(entity, user, new EntitySaveOptions());

            expect(result).toBeNull();
            expect(entity.LatestResult.Success).toBe(false);
            expect(entity.LatestResult.Message).toContain('Save failed for');
        });

        it('queues a TransactionItem (no wire call) when the entity belongs to a transaction group', async () => {
            class InspectableTransactionGroup extends GraphQLTransactionGroup {
                public get Pending(): TransactionItem[] {
                    return this.PendingTransactions;
                }
            }
            const group = new InspectableTransactionGroup(provider);
            const entity = newCustomer();
            entity.TransactionGroup = group;
            entity.Set('Name', 'Queued Co');

            const result = await provider.Save(entity, user, new EntitySaveOptions());

            expect(result).toBe(true); // TG saves always return true immediately
            expect(GraphQLWire.Requests).toHaveLength(0);
            expect(group.Pending).toHaveLength(1);
            const item = group.Pending[0];
            expect(item.OperationType).toBe('Create');
            expect(item.Instruction).toContain('CreateCRMCustomer(input: $input)');
            expect(item.ExtraData).toEqual({
                mutationName: 'CreateCRMCustomer',
                mutationInputTypes: [{ varName: 'input', inputType: 'CreateCRMCustomerInput!' }],
            });
            expect(item.Vars).toEqual({ input: expect.objectContaining({ Name: 'Queued Co' }) });
        });

        it('carries an update\'s OldValues on the queued TransactionItem so the group can send them', async () => {
            class InspectableTransactionGroup extends GraphQLTransactionGroup {
                public get Pending(): TransactionItem[] {
                    return this.PendingTransactions;
                }
            }
            const group = new InspectableTransactionGroup(provider);
            const entity = loadedCustomer();
            entity.TransactionGroup = group;
            entity.Set('Name', 'New Name');

            expect(await provider.Save(entity, user, new EntitySaveOptions())).toBe(true);

            expect(GraphQLWire.Requests).toHaveLength(0);
            expect(group.Pending[0].OperationType).toBe('Update');
            expect(group.Pending[0].ExtraData.oldValues).toEqual([
                { Key: 'ID', Value: 'CUST-0001' },
                { Key: 'Name', Value: 'Old Name' },
            ]);
        });

        it('carries no OldValues on a queued update when SkipOldValuesCheck is true', async () => {
            class InspectableTransactionGroup extends GraphQLTransactionGroup {
                public get Pending(): TransactionItem[] {
                    return this.PendingTransactions;
                }
            }
            const group = new InspectableTransactionGroup(provider);
            const entity = loadedCustomer();
            entity.TransactionGroup = group;
            entity.Set('Name', 'New Name');
            const options = new EntitySaveOptions();
            options.SkipOldValuesCheck = true;

            await provider.Save(entity, user, options);

            expect(group.Pending[0].ExtraData.oldValues).toBeUndefined();
        });
    });

    describe('Delete', () => {
        it('builds the Delete mutation with typed primary-key parameters and a DeleteOptionsInput', async () => {
            const entity = loadedCustomer();
            GraphQLWire.EnqueueResponse({ DeleteCRMCustomer: { ID: 'CUST-0001' } });

            const deleted = await provider.Delete(entity, new EntityDeleteOptions(), user);

            expect(deleted).toBe(true);
            const doc = GraphQLWire.LastRequest.document;
            expect(doc).toContain('mutation DeleteCRMCustomer ($ID: String!, $options___: DeleteOptionsInput!)');
            expect(doc).toContain('DeleteCRMCustomer(ID: $ID, options___: $options___)');
            expect(GraphQLWire.LastRequest.variables).toEqual({
                ID: 'CUST-0001',
                options___: {
                    SkipEntityAIActions: false,
                    SkipEntityActions: false,
                    ReplayOnly: false,
                    IsParentEntityDelete: false,
                    SkipRecordChanges: false,
                },
            });
            expect(entity.LatestResult.Success).toBe(true);
            expect(entity.LatestResult.Type).toBe('delete');
        });

        it('passes explicit delete options through', async () => {
            const entity = loadedCustomer();
            GraphQLWire.EnqueueResponse({ DeleteCRMCustomer: { ID: 'CUST-0001' } });

            const options = new EntityDeleteOptions();
            options.SkipEntityAIActions = true;
            options.ReplayOnly = true;
            await provider.Delete(entity, options, user);

            expect(GraphQLWire.LastRequest.variables).toEqual({
                ID: 'CUST-0001',
                options___: {
                    SkipEntityAIActions: true,
                    SkipEntityActions: false,
                    ReplayOnly: true,
                    IsParentEntityDelete: false,
                    SkipRecordChanges: false,
                },
            });
        });

        it('fails when the server echoes a mismatched primary key', async () => {
            const entity = loadedCustomer();
            GraphQLWire.EnqueueResponse({ DeleteCRMCustomer: { ID: 'DIFFERENT-ID' } });

            const deleted = await provider.Delete(entity, new EntityDeleteOptions(), user);

            expect(deleted).toBe(false);
            expect(entity.LatestResult.Success).toBe(false);
            expect(entity.LatestResult.Message).toContain('Primary key value mismatch');
        });

        it('accepts a UUID primary key the server echoes in another casing', async () => {
            const entity = new TestCustomerEntity(BuildCustomerEntityInfo(), provider);
            entity.LoadFromData({ ID: '8e56c3f7-b401-4684-b778-661756e947d8', Name: 'Lower-cased key', 'First Name': null, Tier: 'Gold', IsActive: true, Age: 42, SignedUpAt: new Date(SIGNED_UP_AT_MS), Photo: null, __mj_CreatedAt: CREATED_AT, __mj_UpdatedAt: UPDATED_AT });
            GraphQLWire.EnqueueResponse({ DeleteCRMCustomer: { ID: '8E56C3F7-B401-4684-B778-661756E947D8' } });

            const deleted = await provider.Delete(entity, new EntityDeleteOptions(), user);

            expect(deleted).toBe(true);
            expect(entity.LatestResult.Success).toBe(true);
        });

        it('fails when the response lacks the mutation key', async () => {
            const entity = loadedCustomer();
            GraphQLWire.EnqueueResponse({ SomethingElse: {} });

            const deleted = await provider.Delete(entity, new EntityDeleteOptions(), user);

            expect(deleted).toBe(false);
            expect(entity.LatestResult.Message).toContain('Delete failed for Customers');
        });

        it('surfaces the first GraphQL error message on wire failure', async () => {
            const entity = loadedCustomer();
            GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Delete blocked by dependency', 'DEPENDENCY_ERROR'));

            const deleted = await provider.Delete(entity, new EntityDeleteOptions(), user);

            expect(deleted).toBe(false);
            expect(entity.LatestResult.Success).toBe(false);
            expect(entity.LatestResult.Message).toBe('Delete blocked by dependency');
        });
    });
});

/**
 * A refusal's STRUCTURE crossing the wire (the message already does — see the failure cases above).
 *
 * The server's `ResolverBase` throws a validation refusal as `GraphQLError(CompleteMessage, {
 * extensions: { code, entityName, validationErrors } })`, where `validationErrors` is
 * `LatestResult.Errors` flattened to plain `{ Source, Message, Value, Type }` objects. The provider
 * must put those back on the client entity's `LatestResult.Errors` as real `ValidationErrorInfo`
 * instances — the form paints fields from that array by `Source === FieldName`, exactly as it does
 * after a local `Validate()` refusal. Without the extension, `Errors` must stay empty so a plain SQL
 * or permission failure is not mistaken for a field problem.
 */
describe("GraphQLDataProvider rehydrates a refusal's validationErrors extension", () => {
    let provider: WireTestGraphQLProvider;
    let user: UserInfo;

    beforeEach(() => {
        GraphQLWire.Reset();
        provider = CreateWireTestProvider();
        provider.RegisterTestEntity(BuildCustomerEntityInfo());
        user = BuildTestUser(provider);
    });

    afterEach(() => {
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        ResetGraphQLProviderSingleton();
    });

    function loaded(): TestCustomerEntity {
        const entity = new TestCustomerEntity(BuildCustomerEntityInfo(), provider);
        entity.LoadFromData({ ID: 'CUST-0001', Name: 'Old Name', 'First Name': null, Tier: 'Gold', IsActive: true, Age: 42, SignedUpAt: new Date(SIGNED_UP_AT_MS), Photo: null, __mj_CreatedAt: CREATED_AT, __mj_UpdatedAt: UPDATED_AT });
        return entity;
    }

    const REFUSAL_PROSE = 'Tier "Platinum" requires an Age of at least 21.';
    const WIRE_ERRORS = [
        { Source: 'Tier', Message: REFUSAL_PROSE, Value: 'Platinum', Type: 'Failure' },
        { Source: '', Message: 'Reviewed by the tier policy', Value: null, Type: 'Warning' },
    ];

    it('Save: puts each wire entry on LatestResult.Errors as a ValidationErrorInfo, keeping the message', async () => {
        const entity = loaded();
        entity.Set('Tier', 'Platinum');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError(REFUSAL_PROSE, 'SAVE_ENTITY_ERROR', { entityName: 'Customers', validationErrors: WIRE_ERRORS }));

        const result = await provider.Save(entity, user, new EntitySaveOptions());

        expect(result).toBeNull();
        expect(entity.LatestResult.Success).toBe(false);
        expect(entity.LatestResult.Message).toBe(REFUSAL_PROSE);
        expect(entity.LatestResult.Errors).toHaveLength(2);
        expect(entity.LatestResult.Errors.every((e: unknown) => e instanceof ValidationErrorInfo)).toBe(true);
        expect(entity.LatestResult.Errors[0]).toMatchObject({ Source: 'Tier', Message: REFUSAL_PROSE, Value: 'Platinum', Type: 'Failure' });
        expect(entity.LatestResult.Errors[1]).toMatchObject({ Source: '', Message: 'Reviewed by the tier policy', Type: 'Warning' });
    });

    it('Save: CompleteMessage carries the refusal text ONCE — Message is the server\'s CompleteMessage, Errors are the same entries', async () => {
        // The server's Message is empty on a validation refusal, so its CompleteMessage is the errors
        // joined; that string lands in the client's Message. Rehydrating the same entries into Errors
        // must not make the client's CompleteMessage say each one twice (143 readers toast it).
        const entity = loaded();
        entity.Set('Tier', 'Platinum');
        const serverComplete = REFUSAL_PROSE + '\nReviewed by the tier policy';
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError(serverComplete, 'SAVE_ENTITY_ERROR', { validationErrors: WIRE_ERRORS, messageIncludesValidationErrors: true }));

        await provider.Save(entity, user, new EntitySaveOptions());

        const complete = entity.LatestResult.CompleteMessage;
        expect(complete).toBe(serverComplete);
        expect(complete.split(REFUSAL_PROSE).length - 1, 'the prose appears exactly once').toBe(1);
        expect(complete.split('Reviewed by the tier policy').length - 1).toBe(1);
    });

    it('Save: the once-only marking is the SERVER\'s statement, never inferred — a server that sends validationErrors without it keeps today\'s behaviour', async () => {
        // The client cannot know what an arbitrary server put in `message`; only the producer that
        // threw it can say it is CompleteMessage. Without that statement, nothing is assumed.
        const entity = loaded();
        entity.Set('Tier', 'Platinum');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Some other message entirely.', 'SAVE_ENTITY_ERROR', { validationErrors: WIRE_ERRORS }));

        await provider.Save(entity, user, new EntitySaveOptions());

        expect(entity.LatestResult.MessageIncludesErrors).toBe(false);
        expect(entity.LatestResult.Errors).toHaveLength(2);
        expect(entity.LatestResult.CompleteMessage).toBe('Some other message entirely.\n' + REFUSAL_PROSE + '\nReviewed by the tier policy');
    });

    it('Save: without the extension nothing is marked — CompleteMessage is just the message, as before', async () => {
        const entity = loaded();
        entity.Set('Name', 'New Name');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Timeout expired while saving.', 'SAVE_ENTITY_ERROR'));

        await provider.Save(entity, user, new EntitySaveOptions());

        expect(entity.LatestResult.MessageIncludesErrors).toBe(false);
        expect(entity.LatestResult.CompleteMessage).toBe('Timeout expired while saving.');
    });

    it('Save: leaves LatestResult.Errors empty when the error carries no validationErrors extension', async () => {
        const entity = loaded();
        entity.Set('Name', 'New Name');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Timeout expired while saving.', 'SAVE_ENTITY_ERROR'));

        await provider.Save(entity, user, new EntitySaveOptions());

        expect(entity.LatestResult.Success).toBe(false);
        expect(entity.LatestResult.Message).toBe('Timeout expired while saving.');
        expect(entity.LatestResult.Errors).toEqual([]);
    });

    it('Save: reports a concurrency refusal as LatestResult.ConcurrencyConflict, as a server-side save does', async () => {
        const entity = loaded();
        entity.Set('Name', 'New Name');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError(
            'Concurrent modification conflict on Customers for field(s): Name. Reload the record and retry your changes.',
            'CONCURRENT_MODIFICATION_CONFLICT',
            { entityName: 'Customers', conflictingFields: ['Name'] },
        ));

        const result = await provider.Save(entity, user, new EntitySaveOptions());

        expect(result).toBeNull();
        expect(entity.LatestResult.Success).toBe(false);
        expect(entity.LatestResult.ConcurrencyConflict).toEqual({ ConflictingFields: ['Name'] });
    });

    it('Save: any other refusal carries no ConcurrencyConflict', async () => {
        const entity = loaded();
        entity.Set('Name', 'New Name');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Timeout expired while saving.', 'SAVE_ENTITY_ERROR', { conflictingFields: ['Name'] }));

        await provider.Save(entity, user, new EntitySaveOptions());

        expect(entity.LatestResult.ConcurrencyConflict).toBeUndefined();
    });

    it('Save: tolerates a malformed extension — garbage yields no errors, never a throw', async () => {
        const entity = loaded();
        entity.Set('Name', 'New Name');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('odd', 'SAVE_ENTITY_ERROR', { validationErrors: 'not-an-array' }));

        const result = await provider.Save(entity, user, new EntitySaveOptions());

        expect(result).toBeNull();
        expect(entity.LatestResult.Errors).toEqual([]);
    });

    it('Save: rebuilds a key refusal\'s typed constraint violation from the extension', async () => {
        const entity = loaded();
        entity.Set('Name', 'Taken');
        const constraintViolation = { Kind: 'unique', EntityName: 'Customers', FieldNames: ['Name'], RelatedEntityName: null };
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('A Customer with this Name already exists.', 'SAVE_ENTITY_ERROR', { entityName: 'Customers', constraintViolation }));

        await provider.Save(entity, user, new EntitySaveOptions());

        expect(IsUniqueViolation(entity.LatestResult)).toBe(true);
        expect(entity.LatestResult.ConstraintViolation).toEqual(constraintViolation);
    });

    it('Save: any other refusal carries no constraint violation, and a malformed one is dropped', async () => {
        const entity = loaded();
        entity.Set('Name', 'New Name');
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Timeout expired while saving.', 'SAVE_ENTITY_ERROR'));
        await provider.Save(entity, user, new EntitySaveOptions());
        expect(entity.LatestResult.ConstraintViolation).toBeNull();

        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('odd', 'SAVE_ENTITY_ERROR', { constraintViolation: { Kind: 'check' } }));
        await provider.Save(entity, user, new EntitySaveOptions());
        expect(IsConstraintViolation(entity.LatestResult)).toBe(false);
    });

    it('Delete: rebuilds a blocked delete\'s typed constraint violation from the extension', async () => {
        const entity = loaded();
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError("This Customer can't be deleted because other records still reference it.", 'DELETE_ENTITY_ERROR', {
            constraintViolation: { Kind: 'referenced', EntityName: 'Customers', FieldNames: [], RelatedEntityName: 'Orders' },
        }));

        expect(await provider.Delete(entity, new EntityDeleteOptions(), user)).toBe(false);

        expect(IsConstraintViolation(entity.LatestResult, 'referenced')).toBe(true);
        expect(entity.LatestResult.ConstraintViolation?.RelatedEntityName).toBe('Orders');
    });

    it('Delete: rehydrates the extension the same way', async () => {
        const entity = loaded();
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('Customer has open orders.', 'DELETE_ENTITY_ERROR', {
            validationErrors: [{ Source: 'ID', Message: 'Customer has open orders.', Value: 'CUST-0001', Type: 'Failure' }],
            messageIncludesValidationErrors: true,
        }));

        const ok = await provider.Delete(entity, new EntityDeleteOptions(), user);

        expect(ok).toBe(false);
        expect(entity.LatestResult.Message).toBe('Customer has open orders.');
        expect(entity.LatestResult.Errors).toHaveLength(1);
        expect(entity.LatestResult.Errors[0]).toBeInstanceOf(ValidationErrorInfo);
        expect(entity.LatestResult.Errors[0]).toMatchObject({ Source: 'ID', Message: 'Customer has open orders.' });
        expect(entity.LatestResult.CompleteMessage, 'once, not twice').toBe('Customer has open orders.');
    });
});
