import { randomUUID } from 'node:crypto';
import type { IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';

/** One stored row of a fake table. */
export type FakeRow = Record<string, unknown>;

/** One save the fake database received. */
export interface FakeSave {
    EntityName: string;
    UserID: string | undefined;
    InTransaction: boolean;
    Data: FakeRow;
}

/** One RunView call the fake database received. */
export interface FakeRunView {
    Params: RunViewParams;
    UserID: string | undefined;
}

interface EntityMeta {
    db: FakeTelemetryDB;
    entityName: string;
    user: UserInfo | undefined;
}

const metaOf = new WeakMap<FakeEntity, EntityMeta>();

/** A stand-in for a BaseEntity: fields are own properties, Save and Load go to the fake database. */
export class FakeEntity {
    [field: string]: unknown;

    constructor(db: FakeTelemetryDB, entityName: string, user: UserInfo | undefined) {
        metaOf.set(this, { db, entityName, user });
    }

    public get LatestResult(): { CompleteMessage: string } {
        return { CompleteMessage: metaOf.get(this)?.db.LastError ?? '' };
    }

    public NewRecord(): boolean {
        for (const key of Object.keys(this)) delete this[key];
        return true;
    }

    public async Load(id: string): Promise<boolean> {
        const meta = metaOf.get(this)!;
        const row = meta.db.Table(meta.entityName).find((r) => String(r.ID).toUpperCase() === id.toUpperCase());
        if (!row) return false;
        Object.assign(this, structuredClone(row));
        return true;
    }

    public async Save(): Promise<boolean> {
        const meta = metaOf.get(this)!;
        return meta.db.SaveEntity(meta.entityName, meta.user, this);
    }

    /** The field values of the entity. */
    public Data(): FakeRow {
        return { ...this };
    }
}

/**
 * An in-memory database for the telemetry tables and the scheduled job, shaped like the provider
 * calls the telemetry code makes: RunView, RunViews, GetEntityObject and entity transactions.
 */
export class FakeTelemetryDB {
    public readonly Saves: FakeSave[] = [];
    public readonly RunViews: FakeRunView[] = [];
    public Transactions = 0;
    public Commits = 0;
    public Rollbacks = 0;
    public LastError = '';
    /** When set, a save by any other user fails, as the server entity subclasses do. */
    public SystemUserID: string | null = null;
    /** When set, the save of this entity fails. */
    public FailSaveOf: string | null = null;

    private tables = new Map<string, FakeRow[]>();
    private depth = 0;
    private snapshot: Map<string, FakeRow[]> | null = null;

    public Table(entityName: string): FakeRow[] {
        if (!this.tables.has(entityName)) this.tables.set(entityName, []);
        return this.tables.get(entityName)!;
    }

    public Seed(entityName: string, rows: FakeRow[]): void {
        this.tables.set(entityName, rows.map((r) => ({ ...r })));
    }

    public SaveEntity(entityName: string, user: UserInfo | undefined, entity: FakeEntity): boolean {
        if (this.SystemUserID && user?.ID !== this.SystemUserID) return this.fail(`Only the server's own telemetry code writes these rows.`);
        if (this.FailSaveOf === entityName) return this.fail(`Save of ${entityName} failed.`);
        if (!entity.ID) entity.ID = randomUUID().toUpperCase();
        if (!entity.__mj_CreatedAt) entity.__mj_CreatedAt = new Date();
        const data = structuredClone(entity.Data());
        const table = this.Table(entityName);
        const index = table.findIndex((r) => r.ID === data.ID);
        if (index >= 0) table[index] = data;
        else table.push(data);
        this.Saves.push({ EntityName: entityName, UserID: user?.ID, InTransaction: this.depth > 0, Data: data });
        return true;
    }

    /** The fake as the provider the telemetry code takes. */
    public get Provider(): IMetadataProvider {
        const fake = {
            Authorizations: [],
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => this.begin(),
            GetEntityObject: async (entityName: string, user?: UserInfo) => new FakeEntity(this, entityName, user),
            RunView: async (params: RunViewParams, user?: UserInfo) => this.runView(params, user),
            RunViews: async (params: RunViewParams[], user?: UserInfo) => Promise.all(params.map((p) => this.runView(p, user))),
        };
        return fake as unknown as IMetadataProvider;
    }

    private fail(message: string): boolean {
        this.LastError = message;
        return false;
    }

    private begin(): { Commit: () => Promise<void>; Rollback: () => Promise<void> } {
        if (this.depth === 0) this.snapshot = structuredClone(this.tables);
        this.depth++;
        this.Transactions++;
        return {
            Commit: async () => { this.depth--; this.Commits++; },
            Rollback: async () => {
                this.depth--;
                this.Rollbacks++;
                if (this.depth === 0 && this.snapshot) this.tables = this.snapshot;
            },
        };
    }

    private runView(params: RunViewParams, user?: UserInfo): { Success: boolean; Results: unknown[]; ErrorMessage?: string } {
        this.RunViews.push({ Params: params, UserID: user?.ID });
        let rows = this.Table(params.EntityName ?? '');
        const status = /Status = '(\w+)'/.exec(params.ExtraFilter ?? '');
        if (status) rows = rows.filter((r) => r.Status === status[1]);
        if (params.MaxRows) rows = rows.slice(0, params.MaxRows);
        const results = params.ResultType === 'entity_object'
            ? rows.map((r) => Object.assign(new FakeEntity(this, params.EntityName ?? '', user), structuredClone(r)))
            : rows.map((r) => structuredClone(r));
        return { Success: true, Results: results };
    }
}
