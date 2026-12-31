import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, EntityPermissionType, EntityUserPermissionInfo, RunView, UserInfo } from '@memberjunction/core';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { IntegrationWritePolicy } from '../resolvers/IntegrationWritePolicy.js';

const jobID = 'aaaa0000-0000-4000-b000-000000000001';
const typeID = 'bbbb0000-0000-4000-b000-000000000002';
const parentID = 'cccc0000-0000-4000-b000-000000000003';
const job = { ID: jobID, JobTypeID: typeID, Configuration: JSON.stringify({ CompanyIntegrationID: parentID }) };

function rows(...Results: object[]) {
    return { Results, Success: true, RowCount: Results.length, TotalRowCount: Results.length, ExecutionTime: 0, ErrorMessage: '' };
}

function fixture() {
    const User = new UserInfo(null, { ID: parentID, UserRoles: [] });
    const Provider = new PostgreSQLDataProvider();
    const entity = new EntityInfo();
    const rights = Object.assign(new EntityUserPermissionInfo(), { CanRead: true, CanUpdate: true, CanDelete: true });
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue(rights);
    vi.spyOn(Provider, 'EntityByName').mockReturnValue(entity);
    const view = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue(rows());
    const verifyRLS = vi.spyOn(Provider, 'VerifyRecordRLS').mockResolvedValue(true);
    const scope = vi.fn<(path: string, resource: string) => Promise<void>>().mockResolvedValue(undefined);
    return { policy: new IntegrationWritePolicy({ User, Provider }, scope), rights, view, verifyRLS, scope, User };
}

describe('IntegrationWritePolicy', () => {
    it.each(['CanUpdate', 'CanRead'] as const)('requires %s before loading a job', async key => {
        const { rights, policy, view } = fixture();
        rights[key] = false;
        await expect(policy.LoadSchedule(jobID, EntityPermissionType.Update)).rejects.toThrow();
        expect(view).not.toHaveBeenCalled();
    });

    it('rejects denied API scopes before querying targets', async () => {
        const { scope, view, policy } = fixture();
        scope.mockRejectedValue(new Error('Denied'));
        await expect(policy.LoadConnection(parentID, EntityPermissionType.Delete)).rejects.toThrow();
        expect(scope).toHaveBeenCalledWith('entity:delete', 'MJ: Company Integrations');
        expect(view).not.toHaveBeenCalled();
    });

    it.each(['', 'bad-id', "x' OR 1=1"])('rejects malformed IDs %j before querying', async id => {
        const { policy, view } = fixture();
        await expect(policy.LoadEntityMaps([jobID, id])).rejects.toThrow();
        expect(view).not.toHaveBeenCalled();
    });

    it.each(['IntegrationSyncScheduledJobDriver', 'IntegrationDiscoveryScheduledJobDriver'])(
        'applies caller visibility and verifies Update RLS on %s without pushing RLS SQL through ExtraFilter', async DriverClass => {
            const { policy, scope, view, verifyRLS, User } = fixture();
            view.mockResolvedValueOnce(rows(job)).mockResolvedValueOnce(rows({ ID: typeID.toUpperCase(), DriverClass }))
                .mockResolvedValueOnce(rows({ ID: parentID.toUpperCase() }));
            expect((await policy.LoadSchedule(jobID, EntityPermissionType.Update)).Job).toBe(job);
            expect(scope).toHaveBeenCalledWith('entity:update', 'MJ: Scheduled Jobs');
            expect(view).toHaveBeenNthCalledWith(1, expect.objectContaining({
                ExtraFilter: `ID='${jobID}'`, BypassCache: true
            }), User);
            expect(verifyRLS).toHaveBeenCalledTimes(1);
            expect(verifyRLS).toHaveBeenCalledWith(job, User, EntityPermissionType.Update);
            for (const [, caller] of view.mock.calls) expect(caller).toBe(User);
        });

    it('refuses Update/Delete targets that fail VerifyRecordRLS', async () => {
        const { policy, view, verifyRLS } = fixture();
        view.mockResolvedValueOnce(rows(job));
        verifyRLS.mockResolvedValueOnce(false);
        await expect(policy.LoadSchedule(jobID, EntityPermissionType.Update)).rejects.toThrow('Integration target unavailable');
    });

    it.each(['{', 'null', '{}', '{"CompanyIntegrationID":42}', '{"CompanyIntegrationID":"invalid"}'])(
        'rejects malformed schedule bindings %s', async Configuration => {
            const { policy, view } = fixture();
            view.mockResolvedValueOnce(rows({ ...job, Configuration }));
            await expect(policy.LoadSchedule(jobID, EntityPermissionType.Delete)).rejects.toThrow();
        });

    it('refuses unrelated drivers even if the configuration names a connection', async () => {
        const { policy, view } = fixture();
        view.mockResolvedValueOnce(rows(job)).mockResolvedValueOnce(rows({ ID: typeID, DriverClass: 'OtherDriver' }));
        await expect(policy.LoadSchedule(jobID, EntityPermissionType.Delete)).rejects.toThrow();
    });

    it('rejects a hidden map parent and case-duplicate selections', async () => {
        const { policy, view } = fixture();
        await expect(policy.LoadEntityMaps([jobID, jobID.toUpperCase()])).rejects.toThrow();
        expect(view).not.toHaveBeenCalled();
        view.mockResolvedValueOnce(rows({ ID: jobID, CompanyIntegrationID: parentID, EntityID: typeID }));
        await expect(policy.LoadEntityMaps([jobID])).rejects.toThrow();
        expect(view).toHaveBeenCalledTimes(2);
    });
});
