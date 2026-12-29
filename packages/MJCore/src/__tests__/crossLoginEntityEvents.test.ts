/**
 * An engine and a provider ignore save/delete events that come from a DIFFERENT database. Two logins
 * on the SAME database are not different databases. PostgreSQL's connection string carries the login
 * (`postgresql://login@host:port/db`), so comparing the raw strings made a shared engine miss every
 * row saved through another login, e.g. a new conversation share.
 */
import { describe, expect, it } from 'vitest';
import { BaseEngine, type BaseEnginePropertyConfig } from '../generic/baseEngine';
import type { BaseEntity, BaseEntityEvent } from '../generic/baseEntity';
import { DatabaseProviderBase } from '../generic/databaseProviderBase';
import type { IMetadataProvider } from '../generic/interfaces';

const ENTITY = 'MJ: Resource Permissions';
const ADMIN_LOGIN = 'postgresql://mj_admin@localhost:5432/mj';
const SERVICE_LOGIN = 'postgresql://mj_api_svc@localhost:5432/mj';
const OTHER_DATABASE = 'postgresql://mj_admin@localhost:5432/other';

/** A real `DatabaseProviderBase` prototype with a chosen connection string and no live pool. */
function databaseProvider(getConnection: () => string): DatabaseProviderBase {
    return Object.create(DatabaseProviderBase.prototype, {
        InstanceConnectionString: { get: getConnection },
    }) as DatabaseProviderBase;
}

function saveEvent(provider: unknown): BaseEntityEvent {
    const baseEntity = {
        EntityInfo: { Name: ENTITY, Fields: [] },
        ProviderToUse: provider,
        HoldsEveryField: () => true,
    } as unknown as BaseEntity;
    return { type: 'save', saveSubType: 'create', baseEntity } as unknown as BaseEntityEvent;
}

class EventEngine extends BaseEngine<EventEngine> {
    public Applied = 0;
    public EngineProvider!: IMetadataProvider;

    public async Config(): Promise<void> {}

    public override get ProviderToUse(): IMetadataProvider {
        return this.EngineProvider;
    }

    public Listen(provider: unknown): void {
        this.Applied = 0;
        this.EngineProvider = provider as IMetadataProvider;
        const config = { EntityName: ENTITY, PropertyName: '_permissions', AutoRefresh: true } as BaseEnginePropertyConfig;
        (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = [config];
    }

    public Receive(event: BaseEntityEvent): Promise<boolean> {
        return this.HandleIndividualBaseEntityEvent(event);
    }

    protected override canUseImmediateMutation(): boolean {
        return true;
    }

    protected override async applyImmediateMutation(): Promise<void> {
        this.Applied++;
    }
}

async function appliedCount(engineProvider: unknown, eventProvider: unknown): Promise<number> {
    const engine = new EventEngine();
    engine.Listen(engineProvider);
    await engine.Receive(saveEvent(eventProvider));
    return engine.Applied;
}

function targetsBackend(self: DatabaseProviderBase, eventProvider: unknown): boolean {
    const target = self as unknown as { eventTargetsThisProviderBackend(event: BaseEntityEvent): boolean };
    return target.eventTargetsThisProviderBackend(saveEvent(eventProvider));
}

describe('entity events across database logins', () => {
    const admin = databaseProvider(() => ADMIN_LOGIN);
    const service = databaseProvider(() => SERVICE_LOGIN);
    const other = databaseProvider(() => OTHER_DATABASE);
    const notConnected = databaseProvider(() => {
        throw new Error('no pool yet');
    });

    it('an engine applies a save made through another login on the same database', async () => {
        expect(await appliedCount(admin, service)).toBe(1);
        expect(await appliedCount(service, admin)).toBe(1);
    });

    it('an engine still ignores a save made on another database', async () => {
        expect(await appliedCount(admin, other)).toBe(0);
    });

    it('an engine still compares plain connection strings for providers that are not database providers', async () => {
        expect(await appliedCount({ InstanceConnectionString: 'https://a' }, { InstanceConnectionString: 'https://a' })).toBe(1);
        expect(await appliedCount({ InstanceConnectionString: 'https://a' }, { InstanceConnectionString: 'https://b' })).toBe(0);
    });

    it('an engine applies the save when either side cannot name its database', async () => {
        expect(await appliedCount(admin, notConnected)).toBe(1);
        expect(await appliedCount(admin, undefined)).toBe(1);
    });

    it('a provider refreshes its metadata for a save made through another login on the same database', () => {
        expect(targetsBackend(admin, service)).toBe(true);
        expect(targetsBackend(admin, other)).toBe(false);
        expect(targetsBackend(admin, notConnected)).toBe(true);
    });

    it('keeps the login in the connection string that keys cached rows', () => {
        expect(admin.InstanceConnectionString).toBe(ADMIN_LOGIN);
        expect(service.InstanceConnectionString).toBe(SERVICE_LOGIN);
        expect(admin.BackendIdentifier).toBe('postgresql://localhost:5432/mj');
        expect(service.BackendIdentifier).toBe('postgresql://localhost:5432/mj');
    });
});
