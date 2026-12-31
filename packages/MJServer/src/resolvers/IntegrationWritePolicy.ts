import { BaseEntity, DatabaseProviderBase, EntityPermissionType, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity, MJCompanyIntegrationEntityMapEntity, MJScheduledJobEntity, MJScheduledJobTypeEntity
} from '@memberjunction/core-entities';
import { IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';

export interface IntegrationWritePrincipal {
    readonly User: UserInfo;
    readonly Provider: DatabaseProviderBase;
}

export interface AuthorizedIntegrationSchedule {
    readonly Job: MJScheduledJobEntity;
    readonly CompanyIntegrationID: string;
    readonly Connection: MJCompanyIntegrationEntity;
}

const jobs = 'MJ: Scheduled Jobs';
const connections = 'MJ: Company Integrations';
const maps = 'MJ: Company Integration Entity Maps';

function requireID(id: string): string {
    if (typeof id !== 'string' || !IsValidUUID(id)) throw new Error('Invalid integration identifier');
    return id.trim();
}

/** Only a top-level binding identifies a schedule. Other configuration values may also contain UUIDs. */
export function ScheduleConnectionID(job: MJScheduledJobEntity): string | null {
    try {
        const config: { CompanyIntegrationID?: string } = JSON.parse(job.Configuration ?? '{}');
        return requireID(config?.CompanyIntegrationID);
    } catch {
        return null;
    }
}

/** One instance per mutation. Never reuse another request's row filters or principal. */
export class IntegrationWritePolicy {
    private readonly view: RunView;
    private driverIDs?: UUIDSet;

    constructor(
        private readonly principal: IntegrationWritePrincipal,
        private readonly checkScope: (scope: string, resource: string) => Promise<void>
    ) {
        if (!principal.User?.ID?.trim() || !principal.Provider) throw new Error('Missing integration context');
        this.view = new RunView(principal.Provider);
    }

    private async load<T extends BaseEntity & { ID: string }>(
        name: typeof jobs | typeof connections | typeof maps, id: string, permission: EntityPermissionType
    ): Promise<T> {
        const key = requireID(id);
        const { Provider, User } = this.principal;
        const rights = Provider.EntityByName(name)?.GetUserPermisions(User);
        const allowed = permission === EntityPermissionType.Delete ? rights?.CanDelete :
            permission === EntityPermissionType.Update ? rights?.CanUpdate : permission === EntityPermissionType.Read;
        if (!rights?.CanRead || !allowed) throw new Error('Integration access denied');
        if (permission !== EntityPermissionType.Read) {
            await this.checkScope(permission === EntityPermissionType.Delete ? 'entity:delete' : 'entity:update', name);
        }
        // RunView applies read visibility; Update/Delete RLS is evaluated via Provider.VerifyRecordRLS
        // on the same path Save() and Delete() use (avoiding caller ExtraFilter screening on server RLS SQL).
        const result = await this.view.RunView<T>({
            EntityName: name,
            ExtraFilter: `ID='${key}'`, // pk-filter-ok: the three allowed core entities all use ID.
            ResultType: 'entity_object', BypassCache: true
        }, User);
        if (!result.Success || result.Results.length !== 1 || !UUIDsEqual(result.Results[0].ID, key)) {
            throw new Error('Integration target unavailable');
        }
        const record = result.Results[0];
        if (permission !== EntityPermissionType.Read && !(await Provider.VerifyRecordRLS(record, User, permission))) {
            throw new Error('Integration target unavailable');
        }
        return record;
    }

    public LoadConnection(id: string, permission: EntityPermissionType): Promise<MJCompanyIntegrationEntity> {
        return this.load<MJCompanyIntegrationEntity>(connections, id, permission);
    }

    private async integrationDrivers(): Promise<UUIDSet> {
        if (!this.driverIDs) {
            const result = await this.view.RunView<MJScheduledJobTypeEntity>({
                EntityName: 'MJ: Scheduled Job Types',
                ExtraFilter: "DriverClass IN ('IntegrationSyncScheduledJobDriver','IntegrationDiscoveryScheduledJobDriver')",
                Fields: ['ID', 'DriverClass'], ResultType: 'simple', BypassCache: true
            }, this.principal.User);
            if (!result.Success) throw new Error('Schedule types unavailable');
            this.driverIDs = new UUIDSet(result.Results.filter(type =>
                type.DriverClass === 'IntegrationSyncScheduledJobDriver' ||
                type.DriverClass === 'IntegrationDiscoveryScheduledJobDriver'
            ).map(type => requireID(type.ID)));
        }
        return this.driverIDs;
    }

    public async LoadSchedule(jobID: string, permission: EntityPermissionType): Promise<AuthorizedIntegrationSchedule> {
        const Job = await this.load<MJScheduledJobEntity>(jobs, jobID, permission);
        const CompanyIntegrationID = ScheduleConnectionID(Job);
        if (!CompanyIntegrationID || !(await this.integrationDrivers()).Has(requireID(Job.JobTypeID))) {
            throw new Error('Invalid integration schedule');
        }
        const Connection = await this.LoadConnection(CompanyIntegrationID, EntityPermissionType.Read);
        return { Job, CompanyIntegrationID, Connection };
    }

    public async LoadEntityMaps(mapIDs: readonly string[]): Promise<readonly MJCompanyIntegrationEntityMapEntity[]> {
        const ids = new UUIDSet(mapIDs.map(requireID));
        if (!ids.Size || ids.Size !== mapIDs.length) throw new Error('Invalid entity map selection');
        const targets: MJCompanyIntegrationEntityMapEntity[] = [];
        const parents = new UUIDSet();
        for (const id of ids) {
            const map = await this.load<MJCompanyIntegrationEntityMapEntity>(maps, id, EntityPermissionType.Delete);
            requireID(map.EntityID);
            const parent = requireID(map.CompanyIntegrationID);
            if (!parents.Has(parent)) {
                await this.LoadConnection(parent, EntityPermissionType.Read);
                parents.Add(parent);
            }
            targets.push(map);
        }
        return targets;
    }
}
