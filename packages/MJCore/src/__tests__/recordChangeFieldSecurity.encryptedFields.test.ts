import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import { EntityInfo, FieldPermissionAccess } from '../generic/entityInfo';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { ProviderBase } from '../generic/providerBase';
import {
    DatasetItemFilterType,
    DatasetResultType,
    DatasetStatusResultType,
    EntityMergeOptions,
    EntityRecordNameInput,
    EntityRecordNameResult,
    ILocalStorageProvider,
    IMetadataProvider,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    ProviderType,
    RecordDependency,
    RecordMergeRequest,
    RecordMergeResult,
    RunQueryResult,
    RunViewResult,
} from '../generic/interfaces';
import { CompositeKey } from '../generic/compositeKey';
import { QueryExecutionSpec } from '../generic/queryExecutionSpec';
import { TransactionGroupBase } from '../generic/transactionGroup';
import { RunView, RunViewParams } from '../views/runView';
import {
    RecordChangeFieldSecurityProjector,
    RecordChangesEntityName,
} from '../generic/recordChangeFieldSecurity';

const INTEGRATIONS_ENTITY_ID = 'E1000000-0000-0000-0000-000000000001';
const PROJECTS_ENTITY_ID = 'E1000000-0000-0000-0000-000000000002';
const RECORD_CHANGES_ENTITY_ID = 'E1000000-0000-0000-0000-000000000003';
const ADMIN_ROLE_ID = 'R1000000-0000-0000-0000-000000000001';
const VIEWER_ROLE_ID = 'R1000000-0000-0000-0000-000000000002';

function integrationsEntity(enableFLS = false): EntityInfo {
    const flsPerms = enableFLS
        ? [
            {
                ID: 'p-name-1',
                EntityFieldID: 'i-f-name',
                RoleID: ADMIN_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
            {
                ID: 'p-name-2',
                EntityFieldID: 'i-f-name',
                RoleID: VIEWER_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
        ]
        : undefined;
    const tokenPerms = enableFLS
        ? [
            {
                ID: 'p-tok-1',
                EntityFieldID: 'i-f-token',
                RoleID: ADMIN_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
            {
                ID: 'p-tok-2',
                EntityFieldID: 'i-f-token',
                RoleID: VIEWER_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
        ]
        : undefined;
    const internalNotesPerms = enableFLS
        ? [
            {
                ID: 'p-notes-1',
                EntityFieldID: 'i-f-notes',
                RoleID: ADMIN_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
        ]
        : undefined;

    return new EntityInfo({
        ID: INTEGRATIONS_ENTITY_ID,
        Name: 'Integrations',
        SchemaName: 'dbo',
        BaseTable: 'Integration',
        BaseView: 'vwIntegrations',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: enableFLS,
        Permissions: [],
        Fields: [
            {
                ID: 'i-f-id',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Integrations',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'i-f-name',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 2,
                Name: 'Name',
                Entity: 'Integrations',
                Type: 'nvarchar',
                EntityFieldPermissions: flsPerms,
            },
            {
                ID: 'i-f-token',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 3,
                Name: 'AccessToken',
                Entity: 'Integrations',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                SendEncryptedValue: false,
                AllowDecryptInAPI: false,
                EntityFieldPermissions: tokenPerms,
            },
            {
                ID: 'i-f-ciphertext-token',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 4,
                Name: 'CiphertextToken',
                Entity: 'Integrations',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                SendEncryptedValue: true,
                AllowDecryptInAPI: false,
            },
            {
                ID: 'i-f-api-secret',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 5,
                Name: 'ApiReadableSecret',
                Entity: 'Integrations',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                SendEncryptedValue: false,
                AllowDecryptInAPI: true,
            },
            {
                ID: 'i-f-notes',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 6,
                Name: 'InternalNotes',
                Entity: 'Integrations',
                Type: 'nvarchar',
                AllowsNull: true,
                EntityFieldPermissions: internalNotesPerms,
            },
        ],
    });
}

function projectsEntity(): EntityInfo {
    return new EntityInfo({
        ID: PROJECTS_ENTITY_ID,
        Name: 'Projects',
        SchemaName: 'dbo',
        BaseTable: 'Project',
        BaseView: 'vwProjects',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: false,
        Permissions: [],
        Fields: [
            {
                ID: 'p-f-id',
                EntityID: PROJECTS_ENTITY_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Projects',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'p-f-title',
                EntityID: PROJECTS_ENTITY_ID,
                Sequence: 2,
                Name: 'Title',
                Entity: 'Projects',
                Type: 'nvarchar',
            },
        ],
    });
}

function recordChangesEntity(): EntityInfo {
    return new EntityInfo({
        ID: RECORD_CHANGES_ENTITY_ID,
        Name: RecordChangesEntityName,
        SchemaName: '__mj',
        BaseTable: 'RecordChange',
        BaseView: 'vwRecordChanges',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: false,
        Permissions: [],
        Fields: [
            { ID: 'rc-id', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: RecordChangesEntityName, Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'rc-eid', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 2, Name: 'EntityID', Entity: RecordChangesEntityName, Type: 'uniqueidentifier' },
            { ID: 'rc-cj', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 3, Name: 'ChangesJSON', Entity: RecordChangesEntityName, Type: 'nvarchar' },
            { ID: 'rc-cd', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 4, Name: 'ChangesDescription', Entity: RecordChangesEntityName, Type: 'nvarchar' },
            { ID: 'rc-fr', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 5, Name: 'FullRecordJSON', Entity: RecordChangesEntityName, Type: 'nvarchar' },
        ],
    });
}

function makeUser(roleIds: string[] = [VIEWER_ROLE_ID]): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-1';
    u.Name = 'Test User';
    u.Email = 'user-1@example.com';
    u.IsActive = true;
    (u as unknown as Record<string, unknown>)['_UserRoles'] =
        roleIds.map((rid) => new UserRoleInfo({ UserID: 'user-1', RoleID: rid, Role: `Role-${rid}` }));
    return u;
}

class CountingProvider {
    public EntityByIDCallCount = 0;
    constructor(public readonly Entities: EntityInfo[]) {}
    public EntityByID(id: string): EntityInfo | undefined {
        this.EntityByIDCallCount++;
        return this.Entities.find((e) => e.ID.toLowerCase() === id.toLowerCase());
    }
}

describe('RecordChangeFieldSecurityProjector read-time encrypted field masking', () => {
    it('keeps CallerCarriesAnyDenial false when no entity has FLS enabled, even when encrypted entities exist', () => {
        const provider = new CountingProvider([integrationsEntity(false), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());
        expect(projector.CallerCarriesAnyDenial()).toBe(false);
    });

    it('masks pre-existing plaintext encrypted values in ChangesJSON and FullRecordJSON and withholds ChangesDescription when FLS is off', () => {
        const provider = new CountingProvider([integrationsEntity(false), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const row = Object.freeze({
            ID: 'rc-1',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
                AccessToken: { field: 'AccessToken', oldValue: 'old-plain-token', newValue: 'new-plain-token' },
            }),
            ChangesDescription: 'Name changed from Alpha to Beta\nAccessToken changed from old-plain-token to new-plain-token',
            FullRecordJSON: JSON.stringify({
                ID: 'int-1',
                Name: 'Beta',
                AccessToken: 'new-plain-token',
            }),
        });

        const [projected] = projector.ProjectRows([row]);

        expect(projected).not.toBe(row);
        const changes = JSON.parse(projected.ChangesJSON as string);
        expect(changes.Name).toEqual({ field: 'Name', oldValue: 'Alpha', newValue: 'Beta' });
        expect(changes.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(JSON.parse(projected.FullRecordJSON as string)).toEqual({
            ID: 'int-1',
            Name: 'Beta',
            AccessToken: ENCRYPTED_SENTINEL,
        });
        expect('ChangesDescription' in projected).toBe(false);
        expect(JSON.stringify(projected)).not.toContain('old-plain-token');
        expect(JSON.stringify(projected)).not.toContain('new-plain-token');

        // Single-row ProjectRow produces the same protection
        const single = projector.ProjectRow(row);
        expect(JSON.parse(single.ChangesJSON as string).AccessToken.newValue).toBe(ENCRYPTED_SENTINEL);
        expect('ChangesDescription' in single).toBe(false);
    });

    it('preserves null/empty encrypted values while masking non-null plaintext values', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const row = {
            ID: 'rc-2',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                AccessToken: { field: 'AccessToken', oldValue: null, newValue: 'first-plain-token' },
            }),
            ChangesDescription: 'AccessToken set to first-plain-token',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', Name: 'Alpha', AccessToken: '' }),
        };

        const [projected] = projector.ProjectRows([row]);
        const changes = JSON.parse(projected.ChangesJSON as string);
        expect(changes.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: null,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(JSON.parse(projected.FullRecordJSON as string).AccessToken).toBe('');
        expect('ChangesDescription' in projected).toBe(false);
    });

    it('returns the original row and array by reference when encrypted fields are already sentinel-masked', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const row = {
            ID: 'rc-3',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            }),
            ChangesDescription: `AccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`,
            FullRecordJSON: JSON.stringify({ ID: 'int-1', Name: 'Alpha', AccessToken: ENCRYPTED_SENTINEL }),
        };
        const rows = [row];

        const projected = projector.ProjectRows(rows);
        expect(projected).toBe(rows);
        expect(projected[0]).toBe(row);
        expect(projected[0].ChangesDescription).toBe(`AccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`);
    });

    it('masks ciphertext on encrypted fields with both SendEncryptedValue and AllowDecryptInAPI off, while preserving ciphertext when either flag is on', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());
        const ciphertext = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$ivdata$cipherdata$tagdata`;

        // 1. Field with both SendEncryptedValue=false and AllowDecryptInAPI=false:
        //    ciphertext MUST be masked to ENCRYPTED_SENTINEL in both FullRecordJSON and ChangesJSON.
        const restrictedCiphertextRow = Object.freeze({
            ID: 'rc-del-restricted',
            EntityID: INTEGRATIONS_ENTITY_ID,
            Type: 'Delete',
            ChangesJSON: JSON.stringify({
                AccessToken: { field: 'AccessToken', oldValue: ciphertext, newValue: null },
            }),
            ChangesDescription: 'Record Deleted',
            FullRecordJSON: JSON.stringify({
                ID: 'int-1',
                Name: 'Alpha',
                AccessToken: ciphertext,
            }),
        });

        const [projectedRestricted] = projector.ProjectRows([restrictedCiphertextRow]);
        expect(JSON.parse(projectedRestricted.FullRecordJSON as string).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(JSON.parse(projectedRestricted.ChangesJSON as string).AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: null,
        });
        expect(JSON.stringify(projectedRestricted)).not.toContain(ciphertext);

        // 2. Fields with SendEncryptedValue=true or AllowDecryptInAPI=true:
        //    delete-snapshot ciphertext survives untouched, while plaintext is still masked.
        const readableCiphertextRow = Object.freeze({
            ID: 'rc-del-readable',
            EntityID: INTEGRATIONS_ENTITY_ID,
            Type: 'Delete',
            ChangesJSON: '',
            ChangesDescription: 'Record Deleted',
            FullRecordJSON: JSON.stringify({
                ID: 'int-2',
                Name: 'Beta',
                CiphertextToken: ciphertext,
                ApiReadableSecret: ciphertext,
            }),
        });

        const readableBatch = [readableCiphertextRow];
        const projectedReadableOnly = projector.ProjectRows(readableBatch);
        expect(projectedReadableOnly).toBe(readableBatch);
        expect(projectedReadableOnly[0]).toBe(readableCiphertextRow);
        expect(JSON.parse(projectedReadableOnly[0].FullRecordJSON as string)).toEqual({
            ID: 'int-2',
            Name: 'Beta',
            CiphertextToken: ciphertext,
            ApiReadableSecret: ciphertext,
        });
        expect(projector.ProjectRow(readableCiphertextRow)).toBe(readableCiphertextRow);

        const plaintextOnReadableFlagsRow = {
            ID: 'rc-upd-plain',
            EntityID: INTEGRATIONS_ENTITY_ID,
            Type: 'Update',
            ChangesJSON: JSON.stringify({
                CiphertextToken: { field: 'CiphertextToken', oldValue: 'plain-old', newValue: 'plain-new' },
                ApiReadableSecret: { field: 'ApiReadableSecret', oldValue: null, newValue: 'plain-api' },
            }),
            ChangesDescription: 'CiphertextToken changed from plain-old to plain-new',
            FullRecordJSON: JSON.stringify({
                ID: 'int-3',
                Name: 'Gamma',
                CiphertextToken: 'plain-new',
                ApiReadableSecret: 'plain-api',
            }),
        };

        const [projectedPlain] = projector.ProjectRows([plaintextOnReadableFlagsRow]);
        expect(JSON.parse(projectedPlain.ChangesJSON as string)).toEqual({
            CiphertextToken: { field: 'CiphertextToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            ApiReadableSecret: { field: 'ApiReadableSecret', oldValue: null, newValue: ENCRYPTED_SENTINEL },
        });
        expect(JSON.parse(projectedPlain.FullRecordJSON as string)).toEqual({
            ID: 'int-3',
            Name: 'Gamma',
            CiphertextToken: ENCRYPTED_SENTINEL,
            ApiReadableSecret: ENCRYPTED_SENTINEL,
        });
        expect('ChangesDescription' in projectedPlain).toBe(false);
    });

    it('keeps ChangesDescription when only a non-encrypted field changed and leaves non-encrypted entities untouched', () => {
        const provider = new CountingProvider([integrationsEntity(false), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const nonEncryptedFieldChange = {
            ID: 'rc-4',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
            }),
            ChangesDescription: 'Name changed from Alpha to Beta',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: 'plain-in-snapshot' }),
        };
        const projectRow = {
            ID: 'rc-5',
            EntityID: PROJECTS_ENTITY_ID,
            ChangesJSON: JSON.stringify({ Title: { field: 'Title', oldValue: 'A', newValue: 'B' } }),
            ChangesDescription: 'Title changed from A to B',
            FullRecordJSON: JSON.stringify({ ID: 'p-1', Title: 'B' }),
        };

        const projected = projector.ProjectRows([nonEncryptedFieldChange, projectRow]);

        expect(projected[0].ChangesDescription).toBe('Name changed from Alpha to Beta');
        expect(JSON.parse(projected[0].FullRecordJSON as string).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(projected[1]).toBe(projectRow);
    });

    it('combines FLS field omission with encrypted field masking and memoizes EntityByID once per distinct entity', () => {
        const provider = new CountingProvider([integrationsEntity(true), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser([VIEWER_ROLE_ID]));

        const row1 = {
            ID: 'rc-6',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'A', newValue: 'B' },
                AccessToken: { field: 'AccessToken', oldValue: 'old-tok', newValue: 'new-tok' },
                InternalNotes: { field: 'InternalNotes', oldValue: 'n1', newValue: 'n2' },
            }),
            ChangesDescription: 'InternalNotes changed from n1 to n2',
            FullRecordJSON: JSON.stringify({
                ID: 'int-1',
                Name: 'B',
                AccessToken: 'new-tok',
                InternalNotes: 'n2',
            }),
        };
        const row2 = { ...row1, ID: 'rc-7' };

        const projected = projector.ProjectRows([row1, row2]);

        expect(provider.EntityByIDCallCount).toBe(1);
        const changes = JSON.parse(projected[0].ChangesJSON as string);
        expect('InternalNotes' in changes).toBe(false);
        expect(changes.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(changes.Name).toEqual({ field: 'Name', oldValue: 'A', newValue: 'B' });
        const full = JSON.parse(projected[0].FullRecordJSON as string);
        expect('InternalNotes' in full).toBe(false);
        expect(full.AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect('ChangesDescription' in projected[0]).toBe(false);
    });

    it('withholds ChangesDescription when caller omits ChangesJSON on an encrypted entity, except standard create/delete prose', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const updateProseOnly = {
            ID: 'rc-8',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesDescription: 'AccessToken changed from old-plain to new-plain',
        };
        const createProseOnly = {
            ID: 'rc-9',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesDescription: 'Record Created',
        };

        const [projectedUpdate, projectedCreate] = projector.ProjectRows([updateProseOnly, createProseOnly]);
        expect('ChangesDescription' in projectedUpdate).toBe(false);
        expect(projectedCreate.ChangesDescription).toBe('Record Created');
    });

    it('fails closed when EntityID is omitted from a row on a deployment with encrypted entities', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const [projected] = projector.ProjectRows([
            {
                ChangesJSON: JSON.stringify({
                    AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
                }),
            },
        ]);

        expect('ChangesJSON' in projected).toBe(false);
    });
});

class NarrowFieldsRunViewProvider extends ProviderBase {
    public CapturedSingleFields: string[] | undefined;
    public CapturedBatchFields: (string[] | undefined)[] = [];
    public TrustCache = true;
    private readonly _entities: EntityInfo[];
    private readonly _rows: Record<string, unknown>[];
    private readonly _localStorage: ILocalStorageProvider = {
        async GetItem() { return null; },
        async SetItem() { /* noop */ },
        async Remove() { /* noop */ },
        async ClearCategory() { /* noop */ },
        async GetCategoryKeys() { return []; },
    };

    constructor(entities: EntityInfo[], rows: Record<string, unknown>[]) {
        super();
        this._entities = entities;
        this._rows = rows;
    }

    public override get Entities(): EntityInfo[] { return this._entities; }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this._entities.find(e => e.Name.trim().toLowerCase() === name?.trim().toLowerCase());
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        return this._entities.find(e => e.ID?.trim().toLowerCase() === id?.trim().toLowerCase());
    }
    protected override get TrustLocalCacheCompletely(): boolean { return this.TrustCache; }

    private selectColumns(fields: string[] | undefined): Record<string, unknown>[] {
        if (!fields || fields.length === 0) {
            return this._rows.map(r => ({ ...r }));
        }
        const wanted = new Set(fields.map(f => f.trim().toLowerCase()));
        wanted.add('id');
        return this._rows.map(row => {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
                if (wanted.has(k.trim().toLowerCase())) {
                    out[k] = v;
                }
            }
            return out;
        });
    }

    protected async InternalRunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        this.CapturedSingleFields = params.Fields ? [...params.Fields] : undefined;
        const rows = this.selectColumns(params.Fields) as T[];
        return {
            Success: true,
            Results: rows,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            RowCount: rows.length,
            UserViewRunID: '',
            ErrorMessage: '',
        };
    }

    protected async InternalRunViews<T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        this.CapturedBatchFields = params.map(p => (p.Fields ? [...p.Fields] : undefined));
        return params.map(p => {
            const rows = this.selectColumns(p.Fields) as T[];
            return {
                Success: true,
                Results: rows,
                TotalRowCount: rows.length,
                ExecutionTime: 1,
                RowCount: rows.length,
                UserViewRunID: '',
                ErrorMessage: '',
            };
        });
    }

    override get PlatformKey() { return 'sqlserver' as const; }
    protected get AllowRefresh(): boolean { return false; }
    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): object { return {}; }
    protected async InternalGetEntityRecordName(): Promise<string> { return ''; }
    protected async InternalGetEntityRecordNames(_i: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> { return []; }
    public async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public async SetRecordFavoriteStatus(): Promise<void> { /* noop */ }
    protected async InternalRunQuery(): Promise<RunQueryResult> { return { Success: true, Results: [], Fields: [] }; }
    protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
    protected async InternalExecuteQueryFromSpec(_s: QueryExecutionSpec, _u?: UserInfo): Promise<RunQueryResult> { throw new Error('n/a'); }
    protected async GetCurrentUser(): Promise<UserInfo> { return makeUser(); }
    public async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
    public async GetRecordDuplicates(_r: PotentialDuplicateRequest): Promise<PotentialDuplicateResponse> {
        return { EntityName: '', PrimaryKey: new CompositeKey(), DuplicateRunDetailMatchRecords: [] };
    }
    public async MergeRecords(_r: RecordMergeRequest, _u?: UserInfo, _o?: EntityMergeOptions): Promise<RecordMergeResult> {
        return { Success: false, OverallStatus: 'Error', RecordMergeLogID: '', RecordStatus: [], Request: _r, KeyValueOfSurvivingRecord: new CompositeKey() };
    }
    public async GetDatasetByName(): Promise<DatasetResultType> {
        return { Success: false, Status: 'Error', Results: [], LatestUpdateDate: new Date(), EntityUpdateDates: [] };
    }
    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        return { Success: false, Status: 'Error', Results: [], LatestUpdateDate: new Date(), EntityUpdateDates: [] };
    }
    public get InstanceConnectionString(): string { return 'rc-narrow-fields-test'; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { return {} as TransactionGroupBase; }
    get LocalStorageProvider(): ILocalStorageProvider { return this._localStorage; }
    protected get Metadata(): IMetadataProvider { return {} as IMetadataProvider; }
}

describe('ProviderBase RunView on MJ: Record Changes with narrow Fields omitting EntityID', () => {
    const projectChangesJSON = JSON.stringify({
        Title: { field: 'Title', oldValue: 'Alpha', newValue: 'Beta' },
    });
    const secretChangesJSON = JSON.stringify({
        AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
        Name: { field: 'Name', oldValue: 'A', newValue: 'B' },
    });

    const sampleRows = [
        {
            ID: 'rc-proj',
            EntityID: PROJECTS_ENTITY_ID,
            UserID: 'u-1',
            Type: 'Update',
            ChangesJSON: projectChangesJSON,
        },
        {
            ID: 'rc-secret',
            EntityID: INTEGRATIONS_ENTITY_ID,
            UserID: 'u-1',
            Type: 'Update',
            ChangesJSON: secretChangesJSON,
        },
    ];

    it('preserves non-encrypted ChangesJSON, masks encrypted ChangesJSON, and strips injected EntityID on BypassCache narrow Fields', async () => {
        const provider = new NarrowFieldsRunViewProvider(
            [integrationsEntity(false), projectsEntity(), recordChangesEntity()],
            sampleRows,
        );
        const result = await provider.RunView<Record<string, unknown>>(
            {
                EntityName: RecordChangesEntityName,
                Fields: ['UserID', 'Type', 'ChangesJSON'],
                ResultType: 'simple',
                BypassCache: true,
            },
            makeUser(),
        );

        expect(result.Success).toBe(true);
        expect(provider.CapturedBatchFields[0]).toContain('EntityID');
        expect(result.Results).toHaveLength(2);

        const projRow = result.Results[0];
        expect(projRow.ChangesJSON).toBe(projectChangesJSON);
        expect('EntityID' in projRow).toBe(false);
        // Explicit Fields always come back with the primary key.
        expect(projRow.ID).toBe('rc-proj');

        const secretRow = result.Results[1];
        expect(JSON.parse(secretRow.ChangesJSON as string)).toEqual({
            AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            Name: { field: 'Name', oldValue: 'A', newValue: 'B' },
        });
        expect('EntityID' in secretRow).toBe(false);
    });

    it('preserves non-encrypted ChangesJSON and masks encrypted ChangesJSON on single-view CacheLocal: false narrow Fields', async () => {
        const provider = new NarrowFieldsRunViewProvider(
            [integrationsEntity(false), projectsEntity(), recordChangesEntity()],
            sampleRows,
        );
        const result = await provider.RunView<Record<string, unknown>>(
            {
                EntityName: RecordChangesEntityName,
                Fields: ['UserID', 'Type', 'ChangesJSON'],
                ResultType: 'simple',
                CacheLocal: false,
            },
            makeUser(),
        );

        expect(result.Success).toBe(true);
        expect(provider.CapturedSingleFields).toContain('EntityID');

        const projRow = result.Results[0];
        expect(projRow.ChangesJSON).toBe(projectChangesJSON);
        expect('EntityID' in projRow).toBe(false);
        // Explicit Fields always come back with the primary key.
        expect(projRow.ID).toBe('rc-proj');

        const secretRow = result.Results[1];
        expect(JSON.parse(secretRow.ChangesJSON as string)).toEqual({
            AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            Name: { field: 'Name', oldValue: 'A', newValue: 'B' },
        });
        expect('EntityID' in secretRow).toBe(false);
    });

    it.each([
        ['batch (BypassCache)', { BypassCache: true }],
        ['single (CacheLocal: false)', { CacheLocal: false }],
    ])('keeps the payload on a ViewID-only narrow Fields read (%s)', async (_label, cacheParams) => {
        const provider = new NarrowFieldsRunViewProvider(
            [integrationsEntity(false), projectsEntity(), recordChangesEntity()],
            sampleRows,
        );
        const viewID = 'V1000000-0000-0000-0000-000000000001';
        // The stored view's lookup, which a ViewID-only run makes through RunView.
        const lookup = vi.spyOn(RunView, 'GetEntityNameFromRunViewParams')
            .mockImplementation(async (p: RunViewParams) => (p.ViewID === viewID ? RecordChangesEntityName : p.EntityName ?? ''));
        onTestFinished(() => lookup.mockRestore());
        const result = await provider.RunView<Record<string, unknown>>(
            { ViewID: viewID, Fields: ['ID', 'ChangesJSON'], ResultType: 'simple', ...cacheParams },
            makeUser(),
        );

        expect(result.Success).toBe(true);
        const projRow = result.Results[0];
        expect(projRow.ChangesJSON).toBe(projectChangesJSON);
        expect('EntityID' in projRow).toBe(false);
        expect(JSON.parse(result.Results[1].ChangesJSON as string).AccessToken.newValue).toBe(ENCRYPTED_SENTINEL);
        expect('EntityID' in result.Results[1]).toBe(false);
    });

    it('does not inject EntityID when narrow Fields omits all payload columns', async () => {
        const provider = new NarrowFieldsRunViewProvider(
            [integrationsEntity(false), projectsEntity(), recordChangesEntity()],
            sampleRows,
        );
        const result = await provider.RunView<Record<string, unknown>>(
            {
                EntityName: RecordChangesEntityName,
                Fields: ['UserID', 'Type'],
                ResultType: 'simple',
                BypassCache: true,
            },
            makeUser(),
        );

        expect(result.Success).toBe(true);
        expect(provider.CapturedBatchFields[0]).not.toContain('EntityID');
        expect('EntityID' in result.Results[0]).toBe(false);
    });
});
