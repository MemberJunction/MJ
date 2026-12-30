import { BaseEntity, DatabaseProviderBase, EntityPermissionType, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity, MJCompanyIntegrationEntityMapEntity, MJScheduledJobEntity, MJScheduledJobTypeEntity
} from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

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
    private driverIDs?: Set<string>;

    constructor(
        private readonly principal: IntegrationWritePrincipal,
        private readonly checkScope: (scope: string, resource: string) => Promise<void>,
        private readonly rowFilter: (resource: string, permission: EntityPermissionType) => string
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
        // RunView applies read visibility. Intersect it with the operation-specific row filter.
        const filter = permission === EntityPermissionType.Read ? '' : this.rowFilter(name, permission);
        const result = await this.view.RunView<T>({
            EntityName: name,
            ExtraFilter: `ID='${key}'` + (filter ? ` AND (${filter})` : ''), // pk-filter-ok: the three allowed core entities all use ID.
            ResultType: 'entity_object', BypassCache: true
        }, User);
        if (!result.Success || result.Results.length !== 1 || !UUIDsEqual(result.Results[0].ID, key)) {
            throw new Error('Integration target unavailable');
        }
        return result.Results[0];
    }

    public LoadConnection(id: string, permission: EntityPermissionType): Promise<MJCompanyIntegrationEntity> {
        return this.load<MJCompanyIntegrationEntity>(connections, id, permission);
    }

    private async integrationDrivers(): Promise<Set<string>> {
        if (!this.driverIDs) {
            const result = await this.view.RunView<MJScheduledJobTypeEntity>({
                EntityName: 'MJ: Scheduled Job Types',
                ExtraFilter: "DriverClass IN ('IntegrationSyncScheduledJobDriver','IntegrationDiscoveryScheduledJobDriver')",
                Fields: ['ID', 'DriverClass'], ResultType: 'simple', BypassCache: true
            }, this.principal.User);
            if (!result.Success) throw new Error('Schedule types unavailable');
            this.driverIDs = new Set(result.Results.filter(type =>
                type.DriverClass === 'IntegrationSyncScheduledJobDriver' ||
                type.DriverClass === 'IntegrationDiscoveryScheduledJobDriver'
            ).map(type => NormalizeUUID(requireID(type.ID))));
        }
        return this.driverIDs;
    }

    public async LoadSchedule(jobID: string, permission: EntityPermissionType): Promise<AuthorizedIntegrationSchedule> {
        const Job = await this.load<MJScheduledJobEntity>(jobs, jobID, permission);
        const CompanyIntegrationID = ScheduleConnectionID(Job);
        if (!CompanyIntegrationID || !(await this.integrationDrivers()).has(NormalizeUUID(requireID(Job.JobTypeID)))) {
            throw new Error('Invalid integration schedule');
        }
        const Connection = await this.LoadConnection(CompanyIntegrationID, EntityPermissionType.Read);
        return { Job, CompanyIntegrationID, Connection };
    }

    public async LoadEntityMaps(mapIDs: readonly string[]): Promise<readonly MJCompanyIntegrationEntityMapEntity[]> {
        const normalizedIds = new Set<string>();
        const orderedIds: string[] = [];
        for (const rawId of mapIDs) {
            const id = requireID(rawId);
            const norm = NormalizeUUID(id);
            if (!normalizedIds.has(norm)) {
                normalizedIds.add(norm);
                orderedIds.push(id);
            }
        }
        if (!orderedIds.length || orderedIds.length !== mapIDs.length) throw new Error('Invalid entity map selection');
        const targets: MJCompanyIntegrationEntityMapEntity[] = [];
        const parents = new Set<string>();
        for (const id of orderedIds) {
            const map = await this.load<MJCompanyIntegrationEntityMapEntity>(maps, id, EntityPermissionType.Delete);
            requireID(map.EntityID);
            const parent = requireID(map.CompanyIntegrationID);
            const parentKey = NormalizeUUID(parent);
            if (!parents.has(parentKey)) {
                await this.LoadConnection(parent, EntityPermissionType.Read);
                parents.add(parentKey);
            }
            targets.push(map);
        }
        return targets;
    }
}
