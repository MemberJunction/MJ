/**
 * `GET /entities/:entityName/:id/name` — the REST record-name route looks the name up through the
 * provider as the request user, and answers an entity the user may not read, a missing record and
 * a hidden one the same way.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type express from 'express';
import { CompositeKey, EntityInfo, EntityRecordNameInput, EntityRecordNameResult, Metadata, UserInfo } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { RESTEndpointHandler } from '../rest/RESTEndpointHandler.js';

const CLIENTS_ID = 'E0000000-0000-0000-0000-0000000000D1';
const READER_ROLE_ID = 'B0000000-0000-0000-0000-0000000000D1';
const OTHER_ROLE_ID = 'B0000000-0000-0000-0000-0000000000D2';
const RECORD_ID = '55555555-5555-5555-5555-555555555555';

function clientsEntity(): EntityInfo {
    return new EntityInfo({
        ID: CLIENTS_ID, Name: 'Clients', SchemaName: 'dbo', BaseTable: 'Client', BaseView: 'vwClients',
        Permissions: [{ ID: 'perm-reader', EntityID: CLIENTS_ID, RoleID: READER_ROLE_ID, CanRead: true, Type: 'Allow' }],
        Fields: [
            { ID: 'cl-id', EntityID: CLIENTS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'cl-name', EntityID: CLIENTS_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true },
        ],
    });
}

function user(roleID: string): UserInfo {
    return new UserInfo(null, {
        ID: `user-${roleID}`, Name: 'Robin', Email: 'robin@example.com', IsActive: true,
        UserRoles: [{ UserID: `user-${roleID}`, RoleID: roleID, Role: 'Role' }],
    });
}

type NamesFn = (info: EntityRecordNameInput[], contextUser?: UserInfo) => Promise<EntityRecordNameResult[]>;

interface RouteInternals {
    getEntityRecordName(req: express.Request, res: express.Response): Promise<void>;
}

async function callRoute(entityName: string, id: string, mjUser: UserInfo): Promise<{ status: number; body: unknown }> {
    const handler = new RESTEndpointHandler() as unknown as RouteInternals;
    let status = 200;
    let body: unknown;
    const res = {
        status(code: number) { status = code; return res; },
        json(data: unknown) { body = data; return res; },
    };
    const req = { params: { entityName, id }, mjUser } as unknown as express.Request;
    await handler.getEntityRecordName(req, res as unknown as express.Response);
    return { status, body };
}

describe('REST record-name route', () => {
    let savedProvider: IMetadataProvider;
    let names: ReturnType<typeof vi.fn<NamesFn>>;
    const entity = clientsEntity();

    beforeEach(() => {
        savedProvider = Metadata.Provider;
        names = vi.fn<NamesFn>();
        Metadata.Provider = {
            EntityByName: (name: string) => (name.trim().toLowerCase() === 'clients' ? entity : undefined),
            GetEntityRecordNames: names,
        } as unknown as IMetadataProvider;
    });

    afterEach(() => {
        Metadata.Provider = savedProvider;
    });

    it('returns the real name, looked up through the provider as the request user', async () => {
        const reader = user(READER_ROLE_ID);
        names.mockResolvedValue([{ EntityName: 'Clients', CompositeKey: CompositeKey.FromID(RECORD_ID), RecordName: 'Acme', Success: true, Status: 'Success' }]); // first-pk-ok: test key for a single-column ID entity

        const res = await callRoute('clients', RECORD_ID, reader);

        expect(res).toEqual({ status: 200, body: { recordName: 'Acme' } });
        expect(names).toHaveBeenCalledTimes(1);
        const [info, contextUser] = names.mock.calls[0];
        expect(contextUser).toBe(reader);
        expect(info).toHaveLength(1);
        expect(info[0].EntityName).toBe('Clients');
        expect(info[0].CompositeKey.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: RECORD_ID }]);
    });

    it('answers an entity the user may not read like a missing record, without a lookup', async () => {
        const res = await callRoute('Clients', RECORD_ID, user(OTHER_ROLE_ID));

        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ Success: false, error: expect.stringContaining('itself not found, could be an access issue') });
        expect(names).not.toHaveBeenCalled();
    });

    it('answers an unknown entity with 404', async () => {
        const res = await callRoute('Nope', RECORD_ID, user(READER_ROLE_ID));

        expect(res.status).toBe(404);
        expect(names).not.toHaveBeenCalled();
    });

    it('answers a missing or withheld record with 404 and the anti-probe status', async () => {
        names.mockResolvedValue([{ EntityName: 'Clients', CompositeKey: CompositeKey.FromID(RECORD_ID), Success: false, Status: 'NotFound' }]); // first-pk-ok: test key for a single-column ID entity

        const res = await callRoute('Clients', RECORD_ID, user(READER_ROLE_ID));

        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ Success: false });
        expect(String((res.body as { error: string }).error)).toContain('itself not found, could be an access issue');
    });

    it('answers a failed lookup with 500', async () => {
        names.mockResolvedValue([{ EntityName: 'Clients', CompositeKey: CompositeKey.FromID(RECORD_ID), Success: false, Status: EntityRecordNameResult.ErrorStatus }]); // first-pk-ok: test key for a single-column ID entity

        const res = await callRoute('Clients', RECORD_ID, user(READER_ROLE_ID));

        expect(res.status).toBe(500);
    });
});
