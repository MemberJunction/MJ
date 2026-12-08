import { describe, expect, it } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    EntityFieldTSType,
    type IMetadataProvider,
    UserInfo,
} from '@memberjunction/core';
import {
    IsCanonicalMetadataOverrideStatus,
    MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
    METADATA_OVERRIDE_STATUSES,
    UserCanManageMetadataOverrides,
} from '../custom/MetadataOverride/MetadataOverrideRules';
import {
    AreOverrideFieldValuesEqual,
    DeserializeOverrideFieldValue,
    SerializeOverrideFieldValue,
    type MetadataOverrideCodecField,
} from '../custom/MetadataOverride/MetadataOverrideValueCodec';

const ADMIN_ROLE = 'R0000000-0000-0000-0000-000000000001';
const UI_ROLE = 'R0000000-0000-0000-0000-000000000002';
const AUTH_ID = 'A0000000-0000-0000-0000-000000000001';

function makeUser(roleIds: string[], type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: 'U0000000-0000-0000-0000-000000000001',
        Name: 'Test User',
        Email: 'test@example.com',
        Type: type,
        UserRoles: roleIds.map((RoleID) => ({ RoleID, UserID: 'U0000000-0000-0000-0000-000000000001', Role: RoleID })),
    });
}

function makeProviderWithGrant(authName: string, roleId: string): IMetadataProvider {
    const provider = {
        Authorizations: [] as AuthorizationInfo[],
        AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'AR1', AuthorizationID: AUTH_ID, RoleID: roleId, Type: 'Allow' })],
    } as Partial<IMetadataProvider> as IMetadataProvider;
    const auth = new AuthorizationInfo(
        {
            ID: AUTH_ID,
            Name: authName,
            IsActive: true,
            ParentID: null,
        },
        provider,
    );
    provider.Authorizations.push(auth);
    return provider;
}

describe('MetadataOverrideRules', () => {
    it('accepts only exact canonical Status values', () => {
        for (const status of METADATA_OVERRIDE_STATUSES) {
            expect(IsCanonicalMetadataOverrideStatus(status)).toBe(true);
        }
        expect(IsCanonicalMetadataOverrideStatus('active')).toBe(false);
        expect(IsCanonicalMetadataOverrideStatus('Active ')).toBe(false);
        expect(IsCanonicalMetadataOverrideStatus('Core Changed')).toBe(false);
        expect(IsCanonicalMetadataOverrideStatus(null)).toBe(false);
        expect(IsCanonicalMetadataOverrideStatus(undefined)).toBe(false);
    });

    it('enforces UserCanManageMetadataOverrides cleanly (fail-closed)', () => {
        const provider = makeProviderWithGrant(MANAGE_METADATA_OVERRIDES_AUTHORIZATION, ADMIN_ROLE);
        const emptyProvider = { Authorizations: [] } as Partial<IMetadataProvider> as IMetadataProvider;

        expect(UserCanManageMetadataOverrides(makeUser([ADMIN_ROLE]), provider)).toBe(true);
        expect(UserCanManageMetadataOverrides(makeUser([UI_ROLE]), provider)).toBe(false);
        expect(UserCanManageMetadataOverrides(makeUser([UI_ROLE], 'Owner'), emptyProvider)).toBe(true);
        expect(UserCanManageMetadataOverrides(makeUser([ADMIN_ROLE]), emptyProvider)).toBe(false);
        expect(UserCanManageMetadataOverrides(null, provider)).toBe(false);
    });
});

describe('MetadataOverrideValueCodec', () => {
    const strField: MetadataOverrideCodecField = { Name: 'InstantiationMode', TSType: EntityFieldTSType.String, Type: 'nvarchar', AllowsNull: false, JSONType: null };
    const nullableStrField: MetadataOverrideCodecField = { Name: 'Description', TSType: EntityFieldTSType.String, Type: 'nvarchar', AllowsNull: true, JSONType: null };
    const boolField: MetadataOverrideCodecField = { Name: 'IsPrimaryInstance', TSType: EntityFieldTSType.Boolean, Type: 'bit', AllowsNull: false, JSONType: null };
    const numField: MetadataOverrideCodecField = { Name: 'Temperature', TSType: EntityFieldTSType.Number, Type: 'float', AllowsNull: true, JSONType: null };
    const dateField: MetadataOverrideCodecField = { Name: 'ExpiresAt', TSType: EntityFieldTSType.Date, Type: 'datetimeoffset', AllowsNull: true, JSONType: null };
    const uuidField: MetadataOverrideCodecField = { Name: 'BaseAgentID', TSType: EntityFieldTSType.String, Type: 'uniqueidentifier', AllowsNull: true, JSONType: null };
    const jsonField: MetadataOverrideCodecField = { Name: 'Configuration', TSType: EntityFieldTSType.String, Type: 'nvarchar', AllowsNull: true, JSONType: 'IEntityConfiguration' };

    it('serializes and deserializes scalars cleanly', () => {
        expect(SerializeOverrideFieldValue(true, boolField)).toBe('true');
        expect(DeserializeOverrideFieldValue('true', boolField)).toEqual({ Success: true, Value: true });
        expect(DeserializeOverrideFieldValue('0', boolField)).toEqual({ Success: true, Value: false });
        expect(DeserializeOverrideFieldValue('yes', boolField).Success).toBe(false);

        expect(DeserializeOverrideFieldValue('0.75', numField)).toEqual({ Success: true, Value: 0.75 });
        expect(DeserializeOverrideFieldValue('NaN', numField).Success).toBe(false);
        expect(DeserializeOverrideFieldValue('', numField).Success).toBe(false);

        const iso = '2026-12-07T12:00:00.000Z';
        expect(SerializeOverrideFieldValue(new Date(iso), dateField)).toBe(iso);
        const decodedDate = DeserializeOverrideFieldValue(iso, dateField);
        expect(decodedDate.Success).toBe(true);
        expect((decodedDate.Value as Date).toISOString()).toBe(iso);
        expect(DeserializeOverrideFieldValue('not-a-date', dateField).Success).toBe(false);
    });

    it('enforces nullability and UUID / JSON syntax validation', () => {
        expect(DeserializeOverrideFieldValue(null, strField).Success).toBe(false);
        expect(DeserializeOverrideFieldValue(null, nullableStrField)).toEqual({ Success: true, Value: null });

        const validUuid = '11111111-2222-3333-4444-555555555555';
        expect(DeserializeOverrideFieldValue(validUuid, uuidField)).toEqual({ Success: true, Value: validUuid });
        expect(DeserializeOverrideFieldValue('not-a-uuid', uuidField).Success).toBe(false);

        expect(DeserializeOverrideFieldValue('{"a":1,"b":[2,3]}', jsonField).Success).toBe(true);
        expect(DeserializeOverrideFieldValue('{bad json', jsonField).Success).toBe(false);
    });

    it('compares UUIDs case-insensitively and JSON fields structurally', () => {
        expect(
            AreOverrideFieldValuesEqual(
                'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
                'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                uuidField,
            ),
        ).toBe(true);
        expect(
            AreOverrideFieldValuesEqual(
                '{"b": 2, "a": {"y": true, "x": 1}}',
                '{"a":{"x":1,"y":true},"b":2}',
                jsonField,
            ),
        ).toBe(true);
        expect(AreOverrideFieldValuesEqual('{"a":1}', '{"a":2}', jsonField)).toBe(false);
        expect(AreOverrideFieldValuesEqual(true, '1', boolField)).toBe(true);
        expect(SerializeOverrideFieldValue('1', boolField)).toBe('true');
        expect(SerializeOverrideFieldValue(' 1 ', boolField)).toBe('true');
        expect(SerializeOverrideFieldValue('0', boolField)).toBe('false');
        expect(
            AreOverrideFieldValuesEqual(
                { a: 1, omitted: undefined, list: [1, undefined, 3] },
                '{"a":1,"list":[1,null,3]}',
                jsonField,
            ),
        ).toBe(true);
        expect(AreOverrideFieldValuesEqual(null, undefined, nullableStrField)).toBe(true);
        expect(AreOverrideFieldValuesEqual(null, '', nullableStrField)).toBe(false);
    });
});
