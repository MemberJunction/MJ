import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import {
    EntityInfo, EntityUserPermissionInfo, RunView, TransactionGroupBase, UserInfo
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { IntegrationDiscoveryResolver } from '../resolvers/IntegrationDiscoveryResolver.js';
import type { AppContext } from '../types.js';

// The test transform omits decorator metadata. Exercise the resolver methods without schema registration.
vi.mock('type-graphql', async importOriginal => {
    const graphql = await importOriginal<typeof import('type-graphql')>();
    const decorator = () => () => undefined;
    return { ...graphql, Field: decorator, Arg: decorator, Query: decorator, Mutation: decorator };
});

const jobID = 'aaaa0000-0000-4000-b000-000000000001';
const typeID = 'bbbb0000-0000-4000-b000-000000000002';
const parentID = 'cccc0000-0000-4000-b000-000000000003';
const otherID = 'dddd0000-0000-4000-b000-000000000004';

class TestGroup extends TransactionGroupBase {
    protected async HandleSubmit() { return []; }
}

class TestResolver extends IntegrationDiscoveryResolver {
    public readonly CheckScope = vi.fn<(scope: string, name: string) => Promise<void>>();
    protected override async CheckAPIKeyScopeAuthorization(scope: string, name: string) {
        await this.CheckScope(scope, name);
    }
    protected override getRowLevelSecurityWhereClause() { return ''; }
}

function rows(...Results: object[]) {
    return { Results, Success: true, RowCount: Results.length, TotalRowCount: Results.length, ExecutionTime: 0, ErrorMessage: '' };
}

function fixture() {
    const resolver = new TestResolver();
    const user = new UserInfo(null, { ID: otherID, UserRoles: [] });
    const provider = new PostgreSQLDataProvider();
    const ctx: AppContext = {
        dataSource: null, dataSources: [],
        userPayload: { email: 'user@example.test', userRecord: user, sessionId: 'session' },
        providers: [{ type: 'Read-Write', provider }]
    };
    const group = new TestGroup();
    const submit = vi.spyOn(group, 'Submit').mockResolvedValue(true);
    const create = vi.spyOn(provider, 'CreateTransactionGroup').mockResolvedValue(group);
    const system = vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(new UserInfo(null, { ID: typeID }));
    const entity = new EntityInfo();
    const rights = Object.assign(new EntityUserPermissionInfo(), { CanRead: true, CanUpdate: true, CanDelete: true });
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue(rights);
    vi.spyOn(provider, 'EntityByName').mockReturnValue(entity);
    vi.spyOn(provider, 'Entities', 'get').mockReturnValue([]);
    const view = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue(rows());
    const job = {
        ID: jobID, JobTypeID: typeID, Configuration: JSON.stringify({ CompanyIntegrationID: parentID }),
        Save: vi.fn().mockResolvedValue(true), Delete: vi.fn().mockResolvedValue(true)
    };
    const connection = { ID: parentID, ScheduledJobID: jobID, Save: vi.fn().mockResolvedValue(true), Delete: vi.fn().mockResolvedValue(true) };
    function schedule() {
        view.mockResolvedValueOnce(rows(job)).mockResolvedValueOnce(rows({ ID: typeID, DriverClass: 'IntegrationSyncScheduledJobDriver' }))
            .mockResolvedValueOnce(rows(connection));
    }
    return { resolver, ctx, system, create, rights, view, job, connection, schedule, submit };
}

describe('Integration mutation authorization', () => {
    it.each(['toggle', 'schedule', 'maps', 'connection'])('refuses %s without scope before privileged work', async operation => {
        const { resolver, ctx, system, create, view } = fixture();
        resolver.CheckScope.mockRejectedValue(new Error('private diagnostic'));
        const result = await ({
            toggle: () => resolver.IntegrationToggleSchedule(jobID, false, ctx),
            schedule: () => resolver.IntegrationDeleteSchedule(jobID, null, ctx),
            maps: () => resolver.IntegrationDeleteEntityMaps([jobID], ctx),
            connection: () => resolver.IntegrationDeleteConnection(parentID, false, ctx)
        })[operation]();
        expect(result.Success).toBe(false);
        expect(result.Message).not.toContain('private diagnostic');
        expect(view).not.toHaveBeenCalled();
        expect(system).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it('refuses a missing connection before discovering dependents', async () => {
        const { resolver, ctx, system, view } = fixture();
        expect((await resolver.IntegrationDeleteConnection(parentID, true, ctx)).Success).toBe(false);
        expect(view).toHaveBeenCalledTimes(1);
        expect(system).not.toHaveBeenCalled();
    });

    it('checks all map targets before deleting any children', async () => {
        const { resolver, ctx, system, view } = fixture();
        const map = { ID: jobID, CompanyIntegrationID: parentID, EntityID: typeID, Delete: vi.fn() };
        view.mockResolvedValueOnce(rows(map)).mockResolvedValueOnce(rows({ ID: parentID }));
        expect((await resolver.IntegrationDeleteEntityMaps([jobID, otherID], ctx)).Success).toBe(false);
        expect(map.Delete).not.toHaveBeenCalled();
        expect(system).not.toHaveBeenCalled();
    });

    it('rejects inconsistent supplied schedule parents before unlinking', async () => {
        const { resolver, ctx, connection, job, schedule } = fixture();
        schedule();
        expect((await resolver.IntegrationDeleteSchedule(jobID, otherID, ctx)).Success).toBe(false);
        expect(connection.Save).not.toHaveBeenCalled();
        expect(job.Delete).not.toHaveBeenCalled();
    });

    it('requires update on the linked connection even when the optional argument is omitted', async () => {
        const { resolver, ctx, job, schedule, rights } = fixture();
        schedule();
        rights.CanUpdate = false;
        expect((await resolver.IntegrationDeleteSchedule(jobID, null, ctx)).Success).toBe(false);
        expect(job.Delete).not.toHaveBeenCalled();
    });

    it('does not submit after unlinking fails', async () => {
        const { resolver, ctx, job, schedule, connection, view, submit } = fixture();
        schedule();
        view.mockResolvedValueOnce(rows(connection));
        connection.Save.mockResolvedValue(false);
        expect((await resolver.IntegrationDeleteSchedule(jobID, parentID.toUpperCase(), ctx)).Success).toBe(false);
        expect(connection.Save).toHaveBeenCalled();
        expect(job.Delete).not.toHaveBeenCalled();
        expect(submit).not.toHaveBeenCalled();
    });

    it('reports a refused toggle with no privileged lookup', async () => {
        const { resolver, ctx, schedule, job, system } = fixture();
        schedule();
        job.Save.mockResolvedValue(false);
        expect((await resolver.IntegrationToggleSchedule(jobID, false, ctx)).Success).toBe(false);
        expect(job.Save).toHaveBeenCalled();
        expect(system).not.toHaveBeenCalled();
    });

    it('refuses a hidden schedule discovered by the privileged connection lookup', async () => {
        const { resolver, ctx, connection, view, job, create } = fixture();
        view.mockResolvedValueOnce(rows(connection)).mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows(job));
        expect((await resolver.IntegrationDeleteConnection(parentID, false, ctx)).Success).toBe(false);
        expect(create).not.toHaveBeenCalled();
        expect(connection.Delete).not.toHaveBeenCalled();
        expect(job.Delete).not.toHaveBeenCalled();
    });

    it('aborts a map cascade when a dependent delete is refused', async () => {
        const { resolver, ctx, view, submit } = fixture();
        const map = { ID: jobID, CompanyIntegrationID: parentID, EntityID: typeID, Delete: vi.fn() };
        const child = { Delete: vi.fn().mockResolvedValue(false) };
        view.mockResolvedValueOnce(rows(map)).mockResolvedValueOnce(rows({ ID: parentID }))
            .mockResolvedValueOnce(rows(child));
        expect((await resolver.IntegrationDeleteEntityMaps([jobID], ctx)).Success).toBe(false);
        expect(child.Delete).toHaveBeenCalled();
        expect(map.Delete).not.toHaveBeenCalled();
        expect(submit).not.toHaveBeenCalled();
    });

    it('deletes a linked schedule and its runs together under the validated binding', async () => {
        const { resolver, ctx, view, schedule, job, connection, submit } = fixture();
        const run = { ID: otherID, Delete: vi.fn().mockResolvedValue(true) };
        schedule();
        view.mockResolvedValueOnce(rows(connection)).mockResolvedValueOnce(rows(connection)).mockResolvedValueOnce(rows(run));
        expect((await resolver.IntegrationDeleteSchedule(jobID, null, ctx)).Success).toBe(true);
        expect(connection.ScheduledJobID).toBeNull();
        expect(run.Delete).toHaveBeenCalled();
        expect(job.Delete).toHaveBeenCalled();
        expect(submit).toHaveBeenCalledOnce();
    });

    it('retains physical tables and reports failed commits', async () => {
        const { resolver, ctx, view, submit } = fixture();
        const target = { ID: parentID, Delete: vi.fn().mockResolvedValue(true) };
        view.mockResolvedValueOnce(rows(target));
        const result = await resolver.IntegrationDeleteConnection(parentID, true, ctx);
        expect(result.Success).toBe(true);
        expect(result.Message).toContain('RETAINED');
        submit.mockResolvedValue(false);
        view.mockResolvedValueOnce(rows(target));
        expect((await resolver.IntegrationDeleteConnection(parentID, false, ctx)).Success).toBe(false);
    });
});
